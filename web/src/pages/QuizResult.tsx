import { ArrowPathIcon, CheckCircleIcon, ClockIcon, MinusCircleIcon, XCircleIcon } from "@heroicons/react/24/outline";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { CourseChip } from "../components/CourseChip";
import { Markdown } from "../components/Markdown";
import { AskGrading, QUIZ_LETTERS as LETTERS, points, typed } from "../components/QuizBits";
import { Badge, Button, Card, ErrorBox, Loading, Segmented, cx } from "../components/ui";
import { api, useApi } from "../lib/api";
import { dateTime } from "../lib/format";
import type { QuizAnswer, QuizResult as Result } from "../lib/types";
import { scoreTone } from "./Quizzes";

/** The score of an attempt, then the mistakes (or every question) with the right answer and why. */
export function QuizResult() {
  const { id } = useParams();
  const navigate = useNavigate();
  // While open answers wait for their grade, the page looks for it.
  const [waiting, setWaiting] = useState(false);
  const result = useApi<Result>(`/api/quiz-attempts/${id}`, [id], { refreshMs: waiting ? 15_000 : undefined });
  const [show, setShow] = useState<"mistakes" | "all">("mistakes");
  const loaded = result.data?.attempt;
  useEffect(() => {
    if (!loaded) return;
    setWaiting(loaded.pending > 0);
    // Not submitted yet: it is still being played.
    if (!loaded.finishedAt) navigate(`/quiz/play/${loaded.id}`, { replace: true });
  }, [loaded, navigate]);
  if (result.error) return <ErrorBox error={result.error} retry={result.reload} />;
  if (!result.data?.attempt.finishedAt) return <Loading />;
  const r = result.data;
  const { attempt, quiz } = r;
  const tone = scoreTone(attempt.score, attempt.maxScore);
  const percent = attempt.maxScore ? Math.round((attempt.score / attempt.maxScore) * 100) : 0;
  const pending = r.answers.filter((a) => a.pending);
  const rows = show === "all" ? r.answers : r.answers.filter((a) => !a.correct);
  const redo = async () => {
    const progress = await api<{ attempt: { id: number } }>(`/api/quizzes/${quiz.id}/attempts`, { method: "POST", json: { mode: "web" } });
    navigate(`/quiz/play/${progress.attempt.id}`);
  };

  return (
    <div className="max-w-3xl mx-auto space-y-4">
      <div>
        <h1 className="text-xl font-semibold flex items-center gap-2 flex-wrap"><CourseChip code={quiz.course} /> {quiz.title}</h1>
        <p className="text-sm text-ink-3 mt-0.5">Terminé le {dateTime(attempt.finishedAt!)} · {attempt.mode === "voice" ? "à l'oral" : attempt.mode === "cli" ? "dans le terminal" : "sur l'app"}</p>
      </div>

      <Card>
        <div className="flex items-center gap-5">
          <div className={cx("relative h-24 w-24 shrink-0 rounded-full grid place-items-center", tone === "ok" ? "text-ok" : tone === "warn" ? "text-warn" : "text-bad")} style={{ background: `conic-gradient(currentColor ${percent}%, var(--surface-2) 0)` }}>
            <div className="h-[4.5rem] w-[4.5rem] rounded-full bg-surface grid place-items-center">
              <span className="text-2xl font-semibold tabular-nums text-ink">{points(attempt.score)}<span className="text-sm text-ink-3">/{points(attempt.maxScore)}</span></span>
            </div>
          </div>
          <div className="min-w-0">
            <div className="text-2xl font-semibold tabular-nums">{percent} %{pending.length > 0 && <span className="ml-2 text-sm font-medium text-info">provisoire</span>}</div>
            <div className="text-sm text-ink-2">{r.mistakes.length === 0 ? (pending.length > 0 ? "Aucune erreur pour l'instant." : "Sans faute.") : `${r.mistakes.length} erreur${r.mistakes.length > 1 ? "s" : ""}${r.mistakes.some(unanswered) ? ", dont des questions sans réponse" : ""}.`}</div>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button variant="primary" size="sm" onClick={() => void redo()}><ArrowPathIcon className="h-4 w-4" /> Refaire</Button>
              <Link to="/quiz"><Button size="sm">Tous les quiz</Button></Link>
            </div>
          </div>
        </div>
        {pending.length > 0 && (
          <div className="mt-4 border-t border-line pt-4">
            <p className="text-sm text-ink-2 mb-2">{pending.length} réponse{pending.length > 1 ? "s" : ""} ouverte{pending.length > 1 ? "s" : ""} à corriger par l'IA. Le score sera complété ici.</p>
            <AskGrading attemptId={attempt.id} />
          </div>
        )}
      </Card>

      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold">{show === "mistakes" ? "À revoir" : "Toutes les questions"}</h2>
        <Segmented size="sm" value={show} onChange={setShow} options={[{ value: "mistakes", label: pending.length > 0 ? `À revoir (${r.mistakes.length + pending.length})` : `Erreurs (${r.mistakes.length})` }, { value: "all", label: `Tout (${r.answers.length})` }]} />
      </div>
      {rows.length === 0 ? (
        <Card><p className="text-sm text-ink-2 text-center py-4">Aucune erreur : rien à revoir.</p></Card>
      ) : (
        <ol className="space-y-2">
          {rows.map((a) => (
            <li key={a.questionId} className={cx("rounded-xl border bg-surface p-4", a.correct || a.pending ? "border-line" : a.points > 0 ? "border-warn/40" : "border-bad/40")}>
              <div className="flex items-start gap-3">
                <VerdictIcon answer={a} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap text-xs text-ink-3">
                    <span className="font-mono">{a.position}</span>
                    {a.topic && <Badge>{a.topic}</Badge>}
                    {a.kind === "open" ? (
                      <span>
                        Question ouverte · {a.pending ? <strong className="text-info">à corriger</strong> : a.text === undefined ? "sans réponse" : "corrigée par l'IA"}
                      </span>
                    ) : a.options ? (
                      <span>
                        QCM · réponse : <strong className="text-ok">{(a.expectedChoice ?? []).map((i) => LETTERS[i]).join(", ")}</strong>
                        {!a.correct && <span> · vous : {a.choice === undefined ? "sans réponse" : a.choice.map((i) => LETTERS[i]).join(", ")}</span>}
                      </span>
                    ) : (
                      <span>
                        Réponse : <strong className={a.expected ? "text-ok" : "text-bad"}>{a.expected ? "vrai" : "faux"}</strong>
                        {!a.correct && <span> · vous : {a.answer === undefined ? "sans réponse" : a.answer ? "vrai" : "faux"}</span>}
                      </span>
                    )}
                    {(a.maxPoints !== 1 || a.kind === "open") && !a.pending && <span className="tabular-nums">{points(a.points)}/{points(a.maxPoints)} pt{a.maxPoints > 1 ? "s" : ""}</span>}
                  </div>
                  <Markdown source={a.statement} className="mt-1 font-medium" />
                  {a.options && (
                    <ul className="mt-2 space-y-1">
                      {a.options.map((o, i) => {
                        const right = a.expectedChoice?.includes(i) ?? false;
                        const chosen = a.choice?.includes(i) ?? false;
                        return (
                          <li key={i} className={cx("flex items-start gap-2 rounded-lg px-2 py-1 text-sm", right ? "bg-ok-soft" : chosen ? "bg-bad-soft" : "")}>
                            <span className={cx("font-mono text-xs font-semibold w-4 shrink-0 pt-0.5", right ? "text-ok" : chosen ? "text-bad" : "text-ink-3")}>{LETTERS[i]}</span>
                            <Markdown source={o} className="flex-1 min-w-0" />
                            {chosen && <span className={cx("text-[11px] shrink-0 pt-0.5", right ? "text-ok" : "text-bad")}>{right ? "votre choix ✓" : "votre choix ✗"}</span>}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                  {a.kind === "open" && <OpenDetails answer={a} />}
                  {a.explanation && <Markdown source={a.explanation} className="mt-1.5 text-sm text-ink-2" />}
                  {a.source && <p className="text-xs text-ink-3 mt-1">{a.source}</p>}
                </div>
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

const unanswered = (a: QuizAnswer) => (a.kind === "open" ? a.text === undefined : a.options ? a.choice === undefined : a.answer === undefined);

function VerdictIcon({ answer }: { answer: QuizAnswer }) {
  const size = "h-5 w-5 shrink-0 mt-0.5";
  if (answer.pending) return <ClockIcon className={cx(size, "text-info")} />;
  if (answer.correct) return <CheckCircleIcon className={cx(size, "text-ok")} />;
  if (answer.points > 0) return <MinusCircleIcon className={cx(size, "text-warn")} />;
  return <XCircleIcon className={cx(size, "text-bad")} />;
}

/** The student's text, what the AI says of it, and the expected answer. */
function OpenDetails({ answer: a }: { answer: QuizAnswer }) {
  return (
    <div className="mt-2 space-y-2 text-sm">
      {a.text !== undefined && (
        <div className="rounded-lg bg-surface-2 px-3 py-2">
          <p className="text-[11px] font-semibold text-ink-3 mb-0.5">Votre réponse</p>
          <Markdown source={typed(a.text)} className="break-words" />
        </div>
      )}
      {a.grading?.strengths && (
        <div className="rounded-lg bg-ok-soft px-3 py-2">
          <p className="text-[11px] font-semibold text-ok mb-0.5">Ce qui est juste</p>
          <Markdown source={a.grading.strengths} />
        </div>
      )}
      {a.grading && (
        <div className={cx("rounded-lg px-3 py-2", a.correct ? "bg-ok-soft" : "bg-warn-soft")}>
          <p className={cx("text-[11px] font-semibold mb-0.5", a.correct ? "text-ok" : "text-warn")}>{a.correct ? "Correction" : "À corriger"}</p>
          <Markdown source={a.grading.feedback} />
        </div>
      )}
      {a.reference && !a.pending && (
        <div className="rounded-lg border border-line px-3 py-2">
          <p className="text-[11px] font-semibold text-ink-3 mb-0.5">Réponse attendue</p>
          <Markdown source={a.reference} />
          {a.criteria && <Markdown source={a.criteria} className="mt-1.5 text-xs text-ink-3" />}
        </div>
      )}
    </div>
  );
}
