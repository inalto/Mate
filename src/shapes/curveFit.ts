// Arc and S-curve fitting (pure). An open stroke is read through its turning profile: the tangent
// direction along the stroke, resampled at even arc-length steps and lightly smoothed. A turn packed
// into a short stretch is a corner (not a curve). The rest is split into runs that turn one way;
// runs that turn only a little are hand wobble and fold into their neighbours. One run is an arc,
// two are an S, more (a wave) or too much turning in all (a loop) is not a curve.
// The fit is the Schneider one: end tangents from the ink, a least-squares solve for the handle
// lengths, then Newton reparameterisation. An S that one cubic cannot follow becomes two cubics
// joined at the inflection with a shared tangent, so the joint is smooth.
import type { Vec2 } from "../canvas/camera";
import { cubicAt, sampleBezierPath } from "./bezierPath";

export interface CurveFit {
  kind: "arc" | "s";
  /** 4 control points (one cubic) or 7 (two cubics sharing the middle anchor). */
  controls: Vec2[];
  /** Mean distance from the ink to the curve, divided by the curve's length. */
  error: number;
}

/** Points the stroke is resampled to (even arc-length steps). */
const SAMPLES = 96;
/** Moving-average passes (3 points each) before the tangents are read. */
const SMOOTH_PASSES = 2;
/** Half the window the tangent is read over, as a fraction of the stroke (about 4 % in all). */
const TANGENT_HALF = 0.02;
/** A corner: a stretch as long as the smoothing and the tangent window blur one sharp turn over
 * (about 8 % of the stroke) turns more than this... */
const CORNER_TURN = (40 * Math.PI) / 180;
/** ...and this many times more than the stretch just before it and the one just after (a tight but
 * even bend turns about as much in each). */
const CORNER_CONTRAST = 3;
/** A run that turns less than this in all is wobble. */
const WOBBLE_TURN = (12 * Math.PI) / 180;
/** More turning than this in all is a loop or a spiral. */
const MAX_TOTAL_TURN = (300 * Math.PI) / 180;
/** Each half of an S turns at least this much. */
const S_MIN_RUN_TURN = (20 * Math.PI) / 180;
/** The end tangents are read from this fraction of the stroke at each end. */
const END_TANGENT_SPAN = 0.08;
const NEWTON_ROUNDS = 4;
/** An S stays one cubic while it fits within these (mean / max distance over the curve length). */
const ONE_SEGMENT_MEAN = 0.006;
const ONE_SEGMENT_MAX = 0.02;

type Cubic = [Vec2, Vec2, Vec2, Vec2];

const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);

function pathLength(pts: readonly Vec2[]): number {
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += dist(pts[i - 1], pts[i]);
  return len;
}

/** `n` points evenly spaced by arc length along a polyline (first and last kept exactly). */
function resample(pts: readonly Vec2[], n: number): Vec2[] {
  const total = pathLength(pts);
  const step = total / (n - 1);
  const out: Vec2[] = [{ x: pts[0].x, y: pts[0].y }];
  let carried = 0;
  for (let i = 1; i < pts.length && out.length < n - 1; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const seg = dist(a, b);
    let t = step - carried;
    while (t <= seg && out.length < n - 1) {
      out.push({ x: a.x + ((b.x - a.x) * t) / seg, y: a.y + ((b.y - a.y) * t) / seg });
      t += step;
    }
    carried = seg - (t - step);
  }
  while (out.length < n - 1) out.push({ x: pts[pts.length - 1].x, y: pts[pts.length - 1].y });
  out.push({ x: pts[pts.length - 1].x, y: pts[pts.length - 1].y });
  return out;
}

function smooth(pts: readonly Vec2[]): Vec2[] {
  let cur = pts.slice();
  for (let pass = 0; pass < SMOOTH_PASSES; pass++) {
    const next = cur.slice();
    for (let i = 1; i + 1 < cur.length; i++) next[i] = { x: (cur[i - 1].x + cur[i].x + cur[i + 1].x) / 3, y: (cur[i - 1].y + cur[i].y + cur[i + 1].y) / 3 };
    cur = next;
  }
  return cur;
}

