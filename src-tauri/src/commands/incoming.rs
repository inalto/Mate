//! Files other apps hand to Mate on Android ("Open with" from Files, Drive, mail...).
//!
//! Design (Phase 11 Task 6): Android delivers the intent's data URI as `RunEvent::Opened`
//! (verified on tauri 2.12 in Task 3), usually as a `content://` URI that is not a path. The
//! bytes are read here in Rust through `tauri-plugin-fs` (`FsExt::fs().open` with
//! `FilePath::Url`, which asks the plugin's Kotlin side for a file descriptor), so a large file
//! never crosses the IPC bridge and the frontend needs no new handler. The bytes are stashed
//! as `data_dir/incoming/<uuid>/<name>` and the stashed path goes into the one router,
//! [`super::open_files::file_opened`], exactly like a path opened on desktop.

use std::path::{Path, PathBuf};
use std::time::Duration;

use super::open_files::is_import_path;

/// Largest file accepted from another app: the largest asset (a media file). PDFs and images are
/// bounded again by their own import limits.
pub const MAX_INCOMING_BYTES: usize = mate_core::assets::MAX_ASSET_BYTES;

/// Largest ZIP of PDFs accepted from another app (a GoodNotes folder export can be large). Such a
/// file is copied or streamed to disk, never held in memory whole.
pub const MAX_INCOMING_ZIP_BYTES: u64 = 1024 * 1024 * 1024;

/// Folder under the data dir holding received files until they are imported.
pub const INCOMING_DIR: &str = "incoming";

/// Received files older than this are deleted at startup.
pub const KEEP_INCOMING: Duration = Duration::from_secs(24 * 60 * 60);

/// A file name safe to put in a folder: keeps `[A-Za-z0-9._-]`, turns every run of other
/// characters into one `_`, drops leading dots, keeps at most 100 characters (the extension
/// survives the cut) and is never empty (`file`).
pub fn sanitize_name(name: &str) -> String {
    const MAX: usize = 100;
    let mut out = String::with_capacity(name.len().min(4 * MAX));
    let mut replaced = false;
    for c in name.chars() {
        if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') {
            out.push(c);
            replaced = false;
        } else if !replaced {
            out.push('_');
            replaced = true;
        }
    }
    let mut out = out.trim_start_matches('.').to_owned();
    if out.len() > MAX {
        // ASCII only from here, so byte offsets are character offsets.
        out = match out.rfind('.') {
            Some(dot) if dot > 0 && out.len() - dot <= 17 => {
                let ext = out[dot..].to_owned();
                format!("{}{ext}", &out[..MAX - ext.len()])
            }
            _ => out[..MAX].to_owned(),
        };
    }
    if out.is_empty() { "file".to_owned() } else { out }
}

/// The error for a file over [`MAX_INCOMING_BYTES`]. Ends in `(max N)` like the asset store's
/// size refusal, which the media insert flow recognises.
fn too_large() -> String {
    format!(
        "files over {} MiB are not opened (max {MAX_INCOMING_BYTES})",
        MAX_INCOMING_BYTES / (1024 * 1024)
    )
}

/// The error for a ZIP over [`MAX_INCOMING_ZIP_BYTES`].
fn too_large_zip() -> String {
    format!(
        "ZIP files over {} MiB are not opened (max {MAX_INCOMING_ZIP_BYTES})",
        MAX_INCOMING_ZIP_BYTES / (1024 * 1024)
    )
}

/// True when `name` ends in `.zip` (case-insensitive).
fn is_zip_name(name: &str) -> bool {
    Path::new(name).extension().is_some_and(|e| e.eq_ignore_ascii_case("zip"))
}

/// The size limit for a received file stashed as `name`, and the error past it: a ZIP of PDFs
/// may be up to [`MAX_INCOMING_ZIP_BYTES`], anything else [`MAX_INCOMING_BYTES`].
fn limit_for(name: &str) -> (u64, fn() -> String) {
    if is_zip_name(name) { (MAX_INCOMING_ZIP_BYTES, too_large_zip) } else { (MAX_INCOMING_BYTES as u64, too_large) }
}

/// Writes `bytes` to `dir/<uuid>/<sanitised name>` (creating the folders) and returns that path.
/// The per-open folder keeps names unique while the file keeps the name the user sees in the
/// import dialog and the book title. Refuses more than [`MAX_INCOMING_BYTES`].
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub fn stash_opened_file(dir: &Path, name: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    if bytes.len() > MAX_INCOMING_BYTES {
        return Err(too_large());
    }
    let folder = dir.join(mate_core::model::new_id());
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let path = folder.join(sanitize_name(name));
    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
    Ok(path)
}

/// Copies the local file `source` to `dir/<uuid>/<sanitised name>` (creating the folders) and
/// returns that path; with `remove_source` the source is deleted once the copy succeeded (an iOS
/// `Documents/Inbox` file). Refuses a file over [`MAX_INCOMING_BYTES`] (over
/// [`MAX_INCOMING_ZIP_BYTES`] when `name` is a `.zip`) from its metadata, before anything is read
/// or created.
#[cfg_attr(not(target_os = "ios"), allow(dead_code))]
pub fn stash_local_file(dir: &Path, source: &Path, name: &str, remove_source: bool) -> Result<PathBuf, String> {
    let len = std::fs::metadata(source).map_err(|e| e.to_string())?.len();
    let (max, too_large) = limit_for(name);
    if len > max {
        return Err(too_large());
    }
    let folder = dir.join(mate_core::model::new_id());
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let path = folder.join(sanitize_name(name));
    if let Err(e) = std::fs::copy(source, &path) {
        let _ = std::fs::remove_dir_all(&folder);
        return Err(e.to_string());
    }
    if remove_source && let Err(e) = std::fs::remove_file(source) {
        log::warn!("mate: could not remove {}: {e}", source.display());
    }
    Ok(path)
}

