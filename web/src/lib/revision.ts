import { api } from "./api";
import type { PlanFeeling, PlanItemKind, PlanItemStatus, RevisionDay, RevisionItem } from "./types";

export const KIND_LABEL: Record<PlanItemKind, string> = { video: "Vidéo", reading: "Lecture", exercise: "Exercices", cards: "Cartes", quiz: "Quiz", exam: "Test blanc", review: "Bilan du planning", task: "À faire" };
export const STATUS_LABEL: Record<PlanItemStatus, string> = { todo: "à faire", in_progress: "en cours", submitted: "en correction", done: "fait", skipped: "passé" };
export const FEELING_LABEL: Record<PlanFeeling, string> = { ok: "Compris", shaky: "Pas sûr", lost: "Pas compris" };

/** The student's part is over: nothing left to do for them. */
export const isOver = (i: RevisionItem) => i.status === "done" || i.status === "submitted";
export const isOpen = (i: RevisionItem) => i.status === "todo" || i.status === "in_progress";

export function duration(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)} h${rest ? ` ${String(rest).padStart(2, "0")}` : ""}`;
}

export const dayCounts = (d: RevisionDay) => {
  const kept = d.items.filter((i) => i.status !== "skipped");
  return { total: kept.length, over: kept.filter(isOver).length };
};

/**
 * Tells the server what only the browser sees (a document opened, a video started or watched), so that the revision
 * plans holding it move. Without consequence when it fails.
 */
export function reportActivity(ref: string, state: "opened" | "started" | "finished"): void {
  void api("/api/revision-activity", { method: "POST", json: { ref, state } }).catch(() => undefined);
}
