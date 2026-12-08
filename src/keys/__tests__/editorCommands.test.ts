import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../ipc/elementsQueue", () => ({ elementsQueue: { flushAll: vi.fn(async () => {}) } }));
vi.mock("../windowBridge", () => ({ openPageInWindow: vi.fn() }));

import { elementsQueue } from "../../ipc/elementsQueue";
import type { Page } from "../../model/types";
import { useChromeStore } from "../../stores/chrome";
import { useEditorStore } from "../../stores/editor";
import { useNotebookStore } from "../../stores/notebook";
import { useSettingsStore } from "../../stores/settings";
import { turnOf, usePageTurnStore } from "../../canvas/pageTurnStore";
import { useTabsStore } from "../../stores/tabs";
import { neighbourPage, runEditorShortcut, sectionPageOrder, stepPage, turnPage } from "../editorCommands";
import i18n from "../../i18n";
import { openPageInWindow } from "../windowBridge";

const page = (id: string, orderIndex: number, parentId: string | null = null, sectionId = "s1"): Page =>
  ({ id, sectionId, parentId, title: id, orderIndex, depth: parentId ? 1 : 0 }) as Page;

let spies: Record<string, ReturnType<typeof vi.fn>>;

beforeEach(() => {
  spies = Object.fromEntries(
    [
      "duplicateSelection",
      "bringForward",
      "sendBackward",
      "toFront",
      "toBack",
      "resetCamera",
      "setCamera",
      "groupSelection",
      "ungroupSelection",
      "selectAll",
      "select",
      "setPanHold",
      "carryZoom",
    ].map((k) => [k, vi.fn()]),
  );
  useEditorStore.setState({
    ...spies,
    selection: new Set<string>(),
    viewport: { width: 800, height: 600 },
    camera: { x: 0, y: 0, z: 1.75 },
  } as never);
  useChromeStore.setState({ paletteOpen: false, shortcutsOpen: false, modalDepth: 0 });
  useNotebookStore.setState({
    tree: {
      bookshelves: [],
      units: [],
      sections: [],
      pages: [page("a", 0), page("a1", 0, "a"), page("b", 1), page("x", 0, null, "s2")],
    },
    duplicatePage: vi.fn(async () => null),
  } as never);
  useTabsStore.getState().reset();
  useTabsStore.getState().openPage("b");
});
afterEach(() => vi.clearAllMocks());

const focused = () => {
  const t = useTabsStore.getState();
  return t.tabs.find((x) => x.id === t.activeTabId)!.panes[0].pageId;
};

