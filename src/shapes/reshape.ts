// Reshaping by handles (pure). A closed polygon has a handle on each corner (a moved corner makes
// the outline free-form: `content.vertices`); a circle or ellipse has four, on the ends of its two
// axes (a stretched circle becomes an ellipse); a curve snapped from ink (one or two cubic Bézier
// segments, see bezierPath) has an anchor on each end and on the joint, and a tangent handle for each
// inner control point. Each handle knows where it is and what the element becomes when it is dragged
// to a point. Lines and arrows keep their own end handles (toolInteractions).
import type { Vec2 } from "../canvas/camera";
import { contentOf, type ShapeContent } from "../model/content";
import { isCover } from "../covers/cover";
import type { Element } from "../model/types";
import { controlsOfPoints, pointsPerSegment, sampleBezierPath, type CurveSegments } from "./bezierPath";
import { isPolygonType, shapeElementOutline, shapeRectOf, type ShapeRect } from "./geometry";

export interface ReshapeHandle {
  /** Where the handle is (world). */
  at: Vec2;
  /** A tangent handle: the anchor it hangs from (a thin line is drawn between them). */
  stem?: Vec2;
  /** The element with this handle dragged to world point `p`. */
  apply(p: Vec2): Element;
}

const rotated = (p: Vec2, c: Vec2, rad: number): Vec2 => {
  if (!rad) return { x: p.x, y: p.y };
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const x = p.x - c.x;
  const y = p.y - c.y;
  return { x: c.x + x * cos - y * sin, y: c.y + x * sin + y * cos };
};

const boxOf = (el: Element): ShapeRect => {
  const r = shapeRectOf(el);
  return { x: Math.min(r.x, r.x + r.width), y: Math.min(r.y, r.y + r.height), width: Math.abs(r.width), height: Math.abs(r.height) };
};
const centreOf = (r: ShapeRect): Vec2 => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
const rotationOf = (el: Element): number => contentOf<ShapeContent & { rotation: number }>(el).rotation ?? 0;

/** An ink stroke that ink-to-shape turned into a smooth curve (it keeps its anchor and tangent handles). */
export const isCurveStroke = (el: Element | undefined): boolean =>
  !!el && el.type === "stroke" && contentOf<{ curve: boolean }>(el).curve === true && el.points.length >= 3;

/**
 * `el` with its unrotated box replaced by `box` (the box of the reshaped outline in the frame that
 * turns about the old centre `c0`): the box is shifted so that, turned about its own new centre,
 * every point stays where the drag put it.
 */
function reboxed(el: Element, box: ShapeRect, c0: Vec2, rad: number, extra: Partial<Element> = {}): Element {
  const c1 = centreOf(box);
  const d = { x: c0.x - c1.x, y: c0.y - c1.y };
  const rd = rotated(d, { x: 0, y: 0 }, rad);
  const x = box.x + d.x - rd.x;
  const y = box.y + d.y - rd.y;
  const a = el.points[0] ?? { x: 0, y: 0, pressure: 0.5, timestamp: 0 };
  const b = el.points[1] ?? { ...a, timestamp: 1 };
  return {
    ...el,
    ...extra,
    points: [
      { ...a, x, y },
      { ...b, x: x + box.width, y: y + box.height },
    ],
    boxWidth: box.width,
    boxHeight: box.height,
  };
}

function polygonHandles(el: Element): ReshapeHandle[] {
  const rad = rotationOf(el);
  const c0 = centreOf(boxOf(el));
  const [main] = shapeElementOutline(el, false);
  if (!main || main.length < 4) return [];
  const local = main.slice(0, -1); // the closing point repeats the first
  return local.map((u, k) => ({
    at: rotated(u, c0, rad),
    apply(p: Vec2): Element {
      const q = rotated(p, c0, -rad);
      const pts = local.map((v, i) => (i === k ? q : v));
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      for (const v of pts) {
        x0 = Math.min(x0, v.x);
        y0 = Math.min(y0, v.y);
        x1 = Math.max(x1, v.x);
        y1 = Math.max(y1, v.y);
      }
      const box = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
      const vertices = pts.map((v) => ({ x: (v.x - x0) / (box.width || 1), y: (v.y - y0) / (box.height || 1) }));
      return reboxed(el, box, c0, rad, { content: { ...contentOf<ShapeContent>(el), vertices } });
    },
  }));
}

