//! Exporting several books at once from the Library's selection: one `.mate` archive per book,
//! written into a directory the user picks, with selected folders mirrored as subdirectories.
//! Nothing that exists is overwritten, and one book that cannot be written does not stop the rest.
//!
//! Mobile has no folder picker: there the same books go into one `.zip` (the same layout, as
//! entries) under `data_dir/exports/`, which is then handed to the share sheet.

use std::collections::HashSet;
use std::fs;
use std::io::{Seek, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use mate_core::archive::{Recordings, export_unit};
use mate_core::storage::{NotebookTree, Storage};
use serde::Serialize;
use tauri::AppHandle;

use super::export::write_atomically;

/// Longest file or directory name written (in characters, without the extension).
const MAX_NAME_CHARS: usize = 100;
/// The name used when a title leaves nothing a file system accepts.
const UNTITLED: &str = "Untitled";
const NO_LONGER_THERE: &str = "This book no longer exists.";
pub const NOTHING_TO_EXPORT: &str = "The selection holds no books to export.";
pub const NONE_EXPORTED: &str = "None of the selected books could be exported:";

/// `title` as a file or directory name that still reads like the title: the characters Windows
/// refuses (`\ / : * ? " < > |` and control characters) are removed, spaces and trailing dots
/// trimmed, the length capped, and a reserved device name (`CON`, `NUL`, `COM1`…) prefixed with
/// `_`. "Untitled" when nothing is left.
pub fn safe_name(title: &str) -> String {
    let cleaned: String = title
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
        .collect();
    let capped: String = cleaned.trim().chars().take(MAX_NAME_CHARS).collect();
    let name = capped.trim_end_matches(['.', ' ']).trim_start();
    if name.is_empty() {
        return UNTITLED.into();
    }
    let stem = name.split('.').next().unwrap_or(name).trim().to_ascii_uppercase();
    let numbered = |prefix: &str| {
        stem.strip_prefix(prefix).is_some_and(|n| n.len() == 1 && n.chars().all(|c| c.is_ascii_digit() && c != '0'))
    };
    if matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL") || numbered("COM") || numbered("LPT") {
        format!("_{name}")
    } else {
        name.to_owned()
    }
}

/// `dir/stem.ext`, or `dir/stem (2).ext`, `dir/stem (3).ext`… : the first that does not exist.
pub fn unique_path(dir: &Path, stem: &str, ext: &str) -> PathBuf {
    let first = dir.join(format!("{stem}.{ext}"));
    if !first.exists() {
        return first;
    }
    (2u32..)
        .map(|n| dir.join(format!("{stem} ({n}).{ext}")))
        .find(|p| !p.exists())
        .unwrap_or(first)
}

/// One book to write: its title and the directories (already safe names) it goes under.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BulkTarget {
    pub unit_id: String,
    pub title: String,
    pub dirs: Vec<String>,
}

/// What to write for a selection: every live book of each selected folder and of its subfolders,
/// under directories named after the folders from the selected one down, then the selected books
/// that are not already covered, at the top. Each book once; unknown ids are skipped.
pub fn bulk_targets(tree: &NotebookTree, unit_ids: &[String], folder_ids: &[String]) -> Vec<BulkTarget> {
    let mut out = Vec::new();
    let mut taken: HashSet<&str> = HashSet::new();
    let mut visited: HashSet<&str> = HashSet::new();
    // (folder id, directories down to and including it)
    let mut stack: Vec<(&str, Vec<String>)> = folder_ids
        .iter()
        .rev()
        .filter_map(|id| tree.bookshelves.iter().find(|b| &b.id == id && b.deleted_at.is_none()))
        .map(|b| (b.id.as_str(), vec![safe_name(&b.title)]))
        .collect();
    while let Some((folder, dirs)) = stack.pop() {
        // `visited` also keeps a corrupt parent cycle from looping.
        if !visited.insert(folder) {
            continue;
        }
        for u in tree.units.iter().filter(|u| u.deleted_at.is_none() && u.bookshelf_id.as_deref() == Some(folder)) {
            if taken.insert(u.id.as_str()) {
                out.push(BulkTarget { unit_id: u.id.clone(), title: u.title.clone(), dirs: dirs.clone() });
            }
        }
        let children: Vec<_> = tree
            .bookshelves
            .iter()
            .filter(|b| b.deleted_at.is_none() && b.parent_id.as_deref() == Some(folder))
            .collect();
        for child in children.into_iter().rev() {
            let mut below = dirs.clone();
            below.push(safe_name(&child.title));
            stack.push((child.id.as_str(), below));
        }
    }
    for u in tree.units.iter().filter(|u| u.deleted_at.is_none() && unit_ids.contains(&u.id)) {
        if taken.insert(u.id.as_str()) {
            out.push(BulkTarget { unit_id: u.id.clone(), title: u.title.clone(), dirs: Vec::new() });
        }
    }
    out
}

