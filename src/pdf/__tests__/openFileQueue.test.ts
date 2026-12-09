import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const incoming = vi.hoisted(() => ({ cb: null as ((path: string) => void) | null }));
vi.mock("../../ipc/pdf", () => ({
  takePendingOpenFiles: vi.fn(async () => [] as string[]),
  extractPdfZip: vi.fn(),
  onIncomingFileOpen: vi.fn(async (cb: (path: string) => void) => {
    incoming.cb = cb;
    return () => (incoming.cb = null);
  }),
}));
vi.mock("../import", () => ({ importPdfFromPath: vi.fn(), titleFromPath: (p: string) => p.split("/").pop()!.replace(/\.pdf$/i, "") }));
vi.mock("../importBooks", () => ({
  importPdfAsBook: vi.fn(async () => ({ id: "p" })),
  folderResolver: vi.fn(() => async () => undefined),
  isZipPath: (p: string) => /\.zip$/i.test(p),
  jobsForPaths: vi.fn(async (paths: string[]) => paths.map((path) => ({ path, name: path.split("/").pop()!, dirs: [] }))),
}));

import { usePdfBatchStore } from "../../stores/pdfBatch";
import { importPdfAsBook } from "../importBooks";
import { INCOMING_GROUP_MS, installPdfOpenHandler } from "../openFile";

let detach: (() => void) | null = null;
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  usePdfBatchStore.getState().reset();
});
afterEach(() => {
  detach?.();
  vi.useRealTimers();
});

describe("received files and the real batch store", () => {
  it("a second group arriving during the first batch is imported after its dialog is closed", async () => {
    let release!: (v: unknown) => void;
    vi.mocked(importPdfAsBook).mockImplementationOnce(() => new Promise((r) => (release = r)) as never);
    detach = installPdfOpenHandler(vi.fn());
    await vi.advanceTimersByTimeAsync(0);

    incoming.cb!("C:/in/A.pdf");
    incoming.cb!("C:/in/B.pdf");
    await vi.advanceTimersByTimeAsync(INCOMING_GROUP_MS + 10);
    expect(usePdfBatchStore.getState()).toMatchObject({ open: true, stage: "running", total: 2 });

    incoming.cb!("C:/in/C.pdf");
    incoming.cb!("C:/in/D.pdf");
    await vi.advanceTimersByTimeAsync(INCOMING_GROUP_MS + 10);
    expect(importPdfAsBook).toHaveBeenCalledTimes(1); // the second group waits

    release({ id: "p" });
    await vi.advanceTimersByTimeAsync(0);
    expect(usePdfBatchStore.getState()).toMatchObject({ stage: "done", total: 2, created: 2 });
    expect(importPdfAsBook).toHaveBeenCalledTimes(2);

    usePdfBatchStore.getState().close();
    await vi.advanceTimersByTimeAsync(0);
    expect(importPdfAsBook).toHaveBeenCalledTimes(4);
    expect(vi.mocked(importPdfAsBook).mock.calls.map((c) => c[0])).toEqual(["C:/in/A.pdf", "C:/in/B.pdf", "C:/in/C.pdf", "C:/in/D.pdf"]);
    expect(usePdfBatchStore.getState()).toMatchObject({ open: true, stage: "done", total: 2, created: 2 });
  });
});
