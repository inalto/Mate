// The two halves of a page turn in a pane. `PanePage` holds the pane's page and moves it with the
// turn. `PageTurnOverlay` shows the neighbouring page's picture beside it, one view away, and over
// the whole pane once the slide is done (until the page it shows has loaded).
import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import type { EditorStore } from "../stores/editor";
import { TURN_GAP_PX } from "./pageTurn";
import { usePageTurnStore, type PageTurn } from "./pageTurnStore";

const translate = (t: PageTurn, along: string): string => (t.axis === "x" ? `translate3d(${along}, 0, 0)` : `translate3d(0, ${along}, 0)`);

/** The pane's page: its canvases and overlays, moved as one while a page turns. */
export function PanePage({ store, children }: { store: EditorStore; children: ReactNode }) {
  const turn = usePageTurnStore((s) => s.turns.get(store) ?? null);
  const moved = turn && turn.phase !== "cover" && turn.offset !== 0;
  const style: CSSProperties | undefined = moved ? { transform: translate(turn, `${turn.offset}px`) } : undefined;
  return (
    <div className="pane-page" style={style}>
      {children}
    </div>
  );
}

/** The neighbouring page's picture of the turn running in the pane of `store` (nothing otherwise). */
export function PageTurnOverlay({ store }: { store: EditorStore }) {
  const turn = usePageTurnStore((s) => s.turns.get(store) ?? null);
  const host = useRef<HTMLDivElement>(null);
  const side = turn && turn.offset !== 0 ? (Math.sign(turn.offset) as -1 | 1) : null;
  // The picture belongs to one side: dragged the other way, it is not shown.
  const image = turn && (turn.phase === "cover" || turn.imageSide === side) ? turn.image : null;
  useEffect(() => {
    const el = host.current;
    if (!el || !image) return;
    el.appendChild(image);
    return () => {
      if (image.parentNode === el) el.removeChild(image);
    };
  }, [image]);
  if (!turn || (turn.phase !== "cover" && side === null)) return null;
  // Moving left (-1) the picture comes from the right: one view and a gap further along.
  const along = turn.phase === "cover" ? "0px" : `calc(${turn.offset}px ${side === -1 ? "+" : "-"} (100% + ${TURN_GAP_PX}px))`;
  return <div ref={host} className="page-turn-image" data-testid="page-turn-image" style={{ transform: translate(turn, along) }} />;
}
