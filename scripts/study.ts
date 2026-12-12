/**
 * Calendar, flashcards, corrections, profile, quizzes and revision plans from the terminal (used by the heig:* skills). On a computer connected
 * to a server (HEIG_REMOTE_URL) everything happens there; otherwise in the local database.
 *
 *   npm run calendar -- [--from D] [--to D] [--kind exam] [--course MAD] [--calendar <id|name>] [--json]   events (default: 14 days)
 *   npm run calendar -- show <key>                                                 one event with its details
 *   npm run calendar -- add "TE 2 MAD" 2026-12-05T08:30 [--end …] [--kind exam] [--course MAD] [--location B01] [--calendar …]
 *   npm run calendar -- set <key> [--title …] [--start …] [--end …] [--location …] [--kind …] [--calendar …]
 *   npm run calendar -- remove <key> | reset <key> | history <key> | overrides
 *   npm run calendar -- calendars | calendars add "Révision MAD" [--color #7c3aed] [--description …]
 *   npm run calendar -- calendars set <id> [--name …] [--color …] [--description …] [--visible true|false] | calendars remove <id>
 *   npm run calendar -- import plan.json      a calendar with its events: {"calendar": {"name", "color", "description"} | "<id|name>", "events": [...]}
 *   npm run cards -- [list [--course MAD]] | show <deck id> | create "Title" --course MAD --file cards.json
 *   npm run cards -- add <deck id> --file cards.json | study [<deck id>] | delete-deck <id> | delete-card <id>
 *   npm run correction -- new ["Série 3 MAD"] [--course MAD] [--topic …] [--notes …] [--exam document:<name>]   creates it and prints the QR code at once
 *   npm run correction -- set <id> --title … [--course …] [--topic …] [--notes …] [--exam …] [--no-profile|--profile]   names it while the student photographs (--exam: the TE blanc it answers; --no-profile: leaves it out of the profile, also accepted by `new`)
 *   npm run correction -- list | show <id> [--photos <dir>] | link <id> | submit <id> --file result.json | delete <id>
 *   npm run profile -- [--course MAD] [--since today|7d|YYYY-MM-DD] [--json] | notes [--course …] [--kind …] [--query …] | add --file notes.json | resolve <id>
 *                      | set <id> --chapter "2. Relations" [--section "Ordre"] [--topic …]   refiles or renames a note
 *                      | file <COURSE> [--all]                               writes its chapter on each note without one (every note with --all)
 *                      | chapters [<COURSE>] [--file chapters.json]   (sets them: { "chapters": [ { "title": "…", "keywords": ["…"] } ] })
 *   npm run quiz -- [list [--course RXI]] | show <id> | create --file quiz.json | play <id> [--shuffle] | result <attempt id> | grading [<attempt id>] | grade <attempt id> --file grades.json | delete <id>
 *   npm run plan -- [list [--all]] | show <id> [--day today|D] [--from D] [--to D] | create --file plan.json | set <id> [--title …] [--description …] [--from D] [--to D]
 *   npm run plan -- add <id> --file items.json | edit <id> --file items.json | remove <id> <item id…> | status <id> <item id…> <todo|in_progress|submitted|done|skipped>
 *   npm run plan -- days <id> <off|review|work> <D…> [--mode shift|next|keep] [--title …] [--notes …] | shift <id> <from D> <days> | archive <id> | unarchive <id> | delete <id>
 *                      plan.json: { "title", "description", "startsOn", "endsOn", "days": [{ "day", "kind", "title", "note" }], "items": [{ "day", "kind", "title", "instructions", "course", "ref", "minutes" }] }
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import QRCode from "qrcode";
import { type HeigApi, LocalApi, RemoteApi } from "../src/app/api.js";
import { reuseClaim } from "../src/app/reuse.js";
import { type DayKind, type ItemInput, type ItemPatch, type ItemStatus, type MoveMode, type PlanInput, formatChange, formatPlan, formatPlans } from "../src/app/revision.js";
import { chapterLabel, formatProfile, profileSince } from "../src/app/profile.js";
import { type GradeInput, LETTERS, type QuestionInput, formatPoints, gradingText, kindOf, lettersOf, parseChoice } from "../src/app/quizzes.js";
import { TIME_ZONE } from "../src/dates.js";
import { migrate, openDb } from "../src/rag/db.js";
import { RemoteClient } from "../src/remote/client.js";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    from: { type: "string" },
    to: { type: "string" },
    kind: { type: "string" },
    course: { type: "string" },
    topic: { type: "string" },
    notes: { type: "string" },
    title: { type: "string" },
    start: { type: "string" },
    end: { type: "string" },
    location: { type: "string" },
    url: { type: "string" },
    details: { type: "string" },
    calendar: { type: "string" },
    name: { type: "string" },
    color: { type: "string" },
    description: { type: "string" },
    visible: { type: "string" },
    file: { type: "string" },
    photos: { type: "string" },
    query: { type: "string" },
    limit: { type: "string" },
    json: { type: "boolean", default: false },
    "all-day": { type: "boolean", default: false },
    all: { type: "boolean", default: false },
    chapter: { type: "string" },
    section: { type: "string" },
    shuffle: { type: "boolean", default: false },
    exam: { type: "string" },
    "no-profile": { type: "boolean" },
    profile: { type: "boolean" },
    since: { type: "string" },
    // After a refusal for similar existing decks or quizzes: those looked at (comma separated) and why another is needed.
    checked: { type: "string" },
    "new-because": { type: "string" },
    day: { type: "string" },
    mode: { type: "string" },
    "plan-item": { type: "string" },
  },
});

const [command, action, ...rest] = positionals;
const when = new Intl.DateTimeFormat("fr-CH", { timeZone: TIME_ZONE, weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const time = new Intl.DateTimeFormat("fr-CH", { timeZone: TIME_ZONE, hour: "2-digit", minute: "2-digit" });

/** Local times without offset are Europe/Zurich, like everywhere in HEIG-Kit. */
function isoLocal(value: string | undefined): string | undefined {
  if (!value) return undefined;
  if (/[zZ]$|[+-]\d{2}:\d{2}$/.test(value) || !/T/.test(value)) return value;
  const probe = new Date(`${value}Z`);
  const offset = -new Date(probe.toLocaleString("en-US", { timeZone: TIME_ZONE })).getTime() + new Date(probe.toLocaleString("en-US", { timeZone: "UTC" })).getTime();
  return new Date(probe.getTime() + offset).toISOString();
}

