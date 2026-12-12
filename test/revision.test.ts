import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { isoDate } from "../src/dates.js";
import type { Db } from "../src/rag/db.js";
import { testDb } from "./helpers/db.js";

const tmp = mkdtempSync(path.join(os.tmpdir(), "heig-revision-"));
process.env.HEIG_DATA_DIR = tmp;
process.env.HEIG_OUTPUT_DIR = path.join(tmp, "out");
for (const dir of ["documents", "videos"]) mkdirSync(path.join(tmp, "out", dir), { recursive: true });
writeFileSync(path.join(tmp, "out", "videos", "mad-relations.mp4"), "video");
writeFileSync(path.join(tmp, "out", "documents", "MAD-serie-3.pdf"), "%PDF-1.7");

const { addItems, createPlan, deletePlan, formatPlan, getPlan, listPlans, nextDay, removeItems, setDays, shiftPlan, slide, updateItems, updatePlan } = await import("../src/app/revision.js");
const { recordActivity } = await import("../src/app/revisiontrack.js");
const { addCards, answerStudySession, createDeck, openStudySession, updateStudySession } = await import("../src/app/flashcards.js");
const { abandonAttempt, createQuiz, finishAttempt, gradeAttempt, saveAnswer, startAttempt } = await import("../src/app/quizzes.js");
const { addPhoto, createCorrection, deleteCorrection, markSent, submitResult } = await import("../src/app/corrections.js");
const { createWorkcopy, updateWorkcopy } = await import("../src/app/workcopies.js");
const { LocalApi } = await import("../src/app/api.js");
const { registerRevisionTools } = await import("../src/mcp/tools/revision.js");
type Plan = NonNullable<Awaited<ReturnType<typeof getPlan>>>;

const db: Db | undefined = await testDb("heigkit_test_revision");
const skip = !db && "no local database";
after(async () => {
  await db?.end();
  rmSync(tmp, { recursive: true, force: true });
});

const today = isoDate(new Date());
/** The titles planned each day, days without any left out: { "2027-01-04": "A B" }. */
const layout = (plan: Plan) => Object.fromEntries(plan.days.filter((d) => d.items.length > 0).map((d) => [d.day, d.items.map((i) => i.title).join(" ")]));
const item = (plan: Plan, id: number) => plan.days.flatMap((d) => d.items).find((i) => i.id === id)!;
const task = (day: string, title: string) => ({ day, kind: "task" as const, title });
const get = async (id: number) => (await getPlan(db!, id))!;
const photo = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
const result = { summary: "Bien", exercises: [{ number: "1", answer: "x", verdict: "correct", points: { obtained: 4, total: 5 }, feedback: "Oui" }] };

test("a programme slides over the days available", () => {
  const off = new Set(["2027-01-05"]);
  const moves = slide("2027-01-04", "2027-01-06", () => true, (d) => !off.has(d));
  assert.deepEqual([...moves.values()], ["2027-01-04", "2027-01-06", "2027-01-07"]);
  assert.deepEqual([...slide("2027-01-04", "2027-01-05", () => true, () => true, 2).values()], ["2027-01-06", "2027-01-07"]);
  assert.equal(nextDay("2026-12-31"), "2027-01-01");
});

