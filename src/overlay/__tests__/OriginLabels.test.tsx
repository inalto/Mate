import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Element, NotebookTree } from "../../model/types";

vi.mock("../../ipc/elementsQueue", () => ({
  elementsQueue: { enqueueUpsert: vi.fn(), enqueueDelete: vi.fn(), flushAll: vi.fn(async () => {}), pending: () => 0, failed: () => 0 },
}));
vi.mock("../../ipc/elements", () => ({ loadElements: vi.fn(async () => []) }));
vi.mock("../../ipc/settings", () => ({ getSettings: vi.fn(), patchSettings: vi.fn(async () => {}) }));

import { createEditorStore, type EditorStore } from "../../stores/editor";
import { useNotebookStore } from "../../stores/notebook";
import { focusedPageId, useTabsStore } from "../../stores/tabs";
import { el } from "../../tools/__tests__/fixtures";
import OriginLabels from "../OriginLabels";

const base = { isExpanded: true, isFavourite: false, createdAt: "", updatedAt: "", version: 0 };
const tree = {
  bookshelves: [],
  units: [{ ...base, id: "u1", title: "Algebra", orderIndex: 0 }],
  sections: [
    { ...base, id: "s1", unitId: "u1", title: "Week 1", color: "", orderIndex: 0 },
    { ...base, id: "s2", unitId: "u1", title: "Notes", color: "", orderIndex: 1 },
  ],
  pages: [
    { ...base, id: "here", sectionId: "s1", title: "Here", depth: 0, orderIndex: 0 },
    { ...base, id: "origin", sectionId: "s1", title: "Origin page", depth: 0, orderIndex: 1 },
    { ...base, id: "far", sectionId: "s2", title: "Far page", depth: 0, orderIndex: 0 },
  ],
} as unknown as NotebookTree;

const sent = (id: string, from: string, xy: [number, number][]): Element =>
  el(id, xy, { createdAt: "t1", content: { origin: { pageId: from, elementId: "orig" } } });

let store: EditorStore;
function setup(els: Element[], camera = { x: 0, y: 0, z: 1 }) {
  useNotebookStore.setState({ tree, loaded: true });
  store = createEditorStore();
  store.setState({
    pageId: "here",
    loadedPageId: "here",
    elements: new Map(els.map((e) => [e.id, e])),
    viewport: { width: 1000, height: 800 },
    camera,
  });
  return render(<OriginLabels store={store} />);
}

describe("OriginLabels", () => {
  beforeEach(() => {
    useTabsStore.setState({ tabs: [], activeTabId: null });
  });
  afterEach(cleanup);

  it("a_sent_group_shows_one_label_with_the_origin_name", () => {
    setup([sent("a", "far", [[100, 100]]), sent("b", "far", [[150, 150]]), sent("c", "origin", [[300, 300]])].map((e, i) => (i === 2 ? { ...e, createdAt: "t2" } : e)));
    expect(screen.getAllByRole("button")).toHaveLength(2);
    // Another section shows the section too; the same section shows only the page.
    expect(screen.queryByText("Notes › Far page")).not.toBeNull();
    expect(screen.queryByText("Origin page")).not.toBeNull();
  });

  it("clicking_the_label_opens_the_origin_page", async () => {
    setup([sent("a", "origin", [[100, 100]])]);
    fireEvent.click(screen.getByText("Origin page"));
    await vi.waitFor(() => expect(focusedPageId(useTabsStore.getState())).toBe("origin"));
  });

  it("no_label_while_presenting_or_editing_or_dragging", () => {
    setup([sent("a", "origin", [[100, 100]])]);
    expect(screen.queryByText("Origin page")).not.toBeNull();
    act(() => store.setState({ presenting: { index: 0, fill: false } }));
    expect(screen.queryByText("Origin page")).toBeNull();
    act(() => store.setState({ presenting: null, editingId: "a" }));
    expect(screen.queryByText("Origin page")).toBeNull();
    act(() => store.setState({ editingId: null, dragging: true }));
    expect(screen.queryByText("Origin page")).toBeNull();
    act(() => store.setState({ dragging: false }));
    expect(screen.queryByText("Origin page")).not.toBeNull();
  });

  it("no_label_when_the_origin_page_is_gone", () => {
    setup([sent("a", "missing", [[100, 100]])]);
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("the_label_stays_inside_the_pane_at_the_top_edge", () => {
    setup([sent("a", "origin", [[0, 0], [50, 50]])]);
    const b = screen.getByText("Origin page").closest("button")!;
    expect(parseFloat(b.style.top)).toBeGreaterThanOrEqual(0);
    expect(parseFloat(b.style.left)).toBeGreaterThanOrEqual(0);
  });
});
