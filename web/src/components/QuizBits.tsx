import { useState } from "react";
import { Button, cx } from "./ui";

export const QUIZ_LETTERS = "ABCDEFGH";

/** Points as written in French: « 2 », « 1,5 ». */
export const points = (n: number) => String(Math.round(n * 100) / 100).replace(".", ",");

/** A typed answer as Markdown that keeps its line breaks (fenced code has its own). */
export const typed = (text: string) => text.split(/(```[\s\S]*?```)/).map((part, i) => (i % 2 ? part : part.replace(/([^\n])\n(?=[^\n])/g, "$1  \n"))).join("");

/** What to ask the AI so that it grades the open answers of an attempt, copied with one tap. */
export function AskGrading({ attemptId, className }: { attemptId: number; className?: string }) {
  const [copied, setCopied] = useState(false);
  const text = `Corrige les réponses ouvertes de mon quiz (essai ${attemptId}) sur HEIG-Kit.`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // No clipboard (insecure page): the sentence is on screen.
    }
  };
  return (
    <div className={cx("rounded-lg bg-info-soft px-3 py-2.5 text-sm flex flex-wrap items-center gap-x-3 gap-y-2", className)}>
      <span className="flex-1 min-w-48 text-info">Demandez à l'IA : « {text} »</span>
      <Button size="sm" onClick={() => void copy()}>{copied ? "Copié" : "Copier"}</Button>
    </div>
  );
}
