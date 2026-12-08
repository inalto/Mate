import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Bookshelf, Unit } from "../../model/types";

vi.mock("../../ipc/notebook", () => ({
  getNotebookTree: vi.fn(async () => ({ bookshelves: [], units: [], sections: [], pages: [] })),
  upsertBookshelf: vi.fn(async () => {}),
  moveBookshelf: vi.fn(async () => {}),
  upsertUnit: vi.fn(async () => {}),
  softDeleteEntity: vi.fn(async () => {}),
  listTrash: vi.fn(async () => []),
}));
vi.mock("../../ipc/settings", () => ({ getSettings: vi.fn(), patchSettings: vi.fn(async () => {}) }));

import * as ipc from "../../ipc/notebook";
import { useNotebookStore } from "../../stores/notebook";
import { bulkMove, bulkTrash, commonParent, deleteCounts, moveDisabledIds } from "../bulk";

const stamp = "2026-01-01T00:00:00Z";
const folder = (id: string, title: string, order: number, parentId?: string): Bookshelf => ({
  id, title, order, isExpanded: true, createdAt: stamp, updatedAt: stamp, version: 0, parentId,
});
const book = (id: string, title: string, bookshelfId?: string): Unit => ({
  id, title, isFavourite: false, isExpanded: true, orderIndex: 0, createdAt: stamp, updatedAt: stamp, version: 0, bookshelfId,
});

beforeEach(() => {
  vi.clearAllMocks();
  // Maths > Algebra > Linear > Matrices > Eigen; Physics at the root.
  useNotebookStore.setState({
    tree: {
      bookshelves: [
        folder("m", "Maths", 0),
        folder("p", "Physics", 1),
        folder("al", "Algebra", 2, "m"),
        folder("li", "Linear", 3, "al"),
        folder("ma", "Matrices", 4, "li"),
        folder("ei", "Eigen", 5, "ma"),
      ],
      units: [book("u1", "Loose notes"), book("u2", "Calculus", "m"), book("u3", "Optics", "p"), book("u4", "Deep", "ei")],
      sections: [],
      pages: [],
    },
    loaded: true,
  });
});

describe("bulk move", () => {
  it("move_skips_items_already_there_and_missing_ids", async () => {
    await bulkMove({ units: ["u1", "u3", "gone"], folders: ["m", "nope"] }, "p");
    // u3 is already in Physics; u1 and Maths move.
    expect(vi.mocked(ipc.upsertUnit).mock.calls.map((c) => [(c[0] as Unit).id, (c[0] as Unit).bookshelfId])).toEqual([["u1", "p"]]);
    expect(vi.mocked(ipc.moveBookshelf).mock.calls).toEqual([["m", "p"]]);
  });

  it("move_to_the_root_unfiles", async () => {
    await bulkMove({ units: ["u2"], folders: ["al"] }, null);
    expect((vi.mocked(ipc.upsertUnit).mock.calls[0][0] as Unit).bookshelfId).toBeUndefined();
    expect(vi.mocked(ipc.moveBookshelf).mock.calls).toEqual([["al", null]]);
  });

  it("move_disabled_ids_cover_selected_subtrees", () => {
    expect([...moveDisabledIds({ units: ["u1"], folders: ["al", "p", "nope"] })].sort()).toEqual(["al", "ei", "li", "ma", "p"]);
  });

  it("refuses_a_destination_inside_the_selection", async () => {
    await expect(bulkMove({ units: [], folders: ["m"] }, "li")).rejects.toThrow();
    expect(ipc.moveBookshelf).not.toHaveBeenCalled();
  });

  it("common_parent_is_undefined_when_items_differ", () => {
    expect(commonParent({ units: ["u1"], folders: ["m", "p"] })).toBeNull();
    expect(commonParent({ units: ["u2"], folders: ["al"] })).toBe("m");
    expect(commonParent({ units: ["u1", "u2"], folders: [] })).toBeUndefined();
  });
});

describe("bulk delete", () => {
  it("delete_counts_include_books_below_selected_folders", () => {
    expect(deleteCounts({ units: [], folders: ["m"] })).toEqual({ folders: 5, books: 2 });
    expect(deleteCounts({ units: ["u1", "u2"], folders: ["m"] })).toEqual({ folders: 5, books: 3 });
    expect(deleteCounts({ units: ["u3", "gone"], folders: [] })).toEqual({ folders: 0, books: 1 });
  });

  it("trash_sends_books_before_their_folders", async () => {
    await bulkTrash({ units: ["u1"], folders: ["m", "nope"] });
    expect(vi.mocked(ipc.softDeleteEntity).mock.calls).toEqual([
      ["unit", "u1"],
      ["unit", "u2"],
      ["unit", "u4"],
      ["bookshelf", "m"],
    ]);
  });

  it("trash_reloads_once", async () => {
    await bulkTrash({ units: ["u1", "u3"], folders: [] });
    expect(ipc.getNotebookTree).toHaveBeenCalledTimes(1);
    expect(ipc.listTrash).toHaveBeenCalledTimes(1);
  });

  it("a_failed_delete_still_reloads", async () => {
    vi.mocked(ipc.softDeleteEntity).mockRejectedValueOnce(new Error("locked"));
    await expect(bulkTrash({ units: ["u1"], folders: [] })).rejects.toThrow("locked");
    expect(ipc.getNotebookTree).toHaveBeenCalledTimes(1);
  });
});
