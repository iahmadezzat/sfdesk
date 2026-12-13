//! Zipped backups: packing a finished backup folder into one .zip next to it, and
//! reading a backup's backup.json whether it is a folder or a zip.
//!
//! The zip holds one folder with the backup's name, so unzipping it gives back the
//! same folder. backup.json is its first entry, so History reads it without going
//! through the whole zip. The zip is written as "<name>.zip.part" and renamed only
//! once it is complete and reads back, and the folder is removed only after that:
//! a backup is never only half zipped.

use serde_json::Value;
use std::fs::File;
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

/// The largest backup.json read.
const MAX_MANIFEST: u64 = 64 << 20;
/// Files this big or bigger need ZIP64 entries.
const LARGE: u64 = 0xFFFF_0000;
/// Bytes copied between checks for Stop and progress.
const CHUNK: usize = 1 << 20;

/// Kinds of file that are compressed already: they are stored as they are, which
/// is much faster and makes the zip no bigger.
const STORED: &[&str] = &[
    "7z", "aac", "avi", "bz2", "docx", "dotx", "epub", "gif", "gz", "heic", "jar", "jpeg", "jpg",
    "key", "m4a", "m4v", "mkv", "mov", "mp3", "mp4", "numbers", "odp", "ods", "odt", "ogg",
    "pages", "png", "pptx", "rar", "tgz", "webm", "webp", "xlsx", "xz", "zip", "zst",
];

/// Whether `path` is a zip by its name.
pub fn is_zip(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("zip"))
}

/// The backup.json of a backup folder or a backup zip.
pub fn read_manifest(path: &Path) -> Option<Value> {
    if path.is_dir() {
        let text = std::fs::read_to_string(path.join("backup.json")).ok()?;
        return serde_json::from_str(&text).ok();
    }
    if path.is_file() && is_zip(path) {
        return manifest_in_zip(path);
    }
    None
}

/// Whether a name inside a zip is the backup's backup.json: at the top, or in the
/// one folder the zip holds.
fn is_manifest(name: &str) -> bool {
    let name = name.trim_start_matches("./");
    name == "backup.json" || (name.ends_with("/backup.json") && name.matches('/').count() == 1)
}

fn parse(mut entry: impl Read, size: u64) -> Option<Value> {
    if size > MAX_MANIFEST {
        return None;
    }
    let mut text = String::new();
    entry
        .by_ref()
        .take(MAX_MANIFEST)
        .read_to_string(&mut text)
        .ok()?;
    serde_json::from_str(&text).ok()
}

/// backup.json in a zip: the first entry when sfDesk made the zip, or found
/// through the zip's list when someone zipped the folder another way.
fn manifest_in_zip(path: &Path) -> Option<Value> {
    if let Some(found) = first_entry_manifest(path) {
        return found;
    }
    let mut a = ZipArchive::new(BufReader::new(File::open(path).ok()?)).ok()?;
    let name = a
        .file_names()
        .filter_map(Result::ok)
        .find(|n| is_manifest(n))?
        .into_owned();
    let entry = a.by_name(&name).ok()?;
    let size = entry.size();
    parse(entry, size)
}

/// backup.json when it is the zip's first entry; None when the first entry is
/// something else.
fn first_entry_manifest(path: &Path) -> Option<Option<Value>> {
    let mut r = BufReader::new(File::open(path).ok()?);
    let entry = zip::read::read_zipfile_from_stream(&mut r).ok()??;
    let first = entry.name().map(|n| is_manifest(&n)).unwrap_or(false);
    if !first || entry.is_dir() {
        return None;
    }
    let size = entry.size();
    let found = parse(entry, size);
    Some(found)
}

/// The files of one backup, a folder or a zip, read by their path in the backup
/// ("data/Account.csv").
pub enum BackupFiles {
    Dir(PathBuf),
    Zip {
        archive: Box<ZipArchive<BufReader<File>>>,
        /// The folder the zip holds, with a "/" after it; empty when the files
        /// are at the top.
        top: String,
    },
}

impl BackupFiles {
    pub fn open(path: &Path) -> std::io::Result<Self> {
        if path.is_dir() {
            return Ok(Self::Dir(path.to_path_buf()));
        }
        let archive = ZipArchive::new(BufReader::new(File::open(path)?))
            .map_err(|e| std::io::Error::other(e.to_string()))?;
        let top = archive
            .file_names()
            .filter_map(Result::ok)
            .find(|n| is_manifest(n))
            .map(|n| {
                n.trim_start_matches("./")
                    .strip_suffix("backup.json")
                    .unwrap_or("")
                    .to_owned()
            })
            .unwrap_or_default();
        Ok(Self::Zip {
            archive: Box::new(archive),
            top,
        })
    }

