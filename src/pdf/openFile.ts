// The `.pdf`/`.zip` file association and the share sheet: the files the app was started with (once)
// and files opened while it runs (`incoming-file-open`) are collected until no new one has arrived
// for INCOMING_GROUP_MS, then handled as one group, groups strictly one after another. A lone PDF is
// imported as a page in the default section and opened; anything else (several PDFs, or a zip)
// becomes one book per PDF through the batch queue, at the Library root (a zip's folders mirrored).
// While a batch runs or its dialog is open, even a lone PDF goes through that queue, which holds
// the request until the dialog is closed.
import { onIncomingFileOpen, takePendingOpenFiles } from "../ipc/pdf";
import { usePdfBatchStore } from "../stores/pdfBatch";
import { importPdfFromPath, titleFromPath } from "./import";
import { isZipPath, jobsForPaths } from "./importBooks";

/** Quiet time after the last received file before the group is handled (files arrive a moment apart). */
export const INCOMING_GROUP_MS = 1200;

/** Start handling opened files; `open` shows the new page of a lone PDF. Returns a detach function. */
export function installPdfOpenHandler(open: (pageId: string) => void): () => void {
  let detached = false;
  let unlisten: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let buffer: string[] = [];
  let chain: Promise<void> = Promise.resolve();

  const handleGroup = async (group: string[]) => {
    if (detached) return;
    const batch = usePdfBatchStore.getState();
    if (group.length === 1 && !isZipPath(group[0])) {
      if (batch.open) {
        await batch.start([{ path: group[0], name: titleFromPath(group[0]), dirs: [] }], null);
        return;
      }
      const page = await importPdfFromPath(group[0]);
      if (page && !detached) open(page.id);
      return;
    }
    const jobs = await jobsForPaths(group);
    if (jobs.length > 0 && !detached) await usePdfBatchStore.getState().start(jobs, null);
  };

  const flush = () => {
    timer = null;
    const group = [...new Set(buffer)];
    buffer = [];
    if (detached || group.length === 0) return;
    chain = chain.then(() => handleGroup(group)).catch(() => {});
  };

  const receive = (paths: string[]) => {
    if (detached || paths.length === 0) return;
    buffer.push(...paths);
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, INCOMING_GROUP_MS);
  };

  // Listen first: a file opened after the pending ones were taken is emitted, never parked.
  void onIncomingFileOpen((path) => receive([path]))
    .then((fn) => (detached ? fn() : (unlisten = fn)))
    .catch(() => {})
    .then(() => (detached ? [] : takePendingOpenFiles()))
    .then((paths) => receive(paths))
    .catch(() => {});

  return () => {
    detached = true;
    unlisten?.();
    if (timer) clearTimeout(timer);
    timer = null;
    buffer = [];
  };
}