test("a plan is created day by day, in order, and says what is wrong with it", { skip }, async () => {
  const plan = await createPlan(db!, {
    title: "  Vacances  ",
    description: "Préparer les examens",
    startsOn: "2027-01-04",
    endsOn: "2027-01-08",
    days: [{ day: "2027-01-06", kind: "off", title: "Voyage" }, { day: "2027-01-08", kind: "review" }],
    items: [task("2027-01-04", "B"), { ...task("2027-01-04", "A"), position: 1, minutes: 30 }, { day: "2027-01-05", kind: "video", title: "V", ref: "video:mad-relations" }],
  });
  assert.equal(plan.title, "Vacances");
  assert.deepEqual(plan.days.map((d) => d.kind), ["work", "work", "off", "work", "review"]);
  assert.deepEqual(layout(plan), { "2027-01-04": "A B", "2027-01-05": "V" });
  assert.equal(plan.days[0].minutes, 30);
  assert.equal(plan.days[1].items[0].resource?.href, "/library/videos/mad-relations.mp4");
  assert.deepEqual(plan.progress, { total: 3, done: 0, submitted: 0, late: 0, todayTotal: 0, todayDone: 0 });
  assert.match(formatPlan(plan), /DAY OFF · Voyage/);

  await assert.rejects(addItems(db!, plan.id, [task("2027-01-07", "ok"), task("2027-01-06", "non")]), /Activity 2 \(non\).*day off/);
  await assert.rejects(addItems(db!, plan.id, [task("2027-02-07", "non")]), /outside the plan/);
  await assert.rejects(addItems(db!, plan.id, [{ day: "2027-01-07", kind: "video", title: "x", ref: "video:absente" }]), /No library item/);
  await assert.rejects(addItems(db!, plan.id, [{ day: "2027-01-07", kind: "quiz", title: "x", ref: "deck:1" }]), /opens quiz/);
  await assert.rejects(addItems(db!, plan.id, [{ day: "2027-01-07", kind: "quiz", title: "x", ref: "quiz:999" }]), /Nothing is named/);
  await assert.rejects(createPlan(db!, { title: "x", startsOn: "2027-01-04", endsOn: "2027-01-03" }), /ends before/);
  await assert.rejects(createPlan(db!, { title: "x", startsOn: "2027-02-30", endsOn: "2027-03-03" }), /not a day/);
  await assert.rejects(updatePlan(db!, plan.id, { endsOn: "2027-01-04" }), /2027-01-05/);
  await assert.rejects(setDays(db!, 9999, { days: ["2027-01-04"], kind: "off" }), /No revision plan/);
  assert.deepEqual(layout(await get(plan.id)), { "2027-01-04": "A B", "2027-01-05": "V" }, "a refused call writes nothing");

  const renamed = await updatePlan(db!, plan.id, { title: "Noël", description: null, endsOn: "2027-01-10", archived: true });
  assert.equal(renamed.days.length, 7);
  assert.equal(renamed.description, undefined);
  assert.deepEqual(await listPlans(db!), []);
  assert.equal((await listPlans(db!, { archived: true })).length, 1);
  assert.equal(await deletePlan(db!, plan.id), true);
  assert.equal(await getPlan(db!, plan.id), undefined);
});

test("activities change day, order, content and status", { skip }, async () => {
  const { id } = await createPlan(db!, { title: "Ordre", startsOn: "2027-01-04", endsOn: "2027-01-06", days: [{ day: "2027-01-06", kind: "off" }] });
  const [a, b, c] = await addItems(db!, id, [task("2027-01-04", "A"), task("2027-01-04", "B"), { day: "2027-01-04", kind: "video", title: "C" }]);
  await updateItems(db!, id, [{ id: c, position: 1, ref: "video:mad-relations" }]);
  assert.deepEqual(layout(await get(id)), { "2027-01-04": "C A B" });
  await updateItems(db!, id, [{ id: a, day: "2027-01-05" }, { id: b, day: "2027-01-05", position: 1, feeling: "lost", comment: "rien compris", status: "done" }]);
  let plan = await get(id);
  assert.deepEqual(layout(plan), { "2027-01-04": "C", "2027-01-05": "B A" });
  assert.deepEqual(plan.days[1].items.map((i) => i.position), [1, 2]);
  assert.ok(item(plan, b).doneAt);
  assert.match(formatPlan(plan), /NOT UNDERSTOOD, rien compris/);
  await updateItems(db!, id, [{ id: b, status: "todo", feeling: null }]);
  plan = await get(id);
  assert.equal(item(plan, b).doneAt, undefined);
  assert.equal(item(plan, b).feeling, undefined);
  assert.equal(item(plan, b).comment, "rien compris");
  await assert.rejects(updateItems(db!, id, [{ id: a, title: "changé" }, { id: b, day: "2027-01-06" }]), /day off/);
  await assert.rejects(updateItems(db!, id, [{ id: c, kind: "quiz" }]), /opens quiz/);
  await assert.rejects(updateItems(db!, id, [{ id: 99999, title: "x" }]), /No activity/);
  assert.equal(item(await get(id), a).title, "A", "all or none");
  assert.equal(await removeItems(db!, id, [b]), 1);
  assert.equal(item(await get(id), a).position, 1);
});

