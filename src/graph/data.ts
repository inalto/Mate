// Graph element data (pure): the stored `graphData` shape, its defaults, the expression colour
// palette, a never-throwing reader for stored content and the factory for a new graph element.
import type { Vec2 } from "../canvas/camera";
import { contentOf, type GraphContent } from "../model/content";
import type { Element, GraphPreset, Settings } from "../model/types";
import { safeColor } from "../text/sanitize";
import { applyPreset, defaultPresetFor } from "./presets";

export type GraphKind = "2d-function" | "2d-polar" | "2d-parametric";

export interface GraphExpression {
  id: string;
  /** The expression, or with `pieces` the first piece's (so an older app version still plots something). */
  latex: string;
  /** Light-theme colour (dark themes remap through mapInkColor). */
  color: string;
  visible: boolean;
  /** Short name shown in the editor (f, g, h…); absent: named after its position. */
  name?: string;
  /**
   * A piecewise function of x: the value at x is the first piece whose interval holds x. Absent (or
   * one piece without bounds): the expression is `latex` alone, as before pieces existed.
   */
  pieces?: GraphPiece[];
  /** Which results of the function study are drawn on the plot (functions of x only). */
  study?: GraphStudy;
}

/**
 * One piece of a piecewise function: `latex` on the interval from `min` to `max` (missing bound:
 * unbounded on that side). Ends default to closed at `min` and open at `max`, i.e. [min, max).
 */
export interface GraphPiece {
  latex: string;
  min?: number;
  max?: number;
  minClosed?: boolean;
  maxClosed?: boolean;
}

/** The study items drawn on the plot; `area` shades the region between the curve and the x axis. */
export interface GraphStudy {
  zeros?: boolean;
  intercept?: boolean;
  extrema?: boolean;
  inflections?: boolean;
  asymptotes?: boolean;
  derivative?: boolean;
  area?: { from: number; to: number };
}

export interface GraphDomain {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
}

export interface GraphData {
  kind: GraphKind;
  expressions: GraphExpression[];
  domain: GraphDomain;
  grid: boolean;
  /**
   * How the box relates to the view: "free" (default) keeps the box as it is, so the two axes may
   * use different scales; "equal" reshapes the box after the view, so one unit is as long on both.
   */
  aspect?: GraphAspect;
  /** Draw a legend with each visible function's formula (absent = off; older app versions ignore it). */
  showFormulas?: boolean;
}

export type GraphAspect = "free" | "equal";

/** Expression colours (light variants), assigned in order and cycled by the editor's colour dot. */
export const GRAPH_PALETTE: readonly string[] = [
  "#C62828",
  "#1565C0",
  "#2E7D32",
  "#EF6C00",
  "#6A1B9A",
  "#00838F",
  "#AD1457",
  "#4E342E",
  "#1B5E20",
  "#283593",
  "#F9A825",
  "#37474F",
];

/** A new graph is square, like its default view (−10..10 on both axes). */
export const DEFAULT_GRAPH_SIZE = { width: 400, height: 400 };
/** Narrowest / widest box the "equal" aspect makes (width : height). */
const MIN_BOX_RATIO = 0.25;
const MAX_BOX_RATIO = 4;
/** Widest box the "equal" aspect makes (page units; a sheet is 1080 wide). */
const MAX_FITTED_WIDTH = 960;

/**
 * The box of a graph with the "equal" aspect: the same area as `box`, shaped like the view (width :
 * height = x span : y span, within 1:4 .. 4:1), so one unit is as long on both axes.
 */
