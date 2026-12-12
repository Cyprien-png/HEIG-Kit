# HEIG-Kit

TypeScript toolkit giving HEIG-VD students access to their own GAPS and Cyberlearn data, logging in through SWITCH edu-ID
with the credentials in `.env`. edu-ID two-step login (authenticator app) is supported, and the login session is saved in
`.cache/session.json` so codes are rarely needed.
The repository is also the `heig` Claude Code plugin (`.claude-plugin/`), each skill in `skills/<name>/SKILL.md`, invoked as `heig:<name>`.

## Answering questions about the user's planning, deadlines, courses or homework

Follow the `heig:planning` (`skills/planning/SKILL.md`), `heig:deadlines` (`skills/deadlines/SKILL.md`),
`heig:courses` (`skills/courses/SKILL.md`), `heig:teacher` (`skills/teacher/SKILL.md`, course knowledge base),
`heig:documents` (`skills/documents/SKILL.md`, PDF/DOCX/HTML), `heig:worksheet` (an exercise series recreated with blank space under every question), `heig:visuals` (`skills/visuals/SKILL.md`, manim),
`heig:hqvideo` (`skills/hqvideo/SKILL.md`, High quality videos with Remotion; a video request that does not say it first
asks: normal or High quality, with or without audio),
`heig:studies` (`skills/studies/SKILL.md`, study plan and course sheets), `heig:grades` (`skills/grades/SKILL.md`,
grades and absences), `heig:calendar` (events, exams, overrides), `heig:flashcards` (decks), `heig:quiz` (true/false, QCM and open questions graded by the agent, also aloud), `heig:correct`
(photographed work, QR code), `heig:revision-plan` (revision plans day by day, days off, reviews), `heig:past-exams` (scanned tests of former years: import, énoncé and corrigé, corrections)
and `heig:profile` (weak points, targeted revisions) skills.

## Modules

HEIG-Kit is a template made of optional modules (campus, knowledge, documents, visuals, voice, hqvideo, shortcuts, claude), installed with
`npm run setup -- <module…>` (`--status` to check them). Each module is defined in `src/setup/modules/<id>.ts` (install and
check functions) and registered in `src/setup/registry.ts`; system packages go through `src/setup/system.ts` (Homebrew,
winget, apt, dnf, pacman) so that every module installs on macOS, Linux and Windows. User documentation is in `docs/`;
keep `README.md` short.
Never print or commit the content of `.env` or `.cache/`.

## Layout

- `src/http.ts`: cookie-aware session saved to disk between runs, and HTML form parsing
- `src/auth/eduid.ts`: edu-ID SAML login flow with two-step login codes, reusable for any HES-SO service provider
- `src/gaps/client.ts`: GAPS login (reusing valid sessions, resuming a login waiting for a code), iCalendar schedules of any
  entity, and `sajax()`: many GAPS pages load their content with SAJAX calls (POST rs=<function>&rsargs=<JSON> to the
  page, answer "+:" then JSON); find the function and arguments by watching the page's requests in a browser
- `src/gaps/entities.ts` (people, teachers, rooms, classes of the schedule menu), `student.ts` (study plan and absences
  of "Détails étudiant"), `sheets.ts` (unit and module sheets as Markdown), `grades.ts` (continuous assessment and
  transcript), `render.ts` (Markdown output of `npm run gaps`)
- `src/cyberlearn/client.ts`: Cyberlearn Moodle web services, authenticated with the mobile app token obtained via edu-ID
- `src/cli.ts`: `schedule`, `deadlines`, `courses` and `course` commands, schedule cache, saved session and token, `--mfa-code` handling
- `src/deadlines.ts`: deadlines table rendering
- `src/courses.ts`: course list and course contents as text (HTML of labels and pages converted to text)
- `src/render.ts`: shared box-drawing grid and course colors
- `src/table.ts`: weekly timetable rendering
- `src/dates.ts`: Europe/Zurich date helpers
- `src/paths.ts`: project root, so the CLI runs from any directory
- `src/rag/`: knowledge base: `db.ts` (pgvector, migrations in `rag/migrations/`), `extract.ts` (docling), `chunk.ts`
  (structure-aware chunking, one chunk per exercise), `embed.ts` (Ollama bge-m3), `sources/` (Cyberlearn, local folders, GitHub repositories read with the local git account, listed in `data/github-repos.json`),
  `ingest.ts` (incremental, deduplicated by content hash, curriculum courses = GAPS timetable codes, one run at a time), `search.ts` (hybrid vector + French full-text + exercise numbers)
