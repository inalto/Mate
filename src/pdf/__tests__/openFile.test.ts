import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(async () => null) }));
vi.mock("../../ipc/notebook", () => ({
  getNotebookTree: vi.fn(async () => ({ bookshelves: [], units: [], sections: [], pages: [] })),
  listTrash: vi.fn(async () => []),
}));
vi.mock("../../ipc/elements", () => ({ loadElements: vi.fn(async () => []) }));
vi.mock("../../ipc/assets", () => ({ deleteAsset: vi.fn(), gcAssets: vi.fn(), readAsset: vi.fn() }));
vi.mock("../../ipc/settings", () => ({ getSettings: vi.fn(), patchSettings: vi.fn(async () => {}) }));
vi.mock("../../ipc/share", () => ({ pickFolder: vi.fn(async () => null) }));
const incoming = vi.hoisted(() => ({ cb: null as ((path: string) => void) | null }));
vi.mock("../../ipc/pdf", () => ({
  readSharedPdf: vi.fn(),
  listPdfFolder: vi.fn(),
  extractPdfZip: vi.fn(),
  takePendingOpenFiles: vi.fn(async () => [] as string[]),
  onIncomingFileOpen: vi.fn(async (cb: (path: string) => void) => {
    incoming.cb = cb;
    return () => (incoming.cb = null);
  }),
}));
vi.mock("../import", async (orig) => ({ ...(await orig<typeof import("../import")>()), importPdfFromPath: vi.fn() }));

import { useToastStore } from "../../components/Toast";
import i18n from "../../i18n";
import { extractPdfZip, takePendingOpenFiles } from "../../ipc/pdf";
import { usePdfBatchStore } from "../../stores/pdfBatch";
import { importPdfFromPath } from "../import";
import { INCOMING_GROUP_MS, installPdfOpenHandler } from "../openFile";

const start = vi.fn(async (_jobs: unknown[], _parentId: string | null) => {});
const open = vi.fn();
let detach: (() => void) | null = null;

const install = async () => {
  detach = installPdfOpenHandler(open);
  await vi.advanceTimersByTimeAsync(0); // listener registered, pending files taken
};
const send = (path: string) => incoming.cb!(path);
const settle = () => vi.advanceTimersByTimeAsync(INCOMING_GROUP_MS + 10);

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  incoming.cb = null;
  useToastStore.getState().dismiss();
  usePdfBatchStore.getState().reset();
  usePdfBatchStore.setState({ start });
  vi.mocked(importPdfFromPath).mockResolvedValue({ id: "page-1" } as never);
});
afterEach(() => {
  detach?.();
  detach = null;
  vi.useRealTimers();
});