function readJsonFile<T>(file: string | undefined, what: string): T {
  if (!file) throw new Error(`--file <${what}.json> is required`);
  return JSON.parse(readFileSync(file, "utf-8")) as T;
}

const out = (value: unknown) => console.log(values.json ? JSON.stringify(value, null, 2) : value);

async function openApi(): Promise<{ api: HeigApi; close: () => Promise<void> }> {
  const remote = await RemoteClient.fromEnv();
  if (remote) return { api: new RemoteApi(remote), close: async () => {} };
  const db = openDb();
  await migrate(db).catch((error: unknown) => {
    throw new Error(`Database unreachable: run \`npm run rag:start\`, or set HEIG_REMOTE_URL to use your server (${error instanceof Error ? error.message : error})`);
  });
  return { api: new LocalApi(db, { author: "user" }), close: () => db.end() };
}

type EventJson = Awaited<ReturnType<HeigApi["calendarList"]>>[number];
type CalendarJson = Awaited<ReturnType<HeigApi["calendars"]>>[number];

/** A calendar by id, built-in slug or name, as typed on the command line. */
async function pickCalendar(api: HeigApi, ref: string | undefined): Promise<CalendarJson | undefined> {
  if (!ref) return undefined;
  const calendars = await api.calendars();
  const found = calendars.find((c) => String(c.id) === ref || c.slug === ref || c.name.toLowerCase() === ref.toLowerCase());
  if (!found) throw new Error(`No calendar "${ref}". Calendars: ${calendars.map((c) => `${c.id} ${c.name}`).join(", ")}`);
  return found;
}