/// A book that was not written, and why.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BulkFailure {
    pub title: String,
    pub error: String,
}

/// The outcome of a bulk export.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BulkExportReport {
    /// The directory the archives went to; on mobile, the name of the `.zip` that holds them.
    pub dir: String,
    pub written: usize,
    pub failed: Vec<BulkFailure>,
}

/// Writes one archive (recordings left out) per target under `dest`. The storage lock is taken for
/// one book at a time. A book that fails is recorded and the next one is tried.
pub fn write_bulk(
    storage: &Mutex<Storage>,
    assets_dir: &Path,
    dest: &Path,
    targets: &[BulkTarget],
) -> BulkExportReport {
    let mut report =
        BulkExportReport { dir: dest.to_string_lossy().into_owned(), written: 0, failed: Vec::new() };
    for target in targets {
        let outcome = (|| {
            let bytes = book_archive(storage, assets_dir, &target.unit_id)?;
            let dir = target.dirs.iter().fold(dest.to_path_buf(), |d, name| d.join(name));
            fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            write_atomically(&unique_path(&dir, &safe_name(&target.title), "mate"), &bytes)
        })();
        match outcome {
            Ok(()) => report.written += 1,
            Err(error) => report.failed.push(BulkFailure { title: target.title.clone(), error }),
        }
    }
    report
}

/// One book as a `.mate` archive (recordings left out), the storage lock held only meanwhile.
fn book_archive(storage: &Mutex<Storage>, assets_dir: &Path, unit_id: &str) -> Result<Vec<u8>, String> {
    let storage = storage.lock().map_err(|e| e.to_string())?;
    export_unit(&storage, unit_id, assets_dir, Recordings::Exclude).map_err(|e| match e {
        mate_core::storage::StorageError::NotFound(_) => NO_LONGER_THERE.to_owned(),
        other => other.to_string(),
    })
}

/// The entry name `dirs/stem.mate` inside a zip, or `dirs/stem (2).mate`… : the first not taken by
/// an earlier entry or directory. Compared without case, as the file systems it unpacks to do.
fn unique_entry(files: &mut HashSet<String>, dir_names: &HashSet<String>, dirs: &[String], stem: &str) -> String {
    let prefix: String = dirs.iter().map(|d| format!("{d}/")).collect();
    let free = |name: &str| {
        let key = name.to_lowercase();
        !files.contains(&key) && !dir_names.contains(&key)
    };
    let first = format!("{prefix}{stem}.mate");
    let name = if free(&first) {
        first
    } else {
        (2u32..).map(|n| format!("{prefix}{stem} ({n}).mate")).find(|n| free(n)).unwrap_or(first)
    };
    files.insert(name.to_lowercase());
    name
}

/// Writes one archive (recordings left out) per target into a zip on `out`, under the target's
/// directories, with clashing names numbered like [`unique_path`]. One book is in memory at a time.
/// A book that cannot be exported is recorded and the next one is tried; a failed write to `out`
/// ends the export. When no book was written it is an error, and `out` holds nothing useful.
/// The report's `dir` is left empty for the caller to fill.
#[cfg_attr(not(mobile), allow(dead_code))]
pub fn write_bulk_zip<W: Write + Seek>(
    storage: &Mutex<Storage>,
    assets_dir: &Path,
    out: W,
    targets: &[BulkTarget],
) -> Result<BulkExportReport, String> {
    if targets.is_empty() {
        return Err(NOTHING_TO_EXPORT.into());
    }
    let mut zip = zip::ZipWriter::new(out);
    let mut report = BulkExportReport { dir: String::new(), written: 0, failed: Vec::new() };
    let mut files = HashSet::new();
    // Every directory of the export, before any file is named, so a book never takes the name a
    // directory written later uses.
    let dir_names: HashSet<String> = targets
        .iter()
        .flat_map(|t| (1..=t.dirs.len()).map(|depth| t.dirs[..depth].join("/").to_lowercase()))
        .collect();
    for target in targets {
        let bytes = match book_archive(storage, assets_dir, &target.unit_id) {
            Ok(bytes) => bytes,
            Err(error) => {
                report.failed.push(BulkFailure { title: target.title.clone(), error });
                continue;
            }
        };
        let name = unique_entry(&mut files, &dir_names, &target.dirs, &safe_name(&target.title));
        // A `.mate` is already compressed.
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored)
            .large_file(bytes.len() as u64 >= u64::from(u32::MAX));
        zip.start_file(name, options).map_err(|e| e.to_string())?;
        zip.write_all(&bytes).map_err(|e| e.to_string())?;
        report.written += 1;
    }
    if report.written == 0 {
        let why: Vec<String> = report.failed.iter().map(|f| format!("{} ({})", f.title, f.error)).collect();
        return Err(format!("{NONE_EXPORTED} {}", why.join("; ")));
    }
    zip.finish().map_err(|e| e.to_string())?;
    Ok(report)
}