test("days off push the programme, keep other days off and what is done, and can be given back", { skip }, async () => {
  const D = (n: number) => nextDay("2027-01-04", n);
  const { id } = await createPlan(db!, {
    title: "Voyage", startsOn: D(0), endsOn: D(4),
    days: [{ day: D(2), kind: "off" }, { day: D(3), kind: "review", title: "Bilan" }],
    items: [task(D(0), "A"), task(D(1), "B"), task(D(1), "B2"), task(D(3), "R"), task(D(4), "C")],
  });
  const done = (await get(id)).days[1].items[1].id;
  await updateItems(db!, id, [{ id: done, status: "done" }]);

  const change = await setDays(db!, id, { days: [D(1)], kind: "off", title: "Train" });
  assert.deepEqual(change, { moved: 3, endsOn: D(5), extended: true });
  let plan = await get(id);
  assert.deepEqual(layout(plan), { [D(0)]: "A", [D(1)]: "B2", [D(3)]: "B", [D(4)]: "R", [D(5)]: "C" });
  assert.deepEqual(plan.days.map((d) => d.kind), ["work", "off", "off", "work", "review", "work"]);
  assert.equal(plan.days[4].title, "Bilan", "the review moved with its day");
  assert.equal(plan.days[1].title, "Train");

  // The trip is cancelled: the programme comes forward again.
  await setDays(db!, id, { days: [D(1)], kind: "work", mode: "shift" });
  plan = await get(id);
  assert.deepEqual(layout(plan), { [D(0)]: "A", [D(1)]: "B2 B", [D(3)]: "R", [D(4)]: "C" });
  assert.equal(plan.days[3].title, "Bilan");
  assert.equal(plan.days[1].title, undefined);

  // Only that day's work goes to the next one.
  await setDays(db!, id, { days: [D(0)], kind: "off", mode: "next" });
  assert.deepEqual(layout(await get(id)), { [D(1)]: "B2 B A", [D(3)]: "R", [D(4)]: "C" });
  // Left in place.
  await setDays(db!, id, { days: [D(4)], kind: "off", mode: "keep" });
  assert.equal(layout(await get(id))[D(4)], "C");
});

test("a day of review makes its own room; an empty day that closes pushes nothing", { skip }, async () => {
  const D = (n: number) => nextDay("2027-01-04", n);
  const { id } = await createPlan(db!, { title: "Bilan", startsOn: D(0), endsOn: D(4), items: [task(D(0), "A"), task(D(1), "B"), task(D(3), "C")] });
  assert.equal((await setDays(db!, id, { days: [D(2)], kind: "review" })).moved, 0);
  assert.equal((await setDays(db!, id, { days: [D(1)], kind: "review", title: "Point" })).moved, 2);
  const plan = await get(id);
  assert.deepEqual(layout(plan), { [D(0)]: "A", [D(2)]: "B", [D(4)]: "C" });
  assert.deepEqual(plan.days.map((d) => d.kind), ["work", "review", "work", "review", "work"]);
  // A review turned into a work day keeps its date.
  await setDays(db!, id, { days: [D(1)], kind: "work", mode: "shift" });
  assert.equal((await get(id)).days[1].kind, "work");

  const late = await shiftPlan(db!, id, D(2), 2);
  assert.deepEqual(late, { moved: 2, endsOn: D(6), extended: true });
  assert.deepEqual(layout(await get(id)), { [D(0)]: "A", [D(4)]: "B", [D(6)]: "C" });
  await assert.rejects(shiftPlan(db!, id, D(2), 0), /between 1 and 60/);
});