async function calendar(api: HeigApi): Promise<void> {
  const names = new Map(
    (
      await api.calendars().catch((error: unknown) => {
        if ((error as { status?: number }).status === 404) throw new Error("This server does not know calendars yet: update it (npm run server:update on the server).");
        throw error;
      })
    ).map((c) => [c.id, c.name]),
  );
  const fmt = (events: EventJson[]) =>
    events.length === 0
      ? "No events."
      : events.map((e) => `${when.format(new Date(e.startsAt))}${e.endsAt ? `–${time.format(new Date(e.endsAt))}` : ""}  ${e.kind.padEnd(8)} ${(e.course ?? "").padEnd(6)} ${e.title}${e.location ? ` @ ${e.location}` : ""}  [${names.get(e.calendarId) ?? e.calendarId}]${e.overridden ? "  (modified by hand)" : e.source === "manual" ? "  (manual)" : ""}\n    key: ${e.key}`).join("\n");
  const fmtCalendars = (calendars: CalendarJson[]) => calendars.map((c) => `${String(c.id).padStart(3)}  ${c.visible ? "●" : "○"} ${c.color}  ${c.name}${c.slug ? `  (built in: ${c.slug})` : ""}${c.description ? `\n       ${c.description}` : ""}`).join("\n");
  const kind = values.kind as "lesson" | "deadline" | "exam" | "event" | undefined;
  const calendarId = (await pickCalendar(api, values.calendar))?.id;
  switch (action) {
    case undefined:
    case "list": {
      const from = values.from ? new Date(values.from) : new Date(new Date().setHours(0, 0, 0, 0));
      const to = values.to ? new Date(new Date(values.to).getTime() + (/T/.test(values.to) ? 0 : 86_400_000)) : new Date(from.getTime() + 14 * 86_400_000);
      const events = await api.calendarList(from.toISOString(), to.toISOString(), { kinds: kind ? [kind] : undefined, course: values.course, calendars: calendarId ? [calendarId] : undefined });
      return out(values.json ? events : fmt(events));
    }
    case "show": {
      if (!rest[0]) throw new Error("Usage: npm run calendar -- show <key>");
      const versions = await api.calendarHistory(rest[0]);
      const event = versions[0];
      if (!event || event.deleted) throw new Error(`No event ${rest[0]}`);
      return out(values.json ? event : `${fmt([event])}${event.url ? `\n    ${event.url}` : ""}${event.details ? `\n\n${event.details}` : ""}`);
    }
    case "add": {
      const [title, start] = rest;
      if (!title || !start) throw new Error('Usage: npm run calendar -- add "Title" <start> [--end …] [--kind exam] [--course MAD] [--calendar <id|name>]');
      return out(fmt([await api.calendarAdd({ kind: kind ?? "event", title, course: values.course, startsAt: isoLocal(start)!, endsAt: isoLocal(values.end), allDay: values["all-day"], location: values.location, url: values.url, details: values.details, calendarId })]));
    }
    case "set": {
      if (!rest[0]) throw new Error("Usage: npm run calendar -- set <key> [--title …] [--start …] [--end …] [--location …] [--kind …] [--course …] [--calendar …]");
      return out(fmt([await api.calendarUpdate(rest[0], { kind, title: values.title, course: values.course, startsAt: isoLocal(values.start), endsAt: isoLocal(values.end), location: values.location, url: values.url, details: values.details, allDay: values["all-day"] || undefined, calendarId })]));
    }
    case "remove":
      if (!rest[0]) throw new Error("Usage: npm run calendar -- remove <key>");
      await api.calendarRemove(rest[0]);
      return out(`Removed ${rest[0]}`);
    case "reset": {
      if (!rest[0]) throw new Error("Usage: npm run calendar -- reset <key>");
      const event = await api.calendarReset(rest[0]);
      return out(event ? fmt([event]) : "Manual changes forgotten.");
    }
    case "history": {
      if (!rest[0]) throw new Error("Usage: npm run calendar -- history <key>");
      const versions = await api.calendarHistory(rest[0]);
      return out(values.json ? versions : versions.map((v) => `${v.fetchedAt}  ${v.source}/${v.author}${v.deleted ? " deleted" : ""}  ${v.title}  ${v.startsAt}${v.endsAt ? ` → ${v.endsAt}` : ""}${v.location ? ` @ ${v.location}` : ""}  [${names.get(v.calendarId) ?? v.calendarId}]`).join("\n"));
    }
    case "overrides": {
      const events = await api.calendarOverrides();
      return out(values.json ? events : fmt(events));
    }
    case "calendars": {
      const [sub, ...args] = rest;
      if (!sub) return out(values.json ? await api.calendars() : fmtCalendars(await api.calendars()));
      if (sub === "add") {
        if (!args[0]) throw new Error('Usage: npm run calendar -- calendars add "Name" [--color #7c3aed] [--description …]');
        const created = await api.calendarCreate({ name: args[0], color: values.color, description: values.description });
        return out(values.json ? created : fmtCalendars([created]));
      }
      const target = await pickCalendar(api, args[0]);
      if (!target) throw new Error("Usage: npm run calendar -- calendars [add | set <id> | remove <id>]");
      if (sub === "set") {
        const visible = values.visible === undefined ? undefined : values.visible !== "false";
        const edited = await api.calendarEdit(target.id, { name: values.name, color: values.color, description: values.description, visible });
        return out(values.json ? edited : fmtCalendars([edited]));
      }
      if (sub === "remove") {
        await api.calendarDelete(target.id);
        return out(`Removed calendar ${target.name} and its events.`);
      }
      throw new Error("Usage: npm run calendar -- calendars [add | set <id> | remove <id>]");
    }
    case "import": {
      interface Plan {
        calendar?: string | { name: string; color?: string; description?: string };
        events: { kind?: "lesson" | "deadline" | "exam" | "event"; title: string; course?: string; start: string; end?: string; allDay?: boolean; location?: string; url?: string; details?: string }[];
      }
      const plan = readJsonFile<Plan>(rest[0] ?? values.file, "plan");
      const target = typeof plan.calendar === "object" ? await api.calendarCreate(plan.calendar) : await pickCalendar(api, plan.calendar);
      const added: EventJson[] = [];
      for (const e of plan.events ?? []) {
        added.push(await api.calendarAdd({ kind: e.kind ?? "event", title: e.title, course: e.course, startsAt: isoLocal(e.start)!, endsAt: isoLocal(e.end), allDay: e.allDay, location: e.location, url: e.url, details: e.details, calendarId: target?.id }));
      }
      if (target) names.set(target.id, target.name);
      return out(`${target ? `Calendar ${target.id} "${target.name}"\n` : ""}${fmt(added)}`);
    }
    default:
      throw new Error("Usage: npm run calendar -- [list] | show | add | set | remove | reset | history | overrides | calendars | import");
  }
}

