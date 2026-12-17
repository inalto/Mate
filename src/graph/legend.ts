// Formula legend of a plot (pure): one line per visible expression, "f(x) = x^2", in the curve's
// colour. `plainFormula` turns a stored expression (calculator text or LaTeX) into readable plain
// text; `legendOf` lays the lines out in the top-left corner of a box, ellipsising long lines and
// dropping the legend when the box is too small to hold it. A piecewise function shows its first
// piece followed by "…" (the full pieces do not fit a legend line). Lines are clipped by code
// point, with wide characters (CJK…) counted as two cells. `asciiText` is the ASCII-only form of a
// line for outputs whose font has no Greek or math symbols (the PDF's standard fonts).
import { mapInkColor } from "../ink/theme";
import type { ThemeName } from "../ink/types";
import { inferGraphKind, type GraphData, type GraphExpression } from "./data";
import { functionName } from "./pieceEdit";

/** Smallest box (px) that still shows a legend. */
export const LEGEND_MIN_W = 120;
export const LEGEND_MIN_H = 80;
const MARGIN = 6;
const PAD = 4;
/** Advance width of one monospace cell, in em. */
const CHAR_EM = 0.6;
const LINE_EM = 1.35;

export interface LegendLine {
  text: string;
  /** `text` with ASCII only (pi, theta, <=, ...), clipped to the same width. */
  ascii: string;
  color: string;
  /** Box-local position of the line's left edge and vertical middle. */
  x: number;
  y: number;
}

export interface Legend {
  /** The backing rectangle (box-local). */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Width of the backing rectangle for the `ascii` lines. */
  asciiW: number;
  lines: LegendLine[];
}

const SYMBOLS: Record<string, string> = { "\\pi": "π", "\\theta": "θ", "\\infty": "∞", "\\cdot": "·", "\\times": "×", "\\le": "≤", "\\leq": "≤", "\\ge": "≥", "\\geq": "≥" };
/** Commands that print their argument as it is. */
const TEXT_COMMANDS = new Set(["\\operatorname", "\\mathrm", "\\text", "\\mathit", "\\mathbf", "\\textrm"]);

/** Content of the `{…}` group starting at `i` (which holds "{"), and the index after it. */
function group(s: string, i: number): [string, number] {
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    if (s[j] === "{") depth++;
    else if (s[j] === "}" && --depth === 0) return [s.slice(i + 1, j), j + 1];
  }
  return [s.slice(i + 1), s.length];
}

/** The LaTeX argument at `i` (after spaces): a braced group, else one \command or one character. */
function arg(s: string, i: number): [string, number] {
  while (s[i] === " ") i++;
  if (i >= s.length) return ["", s.length];
  if (s[i] === "{") return group(s, i);
  if (s[i] === "\\") {
    const m = /^\\([A-Za-z]+|.)/su.exec(s.slice(i));
    const len = m ? m[0].length : 1;
    return [s.slice(i, i + len), i + len];
  }
  const cp = String.fromCodePoint(s.codePointAt(i)!);
  return [cp, i + cp.length];
}

/** LaTeX (or calculator text, which passes through) as plain text: `\frac{1}{x}` → `1/x`. */
export function plainFormula(src: string): string {
  let out = "";
  let i = 0;
  const wrap = (t: string) => (/^[\p{L}\p{N}.]+$/u.test(t) ? t : `(${t})`);
  while (i < src.length) {
    const c = src[i];
    if (c === "\\") {
      const m = /^\\([A-Za-z]+|.)/su.exec(src.slice(i));
      const cmd = m ? m[0] : "\\";
      i += cmd.length;
      if (cmd === "\\frac" || cmd === "\\dfrac" || cmd === "\\tfrac") {
        const [a, ia] = arg(src, i);
        const [b, ib] = arg(src, ia);
        out += `${wrap(plainFormula(a))}/${wrap(plainFormula(b))}`;
        i = ib;
      } else if (cmd === "\\sqrt") {
        let n = "";
        let j = i;
        while (src[j] === " ") j++;
        if (src[j] === "[") {
          const close = src.indexOf("]", j);
          if (close > 0) {
            n = plainFormula(src.slice(j + 1, close));
            i = close + 1;
          }
        }
        const [a, ia] = arg(src, i);
        out += `${n ? `root${n}` : "sqrt"}(${plainFormula(a)})`;
        i = ia;
      } else if (cmd === "\\left" || cmd === "\\right") {
        if (src[i] === "|") {
          out += "|";
          i++;
        } else if (src[i] === ".") i++;
      } else if (TEXT_COMMANDS.has(cmd)) {
        const [a, ia] = arg(src, i);
        out += plainFormula(a);
        i = ia;
      } else if (SYMBOLS[cmd]) out += SYMBOLS[cmd];
      else if (cmd === "\\ " || cmd === "\\,") out += " ";
      else if (/^\\[A-Za-z]+$/.test(cmd)) out += cmd.slice(1) + (/[A-Za-z0-9]/.test(src[i] ?? "") ? " " : "");
      else out += cmd.slice(1);
    } else if (c === "^" || c === "_") {
      if (src[i + 1] === "{") {
        const [a, ia] = group(src, i + 1);
        const inner = plainFormula(a);
        out += c + (c === "^" && /^[\w.]$/.test(inner) ? inner : `(${inner})`);
        i = ia;
      } else {
        out += c;
        i++;
      }
    } else if (c === "{" || c === "}") i++;
    else {
      out += c;
      i++;
    }
  }
  return out.replace(/\s+/g, " ").trim();
}