test("the status follows the work: quiz, cards, video, document", { skip }, async () => {
  const quiz = await createQuiz(db!, { title: "Planning relations", course: "MAD" }, [{ statement: "Vrai ?", answer: true }]);
  const open = await createQuiz(db!, { title: "Questions ouvertes du planning", course: "MAD" }, [{ statement: "Pourquoi ?", reference: "Parce que." }]);
  const deck = await createDeck(db!, { title: "Planning cartes", course: "MAD" });
  await addCards(db!, deck.id, [{ front: "a", back: "b" }]);
  const { id } = await createPlan(db!, { title: "Suivi", startsOn: nextDay(today, -2), endsOn: nextDay(today, 5) });
  const [q1, q2, o, d, v, r, later] = await addItems(db!, id, [
    { day: today, kind: "quiz", title: "Quiz", ref: `quiz:${quiz.id}` },
    { day: nextDay(today, 3), kind: "quiz", title: "Encore", ref: `quiz:${quiz.id}` },
    { day: nextDay(today, 2), kind: "quiz", title: "Ouvertes", ref: `quiz:${open.id}` },
    { day: nextDay(today, -1), kind: "cards", title: "Cartes", ref: `deck:${deck.id}` },
    { day: today, kind: "video", title: "Vidéo", ref: "video:mad-relations" },
    { day: today, kind: "reading", title: "Lire", ref: "document:MAD-serie-3" },
    { day: nextDay(today, 1), kind: "task", title: "Vidéo demain", ref: "video:mad-relations" },
  ]);
  const status = async (i: number) => item(await get(id), i).status;

  assert.equal((await get(id)).progress.late, 1);
  let { attempt } = await startAttempt(db!, quiz.id);
  assert.equal(await status(q1), "in_progress");
  await abandonAttempt(db!, attempt.id);
  assert.equal(item(await get(id), q1).outcome, undefined);
  ({ attempt } = await startAttempt(db!, quiz.id));
  await saveAnswer(db!, attempt.id, quiz.questionList[0].id, true);
  await finishAttempt(db!, attempt.id);
  let plan = await get(id);
  assert.equal(item(plan, q1).status, "done");
  assert.deepEqual(item(plan, q1).outcome, { kind: "quiz", state: "done", label: "1/1", ratio: 1, href: `/quiz/attempts/${attempt.id}` });
  assert.equal(item(plan, q2).status, "todo", "the repetition waits for its day");
  // Doing the quiz again today changes nothing to the repetition either.
  await finishAttempt(db!, (await startAttempt(db!, quiz.id)).attempt.id);
  assert.equal(await status(q2), "todo");

  // Ahead of its day, and with an answer the agent has to grade.
  const ahead = (await startAttempt(db!, open.id)).attempt;
  await saveAnswer(db!, ahead.id, open.questionList[0].id, "Parce que.");
  await finishAttempt(db!, ahead.id);
  assert.equal(await status(o), "submitted");
  await gradeAttempt(db!, ahead.id, [{ questionId: open.questionList[0].id, points: 1, feedback: "Juste." }]);
  assert.equal(await status(o), "done");

  const { session } = await openStudySession(db!, deck.id);
  assert.equal(await status(d), "in_progress");
  await answerStudySession(db!, session.id, 0, 0);
  assert.equal(await status(d), "in_progress", "the card comes back");
  await updateStudySession(db!, session.id, { finished: true });
  plan = await get(id);
  assert.equal(item(plan, d).status, "done");
  assert.equal(item(plan, d).outcome?.label, "1 carte, 1 à revoir");

  await recordActivity(db!, { refs: ["video:mad-relations"], state: "in_progress" });
  assert.equal(await status(v), "in_progress");
  await recordActivity(db!, { refs: ["video:mad-relations"], state: "done" });
  await recordActivity(db!, { refs: ["video:mad-relations"], state: "done" });
  assert.equal(await status(v), "done");
  assert.equal(await status(later), "todo");
  await recordActivity(db!, { refs: ["video:mad-relations"], state: "in_progress" });
  assert.equal(await status(v), "done", "a status never goes back by itself");
  await recordActivity(db!, { refs: ["document:MAD-serie-3"], state: "in_progress", dueOnly: true });
  assert.equal(await status(r), "in_progress");
  // An archived plan no longer moves, and an unknown reference breaks nothing.
  await updatePlan(db!, id, { archived: true });
  await recordActivity(db!, { refs: ["document:MAD-serie-3"], state: "done" });
  assert.equal(await status(r), "in_progress");
  await recordActivity(db!, { refs: ["quiz:x"], state: "done", itemId: -1 });
});

