// The queue behind "Import PDF…" with several files and "Import folder…": PDFs become books one at
// a time (pdf.js keeps few documents open), with progress, a cancel that lets the current file
// finish, and a report of what was not imported. PdfBatchDialog shows it. A `start` while a batch
// runs or its dialog is still open is queued, never dropped: it begins when the dialog is closed.
import { create } from "zustand";
import { folderResolver, importPdfAsBook } from "../pdf/importBooks";

export interface PdfJob {
  path: string;
  /** The book's name. */
  name: string;
  /** Library folders to create or reuse under the destination, outermost first. */
  dirs: string[];
}

export interface PdfBatchFailure {
  name: string;
  reason: string;
}

interface PdfBatchState {
  open: boolean;
  stage: "running" | "done";
  total: number;
  done: number;
  /** Name of the file being imported. */
  current: string;
  created: number;
  failures: PdfBatchFailure[];
  /** Files left untouched by Cancel. */
  notStarted: number;
  cancelling: boolean;
  /** The picked folder held no PDF. */
  emptyFolder: boolean;
  /**
   * Import `jobs` into folder `parentId` (null: the root). While a batch runs or its dialog is open
   * the request is queued (merged with the last queued one for the same folder) and begins once the
   * dialog is closed; the promise then resolves at once.
   */
  start(jobs: PdfJob[], parentId: string | null): Promise<void>;
  /** Stop after the current file. */
  cancel(): void;
  /** Close the dialog (ignored while an import runs) and begin the next queued request, if any. */
  close(): void;
  /** Back to idle; queued requests are dropped. */
  reset(): void;
}

const initial = {
  open: false,
  stage: "done" as const,
  total: 0,
  done: 0,
  current: "",
  created: 0,
  failures: [] as PdfBatchFailure[],
  notStarted: 0,
  cancelling: false,
  emptyFolder: false,
};

interface QueuedBatch {
  jobs: PdfJob[];
  parentId: string | null;
}
let queued: QueuedBatch[] = [];

export const usePdfBatchStore = create<PdfBatchState>((set, get) => ({
  ...initial,

  start: async (jobs, parentId) => {
    if (get().open) {
      if (jobs.length === 0) return;
      const last = queued[queued.length - 1];
      if (last && last.parentId === parentId) last.jobs = [...last.jobs, ...jobs];
      else queued.push({ jobs: [...jobs], parentId });
      return;
    }
    if (jobs.length === 0) {
      set({ ...initial, open: true, emptyFolder: true });
      return;
    }
    set({ ...initial, open: true, stage: "running", total: jobs.length, current: jobs[0].name });
    const folderFor = folderResolver(parentId);
    let created = 0;
    const failures: PdfBatchFailure[] = [];
    let index = 0;
    for (; index < jobs.length; index++) {
      if (get().cancelling) break;
      const job = jobs[index];
      set({ current: job.name });
      try {
        await importPdfAsBook(job.path, { title: job.name, folder: () => folderFor(job.dirs) });
        created += 1;
      } catch (err) {
        failures.push({ name: job.name, reason: err instanceof Error ? err.message : String(err) });
      }
      set({ done: index + 1, created, failures: [...failures] });
    }
    set({ stage: "done", notStarted: jobs.length - index, cancelling: false, current: "" });
  },

  cancel: () => {
    if (get().stage === "running") set({ cancelling: true });
  },

  close: () => {
    if (get().stage === "running") return;
    set({ ...initial });
    const next = queued.shift();
    if (next) void get().start(next.jobs, next.parentId);
  },

  reset: () => {
    queued = [];
    set({ ...initial });
  },
}));
