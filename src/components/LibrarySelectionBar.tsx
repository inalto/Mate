// The bar shown while books and folders are being selected in the Library: how many are selected,
// Select all, and the bulk actions (Move to…, Export…, Delete) with their dialogs. Export writes
// one .mate per book into a picked folder on desktop, and one shared .zip of them on mobile.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { exportUnitsToFolder, type BulkExportReport } from "../ipc/archive";
import { bulkMove, bulkTrash, commonParent, deleteCounts, moveDisabledIds } from "../library/bulk";
import { useLibraryStore } from "../stores/library";
import ConfirmDialog from "./ConfirmDialog";
import MoveToFolderDialog from "./MoveToFolderDialog";
import { showToast } from "./Toast";

const message = (err: unknown): string => (typeof err === "string" ? err : err instanceof Error ? err.message : String(err));

export default function LibrarySelectionBar() {
  const { t, i18n } = useTranslation();
  const count = useLibraryStore((s) => s.units.size + s.folders.size);
  const total = useLibraryStore((s) => s.visible.length);
  const { selection, selectAll, clear } = useLibraryStore.getState();
  const [moving, setMoving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const busy = useLibraryStore((s) => s.busy);
  const setBusy = useLibraryStore.getState().setBusy;
  const [report, setReport] = useState<BulkExportReport | null>(null);
  const none = count === 0;

  const exportAll = async () => {
    const sel = selection();
    setBusy(true);
    try {
      const done = await exportUnitsToFolder(sel.units, sel.folders);
      if (done) setReport(done);
    } catch (err) {
      showToast(t("export.failed", { message: message(err) }));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    const sel = selection();
    setDeleting(false);
    setBusy(true);
    try {
      await bulkTrash(sel);
      setBusy(false);
      clear();
    } catch (err) {
      showToast(message(err));
    } finally {
      setBusy(false);
    }
  };

  const sel = moving || deleting ? selection() : null;
  const counts = deleting && sel ? deleteCounts(sel) : null;
  const what = counts
    ? new Intl.ListFormat(i18n.language, { type: "conjunction" }).format(
        [
          counts.folders > 0 ? t("library.select.deleteFolders", { count: counts.folders }) : "",
          counts.books > 0 ? t("library.select.deleteBooks", { count: counts.books }) : "",
        ].filter(Boolean),
      )
    : "";

  return (
    <>
      <div className="library-selection-bar" role="toolbar" aria-label={t("library.select.bar")}>
        <span className="selection-count" role="status">{t("library.select.count", { count })}</span>
        <button type="button" className="btn" disabled={total === 0 || count === total} onClick={selectAll}>
          {t("library.select.all")}
        </button>
        <span className="selection-gap" />
        <button type="button" className="btn" disabled={none || busy} onClick={() => setMoving(true)}>
          {t("library.moveTo")}
        </button>
        <button type="button" className="btn" disabled={none || busy} onClick={() => void exportAll()}>
          {t("library.select.export")}
        </button>
        <button type="button" className="btn" disabled={none || busy} onClick={() => setDeleting(true)}>
          {t("common.delete")}
        </button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={clear}>
          {t("library.select.done")}
        </button>
      </div>
      {moving && sel && (
        <MoveToFolderDialog
          title={t("library.select.moveTitle", { count })}
          currentId={commonParent(sel)}
          disabledIds={moveDisabledIds(sel)}
          onPick={async (folderId) => {
            await bulkMove(sel, folderId);
            clear();
          }}
          onClose={() => setMoving(false)}
        />
      )}
      {deleting && counts && (
        <ConfirmDialog
          title={t("library.select.deleteTitle")}
          confirmLabel={t("library.select.deleteConfirm")}
          onConfirm={() => void remove()}
          onCancel={() => setDeleting(false)}
        >
          {t("library.select.deleteBody", { what, count: counts.folders + counts.books })}
          {counts.folders > 0 && <> {t("library.select.deleteFolderNote")}</>}
        </ConfirmDialog>
      )}
      {report && (
        <ConfirmDialog
          title={t("library.select.exportTitle")}
          confirmLabel={t("common.close")}
          confirmOnly
          onConfirm={() => {
            setReport(null);
            clear();
          }}
          onCancel={() => {
            setReport(null);
            clear();
          }}
        >
          {t("library.select.exported", { count: report.written, dir: report.dir })}
          {report.failed.length > 0 && (
            <>
              {" "}
              {t("library.select.exportFailed")} {report.failed.map((f) => `${f.title} (${f.error})`).join("; ")}
            </>
          )}
        </ConfirmDialog>
      )}
    </>
  );
}
