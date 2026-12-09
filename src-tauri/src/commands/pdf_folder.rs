//! "Import folder…": listing the PDFs of a picked folder and of its subfolders, each with the
//! chain of directories that leads to it, so the frontend can mirror the structure as Library
//! folders. The walk reads names only; each PDF is validated later by `read_shared_pdf`.

use std::fs;
use std::path::Path;

use serde::Serialize;

/// Most PDFs one folder import accepts.
pub const MAX_FOLDER_PDFS: usize = 500;
/// Most directory levels below the picked folder.
pub const MAX_FOLDER_DEPTH: usize = 8;

/// Most directory entries the walk looks at before giving up (a home folder or a whole drive).
pub const MAX_FOLDER_ENTRIES: usize = 20_000;

pub const TOO_MANY_ENTRIES: &str = "This folder holds too many files to search. Pick a smaller folder.";
pub const TOO_MANY_PDFS: &str = "This folder holds more than 500 PDFs. Import it in smaller parts.";
pub const TOO_DEEP: &str = "This folder is nested more than 8 levels deep. Import its subfolders separately.";
pub const NOT_A_FOLDER: &str = "That folder could not be read.";

/// One PDF found by the walk.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderPdf {
    pub path: String,
    /// Directory names from the picked folder (not included) down to the file's directory.
    pub dirs: Vec<String>,
    /// The file name without its extension.
    pub name: String,
}

/// The picked folder's name and its PDFs, in the order they are imported.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfFolder {
    pub name: String,
    pub files: Vec<FolderPdf>,
}

fn is_pdf(path: &Path) -> bool {
    path.extension().is_some_and(|e| e.eq_ignore_ascii_case("pdf"))
}

/// Hidden entries are left out: a leading dot, and on Windows the hidden and system attributes
/// (`AppData`, `$RECYCLE.BIN`).
fn is_hidden(name: &str, meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const HIDDEN_OR_SYSTEM: u32 = 0x2 | 0x4;
        if meta.file_attributes() & HIDDEN_OR_SYSTEM != 0 {
            return true;
        }
    }
    let _ = meta;
    name.starts_with('.')
}

/// The key names are sorted by within one folder: without regard to case. Shared with the ZIP
/// listing ([`super::pdf_zip`]) so both import in the same order.
pub(crate) fn name_order(name: &str) -> String {
    name.to_lowercase()
}

/// Counts one more directory entry against [`MAX_FOLDER_ENTRIES`].
fn spend(budget: &mut usize) -> Result<(), String> {
    *budget = budget.checked_sub(1).ok_or_else(|| TOO_MANY_ENTRIES.to_string())?;
    Ok(())
}

/// Adds the PDFs of `dir` (first) and of its subdirectories to `out`, names sorted without regard
/// to case. Hidden entries (leading dot) and symlinks are skipped.
fn walk(
    dir: &Path,
    dirs: &mut Vec<String>,
    out: &mut Vec<FolderPdf>,
    budget: &mut usize,
    top: bool,
) -> Result<(), String> {
    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) if top => return Err(NOT_A_FOLDER.into()),
        // A subfolder that cannot be read is left out.
        Err(_) => return Ok(()),
    };
    let mut files = Vec::new();
    let mut subdirs = Vec::new();
    for entry in entries.flatten() {
        spend(budget)?;
        let name = entry.file_name().to_string_lossy().into_owned();
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else { continue };
        if meta.file_type().is_symlink() || is_hidden(&name, &meta) {
            continue;
        }
        if meta.is_dir() {
            subdirs.push((name, path));
        } else if meta.is_file() && is_pdf(&path) {
            files.push((name, path));
        }
    }
    files.sort_by_key(|(n, _)| name_order(n));
    subdirs.sort_by_key(|(n, _)| name_order(n));
    for (_, path) in files {
        if out.len() >= MAX_FOLDER_PDFS {
            return Err(TOO_MANY_PDFS.into());
        }
        let name = path.file_stem().map(|s| s.to_string_lossy().trim().to_owned()).unwrap_or_default();
        out.push(FolderPdf {
            path: path.to_string_lossy().into_owned(),
            dirs: dirs.clone(),
            name: if name.is_empty() { "PDF".into() } else { name },
        });
    }
    for (name, path) in subdirs {
        if dirs.len() >= MAX_FOLDER_DEPTH {
            // Too deep only matters when something is down there.
            if holds_pdf(&path, budget, 0)? {
                return Err(TOO_DEEP.into());
            }
            continue;
        }
        dirs.push(name);
        let result = walk(&path, dirs, out, budget, false);
        dirs.pop();
        result?;
    }
    Ok(())
}

