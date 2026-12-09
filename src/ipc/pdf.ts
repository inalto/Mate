// PDF import commands: storing a PDF from a path (size-checked and sniffed in Rust) and the
// file-association handshake (`take_pending_open_files` once at startup, then `incoming-file-open`)
// and unpacking a zip of PDFs.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { AssetInfo } from "./assets";

/** A stored PDF; `title` is the file stem Rust saw (set when `path` was a content:// URI). */
export type SharedPdf = AssetInfo & { title?: string | null };

/** Store the PDF at `path` in the asset store. Rejects with "PDF is larger than 50 MiB." when too big. */
export const readSharedPdf = (path: string): Promise<SharedPdf> => invoke<SharedPdf>("read_shared_pdf", { path });

/** The `.pdf`/`.zip` paths the app was opened with (once; empty when none). */
export const takePendingOpenFiles = (): Promise<string[]> => invoke<string[]>("take_pending_open_files");

/** Call `cb` with the path of each `.pdf`/`.zip` opened while the app runs; resolves to an unlisten function. */
export const onIncomingFileOpen = (cb: (path: string) => void): Promise<() => void> =>
  listen<string>("incoming-file-open", (e) => cb(e.payload));

/** One PDF found in a picked folder: `dirs` are the folder names between the picked folder and the file. */
export interface FolderPdf {
  path: string;
  dirs: string[];
  /** The file name without its extension. */
  name: string;
}

/** The picked folder's name and its PDFs (subfolders included), in import order. */
export interface PdfFolder {
  name: string;
  files: FolderPdf[];
}

/** List the PDFs in the folder at `path` and below it. Rejects with a sentence (too many, too deep, unreadable). */
export const listPdfFolder = (path: string): Promise<PdfFolder> => invoke<PdfFolder>("list_pdf_folder", { path });

/**
 * Unpack the zip at `path` and list its PDFs; each file's `dirs` are the folders inside the zip,
 * outermost first, to be used as they are. No PDF: `files` is empty. Rejects with a sentence (bad archive).
 */
export const extractPdfZip = (path: string): Promise<PdfFolder> => invoke<PdfFolder>("extract_pdf_zip", { path });