export function boxForDomain(box: { width: number; height: number }, d: GraphDomain): { width: number; height: number } {
  const spanX = d.xMax - d.xMin;
  const spanY = d.yMax - d.yMin;
  if (!(spanX > 0) || !(spanY > 0) || !(box.width > 0) || !(box.height > 0)) return box;
  const r = Math.min(MAX_BOX_RATIO, Math.max(MIN_BOX_RATIO, spanX / spanY));
  const area = box.width * box.height;
  let width = Math.sqrt(area * r);
  let height = Math.sqrt(area / r);
  if (width > MAX_FITTED_WIDTH) {
    height *= MAX_FITTED_WIDTH / width;
    width = MAX_FITTED_WIDTH;
  }
  return { width: Math.round(width), height: Math.round(height) };
}
export const DEFAULT_DOMAIN: GraphDomain = { xMin: -10, xMax: 10, yMin: -10, yMax: 10 };

const newId = (): string => crypto.randomUUID();

/** A new expression row coloured after the `index`-th palette entry. */
export const newExpression = (index: number, latex = ""): GraphExpression => ({
  id: newId(),
  latex,
  color: GRAPH_PALETTE[((index % GRAPH_PALETTE.length) + GRAPH_PALETTE.length) % GRAPH_PALETTE.length],
  visible: true,
});

/** The palette colour after `color` (the first one for colours outside the palette). */
export function nextPaletteColor(color: string): string {
  const i = GRAPH_PALETTE.findIndex((c) => c.toUpperCase() === color.toUpperCase());
  return GRAPH_PALETTE[(i + 1) % GRAPH_PALETTE.length];
}

export const defaultGraphData = (): GraphData => ({
  kind: "2d-function",
  expressions: [newExpression(0)],
  domain: { ...DEFAULT_DOMAIN },
  grid: true,
});

const KINDS: readonly GraphKind[] = ["2d-function", "2d-polar", "2d-parametric"];
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const obj = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** A domain with finite, strictly increasing bounds (the default otherwise). */
export function validDomain(d: unknown): GraphDomain {
  const o = obj(d);
  if (o && num(o.xMin) && num(o.xMax) && num(o.yMin) && num(o.yMax) && o.xMin < o.xMax && o.yMin < o.yMax) {
    return { xMin: o.xMin, xMax: o.xMax, yMin: o.yMin, yMax: o.yMax };
  }
  return { ...DEFAULT_DOMAIN };
}

const MIN_SPAN = 1e-9;
const MAX_SPAN = 1e9;

/** `d` zoomed by `factor` (< 1 zooms in) about the domain point (ax, ay); unchanged when that would degenerate. */
export function zoomDomain(d: GraphDomain, factor: number, ax: number, ay: number): GraphDomain {
  const next = {
    xMin: ax - (ax - d.xMin) * factor,
    xMax: ax + (d.xMax - ax) * factor,
    yMin: ay - (ay - d.yMin) * factor,
    yMax: ay + (d.yMax - ay) * factor,
  };
  const ok = (lo: number, hi: number) => Number.isFinite(lo) && Number.isFinite(hi) && hi - lo > MIN_SPAN && hi - lo < MAX_SPAN;
  return ok(next.xMin, next.xMax) && ok(next.yMin, next.yMax) ? next : d;
}

const MAX_NAME = 16;
const MAX_PIECES = 32;