function roundHandles(el: Element): ReshapeHandle[] {
  const rad = rotationOf(el);
  const r = boxOf(el);
  const c0 = centreOf(r);
  const right = r.x + r.width;
  const bottom = r.y + r.height;
  /** The box with one side moved to the pointer (the opposite side stays). */
  const sides: { at: Vec2; box(q: Vec2): ShapeRect }[] = [
    { at: { x: c0.x, y: r.y }, box: (q) => ({ x: r.x, y: Math.min(q.y, bottom), width: r.width, height: Math.abs(bottom - q.y) }) },
    { at: { x: right, y: c0.y }, box: (q) => ({ x: Math.min(q.x, r.x), y: r.y, width: Math.abs(q.x - r.x), height: r.height }) },
    { at: { x: c0.x, y: bottom }, box: (q) => ({ x: r.x, y: Math.min(q.y, r.y), width: r.width, height: Math.abs(q.y - r.y) }) },
    { at: { x: r.x, y: c0.y }, box: (q) => ({ x: Math.min(q.x, right), y: r.y, width: Math.abs(right - q.x), height: r.height }) },
  ];
  return sides.map((s) => ({
    at: rotated(s.at, c0, rad),
    apply(p: Vec2): Element {
      const box = s.box(rotated(p, c0, -rad));
      // A circle pulled out of round is an ellipse from then on.
      const round = Math.abs(box.width - box.height) < 1e-6;
      return reboxed(el, box, c0, rad, { shapeType: el.shapeType === "circle" && !round ? "ellipse" : el.shapeType });
    },
  }));
}

/** 2 for a stored two-segment curve (`content.segments` is 2 and the point count fits), else 1. */
export function curveSegmentsOf(el: Element): CurveSegments {
  return contentOf<{ segments?: number }>(el).segments === 2 && pointsPerSegment(el.points.length, 2) !== null ? 2 : 1;
}

const add = (a: Vec2, d: Vec2): Vec2 => ({ x: a.x + d.x, y: a.y + d.y });

/**
 * The handles of a curve, one per control point in order: anchors (the ends and the joint of two
 * segments) and, for each inner control point, a tangent handle with `stem` set to its anchor. The
 * control points are recovered from the stored points; a drag changes them and the curve is sampled
 * again with the same number of points.
 */
function curveHandles(el: Element): ReshapeHandle[] {
  const segments = curveSegmentsOf(el);
  const controls = controlsOfPoints(el.points, segments);
  const per = pointsPerSegment(el.points.length, segments);
  if (!controls || per === null) return [];
  const isAnchor = (k: number): boolean => k % 3 === 0;
  /** The anchor a tangent handle hangs from (the nearer one; at the joint, its own side). */
  const stemOf = (k: number): number => (k % 3 === 1 ? k - 1 : k + 1);
  const build = (next: readonly Vec2[]): Element => ({
    ...el,
    points: sampleBezierPath(next, per).map((q, i) => ({ x: q.x, y: q.y, pressure: 0.5, timestamp: i })),
  });
  return controls.map((c, k) => {
    if (isAnchor(k)) {
      return {
        at: { x: c.x, y: c.y },
        apply(p: Vec2): Element {
          const d = { x: p.x - c.x, y: p.y - c.y };
          // The anchor carries the tangent handles on either side of it.
          return build(controls.map((q, j) => (Math.abs(j - k) <= 1 ? add(q, d) : q)));
        },
      };
    }
    const stem = controls[stemOf(k)];
    return {
      at: { x: c.x, y: c.y },
      stem: { x: stem.x, y: stem.y },
      apply(p: Vec2): Element {
        const next = controls.map((q) => ({ x: q.x, y: q.y }));
        next[k] = { x: p.x, y: p.y };
        // At the joint the opposite handle turns to stay in line, keeping its length.
        if (segments === 2 && (k === 2 || k === 4)) {
          const o = k === 2 ? 4 : 2;
          const joint = controls[3];
          const len = Math.hypot(controls[o].x - joint.x, controls[o].y - joint.y);
          const dist = Math.hypot(joint.x - p.x, joint.y - p.y);
          if (dist > 1e-9) next[o] = { x: joint.x + ((joint.x - p.x) / dist) * len, y: joint.y + ((joint.y - p.y) / dist) * len };
        }
        return build(next);
      },
    };
  });
}

/** The reshape handles of `el` ([] when it has none: lines, arrows, plain ink, boxed elements, box covers). */
export function reshapeHandles(el: Element): ReshapeHandle[] {
  if (isCurveStroke(el)) return curveHandles(el);
  // A box cover moves and scales by its bounds only: a moved corner would make it free-form.
  if (el.type !== "shape" || el.points.length === 0 || isCover(el)) return [];
  const type = el.shapeType ?? "rectangle";
  if (type === "circle" || type === "ellipse") return roundHandles(el);
  return isPolygonType(type) ? polygonHandles(el) : [];
}
