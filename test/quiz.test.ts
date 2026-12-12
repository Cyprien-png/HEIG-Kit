import assert from "node:assert/strict";
import { after, test } from "node:test";
import { abandonAttempt, answerQuestion, attemptResult, createQuiz, deleteQuiz, finishAttempt, getQuiz, gradeAttempt, gradingText, latestQuizAnswers, lettersOf, listQuizzes, parseChoice, pendingGradings, playState, saveAnswer, savePlace, speakResult, startAttempt } from "../src/app/quizzes.js";
import type { Db } from "../src/rag/db.js";
import { testDb } from "./helpers/db.js";

const db: Db | undefined = await testDb("heigkit_test_quiz");
after(async () => db?.end());

test("a quiz is answered one question at a time and finishes with a score and the mistakes", { skip: !db && "no local database" }, async () => {
  await assert.rejects(createQuiz(db!, { title: "x" }, []), /at least one question/);
  const quiz = await createQuiz(db!, { title: "RXI · Ethernet", course: "RXI" }, [
    { statement: "Une adresse MAC compte six octets.", answer: true, explanation: "48 bits, notés en hexadécimal.", source: "Cours RXI ch. 4", topic: "adresse MAC" },
    { statement: "Le champ Type d'une trame Ethernet II donne la longueur des données.", answer: false, explanation: "Il indique le protocole de la couche supérieure ; c'est 802.3 qui a un champ longueur.", topic: "trame Ethernet" },
    { statement: "Un switch apprend les adresses MAC sources des trames qu'il reçoit.", answer: true },
  ]);
  assert.equal(quiz.questionList.length, 3);
  assert.equal((await listQuizzes(db!, "rxi"))[0].id, quiz.id);

  const started = await startAttempt(db!, quiz.id, "voice");
  assert.equal(started.attempt.total, 3);
  assert.equal(started.next?.position, 1);
  assert.equal("answer" in (started.next ?? {}), false, "the asked question never carries its answer");

  const first = await answerQuestion(db!, started.attempt.id, true);
  assert.equal(first.correct, true);
  assert.equal(first.next?.position, 2);
  await assert.rejects(answerQuestion(db!, started.attempt.id, true, started.next!.id), /already answered/);
  const second = await answerQuestion(db!, started.attempt.id, true, first.next!.id);
  assert.equal(second.correct, false);
  assert.equal(second.result, undefined);
  const last = await answerQuestion(db!, started.attempt.id, true);
  assert.ok(last.result, "the last answer finishes the attempt");
  assert.equal(last.result!.attempt.score, 2);
  assert.deepEqual(last.result!.mistakes.map((m) => m.position), [2]);
  assert.match(speakResult(last.result!), /Score : 2 sur 3\.\n1 erreur :\n2\. « Le champ Type .* » est faux\. Il indique/);
  await assert.rejects(answerQuestion(db!, started.attempt.id, false), /finished/);

  // An attempt abandoned halfway: finishing counts the rest as wrong.
  const again = await startAttempt(db!, quiz.id);
  await answerQuestion(db!, again.attempt.id, false);
  const result = await finishAttempt(db!, again.attempt.id);
  assert.equal(result.attempt.score, 0);
  assert.equal(result.mistakes.length, 3);
  assert.equal(result.mistakes[1].answer, undefined);
  const summary = (await getQuiz(db!, quiz.id))!;
  assert.equal(summary.attempts, 2);
  assert.deepEqual(summary.best, { score: 2, total: 3 });
  assert.equal(summary.last?.score, 0);

  // A shuffled attempt keeps its own order: numbered from one, every question once, the result in the same order.
  const shuffled = await startAttempt(db!, quiz.id, "web", { shuffle: true });
  assert.equal(shuffled.next?.position, 1);
  const seen = [shuffled.next!.id];
  let step = await answerQuestion(db!, shuffled.attempt.id, true, shuffled.next!.id);
  assert.equal(step.next?.position, 2);
  seen.push(step.next!.id);
  step = await answerQuestion(db!, shuffled.attempt.id, true);
  assert.equal(step.next?.position, 3);
  seen.push(step.next!.id);
  step = await answerQuestion(db!, shuffled.attempt.id, true);
  assert.deepEqual([...seen].sort(), quiz.questionList.map((q) => q.id).sort());
  assert.deepEqual(step.result!.answers.map((a) => a.questionId), seen);
  assert.deepEqual(step.result!.answers.map((a) => a.position), [1, 2, 3]);
  assert.deepEqual((await attemptResult(db!, started.attempt.id))!.answers.map((a) => a.position), [1, 2, 3]);

  assert.equal(await deleteQuiz(db!, quiz.id), true);
  assert.equal(await attemptResult(db!, again.attempt.id), undefined);
});

