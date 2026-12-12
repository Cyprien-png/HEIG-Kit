import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { addEvent, listCalendars, listEvents } from "../src/app/calendar.js";
import { createCorrection, getCorrection, listCorrections } from "../src/app/corrections.js";
import { addCards, createDeck, deleteDeck, getDeck, listDecks, review, studyQueue } from "../src/app/flashcards.js";
import { addNotes, listNotes } from "../src/app/profile.js";
import { abandonAttempt, createQuiz, finishAttempt, getQuiz, gradeAttempt, pendingGradings, playState, saveAnswer, savePlace, startAttempt } from "../src/app/quizzes.js";
import { saveSnapshot, latestSnapshot } from "../src/app/snapshots.js";
import { AccessDenied, type Identity, allowLocalOwner, requireExplicitIdentity, runAs } from "../src/identity.js";
import type { Db } from "../src/rag/db.js";
import { isoDate } from "../src/dates.js";
import { addItems, createPlan, deletePlan, getPlan, listPlans, setDays, updateItems, updatePlan } from "../src/app/revision.js";
import { testDb } from "./helpers/db.js";

let db: Db | undefined;
let alice: Identity;
let bob: Identity;
let admin: Identity;

before(async () => {
  db = await testDb("heigkit_test_isolation");
  if (!db) return;
  const add = async (email: string, role: string) => Number((await db!.system.query("INSERT INTO users (email, role) VALUES ($1, $2) RETURNING id", [email, role])).rows[0].id);
  alice = { id: await add("alice.martin@heig-vd.ch", "student"), role: "student" };
  bob = { id: await add("bob.durand@heig-vd.ch", "student"), role: "student" };
  admin = { id: await add("admin.root@heig-vd.ch", "admin"), role: "admin" };
  // Like the remote server: no identity outside runAs.
  requireExplicitIdentity();
});

after(async () => {
  allowLocalOwner();
  await db?.end();
});

test("personal data of an account does not exist for the others, administrators included", async (t) => {
  if (!db) return t.skip("no local database");
  const correction = await runAs(alice, () => createCorrection(db!, { title: "Série 3", course: "MAD" }));
  await runAs(alice, () => addNotes(db!, [{ course: "MAD", topic: "relations", kind: "weakness", text: "confond ordre total et partiel" }]));
  await runAs(alice, () => saveSnapshot(db!, "grades", [{ course: "MAD", grade: 5.5 }]));

  for (const other of [bob, admin]) {
    assert.equal(await runAs(other, () => getCorrection(db!, correction.id)), undefined);
    assert.deepEqual(await runAs(other, () => listCorrections(db!)), []);
    assert.deepEqual(await runAs(other, () => listNotes(db!)), []);
    assert.equal(await runAs(other, () => latestSnapshot(db!, "grades")), undefined);
  }
  assert.equal((await runAs(alice, () => listCorrections(db!))).length, 1);
  assert.equal((await runAs(alice, () => listNotes(db!))).length, 1);

  // Naming the other account in a query changes nothing: the row is refused or invisible.
  await assert.rejects(runAs(bob, () => db!.query("INSERT INTO profile_notes (user_id, topic, kind, text) VALUES ($1, 'x', 'note', 'y')", [alice.id])), AccessDenied);
  assert.equal((await runAs(bob, () => db!.query("UPDATE corrections SET title = 'pris' WHERE id = $1", [correction.id]))).rowCount, 0);
  assert.equal((await runAs(bob, () => db!.query("SELECT * FROM corrections WHERE user_id = $1", [alice.id]))).rowCount, 0);
  await assert.rejects(runAs(bob, () => db!.query("INSERT INTO correction_photos (correction_id, file, content_type, bytes) VALUES ($1, 'a.jpg', 'image/jpeg', 1)", [correction.id])), AccessDenied);
});

test("the answers of a quiz are seen, changed and graded by their account only", async (t) => {
  if (!db) return t.skip("no local database");
  const quiz = await runAs(alice, () => createQuiz(db!, { title: "Isolation des essais", course: "MAD" }, [{ statement: "Pourquoi ?", reference: "Parce que." }]));
  const question = quiz.questionList[0].id;
  const { attempt } = await runAs(alice, () => startAttempt(db!, quiz.id));
  await runAs(alice, () => saveAnswer(db!, attempt.id, question, "Ma réponse."));
  for (const other of [bob, admin]) {
    assert.equal(await runAs(other, () => playState(db!, attempt.id)), undefined);
    await assert.rejects(runAs(other, () => saveAnswer(db!, attempt.id, question, "volée")), /No attempt/);
    await assert.rejects(runAs(other, () => savePlace(db!, attempt.id, { flagged: [question] })), /No attempt/);
    await assert.rejects(runAs(other, () => finishAttempt(db!, attempt.id)), /No attempt/);
    assert.equal(await runAs(other, () => abandonAttempt(db!, attempt.id)), false);
    assert.equal((await runAs(other, () => getQuiz(db!, quiz.id)))!.open, undefined, "the quiz is shared, not its attempts");
  }
  await runAs(alice, () => finishAttempt(db!, attempt.id));
  for (const other of [bob, admin]) {
    assert.deepEqual(await runAs(other, () => pendingGradings(db!)), []);
    await assert.rejects(runAs(other, () => gradeAttempt(db!, attempt.id, [{ questionId: question, points: 1, feedback: "." }])), /No attempt/);
  }
  assert.equal((await runAs(alice, () => pendingGradings(db!))).length, 1);
});

