/**
 * Revision plans (« plannings de révision », docs/app.md): a period cut in days, each with activities to do in order
 * (a video, cards, a quiz, a sheet to hand in…). Agents write them, the student follows them on the web app, and the
 * status moves with the work (src/app/revisiontrack.ts). A plan bends: days off, days kept to look at the plan again,
 * and a programme that slides over the days left.
 */
import { isoDate } from "../dates.js";
import type pg from "pg";
import { type Db, transaction } from "../rag/db.js";
import type { CorrectionResult } from "./corrections.js";
import { examScore } from "./exams.js";
import { annotatedLibrary, findLibraryItem, libraryItemKey } from "./library.js";
import { findPastExam, listPastExamsOnDisk } from "./pastexams.js";

export const ITEM_KINDS = ["video", "reading", "exercise", "cards", "quiz", "exam", "review", "task"] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];
export const ITEM_STATUSES = ["todo", "in_progress", "submitted", "done", "skipped"] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];
export const DAY_KINDS = ["work", "off", "review"] as const;
export type DayKind = (typeof DAY_KINDS)[number];
/** What the student says of an activity: understood, shaky, not understood. */
export const FEELINGS = ["ok", "shaky", "lost"] as const;
export type Feeling = (typeof FEELINGS)[number];
/**
 * What becomes of the open activities of a day that closes: `shift` slides the whole programme from that day on,
 * `next` sends them to the next available day, `keep` leaves everything in place.
 */
export const MOVE_MODES = ["shift", "next", "keep"] as const;
export type MoveMode = (typeof MOVE_MODES)[number];

const MAX_DAYS = 370;
const MAX_ITEMS = 1000;

/** What each kind of activity opens. */
const REFS: Record<ItemKind, string[]> = {
  video: ["video"],
  reading: ["document", "course"],
  exercise: ["document", "course", "exam"],
  cards: ["deck"],
  quiz: ["quiz"],
  exam: ["document", "exam"],
  review: ["document", "course", "video"],
  task: ["document", "course", "video", "exam", "deck", "quiz"],
};

export interface PlanProgress {
  /** Activities, those set aside left out. */
  total: number;
  done: number;
  /** Handed in, waiting for a correction or a grade: the student's part is done. */
  submitted: number;
  /** Still open on a day that is over. */
  late: number;
  todayTotal: number;
  todayDone: number;
}

export interface RevisionPlan {
  id: number;
  title: string;
  description?: string;
  /** Days as YYYY-MM-DD, both included. */
  startsOn: string;
  endsOn: string;
  archived: boolean;
  createdAt: Date;
  updatedAt: Date;
  progress: PlanProgress;
}

/** What the work tied to an activity gave. */
export interface ItemOutcome {
  kind: "quiz" | "correction" | "copy" | "cards";
  state: "open" | "pending" | "done";
  /** In French, ready to show: « 7/10 », « note 4.8 ». */
  label: string;
  /** 0 to 1, when there is a score. */
  ratio?: number;
  /** Its page on the web app. */
  href: string;
}

export interface RevisionItem {
  id: number;
  planId: number;
  day: string;
  position: number;
  kind: ItemKind;
  title: string;
  instructions?: string;
  course?: string;
  ref?: string;
  /** What `ref` names; `missing` once it was deleted. */
  resource?: { title: string; href?: string; missing?: boolean };
  minutes?: number;
  status: ItemStatus;
  startedAt?: Date;
  doneAt?: Date;
  outcome?: ItemOutcome;
  feeling?: Feeling;
  comment?: string;
}

export interface RevisionDay {
  day: string;
  kind: DayKind;
  title?: string;
  note?: string;
  minutes: number;
  items: RevisionItem[];
}

export interface RevisionPlanDetail extends RevisionPlan {
  today: string;
  days: RevisionDay[];
}

export interface DayInput {
  day: string;
  kind?: DayKind;
  title?: string;
  note?: string;
}

export interface ItemInput {
  day: string;
  kind: ItemKind;
  title: string;
  instructions?: string;
  course?: string;
  ref?: string;
  minutes?: number;
  /** Rank in the day, from 1; at the end by default. */
  position?: number;
}

export interface ItemPatch {
  id: number;
  day?: string;
  position?: number;
  kind?: ItemKind;
  title?: string;
  instructions?: string | null;
  course?: string | null;
  ref?: string | null;
  minutes?: number | null;
  status?: ItemStatus;
  feeling?: Feeling | null;
  comment?: string | null;
}

export interface PlanInput {
  title: string;
  description?: string;
  startsOn: string;
  endsOn: string;
  days?: DayInput[];
  items?: ItemInput[];
}

export interface PlanPatch {
  title?: string;
  description?: string | null;
  startsOn?: string;
  endsOn?: string;
  archived?: boolean;
}

/** What a change of days did. */
export interface PlanChange {
  moved: number;
  endsOn: string;
  /** The plan now ends later than before. */
  extended: boolean;
}

type Queryable = Pick<pg.PoolClient, "query"> | Pick<Db, "query">;
const query = (q: Queryable, text: string, values: unknown[] = []) => (q.query as (t: string, v: unknown[]) => Promise<pg.QueryResult>)(text, values);