/// Whether a received file named after `uri_segment` may be a ZIP of PDFs: its name ends in
/// `.zip`, or has no extension the router knows (the content decides).
#[cfg_attr(not(any(target_os = "android", target_os = "ios")), allow(dead_code))]
fn may_be_zip(uri_segment: &str) -> bool {
    let name = segment_name(uri_segment);
    is_zip_name(&name) || !(super::pdf::is_pdf_or_zip_path(&name) || is_import_path(&name))
}

/// The name for a received file too large to sniff in memory, which only a ZIP of PDFs may be:
/// the segment's own name when it ends in `.zip`; with no known extension, the segment plus
/// `.zip` when the file on disk is a zip holding a PDF and nothing that marks a Mate archive
/// (`manifest.json`) or a notebook (`.pb`, `.plist`, `note.note` entries).
#[cfg_attr(not(any(target_os = "android", target_os = "ios")), allow(dead_code))]
fn large_zip_name(uri_segment: &str, file: &Path) -> Option<String> {
    let name = segment_name(uri_segment);
    if is_zip_name(&name) {
        return Some(name);
    }
    if !may_be_zip(uri_segment) {
        return None;
    }
    let archive = zip::ZipArchive::new(std::fs::File::open(file).ok()?).ok()?;
    let lower: Vec<String> = archive.file_names().map(str::to_ascii_lowercase).collect();
    let notebook = lower.iter().any(|n| n.ends_with(".pb") || n.ends_with(".plist") || n.ends_with("note.note"));
    let has_pdf = lower.iter().any(|n| n.ends_with(".pdf"));
    let pdf_zip = has_pdf && !notebook && archive.index_for_name("manifest.json").is_none();
    pdf_zip.then(|| format!("{name}.zip"))
}

/// Streams a received file from `reader` into `dir/<uuid>/` and names it like [`name_for`],
/// without ever holding more than `max_small` bytes in memory: a file of at most `max_small`
/// bytes is read back and sniffed as before; a larger one is kept only when it is a ZIP of PDFs
/// ([`large_zip_name`]) of at most `max_zip` bytes. On any error the folder is removed.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
fn stash_stream(
    dir: &Path,
    uri_segment: &str,
    reader: impl std::io::Read,
    max_small: usize,
    max_zip: u64,
) -> Result<PathBuf, String> {
    let folder = dir.join(mate_core::model::new_id());
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let result = (|| {
        let part = folder.join("receiving.part");
        let mut out = std::fs::File::create(&part).map_err(|e| e.to_string())?;
        // A name that rules out a zip needs no more than one byte past the general limit.
        let limit = if may_be_zip(uri_segment) { max_zip } else { max_small as u64 };
        let len = std::io::copy(&mut reader.take(limit + 1), &mut out).map_err(|e| e.to_string())?;
        drop(out);
        let name = if len <= max_small as u64 {
            let bytes = std::fs::read(&part).map_err(|e| e.to_string())?;
            name_for(uri_segment, &bytes).ok_or("not a file Mate opens")?
        } else if !may_be_zip(uri_segment) {
            return Err(too_large());
        } else if len > max_zip {
            return Err(too_large_zip());
        } else {
            large_zip_name(uri_segment, &part).ok_or_else(too_large)?
        };
        let path = folder.join(name);
        std::fs::rename(&part, &path).map_err(|e| e.to_string())?;
        Ok(path)
    })();
    if result.is_err() {
        let _ = std::fs::remove_dir_all(&folder);
    }
    result
}

/// When an entry of `incoming/` was last touched: a file's mtime; for a per-open folder the
/// newest mtime of its entries, or the folder's own when it is empty.
fn last_touched(path: &Path, meta: &std::fs::Metadata) -> Option<std::time::SystemTime> {
    if !meta.is_dir() {
        return meta.modified().ok();
    }
    let newest = std::fs::read_dir(path)
        .ok()?
        .flatten()
        .filter_map(|e| e.metadata().ok()?.modified().ok())
        .max();
    newest.or_else(|| meta.modified().ok())
}

/// Deletes the per-open folders (and any stray files) in `dir` last touched more than
/// `older_than` ago; returns how many entries went. A missing folder or an entry that cannot be
/// removed is ignored.
pub fn prune_incoming(dir: &Path, older_than: Duration) -> usize {
    let Ok(entries) = std::fs::read_dir(dir) else { return 0 };
    let now = std::time::SystemTime::now();
    let mut removed = 0;
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = entry.metadata() else { continue };
        let old = last_touched(&path, &meta)
            .and_then(|m| now.duration_since(m).ok())
            .is_some_and(|age| age > older_than);
        if !old {
            continue;
        }
        let gone = if meta.is_dir() { std::fs::remove_dir_all(&path) } else { std::fs::remove_file(&path) };
        if gone.is_ok() {
            removed += 1;
        }
    }
    removed
}

