import { ArrowPathIcon, PlayIcon, TrashIcon } from "@heroicons/react/24/outline";
import { Link, useNavigate } from "react-router-dom";
import { CourseChip } from "../components/CourseChip";
import { type FilterSpec, FilterBar, FilteredGroups, MINE, NothingOfMine, useFilterState, useFiltered } from "../components/ListFilters";
import { Badge, Button, Card, Empty, ErrorBox, IconButton, Loading, PageHeader, cx } from "../components/ui";
import { api, useApi } from "../lib/api";
import { relative } from "../lib/format";
import { ShuffleToggle } from "../components/ShuffleToggle";
import { points } from "../components/QuizBits";
import { useShuffle } from "../lib/shuffle";
import type { QuizSummary } from "../lib/types";

/** The score of an attempt as a percentage and a tone. */
export function scoreTone(score: number, total: number): "ok" | "warn" | "bad" {
  const ratio = total ? score / total : 0;
  return ratio >= 0.8 ? "ok" : ratio >= 0.6 ? "warn" : "bad";
}

const KIND_LABEL = { truefalse: "vrai/faux", mcq: "QCM", open: "ouvertes" } as const;
const RESULT_LABEL = { none: "pas encore fait", open: "en cours", pending: "à corriger", ok: "réussi", warn: "à consolider", bad: "à revoir" } as const;
const resultOf = (q: QuizSummary) => (q.open ? RESULT_LABEL.open : q.last?.pending ? RESULT_LABEL.pending : q.last ? RESULT_LABEL[scoreTone(q.last.score, q.last.total)] : RESULT_LABEL.none);

const SPEC: FilterSpec<QuizSummary> = {
  title: (q) => q.title,
  text: (q) => [q.description],
  course: (q) => q.course,
  date: (q) => q.open?.startedAt ?? q.last?.finishedAt ?? q.createdAt,
  categories: (q) => [q.mine && MINE, ...q.kinds.map((k) => KIND_LABEL[k]), resultOf(q)],
  kinds: [MINE, ...Object.values(KIND_LABEL), ...Object.values(RESULT_LABEL)],
  families: [
    { label: "Type", all: "Tous les types", options: Object.values(KIND_LABEL) },
    { label: "Résultat", all: "Tous les résultats", options: Object.values(RESULT_LABEL) },
  ],
};