// Days are plain YYYY-MM-DD texts everywhere: comparing them compares the dates.
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function checkDay(value: string, name = "day"): string {
  const date = new Date(`${value}T12:00:00Z`);
  if (!DAY.test(value) || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw new Error(`${name}: "${value}" is not a day (YYYY-MM-DD)`);
  return value;
}

export function nextDay(day: string, count = 1): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}

function checkRange(startsOn: string, endsOn: string): void {
  checkDay(startsOn, "starts_on");
  checkDay(endsOn, "ends_on");
  if (endsOn < startsOn) throw new Error("The plan ends before it starts");
  if (nextDay(startsOn, MAX_DAYS) < endsOn) throw new Error(`A plan lasts ${MAX_DAYS} days at most`);
}

function text(value: string, name: string, max: number): string {
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`${name} is required`);
  if (trimmed.length > max) throw new Error(`${name} is too long (${max} characters at most)`);
  return trimmed;
}

const optional = (value: string | null | undefined, name: string, max: number): string | null => (value?.trim() ? text(value, name, max) : null);

function oneOf<T extends string>(value: string, values: readonly T[], name: string): T {
  if (!values.includes(value as T)) throw new Error(`${name} must be one of ${values.join(", ")}`);
  return value as T;
}

function checkMinutes(minutes: number | null | undefined): number | null {
  if (minutes === undefined || minutes === null) return null;
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) throw new Error("minutes must be a whole number between 1 and 1440");
  return minutes;
}

// What activities open.

interface Resource {
  ref: string;
  title: string;
  href?: string;
}

/** Looks up references, reading the library, the decks… once whatever their number. */
class Resources {
  private library?: ReturnType<typeof annotatedLibrary>;
  private exams?: ReturnType<typeof listPastExamsOnDisk>;

  constructor(private readonly db: Db) {}

  /** The thing a reference names; throws a readable message when it does not exist. */
  async find(ref: string): Promise<Resource> {
    const [, kind, name] = /^([a-z]+):(.+)$/s.exec(ref.trim()) ?? [];
    switch (kind) {
      case "video":
      case "document": {
        const item = findLibraryItem(await (this.library ??= annotatedLibrary(this.db)), ref);
        const wanted = kind === "video" ? [".mp4", ".mov", ".gif"] : [".pdf", ".md"];
        const file = wanted.map((ext) => item.files.find((f) => f.ext === ext)).find((f) => f !== undefined) ?? item.files[0];
        return { ref: libraryItemKey(item), title: item.title, href: file && `/library/${file.kind}/${encodeURIComponent(file.name)}` };
      }
      case "exam": {
        const exam = findPastExam((this.exams ??= listPastExamsOnDisk()), name);
        return { ref: `exam:${exam.id}`, title: exam.meta.title, href: `/past-exams/${exam.id.split("/").slice(0, -1).map(encodeURIComponent).join("/")}` };
      }
      case "course":
        return this.row(ref, name, "SELECT id, title FROM documents WHERE id = $1", (id) => `/documents/${id}`);
      case "deck":
        return this.row(ref, name, "SELECT id, title FROM decks WHERE id = $1", (id) => `/study/${id}`);
      case "quiz":
        return this.row(ref, name, "SELECT id, title FROM quizzes WHERE id = $1", () => "/quiz");
      default:
        throw new Error(`"${ref}" is not a reference: video:<name>, document:<name> (library), course:<id> (course document), exam:<id> (past exam), deck:<id> or quiz:<id>`);
    }
  }

  private async row(ref: string, id: string, sql: string, href: (id: number) => string): Promise<Resource> {
    const { rows } = /^\d{1,9}$/.test(id) ? await this.db.query(sql, [Number(id)]) : { rows: [] };
    if (!rows[0]) throw new Error(`Nothing is named "${ref}"`);
    const found = Number(rows[0].id);
    return { ref: `${ref.split(":")[0].trim()}:${found}`, title: rows[0].title as string, href: href(found) };
  }

  /** The reference as stored, checked against the kind of activity. */
  async check(kind: ItemKind, ref: string | null | undefined): Promise<string | null> {
    if (!ref?.trim()) return null;
    const allowed = REFS[kind];
    if (!allowed.includes(ref.trim().split(":")[0])) throw new Error(`An activity of kind ${kind} opens ${allowed.map((r) => `${r}:…`).join(" or ")}, not "${ref}"`);
    return (await this.find(ref)).ref;
  }
}

