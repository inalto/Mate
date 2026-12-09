// PDFs as books: "Import PDF…" (PDFs and zips) and "Import folder…" in the Library and on Home, and
// PDFs/zips shared to the app, turn each PDF into a new book (one section, one page holding the PDF)
// instead of a page in an existing book. A folder's or zip's structure is mirrored as Library folders. The queue and its dialog live in stores/pdfBatch.
import { open } from "@tauri-apps/plugin-dialog";
import { showToast } from "../components/Toast";
import i18n from "../i18n";
import { deleteAsset } from "../ipc/assets";
import { extractPdfZip, listPdfFolder, readSharedPdf } from "../ipc/pdf";
import { pickFolder } from "../ipc/share";
import type { Page } from "../model/types";
import { useLibraryStore } from "../stores/library";
import { navigateTo } from "../stores/navigation";
import { useNotebookStore } from "../stores/notebook";
import { usePdfBatchStore, type PdfJob } from "../stores/pdfBatch";
import { useSettingsStore } from "../stores/settings";
import { MAX_PDF_IMPORT_PAGES, PdfImportError, importPdfAsPage, pdfImportMessage, titleFromPath, tooManyPagesMessage } from "./import";
import { getPdfSource } from "./source";

export interface PdfBookOptions {
  /** The book's name (default: the file name without `.pdf`). */
  title?: string;
  /** Resolves the Library folder for the book; only called once the PDF is known to be importable. */
  folder?: () => Promise<string | undefined>;
}

/**
 * Store the PDF at `path`, check it, then create a book holding it as its only page. A refused PDF
 * leaves nothing behind (no asset, no book, no folder). Rejects with a sentence for the user.
 */
export async function importPdfAsBook(path: string, opts: PdfBookOptions = {}): Promise<Page> {
  const store = useNotebookStore.getState();
  let stored: string | null = null;
  let unitId: string | null = null;
  try {
    const shared = await readSharedPdf(path);
    stored = shared.id;
    const source = await getPdfSource(stored);
    if (source.pageCount > MAX_PDF_IMPORT_PAGES) throw new PdfImportError(tooManyPagesMessage(source.pageCount));
    if (source.pageCount < 1) throw new PdfImportError(i18n.t("pdf.noPages"));
    // Read every page size now: a damaged page must fail before a folder or a book is made for it.
    for (let i = 1; i <= source.pageCount; i++) await source.pageSize(i);
    // A content:// URI has no usable file name; Rust names the file it materialised from it.
    const fallback = path.startsWith("content://") && shared.title?.trim() ? shared.title.trim() : titleFromPath(path);
    const title = opts.title?.trim() || fallback;
    const folderId = await opts.folder?.();
    const unit = await store.createUnit(title, folderId, { empty: true });
    unitId = unit.id;
    const section = await store.createSection(unit.id, i18n.t("common.firstSection"));
    return await importPdfAsPage(stored, section.id, title);
  } catch (err) {
    // The half-made book goes first; if it cannot be removed its page still needs the PDF.
    let removed = true;
    if (unitId) {
      removed = await store.purge("unit", unitId).then(() => true, () => false);
      await store.load().catch(() => {});
    }
    if (stored && removed) void deleteAsset(stored).catch(() => {});
    throw new Error(pdfImportMessage(err));
  }
}

/**
 * Maps a chain of directory names to a Library folder under `parentId`, creating each folder the
 * first time it is asked for. An empty chain is `parentId` itself (the root: undefined).
 */
export function folderResolver(parentId: string | null): (dirs: string[]) => Promise<string | undefined> {
  const made = new Map<string, Promise<string>>();
  const resolve = (dirs: string[]): Promise<string | undefined> => {
    if (dirs.length === 0) return Promise.resolve(parentId ?? undefined);
    const key = JSON.stringify(dirs);
    let id = made.get(key);
    if (!id) {
      id = resolve(dirs.slice(0, -1)).then(
        async (parent) => (await useNotebookStore.getState().createBookshelf(dirs[dirs.length - 1], parent)).id,
      );
      made.set(key, id);
      // A folder that could not be made is tried again by the next file that needs it.
      id.catch(() => made.delete(key));
    }
    return id;
  };
  return resolve;
}

/** Where the Library puts picked PDFs: the folder open in its Folders view, else the root. */
export function libraryDestination(): string | null {
  if (useSettingsStore.getState().settings.libraryView !== "shelves") return null;
  const id = useLibraryStore.getState().openFolderId;
  return id && useNotebookStore.getState().tree.bookshelves.some((b) => b.id === id) ? id : null;
}

export const isZipPath = (path: string): boolean => /\.zip$/i.test(path);

const errorText = (err: unknown): string => (typeof err === "string" ? err : err instanceof Error ? err.message : String(err));

/**
 * Turns received paths (`.pdf` and `.zip`, mixed) into batch jobs. A PDF is one book; a zip is
 * unpacked and each PDF in it becomes a book in the zip's own folders. A zip that fails or holds no
 * PDF is reported with a toast and skipped.
 */
export async function jobsForPaths(paths: string[]): Promise<PdfJob[]> {
  const jobs: PdfJob[] = [];
  let unpacking = false;
  for (const path of paths) {
    if (!isZipPath(path)) {
      jobs.push({ path, name: titleFromPath(path), dirs: [] });
      continue;
    }
    if (!unpacking) {
      unpacking = true;
      showToast(i18n.t("pdf.batch.unpacking"));
    }
    try {
      const zip = await extractPdfZip(path);
      if (zip.files.length === 0) showToast(i18n.t("pdf.batch.zipEmpty"));
      for (const f of zip.files) jobs.push({ path: f.path, name: f.name, dirs: f.dirs });
    } catch (err) {
      showToast(errorText(err));
    }
  }
  return jobs;
}

/**
 * Library/Home "Import PDF…": one PDF is imported and opened; several files, or a zip, run in the
 * batch dialog. The books go into folder `parentId` (null: the root).
 */
export async function pickAndImportPdfBooks(parentId: string | null = null): Promise<void> {
  if (usePdfBatchStore.getState().stage === "running") return;
  let picked: string | string[] | null;
  try {
    picked = await open({ multiple: true, filters: [{ name: "PDF", extensions: ["pdf", "zip"] }] });
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err));
    return;
  }
  const paths = picked == null ? [] : Array.isArray(picked) ? picked : [picked];
  if (paths.length === 0) return;
  if (paths.length === 1 && !isZipPath(paths[0])) {
    try {
      const page = await importPdfAsBook(paths[0], { folder: async () => parentId ?? undefined });
      navigateTo(`/edit/${page.id}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
    return;
  }
  const jobs = await jobsForPaths(paths);
  if (jobs.length > 0) await usePdfBatchStore.getState().start(jobs, parentId);
}

/** Library "Import folder…" (desktop): every PDF in a picked folder and below, folders mirrored under `parentId`. */
export async function pickAndImportPdfFolder(parentId: string | null = null): Promise<void> {
  if (usePdfBatchStore.getState().stage === "running") return;
  try {
    const dir = await pickFolder();
    if (!dir) return;
    showToast(i18n.t("pdf.batch.scanning")); // a large folder takes a moment to list
    const folder = await listPdfFolder(dir);
    const jobs: PdfJob[] = folder.files.map((f) => ({ path: f.path, name: f.name, dirs: [folder.name, ...f.dirs] }));
    await usePdfBatchStore.getState().start(jobs, parentId);
  } catch (err) {
    showToast(typeof err === "string" ? err : err instanceof Error ? err.message : String(err));
  }
}