async function cards(api: HeigApi): Promise<void> {
  switch (action) {
    case undefined:
    case "list": {
      const decks = await api.decks(values.course);
      return out(values.json ? decks : decks.length === 0 ? "No decks." : decks.map((d) => `[${d.id}] ${d.course ? `${d.course} · ` : ""}${d.title}: ${d.cards} cards, ${d.due} due, ${d.fresh} new`).join("\n"));
    }
    case "show": {
      const deck = await api.deck(Number(rest[0]));
      if (!deck) throw new Error(`No deck ${rest[0]}`);
      return out(values.json ? deck : [`# ${deck.title} (${deck.course ?? "-"})`, ...deck.cardList.map((c) => `[${c.id}] ${c.front}\n    → ${c.back}`)].join("\n"));
    }
    case "create": {
      if (!rest[0]) throw new Error('Usage: npm run cards -- create "Title" --course MAD --file cards.json');
      const list = readJsonFile<{ cards?: unknown[] } | unknown[]>(values.file, "cards");
      const deck = await api.createDeck({ title: rest[0], course: values.course, description: values.details, reuse: reuseClaim(values.checked, values["new-because"]) }, (Array.isArray(list) ? list : (list.cards ?? [])) as never);
      return out(`Deck ${deck.id} "${deck.title}" created with ${deck.cards} cards.`);
    }
    case "add": {
      const list = readJsonFile<{ cards?: unknown[] } | unknown[]>(values.file, "cards");
      const added = await api.addCards(Number(rest[0]), (Array.isArray(list) ? list : (list.cards ?? [])) as never);
      return out(`${added.length} cards added.`);
    }
    case "study": {
      const queue = await api.study(rest[0] ? Number(rest[0]) : undefined, values.limit ? Number(values.limit) : undefined);
      return out(values.json ? queue : queue.length === 0 ? "Nothing due." : queue.map((c) => `[${c.id}] ${c.front}`).join("\n"));
    }
    case "delete-deck":
      return out((await api.deleteDeck(Number(rest[0]))) ? "Deck deleted." : "No such deck.");
    case "delete-card":
      return out((await api.deleteCard(Number(rest[0]))) ? "Card deleted." : "No such card.");
    default:
      throw new Error("Usage: npm run cards -- [list] | show | create | add | study | delete-deck | delete-card");
  }
}

