//! Exporting several books at once from the Library's selection: one `.mate` archive per book,
//! written into a directory the user picks, with selected folders mirrored as subdirectories.
//! Nothing that exists is overwritten, and one book that cannot be written does not stop the rest.

use std::collections::HashSet;
use std::fs;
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
    /// The directory the archives went to.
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
            let bytes = {
                let storage = storage.lock().map_err(|e| e.to_string())?;
                export_unit(&storage, &target.unit_id, assets_dir, Recordings::Exclude).map_err(|e| match e {
                    mate_core::storage::StorageError::NotFound(_) => NO_LONGER_THERE.to_owned(),
                    other => other.to_string(),
                })?
            };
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

/// Mobile has no folder picker; the Library does not offer bulk export there.
#[cfg(mobile)]
#[tauri::command]
pub async fn export_units_to_folder(
    _app: AppHandle,
    _unit_ids: Vec<String>,
    _folder_ids: Vec<String>,
) -> Result<Option<BulkExportReport>, String> {
    Err(crate::commands::NOT_ON_MOBILE.into())
}

#[cfg(test)]
mod tests {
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
}