test("letters said aloud become the chosen options", () => {
  assert.deepEqual(parseChoice("B", 4), [1]);
  assert.deepEqual(parseChoice("a et c", 4), [0, 2]);
  assert.deepEqual(parseChoice("c'est la D", 4), [3]);
  assert.deepEqual(parseChoice("réponse 2", 4), [1]);
  assert.equal(parseChoice("aucune idée", 3), undefined);
  assert.equal(parseChoice("E", 4), undefined);
  assert.equal(lettersOf([0, 2, 3]), "A, C et D");
});

test("a QCM is answered with the chosen options, mixed with true/false statements", { skip: !db && "no local database" }, async () => {
  await assert.rejects(createQuiz(db!, { title: "x" }, [{ statement: "?", options: ["seule"], correct: [0] }]), /2 to 8 options/);
  await assert.rejects(createQuiz(db!, { title: "x" }, [{ statement: "?", options: ["a", "b"], correct: [] }]), /correct must list/);
  const quiz = await createQuiz(db!, { title: "MAD · Relations", course: "MAD" }, [
    { statement: "Quelle propriété manque à une relation d'ordre pour être une équivalence ?", options: ["La réflexivité", "La symétrie", "La transitivité"], correct: [1], explanation: "Un ordre est antisymétrique." },
    { statement: "Lesquelles sont des relations d'équivalence sur ℤ ?", options: ["x = y", "x ≤ y", "x ≡ y (mod 5)", "x · y ≥ 0"], correct: ["C" as unknown as number, 0], topic: "relation d'équivalence" },
    { statement: "La divisibilité est un ordre total sur ℕ.", answer: false },
  ]);
  assert.equal(quiz.kind, "mixed");
  assert.deepEqual(quiz.questionList[1].correct, [0, 2], "letters in a file become indexes");

  const started = await startAttempt(db!, quiz.id, "voice");
  assert.deepEqual(started.next?.options, ["La réflexivité", "La symétrie", "La transitivité"]);
  assert.equal(started.next?.multiple, false);
  assert.equal("correct" in (started.next ?? {}), false, "the asked question never carries its answer");
  await assert.rejects(answerQuestion(db!, started.attempt.id, true), /is a QCM/);
  const first = await answerQuestion(db!, started.attempt.id, [1]);
  assert.equal(first.correct, true);
  assert.equal(first.next?.multiple, true);
  const second = await answerQuestion(db!, started.attempt.id, [2], first.next!.id);
  assert.equal(second.correct, false, "every right option must be chosen");
  await assert.rejects(answerQuestion(db!, started.attempt.id, [1]), /true or false/);
  const last = await answerQuestion(db!, started.attempt.id, false);
  assert.equal(last.result!.attempt.score, 2);
  const mistake = last.result!.mistakes[0];
  assert.deepEqual([mistake.expectedChoice, mistake.choice], [[0, 2], [2]]);
  assert.match(speakResult(last.result!), /2\. « Lesquelles .* » : les bonnes réponses sont A, « x = y », et C, « x ≡ y \(mod 5\) » \(répondu C\)\./);
  assert.equal((await listQuizzes(db!, "mad")).find((q) => q.id === quiz.id)?.kind, "mixed");
  await deleteQuiz(db!, quiz.id);
});

