/**
 * Revision plan tools (docs/app.md): the agent prepares the material (decks, quizzes, documents, videos), plans it day
 * by day, and comes back on the days of review to change what follows.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { HeigApi } from "../../app/api.js";
import { DAY_KINDS, FEELINGS, ITEM_KINDS, ITEM_STATUSES, MOVE_MODES, formatChange, formatPlan, formatPlans } from "../../app/revision.js";
import { respond } from "../common.js";

const DAY = "YYYY-MM-DD";
const REF =
  "What the activity opens: video:<name> or document:<name> (list_library), deck:<id> (list_decks), quiz:<id> (list_quizzes), exam:<id> (list_past_exams), " +
  "course:<id> (a course document, list_documents). kind video takes a video; reading a document or course; exercise a document, course or exam; cards a deck; quiz a quiz; " +
  "exam a mock exam (document:<statement>) or a past exam. It must exist: leave it out while it is not prepared, and set it later with update_revision_items";
const MODE =
  "What becomes of the open activities: shift slides the whole programme from that day on over the days left (the plan ends later if needed), " +
  "next sends those of that day to the next available day, keep leaves them. Default: shift for off and review, keep for work";

const planId = z.number().int().describe("Plan id, from list_revision_plans");

const itemSchema = z.object({
  day: z.string().describe(`${DAY}, a day of the plan that is not off`),
  kind: z.enum(ITEM_KINDS).describe("video: watch; reading: read a document; exercise: a sheet to fill in and hand in for correction; cards: a deck; quiz; exam: a mock or past exam; review: look at the plan again with the agent; task: anything else"),
  title: z.string().describe("Short, in French, e.g. 'Cartes : relations d'ordre'"),
  instructions: z.string().optional().describe("What to do exactly, in French (Markdown): the part to read, the questions to do, what to understand from it"),
  course: z.string().optional().describe("Course code, e.g. MAD"),
  ref: z.string().optional().describe(REF),
  minutes: z.number().int().min(1).max(1440).optional().describe("Estimated time"),
  position: z.number().int().min(1).optional().describe("Rank in the day; by default after what is there, in the order given"),
});

const daySchema = z.object({
  day: z.string().describe(DAY),
  kind: z.enum(DAY_KINDS).optional().describe("work (default), off: nothing is planned that day, review: the plan is looked at again with the agent"),
  title: z.string().optional().describe("Theme of the day, e.g. 'MAD : relations'"),
  note: z.string().optional(),
});

const patchSchema = itemSchema.partial().extend({
  id: z.number().int().describe("Activity id (#12 in get_revision_plan)"),
  instructions: z.string().nullable().optional(),
  course: z.string().nullable().optional(),
  ref: z.string().nullable().optional().describe(`${REF}; null removes it`),
  minutes: z.number().int().min(1).max(1440).nullable().optional(),
  status: z
    .enum(ITEM_STATUSES)
    .optional()
    .describe("todo (forgets the work done: to do again), in_progress, submitted (handed in, waiting for its correction), done, skipped (set aside). Moves by itself for videos, quizzes, decks and corrections"),
  feeling: z.enum(FEELINGS).nullable().optional().describe("What the student says of it: ok understood, shaky, lost not understood"),
  comment: z.string().nullable().optional().describe("The student's words about it"),
});

export function registerRevisionTools(server: McpServer, api: HeigApi): void {
  const shown = async (id: number, options: { from?: string; to?: string } = {}) => {
    const plan = await api.revisionPlan(id);
    if (!plan) throw new Error(`No revision plan ${id}`);
    return formatPlan(plan, options);
  };

  server.registerTool(
    "list_revision_plans",
    {
      title: "The student's revision plans",
      description: "Revision plans (« plannings de révision ») with their period and progress. Look here before creating one.",
      inputSchema: { archived: z.boolean().optional().describe("Also the archived ones") },
      annotations: { readOnlyHint: true },
    },
    async (a) => respond(async () => formatPlans(await api.revisionPlans(a.archived))),
  );

  server.registerTool(
    "get_revision_plan",
    {
      title: "A revision plan day by day",
      description:
        "Days and activities of a plan, in order, with their status, the results obtained (quiz score, grade) and what the student said of them (understood, shaky, not understood). " +
        "With `day`, that day only, with the full instructions. Read it before changing a plan, and on the days of review: what is NOT UNDERSTOOD or badly done is to be taken up again.",
      inputSchema: { plan: planId, day: z.string().optional().describe(`${DAY}: only this day, or 'today'`), from: z.string().optional().describe(DAY), to: z.string().optional().describe(DAY) },
      annotations: { readOnlyHint: true },
    },
    async (a) =>
      respond(async () => {
        const plan = await api.revisionPlan(a.plan);
        if (!plan) throw new Error(`No revision plan ${a.plan}`);
        const day = a.day === "today" ? plan.today : a.day;
        return formatPlan(plan, day ? { from: day, to: day } : { from: a.from, to: a.to });
      }),
  );

  server.registerTool(
    "create_revision_plan",
    {
      title: "Create a revision plan",
      description:
        "Creates a plan with a title, a description, a period, its special days (off, review) and, now or later with add_revision_items, the activities of each day in the order to do them. " +
        "Ask the student first for the period, the days they are away, the time per day and the exams aimed at; read get_profile, get_calendar and the course material; reuse what exists (list_library, list_decks, list_quizzes). " +
        "Keep a day of review about once a week and some room: a full plan breaks at the first delay.",
      inputSchema: {
        title: z.string().describe("In French, e.g. 'Vacances de Noël : préparer les examens'"),
        description: z.string().optional().describe("In French (Markdown): the goal, the courses, how the plan is organised"),
        starts_on: z.string().describe(DAY),
        ends_on: z.string().describe(`${DAY}, included`),
        days: z.array(daySchema).max(400).optional().describe("Only the days that are off, kept for a review, or have a theme"),
        items: z.array(itemSchema).max(500).optional(),
      },
    },
    async (a) =>
      respond(async () => {
        const plan = await api.createRevisionPlan({ title: a.title, description: a.description, startsOn: a.starts_on, endsOn: a.ends_on, days: a.days, items: a.items });
        return `Plan created; the student opens it on the web app at /plans/${plan.id}.\n\n${formatPlan(plan)}`;
      }),
  );

  server.registerTool(
    "update_revision_plan",
    {
      title: "Change a plan's title, description or period",
      description: "Also archives a plan that is over. Activities outside the new period must be moved or removed first.",
      inputSchema: { plan: planId, title: z.string().optional(), description: z.string().nullable().optional(), starts_on: z.string().optional().describe(DAY), ends_on: z.string().optional().describe(DAY), archived: z.boolean().optional() },
    },
    async (a) => respond(async () => formatPlans([await api.updateRevisionPlan(a.plan, { title: a.title, description: a.description, startsOn: a.starts_on, endsOn: a.ends_on, archived: a.archived })])),
  );

  server.registerTool(
    "delete_revision_plan",
    {
      title: "Delete a revision plan",
      description: "Deletes the plan and its progress for good (the decks, quizzes and documents stay). Only when the student asks for it; otherwise archive it.",
      inputSchema: { plan: planId },
      annotations: { destructiveHint: true },
    },
    async (a) => respond(async () => ((await api.deleteRevisionPlan(a.plan)) ? "Plan deleted." : "No such plan.")),
  );

  server.registerTool(
    "add_revision_items",
    {
      title: "Plan activities",
      description: "Adds activities to days of a plan, in the order given. All are added, or none if one is wrong.",
      inputSchema: { plan: planId, items: z.array(itemSchema).min(1).max(500) },
    },
    async (a) => respond(async () => `Added: ${(await api.addRevisionItems(a.plan, a.items)).map((id, i) => `#${id} ${a.items[i].title} (${a.items[i].day})`).join("; ")}`),
  );

  server.registerTool(
    "update_revision_items",
    {
      title: "Change activities: content, day, order, status",
      description: "Changes one or several activities of a plan: attach the material once prepared (ref), move to another day (day), reorder (position), set the status or what the student says of it. All are changed, or none.",
      inputSchema: { plan: planId, items: z.array(patchSchema).min(1).max(500) },
    },
    async (a) =>
      respond(async () => {
        await api.updateRevisionItems(a.plan, a.items);
        return `${a.items.length} activit${a.items.length === 1 ? "y" : "ies"} changed.`;
      }),
  );

  server.registerTool(
    "remove_revision_items",
    {
      title: "Remove activities from a plan",
      description: "Removes activities for good. To keep a trace of something not done, set its status to skipped instead.",
      inputSchema: { plan: planId, ids: z.array(z.number().int()).min(1).max(500) },
      annotations: { destructiveHint: true },
    },
    async (a) => respond(async () => `${await api.removeRevisionItems(a.plan, a.ids)} removed.`),
  );

  server.registerTool(
    "set_revision_days",
    {
      title: "Days off, days of review, themes",
      description: "Makes days off (a trip, a rest), days of review (the plan is looked at again) or work days, and names them. What is done stays where it is.",
      inputSchema: { plan: planId, days: z.array(z.string()).min(1).max(400).describe(`${DAY}, one or several`), kind: z.enum(DAY_KINDS), mode: z.enum(MOVE_MODES).optional().describe(MODE), title: z.string().optional(), note: z.string().optional() },
    },
    async (a) =>
      respond(async () => {
        const change = await api.setRevisionDays(a.plan, { days: a.days, kind: a.kind, mode: a.mode, title: a.title, note: a.note });
        return `${formatChange(change)}\n\n${await shown(a.plan, { from: [...a.days].sort()[0] })}`;
      }),
  );

  server.registerTool(
    "shift_revision_plan",
    {
      title: "Delay the rest of a plan",
      description: "Slides everything still open from a day on by a number of available days (days off are jumped over), e.g. when the student is two days late.",
      inputSchema: { plan: planId, from: z.string().describe(`${DAY}: the first day to delay; what is open before it does not move`), days: z.number().int().min(1).max(60) },
    },
    async (a) => respond(async () => `${formatChange(await api.shiftRevisionPlan(a.plan, a.from, a.days))}\n\n${await shown(a.plan, { from: a.from })}`),
  );
}
