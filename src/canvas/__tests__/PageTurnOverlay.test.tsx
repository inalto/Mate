// The pane's page moves with the turn, the neighbouring page's picture sits one view away, and it
// covers the pane once the slide is over.
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../ipc/settings", () => ({ getSettings: vi.fn(), patchSettings: vi.fn(async () => {}) }));
vi.mock("../../ipc/elementsQueue", () => ({ elementsQueue: { enqueueUpsert: vi.fn(), enqueueDelete: vi.fn(), flushAll: vi.fn(async () => {}) } }));
vi.mock("../../ipc/elements", () => ({ loadElements: vi.fn(async () => []) }));

import { createEditorStore } from "../../stores/editor";
import { PageTurnOverlay, PanePage } from "../PageTurnOverlay";
import { beginTurn, clearTurn, coverTurn, dragTurn, fullOffset, settleTurn, setTurnImage, turnOf, usePageTurnStore } from "../pageTurnStore";

const store = createEditorStore();
const other = createEditorStore();
const view = (pageKey = "a") =>
  render(
    <div className="pane">
      <PanePage key={pageKey} store={store}>
        <span>page {pageKey}</span>
      </PanePage>
      <PageTurnOverlay store={store} />
    </div>,
  );
const pageEl = () => document.querySelector(".pane-page") as HTMLElement;
const imageEl = () => screen.queryByTestId("page-turn-image");

afterEach(() => {
  cleanup();
  usePageTurnStore.setState({ turns: new Map() });
});

describe("PanePage and PageTurnOverlay", () => {
  it("drag_moves_the_pane_and_places_the_image_one_view_away", () => {
    view();
    expect(pageEl().style.transform).toBe("");
    expect(imageEl()).toBeNull();
    const picture = document.createElement("canvas");
    act(() => {
      beginTurn(store, "x");
      setTurnImage(store, picture, -1);
      dragTurn(store, -120);
    });
    expect(pageEl().style.transform).toBe("translate3d(-120px, 0, 0)");
    expect(imageEl()!.style.transform).toBe("translate3d(calc(-120px + (100% + 24px)), 0, 0)");
    expect(imageEl()!.contains(picture)).toBe(true);
    // Dragged the other way, the picture of the next page is not the one to show.
    act(() => dragTurn(store, 80));
    expect(imageEl()!.contains(picture)).toBe(false);
    expect(imageEl()!.style.transform).toBe("translate3d(calc(80px - (100% + 24px)), 0, 0)");
  });

  it("a_vertical_turn_moves_along_y", () => {
    view();
    act(() => {
      beginTurn(store, "y");
      dragTurn(store, -50);
    });
    expect(pageEl().style.transform).toBe("translate3d(0, -50px, 0)");
  });

  it("cover_keeps_the_image_over_the_pane_after_the_page_is_rebuilt", () => {
    const v = view("a");
    const picture = document.createElement("canvas");
    act(() => {
      beginTurn(store, "x");
      setTurnImage(store, picture, -1);
      dragTurn(store, fullOffset(-1, 800));
      coverTurn(store);
    });
    expect(pageEl().style.transform).toBe(""); // the page under the picture is at rest
    v.rerender(
      <div className="pane">
        <PanePage key="b" store={store}>
          <span>page b</span>
        </PanePage>
        <PageTurnOverlay store={store} />
      </div>,
    );
    expect(screen.getByText("page b")).toBeTruthy();
    expect(imageEl()!.contains(picture)).toBe(true);
    expect(imageEl()!.style.transform).toBe("translate3d(0px, 0, 0)");
    act(() => clearTurn(store));
    expect(imageEl()).toBeNull();
  });

  it("a_turn_in_the_other_pane_moves_nothing_here", () => {
    view();
    act(() => {
      beginTurn(other, "x");
      dragTurn(other, -200);
    });
    expect(pageEl().style.transform).toBe("");
    expect(imageEl()).toBeNull();
  });
});

describe("settleTurn", () => {
  it("settle_reaches_the_target_and_resolves", async () => {
    vi.stubGlobal("requestAnimationFrame", (cb: (t: number) => void) => setTimeout(() => cb(performance.now() + 10_000), 0));
    beginTurn(store, "x");
    dragTurn(store, -100);
    await settleTurn(store, -824, 220);
    expect(turnOf(store)).toMatchObject({ offset: -824, phase: "settle" });
    vi.unstubAllGlobals();
  });

  it("a_turn_cleared_meanwhile_ends_the_slide", async () => {
    vi.stubGlobal("requestAnimationFrame", (cb: (t: number) => void) => setTimeout(() => cb(performance.now()), 0));
    beginTurn(store, "x");
    dragTurn(store, -100);
    const done = settleTurn(store, 0, 220);
    clearTurn(store);
    await done;
    expect(turnOf(store)).toBeNull();
    vi.unstubAllGlobals();
  });
});
