/**
 * Quizzes of true/false statements, multiple-choice questions (QCM) and open questions, freely mixed: the agent writes
 * them from the course material, the student answers them (on the web app, moving freely between the questions, the
 * answers saved as they are given; one by one aloud with a voice assistant through the MCP tools, or in the terminal)
 * and gets a score and the list of mistakes at the end. The code grades true/false and QCM answers; an open answer
 * waits for the agent (`pendingGradings`, `gradeAttempt`). Each attempt keeps its answers, so a quiz can be redone.
 */
import { currentIdentity } from "../identity.js";
import { notify } from "./notify.js";
import { type Authorship, authorColumns, authorship, requireAdminToDelete, requireEditable } from "./sharing.js";
import type { Db } from "../rag/db.js";
import { recordActivity, releaseEvidence } from "./revisiontrack.js";
import { type Existing, type ReuseClaim, requireNew } from "./reuse.js";

export type AttemptMode = "web" | "voice" | "cli";

export type QuestionKind = "truefalse" | "mcq" | "open";
/** What a quiz is made of: a single kind of question, or several. */
export type QuizKind = QuestionKind | "mixed";

export interface QuizSummary extends Authorship {
  id: number;
  kind: QuizKind;
  /** The kinds of question it holds. */
  kinds: QuestionKind[];
  course?: string;
  title: string;
  description?: string;
  createdAt: Date;
  questions: number;
  attempts: number;
  /** The last attempt, when it was not submitted: it can be resumed. */
  open?: { attemptId: number; answered: number; total: number; startedAt: Date };
  /** The last finished attempt, if any; `pending` open answers still wait for their grade. */
  last?: { attemptId: number; score: number; total: number; finishedAt: Date; pending: number };
  best?: { score: number; total: number };
}

export interface QuestionInput {
  /** A statement that is true or false, or the question of a QCM or of an open question; written to be read aloud (no formula the voice cannot say). */
  statement: string;
  /** True/false question: whether the statement is true. */
  answer?: boolean;
  /** Multiple-choice question: the options (2 to 8), shown and read with the letters A, B, C… */
  options?: string[];
  /** Multiple-choice question: the indexes of the right options (from 0), one or several. */
  correct?: number[];
  /** Open question, graded by the agent: the expected answer, shown to the student once the attempt is submitted. */
  reference?: string;
  /** Open question: what gives the points, for the agent that grades. */
  criteria?: string;
  /** What the question is worth, 1 by default. */
  points?: number;
  /** Why, in one or two sentences, with the course's words. */
  explanation?: string;
  source?: string;
  topic?: string;
  /** Chapter of the course (title or number), so the answer counts in the profile's chapter status. */
  chapter?: string;
  /** Section of that chapter (title or number). */
  section?: string;
}

export interface Question extends QuestionInput {
  id: number;
  quizId: number;
  position: number;
}

/** A question as shown while answering: without its answer; for a QCM, its options and whether several are right. */
export type AskedQuestion = Pick<Question, "id" | "position" | "statement" | "topic" | "options"> & { kind: QuestionKind; points: number; multiple?: boolean };

/** The answer to a question: true or false, the indexes of the chosen options of a QCM, or the text of an open answer. */
export type QuizAnswerValue = boolean | number[] | string;

export const MAX_OPEN_ANSWER = 10_000;
const MAX_POINTS = 100;

export const kindOf = (q: { options?: unknown; reference?: unknown }): QuestionKind => (q.options ? "mcq" : q.reference ? "open" : "truefalse");

/** Points as written in French: « 2 », « 1,5 ». */
export const formatPoints = (n: number) => String(Math.round(n * 100) / 100).replace(".", ",");

export const LETTERS = "ABCDEFGH";
/** « B » or « A et C ». */
export const lettersOf = (choice: number[]) => {
  const l = choice.map((i) => LETTERS[i] ?? "?");
  return l.length <= 1 ? (l[0] ?? "") : `${l.slice(0, -1).join(", ")} et ${l[l.length - 1]}`;
};

/**
 * The options a student named, as indexes: letters (« B », « a et c », « réponse D ») or numbers from 1 (« 2 »);
 * undefined when nothing in range was found.
 */
