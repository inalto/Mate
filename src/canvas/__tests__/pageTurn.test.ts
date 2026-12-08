import { describe, expect, it } from "vitest";
import { axisOf, easeOut, followOffset, pageDelta, turnEnds, TURN_SLOP_PX } from "../pageTurn";

describe("followOffset", () => {
  it("follow_starts_after_the_slop_and_only_along_the_axis", () => {
    expect(followOffset({ x: -TURN_SLOP_PX, y: 0 }, "x")).toBe(0);
    expect(followOffset({ x: -100, y: 10 }, "x")).toBe(-100 + TURN_SLOP_PX);
    expect(followOffset({ x: 100, y: 10 }, "x")).toBe(100 - TURN_SLOP_PX);
    expect(followOffset({ x: -100, y: 60 }, "x")).toBe(0); // too much travel across
    expect(followOffset({ x: -100, y: 10 }, "y")).toBe(0); // sideways travel in scroll mode
    expect(followOffset({ x: 10, y: -100 }, "y")).toBe(-100 + TURN_SLOP_PX);
  });

  it("a_page_that_follows_keeps_following_when_the_finger_drifts_across", () => {
    expect(followOffset({ x: -100, y: 60 }, "x", true)).toBe(-100 + TURN_SLOP_PX);
    expect(followOffset({ x: -5, y: 60 }, "x", true)).toBe(0); // back inside the slop
  });
});

describe("turnEnds", () => {
  it("a_third_of_the_view_completes", () => {
    expect(turnEnds(-300, 900, null)).toBe("complete");
    expect(turnEnds(300, 900, null)).toBe("complete");
  });
  it("short_slow_drag_returns", () => {
    expect(turnEnds(-299, 900, null)).toBe("return");
    expect(turnEnds(0, 900, -1)).toBe("return");
  });
  it("a_flick_completes_a_short_drag", () => {
    expect(turnEnds(-90, 900, -1)).toBe("complete");
    expect(turnEnds(90, 900, 1)).toBe("complete");
  });
  it("a_flick_back_returns", () => {
    expect(turnEnds(-500, 900, 1)).toBe("return");
  });
});

describe("helpers", () => {
  it("axis_and_page_follow_the_setting_and_the_drag", () => {
    expect(axisOf("scroll")).toBe("y");
    expect(axisOf("swipe")).toBe("x");
    expect(axisOf("")).toBe("x");
    expect(pageDelta(-10)).toBe(1);
    expect(pageDelta(10)).toBe(-1);
    expect(easeOut(0)).toBe(0);
    expect(easeOut(1)).toBe(1);
    expect(easeOut(0.5)).toBeGreaterThan(0.5);
  });
});
