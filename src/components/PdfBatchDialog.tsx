// Progress and report of a PDF batch import ("Import PDF…" with several files, "Import folder…"):
// how far it is and which file is being read, a Cancel that lets the current file finish, then
// how many books were made and every file that was not imported, with its reason.
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { usePdfBatchStore } from "../stores/pdfBatch";
import { useModal } from "./useModal";

export default function PdfBatchDialog() {
  const { t } = useTranslation();
  const s = usePdfBatchStore();
  const isOpen = s.open;
  const running = s.stage === "running";
  const ref = useRef<HTMLDivElement>(null);
  useModal(isOpen);

  // Focus moves into the dialog when it opens and back to where it came from when it closes.
  useEffect(() => {
    if (!isOpen) return;
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => before?.focus?.();
  }, [isOpen]);
  useEffect(() => {
    if (isOpen) ref.current?.querySelector<HTMLElement>("button:not([disabled])")?.focus();
  }, [isOpen, s.stage]);
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        usePdfBatchStore.getState().close(); // ignored while importing
      } else if (e.key === "Tab") {
        // One or two buttons: keep the focus on them.
        const items = [...(ref.current?.querySelectorAll<HTMLElement>("button:not([disabled])") ?? [])];
        e.preventDefault();
        if (items.length === 0) return;
        const i = items.indexOf(document.activeElement as HTMLElement);
        items[e.shiftKey ? (i <= 0 ? items.length - 1 : i - 1) : i === items.length - 1 ? 0 : i + 1].focus();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [isOpen]);

  if (!isOpen) return null;

  const title = running ? t("pdf.batch.title") : t("pdf.batch.done");
  return (
    <div
      className="backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) s.close();
      }}
    >
      <div ref={ref} className="card dialog" role="dialog" aria-modal="true" aria-label={title}>
        <h2>{title}</h2>
        {running ? (
          <>
            <progress className="batch-progress" value={s.done} max={Math.max(1, s.total)} aria-label={title} />
            <p role="status">
              {t("pdf.batch.progress", { done: Math.min(s.done + 1, s.total), total: s.total })}
              {s.current && <span className="batch-current"> {s.current}</span>}
            </p>
            <div className="dialog-actions">
              {s.cancelling && <span role="status">{t("pdf.batch.cancelling")}</span>}
              <button type="button" className="btn" disabled={s.cancelling} onClick={s.cancel}>
                {t("common.cancel")}
              </button>
            </div>
          </>
        ) : (
          <>
            {s.emptyFolder ? <p>{t("pdf.batch.emptyFolder")}</p> : <p>{t("pdf.batch.created", { count: s.created })}</p>}
            {s.failures.length > 0 && (
              <>
                <h3 className="section-title">{t("pdf.batch.failed")}</h3>
                <ul className="import-files" aria-label={t("pdf.batch.failed")}>
                  {s.failures.map((f, i) => (
                    <li key={`${i}-${f.name}`} className="import-file" data-status="failed">
                      <div>
                        <strong>{f.name}</strong>
                        <div className="field-hint">{f.reason}</div>
                      </div>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {s.notStarted > 0 && <p>{t("pdf.batch.notStarted", { count: s.notStarted })}</p>}
            <div className="dialog-actions">
              <button type="button" className="btn btn-primary" onClick={s.close}>
                {t("common.close")}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
