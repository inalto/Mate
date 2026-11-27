import { describe, expect, it } from "vitest";
import type { Vec2 } from "../../canvas/camera";
import { sampleBezierPath } from "../bezierPath";
import { fitCurve } from "../curveFit";

const pt = (x: number, y: number): Vec2 => ({ x, y });

/** A small deterministic hand wobble, as in the arc test of recognize.test.ts. */
const wobble = (pts: Vec2[], amount = 0.8): Vec2[] =>
  pts.map((p, i) => pt(p.x + Math.sin(i * 1.7) * amount, p.y + Math.cos(i * 2.3) * amount));

/** Points along arcs joined tangentially: each piece is [length, turn in degrees] (0 = straight). */
function turtle(pieces: Array<[number, number]>, n: number, heading = 0): Vec2[] {
  const total = pieces.reduce((s, [len]) => s + len, 0);
  const out: Vec2[] = [];
  let x = 0;
  let y = 0;
  let h = heading;
  const step = total / (n - 1);
  const sub = 20;
  out.push(pt(x, y));
  let piece = 0;
  let inPiece = 0;
  for (let i = 1; i < n; i++) {
    for (let k = 0; k < sub; k++) {
      const ds = step / sub;
      while (piece < pieces.length - 1 && inPiece >= pieces[piece][0]) {
        inPiece -= pieces[piece][0];
        piece++;
      }
      const [len, turn] = pieces[piece];
      const dh = (((turn * Math.PI) / 180) * ds) / len;
      h += dh / 2;
      x += ds * Math.cos(h);
      y += ds * Math.sin(h);
      h += dh / 2;
      inPiece += ds;
    }
    out.push(pt(x, y));
  }
  return out;
}

/** Points every `step` units along a polyline. */
function trace(corners: Array<[number, number]>, step = 3): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i + 1 < corners.length; i++) {
    const [ax, ay] = corners[i];
    const [bx, by] = corners[i + 1];
    const n = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / step));
    for (let k = 0; k < n; k++) out.push(pt(ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n));
  }
  const [lx, ly] = corners[corners.length - 1];
  out.push(pt(lx, ly));
  return out;
}

function segDist(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
  return Math.hypot(a.x + t * dx - p.x, a.y + t * dy - p.y);
}

/** The largest distance from a stroke sample to the polyline. */
function maxDeviation(samples: readonly Vec2[], poly: readonly Vec2[]): number {
  let worst = 0;
  for (const p of samples) {
    let best = Infinity;
    for (let i = 0; i + 1 < poly.length; i++) best = Math.min(best, segDist(p, poly[i], poly[i + 1]));
    worst = Math.max(worst, best);
  }
  return worst;
}

const pathLength = (pts: readonly Vec2[]) => pts.slice(1).reduce((s, p, i) => s + Math.hypot(p.x - pts[i].x, p.y - pts[i].y), 0);

const sine = (amplitude: number, period: number, to: number, n: number) =>
  wobble(Array.from({ length: n }, (_, i) => pt((to * i) / (n - 1), amplitude * Math.sin(((to * i) / (n - 1)) * ((2 * Math.PI) / period)))));

describe("curve fit", () => {
  it("a_quarter_circle_is_an_arc_of_one_segment", () => {
    const ink = wobble(Array.from({ length: 80 }, (_, i) => pt(200 * Math.cos((i / 79) * (Math.PI / 2)), 200 * Math.sin((i / 79) * (Math.PI / 2)))));
    const fit = fitCurve(ink);
    expect(fit?.kind).toBe("arc");
    expect(fit!.controls).toHaveLength(4);
    expect(maxDeviation(ink, sampleBezierPath(fit!.controls))).toBeLessThan(3);
    expect(fit!.controls[0]).toEqual(ink[0]);
    expect(fit!.controls[3]).toEqual(ink.at(-1));
  });

  it("a_half_circle_u_is_an_arc", () => {
    const ink = wobble(Array.from({ length: 90 }, (_, i) => pt(120 * Math.cos(Math.PI - (i / 89) * Math.PI), 120 * Math.sin((i / 89) * Math.PI))));
    const fit = fitCurve(ink);
    expect(fit?.kind).toBe("arc");
    expect(fit!.controls).toHaveLength(4);
    expect(maxDeviation(ink, sampleBezierPath(fit!.controls))).toBeLessThan(4);
  });

  it("a_symmetric_s_is_one_segment", () => {
    const fit = fitCurve(sine(60, 300, 300, 100));
    expect(fit?.kind).toBe("s");
    expect(fit!.controls).toHaveLength(4);
  });

  it("a_lopsided_s_gets_two_segments_joined_smoothly", () => {
    // A tight 150° bend of radius 40, then a long wide 100° bend of radius 220 the other way.
    const ink = wobble(turtle([[(40 * 150 * Math.PI) / 180, 150], [(220 * 100 * Math.PI) / 180, -100]], 120));
    const fit = fitCurve(ink);
    expect(fit?.kind).toBe("s");
    expect(fit!.controls).toHaveLength(7);
    const [a, j, b] = [fit!.controls[2], fit!.controls[3], fit!.controls[4]];
    const ux = a.x - j.x;
    const uy = a.y - j.y;
    const vx = b.x - j.x;
    const vy = b.y - j.y;
    const lens = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    expect(Math.abs(ux * vy - uy * vx) / lens).toBeLessThan(1e-6);
    expect(ux * vx + uy * vy).toBeLessThan(0);
    const path = sampleBezierPath(fit!.controls);
    expect(maxDeviation(ink, path)).toBeLessThan(0.02 * pathLength(path));
  });

  it("a_corner_is_not_a_curve", () => {
    expect(fitCurve(wobble(trace([[0, 0], [150, 0], [150, 150]])))).toBeNull();
    expect(fitCurve(wobble(trace([[0, 0], [75, 150], [150, 0]])))).toBeNull();
    // A tick: a short stroke down, then a long one up.
    expect(fitCurve(wobble(trace([[0, 60], [30, 90], [150, 0]])))).toBeNull();
  });

  it("a_wave_with_two_inflections_is_not_a_curve", () => {
    expect(fitCurve(sine(60, 300, 450, 120))).toBeNull();
  });

  it("a_loop_is_not_a_curve", () => {
    // An open spiral turning 400°, its radius growing from 40 to 120.
    const turn = (400 * Math.PI) / 180;
    const ink = wobble(
      Array.from({ length: 120 }, (_, i) => {
        const a = (i / 119) * turn;
        const r = 40 + (80 * a) / turn;
        return pt(r * Math.cos(a), r * Math.sin(a));
      }),
    );
    expect(fitCurve(ink)).toBeNull();
  });

  it("a_zig_zag_is_not_a_curve", () => {
    const corners: Array<[number, number]> = Array.from({ length: 13 }, (_, i) => [(200 * i) / 12, i % 2 === 0 ? 0 : 15]);
    expect(fitCurve(wobble(trace(corners, 2)))).toBeNull();
  });
});
