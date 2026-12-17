import { Plus } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { useChromeStore } from "../stores/chrome";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router";
import BookCard from "../components/BookCard";
import { importUnitArchive } from "../ipc/archive";
import type { Unit } from "../model/types";
import FolderView from "../components/FolderView";
import LibrarySelectionBar from "../components/LibrarySelectionBar";
import { useImportStore } from "../stores/importStore";
import { libraryDestination, pickAndImportPdfBooks, pickAndImportPdfFolder } from "../pdf/importBooks";
import { isMobile } from "../platform";
import { useLibraryStore } from "../stores/library";
import { useNotebookStore } from "../stores/notebook";
import { useSettingsStore } from "../stores/settings";

type View = "recent" | "az" | "shelves";

export default function Library() {
  const { t } = useTranslation();
  const tree = useNotebookStore((s) => s.tree);
  const libraryView = useSettingsStore((s) => s.settings.libraryView);
  // A `?folder=` in the URL means the Folders view (Home links straight into a folder).
  const [params, setParams] = useSearchParams();
  const folderParam = params.get("folder") !== null;
  const view: View = folderParam
    ? "shelves"
    : libraryView === "az" || libraryView === "shelves" ? libraryView : "recent";
  // Persist the switch when the param appears only: router updates are deferred, so a hand-picked
  // view must not be overridden while the param is still on its way out.
  useEffect(() => {
    const st = useSettingsStore.getState();
    if (folderParam && st.settings.libraryView !== "shelves") void st.update({ libraryView: "shelves" });
  }, [folderParam]);
  const setView = (v: View) => {
    useLibraryStore.getState().clear(); // a selection belongs to the view it was made in
    if (v !== "shelves" && folderParam) {
      const next = new URLSearchParams(params);
      next.delete("folder"); // the URL and the view never disagree
      setParams(next, { replace: true });
    }
    void useSettingsStore.getState().update({ libraryView: v });
  };
  const selecting = useLibraryStore((s) => s.selecting);
  const [query, setQuery] = useState("");

  // Reading `tree` above subscribes us; selectors read the same state.
  const store = useNotebookStore.getState();
  const match = (u: Unit) => u.title.toLowerCase().includes(query.trim().toLowerCase());
  const empty = tree.units.length === 0;

  const newBook = () => {
    // The new notebook's card opens its title for editing.
    void store.createUnit(t("common.untitledBook")).then((u) => useChromeStore.getState().setRenamingUnit(u.id));
  };
  const importBook = async () => {
    try {
      const report = await importUnitArchive();
      if (!report) return;
      await store.load();
      const counts = { pages: report.pages, elements: report.elements, skipped: report.skipped };
      alert(report.skipped > 0 ? t("library.importedSkipped", counts) : t("library.imported", counts));
    } catch (err) {
      alert(t("library.importFailed", { message: err instanceof Error ? err.message : String(err) }));
    }
  };

  // Recent and A–Z report the books they show (the Folders view reports its own cards).
  const listed = view === "recent" ? store.unitsByRecent().filter(match) : view === "az" ? store.unitsAZ().filter(match) : null;
  const shownKey = listed ? listed.map((u) => u.id).join("|") : null;
  useEffect(() => {
    if (listed) useLibraryStore.getState().setVisible(listed.map((u) => ({ kind: "unit" as const, id: u.id })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownKey]);
  // Escape leaves selection mode (unless a dialog is open: it takes the key itself); so does leaving the Library.
  useEffect(() => {
    if (!selecting) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.target instanceof HTMLInputElement) return; // an input cancels its own edit
      if (!document.querySelector('[role="dialog"], [role="alertdialog"]')) useLibraryStore.getState().clear();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [selecting]);
  useEffect(() => () => useLibraryStore.getState().clear(), []);
  const tile = (
    <button type="button" className="new-tile" onClick={newBook}>
      <Plus size={28} />
      <span>{t("home.newBook")}</span>
    </button>
  );

  const grid = (units: Unit[]) => (
    <div className="grid">
      {units.filter(match).map((u) => (
        <BookCard key={u.id} unit={u} selectable />
      ))}
      {tile}
    </div>
  );

  return (
    <div className="screen">
      <div className="screen-header">
        <h1>{t("nav.library")}</h1>
        <input
          className="input"
          type="search"
          placeholder={t("library.search")}
          aria-label={t("library.search")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button type="button" className="btn" onClick={() => void importBook()}>{t("library.importBook")}</button>
        <button type="button" className="btn" onClick={() => void pickAndImportPdfBooks(libraryDestination())}>{t("home.importPdf")}</button>
        {!isMobile() && (
          <button type="button" className="btn" onClick={() => void pickAndImportPdfFolder(libraryDestination())}>
            {t("library.importFolder")}
          </button>
        )}
        <button type="button" className="btn" onClick={() => void useImportStore.getState().openDialog()}>
          {t("topbar.importNotes")}
        </button>
        {!empty && (
          <button type="button" className="btn" aria-pressed={selecting} onClick={() => useLibraryStore.getState().setSelecting(!selecting)}>
            {t("library.select.start")}
          </button>
        )}
        <div className="segmented" role="group" aria-label={t("library.sort")}>
          <button aria-pressed={view === "recent"} onClick={() => setView("recent")}>{t("settings.general.libraryView.recent")}</button>
          <button aria-pressed={view === "az"} onClick={() => setView("az")}>{t("library.az")}</button>
          <button aria-pressed={view === "shelves"} onClick={() => setView("shelves")}>{t("settings.general.libraryView.shelves")}</button>
        </div>
      </div>

      {empty && (
        <div className="empty-state">
          <h2>{t("home.noBooks")}</h2>
          <p>{t("library.emptyHint")}</p>
        </div>
      )}
      {!empty && query.trim() !== "" && tree.units.filter(match).length === 0 && (
        <div className="empty-state">
          <h2>{t("library.noneFound")}</h2>
          <button type="button" className="btn" onClick={() => setQuery("")}>
            {t("library.clearSearch")}
          </button>
        </div>
      )}

      {view === "recent" && grid(store.unitsByRecent())}
      {view === "az" && grid(store.unitsAZ())}
      {/* The stored view key stays "shelves" (settings compatibility); the view shows folders. */}
      {view === "shelves" && <FolderView query={query} />}
      {selecting && <LibrarySelectionBar />}
    </div>
  );
}