export function parseChoice(text: string, count: number): number[] | undefined {
  const found = new Set<number>();
  // An elided letter (« c'est », « d'accord ») is not an option.
  const plain = text.toUpperCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\b[A-Z]['’]/g, " ");
  for (const token of plain.split(/[^A-Z0-9]+/)) {
    if (/^[A-H]$/.test(token)) found.add(LETTERS.indexOf(token));
    else if (/^[1-8]$/.test(token)) found.add(Number(token) - 1);
  }
  const choice = [...found].filter((i) => i >= 0 && i < count).sort((a, b) => a - b);
  return choice.length > 0 ? choice : undefined;
}

export interface Attempt {
  id: number;
  quizId: number;
  mode: AttemptMode;
  startedAt: Date;
  finishedAt?: Date;
  /** Number of questions. */
  total: number;
  answered: number;
  /** Points obtained, out of maxScore; open answers without a grade count for nothing yet. */
  score: number;
  maxScore: number;
  /** Open answers waiting for their grade. */
  pending: number;
}

/** What the agent says about an open answer. */
export interface Grading {
  /** What is missing or wrong and how it should have been answered; for a full answer, a confirmation. */
  feedback: string;
  /** What is right in the answer. */
  strengths?: string;
}

export interface GradeInput extends Grading {
  questionId: number;
  points: number;
}

export interface AnswerRecord {
  questionId: number;
  kind: QuestionKind;
  position: number;
  statement: string;
  /** True/false question: the right answer. */
  expected?: boolean;
  /** True/false question: the student's answer; absent when the attempt was finished without answering. */
  answer?: boolean;
  /** Multiple-choice question: the options, the right ones and the student's choice (absent when not answered). */
  options?: string[];
  expectedChoice?: number[];
  choice?: number[];
  /** Open question: the student's text (absent when not answered), the expected answer, the criteria and the grade. */
  text?: string;
  reference?: string;
  criteria?: string;
  grading?: Grading;
  /** An open answer waiting for its grade: neither right nor wrong yet. */
  pending: boolean;
  points: number;
  maxPoints: number;
  correct: boolean;
  explanation?: string;
  source?: string;
  topic?: string;
}

export interface AttemptResult {
  attempt: Attempt;
  quiz: { id: number; title: string; course?: string };
  answers: AnswerRecord[];
  /** The answers that did not get all their points (those waiting for a grade aside). */
  mistakes: AnswerRecord[];
}

/** The kinds of a quiz from its counts of questions. */
function kindsOf(r: Record<string, unknown>): QuestionKind[] {
  const mcq = Number(r.mcq_questions ?? 0);
  const open = Number(r.open_questions ?? 0);
  const kinds: QuestionKind[] = [];
  if (Number(r.questions ?? 0) > mcq + open) kinds.push("truefalse");
  if (mcq > 0) kinds.push("mcq");
  if (open > 0) kinds.push("open");
  return kinds;
}

const toSummary = (r: Record<string, unknown>): QuizSummary => ({
  id: Number(r.id),
  kind: kindsOf(r).length > 1 ? "mixed" : (kindsOf(r)[0] ?? "truefalse"),
  kinds: kindsOf(r),
  course: (r.course as string | null) ?? undefined,
  title: r.title as string,
  description: (r.description as string | null) ?? undefined,
  createdAt: r.created_at as Date,
  ...authorship(r),
  questions: Number(r.questions ?? 0),
  attempts: Number(r.attempts ?? 0),
  open: r.open_attempt_id ? { attemptId: Number(r.open_attempt_id), answered: Number(r.open_answered), total: Number(r.open_total), startedAt: r.open_started_at as Date } : undefined,
  last: r.last_attempt_id ? { attemptId: Number(r.last_attempt_id), score: Number(r.last_score), total: Number(r.last_total), finishedAt: r.last_finished_at as Date, pending: Number(r.last_pending) } : undefined,
  best: r.best_score === null || r.best_score === undefined ? undefined : { score: Number(r.best_score), total: Number(r.best_total) },
});

/** The rank of a question in an attempt: its place in the shuffled order of the attempt, else its place in the quiz. */
const ASKED_POSITION = "coalesce(array_position(a.question_order, q.id), q.position)";

const toQuestion = (r: Record<string, unknown>): Question => ({
  id: Number(r.id),
  quizId: Number(r.quiz_id),
  position: Number(r.asked_position ?? r.position),
  statement: r.statement as string,
  ...(r.options
    ? { options: r.options as string[], correct: (r.correct as number[] | null) ?? [] }
    : r.reference
      ? { reference: r.reference as string, criteria: (r.criteria as string | null) ?? undefined }
      : { answer: Boolean(r.answer) }),
  points: Number(r.points ?? 1),
  explanation: (r.explanation as string | null) ?? undefined,
  source: (r.source as string | null) ?? undefined,
  topic: (r.topic as string | null) ?? undefined,
  chapter: (r.chapter as string | null) ?? undefined,
  section: (r.section as string | null) ?? undefined,
});

const toAttempt = (r: Record<string, unknown>): Attempt => ({
  id: Number(r.id),
  quizId: Number(r.quiz_id),
  mode: r.mode as AttemptMode,
  startedAt: r.started_at as Date,
  finishedAt: (r.finished_at as Date | null) ?? undefined,
  total: Number(r.total),
  answered: Number(r.answered ?? 0),
  score: Number(r.score ?? r.points_sum ?? 0),
  maxScore: Number(r.max_score ?? r.total),
  pending: Number(r.pending ?? 0),
});

export const asked = (q: Question): AskedQuestion => ({
  id: q.id,
  kind: kindOf(q),
  position: q.position,
  statement: q.statement,
  topic: q.topic,
  points: q.points ?? 1,
  ...(q.options ? { options: q.options, multiple: (q.correct?.length ?? 0) > 1 } : {}),
});

/** The points of an answer x; those recorded before questions had points are worth one when correct. */
const ANSWER_POINTS = "coalesce(x.points, CASE WHEN x.correct THEN 1 ELSE 0 END)";
const PENDING = "(SELECT count(*) FROM quiz_answers x WHERE x.attempt_id = a.id AND x.correct IS NULL)::int";

const SUMMARY_COLUMNS = `q.*, ${authorColumns("q")},
  (SELECT count(*) FROM quiz_questions x WHERE x.quiz_id = q.id)::int AS questions,
  (SELECT count(*) FROM quiz_questions x WHERE x.quiz_id = q.id AND x.options IS NOT NULL)::int AS mcq_questions,
  (SELECT count(*) FROM quiz_questions x WHERE x.quiz_id = q.id AND x.options IS NULL AND x.reference IS NOT NULL)::int AS open_questions,
  (SELECT count(*) FROM quiz_attempts a WHERE a.quiz_id = q.id AND a.finished_at IS NOT NULL)::int AS attempts,
  l.id AS last_attempt_id, l.score AS last_score, l.total AS last_total, l.finished_at AS last_finished_at, l.pending AS last_pending,
  o.id AS open_attempt_id, o.total AS open_total, o.started_at AS open_started_at, o.answered AS open_answered,
  b.score AS best_score, b.total AS best_total`;
const SUMMARY_JOINS = `
  LEFT JOIN LATERAL (SELECT id, score, coalesce(max_score, total) AS total, finished_at, ${PENDING} AS pending FROM quiz_attempts a WHERE a.quiz_id = q.id AND a.finished_at IS NOT NULL ORDER BY finished_at DESC LIMIT 1) l ON true
  LEFT JOIN LATERAL (SELECT score, coalesce(max_score, total) AS total FROM quiz_attempts a WHERE a.quiz_id = q.id AND a.finished_at IS NOT NULL AND ${PENDING} = 0 ORDER BY score / greatest(coalesce(max_score, total), 0.01) DESC, finished_at DESC LIMIT 1) b ON true
  LEFT JOIN LATERAL (SELECT * FROM (SELECT a.id, a.total, a.started_at, a.finished_at, (SELECT count(*) FROM quiz_answers x WHERE x.attempt_id = a.id)::int AS answered FROM quiz_attempts a WHERE a.quiz_id = q.id ORDER BY a.started_at DESC, a.id DESC LIMIT 1) z WHERE z.finished_at IS NULL) o ON true`;

export async function listQuizzes(db: Db, course?: string): Promise<QuizSummary[]> {
  const { rows } = await db.query(`SELECT ${SUMMARY_COLUMNS} FROM quizzes q ${SUMMARY_JOINS} WHERE $1::text IS NULL OR lower(q.course) = lower($1) ORDER BY q.created_at DESC`, [course ?? null]);
  return rows.map(toSummary);
}

export async function getQuiz(db: Db, id: number): Promise<(QuizSummary & { questionList: Question[] }) | undefined> {
  const { rows } = await db.query(`SELECT ${SUMMARY_COLUMNS} FROM quizzes q ${SUMMARY_JOINS} WHERE q.id = $1`, [id]);
  if (!rows[0]) return undefined;
  const questions = await db.query("SELECT * FROM quiz_questions WHERE quiz_id = $1 ORDER BY position, id", [id]);
  return { ...toSummary(rows[0]), questionList: questions.rows.map(toQuestion) };
}

function checkQuestion(q: QuestionInput, index: number): QuestionInput {
  const where = `question ${index + 1}`;
  const statement = q.statement?.trim();
  if (!statement || statement.length > 1000) throw new Error(`${where}: statement must be 1 to 1000 characters`);
  const points = q.points ?? 1;
  if (typeof points !== "number" || !(points > 0) || points > MAX_POINTS) throw new Error(`${where}: points must be a number between 0 (excluded) and ${MAX_POINTS}`);
  const reference = q.reference?.trim();
  if ([q.options !== undefined, Boolean(reference), q.answer !== undefined && q.answer !== null].filter(Boolean).length > 1) throw new Error(`${where}: give only one of answer (true/false), options (QCM) and reference (open question)`);
  const common = { points, statement, explanation: q.explanation?.trim() || undefined, source: q.source?.trim() || undefined, topic: q.topic?.trim() || undefined, chapter: q.chapter?.trim() || undefined, section: q.section?.trim() || undefined };
  if (q.options !== undefined) {
    const options = q.options.map((o) => (typeof o === "string" ? o.trim() : ""));
    if (options.length < 2 || options.length > LETTERS.length) throw new Error(`${where}: a QCM has 2 to ${LETTERS.length} options`);
    if (options.some((o) => !o || o.length > 500)) throw new Error(`${where}: every option must be 1 to 500 characters`);
    // Letters (« B ») are accepted too, as in a JSON file written by hand or by the agent.
    const correct = [...new Set((q.correct ?? []).map((c) => (typeof c === "string" ? LETTERS.indexOf((c as string).trim().toUpperCase()) : c)))].sort((a, b) => a - b);
    if (correct.length === 0 || correct.some((i) => !Number.isInteger(i) || i < 0 || i >= options.length)) throw new Error(`${where}: correct must list the indexes (from 0) of the right options`);
    return { ...common, options, correct };
  }
  if (reference) {
    const criteria = q.criteria?.trim() || undefined;
    if (reference.length > 5000 || (criteria?.length ?? 0) > 3000) throw new Error(`${where}: reference is at most 5000 characters, criteria 3000`);
    return { ...common, reference, criteria };
  }
  if (typeof q.answer !== "boolean") throw new Error(`${where}: answer must be true or false, or give options and correct for a QCM, or reference (the expected answer) for an open question`);
  return { ...common, answer: q.answer };
}

/** Creates a quiz, unless similar ones exist and the caller did not say why another is needed (src/app/reuse.ts). */
export async function createQuiz(db: Db, input: { title: string; course?: string; description?: string; reuse?: ReuseClaim }, questions: QuestionInput[]): Promise<QuizSummary & { questionList: Question[] }> {
  const existing = (await listQuizzes(db)).map((q): Existing => ({ ref: `quiz ${q.id}`, title: q.title, course: q.course, author: q.author, mine: q.mine }));
  requireNew("quiz", input, existing, input.reuse, "Read them with list_quizzes: a quiz can be started again by anyone (start_quiz).");
  if (!input.title.trim()) throw new Error("title is required");
  if (questions.length === 0) throw new Error("a quiz needs at least one question");
  const checked = questions.map(checkQuestion);
  const { rows } = await db.query("INSERT INTO quizzes (title, course, description) VALUES ($1, $2, $3) RETURNING id", [input.title.trim(), input.course?.trim() || null, input.description?.trim() || null]);
  const id = Number(rows[0].id);
  for (const [i, q] of checked.entries()) {
    await db.query("INSERT INTO quiz_questions (quiz_id, position, statement, answer, explanation, source, topic, chapter, section, options, correct, reference, criteria, points) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)", [
      id,
      i + 1,
      q.statement,
      q.answer ?? null,
      q.explanation ?? null,
      q.source ?? null,
      q.topic ?? null,
      q.chapter ?? null,
      q.section ?? null,
      q.options ?? null,
      q.correct ?? null,
      q.reference ?? null,
      q.criteria ?? null,
      q.points ?? 1,
    ]);
  }
  return (await getQuiz(db, id))!;
}

/** An answer of the last finished attempt of a quiz, with what the question says about its chapter: the profile's input. */
export interface QuizAnswer {
  course?: string;
  quizId: number;
  chapter?: string;
  section?: string;
  topic?: string;
  statement: string;
  source?: string;
  correct: boolean;
  /** The part of the points obtained, 0 to 1 (an open answer can be partly right). */
  credit?: number;
}

/** The answers of the last finished attempt of every quiz (of a course), so that retaking a quiz replaces its weight in the profile (open answers once graded); with since, the last attempt finished from then on. */
export async function latestQuizAnswers(db: Db, course?: string, since?: Date): Promise<QuizAnswer[]> {
  const { rows } = await db.query(
    `SELECT z.course, z.id AS quiz_id, q.chapter, q.section, q.topic, q.statement, q.source, x.correct, least(1, ${ANSWER_POINTS} / q.points) AS credit
     FROM quizzes z
     JOIN LATERAL (SELECT id FROM quiz_attempts a WHERE a.quiz_id = z.id AND a.finished_at IS NOT NULL AND ($2::timestamptz IS NULL OR a.finished_at >= $2) ORDER BY finished_at DESC LIMIT 1) l ON true
     JOIN quiz_answers x ON x.attempt_id = l.id AND x.correct IS NOT NULL
     JOIN quiz_questions q ON q.id = x.question_id
     WHERE $1::text IS NULL OR lower(z.course) = lower($1)`,
    [course ?? null, since ?? null],
  );
  return rows.map((r) => ({
    course: (r.course as string | null) ?? undefined,
    quizId: Number(r.quiz_id),
    chapter: (r.chapter as string | null) ?? undefined,
    section: (r.section as string | null) ?? undefined,
    topic: (r.topic as string | null) ?? undefined,
    statement: r.statement as string,
    source: (r.source as string | null) ?? undefined,
    correct: Boolean(r.correct),
    credit: Number(r.credit),
  }));
}

export async function deleteQuiz(db: Db, id: number): Promise<boolean> {
  requireAdminToDelete("a quiz");
  if (!(await requireEditable(db, "quizzes", id))) return false;
  const { rowCount } = await db.query("DELETE FROM quizzes WHERE id = $1", [id]);
  return (rowCount ?? 0) > 0;
}

const ATTEMPT_COLUMNS = `a.*, (SELECT count(*) FROM quiz_answers x WHERE x.attempt_id = a.id)::int AS answered,
  (SELECT coalesce(sum(${ANSWER_POINTS}), 0) FROM quiz_answers x WHERE x.attempt_id = a.id) AS points_sum, ${PENDING} AS pending`;

export async function getAttempt(db: Db, id: number): Promise<Attempt | undefined> {
  const { rows } = await db.query(`SELECT ${ATTEMPT_COLUMNS} FROM quiz_attempts a WHERE a.id = $1`, [id]);
  return rows[0] ? toAttempt(rows[0]) : undefined;
}

/** The first question of the attempt not answered yet, in the order of the attempt. */
async function nextQuestion(db: Db, attemptId: number): Promise<Question | undefined> {
  const { rows } = await db.query(
    `SELECT q.*, ${ASKED_POSITION} AS asked_position FROM quiz_questions q JOIN quiz_attempts a ON a.quiz_id = q.quiz_id
     WHERE a.id = $1 AND NOT EXISTS (SELECT 1 FROM quiz_answers x WHERE x.attempt_id = a.id AND x.question_id = q.id)
     ORDER BY ${ASKED_POSITION}, q.id LIMIT 1`,
    [attemptId],
  );
  return rows[0] ? toQuestion(rows[0]) : undefined;
}

export interface Progress {
  attempt: Attempt;
  next?: AskedQuestion;
  /** Present once the last question is answered: the attempt is finished. */
  result?: AttemptResult;
}

/** A copy of the list in a random order (Fisher-Yates). */
function shuffled<T>(list: T[]): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Starts an attempt, asking the questions in the quiz order or, with `shuffle`, in a random order kept for the attempt. */
export async function startAttempt(db: Db, quizId: number, mode: AttemptMode = "web", options: { shuffle?: boolean } = {}): Promise<Progress> {
  const quiz = await getQuiz(db, quizId);
  if (!quiz) throw new Error(`No quiz ${quizId}`);
  const questions = options.shuffle ? shuffled(quiz.questionList) : quiz.questionList;
  const { rows } = await db.query("INSERT INTO quiz_attempts (quiz_id, mode, total, question_order, max_score) VALUES ($1, $2, $3, $4, $5) RETURNING id", [
    quizId,
    mode,
    questions.length,
    options.shuffle ? questions.map((q) => q.id) : null,
    questions.reduce((sum, q) => sum + (q.points ?? 1), 0),
  ]);
  const attempt = (await getAttempt(db, Number(rows[0].id)))!;
  await recordActivity(db, { state: "in_progress", refs: [`quiz:${quizId}`], evidence: `attempt:${attempt.id}` });
  return { attempt, next: asked({ ...questions[0], position: 1 }) };
}

/** An answer as stored: checked against its question, and graded unless it is an open one. */
interface GradedAnswer {
  answer: boolean | null;
  choice: number[] | null;
  text: string | null;
  /** Null for an open answer: the agent grades it. */
  correct: boolean | null;
  points: number | null;
}

function gradeAnswer(question: Question, answer: QuizAnswerValue): GradedAnswer {
  const points = (correct: boolean) => (correct ? (question.points ?? 1) : 0);
  switch (kindOf(question)) {
    case "mcq": {
      if (!Array.isArray(answer)) throw new Error(`Question ${question.id} is a QCM: answer with the chosen options`);
      const choice = [...new Set(answer)].sort((a, b) => a - b);
      if (choice.length === 0 || choice.some((i) => !Number.isInteger(i) || i < 0 || i >= question.options!.length)) throw new Error(`Question ${question.id} has options ${lettersOf(question.options!.map((_, i) => i))}`);
      const expected = question.correct ?? [];
      const correct = choice.length === expected.length && choice.every((c, i) => c === expected[i]);
      return { answer: null, choice, text: null, correct, points: points(correct) };
    }
    case "open": {
      if (typeof answer !== "string") throw new Error(`Question ${question.id} is an open question: answer with a text`);
      // A null byte cannot be stored; the rest is kept as written.
      const text = answer.replace(/\u0000/g, "");
      if (!text.trim() || text.length > MAX_OPEN_ANSWER) throw new Error(`Question ${question.id}: the answer must be 1 to ${MAX_OPEN_ANSWER} characters`);
      return { answer: null, choice: null, text, correct: null, points: null };
    }
    default: {
      if (typeof answer !== "boolean") throw new Error(`Question ${question.id} is true or false`);
      const correct = question.answer === answer;
      return { answer, choice: null, text: null, correct, points: points(correct) };
    }
  }
}

async function questionOfAttempt(db: Db, attemptId: number, questionId: number): Promise<Question> {
  const { rows } = await db.query(`SELECT q.*, ${ASKED_POSITION} AS asked_position FROM quiz_questions q JOIN quiz_attempts a ON a.quiz_id = q.quiz_id WHERE a.id = $1 AND q.id = $2`, [attemptId, questionId]);
  if (!rows[0]) throw new Error(`No question ${questionId} in this quiz`);
  return toQuestion(rows[0]);
}

async function openAttempt(db: Db, attemptId: number): Promise<Attempt> {
  const attempt = await getAttempt(db, attemptId);
  if (!attempt) throw new Error(`No attempt ${attemptId}`);
  if (attempt.finishedAt) throw new Error("This attempt is finished");
  return attempt;
}

/**
 * Records an answer for good and gives the next question (voice, terminal): true/false, the chosen options of a QCM
 * (right when exactly the right options are chosen) or the text of an open question, graded later by the agent
 * (`correct` is then undefined); `questionId` defaults to the next unanswered question (the voice flow never repeats
 * ids). The last answer finishes the attempt.
 */
export async function answerQuestion(
  db: Db,
  attemptId: number,
  answer: QuizAnswerValue,
  questionId?: number,
): Promise<Progress & { correct?: boolean; expected?: boolean; expectedChoice?: number[]; explanation?: string }> {
  await openAttempt(db, attemptId);
  const question = questionId === undefined ? await nextQuestion(db, attemptId) : await questionOfAttempt(db, attemptId, questionId);
  if (!question) throw new Error("Every question is answered");
  const g = gradeAnswer(question, answer);
  const { rowCount } = await db.query("INSERT INTO quiz_answers (attempt_id, question_id, answer, choice, text_answer, correct, points) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING", [attemptId, question.id, g.answer, g.choice, g.text, g.correct, g.points]);
  if ((rowCount ?? 0) === 0) throw new Error(`Question ${question.id} is already answered in this attempt`);
  const next = await nextQuestion(db, attemptId);
  const progress: Progress = { attempt: (await getAttempt(db, attemptId))!, next: next ? asked(next) : undefined };
  if (!next) progress.result = await finishAttempt(db, attemptId);
  return { ...progress, correct: g.correct ?? undefined, expected: question.answer, expectedChoice: question.correct, explanation: question.explanation };
}

/** An attempt as the web app plays it: every question without its answer, what was answered so far, where it was left. */
export interface PlayState {
  attempt: Pick<Attempt, "id" | "quizId" | "mode" | "startedAt" | "finishedAt" | "total" | "answered" | "maxScore">;
  quiz: { id: number; title: string; course?: string };
  questions: (AskedQuestion & { value?: QuizAnswerValue })[];
  /** The question the attempt was left on. */
  currentQuestion?: number;
  /** Questions marked to look at again. */
  flagged: number[];
}

export async function playState(db: Db, attemptId: number): Promise<PlayState | undefined> {
  const { rows: attempts } = await db.query(`SELECT ${ATTEMPT_COLUMNS}, z.title, z.course FROM quiz_attempts a JOIN quizzes z ON z.id = a.quiz_id WHERE a.id = $1`, [attemptId]);
  if (!attempts[0]) return undefined;
  const r = attempts[0];
  const { id, quizId, mode, startedAt, finishedAt, total, answered, maxScore } = toAttempt(r);
  const { rows } = await db.query(
    `SELECT q.*, ${ASKED_POSITION} AS asked_position, x.answer AS given, x.choice, x.text_answer, x.attempt_id IS NOT NULL AS answered
     FROM quiz_questions q JOIN quiz_attempts a ON a.id = $1 LEFT JOIN quiz_answers x ON x.question_id = q.id AND x.attempt_id = a.id
     WHERE q.quiz_id = a.quiz_id ORDER BY ${ASKED_POSITION}, q.id`,
    [attemptId],
  );
  return {
    attempt: { id, quizId, mode, startedAt, finishedAt, total, answered, maxScore },
    quiz: { id: quizId, title: r.title as string, course: (r.course as string | null) ?? undefined },
    questions: rows.map((x) => ({ ...asked(toQuestion(x)), value: x.answered ? ((x.choice ?? x.text_answer ?? x.given ?? undefined) as QuizAnswerValue | undefined) : undefined })),
    currentQuestion: r.current_question === null ? undefined : Number(r.current_question),
    flagged: (r.flagged as number[] | null) ?? [],
  };
}

/** Saves, changes or (null, an empty text or no option) removes an answer while the attempt is not submitted; says nothing about its correctness. */
export async function saveAnswer(db: Db, attemptId: number, questionId: number, answer: QuizAnswerValue | null): Promise<{ answered: number }> {
  await openAttempt(db, attemptId);
  const question = await questionOfAttempt(db, attemptId, questionId);
  const empty = answer === null || (typeof answer === "string" && !answer.trim()) || (Array.isArray(answer) && answer.length === 0);
  if (empty) await db.query("DELETE FROM quiz_answers WHERE attempt_id = $1 AND question_id = $2 AND EXISTS (SELECT 1 FROM quiz_attempts a WHERE a.id = $1 AND a.finished_at IS NULL)", [attemptId, questionId]);
  else {
    const g = gradeAnswer(question, answer);
    const { rowCount } = await db.query(
      `INSERT INTO quiz_answers (attempt_id, question_id, answer, choice, text_answer, correct, points)
       SELECT a.id, $2, $3, $4, $5, $6, $7 FROM quiz_attempts a WHERE a.id = $1 AND a.finished_at IS NULL
       ON CONFLICT (attempt_id, question_id) DO UPDATE SET answer = excluded.answer, choice = excluded.choice, text_answer = excluded.text_answer,
         correct = excluded.correct, points = excluded.points, answered_at = now()`,
      [attemptId, questionId, g.answer, g.choice, g.text, g.correct, g.points],
    );
    if ((rowCount ?? 0) === 0) throw new Error("This attempt is finished");
  }
  return { answered: (await getAttempt(db, attemptId))!.answered };
}

/** Remembers where an attempt was left and the questions marked to look at again. */
export async function savePlace(db: Db, attemptId: number, place: { currentQuestion?: number; flagged?: number[] }): Promise<void> {
  const attempt = await openAttempt(db, attemptId);
  const { rows } = await db.query("SELECT id FROM quiz_questions WHERE quiz_id = $1", [attempt.quizId]);
  const ids = new Set(rows.map((q) => Number(q.id)));
  for (const id of [...(place.flagged ?? []), ...(place.currentQuestion === undefined ? [] : [place.currentQuestion])]) if (!ids.has(id)) throw new Error(`No question ${id} in this quiz`);
  await db.query("UPDATE quiz_attempts SET current_question = coalesce($2, current_question), flagged = coalesce($3, flagged) WHERE id = $1", [attemptId, place.currentQuestion ?? null, place.flagged ? [...new Set(place.flagged)] : null]);
}

/** Drops an attempt that was not submitted; a finished one is kept. */
export async function abandonAttempt(db: Db, attemptId: number): Promise<boolean> {
  const { rowCount } = await db.query("DELETE FROM quiz_attempts WHERE id = $1 AND finished_at IS NULL", [attemptId]);
  if (rowCount) await releaseEvidence(db, `attempt:${attemptId}`);
  return (rowCount ?? 0) > 0;
}

/** Closes an attempt (unanswered questions count as wrong; open answers wait for the agent's grade) and gives the result. */
export async function finishAttempt(db: Db, attemptId: number): Promise<AttemptResult> {
  await db.query(
    `UPDATE quiz_attempts SET finished_at = coalesce(finished_at, now()), score = (SELECT coalesce(sum(${ANSWER_POINTS}), 0) FROM quiz_answers x WHERE x.attempt_id = $1) WHERE id = $1`,
    [attemptId],
  );
  const result = await attemptResult(db, attemptId);
  if (!result) throw new Error(`No attempt ${attemptId}`);
  await recordActivity(db, { state: result.attempt.pending ? "submitted" : "done", refs: [`quiz:${result.quiz.id}`], evidence: `attempt:${attemptId}` });
  return result;
}

export async function attemptResult(db: Db, attemptId: number): Promise<AttemptResult | undefined> {
  const attempt = await getAttempt(db, attemptId);
  if (!attempt) return undefined;
  const { rows: quizRows } = await db.query("SELECT id, title, course FROM quizzes WHERE id = $1", [attempt.quizId]);
  const { rows } = await db.query(
    `SELECT q.id, ${ASKED_POSITION} AS position, q.statement, q.answer AS expected, q.options, q.correct AS expected_choice, q.explanation, q.source, q.topic,
            q.reference, q.criteria, q.points AS max_points, x.answer, x.choice, x.text_answer, x.grading, x.correct, ${ANSWER_POINTS} AS points, x.attempt_id IS NOT NULL AS answered
     FROM quiz_questions q JOIN quiz_attempts a ON a.id = $1 LEFT JOIN quiz_answers x ON x.question_id = q.id AND x.attempt_id = a.id
     WHERE q.quiz_id = a.quiz_id ORDER BY ${ASKED_POSITION}, q.id`,
    [attemptId],
  );
  const answers: AnswerRecord[] = rows.map((r) => ({
    questionId: Number(r.id),
    kind: kindOf(r),
    position: Number(r.position),
    statement: r.statement as string,
    ...(r.options
      ? { options: r.options as string[], expectedChoice: (r.expected_choice as number[] | null) ?? [], choice: r.answered ? ((r.choice as number[] | null) ?? []) : undefined }
      : r.reference
        ? { text: (r.text_answer as string | null) ?? undefined, reference: r.reference as string, criteria: (r.criteria as string | null) ?? undefined, grading: (r.grading as Grading | null) ?? undefined }
        : { expected: Boolean(r.expected), answer: r.answer === null || r.answer === undefined ? undefined : Boolean(r.answer) }),
    pending: Boolean(r.answered) && r.correct === null,
    points: Number(r.points ?? 0),
    maxPoints: Number(r.max_points ?? 1),
    correct: Boolean(r.correct),
    explanation: (r.explanation as string | null) ?? undefined,
    source: (r.source as string | null) ?? undefined,
    topic: (r.topic as string | null) ?? undefined,
  }));
  return {
    attempt,
    quiz: { id: Number(quizRows[0].id), title: quizRows[0].title as string, course: (quizRows[0].course as string | null) ?? undefined },
    answers,
    mistakes: answers.filter((a) => !a.correct && !a.pending),
  };
}

export async function listAttempts(db: Db, quizId: number): Promise<Attempt[]> {
  const { rows } = await db.query(`SELECT ${ATTEMPT_COLUMNS} FROM quiz_attempts a WHERE a.quiz_id = $1 ORDER BY a.started_at DESC`, [quizId]);
  return rows.map(toAttempt);
}

/** The submitted attempts with open answers waiting for their grade, oldest first; with an id, that attempt only. */
export async function pendingGradings(db: Db, attemptId?: number): Promise<AttemptResult[]> {
  const { rows } = await db.query(`SELECT a.id FROM quiz_attempts a WHERE a.finished_at IS NOT NULL AND ${PENDING} > 0 AND ($1::int IS NULL OR a.id = $1) ORDER BY a.finished_at`, [attemptId ?? null]);
  const results: AttemptResult[] = [];
  for (const r of rows) results.push((await attemptResult(db, Number(r.id)))!);
  return results;
}

/**
 * Records the agent's grades of the open answers of a submitted attempt (again to change one) and updates its score;
 * only open answers can be graded, the others were by the code. Tells the student once nothing waits any more.
 */
export async function gradeAttempt(db: Db, attemptId: number, grades: GradeInput[]): Promise<AttemptResult> {
  const before = await attemptResult(db, attemptId);
  if (!before) throw new Error(`No attempt ${attemptId}`);
  if (!before.attempt.finishedAt) throw new Error("This attempt is not submitted yet");
  if (grades.length === 0) throw new Error("no grade given");
  // All checked before any is written.
  const checked = grades.map((g) => {
    const answer = before.answers.find((a) => a.questionId === g.questionId);
    if (!answer) throw new Error(`No question ${g.questionId} in this quiz`);
    if (answer.kind !== "open") throw new Error(`Question ${g.questionId} is graded by the code, not by the agent`);
    if (answer.text === undefined) throw new Error(`Question ${g.questionId} was not answered: it has no point and needs no grade`);
    if (typeof g.points !== "number" || !(g.points >= 0) || g.points > answer.maxPoints) throw new Error(`Question ${g.questionId}: points must be between 0 and ${answer.maxPoints}`);
    const feedback = g.feedback?.trim();
    if (!feedback || feedback.length > 5000 || (g.strengths?.length ?? 0) > 5000) throw new Error(`Question ${g.questionId}: feedback is required (strengths and feedback at most 5000 characters)`);
    return { questionId: g.questionId, points: g.points, correct: g.points >= answer.maxPoints, grading: { feedback, strengths: g.strengths?.trim() || undefined } satisfies Grading };
  });
  for (const g of checked) await db.query("UPDATE quiz_answers SET points = $3, correct = $4, grading = $5 WHERE attempt_id = $1 AND question_id = $2", [attemptId, g.questionId, g.points, g.correct, JSON.stringify(g.grading)]);
  const result = await finishAttempt(db, attemptId);
  if (before.attempt.pending > 0 && result.attempt.pending === 0) {
    notify(currentIdentity()?.id, { kind: "correction", title: "Votre quiz est corrigé", body: `${[result.quiz.course, result.quiz.title].filter(Boolean).join(" · ")} : ${formatPoints(result.attempt.score)}/${formatPoints(result.attempt.maxScore)}`, url: `/quiz/attempts/${attemptId}`, tag: `quiz-${attemptId}` });
  }
  return result;
}

/** The open answers of an attempt as the agent reads them to grade them. */
export function gradingText(result: { attempt: Pick<Attempt, "id">; quiz: { title: string; course?: string }; answers: (Pick<AnswerRecord, "questionId" | "position" | "statement" | "text" | "reference" | "criteria" | "explanation" | "source" | "maxPoints" | "pending">)[] }): string {
  const lines = [`Attempt ${result.attempt.id} · ${result.quiz.course ? `${result.quiz.course} · ` : ""}${result.quiz.title}`];
  for (const a of result.answers.filter((x) => x.pending)) {
    lines.push("", `## Question ${a.position} (question_id ${a.questionId}), ${formatPoints(a.maxPoints)} point(s)`, a.statement, "", `Expected: ${a.reference}`);
    if (a.criteria) lines.push(`Criteria: ${a.criteria}`);
    if (a.explanation) lines.push(`Explanation: ${a.explanation}`);
    if (a.source) lines.push(`Source: ${a.source}`);
    lines.push("", "<student_answer>", a.text ?? "", "</student_answer>");
  }
  return lines.join("\n");
}

type SpokenAnswer = Pick<AnswerRecord, "kind" | "position" | "statement" | "expected" | "answer" | "options" | "expectedChoice" | "choice" | "text" | "reference" | "grading" | "points" | "maxPoints" | "explanation" | "source">;

/** The right answer of a mistake as a sentence: « est faux », « la bonne réponse est B : … », or the grade of an open answer. */
export function rightAnswer(m: SpokenAnswer): string {
  if (m.kind === "open") return `« ${m.statement} » : ${m.text === undefined ? "sans réponse" : `${formatPoints(m.points)} sur ${formatPoints(m.maxPoints)}`}. ${m.grading ? `${m.grading.feedback} ` : ""}Réponse attendue : ${m.reference}`;
  if (!m.options) return `« ${m.statement} » est ${m.expected ? "vrai" : "faux"}${m.answer === undefined ? " (sans réponse)" : ""}.`;
  const right = m.expectedChoice ?? [];
  const said = m.choice === undefined ? "sans réponse" : `répondu ${lettersOf(m.choice)}`;
  return `« ${m.statement} » : ${right.length > 1 ? "les bonnes réponses sont" : "la bonne réponse est"} ${right.map((i) => `${LETTERS[i]}, « ${m.options![i]} »`).join(", et ")} (${said}).`;
}

/** A result as a few spoken lines: the score, then each mistake with the right answer and why. */
export function speakResult(result: { attempt: { score: number; maxScore: number; pending: number }; mistakes: SpokenAnswer[] }): string {
  const { attempt, mistakes } = result;
  const lines = [`Score : ${formatPoints(attempt.score)} sur ${formatPoints(attempt.maxScore)}.`];
  if (attempt.pending > 0) lines.push(`Score provisoire : ${attempt.pending} réponse${attempt.pending > 1 ? "s" : ""} ouverte${attempt.pending > 1 ? "s" : ""} à corriger.`);
  if (mistakes.length === 0) lines.push(attempt.pending > 0 ? "Aucune erreur pour l'instant." : "Aucune erreur.");
  else {
    lines.push(`${mistakes.length} erreur${mistakes.length > 1 ? "s" : ""} :`);
    for (const m of mistakes) lines.push(`${m.position}. ${rightAnswer(m)}${m.explanation ? ` ${m.explanation}` : ""}${m.source ? ` (${m.source})` : ""}`);
  }
  return lines.join("\n");
}