const ASCII: Record<string, string> = { π: "pi", θ: "theta", "∞": "inf", "≤": "<=", "≥": ">=", "…": "...", "·": "*", "×": "x", "−": "-", "√": "sqrt" };

/** `text` with ASCII only: Greek and math symbols spelt out, subscript digits plain, others "?" . */
export function asciiText(text: string): string {
  return Array.from(text, (ch) => (ch <= "~" ? ch : (ASCII[ch] ?? (/[₀-₉]/.test(ch) ? String(ch.charCodeAt(0) - 0x2080) : "?")))).join("");
}

/** Width of a character in monospace cells: 1 for Latin/Greek/Cyrillic and common math, else 2. */
export function cells(cp: number): number {
  if (cp < 0x0530) return 1;
  if (cp >= 0x1e00 && cp <= 0x1fff) return 1; // Latin extended, Greek extended
  if (cp >= 0x2000 && cp <= 0x23ff) return 1; // punctuation, sub/superscripts, arrows, math operators
  if (cp >= 0x25a0 && cp <= 0x27ff) return 1;
  if (cp >= 0x2900 && cp <= 0x2bff) return 1;
  if (cp >= 0x1d400 && cp <= 0x1d7ff) return 1; // math alphanumerics
  return 2;
}

const widthOf = (chars: string[]): number => chars.reduce((a, ch) => a + cells(ch.codePointAt(0)!), 0);

/** `text` cut to `max` cells by code points, ending in "…" when it was cut. */
export function clipCells(text: string, max: number, ellipsis = "…"): string {
  const chars = Array.from(text);
  if (widthOf(chars) <= max) return text;
  const room = max - widthOf(Array.from(ellipsis));
  const out: string[] = [];
  let used = 0;
  for (const ch of chars) {
    const w = cells(ch.codePointAt(0)!);
    if (used + w > room) break;
    out.push(ch);
    used += w;
  }
  return out.join("") + ellipsis;
}

/** The legend text of expression `e` (the `index`-th one), or null when it has nothing to show. */
export function legendText(e: GraphExpression, index: number): string | null {
  const body = plainFormula(e.latex);
  if (body === "") return null;
  const more = e.pieces && e.pieces.length > 1 ? " …" : "";
  // Already an equation (y = …, r = …, x² + y² = 1, x = …, y = …): shown as typed.
  if (body.includes("=")) return body + more;
  switch (inferGraphKind(e.latex)) {
    case "2d-polar":
      return `r = ${body}${more}`;
    case "2d-parametric":
      return body + more;
    default:
      return `${functionName(e, index)}(x) = ${body}${more}`;
  }
}

/** Legend of `data` in a `w`×`h` box at tick-label `fontSize`, or null (off, nothing to show, too small). */
export function legendOf(data: GraphData, w: number, h: number, fontSize: number, theme: ThemeName): Legend | null {
  if (!data.showFormulas || w < LEGEND_MIN_W || h < LEGEND_MIN_H) return null;
  const entries: { text: string; color: string }[] = [];
  data.expressions.forEach((e, i) => {
    if (!e.visible) return;
    const text = legendText(e, i);
    if (text !== null) entries.push({ text, color: mapInkColor(e.color, theme) });
  });
  const cw = fontSize * CHAR_EM;
  const lh = fontSize * LINE_EM;
  // As many lines as fit in 60 % of the height.
  const maxLines = Math.floor((h * 0.6 - 2 * PAD) / lh);
  const shown = entries.slice(0, maxLines);
  if (shown.length === 0) return null;
  const maxCells = Math.floor((w - 2 * MARGIN - 2 * PAD) / cw);
  if (maxCells < 4) return null;
  const texts = shown.map((l) => clipCells(l.text, maxCells));
  const asciis = shown.map((l) => clipCells(asciiText(l.text), maxCells, "..."));
  const rectW = (ts: string[]) => Math.max(...ts.map((t) => widthOf(Array.from(t)))) * cw + 2 * PAD;
  return {
    x: MARGIN,
    y: MARGIN,
    w: rectW(texts),
    h: texts.length * lh + 2 * PAD,
    asciiW: rectW(asciis),
    lines: shown.map((l, i) => ({ text: texts[i], ascii: asciis[i], color: l.color, x: MARGIN + PAD, y: MARGIN + PAD + lh * (i + 0.5) })),
  };
}
