// A page turn that follows the finger. Pure: when a one-finger pan becomes a turn, how far the page
// has moved, and whether the release completes the turn or sends the page back.
import type { Vec2 } from "./camera";
import type { TurnAxis } from "./pageSwipe";

/** The turn completes once the page was dragged this fraction of the view. */
export const TURN_COMPLETE_FRACTION = 1 / 3;
/** Length (ms) of the slide that completes or undoes a turn. */
export const TURN_MS = 220;
/** Travel (screen px) along the axis before the page starts to follow. */
export const TURN_SLOP_PX = 12;
/** Gap (screen px) between the page and its neighbour while they slide. */
export const TURN_GAP_PX = 24;
/** The first page pulled back moves this much of the finger's travel, then springs back. */
export const TURN_RESISTANCE = 0.25;

/** The axis pages turn along for the `pageTurn` setting: "scroll" is vertical, anything else sideways. */
export const axisOf = (pageTurn: string): TurnAxis => (pageTurn === "scroll" ? "y" : "x");

/**
 * How far the page follows a pan that travelled `travel` (screen px) since it started: the signed
 * travel along `axis` beyond the slop, or 0 while the pan is short or not mostly along the axis.
 * Once the page follows (`started`) only the slop counts: a finger that drifts across keeps the page.
 */
export function followOffset(travel: Vec2, axis: TurnAxis, started = false): number {
  const along = axis === "x" ? travel.x : travel.y;
  const across = axis === "x" ? travel.y : travel.x;
  if (Math.abs(along) <= TURN_SLOP_PX) return 0;
  if (!started && Math.abs(along) < 2 * Math.abs(across)) return 0;
  return along - Math.sign(along) * TURN_SLOP_PX;
}

/**
 * What a release does to a page dragged `offset` px in a view `viewSize` px long: the turn completes
 * past a third of the view, or on a flick the same way; a flick back, or a short slow drag, returns.
 */
export function turnEnds(offset: number, viewSize: number, flick: -1 | 1 | null): "complete" | "return" {
  if (offset === 0) return "return";
  if (flick !== null) return flick === Math.sign(offset) ? "complete" : "return";
  return Math.abs(offset) >= viewSize * TURN_COMPLETE_FRACTION ? "complete" : "return";
}

/** The page a drag of `offset` leads to: the finger moved left or up (negative) for the next page. */
export const pageDelta = (offset: number): -1 | 1 => (offset < 0 ? 1 : -1);

/** Cubic ease-out, t in 0..1. */
export const easeOut = (t: number): number => 1 - (1 - Math.min(1, Math.max(0, t))) ** 3;
