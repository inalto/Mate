import { ArrowUp, Plus } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { useChromeStore } from "../stores/chrome";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router";
import type { Unit } from "../model/types";
import { useLibraryStore, type LibraryItem } from "../stores/library";
import { useNotebookStore } from "../stores/notebook";
import BookCard from "./BookCard";
import FolderCard from "./FolderCard";

/** Breadcrumb levels shown before the rest collapses into "…". */
const CRUMB_LEVELS = 3;

/**
 * The Library's Folders view, browsed like a file manager: a breadcrumb, the current folder's
 * subfolders, then its books. The root holds the top-level folders and the unfiled books.
 */
export default function FolderView({ query }: { query: string }) {
  const { t } = useTranslation();
  useNotebookStore((s) => s.tree); // subscribe: the selectors below read the same tree
  const store = useNotebookStore.getState();
  const loaded = useNotebookStore((s) => s.loaded);
  const busy = useLibraryStore((s) => s.busy);
  // The open folder lives in the URL (`?folder=<id>`), so back/forward walk the folder levels.
  const [params, setParams] = useSearchParams();
  const urlId = params.get("folder");
  // While a bulk action runs the view stays on the folder it started in, whatever history does.
  const heldId = useLibraryStore((s) => s.openFolderId);
  const openId = busy ? heldId : urlId;
  const setOpenId = (id: string | null) => {
    if (useLibraryStore.getState().busy || id === openId) return; // nothing changes during a bulk action
    const next = new URLSearchParams(params);
    if (id) next.set("folder", id);
    else next.delete("folder");
    setParams(next); // pushes a history entry
  };
  const [newFolder, setNewFolder] = useState<string | null>(null);

  // A folder that left the tree (trashed in another window, say) falls back to the root.
  const path = store.folderPath(openId);
  const current = path.length > 0 ? path[path.length - 1].id : null;
  const folders = store.childFolders(current);
  const needle = query.trim().toLowerCase();
  const books = store.unitsInFolder(current).filter((u: Unit) => u.title.toLowerCase().includes(needle));
  const shown = path.slice(-CRUMB_LEVELS);
  const parentId = path.length > 1 ? path[path.length - 2].id : null;

  // Keep the store (read by the selection bar and the import destination) in step with the URL.
  // Back/Forward during a bulk action: when it ends, the URL returns (replace) to the folder the
  // action ran in, so the selection bar and its report stay visible where the user acted.
  const heldRef = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (busy) {
      if (heldRef.current === undefined) heldRef.current = useLibraryStore.getState().openFolderId;
      return;
    }
    const held = heldRef.current;
    heldRef.current = undefined;
    if (held !== undefined && urlId !== held) {
      const next = new URLSearchParams(params);
      if (held) next.set("folder", held);
      else next.delete("folder");
      setParams(next, { replace: true });
      return;
    }
    useLibraryStore.getState().setOpenFolder(current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, busy, urlId]);
  // A folder id that no longer exists falls back to the root, replacing the entry.
  useEffect(() => {
    if (!loaded || !openId || path.length > 0 || busy) return;
    const next = new URLSearchParams(params);
    next.delete("folder");
    setParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, openId, path.length, busy]);

  // The selection works on what is shown, folders first.
  const items: LibraryItem[] = [
    ...folders.map((f) => ({ kind: "bookshelf" as const, id: f.id })),
    ...books.map((u) => ({ kind: "unit" as const, id: u.id })),
  ];
  const shownKey = items.map((i) => i.kind[0] + i.id).join("|");
  useEffect(() => {
    useLibraryStore.getState().setVisible(items);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownKey]);

  const createFolder = (title: string) => {
    void store.createBookshelf(title, current ?? undefined);
    setNewFolder(null);
  };

  return (
    <>
      <div className="screen-header folder-header">
        {current !== null && (
          <button
            type="button"
            className="icon-btn"
            aria-label={t("library.up")}
            title={t("library.up")}
            onClick={() => setOpenId(parentId)}
          >
            <ArrowUp size={18} />
          </button>
        )}
        <nav className="breadcrumb" aria-label={t("library.breadcrumb")}>
          <ol>
            <li>
              {current === null ? (
                <span aria-current="page">{t("library.folders")}</span>
              ) : (
                <button type="button" className="crumb" onClick={() => setOpenId(null)}>
                  {t("library.folders")}
                </button>
              )}
            </li>
            {path.length > shown.length && (
              <li>
                <span className="crumb-sep" aria-hidden>›</span>
                <span>…</span>
              </li>
            )}
            {shown.map((f) => (
              <li key={f.id}>
                <span className="crumb-sep" aria-hidden>›</span>
                {f.id === current ? (
                  <span aria-current="page">{f.title}</span>
                ) : (
                  <button type="button" className="crumb" onClick={() => setOpenId(f.id)}>
                    {f.title}
                  </button>
                )}
              </li>
            ))}
          </ol>
        </nav>
        {newFolder === null ? (
          <button type="button" className="btn" onClick={() => setNewFolder("")}>
            {t("library.newFolder")}
          </button>
        ) : (
          <input
            className="input"
            aria-label={t("library.newFolderName")}
            placeholder={t("library.folderName")}
            autoFocus
            value={newFolder}
            onChange={(e) => setNewFolder(e.target.value)}
            onBlur={() => setNewFolder(null)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setNewFolder(null);
              if (e.key === "Enter" && newFolder.trim()) createFolder(newFolder.trim());
            }}
          />
        )}
      </div>

      {folders.length > 0 && (
        <div className="grid">
          {folders.map((f) => (
            <FolderCard key={f.id} folder={f} onOpen={() => setOpenId(f.id)} />
          ))}
        </div>
      )}
      {current === null && <h2 className="section-title">{t("library.unfiled")}</h2>}
      {current !== null && folders.length === 0 && books.length === 0 && needle === "" && (
        <p className="muted">{t("library.emptyFolder")}</p>
      )}
      <div className="grid">
        {books.map((u) => (
          <BookCard key={u.id} unit={u} selectable />
        ))}
        <button
          type="button"
          className="new-tile"
          onClick={() => void store.createUnit(t("common.untitledBook"), current ?? undefined).then((u) => useChromeStore.getState().setRenamingUnit(u.id))}
        >
          <Plus size={28} />
          <span>{t("home.newBook")}</span>
        </button>
      </div>
    </>
  );
}
