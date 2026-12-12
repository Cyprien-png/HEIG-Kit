import { ArrowLeftIcon, ArrowRightIcon, BookmarkIcon, CheckIcon, XMarkIcon } from "@heroicons/react/24/outline";
import { BookmarkIcon as BookmarkSolid } from "@heroicons/react/24/solid";
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Markdown } from "../components/Markdown";
import { QUIZ_LETTERS, points, typed } from "../components/QuizBits";
import { AnswerButton, Session, SessionCard, type SlotState } from "../components/Session";
import { CardBody, type SwipeCardHandle, SwipeCard, cardNumber } from "../components/SwipeCard";
import { Button, ErrorBox, Kbd, Loading, cx } from "../components/ui";
import { api, useApi } from "../lib/api";
import { type SaveState, useQuizSave } from "../lib/quizsave";
import type { QuizPlayQuestion, QuizPlayState, QuizValue } from "../lib/types";

const MAX_TEXT = 10_000;

const isAnswered = (v: QuizValue | undefined) => v !== undefined && (typeof v === "string" ? v.trim() !== "" : !Array.isArray(v) || v.length > 0);

/**
 * Plays an attempt full screen: a statement is swiped right for true and left for false, a QCM is a form whose options
 * are ticked, an open question a text area. The questions are visited in any order, every answer is saved as it is given
 * and can be changed until the quiz is submitted from its last page; leaving and coming back finds everything again.
 */