- `src/server/`: remote server (`npm run server`, `docs/server.md`): `config.ts` (settings, refuses weak ones), `auth.ts` (JWT, login limits, capture tokens), `oauth.ts` (OAuth 2.1 server for claude.ai connectors), `http.ts` (login, MCP, signed downloads, `/api`, web app), `app.ts` (what routes, tools and jobs share), `api/` (REST routes of the web app, one module per domain, `router.ts`, `static.ts`), `files.ts` (which files can be downloaded), `jobs.ts` (render queue, everything back from the worker is untrusted), `push.ts` (notifications by Web Push, `src/webpush.ts`, `docs/notifications.md`), `worker.ts` (runs in the `render` container, no network nor secrets); `src/mcp/tools/remote.ts`: its output tools. Rendering must never run in the process holding the secrets. Images built and published on ghcr.io by `.github/workflows/server-images.yml` (Debian install: `docs/install-debian.md`)
- `src/app/`: domain logic of the web app (`docs/app.md`), plain functions on the database shared by the API, the MCP tools (`src/mcp/tools/study.ts`) and the CLI (`scripts/study.ts`): `calendar.ts` (versioned events in calendars/layers, source sync, manual overrides), `lessons.ts` (programme of each
  lesson read from the Cyberlearn course pages), `snapshots.ts`, `sync.ts` (periodic GAPS and Cyberlearn fetch, run history), `status.ts`, `requests.ts` (request log), `library.ts`, `flashcards.ts`, `quizzes.ts` (true/false, multiple-choice and open questions, attempts saved as they are answered, grading of the open answers by the agent, spoken results), `corrections.ts`, `revision.ts` (revision plans: days, activities, sliding programme) and `revisiontrack.ts` (their statuses, moved by the functions that record the work: call `recordActivity` from any new kind of work), `workcopies.ts` (PDF copies filled in on the web app, submitted as corrections), `profile.ts`, `knowledge.ts` (local or remote knowledge base), `api.ts` (`HeigApi`: `LocalApi` on the database, `RemoteApi` over HTTP)
