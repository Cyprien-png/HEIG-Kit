/**
 * Annotations of a work copy (mirrors src/app/workcopies.ts): strokes, shapes and texts in coordinates relative to the
 * page (0 to 1), widths and sizes relative to the page width, so that they do not depend on the zoom nor the screen.
 * The same drawing code paints the screen layer and the pages sent for correction.
 */

export type Stroke = { t: "pen" | "hl"; c: string; w: number; p: number[] };
export type Shape = { t: "line" | "arrow" | "rect" | "ellipse"; c: string; w: number; a: [number, number]; b: [number, number] };
export type TextOp = { t: "text"; c: string; s: number; x: number; y: number; v: string };
export type Op = Stroke | Shape | TextOp;

const isStroke = (op: Op): op is Stroke => op.t === "pen" || op.t === "hl";
const isText = (op: Op): op is TextOp => op.t === "text";

export type Annotations = Record<string, Op[]>;

export type ShapeKind = "line" | "arrow" | "rect" | "ellipse";
export const COLORS = ["#1c1a17", "#d90115", "#2563eb", "#16a34a", "#f59e0b", "#7c3aed"];
export const STROKES = [
  { label: "Fin", w: 0.0016 },
  { label: "Moyen", w: 0.003 },
  { label: "Épais", w: 0.006 },
];
export const TEXT_SIZES = [
  { label: "Petit", s: 0.016 },
  { label: "Moyen", s: 0.022 },
  { label: "Grand", s: 0.032 },
];
export const HIGHLIGHT_WIDTH = 0.02;
const HIGHLIGHT_ALPHA = 0.35;
export const TEXT_LINE = 1.25;

const round = (n: number) => Math.round(n * 10000) / 10000;

export function textLines(op: TextOp): string[] {
  return op.v.split("\n");
}

