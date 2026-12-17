import { invoke } from "@tauri-apps/api/core";

/** What a `.mate` import created. */
export interface ImportReport {
  unitId: string;
  pages: number;
  elements: number;
  /** Elements dropped for exceeding the per-stroke or per-page limits. */
  skipped: number;
}

/**
 * Export a book to a `.mate` file (save dialog). Resolves to the path, or `null` if cancelled.
 * Recordings (other people's voices) are left out unless `includeRecordings` is true.
 */
export const exportUnitArchive = (unitId: string, includeRecordings = false): Promise<string | null> =>
  invoke("export_unit_archive", { unitId, includeRecordings });

/** Import a `.mate` file (open dialog) as a new book. `null` if cancelled. */
export const importUnitArchive = (): Promise<ImportReport | null> => invoke("import_unit_archive");

/** What a bulk export wrote: the destination, how many archives, and the books that failed. */
export interface BulkExportReport {
  /** The directory written to (desktop), or the name of the shared `.zip` (mobile). */
  dir: string;
  written: number;
  failed: { title: string; error: string }[];
}

/**
 * Export the books `unitIds` and every book of the folders `folderIds` (subfolders mirrored) as
 * `.mate` files into a directory picked in a dialog (desktop), or into one `.zip` handed to the
 * share sheet (mobile). `null` if cancelled. Rejects when no book could be written on mobile.
 */
export const exportUnitsToFolder = (unitIds: string[], folderIds: string[]): Promise<BulkExportReport | null> =>
  invoke("export_units_to_folder", { unitIds, folderIds });