/** The well-formed pieces of stored `v` (bad ones dropped), or undefined when none is left. */
export function validPieces(v: unknown): GraphPiece[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: GraphPiece[] = [];
  for (const raw of v.slice(0, MAX_PIECES)) {
    const o = obj(raw);
    if (!o || typeof o.latex !== "string") continue;
    const min = num(o.min) ? o.min : undefined;
    const max = num(o.max) ? o.max : undefined;
    if (min !== undefined && max !== undefined && min > max) continue;
    out.push({
      latex: o.latex,
      ...(min !== undefined ? { min } : {}),
      ...(max !== undefined ? { max } : {}),
      ...(typeof o.minClosed === "boolean" ? { minClosed: o.minClosed } : {}),
      ...(typeof o.maxClosed === "boolean" ? { maxClosed: o.maxClosed } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

const STUDY_FLAGS = ["zeros", "intercept", "extrema", "inflections", "asymptotes", "derivative"] as const;

/** The study flags of stored `v` (only `true` flags and a finite area kept), or undefined when empty. */
export function validStudy(v: unknown): GraphStudy | undefined {
  const o = obj(v);
  if (!o) return undefined;
  const out: GraphStudy = {};
  for (const k of STUDY_FLAGS) if (o[k] === true) out[k] = true;
  const area = obj(o.area);
  if (area && num(area.from) && num(area.to)) out.area = { from: Math.min(area.from, area.to), to: Math.max(area.from, area.to) };
  return Object.keys(out).length > 0 ? out : undefined;
}

/** `graphData` of a stored graph element, normalised (missing or malformed fields get defaults). Never throws. */
export function graphDataOf(el: Pick<Element, "content">): GraphData {
  const g = obj(contentOf<GraphContent>(el).graphData);
  if (!g) return defaultGraphData();
  const exprs = Array.isArray(g.expressions) ? g.expressions : [];
  return {
    kind: KINDS.includes(g.kind as GraphKind) ? (g.kind as GraphKind) : "2d-function",
    expressions: exprs.flatMap((e, i): GraphExpression[] => {
      const o = obj(e);
      if (!o) return [];
      const pieces = validPieces(o.pieces);
      const study = validStudy(o.study);
      const name = typeof o.name === "string" ? o.name.trim().slice(0, MAX_NAME) : "";
      return [
        {
          id: typeof o.id === "string" && o.id ? o.id : `expr-${i}`,
          latex: pieces ? pieces[0].latex : typeof o.latex === "string" ? o.latex : "",
          color: safeColor(o.color, GRAPH_PALETTE[i % GRAPH_PALETTE.length]), // reaches SVG and canvas styles
          visible: o.visible !== false,
          ...(name ? { name } : {}),
          ...(pieces ? { pieces } : {}),
          ...(study ? { study } : {}),
        },
      ];
    }),
    domain: validDomain(g.domain),
    grid: g.grid !== false,
    ...(g.aspect === "equal" ? { aspect: "equal" as const } : {}),
    ...(g.showFormulas === true ? { showFormulas: true } : {}),
  };
}

/** The default preset of `kind` in the settings, or null. */
export function presetFor(kind: GraphKind, settings: Pick<Settings, "graphPresets">): GraphPreset | null {
  return defaultPresetFor(kind, settings.graphPresets ?? []);
}

/** A new graph with its top-left at `at`: the default data, shaped by `preset` when given. */
export const graphElement = (pageId: string, id: string, now: string, at: Vec2, color: string, preset?: GraphPreset | null): Element => ({
  id,
  pageId,
  type: "graph",
  points: [{ x: at.x, y: at.y, pressure: 0.5, timestamp: 0 }],
  color,
  width: 1,
  isHighlighter: false,
  boxWidth: DEFAULT_GRAPH_SIZE.width,
  boxHeight: DEFAULT_GRAPH_SIZE.height,
  content: { subtype: "graph", graphData: preset ? applyPreset({ ...defaultGraphData(), kind: preset.kind }, preset) : defaultGraphData() } satisfies GraphContent,
  createdAt: now,
  updatedAt: now,
  version: 0,
});

/** Guess the graph kind for a typed equation: polar (`r = ...`), parametric (pair / only `t`), else function. */
export function inferGraphKind(latex: string): GraphKind {
  const src = latex.trim();
  const vars = src.replace(/\\[a-zA-Z]+/g, " "); // drop commands such as \theta, \sin
  if (/^r\s*=/.test(src)) return "2d-polar";
  if (/\\theta/.test(src) && !/[xy]/.test(vars)) return "2d-polar";
  if (/x\s*=.*,\s*y\s*=/.test(src)) return "2d-parametric";
  if (/t/.test(vars) && !/[xy]/.test(vars)) return "2d-parametric";
  if (/^\([^,()]+,[^()]+\)$/.test(src)) return "2d-parametric";
  return "2d-function";
}