/// The name to stash a received file under: the last segment of its URI (percent-decoded, last
/// path component), sanitised; when that has no extension the router knows, the extension
/// matching the content is appended. `None` when the content is nothing Mate opens. `bytes` is
/// the whole file.
#[cfg_attr(not(any(target_os = "android", target_os = "ios")), allow(dead_code))]
pub fn name_for(uri_segment: &str, bytes: &[u8]) -> Option<String> {
    name_with(uri_segment, bytes, true)
}

/// [`name_for`], told whether `bytes` is the whole file (`complete`) or only its head.
fn name_with(uri_segment: &str, bytes: &[u8], complete: bool) -> Option<String> {
    let name = segment_name(uri_segment);
    if super::pdf::is_pdf_or_zip_path(&name) || is_import_path(&name) {
        return Some(name);
    }
    sniff_extension(bytes, complete).map(|ext| format!("{name}.{ext}"))
}

/// The name for the local file `path` named `file_name`, of which `head` was read (`complete`
/// when that is the whole file). A head-only zip with no known extension is a ZIP of PDFs only
/// when the archive on disk says so ([`large_zip_name`]); otherwise it is nothing Mate opens.
#[cfg_attr(not(target_os = "ios"), allow(dead_code))]
fn local_name_for(file_name: &str, head: &[u8], complete: bool, path: &Path) -> Option<String> {
    name_with(file_name, head, complete).or_else(|| {
        if !complete && head.starts_with(b"PK\x03\x04") { large_zip_name(file_name, path) } else { None }
    })
}

/// The last segment of a URI as a file name: percent-decoded, last path component, sanitised.
fn segment_name(uri_segment: &str) -> String {
    let decoded = percent_decode(uri_segment);
    sanitize_name(decoded.rsplit(['/', '\\']).next().unwrap_or(""))
}

/// The name to stash a picked image under: the URI's last segment, sanitised, keeping its own
/// image extension or given the one of the content (PNG, JPEG, GIF, WebP, SVG, as the asset
/// store sniffs them). `None` when the content is not an image.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub fn image_name_for(uri_segment: &str, bytes: &[u8]) -> Option<String> {
    use mate_core::assets::{AssetKind, sniff};
    let kind = sniff(bytes).filter(|k| *k != AssetKind::Pdf)?;
    let name = segment_name(uri_segment);
    let has_image_ext = Path::new(&name)
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| ["png", "jpg", "jpeg", "gif", "webp", "svg"].iter().any(|x| e.eq_ignore_ascii_case(x)));
    Some(if has_image_ext { name } else { format!("{name}.{}", kind.ext()) })
}

/// The name to stash a picked file under: [`name_for`] (PDFs and notebooks), else
/// [`image_name_for`], else the bare segment, which the command it goes to then rejects.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
fn picked_name(uri_segment: &str, bytes: &[u8]) -> String {
    name_for(uri_segment, bytes)
        .or_else(|| image_name_for(uri_segment, bytes))
        .unwrap_or_else(|| segment_name(uri_segment))
}

/// A path the commands can hand to `std::fs`: a picked `content://` URI (what the dialog plugin
/// returns on Android) is read, stashed as `data_dir/incoming/<uuid>/<name>` (pruned like files
/// opened from other apps) and the stashed path returned; anything else is a path already and
/// comes back unchanged. On iOS a picked file (a copy in the sandbox `tmp/`, as a `file://` URL
/// or a path) is copied under `incoming/` too, see [`materialize_local`]. On desktop nothing is
/// ever read. Blocking: call it off the main thread.
pub fn materialize(app: &tauri::AppHandle, data_dir: &Path, path_or_uri: &str) -> Result<PathBuf, String> {
    #[cfg(target_os = "android")]
    return materialize_with(data_dir, path_or_uri, |url| read_content_uri(app, url));
    #[cfg(target_os = "ios")]
    {
        let _ = app;
        materialize_local(data_dir, path_or_uri)
    }
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let _ = (app, data_dir);
        Ok(PathBuf::from(path_or_uri))
    }
}

/// [`materialize`] on iOS, without an `AppHandle` so it can be tested anywhere: a `file://` URL
/// becomes a path; a path already under `data_dir` comes back unchanged; any other path (the
/// picker's copy in the sandbox `tmp/`, which iOS may delete) is copied to
/// `data_dir/incoming/<uuid>/<name>` and the copy returned, the source kept.
#[cfg_attr(not(target_os = "ios"), allow(dead_code))]
fn materialize_local(data_dir: &Path, path_or_url: &str) -> Result<PathBuf, String> {
    let path = if path_or_url.starts_with("file://") {
        tauri::Url::parse(path_or_url)
            .map_err(|e| e.to_string())?
            .to_file_path()
            .map_err(|()| format!("not a local file: {path_or_url}"))?
    } else {
        PathBuf::from(path_or_url)
    };
    if path.starts_with(data_dir) {
        return Ok(path);
    }
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let stashed = stash_local_file(&data_dir.join(INCOMING_DIR), &path, &name, false)?;
    log::info!("mate: picked {} as {}", path.display(), stashed.display());
    Ok(stashed)
}

/// Whether `path` sits directly in a folder named `Inbox`: the copy iOS makes in
/// `Documents/Inbox/` of a document opened in Mate, which Mate must delete once stashed. A file
/// opened anywhere else (in place, from a file provider) is the user's own and is never removed.
#[cfg_attr(not(target_os = "ios"), allow(dead_code))]
fn is_inbox_file(path: &Path) -> bool {
    path.parent().and_then(Path::file_name).is_some_and(|n| n == "Inbox")
}

