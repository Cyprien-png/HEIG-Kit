import { type AttemptMode, type GradeInput, LETTERS, MAX_OPEN_ANSWER, type QuestionInput, type QuizAnswerValue, abandonAttempt, answerQuestion, attemptResult, createQuiz, deleteQuiz, finishAttempt, getQuiz, gradeAttempt, listAttempts, listQuizzes, pendingGradings, playState, saveAnswer, savePlace, startAttempt } from "../../app/quizzes.js";
import { reuseClaim } from "../../app/reuse.js";
import type { App } from "../app.js";
import type { Router } from "./router.js";
import { HttpError, intParam, readJson, rethrowRefusal, stringField } from "./util.js";

const MAX_QUESTIONS = 200;
const MODES: AttemptMode[] = ["web", "voice", "cli"];

/** Indexes from 0, or letters (« B ») as the agent and the student name the options. */
function choiceFrom(value: unknown, count: number, where: string): number[] {
  if (!Array.isArray(value) || value.length === 0) throw new HttpError(400, `${where}: give the chosen options as a list`);
  return value.map((v) => {
    const index = typeof v === "number" ? v : typeof v === "string" && /^[A-Ha-h]$/.test(v.trim()) ? LETTERS.indexOf(v.trim().toUpperCase()) : Number.NaN;
    if (!Number.isInteger(index) || index < 0 || index >= count) throw new HttpError(400, `${where}: ${JSON.stringify(v)} is not one of the options`);
    return index;
  });
}

function questionFrom(value: unknown, index: number): QuestionInput {
  const where = `question ${index + 1}`;
  if (!value || typeof value !== "object") throw new HttpError(400, `${where} must be an object`);
  const body = value as Record<string, unknown>;
  let kind: Pick<QuestionInput, "answer" | "options" | "correct" | "reference" | "criteria">;
  if (body.options !== undefined) {
    if (!Array.isArray(body.options) || body.options.some((o) => typeof o !== "string")) throw new HttpError(400, `${where}: options must be a list of texts`);
    kind = { options: body.options as string[], correct: choiceFrom(body.correct, body.options.length, where) };
  } else if (body.reference !== undefined && body.reference !== null) {
    kind = { reference: stringField(body, "reference", { max: 5000 }), criteria: stringField(body, "criteria", { optional: true, max: 3000 }) };
  } else {
    if (typeof body.answer !== "boolean") throw new HttpError(400, `${where}: answer must be true or false, or give options and correct for a QCM, or reference for an open question`);
    kind = { answer: body.answer };
  }
  if (body.points !== undefined && body.points !== null && typeof body.points !== "number") throw new HttpError(400, `${where}: points must be a number`);
  return {
    points: (body.points as number | null | undefined) ?? undefined,
    statement: stringField(body, "statement", { max: 1000 })!,
    ...kind,
    explanation: stringField(body, "explanation", { optional: true, max: 2000 }),
    source: stringField(body, "source", { optional: true, max: 300 }),
    topic: stringField(body, "topic", { optional: true, max: 100 }),
    chapter: stringField(body, "chapter", { optional: true, max: 200 }),
    section: stringField(body, "section", { optional: true, max: 200 }),
  };
}

/** The answer of a request: answer (true/false), choice (indexes from 0) or text. */
function answerFrom(body: Record<string, unknown>): QuizAnswerValue | undefined {
  if (typeof body.answer === "boolean") return body.answer;
  if (Array.isArray(body.choice) && body.choice.length <= LETTERS.length && body.choice.every((c) => Number.isInteger(c))) return body.choice as number[];
  if (typeof body.text === "string") {
    if (body.text.length > MAX_OPEN_ANSWER) throw new HttpError(400, `the answer must be at most ${MAX_OPEN_ANSWER} characters`);
    return body.text;
  }
  return undefined;
}

function gradeFrom(value: unknown): GradeInput {
  const body = (value ?? {}) as Record<string, unknown>;
  if (!Number.isInteger(body.questionId) || typeof body.points !== "number") throw new HttpError(400, "each grade has questionId and points");
  return { questionId: body.questionId as number, points: body.points, feedback: stringField(body, "feedback", { max: 5000 })!, strengths: stringField(body, "strengths", { optional: true, max: 5000 }) };
}

/** Domain errors as HTTP answers. */
async function domain<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    rethrowRefusal(error);
    const message = error instanceof Error ? error.message : String(error);
    throw new HttpError(/^No (quiz|attempt|question)/.test(message) ? 404 : 400, message);
  }
}

