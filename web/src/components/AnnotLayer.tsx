import { memo, useEffect, useLayoutEffect, useRef, useState, type MutableRefObject, type PointerEvent as ReactPointerEvent } from "react";
import { DocumentDuplicateIcon, TrashIcon } from "@heroicons/react/24/outline";
import { type Box, type Op, type ShapeKind, type Shape, type Stroke, type TextOp, HIGHLIGHT_WIDTH, TEXT_LINE, boxOf, clampMove, clampScale, drawOps, hitOp, inLasso, moveOp, scaleOp, simplify, textLines } from "../lib/annotations";
import { type Snap, HOLD_MS, HOLD_SLOP, adjust, recognize } from "../lib/autoshape";
import type { Tool } from "../lib/shortcuts";
import type { PageChange } from "../lib/useAnnotations";

export type { Tool };

export interface ToolStyle {
  tool: Tool;
  shape: ShapeKind;
  color: string;
  /** Stroke width relative to the page width. */
  width: number;
  /** Text size relative to the page width. */
  textSize: number;
  /** A pen stroke held still at its end becomes the shape it looks like. */
  autoShape: boolean;
}

/** Shared with the reader: a second finger turns the touch into a pan/zoom gesture and cancels what was being drawn. */
export interface GestureState {
  active: boolean;
  /** A stylus was seen: fingers no longer draw (palm rejection). */
  penSeen: boolean;
  /** Empties the selection of the page that has one: a copy has a single selection. */
  deselect?: () => void;
}

interface Props {
  page: number;
  cssW: number;
  cssH: number;
  ops: Op[];
  style: ToolStyle;
  gesture: MutableRefObject<GestureState>;
  /** The tool of the buttons a pointer holds (the button of a stylus, its eraser end), when one is bound. */
  held: (buttons: number) => Tool | undefined;
  commit: (page: number, change: PageChange) => void;
}

const ERASER_REACH = 12;
const MIN_DRAG = 4;
/** Around the selected annotations, the reach of a handle, and the size it is drawn with. */
const SELECT_PAD = 8;
const HANDLE_REACH = 14;
const HANDLE = 9;
/** Pointers may leave the page while they draw: not further than what the server accepts. */
const onSheet = (n: number) => Math.min(1.4, Math.max(-0.4, n));

type Corner = [0 | 1, 0 | 1];
const CORNERS: Corner[] = [[0, 0], [1, 0], [1, 1], [0, 1]];
/** What is being done to the selection: its move, or its scale around the opposite corner. */
type Transform = { kind: "move"; box: Box; dx: number; dy: number } | { kind: "scale"; box: Box; ax: number; ay: number; cx: number; cy: number; gx: number; gy: number; k: number };

const transformed = (op: Op, t: Transform) => (t.kind === "move" ? moveOp(op, t.dx, t.dy) : scaleOp(op, t.ax, t.ay, t.k));

