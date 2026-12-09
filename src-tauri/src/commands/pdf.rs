//! PDF import plumbing: validating and storing a PDF picked, dropped or opened through the `.pdf`
//! file association, and the pending-open-file handshake with the frontend.
//!
//! A PDF opened from the OS arrives as a path in `argv` at startup, as the argv of a second
//! instance forwarded by the single-instance plugin while running (Windows/Linux: every open starts
//! a new process), or as `RunEvent::Opened` (macOS). Until the frontend asks for it
//! (`take_pending_open_files`) the paths are parked; after that, later opens are emitted as the
//! `incoming-file-open` event instead, one per file. A `.zip` (a GoodNotes folder export holding
//! PDFs) takes the same route; the frontend then calls `extract_pdf_zip` on it.

use std::fs;
use std::path::Path;
use std::sync::Mutex;

use mate_core::assets::{self, AssetInfo, AssetKind};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::state::AppState;

/// Largest PDF accepted for import.
pub const MAX_PDF_IMPORT_BYTES: u64 = 50 * 1024 * 1024;

pub const TOO_LARGE: &str = "PDF is larger than 50 MiB.";
pub const NOT_A_PDF: &str = "That file is not a PDF.";

/// Event carrying the path of a PDF (or of a ZIP of PDFs) opened while the app is running.
pub const INCOMING_FILE_OPEN: &str = "incoming-file-open";

/// PDF and ZIP paths waiting for the frontend, and whether the frontend has started asking.
#[derive(Default)]
pub struct PendingOpenFile {
    inner: Mutex<(Vec<String>, bool)>,
}

impl PendingOpenFile {
    pub fn new(paths: Vec<String>) -> PendingOpenFile {
        PendingOpenFile { inner: Mutex::new((paths, false)) }
    }

    /// The parked paths (once); marks the frontend as listening.
    pub fn take(&self) -> Vec<String> {
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        g.1 = true;
        std::mem::take(&mut g.0)
    }

    /// Park `path` unless the frontend is already listening; true when it should be emitted instead.
    pub fn offer(&self, path: String) -> bool {
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if g.1 {
            return true;
        }
        g.0.push(path);
        false
    }
}

/// True when `path` names a `.pdf` or a `.zip` file (by extension, case-insensitive): a ZIP is
/// expected to hold PDFs (a GoodNotes folder export), see [`super::pdf_zip`].
pub fn is_pdf_or_zip_path(path: &str) -> bool {
    Path::new(path).extension().is_some_and(|e| e.eq_ignore_ascii_case("pdf") || e.eq_ignore_ascii_case("zip"))
}

/// Every `.pdf` and `.zip` argument after the program name, in order, made absolute against `cwd`
/// (the working directory of the process that received the arguments) when relative.
pub fn pdf_paths_from_args(args: impl IntoIterator<Item = String>, cwd: &Path) -> Vec<String> {
    args.into_iter()
        .skip(1)
        .filter(|a| is_pdf_or_zip_path(a))
        .map(|a| {
            let p = Path::new(&a);
            if p.is_absolute() { a } else { cwd.join(p).to_string_lossy().into_owned() }
        })
        .collect()
}

/// The PDF and ZIP arguments of a (second) instance that name existing files: each is parked, or
/// returned to be emitted when the frontend is listening. Pure so it can be tested without an app.
#[cfg(desktop)] // A second instance exists on desktop only (single-instance plugin).
pub fn route_args(pending: &PendingOpenFile, args: impl IntoIterator<Item = String>, cwd: &Path) -> Vec<String> {
    pdf_paths_from_args(args, cwd)
        .into_iter()
        .filter(|p| Path::new(p).is_file())
        .filter(|p| pending.offer(p.clone()))
        .collect()
}

/// Validates the PDF at `path` (size before reading, then content sniffing) and stores it in `dir`.
pub fn store_pdf(dir: &Path, path: &Path) -> Result<AssetInfo, String> {
    let meta = fs::metadata(path).map_err(|e| e.to_string())?;
    if !meta.is_file() {
        return Err(NOT_A_PDF.into());
    }
    if meta.len() > MAX_PDF_IMPORT_BYTES {
        return Err(TOO_LARGE.into());
    }
    let bytes = fs::read(path).map_err(|e| e.to_string())?;
    if assets::sniff(&bytes) != Some(AssetKind::Pdf) {
        return Err(NOT_A_PDF.into());
    }
    assets::save_asset(dir, &bytes, AssetKind::Pdf).map_err(|e| e.to_string())
}

/// A stored PDF: the asset plus the stem of the file it came from (for the page title).
#[derive(serde::Serialize)]
pub struct SharedPdf {
    #[serde(flatten)]
    pub asset: AssetInfo,
    pub title: Option<String>,
}

/// The file name without its extension, if non-empty.
fn stem_of(path: &Path) -> Option<String> {
    path.file_stem().map(|s| s.to_string_lossy().trim().to_string()).filter(|s| !s.is_empty())
}

/// Stores the PDF at `path` (dialog pick, drop or file association) in the asset store.
/// On Android the picker hands over a `content://` URI, materialised first (off the main thread);
/// `title` is then the materialised file's stem, since the URI has no usable name.
#[tauri::command]
pub async fn read_shared_pdf(app: AppHandle, path: String) -> Result<SharedPdf, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let path = super::incoming::materialize(&app, &state.data_dir, &path)?;
        log::info!("mate: read_shared_pdf {}", path.display());
        let asset = store_pdf(&state.data_dir.join("assets"), &path)?;
        Ok(SharedPdf { asset, title: stem_of(&path) })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Every PDF and ZIP the app was opened with, once; afterwards opens arrive as