async function correction(api: HeigApi): Promise<void> {
  switch (action) {
    case "new": {
      // No title needed: the QR code comes out at once, `set` names the correction while the student photographs.
      const c = await api.createCorrection({ title: rest[0] ?? values.title, course: values.course, topic: values.topic, notes: values.notes, exam: values.exam, affectsProfile: values["no-profile"] ? false : undefined, planItem: values["plan-item"] ? Number(values["plan-item"]) : undefined });
      if (values.json) return out(c);
      console.log(`Correction ${c.id} created. Scan this code with your phone to photograph your work:\n`);
      console.log(await QRCode.toString(c.captureUrl, { type: "terminal", small: true }));
      console.log(`Link (valid 6 hours): ${c.captureUrl}`);
      if (!rest[0] && !values.title) console.log(`\nName it meanwhile: npm run correction -- set ${c.id} --title "…" --course <CODE> [--topic …] [--notes …]`);
      return;
    }
    case "set": {
      if (!rest[0] || (values.title === undefined && values.course === undefined && values.topic === undefined && values.notes === undefined && values.exam === undefined)) throw new Error("Usage: npm run correction -- set <id> [--title …] [--course CODE] [--topic …] [--notes …] [--exam document:<name>|none]");
      const c = await api.updateCorrection(rest[0], { title: values.title, course: values.course, topic: values.topic, notes: values.notes, exam: values.exam === "none" ? null : values.exam, affectsProfile: values["no-profile"] ? false : values.profile ? true : undefined });
      return out(values.json ? c : `Correction ${c.id}: ${c.title}${c.course ? ` (${c.course})` : ""}${c.exam ? ` · ${c.exam}` : ""}`);
    }
    case "link": {
      if (!rest[0]) throw new Error("Usage: npm run correction -- link <id>");
      const link = await api.captureLink(rest[0]);
      if (values.json) return out({ captureUrl: link });
      console.log(await QRCode.toString(link, { type: "terminal", small: true }));
      return console.log(link);
    }
    case undefined:
    case "list": {
      const list = await api.corrections({ course: values.course });
      return out(values.json ? list : list.length === 0 ? "No corrections." : list.map((c) => `${c.id}  ${c.state.padEnd(9)} ${(c.course ?? "").padEnd(6)} ${c.title}  (${c.photos.length} photos, ${c.createdAt.slice(0, 16)})${c.exam ? `  [${c.exam}]` : ""}`).join("\n"));
    }
    case "show": {
      if (!rest[0]) throw new Error("Usage: npm run correction -- show <id> [--photos <folder>]");
      const c = await api.correction(rest[0]);
      if (!c) throw new Error(`No correction ${rest[0]}`);
      if (values.photos) {
        mkdirSync(values.photos, { recursive: true });
        const saved: string[] = [];
        for (const [i, p] of (await api.correctionPhotos(c.id)).entries()) {
          const file = path.join(values.photos, `${String(i + 1).padStart(2, "0")}-${p.id}.${p.contentType.split("/")[1].replace("jpeg", "jpg")}`);
          writeFileSync(file, p.data);
          saved.push(file);
        }
        if (!values.json) console.log(`Photos saved:\n${saved.join("\n")}`);
      }
      return out(values.json ? c : `${c.title} (${c.course ?? "-"}) · ${c.state} · ${c.photos.length} photos${c.notes ? `\nNotes: ${c.notes}` : ""}${c.result ? `\n\n${c.result.summary}\n${c.result.exercises.map((e) => `- ${e.number}: ${e.verdict}${e.cause ? ` (${e.cause})` : ""}`).join("\n")}` : ""}`);
    }
    case "submit": {
      if (!rest[0]) throw new Error("Usage: npm run correction -- submit <id> --file result.json");
      const result = readJsonFile<{ result?: unknown }>(values.file, "result");
      const c = await api.submitCorrection(rest[0], ((result as { result?: unknown }).result ?? result) as never);
      return out(`Correction ${c.id} stored: ${c.result?.exercises.length} exercises.`);
    }
    case "delete":
      return out((await api.deleteCorrection(rest[0] ?? "")) ? "Correction deleted." : "No such correction.");
    default:
      throw new Error("Usage: npm run correction -- new | set | list | show | link | submit | delete");
  }
}