    /// Runs `f` on one file of the backup; None when the backup doesn't have it.
    pub fn read<T>(
        &mut self,
        rel: &str,
        f: impl FnOnce(&mut dyn Read) -> std::io::Result<T>,
    ) -> std::io::Result<Option<T>> {
        match self {
            Self::Dir(root) => {
                let p = root.join(rel);
                if !p.is_file() {
                    return Ok(None);
                }
                let mut r = BufReader::new(File::open(p)?);
                f(&mut r).map(Some)
            }
            Self::Zip { archive, top } => {
                let name = format!("{top}{rel}");
                let mut entry = match archive.by_name(&name) {
                    Ok(e) => e,
                    Err(zip::result::ZipError::FileNotFound) => return Ok(None),
                    Err(e) => return Err(std::io::Error::other(e.to_string())),
                };
                f(&mut entry).map(Some)
            }
        }
    }
}

/// Deletes a backup: its folder, or its zip.
pub fn remove_backup(path: &Path) -> std::io::Result<()> {
    if path.is_dir() {
        // backup.json first, so a folder that can't be removed whole is no longer
        // listed as a backup.
        let _ = std::fs::remove_file(path.join("backup.json"));
        std::fs::remove_dir_all(path)
    } else {
        std::fs::remove_file(path)
    }
}

/// A file or folder to put in the zip.
struct Entry {
    /// Its path in the backup, with "/" between parts.
    rel: String,
    path: PathBuf,
    dir: bool,
    size: u64,
}

/// Everything in `root`: backup.json first, then the rest by name.
fn entries(root: &Path) -> std::io::Result<Vec<Entry>> {
    let mut out = Vec::new();
    let mut todo = vec![(root.to_path_buf(), String::new())];
    while let Some((dir, prefix)) = todo.pop() {
        let mut list: Vec<_> = std::fs::read_dir(&dir)?.collect::<Result<_, _>>()?;
        list.sort_by_key(|e| e.file_name());
        for e in list {
            let name = e.file_name().to_string_lossy().into_owned();
            let rel = if prefix.is_empty() {
                name
            } else {
                format!("{prefix}/{name}")
            };
            let kind = e.file_type()?;
            if kind.is_dir() {
                out.push(Entry {
                    rel: rel.clone(),
                    path: e.path(),
                    dir: true,
                    size: 0,
                });
                todo.push((e.path(), rel));
            } else if kind.is_file() {
                out.push(Entry {
                    size: e.metadata()?.len(),
                    rel,
                    path: e.path(),
                    dir: false,
                });
            }
        }
    }
    out.sort_by(|a, b| {
        let first = |e: &Entry| e.rel != "backup.json";
        first(a).cmp(&first(b)).then_with(|| a.rel.cmp(&b.rel))
    });
    Ok(out)
}

/// A file's modified time as a zip time (zips keep this computer's local time).
fn zip_time(path: &Path) -> zip::DateTime {
    use chrono::{Datelike, Local, Timelike};
    let Ok(t) = std::fs::metadata(path).and_then(|m| m.modified()) else {
        return zip::DateTime::default();
    };
    let t: chrono::DateTime<Local> = t.into();
    zip::DateTime::from_date_and_time(
        u16::try_from(t.year()).unwrap_or(1980),
        t.month() as u8,
        t.day() as u8,
        t.hour() as u8,
        t.minute() as u8,
        t.second().min(59) as u8,
    )
    .unwrap_or_default()
}

fn stored(name: &str) -> bool {
    name.rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .is_some_and(|e| STORED.contains(&e.as_str()))
}

/// A free name for the zip next to `folder`: "<name>.zip", or "<name> (2).zip".
pub fn zip_path(folder: &Path) -> PathBuf {
    let parent = folder.parent().unwrap_or(Path::new("."));
    let base = folder
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "backup".into());
    for n in 1..=99 {
        let name = if n == 1 {
            format!("{base}.zip")
        } else {
            format!("{base} ({n}).zip")
        };
        let p = parent.join(name);
        if !p.exists() {
            return p;
        }
    }
    parent.join(format!("{base} ({}).zip", std::process::id()))
}

