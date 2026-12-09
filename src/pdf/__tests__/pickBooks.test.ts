import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(async () => null) }));
vi.mock("../../ipc/notebook", () => ({
  getNotebookTree: vi.fn(async () => ({ bookshelves: [], units: [], sections: [], pages: [] })),
  listTrash: vi.fn(async () => []),
  upsertPage: vi.fn(async () => {}),
  upsertUnit: vi.fn(async () => {}),
  upsertSection: vi.fn(async () => {}),
  upsertBookshelf: vi.fn(async () => {}),
  purgeEntity: vi.fn(async () => {}),
}));
vi.mock("../../ipc/elements", () => ({
  loadElements: vi.fn(async () => []),
  upsertElements: vi.fn(async () => {}),
  deleteElements: vi.fn(async () => {}),
}));
vi.mock("../../ipc/pdf", () => ({ readSharedPdf: vi.fn(), listPdfFolder: vi.fn(), extractPdfZip: vi.fn() }));
vi.mock("../../ipc/share", () => ({ pickFolder: vi.fn(async () => null) }));
vi.mock("../../ipc/assets", () => ({ deleteAsset: vi.fn(async () => true), gcAssets: vi.fn(async () => {}), readAsset: vi.fn() }));
vi.mock("../../ipc/settings", () => ({ getSettings: vi.fn(), patchSettings: vi.fn(async () => {}) }));

import { open } from "@tauri-apps/plugin-dialog";
import { useToastStore } from "../../components/Toast";
import i18n from "../../i18n";
import { upsertBookshelf, upsertUnit } from "../../ipc/notebook";
import { extractPdfZip, listPdfFolder, readSharedPdf } from "../../ipc/pdf";
import { pickFolder } from "../../ipc/share";
import type { Unit } from "../../model/types";
import { setNavigator } from "../../stores/navigation";
import { useNotebookStore } from "../../stores/notebook";
import { usePdfBatchStore } from "../../stores/pdfBatch";
import { pickAndImportPdfBooks, pickAndImportPdfFolder } from "../importBooks";
import { configurePdfLoader } from "../source";

const navigate = vi.fn();
let n = 0;

beforeEach(() => {
  vi.clearAllMocks();
  n = 0;
  setNavigator(navigate);
  useToastStore.getState().dismiss();
  usePdfBatchStore.getState().reset();
  useNotebookStore.setState({ tree: { bookshelves: [], units: [], sections: [], pages: [] }, loaded: true });
  vi.mocked(readSharedPdf).mockImplementation(async () => ({ id: `asset${++n}`, title: null }) as never);
  configurePdfLoader(async () => ({ pageCount: 2, pageSize: async () => ({ width: 612, height: 792 }), render: async () => document.createElement("canvas") }));
});