describe("runEditorShortcut", () => {
  it("ink_shapes_toggles_perfect_shapes_mode", () => {
    expect(useEditorStore.getState().autoShapes).toBe(false);
    runEditorShortcut("ink.shapes", {});
    expect(useEditorStore.getState().autoShapes).toBe(true);
    runEditorShortcut("ink.shapes", {});
    expect(useEditorStore.getState().autoShapes).toBe(false);
  });

  it("ink_straight_toggles_the_flag", () => {
    expect(useEditorStore.getState().straightLines).toBe(false);
    runEditorShortcut("ink.straight", {});
    expect(useEditorStore.getState().straightLines).toBe(true);
    runEditorShortcut("ink.straight", {});
    expect(useEditorStore.getState().straightLines).toBe(false);
  });

  it("view_ruler_toggles_the_focused_panes_ruler", () => {
    useEditorStore.setState({ ruler: { on: false, pose: null } });
    runEditorShortcut("view.ruler", {});
    expect(useEditorStore.getState().ruler.on).toBe(true);
    expect(useEditorStore.getState().ruler.pose).not.toBeNull();
    runEditorShortcut("view.ruler", {});
    expect(useEditorStore.getState().ruler.on).toBe(false);
  });

  it("ctrl_d_duplicates_selection_else_page", () => {
    runEditorShortcut("duplicate", {});
    expect(useNotebookStore.getState().duplicatePage).toHaveBeenCalledWith("b");
    expect(spies.duplicateSelection).not.toHaveBeenCalled();
    useEditorStore.setState({ selection: new Set(["e1"]) });
    runEditorShortcut("duplicate", {});
    expect(spies.duplicateSelection).toHaveBeenCalledTimes(1);
    expect(useNotebookStore.getState().duplicatePage).toHaveBeenCalledTimes(1);
    runEditorShortcut("page.duplicate", {});
    expect(useNotebookStore.getState().duplicatePage).toHaveBeenCalledTimes(2);
  });

  it("dispatches_arrange_group_and_selection_actions", () => {
    const cases: [string, string][] = [
      ["arrange.forward", "bringForward"],
      ["arrange.backward", "sendBackward"],
      ["arrange.front", "toFront"],
      ["arrange.back", "toBack"],
      ["group", "groupSelection"],
      ["ungroup", "ungroupSelection"],
      ["selectAll", "selectAll"],
      ["deselect", "select"],
    ];
    for (const [action, method] of cases) {
      runEditorShortcut(action as never, {});
      expect(spies[method], action).toHaveBeenCalledTimes(1);
    }
  });

  it("dispatches_zoom", () => {
    runEditorShortcut("zoom.reset", {});
    expect(spies.resetCamera).toHaveBeenCalledTimes(1);
    runEditorShortcut("zoom.in", {});
    runEditorShortcut("zoom.out", {});
    expect(spies.setCamera).toHaveBeenCalledTimes(2);
  });

  it("refuses_fit_reset_and_selection_zoom_while_presenting_but_keeps_zoom_in_out", () => {
    const fitPage = vi.fn();
    const fitSelection = vi.fn();
    useEditorStore.setState({ fitPage, fitSelection, presenting: { index: 0, fill: false } } as never);
    try {
      runEditorShortcut("zoom.fit", {});
      runEditorShortcut("zoom.reset", {});
      runEditorShortcut("zoom.selection", {});
      expect(fitPage).not.toHaveBeenCalled();
      expect(fitSelection).not.toHaveBeenCalled();
      expect(spies.resetCamera).not.toHaveBeenCalled();
      runEditorShortcut("zoom.in", {});
      expect(spies.setCamera).toHaveBeenCalledTimes(1);
    } finally {
      useEditorStore.setState({ presenting: null });
    }
  });

  it("steps_through_pages_in_sidebar_order_within_the_section", () => {
    expect(sectionPageOrder(useNotebookStore.getState().tree.pages, "s1")).toEqual(["a", "a1", "b"]);
    runEditorShortcut("page.prev", {});
    expect(focused()).toBe("a1");
    runEditorShortcut("page.prev", {});
    runEditorShortcut("page.prev", {}); // already first: stays
    expect(focused()).toBe("a");
    runEditorShortcut("page.next", {});
    expect(focused()).toBe("a1");
  });

  it("a_held_page_turner_pedal_turns_one_page", () => {
    const ev = (repeat: boolean) => ({ event: { repeat } as KeyboardEvent });
    const start = focused();
    runEditorShortcut("page.prev", ev(true));
    expect(focused()).toBe(start);
    runEditorShortcut("page.prev", ev(false));
    const prev = focused();
    expect(prev).not.toBe(start);
    runEditorShortcut("page.next", ev(true));
    expect(focused()).toBe(prev);
    runEditorShortcut("page.next", ev(false));
    expect(focused()).toBe(start);
  });

  it("save_flushes_queue_help_opens_overlay_and_window_bridge_is_called", () => {
    runEditorShortcut("save", {});
    expect(elementsQueue.flushAll).toHaveBeenCalled();
    runEditorShortcut("help.shortcuts", {});
    expect(useChromeStore.getState().shortcutsOpen).toBe(true);
    useChromeStore.setState({ shortcutsOpen: false });
    runEditorShortcut("window.openPage", {});
    expect(openPageInWindow).toHaveBeenCalledWith("b");
  });

  it("help_overlay_blocks_editor_shortcuts_and_traps_focus", () => {
    useChromeStore.setState({ shortcutsOpen: true, modalDepth: 1 }); // as the mounted overlay sets it
    for (const a of ["delete", "undo", "cut", "escape", "duplicate", "save", "page.next"]) runEditorShortcut(a as never, {});
    expect(spies.select).not.toHaveBeenCalled();
    expect(elementsQueue.flushAll).not.toHaveBeenCalled();
    expect(focused()).toBe("b");
    runEditorShortcut("help.shortcuts", {});
    expect(useChromeStore.getState().shortcutsOpen).toBe(true);
  });

  it("modal_depth_blocks_editor_shortcuts_until_every_modal_is_popped", () => {
    const { pushModal, popModal } = useChromeStore.getState();
    pushModal();
    pushModal();
    for (const a of ["delete", "undo", "escape", "save", "page.next", "help.shortcuts", "palette.open"]) runEditorShortcut(a as never, {});
    expect(spies.select).not.toHaveBeenCalled();
    expect(elementsQueue.flushAll).not.toHaveBeenCalled();
    expect(useChromeStore.getState().shortcutsOpen).toBe(false);
    expect(useChromeStore.getState().paletteOpen).toBe(false);
    popModal();
    runEditorShortcut("selectAll", {});
    expect(spies.selectAll).not.toHaveBeenCalled();
    popModal();
    popModal(); // never below zero
    expect(useChromeStore.getState().modalDepth).toBe(0);
    runEditorShortcut("selectAll", {});
    expect(spies.selectAll).toHaveBeenCalled();
  });

  it("pan_release_passes_modal_guard", () => {
    // Space went down before a menu opened (or the window lost focus while a dialog was open):
    // the release must still end the pan, else pen strokes keep panning.
    useChromeStore.setState({ modalDepth: 1 });
    runEditorShortcut("pan", { phase: "down" });
    expect(spies.setPanHold).not.toHaveBeenCalled(); // a new pan does not start under a modal
    runEditorShortcut("pan", { phase: "up" });
    expect(spies.setPanHold).toHaveBeenCalledWith(false);
  });
});

