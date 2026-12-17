import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation, useNavigate } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bookshelf } from "../../model/types";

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
vi.mock("../../ipc/settings", () => ({ getSettings: vi.fn(), patchSettings: vi.fn(async () => {}) }));

import { useLibraryStore } from "../../stores/library";
import { useNotebookStore } from "../../stores/notebook";
import Home from "../../routes/Home";
import FolderView from "../FolderView";

const stamp = "2026-01-01T00:00:00Z";
const folder = (id: string, title: string, order: number, parentId?: string): Bookshelf => ({
  id, title, order, isExpanded: true, createdAt: stamp, updatedAt: stamp, version: 0, parentId,
});

let nav: ReturnType<typeof useNavigate>;
function Probe() {
  const loc = useLocation();
  nav = useNavigate();
  return <output data-testid="url">{loc.pathname + loc.search}</output>;
}
const url = () => screen.getByTestId("url").textContent;
const renderAt = (entry: string, el: React.ReactNode) =>
  render(
    <MemoryRouter initialEntries={["/", entry]} initialIndex={1}>
      <Probe />
      {el}
    </MemoryRouter>,
  );

beforeEach(() => {
  useLibraryStore.getState().setBusy(false);
  useLibraryStore.getState().setOpenFolder(null);
  useNotebookStore.setState({
    tree: {
      bookshelves: [folder("m", "Maths", 0), folder("p", "Physics", 1), folder("al", "Algebra", 2, "m")],
      units: [],
      sections: [],
      pages: [],
    },
    loaded: true,
  });
});
afterEach(cleanup);

describe("folder navigation in the URL", () => {
  it("opening a folder pushes ?folder= and back returns to the parent, then the root", () => {
    renderAt("/library", <FolderView query="" />);
    fireEvent.click(screen.getByRole("button", { name: "Open folder Maths" }));
    expect(url()).toBe("/library?folder=m");
    expect(useLibraryStore.getState().openFolderId).toBe("m");
    fireEvent.click(screen.getByRole("button", { name: "Open folder Algebra" }));
    expect(url()).toBe("/library?folder=al");
    expect(useLibraryStore.getState().openFolderId).toBe("al");
    act(() => void nav(-1));
    expect(url()).toBe("/library?folder=m");
    expect(screen.getByRole("button", { name: "Open folder Algebra" })).toBeTruthy();
    act(() => void nav(-1));
    expect(url()).toBe("/library");
    expect(useLibraryStore.getState().openFolderId).toBeNull();
    act(() => void nav(1));
    expect(url()).toBe("/library?folder=m");
  });

  it("a stale folder id falls back to the root by replacing the entry", () => {
    renderAt("/library?folder=gone", <FolderView query="" />);
    expect(url()).toBe("/library");
    expect(screen.getByRole("button", { name: "Open folder Maths" })).toBeTruthy();
    act(() => void nav(-1)); // replaced, not pushed: back leaves the Library
    expect(url()).toBe("/");
  });

  it("the Up button opens the parent folder, the root from a top-level folder, and is hidden at the root", () => {
    renderAt("/library?folder=al", <FolderView query="" />);
    fireEvent.click(screen.getByRole("button", { name: "Up one level" }));
    expect(url()).toBe("/library?folder=m");
    fireEvent.click(screen.getByRole("button", { name: "Up one level" }));
    expect(url()).toBe("/library");
    expect(screen.queryByRole("button", { name: "Up one level" })).toBeNull();
  });

  it("does not change folder while a bulk action is busy", () => {
    renderAt("/library", <FolderView query="" />);
    useLibraryStore.getState().setBusy(true);
    fireEvent.click(screen.getByRole("button", { name: "Open folder Maths" }));
    expect(url()).toBe("/library");
  });
});

describe("Home folders", () => {
  it("lists the top-level folders and a click opens the Library on it", () => {
    renderAt("/", <Home />);
    expect(screen.getByRole("heading", { name: "Folders" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Open folder Algebra" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open folder Physics" }));
    expect(url()).toBe("/library?folder=p");
  });

  it("hides the section when there are no folders", () => {
    useNotebookStore.setState({ tree: { bookshelves: [], units: [], sections: [], pages: [] } });
    renderAt("/", <Home />);
    expect(screen.queryByRole("heading", { name: "Folders" })).toBeNull();
  });
});