/** What the records tied to activities gave, by record. */
async function outcomes(db: Db, records: string[]): Promise<Map<string, ItemOutcome>> {
  const found = new Map<string, ItemOutcome>();
  const ids = (kind: string) => records.filter((r) => r.startsWith(`${kind}:`)).map((r) => r.slice(kind.length + 1));
  const points = (n: number) => String(Math.round(n * 100) / 100);
  const attempts = ids("attempt");
  if (attempts.length > 0) {
    const { rows } = await db.query(
      `SELECT a.id, a.finished_at, a.score::float AS score, a.max_score::float AS max_score,
              (SELECT count(*) FROM quiz_answers x WHERE x.attempt_id = a.id AND x.correct IS NULL)::int AS pending
       FROM quiz_attempts a WHERE a.id = ANY($1::int[])`,
      [attempts],
    );
    for (const r of rows) {
      const ratio = r.max_score ? r.score / r.max_score : undefined;
      found.set(
        `attempt:${r.id}`,
        r.finished_at
          ? { kind: "quiz", state: r.pending ? "pending" : "done", label: `${points(r.score ?? 0)}/${points(r.max_score ?? 0)}${r.pending ? ", réponses à corriger" : ""}`, ratio, href: `/quiz/attempts/${r.id}` }
          : { kind: "quiz", state: "open", label: "quiz en cours", href: `/quiz/play/${r.id}` },
      );
    }
  }
  const sessions = ids("session");
  if (sessions.length > 0) {
    const { rows } = await db.query(
      `SELECT s.id, s.deck_id, s.finished_at, count(a.slot)::int AS answered, count(a.slot) FILTER (WHERE a.grade = 0)::int AS again
       FROM study_sessions s LEFT JOIN study_session_answers a ON a.session_id = s.id WHERE s.id = ANY($1::int[]) GROUP BY s.id`,
      [sessions],
    );
    for (const r of rows) {
      const label = `${r.answered} carte${r.answered > 1 ? "s" : ""}${r.again ? `, ${r.again} à revoir` : ""}`;
      found.set(`session:${r.id}`, { kind: "cards", state: r.finished_at ? "done" : "open", label, ratio: r.answered ? (r.answered - r.again) / r.answered : undefined, href: r.deck_id ? `/study/${r.deck_id}` : "/study" });
    }
  }
  const corrections = ids("correction");
  if (corrections.length > 0) {
    const { rows } = await db.query("SELECT id, state, result FROM corrections WHERE id = ANY($1::uuid[])", [corrections]);
    for (const r of rows) {
      const score = r.state === "corrected" ? examScore({ result: r.result as CorrectionResult }) : undefined;
      const label = r.state === "capture" ? "photos à envoyer" : r.state === "received" ? "à corriger" : score ? `note ${score.grade.toFixed(1)}` : "corrigé";
      found.set(`correction:${r.id}`, { kind: "correction", state: r.state === "capture" ? "open" : r.state === "received" ? "pending" : "done", label, ratio: score && score.percent / 100, href: `/corrections/${r.id}` });
    }
  }
  const copies = ids("copy");
  if (copies.length > 0) {
    const { rows } = await db.query("SELECT id FROM workcopies WHERE id = ANY($1::uuid[])", [copies]);
    for (const r of rows) found.set(`copy:${r.id}`, { kind: "copy", state: "open", label: "copie en cours", href: `/copies/${r.id}` });
  }
  return found;
}

// Reading.

const PLAN_COLUMNS = `p.id, p.title, p.description, to_char(p.starts_on, 'YYYY-MM-DD') AS starts_on, to_char(p.ends_on, 'YYYY-MM-DD') AS ends_on, p.archived, p.created_at, p.updated_at,
  count(i.id) FILTER (WHERE i.status <> 'skipped')::int AS total,
  count(i.id) FILTER (WHERE i.status = 'done')::int AS done,
  count(i.id) FILTER (WHERE i.status = 'submitted')::int AS submitted,
  count(i.id) FILTER (WHERE i.status IN ('todo', 'in_progress') AND i.day < $1::date)::int AS late,
  count(i.id) FILTER (WHERE i.status <> 'skipped' AND i.day = $1::date)::int AS today_total,
  count(i.id) FILTER (WHERE i.status IN ('done', 'submitted') AND i.day = $1::date)::int AS today_done`;

const ITEM_COLUMNS = "id, plan_id, to_char(day, 'YYYY-MM-DD') AS day, position, kind, title, instructions, course, ref, minutes, status, started_at, done_at, evidence, feeling, comment";

const planOf = (r: Record<string, any>): RevisionPlan => ({
  id: Number(r.id),
  title: r.title,
  description: r.description ?? undefined,
  startsOn: r.starts_on,
  endsOn: r.ends_on,
  archived: r.archived,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  progress: { total: r.total, done: r.done, submitted: r.submitted, late: r.late, todayTotal: r.today_total, todayDone: r.today_done },
});

const itemOf = (r: Record<string, any>): RevisionItem => ({
  id: Number(r.id),
  planId: Number(r.plan_id),
  day: r.day,
  position: r.position,
  kind: r.kind,
  title: r.title,
  instructions: r.instructions ?? undefined,
  course: r.course ?? undefined,
  ref: r.ref ?? undefined,
  minutes: r.minutes ?? undefined,
  status: r.status,
  startedAt: r.started_at ?? undefined,
  doneAt: r.done_at ?? undefined,
  feeling: r.feeling ?? undefined,
  comment: r.comment ?? undefined,
});

/** The plans of the student, those in progress first; `archived` adds the ones put away. */
export async function listPlans(db: Db, options: { archived?: boolean } = {}): Promise<RevisionPlan[]> {
  const { rows } = await db.query(
    `SELECT ${PLAN_COLUMNS} FROM revision_plans p LEFT JOIN revision_items i ON i.plan_id = p.id
     WHERE $2::boolean OR NOT p.archived GROUP BY p.id ORDER BY p.archived, p.ends_on < $1::date, p.starts_on, p.id`,
    [isoDate(new Date()), options.archived ?? false],
  );
  return rows.map(planOf);
}

