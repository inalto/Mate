import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bookshelf, Unit } from "../../model/types";

vi.mock("../../ipc/notebook", () => ({
  getNotebookTree: vi.fn(async () => ({ bookshelves: [], units: [], sections: [], pages: [] })),
  upsertBookshelf: vi.fn(async () => {}),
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
vi.mock("../../ipc/settings", () => ({ getSettings: vi.fn(), patchSettings: vi.fn(async (p: unknown) => p) }));

import { useLibraryStore } from "../../stores/library";
import { useNotebookStore } from "../../stores/notebook";
import { useSettingsStore } from "../../stores/settings";
import Home from "../Home";
import Library from "../Library";

const stamp = "2026-01-01T00:00:00Z";
const folder = (id: string, title: string, order: number, parentId?: string): Bookshelf => ({
  id, title, order, isExpanded: true, createdAt: stamp, updatedAt: stamp, version: 0, parentId,
});
const book = (id: string, title: string, bookshelfId?: string): Unit => ({
  id, title, isFavourite: false, isExpanded: true, orderIndex: 0, createdAt: stamp, updatedAt: stamp, version: 0, bookshelfId,
});

let nav: ReturnType<typeof useNavigate>;
function Probe() {
  const loc = useLocation();
  nav = useNavigate();
  return <output data-testid="url">{loc.pathname + loc.search}</output>;
}
const url = () => screen.getByTestId("url").textContent;
const lib = () => useLibraryStore.getState();
const renderApp = (entries: string[], index = entries.length - 1) =>
  render(
    <MemoryRouter initialEntries={entries} initialIndex={index}>
      <Probe />
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/library" element={<Library />} />
      </Routes>
    </MemoryRouter>,
  );

beforeEach(() => {
  lib().setBusy(false);
  lib().setOpenFolder(null);
  lib().clear();
  useSettingsStore.setState({ settings: { ...useSettingsStore.getState().settings, libraryView: "recent" } });
  useNotebookStore.setState({
    tree: {
      bookshelves: [folder("m", "Maths", 0), folder("p", "Physics", 1)],
      units: [book("u1", "Loose notes"), book("u4", "Calculus", "m")],
      sections: [],
      pages: [],
    },
    loaded: true,
  });
});
afterEach(cleanup);

describe("Library opened on a folder", () => {
  it("a Home folder click shows that folder even with the default Recent view", () => {
    renderApp(["/"]);
    fireEvent.click(screen.getByRole("button", { name: "Open folder Maths" }));
    expect(url()).toBe("/library?folder=m");
    expect(screen.getByText("Calculus")).toBeTruthy();
    expect(screen.queryByText("Loose notes")).toBeNull();
    expect(screen.getByRole("button", { name: "Up one level" })).toBeTruthy();
    expect(useSettingsStore.getState().settings.libraryView).toBe("shelves");
  });

  it("switching to another view by hand drops the folder param", () => {
    renderApp(["/library?folder=m"]);
    fireEvent.click(screen.getByRole("button", { name: "A-Z" }));
    expect(url()).toBe("/library");
    expect(screen.getByText("Loose notes")).toBeTruthy();
    expect(screen.getByText("Calculus")).toBeTruthy();
    expect(useSettingsStore.getState().settings.libraryView).toBe("az");
  });
});

describe("Back/Forward during a bulk action", () => {
  it("keeps the view and selection, then returns the URL to the folder the action ran in", () => {
    renderApp(["/library", "/library?folder=m"]);
    expect(lib().openFolderId).toBe("m");
    act(() => lib().toggle({ kind: "unit", id: "u4" }));
    expect(lib().selection().units).toEqual(["u4"]);
    act(() => lib().setBusy(true));
    act(() => void nav(-1));
    expect(url()).toBe("/library");
    expect(lib().openFolderId).toBe("m");
    expect(lib().selection().units).toEqual(["u4"]);
    expect(lib().selecting).toBe(true);
    expect(screen.getByText("Calculus")).toBeTruthy();
    expect(screen.queryByText("Loose notes")).toBeNull();
    act(() => lib().setBusy(false));
    expect(url()).toBe("/library?folder=m");
    expect(lib().openFolderId).toBe("m");
    expect(lib().selecting).toBe(true);
    expect(screen.getByText("Calculus")).toBeTruthy();
  });
});
