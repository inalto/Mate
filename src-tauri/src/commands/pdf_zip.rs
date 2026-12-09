//! A ZIP of PDFs opened in Mate: GoodNotes exports a folder (or several documents) as one `.zip`
//! holding the PDFs with the folder structure preserved. The PDFs are extracted to a fresh folder
//! under `data_dir/incoming/` (pruned like other received files) and listed with the chain of
//! folders that leads to each in the archive, in the shape "Import folder…" uses
//! ([`super::pdf_folder::PdfFolder`]), so the frontend creates one book per PDF inside matching
//! Library folders. Each PDF is validated later by `read_shared_pdf`.
//!
//! Entry names are never used as paths on disk: each PDF is written as `<n>.pdf` directly in the
//! output folder, and its folders and title come from the name's components only.

use std::cmp::Ordering;
use std::fs;
use std::io::Read;
use std::path::Path;

use tauri::{AppHandle, Manager};

use super::pdf::MAX_PDF_IMPORT_BYTES;
use super::pdf_folder::{FolderPdf, MAX_FOLDER_DEPTH, MAX_FOLDER_ENTRIES, MAX_FOLDER_PDFS, PdfFolder, name_order};
use crate::state::AppState;

/// Most bytes one ZIP may unpack to, all its PDFs together.
pub const MAX_ZIP_UNPACKED_BYTES: u64 = 2 * 1024 * 1024 * 1024;

pub const NOT_A_ZIP: &str = "That file is not a ZIP archive, or it could not be read.";
pub const MATE_ARCHIVE_ZIP: &str = "This ZIP is a Mate archive, not a set of PDFs. Import it as a Mate archive.";
pub const ZIP_TOO_MANY_ENTRIES: &str = "This ZIP holds too many files. Export smaller parts.";
pub const ZIP_TOO_MANY_PDFS: &str = "This ZIP holds more than 500 PDFs. Export it in smaller parts.";
pub const ZIP_TOO_DEEP: &str = "This ZIP is nested more than 8 folders deep. Export its subfolders separately.";
pub const ZIP_TOO_LARGE: &str = "This ZIP unpacks to more than 2 GiB of PDFs. Export it in smaller parts.";

/// Size limits of an extraction, injectable for tests.
#[derive(Clone, Copy)]
struct Limits {
    /// Largest PDF kept: an entry is written as at most `per_entry + 1` bytes.
    per_entry: u64,
    /// Most bytes written for the whole archive.
    total: u64,
}

const LIMITS: Limits = Limits { per_entry: MAX_PDF_IMPORT_BYTES, total: MAX_ZIP_UNPACKED_BYTES };

/// A PDF entry of the archive, before extraction.
struct Candidate {
    /// Index of the entry in the archive.
    index: usize,
    /// Folder names, outermost first.
    dirs: Vec<String>,
    /// The entry's file name (last component), with its extension.
    file: String,
}

/// The folders and file name of the entry `name`, or `None` when it is not a PDF to import: a
/// directory, a hidden or `__MACOSX` component, a `..` component, or not ending in `.pdf`.
/// Components are split on `/` and `\`; empty and `.` components are dropped.
fn pdf_entry_parts(name: &str) -> Option<(Vec<String>, String)> {
    let mut parts = Vec::new();
    for c in name.split(['/', '\\']) {
        match c {
            "" | "." => continue,
            ".." => return None,
            _ if c.starts_with('.') || c == "__MACOSX" => return None,
            _ => parts.push(c.to_owned()),
        }
    }
    let file = parts.pop()?;
    let is_pdf = file.len() > 4 && file.get(file.len() - 4..).is_some_and(|e| e.eq_ignore_ascii_case(".pdf"));
    is_pdf.then_some((parts, file))
}

/// The title of a PDF entry: its file name without `.pdf`, trimmed; `PDF` when nothing is left.
fn title_of(file: &str) -> String {
    let stem = file[..file.len() - 4].trim();
    if stem.is_empty() { "PDF".into() } else { stem.to_owned() }
}

/// Orders names like the folder walk does: without regard to case, the exact name breaking ties
/// so that two folders differing only in case stay apart.
fn cmp_names(a: &str, b: &str) -> Ordering {
    name_order(a).cmp(&name_order(b)).then_with(|| a.cmp(b))
}