describe("page turns keep the zoom", () => {
  it("turnPage carries the focused editor's zoom to the page it opens", async () => {
    await turnPage(-1);
    expect(focused()).toBe("a1");
    expect(spies.carryZoom).toHaveBeenCalledWith("a1", 1.75);
  });

  it("turnPage carries it to a newly created last page", async () => {
    useNotebookStore.setState({ createPage: vi.fn(async (sectionId: string) => page("new", 2, null, sectionId)) } as never);
    await turnPage(1);
    expect(spies.carryZoom).toHaveBeenCalledWith("new", 1.75);
    expect(focused()).toBe("new");
  });

  it("stepPage carries it too", () => {
    stepPage(-1);
    expect(focused()).toBe("a1");
    expect(spies.carryZoom).toHaveBeenCalledWith("a1", 1.75);
  });

  it("scroll_mode_previous_page_opens_at_its_bottom", async () => {
    useSettingsStore.setState((st) => ({ settings: { ...st.settings, pageTurn: "scroll" } }));
    await turnPage(-1);
    expect(spies.carryZoom).toHaveBeenCalledWith("a1", 1.75, "bottom");
    useSettingsStore.setState((st) => ({ settings: { ...st.settings, pageTurn: "swipe" } }));
  });

  it("scroll_mode_next_page_opens_at_its_top", async () => {
    useSettingsStore.setState((st) => ({ settings: { ...st.settings, pageTurn: "scroll" } }));
    useTabsStore.getState().openPage("a");
    await turnPage(1);
    expect(spies.carryZoom).toHaveBeenCalledWith("a1", 1.75);
    useSettingsStore.setState((st) => ({ settings: { ...st.settings, pageTurn: "swipe" } }));
  });

  it("neighbour_page_is_new_after_the_last_and_null_before_the_first", () => {
    expect(neighbourPage(1)).toBe("new"); // "b" is the last page of s1
    expect(neighbourPage(-1)).toMatchObject({ id: "a1" });
    useTabsStore.getState().openPage("a");
    expect(neighbourPage(-1)).toBeNull();
    expect(neighbourPage(1)).toMatchObject({ id: "a1" });
  });

  it("opening a page another way does not ask to carry it", () => {
    useTabsStore.getState().openPage("a");
    expect(spies.carryZoom).not.toHaveBeenCalled();
  });
});

