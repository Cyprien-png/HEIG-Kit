# Web app, calendar, flashcards, corrections and profile

The remote server ([server.md](server.md)) also serves a web application at the public address: a dashboard for
one student, usable from a phone, a laptop or a wide screen. This page describes how the pieces fit together; the
installation does not change (`npm run server:start`), the web application is built into the `server` image.

## Pieces

| Piece | Where | What |
|---|---|---|
| REST API | `src/server/api/` | `/api/*`, JSON, one route module per domain. Cookie session for the browser, bearer token for agents |
| Web app | `web/` (Vite, React, Tailwind) | Served by the server at `/`, built into the image |
| Domain logic | `src/app/` | Calendar, library, flashcards, corrections, profile, status: plain functions on the database, shared by the API, the MCP tools and the CLI |
| Snapshots and sync | `src/app/sync.ts` | Fetches GAPS and Cyberlearn regularly, keeps the latest state in the database, feeds the calendar |
| MCP tools | `src/mcp/tools/app.ts` | The same features for the agent (remote server and local host) |
| Remote client | `src/remote/` | A local installation talks to the server: remote knowledge base, library push and pull, calendar, cards, corrections |
| Skills | `skills/calendar`, `skills/flashcards`, `skills/correct`, `skills/profile` | Claude Code plugin |

Everything lives in the existing Postgres database (`rag/migrations/003_app.sql` and later).

The web app has four places, the tabs of the phone's bottom bar: **Accueil** (the day, four counters, a radar with the grade of
each course of the current semester on its exercises, corrected exercises and quiz answers together on the Swiss scale,
today's events), **Calendrier**,
**Révision** (revision plans, cards, quizzes, mock exams, courses, library, corrections, profile) and **Études** (study plan with folding years and
modules, grades grouped by module with the credit-weighted module average and the usual promotion rule, the
transcript). The cog opens the settings panel: theme, the account (password, edu-ID connection), logout, and for administrators the
server status and the journal of the accounts ([accounts.md](accounts.md)). On a desktop the same places form the
sidebar.

## Authentication

- Browser: `POST /api/auth/login` (`{"email", "password"}`) sets an `HttpOnly`, `Secure`, `SameSite=Strict` cookie
  holding a JWT of the account. `GET /api/auth/me` describes it (`setup`: `password`, `campus` or null);
  `POST /api/auth/password` and `POST /api/auth/campus` are the two steps of its setup, the second answering `409` with
  `needs` (`credentials`, `code`, `account_password`) until GAPS accepted the login. Until then every other route
  answers `403` with `setup`. State-changing requests with a cookie must also carry the header
  `X-Requested-With: heig-kit` (no cross-site form can add it).
- Agents and the CLI: `Authorization: Bearer <access token>` obtained through OAuth ([server.md](server.md)), as for
  MCP. Every route answers for the account of the token only; shared items carry `createdBy`, `author`, `mine`,
  `editable` and `deletable` (administrators only), and creating a similar one answers `409` with `similar` ([accounts.md](accounts.md)).
- Capture pages (phone): a JWT limited to one correction, for a few hours, in the link of the QR code. It can only
  read and add photos of that correction.

## Calendar: versions and overrides

Every event of the calendar is a row of `calendar_versions`, identified by a stable `key`:

- GAPS lessons: `gaps:<summary>|<start>`; Cyberlearn deadlines: `cyberlearn:<event id>`; manual events: `manual:<uuid>`.
- A sync inserts a new row for a key only when the event differs from the latest row of that source for that key
  (title, times, place…), stamped `fetched_at`, the moment the change was observed. An event missing from the source
  gets a row with `deleted = true`.
- An override by the user or the agent (`source = manual`) is another row for the same key.
- The displayed version of a key is simply its **most recent row**. So an override wins until the source changes
  again after it, at which point the source wins back, as asked.
- Manual events have their own keys and are only changed by the user.