describe("received files", () => {
  it("one PDF is a page in the default section, opened, with no batch", async () => {
    await install();
    send("C:/in/One.pdf");
    await vi.advanceTimersByTimeAsync(INCOMING_GROUP_MS - 100);
    expect(importPdfFromPath).not.toHaveBeenCalled();
    await settle();
    expect(importPdfFromPath).toHaveBeenCalledWith("C:/in/One.pdf");
    expect(open).toHaveBeenCalledWith("page-1");
    expect(start).not.toHaveBeenCalled();
  });

  it("the file the app started with is handled too", async () => {
    vi.mocked(takePendingOpenFiles).mockResolvedValueOnce(["C:/in/Start.PDF"]);
    await install();
    await settle();
    expect(importPdfFromPath).toHaveBeenCalledWith("C:/in/Start.PDF");
    expect(open).toHaveBeenCalledWith("page-1");
  });

  it("three PDFs a moment apart become one batch at the root", async () => {
    await install();
    send("C:/in/A.pdf");
    await vi.advanceTimersByTimeAsync(300);
    send("C:/in/B.pdf");
    await vi.advanceTimersByTimeAsync(300);
    send("C:/in/C.pdf");
    await settle();
    expect(importPdfFromPath).not.toHaveBeenCalled();
    expect(start).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith(
      [
        { path: "C:/in/A.pdf", name: "A", dirs: [] },
        { path: "C:/in/B.pdf", name: "B", dirs: [] },
        { path: "C:/in/C.pdf", name: "C", dirs: [] },
      ],
      null,
    );
    expect(open).not.toHaveBeenCalled();
  });

  it("the same path twice is handled once", async () => {
    await install();
    send("C:/in/A.pdf");
    send("C:/in/A.pdf");
    await settle();
    expect(importPdfFromPath).toHaveBeenCalledTimes(1);
    expect(start).not.toHaveBeenCalled();
  });

  it("a zip keeps its folders and names", async () => {
    vi.mocked(extractPdfZip).mockResolvedValueOnce({
      name: "export",
      files: [
        { path: "T:/z/Diario.pdf", dirs: [], name: "Diario" },
        { path: "T:/z/Uni/Fisica.pdf", dirs: ["Uni"], name: "Fisica" },
        { path: "T:/z/Uni/Anno 1/Analisi.pdf", dirs: ["Uni", "Anno 1"], name: "Analisi" },
      ],
    });
    await install();
    send("C:/in/GoodNotes.ZIP");
    await settle();
    expect(extractPdfZip).toHaveBeenCalledWith("C:/in/GoodNotes.ZIP");
    expect(start).toHaveBeenCalledWith(
      [
        { path: "T:/z/Diario.pdf", name: "Diario", dirs: [] },
        { path: "T:/z/Uni/Fisica.pdf", name: "Fisica", dirs: ["Uni"] },
        { path: "T:/z/Uni/Anno 1/Analisi.pdf", name: "Analisi", dirs: ["Uni", "Anno 1"] },
      ],
      null,
    );
    expect(importPdfFromPath).not.toHaveBeenCalled();
  });

  it("PDFs and a zip in one group are all books", async () => {
    vi.mocked(extractPdfZip).mockResolvedValueOnce({ name: "z", files: [{ path: "T:/z/In.pdf", dirs: ["Dir"], name: "In" }] });
    await install();
    send("C:/in/A.pdf");
    send("C:/in/pack.zip");
    await settle();
    expect(start).toHaveBeenCalledWith(
      [
        { path: "C:/in/A.pdf", name: "A", dirs: [] },
        { path: "T:/z/In.pdf", name: "In", dirs: ["Dir"] },
      ],
      null,
    );
  });

  it("an empty zip says so and starts nothing", async () => {
    vi.mocked(extractPdfZip).mockResolvedValueOnce({ name: "z", files: [] });
    await install();
    send("C:/in/empty.zip");
    await settle();
    expect(useToastStore.getState().message).toBe(i18n.t("pdf.batch.zipEmpty"));
    expect(start).not.toHaveBeenCalled();
  });

  it("a bad zip shows its error and the other files are still imported", async () => {
    vi.mocked(extractPdfZip).mockRejectedValueOnce("This archive is damaged.");
    await install();
    send("C:/in/bad.zip");
    send("C:/in/A.pdf");
    await settle();
    expect(useToastStore.getState().message).toBe("This archive is damaged.");
    expect(start).toHaveBeenCalledWith([{ path: "C:/in/A.pdf", name: "A", dirs: [] }], null);
  });

  it("a lone PDF while a batch dialog is open goes through the queue", async () => {
    usePdfBatchStore.setState({ open: true, stage: "running" });
    await install();
    send("C:/in/A.pdf");
    await settle();
    expect(importPdfFromPath).not.toHaveBeenCalled();
    expect(start).toHaveBeenCalledWith([{ path: "C:/in/A.pdf", name: "A", dirs: [] }], null);
  });

  it("groups are handled one after another", async () => {
    let release!: (v: unknown) => void;
    vi.mocked(extractPdfZip).mockImplementationOnce(() => new Promise((r) => (release = r)) as never);
    await install();
    send("C:/in/slow.zip");
    await settle();
    send("C:/in/B.pdf");
    send("C:/in/C.pdf");
    await settle();
    expect(start).not.toHaveBeenCalled(); // the zip is still unpacking, the next group waits
    release({ name: "z", files: [{ path: "T:/z/In.pdf", dirs: [], name: "In" }] });
    await vi.advanceTimersByTimeAsync(0);
    expect(start).toHaveBeenCalledTimes(2);
    expect(vi.mocked(start).mock.calls[0][0]).toEqual([{ path: "T:/z/In.pdf", name: "In", dirs: [] }]);
    expect(vi.mocked(start).mock.calls[1][0]).toHaveLength(2);
  });

  it("detaching before the timer fires handles nothing", async () => {
    await install();
    send("C:/in/A.pdf");
    detach!();
    detach = null;
    await settle();
    expect(importPdfFromPath).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    expect(incoming.cb).toBeNull();
  });

  it("an import that throws does not escape", async () => {
    vi.mocked(importPdfFromPath).mockRejectedValueOnce(new Error("boom"));
    await install();
    send("C:/in/A.pdf");
    await settle();
    expect(open).not.toHaveBeenCalled();
  });
});
