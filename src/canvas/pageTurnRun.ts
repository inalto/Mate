// The end of a page turn: the page slides away or back, and when it slid away the neighbouring
// page's picture covers the pane until the real page has loaded and painted.
import type { EditorStore } from "../stores/editor";
import { focusedPageId, useTabsStore } from "../stores/tabs";
import { TURN_MS } from "./pageTurn";
import { clearTurn, coverTurn, fullOffset, settleTurn, turnOf } from "./pageTurnStore";

/** Longest wait (ms) for the opened page to load before the picture is removed anyway. */
const LOAD_TIMEOUT_MS = 4000;

/** Resolves once `store` has loaded a page other than `fromPageId`; false after `ms`. */
function whenTurned(store: EditorStore, fromPageId: string | null, ms: number): Promise<boolean> {
  const done = () => {
    const s = store.getState();
    return s.loadedPageId !== null && s.loadedPageId !== fromPageId;
  };
  if (done()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const finish = (ok: boolean) => {
      clearTimeout(timer);
      unsub();
      resolve(ok);
    };
    const unsub = store.subscribe(() => done() && finish(true));
    const timer = setTimeout(() => finish(false), ms);
  });
}

/** Two animation frames (the loaded page has painted), or a short wait without them. */
const painted = (): Promise<void> =>
  new Promise((resolve) => {
    if (typeof requestAnimationFrame !== "function") setTimeout(resolve, 0);
    else requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });

/** Slide the page of `store` back to rest and end the turn. */
export async function returnTurn(store: EditorStore): Promise<void> {
  await settleTurn(store, 0, TURN_MS);
  clearTurn(store);
}

/**
 * Complete the turn of `store` towards `side` (-1: the page moves left or up, the next page comes
 * in): slide a full view, then `open` the page. The picture covers the pane until that page has
 * loaded; when `open` opened nothing (no such page, a failed create) the old page shows again.
 */
export async function completeTurn(store: EditorStore, side: -1 | 1, viewSize: number, open: () => void | Promise<void>): Promise<void> {
  const from = store.getState().pageId;
  await settleTurn(store, fullOffset(side, viewSize), TURN_MS);
  if (!turnOf(store)) return;
  coverTurn(store);
  try {
    await open();
    // The focused pane shows another page now: its view is rebuilt and the editor loads it.
    const turned = focusedPageId(useTabsStore.getState()) !== from;
    if (turned && (await whenTurned(store, from, LOAD_TIMEOUT_MS))) await painted();
  } finally {
    clearTurn(store);
  }
}