/// The order of [`super::pdf_folder::walk_pdf_folder`]: within a folder its PDFs first, then its
/// subfolders, each sorted without regard to case.
fn walk_order(a: &Candidate, b: &Candidate) -> Ordering {
    let mut i = 0;
    loop {
        match (a.dirs.get(i), b.dirs.get(i)) {
            (Some(x), Some(y)) => match cmp_names(x, y) {
                Ordering::Equal => i += 1,
                o => return o,
            },
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (None, None) => return name_order(&a.file).cmp(&name_order(&b.file)),
        }
    }
}

fn read_err(e: impl std::fmt::Display) -> String {
    log::warn!("mate: zip read failed: {e}");
    NOT_A_ZIP.to_string()
}

/// Extracts the PDFs of the ZIP at `zip_path` into `out_dir` (created when there is a PDF) as
/// `1.pdf`, `2.pdf`… and lists them. See the module docs for the rules.
pub fn extract_pdf_zip_to(zip_path: &Path, out_dir: &Path) -> Result<PdfFolder, String> {
    extract_with(zip_path, out_dir, LIMITS)
}

/// [`extract_pdf_zip_to`] with the size limits passed in. Each entry is written as at most
/// `per_entry + 1` bytes: enough for `store_pdf` to refuse an oversized PDF with its own
/// sentence, while a zip bomb cannot fill the disk; all entries together stop at `total`.
fn extract_with(zip_path: &Path, out_dir: &Path, limits: Limits) -> Result<PdfFolder, String> {
    let file = fs::File::open(zip_path).map_err(read_err)?;
    let mut archive = zip::ZipArchive::new(file).map_err(read_err)?;
    if archive.index_for_name("manifest.json").is_some() {
        return Err(MATE_ARCHIVE_ZIP.into());
    }
    if archive.len() > MAX_FOLDER_ENTRIES {
        return Err(ZIP_TOO_MANY_ENTRIES.into());
    }
    let mut candidates = Vec::new();
    for index in 0..archive.len() {
        let entry = archive.by_index_raw(index).map_err(read_err)?;
        if entry.is_dir() {
            continue;
        }
        let Some((dirs, file)) = pdf_entry_parts(entry.name()) else { continue };
        if dirs.len() > MAX_FOLDER_DEPTH {
            return Err(ZIP_TOO_DEEP.into());
        }
        if candidates.len() >= MAX_FOLDER_PDFS {
            return Err(ZIP_TOO_MANY_PDFS.into());
        }
        candidates.push(Candidate { index, dirs, file });
    }
    candidates.sort_by(walk_order);
    let name = zip_path
        .file_stem()
        .map(|s| s.to_string_lossy().trim().to_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "ZIP".into());
    if candidates.is_empty() {
        return Ok(PdfFolder { name, files: Vec::new() });
    }
    let result = extract_all(&mut archive, &candidates, out_dir, limits);
    if result.is_err() {
        let _ = fs::remove_dir_all(out_dir);
    }
    Ok(PdfFolder { name, files: result? })
}

/// Writes each candidate to `out_dir/<n>.pdf` (n from 1, in order). An entry declaring more than
/// `per_entry` bytes is not unpacked: its file only gets the length `per_entry + 1` (no data), so
/// `store_pdf` refuses it as too large from its size. An entry lying about its size is still cut
/// at `per_entry + 1` bytes. Fails once more than `total` bytes were written.
fn extract_all<R: Read + std::io::Seek>(
    archive: &mut zip::ZipArchive<R>,
    candidates: &[Candidate],
    out_dir: &Path,
    limits: Limits,
) -> Result<Vec<FolderPdf>, String> {
    fs::create_dir_all(out_dir).map_err(|e| e.to_string())?;
    let mut files = Vec::with_capacity(candidates.len());
    let mut written: u64 = 0;
    for (n, c) in candidates.iter().enumerate() {
        let entry = archive.by_index(c.index).map_err(read_err)?;
        let path = out_dir.join(format!("{}.pdf", n + 1));
        let mut out = fs::File::create(&path).map_err(|e| e.to_string())?;
        if entry.size() > limits.per_entry {
            // Counted against the budget too: some file systems reserve the space of a set length.
            written += limits.per_entry + 1;
            if written > limits.total {
                return Err(ZIP_TOO_LARGE.into());
            }
            out.set_len(limits.per_entry + 1).map_err(|e| e.to_string())?;
        } else {
            // Never more than the budget left (plus one byte, to notice going over).
            let room = limits.total.saturating_sub(written);
            let cap = (limits.per_entry + 1).min(room + 1);
            written += std::io::copy(&mut entry.take(cap), &mut out).map_err(read_err)?;
            if written > limits.total {
                return Err(ZIP_TOO_LARGE.into());
            }
        }
        files.push(FolderPdf { path: path.to_string_lossy().into_owned(), dirs: c.dirs.clone(), name: title_of(&c.file) });
    }
    Ok(files)
}