/** A plan with every day of its period, the activities of each in order. */
export async function getPlan(db: Db, id: number): Promise<RevisionPlanDetail | undefined> {
  const today = isoDate(new Date());
  const { rows } = await db.query(`SELECT ${PLAN_COLUMNS} FROM revision_plans p LEFT JOIN revision_items i ON i.plan_id = p.id WHERE p.id = $2 GROUP BY p.id`, [today, id]);
  if (!rows[0]) return undefined;
  const plan = planOf(rows[0]);
  const { rows: dayRows } = await db.query("SELECT to_char(day, 'YYYY-MM-DD') AS day, kind, title, note FROM revision_days WHERE plan_id = $1", [id]);
  const { rows: itemRows } = await db.query(`SELECT ${ITEM_COLUMNS} FROM revision_items WHERE plan_id = $1 ORDER BY revision_items.day, position, id`, [id]);
  const given = new Map(dayRows.map((d) => [d.day as string, d]));

  const resources = new Resources(db);
  const named = new Map<string, RevisionItem["resource"]>();
  for (const ref of new Set(itemRows.map((r) => r.ref as string | null).filter((r) => r !== null))) {
    const { title, href } = await resources.find(ref).catch(() => ({ title: ref, href: undefined }));
    named.set(ref, href ? { title, href } : { title, missing: true });
  }
  const results = await outcomes(db, [...new Set(itemRows.map((r) => r.evidence as string | null).filter((e) => e !== null))]);

  const byDay = new Map<string, RevisionItem[]>();
  for (const r of itemRows) {
    const item: RevisionItem = { ...itemOf(r), resource: r.ref ? named.get(r.ref) : undefined, outcome: r.evidence ? results.get(r.evidence) : undefined };
    byDay.set(item.day, [...(byDay.get(item.day) ?? []), item]);
  }
  const days: RevisionDay[] = [];
  for (let day = plan.startsOn; day <= plan.endsOn; day = nextDay(day)) {
    const info = given.get(day);
    const items = byDay.get(day) ?? [];
    days.push({ day, kind: info?.kind ?? "work", title: info?.title ?? undefined, note: info?.note ?? undefined, minutes: items.reduce((sum, i) => sum + (i.status === "skipped" ? 0 : (i.minutes ?? 0)), 0), items });
  }
  return { ...plan, today, days };
}

// Writing. Each change locks its plan: two agents filling the same one wait for each other.

interface PlanRow {
  startsOn: string;
  endsOn: string;
  kinds: Map<string, DayKind>;
}

async function lockPlan(client: pg.PoolClient, id: number): Promise<PlanRow> {
  const { rows } = await query(client, "SELECT to_char(starts_on, 'YYYY-MM-DD') AS starts_on, to_char(ends_on, 'YYYY-MM-DD') AS ends_on FROM revision_plans WHERE id = $1 FOR UPDATE", [id]);
  if (!rows[0]) throw new Error(`No revision plan ${id}`);
  const days = await query(client, "SELECT to_char(day, 'YYYY-MM-DD') AS day, kind FROM revision_days WHERE plan_id = $1", [id]);
  return { startsOn: rows[0].starts_on, endsOn: rows[0].ends_on, kinds: new Map(days.rows.map((d) => [d.day, d.kind])) };
}

function requireInPlan(plan: PlanRow, day: string): string {
  checkDay(day);
  if (day < plan.startsOn || day > plan.endsOn) throw new Error(`${day} is outside the plan (${plan.startsOn} to ${plan.endsOn}): change the plan's dates first`);
  return day;
}

function requireOpenDay(plan: PlanRow, day: string): string {
  requireInPlan(plan, day);
  if (plan.kinds.get(day) === "off") throw new Error(`${day} is a day off: choose another day, or make it a work day first`);
  return day;
}

async function saveDay(client: pg.PoolClient, planId: number, input: DayInput & { kind: DayKind }): Promise<void> {
  await query(
    client,
    `INSERT INTO revision_days (plan_id, day, kind, title, note) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (plan_id, day) DO UPDATE SET kind = EXCLUDED.kind, title = coalesce(EXCLUDED.title, revision_days.title), note = coalesce(EXCLUDED.note, revision_days.note)`,
    [planId, input.day, input.kind, optional(input.title, "title", 200), optional(input.note, "note", 4000)],
  );
}

/** Puts an activity at a rank of its day (the end by default) and numbers the day again. */
async function place(client: pg.PoolClient, planId: number, itemId: number, day: string, position?: number): Promise<void> {
  const { rows } = await query(client, "SELECT id FROM revision_items WHERE plan_id = $1 AND day = $2 AND id <> $3 ORDER BY position, id", [planId, day, itemId]);
  const ids = rows.map((r) => Number(r.id));
  ids.splice(position === undefined ? ids.length : Math.max(0, position - 1), 0, itemId);
  await query(client, "UPDATE revision_items i SET day = $2, position = o.rank FROM unnest($1::int[]) WITH ORDINALITY AS o(id, rank) WHERE i.id = o.id", [ids, day]);
}