/// True when `dir` or a directory below it (at most 32 levels further) holds a PDF.
fn holds_pdf(dir: &Path, budget: &mut usize, depth: usize) -> Result<bool, String> {
    if depth > 32 {
        return Ok(false);
    }
    let Ok(entries) = fs::read_dir(dir) else { return Ok(false) };
    for entry in entries.flatten() {
        spend(budget)?;
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else { continue };
        if meta.file_type().is_symlink() || is_hidden(&entry.file_name().to_string_lossy(), &meta) {
            continue;
        }
        if (meta.is_file() && is_pdf(&path)) || (meta.is_dir() && holds_pdf(&path, budget, depth + 1)?) {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Lists the PDFs in `root` and below it.
pub fn walk_pdf_folder(root: &Path) -> Result<PdfFolder, String> {
    if !fs::metadata(root).is_ok_and(|m| m.is_dir()) {
        return Err(NOT_A_FOLDER.into());
    }
    let name = root
        .file_name()
        .map(|n| n.to_string_lossy().trim().to_owned())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| root.to_string_lossy().trim_end_matches(['\\', '/', ':']).to_owned());
    let mut files = Vec::new();
    let mut budget = MAX_FOLDER_ENTRIES;
    walk(root, &mut Vec::new(), &mut files, &mut budget, true)?;
    Ok(PdfFolder { name, files })
}

/// Lists the PDFs of the folder picked for "Import folder…" (reads directory names only).
#[tauri::command]
pub async fn list_pdf_folder(path: String) -> Result<PdfFolder, String> {
    tauri::async_runtime::spawn_blocking(move || walk_pdf_folder(Path::new(&path)))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("mate-pdf-folder-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn touch(path: &Path) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, b"").unwrap();
    }

    fn listed(folder: &PdfFolder) -> Vec<(String, Vec<String>)> {
        folder.files.iter().map(|f| (f.name.clone(), f.dirs.clone())).collect()
    }

    #[test]
    fn lists_pdfs_with_relative_dirs() {
        let d = temp("list");
        let uni = d.join("Uni");
        touch(&uni.join("a.pdf"));
        touch(&uni.join("Maths").join("b.PDF"));
        touch(&uni.join("Maths").join("notes.txt"));
        touch(&uni.join(".hidden").join("c.pdf"));
        fs::create_dir_all(uni.join("Empty")).unwrap();
        let folder = walk_pdf_folder(&uni).unwrap();
        assert_eq!(folder.name, "Uni");
        assert_eq!(listed(&folder), vec![("a".to_string(), vec![]), ("b".to_string(), vec!["Maths".to_string()])]);
        assert!(folder.files[1].path.ends_with("b.PDF"));
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn sorts_files_before_subfolders_case_insensitively() {
        let d = temp("sort");
        touch(&d.join("b.pdf"));
        touch(&d.join("A.pdf"));
        touch(&d.join("Z").join("x.pdf"));
        touch(&d.join("c").join("y.pdf"));
        let names: Vec<String> = walk_pdf_folder(&d).unwrap().files.into_iter().map(|f| f.name).collect();
        assert_eq!(names, ["A", "b", "y", "x"]);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn refuses_more_than_500_pdfs() {
        let d = temp("many");
        for i in 0..MAX_FOLDER_PDFS {
            touch(&d.join(format!("{i}.pdf")));
        }
        assert_eq!(walk_pdf_folder(&d).unwrap().files.len(), MAX_FOLDER_PDFS);
        touch(&d.join("one-more.pdf"));
        assert_eq!(walk_pdf_folder(&d).unwrap_err(), TOO_MANY_PDFS);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn refuses_more_than_8_levels() {
        let d = temp("deep");
        let mut at = d.clone();
        for i in 0..MAX_FOLDER_DEPTH {
            at = at.join(format!("l{i}"));
        }
        touch(&at.join("ok.pdf"));
        let folder = walk_pdf_folder(&d).unwrap();
        assert_eq!(folder.files[0].dirs.len(), MAX_FOLDER_DEPTH);
        // A deeper directory without PDFs is ignored; with one, the import is refused.
        fs::create_dir_all(at.join("deeper")).unwrap();
        assert_eq!(walk_pdf_folder(&d).unwrap().files.len(), 1);
        touch(&at.join("deeper").join("no.pdf"));
        assert_eq!(walk_pdf_folder(&d).unwrap_err(), TOO_DEEP);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn gives_up_on_a_folder_with_too_many_entries() {
        let d = temp("budget");
        touch(&d.join("a.pdf"));
        let mut out = Vec::new();
        let mut budget = 3;
        for i in 0..3 {
            touch(&d.join(format!("note{i}.txt")));
        }
        assert_eq!(walk(&d, &mut Vec::new(), &mut out, &mut budget, true).unwrap_err(), TOO_MANY_ENTRIES);
        let mut budget = 4;
        out.clear();
        walk(&d, &mut Vec::new(), &mut out, &mut budget, true).unwrap();
        assert_eq!(out.len(), 1);
        let _ = fs::remove_dir_all(&d);
    }

    #[cfg(windows)]
    #[test]
    fn skips_hidden_folders_on_windows() {
        let d = temp("hidden");
        touch(&d.join("Shown").join("a.pdf"));
        touch(&d.join("Secret").join("b.pdf"));
        let status = std::process::Command::new("attrib").arg("+h").arg(d.join("Secret")).status().unwrap();
        assert!(status.success());
        let names: Vec<String> = walk_pdf_folder(&d).unwrap().files.into_iter().map(|f| f.name).collect();
        assert_eq!(names, ["a"]);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn a_file_is_not_a_folder() {
        let d = temp("file");
        let file = d.join("a.pdf");
        touch(&file);
        assert_eq!(walk_pdf_folder(&file).unwrap_err(), NOT_A_FOLDER);
        assert_eq!(walk_pdf_folder(&d.join("gone")).unwrap_err(), NOT_A_FOLDER);
        let _ = fs::remove_dir_all(&d);
    }
}