/// Extracts the PDFs of the ZIP at `path` (a GoodNotes folder export) under
/// `data_dir/incoming/<id>/` and lists them with their folders. On Android a picked `content://`
/// URI is materialised first, like `read_shared_pdf` does.
#[tauri::command]
pub async fn extract_pdf_zip(app: AppHandle, path: String) -> Result<PdfFolder, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let path = super::incoming::materialize(&app, &state.data_dir, &path)?;
        log::info!("mate: extract_pdf_zip {}", path.display());
        let out = state.data_dir.join(super::incoming::INCOMING_DIR).join(mate_core::model::new_id());
        extract_pdf_zip_to(&path, &out)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::path::PathBuf;

    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("mate-pdf-zip-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    /// Writes a deflated zip at `dir/name` holding `entries` (a name ending in `/` is a directory).
    fn make_zip(dir: &Path, name: &str, entries: &[(&str, &str)]) -> PathBuf {
        let path = dir.join(name);
        let mut zip = zip::ZipWriter::new(fs::File::create(&path).unwrap());
        let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        for (n, bytes) in entries {
            if n.ends_with('/') {
                zip.add_directory(*n, opts).unwrap();
            } else {
                zip.start_file(*n, opts).unwrap();
                zip.write_all(bytes.as_bytes()).unwrap();
            }
        }
        zip.finish().unwrap();
        path
    }

    fn listed(folder: &PdfFolder) -> Vec<(String, Vec<String>)> {
        folder.files.iter().map(|f| (f.name.clone(), f.dirs.clone())).collect()
    }

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn keeps_nested_folders_in_walk_order() {
        let d = temp("nested");
        let zip = make_zip(
            &d,
            "My Export.zip",
            &[
                ("Uni/", ""),
                ("Uni/Maths/Algebra.PDF", "%PDF-1.7 algebra"),
                ("Uni/b.pdf", "%PDF-1.7 b"),
                ("Uni/A.pdf", "%PDF-1.7 A"),
                ("Uni/Chemistry/Lab 1.pdf", "%PDF-1.7 lab"),
                ("Top.pdf", "%PDF-1.7 top"),
                ("Ünïcode/Èssai .pdf", "%PDF-1.7 u"),
            ],
        );
        let out = d.join("out");
        let folder = extract_pdf_zip_to(&zip, &out).unwrap();
        assert_eq!(folder.name, "My Export");
        assert_eq!(
            listed(&folder),
            vec![
                ("Top".to_string(), vec![]),
                ("A".to_string(), s(&["Uni"])),
                ("b".to_string(), s(&["Uni"])),
                ("Lab 1".to_string(), s(&["Uni", "Chemistry"])),
                ("Algebra".to_string(), s(&["Uni", "Maths"])),
                ("Èssai".to_string(), s(&["Ünïcode"])),
            ]
        );
        for (i, f) in folder.files.iter().enumerate() {
            assert_eq!(Path::new(&f.path), out.join(format!("{}.pdf", i + 1)));
        }
        assert_eq!(fs::read(&folder.files[3].path).unwrap(), b"%PDF-1.7 lab");
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn skips_non_pdf_hidden_and_macosx_entries() {
        let d = temp("skip");
        let zip = make_zip(
            &d,
            "x.zip",
            &[
                ("notes.txt", "x"),
                (".hidden.pdf", "%PDF"),
                (".Trash/a.pdf", "%PDF"),
                ("__MACOSX/Uni/._a.pdf", "x"),
                ("__MACOSX/a.pdf", "x"),
                ("Uni/a.pdf", "%PDF-1.7"),
                ("Uni/pdf", "x"),
                ("Uni/.pdf", "x"),
                ("folder.pdf/", ""),
            ],
        );
        let folder = extract_pdf_zip_to(&zip, &d.join("out")).unwrap();
        assert_eq!(listed(&folder), vec![("a".to_string(), s(&["Uni"]))]);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn entry_names_never_become_paths_on_disk() {
        let d = temp("slip");
        let zip = make_zip(
            &d,
            "x.zip",
            &[("../evil.pdf", "%PDF evil"), ("a/../../evil2.pdf", "%PDF evil"), ("/abs/x.pdf", "%PDF abs"), ("\\win\\y.pdf", "%PDF win")],
        );
        let out = d.join("deep").join("out");
        let folder = extract_pdf_zip_to(&zip, &out).unwrap();
        // Entries with `..` are skipped; absolute ones keep their components as folders only.
        assert_eq!(listed(&folder), vec![("x".to_string(), s(&["abs"])), ("y".to_string(), s(&["win"]))]);
        assert!(!d.join("deep").join("evil.pdf").exists() && !d.join("evil2.pdf").exists());
        assert!(!Path::new("/abs/x.pdf").exists());
        let mut written: Vec<String> =
            fs::read_dir(&out).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        written.sort();
        assert_eq!(written, ["1.pdf", "2.pdf"]);
        assert_eq!(fs::read_dir(d.join("deep")).unwrap().count(), 1);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn refuses_more_than_500_pdfs() {
        let d = temp("many");
        let names: Vec<String> = (0..=MAX_FOLDER_PDFS).map(|i| format!("{i}.pdf")).collect();
        let entries: Vec<(&str, &str)> = names.iter().map(|n| (n.as_str(), "%PDF")).collect();
        let zip = make_zip(&d, "many.zip", &entries);
        let out = d.join("out");
        assert_eq!(extract_pdf_zip_to(&zip, &out).unwrap_err(), ZIP_TOO_MANY_PDFS);
        assert!(!out.exists());
        let ok = make_zip(&d, "ok.zip", &entries[..MAX_FOLDER_PDFS]);
        assert_eq!(extract_pdf_zip_to(&ok, &out).unwrap().files.len(), MAX_FOLDER_PDFS);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn refuses_more_than_8_levels() {
        let d = temp("deep");
        let ok = format!("{}ok.pdf", "l/".repeat(MAX_FOLDER_DEPTH));
        let deep = format!("{}no.pdf", "l/".repeat(MAX_FOLDER_DEPTH + 1));
        let notes = format!("{}notes.txt", "l/".repeat(MAX_FOLDER_DEPTH + 1));
        let zip = make_zip(&d, "a.zip", &[(ok.as_str(), "%PDF"), (notes.as_str(), "x")]);
        assert_eq!(extract_pdf_zip_to(&zip, &d.join("a")).unwrap().files[0].dirs.len(), MAX_FOLDER_DEPTH);
        let zip = make_zip(&d, "b.zip", &[(ok.as_str(), "%PDF"), (deep.as_str(), "%PDF")]);
        assert_eq!(extract_pdf_zip_to(&zip, &d.join("b")).unwrap_err(), ZIP_TOO_DEEP);
        assert!(!d.join("b").exists());
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn refuses_a_mate_archive() {
        let d = temp("mate");
        let zip = make_zip(&d, "book.zip", &[("manifest.json", "{}"), ("assets/a.pdf", "%PDF")]);
        assert_eq!(extract_pdf_zip_to(&zip, &d.join("out")).unwrap_err(), MATE_ARCHIVE_ZIP);
        assert!(!d.join("out").exists());
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn truncates_an_oversized_entry_to_cap_plus_one() {
        let d = temp("cap");
        let big = "x".repeat(100);
        let zip = make_zip(&d, "x.zip", &[("big.pdf", &big), ("small.pdf", "%PDF")]);
        let folder = extract_with(&zip, &d.join("out"), Limits { per_entry: 10, total: 1000 }).unwrap();
        // Declared larger than the cap: only sized, nothing unpacked.
        assert_eq!(fs::metadata(&folder.files[0].path).unwrap().len(), 11);
        assert_eq!(fs::read(&folder.files[0].path).unwrap(), [0u8; 11]);
        assert_eq!(fs::read(&folder.files[1].path).unwrap(), b"%PDF");
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn an_entry_lying_about_its_size_is_cut_at_cap_plus_one() {
        let d = temp("lie");
        let zip = make_zip(&d, "x.zip", &[("big.pdf", &"x".repeat(100))]);
        // Lower the declared size in the local header (offset 22) and central directory entry
        // (offset 24 from its signature) to 5 bytes.
        let mut bytes = fs::read(&zip).unwrap();
        bytes[22..26].copy_from_slice(&5u32.to_le_bytes());
        let cd = bytes.windows(4).position(|w| w == b"PK\x01\x02").unwrap();
        bytes[cd + 24..cd + 28].copy_from_slice(&5u32.to_le_bytes());
        fs::write(&zip, &bytes).unwrap();
        let out = d.join("out");
        // The reader either stops at the declared size or the cap; it never writes more than cap + 1.
        if let Ok(folder) = extract_with(&zip, &out, Limits { per_entry: 10, total: 1000 }) {
            assert!(fs::metadata(&folder.files[0].path).unwrap().len() <= 11);
        } else {
            assert!(!out.exists());
        }
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn refuses_a_zip_unpacking_past_the_total_budget() {
        let d = temp("budget");
        let zip = make_zip(&d, "x.zip", &[("a.pdf", &"a".repeat(40)), ("b.pdf", &"b".repeat(40)), ("c.pdf", &"c".repeat(40))]);
        let out = d.join("out");
        let err = extract_with(&zip, &out, Limits { per_entry: 50, total: 100 }).unwrap_err();
        assert_eq!(err, ZIP_TOO_LARGE);
        assert!(!out.exists());
        let folder = extract_with(&zip, &out, Limits { per_entry: 50, total: 120 }).unwrap();
        assert_eq!(folder.files.len(), 3);
        // Oversized entries that are only sized count against the budget too.
        let _ = fs::remove_dir_all(&out);
        let err = extract_with(&zip, &out, Limits { per_entry: 10, total: 30 }).unwrap_err();
        assert_eq!(err, ZIP_TOO_LARGE);
        assert!(!out.exists());
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn zip_messages_speak_of_the_zip() {
        for m in [ZIP_TOO_MANY_ENTRIES, ZIP_TOO_MANY_PDFS, ZIP_TOO_DEEP, ZIP_TOO_LARGE, MATE_ARCHIVE_ZIP] {
            assert!(m.starts_with("This ZIP"), "{m}");
        }
    }

    #[test]
    fn no_pdf_is_an_empty_list_and_a_non_zip_an_error() {
        let d = temp("empty");
        let zip = make_zip(&d, "x.zip", &[("a.txt", "x")]);
        let out = d.join("out");
        let folder = extract_pdf_zip_to(&zip, &out).unwrap();
        assert!(folder.files.is_empty() && !out.exists());
        let not = d.join("not.zip");
        fs::write(&not, "hello").unwrap();
        assert_eq!(extract_pdf_zip_to(&not, &out).unwrap_err(), NOT_A_ZIP);
        assert_eq!(extract_pdf_zip_to(&d.join("missing.zip"), &out).unwrap_err(), NOT_A_ZIP);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn a_corrupt_entry_removes_the_output_folder() {
        let d = temp("corrupt");
        let zip = make_zip(&d, "x.zip", &[("a.pdf", &"%".repeat(4000)), ("b.pdf", "%PDF")]);
        // Damage the deflated data of the first entry (just after its 30-byte header and name).
        let mut bytes = fs::read(&zip).unwrap();
        for b in &mut bytes[40..60] {
            *b ^= 0xFF;
        }
        fs::write(&zip, &bytes).unwrap();
        let out = d.join("out");
        assert!(extract_pdf_zip_to(&zip, &out).is_err());
        assert!(!out.exists());
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn entry_parts_follow_the_rules() {
        assert_eq!(pdf_entry_parts("a/./b//c.pdf"), Some((s(&["a", "b"]), "c.pdf".into())));
        assert_eq!(pdf_entry_parts("a/../c.pdf"), None);
        assert_eq!(pdf_entry_parts("a\\b\\c.Pdf"), Some((s(&["a", "b"]), "c.Pdf".into())));
        assert_eq!(pdf_entry_parts(".pdf"), None);
        assert_eq!(title_of("  .pdf"), "PDF");
        assert_eq!(title_of(" Lecture 4 .pdf"), "Lecture 4");
    }
}
