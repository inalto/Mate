import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bookshelf, Unit } from "../../model/types";

vi.mock("../../ipc/notebook", () => ({
  getNotebookTree: vi.fn(),
  upsertBookshelf: vi.fn(async () => {}),
  moveBookshelf: vi.fn(async () => {}),
  upsertUnit: vi.fn(async () => {}),
  upsertSection: vi.fn(async () => {}),
  upsertPage: vi.fn(async () => {}),
  softDeleteEntity: vi.fn(async () => {}),
  restoreEntity: vi.fn(async () => {}),
  listTrash: vi.fn(async () => []),
  purgeEntity: vi.fn(async () => {}),
  purgeTrashOlderThan: vi.fn(async () => 0),
}));
vi.mock("../../ipc/archive", () => ({
  importUnitArchive: vi.fn(),
  exportUnitArchive: vi.fn(),
  exportUnitsToFolder: vi.fn(),
}));
vi.mock("../../pdf/importBooks", () => ({
  pickAndImportPdfBooks: vi.fn(),
  pickAndImportPdfFolder: vi.fn(),
  libraryDestination: vi.fn(() => null),
}));
const navigate = vi.hoisted(() => vi.fn());
vi.mock("react-router", async (orig) => ({ ...(await orig<typeof import("react-router")>()), useNavigate: () => navigate }));
vi.mock("../../ipc/settings", () => ({ getSettings: vi.fn(), patchSettings: vi.fn(async (p: unknown) => p) }));

import { exportUnitsToFolder } from "../../ipc/archive";
import * as ipc from "../../ipc/notebook";
import { setPlatformForTests } from "../../platform";
import { useLibraryStore } from "../../stores/library";
import { useNotebookStore } from "../../stores/notebook";
import { useSettingsStore } from "../../stores/settings";
import Library from "../Library";

const stamp = "2026-01-01T00:00:00Z";
const folder = (id: string, title: string, order: number, parentId?: string): Bookshelf => ({
  id, title, order, isExpanded: true, createdAt: stamp, updatedAt: stamp, version: 0, parentId,
});
const book = (id: string, title: string, orderIndex: number, bookshelfId?: string): Unit => ({
  id, title, isFavourite: false, isExpanded: true, orderIndex, createdAt: stamp, updatedAt: stamp, version: 0, bookshelfId,
});
const tree = () => ({
  bookshelves: [folder("m", "Maths", 0), folder("p", "Physics", 1), folder("al", "Algebra", 2, "m")],
  units: [book("u1", "Alpha", 0), book("u2", "Beta", 1), book("u3", "Gamma", 2), book("u4", "Calculus", 3, "m"), book("u5", "Groups", 4, "al")],
  sections: [],
  pages: [],
});

const setView = (libraryView: string) =>
  useSettingsStore.setState({ settings: { ...useSettingsStore.getState().settings, libraryView } });
const lib = () => useLibraryStore.getState();
const cover = (title: string) => screen.getByRole("button", { name: new RegExp(`^(Open|Open folder|Select) ${title}$`) });
const bar = () => screen.getByRole("toolbar", { name: "Selection" });
const renderLibrary = () =>
  render(
    <MemoryRouter>
      <Library />
    </MemoryRouter>,
  );

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(ipc.getNotebookTree).mockResolvedValue(tree() as never);
  useNotebookStore.setState({ tree: tree(), loaded: true });
  lib().setBusy(false);
  lib().setOpenFolder(null);
  lib().clear();
  setView("shelves");
});
afterEach(() => {
  cleanup();
  setPlatformForTests(false);
});