const renumber = (client: pg.PoolClient, planId: number) =>
  query(client, "UPDATE revision_items i SET position = o.rank FROM (SELECT id, row_number() OVER (PARTITION BY day ORDER BY position, id) AS rank FROM revision_items WHERE plan_id = $1) o WHERE i.id = o.id AND i.position <> o.rank", [planId]);

const touch = (client: pg.PoolClient, planId: number) => query(client, "UPDATE revision_plans SET updated_at = now() WHERE id = $1", [planId]);

const checkPosition = (position: number | undefined) => {
  if (position !== undefined && (!Number.isInteger(position) || position < 1)) throw new Error("position is a rank in the day, from 1");
  return position;
};

async function insertItems(client: pg.PoolClient, plan: PlanRow, planId: number, items: (ItemInput & { ref?: string | null })[]): Promise<number[]> {
  const { rows } = await query(client, "SELECT count(*)::int AS n FROM revision_items WHERE plan_id = $1", [planId]);
  if (rows[0].n + items.length > MAX_ITEMS) throw new Error(`A plan holds ${MAX_ITEMS} activities at most`);
  const ids: number[] = [];
  for (const [index, item] of items.entries()) {
    try {
      const inserted = await query(client, "INSERT INTO revision_items (plan_id, day, position, kind, title, instructions, course, ref, minutes) VALUES ($1, $2, 0, $3, $4, $5, $6, $7, $8) RETURNING id", [
        planId,
        requireOpenDay(plan, item.day),
        oneOf(item.kind, ITEM_KINDS, "kind"),
        text(item.title, "title", 200),
        optional(item.instructions, "instructions", 8000),
        optional(item.course, "course", 40),
        item.ref ?? null,
        checkMinutes(item.minutes),
      ]);
      const id = Number(inserted.rows[0].id);
      await place(client, planId, id, item.day, checkPosition(item.position));
      ids.push(id);
    } catch (error) {
      throw new Error(`Activity ${index + 1} (${item.title}): ${error instanceof Error ? error.message : error}`);
    }
  }
  return ids;
}

/** The items with their references checked, before any is written; every wrong one is named. */
async function checkedRefs<T extends { kind: ItemKind; title: string; ref?: string | null }>(db: Db, items: T[]): Promise<(T & { ref?: string | null })[]> {
  const resources = new Resources(db);
  const problems: string[] = [];
  const checked = [];
  for (const [index, item] of items.entries()) {
    oneOf(item.kind, ITEM_KINDS, `Activity ${index + 1}: kind`);
    try {
      checked.push({ ...item, ref: await resources.check(item.kind, item.ref) });
    } catch (error) {
      problems.push(`Activity ${index + 1} (${item.title}): ${error instanceof Error ? error.message : error}`);
    }
  }
  if (problems.length > 0) throw new Error(`${problems.join("\n")}\nNothing was saved. Leave \`ref\` out for what is not prepared yet.`);
  return checked;
}

export async function createPlan(db: Db, input: PlanInput): Promise<RevisionPlanDetail> {
  const title = text(input.title, "title", 200);
  checkRange(input.startsOn, input.endsOn);
  const items = await checkedRefs(db, input.items ?? []);
  const id = await transaction(db, async (client) => {
    const { rows } = await query(client, "INSERT INTO revision_plans (title, description, starts_on, ends_on) VALUES ($1, $2, $3, $4) RETURNING id", [title, optional(input.description, "description", 8000), input.startsOn, input.endsOn]);
    const planId = Number(rows[0].id);
    const plan = await lockPlan(client, planId);
    for (const day of input.days ?? []) {
      requireInPlan(plan, day.day);
      const kind = oneOf(day.kind ?? "work", DAY_KINDS, "day kind");
      await saveDay(client, planId, { ...day, kind });
      plan.kinds.set(day.day, kind);
    }
    await insertItems(client, plan, planId, items);
    return planId;
  });
  return (await getPlan(db, id))!;
}

export async function updatePlan(db: Db, id: number, patch: PlanPatch): Promise<RevisionPlanDetail> {
  await transaction(db, async (client) => {
    const plan = await lockPlan(client, id);
    const startsOn = patch.startsOn ?? plan.startsOn;
    const endsOn = patch.endsOn ?? plan.endsOn;
    checkRange(startsOn, endsOn);
    const { rows } = await query(client, "SELECT DISTINCT to_char(day, 'YYYY-MM-DD') AS day FROM revision_items WHERE plan_id = $1 AND (day < $2 OR day > $3) ORDER BY 1", [id, startsOn, endsOn]);
    if (rows.length > 0) throw new Error(`Activities are planned outside these dates (${rows.map((r) => r.day).join(", ")}): move or remove them first`);
    await query(client, "DELETE FROM revision_days WHERE plan_id = $1 AND (day < $2 OR day > $3)", [id, startsOn, endsOn]);
    await query(
      client,
      `UPDATE revision_plans SET title = coalesce($2, title), description = CASE WHEN $3::boolean THEN $4 ELSE description END,
         starts_on = $5, ends_on = $6, archived = coalesce($7, archived), updated_at = now() WHERE id = $1`,
      [id, patch.title === undefined ? null : text(patch.title, "title", 200), patch.description !== undefined, optional(patch.description, "description", 8000), startsOn, endsOn, patch.archived ?? null],
    );
  });
  return (await getPlan(db, id))!;
}

