---
name: revision-plan
description: Creates and follows the user's revision plans ("plannings de révision") on the HEIG-Kit web app - a period cut in days, each with activities to do in order (videos, readings, exercise sheets, flashcards, quizzes, mock exams), days off, and days kept to look at the plan again with what was not understood. Use whenever the user asks to plan their revisions or holidays ("fais-moi un planning de révision pour les vacances", "prépare-moi pour les examens de janvier", "répartis mes révisions"), to change one ("je suis absent mardi et mercredi", "décale tout de deux jours", "ajoute un quiz demain"), to review one ("on fait le bilan du planning", "je n'ai rien compris à la série 5, on reprend"), or asks what they have to revise today.
---

# Revision plans

`<root>` is the plugin root, two levels above this skill's base directory (the folder holding `package.json`). Plans are
personal and live on the remote server when `HEIG_REMOTE_URL` is set, otherwise in the local database. The user follows
them on the web app, page « Plannings » (`/plans`): one day at a time, the activities in order, each with its status.

## Commands

- `npm --prefix <root> run -s plan -- [list [--all]]`, `plan -- show <id> [--day today|YYYY-MM-DD] [--from D] [--to D]`
  (one day alone gives the full instructions; `--json`). MCP: `list_revision_plans`, `get_revision_plan`.
- `plan -- create --file plan.json` (`create_revision_plan`), `plan -- set <id> [--title …] [--description …] [--from D] [--to D]`
  (`update_revision_plan`), `plan -- archive <id>`, `plan -- delete <id>` (only when the user asks).
- `plan -- add <id> --file items.json` (`add_revision_items`), `plan -- edit <id> --file items.json`
  (`update_revision_items`: objects with `id` and what changes), `plan -- remove <id> <item id…>`.
- `plan -- status <id> <item id…> <todo|in_progress|submitted|done|skipped>`.
- `plan -- days <id> <off|review|work> <D…> [--mode shift|next|keep] [--title …]` (`set_revision_days`);
  `plan -- shift <id> <from D> <days>` (`shift_revision_plan`).

```json
{
  "title": "Vacances de Noël : préparer les examens",
  "description": "Ce que vise le planning, les cours, comment il est organisé (Markdown).",
  "startsOn": "2026-12-21", "endsOn": "2027-01-10",
  "days": [
    { "day": "2026-12-21", "title": "MAD : relations" },
    { "day": "2026-12-27", "kind": "off", "title": "Voyage" },
    { "day": "2026-12-31", "kind": "review", "title": "Bilan de la semaine" }
  ],
  "items": [
    { "day": "2026-12-21", "kind": "video", "title": "Les relations d'ordre en images", "course": "MAD", "ref": "video:mad-relations-ordre", "minutes": 10, "instructions": "…" },
    { "day": "2026-12-21", "kind": "cards", "title": "Cartes : relations d'ordre", "course": "MAD", "ref": "deck:12", "minutes": 20 }
  ]
}
```

| `kind` | What it is | `ref` | What moves its status |
|---|---|---|---|
| `video` | a video of the library | `video:<name>` | started: in progress; watched to the end: done |
| `reading` | a document to read | `document:<name>` or `course:<id>` (course material) | opened: in progress; the user ticks it |
| `exercise` | a sheet to fill in and hand in | `document:<name>`, `course:<id>`, `exam:<id>` | copy started: in progress; sent: handed in; corrected: done |
| `cards` | a deck | `deck:<id>` | session opened: in progress; finished: done |
| `quiz` | a quiz | `quiz:<id>` | started: in progress; submitted: done (handed in while open answers wait for your grades) |
| `exam` | a mock or past exam | `document:<statement>`, `exam:<id>` | like `exercise` |
| `review` | looking at the plan again | optional | the user ticks it, or you |
| `task` | anything else | optional | the user ticks it |

`ref` must exist. Leave it out for what is not prepared yet (the page says « en préparation ») and set it with `edit`.

## Creating one

1. **`plan -- list` first**: change the plan that exists rather than making a second one for the same period.
2. **Ask what you cannot read**, in one go: the period, the days away, the time per day, which courses and exams count most.
3. **Read before planning**: the weak points (`heig:profile`), the dates of the exams (`heig:calendar`), the chapters seen
   (`heig:courses`, `heig:teacher`), and what exists already (`library -- items`, `cards -- list`, `quiz -- list`, mock
   and past exams). On a shared server reusing is mandatory, not a courtesy.
4. **Lay out the whole period first**, then prepare the material. Create the plan with its days and its activities
   without `ref`, show the outline to the user, and only then make what is missing (`heig:flashcards`, `heig:quiz`,
   `heig:worksheet`, `heig:documents`, `heig:visuals`), attaching each piece as soon as it exists. Prepare at least the
   first days completely; the rest may follow, since the days of review will change it.
5. **Order within a day**: understand (video, reading), then memorise (cards), then apply (exercises), then check (quiz).
   The order given is the order done. One or two courses a day, 3 to 6 activities, `minutes` on each, within the time
   the user gave.
6. **Come back to things**: a deck or a quiz is planned again some days later (the same `ref` on two days: the second one
   waits for its day). Mock exams go near the end, with time after them for the correction.
7. **Keep it loose**: about one `review` day a week, and some days with little on them. A full plan breaks at the first delay.
8. `instructions` say exactly what to do (which exercises, which pages, what to be able to explain afterwards), in French.

## Changing one

- **Absent, tired, travelling**: `days <id> off <D…>`. `shift` (the default) slides the whole programme over the days left
  and may end the plan later: say so when it does, and ask what to drop if it now ends after the exam. `next` adds that
  day's work to the next available day, for a light day. A day off given back: `days <id> work <D> --mode shift`.
- **Late**: `shift` from the first day left undone, or move only what matters and set the rest to `skipped`.
- What is done or handed in never moves; days off keep their dates.

## A day of review

1. `plan -- show <id> --to today`: the statuses, the results (quiz score, grade, cards to see again) and what the user
   said of each activity (shaky, NOT UNDERSTOOD, their comment). Read the details of what went badly
   (`quiz -- result`, `correction -- show`, `heig:profile`).
2. Talk it through with the user before changing anything: what they do not understand at all, what is acquired.
3. **Not understood at all: start again from zero**, not the same activity once more. Explain it differently
   (`heig:teacher`), plan a new video or reading, easier exercises, then the same quiz again. Make room by removing
   what is acquired, not by overloading the days.
4. Grade and correct what is waiting (`quiz -- grading`, `heig:correct`): an activity stays « en correction » until then.
   For paper work, `correction -- new --plan-item <item id>` (MCP: `plan_item`) ties the correction to its activity.
5. Set the review activity to `done` and sum up in a few lines what changed in the plan.