/// [`materialize`] with the reader passed in, so it can be tested without a device.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
fn materialize_with(
    data_dir: &Path,
    path_or_uri: &str,
    read: impl FnOnce(&tauri::Url) -> Result<Vec<u8>, String>,
) -> Result<PathBuf, String> {
    if !path_or_uri.starts_with("content://") {
        return Ok(PathBuf::from(path_or_uri));
    }
    let url = tauri::Url::parse(path_or_uri).map_err(|e| e.to_string())?;
    let bytes = read(&url)?;
    if bytes.len() > MAX_INCOMING_BYTES {
        return Err(too_large());
    }
    let name = picked_name(last_segment(&url), &bytes);
    let path = stash_opened_file(&data_dir.join(INCOMING_DIR), &name, &bytes)?;
    log::info!("mate: picked {url} as {}", path.display());
    Ok(path)
}

/// The last non-empty path segment of `url`, or `""`.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
fn last_segment(url: &tauri::Url) -> &str {
    url.path_segments().and_then(|mut s| s.rfind(|p| !p.is_empty())).unwrap_or("")
}

/// The extension of the format `bytes` holds, among those the router opens. A zip is a Mate
/// archive when it has a root `manifest.json`, else a notebook when the import sniffing knows it
/// (GoodNotes, Notability, Freenotes and Samsung Notes are zips too), else a ZIP of PDFs. A ZIP
/// of PDFs is only named from `bytes` when they are the whole file (`complete`): the head of a
/// large file lacks the central directory, so a Mate archive or notebook cannot be ruled out.
fn sniff_extension(bytes: &[u8], complete: bool) -> Option<&'static str> {
    use mate_core::import::{CAB_MAGIC, ImportSource, ONE_MAGIC};
    if bytes.starts_with(b"%PDF") {
        return Some("pdf");
    }
    if bytes.starts_with(CAB_MAGIC) {
        return Some("onepkg");
    }
    if bytes.starts_with(&ONE_MAGIC) {
        return Some("one");
    }
    // A Mate archive is a zip whose `manifest.json` the archive import checks in full.
    if bytes.starts_with(b"PK")
        && zip::ZipArchive::new(std::io::Cursor::new(bytes)).is_ok_and(|z| z.index_for_name("manifest.json").is_some())
    {
        return Some("mate");
    }
    match mate_core::import::sniff(bytes, "file") {
        Ok(ImportSource::GoodNotes) => Some("goodnotes"),
        Ok(ImportSource::Notability) => Some("note"),
        Ok(ImportSource::OneNote) => Some("one"),
        Ok(ImportSource::Freenotes) => Some("freenotes"),
        Ok(ImportSource::SamsungNotes) => Some("sdocx"),
        // A local file header: a zip with at least one entry (an empty one holds no PDF).
        Err(_) if complete && bytes.starts_with(b"PK\x03\x04") => Some("zip"),
        Err(_) => None,
    }
}

/// `%XX` escapes decoded; invalid escapes are kept as they are, invalid UTF-8 replaced.
fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = |c: u8| (c as char).to_digit(16);
        if b[i] == b'%'
            && let (Some(h), Some(l)) = (b.get(i + 1).and_then(|&c| hex(c)), b.get(i + 2).and_then(|&c| hex(c)))
        {
            out.push((h * 16 + l) as u8);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// A `content://` URI handed to Mate (Android `RunEvent::Opened`): read it off the event loop,
/// stash it and route the stashed path. Failures are logged; the user simply sees nothing open.
#[cfg(target_os = "android")]
pub fn content_uri_opened(app: &tauri::AppHandle, url: tauri::Url) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || match receive(&app, &url) {
        Ok(path) => {
            log::info!("mate: received {url} as {}", path.display());
            super::open_files::file_opened(&app, path.to_string_lossy().into_owned());
        }
        Err(e) => log::warn!("mate: could not open {url}: {e}"),
    });
}

/// A document opened in Mate from another app on iOS (`RunEvent::Opened` with a `file://` URL,
/// usually a copy iOS put in `Documents/Inbox/`): off the event loop, copy it under `incoming/`
/// with a name the router knows, delete the Inbox copy and route the stashed path. Failures are
/// logged like [`content_uri_opened`]; a file Mate does not open is still removed from the Inbox.
#[cfg(target_os = "ios")]
pub fn inbox_opened(app: &tauri::AppHandle, path: PathBuf) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || match receive_local(&app, &path) {
        Ok(stashed) => {
            log::info!("mate: received {} as {}", path.display(), stashed.display());
            super::open_files::file_opened(&app, stashed.to_string_lossy().into_owned());
        }
        Err(e) => {
            log::warn!("mate: could not open {}: {e}", path.display());
            if is_inbox_file(&path) {
                let _ = std::fs::remove_file(&path);
            }
        }
    });
}

