---
name: worksheet
description: Recreates an exercise sheet of a course ("série d'exercices") as a PDF to fill in, with the same statements and blank space under every question to write the reasoning, by hand on paper or with a stylus in the web app's PDF editor. Use whenever the user asks for a sheet or series with room to write ("feuille à remplir", "avec de la place pour écrire", "avec les espaces pour le raisonnement", "refais la série 5 d'ANA avec de la place"), or for a printable version of a series to work on.
---

# Worksheet (« feuille à remplir »)

`<root>` is the plugin root, two levels above this skill's base directory (the folder holding `package.json`). The
sheet is a document of `heig:documents` (Markdown rendered to PDF): its rules on what already exists, on the shared
server and on tagging apply here too.

## Steps

1. **Find the series and what exists**, in one call:
   `cd <root> && npm run -s kb -- documents <COURSE> --type exercises ; npm run -s generated -- <course> série <n> remplir`.
   Several chapters may each have a « Série 5 » (ANA1: Révisions and Analyse): take the one the user names, otherwise
   the most recent one, and say which. Reuse a sheet that already exists (`generated -- --open <file>`).
2. **Read the original, not only its text.** `npm run -s kb -- document <id>` gives the text, but formulas come out
   flattened (fractions, exponents and roots are lost): run `npm run -s kb -- pages <id>` and read every page image
   it prints (the PDF is fetched again from Cyberlearn). Never guess a formula from the text alone. A document that
   is not a Cyberlearn PDF has no page images: use `kb -- figure` for its figures and say what could not be checked.
3. **Write `<COURSE>-<chapter>-serie-<n>-a-remplir.md`** in the documents folder (`npm run -s doc -- --where`),
   following "Layout" below. For a long series, generate the Markdown with a small script in the scratchpad rather
   than by hand.
4. **Render and look**: `npm run -s doc -- <file.md> --pdf --open`, then check the PDF (`pdftoppm -r 60 -png`, read
   a few pages and the last one): every statement identical to the original, no formula cut, no question separated
   from its space.
5. **File it**: `npm run -s library -- tag <file.md> --course <CODE> --tags "exercices,feuille à remplir,<topic>"`.
   The user fills it on paper or in the web app (library › the PDF › annotate), and can have it corrected with
   `heig:correct`.

## Layout

- Header: `# <COURSE> — <chapter>, série <n> : feuille à remplir`, the subtitle of the series, one sentence saying
  what the sheet is, then `Nom : ____  Date : ____`.
- **The statements are the teacher's, word for word and in the same order and numbering** (Exercice 1, a), b)…): no
  rewording, no added hint, no exercise left out. Figures are redrawn (Mermaid, SVG, table) or included with
  `kb -- figure`.
- **One block per question, never several questions on a line**: the statement, then its blank space, both kept on
  the same page:

  ```html
  <div style="break-inside: avoid">

  **a)** $\displaystyle f(x)=\frac{2}{x^2}$

  <div style="height: 3cm"></div>

  </div>
  ```

  The blank lines inside the `div` are required for the formula to be rendered.
- **Size the space by the work the answer takes**, handwritten: 2.5 to 3.5 cm for a one-line calculation, 4 to 6 cm
  for a few lines (product, quotient, chain rule, an equation to solve), 7 to 9 cm for a long calculation or a
  justification, 10 cm and more for a proof, a study of a function or a graph to draw (leave a full half page for a
  graph). When in doubt, give more: a cramped answer is the failure this sheet exists to avoid.
- A page holds about 23 cm of blocks (statement lines included): plan which questions share a page, and never make a
  block taller than that. Let the blocks flow rather than forcing page breaks, which leave empty pages when a block
  was pushed to the next page already. An exercise made of one question is a single block: its title, its statement
  and its space together.
- **Answers**: when the series gives its short answers (« Solutions » at the end), put them on a last page of their
  own, titled « Réponses (feuille de l'enseignant) », in tables of two or three columns (one answer per cell, so no
  formula wraps), each table wrapped with its title in a `break-inside: avoid` block. Never add answers the series
  does not give, and never put any next to the questions. A detailed corrigé is another document (`heig:teacher`).
- End with the source: title of the series and its Cyberlearn link.

## Privacy

The series is the teacher's: the sheet goes to the user's library, like any course-based document, and nowhere else.
Never print `<root>/.env` nor the content of `<root>/.cache/`.
