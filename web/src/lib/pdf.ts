/**
 * The PDF reader and editor: the tiny-editor library (github.com/Cyprien-png/tiny-editor), set up for this application.
 * Everything of it is imported from here, so that it is always configured before a PDF opens. Its styles are not
 * loaded: Tailwind reads its classes and draws them with the colours of this application (styles.css).
 */
import { configurePdf } from "tiny-editor";
import workerSrc from "tiny-editor/pdfjs/pdf.worker.min.mjs?url";

// Absolute: pdf.js fetches these files from its worker. Published by vite.config.ts.
configurePdf({ workerSrc, assetsUrl: new URL("/pdfjs/", window.location.origin).href });

// The settings of the editor when its code was in this application: taken over once.
for (const name of ["shortcuts", "autoshape"]) {
  try {
    const old = localStorage.getItem(`heig-pdf-${name}`);
    if (old === null) continue;
    if (localStorage.getItem(`tiny-editor-${name}`) === null) localStorage.setItem(`tiny-editor-${name}`, old);
    localStorage.removeItem(`heig-pdf-${name}`);
  } catch {
    // No storage: the settings start from the defaults.
  }
}

export { type Annotations, type PdfInfo, PdfReader, countAnnotated, renderPageImage, useAnnotations } from "tiny-editor";