`GET /api/calendar/events/<key>/history` shows every version. Kinds: `lesson`, `deadline`, `exam`, `event`; exams are
deadlines or lessons whose title says TE, examen, test or contrôle, lessons whose course page announces an evaluation
that day, or manual events of kind `exam`.

### Calendars (layers)

Every version belongs to a calendar (`calendars`): the built-in **Horaires** (GAPS lessons), **Examens** and **Rendus**
(Cyberlearn deadlines) receive the source events according to their kind; the user's own calendars (a revision plan
before an exam, created on the page, by the agent with `set_calendar`, or with `npm run calendar -- import`) hold the
rest. A calendar can be hidden, renamed and recolored; deleting one of the user's own deletes its versions, so a source
event moved into it falls back to its previous version. An event changed by hand into another kind follows its kind
into the matching built-in calendar unless it was placed elsewhere on purpose. `GET /api/calendars`,
`POST /api/calendars`, `PATCH|DELETE /api/calendars/<id>`; `GET /api/calendar?calendars=1,4&visible=true`.

### Programme of a lesson

The Cyberlearn sync also stores the contents of every curriculum course page (snapshot `contents`) and reads the
plannings teachers post there ("Lundi 9 novembre — Cours : … — Exercices : …", `src/app/lessons.ts`): each GAPS lesson
gets the programme announced for its day in its details, shown when the lesson is clicked, and a lesson announced as an
evaluation becomes an exam named after the announcement. The lessons are refreshed from the saved schedule after every
Cyberlearn sync, so a planning posted later still reaches the calendar.

## Courses and documents

The Courses page lists the indexed material of each curriculum course and searches it. A document opens as the original
PDF, as Markdown (the extracted text rendered, with the figures the extraction saved in place of their `[figure n : …]`
markers, served by `GET /api/kb/documents/<id>/figures/<n>`, and the raw text of unreadable formulas marked) or as plain
text, page by page with a filter; the Markdown view is the default on phones.

## Library

Generated documents and videos are the files of the output folder, on the server (`outputs` volume, or the folder named by `HEIG_LIBRARY_DIR` in `rag/.env`). The API lists
them, streams them (videos with HTTP range requests, so they seek in the browser) and accepts uploads. A local
installation syncs with `npm run library -- push|pull`: the server is the place where everything ends up, whether the
agent rendered it there or on the user's computer.

Each item carries a course code and tags (`library_tags`): a type among `explication`, `révision`, `exercices`,
`corrigé`, `te blanc`, `vidéo`, and free topics such as `calcul matriciel`. The agent sets them with the
`tag_library_item` MCP tool (`npm run library -- tag <item> --course MAD --tags "exercices,calcul matriciel"`); an item
without saved tags is classified from its name and title (the course codes come from the GAPS snapshots). The web app
lists the library by course then by type, and filters it by course, type and tags; `list_library` gives the same view.

Every list of the Révision part (library, cards, quizzes, mock exams, past exams, courses and their documents, copies,
corrections) shares the same filter bar (`web/src/components/ListFilters.tsx`): a search on the name and what the
item is about, a sort (by course, or by type, or by folder, then newest, oldest, A–Z), the course chips and the
categories of the page (state, kind, result, year, topics). The filters of each page are kept for the browser tab.
Past exams are browsed by folder until a filter or another sort is chosen, which lists the exams of the current folder
and below.

## Mock exams (« Tests blancs »)

The practice exams the agent generates (`heig:teacher`, « TE blanc ») are library documents tagged `te blanc`: a
statement and its solutions, whose names differ only by `-enonce` / `-corrige` (or `solutions`, `bareme`…), so that
`src/app/exams.ts` pairs them into one exam. The **Tests blancs** page (`/exams`, `GET /api/exams`, `list_mock_exams`,
`npm run library -- exams`) lists them by course with what the student did: to do, correction pending, or done with the
grade. A correction answers an exam when its `exam` column names the statement's item (`document:<name>`): the agent
passes it to `create_correction` (`npm run correction -- new --exam …`) when correcting a mock exam, the page's
« Photographier » button creates such a correction itself (capture link at once, the agent then corrects it), and
« Lier » attaches an existing correction. The grade follows the Swiss scale, 1 + 5 × the success ratio to a tenth: by
points when the agent gave points to every exercise, otherwise one point per exercise (half for a partial one). The last
corrected attempt gives the exam's grade, the best one is kept too.

