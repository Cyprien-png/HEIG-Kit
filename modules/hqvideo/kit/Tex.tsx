/** Formulas written in LaTeX, typeset by KaTeX: fractions, roots, limits, anything a mathematics video shows. */
import katex from "katex";
import "katex/dist/katex.min.css";
import React from "react";
import { continueRender, delayRender } from "remotion";

// The fonts of KaTeX only load once a formula uses them: the first frames would be drawn with another font and the
// formulas would change width. Every frame waits for them.
const FONTS = ["16px KaTeX_Main", "bold 16px KaTeX_Main", "italic 16px KaTeX_Main", "italic 16px KaTeX_Math", "16px KaTeX_AMS", "16px KaTeX_Size1", "16px KaTeX_Size2", "16px KaTeX_Size3", "16px KaTeX_Size4"];
if (typeof document !== "undefined") {
  const handle = delayRender("KaTeX fonts");
  Promise.all(FONTS.map((font) => document.fonts.load(font)))
    .catch(() => undefined)
    .then(() => continueRender(handle));
}

const cache = new Map<string, string>();

/**
 * A formula: `<Tex size={56}>{String.raw`\frac{x+1}{x^2+3}`}</Tex>`. Inline by default (fractions in text size);
 * `display` gives the tall form of fractions, limits and sums. `\boxed`, `\color{…}` and `\textcolor` work as in LaTeX.
 * A formula that KaTeX cannot read stops the render with its message, like any error of a scene.
 */
export const Tex: React.FC<{ children: string; size?: number; color?: string; display?: boolean; opacity?: number; style?: React.CSSProperties }> = ({ children, size, color, display = false, opacity, style }) => {
  const key = `${display ? "D" : "I"}${children}`;
  let html = cache.get(key);
  if (html === undefined) {
    // Always an inline box, placed by the scene; `display` only asks for the tall forms.
    html = katex.renderToString(display ? `\\displaystyle ${children}` : children, { displayMode: false, throwOnError: true, strict: false, output: "html" });
    cache.set(key, html);
  }
  return <span style={{ display: "inline-block", whiteSpace: "nowrap", fontSize: size, color, opacity, ...style }} dangerouslySetInnerHTML={{ __html: html }} />;
};