async function profile(api: HeigApi): Promise<void> {
  switch (action) {
    case undefined:
    case "summary": {
      const summary = await api.profile(values.course, profileSince(values.since));
      return out(values.json ? summary : formatProfile(summary as never));
    }
    case "notes": {
      const notes = values.query ? await api.searchNotes(values.query, values.course) : await api.profileNotes({ course: values.course, kind: values.kind as never, topic: values.topic });
      return out(values.json ? notes : notes.length === 0 ? "No notes." : notes.map((n) => `[${n.id}] ${n.createdAt.slice(0, 10)}  ${(n.course ?? "").padEnd(6)} ${n.kind.padEnd(8)} ${n.topic}: ${n.text}`).join("\n"));
    }
    case "add": {
      const list = readJsonFile<{ notes?: unknown[] } | unknown[]>(values.file, "notes");
      return out(`${(await api.addNotes((Array.isArray(list) ? list : (list.notes ?? [])) as never)).length} notes recorded.`);
    }
    case "resolve":
      return out((await api.resolveNote(Number(rest[0]))) ? "Note resolved." : "No such note.");
    case "set": {
      if (!rest[0] || (values.chapter === undefined && values.section === undefined && values.topic === undefined)) throw new Error("Usage: npm run profile -- set <id> --chapter \"2. Relations\" [--section \"Ordre\"] [--topic …]");
      const note = await api.updateNote(Number(rest[0]), { chapter: values.chapter === "" ? null : values.chapter, section: values.section === "" ? null : values.section, topic: values.topic });
      return out(values.json ? note : note ? `Note ${note.id}: ${note.topic}${note.chapter ? ` · ${note.chapter}` : ""}${note.section ? ` › ${note.section}` : ""}` : "No such note.");
    }
    case "file": {
      const course = rest[0] ?? values.course;
      if (!course) throw new Error("Usage: npm run profile -- file <COURSE> [--all]");
      const r = await api.fileNotes(course, values.all);
      return out(values.json ? r : `${r.filed} notes filed under the chapters of ${course.toUpperCase()}.${r.unassigned.length ? `\nUnder no chapter: ${r.unassigned.join(", ")}` : ""}`);
    }
    case "chapters": {
      const course = rest[0] ?? values.course;
      if (values.file) {
        if (!course) throw new Error("Give the course: npm run profile -- chapters MAD --file chapters.json");
        const list = readJsonFile<{ chapters?: unknown[] } | unknown[]>(values.file, "chapters");
        return out(values.json ? await api.setChapters(course, (Array.isArray(list) ? list : (list.chapters ?? [])) as never) : `${(await api.setChapters(course, (Array.isArray(list) ? list : (list.chapters ?? [])) as never)).length} chapters set for ${course.toUpperCase()}.`);
      }
      const chapters = await api.chapters(course);
      return out(values.json ? chapters : chapters.length === 0 ? "No chapters set." : chapters.map((c) => `${c.course.padEnd(6)} ${chapterLabel(c)}${c.keywords.length ? `  (${c.keywords.join(", ")})` : ""}${c.sections.map((x) => `\n         ${c.position}.${x.position} ${x.title}${x.keywords.length ? `  (${x.keywords.join(", ")})` : ""}`).join("")}`).join("\n"));
    }
    default:
      throw new Error("Usage: npm run profile -- [summary] | notes | add | resolve | set | file | chapters");
  }
}