export async function deletePlan(db: Db, id: number): Promise<boolean> {
  return (await db.query("DELETE FROM revision_plans WHERE id = $1", [id])).rowCount === 1;
}

/** Adds activities, in the order given; returns their ids. All of them or none. */
export async function addItems(db: Db, planId: number, items: ItemInput[]): Promise<number[]> {
  if (items.length === 0) throw new Error("No activity given");
  const checked = await checkedRefs(db, items);
  return transaction(db, async (client) => {
    const ids = await insertItems(client, await lockPlan(client, planId), planId, checked as ItemInput[]);
    await touch(client, planId);
    return ids;
  });
}

/** Changes activities of a plan: content, day, order, status, the student's words. All of them or none. */
export async function updateItems(db: Db, planId: number, patches: ItemPatch[]): Promise<void> {
  if (patches.length === 0) throw new Error("No activity given");
  const resources = new Resources(db);
  const { rows } = await db.query("SELECT id, kind, ref FROM revision_items WHERE plan_id = $1 AND id = ANY($2::int[])", [planId, patches.map((p) => p.id)]);
  const current = new Map(rows.map((r) => [Number(r.id), r as { kind: ItemKind; ref: string | null }]));
  const refs: (string | null | undefined)[] = [];
  for (const p of patches) {
    const item = current.get(p.id);
    if (!item) throw new Error(`No activity ${p.id} in this plan`);
    const kind = p.kind === undefined ? item.kind : oneOf(p.kind, ITEM_KINDS, "kind");
    // What a changed kind opens must still suit it, unless it is replaced by the same call.
    refs.push(p.ref !== undefined ? await resources.check(kind, p.ref) : p.kind !== undefined && kind !== item.kind && item.ref ? await resources.check(kind, item.ref) : undefined);
  }
  await transaction(db, async (client) => {
    const plan = await lockPlan(client, planId);
    for (const [index, p] of patches.entries()) {
      const status = p.status === undefined ? null : oneOf(p.status, ITEM_STATUSES, "status");
      const ref = refs[index];
      await query(
        client,
        `UPDATE revision_items SET
           kind = coalesce($2, kind), title = coalesce($3, title),
           instructions = CASE WHEN $4::boolean THEN $5 ELSE instructions END,
           course = CASE WHEN $6::boolean THEN $7 ELSE course END,
           ref = CASE WHEN $8::boolean THEN $9 ELSE ref END,
           minutes = CASE WHEN $10::boolean THEN $11::int ELSE minutes END,
           feeling = CASE WHEN $12::boolean THEN $13 ELSE feeling END,
           comment = CASE WHEN $14::boolean THEN $15 ELSE comment END,
           status = coalesce($16, status),
           -- Back to « to do », the activity forgets the work done on it: it can be done again.
           started_at = CASE WHEN $16 IS NULL OR $16 = 'skipped' THEN started_at WHEN $16 = 'todo' THEN NULL ELSE coalesce(started_at, now()) END,
           done_at = CASE WHEN $16 IS NULL THEN done_at WHEN $16 = 'done' THEN coalesce(done_at, now()) ELSE NULL END,
           evidence = CASE WHEN $16 = 'todo' THEN NULL ELSE evidence END,
           updated_at = now()
         WHERE id = $1`,
        [
          p.id, p.kind ?? null, p.title === undefined ? null : text(p.title, "title", 200),
          p.instructions !== undefined, optional(p.instructions, "instructions", 8000),
          p.course !== undefined, optional(p.course, "course", 40),
          ref !== undefined, ref ?? null,
          p.minutes !== undefined, checkMinutes(p.minutes),
          p.feeling !== undefined, p.feeling ? oneOf(p.feeling, FEELINGS, "feeling") : null,
          p.comment !== undefined, optional(p.comment, "comment", 4000),
          status,
        ],
      );
      if (p.day !== undefined || p.position !== undefined) {
        const at = (await query(client, "SELECT to_char(day, 'YYYY-MM-DD') AS day FROM revision_items WHERE id = $1", [p.id])).rows[0].day as string;
        const day = p.day !== undefined && p.day !== at ? requireOpenDay(plan, p.day) : at;
        if (day !== at || p.position !== undefined) await place(client, planId, p.id, day, checkPosition(p.position));
      }
    }
    await renumber(client, planId);
    await touch(client, planId);
  });
}

export async function removeItems(db: Db, planId: number, ids: number[]): Promise<number> {
  return transaction(db, async (client) => {
    await lockPlan(client, planId);
    const { rowCount } = await query(client, "DELETE FROM revision_items WHERE plan_id = $1 AND id = ANY($2::int[])", [planId, ids]);
    await renumber(client, planId);
    await touch(client, planId);
    return rowCount ?? 0;
  });
}

/**
 * Where each day of a programme goes when the days available change: the first one open before takes the first one open
 * now, and so on, `skip` days further.
 */
export function slide(from: string, last: string, before: (day: string) => boolean, now: (day: string) => boolean, skip = 0): Map<string, string> {
  const open = (day: string) => {
    while (!now(day)) day = nextDay(day);
    return day;
  };
  let target = open(from);
  for (let i = 0; i < skip; i++) target = open(nextDay(target));
  const moves = new Map<string, string>();
  for (let day = from; day <= last; day = nextDay(day)) {
    if (!before(day)) continue;
    moves.set(day, target);
    target = open(nextDay(target));
  }
  return moves;
}

