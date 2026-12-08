// The queue behind "Import PDF…" with several files and "Import folder…": PDFs become books one at
// a time (pdf.js keeps few documents open), with progress, a cancel that lets the current file
// finish, and a report of what was not imported. PdfBatchDialog shows it.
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
  /** Import `jobs` into folder `parentId` (null: the root). Ignored while an import runs. */
  start(jobs: PdfJob[], parentId: string | null): Promise<void>;
  /** Stop after the current file. */
  cancel(): void;
  /** Close the dialog (ignored while an import runs). */
  close(): void;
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

export const usePdfBatchStore = create<PdfBatchState>((set, get) => ({
  ...initial,

  start: async (jobs, parentId) => {
    if (get().open && get().stage === "running") return;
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
    if (get().stage !== "running") set({ ...initial });
  },

  reset: () => set({ ...initial }),
}));