async function quiz(api: HeigApi): Promise<void> {
  type Result = Awaited<ReturnType<HeigApi["finishQuiz"]>>;
  const fmtResult = (r: Result) => {
    const lines = [`${r.quiz.course ? `${r.quiz.course} · ` : ""}${r.quiz.title}: ${formatPoints(r.attempt.score)}/${formatPoints(r.attempt.maxScore)}${!r.attempt.finishedAt ? " (en cours)" : r.attempt.pending ? ` (provisoire : ${r.attempt.pending} à corriger, quiz -- grading ${r.attempt.id})` : ""}`];
    for (const a of r.answers) {
      const verdict = a.kind === "open"
        ? a.text === undefined ? "sans réponse" : a.pending ? "à corriger" : `${formatPoints(a.points)}/${formatPoints(a.maxPoints)}`
        : a.options
        ? `${lettersOf(a.expectedChoice ?? [])}${a.choice === undefined ? ", sans réponse" : a.correct ? "" : `, répondu ${lettersOf(a.choice)}`}`
        : `${a.expected ? "VRAI" : "FAUX"}${a.answer === undefined ? ", sans réponse" : a.correct ? "" : `, répondu ${a.answer ? "vrai" : "faux"}`}`;
      lines.push(`  ${a.pending ? "…" : a.correct ? "✓" : "✗"} ${a.position}. ${a.statement}  [${verdict}]${a.grading ? `\n      ${a.grading.feedback}` : ""}${!a.correct && !a.pending && a.explanation ? `\n      ${a.explanation}${a.source ? ` (${a.source})` : ""}` : ""}`);
    }
    return lines.join("\n");
  };
  switch (action) {
    case undefined:
    case "list": {
      const quizzes = await api.quizzes(values.course);
      return out(values.json ? quizzes : quizzes.length === 0 ? "No quizzes." : quizzes.map((q) => `[${q.id}] ${(q.course ?? "").padEnd(6)} ${q.title}${q.kind === "truefalse" ? "" : ` (${q.kinds.map((k) => ({ truefalse: "vrai/faux", mcq: "QCM", open: "ouvertes" })[k]).join(", ")})`}: ${q.questions} questions, ${q.attempts} attempts${q.open ? `, in progress ${q.open.answered}/${q.open.total}` : ""}${q.last ? `, last ${formatPoints(q.last.score)}/${formatPoints(q.last.total)}${q.last.pending ? ` (attempt ${q.last.attemptId}: ${q.last.pending} to grade)` : ""}` : ""}${q.best ? `, best ${formatPoints(q.best.score)}/${formatPoints(q.best.total)}` : ""}`).join("\n"));
    }
    case "show": {
      const q = await api.quiz(Number(rest[0]));
      if (!q) throw new Error(`No quiz ${rest[0]}`);
      return out(values.json ? q : `[${q.id}] ${q.course ? `${q.course} · ` : ""}${q.title}${q.description ? `\n${q.description}` : ""}\n${q.questionList.map((x) => `${x.position}. ${x.statement}${x.options ? `${x.options.map((o, i) => `\n   ${LETTERS[i]}. ${o}`).join("")}\n   → ${lettersOf(x.correct ?? [])}` : kindOf(x) === "open" ? `\n   → (${formatPoints(x.points ?? 1)} pt) ${x.reference}${x.criteria ? ` [${x.criteria}]` : ""}` : ` → ${x.answer ? "VRAI" : "FAUX"}`}${x.explanation ? `\n   ${x.explanation}` : ""}${x.source ? ` (${x.source})` : ""}`).join("\n")}`);
    }
    case "create": {
      const plan = readJsonFile<{ title: string; course?: string; description?: string; questions: QuestionInput[] }>(values.file, "quiz");
      const q = await api.createQuiz({ title: plan.title, course: plan.course ?? values.course, description: plan.description, reuse: reuseClaim(values.checked, values["new-because"]) }, plan.questions);
      return out(`Quiz ${q.id} "${q.title}" created with ${q.questionList.length} questions.`);
    }
    case "play": {
      if (!rest[0]) throw new Error("Usage: npm run quiz -- play <id> [--shuffle]");
      let progress = await api.startQuiz(Number(rest[0]), "cli", values.shuffle);
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try {
        while (progress.next) {
          const next = progress.next;
          const head = `${next.position}/${progress.attempt.total}  ${next.statement}`;
          let answer: boolean | number[] | string | undefined;
          if (next.kind === "open") {
            const reply = (await rl.question(`${head}\n  votre réponse (${formatPoints(next.points)} pt) / quitter (q) > `)).trim();
            if (/^q(uit|uitter)?$/i.test(reply)) break;
            answer = reply || undefined;
          } else if (next.options) {
            const reply = (await rl.question(`${head}\n${next.options.map((o, i) => `  ${LETTERS[i]}. ${o}`).join("\n")}\n  ${next.multiple ? "lettres, plusieurs réponses (ex. A C)" : "lettre"} / quitter (q) > `)).trim();
            if (/^q(uit|uitter)?$/i.test(reply)) break;
            answer = parseChoice(reply, next.options.length);
          } else {
            const reply = (await rl.question(`${head}\n  vrai (v) / faux (f) / quitter (q) > `)).trim().toLowerCase();
            if (reply.startsWith("q")) break;
            if (/^[vfyntojn]/.test(reply)) answer = /^[vyotj]/.test(reply);
          }
          if (answer === undefined) continue;
          const r = await api.answerQuiz(progress.attempt.id, answer, next.id);
          progress = r;
          if (r.result) return out(`\n${fmtResult(r.result)}`);
        }
      } finally {
        rl.close();
      }
      return out(`\n${fmtResult(await api.finishQuiz(progress.attempt.id))}`);
    }
    case "result": {
      const r = await api.quizResult(Number(rest[0]));
      if (!r) throw new Error(`No attempt ${rest[0]}`);
      return out(values.json ? r : fmtResult(r));
    }
    case "grading": {
      const attempts = await api.quizGradings(rest[0] === undefined ? undefined : Number(rest[0]));
      return out(values.json ? attempts : attempts.length === 0 ? "No open answer to grade." : attempts.map(gradingText).join("\n\n---\n\n"));
    }
    case "grade": {
      if (!rest[0]) throw new Error("Usage: npm run quiz -- grade <attempt id> --file grades.json");
      const { grades } = readJsonFile<{ grades: GradeInput[] }>(values.file, "grades");
      return out(fmtResult(await api.gradeQuiz(Number(rest[0]), grades)));
    }
    case "delete":
      return out((await api.deleteQuiz(Number(rest[0]))) ? "Quiz deleted." : "No such quiz.");
    default:
      throw new Error("Usage: npm run quiz -- [list] | show <id> | create --file quiz.json | play <id> [--shuffle] | result <attempt id> | grading [<attempt id>] | grade <attempt id> --file grades.json | delete <id>");
  }
}

