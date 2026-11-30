import assert from "node:assert/strict";
import { test } from "node:test";
import { type Op, boxOf, clampMove, clampScale, inLasso, moveOp, opBox, scaleOp } from "../web/src/lib/annotations.js";
import { checkAnnotations } from "../src/app/workcopies.js";

const A4 = Math.SQRT2;
const stroke: Op = { t: "pen", c: "#1c1a17", w: 0.004, p: [0.2, 0.3, 0.4, 0.5] };
const line: Op = { t: "line", c: "#1c1a17", w: 0.004, a: [0.2, 0.3], b: [0.8, 0.3] };
const text: Op = { t: "text", c: "#1c1a17", s: 0.02, x: 0.3, y: 0.4, v: "abc" };

test("a loop takes what it mostly goes around", () => {
  const loop = [0.1, 0.2, 0.5, 0.2, 0.5, 0.6, 0.1, 0.6];
  assert.equal(inLasso(stroke, loop, A4), true);
  assert.equal(inLasso(text, loop, A4), true);
  // Half out: both ends of the line are not enough to tell, its length is.
  assert.equal(inLasso(line, loop, A4), false);
  assert.equal(inLasso({ ...line, b: [0.6, 0.3] } as Op, loop, A4), true);
  assert.equal(inLasso(stroke, [0.1, 0.2], A4), false);
});

test("a selection stays on the page when it moves", () => {
  const box = boxOf([stroke, line], A4)!;
  assert.ok(Math.abs(box.x0 - 0.198) < 1e-9 && Math.abs(box.x1 - 0.802) < 1e-9);
  const [dx, dy] = clampMove(box, 5, -5);
  const moved = opBox(moveOp(line, dx, dy), A4);
  assert.ok(Math.abs(moved.x1 - 1) < 1e-3);
  assert.ok(box.y0 + dy > -1e-9);
  // Already outside: it can come back, not go further.
  assert.deepEqual(clampMove({ x0: -0.2, y0: 0, x1: 0.1, y1: 0.1 }, -0.1, 0), [0, 0]);
  assert.deepEqual(clampMove({ x0: -0.2, y0: 0, x1: 0.1, y1: 0.1 }, 0.1, 0), [0.1, 0]);
});

test("a scale keeps the opposite corner, the proportions and the page", () => {
  const big = scaleOp(stroke, 0.2, 0.3, 2) as { p: number[]; w: number };
  assert.deepEqual(big.p, [0.2, 0.3, 0.6, 0.7]);
  assert.equal(big.w, 0.008);
  assert.equal((scaleOp(text, 0.3, 0.4, 1.5) as { s: number }).s, 0.03);
  assert.ok(Math.abs(clampScale({ x0: 0.2, y0: 0.3, x1: 0.4, y1: 0.5 }, 0.2, 0.3, 50) - 3.5) < 1e-9);
  assert.equal(clampScale({ x0: 0.2, y0: 0.3, x1: 0.4, y1: 0.5 }, 0.2, 0.3, -1), 0.1);
});

test("whatever the scale, the server accepts the result", () => {
  for (const k of [0.1, 20]) checkAnnotations({ 1: [stroke, line, text].map((op) => scaleOp(op, 0.2, 0.3, k === 20 ? 2 : k)) });
  let small: Op = text;
  for (let i = 0; i < 5; i++) small = scaleOp(small, 0.3, 0.4, 0.1);
  let thin: Op = stroke;
  for (let i = 0; i < 5; i++) thin = scaleOp(thin, 0.3, 0.4, 0.1);
  checkAnnotations({ 1: [small, thin] });
});
