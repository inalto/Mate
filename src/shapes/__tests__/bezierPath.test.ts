import { describe, expect, it } from "vitest";
import { controlsOfPoints, CURVE_SEGMENT_POINTS, pointsPerSegment, sampleBezierPath } from "../bezierPath";

const one = [
  { x: 0, y: 0 },
  { x: 40, y: 90 },
  { x: 120, y: -60 },
  { x: 200, y: 20 },
];
const two = [...one, { x: 280, y: 100 }, { x: 300, y: 220 }, { x: 420, y: 180 }];

const expectClose = (a: { x: number; y: number }[] | null, b: { x: number; y: number }[]) => {
  expect(a).not.toBeNull();
  expect(a!).toHaveLength(b.length);
  a!.forEach((p, i) => {
    expect(p.x).toBeCloseTo(b[i].x, 6);
    expect(p.y).toBeCloseTo(b[i].y, 6);
  });
};

describe("bezier path", () => {
  it("samples_one_segment_through_its_ends", () => {
    const pts = sampleBezierPath(one);
    expect(pts).toHaveLength(CURVE_SEGMENT_POINTS);
    expect(pts[0]).toEqual(one[0]);
    expect(pts.at(-1)!.x).toBeCloseTo(200, 9);
  });

  it("samples_two_segments_with_the_joint_once", () => {
    const pts = sampleBezierPath(two, 20);
    expect(pts).toHaveLength(39);
    expect(pts[19].x).toBeCloseTo(200, 9);
    expect(pts[19].y).toBeCloseTo(20, 9);
  });

  it("recovers_the_control_points_from_the_samples", () => {
    expectClose(controlsOfPoints(sampleBezierPath(one), 1), one);
    expectClose(controlsOfPoints(sampleBezierPath(two), 2), two);
    expectClose(controlsOfPoints(sampleBezierPath(one, 25)), one);
  });

  it("recovers_them_after_the_points_were_turned_scaled_and_moved", () => {
    const map = (p: { x: number; y: number }) => ({ x: 30 + 1.5 * (p.x * 0.6 - p.y * 0.8), y: -12 + 0.7 * (p.x * 0.8 + p.y * 0.6) });
    expectClose(controlsOfPoints(sampleBezierPath(two).map(map), 2), two.map(map));
  });

  it("rejects_point_counts_that_do_not_fit", () => {
    expect(pointsPerSegment(3, 1)).toBeNull();
    expect(pointsPerSegment(40, 2)).toBeNull();
    expect(pointsPerSegment(95, 2)).toBe(48);
    expect(controlsOfPoints(sampleBezierPath(two).slice(1), 2)).toBeNull();
    expect(sampleBezierPath(one.slice(1))).toEqual([]);
  });
});