async function plan(api: HeigApi): Promise<void> {
  const id = Number(rest[0]);
  const needId = () => {
    if (!Number.isInteger(id) || id < 1) throw new Error("Usage: npm run plan -- [list] | show|set|add|edit|remove|status|days|shift|archive|unarchive|delete <plan id> …");
  };
  const show = async (options: { from?: string; to?: string } = {}) => {
    const found = await api.revisionPlan(id);
    if (!found) throw new Error(`No revision plan ${rest[0]}`);
    const day = values.day === "today" ? found.today : values.day;
    return out(values.json ? found : formatPlan(found, day ? { from: day, to: day } : options));
  };
  // A file holds the list itself or { "items": [...] }.
  const items = <T>() => {
    const content = readJsonFile<T[] | { items: T[] }>(values.file, "items");
    return Array.isArray(content) ? content : content.items;
  };
  if (action !== undefined && action !== "list" && action !== "create") needId();
  switch (action) {
    case undefined:
    case "list": {
      const plans = await api.revisionPlans(values.all);
      return out(values.json ? plans : formatPlans(plans));
    }
    case "show":
      return show({ from: values.from, to: values.to });
    case "create": {
      const created = await api.createRevisionPlan(readJsonFile<PlanInput>(values.file, "plan"));
      return out(values.json ? created : `Plan ${created.id} created.\n\n${formatPlan(created)}`);
    }
    case "set":
      return out(formatPlans([await api.updateRevisionPlan(id, { title: values.title, description: values.description, startsOn: values.from, endsOn: values.to })]));
    case "archive":
    case "unarchive":
      return out(formatPlans([await api.updateRevisionPlan(id, { archived: action === "archive" })]));
    case "add":
      return out(`Added: ${(await api.addRevisionItems(id, items<ItemInput>())).map((i) => `#${i}`).join(" ")}`);
    case "edit":
      await api.updateRevisionItems(id, items<ItemPatch>());
      return show();
    case "remove":
      return out(`${await api.removeRevisionItems(id, rest.slice(1).map(Number))} removed.`);
    case "status":
      await api.updateRevisionItems(id, rest.slice(1, -1).map((i) => ({ id: Number(i), status: rest.at(-1) as ItemStatus })));
      return out("Status changed.");
    case "days":
      return out(formatChange(await api.setRevisionDays(id, { kind: rest[1] as DayKind, days: rest.slice(2), mode: values.mode as MoveMode | undefined, title: values.title, note: values.notes })));
    case "shift":
      return out(formatChange(await api.shiftRevisionPlan(id, rest[1], Number(rest[2]))));
    case "delete":
      return out((await api.deleteRevisionPlan(id)) ? "Plan deleted." : "No such plan.");
    default:
      throw new Error(`Unknown command "${action}". See the top of scripts/study.ts.`);
  }
}

async function main(): Promise<void> {
  const commands: Record<string, (api: HeigApi) => Promise<void>> = { calendar, cards, correction, profile, quiz, plan };
  const run = commands[command];
  if (!run) throw new Error("Usage: npm run calendar|cards|correction|profile|quiz|plan -- …");
  const { api, close } = await openApi();
  try {
    await run(api);
  } finally {
    await close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
