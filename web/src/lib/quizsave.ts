/**
 * Saving the answers of a quiz as they are given: the last value of each question is sent, one request at a time, and
 * kept until the server has it (a lost connection is retried), so nothing depends on the page staying open.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api } from "./api";
import type { QuizValue } from "./types";

const TYPING_MS = 700;
const RETRY_MS = 4000;

export type SaveState = "saved" | "saving" | "offline";

const bodyOf = (value: QuizValue | undefined) => (typeof value === "boolean" ? { answer: value } : typeof value === "string" ? { text: value } : { choice: value ?? [] });

export function useQuizSave(attemptId: number | undefined) {
  const pending = useRef(new Map<number, QuizValue | undefined>());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const running = useRef<Promise<boolean> | undefined>(undefined);
  const [state, setState] = useState<SaveState>("saved");
  const [error, setError] = useState<string>();

  /** Sends what is not saved yet; false when something could not be. */
  const flush = useCallback(async (): Promise<boolean> => {
    clearTimeout(timer.current);
    while (running.current) await running.current;
    if (attemptId === undefined || pending.current.size === 0) return pending.current.size === 0;
    const work = (async () => {
      setState("saving");
      let refused = false;
      while (pending.current.size > 0) {
        const [questionId, value] = pending.current.entries().next().value!;
        try {
          await api(`/api/quiz-attempts/${attemptId}/answers/${questionId}`, { method: "PUT", json: bodyOf(value) });
          // Changed meanwhile: the new value is sent in turn.
          if (pending.current.get(questionId) === value) pending.current.delete(questionId);
        } catch (e) {
          if (e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429) {
            // Refused by the server (submitted from another device): trying again would not help.
            if (pending.current.get(questionId) === value) pending.current.delete(questionId);
            setError(/finished/.test(e.message) ? "Ce quiz a déjà été rendu : cette réponse n'a pas été enregistrée." : e.message);
            refused = true;
            continue;
          }
          setState("offline");
          timer.current = setTimeout(() => void flush(), RETRY_MS);
          return false;
        }
      }
      if (!refused) setError(undefined);
      setState("saved");
      return true;
    })();
    running.current = work;
    try {
      return await work;
    } finally {
      running.current = undefined;
    }
  }, [attemptId]);

  const save = useCallback(
    (questionId: number, value: QuizValue | undefined) => {
      pending.current.delete(questionId);
      pending.current.set(questionId, value);
      clearTimeout(timer.current);
      setState("saving");
      // A text waits for a pause in the typing.
      timer.current = setTimeout(() => void flush(), typeof value === "string" ? TYPING_MS : 0);
    },
    [flush],
  );

  // Leaving the page (another app, a closed tab, a link): what was typed last is sent anyway.
  useEffect(() => {
    const leave = () => {
      if (attemptId === undefined) return;
      for (const [questionId, value] of pending.current) {
        void fetch(`/api/quiz-attempts/${attemptId}/answers/${questionId}`, {
          method: "PUT",
          keepalive: true,
          credentials: "same-origin",
          headers: { "Content-Type": "application/json", "X-Requested-With": "heig-kit" },
          body: JSON.stringify(bodyOf(value)),
        }).catch(() => undefined);
      }
    };
    const online = () => void flush();
    const hidden = () => document.visibilityState === "hidden" && void flush();
    window.addEventListener("pagehide", leave);
    window.addEventListener("online", online);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("online", online);
      document.removeEventListener("visibilitychange", hidden);
      void flush();
    };
  }, [attemptId, flush]);

  return { save, flush, state, error };
}
