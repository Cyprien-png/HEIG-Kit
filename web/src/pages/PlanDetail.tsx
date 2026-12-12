import {
  AcademicCapIcon,
  ArrowPathRoundedSquareIcon,
  BookOpenIcon,
  CameraIcon,
  CheckCircleIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  EllipsisHorizontalIcon,
  ExclamationTriangleIcon,
  FilmIcon,
  PencilSquareIcon,
  QrCodeIcon,
  QuestionMarkCircleIcon,
  RectangleStackIcon,
  SunIcon,
} from "@heroicons/react/24/outline";
import { CheckCircleIcon as CheckCircleSolid } from "@heroicons/react/24/solid";
import { type ComponentType, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { CourseChip } from "../components/CourseChip";
import { Markdown, excerpt } from "../components/Markdown";
import { Badge, Button, Empty, ErrorBox, Field, IconButton, Input, Loading, Modal, Segmented, Select, Textarea, cx } from "../components/ui";
import { api, useApi } from "../lib/api";
import { F, addDays, startOfDay } from "../lib/format";
import { FEELING_LABEL, KIND_LABEL, STATUS_LABEL, dayCounts, duration, isOpen, isOver } from "../lib/revision";
import { useShuffle } from "../lib/shuffle";
import type { PlanDayKind, PlanFeeling, PlanItemKind, PlanItemStatus, RevisionDay, RevisionItem, RevisionPlanDetail } from "../lib/types";
import { PlanBar, period } from "./Plans";

const KIND_ICON: Record<PlanItemKind, ComponentType<{ className?: string }>> = {
  video: FilmIcon,
  reading: BookOpenIcon,
  exercise: PencilSquareIcon,
  cards: RectangleStackIcon,
  quiz: QuestionMarkCircleIcon,
  exam: AcademicCapIcon,
  review: ArrowPathRoundedSquareIcon,
  task: CheckIcon,
};
const OPEN_LABEL: Record<PlanItemKind, string> = { video: "Regarder", reading: "Lire", exercise: "Ouvrir la feuille", cards: "Réviser", quiz: "Commencer", exam: "Ouvrir l'énoncé", review: "Ouvrir", task: "Ouvrir" };
const STATUS_TONE = { todo: "neutral", in_progress: "accent", submitted: "info", done: "ok", skipped: "neutral" } as const;
const FEELING_TONE: Record<PlanFeeling, string> = { ok: "border-ok/40 bg-ok-soft text-ok", shaky: "border-warn/40 bg-warn-soft text-warn", lost: "border-bad/40 bg-bad-soft text-bad" };

const longDay = (d: string) => F.dayLong.format(startOfDay(d));
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

type Patch = Partial<Pick<RevisionItem, "day" | "position" | "status">> & { feeling?: PlanFeeling | null; comment?: string | null };

/** A revision plan: one day at a time, its activities in the order to do them. */
export function PlanDetail() {
  const { id = "" } = useParams();
  const [params, setParams] = useSearchParams();
  // The status of an activity moves on other pages and on the server: read again when the page comes back.
  const plan = useApi<RevisionPlanDetail>(`/api/revision-plans/${id}`, [id], { refreshMs: 60_000 });
  const [error, setError] = useState<string>();
  const [editing, setEditing] = useState<"plan" | "day">();
  const [busy, setBusy] = useState(false);

  if (plan.loading && !plan.data) return <Loading />;
  if (!plan.data) return <ErrorBox error={plan.error ?? "Planning introuvable"} retry={plan.reload} />;
  const p = plan.data;
  const wanted = params.get("day") ?? p.today;
  const index = Math.max(0, wanted > p.endsOn ? p.days.length - 1 : p.days.findIndex((d) => d.day === wanted));
  const current = p.days[index];
  const select = (d: string) => setParams(d === p.today ? {} : { day: d }, { replace: true });

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    try {
      await work();
      await plan.reload();
      return true;
    } catch (e) {
      setError(message(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const patch = (items: ({ id: number } & Patch)[]) => run(() => api(`/api/revision-plans/${p.id}/items`, { method: "PATCH", json: { items } }));

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <header>
        <Link to="/plans" className="inline-flex items-center gap-1 text-xs text-ink-2 hover:text-ink"><ChevronLeftIcon className="h-3.5 w-3.5" /> Plannings</Link>
        <div className="mt-1 flex items-start justify-between gap-3">
          <h1 className="min-w-0 break-words text-xl font-semibold tracking-tight md:text-2xl">{p.title}</h1>
          <IconButton label="Modifier le planning" onClick={() => setEditing("plan")} className="shrink-0"><EllipsisHorizontalIcon className="h-5 w-5" /></IconButton>
        </div>
        {p.description && (
          <details className="group mt-1">
            <summary className="cursor-pointer list-none text-sm text-ink-2 group-open:hidden [&::-webkit-details-marker]:hidden"><span className="line-clamp-2">{excerpt(p.description, 260)}</span></summary>
            <Markdown source={p.description} className="text-sm" />
          </details>
        )}
        <div className="mt-3 flex items-center gap-3 text-xs text-ink-2">
          <span className="shrink-0">{period(p)}</span>
          <PlanBar plan={p} />
          <span className="shrink-0 tabular-nums">{p.progress.done}/{p.progress.total}</span>
        </div>
      </header>

      <DayStrip plan={p} current={current.day} onSelect={select} />
      {(error ?? plan.error) && <ErrorBox error={(error ?? plan.error)!} />}
      {p.progress.late > 0 && !p.archived && <Late plan={p} busy={busy} run={run} patch={patch} />}

      <section aria-label={longDay(current.day)} className="rounded-xl border border-line bg-surface shadow-card">
        <header className="flex items-start gap-2 border-b border-line px-4 py-3">
          <div className="min-w-0 flex-1">
            <h2 className="font-semibold first-letter:uppercase">{longDay(current.day)}{current.day === p.today && <span className="font-normal text-ink-2"> · aujourd'hui</span>}</h2>
            {current.title && <p className="text-sm text-ink-2">{current.title}</p>}
          </div>
          {current.minutes > 0 && <span className="mt-1 inline-flex shrink-0 items-center gap-1 text-xs text-ink-2"><ClockIcon className="h-4 w-4" /> {duration(current.minutes)}</span>}
          <Button size="sm" onClick={() => setEditing("day")}>Journée</Button>
        </header>
        {current.kind === "review" && (
          <p className="flex items-start gap-2 border-b border-line bg-info-soft px-4 py-2.5 text-sm text-info">
            <ArrowPathRoundedSquareIcon className="mt-0.5 h-4 w-4 shrink-0" /> Jour de bilan : demandez à l'agent de relire ce planning avec vous. Il voit vos résultats et ce que vous n'avez pas compris, et adapte la suite.
          </p>
        )}
        {current.note && <Markdown source={current.note} className="border-b border-line px-4 py-3 text-sm" />}
        {current.items.length > 0 ? (
          <ol className="divide-y divide-line">
            {current.items.map((i) => <ItemRow key={i.id} item={i} plan={p} day={current} busy={busy} patch={patch} run={run} />)}
          </ol>
        ) : current.kind === "off" ? (
          <div className="px-4 py-10 text-center text-sm text-ink-2"><SunIcon className="mx-auto mb-2 h-7 w-7 text-ink-3" />Jour off. Rien à réviser.</div>
        ) : (
          <Empty title="Rien de prévu ce jour" />
        )}
      </section>

      {editing === "day" && <DayDialog plan={p} day={current} busy={busy} error={error} run={run} onClose={() => setEditing(undefined)} />}
      {editing === "plan" && <PlanDialog plan={p} busy={busy} error={error} run={run} onClose={() => setEditing(undefined)} />}
    </div>
  );
}

/** The days of the plan, the open one in view; each says how far it got. */
function DayStrip({ plan: p, current, onSelect }: { plan: RevisionPlanDetail; current: string; onSelect: (day: string) => void }) {
  const strip = useRef<HTMLDivElement>(null);
  const selected = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const box = strip.current;
    const cell = selected.current;
    // Scrolls the strip only: scrollIntoView would move the page as well.
    if (box && cell) box.scrollLeft = cell.offsetLeft - box.offsetLeft - (box.clientWidth - cell.clientWidth) / 2;
  }, [current]);
  const index = p.days.findIndex((d) => d.day === current);
  const inside = p.today >= p.startsOn && p.today <= p.endsOn;
  return (
    <nav aria-label="Jours du planning" className="flex items-center gap-1">
      <IconButton label="Jour précédent" disabled={index <= 0} onClick={() => onSelect(p.days[index - 1].day)} className="shrink-0"><ChevronLeftIcon className="h-5 w-5" /></IconButton>
      <div ref={strip} className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto overscroll-x-contain py-1">
        {p.days.map((d) => {
          const { total, over } = dayCounts(d);
          const active = d.day === current;
          const late = d.day < p.today && d.items.some(isOpen);
          const state = d.kind === "off" ? "jour off" : `${over} sur ${total}${late ? ", en retard" : ""}${d.kind === "review" ? ", bilan" : ""}`;
          return (
            <button
              key={d.day}
              ref={active ? selected : undefined}
              onClick={() => onSelect(d.day)}
              aria-current={active ? "date" : undefined}
              aria-label={`${longDay(d.day)}, ${state}`}
              className={cx(
                "flex w-13 shrink-0 flex-col items-center rounded-lg border px-1 py-1.5 transition-colors",
                active ? "border-accent bg-accent-soft text-accent" : d.kind === "off" ? "border-transparent text-ink-3 hover:bg-surface-2" : "border-line bg-surface hover:border-line-strong",
              )}
            >
              <span className={cx("text-[11px]", !active && "text-ink-2", d.day === p.today && "font-semibold text-accent")}>{d.day === p.today ? "auj." : F.weekday.format(startOfDay(d.day)).replace(".", "")}</span>
              <span className="text-base font-semibold leading-tight tabular-nums">{Number(d.day.slice(8))}</span>
              <span className={cx("mt-0.5 flex h-4 items-center text-[11px] tabular-nums", late && "font-semibold text-warn")}>
                {d.kind === "off" ? <SunIcon className="h-3.5 w-3.5" /> : total > 0 && over === total ? <CheckCircleSolid className="h-4 w-4 text-ok" /> : d.kind === "review" && total === 0 ? <ArrowPathRoundedSquareIcon className="h-3.5 w-3.5" /> : total > 0 ? `${over}/${total}` : "–"}
              </span>
            </button>
          );
        })}
      </div>
      <IconButton label="Jour suivant" disabled={index >= p.days.length - 1} onClick={() => onSelect(p.days[index + 1].day)} className="shrink-0"><ChevronRightIcon className="h-5 w-5" /></IconButton>
      {inside && current !== p.today && <Button size="sm" onClick={() => onSelect(p.today)} className="shrink-0">Aujourd'hui</Button>}
    </nav>
  );
}

type Run = (work: () => Promise<unknown>) => Promise<boolean>;

/** What was left undone on past days: brought to today, or the whole programme moved on. */
function Late({ plan: p, busy, run, patch }: { plan: RevisionPlanDetail; busy: boolean; run: Run; patch: (items: ({ id: number } & Patch)[]) => Promise<boolean> }) {
  const past = p.days.filter((d) => d.day < p.today && d.items.some(isOpen));
  const late = past.flatMap((d) => d.items.filter(isOpen));
  const next = p.days.find((d) => d.day >= p.today && d.kind !== "off");
  const delay = next && past[0] ? p.days.filter((d) => d.day > past[0].day && d.day <= next.day && d.kind !== "off").length : 0;
  if (late.length === 0) return null;
  const many = late.length > 1;
  return (
    <div className="rounded-xl border border-warn/40 bg-warn-soft px-4 py-3 text-sm">
      <p className="flex items-start gap-2 text-warn"><ExclamationTriangleIcon className="h-5 w-5 shrink-0" /> {late.length} activité{many ? "s" : ""} en retard, depuis {longDay(past[0].day)}.</p>
      {next && (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button size="sm" disabled={busy} onClick={() => void patch(late.map((i) => ({ id: i.id, day: next.day })))}>{many ? "Les" : "La"} reporter {next.day === p.today ? "à aujourd'hui" : `au ${F.day.format(startOfDay(next.day))}`}</Button>
          <Button size="sm" disabled={busy || delay < 1 || delay > 60} title="Tout ce qui reste à faire glisse d'autant de jours" onClick={() => void run(() => api(`/api/revision-plans/${p.id}/shift`, { method: "POST", json: { from: past[0].day, days: delay } }))}>Décaler tout le programme de {delay} jour{delay > 1 ? "s" : ""}</Button>
        </div>
      )}
    </div>
  );
}

function ItemRow({ item: i, plan, day, busy, patch, run }: { item: RevisionItem; plan: RevisionPlanDetail; day: RevisionDay; busy: boolean; patch: (items: ({ id: number } & Patch)[]) => Promise<boolean>; run: Run }) {
  const navigate = useNavigate();
  const [shuffle] = useShuffle();
  const [editing, setEditing] = useState(false);
  const [capture, setCapture] = useState<string>();
  const Icon = KIND_ICON[i.kind];
  const over = isOver(i);
  const paper = i.kind === "exercise" || i.kind === "exam";
  const prepared = Boolean(i.ref) || i.kind === "task" || i.kind === "review";
  const here = `/plans/${plan.id}?day=${day.day}`;

  const open = () =>
    run(async () => {
      // Marked first: the work then belongs to this activity, even when the plan holds the same thing on other days.
      // A quiz or cards done again replace the result shown.
      const again = i.status === "done" && (i.kind === "quiz" || i.kind === "cards");
      if (i.status === "todo" || i.status === "skipped" || again) await api(`/api/revision-plans/${plan.id}/items`, { method: "PATCH", json: { items: [{ id: i.id, status: "in_progress" }] } });
      if (i.kind !== "quiz") return navigate(i.resource!.href!, { state: { back: here } });
      const quizId = i.ref!.split(":")[1];
      const quiz = await api<{ open?: { attemptId: number } }>(`/api/quizzes/${quizId}`);
      const attempt = quiz.open?.attemptId ?? (await api<{ attempt: { id: number } }>(`/api/quizzes/${quizId}/attempts`, { method: "POST", json: { mode: "web", shuffle } })).attempt.id;
      navigate(`/quiz/play/${attempt}`);
    });
  /** Work done on paper: the link to photograph it, its correction tied to this activity. */
  const photograph = () =>
    run(async () => {
      const exam = i.kind === "exam" || i.ref?.startsWith("exam:") ? i.ref : undefined;
      const existing = i.outcome?.kind === "correction" && i.outcome.state === "open" ? i.outcome.href.split("/").at(-1) : undefined;
      const { captureUrl } = existing
        ? await api<{ captureUrl: string }>(`/api/corrections/${existing}/capture-link`, { method: "POST" })
        : await api<{ captureUrl: string }>("/api/corrections", { method: "POST", json: { title: i.title, course: i.course, exam, planItem: i.id, notes: "Photographiez chaque page de vos réponses, dans l'ordre, puis appuyez sur Envoyer." } });
      setCapture(captureUrl);
    });

  const resume = i.outcome?.state === "open" && i.outcome.kind !== "correction" && !over;
  return (
    <li className={cx("flex gap-3 px-4 py-4", i.status === "skipped" && "opacity-60")}>
      <button
        onClick={() => void patch([{ id: i.id, status: i.status === "done" ? "todo" : "done" }])}
        disabled={busy}
        aria-pressed={i.status === "done"}
        aria-label={i.status === "done" ? `Remettre « ${i.title} » à faire` : `Marquer « ${i.title} » comme fait`}
        title={i.status === "done" ? "Remettre à faire" : "Marquer comme fait"}
        className={cx("-m-1 grid h-9 w-9 shrink-0 place-items-center rounded-full text-sm font-semibold tabular-nums transition-colors", i.status === "done" ? "text-ok" : "text-ink-2 hover:bg-surface-2 hover:text-ink")}
      >
        {i.status === "done" ? <CheckCircleSolid className="h-7 w-7" /> : i.status === "submitted" ? <CheckCircleIcon className="h-7 w-7 text-info" /> : <span className={cx("grid h-6.5 w-6.5 place-items-center rounded-full border-2", i.status === "in_progress" ? "border-accent text-accent" : "border-line-strong")}>{i.position}</span>}
      </button>
      <div className="min-w-0 flex-1">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-2">
              <span className="inline-flex items-center gap-1"><Icon className="h-4 w-4" /> {KIND_LABEL[i.kind]}</span>
              <CourseChip code={i.course} />
              {i.minutes && <span>{duration(i.minutes)}</span>}
              {i.status !== "todo" && <Badge tone={STATUS_TONE[i.status]}>{STATUS_LABEL[i.status]}</Badge>}
            </div>
            <h3 className={cx("mt-1 break-words font-medium leading-snug", i.status === "done" && "text-ink-2")}>{i.title}</h3>
          </div>
          <IconButton label={`Modifier « ${i.title} »`} onClick={() => setEditing(true)} className="-mr-2 -mt-1 shrink-0"><EllipsisHorizontalIcon className="h-5 w-5" /></IconButton>
        </div>
        {i.instructions && <Markdown source={i.instructions} className="mt-1.5 text-sm text-ink-2" />}

        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          {resume && i.outcome ? (
            <Button size="sm" variant="primary" onClick={() => navigate(i.outcome!.href, { state: { back: here } })}>Reprendre</Button>
          ) : i.resource?.href ? (
            <Button size="sm" variant={over ? "secondary" : "primary"} disabled={busy} onClick={() => void open()}>{over ? (i.kind === "quiz" || i.kind === "cards" ? "Refaire" : "Rouvrir") : OPEN_LABEL[i.kind]}</Button>
          ) : i.resource?.missing ? (
            <span className="text-xs text-bad">Le contenu ({i.ref}) a été supprimé.</span>
          ) : (
            !prepared && <span className="text-xs text-ink-3">{paper ? "Pas de feuille jointe" : "Contenu en préparation"}</span>
          )}
          {paper && !over && <Button size="sm" disabled={busy} onClick={() => void photograph()}><CameraIcon className="h-4 w-4" /> Photographier</Button>}
          {i.outcome && (over || i.outcome.state !== "open") && <Link to={i.outcome.href} className={cx("text-sm font-medium underline-offset-2 hover:underline", i.outcome.ratio === undefined ? "text-info" : i.outcome.ratio >= 0.8 ? "text-ok" : i.outcome.ratio >= 0.6 ? "text-warn" : "text-bad")}>{i.outcome.label}</Link>}
        </div>
        {(over || i.feeling || i.comment) && <Feedback key={`${i.feeling}:${i.comment}`} item={i} busy={busy} patch={patch} />}
      </div>
      {editing && <ItemDialog item={i} plan={plan} day={day} busy={busy} patch={patch} run={run} onClose={() => setEditing(false)} />}
      {capture && (
        <Modal open onClose={() => setCapture(undefined)} title={i.title}>
          <div className="space-y-3 text-sm">
            <p className="text-ink-2">Ouvrez ce lien sur votre téléphone pour photographier vos pages (valable 6 heures). Une fois envoyées, cette activité passe « en correction » ; demandez ensuite à l'agent de la corriger.</p>
            <a href={capture} className="block break-all rounded-lg bg-surface-2 p-3 font-mono text-xs text-accent">{capture}</a>
            <div className="flex gap-2">
              <Button onClick={() => void navigator.clipboard?.writeText(capture)}>Copier</Button>
              <a href={capture}><Button variant="primary"><QrCodeIcon className="h-4 w-4" /> Ouvrir ici</Button></a>
            </div>
          </div>
        </Modal>
      )}
    </li>
  );
}

/** What the student thinks of it, for the agent on the next review of the plan. */
function Feedback({ item: i, busy, patch }: { item: RevisionItem; busy: boolean; patch: (items: ({ id: number } & Patch)[]) => Promise<boolean> }) {
  const [comment, setComment] = useState(i.comment ?? "");
  const save = () => comment.trim() !== (i.comment ?? "") && void patch([{ id: i.id, comment: comment.trim() || null }]);
  return (
    <div className="mt-3 space-y-2">
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Votre ressenti">
        {(Object.keys(FEELING_LABEL) as PlanFeeling[]).map((f) => (
          <button key={f} disabled={busy} aria-pressed={i.feeling === f} onClick={() => void patch([{ id: i.id, feeling: i.feeling === f ? null : f }])} className={cx("h-8 rounded-full border px-3 text-xs font-medium transition-colors", i.feeling === f ? FEELING_TONE[f] : "border-line text-ink-2 hover:border-line-strong hover:text-ink")}>
            {FEELING_LABEL[f]}
          </button>
        ))}
      </div>
      {(i.feeling || i.comment) && (
        <Input value={comment} maxLength={4000} aria-label="Commentaire" placeholder="Qu'est-ce qui coince ? L'agent le lira au prochain bilan." onChange={(e) => setComment(e.target.value)} onBlur={save} onKeyDown={(e) => e.key === "Enter" && save()} />
      )}
    </div>
  );
}

/** The status by hand, another day, another rank, or out of the plan. */
function ItemDialog({ item: i, plan, day, busy, patch, run, onClose }: { item: RevisionItem; plan: RevisionPlanDetail; day: RevisionDay; busy: boolean; patch: (items: ({ id: number } & Patch)[]) => Promise<boolean>; run: Run; onClose: () => void }) {
  const apply = async (p: Patch) => (await patch([{ id: i.id, ...p }])) && onClose();
  const remove = async () => {
    if (!confirm(`Retirer « ${i.title} » du planning ? Le contenu lui-même n'est pas supprimé.`)) return;
    if (await run(() => api(`/api/revision-plans/${plan.id}/items/remove`, { method: "POST", json: { ids: [i.id] } }))) onClose();
  };
  return (
    <Modal open onClose={onClose} title={i.title}>
      <div className="space-y-4">
        <Field label="Statut">
          <Select className="w-full" value={i.status} disabled={busy} onChange={(e) => void apply({ status: e.target.value as PlanItemStatus })}>
            {(Object.keys(STATUS_LABEL) as PlanItemStatus[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
          </Select>
        </Field>
        <Field label="Jour">
          <Select className="w-full" value={i.day} disabled={busy} onChange={(e) => void apply({ day: e.target.value })}>
            {plan.days.filter((d) => d.kind !== "off" || d.day === i.day).map((d) => <option key={d.day} value={d.day}>{longDay(d.day)}{d.day === plan.today ? " (aujourd'hui)" : ""}</option>)}
          </Select>
        </Field>
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy || i.position <= 1} onClick={() => void apply({ position: i.position - 1 })}>Faire plus tôt</Button>
          <Button disabled={busy || i.position >= day.items.length} onClick={() => void apply({ position: i.position + 1 })}>Faire plus tard</Button>
          <Button variant="danger" disabled={busy} onClick={() => void remove()} className="ml-auto">Retirer</Button>
        </div>
      </div>
    </Modal>
  );
}

const DAY_KIND_HINT: Record<PlanDayKind, string> = {
  work: "Une journée de révision normale.",
  off: "Voyage, repos : rien n'est prévu ces jours-là.",
  review: "Du temps pour revoir le planning avec l'agent et reprendre ce qui n'est pas compris.",
};

/** Days off, days of review: one day or several in a row, and what becomes of their activities. */
function DayDialog({ plan, day, busy, error, run, onClose }: { plan: RevisionPlanDetail; day: RevisionDay; busy: boolean; error?: string; run: Run; onClose: () => void }) {
  const [kind, setKind] = useState<PlanDayKind>(day.kind);
  const [until, setUntil] = useState(day.day);
  const [title, setTitle] = useState(day.title ?? "");
  const [mode, setMode] = useState<"shift" | "next" | "keep">("shift");
  const range = plan.days.filter((d) => d.day >= day.day && d.day <= until);
  const changed = range.filter((d) => d.kind !== kind);
  const open = changed.reduce((n, d) => n + d.items.filter(isOpen).length, 0);
  const asks = kind === "work" ? changed.some((d) => d.kind === "off") : open > 0;
  const modes: { value: typeof mode; label: string }[] =
    kind === "work"
      ? [{ value: "shift", label: "Avancer le programme pour remplir ces jours" }, { value: "keep", label: "Les laisser vides" }]
      : [{ value: "shift", label: "Décaler tout le programme (le planning finit plus tard s'il le faut)" }, { value: "next", label: "Les ajouter au prochain jour disponible" }, { value: "keep", label: "Les laisser où elles sont" }];
  const save = async () => {
    const days = range.map((d) => d.day);
    const done = await run(() => api(`/api/revision-plans/${plan.id}/days`, { method: "POST", json: { days, kind, mode: asks ? mode : "keep", title: title.trim() || undefined } }));
    if (done) onClose();
  };
  return (
    <Modal open onClose={onClose} title={<span className="first-letter:uppercase">{longDay(day.day)}</span>}>
      <div className="space-y-4">
        {error && <ErrorBox error={error} />}
        <div>
          <Segmented value={kind} onChange={setKind} options={[{ value: "work", label: "Travail" }, { value: "off", label: "Jour off" }, { value: "review", label: "Bilan" }]} />
          <p className="mt-2 text-sm text-ink-2">{DAY_KIND_HINT[kind]}</p>
        </div>
        <Field label="Jusqu'au">
          <Select className="w-full" value={until} onChange={(e) => setUntil(e.target.value)}>
            {plan.days.filter((d) => d.day >= day.day).map((d) => <option key={d.day} value={d.day}>{longDay(d.day)}{d.day === day.day ? " (ce jour seulement)" : ""}</option>)}
          </Select>
        </Field>
        <Field label={kind === "off" ? "Motif (facultatif)" : "Thème (facultatif)"}>
          <Input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} placeholder={kind === "off" ? "Voyage" : "MAD : relations"} />
        </Field>
        {asks && (
          <fieldset className="space-y-2 text-sm">
            <legend className="mb-1 text-xs font-medium text-ink-2">{kind === "work" ? "Le programme" : `${open} activité${open > 1 ? "s" : ""} à faire ${range.length > 1 ? "ces jours-là" : "ce jour-là"}`}</legend>
            {modes.map((m) => (
              <label key={m.value} className="flex items-start gap-2"><input type="radio" className="mt-1" checked={mode === m.value} onChange={() => setMode(m.value)} /> {m.label}</label>
            ))}
          </fieldset>
        )}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Annuler</Button>
          <Button variant="primary" disabled={busy} onClick={() => void save()}>Enregistrer</Button>
        </div>
      </div>
    </Modal>
  );
}

function PlanDialog({ plan, busy, error, run, onClose }: { plan: RevisionPlanDetail; busy: boolean; error?: string; run: Run; onClose: () => void }) {
  const navigate = useNavigate();
  const [title, setTitle] = useState(plan.title);
  const [description, setDescription] = useState(plan.description ?? "");
  const [startsOn, setStartsOn] = useState(plan.startsOn);
  const [endsOn, setEndsOn] = useState(plan.endsOn);
  const save = async (patch: object) => (await run(() => api(`/api/revision-plans/${plan.id}`, { method: "PATCH", json: patch }))) && onClose();
  const remove = async () => {
    if (!confirm(`Supprimer le planning « ${plan.title} » et son avancement ? Les cartes, quiz et documents restent.`)) return;
    try {
      await api(`/api/revision-plans/${plan.id}`, { method: "DELETE" });
      navigate("/plans", { replace: true });
    } catch (e) {
      await run(() => Promise.reject(e));
    }
  };
  return (
    <Modal open onClose={onClose} title="Modifier le planning">
      <div className="space-y-4">
        {error && <ErrorBox error={error} />}
        <Field label="Titre"><Input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="Description"><Textarea rows={5} value={description} maxLength={8000} onChange={(e) => setDescription(e.target.value)} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Du"><Input type="date" value={startsOn} max={endsOn} onChange={(e) => setStartsOn(e.target.value)} /></Field>
          <Field label="Au"><Input type="date" value={endsOn} min={startsOn} max={addDays(startsOn, 370)} onChange={(e) => setEndsOn(e.target.value)} /></Field>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="danger" disabled={busy} onClick={() => void remove()}>Supprimer</Button>
          <Button disabled={busy} onClick={() => void save({ archived: !plan.archived })} className="mr-auto">{plan.archived ? "Désarchiver" : "Archiver"}</Button>
          <Button variant="primary" disabled={busy || !title.trim()} onClick={() => void save({ title, description: description.trim() || null, startsOn, endsOn })}>Enregistrer</Button>
        </div>
      </div>
    </Modal>
  );
}