## Past exams (« Anciens TE »)

The scanned written tests of former years, filed as files under the `exams` output folder (`HEIG_EXAMS_DIR`, next to
`documents` and `videos`; on the server inside the library volume): `<branch>/[<sub-branch>/]<year>/<exam>/` with
`original.pdf` (the scan, filled by a former student), `original-vierge.pdf` and `original-corrige.pdf` when the archive
had them, `exam.json` (course, teacher, year, number, variant, source files), the agent's `enonce.md` / `enonce.pdf`
(the printed statement alone, nothing handwritten) and `corrige.md` / `corrige.pdf`, and `pages/p01.png`… rendered with
poppler for the agent to read. `npm run exams -- import <folder>` files an archive (file names such as
`MAD_JHH_24-25_TE1_corrigé.pdf` give everything, `src/app/pastexams.ts`), `exams -- pages|render` prepare and render,
`exams -- push|pull` sync with the server (`GET/PUT/DELETE /api/past-exams/files/<path>`). The **Anciens TE** page
(`/past-exams`, `GET /api/past-exams`, `list_past_exams`, `get_past_exam`, `save_past_exam_text`) walks branches, then
years, then the tests, each with its files, and tracks the student's own attempts like the mock exams: a correction with
`exam` = `exam:<id>` (the page's « Photographier » button, or `create_correction`), graded on the Swiss scale. The
`heig:past-exams` skill describes the agent's work on them.

## PDF reader and work copies (« Copies »)

Every PDF of the application (library, mock exams, past exams, course documents) opens in the same reader
(the [tiny-editor](https://github.com/Cyprien-png/tiny-editor) library, set up in `web/src/lib/pdf.ts`; pdf.js rendered on canvases): pages at the width of the window, so nothing
overflows on a phone; zoom with the buttons, Ctrl or ⌘ + wheel, or two fingers; one finger scrolls; page number and
previous/next; full screen. A PDF opened from a list covers the whole window instead of a small pop-up.

« Faire une copie » (on a mock exam, a clean past exam statement, or « Importer un PDF » on the Copies page) stores a
copy of the PDF on the server (`data/workcopies/<id>/source.pdf`) and opens it in the editor: pen, highlighter, text, shapes
(line, arrow, rectangle, ellipse), eraser, move, undo and redo, with a mouse, a finger or a stylus (once a stylus is seen,
fingers no longer draw, only scroll). Annotations are saved by page in the database a moment after each change, in
coordinates relative to the page, so they follow the zoom and the screen (`src/app/workcopies.ts`). A copy edited from
two devices is protected by a revision number: the second device is told « Modifiée ailleurs » and reloads.

« Sélection » (L) takes what a loop drawn around it mostly holds, or the annotation that is tapped: the frame is
dragged to move it, pulled by a corner to resize it in proportion (strokes, thickness, size of the texts), and its
buttons duplicate (Ctrl or ⌘ + D) or remove it (Suppr); Escape or a tap elsewhere leaves it. A selection belongs to one
page and cannot be dragged out of it. The eraser shows a circle of its reach, drawn by the editor itself, the same in every browser.

A mouse and a stylus are one cursor for the layer of a page (`AnnotLayer.tsx` of the library): drivers, on macOS above
all, can end a stroke under another pointer id than the one it began with, or never end it. An event of another mouse
or stylus pointer therefore finishes the stroke in progress, and so do a lost capture and a window left; a page
must never wait for an event that may not come.

The tools have shortcuts, set with the gear of the toolbar (`shortcuts.ts` of the library, kept in the browser: a
graphics tablet belongs to one computer). A shortcut is a key, alone or with modifiers, or a button of the stylus or
of the mouse, recorded by pressing it; it either selects a tool or lends it while it is held, then gives the previous
one back. By default the button of a stylus (the right button of a mouse) and its eraser end erase while they are
held, the space bar lends the hand, and P, H, E, T, S, V, L select the pen, highlighter, eraser, text, shape, move
and selection tools. A held button only chooses the tool: nothing is erased until the pointer presses the page (the main button of
a mouse, the tip of a stylus). A button pressed or released while the tip stays on the page changes tool in the middle of the stroke: what was
drawn is saved and the stroke goes on with the other tool. A stylus whose button the browser does not report is given
a key in the driver of the tablet, and that key is bound « Tant que maintenu ».

The same settings hold « Formes automatiques » (`autoshape.ts` of the library, off by default, kept in the browser): a pen
stroke whose tip then stays still for half a second becomes the shape it looks like, a straight line, a circle or an
ellipse, or a rectangle; without lifting, sliding moves the end of the line or resizes the shape around its centre, and
lifting saves it as an ordinary shape. A stroke that looks like none of them stays as drawn.

« Soumettre » renders the pages of the copy with their annotations as images, creates a correction from them
(state `received`, linked to the mock exam or past exam, with the choice of counting it in the profile or not) and
sends it: the agent then corrects it like photographed work (`heig:correct`). Routes: `/api/workcopies` (list, create,
`PUT …/source`, `GET …/source`, `PATCH` with `rev`, `DELETE`). The reader loads fonts and decoders from `/pdfjs/`
(copied from the library at build time, see `web/vite.config.ts`).

The editor is changed in tiny-editor, not here: release it there (a `v*` tag), then point `tiny-editor` of
`web/package.json` to the new release (`cd web && npm install <address of the .tgz>`). The annotations it makes must stay
within what `src/app/workcopies.ts` accepts.

## Flashcards

Decks (`decks`) of cards (`cards`, Markdown on both faces, see below) per course. Studying follows a small spaced
repetition scheme (`card_state`: due date, interval, ease, four grades), on the web (keyboard and touch) and through
`GET /api/study`. The agent creates decks from the course material (`create_deck`, `add_flashcards`), the
`heig:flashcards` skill explains how.

A review on the web is a **session** kept on the server (`study_sessions`, `study_session_answers`): the cards of the
study queue in order (shuffled on request), the grade given at each slot, and the position reached. Leaving the page
keeps it; opening the deck again resumes it (`POST /api/study/sessions` returns the session in progress, or starts
one; `discard: true` drops it first, which the deck page asks for with « Recommencer »). Arrows and the strip above the
card move between the slots, each showing the answer given, and a card can be answered again. A card graded « à
revoir » is appended once to the session. « Terminer » closes the session (`PATCH … {finished: true}`); every grade
updates the card's spaced repetition state at once, whether the session is finished or not.

## Quizzes

Quizzes (`quizzes`, `quiz_questions`) of true/false statements, multiple-choice questions (QCM) and open questions, freely mixed: the
agent writes them from the course material (`create_quiz`, `heig:quiz` skill). A true/false question has `answer`; a QCM
has `options` (2 to 8, named A to H) and `correct`, the indexes of the right ones (one or several; the MCP tool and the
HTTP route also take letters), and is right only when exactly the right options are chosen (`quiz_answers.choice`). An open question
has `reference` (the expected answer, never sent to the player before the submission) and `criteria`; every question is
worth `points` (1 by default).

On the web app an attempt is played through `GET /api/quiz-attempts/:id/play` (every question without its answer, what
was answered so far, where it was left): a statement is a card swiped right (true) or left (false), a QCM is ticked, an
open question is a text area (LaTeX between `$…$` is rendered). The questions are visited in any order and can be
marked; each answer is saved as it is given (`PUT …/answers/:question`, retried when the connection is lost,
`web/src/lib/quizsave.ts`) and may change until the student submits from the summary page (`POST …/finish`). The last
question and the marks are kept too (`PUT …/place`), so the attempt is resumed on any device (`open` of the quiz list);
starting over drops it (`DELETE /api/quiz-attempts/:id`, refused once submitted).

The code grades true/false and QCM answers. **Open answers are graded by the agent**, the server calls no model itself:
a submitted attempt with `quiz_answers.correct` null shows a provisional score and the sentence to give the AI;
`list_quiz_gradings` / `grade_quiz` (CLI `quiz -- grading`, `quiz -- grade`; `GET /api/quiz-gradings`,
`POST /api/quiz-attempts/:id/grades`) give it only those answers and record the points (partial ones allowed), `feedback`
and `strengths`, refused for any other kind of question; the student is notified once none waits. Answers count in the
profile once graded, for the part of the points obtained; a provisional score is never the best one.

Quizzes are also played aloud with a voice assistant through `start_quiz` / `answer_quiz` (the options are read with their
letters, the letters said are passed as `choice`; each call records an answer and returns the next question, the last
one returns the result as lines to read); or `npm run quiz -- play` in the terminal. An attempt may shuffle the questions (the « Mélanger » switch of the Quiz page, `shuffle` of `start_quiz`,
`--shuffle` of `play`): the order is kept with the attempt (`question_order`) and the questions are numbered in that order.
Every attempt (`quiz_attempts`, `quiz_answers`) ends with a score and the mistakes with their explanation
and source; an attempt stopped early counts the rest as wrong. Each question may name its `chapter`: the last finished
attempt of every quiz then counts in the profile, one point for or against the chapter per answer (a question without
a chapter is filed by its topic, by the chapter number of its source, or by a chapter keyword in its statement).

## Corrections

1. The agent creates a correction (`create_correction`, no arguments needed), which gives the capture link and its QR
   code at once; it names and describes the correction afterwards (`update_correction`, `PATCH /api/corrections/<id>`)
   while the student photographs, so that neither waits for the other. The capture page refreshes the title by itself.
2. The phone opens the capture page: camera or gallery, rotate, crop, reorder, delete, then **send**. Photos are
   stored under `data/corrections/<id>/`.
3. The agent reads the photos (`get_correction` returns them as images), transcribes each exercise and corrects it
   following the `correct_exercises` prompt: statement, the student's answer as written, verdict (correct, partial,
   wrong), what is wrong and the right way, the probable cause, topics. `submit_correction` stores the result.
4. The web page shows the digital version with two toggles: verdicts only (to find one's mistake first), then the
   full correction. Mistakes are recorded in the profile.

## Revision plans (« Plannings »)

A revision plan (`src/app/revision.ts`, tables `revision_plans`, `revision_days`, `revision_items`) is a title, a
description and a period whose days hold activities in the order to do them. It is personal; the decks, quizzes, videos
and documents it opens are the shared ones. Agents write it (`create_revision_plan` and the other `*_revision_*` tools,
`npm run plan`, skill `heig:revision-plan`); the page « Plannings » lists the plans and opens one on today, with a
strip of days to go to the others.

- **Days** are work days unless a row says `off` (nothing can be planned) or `review` (the plan is looked at again with
  the agent). When a day closes, its open activities follow a mode: `shift` slides the whole programme from that day on
  over the available days (`slide()`; days off keep their dates, titles and reviews travel with their day, the plan
  ends later if needed), `next` sends them to the next available day, `keep` leaves them. What is done or handed in
  never moves. `POST …/shift` delays everything open from a day on.
- **Activities** have a kind (video, reading, exercise, cards, quiz, exam, review, task) and a `ref`, checked when it is
  written: `video:`, `document:`, `course:`, `exam:`, `deck:`, `quiz:`. Without one they show as being prepared.
- **Status**: `todo`, `in_progress`, `submitted` (handed in, waiting for a correction), `done`, `skipped`. It moves with
  the work, whatever the way it is done: the functions that record a quiz attempt, a card session, a work copy or a
  correction call `recordActivity` (`src/app/revisiontrack.ts`), and the browser reports what only it sees (a document
  opened, a video started or watched to 90 %) on `POST /api/revision-activity`. The activity tied to that record moves,
  otherwise one per plan that opens the same thing: the one under way, the latest one due, or a future one only if it is
  the first of its kind (a planned repetition waits for its day). A status never goes back by itself; by hand or over MCP
  it can be set to anything, and `todo` forgets the work done.
- The result (score, grade, cards to see again) is read from the record, not copied. The student adds « compris », « pas
  sûr » or « pas compris » and a comment, which the agent reads on the days of review.

## Profile

`profile_notes`: observations about the student per course and topic (`weakness`, `strength`, `mistake`, `note`),
with an embedding so the agent can search them, and the chapter and section they belong to. `course_chapters` lists the
chapters of a course in order (set by the agent from the unit sheet with `set_course_chapters`, or on the profile page),
each with the topics it covers as keywords and its sections (`sections`, the sub-chapters of the lecture, each with its
own keywords). The profile page shows, per course, a radar with one axis per chapter and the
chapter's status, one of four: **maîtrisé** (70 % or more of the severity-weighted observations are strengths),
**fragile** (40 to 70 %), **en difficulté** (below) or **non évalué** (no observation yet). A note counts for the chapter
it names, else for the chapter whose keywords hold its topic; the rest is listed as « sans chapitre ». The last
attempt of each quiz of the course counts too, one point per answer (see Quizzes). Inside a chapter, the same
assessment is made per section (a note's `section`, else a section keyword matching its topic; for a quiz question, a
keyword in its statement as well): a chapter with sections opens on their own radar and list, with the topics that fell
in no section. On the profile page, the chapter editor takes one chapter per line, « Titre | mot-clé, mot-clé », and
each section on an indented line starting with « - » below its chapter. Setting the
chapters also writes its chapter on each existing note without one (`POST /api/profile/chapters/:course/file` with
`{"all": true}` refiles every note; `PATCH /api/profile/notes/:id` moves a single note). Below the radar:
weak and strong topics, frequent mistakes, what to revise. `revise_weaknesses` is the prompt that turns them into a
revision session.

The profile page has a period selector (Aujourd'hui, 7 jours, 30 jours, Tout): `GET /api/profile?since=today|7d|30d|<day>|<ISO time>`
keeps only the notes written, the work corrected and the last quiz attempts finished from then on (today starts at
midnight in Zurich), so the radars show the level of the day rather than of the whole semester. `get_profile` takes the
same `since`, and the CLI `--since`.

## Markdown

Every text the app shows from the AI or the user (cards, quiz statements and explanations, corrections, event details,
Markdown files of the library) goes through one renderer (`web/src/components/Markdown.tsx`): GFM Markdown with tables,
LaTeX between `$…$` and `$$…$$` (KaTeX), ```` ```mermaid ```` diagrams and charts drawn in the theme's colours
(Mermaid, loaded on first use), ```` ```svg ```` drawings inlined on a paper-white card so that black strokes and
`currentColor` both show. Everything is sanitized (no scripts, styles, frames or `foreignObject`). The MCP tool
descriptions and the skills tell the AI to redraw a student's sketches and graphs this way in corrections.

## Notifications

Réglages → Notifications: on or off for the device, then one switch per kind (document or video ready, correction
done, courses updated). See [notifications.md](notifications.md), also for what an iPhone needs.

## Status

`/api/status` (administrators only; `POST /api/status/ingest` starts the indexation of the administrator's courses; `POST /api/me/sync` lets anyone refresh their own GAPS and Cyberlearn data, and
`/api/admin/users`, `/api/admin/activity?user=` feed the journal) reports what the server can check without Docker access: database, embedding service, extraction
service, render worker (last job), edu-ID session and Cyberlearn token, last syncs (`sync_runs`: GAPS, Cyberlearn, the
Cyberlearn check, and the GitHub repositories the server indexes itself), ingestion (last run,
documents changed on Cyberlearn but not indexed yet), and the last requests (`request_log`: route, status, tool,
whether the token was refused). **Reconnect** runs the edu-ID login again, with a two-step code typed on the page.
