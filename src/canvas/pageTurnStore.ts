// The page turn in progress in each pane: how far the page has moved, along which axis, and the
// picture of the neighbouring page that slides in. Keyed by the pane's editor store, which outlives
// the page (the pane's view is rebuilt when the page changes; the picture must stay meanwhile).
import { create } from "zustand";
import type { EditorStore } from "../stores/editor";
import { easeOut, TURN_GAP_PX } from "./pageTurn";
import type { TurnAxis } from "./pageSwipe";

export interface PageTurn {
  axis: TurnAxis;
  /** How far the page has moved (screen px): negative left or up (towards the next page). */
  offset: number;
  /** The neighbouring page's picture, and the side it belongs to (the sign of the offset it was made for). */
  image: HTMLCanvasElement | null;
  imageSide: -1 | 1 | null;
  /**
   * "follow": the page moves with the finger. "settle": it slides to its end. "cover": the slide is
   * over, the picture covers the pane until the page it shows has loaded.
   */
  phase: "follow" | "settle" | "cover";
}

interface PageTurnState {
  turns: ReadonlyMap<EditorStore, PageTurn>;
}

export const usePageTurnStore = create<PageTurnState>(() => ({ turns: new Map() }));

const patch = (store: EditorStore, next: PageTurn | null) =>
  usePageTurnStore.setState((s) => {
    const turns = new Map(s.turns);
    if (next) turns.set(store, next);
    else turns.delete(store);
    return { turns };
  });

/** The turn running in the pane of `store`, if any. */
export const turnOf = (store: EditorStore): PageTurn | null => usePageTurnStore.getState().turns.get(store) ?? null;

/** Start a turn along `axis` (offset 0, no picture yet); a running one is kept. */
export function beginTurn(store: EditorStore, axis: TurnAxis): void {
  if (!turnOf(store)) patch(store, { axis, offset: 0, image: null, imageSide: null, phase: "follow" });
}

/** Move the page to `offset`. */
export function dragTurn(store: EditorStore, offset: number): void {
  const t = turnOf(store);
  if (t && t.offset !== offset) patch(store, { ...t, offset });
}

/** Give the turn the picture of the page on `side` (-1: reached by moving left or up). */
export function setTurnImage(store: EditorStore, image: HTMLCanvasElement, side: -1 | 1): void {
  const t = turnOf(store);
  if (t) patch(store, { ...t, image, imageSide: side });
}

/** The slide is over: the picture stays over the pane and the page under it may change. */
export function coverTurn(store: EditorStore): void {
  const t = turnOf(store);
  if (t) patch(store, { ...t, phase: "cover" });
}

export function clearTurn(store: EditorStore): void {
  if (turnOf(store)) patch(store, null);
}

/** The offset at which the neighbouring page on `side` fills a view `viewSize` px long. */
export const fullOffset = (side: -1 | 1, viewSize: number): number => side * (viewSize + TURN_GAP_PX);

/** Motion the system asked to reduce: the page neither follows nor slides. */
export const reducedMotion = (): boolean =>
  typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Slide the page from where it is to offset `to` in `ms` (ease-out). Resolves when it got there, or
 * at once without animation frames. A turn cleared meanwhile ends the slide.
 */
export function settleTurn(store: EditorStore, to: number, ms: number): Promise<void> {
  const t = turnOf(store);
  if (!t) return Promise.resolve();
  patch(store, { ...t, phase: "settle" });
  const from = t.offset;
  if (typeof requestAnimationFrame !== "function" || ms <= 0 || from === to) {
    dragTurn(store, to);
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const start = performance.now();
    const step = (now: number) => {
      if (!turnOf(store)) return resolve();
      const k = Math.min(1, (now - start) / ms);
      dragTurn(store, from + (to - from) * easeOut(k));
      if (k < 1) requestAnimationFrame(step);
      else resolve();
    };
    requestAnimationFrame(step);
  });
}