/** Paints one annotation on a canvas of `W` × `H` pixels. */
export function drawOp(ctx: CanvasRenderingContext2D, op: Op, W: number, H: number): void {
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = op.c;
  ctx.fillStyle = op.c;
  if (isText(op)) {
    const size = op.s * W;
    ctx.font = `${size}px ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
    ctx.textBaseline = "top";
    textLines(op).forEach((line, i) => ctx.fillText(line, op.x * W, op.y * H + i * size * TEXT_LINE));
  } else if (isStroke(op)) {
    ctx.lineWidth = op.w * W;
    if (op.t === "hl") ctx.globalAlpha = HIGHLIGHT_ALPHA;
    const p = op.p;
    ctx.beginPath();
    if (p.length === 2) {
      ctx.arc(p[0] * W, p[1] * H, Math.max(op.w * W, 1) / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.moveTo(p[0] * W, p[1] * H);
      // Quadratic curves through the middle of each segment: smooth strokes from sparse points.
      for (let i = 2; i < p.length - 2; i += 2) ctx.quadraticCurveTo(p[i] * W, p[i + 1] * H, ((p[i] + p[i + 2]) / 2) * W, ((p[i + 1] + p[i + 3]) / 2) * H);
      ctx.lineTo(p[p.length - 2] * W, p[p.length - 1] * H);
      ctx.stroke();
    }
  } else {
    ctx.lineWidth = op.w * W;
    const [x1, y1, x2, y2] = [op.a[0] * W, op.a[1] * H, op.b[0] * W, op.b[1] * H];
    ctx.beginPath();
    if (op.t === "rect") ctx.rect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
    else if (op.t === "ellipse") ctx.ellipse((x1 + x2) / 2, (y1 + y2) / 2, Math.abs(x2 - x1) / 2, Math.abs(y2 - y1) / 2, 0, 0, Math.PI * 2);
    else {
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      if (op.t === "arrow") {
        const angle = Math.atan2(y2 - y1, x2 - x1);
        const head = Math.max(op.w * W * 4, 0.018 * W);
        for (const side of [-1, 1]) {
          ctx.moveTo(x2, y2);
          ctx.lineTo(x2 - head * Math.cos(angle + (side * Math.PI) / 7), y2 - head * Math.sin(angle + (side * Math.PI) / 7));
        }
      }
    }
    ctx.stroke();
  }
  ctx.restore();
}

export function drawOps(ctx: CanvasRenderingContext2D, ops: Op[], W: number, H: number): void {
  for (const op of ops) drawOp(ctx, op, W, H);
}

function distToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/** Rough size of a text in page-relative units (the width of a character is taken as 0.55 of the font size). */
export function textBox(op: TextOp, aspect: number): { x: number; y: number; w: number; h: number } {
  const lines = textLines(op);
  const w = Math.max(...lines.map((l) => l.length), 1) * op.s * 0.55;
  const h = ((lines.length * op.s * TEXT_LINE) / aspect);
  return { x: op.x, y: op.y, w, h };
}

/** Whether the point (page-relative) is on the annotation, within `tol` pixels of a page of `W` × `H`. */
export function hitOp(op: Op, x: number, y: number, W: number, H: number, tol: number): boolean {
  const px = x * W;
  const py = y * H;
  if (isText(op)) {
    const box = textBox(op, H / W);
    return x >= box.x - tol / W && x <= box.x + box.w + tol / W && y >= box.y - tol / H && y <= box.y + box.h + tol / H;
  }
  const reach = tol + (op.w * W) / 2;
  if (isStroke(op)) {
    const p = op.p;
    if (p.length === 2) return Math.hypot(px - p[0] * W, py - p[1] * H) <= reach;
    for (let i = 0; i < p.length - 2; i += 2) if (distToSegment(px, py, p[i] * W, p[i + 1] * H, p[i + 2] * W, p[i + 3] * H) <= reach) return true;
    return false;
  }
  const [x1, y1, x2, y2] = [op.a[0] * W, op.a[1] * H, op.b[0] * W, op.b[1] * H];
  if (op.t === "line" || op.t === "arrow") return distToSegment(px, py, x1, y1, x2, y2) <= reach;
  if (op.t === "rect") {
    const [l, r, t, b] = [Math.min(x1, x2), Math.max(x1, x2), Math.min(y1, y2), Math.max(y1, y2)];
    return [distToSegment(px, py, l, t, r, t), distToSegment(px, py, r, t, r, b), distToSegment(px, py, r, b, l, b), distToSegment(px, py, l, b, l, t)].some((d) => d <= reach);
  }
  const [cx, cy, rx, ry] = [(x1 + x2) / 2, (y1 + y2) / 2, Math.abs(x2 - x1) / 2, Math.abs(y2 - y1) / 2];
  if (rx < 1 || ry < 1) return distToSegment(px, py, x1, y1, x2, y2) <= reach;
  // Distance to the outline, approximated by the normalized radius scaled back by the smaller semi-axis.
  const k = Math.hypot((px - cx) / rx, (py - cy) / ry);
  return Math.abs(k - 1) * Math.min(rx, ry) <= reach;
}

export function moveOp(op: Op, dx: number, dy: number): Op {
  if (isText(op)) return { ...op, x: round(op.x + dx), y: round(op.y + dy) };
  if (isStroke(op)) return { ...op, p: op.p.map((n, i) => round(n + (i % 2 === 0 ? dx : dy))) };
  return { ...op, a: [round(op.a[0] + dx), round(op.a[1] + dy)], b: [round(op.b[0] + dx), round(op.b[1] + dy)] };
}

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** The box an annotation takes on a page of height/width `aspect`, the thickness of its line included. */
export function opBox(op: Op, aspect: number): Box {
  if (isText(op)) {
    const b = textBox(op, aspect);
    return { x0: b.x, y0: b.y, x1: b.x + b.w, y1: b.y + b.h };
  }
  const p = isStroke(op) ? op.p : [...op.a, ...op.b];
  const box: Box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (let i = 0; i < p.length; i += 2) {
    box.x0 = Math.min(box.x0, p[i]);
    box.x1 = Math.max(box.x1, p[i]);
    box.y0 = Math.min(box.y0, p[i + 1]);
    box.y1 = Math.max(box.y1, p[i + 1]);
  }
  const half = op.w / 2;
  return { x0: box.x0 - half, y0: box.y0 - half / aspect, x1: box.x1 + half, y1: box.y1 + half / aspect };
}

/** The box around several annotations. */
export function boxOf(ops: Op[], aspect: number): Box | undefined {
  return ops.map((op) => opBox(op, aspect)).reduce<Box | undefined>((all, b) => (all ? { x0: Math.min(all.x0, b.x0), y0: Math.min(all.y0, b.y0), x1: Math.max(all.x1, b.x1), y1: Math.max(all.y1, b.y1) } : b), undefined);
}

/** A move that keeps the box on the page (what is already outside may only come back). */
export function clampMove(box: Box, dx: number, dy: number): [number, number] {
  const keep = (d: number, lo: number, hi: number) => Math.min(Math.max(d, Math.min(0, -lo)), Math.max(0, 1 - hi));
  return [keep(dx, box.x0, box.x1), keep(dy, box.y0, box.y1)];
}

/** A scale around (ax, ay) that keeps the box on the page, and neither vanishing nor huge. */
export function clampScale(box: Box, ax: number, ay: number, k: number): number {
  let max = 20;
  const limit = (edge: number, anchor: number) => {
    const d = edge - anchor;
    if (d > 1e-6) max = Math.min(max, (1 - anchor) / d);
    else if (d < -1e-6) max = Math.min(max, anchor / -d);
  };
  limit(box.x0, ax);
  limit(box.x1, ax);
  limit(box.y0, ay);
  limit(box.y1, ay);
  return Math.max(0.1, Math.min(k, Math.max(1, max)));
}

const bound = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

/** The annotation scaled around (ax, ay): its place, its size and the thickness of its line or the size of its text. */
export function scaleOp(op: Op, ax: number, ay: number, k: number): Op {
  const x = (n: number) => round(ax + (n - ax) * k);
  const y = (n: number) => round(ay + (n - ay) * k);
  // Within what the server accepts (src/app/workcopies.ts).
  if (isText(op)) return { ...op, x: x(op.x), y: y(op.y), s: bound(op.s * k, 0.004, 0.2) };
  const w = bound(op.w * k, 0.0004, 0.2);
  if (isStroke(op)) return { ...op, w, p: op.p.map((n, i) => (i % 2 === 0 ? x(n) : y(n))) };
  return { ...op, w, a: [x(op.a[0]), y(op.a[1])], b: [x(op.b[0]), y(op.b[1])] };
}

function inPolygon(x: number, y: number, poly: number[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 2; i < poly.length; j = i, i += 2) {
    const [xi, yi, xj, yj] = [poly[i], poly[i + 1], poly[j], poly[j + 1]];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Points spread along the annotation: a long straight segment only keeps its two ends. */
function samples(op: Op, aspect: number): number[] {
  let p: number[];
  if (isStroke(op)) p = op.p;
  else {
    const b = opBox(op, aspect);
    if (isText(op) || op.t === "rect") p = [b.x0, b.y0, b.x1, b.y0, b.x1, b.y1, b.x0, b.y1, b.x0, b.y0];
    else if (op.t === "ellipse") p = Array.from({ length: 17 }, (_, i) => [(b.x0 + b.x1) / 2 + ((b.x1 - b.x0) / 2) * Math.cos((i * Math.PI) / 8), (b.y0 + b.y1) / 2 + ((b.y1 - b.y0) / 2) * Math.sin((i * Math.PI) / 8)]).flat();
    else p = [...op.a, ...op.b];
  }
  const out = p.slice(0, 2);
  for (let i = 2; i < p.length; i += 2) {
    const n = Math.max(1, Math.ceil(Math.hypot(p[i] - p[i - 2], (p[i + 1] - p[i - 1]) * aspect) / 0.01));
    for (let s = 1; s <= n; s++) out.push(p[i - 2] + ((p[i] - p[i - 2]) * s) / n, p[i - 1] + ((p[i + 1] - p[i - 1]) * s) / n);
  }
  return out;
}

/** Whether the loop drawn around (a flat list of points) holds most of the annotation. */
export function inLasso(op: Op, loop: number[], aspect: number): boolean {
  const p = samples(op, aspect);
  let inside = 0;
  for (let i = 0; i < p.length; i += 2) if (inPolygon(p[i], p[i + 1], loop)) inside++;
  return inside * 2 > p.length / 2;
}

/** Ramer–Douglas–Peucker on a flat list of points, then rounded: a stroke of a few hundred samples keeps its shape in a few dozen points. */
export function simplify(points: number[], W: number, H: number, tolPx = 0.35): number[] {
  const n = points.length / 2;
  if (n <= 2) return points.map(round);
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length > 0) {
    const [first, last] = stack.pop()!;
    let far = -1;
    let farDist = tolPx;
    for (let i = first + 1; i < last; i++) {
      const d = distToSegment(points[2 * i] * W, points[2 * i + 1] * H, points[2 * first] * W, points[2 * first + 1] * H, points[2 * last] * W, points[2 * last + 1] * H);
      if (d > farDist) {
        far = i;
        farDist = d;
      }
    }
    if (far >= 0) {
      keep[far] = 1;
      stack.push([first, far], [far, last]);
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(round(points[2 * i]), round(points[2 * i + 1]));
  return out;
}

export const countAnnotated = (ops: Annotations): number => Object.values(ops).filter((o) => o.length > 0).length;
