// What the Library screen shares between its header, its views and its cards: the folder open in
// the Folders view, and the books and folders selected for a bulk action.
import { create } from "zustand";

export type LibraryItem = { kind: "unit" | "bookshelf"; id: string };

/** The selected ids, in the order they are shown. */
export interface Selection {
  units: string[];
  folders: string[];
}

interface LibraryState {
  /** The folder open in the Folders view (null: the root). */
  openFolderId: string | null;
  /** Selection mode: a click on a card toggles it instead of opening it. */
  selecting: boolean;
  units: Set<string>;
  folders: Set<string>;
  /** The card toggled last: where a Shift+click range starts. */
  anchor: LibraryItem | null;
  /** The cards on screen, in order (the views report it). */
  visible: LibraryItem[];
  /** A bulk action is running: the selection (and the bar that reports on it) stays until it ends. */
  busy: boolean;
  setBusy(on: boolean): void;
  /** Opening another folder drops the selection. */
  setOpenFolder(id: string | null): void;
  /** Report the cards on screen; selected ids that are no longer shown are dropped. */
  setVisible(items: LibraryItem[]): void;
  /** Turn selection mode on or off; off clears the selection. */
  setSelecting(on: boolean): void;
  /** Select or unselect one card (turns selection mode on). */
  toggle(item: LibraryItem): void;
  /** Add everything between the anchor and `item`, in the order shown. */
  selectRangeTo(item: LibraryItem): void;
  selectAll(): void;
  /** Leave selection mode with nothing selected. */
  clear(): void;
  selection(): Selection;
}

const same = (a: LibraryItem, b: LibraryItem) => a.kind === b.kind && a.id === b.id;
const none = { selecting: false, units: new Set<string>(), folders: new Set<string>(), anchor: null };

export const useLibraryStore = create<LibraryState>((set, get) => ({
  openFolderId: null,
  ...none,
  visible: [],
  busy: false,
  setBusy: (busy) => set({ busy }),

  setOpenFolder: (id) => {
    if (id === get().openFolderId || get().busy) return;
    set({ openFolderId: id, ...none, units: new Set(), folders: new Set() });
  },

  setVisible: (items) => {
    const { units, folders, anchor } = get();
    const shownUnits = new Set(items.filter((i) => i.kind === "unit").map((i) => i.id));
    const shownFolders = new Set(items.filter((i) => i.kind === "bookshelf").map((i) => i.id));
    const keptUnits = new Set([...units].filter((id) => shownUnits.has(id)));
    const keptFolders = new Set([...folders].filter((id) => shownFolders.has(id)));
    const changed = keptUnits.size !== units.size || keptFolders.size !== folders.size;
    set({
      visible: items,
      ...(changed ? { units: keptUnits, folders: keptFolders } : {}),
      anchor: anchor && items.some((i) => same(i, anchor)) ? anchor : null,
    });
  },

  setSelecting: (on) => (on ? set({ selecting: true }) : get().clear()),

  toggle: (item) => {
    const key = item.kind === "unit" ? "units" : "folders";
    const next = new Set(get()[key]);
    if (!next.delete(item.id)) next.add(item.id);
    set({ selecting: true, anchor: item, [key]: next } as Partial<LibraryState>);
  },

  selectRangeTo: (item) => {
    const { anchor, visible } = get();
    const from = anchor ? visible.findIndex((i) => same(i, anchor)) : -1;
    const to = visible.findIndex((i) => same(i, item));
    if (from < 0 || to < 0) return get().toggle(item);
    const units = new Set(get().units);
    const folders = new Set(get().folders);
    for (const i of visible.slice(Math.min(from, to), Math.max(from, to) + 1)) {
      (i.kind === "unit" ? units : folders).add(i.id);
    }
    set({ selecting: true, units, folders });
  },

  selectAll: () => {
    const { visible } = get();
    set({
      selecting: true,
      units: new Set(visible.filter((i) => i.kind === "unit").map((i) => i.id)),
      folders: new Set(visible.filter((i) => i.kind === "bookshelf").map((i) => i.id)),
    });
  },

  clear: () => {
    if (!get().busy) set({ ...none, units: new Set(), folders: new Set() });
  },

  selection: () => {
    const { visible, units, folders } = get();
    return {
      units: visible.filter((i) => i.kind === "unit" && units.has(i.id)).map((i) => i.id),
      folders: visible.filter((i) => i.kind === "bookshelf" && folders.has(i.id)).map((i) => i.id),
    };
  },
}));
