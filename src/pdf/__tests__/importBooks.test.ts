import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
vi.mock("../../ipc/pdf", () => ({ readSharedPdf: vi.fn(), listPdfFolder: vi.fn() }));
vi.mock("../../ipc/assets", () => ({ deleteAsset: vi.fn(async () => true), gcAssets: vi.fn(async () => {}), readAsset: vi.fn() }));
vi.mock("../../ipc/settings", () => ({ getSettings: vi.fn(), patchSettings: vi.fn(async () => {}) }));

import i18n from "../../i18n";
import { deleteAsset } from "../../ipc/assets";
import { purgeEntity, upsertBookshelf, upsertPage, upsertSection, upsertUnit } from "../../ipc/notebook";
import { readSharedPdf } from "../../ipc/pdf";
import type { Page, Unit } from "../../model/types";
import { useNotebookStore } from "../../stores/notebook";
import { tooManyPagesMessage } from "../import";
import { folderResolver, importPdfAsBook } from "../importBooks";
import { configurePdfLoader, type PdfSource } from "../source";

const source = (pageCount: number): PdfSource => ({
  pageCount,
  pageSize: async () => ({ width: 612, height: 792 }),
  render: async () => document.createElement("canvas"),
});
const stored = (id = "asset1") =>
  vi.mocked(readSharedPdf).mockResolvedValue({ id, title: null } as unknown as Awaited<ReturnType<typeof readSharedPdf>>);

beforeEach(() => {
  vi.clearAllMocks();
  useNotebookStore.setState({ tree: { bookshelves: [], units: [], sections: [], pages: [] }, loaded: true });
  configurePdfLoader(async () => source(3));
});
afterEach(() => configurePdfLoader());

describe("importPdfAsBook", () => {
  it("creates_a_book_named_after_the_file_with_only_the_pdf_page", async () => {
    stored();
    const page = await importPdfAsBook("C:\\x\\Analisi 1.pdf");
    expect(upsertUnit).toHaveBeenCalledTimes(1);
    const unit = vi.mocked(upsertUnit).mock.calls[0][0] as Unit;
    expect(unit.title).toBe("Analisi 1");
    expect(unit.bookshelfId).toBeUndefined();
    expect(upsertSection).toHaveBeenCalledTimes(1);
    expect(upsertPage).toHaveBeenCalledTimes(1);
    expect(vi.mocked(upsertPage).mock.calls[0][0] as Page).toMatchObject({ title: "Analisi 1", mode: "page" });
    expect(page.title).toBe("Analisi 1");
    const { units, sections, pages } = useNotebookStore.getState().tree;
    expect([units.length, sections.length, pages.length]).toEqual([1, 1, 1]);
  });

  it("puts_the_book_in_the_folder_the_resolver_returns", async () => {
    stored();
    await importPdfAsBook("/x/a.pdf", { folder: async () => "f1", title: "Given" });
    const unit = vi.mocked(upsertUnit).mock.calls[0][0] as Unit;
    expect(unit).toMatchObject({ bookshelfId: "f1", title: "Given" });
  });

  it("a_refused_pdf_creates_nothing", async () => {
    stored("big");
    configurePdfLoader(async () => source(201));
    const folder = vi.fn(async () => "f1");
    await expect(importPdfAsBook("/x/a.pdf", { folder })).rejects.toThrow(tooManyPagesMessage(201));
    expect(folder).not.toHaveBeenCalled();
    expect(upsertUnit).not.toHaveBeenCalled();
    expect(deleteAsset).toHaveBeenCalledWith("big");
  });

  it("a_damaged_page_fails_before_any_folder_is_made", async () => {
    stored("bad");
    configurePdfLoader(async () => ({ ...source(3), pageSize: async (n) => (n === 3 ? Promise.reject(new Error("bad page")) : { width: 612, height: 792 }) }));
    const folder = vi.fn(async () => "f1");
    await expect(importPdfAsBook("/x/a.pdf", { folder })).rejects.toThrow(i18n.t("pdf.importFailed"));
    expect(folder).not.toHaveBeenCalled();
    expect(upsertUnit).not.toHaveBeenCalled();
    expect(deleteAsset).toHaveBeenCalledWith("bad");
  });

  it("the_pdf_is_kept_when_the_half_made_book_cannot_be_removed", async () => {
    stored("a7");
    vi.mocked(upsertPage).mockRejectedValueOnce(new Error("disk"));
    vi.mocked(purgeEntity).mockRejectedValueOnce(new Error("locked"));
    await expect(importPdfAsBook("/x/a.pdf")).rejects.toThrow();
    expect(deleteAsset).not.toHaveBeenCalled();
  });

  it("too_large_is_a_sentence", async () => {
    vi.mocked(readSharedPdf).mockRejectedValue("PDF is larger than 50 MiB.");
    await expect(importPdfAsBook("/x/a.pdf")).rejects.toThrow(i18n.t("pdf.tooLarge"));
    expect(upsertUnit).not.toHaveBeenCalled();
    expect(deleteAsset).not.toHaveBeenCalled();
  });

  it("a_book_that_fails_half_way_is_removed", async () => {
    stored("a9");
    vi.mocked(upsertPage).mockRejectedValueOnce(new Error("disk"));
    await expect(importPdfAsBook("/x/a.pdf")).rejects.toThrow(i18n.t("pdf.importFailed"));
    const unit = vi.mocked(upsertUnit).mock.calls[0][0] as Unit;
    expect(purgeEntity).toHaveBeenCalledWith("unit", unit.id);
    expect(deleteAsset).toHaveBeenCalledWith("a9");
    expect(useNotebookStore.getState().tree.units).toEqual([]);
  });
});

describe("createUnit", () => {
  it("createUnit_empty_saves_no_section_or_page", async () => {
    await useNotebookStore.getState().createUnit("Empty", undefined, { empty: true });
    expect(upsertUnit).toHaveBeenCalledTimes(1);
    expect(upsertSection).not.toHaveBeenCalled();
    expect(upsertPage).not.toHaveBeenCalled();
  });
});

describe("folderResolver", () => {
  it("folderResolver_creates_each_folder_once", async () => {
    const resolve = folderResolver("root1");
    expect(await resolve([])).toBe("root1");
    const uni = await resolve(["Uni"]);
    const maths = await resolve(["Uni", "Maths"]);
    expect(await resolve(["Uni", "Maths"])).toBe(maths);
    expect(upsertBookshelf).toHaveBeenCalledTimes(2);
    const shelves = useNotebookStore.getState().tree.bookshelves;
    expect(shelves.map((b) => [b.title, b.parentId])).toEqual([["Uni", "root1"], ["Maths", uni]]);
  });

  it("the_root_is_undefined_when_there_is_no_parent", async () => {
    expect(await folderResolver(null)([])).toBeUndefined();
  });
});