/** Moves the open activities of some days to others, behind what is there already; returns how many moved. */
async function moveOpen(client: pg.PoolClient, planId: number, moves: Map<string, string>): Promise<number> {
  const changed = [...moves].filter(([from, to]) => from !== to);
  if (changed.length === 0) return 0;
  // Positions keep the order of the days they come from, after the activities that stay.
  const { rowCount } = await query(
    client,
    `UPDATE revision_items i SET day = m.target, position = i.position + (m.rank * 1000)::int
     FROM unnest($2::date[], $3::date[]) WITH ORDINALITY AS m(source, target, rank)
     WHERE i.plan_id = $1 AND i.day = m.source AND i.status IN ('todo', 'in_progress')`,
    [planId, changed.map(([from]) => from), changed.map(([, to]) => to)],
  );
  await renumber(client, planId);
  return rowCount ?? 0;
}

/** Slides the programme (open activities, titles and roles of the days) along `moves`; days off keep their dates. */
async function slideProgramme(client: pg.PoolClient, planId: number, moves: Map<string, string>): Promise<number> {
  const { rows } = await query(client, "DELETE FROM revision_days WHERE plan_id = $1 AND kind <> 'off' AND day = ANY($2::date[]) RETURNING to_char(day, 'YYYY-MM-DD') AS day, kind, title, note", [planId, [...moves.keys()]]);
  for (const d of rows) await saveDay(client, planId, { day: moves.get(d.day)!, kind: d.kind, title: d.title ?? undefined, note: d.note ?? undefined });
  return moveOpen(client, planId, moves);
}

/** The last day the programme uses: an open activity, or a day with a title or a role. */
async function lastUsed(client: pg.PoolClient, planId: number): Promise<string> {
  const { rows } = await query(
    client,
    `SELECT to_char(max(day), 'YYYY-MM-DD') AS day FROM (SELECT day FROM revision_items WHERE plan_id = $1 AND status IN ('todo', 'in_progress') UNION ALL SELECT day FROM revision_days WHERE plan_id = $1 AND kind <> 'off') used`,
    [planId],
  );
  return rows[0].day ?? "";
}

/** The plan ends later when its programme now does. */
async function extend(client: pg.PoolClient, planId: number, plan: PlanRow, moved: number): Promise<PlanChange> {
  const { rows } = await query(client, "SELECT to_char(greatest(ends_on, (SELECT max(day) FROM revision_items WHERE plan_id = $1), (SELECT max(day) FROM revision_days WHERE plan_id = $1)), 'YYYY-MM-DD') AS ends_on FROM revision_plans WHERE id = $1", [planId]);
  const endsOn = rows[0].ends_on as string;
  checkRange(plan.startsOn, endsOn);
  await query(client, "UPDATE revision_plans SET ends_on = $2, updated_at = now() WHERE id = $1", [planId, endsOn]);
  return { moved, endsOn, extended: endsOn > plan.endsOn };
}

export interface DaysChange {
  days: string[];
  kind: DayKind;
  /** Default: `shift` for days off and days of review, `keep` for work days. */
  mode?: MoveMode;
  title?: string;
  note?: string;
}

/**
 * Makes days off, days of review or work days. Open activities follow `mode`; what is done or handed in stays on its
 * day. A day off turned back into a work day with `shift` brings the programme forward.
 */
export async function setDays(db: Db, planId: number, change: DaysChange): Promise<PlanChange> {
  const kind = oneOf(change.kind, DAY_KINDS, "kind");
  const mode = oneOf(change.mode ?? (kind === "work" ? "keep" : "shift"), MOVE_MODES, "mode");
  const days = [...new Set(change.days)].sort();
  if (days.length === 0) throw new Error("No day given");
  return transaction(db, async (client) => {
    const plan = await lockPlan(client, planId);
    for (const day of days) requireInPlan(plan, day);
    const changed = new Set(days.filter((d) => (plan.kinds.get(d) ?? "work") !== kind));
    const isOff = (day: string) => plan.kinds.get(day) === "off";
    const { rows } = await query(client, "SELECT DISTINCT to_char(day, 'YYYY-MM-DD') AS day FROM revision_items WHERE plan_id = $1 AND status IN ('todo', 'in_progress')", [planId]);
    const busy = new Set(rows.map((r) => r.day as string));
    // A closing day with nothing on it takes no place in the programme: nothing has to slide for it.
    const counts = (day: string) => !isOff(day) && !(changed.has(day) && !busy.has(day) && !plan.kinds.has(day));
    // A day that closes, or is kept for the review, receives nothing of the programme.
    const opens = (day: string) => (changed.has(day) ? kind === "work" : !isOff(day));
    let moved = 0;
    if (mode === "shift" && changed.size > 0) {
      const from = [...changed][0];
      const moves = slide(from, await lastUsed(client, planId), counts, opens);
      await query(client, "DELETE FROM revision_days WHERE plan_id = $1 AND kind = 'off' AND day = ANY($2::date[])", [planId, [...changed]]);
      moved = await slideProgramme(client, planId, moves);
    } else if (mode === "next" && kind !== "work") {
      const moves = new Map<string, string>();
      for (const day of changed) {
        let target = nextDay(day);
        while (!opens(target)) target = nextDay(target);
        moves.set(day, target);
      }
      moved = await moveOpen(client, planId, moves);
    }
    for (const day of days) {
      // The title of a day off says nothing of the work day it becomes, and the other way round.
      if (changed.has(day) && mode !== "shift") await query(client, "DELETE FROM revision_days WHERE plan_id = $1 AND day = $2", [planId, day]);
      await saveDay(client, planId, { day, kind: kind === "work" && isOff(day) && mode === "shift" ? await kindNow(client, planId, day) : kind, title: change.title, note: change.note });
    }
    return extend(client, planId, plan, moved);
  });
}