/// A zipped backup.
#[derive(Debug)]
pub struct Zipped {
    pub path: PathBuf,
    pub size: u64,
    /// Why the folder is still there, when it couldn't be removed.
    pub left: Option<String>,
}

/// Why zipping ended early.
#[derive(Debug, PartialEq)]
pub enum ZipError {
    Stopped,
    Failed(String),
}

fn failed(e: impl std::fmt::Display) -> ZipError {
    ZipError::Failed(e.to_string())
}

/// Writes every entry into the zip at `part`.
fn write_zip(
    part: &Path,
    top: &str,
    list: &[Entry],
    total: u64,
    stop: &dyn Fn() -> bool,
    progress: &dyn Fn(u64, u64),
) -> Result<(), ZipError> {
    let mut w = ZipWriter::new(BufWriter::new(File::create(part).map_err(failed)?));
    let mut done = 0u64;
    let mut buf = vec![0u8; CHUNK];
    for e in list {
        if stop() {
            return Err(ZipError::Stopped);
        }
        let name = format!("{top}/{}", e.rel);
        let options = SimpleFileOptions::default().last_modified_time(zip_time(&e.path));
        if e.dir {
            w.add_directory(format!("{name}/"), options)
                .map_err(failed)?;
            continue;
        }
        let method = if stored(&e.rel) {
            CompressionMethod::Stored
        } else {
            CompressionMethod::Deflated
        };
        w.start_file(
            name,
            options
                .compression_method(method)
                .large_file(e.size >= LARGE),
        )
        .map_err(failed)?;
        let mut f = File::open(&e.path).map_err(failed)?;
        loop {
            let n = f.read(&mut buf).map_err(failed)?;
            if n == 0 {
                break;
            }
            w.write_all(&buf[..n]).map_err(failed)?;
            done += n as u64;
            progress(done, total);
            if stop() {
                return Err(ZipError::Stopped);
            }
        }
    }
    let out = w.finish().map_err(failed)?;
    let file = out.into_inner().map_err(|e| failed(e.error()))?;
    file.sync_all().map_err(failed)?;
    Ok(())
}