/** The drawing layer of one page: shows the annotations and lets the pen, shapes, text, eraser and move tools change them. */
export const AnnotLayer = memo(function AnnotLayer({ page, cssW, cssH, ops, style, gesture, held, commit }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const pixelsW = Math.max(1, Math.round(cssW * dpr));
  const pixelsH = Math.max(1, Math.round(cssH * dpr));

  const draft = useRef<Stroke | Shape | undefined>(undefined);
  // By the annotation itself, not its place in the list, which changes under an eraser that goes on.
  const erased = useRef(new Set<Op>());
  const moving = useRef<{ op: Op; box: Box; dx: number; dy: number } | undefined>(undefined);
  // What is being drawn, with the tool it started with: a button pressed or released on the way ends it and starts
  // the next one with the other tool.
  const pointer = useRef<{ id: number; touch: boolean; x: number; y: number; moved: boolean; tool: Tool } | undefined>(undefined);
  /** The pointers seen over this page without pressing it, or that went down here: they may start drawing on a later
   *  move (see `track`); one that arrives already pressing may not. */
  const armed = useRef(new Set<number>());
  // The selection: the loop being drawn, what it holds, and what is being done to it.
  const lasso = useRef<number[] | undefined>(undefined);
  const [picked, setPicked] = useState<ReadonlySet<Op>>(NONE);
  const transform = useRef<Transform | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [cursor, setCursor] = useState<string>();
  // The circle of the eraser, where the pointer is.
  const ring = useRef<HTMLDivElement>(null);
  const hover = useRef<{ x: number; y: number; bound?: Tool } | undefined>(undefined);
  const [ringed, setRinged] = useState(false);
  const frame = useRef(0);
  // Automatic shapes: where the pen last moved for good, the timer that runs while it stays there, and, once the
  // stroke became a shape, that shape with the place of the hold (the pointer then adjusts it).
  const hold = useRef<{ timer: number; x: number; y: number } | undefined>(undefined);
  const snapped = useRef<{ base: Snap; from: [number, number] } | undefined>(undefined);
  const size = useRef({ cssW, cssH });
  size.current = { cssW, cssH };
  // Each text being typed is a session of its own: its field is never reused for the next one, and it is finished
  // once, whoever asks first (a key, a blur, a tap elsewhere that opens another text).
  const [editing, setEditing] = useState<TextSession>();
  const sessions = useRef(0);
  const finished = useRef(new Set<number>());
  /** What the open field holds right now, to finish it from outside. */
  const live = useRef("");
  // What the next frame paints: read from here, not from the render that scheduled it (it may be older than a commit).
  const latest = useRef({ ops, editingIndex: editing?.index, picked });
  latest.current = { ops, editingIndex: editing?.index, picked };
  const selecting = style.tool === "select";
  /** What is selected and still on the page (an undo or the eraser takes annotations away). */
  const selection = () => (latest.current.picked.size === 0 ? [] : latest.current.ops.filter((op) => latest.current.picked.has(op)));
  const aspect = cssH / Math.max(cssW, 1);
  const selected = selecting ? selection() : [];
  const selectedBox = boxOf(selected, aspect);

  const paint = () => {
    frame.current = 0;
    const el = canvas.current;
    const ctx = el?.getContext("2d");
    if (!el || !ctx) return;
    ctx.clearRect(0, 0, el.width, el.height);
    const shown: Op[] = [];
    latest.current.ops.forEach((op, i) => {
      if (erased.current.has(op) || latest.current.editingIndex === i) return;
      if (transform.current && latest.current.picked.has(op)) shown.push(transformed(op, transform.current));
      else shown.push(moving.current?.op === op ? moveOp(op, moving.current.dx, moving.current.dy) : op);
    });
    if (draft.current) shown.push(draft.current);
    drawOps(ctx, shown, el.width, el.height);
    paintSelection(ctx, el.width, el.height);
  };
  /** The loop being drawn, then the frame of what it holds with its four handles. */
  const paintSelection = (ctx: CanvasRenderingContext2D, W: number, H: number) => {
    const px = W / Math.max(size.current.cssW, 1);
    const t = transform.current;
    ctx.save();
    ctx.strokeStyle = SELECT_COLOR;
    ctx.lineWidth = 1.5 * px;
    ctx.setLineDash([6 * px, 4 * px]);
    const loop = lasso.current;
    if (loop && loop.length > 2) {
      ctx.beginPath();
      for (let i = 0; i < loop.length; i += 2) ctx.lineTo(loop[i] * W, loop[i + 1] * H);
      ctx.closePath();
      ctx.fillStyle = SELECT_FILL;
      ctx.fill();
      ctx.stroke();
    }
    let box = selecting ? boxOf(selection(), H / W) : undefined;
    if (box && t) {
      const at = (x: number, y: number): [number, number] => (t.kind === "move" ? [x + t.dx, y + t.dy] : [t.ax + (x - t.ax) * t.k, t.ay + (y - t.ay) * t.k]);
      const [[x0, y0], [x1, y1]] = [at(t.box.x0, t.box.y0), at(t.box.x1, t.box.y1)];
      box = { x0, y0, x1, y1 };
    }
    if (box) {
      const pad = SELECT_PAD * px;
      const [l, top, r, b] = [box.x0 * W - pad, box.y0 * H - pad, box.x1 * W + pad, box.y1 * H + pad];
      ctx.strokeRect(l, top, r - l, b - top);
      ctx.setLineDash([]);
      ctx.fillStyle = "#ffffff";
      const h = HANDLE * px;
      for (const [cx, cy] of CORNERS) {
        ctx.beginPath();
        ctx.rect((cx ? r : l) - h / 2, (cy ? b : top) - h / 2, h, h);
        ctx.fill();
        ctx.stroke();
      }
    }
    ctx.restore();
  };
  const schedule = () => {
    if (!frame.current) frame.current = requestAnimationFrame(paint);
  };
  // Repainted when the content, the size or the text being edited changes.
  useLayoutEffect(paint);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const still = () => {
    if (hold.current) clearTimeout(hold.current.timer);
    hold.current = undefined;
  };
  /** The pen is at (x, y): if it is still there after the delay, its stroke becomes a shape. */
  const waitAt = (x: number, y: number) => {
    still();
    const timer = window.setTimeout(() => {
      hold.current = undefined;
      const d = draft.current;
      if (!d || d.t !== "pen") return;
      const base = recognize(d.p, size.current.cssW, size.current.cssH);
      if (!base) return;
      draft.current = { t: base.t, c: d.c, w: d.w, a: base.a, b: base.b };
      snapped.current = { base, from: [x, y] };
      schedule();
    }, HOLD_MS);
    hold.current = { timer, x, y };
  };
  useEffect(() => still, []);

  const reset = () => {
    still();
    snapped.current = undefined;
    lasso.current = undefined;
    transform.current = undefined;
    setBusy(false);
    draft.current = undefined;
    erased.current.clear();
    moving.current = undefined;
    pointer.current = undefined;
    schedule();
  };

  // Another page of the copy ends what was being drawn. Another tool does not: the next move of the pointer finishes
  // the stroke with the tool it started with, then goes on with the new one (a key released while erasing).
  useEffect(() => {
    reset();
    setPicked(NONE);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page]);
  useEffect(() => {
    if (!selecting) setPicked(NONE);
  }, [selecting]);

  /** The circle of the eraser follows the pointer, whatever the browser or the system shows of its own. */
  const showRing = () => {
    const h = hover.current;
    const on = h !== undefined && (pointer.current?.tool ?? h.bound ?? style.tool) === "erase";
    if (ring.current && h) ring.current.style.transform = `translate(${h.x * cssW - ERASER_REACH}px, ${h.y * cssH - ERASER_REACH}px)`;
    setRinged(on);
  };
  // The tool can change under a pointer that does not move (a key).
  useLayoutEffect(showRing, [style.tool, cssW, cssH]);
  const hoverAt = (e: ReactPointerEvent) => {
    const [x, y] = at(e);
    const inside = x >= 0 && x <= 1 && y >= 0 && y <= 1;
    const finger = e.pointerType === "touch";
    hover.current = inside && (!finger || (e.buttons !== 0 && pointer.current !== undefined)) ? { x, y, bound: held(e.buttons) } : undefined;
    showRing();
    if (selecting && !finger && !pointer.current) {
      const on = over(x, y);
      setCursor(on === undefined ? undefined : on === "in" ? "move" : on[0] === on[1] ? "nwse-resize" : "nesw-resize");
    }
  };
  /** What of the selection's frame is at (x, y): a corner, its inside, or nothing. */
  const over = (x: number, y: number): Corner | "in" | undefined => {
    const box = boxOf(selection(), aspect);
    if (!box) return undefined;
    const [l, t, r, b] = [box.x0 * cssW - SELECT_PAD, box.y0 * cssH - SELECT_PAD, box.x1 * cssW + SELECT_PAD, box.y1 * cssH + SELECT_PAD];
    const [px, py] = [x * cssW, y * cssH];
    for (const c of CORNERS) if (Math.hypot(px - (c[0] ? r : l), py - (c[1] ? b : t)) <= HANDLE_REACH) return c;
    return px >= l && px <= r && py >= t && py <= b ? "in" : undefined;
  };

  const removeSelection = () => {
    const gone = new Set(selection());
    setPicked(NONE);
    setCursor(undefined);
    if (gone.size > 0) commit(page, (now) => now.filter((op) => !gone.has(op)));
  };
  const duplicateSelection = () => {
    const list = selection();
    const box = boxOf(list, aspect);
    if (!box) return;
    const [dx, dy] = clampMove(box, 0.025, 0.025 / aspect);
    // At the edge of the page, the copy goes the other way: never exactly over the original.
    const [mx, my] = dx === 0 && dy === 0 ? clampMove(box, -0.025, -0.025 / aspect) : [dx, dy];
    const copies = list.map((op) => moveOp(op, mx, my));
    commit(page, (now) => [...now, ...copies]);
    setPicked(new Set(copies));
  };
  // Suppr removes the selection, Escape leaves it (and only it: the reader also closes on Escape).
  const keys = useRef({ removeSelection, duplicateSelection });
  keys.current = { removeSelection, duplicateSelection };
  const hasSelection = selected.length > 0;
  useEffect(() => {
    if (!hasSelection) return;
    const deselect = () => {
      setPicked(NONE);
      setCursor(undefined);
    };
    const shared = gesture.current;
    shared.deselect = deselect;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement | null)?.closest?.("input, textarea, select")) return;
      if (e.key === "Delete" || e.key === "Backspace") keys.current.removeSelection();
      else if (e.key === "Escape") deselect();
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "d") keys.current.duplicateSelection();
      else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      if (shared.deselect === deselect) shared.deselect = undefined;
    };
  }, [hasSelection, gesture]);

  const at = (e: ReactPointerEvent): [number, number] => {
    const rect = e.currentTarget.getBoundingClientRect();
    return [onSheet((e.clientX - rect.left) / rect.width), onSheet((e.clientY - rect.top) / rect.height)];
  };

  const topHit = (x: number, y: number, reach: number): number => {
    const list = latest.current.ops;
    for (let i = list.length - 1; i >= 0; i--) if (hitOp(list[i], x, y, cssW, cssH, reach)) return i;
    return -1;
  };
  const eraseAt = (x: number, y: number) => {
    for (const op of latest.current.ops) if (!erased.current.has(op) && hitOp(op, x, y, cssW, cssH, ERASER_REACH)) erased.current.add(op);
  };

  const begin = (e: ReactPointerEvent<HTMLCanvasElement>, tool: Tool) => {
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // A pointer the browser no longer follows: it draws without the capture.
    }
    const [x, y] = at(e);
    pointer.current = { id: e.pointerId, touch: e.pointerType === "touch", x, y, moved: false, tool };
    if (tool === "pen" || tool === "hl") draft.current = { t: tool, c: style.color, w: tool === "hl" ? HIGHLIGHT_WIDTH : style.width, p: [x, y] };
    if (tool === "pen" && style.autoShape) waitAt(x, y);
    if (tool === "shape") draft.current = { t: style.shape, c: style.color, w: style.width, a: [x, y], b: [x, y] };
    else if (tool === "erase") eraseAt(x, y);
    else if (tool === "move") {
      const index = topHit(x, y, 10);
      const op = latest.current.ops[index];
      if (op) moving.current = { op, box: boxOf([op], aspect)!, dx: 0, dy: 0 };
    } else if (tool === "select") {
      const on = over(x, y);
      const box = boxOf(selection(), aspect);
      if (on === undefined || !box) {
        gesture.current.deselect?.();
        setPicked(NONE);
        lasso.current = [x, y];
      } else {
        if (on === "in") transform.current = { kind: "move", box, dx: 0, dy: 0 };
        else {
          const [cx, cy] = [on[0] ? box.x1 : box.x0, on[1] ? box.y1 : box.y0];
          transform.current = { kind: "scale", box, ax: on[0] ? box.x0 : box.x1, ay: on[1] ? box.y0 : box.y1, cx, cy, gx: cx - x, gy: cy - y, k: 1 };
        }
        setBusy(true);
      }
    }
    schedule();
  };

  const extend = (e: ReactPointerEvent<HTMLCanvasElement>, p: NonNullable<typeof pointer.current>) => {
    const events = e.nativeEvent.getCoalescedEvents?.() ?? [];
    const samples = events.length > 0 ? events : [e.nativeEvent];
    const rect = e.currentTarget.getBoundingClientRect();
    for (const s of samples) {
      const x = onSheet((s.clientX - rect.left) / rect.width);
      const y = onSheet((s.clientY - rect.top) / rect.height);
      if (Math.hypot((x - p.x) * cssW, (y - p.y) * cssH) > MIN_DRAG) p.moved = true;
      const d = draft.current;
      const snap = snapped.current;
      if (d && snap) {
        const s = adjust(snap.base, snap.from, [x, y], cssW, cssH);
        (d as Shape).a = s.a;
        (d as Shape).b = s.b;
      } else if (d && (d.t === "pen" || d.t === "hl")) {
        const n = d.p.length;
        if (Math.hypot((x - d.p[n - 2]) * cssW, (y - d.p[n - 1]) * cssH) >= 1) d.p.push(x, y);
        // A trembling pen is still held; one that really moved starts the wait again from where it is.
        const w = hold.current;
        if (d.t === "pen" && style.autoShape && (!w || Math.hypot((x - w.x) * cssW, (y - w.y) * cssH) > HOLD_SLOP)) waitAt(x, y);
      } else if (d) (d as Shape).b = [x, y];
      else if (p.tool === "erase") eraseAt(x, y);
      else if (moving.current) [moving.current.dx, moving.current.dy] = clampMove(moving.current.box, x - p.x, y - p.y);
      else if (lasso.current) {
        const n = lasso.current.length;
        if (Math.hypot((x - lasso.current[n - 2]) * cssW, (y - lasso.current[n - 1]) * cssH) >= 2) lasso.current.push(x, y);
      } else if (transform.current) {
        const t = transform.current;
        if (t.kind === "move") [t.dx, t.dy] = clampMove(t.box, x - p.x, y - p.y);
        else {
          // How far the corner is, along the line from the corner that stays.
          const [vx, vy] = [(t.cx - t.ax) * cssW, (t.cy - t.ay) * cssH];
          const along = (x + t.gx - t.ax) * cssW * vx + (y + t.gy - t.ay) * cssH * vy;
          t.k = clampScale(t.box, t.ax, t.ay, along / Math.max(vx * vx + vy * vy, 1));
        }
      }
    }
    schedule();
  };

  /** Ends what is being drawn and saves it. */
  const end = (p: NonNullable<typeof pointer.current>) => {
    const d = draft.current;
    const tool = p.tool;
    const wasErased = erased.current;
    const m = moving.current;
    const moved = p.moved;
    const loop = lasso.current;
    const t = transform.current;
    lasso.current = undefined;
    transform.current = undefined;
    setBusy(false);
    still();
    snapped.current = undefined;
    pointer.current = undefined;
    draft.current = undefined;
    erased.current = new Set();
    moving.current = undefined;
    try {
      canvas.current?.releasePointerCapture(p.id);
    } catch {
      // Already released with the last button.
    }
    if (d && (d.t === "pen" || d.t === "hl")) commit(page, (now) => [...now, { ...d, p: simplify(d.p, cssW, cssH) }]);
    else if (d) {
      const s = d as Shape;
      if (Math.hypot((s.b[0] - s.a[0]) * cssW, (s.b[1] - s.a[1]) * cssH) > MIN_DRAG) commit(page, (now) => [...now, { ...s, a: [round(s.a[0]), round(s.a[1])], b: [round(s.b[0]), round(s.b[1])] }]);
    } else if (tool === "erase" && wasErased.size > 0) commit(page, (now) => now.filter((op) => !wasErased.has(op)));
    else if (tool === "move" && m && moved) commit(page, (now) => now.map((op) => (op === m.op ? moveOp(op, m.dx, m.dy) : op)));
    else if (t && moved) {
      const to = new Map(selection().map((op) => [op, transformed(op, t)]));
      commit(page, (now) => now.map((op) => to.get(op) ?? op));
      setPicked(new Set(to.values()));
    } else if (loop) {
      // A loop takes what it goes around; a tap takes the annotation under it.
      const list = latest.current.ops;
      const tapped = moved ? undefined : list[topHit(p.x, p.y, 10)];
      setPicked(new Set(moved ? list.filter((op) => inLasso(op, loop, aspect)) : tapped ? [tapped] : []));
    }
    else if (tool === "text" && !moved) {
      const index = topHit(p.x, p.y, 6);
      const existing = index >= 0 && ops[index].t === "text" ? (ops[index] as TextOp) : undefined;
      // On a touch screen the tap arrives before the open field loses the focus: finish that one first, where it is,
      // with its own text. Otherwise its text would be saved at the place of the new one.
      // A new text is centred on the pointer: its line straddles the place that was pressed.
      let current = ops;
      if (editing) current = finishText(editing, live.current) ?? ops;
      const reopened = existing && current.includes(existing);
      const session = { id: ++sessions.current, index: reopened ? current.indexOf(existing) : null, op: reopened ? existing : ({ t: "text", c: style.color, s: style.textSize, x: round(p.x), y: round(p.y - (style.textSize * cssW) / 2 / cssH), v: "" } as TextOp) };
      live.current = session.op.v;
      setEditing(session);
    }
    schedule();
  };

  /**
   * Every event of a pointer goes through here. What it draws with is the tool of the buttons it holds, when one is
   * bound, otherwise the selected tool; it draws while it presses the page. Both can change between two events without
   * the pointer going up or down: a stylus whose button is pressed or released while its tip stays on the page, or
   * whose driver sends the button as a right click before the tip touches. So a stroke starts and ends on any event,
   * and a change of tool on the way saves what was drawn and goes on with the other tool.
   */
  const track = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const bound = held(e.buttons);
    const tool = bound ?? style.tool;
    // A held button only chooses the tool: nothing is drawn nor erased until the pointer presses the page, with its
    // main button or, for a stylus, its tip (whatever its buttons say) or its eraser end, which is a contact itself.
    const pressing = (e.buttons & 1) !== 0 || (e.buttons & 32) !== 0 || (e.pointerType === "pen" && e.pressure > 0);
    const on = pressing && tool !== "hand";
    const p = pointer.current;
    if (!p) {
      if (!on || gesture.current.active) return;
      if (e.pointerType === "pen") gesture.current.penSeen = true;
      else if (e.pointerType === "touch" && gesture.current.penSeen) return;
      begin(e, tool);
      return;
    }
    if (p.id !== e.pointerId) {
      // Two fingers are two pointers. A mouse and a stylus are the same cursor: a tablet can change the pointer it
      // speaks for in the middle of a stroke (a stylus lifted too fast or turned over, its button sent as a mouse, on
      // macOS above all), and the end of the first one never comes. Waiting for it would leave the page deaf for good.
      const gone = !e.currentTarget.hasPointerCapture(p.id);
      if ((p.touch || e.pointerType === "touch") && !(gone && e.type === "pointerdown")) return;
      end(p);
      if (on && !gesture.current.active && !(e.pointerType === "touch" && gesture.current.penSeen)) begin(e, tool);
      return;
    }
    if (gesture.current.active) return reset();
    if (!on) return end(p);
    if (tool !== p.tool) {
      end(p);
      begin(e, tool);
      return;
    }
    extend(e, p);
  };

  const down = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType === "pen") gesture.current.penSeen = true;
    armed.current.add(e.pointerId);
    track(e);
    hoverAt(e);
  };

  const move = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    // Without a stroke, only a pointer that came here without pressing may start one: not a drag that began elsewhere.
    // A press can arrive as a move: when the browser thinks a button of the stylus is still down.
    if (e.buttons === 0 && e.pressure === 0) armed.current.add(e.pointerId);
    if (pointer.current || armed.current.has(e.pointerId)) track(e);
    hoverAt(e);
  };

  const up = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType === "touch") armed.current.delete(e.pointerId);
    track(e);
    hoverAt(e);
  };

  /** The browser takes the pointer away: what a finger drew was a gesture, what a stylus or a mouse drew is kept. */
  const lost = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const p = pointer.current;
    if (p?.id === e.pointerId) {
      if (p.touch) reset();
      else end(p);
    }
    showRing();
  };

  // Another window, another tab, a menu of the system: the end of the stroke may never be told.
  const endRef = useRef(end);
  endRef.current = end;
  useEffect(() => {
    const stop = () => {
      if (pointer.current) endRef.current(pointer.current);
    };
    const onHide = () => document.visibilityState === "hidden" && stop();
    window.addEventListener("blur", stop);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("blur", stop);
      document.removeEventListener("visibilitychange", onHide);
    };
  }, []);

  /** Saves the text of a session and closes its field; the new operations when something changed. */
  function finishText(session: TextSession, value: string): Op[] | undefined {
    if (finished.current.has(session.id)) return undefined;
    finished.current.add(session.id);
    // Only its own field: another text may already be open.
    setEditing((now) => (now?.id === session.id ? undefined : now));
    const { index, op } = session;
    const text = value.replace(/\s+$/, "");
    let next: Op[] | undefined;
    if (index === null) {
      if (text) next = [...ops, { ...op, v: text }];
    } else if (!text) next = ops.filter((_, i) => i !== index);
    else if (text !== op.v) next = ops.map((o, i) => (i === index ? { ...op, v: text } : o));
    if (next) commit(page, next);
    return next;
  }

  return (
    <>
      <canvas
        ref={canvas}
        width={pixelsW}
        height={pixelsH}
        // The click that follows a tap (and the press of a mouse) would move the focus to the page, away from the text
        // field that the tap has just opened: the canvas never takes the focus, a text is finished by `up`.
        // It listens with the hand tool too: a bound button lends its tool from there (the eraser under the stylus button).
        onMouseDown={(e) => e.preventDefault()}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={(e) => {
          armed.current.delete(e.pointerId);
          lost(e);
        }}
        onLostPointerCapture={lost}
        onPointerLeave={(e) => {
          armed.current.delete(e.pointerId);
          hover.current = undefined;
          showRing();
        }}
        data-annot-layer
        className="absolute inset-0 h-full w-full"
        // With the hand tool the cursor is the reader's.
        style={{ touchAction: "none", cursor: ringed ? "none" : selecting ? (cursor ?? "crosshair") : style.tool === "text" ? "text" : style.tool === "move" ? "move" : style.tool === "hand" ? undefined : "crosshair" }}
      />
      <div ref={ring} aria-hidden className={`pointer-events-none absolute left-0 top-0 rounded-full border-2 border-white ${ringed ? "" : "hidden"}`} style={{ width: 2 * ERASER_REACH, height: 2 * ERASER_REACH, background: "rgb(0 0 0 / 0.08)", boxShadow: "0 0 0 1.5px #1c1a17" }} />
      {selectedBox && !busy && (
        <div
          className="absolute z-10 flex -translate-x-1/2 gap-0.5 rounded-lg border border-line bg-surface p-0.5 shadow-card"
          // Above the frame, or under it at the top of the page; never out of the page on the sides.
          style={{ left: Math.min(Math.max(((selectedBox.x0 + selectedBox.x1) / 2) * cssW, 44), cssW - 44), top: selectedBox.y0 * cssH > 60 ? selectedBox.y0 * cssH - 58 : Math.min(selectedBox.y1 * cssH + 18, cssH - 44) }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button type="button" onClick={duplicateSelection} title="Dupliquer (Ctrl ou ⌘ + D)" aria-label="Dupliquer la sélection" className="grid h-9 w-9 place-items-center rounded-md text-ink-2 hover:bg-surface-2">
            <DocumentDuplicateIcon className="h-5 w-5" />
          </button>
          <button type="button" onClick={removeSelection} title="Supprimer (Suppr)" aria-label="Supprimer la sélection" className="grid h-9 w-9 place-items-center rounded-md text-bad hover:bg-surface-2">
            <TrashIcon className="h-5 w-5" />
          </button>
        </div>
      )}
      {editing && <TextEditor key={editing.id} op={editing.op} cssW={cssW} live={live} onDone={(value) => finishText(editing, value)} />}
    </>
  );
});