/// Names `path` from its file name and first bytes and stashes it, removing an Inbox copy.
#[cfg(target_os = "ios")]
fn receive_local(app: &tauri::AppHandle, path: &Path) -> Result<PathBuf, String> {
    use std::io::Read;
    use tauri::Manager;
    /// Enough of the file for [`name_for`] to sniff a format when the name has no extension.
    const HEAD: u64 = 1024 * 1024;
    let mut head = Vec::new();
    std::fs::File::open(path)
        .map_err(|e| e.to_string())?
        .take(HEAD + 1)
        .read_to_end(&mut head)
        .map_err(|e| e.to_string())?;
    let complete = head.len() as u64 <= HEAD;
    let file_name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let name = local_name_for(&file_name, &head, complete, path).ok_or("not a file Mate opens")?;
    let dir = app.state::<crate::state::AppState>().data_dir.join(INCOMING_DIR);
    stash_local_file(&dir, path, &name, is_inbox_file(path))
}

/// Streams `url` through the fs plugin (a file descriptor from the content resolver) into a stash
/// file, so a large ZIP of PDFs is never held in memory (see [`stash_stream`]).
#[cfg(target_os = "android")]
fn receive(app: &tauri::AppHandle, url: &tauri::Url) -> Result<PathBuf, String> {
    use tauri::Manager;
    let segment = last_segment(url);
    let file = open_content_uri(app, url)?;
    // Refuse an oversized file from its size before copying it, when the resolver reports one.
    if let Ok(len) = file.metadata().map(|m| m.len()) {
        if len > MAX_INCOMING_ZIP_BYTES {
            return Err(too_large_zip());
        }
        if len > MAX_INCOMING_BYTES as u64 && !may_be_zip(segment) {
            return Err(too_large());
        }
    }
    let dir = app.state::<crate::state::AppState>().data_dir.join(INCOMING_DIR);
    stash_stream(&dir, segment, file, MAX_INCOMING_BYTES, MAX_INCOMING_ZIP_BYTES)
}

/// Opens a `content://` URI for reading through the fs plugin. Blocking.
#[cfg(target_os = "android")]
fn open_content_uri(app: &tauri::AppHandle, url: &tauri::Url) -> Result<std::fs::File, String> {
    use tauri_plugin_fs::{FilePath, FsExt, OpenOptions};
    let mut opts = OpenOptions::new();
    opts.read(true);
    app.fs().open(FilePath::Url(url.clone()), opts).map_err(|e| e.to_string())
}

