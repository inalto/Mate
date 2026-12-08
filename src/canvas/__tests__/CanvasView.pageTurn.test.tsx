// A page turn on the mounted canvas: a finger's pan past the sheet edge moves the page, the release
// opens the neighbouring page or sends the page back, along the axis of the page turn setting.
import { act, cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Element, Page, Settings } from "../../model/types";

const queue = vi.hoisted(() => ({ enqueueUpsert: vi.fn(), enqueueDelete: vi.fn(), flushAll: vi.fn(async () => {}), pending: () => 0, failed: () => 0 }));
const ipc = vi.hoisted(() => ({ els: [] as Element[], loads: [] as string[] }));
vi.mock("../../ipc/elementsQueue", () => ({ elementsQueue: queue }));
vi.mock("../../ipc/elements", () => ({
  loadElements: vi.fn(async (id: string) => {
    ipc.loads.push(id);
    return ipc.els;
  }),
  unitElementTimes: vi.fn(async () => []),
}));
vi.mock("../../ipc/settings", () => ({ getSettings: vi.fn(), patchSettings: vi.fn(async () => {}) }));

import { DEFAULT_SETTINGS } from "../../model/constants";
import { useEditorStore } from "../../stores/editor";
import { useNotebookStore } from "../../stores/notebook";
import { useSettingsStore } from "../../stores/settings";
import { focusedPageId, useTabsStore } from "../../stores/tabs";
import CanvasView from "../CanvasView";
import { TURN_SLOP_PX } from "../pageTurn";
import { turnOf, usePageTurnStore } from "../pageTurnStore";

function fakeCtx() {
  const state: Record<string | symbol, unknown> = { globalAlpha: 1 };
  const noop = () => ({ addColorStop() {} });
  return new Proxy(state, {
    get: (t, k) => (k in t ? t[k] : k === "measureText" ? (s: string) => ({ width: String(s).length * 7 }) : noop),
    set: (t, k, v) => {
      t[k] = v;
      return true;
    },
  });
}

const page = (id: string, orderIndex: number, mode = "page"): Page =>
  ({ id, sectionId: "s1", parentId: null, title: id, orderIndex, depth: 0, mode, backgroundConfig: { type: "blank" } }) as unknown as Page;

const store = useEditorStore;
let host: HTMLElement;
const s = () => store.getState();
const setSettings = (patch: Partial<Settings>) => useSettingsStore.setState((st) => ({ settings: { ...st.settings, ...patch } }));
const wait = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const shown = () => focusedPageId(useTabsStore.getState());

async function mount(pageId: string, pages: Page[] = [page("p1", 0), page("p2", 1), page("p3", 2)]) {
  useNotebookStore.setState({ loaded: true, tree: { bookshelves: [], units: [], sections: [], pages } } as never);
  useTabsStore.getState().reset();
  useTabsStore.getState().openPage(pageId);
  const view = render(createElement(CanvasView, { pageId, store }));
  host = view.container.querySelector(".canvas-live")!;
  await wait(50);
  expect(s().loadedPageId).toBe(pageId);
  act(() => s().setViewport({ width: 800, height: 600 }));
  act(() => s().resetCamera());
}

let pointer = 0;
/** One finger down at screen `from`, moved to `to` in `steps` moves `gapMs` apart; lifted unless `hold`. */
async function drag(from: [number, number], to: [number, number], opts: { gapMs?: number; steps?: number; lift?: "up" | "cancel" | "hold" } = {}) {
  const { gapMs = 0, steps = 4, lift = "up" } = opts;
  const id = ++pointer;
  const ev = (type: string, x: number, y: number, buttons: number) =>
    host.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: "touch", bubbles: true, cancelable: true, pressure: 0.5, clientX: x, clientY: y, button: 0, buttons, width: 10, height: 10 }));
  ev("pointerdown", from[0], from[1], 1);
  for (let i = 1; i <= steps; i++) {
    if (gapMs) await wait(gapMs);
    ev("pointermove", from[0] + ((to[0] - from[0]) * i) / steps, from[1] + ((to[1] - from[1]) * i) / steps, 1);
  }
  if (lift === "hold") return id;
  if (gapMs) await wait(gapMs);
  ev(lift === "cancel" ? "pointercancel" : "pointerup", to[0], to[1], 0);
  await wait(30);
  return id;
}

beforeEach(() => {
  ipc.els = [];
  ipc.loads = [];
  useSettingsStore.setState({ settings: DEFAULT_SETTINGS });
  // Fingers pan; each animation frame comes late enough that a slide lands on its first one.
  setSettings({ fingerAction: "pan", palmRejection: "off" });
  vi.stubGlobal("requestAnimationFrame", (cb: (t: number) => void) => setTimeout(() => cb(performance.now() + 10_000), 0));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
  HTMLCanvasElement.prototype.getContext = (() => fakeCtx()) as unknown as HTMLCanvasElement["getContext"];
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
  usePageTurnStore.setState({ turns: new Map() });
  act(() => useEditorStore.setState({ pageId: null, loadedPageId: null, page: null }));
});