const NONE: ReadonlySet<Op> = new Set();
const SELECT_COLOR = "#2563eb";
const SELECT_FILL = "rgb(37 99 235 / 0.08)";
const round = (n: number) => Math.round(n * 10000) / 10000;

interface TextSession {
  id: number;
  /** The operation being changed, or null for a new text. */
  index: number | null;
  op: TextOp;
}

function TextEditor({ op, cssW, live, onDone }: { op: TextOp; cssW: number; live: { current: string }; onDone: (value: string) => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [value, setValue] = useState(op.v);
  const size = op.s * cssW;
  const box = useRef<HTMLDivElement>(null);
  // Reported once: removing the field makes the browser send a last blur, which must not finish the text again while
  // React is taking the field out (« removeChild: not a child of this node »).
  const done = useRef(false);
  const finish = (text: string) => {
    if (done.current) return;
    done.current = true;
    onDone(text);
  };
  // Set before React takes the field out, so that the blur of the removal changes nothing.
  useLayoutEffect(() => {
    done.current = false;
    return () => {
      done.current = true;
    };
  }, []);
  const text = useRef(value);
  text.current = value;
  const finishRef = useRef(finish);
  finishRef.current = finish;
  /** Takes the focus back, now and once the browser has finished whatever moved it. */
  const hold = () => {
    for (const delay of [0, 60, 250]) {
      setTimeout(() => {
        const el = ref.current;
        if (!done.current && el && document.activeElement !== el && document.hasFocus()) el.focus({ preventScroll: true });
      }, delay);
    }
  };
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Without scrolling: the field is where the finger is, the page must not jump under it.
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
    // The text is left on purpose by pressing somewhere else. On the page itself the layer finishes it (and opens the
    // next text there); anywhere else, here. A focus lost without that is not the person's doing: it is taken back.
    const pressed = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (!target || box.current?.contains(target)) return;
      // The layer of this very page (the field's sibling), not the one of another page.
      if (target.closest("[data-annot-layer]") && box.current?.parentElement?.contains(target)) return;
      finishRef.current(text.current);
    };
    document.addEventListener("pointerdown", pressed, true);
    return () => document.removeEventListener("pointerdown", pressed, true);
  }, []);
  return (
    // A box of its own around the field: what a browser extension (spelling, translation, passwords) adds next to a
    // text field stays inside it, and the whole box leaves at once.
    <div
      ref={box}
      className="absolute"
      translate="no"
      // The canvas draws the text from the top of its line; the field centres it in a line 1.25 high: same place.
      style={{ left: `${op.x * 100}%`, top: `${op.y * 100}%`, marginTop: -(size * (TEXT_LINE - 1)) / 2 }}
    >
      <textarea
        ref={ref}
        value={value}
        rows={Math.max(1, textLines({ ...op, v: value }).length)}
        onChange={(e) => {
          live.current = e.target.value;
          setValue(e.target.value);
        }}
        onBlur={(e) => {
          if (done.current) return;
          // The keyboard moved to another control: the text is finished.
          if (e.relatedTarget instanceof HTMLElement && !box.current?.contains(e.relatedTarget)) return finish(value);
          // Anything else (a simulated click after a tap, the browser, an extension, a re-render) is not the person
          // leaving: the field stays open and takes the focus back. Another window or tab: it comes back with it.
          hold();
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape" || (e.key === "Enter" && (e.metaKey || e.ctrlKey))) {
            e.preventDefault();
            finish(value);
          }
        }}
        spellCheck={false}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        data-gramm="false"
        data-gramm_editor="false"
        data-enable-grammarly="false"
        data-lt-active="false"
        data-1p-ignore
        data-lpignore="true"
        placeholder="Texte…"
        className="block resize-none overflow-hidden rounded-sm bg-white/70 outline-dashed outline-1 outline-accent p-0 m-0 border-0 whitespace-pre"
        style={{ minWidth: size * 6, width: `${Math.max(value.split("\n").reduce((m, l) => Math.max(m, l.length), 0) + 2, 6)}ch`, fontSize: size, lineHeight: TEXT_LINE, color: op.c, fontFamily: 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif' }}
      />
    </div>
  );
}