/// The bytes behind a `content://` URI, through the fs plugin; refuses more than
/// [`MAX_INCOMING_BYTES`] before anything parses them. Blocking.
#[cfg(target_os = "android")]
fn read_content_uri(app: &tauri::AppHandle, url: &tauri::Url) -> Result<Vec<u8>, String> {
    use std::io::Read;
    let file = open_content_uri(app, url)?;
    // The content resolver usually hands back a real file descriptor with a size: refuse an
    // oversized file before reading it. A pipe reports 0 and is bounded by `take` below.
    if file.metadata().is_ok_and(|m| m.len() > MAX_INCOMING_BYTES as u64) {
        return Err(too_large());
    }
    let mut bytes = Vec::new();
    file.take(MAX_INCOMING_BYTES as u64 + 1).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    if bytes.len() > MAX_INCOMING_BYTES {
        return Err(too_large());
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::SystemTime;

    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("mate-incoming-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn sanitize_name_strips_separators_and_leading_dots() {
        let s = sanitize_name("../../x.pdf");
        assert!(!s.contains('/') && !s.contains('\\'), "{s}");
        assert!(!s.starts_with('.'), "{s}");
        assert!(s.ends_with("x.pdf"), "{s}");
        assert_eq!(sanitize_name("a\\b/c d.note"), "a_b_c_d.note");
        assert_eq!(sanitize_name("é  ü.pdf"), "_.pdf"); // a run collapses to one `_`
        assert_eq!(sanitize_name("Maths-1_v2.goodnotes"), "Maths-1_v2.goodnotes");
    }

    #[test]
    fn sanitize_name_is_never_empty() {
        assert_eq!(sanitize_name(""), "file");
        assert_eq!(sanitize_name("..."), "file");
        assert_eq!(sanitize_name("."), "file");
    }

    #[test]
    fn sanitize_name_caps_length_and_keeps_the_extension() {
        let long = format!("{}.pdf", "a".repeat(300));
        let s = sanitize_name(&long);
        assert_eq!(s.len(), 100);
        assert!(s.ends_with(".pdf"));
        assert_eq!(sanitize_name(&"b".repeat(300)).len(), 100);
    }

    #[test]
    fn stash_writes_the_sanitised_name_in_a_folder_of_its_own() {
        let d = temp("stash");
        let dir = d.join(INCOMING_DIR); // created on demand
        let a = stash_opened_file(&dir, "../x.pdf", b"%PDF-1.4").unwrap();
        let b = stash_opened_file(&dir, "../x.pdf", b"%PDF-1.4").unwrap();
        assert_ne!(a, b);
        for p in [&a, &b] {
            // incoming/<uuid>/<name>: the name the user sees carries no uuid.
            assert_eq!(p.parent().unwrap().parent().unwrap(), dir);
            assert_eq!(p.file_name().unwrap().to_string_lossy(), "_x.pdf");
            assert_eq!(fs::read(p).unwrap(), b"%PDF-1.4");
        }
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn stash_refuses_files_over_the_limit() {
        let d = temp("limit");
        let big = vec![0u8; MAX_INCOMING_BYTES + 1];
        assert!(stash_opened_file(&d, "big.pdf", &big).is_err());
        assert_eq!(fs::read_dir(&d).unwrap().count(), 0);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn prune_removes_old_folders_and_stray_files_and_keeps_fresh_ones() {
        let d = temp("prune");
        let two_days_ago = SystemTime::now() - Duration::from_secs(2 * 24 * 60 * 60);
        let age = |p: &Path| fs::File::options().write(true).open(p).unwrap().set_modified(two_days_ago).unwrap();
        let old = stash_opened_file(&d, "old.pdf", b"x").unwrap();
        age(&old);
        let fresh = stash_opened_file(&d, "fresh.pdf", b"x").unwrap();
        let stray = d.join("stray.pdf");
        fs::write(&stray, b"x").unwrap();
        age(&stray);
        fs::create_dir(d.join("empty")).unwrap(); // fresh folder mtime: kept
        assert_eq!(prune_incoming(&d, KEEP_INCOMING), 2);
        assert!(!old.parent().unwrap().exists() && !stray.exists());
        assert!(fresh.exists() && d.join("empty").exists());
        assert_eq!(prune_incoming(&d.join("missing"), KEEP_INCOMING), 0);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn name_keeps_a_known_extension_from_the_uri() {
        assert_eq!(
            name_for("raw%3A%2Fstorage%2Femulated%2F0%2FDownload%2FMaths%20book.mate", b"PK\x03\x04").as_deref(),
            Some("Maths_book.mate")
        );
        assert_eq!(name_for("x.PDF", b"anything").as_deref(), Some("x.PDF"));
    }

    #[test]
    fn name_without_extension_is_sniffed_from_the_content() {
        assert_eq!(name_for("msf%3A1000000034", b"%PDF-1.7\n").as_deref(), Some("msf_1000000034.pdf"));
        assert_eq!(name_for("34", &mate_core::import::ONE_MAGIC).as_deref(), Some("34.one"));
        assert_eq!(name_for("34", &mate_archive()).as_deref(), Some("34.mate"));
        assert_eq!(name_for("34", b"hello world"), None);
        assert_eq!(name_for("34", b"PK\x05\x06\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0"), None); // empty zip
    }

    const PNG_HEAD: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR";
    const JPEG_HEAD: &[u8] = b"\xFF\xD8\xFF\xE0\0\x10JFIF\0";

    #[test]
    fn image_name_gets_the_extension_of_its_content() {
        assert_eq!(image_name_for("image%3A1000000041", PNG_HEAD).as_deref(), Some("image_1000000041.png"));
        assert_eq!(image_name_for("41", JPEG_HEAD).as_deref(), Some("41.jpg"));
        assert_eq!(image_name_for("41", b"<svg xmlns='http://www.w3.org/2000/svg'/>").as_deref(), Some("41.svg"));
        assert_eq!(image_name_for("photo.JPG", JPEG_HEAD).as_deref(), Some("photo.JPG")); // its own kept
        assert_eq!(image_name_for("41", b"hello world"), None);
    }

    #[test]
    fn picked_name_prefers_notebooks_and_pdfs_then_images_then_the_segment() {
        assert_eq!(picked_name("msf%3A7", b"%PDF-1.7\n"), "msf_7.pdf");
        assert_eq!(picked_name("image%3A7", PNG_HEAD), "image_7.png");
        assert_eq!(picked_name("7", b"hello"), "7"); // the command then rejects it
    }

    #[test]
    fn materialize_leaves_a_plain_path_alone() {
        let d = temp("materialize-plain");
        let never = |_: &tauri::Url| -> Result<Vec<u8>, String> { panic!("a path is not read") };
        for s in [r"C:\Users\me\Pictures\cat.png", "/storage/emulated/0/Download/cat.png", "file:///tmp/x.pdf"] {
            assert_eq!(materialize_with(&d, s, never).unwrap(), PathBuf::from(s));
        }
        assert_eq!(fs::read_dir(&d).unwrap().count(), 0);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn materialize_stashes_a_content_uri_under_incoming() {
        let d = temp("materialize-uri");
        let uri = "content://com.android.providers.media.documents/document/image%3A1000000041";
        let p = materialize_with(&d, uri, |u| {
            assert_eq!(u.as_str(), uri);
            Ok(PNG_HEAD.to_vec())
        })
        .unwrap();
        assert_eq!(p.parent().unwrap().parent().unwrap(), d.join(INCOMING_DIR));
        assert_eq!(p.file_name().unwrap().to_string_lossy(), "image_1000000041.png");
        assert_eq!(fs::read(&p).unwrap(), PNG_HEAD);
        let err = materialize_with(&d, "content://x/y", |_| Err("denied".into())).unwrap_err();
        assert!(err.contains("denied"), "{err}");
        let big = materialize_with(&d, "content://x/big", |_| Ok(vec![0; MAX_INCOMING_BYTES + 1]));
        let err = big.unwrap_err();
        assert!(err.ends_with(&format!("(max {})", mate_core::assets::MAX_ASSET_BYTES)), "{err}");
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn stash_local_copies_and_optionally_removes_the_source() {
        let d = temp("stash-local");
        let dir = d.join(INCOMING_DIR);
        let src = d.join("Inbox");
        fs::create_dir_all(&src).unwrap();
        let kept = src.join("kept.pdf");
        fs::write(&kept, b"%PDF-1.7 kept").unwrap();
        let p = stash_local_file(&dir, &kept, "../My book.pdf", false).unwrap();
        assert_eq!(p.parent().unwrap().parent().unwrap(), dir);
        assert_eq!(p.file_name().unwrap().to_string_lossy(), "_My_book.pdf");
        assert_eq!(fs::read(&p).unwrap(), b"%PDF-1.7 kept");
        assert!(kept.exists(), "remove_source false keeps the source");
        let gone = src.join("gone.mate");
        fs::write(&gone, b"PK gone").unwrap();
        let q = stash_local_file(&dir, &gone, "gone.mate", true).unwrap();
        assert_eq!(fs::read(&q).unwrap(), b"PK gone");
        assert!(!gone.exists(), "remove_source true removes the source");
        assert!(stash_local_file(&dir, &src.join("missing.pdf"), "missing.pdf", false).is_err());
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn stash_local_refuses_a_large_file_without_reading_it() {
        let d = temp("stash-local-big");
        let dir = d.join(INCOMING_DIR);
        let big = d.join("big.pdf");
        // Sparse: costs no disk, but its length is over the limit.
        fs::File::create(&big).unwrap().set_len(MAX_INCOMING_BYTES as u64 + 1).unwrap();
        let err = stash_local_file(&dir, &big, "big.pdf", true).unwrap_err();
        assert!(err.ends_with(&format!("(max {MAX_INCOMING_BYTES})")), "{err}");
        assert!(!dir.exists() || fs::read_dir(&dir).unwrap().count() == 0);
        assert!(big.exists(), "a refused source is not removed");
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn materialize_local_turns_a_file_url_into_a_stashed_copy() {
        let d = temp("materialize-local");
        let data = d.join("data");
        let tmp = d.join("tmp");
        fs::create_dir_all(&tmp).unwrap();
        let src = tmp.join("x.pdf");
        fs::write(&src, b"%PDF-1.7 picked").unwrap();
        let url = tauri::Url::from_file_path(&src).unwrap();
        assert!(url.as_str().starts_with("file:///"), "{url}");
        let p = materialize_local(&data, url.as_str()).unwrap();
        assert_eq!(p.parent().unwrap().parent().unwrap(), data.join(INCOMING_DIR));
        assert_eq!(p.file_name().unwrap().to_string_lossy(), "x.pdf");
        assert_eq!(fs::read(&p).unwrap(), b"%PDF-1.7 picked");
        assert!(src.exists(), "the picker's copy is kept");
        // A plain path outside the data dir is stashed the same way.
        let q = materialize_local(&data, &src.to_string_lossy()).unwrap();
        assert_ne!(p, q);
        assert_eq!(q.parent().unwrap().parent().unwrap(), data.join(INCOMING_DIR));
        assert_eq!(fs::read(&q).unwrap(), b"%PDF-1.7 picked");
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn materialize_local_leaves_a_path_inside_the_data_dir_alone() {
        let d = temp("materialize-local-inside");
        let inside = d.join("books").join("b.pdf");
        fs::create_dir_all(inside.parent().unwrap()).unwrap();
        fs::write(&inside, b"%PDF").unwrap();
        assert_eq!(materialize_local(&d, &inside.to_string_lossy()).unwrap(), inside);
        let url = tauri::Url::from_file_path(&inside).unwrap();
        assert_eq!(materialize_local(&d, url.as_str()).unwrap(), inside);
        assert!(!d.join(INCOMING_DIR).exists());
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn only_a_file_directly_in_an_inbox_folder_is_removed_after_opening() {
        assert!(is_inbox_file(Path::new("/var/mobile/Containers/Data/Application/X/Documents/Inbox/a.pdf")));
        assert!(!is_inbox_file(Path::new("/var/mobile/Containers/Shared/AppGroup/Y/File Provider Storage/a.pdf")));
        assert!(!is_inbox_file(Path::new("a.pdf")));
    }

    /// A zip carrying a `manifest.json`, as a Mate archive does.
    fn mate_archive() -> Vec<u8> {
        zip_of(&[("manifest.json", r#"{"format":"mate-archive"}"#)])
    }

    /// A zip holding `entries`.
    fn zip_of(entries: &[(&str, &str)]) -> Vec<u8> {
        use std::io::Write;
        let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        for (name, bytes) in entries {
            zip.start_file(*name, zip::write::SimpleFileOptions::default()).unwrap();
            zip.write_all(bytes.as_bytes()).unwrap();
        }
        zip.finish().unwrap().into_inner()
    }

    fn pdf_zip() -> Vec<u8> {
        zip_of(&[("Uni/a.pdf", "%PDF-1.7"), ("b.pdf", "%PDF-1.7")])
    }

    #[test]
    fn a_zip_of_pdfs_is_named_zip_and_notebooks_keep_winning() {
        assert_eq!(name_for("Export%20Uni.ZIP", b"anything").as_deref(), Some("Export_Uni.ZIP"));
        assert_eq!(name_for("34", &pdf_zip()).as_deref(), Some("34.zip"));
        assert_eq!(name_for("34", &mate_archive()).as_deref(), Some("34.mate"));
        let goodnotes = zip_of(&[("index.notes.pb", "x"), ("attachments/a.pdf", "%PDF")]);
        assert_eq!(name_for("34", &goodnotes).as_deref(), Some("34.goodnotes"));
    }

    #[test]
    fn a_head_only_zip_is_not_named_zip_by_sniffing_alone() {
        let zip = pdf_zip();
        // Complete non-notebook zip bytes are a ZIP of PDFs; only their head is not.
        assert_eq!(name_with("34", &zip, true).as_deref(), Some("34.zip"));
        assert_eq!(name_with("34", &zip[..20], false), None);
        let d = temp("local-name");
        // The head of a large file: the archive on disk decides.
        let pdfs = d.join("34");
        fs::write(&pdfs, &zip).unwrap();
        assert_eq!(local_name_for("34", &zip[..20], false, &pdfs).as_deref(), Some("34.zip"));
        let mate = d.join("35");
        fs::write(&mate, mate_archive()).unwrap();
        assert_eq!(local_name_for("35", &mate_archive()[..20], false, &mate), None);
        let gn = zip_of(&[("index.notes.pb", "x"), ("attachments/a.pdf", "%PDF")]);
        let notebook = d.join("36");
        fs::write(&notebook, &gn).unwrap();
        assert_eq!(local_name_for("36", &gn[..20], false, &notebook), None);
        // A complete file is sniffed as before; a known extension is kept.
        assert_eq!(local_name_for("37", &mate_archive(), true, &mate).as_deref(), Some("37.mate"));
        assert_eq!(local_name_for("x.goodnotes", b"PK\x03\x04", false, &mate).as_deref(), Some("x.goodnotes"));
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn stash_stream_reads_little_of_a_file_that_cannot_be_a_zip() {
        use std::io::Read;
        /// Counts the bytes read through it.
        struct Counting<'a>(&'a [u8], usize);
        impl Read for Counting<'_> {
            fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
                let n = self.0.read(buf)?;
                self.1 += n;
                Ok(n)
            }
        }
        let d = temp("stream-not-zip");
        let big = vec![b'%'; 100_000];
        let mut r = Counting(&big, 0);
        assert_eq!(stash_stream(&d, "big.pdf", &mut r, 10, 1_000_000).unwrap_err(), too_large());
        assert_eq!(r.1, 11, "only max_small + 1 bytes are read");
        assert_eq!(fs::read_dir(&d).unwrap().count(), 0);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn a_zip_gets_the_larger_limit() {
        assert_eq!(limit_for("Export.zip").0, MAX_INCOMING_ZIP_BYTES);
        assert_eq!(limit_for("Export.ZIP").1(), too_large_zip());
        assert_eq!(limit_for("a.pdf").0, MAX_INCOMING_BYTES as u64);
        assert_eq!(limit_for("a.goodnotes").1(), too_large());
        assert!(MAX_INCOMING_ZIP_BYTES > MAX_INCOMING_BYTES as u64);
    }

    #[test]
    fn stash_local_copies_a_zip_over_the_general_limit_check() {
        let d = temp("stash-local-zip");
        let src = d.join("Export.zip");
        fs::write(&src, pdf_zip()).unwrap();
        let p = stash_local_file(&d.join(INCOMING_DIR), &src, "Export.zip", false).unwrap();
        assert_eq!(fs::read(&p).unwrap(), pdf_zip());
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn stash_stream_sniffs_a_small_file_like_before() {
        let d = temp("stream-small");
        let dir = d.join(INCOMING_DIR);
        let p = stash_stream(&dir, "msf%3A7", &b"%PDF-1.7 x"[..], 100, 1000).unwrap();
        assert_eq!(p.file_name().unwrap().to_string_lossy(), "msf_7.pdf");
        assert_eq!(fs::read(&p).unwrap(), b"%PDF-1.7 x");
        assert_eq!(p.parent().unwrap().parent().unwrap(), dir);
        let p = stash_stream(&dir, "7", &pdf_zip()[..], 10_000, 100_000).unwrap();
        assert_eq!(p.file_name().unwrap().to_string_lossy(), "7.zip");
        assert!(stash_stream(&dir, "7", &b"hello"[..], 100, 1000).is_err());
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 2, "a refused file leaves no folder");
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn stash_stream_keeps_a_large_zip_of_pdfs_only() {
        let d = temp("stream-large");
        let dir = d.join(INCOMING_DIR);
        let zip = pdf_zip();
        let small = 10; // the zip is "large" from here on
        let p = stash_stream(&dir, "Export.zip", &zip[..], small, 100_000).unwrap();
        assert_eq!(p.file_name().unwrap().to_string_lossy(), "Export.zip");
        assert_eq!(fs::read(&p).unwrap(), zip);
        let p = stash_stream(&dir, "msf%3A9", &zip[..], small, 100_000).unwrap();
        assert_eq!(p.file_name().unwrap().to_string_lossy(), "msf_9.zip");
        // Over the zip limit, a large non-zip, a large notebook or Mate archive: refused.
        let err = stash_stream(&dir, "Export.zip", &zip[..], small, 20).unwrap_err();
        assert_eq!(err, too_large_zip());
        assert_eq!(stash_stream(&dir, "big.pdf", &zip[..], small, 100_000).unwrap_err(), too_large());
        assert_eq!(stash_stream(&dir, "9", &vec![0u8; 100][..], small, 100_000).unwrap_err(), too_large());
        let goodnotes = zip_of(&[("index.notes.pb", "x"), ("attachments/a.pdf", "%PDF")]);
        assert!(stash_stream(&dir, "9", &goodnotes[..], small, 100_000).is_err());
        assert!(stash_stream(&dir, "9", &mate_archive()[..], small, 100_000).is_err());
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 2, "refused files leave no folder");
        let _ = fs::remove_dir_all(&d);
    }
}
