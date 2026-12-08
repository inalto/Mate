// Bulk actions over the Library's selection: move, delete, and what a delete will really remove.
import type { Selection } from "../stores/library";
import { useNotebookStore } from "../stores/notebook";

const store = () => useNotebookStore.getState();

/** The selected folders that still exist, with all their subfolders. */
function folderClosure(sel: Selection): Set<string> {
  const live = new Set(store().tree.bookshelves.map((b) => b.id));
  const out = new Set<string>();
  for (const id of sel.folders) {
    if (live.has(id)) for (const sub of store().folderSubtree(id)) out.add(sub);
  }
  return out;
}

/** Folders that cannot receive the selection: each selected folder and everything below it. */
export function moveDisabledIds(sel: Selection): Set<string> {
  return folderClosure(sel);
}

/** The folder every selected item sits in (null: the root), or undefined when they differ. */
export function commonParent(sel: Selection): string | null | undefined {
  const { units, bookshelves } = store().tree;
  const known = new Set(bookshelves.map((b) => b.id));
  const at = (id: string | undefined) => (id && known.has(id) ? id : null);
  const parents = new Set<string | null>();
  for (const id of sel.units) {
    const u = units.find((x) => x.id === id);
    if (u) parents.add(at(u.bookshelfId));
  }
  for (const id of sel.folders) {
    const b = bookshelves.find((x) => x.id === id);
    if (b) parents.add(at(b.parentId));
  }
  return parents.size === 1 ? [...parents][0] : undefined;
}

/**
 * Move the selected books and folders into `destId` (null: the root), one after another. Items
 * already there and items that no longer exist are skipped; the first failure stops the run.
 */
export async function bulkMove(sel: Selection, destId: string | null): Promise<void> {
  const blocked = moveDisabledIds(sel);
  if (destId !== null && blocked.has(destId)) throw new Error("Cannot move a folder into itself");
  for (const id of sel.units) {
    const u = store().tree.units.find((x) => x.id === id);
    if (u && (u.bookshelfId ?? null) !== destId) await store().moveUnitToBookshelf(id, destId);
  }
  for (const id of sel.folders) {
    const b = store().tree.bookshelves.find((x) => x.id === id);
    if (b && (b.parentId ?? null) !== destId) await store().moveBookshelf(id, destId);
  }
}

/** The books a delete removes: the selected ones and every book inside the selected folders. */
function doomedUnits(sel: Selection): string[] {
  const folders = folderClosure(sel);
  const picked = new Set(sel.units);
  return store()
    .tree.units.filter((u) => picked.has(u.id) || (u.bookshelfId !== undefined && folders.has(u.bookshelfId)))
    .map((u) => u.id);
}

/** How many folders (subfolders included) and books a delete of the selection removes. */
export function deleteCounts(sel: Selection): { folders: number; books: number } {
  return { folders: folderClosure(sel).size, books: doomedUnits(sel).length };
}

/**
 * Move the selection to the trash. The books inside a selected folder go too, each as its own
 * trash entry and before its folder (trashing a folder alone would only unfile them).
 */
export async function bulkTrash(sel: Selection): Promise<void> {
  const live = new Set(store().tree.bookshelves.map((b) => b.id));
  await store().trashMany([
    ...doomedUnits(sel).map((id) => ({ kind: "unit" as const, id })),
    ...sel.folders.filter((id) => live.has(id)).map((id) => ({ kind: "bookshelf" as const, id })),
  ]);
}
