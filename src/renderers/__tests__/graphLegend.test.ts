import { beforeAll, describe, expect, it } from "vitest";
import { loadEngine } from "../../graph/engine";
import { renderToPdf, type PdfDeps, type PdfExportOptions } from "../../export/renderToPdf";
import { defaultGraphData, graphElement, GRAPH_PALETTE, type GraphData } from "../../graph/data";
import type { Element, Page } from "../../model/types";
import { buildPlotScene } from "../../graph/plot";
import "../builtins";
import { plotSceneSvg } from "../graph";

const data = (extra: Partial<GraphData> = {}): GraphData => ({
  ...defaultGraphData(),
  expressions: [{ id: "a", latex: "x^2", color: GRAPH_PALETTE[0], visible: true }],
  ...extra,
});

beforeAll(async () => {
  await loadEngine();
});

describe("graph pdf: legend text", () => {
  it("is_written_in_latin1_safe_ascii", async () => {
    const el = graphElement("p", "g", "t", { x: 0, y: 0 }, "#000000");
    const withLegend = { ...el, content: { subtype: "graph", graphData: data({ showFormulas: true, expressions: [{ id: "a", latex: "2\\pi x+\\theta", color: GRAPH_PALETTE[0], visible: true }] }) } } as Element;
    const page = {
      id: "p",
      sectionId: "s",
      title: "T",
      isExpanded: false,
      isFavourite: false,
      depth: 0,
      mode: "canvas",
      backgroundConfig: { type: "blank", spacing: 40, dotRadius: 1.5 },
      thumbnailVersion: 0,
      orderIndex: 0,
      createdAt: "t",
      updatedAt: "t",
      version: 0,
    } as Page;
    const deps: PdfDeps = { readPdfBytes: async () => new Uint8Array(), rasterize: () => null, rasterPdfPages: async () => new Map() };
    const opts: PdfExportOptions = { theme: "light", background: "plain", pages: "all", searchable: false, compress: false };
    const text = new TextDecoder("latin1").decode(await renderToPdf([withLegend], page, opts, deps));
    expect(text).toContain("2pi x+theta");
  });
});

describe("graph svg: legend and font size", () => {
  it("draws_the_legend_in_the_curve_colour", () => {
    const svg = plotSceneSvg(buildPlotScene(data({ showFormulas: true }), { w: 400, h: 400 }, "light"));
    expect(svg).toContain(">f(x) = x^2</text>");
    expect(svg).toContain(`fill="${GRAPH_PALETTE[0]}" font-family`);
  });

  it("has_no_legend_by_default_or_in_a_tiny_box", () => {
    expect(plotSceneSvg(buildPlotScene(data(), { w: 400, h: 400 }, "light"))).not.toContain("f(x)");
    expect(plotSceneSvg(buildPlotScene(data({ showFormulas: true }), { w: 100, h: 70 }, "light"))).not.toContain("f(x)");
  });

  it("uses_the_scene_font_size", () => {
    expect(plotSceneSvg(buildPlotScene(data(), { w: 400, h: 400 }, "light"))).toContain('font-size="11"');
    const small = plotSceneSvg(buildPlotScene(data(), { w: 100, h: 100 }, "light"));
    expect(small).toContain('font-size="8"');
    expect(small).not.toContain('font-size="11"');
  });
});
