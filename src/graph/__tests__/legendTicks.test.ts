import { beforeAll, describe, expect, it } from "vitest";
import { loadEngine } from "../engine";
import { defaultGraphData, graphDataOf, GRAPH_PALETTE, type GraphData } from "../data";
import { asciiText, clipCells, legendOf, legendText, plainFormula } from "../legend";
import { buildPlotScene, maxTicksFor, niceStep, tickFontSize } from "../plot";

const data = (latex: string[], extra: Partial<GraphData> = {}): GraphData => ({
  ...defaultGraphData(),
  expressions: latex.map((l, i) => ({ id: `e${i}`, latex: l, color: GRAPH_PALETTE[i], visible: true })),
  ...extra,
});

beforeAll(async () => {
  await loadEngine();
});

const ticksOf =(w: number, h: number, axis: "x" | "y") => buildPlotScene(data(["x"]), { w, h }, "light").ticks.filter((t) => t.axis === axis).length;

describe("tick density follows the box size", () => {
  it("niceStep_takes_a_max_ticks_argument", () => {
    expect(niceStep(20)).toBe(2); // default 11 ticks, as before
    expect(niceStep(20, 11)).toBe(2);
    expect(niceStep(20, 5)).toBe(5);
    expect(niceStep(20, 2)).toBe(20);
    expect(niceStep(20, 0)).toBe(20); // never fewer than 2
    expect(niceStep(20, 99)).toBe(2); // never more than 11
  });

  it("maxTicksFor_is_between_2_and_11", () => {
    expect(maxTicksFor(10, 26)).toBe(2);
    expect(maxTicksFor(260, 26)).toBe(11);
    expect(maxTicksFor(130, 26)).toBe(6);
    expect(maxTicksFor(4000, 20)).toBe(11);
  });

  it("ordinary_sizes_keep_the_old_11_ticks_and_11px_font", () => {
    for (const [w, h] of [
      [300, 300],
      [399, 300],
      [400, 200],
      [260, 200],
      [400, 400],
      [480, 360],
    ]) {
      const s = buildPlotScene(data(["x"]), { w, h }, "light");
      expect(s.ticks.filter((t) => t.axis === "x").length, `${w}x${h} x`).toBe(11);
      expect(s.ticks.filter((t) => t.axis === "y").length, `${w}x${h} y`).toBe(11);
      expect(s.fontSize, `${w}x${h} font`).toBe(11);
    }
  });

  it("small_boxes_thin_both_axes_equally", () => {
    const s = buildPlotScene(data(["x"]), { w: 180, h: 180 }, "light");
    const xs = s.ticks.filter((t) => t.axis === "x").map((t) => t.value);
    const ys = s.ticks.filter((t) => t.axis === "y").map((t) => t.value);
    expect(xs.length).toBeLessThan(11);
    expect(xs).toEqual(ys);
    expect(ticksOf(80, 80, "x")).toBeGreaterThanOrEqual(2);
    expect(ticksOf(80, 80, "x")).toBeLessThanOrEqual(ticksOf(180, 180, "x"));
  });

  it("axes_with_the_same_scale_share_the_larger_step", () => {
    // 200x200 over 100 units: x alone would allow 8 ticks (step 20), y 11 ticks (step 10).
    const d = data(["x"], { domain: { xMin: -50, xMax: 50, yMin: -50, yMax: 50 } });
    const s = buildPlotScene(d, { w: 200, h: 200 }, "light");
    const step = (axis: "x" | "y") => s.ticks.filter((t) => t.axis === axis).map((t) => t.value);
    expect(step("x")).toEqual(step("y"));
    expect(step("x")[1] - step("x")[0]).toBe(20);
    // A different scale on each axis keeps independent steps.
    const f = buildPlotScene(data(["x"], { domain: { xMin: -50, xMax: 50, yMin: -5, yMax: 5 } }), { w: 200, h: 200 }, "light");
    expect(f.ticks.filter((t) => t.axis === "y").length).toBeGreaterThan(f.ticks.filter((t) => t.axis === "x").length);
  });
});