export function QuizPlay() {
  const { id } = useParams();
  const navigate = useNavigate();
  const initial = useApi<QuizPlayState>(`/api/quiz-attempts/${id}/play`, [id]);
  const [values, setValues] = useState<Record<number, QuizValue | undefined>>({});
  const [flagged, setFlagged] = useState<number[]>([]);
  /** The question shown; the one after the last is the summary. */
  const [index, setIndex] = useState<number>();
  const [visit, setVisit] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const swipe = useRef<SwipeCardHandle>(null);
  const questions = initial.data?.questions ?? [];
  const attemptId = initial.data?.attempt.id;
  const { save, flush, state: saveState, error: saveError } = useQuizSave(attemptId);

  // Where it was left; a finished attempt goes to its result.
  useEffect(() => {
    const s = initial.data;
    if (!s) return;
    if (s.attempt.finishedAt) {
      navigate(`/quiz/attempts/${s.attempt.id}`, { replace: true });
      return;
    }
    setValues(Object.fromEntries(s.questions.map((q) => [q.id, q.value])));
    setFlagged(s.flagged);
    const left = s.questions.findIndex((q) => q.id === s.currentQuestion);
    const next = s.questions.findIndex((q) => !isAnswered(q.value));
    setIndex(left >= 0 ? left : next >= 0 ? next : s.questions.length);
  }, [initial.data, navigate]);

  const place = useCallback(
    (body: { currentQuestion?: number; flagged?: number[] }) => {
      // Only a convenience: a lost one is not worth an error.
      if (attemptId !== undefined) void api(`/api/quiz-attempts/${attemptId}/place`, { method: "PUT", json: body }).catch(() => undefined);
    },
    [attemptId],
  );

  const total = questions.length;
  const go = useCallback(
    (to: number) => {
      const target = Math.max(0, Math.min(total, to));
      setIndex(target);
      setVisit((v) => v + 1);
      if (target < total) place({ currentQuestion: questions[target].id });
      void flush();
    },
    [total, questions, place, flush],
  );

  const question = index !== undefined ? questions[index] : undefined;
  const value = question ? values[question.id] : undefined;

  const setValue = useCallback(
    (questionId: number, v: QuizValue | undefined) => {
      setValues((all) => ({ ...all, [questionId]: v }));
      save(questionId, v);
    },
    [save],
  );

  const toggle = useCallback(
    (i: number) => {
      if (!question) return;
      const choice = Array.isArray(value) ? value : [];
      const next = question.multiple ? (choice.includes(i) ? choice.filter((x) => x !== i) : [...choice, i].sort((a, b) => a - b)) : choice.includes(i) ? [] : [i];
      setValue(question.id, next);
    },
    [question, value, setValue],
  );

  const flag = useCallback(() => {
    if (!question) return;
    const next = flagged.includes(question.id) ? flagged.filter((f) => f !== question.id) : [...flagged, question.id];
    setFlagged(next);
    place({ flagged: next });
  }, [question, flagged, place]);

  const submit = async () => {
    if (attemptId === undefined || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      if (!(await flush())) throw new Error("Une réponse n'est pas encore enregistrée : vérifiez la connexion, puis réessayez.");
      await api(`/api/quiz-attempts/${attemptId}/finish`, { method: "POST" });
      navigate(`/quiz/attempts/${attemptId}`, { replace: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (index === undefined) return;
      const typing = e.target instanceof HTMLTextAreaElement;
      if (typing) {
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          go(index + 1);
        } else if (e.key === "Escape") e.target.blur();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      // Enter on a focused button or link is that button's.
      if (e.key === "Enter" && e.target instanceof Element && e.target.closest("button, a")) return;
      const key = e.key.toLowerCase();
      if (key === "n" || e.key === "PageDown") go(index + 1);
      else if (key === "p" || e.key === "PageUp") go(index - 1);
      else if (!question) return;
      else if (key === "m") flag();
      else if (question.kind === "mcq") {
        const letter = key.length === 1 ? QUIZ_LETTERS.indexOf(key.toUpperCase()) : -1;
        const i = letter >= 0 ? letter : /^[1-8]$/.test(key) ? Number(key) - 1 : -1;
        if (i >= 0 && i < question.options!.length) toggle(i);
        else if (e.key === "Enter" || e.key === "ArrowRight") go(index + 1);
        else if (e.key === "ArrowLeft") go(index - 1);
      } else if (question.kind === "truefalse") {
        if (e.key === "ArrowLeft" || key === "f") swipe.current?.fly(-1);
        else if (e.key === "ArrowRight" || key === "v") swipe.current?.fly(1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [index, question, toggle, go, flag]);

  if (initial.error) return <ErrorBox error={initial.error} retry={initial.reload} />;
  if (index === undefined) return <Loading />;

  const states: SlotState[] = questions.map((q) => (isAnswered(values[q.id]) ? "done" : flagged.includes(q.id) ? "flagged" : undefined));
  const isFlagged = question !== undefined && flagged.includes(question.id);
  const number = question && `${cardNumber(index + 1, total)}${question.points !== 1 ? ` · ${points(question.points)} pts` : ""}`;
  const shown = saveError ?? error;

  return (
    <Session
      back="/quiz"
      slots={{ states, index, onMove: go, noun: "Question", end: "Fin" }}
      onFinish={question ? () => go(total) : undefined}
      buttons={
        question &&
        (question.kind === "truefalse" ? (
          <>
            <AnswerButton tone="bad" icon={XMarkIcon} label="Faux" kbd="←" chosen={value === false} disabled={busy} onClick={() => swipe.current?.fly(-1)} />
            <AnswerButton tone="ok" icon={CheckIcon} label="Vrai" kbd="→" chosen={value === true} disabled={busy} onClick={() => swipe.current?.fly(1)} />
          </>
        ) : (
          <>
            <Button className="h-12" disabled={index === 0} onClick={() => go(index - 1)}>
              <ArrowLeftIcon className="h-5 w-5" /> Précédente
            </Button>
            <Button variant="primary" className="h-12" onClick={() => go(index + 1)}>
              {index === total - 1 ? "Récapitulatif" : "Suivante"} <ArrowRightIcon className="h-5 w-5" />
              <span className="hidden md:inline-flex"><Kbd>{question.kind === "open" ? "⌘↵" : "↵"}</Kbd></span>
            </Button>
          </>
        ))
      }
    >
      <div className="h-full flex flex-col">
        {shown && <div className="mb-2 shrink-0"><ErrorBox error={shown} /></div>}
        <div className="relative flex-1 min-h-0">
          {question ? (
            <QuestionCard
              key={`${question.id}-${visit}`}
              question={question}
              value={value}
              number={number!}
              swipe={swipe}
              flagged={isFlagged}
              onFlag={flag}
              onSwipe={(v) => {
                setValue(question.id, v);
                go(index + 1);
              }}
              onToggle={toggle}
              onText={(t) => setValue(question.id, t)}
            />
          ) : (
            <Summary questions={questions} values={values} flagged={flagged} busy={busy} onGo={go} onSubmit={() => void submit()} />
          )}
        </div>
        <SaveLine state={saveState} />
      </div>
    </Session>
  );
}

function SaveLine({ state }: { state: SaveState }) {
  return (
    <p aria-live="polite" className={cx("shrink-0 pt-1.5 text-center text-[11px]", state === "offline" ? "text-bad font-medium" : "text-ink-3")}>
      {state === "offline" ? "Non enregistré, nouvel essai en cours…" : state === "saving" ? "Enregistrement…" : "Réponses enregistrées"}
    </p>
  );
}

function FlagButton({ on, onClick }: { on: boolean; onClick: () => void }) {
  const Icon = on ? BookmarkSolid : BookmarkIcon;
  return (
    <button
      type="button"
      aria-pressed={on}
      title={on ? "Ne plus marquer (M)" : "Marquer pour y revenir (M)"}
      // On a swiped card, the pointer must not start a drag.
      onPointerDown={(e) => e.stopPropagation()}
      onClick={onClick}
      className={cx("-my-1 -mr-1.5 h-8 px-1.5 inline-flex items-center gap-1 rounded-lg text-xs font-medium cursor-pointer", on ? "text-warn" : "text-ink-3 hover:bg-surface-2")}
    >
      <Icon className="h-4.5 w-4.5" /> {on ? "Marquée" : "Marquer"}
    </button>
  );
}

interface CardProps {
  question: QuizPlayQuestion;
  value: QuizValue | undefined;
  number: string;
  swipe: React.RefObject<SwipeCardHandle | null>;
  flagged: boolean;
  onFlag: () => void;
  onSwipe: (value: boolean) => void;
  onToggle: (i: number) => void;
  onText: (text: string) => void;
}

function QuestionCard({ question, value, number, swipe, flagged, onFlag, onSwipe, onToggle, onText }: CardProps) {
  const corner = <FlagButton on={flagged} onClick={onFlag} />;
  if (question.kind === "truefalse") {
    return (
      <SwipeCard ref={swipe} leftLabel="Faux" rightLabel="Vrai" onSwipe={(d) => onSwipe(d > 0)}>
        <SessionCard number={number} corner={corner}>
          <CardBody>
            <Markdown source={question.statement} className="text-xl leading-snug" />
            {typeof value === "boolean" && <p className="mt-4 text-xs text-ink-3">Votre réponse : <strong className={value ? "text-ok" : "text-bad"}>{value ? "vrai" : "faux"}</strong></p>}
          </CardBody>
        </SessionCard>
      </SwipeCard>
    );
  }
  return (
    <SessionCard number={number} corner={corner} className="cursor-default active:cursor-default">
      <div className="flex-1 min-h-0 overflow-y-auto -mx-1 px-1 flex flex-col">
        <Markdown source={question.statement} className="text-lg leading-snug" />
        {question.kind === "mcq" ? (
          <McqOptions question={question} choice={Array.isArray(value) ? value : []} onToggle={onToggle} />
        ) : (
          <OpenAnswer text={typeof value === "string" ? value : ""} onText={onText} />
        )}
      </div>
    </SessionCard>
  );
}

/** The options of a QCM with their letters, ticked by a tap or a letter key. */
function McqOptions({ question, choice, onToggle }: { question: QuizPlayQuestion; choice: number[]; onToggle: (i: number) => void }) {
  return (
    <>
      <p className="text-xs text-ink-3 mt-2">{question.multiple ? "Plusieurs réponses possibles : cochez toutes les bonnes." : "Une seule réponse."}</p>
      <fieldset className="mt-3 space-y-2">
        <legend className="sr-only">Options</legend>
        {question.options!.map((option, i) => {
          const on = choice.includes(i);
          return (
            <label key={i} className={cx("flex items-start gap-3 rounded-xl border px-3 py-2.5 cursor-pointer transition-colors", on ? "border-accent bg-accent/10" : "border-line hover:bg-surface-2")}>
              <input type="checkbox" checked={on} onChange={() => onToggle(i)} className="sr-only" />
              <span className={cx("grid place-items-center h-6 w-6 shrink-0 text-xs font-semibold font-mono", question.multiple ? "rounded-md" : "rounded-full", on ? "bg-accent text-accent-ink" : "bg-surface-2 text-ink-2")}>{QUIZ_LETTERS[i]}</span>
              <Markdown source={option} className="flex-1 min-w-0 text-[15px] leading-snug pt-0.5" />
            </label>
          );
        })}
      </fieldset>
    </>
  );
}

/** The text of an open answer, with its preview once it holds a formula. */
function OpenAnswer({ text, onText }: { text: string; onText: (text: string) => void }) {
  const formula = /\$[^$]+\$/.test(text);
  return (
    <div className="mt-3 flex-1 flex flex-col gap-3">
      <textarea
        value={text}
        maxLength={MAX_TEXT}
        onChange={(e) => onText(e.target.value)}
        aria-label="Votre réponse"
        placeholder="Votre réponse… (formules entre $…$)"
        className="flex-1 min-h-40 w-full resize-none select-text rounded-xl border border-line bg-canvas px-3 py-2.5 text-base md:text-[15px] leading-relaxed text-ink placeholder:text-ink-3 focus:outline-none focus:ring-2 focus:ring-accent/40 focus:border-accent"
      />
      {formula && (
        <div className="shrink-0 rounded-xl border border-line px-3 py-2">
          <p className="text-[11px] text-ink-3 mb-1">Aperçu</p>
          <Markdown source={typed(text)} className="break-words" />
        </div>
      )}
      <p className="shrink-0 text-xs text-ink-3">Corrigée par l'IA une fois le quiz rendu.</p>
    </div>
  );
}

/** The last page: every question with whether it is answered or marked, then the submission. */
function Summary({ questions, values, flagged, busy, onGo, onSubmit }: { questions: QuizPlayQuestion[]; values: Record<number, QuizValue | undefined>; flagged: number[]; busy: boolean; onGo: (i: number) => void; onSubmit: () => void }) {
  const missing = questions.filter((q) => !isAnswered(values[q.id])).length;
  const open = questions.filter((q) => q.kind === "open" && isAnswered(values[q.id])).length;
  const marked = questions.filter((q) => flagged.includes(q.id)).length;
  return (
    <SessionCard number="Récapitulatif" className="cursor-default active:cursor-default">
      <div className="flex-1 min-h-0 overflow-y-auto -mx-1 px-1">
        <p className="text-lg font-semibold">{questions.length - missing} / {questions.length} réponses</p>
        <p className="text-sm text-ink-2 mt-0.5">
          {missing === 0 ? "Toutes les questions ont une réponse." : `${missing} question${missing > 1 ? "s" : ""} sans réponse, comptée${missing > 1 ? "s" : ""} fausse${missing > 1 ? "s" : ""}.`}
          {marked > 0 && ` ${marked} marquée${marked > 1 ? "s" : ""}.`}
        </p>
        <ul className="mt-4 grid grid-cols-[repeat(auto-fill,minmax(2.75rem,1fr))] gap-2">
          {questions.map((q, i) => {
            const done = isAnswered(values[q.id]);
            const mark = flagged.includes(q.id);
            return (
              <li key={q.id}>
                <button
                  onClick={() => onGo(i)}
                  aria-label={`Question ${i + 1}${done ? ", répondue" : ", sans réponse"}${mark ? ", marquée" : ""}`}
                  className={cx("relative h-11 w-full rounded-lg border text-sm font-medium tabular-nums", done ? "border-transparent bg-info-soft text-info" : "border-dashed border-line-strong text-ink-2 hover:bg-surface-2")}
                >
                  {i + 1}
                  {mark && <BookmarkSolid className="absolute -top-1 right-0.5 h-3.5 w-3.5 text-warn" />}
                </button>
              </li>
            );
          })}
        </ul>
        <p className="mt-4 text-xs text-ink-3">Après avoir rendu, les réponses ne peuvent plus changer.{open > 0 && ` ${open} réponse${open > 1 ? "s" : ""} ouverte${open > 1 ? "s" : ""} attendr${open > 1 ? "ont" : "a"} la correction de l'IA, le reste est corrigé tout de suite.`}</p>
      </div>
      <div className="shrink-0 pt-4 grid grid-cols-2 gap-3">
        <Button className="h-12" onClick={() => onGo(questions.length - 1)}><ArrowLeftIcon className="h-5 w-5" /> Revenir</Button>
        <Button variant="primary" className="h-12" disabled={busy} onClick={onSubmit}><CheckIcon className="h-5 w-5" /> Rendre le quiz</Button>
      </div>
    </SessionCard>
  );
}