describe("a page turn that follows the finger", () => {
  it("dragging_past_the_sheet_edge_moves_the_page_and_asks_for_the_next_page", async () => {
    await mount("p2");
    const cam = s().camera;
    await drag([600, 300], [400, 300], { lift: "hold" });
    const turn = turnOf(store)!;
    expect(turn.axis).toBe("x");
    expect(turn.offset).toBe(-200 + TURN_SLOP_PX);
    expect(s().camera).toEqual(cam); // the camera rests while the page follows
    await wait(20);
    expect(ipc.loads).toContain("p3"); // the neighbour's picture
    expect(turnOf(store)!.imageSide).toBe(-1);
    expect(shown()).toBe("p2"); // nothing opens before the release
  });

  it("releasing_past_a_third_opens_the_next_page_under_its_picture", async () => {
    await mount("p2");
    await drag([700, 300], [380, 300], { gapMs: 200 }); // slow: 320 px of 800
    expect(shown()).toBe("p3");
    expect(turnOf(store)?.phase).toBe("cover");
    // The picture goes once the editor has loaded the page.
    await act(async () => void (await s().loadPage("p3")));
    await wait(20);
    expect(turnOf(store)).toBeNull();
  });

  it("releasing_early_returns_and_opens_nothing", async () => {
    await mount("p2");
    await drag([600, 300], [480, 300], { gapMs: 200 }); // slow: 120 px
    expect(shown()).toBe("p2");
    expect(turnOf(store)).toBeNull();
  });

  it("a_flick_opens_the_next_page_and_one_to_the_right_the_previous", async () => {
    await mount("p2");
    await drag([600, 300], [480, 300]);
    expect(shown()).toBe("p3");
    cleanup();
    await mount("p2");
    await drag([300, 300], [420, 300]);
    expect(shown()).toBe("p1");
  });

  it("scroll_mode_turns_on_a_vertical_drag_and_ignores_a_sideways_one", async () => {
    setSettings({ pageTurn: "scroll" });
    await mount("p2");
    await drag([600, 300], [400, 300], { gapMs: 200 });
    expect(shown()).toBe("p2");
    expect(turnOf(store)).toBeNull();
    // At the top of the page a pull down brings the previous page.
    act(() => s().resetCamera());
    await drag([400, 200], [400, 320]);
    expect(shown()).toBe("p1");
  });

  it("scroll_mode_needs_the_end_of_the_sheets_for_the_next_page", async () => {
    setSettings({ pageTurn: "scroll" });
    await mount("p2");
    await drag([400, 400], [400, 280]); // at the top: the sheet scrolls, no turn
    expect(shown()).toBe("p2");
    await wait(450);
    act(() => s().setCamera({ ...s().camera, y: -100000 })); // not clamped here: the end is in view
    await drag([400, 400], [400, 280]);
    expect(shown()).toBe("p3");
  });

  it("a_second_finger_drops_the_turn", async () => {
    await mount("p2");
    await drag([600, 300], [400, 300], { lift: "hold" });
    expect(turnOf(store)).not.toBeNull();
    host.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 999, pointerType: "touch", bubbles: true, clientX: 200, clientY: 200, buttons: 1, width: 10, height: 10 }));
    await wait(30);
    expect(turnOf(store)).toBeNull();
    expect(shown()).toBe("p2");
  });

  it("a_cancelled_contact_returns", async () => {
    await mount("p2");
    await drag([700, 300], [300, 300], { lift: "cancel" });
    expect(shown()).toBe("p2");
    expect(turnOf(store)).toBeNull();
  });

  it("first_page_pulled_back_gives_a_little_and_returns", async () => {
    await mount("p1");
    await drag([300, 300], [500, 300], { lift: "hold" });
    expect(turnOf(store)!.offset).toBe((200 - TURN_SLOP_PX) * 0.25);
    expect(turnOf(store)!.image).toBeNull();
    cleanup();
    await mount("p1");
    await drag([300, 300], [500, 300]);
    expect(shown()).toBe("p1");
    expect(turnOf(store)).toBeNull();
  });

  it("the_last_page_turns_to_a_new_page_over_a_blank_sheet", async () => {
    const createPage = vi.fn(async () => page("new", 3));
    await mount("p3");
    useNotebookStore.setState({ createPage } as never);
    await drag([600, 300], [400, 300], { lift: "hold" });
    expect(turnOf(store)!.image).not.toBeNull(); // painted at once, nothing to load
    expect(ipc.loads).not.toContain("new");
  });

  it("canvas_mode_never_follows", async () => {
    await mount("c2", [page("c1", 0, "canvas"), page("c2", 1, "canvas"), page("c3", 2, "canvas")]);
    await drag([600, 300], [400, 300]);
    expect(turnOf(store)).toBeNull();
    expect(shown()).toBe("c2");
  });
});
