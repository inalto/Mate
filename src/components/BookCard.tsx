import { CheckCircle, DotsThree } from "@phosphor-icons/react";
import { useRef, useState } from "react";
import { useChromeStore } from "../stores/chrome";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";
import { exportUnitArchive } from "../ipc/archive";
import { thumbnailUrl, useThumbnailsReady } from "../ipc/thumbnails";
import type { Unit } from "../model/types";
import { isMobile } from "../platform";
import { useImportStore } from "../stores/importStore";
import { useLibraryStore } from "../stores/library";
import { useNotebookStore } from "../stores/notebook";
import MoveToFolderDialog from "./MoveToFolderDialog";
import PracticeDialog from "./PracticeDialog";
import ShareDialog from "./ShareDialog";
import { showToast } from "./Toast";
import { useDismiss } from "./useDismiss";

export const COVER_PALETTE = [
  "#4a5d4e",
  "#8c7b6c",
  "#d4a373",
  "#6b8e73",
  "#a69585",
  "#e0b080",
  "#5c6d70",
  "#a37b73",
];

export function coverColor(unit: Unit): string {
  if (unit.color) return unit.color;
  let hash = 0;
  for (const ch of unit.id) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return COVER_PALETTE[hash % COVER_PALETTE.length];
}

type MenuMode = "closed" | "main" | "colour";

