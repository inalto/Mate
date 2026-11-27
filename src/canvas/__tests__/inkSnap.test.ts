import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../../model/constants";
import type { Point } from "../../model/types";
import { sampleBezierPath } from "../../shapes/bezierPath";
import type { RecognizedShape } from "../../shapes/recognize";
import { adjustSnapped, createInkSnap, dwellSlopFor, inkSnapAllowed, snapShapeElement } from "../inkSnap";

const rectPath = (): Point[] => {
  const corners: Array<[number, number]> = [[60, 0], [120, 0], [120, 80], [0, 80], [0, 0], [56, 0]];
  const out: Point[] = [];
  for (let i = 0; i + 1 < corners.length; i++) {
    const [ax, ay] = corners[i];
    const [bx, by] = corners[i + 1];
    const n = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / 4));
    for (let k = 0; k < n; k++) out.push({ x: ax + ((bx - ax) * k) / n, y: ay + ((by - ay) * k) / n, pressure: 0.5, timestamp: 0 });
  }
  return out;
};

function setup(over: { snapsOnRelease?: boolean; zoom?: number; slopPx?: number } = {}) {
  const drawn: Point[] = [];
  const onSnap = vi.fn();
  const snap = createInkSnap({
    dwellMs: 750,
    snapsOnRelease: over.snapsOnRelease ?? false,
    zoom: over.zoom ?? 1,
    slopPx: over.slopPx,
    points: () => drawn,
    onSnap,
  });
  const draw = (pts: Point[]) => {
    for (const p of pts) {
      drawn.push(p);
      if (drawn.length === 1) snap.down(p);
      else snap.move(p);
      vi.advanceTimersByTime(8);
    }
  };
  return { snap, onSnap, draw, drawn };
}

describe("ink snap state machine", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("holding_still_snaps_after_the_dwell", () => {
    const { snap, onSnap, draw } = setup();
    draw(rectPath());
    expect(onSnap).not.toHaveBeenCalled();
    vi.advanceTimersByTime(740);
    expect(onSnap).not.toHaveBeenCalled();
    vi.advanceTimersByTime(20);
    expect(onSnap).toHaveBeenCalledTimes(1);
    expect(onSnap.mock.calls[0][0].type).toBe("rectangle");
    expect(snap.snapped()?.type).toBe("rectangle");
    expect(snap.up()?.type).toBe("rectangle");
  });

  it("movement_over_2px_resets_the_dwell", () => {
    const { onSnap, draw, drawn } = setup({ zoom: 2 });
    draw(rectPath());
    vi.advanceTimersByTime(500);
    const last = drawn[drawn.length - 1];
    // 0.8 world units = 1.6 screen px at zoom 2: jitter, the dwell keeps running.
    draw([{ ...last, x: last.x + 0.8 }]);
    vi.advanceTimersByTime(240);
    expect(onSnap).toHaveBeenCalledTimes(1);

    const second = setup({ zoom: 2 });
    second.draw(rectPath());
    vi.advanceTimersByTime(500);
    const l2 = second.drawn[second.drawn.length - 1];
    // 1.5 world units = 3 screen px: the dwell restarts.
    second.draw([{ ...l2, x: l2.x + 1.5 }]);
    vi.advanceTimersByTime(500);
    expect(second.onSnap).not.toHaveBeenCalled();
    vi.advanceTimersByTime(260);
    expect(second.onSnap).toHaveBeenCalledTimes(1);
  });

  it("dwell_slop_per_pointer_type", () => {
    expect([dwellSlopFor("touch"), dwellSlopFor("pen"), dwellSlopFor("mouse")]).toEqual([8, 2, 2]);
  });

  it("touch_slop_keeps_a_6px_wobble_armed", () => {
    const wobble = (slopPx: number) => {
      const t = setup({ slopPx });
      // A slightly wavy finger line, 300 px long.
      t.draw(Array.from({ length: 76 }, (_, i) => ({ x: i * 4, y: Math.sin(i / 6) * 2, pressure: 0.5, timestamp: 0 })));
      vi.advanceTimersByTime(500);
      const last = t.drawn[t.drawn.length - 1];
      // A fingertip held still wobbles about 6 screen px.
      t.draw([{ ...last, y: last.y + 6 }]);
      vi.advanceTimersByTime(260);
      return t.onSnap;
    };
    const finger = wobble(8);
    expect(finger).toHaveBeenCalledTimes(1);
    expect(finger.mock.calls[0][0].type).toBe("line");
    // With the pen's 2 px slop the same wobble restarts the dwell.
    const pen = wobble(2);
    expect(pen).not.toHaveBeenCalled();
    vi.advanceTimersByTime(500);
    expect(pen).toHaveBeenCalledTimes(1);
  });

  it("release_without_hold_snaps_only_with_snap_on_release", () => {
    const hold = setup();
    hold.draw(rectPath());
    expect(hold.snap.up()).toBeNull();
    vi.advanceTimersByTime(2000);
    expect(hold.onSnap).not.toHaveBeenCalled(); // timer cleared on release

    const release = setup({ snapsOnRelease: true });
    release.draw(rectPath());
    expect(release.snap.up()?.type).toBe("rectangle");
  });

  it("unrecognised_hold_does_not_snap", () => {
    const { snap, onSnap, draw } = setup();
    const scrawl: Point[] = [];
    for (let i = 0; i < 40; i++) scrawl.push({ x: i * 5, y: (i * 37) % 23, pressure: 0.5, timestamp: 0 });
    draw(scrawl);
    vi.advanceTimersByTime(1000);
    expect(onSnap).not.toHaveBeenCalled();
    expect(snap.up()).toBeNull();
  });

  it("highlighter_never_snaps_and_setting_gates", () => {
    expect(inkSnapAllowed("pen", DEFAULT_SETTINGS)).toBe(true);
    expect(inkSnapAllowed("fountain-pen", DEFAULT_SETTINGS)).toBe(true);
    expect(inkSnapAllowed("highlighter", DEFAULT_SETTINGS)).toBe(false);
    expect(inkSnapAllowed("pen", { ...DEFAULT_SETTINGS, inkToShape: false })).toBe(false);
  });

  it("a cover never snaps, even with ink-to-shape on", () => {
    expect(inkSnapAllowed("cover", { ...DEFAULT_SETTINGS, inkToShape: true })).toBe(false);
  });

  it("snapped_shape_takes_the_stroke_colour_and_width_with_no_fill", () => {
    const el = snapShapeElement(
      { type: "rectangle", score: 0.9, rect: { x: 0, y: 0, width: 120, height: 80 }, rotation: 0.1 },
      { color: "#1565C0", width: 4.11 },
      "pg",
      "s1",
      "now",
    );
    expect(el).toMatchObject({ id: "s1", type: "shape", shapeType: "rectangle", color: "#1565C0", width: 4.11, fillColor: "transparent", boxWidth: 120, boxHeight: 80 });
    expect(el.content).toMatchObject({ rotation: 0.1 });
  });

  it("a_two_segment_curve_keeps_its_segments_when_resized_and_committed", () => {
    const controls = [{ x: 0, y: 0 }, { x: 40, y: 90 }, { x: 120, y: -60 }, { x: 200, y: 20 }, { x: 280, y: 100 }, { x: 300, y: 220 }, { x: 420, y: 180 }];
    const curve = sampleBezierPath(controls);
    const end = curve[curve.length - 1];
    const snapped: RecognizedShape = { type: "line", score: 0.9, rect: { x: 0, y: 0, width: end.x, height: end.y }, rotation: 0, curve, segments: 2 };
    const resized = adjustSnapped(snapped, end, { x: end.x + 60, y: end.y + 40 }, 1);
    expect(resized).not.toBe(snapped);
    expect(resized.segments).toBe(2);
    const el = snapShapeElement(resized, { color: "#1565C0", width: 2 }, "pg", "c1", "now");
    expect(el.type).toBe("stroke");
    expect(el.content).toEqual({ curve: true, segments: 2 });
    expect(el.points).toHaveLength(95);
    // A one-segment curve stays without the field.
    const one = snapShapeElement({ ...snapped, curve: sampleBezierPath(controls.slice(0, 4)), segments: undefined }, { color: "#1565C0", width: 2 }, "pg", "c2", "now");
    expect(one.content).toEqual({ curve: true });
  });
});