describe("Import PDF…", () => {
  it("a cancelled dialog does nothing", async () => {
    await pickAndImportPdfBooks();
    expect(readSharedPdf).not.toHaveBeenCalled();
    expect(usePdfBatchStore.getState().open).toBe(false);
  });

  it("one file becomes a new book and opens", async () => {
    vi.mocked(open).mockResolvedValueOnce(["C:/docs/Lecture 3.pdf"] as never);
    await pickAndImportPdfBooks("f1");
    const unit = vi.mocked(upsertUnit).mock.calls[0][0] as Unit;
    expect(unit).toMatchObject({ title: "Lecture 3", bookshelfId: "f1" });
    const page = useNotebookStore.getState().tree.pages[0];
    expect(navigate).toHaveBeenCalledWith(`/edit/${page.id}`);
    expect(usePdfBatchStore.getState().open).toBe(false);
  });

  it("one refused file shows why and creates nothing", async () => {
    vi.mocked(open).mockResolvedValueOnce("C:/big.pdf" as never);
    vi.mocked(readSharedPdf).mockRejectedValueOnce("PDF is larger than 50 MiB.");
    await pickAndImportPdfBooks();
    expect(useToastStore.getState().message).toBe("PDF is larger than 50 MiB.");
    expect(upsertUnit).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("several files become one book each and the Library stays", async () => {
    vi.mocked(open).mockResolvedValueOnce(["C:/d/A.pdf", "C:/d/B.pdf", "C:/d/C.pdf"] as never);
    await pickAndImportPdfBooks();
    expect(useNotebookStore.getState().tree.units.map((u) => u.title)).toEqual(["A", "B", "C"]);
    expect(usePdfBatchStore.getState()).toMatchObject({ open: true, stage: "done", created: 3 });
    expect(navigate).not.toHaveBeenCalled();
    expect(upsertBookshelf).not.toHaveBeenCalled();
  });

  it("the picker offers pdf and zip files", async () => {
    await pickAndImportPdfBooks();
    expect(vi.mocked(open).mock.calls[0][0]).toMatchObject({ filters: [{ name: "PDF", extensions: ["pdf", "zip"] }] });
  });

  it("a zip becomes books in folders mirroring the zip", async () => {
    vi.mocked(open).mockResolvedValueOnce(["C:/d/GoodNotes.zip"] as never);
    vi.mocked(extractPdfZip).mockResolvedValueOnce({
      name: "GoodNotes",
      files: [
        { path: "T:/z/Diario.pdf", dirs: [], name: "Diario" },
        { path: "T:/z/Uni/Fisica.pdf", dirs: ["Uni"], name: "Fisica" },
      ],
    });
    await pickAndImportPdfBooks("f1");
    expect(extractPdfZip).toHaveBeenCalledWith("C:/d/GoodNotes.zip");
    const { bookshelves, units } = useNotebookStore.getState().tree;
    expect(bookshelves.map((b) => [b.title, b.parentId])).toEqual([["Uni", "f1"]]);
    expect(units.map((u) => [u.title, u.bookshelfId])).toEqual([
      ["Diario", "f1"],
      ["Fisica", bookshelves[0].id],
    ]);
    expect(navigate).not.toHaveBeenCalled();
  });

  it("an empty zip says so and opens no dialog", async () => {
    vi.mocked(open).mockResolvedValueOnce("C:/d/none.zip" as never);
    vi.mocked(extractPdfZip).mockResolvedValueOnce({ name: "none", files: [] });
    await pickAndImportPdfBooks();
    expect(useToastStore.getState().message).toBe(i18n.t("pdf.batch.zipEmpty"));
    expect(usePdfBatchStore.getState().open).toBe(false);
  });

  it("a zip that fails shows its sentence", async () => {
    vi.mocked(open).mockResolvedValueOnce(["C:/d/bad.zip"] as never);
    vi.mocked(extractPdfZip).mockRejectedValueOnce("This archive is damaged.");
    await pickAndImportPdfBooks();
    expect(useToastStore.getState().message).toBe("This archive is damaged.");
    expect(usePdfBatchStore.getState().open).toBe(false);
  });
});

describe("Import folder…", () => {
  it("mirrors the folder and its subfolders", async () => {
    vi.mocked(pickFolder).mockResolvedValueOnce("D:/GoodNotes");
    vi.mocked(listPdfFolder).mockResolvedValueOnce({
      name: "GoodNotes",
      files: [
        { path: "D:/GoodNotes/Diario.pdf", dirs: [], name: "Diario" },
        { path: "D:/GoodNotes/Uni/Analisi.pdf", dirs: ["Uni"], name: "Analisi" },
        { path: "D:/GoodNotes/Uni/Fisica.pdf", dirs: ["Uni"], name: "Fisica" },
      ],
    });
    await pickAndImportPdfFolder();
    expect(listPdfFolder).toHaveBeenCalledWith("D:/GoodNotes");
    const { bookshelves, units } = useNotebookStore.getState().tree;
    expect(bookshelves.map((b) => b.title)).toEqual(["GoodNotes", "Uni"]);
    const [root, uni] = bookshelves;
    expect(uni.parentId).toBe(root.id);
    expect(units.map((u) => [u.title, u.bookshelfId])).toEqual([
      ["Diario", root.id],
      ["Analisi", uni.id],
      ["Fisica", uni.id],
    ]);
  });

  it("a folder without PDFs creates nothing and says so", async () => {
    vi.mocked(pickFolder).mockResolvedValueOnce("D:/Empty");
    vi.mocked(listPdfFolder).mockResolvedValueOnce({ name: "Empty", files: [] });
    await pickAndImportPdfFolder();
    expect(usePdfBatchStore.getState()).toMatchObject({ open: true, emptyFolder: true });
    expect(upsertBookshelf).not.toHaveBeenCalled();
  });

  it("a folder Rust refuses shows its sentence", async () => {
    vi.mocked(pickFolder).mockResolvedValueOnce("D:/Huge");
    vi.mocked(listPdfFolder).mockRejectedValueOnce("This folder holds more than 500 PDFs. Import it in smaller parts.");
    await pickAndImportPdfFolder();
    expect(useToastStore.getState().message).toBe("This folder holds more than 500 PDFs. Import it in smaller parts.");
    expect(usePdfBatchStore.getState().open).toBe(false);
  });
});