test("a copy handed in, then corrected, moves its activity; so do photos of paper work", { skip }, async () => {
  const { id } = await createPlan(db!, { title: "Copies", startsOn: today, endsOn: nextDay(today, 3) });
  const [sheet, paper, exam] = await addItems(db!, id, [
    { day: today, kind: "exercise", title: "Série 3", ref: "document:MAD-serie-3" },
    { day: today, kind: "exercise", title: "Exercices 2.1 à 2.4" },
    { day: nextDay(today, 2), kind: "exam", title: "TE blanc", ref: "document:MAD-serie-3" },
  ]);
  const at = async (i: number) => item(await get(id), i);

  const copy = await createWorkcopy(db!, { title: "Série 3", sourceLabel: "MAD-serie-3.pdf" });
  assert.equal((await at(sheet)).outcome?.href, `/copies/${copy.id}`);
  // As the web app does it: the pages become the photos of a correction, then the copy names it.
  const correction = await createCorrection(db!, { title: "Série 3" });
  await addPhoto(db!, correction.id, photo);
  await markSent(db!, correction.id);
  await updateWorkcopy(db!, copy.id, { correctionId: correction.id, submitted: true });
  assert.equal((await at(sheet)).status, "submitted");
  assert.equal((await at(sheet)).outcome?.state, "pending");
  assert.equal((await get(id)).progress.todayDone, 1, "handed in: the student's part is done");
  await submitResult(db!, correction.id, result);
  assert.equal((await at(sheet)).status, "done");
  assert.equal((await at(sheet)).outcome?.label, "note 5.0");

  const photographed = await createCorrection(db!, { title: "2.1 à 2.4", planItem: paper });
  assert.equal((await at(paper)).status, "in_progress");
  await addPhoto(db!, photographed.id, photo);
  await markSent(db!, photographed.id);
  assert.equal((await at(paper)).status, "submitted");
  await deleteCorrection(db!, photographed.id);
  assert.equal((await at(paper)).status, "in_progress", "nothing is handed in any more");
  assert.equal((await at(exam)).status, "todo");
});

test("an agent prepares, follows and reshapes a plan with the MCP tools", { skip }, async () => {
  const server = new McpServer({ name: "t", version: "1" });
  registerRevisionTools(server, new LocalApi(db!));
  const client = new Client({ name: "c", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown>) => {
    const res = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    return { text: res.content[0].text, error: Boolean(res.isError) };
  };
  const D = (n: number) => nextDay(today, n);
  const made = await call("create_revision_plan", { title: "Par l'agent", starts_on: today, ends_on: D(3), days: [{ day: D(1), kind: "off", title: "Voyage" }], items: [{ day: today, kind: "video", title: "Relations" }, { day: D(2), kind: "task", title: "Fiche" }] });
  assert.match(made.text, /NOT PREPARED YET/);
  const id = Number(/\/plans\/(\d+)/.exec(made.text)![1]);
  const item = Number(/#(\d+) \[todo\] video/.exec(made.text)![1]);
  assert.match((await call("update_revision_items", { plan: id, items: [{ id: item, ref: "video:mad-relations", status: "submitted", instructions: "Jusqu'au bout" }] })).text, /1 activity changed/);
  const day = (await call("get_revision_plan", { plan: id, day: "today" })).text;
  assert.match(day, /\[submitted\] video: Relations → video:mad-relations/);
  assert.match(day, /Jusqu'au bout/);
  assert.doesNotMatch(day, /Fiche/);
  assert.match((await call("set_revision_days", { plan: id, days: [D(2)], kind: "review" })).text, /1 activity moved[^]*REVIEW OF THE PLAN/);
  assert.match((await call("shift_revision_plan", { plan: id, from: D(2), days: 1 })).text, /now ends later/);
  const refused = await call("add_revision_items", { plan: id, items: [{ day: D(1), kind: "task", title: "x" }] });
  assert.ok(refused.error);
  assert.match(refused.text, /day off/);
  assert.match((await call("list_revision_plans", {})).text, /Par l'agent/);
  assert.match((await call("delete_revision_plan", { plan: id })).text, /deleted/);
  await client.close();
});
