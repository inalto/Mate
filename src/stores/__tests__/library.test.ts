import { beforeEach, describe, expect, it } from "vitest";
import { useLibraryStore, type LibraryItem } from "../library";

const f = (id: string): LibraryItem => ({ kind: "bookshelf", id });
const u = (id: string): LibraryItem => ({ kind: "unit", id });
const lib = () => useLibraryStore.getState();
const shown = [f("f1"), f("f2"), u("a"), u("b"), u("c"), u("d")];

beforeEach(() => {
  lib().setOpenFolder(null);
  lib().clear();
  lib().setVisible(shown);
});

describe("library selection", () => {
  it("toggle_enters_selection_mode", () => {
    expect(lib().selecting).toBe(false);
    lib().toggle(u("b"));
    expect(lib().selecting).toBe(true);
    expect(lib().selection()).toEqual({ units: ["b"], folders: [] });
    lib().toggle(u("b"));
    expect(lib().selection()).toEqual({ units: [], folders: [] });
    expect(lib().selecting).toBe(true); // stays in the mode until Done
  });

  it("shift_range_follows_the_visible_order", () => {
    lib().toggle(f("f2"));
    lib().selectRangeTo(u("b"));
    expect(lib().selection()).toEqual({ units: ["a", "b"], folders: ["f2"] });
    // Backwards from the same anchor, added to what is selected.
    lib().selectRangeTo(f("f1"));
    expect(lib().selection()).toEqual({ units: ["a", "b"], folders: ["f1", "f2"] });
  });

  it("a_range_without_an_anchor_selects_the_card", () => {
    lib().selectRangeTo(u("c"));
    expect(lib().selection()).toEqual({ units: ["c"], folders: [] });
  });

  it("select_all_takes_everything_visible", () => {
    lib().selectAll();
    expect(lib().selection()).toEqual({ units: ["a", "b", "c", "d"], folders: ["f1", "f2"] });
  });

  it("opening_another_folder_clears", () => {
    lib().toggle(u("a"));
    lib().setOpenFolder("f1");
    expect(lib()).toMatchObject({ openFolderId: "f1", selecting: false });
    expect(lib().units.size).toBe(0);
  });

  it("set_visible_drops_ids_that_left", () => {
    lib().toggle(u("a"));
    lib().toggle(u("d"));
    lib().setVisible([u("a"), u("b")]);
    expect(lib().selection()).toEqual({ units: ["a"], folders: [] });
    expect(lib().anchor).toBeNull(); // the anchor was "d"
  });

  it("done_clears_the_selection", () => {
    lib().toggle(u("a"));
    lib().setSelecting(false);
    expect(lib().selecting).toBe(false);
    expect(lib().selection()).toEqual({ units: [], folders: [] });
  });
});