/** The role a day has after the programme slid onto it. */
async function kindNow(client: pg.PoolClient, planId: number, day: string): Promise<DayKind> {
  return (await query(client, "SELECT kind FROM revision_days WHERE plan_id = $1 AND day = $2", [planId, day])).rows[0]?.kind ?? "work";
}

/** Delays everything still open from a day on by a number of available days. */
export async function shiftPlan(db: Db, planId: number, from: string, days: number): Promise<PlanChange> {
  if (!Number.isInteger(days) || days < 1 || days > 60) throw new Error("days must be a whole number between 1 and 60");
  return transaction(db, async (client) => {
    const plan = await lockPlan(client, planId);
    requireInPlan(plan, from);
    const open = (day: string) => plan.kinds.get(day) !== "off";
    const moved = await slideProgramme(client, planId, slide(from, await lastUsed(client, planId), open, open, days));
    return extend(client, planId, plan, moved);
  });
}

// As text, for the agents and the terminal.

type Dated<T> = T extends Date ? string | Date : T extends (infer U)[] ? Dated<U>[] : T extends object ? { [K in keyof T]: Dated<T[K]> } : T;

const weekday = new Intl.DateTimeFormat("fr-CH", { weekday: "short", timeZone: "UTC" });
const dayLabel = (day: string) => `${weekday.format(new Date(`${day}T12:00:00Z`))} ${day}`;

const progressText = (p: PlanProgress) => `${p.done}/${p.total} done${p.submitted ? `, ${p.submitted} handed in` : ""}${p.late ? `, ${p.late} late` : ""}`;

export function formatPlans(plans: Dated<RevisionPlan>[]): string {
  if (plans.length === 0) return "No revision plan.";
  return plans.map((p) => `[${p.id}] ${p.title}${p.archived ? " (archived)" : ""}: ${p.startsOn} to ${p.endsOn}, ${progressText(p.progress)}${p.progress.todayTotal ? `, today ${p.progress.todayDone}/${p.progress.todayTotal}` : ""}`).join("\n");
}

const KIND_TEXT: Record<DayKind, string> = { work: "", off: " · DAY OFF", review: " · REVIEW OF THE PLAN" };

/** A plan day by day; the instructions are given when `from` and `to` name a single day. */
export function formatPlan(plan: Dated<RevisionPlanDetail>, options: { from?: string; to?: string } = {}): string {
  const days = plan.days.filter((d) => d.day >= (options.from ?? "") && d.day <= (options.to ?? "9999"));
  const full = days.length === 1;
  const lines = [`[${plan.id}] ${plan.title}${plan.archived ? " (archived)" : ""}: ${plan.startsOn} to ${plan.endsOn}, ${progressText(plan.progress)}. Today is ${plan.today}.`];
  if (plan.description) lines.push(plan.description);
  for (const d of days) {
    lines.push("", `${dayLabel(d.day)}${d.day === plan.today ? " (today)" : ""}${KIND_TEXT[d.kind]}${d.title ? ` · ${d.title}` : ""}${d.minutes ? ` · ${d.minutes} min` : ""}`);
    if (d.note) lines.push(`  ${d.note}`);
    for (const i of d.items) {
      const opens = i.ref ? `${i.ref}${i.resource?.missing ? " (DELETED)" : ""}` : i.kind === "task" || i.kind === "review" ? "" : "NOT PREPARED YET";
      lines.push(`  ${i.position}. #${i.id} [${i.status}] ${i.kind}${i.course ? ` ${i.course}` : ""}: ${i.title}${opens ? ` → ${opens}` : ""}${i.minutes ? ` (${i.minutes} min)` : ""}${i.outcome ? ` · result: ${i.outcome.label} (${i.outcome.href})` : ""}`);
      if (i.feeling || i.comment) lines.push(`     student: ${[i.feeling && { ok: "understood", shaky: "shaky", lost: "NOT UNDERSTOOD" }[i.feeling], i.comment].filter(Boolean).join(", ")}`);
      if (full && i.instructions) lines.push(...i.instructions.split("\n").map((l) => `     ${l}`));
    }
    if (d.items.length === 0 && d.kind !== "off") lines.push("  (nothing planned)");
  }
  return lines.join("\n");
}

export const formatChange = (c: PlanChange): string => `${c.moved} activit${c.moved === 1 ? "y" : "ies"} moved. The plan ${c.extended ? "now ends later, on" : "still ends on"} ${c.endsOn}.`;