/** A book's card. `selectable` (the Library) lets it take part in the multi-selection. */
export default function BookCard({ unit, selectable = false }: { unit: Unit; selectable?: boolean }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const tree = useNotebookStore((s) => s.tree);
  const { rename, setColor, toggleFavourite, moveUnitToBookshelf, trash } = useNotebookStore.getState();
  const thumbsReady = useThumbnailsReady();
  const [menu, setMenu] = useState<MenuMode>("closed");
  const [renaming, setRenaming] = useState(false);
  const [practising, setPractising] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [moving, setMoving] = useState(false);
  const [draft, setDraft] = useState(unit.title);
  // A notebook just created asks for its name at once.
  const renameAsked = useChromeStore((s) => s.renamingUnitId === unit.id);
  const editingTitle = renaming || renameAsked;
  const endRename = () => {
    setRenaming(false);
    if (renameAsked) useChromeStore.getState().setRenamingUnit(null);
  };

  // The cover shows the thumbnail of the book's first page that has one.
  const sectionOrder = new Map(tree.sections.filter((s) => s.unitId === unit.id).map((s) => [s.id, s.orderIndex]));
  const cover = tree.pages
    .filter((p) => sectionOrder.has(p.sectionId) && p.thumbnailVersion > 0)
    .sort((a, b) => sectionOrder.get(a.sectionId)! - sectionOrder.get(b.sectionId)! || a.orderIndex - b.orderIndex)[0];

  const open = () => {
    const sectionIds = tree.sections
      .filter((s) => s.unitId === unit.id)
      .sort((a, b) => a.orderIndex - b.orderIndex)
      .map((s) => s.id);
    for (const sid of sectionIds) {
      const first = tree.pages
        .filter((p) => p.sectionId === sid)
        .sort((a, b) => a.orderIndex - b.orderIndex)[0];
      if (first) {
        navigate(`/edit/${first.id}`);
        return;
      }
    }
  };

  const commitRename = async () => {
    endRename();
    const title = draft.trim();
    if (title && title !== unit.title) await rename("unit", unit.id, title);
    else setDraft(unit.title);
  };

  const exportBook = async () => {
    try {
      const saved = await exportUnitArchive(unit.id);
      // Mobile: the archive went to the share sheet.
      if (saved && isMobile()) showToast(t("export.shared"));
    } catch (err) {
      alert(t("export.failed", { message: err instanceof Error ? err.message : String(err) }));
    }
  };

  const cardRef = useRef<HTMLDivElement>(null);
  useDismiss(cardRef, menu !== "closed", () => setMenu("closed"));
  const selecting = useLibraryStore((s) => selectable && s.selecting);
  const selected = useLibraryStore((s) => selectable && s.units.has(unit.id));

  // Selection mode, Ctrl/Cmd+click and Shift+click select the book instead of opening it.
  const onCover = (e: React.MouseEvent) => {
    const lib = useLibraryStore.getState();
    const item = { kind: "unit" as const, id: unit.id };
    if (selectable && e.shiftKey) lib.selectRangeTo(item);
    else if (selecting || (selectable && (e.ctrlKey || e.metaKey))) lib.toggle(item);
    else open();
  };

  const act = (fn: () => Promise<void>) => async () => {
    setMenu("closed");
    await fn();
  };

  return (
    <div
      ref={cardRef}
      className="book-card"
      data-selected={selected || undefined}
      onContextMenu={(e) => { e.preventDefault(); if (!selecting) setMenu("main"); }}
    >
      <button
        type="button"
        className="book-cover"
        style={{ background: coverColor(unit) }}
        aria-label={t(selecting ? "library.select.toggle" : "library.openBook", { title: unit.title })}
        aria-pressed={selecting ? selected : undefined}
        onClick={onCover}
      >
        {selecting && <CheckCircle className="card-check" size={24} weight={selected ? "fill" : "regular"} aria-hidden />}
        {thumbsReady && cover && (
          <img className="book-cover-thumb" alt="" src={thumbnailUrl(cover.id, cover.thumbnailVersion)} />
        )}
      </button>
      {editingTitle ? (
        <input
          className="input book-title"
          aria-label={t("library.bookTitle")}
          autoFocus
          value={draft}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitRename}
          onKeyDown={(e) => {
            if (e.key === "Enter") void commitRename();
            if (e.key === "Escape") { endRename(); setDraft(unit.title); }
          }}
        />
      ) : (
        <div className="book-title">{unit.title}</div>
      )}
      {!selecting && (
        <button
          type="button"
          className="book-menu-btn"
          aria-label={t("library.bookActions", { title: unit.title })}
          onClick={() => setMenu(menu === "closed" ? "main" : "closed")}
        >
          <DotsThree size={18} weight="bold" />
        </button>
      )}
      {menu !== "closed" && !selecting && (
        <div className="menu" role="menu">
          {menu === "main" && (
            <>
              <button role="menuitem" onClick={() => { setMenu("closed"); setRenaming(true); }}>{t("sidebar.menu.rename")}</button>
              <button role="menuitem" onClick={() => setMenu("colour")}>{t("library.changeColour")}</button>
              <button role="menuitem" onClick={act(() => toggleFavourite("unit", unit.id))}>
                {unit.isFavourite ? t("library.unfavourite") : t("library.favourite")}
              </button>
              <button role="menuitem" onClick={act(async () => setMoving(true))}>{t("library.moveTo")}</button>
              <button role="menuitem" onClick={act(async () => setPractising(true))}>{t("library.practice")}</button>
              <button role="menuitem" onClick={act(async () => navigate(`/recall/${unit.id}`))}>{t("library.recall")}</button>
              <button role="menuitem" onClick={act(exportBook)}>{t("library.exportBook")}</button>
              <button role="menuitem" onClick={act(async () => setSharing(true))}>{t("library.share")}</button>
              <button role="menuitem" onClick={act(() => useImportStore.getState().openDialog({ unitId: unit.id }))}>
                {t("library.importInto")}
              </button>
              <button role="menuitem" onClick={act(() => trash("unit", unit.id))}>{t("common.delete")}</button>
            </>
          )}
          {menu === "colour" && (
            <div className="swatches">
              {COVER_PALETTE.map((c) => (
                <button
                  key={c}
                  type="button"
                  className="swatch"
                  style={{ background: c }}
                  aria-label={t("library.colour", { color: c })}
                  onClick={act(() => setColor("unit", unit.id, c))}
                />
              ))}
            </div>
          )}
        </div>
      )}
      {practising && <PracticeDialog unit={unit} onClose={() => setPractising(false)} />}
      {sharing && <ShareDialog unit={unit} onClose={() => setSharing(false)} />}
      {moving && (
        <MoveToFolderDialog
          title={t("library.moveItemTo", { title: unit.title })}
          currentId={unit.bookshelfId && tree.bookshelves.some((b) => b.id === unit.bookshelfId) ? unit.bookshelfId : null}
          onPick={(folderId) => moveUnitToBookshelf(unit.id, folderId)}
          onClose={() => setMoving(false)}
        />
      )}
    </div>
  );
}