/** Unwrapped tangent angle at each point, read over a short window. */
function tangentAngles(pts: readonly Vec2[]): number[] {
  const n = pts.length;
  const w = Math.max(1, Math.round(TANGENT_HALF * n));
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - w)];
    const b = pts[Math.min(n - 1, i + w)];
    let th = Math.atan2(b.y - a.y, b.x - a.x);
    if (i > 0) {
      const prev = out[i - 1];
      while (th - prev > Math.PI) th -= 2 * Math.PI;
      while (th - prev < -Math.PI) th += 2 * Math.PI;
    }
    out.push(th);
  }
  return out;
}

/** True when some short stretch turns sharply and much more than the stretches on either side. */
function hasCorner(theta: readonly number[]): boolean {
  const n = theta.length;
  const k = 2 * Math.max(1, Math.round(TANGENT_HALF * n)) + 2 * SMOOTH_PASSES;
  const turnOver = (a: number) => (a < 0 || a + k > n - 1 ? 0 : Math.abs(theta[a + k] - theta[a]));
  for (let i = 0; i + k < n; i++) {
    const turn = turnOver(i);
    if (turn > CORNER_TURN && turn > CORNER_CONTRAST * Math.max(turnOver(i - k), turnOver(i + k))) return true;
  }
  return false;
}

interface Run {
  /** First sample of the run. */
  start: number;
  /** Signed total turn (radians). */
  turn: number;
}

/** Runs of one turning sign, with the wobble folded in. */
function turningRuns(theta: readonly number[]): Run[] {
  let runs: Run[] = [];
  for (let i = 0; i + 1 < theta.length; i++) {
    const d = theta[i + 1] - theta[i];
    const last = runs[runs.length - 1];
    if (last && (d === 0 || Math.sign(d) === Math.sign(last.turn) || last.turn === 0)) last.turn += d;
    else runs.push({ start: i, turn: d });
  }
  const join = () => {
    const out: Run[] = [];
    for (const r of runs) {
      const last = out[out.length - 1];
      if (last && Math.sign(last.turn) === Math.sign(r.turn)) last.turn += r.turn;
      else out.push({ ...r });
    }
    runs = out;
  };
  join();
  while (runs.length > 1) {
    let weakest = 0;
    for (let i = 1; i < runs.length; i++) if (Math.abs(runs[i].turn) < Math.abs(runs[weakest].turn)) weakest = i;
    if (Math.abs(runs[weakest].turn) >= WOBBLE_TURN) break;
    // Fold the weakest run into its neighbour(s): the run before keeps the start.
    const into = weakest > 0 ? weakest - 1 : 1;
    runs[into].turn += runs[weakest].turn;
    if (weakest === 0) runs[1].start = runs[0].start;
    runs.splice(weakest, 1);
    join();
  }
  return runs;
}