export function registerQuizRoutes(router: Router, app: App): void {
  router.get("/api/quizzes", async ({ url }) => ({ quizzes: await listQuizzes(app.db, url.searchParams.get("course") ?? undefined) }));

  router.post("/api/quizzes", async ({ req }) => {
    const body = await readJson(req);
    const questions = Array.isArray(body.questions) ? body.questions : [];
    if (questions.length === 0 || questions.length > MAX_QUESTIONS) throw new HttpError(400, `between 1 and ${MAX_QUESTIONS} questions`);
    return domain(() =>
      createQuiz(
        app.db,
        { title: stringField(body, "title", { max: 200 })!, course: stringField(body, "course", { optional: true, max: 40 }), description: stringField(body, "description", { optional: true, max: 2000 }), reuse: reuseClaim(body.checked, body.new_because) },
        questions.map(questionFrom),
      ),
    );
  });

  router.get("/api/quizzes/:id", async ({ params }) => {
    const quiz = await getQuiz(app.db, intParam(params.id, "id"));
    if (!quiz) throw new HttpError(404, "no such quiz");
    return quiz;
  });

  router.delete("/api/quizzes/:id", async ({ params }) => {
    if (!(await deleteQuiz(app.db, intParam(params.id, "id")))) throw new HttpError(404, "no such quiz");
    return undefined;
  });

  router.get("/api/quizzes/:id/attempts", async ({ params }) => ({ attempts: await listAttempts(app.db, intParam(params.id, "id")) }));

  router.post("/api/quizzes/:id/attempts", async ({ req, params }) => {
    const body = await readJson(req);
    const mode = stringField(body, "mode", { optional: true }) ?? "web";
    if (!MODES.includes(mode as AttemptMode)) throw new HttpError(400, `mode must be one of ${MODES.join(", ")}`);
    if (body.shuffle !== undefined && typeof body.shuffle !== "boolean") throw new HttpError(400, "shuffle must be true or false");
    return domain(() => startAttempt(app.db, intParam(params.id, "id"), mode as AttemptMode, { shuffle: body.shuffle === true }));
  });

  router.get("/api/quiz-attempts/:id", async ({ params }) => {
    const result = await attemptResult(app.db, intParam(params.id, "id"));
    if (!result) throw new HttpError(404, "no such attempt");
    return result;
  });

  router.post("/api/quiz-attempts/:id/answers", async ({ req, params }) => {
    const body = await readJson(req);
    const answer = answerFrom(body);
    if (answer === undefined) throw new HttpError(400, "answer must be true or false, choice the list of the chosen options (indexes from 0), or text the answer to an open question");
    const questionId = body.questionId === undefined ? undefined : intParam(String(body.questionId), "questionId");
    return domain(() => answerQuestion(app.db, intParam(params.id, "id"), answer, questionId));
  });

  router.post("/api/quiz-attempts/:id/finish", async ({ params }) => domain(() => finishAttempt(app.db, intParam(params.id, "id"))));

  // Playing on the web app: every question at once, answers saved as they are given and changed until the attempt is submitted.
  router.get("/api/quiz-attempts/:id/play", async ({ params }) => {
    const state = await playState(app.db, intParam(params.id, "id"));
    if (!state) throw new HttpError(404, "no such attempt");
    return state;
  });

  router.put("/api/quiz-attempts/:id/answers/:question", async ({ req, params }) => {
    const answer = answerFrom(await readJson(req));
    return domain(() => saveAnswer(app.db, intParam(params.id, "id"), intParam(params.question, "question"), answer ?? null));
  });

  router.put("/api/quiz-attempts/:id/place", async ({ req, params }) => {
    const body = await readJson(req);
    if (body.currentQuestion !== undefined && !Number.isInteger(body.currentQuestion)) throw new HttpError(400, "currentQuestion must be the id of a question");
    if (body.flagged !== undefined && (!Array.isArray(body.flagged) || body.flagged.length > MAX_QUESTIONS || body.flagged.some((f) => !Number.isInteger(f)))) throw new HttpError(400, "flagged must be a list of ids of questions");
    await domain(() => savePlace(app.db, intParam(params.id, "id"), { currentQuestion: body.currentQuestion as number | undefined, flagged: body.flagged as number[] | undefined }));
    return undefined;
  });

  router.delete("/api/quiz-attempts/:id", async ({ params }) => {
    if (!(await abandonAttempt(app.db, intParam(params.id, "id")))) throw new HttpError(404, "no such attempt in progress");
    return undefined;
  });

  // The open answers, graded by the agent.
  router.get("/api/quiz-gradings", async ({ url }) => {
    const attempt = url.searchParams.get("attempt");
    return { attempts: await pendingGradings(app.db, attempt === null ? undefined : intParam(attempt, "attempt")) };
  });

  router.post("/api/quiz-attempts/:id/grades", async ({ req, params }) => {
    const body = await readJson(req);
    const grades = Array.isArray(body.grades) ? body.grades : [];
    if (grades.length === 0 || grades.length > MAX_QUESTIONS) throw new HttpError(400, "grades is the list of the grades");
    return domain(() => gradeAttempt(app.db, intParam(params.id, "id"), grades.map(gradeFrom)));
  });
}
