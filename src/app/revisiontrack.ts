/**
 * The status of the activities of a revision plan (src/app/revision.ts), moved by the work itself: a quiz finished, a
 * video watched, a copy handed in. Called by the functions that record that work, so that the web app, the MCP tools
 * and the CLI all move it; it never makes them fail.
 */
import { isoDate } from "../dates.js";
import type { Db } from "../rag/db.js";

export interface Activity {
  /** How far the work got; a status never goes back. */
  state: "in_progress" | "submitted" | "done";
  /** What was worked on: `video:`, `document:`, `exam:`, `course:`, `deck:` or `quiz:`. */
  refs?: (string | undefined)[];
  /** The record of the work (`attempt:12`), kept on the activity to show its result. */
  evidence?: string;
  /** The record this one follows: the copy a correction comes from. */
  previous?: string;
  /** The activity, when the caller knows it. */
  itemId?: number;
  /** Only opened, which says little: an activity planned for a later day is left alone. */
  dueOnly?: boolean;
}

const RANK = "CASE status WHEN 'in_progress' THEN 1 WHEN 'submitted' THEN 2 WHEN 'done' THEN 3 ELSE 0 END";
const RANKS = { in_progress: 1, submitted: 2, done: 3 } as const;

/**
 * The activities a piece of work belongs to: those already tied to its record, otherwise one per plan in progress
 * among those that open the same thing. First the one under way, then the latest one due; one planned for later only
 * when it is the first of its kind, since a repetition has to be done on its day.
 */
async function concerned(db: Db, a: Activity): Promise<number[]> {
  if (a.itemId !== undefined) return [a.itemId];
  const records = [a.evidence, a.previous].filter((e) => e !== undefined);
  if (records.length > 0) {
    const { rows } = await db.query("SELECT id FROM revision_items WHERE evidence = ANY($1)", [records]);
    if (rows.length > 0) return rows.map((r) => Number(r.id));
  }
  const refs = (a.refs ?? []).filter((r) => r !== undefined);
  if (refs.length === 0) return [];
  const { rows } = await db.query(
    `SELECT DISTINCT ON (i.plan_id) i.id
     FROM revision_items i JOIN revision_plans p ON p.id = i.plan_id AND NOT p.archived
     WHERE i.ref = ANY($1) AND i.status IN ('todo', 'in_progress')
       AND (i.status = 'in_progress' OR i.day <= $2::date
         OR ($3::boolean AND NOT EXISTS (SELECT 1 FROM revision_items e WHERE e.plan_id = i.plan_id AND e.ref = i.ref AND (e.day, e.position, e.id) < (i.day, i.position, i.id))))
     ORDER BY i.plan_id, (i.status = 'in_progress') DESC, i.started_at DESC NULLS LAST, i.day DESC, i.position`,
    [refs, isoDate(new Date()), !a.dueOnly],
  );
  return rows.map((r) => Number(r.id));
}

export async function recordActivity(db: Db, a: Activity): Promise<void> {
  try {
    const ids = await concerned(db, a);
    if (ids.length === 0) return;
    await db.query(
      `UPDATE revision_items SET
         status = CASE WHEN $3 > ${RANK} THEN $2 ELSE status END,
         started_at = coalesce(started_at, now()),
         done_at = CASE WHEN $2 = 'done' THEN coalesce(done_at, now()) ELSE done_at END,
         evidence = CASE WHEN status = 'done' THEN coalesce(evidence, $4) ELSE coalesce($4, evidence) END,
         updated_at = now()
       WHERE id = ANY($1)`,
      [ids, a.state, RANKS[a.state], a.evidence ?? null],
    );
  } catch (error) {
    // The work itself is recorded: a status that could not follow is corrected by hand.
    console.error("Revision plan not updated:", error instanceof Error ? error.message : error);
  }
}

/** The record of a work was deleted: work handed in with it is to hand in again; what is done stays done. */
export async function releaseEvidence(db: Db, evidence: string): Promise<void> {
  await db
    .query("UPDATE revision_items SET evidence = NULL, status = CASE WHEN status = 'submitted' THEN 'in_progress' ELSE status END, updated_at = now() WHERE evidence = $1", [evidence])
    .catch((error: unknown) => console.error("Revision plan not updated:", error instanceof Error ? error.message : error));
}