/** Unit direction leaving `pts[0]` along the polyline: a least-squares quadratic over its first `m` points. */
function endTangent(pts: readonly Vec2[], m: number): Vec2 {
  const s: number[] = [0];
  for (let i = 1; i < m; i++) s.push(s[i - 1] + dist(pts[i - 1], pts[i]));
  // Normal equations of x(s) = a + b s + c s² (and the same for y).
  let s1 = 0, s2 = 0, s3 = 0, s4 = 0, x0 = 0, x1 = 0, x2 = 0, y0 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < m; i++) {
    const t = s[i];
    s1 += t;
    s2 += t * t;
    s3 += t * t * t;
    s4 += t * t * t * t;
    x0 += pts[i].x;
    x1 += t * pts[i].x;
    x2 += t * t * pts[i].x;
    y0 += pts[i].y;
    y1 += t * pts[i].y;
    y2 += t * t * pts[i].y;
  }
  const det3 = (a: number[]) => a[0] * (a[4] * a[8] - a[5] * a[7]) - a[1] * (a[3] * a[8] - a[5] * a[6]) + a[2] * (a[3] * a[7] - a[4] * a[6]);
  const M = [m, s1, s2, s1, s2, s3, s2, s3, s4];
  const det = det3(M);
  let dx: number;
  let dy: number;
  if (Math.abs(det) > 1e-9) {
    // Cramer's rule for the linear coefficient b.
    dx = det3([m, x0, s2, s1, x1, s3, s2, x2, s4]) / det;
    dy = det3([m, y0, s2, s1, y1, s3, s2, y2, s4]) / det;
  } else {
    dx = pts[m - 1].x - pts[0].x;
    dy = pts[m - 1].y - pts[0].y;
  }
  const len = Math.hypot(dx, dy);
  if (len === 0) {
    const ex = pts[m - 1].x - pts[0].x;
    const ey = pts[m - 1].y - pts[0].y;
    const el = Math.hypot(ex, ey) || 1;
    return { x: ex / el, y: ey / el };
  }
  return { x: dx / len, y: dy / len };
}

/** Chord-length parameters of `pts`, 0..1. */
function chordParams(pts: readonly Vec2[]): number[] {
  const u = [0];
  for (let i = 1; i < pts.length; i++) u.push(u[i - 1] + dist(pts[i - 1], pts[i]));
  const total = u[u.length - 1] || 1;
  return u.map((v) => v / total);
}

/** Handle lengths along the fixed unit tangents `t1` (leaving the start) and `t2` (leaving the end, inward). */
function solveHandles(d: readonly Vec2[], u: readonly number[], t1: Vec2, t2: Vec2): Cubic {
  const p0 = d[0];
  const p3 = d[d.length - 1];
  let c11 = 0, c12 = 0, c22 = 0, x1 = 0, x2 = 0;
  for (let i = 0; i < d.length; i++) {
    const t = u[i];
    const v = 1 - t;
    const b0 = v * v * v;
    const b1 = 3 * v * v * t;
    const b2 = 3 * v * t * t;
    const b3 = t * t * t;
    const a1 = { x: t1.x * b1, y: t1.y * b1 };
    const a2 = { x: t2.x * b2, y: t2.y * b2 };
    c11 += a1.x * a1.x + a1.y * a1.y;
    c12 += a1.x * a2.x + a1.y * a2.y;
    c22 += a2.x * a2.x + a2.y * a2.y;
    const rx = d[i].x - (b0 + b1) * p0.x - (b2 + b3) * p3.x;
    const ry = d[i].y - (b0 + b1) * p0.y - (b2 + b3) * p3.y;
    x1 += a1.x * rx + a1.y * ry;
    x2 += a2.x * rx + a2.y * ry;
  }
  const det = c11 * c22 - c12 * c12;
  const chord = dist(p0, p3);
  let al = det !== 0 ? (x1 * c22 - x2 * c12) / det : 0;
  let ar = det !== 0 ? (c11 * x2 - c12 * x1) / det : 0;
  const eps = 1e-6 * chord;
  if (!(Math.abs(det) > 1e-12) || !(al > eps) || !(ar > eps)) {
    al = chord / 3;
    ar = chord / 3;
  }
  return [
    { x: p0.x, y: p0.y },
    { x: p0.x + t1.x * al, y: p0.y + t1.y * al },
    { x: p3.x + t2.x * ar, y: p3.y + t2.y * ar },
    { x: p3.x, y: p3.y },
  ];
}