describe("slidePage (page keys and pedal)", () => {
  const paper = () => useEditorStore.setState({ page: { id: "b", mode: "page", backgroundConfig: { type: "blank" } }, pageId: "b", loadedPageId: "b" } as never);
  const settled = () => new Promise((r) => setTimeout(r, 200));

  it("page_prev_slides_then_turns_on_a_paper_page", async () => {
    vi.stubGlobal("requestAnimationFrame", (cb: (t: number) => void) => setTimeout(() => cb(performance.now() + 10_000), 0));
    paper();
    runEditorShortcut("page.prev", {});
    expect(focused()).toBe("b"); // the page slides first
    expect(turnOf(useEditorStore)).toMatchObject({ axis: "x" });
    await settled();
    expect(focused()).toBe("a1");
    usePageTurnStore.setState({ turns: new Map() });
    vi.unstubAllGlobals();
  });

  it("a_second_press_while_sliding_is_ignored", async () => {
    vi.stubGlobal("requestAnimationFrame", (cb: (t: number) => void) => setTimeout(() => cb(performance.now() + 10_000), 0));
    paper();
    runEditorShortcut("page.prev", {});
    runEditorShortcut("page.prev", {});
    await settled();
    expect(focused()).toBe("a1"); // one page, not two ("a" is before "a1")
    usePageTurnStore.setState({ turns: new Map() });
    vi.unstubAllGlobals();
  });

  it("without_a_paper_page_the_key_turns_at_once", () => {
    useEditorStore.setState({ page: null } as never);
    runEditorShortcut("page.prev", {});
    expect(focused()).toBe("a1");
    expect(turnOf(useEditorStore)).toBeNull();
  });

  it("the_last_page_has_nothing_to_slide_to", () => {
    paper();
    runEditorShortcut("page.next", {});
    expect(focused()).toBe("b");
    expect(turnOf(useEditorStore)).toBeNull();
  });
});

describe("turnPage", () => {
  it("at_the_end_creates_and_opens_a_page", async () => {
    const createPage = vi.fn(async (sectionId: string, title: string) => ({ ...page("new", 2, null, sectionId), title }));
    useNotebookStore.setState({ createPage } as never);
    await turnPage(1); // "b" is the last page of s1 (a, a1, b)
    expect(createPage).toHaveBeenCalledWith("s1", i18n.t("common.pageName", { n: 4 }));
    expect(focused()).toBe("new");
  });

  it("in_the_middle_steps", async () => {
    const createPage = vi.fn();
    useNotebookStore.setState({ createPage } as never);
    await turnPage(-1);
    expect(focused()).toBe("a1");
    await turnPage(1);
    expect(focused()).toBe("b");
    expect(createPage).not.toHaveBeenCalled();
  });

  it("a_second_turn_while_creating_does_nothing", async () => {
    let resolve!: (p: Page) => void;
    const createPage = vi.fn(() => new Promise<Page>((r) => (resolve = r)));
    useNotebookStore.setState({ createPage } as never);
    const first = turnPage(1);
    await turnPage(1); // swipe again while the first create is in flight
    await turnPage(-1);
    expect(createPage).toHaveBeenCalledTimes(1);
    expect(focused()).toBe("b");
    resolve(page("new", 2));
    await first;
    expect(focused()).toBe("new");
    // The guard is released afterwards ("new" is not in the mocked tree: go back to "b" first).
    useTabsStore.getState().openPage("b");
    await turnPage(-1);
    expect(focused()).toBe("a1");
  });

  it("created_page_not_opened_when_focus_moved", async () => {
    let resolve!: (p: Page) => void;
    const createPage = vi.fn(() => new Promise<Page>((r) => (resolve = r)));
    useNotebookStore.setState({ createPage } as never);
    const pending = turnPage(1);
    useTabsStore.getState().openPage("x"); // the user went elsewhere meanwhile
    resolve(page("new", 2));
    await pending;
    expect(focused()).toBe("x");
  });

  it("failed_create_is_ignored", async () => {
    const createPage = vi.fn(async () => {
      throw new Error("disk full");
    });
    useNotebookStore.setState({ createPage } as never);
    await expect(turnPage(1)).resolves.toBeUndefined();
    expect(focused()).toBe("b");
    // Not stuck: the next turn still runs.
    await turnPage(-1);
    expect(focused()).toBe("a1");
  });

  it("at_the_start_backwards_does_nothing", async () => {
    const createPage = vi.fn();
    useNotebookStore.setState({ createPage } as never);
    useTabsStore.getState().openPage("a");
    await turnPage(-1);
    expect(focused()).toBe("a");
    expect(createPage).not.toHaveBeenCalled();
  });
});