/// Packs the backup folder into one zip next to it, then removes the folder.
/// `stop` ends it early (the folder stays as it was); `progress` gets the bytes
/// packed so far and in all.
pub fn zip_backup(
    folder: &Path,
    stop: &dyn Fn() -> bool,
    progress: &dyn Fn(u64, u64),
) -> Result<Zipped, ZipError> {
    let top = folder
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .ok_or_else(|| failed("the backup has no folder name"))?;
    let list = entries(folder).map_err(failed)?;
    let total = list.iter().map(|e| e.size).sum();
    progress(0, total);
    let dest = zip_path(folder);
    let part = dest.with_extension("zip.part");
    let written = write_zip(&part, &top, &list, total, stop, progress).and_then(|()| {
        // It has to read back, with every entry, before the folder goes.
        let a = ZipArchive::new(BufReader::new(File::open(&part).map_err(failed)?))
            .map_err(|e| failed(format!("the zip doesn't read back: {e}")))?;
        if a.len() != list.len() {
            return Err(failed("the zip doesn't hold every file"));
        }
        if manifest_in_zip(&part).is_none() {
            return Err(failed("the zip's backup.json doesn't read back"));
        }
        std::fs::rename(&part, &dest).map_err(failed)
    });
    if let Err(e) = written {
        let _ = std::fs::remove_file(&part);
        return Err(e);
    }
    let size = std::fs::metadata(&dest).map(|m| m.len()).unwrap_or(0);
    let left = remove_backup(folder).err().map(|e| e.to_string());
    Ok(Zipped {
        path: dest,
        size,
        left,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::cell::Cell;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sfdesk-zip-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn backup(parent: &Path) -> PathBuf {
        let root = parent.join("acme backup 2026-12-13 02.14");
        std::fs::create_dir_all(root.join("data")).unwrap();
        std::fs::create_dir_all(root.join("files/Attachment")).unwrap();
        std::fs::create_dir_all(root.join("metadata/empty")).unwrap();
        std::fs::write(
            root.join("backup.json"),
            json!({ "createdBy": "sfDesk 1.0.0", "state": "done" }).to_string(),
        )
        .unwrap();
        std::fs::write(
            root.join("data/Account.csv"),
            "Id,Name\n001,Acme\n".repeat(500),
        )
        .unwrap();
        std::fs::write(
            root.join("files/Attachment/00P1 photo.JPG"),
            vec![7u8; 3000],
        )
        .unwrap();
        root
    }

    #[test]
    fn names_zips() {
        let dir = scratch("names");
        let folder = dir.join("acme backup 2026-12-13 02.14");
        assert_eq!(
            zip_path(&folder),
            dir.join("acme backup 2026-12-13 02.14.zip")
        );
        std::fs::write(dir.join("acme backup 2026-12-13 02.14.zip"), "x").unwrap();
        assert_eq!(
            zip_path(&folder),
            dir.join("acme backup 2026-12-13 02.14 (2).zip")
        );
        assert!(is_zip(Path::new("/a/b.ZIP")));
        assert!(!is_zip(Path::new("/a/b.zip.part")));
        assert!(stored("files/Attachment/00P1 photo.JPG"));
        assert!(!stored("data/Account.csv"));
        assert!(is_manifest("acme backup/backup.json"));
        assert!(is_manifest("backup.json"));
        assert!(!is_manifest("acme/data/backup.json"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn zips_a_backup_and_reads_it_back() {
        let dir = scratch("pack");
        let root = backup(&dir);
        let seen = Cell::new(0u64);
        let z = zip_backup(&root, &|| false, &|done, _| seen.set(done)).unwrap();
        assert_eq!(z.path, dir.join("acme backup 2026-12-13 02.14.zip"));
        assert!(z.left.is_none());
        assert!(!root.exists(), "the folder goes once the zip is made");
        assert!(!dir.join("acme backup 2026-12-13 02.14.zip.part").exists());
        assert_eq!(
            seen.get(),
            8500 + 3000
                + json!({ "createdBy": "sfDesk 1.0.0", "state": "done" })
                    .to_string()
                    .len() as u64
        );
        assert!(z.size > 0 && z.size < 8500, "records shrink: {}", z.size);

        let m = read_manifest(&z.path).unwrap();
        assert_eq!(m["createdBy"], "sfDesk 1.0.0");

        let mut a = ZipArchive::new(File::open(&z.path).unwrap()).unwrap();
        let names: Vec<String> = a.file_names().map(|n| n.unwrap().into_owned()).collect();
        assert_eq!(names[0], "acme backup 2026-12-13 02.14/backup.json");
        assert!(names.contains(&"acme backup 2026-12-13 02.14/metadata/empty/".to_owned()));
        let photo = a
            .by_name("acme backup 2026-12-13 02.14/files/Attachment/00P1 photo.JPG")
            .unwrap();
        assert_eq!(photo.compression(), CompressionMethod::Stored);
        drop(photo);
        let mut csv = String::new();
        a.by_name("acme backup 2026-12-13 02.14/data/Account.csv")
            .unwrap()
            .read_to_string(&mut csv)
            .unwrap();
        assert!(csv.starts_with("Id,Name\n001,Acme\n"));

        // A zip made another way: backup.json isn't first, and is still found.
        let other = dir.join("by hand.zip");
        let mut w = ZipWriter::new(File::create(&other).unwrap());
        let o = SimpleFileOptions::default();
        w.start_file("b/data/Account.csv", o).unwrap();
        w.write_all(b"Id\n").unwrap();
        w.start_file("b/backup.json", o).unwrap();
        w.write_all(br#"{"createdBy":"sfDesk 0.3.0"}"#).unwrap();
        w.finish().unwrap();
        assert_eq!(read_manifest(&other).unwrap()["createdBy"], "sfDesk 0.3.0");

        // Its files read the same as a folder's.
        let mut files = BackupFiles::open(&z.path).unwrap();
        let text = files
            .read("data/Account.csv", |r| {
                let mut s = String::new();
                r.read_to_string(&mut s).map(|_| s)
            })
            .unwrap()
            .unwrap();
        assert!(text.starts_with("Id,Name"));
        assert!(files.read("data/Nope.csv", |_| Ok(())).unwrap().is_none());
        drop(files);

        remove_backup(&z.path).unwrap();
        assert!(!z.path.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn stopping_keeps_the_folder() {
        let dir = scratch("stop");
        let root = backup(&dir);
        let r = zip_backup(&root, &|| true, &|_, _| {});
        assert_eq!(r.unwrap_err(), ZipError::Stopped);
        assert!(root.join("backup.json").exists());
        let left: Vec<_> = std::fs::read_dir(&dir).unwrap().flatten().collect();
        assert_eq!(left.len(), 1, "no zip or part file stays");
        assert!(read_manifest(&root).is_some());
        remove_backup(&root).unwrap();
        assert!(!root.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