- `src/accounts/` and `src/identity.ts`: accounts of a shared server (`docs/accounts.md`): `users.ts`, `password.ts` (Argon2id, sealed edu-ID credentials), `src/secretfile.ts` (every file granting access to a school account, session cookies and Cyberlearn token included, is read and written through it: encrypted on a shared server), `vault.ts` (keys in memory only; the key of an account's credentials travels wrapped in its own tokens, `Auth.wrapVaultKey`, never stored: keep it out of the database and the logs), `connect.ts` (edu-ID login of an account); every request runs as the account of its token (`runAs`), `AccountDb` sets it on the database connection and row level security (migration 016) filters personal tables. Never add a route, tool or parameter that takes a user id; a new personal table needs `user_id` and a policy, a new shared one `created_by` and the checks of `src/app/sharing.ts` and `src/app/reuse.ts` (a similar item is refused unless `checked` and `new_because`; only administrators delete shared items, `requireAdminToDelete`). A shared server has no edu-ID credentials in `.env`: Cyberlearn is indexed by the server as the administrator who asks (`Syncer.startIngest`, status page). Accounts are managed by `scripts/users.ts` on the machine only, on purpose: no network route creates one or changes a role
- `src/remote/`: client of a remote server (`HEIG_REMOTE_URL`, `npm run remote -- login`), library push/pull (`npm run library`), past exams sync (`npm run exams`)
- `src/app/exams.ts` (mock exams of the library, Swiss grades) and `src/app/pastexams.ts` (past exams: the `exams` output folder, `<branch>/<year>/<exam>/` with originals, énoncé, corrigé, page images; `scripts/exams.ts`)
- `web/`: the web application (Vite, React, Tailwind, Heroicons; own package.json; the PDF reader and editor are the tiny-editor library, `web/src/lib/pdf.ts`), served by the server from `web/dist`, built in the server image; `npm run setup -- web` builds it locally; `cd web && npm run dev` proxies `/api` to a local server
- `src/services.ts`: logic shared by the CLI and the MCP server; `src/mcp/host.ts`: complete MCP server on the host
  (stdio or `--http` 8766), tools in `src/mcp/tools/`; `src/mcp/server.ts`: knowledge-only MCP server in Docker (8765).
  Add every new feature both as a CLI command and as an MCP tool
- `rag/compose.yml`: Docker services (db, embedder, docling for ingestion only, mcp); kept out of the root so Compose
  does not read the root `.env`
- `data/`: downloaded documents, extracted text and MCP token; `vendor/`: installed programs; never commit them, nor any
  capture of a GAPS or Cyberlearn page (they contain personal data): keep experiments in `.cache/`
- `themes/`: graphic charter of the courses (`docs/themes.md`): `index.ts` (pure functions shared by the renderers, the server
  and the web app: one color per course, moods, colors of videos, documents and chips), `themes.json` (settings, committed
  so that the server and this computer agree); `src/themes.ts` reads and writes it, `scripts/theme.ts` is `npm run theme`
- `modules/documents/`: Markdown → PDF/HTML/DOCX renderer (own package.json: markdown-it, KaTeX, Mermaid, puppeteer;
  pandoc for DOCX), `npm run doc`
- `modules/visuals/render.ts`: ManimGL wrapper (`npm run video`): dry run (`plan.py`: durations of the animations, each
  animation computed halfway, layout check of `layout.py`), parts rendered in parallel (`parts.ts`) and joined with
  FFmpeg, key frames sheet; `heigkit_manim.py`: `CourseScene` template and ready-made scene pieces;
  manim and TinyTeX live in `vendor/` (see `src/vendor.ts`)
- `modules/voice/`: `synth.py` (Kokoro speech synthesis, in `vendor/kokoro`), `track.ts` (soundtrack from the spoken lines);
  `render.ts --voice` speaks the `self.voice` lines of a `CourseScene` (no effect on silent renders)
- `modules/hqvideo/`: High quality videos (`npm run hqvideo`, own package.json: Remotion, React): `render.ts` (narration →
  duration of each line, spoken by `synth.py` with OmniVoice in `vendor/omnivoice` and cached in `.cache/hqvoice`, or read
  in a silent video; the video file bundled with `entry.tsx`; frames drawn in parallel browser tabs; `--check` renders
  only the key frames), `timeline.ts` (timing shared by the renderer and the page, tested), `kit/` (`heigkit`: look,
  `useLines`, `TruthTable`, `Mux`, `Fly`), `voice/reference.wav` (the voice every video clones), `examples/mux.tsx`
- `scripts/setup.ts`: module installer (`npm run setup`)
- `scripts/generated.ts`: lists and reopens generated documents and videos (`npm run generated`), checked by the skills
  before creating anything new
- `scripts/update.ts` (`npm run rag:update`) and `scripts/autoupdate.ts` (daily task: launchd, systemd/cron, schtasks)
- `scripts/mcp-token.ts`: creates the MCP token and prints the `claude mcp add` command
- `scripts/aliases.ts`: installs the `heig:*` terminal shortcuts (`heig-*` on Windows) in the user's shell configuration
- `skills/`: plugin skills; run `claude plugin validate .` after changing them or `.claude-plugin/`

Tests never touch the real `.cache`, `data/` or output folders, and never reach another machine (GAPS, edu-ID, Cyberlearn): `test/helpers/env.ts` points the folders to a temporary root and refuses every non-local `fetch`, keep it that way. Run `npm test` (node:test; domain tests use the local Postgres of `rag/compose.yml` when it runs, and are skipped
otherwise) and `npx tsc --noEmit` after changes; `cd web && npm run build` after changes to the web app.
