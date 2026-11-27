// A curve snapped from ink is stored as an ink stroke whose points sample a cubic Bézier path at
// even parameter steps (pure). One segment has 4 control points; two segments joined at a shared
// anchor have 7 (`content.segments: 2`, each segment sampled with the same number of points, the
// joint stored once). Because the steps are even, the control points are recovered exactly from the
// points alone, also after the stroke was moved, scaled or turned: nothing else needs storing.
import type { Vec2 } from "../canvas/camera";

/** Points per segment of a freshly snapped curve. */
export const CURVE_SEGMENT_POINTS = 48;
/** Fewest points per segment from which the control points can be recovered. */
const MIN_SEGMENT_POINTS = 4;

export type CurveSegments = 1 | 2;

/** The point at `t` (0..1) on the cubic with control points `p[at]..p[at + 3]`. */
export function cubicAt(p: readonly Vec2[], t: number, at = 0): Vec2 {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return {
    x: a * p[at].x + b * p[at + 1].x + c * p[at + 2].x + d * p[at + 3].x,
    y: a * p[at].y + b * p[at + 1].y + c * p[at + 2].y + d * p[at + 3].y,
  };
}

/** Number of segments of a control polygon (4 points: 1, 7 points: 2), or null when it is neither. */
export const segmentsOf = (controls: readonly Vec2[]): CurveSegments | null => (controls.length === 4 ? 1 : controls.length === 7 ? 2 : null);

/**
 * The path through `controls` (4 or 7 points) as a polyline: `perSegment` points per segment at even
 * parameter steps, the joint of two segments once (so 2 × perSegment − 1 points for two).
 */
export function sampleBezierPath(controls: readonly Vec2[], perSegment = CURVE_SEGMENT_POINTS): Vec2[] {
  const segments = segmentsOf(controls);
  if (!segments) return [];
  const n = Math.max(MIN_SEGMENT_POINTS, Math.floor(perSegment));
  const out: Vec2[] = [];
  for (let s = 0; s < segments; s++) {
    for (let i = s === 0 ? 0 : 1; i < n; i++) out.push(cubicAt(controls, i / (n - 1), s * 3));
  }
  return out;
}

/** Points per segment of a stored curve with `count` points, or null when the count does not fit. */
export function pointsPerSegment(count: number, segments: CurveSegments): number | null {
  if (segments === 1) return count >= MIN_SEGMENT_POINTS ? count : null;
  if (count % 2 === 0) return null;
  const n = (count + 1) / 2;
  return n >= MIN_SEGMENT_POINTS ? n : null;
}

/** The cubic through `pts[from..from + n - 1]` taken as samples at even steps: ends kept, inner controls by least squares. */
function segmentControls(pts: readonly Vec2[], from: number, n: number): [Vec2, Vec2, Vec2, Vec2] | null {
  const p0 = pts[from];
  const p3 = pts[from + n - 1];
  let a11 = 0;
  let a12 = 0;
  let a22 = 0;
  let bx1 = 0;
  let bx2 = 0;
  let by1 = 0;
  let by2 = 0;
  for (let i = 1; i < n - 1; i++) {
    const t = i / (n - 1);
    const u = 1 - t;
    const b0 = u * u * u;
    const b1 = 3 * u * u * t;
    const b2 = 3 * u * t * t;
    const b3 = t * t * t;
    const q = pts[from + i];
    const rx = q.x - (b0 * p0.x + b3 * p3.x);
    const ry = q.y - (b0 * p0.y + b3 * p3.y);
    a11 += b1 * b1;
    a12 += b1 * b2;
    a22 += b2 * b2;
    bx1 += b1 * rx;
    bx2 += b2 * rx;
    by1 += b1 * ry;
    by2 += b2 * ry;
  }
  const det = a11 * a22 - a12 * a12;
  if (Math.abs(det) < 1e-12) return null;
  return [
    { x: p0.x, y: p0.y },
    { x: (a22 * bx1 - a12 * bx2) / det, y: (a22 * by1 - a12 * by2) / det },
    { x: (a11 * bx2 - a12 * bx1) / det, y: (a11 * by2 - a12 * by1) / det },
    { x: p3.x, y: p3.y },
  ];
}

/**
 * The control points (4 or 7) of a stored curve's points, or null when the point count does not fit
 * `segments`. Exact for points made by `sampleBezierPath` (and any move, scale or turn of them);
 * for other points it is the closest such path through the same ends.
 */
export function controlsOfPoints(points: readonly Vec2[], segments: CurveSegments = 1): Vec2[] | null {
  const n = pointsPerSegment(points.length, segments);
  if (n === null) return null;
  const first = segmentControls(points, 0, n);
  if (!first) return null;
  if (segments === 1) return first;
  const second = segmentControls(points, n - 1, n);
  return second ? [...first, second[1], second[2], second[3]] : null;
}