test("a revision plan is seen, changed and moved by its account only", async (t) => {
  if (!db) return t.skip("no local database");
  const day = isoDate(new Date());
  const quiz = await runAs(alice, () => createQuiz(db!, { title: "Isolation des plannings", course: "MAD" }, [{ statement: "Vrai ?", answer: true }]));
  const plan = await runAs(alice, () => createPlan(db!, { title: "Vacances", startsOn: day, endsOn: day, items: [{ day, kind: "quiz", title: "Quiz", ref: `quiz:${quiz.id}` }] }));
  const item = plan.days[0].items[0].id;
  for (const other of [bob, admin]) {
    assert.deepEqual(await runAs(other, () => listPlans(db!, { archived: true })), []);
    assert.equal(await runAs(other, () => getPlan(db!, plan.id)), undefined);
    await assert.rejects(runAs(other, () => updatePlan(db!, plan.id, { title: "pris" })), /No revision plan/);
    await assert.rejects(runAs(other, () => addItems(db!, plan.id, [{ day, kind: "task", title: "x" }])), /No revision plan/);
    await assert.rejects(runAs(other, () => updateItems(db!, plan.id, [{ id: item, status: "done" }])), /No activity/);
    await assert.rejects(runAs(other, () => setDays(db!, plan.id, { days: [day], kind: "off" })), /No revision plan/);
    assert.equal(await runAs(other, () => deletePlan(db!, plan.id)), false);
    await assert.rejects(runAs(other, () => db!.query("INSERT INTO revision_items (plan_id, day, position, kind, title) VALUES ($1, $2, 1, 'task', 'x')", [plan.id, day])), AccessDenied);
    // Their own work on the same shared quiz, or a correction naming the activity, moves nothing.
    await runAs(other, async () => finishAttempt(db!, (await startAttempt(db!, quiz.id)).attempt.id));
    await runAs(other, () => createCorrection(db!, { title: "x", planItem: item }));
  }
  assert.equal((await runAs(alice, () => getPlan(db!, plan.id)))!.days[0].items[0].status, "todo");
});

test("each account has its own calendars and events", async (t) => {
  if (!db) return t.skip("no local database");
  const mine = await runAs(alice, () => listCalendars(db!));
  const theirs = await runAs(bob, () => listCalendars(db!));
  assert.deepEqual(mine.map((c) => c.slug), ["schedule", "exams", "deadlines"]);
  assert.equal(theirs.length, 3);
  assert.equal(mine.some((c) => theirs.some((o) => o.id === c.id)), false);

  const start = new Date("2026-12-01T08:00:00Z");
  await runAs(alice, () => addEvent(db!, { kind: "exam", title: "TE MAD", startsAt: start }, "user"));
  const range = [new Date("2026-11-30T00:00:00Z"), new Date("2026-12-02T00:00:00Z")] as const;
  assert.equal((await runAs(alice, () => listEvents(db!, ...range))).length, 1);
  assert.equal((await runAs(bob, () => listEvents(db!, ...range))).length, 0);
  // An event cannot be put in someone else's calendar.
  await assert.rejects(runAs(bob, () => addEvent(db!, { kind: "event", title: "intrus", startsAt: start, calendarId: mine[0].id }, "user")));
});

test("decks are shared, changed by their author or an administrator, and studied each on their own", async (t) => {
  if (!db) return t.skip("no local database");
  const deck = await runAs(alice, () => createDeck(db!, { title: "Relations", course: "MAD" }));
  const [card] = await runAs(alice, () => addCards(db!, deck.id, [{ front: "Ordre total ?", back: "Tous comparables" }]));

  assert.equal((await runAs(bob, () => listDecks(db!))).length, 1);
  await assert.rejects(runAs(bob, () => addCards(db!, deck.id, [{ front: "x", back: "y" }])), AccessDenied);
  await assert.rejects(runAs(bob, () => deleteDeck(db!, deck.id)), AccessDenied);
  // The database itself leaves the row alone, even for a query that would skip the check above.
  assert.equal((await runAs(bob, () => db!.query("DELETE FROM decks WHERE id = $1", [deck.id]))).rowCount, 0);

  // Bob's reviews do not move Alice's cards.
  await runAs(bob, () => review(db!, card.id, 3));
  assert.equal((await runAs(bob, () => getDeck(db!, deck.id)))!.cardList[0].state?.reps, 1);
  assert.equal((await runAs(alice, () => getDeck(db!, deck.id)))!.cardList[0].state, undefined);
  assert.equal((await runAs(alice, () => studyQueue(db!, deck.id))).length, 1);

  assert.equal(await runAs(admin, () => deleteDeck(db!, deck.id)), true);
});

test("without an account, nothing personal is read or written", async (t) => {
  if (!db) return t.skip("no local database");
  assert.deepEqual(await listCorrections(db!), []);
  assert.deepEqual(await listCalendars(db!), []);
  await assert.rejects(createCorrection(db!, { title: "anonyme" }), AccessDenied);
  // The accounts themselves are out of reach of the application's queries.
  await assert.rejects(db!.query("SELECT password_hash FROM users"), AccessDenied);
  await assert.rejects(runAs(admin, () => db!.query("SELECT * FROM oauth_refresh_tokens")), AccessDenied);
  // A connection of its own carries the account too, and gives it back when released.
  const client = await runAs(alice, () => db!.connect());
  assert.equal((await client.query("SELECT heig_user() AS id")).rows[0].id, String(alice.id));
  client.release();
  assert.equal((await db!.system.query("SELECT current_user AS u, heig_user() AS id")).rows[0].id, null);
});