/// `incoming-file-open`, one event per file.
#[tauri::command]
pub fn take_pending_open_files(pending: State<'_, PendingOpenFile>) -> Vec<String> {
    pending.take()
}

/// Hand a PDF or ZIP opened while running to the frontend (parked if it is not listening yet).
pub fn file_opened(app: &AppHandle, path: String) {
    if !is_pdf_or_zip_path(&path) {
        return;
    }
    if let Some(pending) = app.try_state::<PendingOpenFile>()
        && pending.offer(path.clone())
    {
        let _ = app.emit(INCOMING_FILE_OPEN, path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn root(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("mate-pdf-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn rejects_over_50mib() {
        let d = root("big");
        let big = d.join("big.pdf");
        let f = fs::File::create(&big).unwrap();
        f.set_len(MAX_PDF_IMPORT_BYTES + 1).unwrap(); // sparse: cheap to create
        drop(f);
        assert_eq!(store_pdf(&d.join("assets"), &big), Err(TOO_LARGE.to_string()));
        assert!(!d.join("assets").exists());
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn stores_a_pdf_and_rejects_other_content() {
        let d = root("ok");
        let pdf = d.join("a.pdf");
        fs::write(&pdf, b"%PDF-1.7\n%stub\n").unwrap();
        let fake = d.join("b.pdf");
        fs::write(&fake, [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0]).unwrap();
        let info = store_pdf(&d.join("assets"), &pdf).unwrap();
        assert_eq!(info.mime, "application/pdf");
        assert!(info.path.exists());
        assert_eq!(store_pdf(&d.join("assets"), &fake), Err(NOT_A_PDF.to_string()));
        assert_eq!(store_pdf(&d.join("assets"), &d), Err(NOT_A_PDF.to_string()));
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn shared_pdf_serializes_flat_with_the_stem_as_title() {
        assert_eq!(stem_of(Path::new("/x/incoming/u/Lecture 4.pdf")).as_deref(), Some("Lecture 4"));
        assert_eq!(stem_of(Path::new("/")), None);
        let d = root("shared");
        let pdf = d.join("a.pdf");
        fs::write(&pdf, b"%PDF-1.7
").unwrap();
        let asset = store_pdf(&d.join("assets"), &pdf).unwrap();
        let v = serde_json::to_value(SharedPdf { asset, title: Some("a".into()) }).unwrap();
        assert_eq!(v["title"], "a");
        assert_eq!(v["mime"], "application/pdf");
        assert!(v["id"].is_string());
        let _ = fs::remove_dir_all(&d);
    }

    fn args(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn picks_every_pdf_and_zip_argument() {
        let cwd = std::env::temp_dir();
        let abs = cwd.join("x").join("Doc.PDF").to_string_lossy().into_owned();
        let zip = cwd.join("x").join("Export.ZIP").to_string_lossy().into_owned();
        assert_eq!(pdf_paths_from_args(args(&["mate.exe", &abs]), &cwd), vec![abs.clone()]);
        assert_eq!(
            pdf_paths_from_args(args(&["mate.exe", &abs, "--flag", &zip, "a.goodnotes"]), &cwd),
            vec![abs.clone(), zip.clone()]
        );
        assert!(pdf_paths_from_args(args(&["mate.pdf"]), &cwd).is_empty()); // the program name
        assert!(pdf_paths_from_args(args(&["mate", "--flag", "notes.txt", "x.mate"]), &cwd).is_empty());
        assert!(is_pdf_or_zip_path("a.zip") && is_pdf_or_zip_path("a.Pdf"));
        assert!(!is_pdf_or_zip_path("a.mate") && !is_pdf_or_zip_path("zip"));
    }

    #[test]
    fn resolves_a_relative_pdf_argument_against_the_cwd() {
        // A second instance started from a shell hands over its own working directory.
        let cwd = std::env::temp_dir().join("docs");
        let want = cwd.join("sub").join("Notes.pdf").to_string_lossy().into_owned();
        let rel = Path::new("sub").join("Notes.pdf").to_string_lossy().into_owned();
        assert_eq!(pdf_paths_from_args(args(&["mate.exe", &rel]), &cwd), vec![want]);
    }

    #[test]
    fn pending_files_are_parked_until_taken_then_emitted() {
        let p = PendingOpenFile::new(vec!["a.pdf".into()]);
        assert!(!p.offer("b.pdf".into())); // not listening yet: parked with the others
        assert!(!p.offer("c.zip".into()));
        assert_eq!(p.take(), vec!["a.pdf".to_string(), "b.pdf".into(), "c.zip".into()]);
        assert!(p.take().is_empty());
        assert!(p.offer("d.pdf".into())); // listening now: emit
        assert!(p.take().is_empty());
    }

    #[cfg(desktop)]
    #[test]
    fn every_pdf_and_zip_argument_of_a_second_instance_is_routed() {
        let d = root("route");
        for f in ["a.pdf", "b.PDF", "Export.zip", "c.goodnotes"] {
            fs::write(d.join(f), b"x").unwrap();
        }
        let p = |f: &str| d.join(f).to_string_lossy().into_owned();
        let argv = args(&["mate.exe", "a.pdf", "missing.pdf", "b.PDF", "c.goodnotes", "Export.zip"]);
        let pending = PendingOpenFile::new(vec![]);
        assert!(route_args(&pending, argv.clone(), &d).is_empty()); // not listening: parked
        assert_eq!(pending.take(), vec![p("a.pdf"), p("b.PDF"), p("Export.zip")]);
        assert_eq!(route_args(&pending, argv, &d), vec![p("a.pdf"), p("b.PDF"), p("Export.zip")]);
        assert!(pending.take().is_empty());
        let _ = fs::remove_dir_all(&d);
    }
}