/** One Newton step per parameter towards the closest point of the cubic (ends stay at 0 and 1). */
function reparameterise(c: Cubic, d: readonly Vec2[], u: readonly number[]): number[] {
  return u.map((t, i) => {
    if (i === 0 || i === u.length - 1) return t;
    const q = cubicAt(c, t);
    const v = 1 - t;
    const q1x = 3 * (v * v * (c[1].x - c[0].x) + 2 * v * t * (c[2].x - c[1].x) + t * t * (c[3].x - c[2].x));
    const q1y = 3 * (v * v * (c[1].y - c[0].y) + 2 * v * t * (c[2].y - c[1].y) + t * t * (c[3].y - c[2].y));
    const q2x = 6 * (v * (c[2].x - 2 * c[1].x + c[0].x) + t * (c[3].x - 2 * c[2].x + c[1].x));
    const q2y = 6 * (v * (c[2].y - 2 * c[1].y + c[0].y) + t * (c[3].y - 2 * c[2].y + c[1].y));
    const ex = q.x - d[i].x;
    const ey = q.y - d[i].y;
    const den = q1x * q1x + q1y * q1y + ex * q2x + ey * q2y;
    if (!(Math.abs(den) > 1e-12)) return t;
    return Math.max(0, Math.min(1, t - (ex * q1x + ey * q1y) / den));
  });
}

/** The Schneider fit of one cubic through `d` with the given unit end tangents. */
function fitCubicWithTangents(d: readonly Vec2[], t1: Vec2, t2: Vec2): Cubic {
  let u = chordParams(d);
  let c = solveHandles(d, u, t1, t2);
  for (let round = 0; round < NEWTON_ROUNDS; round++) {
    u = reparameterise(c, d, u);
    c = solveHandles(d, u, t1, t2);
  }
  return c;
}

function segDist(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
  return Math.hypot(a.x + t * dx - p.x, a.y + t * dy - p.y);
}

/** Mean and max distance from `pts` to the path through `controls`, over the path's length. */
function deviation(pts: readonly Vec2[], controls: readonly Vec2[]): { mean: number; max: number } {
  const path = sampleBezierPath(controls);
  const len = pathLength(path);
  if (len === 0) return { mean: Infinity, max: Infinity };
  let sum = 0;
  let max = 0;
  for (const p of pts) {
    let best = Infinity;
    for (let i = 0; i + 1 < path.length; i++) best = Math.min(best, segDist(p, path[i], path[i + 1]));
    sum += best;
    max = Math.max(max, best);
  }
  return { mean: sum / pts.length / len, max: max / len };
}

/** An arc or an S as a cubic Bézier path (one segment, or two for an S that needs it), or null. */
export function fitCurve(samples: readonly Vec2[]): CurveFit | null {
  if (samples.length < 4 || pathLength(samples) === 0) return null;
  const pts = resample(samples, SAMPLES);
  const theta = tangentAngles(smooth(pts));
  if (hasCorner(theta)) return null;
  const runs = turningRuns(theta);
  if (runs.length > 2) return null;
  if (runs.reduce((s, r) => s + Math.abs(r.turn), 0) > MAX_TOTAL_TURN) return null;
  const kind = runs.length === 1 ? "arc" : "s";
  if (kind === "s" && runs.some((r) => Math.abs(r.turn) < S_MIN_RUN_TURN)) return null;

  const m = Math.max(3, Math.round(END_TANGENT_SPAN * SAMPLES) + 1);
  const t1 = endTangent(pts, m);
  const t2 = endTangent([...pts].reverse(), m);
  const one = fitCubicWithTangents(pts, t1, t2);
  const oneDev = deviation(pts, one);
  let controls: Vec2[] = one;
  if (kind === "s" && (oneDev.mean > ONE_SEGMENT_MEAN || oneDev.max > ONE_SEGMENT_MAX)) {
    // Split at the inflection: both halves leave the joint along its tangent, so it stays smooth.
    const j = runs[1].start;
    if (j >= 3 && j <= pts.length - 4) {
      const tj = { x: Math.cos(theta[j]), y: Math.sin(theta[j]) };
      const first = fitCubicWithTangents(pts.slice(0, j + 1), t1, { x: -tj.x, y: -tj.y });
      const second = fitCubicWithTangents(pts.slice(j), tj, t2);
      const two = [...first, second[1], second[2], second[3]];
      if (deviation(pts, two).mean < oneDev.mean) controls = two;
    }
  }
  return { kind, controls, error: deviation(samples, controls).mean };
}