/// What a mobile bulk export's zip is called before slugifying: the selected folder's title when
/// the selection is that one folder, else "Mate export <today>".
#[cfg_attr(not(mobile), allow(dead_code))]
pub fn bulk_zip_title(tree: &NotebookTree, unit_ids: &[String], folder_ids: &[String], today: &str) -> String {
    let single = match (unit_ids, folder_ids) {
        ([], [only]) => tree.bookshelves.iter().find(|b| &b.id == only && b.deleted_at.is_none()),
        _ => None,
    };
    match single {
        Some(folder) if !folder.title.trim().is_empty() => folder.title.clone(),
        _ => format!("Mate export {today}"),
    }
}

/// Asks for a directory and exports the selected books, and every book of the selected folders,
/// into it. `None` when the dialog was cancelled.
#[cfg(desktop)]
#[tauri::command]
pub async fn export_units_to_folder(
    app: AppHandle,
    unit_ids: Vec<String>,
    folder_ids: Vec<String>,
) -> Result<Option<BulkExportReport>, String> {
    use tauri::Manager;
    use tauri_plugin_dialog::DialogExt;

    tauri::async_runtime::spawn_blocking(move || {
        let Some(picked) = app.dialog().file().blocking_pick_folder() else {
            return Ok(None);
        };
        let dest = picked.into_path().map_err(|e| e.to_string())?;
        let state = app.state::<crate::state::AppState>();
        let targets = {
            let storage = state.storage.lock().map_err(|e| e.to_string())?;
            bulk_targets(&storage.list_tree().map_err(|e| e.to_string())?, &unit_ids, &folder_ids)
        };
        Ok(Some(write_bulk(&state.storage, &state.data_dir.join("assets"), &dest, &targets)))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Mobile has no folder picker: the selected books, and every book of the selected folders, go
/// into one `.zip` under `data_dir/exports/` that is then handed to the share sheet. The report's
/// `dir` is the zip's file name. Never `None`.
#[cfg(mobile)]
#[tauri::command]
pub async fn export_units_to_folder(
    app: AppHandle,
    unit_ids: Vec<String>,
    folder_ids: Vec<String>,
) -> Result<Option<BulkExportReport>, String> {
    use tauri::Manager;

    use super::export::{after_export, mobile_export_path, write_atomically_with};

    let worker = app.clone();
    let (path, report) = tauri::async_runtime::spawn_blocking(move || {
        let state = worker.state::<crate::state::AppState>();
        let (targets, title) = {
            let storage = state.storage.lock().map_err(|e| e.to_string())?;
            let tree = storage.list_tree().map_err(|e| e.to_string())?;
            let today = mate_core::model::now_iso();
            (
                bulk_targets(&tree, &unit_ids, &folder_ids),
                bulk_zip_title(&tree, &unit_ids, &folder_ids, today.get(..10).unwrap_or(&today)),
            )
        };
        let path = mobile_export_path(&state.data_dir, &title, "zip");
        if let Some(dir) = path.parent() {
            fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        let assets = state.data_dir.join("assets");
        let mut report = write_atomically_with(&path, |f| write_bulk_zip(&state.storage, &assets, f, &targets))?;
        report.dir = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        Ok::<_, String>((path, report))
    })
    .await
    .map_err(|e| e.to_string())??;
    after_export(&app, &path).await?;
    Ok(Some(report))
}

#[cfg(test)]
mod tests {
    use super::super::export::write_atomically_with;
    use super::*;
    use mate_core::model::{Bookshelf, Unit, now_iso};

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("mate-bulk-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn folder(id: &str, title: &str, parent: Option<&str>) -> Bookshelf {
        let now = now_iso();
        Bookshelf {
            id: id.into(),
            title: title.into(),
            icon: None,
            color: None,
            order: 0,
            is_expanded: true,
            created_at: now.clone(),
            updated_at: now,
            deleted_at: None,
            version: 0,
            parent_id: parent.map(Into::into),
        }
    }

    fn book(id: &str, title: &str, shelf: Option<&str>) -> Unit {
        let now = now_iso();
        Unit {
            id: id.into(),
            title: title.into(),
            icon: None,
            color: None,
            is_favourite: false,
            bookshelf_id: shelf.map(Into::into),
            is_expanded: true,
            order_index: 0,
            created_at: now.clone(),
            updated_at: now,
            deleted_at: None,
            version: 0,
        }
    }

    /// Uni ⊃ Maths; b1 unfiled, b2 in Uni, b3 in Maths.
    fn library() -> Storage {
        let mut st = Storage::open_in_memory().unwrap();
        st.upsert_bookshelf(&folder("uni", "Uni", None)).unwrap();
        st.upsert_bookshelf(&folder("maths", "Maths", Some("uni"))).unwrap();
        st.upsert_unit(&book("b1", "A", None)).unwrap();
        st.upsert_unit(&book("b2", "B", Some("uni"))).unwrap();
        st.upsert_unit(&book("b3", "C: notes", Some("maths"))).unwrap();
        st
    }

    fn ids(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn safe_name_keeps_readable_titles() {
        assert_eq!(safe_name("Analisi 1"), "Analisi 1");
        assert_eq!(safe_name("Università"), "Università");
        assert_eq!(safe_name("a/b:c?"), "abc");
        assert_eq!(safe_name("  x.. "), "x");
        assert_eq!(safe_name("CON"), "_CON");
        assert_eq!(safe_name("con.txt"), "_con.txt");
        assert_eq!(safe_name("com1"), "_com1");
        assert_eq!(safe_name("Common"), "Common");
        assert_eq!(safe_name("COM0"), "COM0");
        assert_eq!(safe_name("..."), "Untitled");
        assert_eq!(safe_name(""), "Untitled");
        assert_eq!(safe_name("\u{7}\t"), "Untitled");
        assert_eq!(safe_name(&"a".repeat(300)).chars().count(), 100);
        assert_eq!(safe_name(&"è".repeat(300)).chars().count(), 100);
    }

    #[test]
    fn unique_path_never_reuses_an_existing_name() {
        let d = tmp("unique");
        assert_eq!(unique_path(&d, "A", "mate"), d.join("A.mate"));
        fs::write(d.join("A.mate"), b"x").unwrap();
        assert_eq!(unique_path(&d, "A", "mate"), d.join("A (2).mate"));
        fs::write(d.join("A (2).mate"), b"x").unwrap();
        assert_eq!(unique_path(&d, "A", "mate"), d.join("A (3).mate"));
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn bulk_targets_mirror_folders_and_take_each_book_once() {
        let mut st = library();
        st.upsert_unit(&book("gone", "Gone", Some("uni"))).unwrap();
        st.soft_delete(mate_core::storage::EntityKind::Unit, "gone").unwrap();
        let tree = st.list_tree().unwrap();
        let got: Vec<(String, Vec<String>)> =
            bulk_targets(&tree, &ids(&["b1", "b3", "nope", "gone"]), &ids(&["uni", "missing"]))
                .into_iter()
                .map(|t| (t.unit_id, t.dirs))
                .collect();
        assert_eq!(
            got,
            vec![
                ("b2".to_string(), ids(&["Uni"])),
                ("b3".to_string(), ids(&["Uni", "Maths"])),
                ("b1".to_string(), vec![]),
            ]
        );
        // A subfolder selected on its own starts at its own name.
        let only = bulk_targets(&tree, &[], &ids(&["maths"]));
        assert_eq!(only, vec![BulkTarget { unit_id: "b3".into(), title: "C: notes".into(), dirs: ids(&["Maths"]) }]);
    }

    #[test]
    fn write_bulk_writes_one_archive_per_book_and_reuses_directories() {
        let d = tmp("write");
        let storage = Mutex::new(library());
        let tree = storage.lock().unwrap().list_tree().unwrap();
        let targets = bulk_targets(&tree, &ids(&["b1"]), &ids(&["uni"]));
        let first = write_bulk(&storage, &d.join("assets"), &d.join("out"), &targets);
        assert_eq!((first.written, first.failed.len()), (3, 0), "{:?}", first.failed);
        assert!(d.join("out").join("A.mate").is_file());
        assert!(d.join("out").join("Uni").join("B.mate").is_file());
        assert!(d.join("out").join("Uni").join("Maths").join("C notes.mate").is_file());
        // Again into the same place: the tree is reused and nothing is overwritten.
        let second = write_bulk(&storage, &d.join("assets"), &d.join("out"), &targets);
        assert_eq!(second.written, 3);
        assert!(d.join("out").join("Uni").join("B (2).mate").is_file());
        assert!(!d.join("out").join("Uni (2)").exists());
        // The archive is a real one.
        let bytes = fs::read(d.join("out").join("Uni").join("B.mate")).unwrap();
        assert!(bytes.starts_with(b"PK"));
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn write_bulk_reports_a_failure_and_continues() {
        let d = tmp("fail");
        let storage = Mutex::new(library());
        fs::create_dir_all(d.join("out")).unwrap();
        fs::write(d.join("out").join("Blocked"), b"a file where a directory is needed").unwrap();
        let targets = vec![
            BulkTarget { unit_id: "b2".into(), title: "B".into(), dirs: ids(&["Blocked"]) },
            BulkTarget { unit_id: "nope".into(), title: "Ghost".into(), dirs: vec![] },
            BulkTarget { unit_id: "b1".into(), title: "A".into(), dirs: vec![] },
        ];
        let report = write_bulk(&storage, &d.join("assets"), &d.join("out"), &targets);
        assert_eq!(report.written, 1);
        assert_eq!(report.failed.iter().map(|f| f.title.as_str()).collect::<Vec<_>>(), ["B", "Ghost"]);
        assert!(d.join("out").join("A.mate").is_file());
        let _ = fs::remove_dir_all(&d);
    }

    /// The entry names of a zip, in order, and each entry's first bytes.
    fn zip_entries(bytes: Vec<u8>) -> Vec<(String, Vec<u8>)> {
        use std::io::Read;
        let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
        (0..zip.len())
            .map(|i| {
                let mut entry = zip.by_index(i).unwrap();
                let mut head = Vec::new();
                entry.read_to_end(&mut head).unwrap();
                (entry.name().to_owned(), head)
            })
            .collect()
    }

    fn zip_of(storage: &Mutex<Storage>, targets: &[BulkTarget]) -> Result<(BulkExportReport, Vec<u8>), String> {
        let mut out = std::io::Cursor::new(Vec::new());
        let report = write_bulk_zip(storage, Path::new("no-assets"), &mut out, targets)?;
        Ok((report, out.into_inner()))
    }

    #[test]
    fn write_bulk_zip_holds_one_archive_per_book_under_its_folders() {
        let storage = Mutex::new(library());
        let tree = storage.lock().unwrap().list_tree().unwrap();
        let (report, bytes) = zip_of(&storage, &bulk_targets(&tree, &ids(&["b1"]), &ids(&["uni"]))).unwrap();
        assert_eq!((report.written, report.failed.len()), (3, 0), "{:?}", report.failed);
        let entries = zip_entries(bytes);
        let names: Vec<&str> = entries.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(names, ["Uni/B.mate", "Uni/Maths/C notes.mate", "A.mate"]);
        // Each entry is a real archive.
        assert!(entries.iter().all(|(_, b)| b.starts_with(b"PK")));
    }

    #[test]
    fn write_bulk_zip_numbers_clashing_titles() {
        let mut st = library();
        st.upsert_unit(&book("b4", "a", None)).unwrap();
        st.upsert_unit(&book("b5", "A?", None)).unwrap();
        st.upsert_unit(&book("b6", "Uni", None)).unwrap();
        let storage = Mutex::new(st);
        let targets = vec![
            BulkTarget { unit_id: "b2".into(), title: "B".into(), dirs: ids(&["Uni"]) },
            BulkTarget { unit_id: "b1".into(), title: "A".into(), dirs: vec![] },
            BulkTarget { unit_id: "b4".into(), title: "a".into(), dirs: vec![] },
            BulkTarget { unit_id: "b5".into(), title: "A?".into(), dirs: vec![] },
            BulkTarget { unit_id: "b6".into(), title: "Uni".into(), dirs: vec![] },
            BulkTarget { unit_id: "b3".into(), title: "B".into(), dirs: ids(&["Uni"]) },
        ];
        let (report, bytes) = zip_of(&storage, &targets).unwrap();
        assert_eq!(report.written, 6);
        let names: Vec<String> = zip_entries(bytes).into_iter().map(|(n, _)| n).collect();
        assert_eq!(names, ["Uni/B.mate", "A.mate", "a (2).mate", "A (3).mate", "Uni.mate", "Uni/B (2).mate"]);
    }

    #[test]
    fn write_bulk_zip_never_names_a_book_like_a_later_directory() {
        let mut st = library();
        st.upsert_bookshelf(&folder("xm", "X.mate", Some("uni"))).unwrap();
        st.upsert_unit(&book("bx", "X", Some("uni"))).unwrap();
        st.upsert_unit(&book("by", "Y", Some("xm"))).unwrap();
        let storage = Mutex::new(st);
        let targets = vec![
            BulkTarget { unit_id: "bx".into(), title: "X".into(), dirs: ids(&["Uni"]) },
            BulkTarget { unit_id: "by".into(), title: "Y".into(), dirs: ids(&["Uni", "X.mate"]) },
        ];
        let (report, bytes) = zip_of(&storage, &targets).unwrap();
        assert_eq!((report.written, report.failed.len()), (2, 0), "{:?}", report.failed);
        let names: Vec<String> = zip_entries(bytes).into_iter().map(|(n, _)| n).collect();
        assert_eq!(names, ["Uni/X (2).mate", "Uni/X.mate/Y.mate"]);
        let distinct: HashSet<&String> = names.iter().collect();
        assert_eq!(distinct.len(), names.len());
        for file in &names {
            let as_dir = format!("{}/", file.to_lowercase());
            assert!(!names.iter().any(|n| n.to_lowercase().starts_with(&as_dir)), "{file} is also a directory");
        }
    }

    #[test]
    fn write_bulk_zip_reports_a_failing_book_and_keeps_the_rest() {
        let storage = Mutex::new(library());
        let targets = vec![
            BulkTarget { unit_id: "nope".into(), title: "Ghost".into(), dirs: vec![] },
            BulkTarget { unit_id: "b1".into(), title: "A".into(), dirs: vec![] },
        ];
        let (report, bytes) = zip_of(&storage, &targets).unwrap();
        assert_eq!(report.written, 1);
        assert_eq!(report.failed.iter().map(|f| f.title.as_str()).collect::<Vec<_>>(), ["Ghost"]);
        let names: Vec<String> = zip_entries(bytes).into_iter().map(|(n, _)| n).collect();
        assert_eq!(names, ["A.mate"]);
    }

    #[test]
    fn write_bulk_zip_is_an_error_when_nothing_is_written() {
        let storage = Mutex::new(library());
        assert_eq!(zip_of(&storage, &[]).unwrap_err(), NOTHING_TO_EXPORT);
        let ghosts = vec![BulkTarget { unit_id: "nope".into(), title: "Ghost".into(), dirs: vec![] }];
        let err = zip_of(&storage, &ghosts).unwrap_err();
        assert!(err.starts_with(NONE_EXPORTED) && err.contains("Ghost"), "{err}");
        // Through the atomic writer, a failed export leaves no file behind.
        let d = tmp("zipfail");
        let path = d.join("out.zip");
        let res = write_atomically_with(&path, |f| write_bulk_zip(&storage, &d, f, &ghosts));
        assert!(res.is_err());
        assert!(!path.exists() && !d.join("out.zip.tmp").exists());
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn bulk_zip_title_names_a_lone_folder_or_the_date() {
        let tree = library().list_tree().unwrap();
        assert_eq!(bulk_zip_title(&tree, &[], &ids(&["maths"]), "2026-12-17"), "Maths");
        assert_eq!(bulk_zip_title(&tree, &ids(&["b1"]), &ids(&["maths"]), "2026-12-17"), "Mate export 2026-12-17");
        assert_eq!(bulk_zip_title(&tree, &[], &ids(&["uni", "maths"]), "2026-12-17"), "Mate export 2026-12-17");
        assert_eq!(bulk_zip_title(&tree, &[], &ids(&["missing"]), "2026-12-17"), "Mate export 2026-12-17");
    }
}