describe("highlighter shapes", () => {
  it("a snapped highlighter square is drawn along the square: every corner is reached", async () => {
    const { getStrokePoints } = await import("perfect-freehand");
    const { penParams } = await import("../../ink/strokePoints");
    const width = 20;
    const el = snapShapeElement(
      { type: "rectangle", score: 0.9, rect: { x: 0, y: 0, width: 200, height: 200 }, rotation: 0 },
      { color: "#FDE047", width, type: "highlighter" },
      "pg",
      "s1",
      "now",
    );
    expect(el.type).toBe("stroke");
    expect(el.penStyle).toBe("highlighter");
    // The centreline the renderer actually draws (perfect-freehand streamlines the stored points).
    const drawn = getStrokePoints(el.points.map((p) => [p.x, p.y, p.pressure]), { ...penParams("highlighter", width, false), last: true }).map((s) => s.point);
    for (const [cx, cy] of [[0, 0], [200, 0], [200, 200], [0, 200]]) {
      const nearest = Math.min(...drawn.map(([x, y]) => Math.hypot(x - cx, y - cy)));
      expect(nearest, `corner ${cx},${cy}`).toBeLessThan(width / 4);
    }
    // And it stays on the square's sides.
    for (const [x, y] of drawn) {
      const off = Math.min(Math.abs(x), Math.abs(x - 200), Math.abs(y), Math.abs(y - 200));
      expect(off).toBeLessThan(width / 4);
    }
  });

  it("a snapped cover square stays a cover stroke and is drawn along the square: every corner is reached", async () => {
    const { getStrokePoints } = await import("perfect-freehand");
    const { penParams } = await import("../../ink/strokePoints");
    const width = 20;
    const el = snapShapeElement(
      { type: "rectangle", score: 0.9, rect: { x: 0, y: 0, width: 200, height: 200 }, rotation: 0 },
      { color: "#FDE047", width, type: "cover" },
      "pg",
      "s1",
      "now",
    );
    expect(el.type).toBe("stroke");
    expect(el.penStyle).toBe("cover");
    expect(el.isHighlighter).toBe(false);
    const drawn = getStrokePoints(el.points.map((p) => [p.x, p.y, p.pressure]), { ...penParams("cover", width, false), last: true }).map((s) => s.point);
    for (const [cx, cy] of [[0, 0], [200, 0], [200, 200], [0, 200]]) {
      const nearest = Math.min(...drawn.map(([x, y]) => Math.hypot(x - cx, y - cy)));
      expect(nearest, `corner ${cx},${cy}`).toBeLessThan(width / 4);
    }
  });
});