export function Quizzes() {
  const quizzes = useApi<{ quizzes: QuizSummary[] }>("/api/quizzes");
  const navigate = useNavigate();
  const [shuffle, setShuffle] = useShuffle();
  const list = quizzes.data?.quizzes ?? [];
  const [state, set] = useFilterState("quizzes", "group", [MINE]);
  const filtered = useFiltered(list, SPEC, state);
  const remove = async (q: QuizSummary) => {
    if (!confirm(`Supprimer le quiz « ${q.title} » et ses essais ?`)) return;
    await api(`/api/quizzes/${q.id}`, { method: "DELETE" });
    void quizzes.reload();
  };
  const start = async (q: QuizSummary) => {
    if (q.open) {
      if (q.open.answered > 0 && !confirm("Recommencer depuis le début ? Les réponses de l'essai en cours seront effacées.")) return;
      await api(`/api/quiz-attempts/${q.open.attemptId}`, { method: "DELETE" }).catch(() => undefined);
    }
    const progress = await api<{ attempt: { id: number } }>(`/api/quizzes/${q.id}/attempts`, { method: "POST", json: { mode: "web", shuffle } });
    navigate(`/quiz/play/${progress.attempt.id}`);
  };

  return (
    <div className="space-y-4">
      <PageHeader title="Quiz" actions={<ShuffleToggle on={shuffle} onChange={setShuffle} />} />
      {list.length > 0 && <FilterBar spec={SPEC} state={state} set={set} filtered={filtered} />}
      {quizzes.error && <ErrorBox error={quizzes.error} retry={quizzes.reload} />}
      {quizzes.loading && !quizzes.data ? (
        <Loading />
      ) : list.length === 0 ? (
        <Empty title="Aucun quiz" hint="Demandez à l'agent « fais-moi un quiz sur le chapitre 4 de RXI, avec des vrai/faux, des QCM et des questions ouvertes » : il l'écrit à partir de vos supports, et vous le jouez ici ou à l'oral." />
      ) : filtered.list.length === 0 && state.tags.length === 1 && state.tags[0] === MINE && !state.q.trim() && !state.course && list.length > 0 ? (
        <NothingOfMine show={() => set({ tags: [] })} />
      ) : filtered.list.length === 0 ? (
        <Empty title="Rien ne correspond" hint="Changez les filtres." />
      ) : (
        <FilteredGroups spec={SPEC} filtered={filtered} grid="grid md:grid-cols-2 xl:grid-cols-3 gap-3">
          {(q) => {
            const tone = q.last ? scoreTone(q.last.score, q.last.total) : undefined;
            return (
              <Card key={q.id} className="flex flex-col">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <CourseChip code={q.course} />
                      {q.kinds.map((k) => <Badge key={k}>{KIND_LABEL[k]}</Badge>)}
                    </div>
                    <h2 className="font-semibold mt-1.5 leading-snug">{q.title}</h2>
                    {q.description && <p className="text-sm text-ink-2 mt-1 line-clamp-2">{q.description}</p>}
                    {!q.mine && q.author && <p className="text-xs text-ink-3 mt-1">par {q.author}</p>}
                  </div>
                  {/* A shared quiz is deleted by an administrator only. */}
                  {q.deletable !== false && (
                    <IconButton label="Supprimer" onClick={() => void remove(q)} className="shrink-0 -mr-2 -mt-1">
                      <TrashIcon className="h-4.5 w-4.5" />
                    </IconButton>
                  )}
                </div>
                <div className="mt-3 flex items-end justify-between gap-3 text-sm">
                  <div className="text-ink-2">
                    {q.questions} question{q.questions > 1 ? "s" : ""} · {q.attempts} essai{q.attempts > 1 ? "s" : ""}
                    {q.open && <div className="text-xs text-info font-medium mt-0.5">En cours : {q.open.answered}/{q.open.total} réponses, {relative(q.open.startedAt)}</div>}
                    {q.last && (
                      <div className="text-xs text-ink-3 mt-0.5">
                        Dernier : <Link to={`/quiz/attempts/${q.last.attemptId}`} className={cx("font-semibold tabular-nums", tone === "ok" ? "text-ok" : tone === "warn" ? "text-warn" : "text-bad")}>{points(q.last.score)}/{points(q.last.total)}</Link> {relative(q.last.finishedAt)}
                        {q.last.pending > 0 && <span className="text-info"> · {q.last.pending} à corriger par l'IA</span>}
                        {q.best && q.best.score !== q.last.score && <span> · meilleur {points(q.best.score)}/{points(q.best.total)}</span>}
                      </div>
                    )}
                  </div>
                  {q.open ? (
                    <div className="flex shrink-0 items-center gap-1">
                      <IconButton label="Recommencer depuis le début" className="h-8 w-8" onClick={() => void start(q)}><ArrowPathIcon className="h-4 w-4" /></IconButton>
                      <Button variant="primary" size="sm" onClick={() => navigate(`/quiz/play/${q.open!.attemptId}`)}><PlayIcon className="h-4 w-4" /> Reprendre</Button>
                    </div>
                  ) : (
                    <Button variant="primary" size="sm" className="shrink-0" onClick={() => void start(q)}>
                      <PlayIcon className="h-4 w-4" /> {q.attempts ? "Refaire" : "Commencer"}
                    </Button>
                  )}
                </div>
              </Card>
            );
          }}
        </FilteredGroups>
      )}
    </div>
  );
}