const mixed = [
  { statement: "Un graphe complet est connexe.", answer: true },
  { statement: "Combien d'arêtes a le graphe complet à quatre sommets ?", options: ["4", "6", "12"], correct: [1] },
  { statement: "Pourquoi la somme des degrés est-elle paire ?", reference: "Chaque arête compte pour deux degrés.", criteria: "1 pt : deux extrémités ; 1 pt : conclusion", points: 2 },
];

test("a quiz mixes every kind; the code grades all but the open answers, which wait for the agent", { skip: !db && "no local database" }, async () => {
  await assert.rejects(createQuiz(db!, { title: "x" }, [{ statement: "?", answer: true, reference: "les deux" }]), /only one of/);
  await assert.rejects(createQuiz(db!, { title: "x" }, [{ statement: "?", reference: "r", points: 0 }]), /points must be/);
  const quiz = await createQuiz(db!, { title: "MAD · Graphes", course: "MAD" }, mixed);
  assert.deepEqual([quiz.kind, quiz.kinds], ["mixed", ["truefalse", "mcq", "open"]]);
  const [tf, mcq, open] = quiz.questionList.map((q) => q.id);

  const { attempt } = await startAttempt(db!, quiz.id, "web");
  const fresh = (await playState(db!, attempt.id))!;
  assert.deepEqual(fresh.questions.map((q) => [q.kind, q.value, q.points]), [["truefalse", undefined, 1], ["mcq", undefined, 1], ["open", undefined, 2]]);
  assert.doesNotMatch(JSON.stringify(fresh), /deux degrés|extrémités|"correct"|"score"/, "the player never receives the answers nor a score");

  // In any order, changed, removed, and found again as left.
  await saveAnswer(db!, attempt.id, open, "Chaque arête a deux bouts.");
  await saveAnswer(db!, attempt.id, tf, false);
  await saveAnswer(db!, attempt.id, tf, true);
  await saveAnswer(db!, attempt.id, mcq, [2]);
  assert.equal((await saveAnswer(db!, attempt.id, mcq, [])).answered, 2);
  assert.equal((await saveAnswer(db!, attempt.id, mcq, [1])).answered, 3);
  await savePlace(db!, attempt.id, { currentQuestion: mcq, flagged: [open] });
  await savePlace(db!, attempt.id, { currentQuestion: tf });
  await assert.rejects(savePlace(db!, attempt.id, { flagged: [999999] }), /No question/);
  await assert.rejects(saveAnswer(db!, attempt.id, open, [1]), /open question/);
  await assert.rejects(saveAnswer(db!, attempt.id, tf, "vrai"), /true or false/);
  const left = (await playState(db!, attempt.id))!;
  assert.deepEqual([left.questions.map((q) => q.value), left.currentQuestion, left.flagged], [[true, [1], "Chaque arête a deux bouts."], tf, [open]]);
  assert.deepEqual((await getQuiz(db!, quiz.id))!.open?.answered, 3);
  assert.deepEqual(await pendingGradings(db!), [], "nothing to grade before the attempt is submitted");
  await assert.rejects(gradeAttempt(db!, attempt.id, [{ questionId: open, points: 1, feedback: "." }]), /not submitted/);

  const submitted = await finishAttempt(db!, attempt.id);
  assert.deepEqual([submitted.attempt.score, submitted.attempt.maxScore, submitted.attempt.pending, submitted.mistakes.length], [2, 4, 1, 0]);
  assert.match(speakResult(submitted), /Score : 2 sur 4\.\nScore provisoire : 1 réponse ouverte à corriger/);
  await assert.rejects(saveAnswer(db!, attempt.id, tf, false), /finished/);
  const summary = (await getQuiz(db!, quiz.id))!;
  assert.deepEqual([summary.open, summary.last?.pending, summary.best], [undefined, 1, undefined], "a provisional score is never the best one");
  assert.equal((await latestQuizAnswers(db!, "MAD")).filter((a) => a.quizId === quiz.id).length, 2, "an open answer counts in the profile once graded");

  const [waiting] = await pendingGradings(db!);
  assert.match(gradingText(waiting), /2 point\(s\)[\s\S]*Expected: Chaque arête compte[\s\S]*Chaque arête a deux bouts\./);
  assert.doesNotMatch(gradingText(waiting), /graphe complet/, "only the open answers are given to the agent");
  await assert.rejects(gradeAttempt(db!, attempt.id, [{ questionId: tf, points: 1, feedback: "." }]), /graded by the code/);
  await assert.rejects(gradeAttempt(db!, attempt.id, [{ questionId: open, points: 3, feedback: "." }]), /between 0 and 2/);
  await assert.rejects(gradeAttempt(db!, attempt.id, [{ questionId: open, points: 1, feedback: " " }]), /feedback is required/);
  const graded = await gradeAttempt(db!, attempt.id, [{ questionId: open, points: 1.5, feedback: "Conclusion à écrire.", strengths: "Les deux extrémités." }]);
  assert.deepEqual([graded.attempt.score, graded.attempt.pending, graded.mistakes.map((m) => m.questionId)], [3.5, 0, [open]]);
  assert.match(speakResult(graded), /Score : 3,5 sur 4\.[\s\S]*1,5 sur 2\. Conclusion à écrire\./);
  assert.deepEqual((await getQuiz(db!, quiz.id))!.best, { score: 3.5, total: 4 });
  assert.equal((await latestQuizAnswers(db!, "MAD")).find((a) => a.statement.startsWith("Pourquoi"))?.credit, 0.75);
  // A grade can be changed; a full one makes the answer right.
  const again = await gradeAttempt(db!, attempt.id, [{ questionId: open, points: 2, feedback: "Juste." }]);
  assert.deepEqual([again.attempt.score, again.mistakes.length, again.answers[2].correct], [4, 0, true]);
  assert.deepEqual(await pendingGradings(db!), []);

  // An open answer left empty is wrong and needs no grade; an attempt in progress can be dropped, a finished one not.
  const empty = await startAttempt(db!, quiz.id, "web");
  const none = await finishAttempt(db!, empty.attempt.id);
  assert.deepEqual([none.attempt.pending, none.mistakes.length], [0, 3]);
  await assert.rejects(gradeAttempt(db!, empty.attempt.id, [{ questionId: open, points: 1, feedback: "." }]), /not answered/);
  assert.equal(await abandonAttempt(db!, empty.attempt.id), false);
  const dropped = await startAttempt(db!, quiz.id, "web");
  assert.equal(await abandonAttempt(db!, dropped.attempt.id), true);
  assert.equal(await playState(db!, dropped.attempt.id), undefined);
  await deleteQuiz(db!, quiz.id);
});

test("an open question answered aloud is recorded, and the last answer submits the attempt", { skip: !db && "no local database" }, async () => {
  const quiz = await createQuiz(db!, { title: "MAD · Arbres", course: "MAD" }, [mixed[0], mixed[2]]);
  const { attempt } = await startAttempt(db!, quiz.id, "voice");
  const first = await answerQuestion(db!, attempt.id, true);
  assert.equal(first.next?.kind, "open");
  assert.equal("reference" in first.next!, false, "the asked question never carries its answer");
  await assert.rejects(answerQuestion(db!, attempt.id, true), /open question/);
  const last = await answerQuestion(db!, attempt.id, "Deux bouts par arête.");
  assert.equal(last.correct, undefined);
  assert.equal(last.result?.attempt.pending, 1);
  await deleteQuiz(db!, quiz.id);
});
