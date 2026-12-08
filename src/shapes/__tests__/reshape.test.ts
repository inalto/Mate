import { describe, expect, it } from "vitest";
import type { Element } from "../../model/types";
import { shapeElement, shapeElementOutline, shapeFromDrag } from "../geometry";
import type { Vec2 } from "../../canvas/camera";
import { sampleBezierPath } from "../bezierPath";
import { isCurveStroke, reshapeHandles } from "../reshape";

const v = (x: number, y: number): Vec2 => ({ x, y });

const shape = (type: Element["shapeType"], x: number, y: number, w: number, h: number, rotation = 0): Element => {
  const el = shapeElement(
    { shapeType: type!, color: "#000", fillColor: "transparent", width: 2, fillOpacity: 1 },
    shapeFromDrag(type!, { x, y }, { x: x + w, y: y + h }, false),
    "pg",
    "s1",
    "",
  );
  return rotation ? { ...el, content: { ...(el.content as object), rotation } } : el;
};

const corners = (el: Element) => shapeElementOutline(el)[0].slice(0, -1);
const close = (a: { x: number; y: number }, b: { x: number; y: number }) => {
  expect(a.x).toBeCloseTo(b.x, 6);
  expect(a.y).toBeCloseTo(b.y, 6);
};

describe("reshape handles", () => {
  it("a_cover_box_has_none", () => {
    const box = shape("rectangle", 10, 20, 100, 50);
    expect(reshapeHandles({ ...box, content: { cover: true } })).toEqual([]);
  });

  it("a_rectangle_has_a_handle_on_each_corner", () => {
    const hs = reshapeHandles(shape("rectangle", 10, 20, 100, 50));
    expect(hs.map((h) => h.at)).toEqual([
      { x: 10, y: 20 },
      { x: 110, y: 20 },
      { x: 110, y: 70 },
      { x: 10, y: 70 },
    ]);
  });

  it("dragging_one_corner_moves_only_that_corner", () => {
    const el = shape("rectangle", 0, 0, 100, 50);
    const next = reshapeHandles(el)[2].apply({ x: 140, y: 90 });
    const c = corners(next);
    close(c[0], { x: 0, y: 0 });
    close(c[1], { x: 100, y: 0 });
    close(c[2], { x: 140, y: 90 });
    close(c[3], { x: 0, y: 50 });
    expect(next.boxWidth).toBeCloseTo(140);
    expect(next.boxHeight).toBeCloseTo(90);
    // The handles of the reshaped polygon are its new corners.
    close(reshapeHandles(next)[2].at, { x: 140, y: 90 });
  });

  it("a_rotated_polygon_keeps_its_other_corners_in_place", () => {
    const el = shape("triangle", 0, 0, 80, 60, Math.PI / 5);
    const before = corners(el);
    const next = reshapeHandles(el)[0].apply({ x: 200, y: -40 });
    const after = corners(next);
    close(after[0], { x: 200, y: -40 });
    close(after[1], before[1]);
    close(after[2], before[2]);
  });

  it("every_polygon_type_has_one_handle_per_corner", () => {
    expect(reshapeHandles(shape("triangle", 0, 0, 10, 10))).toHaveLength(3);
    expect(reshapeHandles(shape("diamond", 0, 0, 10, 10))).toHaveLength(4);
    expect(reshapeHandles(shape("pentagon", 0, 0, 10, 10))).toHaveLength(5);
    expect(reshapeHandles(shape("hexagon", 0, 0, 10, 10))).toHaveLength(6);
    expect(reshapeHandles(shape("star", 0, 0, 10, 10))).toHaveLength(10);
    expect(reshapeHandles(shape("line", 0, 0, 10, 10))).toHaveLength(0);
  });

  it("a_circle_has_four_handles_and_stretches_into_an_ellipse", () => {
    const el = shape("circle", 0, 0, 100, 100);
    const hs = reshapeHandles(el);
    expect(hs.map((h) => h.at)).toEqual([
      { x: 50, y: 0 },
      { x: 100, y: 50 },
      { x: 50, y: 100 },
      { x: 0, y: 50 },
    ]);
    const wide = hs[1].apply({ x: 180, y: 50 });
    expect(wide.shapeType).toBe("ellipse");
    expect(wide.boxWidth).toBeCloseTo(180);
    expect(wide.boxHeight).toBeCloseTo(100);
    expect(wide.points[0].x).toBeCloseTo(0); // the opposite side stays
    const tall = hs[0].apply({ x: 50, y: -60 });
    expect(tall.boxHeight).toBeCloseTo(160);
    expect(tall.points[1].y).toBeCloseTo(100);
  });

  it("a_rotated_ellipse_stretches_along_its_own_axis", () => {
    const el = shape("ellipse", 0, 0, 100, 40, Math.PI / 2);
    const hs = reshapeHandles(el);
    // Turned a quarter: the "east" end of the long axis points down.
    close(hs[1].at, { x: 50, y: 70 });
    const west = hs[3].at;
    const next = hs[1].apply({ x: 50, y: 120 });
    expect(next.boxWidth).toBeCloseTo(150);
    expect(next.boxHeight).toBeCloseTo(40);
    close(reshapeHandles(next)[3].at, west); // the far end did not move
    close(reshapeHandles(next)[1].at, { x: 50, y: 120 });
  });

  describe("curves", () => {
    const A = [v(0, 0), v(40, 90), v(120, -60), v(200, 20)];
    const B = [...A, v(280, 100), v(300, 220), v(420, 180)];
    const curveOf = (controls: Vec2[], extra: object = {}, pts = sampleBezierPath(controls)): Element => ({
      id: "c",
      pageId: "pg",
      type: "stroke",
      points: pts.map((q, i) => ({ x: q.x, y: q.y, pressure: 0.5, timestamp: i })),
      color: "#000",
      width: 2,
      isHighlighter: false,
      content: { curve: true, ...extra },
      createdAt: "",
      updatedAt: "",
      version: 0,
    });
    const controlsOf = (el: Element) => reshapeHandles(el).map((h) => h.at);
    const same = (got: Vec2[], want: Vec2[]) => {
      expect(got).toHaveLength(want.length);
      want.forEach((w, i) => {
        expect(got[i].x).toBeCloseTo(w.x, 5);
        expect(got[i].y).toBeCloseTo(w.y, 5);
      });
    };

    it("a_one_segment_curve_has_two_anchors_and_two_tangent_handles", () => {
      const hs = reshapeHandles(curveOf(A));
      expect(hs).toHaveLength(4);
      same(hs.map((h) => h.at), A);
      expect(hs[1].stem).toEqual(expect.objectContaining({ x: expect.closeTo(0, 5), y: expect.closeTo(0, 5) }));
      expect(hs[2].stem!.x).toBeCloseTo(200, 5);
      expect(hs[2].stem!.y).toBeCloseTo(20, 5);
      expect(hs[0].stem).toBeUndefined();
      expect(hs[3].stem).toBeUndefined();
    });

    it("a_two_segment_curve_has_three_anchors_and_four_tangent_handles", () => {
      const hs = reshapeHandles(curveOf(B, { segments: 2 }));
      expect(hs).toHaveLength(7);
      same(hs.map((h) => h.at), B);
      const stems = [1, 2, 4, 5].map((i) => hs[i].stem!);
      same(stems, [B[0], B[3], B[3], B[6]]);
      for (const i of [0, 3, 6]) expect(hs[i].stem).toBeUndefined();
    });

    it("dragging_a_tangent_handle_moves_only_that_control", () => {
      const next = reshapeHandles(curveOf(A))[1].apply(v(60, 140));
      same(controlsOf(next), [v(0, 0), v(60, 140), v(120, -60), v(200, 20)]);
      expect(next.points).toHaveLength(48);
      expect(next.points.every((q) => q.pressure === 0.5)).toBe(true);
    });

    it("dragging_an_end_anchor_carries_its_handle", () => {
      const next = reshapeHandles(curveOf(A))[0].apply(v(10, -20));
      same(controlsOf(next), [v(10, -20), v(50, 70), v(120, -60), v(200, 20)]);
    });

    it("dragging_the_joint_carries_both_its_handles", () => {
      const next = reshapeHandles(curveOf(B, { segments: 2 }))[3].apply(v(205, 27));
      same(controlsOf(next), [B[0], B[1], v(125, -53), v(205, 27), v(285, 107), B[5], B[6]]);
      expect(next.points).toHaveLength(95);
    });

    it("dragging_a_joint_tangent_turns_the_opposite_one_in_line", () => {
      const next = reshapeHandles(curveOf(B, { segments: 2 }))[4].apply(v(200, 120));
      const c = controlsOf(next);
      same([c[4]], [v(200, 120)]);
      same([c[2]], [v(200, 20 - Math.hypot(80, 80))]);
      same([c[3]], [B[3]]);
    });

    it("an_old_curve_gets_the_new_handles_without_jumping", () => {
      const old = curveOf(A);
      expect(old.points).toHaveLength(48);
      const hs = reshapeHandles(old);
      const next = hs[1].apply(hs[1].at);
      next.points.forEach((q, i) => {
        expect(q.x).toBeCloseTo(old.points[i].x, 5);
        expect(q.y).toBeCloseTo(old.points[i].y, 5);
      });
    });

    it("points_that_are_not_an_exact_cubic_still_give_handles", () => {
      const pts = Array.from({ length: 21 }, (_, i) => v(i * 5, Math.sin((i / 20) * Math.PI) * 30));
      const curve = curveOf([], {}, pts);
      expect(isCurveStroke(curve)).toBe(true);
      expect(isCurveStroke({ ...curve, content: undefined })).toBe(false);
      const hs = reshapeHandles(curve);
      expect(hs).toHaveLength(4);
      close(hs[0].at, pts[0]);
      close(hs[3].at, pts[20]);
    });

    it("a_moved_scaled_and_turned_two_segment_curve_keeps_a_smooth_joint", () => {
      const rad = 0.7;
      const mapped = sampleBezierPath(B).map((q) => {
        const x = q.x * 1.8;
        const y = q.y * 0.6;
        return v(x * Math.cos(rad) - y * Math.sin(rad) + 33, x * Math.sin(rad) + y * Math.cos(rad) - 12);
      });
      const hs = reshapeHandles(curveOf([], { segments: 2 }, mapped));
      expect(hs).toHaveLength(7);
      const [a, j, b] = [hs[2].at, hs[3].at, hs[4].at];
      const cross = (a.x - j.x) * (b.y - j.y) - (a.y - j.y) * (b.x - j.x);
      expect(Math.abs(cross) / (Math.hypot(a.x - j.x, a.y - j.y) * Math.hypot(b.x - j.x, b.y - j.y))).toBeLessThan(1e-6);
    });
  });
});