describe("tick font size", () => {
  it("is_11_from_200_and_8_at_100_or_less", () => {
    expect(tickFontSize(200, 200)).toBe(11);
    expect(tickFontSize(900, 500)).toBe(11);
    expect(tickFontSize(100, 400)).toBe(8);
    expect(tickFontSize(50, 50)).toBe(8);
    expect(tickFontSize(150, 600)).toBeCloseTo(9.5);
  });

  it("120x90_uses_the_minimum_font", () => {
    expect(buildPlotScene(data(["x"]), { w: 120, h: 90 }, "light").fontSize).toBe(8);
  });

  it("travels_in_the_scene_and_scales_label_offsets", () => {
    const big = buildPlotScene(data(["x"]), { w: 400, h: 400 }, "light");
    const small = buildPlotScene(data(["x"]), { w: 100, h: 100 }, "light");
    expect(big.fontSize).toBe(11);
    expect(small.fontSize).toBe(8);
    const xLabel = (s: typeof big) => s.labels.find((l) => l.baseline === "top" && l.text !== "0")!;
    expect(xLabel(big).y - big.h / 2).toBeCloseTo(4);
    expect(xLabel(small).y - small.h / 2).toBeCloseTo(4 * (8 / 11));
  });
});

describe("formula legend", () => {
  it("is_off_by_default_and_stored_only_when_on", () => {
    expect(buildPlotScene(data(["x^2"]), { w: 400, h: 400 }, "light").legend).toBeNull();
    expect(graphDataOf({ content: { subtype: "graph", graphData: { ...data(["x"]) } } } as never).showFormulas).toBeUndefined();
    expect(graphDataOf({ content: { subtype: "graph", graphData: { ...data(["x"]), showFormulas: true } } } as never).showFormulas).toBe(true);
  });

  it("has_one_coloured_line_per_visible_expression", () => {
    const d = data(["x^2", "\\frac{1}{x}", "\\sin(x)"], { showFormulas: true });
    d.expressions[1].visible = false;
    const lg = buildPlotScene(d, { w: 400, h: 400 }, "light").legend!;
    expect(lg.lines.map((l) => l.text)).toEqual(["f(x) = x^2", "h(x) = sin(x)"]); // names follow the position
    expect(lg.lines[0].color).toBe(GRAPH_PALETTE[0]);
    expect(lg.lines[1].color).toBe(GRAPH_PALETTE[2]);
    expect(lg.x + lg.w).toBeLessThan(400);
  });

  it("handles_each_kind", () => {
    expect(legendText({ id: "a", latex: "y=x^2", color: "#000", visible: true }, 0)).toBe("y=x^2");
    expect(legendText({ id: "a", latex: "1+\\cos(\\theta)", color: "#000", visible: true }, 0)).toBe("r = 1+cos(θ)");
    expect(legendText({ id: "a", latex: "(\\cos t, \\sin t)", color: "#000", visible: true }, 0)).toBe("(cos t, sin t)");
    expect(legendText({ id: "a", latex: "x^2", color: "#000", visible: true, name: "k" }, 3)).toBe("k(x) = x^2");
    expect(legendText({ id: "a", latex: "  ", color: "#000", visible: true }, 0)).toBeNull();
    const pw = { id: "a", latex: "x^2", color: "#000", visible: true, pieces: [{ latex: "x^2", max: 1 }, { latex: "3-x", min: 1 }] };
    expect(legendText(pw, 0)).toBe("f(x) = x^2 …");
  });

  it("turns_latex_into_plain_text", () => {
    expect(plainFormula("\\frac{x+1}{2}")).toBe("(x+1)/2");
    expect(plainFormula("\\sqrt{x}")).toBe("sqrt(x)");
    expect(plainFormula("e^{2x}")).toBe("e^(2x)");
    expect(plainFormula("x^{2}")).toBe("x^2");
    expect(plainFormula("2\\pi x")).toBe("2π x");
    expect(plainFormula("\\left|x\\right|")).toBe("|x|");
  });

  it("reads_brace_less_arguments_as_one_token", () => {
    expect(plainFormula("\\frac12")).toBe("1/2");
    expect(plainFormula("\\frac12+x")).toBe("1/2+x");
    expect(plainFormula("\\frac x2")).toBe("x/2");
    expect(plainFormula("\\frac\\pi2")).toBe("π/2");
    expect(plainFormula("\\sqrt x+1")).toBe("sqrt(x)+1");
    expect(plainFormula("\\operatorname s")).toBe("s");
  });

  it("handles_roots_and_text_commands", () => {
    expect(plainFormula("\\sqrt[3]{x}")).toBe("root3(x)");
    expect(plainFormula("\\mathrm{e}^{x}")).toBe("e^x");
    expect(plainFormula("\\text{abs}(x)")).toBe("abs(x)");
    expect(plainFormula("\\operatorname{sign}(x)")).toBe("sign(x)");
  });

  it("has_an_ascii_form_for_the_pdf", () => {
    expect(asciiText("r = 1+cos(θ) ≤ π ≥ ∞ …")).toBe("r = 1+cos(theta) <= pi >= inf ...");
    expect(asciiText("f₂(x) = x")).toBe("f2(x) = x");
    expect(/^[\x20-\x7e]*$/.test(asciiText("日本 π 😀"))).toBe(true);
    const d = data(["2\\pi x+\\theta"], { showFormulas: true });
    const lg = legendOf(d, 400, 400, 11, "light")!;
    expect(lg.lines[0].text).toContain("π");
    expect(lg.lines[0].ascii).toBe("f(x) = 2pi x+theta");
    expect(lg.asciiW).toBeGreaterThan(lg.w);
  });

  it("clips_by_code_point_and_counts_wide_characters_double", () => {
    expect(clipCells("ab😀😀😀", 4)).toBe("ab…");
    expect(Array.from(clipCells("😀".repeat(10), 5)).every((c) => c === "😀" || c === "…")).toBe(true);
    expect(clipCells("日本語日本語", 7)).toBe("日本語…");
    expect(clipCells("short", 10)).toBe("short");
    const d = data(["日本語日本語"], { showFormulas: true });
    d.expressions[0].latex = "y=日本語日本語";
    const lg = legendOf(d, 400, 400, 10, "light")!;
    // 12 cells of text (6 wide chars) + "y=" : the rectangle spans every cell.
    expect(lg.w).toBeGreaterThanOrEqual(14 * 10 * 0.6 + 8 - 1e-9);
  });

  it("is_not_drawn_while_the_engine_is_loading", () => {
    const d = data(["x^2"], { showFormulas: true });
    const pending = buildPlotScene(d, { w: 400, h: 400 }, "light", { parse: () => ({ pending: true }) });
    expect(pending.pending).toBe(true);
    expect(pending.legend).toBeNull();
  });

  it("clips_long_lines_with_an_ellipsis", () => {
    const d = data(["1+2+3+4+5+6+7+8+9+10+11+12+13+14+15+16+17+18+19+20"], { showFormulas: true });
    const lg = legendOf(d, 160, 160, 8, "light")!;
    expect(lg.lines[0].text.endsWith("…")).toBe(true);
    expect(lg.w).toBeLessThanOrEqual(160);
  });

  it("is_dropped_in_a_tiny_box_or_with_nothing_to_show", () => {
    const d = data(["x^2"], { showFormulas: true });
    expect(legendOf(d, 400, 400, 11, "light")).not.toBeNull();
    expect(legendOf(d, 119, 400, 11, "light")).toBeNull();
    expect(legendOf(d, 400, 79, 11, "light")).toBeNull();
    d.expressions[0].visible = false;
    expect(legendOf(d, 400, 400, 11, "light")).toBeNull();
  });
});