describe("Library selection", () => {
  it("clicking_a_card_in_selection_mode_selects_instead_of_opening", () => {
    renderLibrary();
    expect(screen.queryByRole("toolbar", { name: "Selection" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Select" }));
    expect(within(bar()).getByText("0 selected")).toBeTruthy();
    fireEvent.click(cover("Maths"));
    fireEvent.click(cover("Alpha"));
    // Still at the root: the folder was selected, not opened.
    expect(screen.getByRole("heading", { name: "Unfiled" })).toBeTruthy();
    expect(navigate).not.toHaveBeenCalled();
    expect(lib().selection()).toEqual({ units: ["u1"], folders: ["m"] });
    expect(within(bar()).getByText("2 selected")).toBeTruthy();
    expect(cover("Alpha").getAttribute("aria-pressed")).toBe("true");
    expect(cover("Beta").getAttribute("aria-pressed")).toBe("false");
    // The per-card menus are away while selecting.
    expect(screen.queryByLabelText("Actions for Alpha")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(lib().selecting).toBe(false);
    expect(screen.getByLabelText("Actions for Alpha")).toBeTruthy();
  });

  it("ctrl_click_starts_selecting", () => {
    renderLibrary();
    fireEvent.click(cover("Beta"), { ctrlKey: true });
    expect(lib().selecting).toBe(true);
    expect(lib().selection()).toEqual({ units: ["u2"], folders: [] });
    expect(navigate).not.toHaveBeenCalled();
  });

  it("shift_click_selects_the_range", () => {
    renderLibrary();
    fireEvent.click(cover("Physics"), { ctrlKey: true });
    fireEvent.click(cover("Beta"), { shiftKey: true });
    // Shown order: Maths, Physics, Alpha, Beta, Gamma.
    expect(lib().selection()).toEqual({ units: ["u1", "u2"], folders: ["p"] });
  });

  it("the_bar_counts_and_disables_actions_when_empty", () => {
    renderLibrary();
    fireEvent.click(screen.getByRole("button", { name: "Select" }));
    const names = ["Move to…", "Export…", "Delete"];
    for (const n of names) expect((within(bar()).getByRole("button", { name: n }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(bar()).getByRole("button", { name: "Select all" }));
    expect(within(bar()).getByText("5 selected")).toBeTruthy();
    for (const n of names) expect((within(bar()).getByRole("button", { name: n }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("delete_confirms_with_real_counts_then_trashes", async () => {
    renderLibrary();
    fireEvent.click(cover("Maths"), { ctrlKey: true });
    fireEvent.click(cover("Alpha"), { ctrlKey: true });
    fireEvent.click(within(bar()).getByRole("button", { name: "Delete" }));
    const dialog = screen.getByRole("alertdialog", { name: "Move to the trash?" });
    // Maths and Algebra; Alpha plus the two books inside them.
    expect(dialog.textContent).toContain("2 folders and 3 books will move to the trash.");
    expect(dialog.textContent).toContain("The books inside the selected folders are deleted too.");
    expect(ipc.softDeleteEntity).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Move to trash" }));
    await waitFor(() => expect(lib().selecting).toBe(false));
    expect(vi.mocked(ipc.softDeleteEntity).mock.calls).toEqual([
      ["unit", "u1"],
      ["unit", "u4"],
      ["unit", "u5"],
      ["bookshelf", "m"],
    ]);
  });

  it("deleting_only_books_does_not_mention_folders", () => {
    renderLibrary();
    fireEvent.click(cover("Alpha"), { ctrlKey: true });
    fireEvent.click(within(bar()).getByRole("button", { name: "Delete" }));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.textContent).toContain("1 book will move to the trash.");
    expect(dialog.textContent).not.toContain("folders");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(lib().selection().units).toEqual(["u1"]); // cancelling keeps the selection
  });

  it("move_offers_no_selected_subtree_and_moves_everything", async () => {
    renderLibrary();
    fireEvent.click(cover("Maths"), { ctrlKey: true });
    fireEvent.click(cover("Beta"), { ctrlKey: true });
    fireEvent.click(within(bar()).getByRole("button", { name: "Move to…" }));
    const dialog = screen.getByRole("dialog", { name: "Move 2 items to…" });
    const option = (name: string) => within(dialog).getByRole("button", { name }) as HTMLButtonElement;
    expect(option("Maths").disabled).toBe(true);
    expect(option("Algebra").disabled).toBe(true);
    expect(option("Unfiled").disabled).toBe(true); // both are at the root already
    fireEvent.click(option("Physics"));
    await waitFor(() => expect(lib().selecting).toBe(false));
    expect(vi.mocked(ipc.moveBookshelf).mock.calls).toEqual([["m", "p"]]);
    expect((vi.mocked(ipc.upsertUnit).mock.calls[0][0] as Unit).bookshelfId).toBe("p");
  });

  it("export_on_mobile_shares_one_zip_and_shows_the_report", async () => {
    setPlatformForTests(true);
    vi.mocked(exportUnitsToFolder).mockResolvedValue({ dir: "maths.zip", written: 2, failed: [] });
    renderLibrary();
    fireEvent.click(screen.getByRole("button", { name: "Select" }));
    fireEvent.click(within(bar()).getByRole("button", { name: "Select all" }));
    fireEvent.click(within(bar()).getByRole("button", { name: "Export…" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Export finished" });
    expect(exportUnitsToFolder).toHaveBeenCalledTimes(1);
    expect(dialog.textContent).toContain("2 books exported to maths.zip.");
    expect(dialog.textContent).not.toContain("Not exported:");
  });

  it("a_mobile_export_that_writes_nothing_keeps_the_selection_and_says_why", async () => {
    setPlatformForTests(true);
    vi.mocked(exportUnitsToFolder).mockRejectedValue("None of the selected books could be exported: Alpha (disk full)");
    renderLibrary();
    fireEvent.click(screen.getByRole("button", { name: "Select" }));
    fireEvent.click(cover("Alpha"));
    fireEvent.click(within(bar()).getByRole("button", { name: "Export…" }));
    await waitFor(() => expect(exportUnitsToFolder).toHaveBeenCalledWith(["u1"], []));
    await waitFor(() => expect(lib().busy).toBe(false));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(lib().selection().units).toEqual(["u1"]);
  });

  it("export_shows_the_report", async () => {
    vi.mocked(exportUnitsToFolder).mockResolvedValue({ dir: "D:\\out", written: 3, failed: [{ title: "Groups", error: "disk full" }] });
    renderLibrary();
    fireEvent.click(cover("Maths"), { ctrlKey: true });
    fireEvent.click(cover("Alpha"), { ctrlKey: true });
    fireEvent.click(within(bar()).getByRole("button", { name: "Export…" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Export finished" });
    expect(exportUnitsToFolder).toHaveBeenCalledWith(["u1"], ["m"]);
    expect(dialog.textContent).toContain("3 books exported to D:\\out.");
    expect(dialog.textContent).toContain("Groups (disk full)");
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(lib().selecting).toBe(false);
  });

  it("the_selection_and_its_report_survive_until_the_export_ends", async () => {
    let finish!: (r: { dir: string; written: number; failed: [] }) => void;
    vi.mocked(exportUnitsToFolder).mockReturnValue(new Promise((res) => (finish = res)));
    renderLibrary();
    fireEvent.click(cover("Alpha"), { ctrlKey: true });
    fireEvent.click(within(bar()).getByRole("button", { name: "Export…" }));
    await waitFor(() => expect(lib().busy).toBe(true));
    // Done is off, and Escape or a view switch does not drop the bar while Mate is writing.
    expect((within(bar()).getByRole("button", { name: "Done" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "A-Z" }));
    expect(lib().selecting).toBe(true);
    finish({ dir: "D:\\out", written: 1, failed: [] });
    const dialog = await screen.findByRole("alertdialog", { name: "Export finished" });
    expect(dialog.textContent).toContain("1 book exported to D:\\out.");
    expect(lib().busy).toBe(false);
  });

  it("escape_in_the_new_folder_field_keeps_the_selection", () => {
    renderLibrary();
    fireEvent.click(cover("Alpha"), { ctrlKey: true });
    fireEvent.click(screen.getByRole("button", { name: "New folder" }));
    fireEvent.keyDown(screen.getByLabelText("New folder name"), { key: "Escape" });
    expect(lib().selection().units).toEqual(["u1"]);
  });

  it("a_cancelled_export_keeps_the_selection", async () => {
    vi.mocked(exportUnitsToFolder).mockResolvedValue(null);
    renderLibrary();
    fireEvent.click(cover("Alpha"), { ctrlKey: true });
    fireEvent.click(within(bar()).getByRole("button", { name: "Export…" }));
    await waitFor(() => expect(exportUnitsToFolder).toHaveBeenCalled());
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(lib().selection().units).toEqual(["u1"]);
  });

  it("escape_leaves_selection_mode", () => {
    renderLibrary();
    fireEvent.click(cover("Alpha"), { ctrlKey: true });
    fireEvent.keyDown(document, { key: "Escape" });
    expect(lib().selecting).toBe(false);
  });

  it("changing_view_clears_the_selection", () => {
    renderLibrary();
    fireEvent.click(cover("Alpha"), { ctrlKey: true });
    fireEvent.click(screen.getByRole("button", { name: "A-Z" }));
    expect(lib().selecting).toBe(false);
    expect(lib().selection()).toEqual({ units: [], folders: [] });
  });

  it("selects_in_the_az_view_too", () => {
    setView("az");
    renderLibrary();
    fireEvent.click(screen.getByRole("button", { name: "Select" }));
    fireEvent.click(within(bar()).getByRole("button", { name: "Select all" }));
    expect(lib().selection().units.sort()).toEqual(["u1", "u2", "u3", "u4", "u5"]);
    expect(lib().selection().folders).toEqual([]);
  });

  it("opening_a_folder_drops_the_selection", () => {
    renderLibrary();
    fireEvent.click(cover("Alpha"), { ctrlKey: true });
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    fireEvent.click(cover("Maths"));
    expect(screen.getByText("Calculus")).toBeTruthy();
    expect(lib().visible.map((i) => i.id)).toEqual(["al", "u4"]);
  });
});
