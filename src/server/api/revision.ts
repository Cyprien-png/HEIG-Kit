import { z } from "zod";
import { DAY_KINDS, FEELINGS, ITEM_KINDS, ITEM_STATUSES, MOVE_MODES, addItems, createPlan, deletePlan, getPlan, listPlans, removeItems, setDays, shiftPlan, updateItems, updatePlan } from "../../app/revision.js";
import { recordActivity } from "../../app/revisiontrack.js";
import type { App } from "../app.js";
import type { Router } from "./router.js";
import { HttpError, intParam, readJson, rethrowRefusal } from "./util.js";
import type { IncomingMessage } from "node:http";

// Shapes only: lengths, dates, ranges and references are checked by src/app/revision.ts.
const day = z.object({ day: z.string(), kind: z.enum(DAY_KINDS).optional(), title: z.string().optional(), note: z.string().optional() });
const item = z.object({
  day: z.string(),
  kind: z.enum(ITEM_KINDS),
  title: z.string(),
  instructions: z.string().optional(),
  course: z.string().optional(),
  ref: z.string().optional(),
  minutes: z.number().optional(),
  position: z.number().optional(),
});
const plan = z.object({ title: z.string(), description: z.string().optional(), startsOn: z.string(), endsOn: z.string(), days: z.array(day).max(400).optional(), items: z.array(item).max(500).optional() });
const planPatch = z.object({ title: z.string().optional(), description: z.string().nullable().optional(), startsOn: z.string().optional(), endsOn: z.string().optional(), archived: z.boolean().optional() });
const itemPatch = z.object({
  id: z.number().int(),
  day: z.string().optional(),
  position: z.number().optional(),
  kind: z.enum(ITEM_KINDS).optional(),
  title: z.string().optional(),
  instructions: z.string().nullable().optional(),
  course: z.string().nullable().optional(),
  ref: z.string().nullable().optional(),
  minutes: z.number().nullable().optional(),
  status: z.enum(ITEM_STATUSES).optional(),
  feeling: z.enum(FEELINGS).nullable().optional(),
  comment: z.string().nullable().optional(),
});
const daysChange = z.object({ days: z.array(z.string()).min(1).max(400), kind: z.enum(DAY_KINDS), mode: z.enum(MOVE_MODES).optional(), title: z.string().optional(), note: z.string().optional() });
const activity = z.object({ ref: z.string().regex(/^(video|document|course):.{1,200}$/), state: z.enum(["opened", "started", "finished"]) });

async function body<T extends z.ZodType>(req: IncomingMessage, schema: T): Promise<z.infer<T>> {
  const parsed = schema.safeParse(await readJson(req));
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  throw new HttpError(400, `${issue.path.join(".") || "body"}: ${issue.message}`);
}

/** Refusals of the domain as 404 (no such plan or activity) or 400. */
async function domain<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    rethrowRefusal(error);
    if (error instanceof HttpError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    throw new HttpError(/^No (revision plan|activity) \d+/.test(message) ? 404 : 400, message);
  }
}

/** Revision plans (src/app/revision.ts) and the activity of the web app that moves them. */
export function registerRevisionRoutes(router: Router, app: App): void {
  const id = (params: Record<string, string>) => intParam(params.id, "id");
  const detail = async (planId: number) => {
    const found = await getPlan(app.db, planId);
    if (!found) throw new HttpError(404, "no such plan");
    return found;
  };

  router.get("/api/revision-plans", async ({ url }) => ({ plans: await listPlans(app.db, { archived: url.searchParams.get("archived") === "true" }) }));
  router.post("/api/revision-plans", async ({ req }) => {
    const input = await body(req, plan);
    return domain(() => createPlan(app.db, input));
  });
  router.get("/api/revision-plans/:id", async ({ params }) => detail(id(params)));
  router.patch("/api/revision-plans/:id", async ({ req, params }) => {
    const patch = await body(req, planPatch);
    return domain(() => updatePlan(app.db, id(params), patch));
  });
  router.delete("/api/revision-plans/:id", async ({ params }) => {
    if (!(await deletePlan(app.db, id(params)))) throw new HttpError(404, "no such plan");
    return undefined;
  });

  router.post("/api/revision-plans/:id/items", async ({ req, params }) => {
    const { items } = await body(req, z.object({ items: z.array(item).min(1).max(500) }));
    return domain(async () => ({ ids: await addItems(app.db, id(params), items) }));
  });
  router.patch("/api/revision-plans/:id/items", async ({ req, params }) => {
    const { items } = await body(req, z.object({ items: z.array(itemPatch).min(1).max(500) }));
    return domain(async () => {
      await updateItems(app.db, id(params), items);
      return detail(id(params));
    });
  });
  /** Several at once: the ids are in the body. */
  router.post("/api/revision-plans/:id/items/remove", async ({ req, params }) => {
    const { ids } = await body(req, z.object({ ids: z.array(z.number().int()).min(1).max(500) }));
    return domain(async () => ({ removed: await removeItems(app.db, id(params), ids) }));
  });

  /** Days off, days of review, work days; what is planned there moves as `mode` says. */
  router.post("/api/revision-plans/:id/days", async ({ req, params }) => {
    const change = await body(req, daysChange);
    return domain(() => setDays(app.db, id(params), change));
  });
  router.post("/api/revision-plans/:id/shift", async ({ req, params }) => {
    const { from, days } = await body(req, z.object({ from: z.string(), days: z.number() }));
    return domain(() => shiftPlan(app.db, id(params), from, days));
  });

  /** What only the browser sees: a document opened, a video started or watched to its end. */
  router.post("/api/revision-activity", async ({ req }) => {
    const { ref, state } = await body(req, activity);
    await recordActivity(app.db, { refs: [ref], state: state === "finished" ? "done" : "in_progress", dueOnly: state === "opened" });
    return undefined;
  });
}
