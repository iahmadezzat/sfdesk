//! The Backup page: a copy of an org's records, and if asked its files and its
//! metadata, in a folder on this computer.
//!
//! `backup_objects` lists the objects that can hold the org's records, from the
//! org's object list. `backup_count` counts the records of up to 25 of them in one
//! request (a composite batch of `SELECT COUNT()` queries), so the page can show
//! which objects have records before anything is copied.
//!
//! `backup_start` makes a new folder inside the connection's backup folder and
//! runs the backup in the background:
//! 1. for a scheduled backup, which has no page to pick objects, the org's
//!    objects are listed and counted the same way, and every object with records
//!    is copied except those the plan leaves out;
//! 2. each object's fields, read 10 objects at a time (a composite batch of
//!    describes);
//! 3. for a backup of changes, objects already copied into the folder by an
//!    earlier backup copy only the records changed since then (deleted ones
//!    included), and those with no changes aren't exported at all;
//! 4. each object's records, exported with `sf data export bulk` (Bulk API 2.0)
//!    into `data/<Object>.csv`, three objects at a time. An object the Bulk API
//!    doesn't take is read with `sf data query` when it has up to 50,000 records;
//! 5. when files are wanted, the bodies of attachments, documents and the latest
//!    version of every Salesforce File, each downloaded with `sf api request rest
//!    --stream-to-file` into `files/<Object>/`, four at a time, and a list of them
//!    in `files/files.csv`;
//! 6. when metadata is wanted, the org's setup and code (see backup_meta.rs);
//! 7. `backup.json`: what was copied, and what couldn't be and why. Then older
//!    backups beyond the plan's "keep" are deleted.
//!
//! The page follows it with `backup_status` and stops it with `backup_stop`. sf
//! writes into a private temporary folder, and a file moves into the backup only
//! once it is complete, so the backup never holds half a file.
//!
//! A backup only reads from the org. The person's folder never goes on sf's
//! command line (on Windows sf is a .cmd script, where some characters in a path
//! would be read as syntax).

use crate::backup_meta::MetaStatus;
use crate::backup_plan::Plan;
use crate::commands::{args, get_sf, join_err, AppState, TempFile, R};
use crate::dataio::{clean_error, private_dir, rest_body};
use crate::orginfo::data_api;
use crate::records::http_error;
use crate::sf::{self, Ran, Sf, SfError};
use chrono::{DateTime, Local, SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, State};
use tokio::sync::{watch, Semaphore};

/// Objects counted in one composite request: Salesforce takes up to 25 requests in
/// a batch. Describes can be large, so fewer of them go together.
const COUNT_BATCH: usize = 25;
const DESCRIBE_BATCH: usize = 10;
/// sf commands running at once: describes and exports, and file downloads.
const EXPORTS: usize = 3;
const DOWNLOADS: usize = 4;
/// Most objects one backup takes.
const MAX_OBJECTS: usize = 3000;
/// Minutes sf waits for one object's export job, and how long sfDesk waits for sf.
const EXPORT_WAIT: u64 = 12 * 60;
pub(crate) const EXPORT_TIME: Duration = Duration::from_secs(EXPORT_WAIT * 60 + 10 * 60);
const LIST_TIME: Duration = Duration::from_secs(3 * 60);
pub(crate) const BATCH_TIME: Duration = Duration::from_secs(5 * 60);
/// Most records read without the Bulk API: sf data query's own limit.
pub(crate) const REST_MAX: u64 = 50_000;
pub(crate) const MAX_SOQL: usize = 100_000;
/// Activities older than a year are archived, and only a queryAll returns those.
const ARCHIVED: &[&str] = &["Task", "Event"];
/// File problems the page lists; files.csv has all of them.
const SHOWN_FAILURES: usize = 200;

/// Field types the Bulk API can't export: compound address and location fields
/// (their parts, like BillingCity, are exported) and file bodies, which are
/// downloaded on their own.
const NOT_EXPORTED: &[&str] = &["address", "location", "base64", "complexvalue"];
/// Name endings of objects that hold no records of this org: custom metadata (it
/// is deployed, not backed up), platform and change events, external objects
/// (their records live elsewhere) and big objects (the Bulk API can't read them).
const LEFT_OUT: &[&str] = &["__mdt", "__e", "__x", "__b", "ChangeEvent"];

/// Objects whose records are files, and the field that holds the file itself.
const FILE_OBJECTS: &[(&str, &str)] = &[
    ("Attachment", "Body"),
    ("ContentVersion", "VersionData"),
    ("Document", "Body"),
];

pub(crate) fn invalid(message: impl Into<String>) -> SfError {
    SfError::Invalid(message.into())
}

/// How a problem writing into the backup folder starts. The backup stops on one
/// (a full disk, a folder that went away), since every object would fail the same
/// way.
pub(crate) const DISK: &str = "Couldn't write to the backup folder";

fn disk(e: impl std::fmt::Display) -> SfError {
    invalid(format!("{DISK}: {e}"))
}

// ---------------------------------------------------------------------------
// The objects and their records
// ---------------------------------------------------------------------------

/// The objects a backup can copy, from the org's object list (`GET sobjects`):
/// the ones that can be queried and read, other than those in `LEFT_OUT`.
pub fn backup_candidates(body: &Value) -> Vec<Value> {
    let flag = |o: &Value, k: &str| o.get(k).and_then(Value::as_bool).unwrap_or(false);
    let mut out: Vec<Value> = body
        .get("sobjects")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|o| {
            flag(o, "queryable") && flag(o, "retrieveable") && !flag(o, "deprecatedAndHidden")
        })
        .filter_map(|o| {
            let name = o.get("name").and_then(Value::as_str)?;
            sf::check_api_name(name).ok()?;
            if LEFT_OUT.iter().any(|end| name.ends_with(end)) {
                return None;
            }
            Some(json!({
                "name": name,
                "label": o.get("label").and_then(Value::as_str).unwrap_or(name),
                "custom": flag(o, "custom"),
            }))
        })
        .collect();
    out.sort_by_key(|o| o["name"].as_str().unwrap_or_default().to_lowercase());
    out
}

/// The query that counts an object's records, and whether it needs queryAll
/// (archived activities).
pub fn count_soql(object: &str) -> (String, bool) {
    if ARCHIVED.contains(&object) {
        (
            format!("SELECT COUNT() FROM {object} WHERE IsDeleted = false"),
            true,
        )
    } else {
        (format!("SELECT COUNT() FROM {object}"), false)
    }
}

/// The fields of a describe that the Bulk API exports, in the describe's order.
pub fn backup_fields(describe: &Value) -> Vec<String> {
    describe
        .get("fields")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|f| {
            let kind = f.get("type").and_then(Value::as_str).unwrap_or("");
            !NOT_EXPORTED.contains(&kind)
                && !f
                    .get("deprecatedAndHidden")
                    .and_then(Value::as_bool)
                    .unwrap_or(false)
        })
        .filter_map(|f| f.get("name").and_then(Value::as_str))
        .filter(|n| sf::check_api_name(n).is_ok())
        .map(str::to_owned)
        .collect()
}

/// The query that exports an object, and whether it needs queryAll: archived
/// activities are only found that way, and deleted ones are left out. With
/// `since`, only records changed since then, deleted ones included (their
/// IsDeleted is true), so a later restore knows what went away.
pub fn backup_soql(object: &str, fields: &[String], since: Option<&str>) -> (String, bool) {
    let mut q = format!("SELECT {} FROM {object}", fields.join(", "));
    if let (Some(since), Some(field)) = (since, change_field(fields)) {
        q.push_str(&format!(" WHERE {field} >= {since}"));
        return (q, true);
    }
    let all_rows = ARCHIVED.contains(&object) && fields.iter().any(|f| f == "IsDeleted");
    if all_rows {
        q.push_str(" WHERE IsDeleted = false");
    }
    (q, all_rows)
}

/// The field that tells when a record last changed: SystemModstamp, or for
/// records that never change once written (field history, feeds) CreatedDate.
/// None when the object has neither, so it can only be copied whole.
pub fn change_field(fields: &[String]) -> Option<&'static str> {
    let has = |name: &str| fields.iter().any(|f| f == name);
    if has("SystemModstamp") {
        Some("SystemModstamp")
    } else if has("CreatedDate") && !has("LastModifiedDate") {
        Some("CreatedDate")
    } else {
        None
    }
}

/// Text for a URL's query string.
pub(crate) fn encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 2);
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// `v68.0` from `services/data/v68.0`: composite batch requests name their
/// version that way.
pub(crate) fn version(api: &str) -> &str {
    api.rsplit('/').next().unwrap_or(api)
}

/// A composite batch of GET requests.
pub fn batch_body(urls: &[String]) -> String {
    let requests: Vec<Value> = urls
        .iter()
        .map(|u| json!({ "method": "GET", "url": u }))
        .collect();
    json!({ "haltOnError": false, "batchRequests": requests }).to_string()
}

/// Each request's answer in a composite batch response, or Salesforce's error.
pub fn batch_results(body: &Value, n: usize) -> Vec<Result<Value, String>> {
    let results = body.get("results").and_then(Value::as_array);
    (0..n)
        .map(|i| {
            let Some(r) = results.and_then(|a| a.get(i)) else {
                return Err("Salesforce didn't answer for this object.".into());
            };
            let status = r.get("statusCode").and_then(Value::as_u64).unwrap_or(0);
            let result = r.get("result").cloned().unwrap_or(Value::Null);
            if (200..300).contains(&status) {
                Ok(result)
            } else {
                Err(clean_error(&http_error(&result, status).0))
            }
        })
        .collect()
}

pub(crate) fn post_args(path: &str, body: &str, target: &str) -> Vec<String> {
    args(&[
        "api",
        "request",
        "rest",
        path,
        "--method",
        "POST",
        "--body",
        body,
        "--target-org",
        target,
        "--json",
    ])
}

/// Sends a composite batch of GET requests. `what` names the body in the command
/// shown to the person.
pub(crate) async fn batch(
    s: &Sf,
    target: &str,
    api: &str,
    urls: &[String],
    what: &str,
) -> R<(Vec<Result<Value, String>>, String, u64)> {
    let path = format!("{api}/composite/batch");
    let file = TempFile::write(what, "json", &batch_body(urls))?;
    let raw = s
        .run_raw(
            &post_args(&path, &format!("@{}", file.arg()), target),
            BATCH_TIME,
        )
        .await;
    drop(file);
    let raw = raw?;
    let body = rest_body(&raw)?;
    let shown = sf::display_command("sf", &post_args(&path, &format!("@{what}.json"), target));
    Ok((batch_results(&body, urls.len()), shown, raw.ms))
}

/// The objects a backup can copy: `{objects: [{name, label, custom}]}`.
#[tauri::command]
pub async fn backup_objects(state: State<'_, AppState>, target: String) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let s = get_sf(&state).await?;
    let path = format!("{}/sobjects", data_api(&s, &t).await);
    let a = args(&[
        "api",
        "request",
        "rest",
        &path,
        "--method",
        "GET",
        "--target-org",
        &t,
        "--json",
    ]);
    let raw = s.run_raw(&a, LIST_TIME).await?;
    let body = rest_body(&raw)?;
    Ok(Ran {
        command: sf::display_command("sf", &a),
        ms: raw.ms,
        result: json!({ "objects": backup_candidates(&body) }),
    })
}

/// Counts the records of up to 25 objects: `{counts: [{name, count, problem}]}`,
/// with `count` null and `problem` Salesforce's answer when an object can't be
/// counted.
#[tauri::command]
pub async fn backup_count(
    state: State<'_, AppState>,
    target: String,
    names: Vec<String>,
) -> R<Ran> {
    let t = sf::check_target(&target)?;
    if names.is_empty() || names.len() > COUNT_BATCH {
        return Err(invalid("Count 1 to 25 objects at a time."));
    }
    let names = names
        .iter()
        .map(|n| sf::check_api_name(n))
        .collect::<R<Vec<_>>>()?;
    let s = get_sf(&state).await?;
    let api = data_api(&s, &t).await;
    let urls: Vec<String> = names
        .iter()
        .map(|n| {
            let (q, all) = count_soql(n);
            let kind = if all { "queryAll" } else { "query" };
            format!("{}/{kind}?q={}", version(&api), encode(&q))
        })
        .collect();
    let (results, command, ms) = batch(&s, &t, &api, &urls, "counts").await?;
    let counts: Vec<Value> = names
        .iter()
        .zip(results)
        .map(|(n, r)| match r {
            Ok(v) => json!({ "name": n, "count": v.get("totalSize").and_then(Value::as_u64), "problem": null }),
            Err(m) => json!({ "name": n, "count": null, "problem": m }),
        })
        .collect();
    Ok(Ran {
        command,
        ms,
        result: json!({ "counts": counts }),
    })
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

/// One file to download: an attachment, a document, or the latest version of a
/// Salesforce File.
#[derive(Debug, Clone, PartialEq)]
pub struct FileItem {
    pub object: &'static str,
    pub id: String,
    pub name: String,
    pub size: u64,
    /// The record it belongs to: ParentId, FirstPublishLocationId or FolderId.
    pub linked: String,
    /// ContentDocumentId, for Salesforce Files.
    pub document: String,
}

/// `title` with `.ext` after it, unless it already ends that way.
fn with_ext(title: &str, ext: &str) -> String {
    let ext = ext.trim().trim_start_matches('.');
    if ext.is_empty()
        || title
            .to_lowercase()
            .ends_with(&format!(".{}", ext.to_lowercase()))
    {
        title.to_owned()
    } else {
        format!("{title}.{ext}")
    }
}

pub(crate) fn is_id(s: &str) -> bool {
    (s.len() == 15 || s.len() == 18) && s.chars().all(|c| c.is_ascii_alphanumeric())
}

/// The files listed in an exported object's CSV (its header and rows). Salesforce
/// Files keep only their latest version; links, deleted records, and documents
/// that only point to a web address have no file and stay out.
pub fn file_items(
    object: &'static str,
    header: &[String],
    rows: impl IntoIterator<Item = Vec<String>>,
) -> Vec<FileItem> {
    let col = |name: &str| header.iter().position(|h| h.eq_ignore_ascii_case(name));
    let (id, name, size, linked, ext, latest, kind, url, document) = (
        col("Id"),
        col(if object == "ContentVersion" {
            "Title"
        } else {
            "Name"
        }),
        col(if object == "ContentVersion" {
            "ContentSize"
        } else {
            "BodyLength"
        }),
        col(match object {
            "Attachment" => "ParentId",
            "ContentVersion" => "FirstPublishLocationId",
            _ => "FolderId",
        }),
        col(if object == "ContentVersion" {
            "FileExtension"
        } else {
            "Type"
        }),
        col("IsLatest"),
        col("FileType"),
        col("Url"),
        col("ContentDocumentId"),
    );
    // A backup of changes lists deleted records too; they have no file to get.
    let deleted = col("IsDeleted");
    let Some(id) = id else { return Vec::new() };
    let mut out = Vec::new();
    for row in rows {
        let get = |i: Option<usize>| i.and_then(|i| row.get(i)).map(|s| s.trim()).unwrap_or("");
        let row_id = get(Some(id));
        if !is_id(row_id) || get(deleted).eq_ignore_ascii_case("true") {
            continue;
        }
        if object == "ContentVersion"
            && (!get(latest).eq_ignore_ascii_case("true") || get(kind).eq_ignore_ascii_case("LINK"))
        {
            continue;
        }
        if object == "Document" && !get(url).is_empty() {
            continue;
        }
        let title = get(name);
        out.push(FileItem {
            object,
            id: row_id.to_owned(),
            name: if object == "Attachment" {
                title.to_owned()
            } else {
                with_ext(title, get(ext))
            },
            size: get(size)
                .parse::<f64>()
                .ok()
                .filter(|n| n.is_finite() && *n >= 0.0)
                .map(|n| n as u64)
                .unwrap_or(0),
            linked: get(linked).to_owned(),
            document: get(document).to_owned(),
        });
    }
    out
}

/// A file's name in the backup: its record id, then its own name with the
/// characters Windows and macOS don't allow in names replaced. The id keeps names
/// unique; a long name is shortened, keeping its extension.
pub fn file_name(id: &str, name: &str) -> String {
    const MAX: usize = 80;
    let clean: String = name
        .chars()
        .map(|c| {
            if c.is_control() || "/\\:*?\"<>|".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let clean = clean.trim().trim_matches('.').trim();
    let clean = if clean.chars().count() <= MAX {
        clean.to_owned()
    } else {
        let ext = clean
            .rsplit_once('.')
            .filter(|(stem, e)| {
                !stem.is_empty() && e.len() <= 10 && e.chars().all(|c| c.is_ascii_alphanumeric())
            })
            .map(|(_, e)| e);
        let keep = MAX - ext.map_or(0, |e| e.len() + 1);
        let mut s: String = clean.chars().take(keep).collect();
        s = s.trim_end().trim_end_matches('.').trim_end().to_owned();
        if let Some(e) = ext {
            s.push('.');
            s.push_str(e);
        }
        s
    };
    if clean.is_empty() {
        id.to_owned()
    } else {
        format!("{id} {clean}")
    }
}

/// How long one download may take: five minutes, and more for big files.
fn download_time(size: u64) -> Duration {
    Duration::from_secs(5 * 60 + size / (256 * 1024))
}

/// Salesforce's error, when what a download saved is one rather than the file.
pub fn salesforce_error(start: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(start);
    let trimmed = text.trim_start();
    if !trimmed.starts_with("[{") && !trimmed.starts_with('{') {
        return None;
    }
    let v = serde_json::from_str::<Value>(trimmed).ok()?;
    let first = v.as_array().and_then(|a| a.first()).unwrap_or(&v);
    first.get("errorCode")?;
    first
        .get("message")
        .and_then(Value::as_str)
        .map(clean_error)
}

fn cut_short(got: u64, size: u64) -> String {
    format!(
        "The download stopped after {} of {} bytes.",
        group(got),
        group(size)
    )
}

pub(crate) fn group(n: u64) -> String {
    let s = n.to_string();
    let mut out = String::new();
    for (i, c) in s.chars().enumerate() {
        if i > 0 && (s.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    out
}

/// Errors that signing in again fixes; the backup stops on them, since every
/// object would fail the same way.
pub fn needs_sign_in(text: &str) -> bool {
    let t = text.to_lowercase();
    [
        "refreshtokenautherror",
        "invalid_session_id",
        "invalid_grant",
        "expired access/refresh token",
        "session expired",
        "namedorgnotfound",
        "no authorization information found",
    ]
    .iter()
    .any(|k| t.contains(k))
}

/// The Bulk API refused the object itself, rather than failing on its records.
pub fn not_bulk(text: &str) -> bool {
    let t = text.to_lowercase();
    t.contains("not supported by the bulk api") || t.contains("not supported by bulk api")
}

// ---------------------------------------------------------------------------
// The backup in the background
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ObjectStatus {
    pub name: String,
    /// The count the page had, or the backup's own count.
    pub expected: Option<u64>,
    /// waiting, exporting, done, empty, unchanged (no changes since the last
    /// backup), failed, or skipped (the backup ended first).
    pub state: &'static str,
    pub records: u64,
    pub bytes: u64,
    pub message: Option<String>,
    /// Read with a REST query, because the Bulk API doesn't take the object.
    pub rest: bool,
    pub ms: u64,
    /// Only records changed since then (UTC), when backing up changes.
    pub since: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileFailure {
    pub object: &'static str,
    pub id: String,
    pub name: String,
    pub message: String,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FilesStatus {
    pub total: u64,
    pub done: u64,
    pub failed: u64,
    pub bytes: u64,
    pub total_bytes: u64,
    pub failures: Vec<FileFailure>,
}

/// Packing the finished backup into one zip.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ZipStatus {
    /// waiting, zipping, done, failed, or skipped (stopped first).
    pub state: &'static str,
    /// Bytes packed so far, and in all.
    pub done: u64,
    pub total: u64,
    /// The zip's size once made.
    pub size: u64,
    pub message: Option<String>,
}

/// An object left out because Salesforce wouldn't count its records.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Uncounted {
    pub name: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub id: u64,
    pub username: String,
    pub org_name: String,
    /// The plan's folder, and the backup's own folder in it (its zip, once
    /// zipped).
    pub parent: String,
    pub folder: String,
    pub folder_name: String,
    pub started: String,
    pub finished: Option<String>,
    /// running, stopping, done, stopped or failed.
    pub state: &'static str,
    /// full, or changes (some objects copied only what changed).
    pub kind: &'static str,
    /// manual or schedule.
    pub trigger: &'static str,
    /// objects, fields, records, files, metadata, summary or zip.
    pub phase: &'static str,
    /// Objects found and counted, while the backup works out what to copy.
    pub listed: u64,
    pub counted: u64,
    /// Objects whose fields have been read.
    pub described: u64,
    /// Why the backup stopped by itself.
    pub error: Option<String>,
    pub sign_in: bool,
    pub files_wanted: bool,
    pub metadata_wanted: bool,
    pub zip_wanted: bool,
    pub objects: Vec<ObjectStatus>,
    pub uncounted: Vec<Uncounted>,
    pub files: FilesStatus,
    pub metadata: MetaStatus,
    pub zip: ZipStatus,
    /// Older backups deleted to keep only the newest ones.
    pub removed: u64,
}

/// A backup that is running, or the last one.
pub struct Run {
    status: Mutex<Status>,
    pub(crate) stop: watch::Sender<bool>,
    by_person: AtomicBool,
    folder: PathBuf,
}

impl Run {
    pub(crate) fn update(&self, f: impl FnOnce(&mut Status)) {
        let mut s = self.status.lock().unwrap_or_else(|e| e.into_inner());
        f(&mut s);
    }

    fn snapshot(&self) -> Status {
        self.status
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    fn object(&self, name: &str, f: impl FnOnce(&mut ObjectStatus)) {
        self.update(|s| {
            if let Some(o) = s.objects.iter_mut().find(|o| o.name == name) {
                f(o);
            }
        });
    }

    fn stopped(&self) -> bool {
        *self.stop.borrow()
    }

    /// Ends the backup because of a problem every object would have.
    fn halt(&self, message: String, sign_in: bool) {
        self.update(|s| {
            if s.error.is_none() {
                s.error = Some(message);
                s.sign_in = sign_in;
            }
        });
        self.stop.send_replace(true);
    }
}

#[derive(Default)]
pub struct BackupState {
    run: Option<Arc<Run>>,
    started: u64,
    /// A backup is starting (between its checks and its run).
    starting: bool,
}

/// Holds the backup slot while a backup starts, so a click and the schedule
/// can't both pass the checks. Frees it when dropped.
struct Starting<'a>(&'a AppState);

impl Drop for Starting<'_> {
    fn drop(&mut self) {
        if let Ok(mut b) = backups(self.0) {
            b.starting = false;
        }
    }
}

fn reserve(state: &AppState) -> R<Starting<'_>> {
    let mut b = backups(state)?;
    let busy = b
        .run
        .as_ref()
        .is_some_and(|r| matches!(r.snapshot().state, "running" | "stopping"));
    if b.starting || busy {
        return Err(invalid(
            "A backup is already running. Wait for it, or stop it.",
        ));
    }
    b.starting = true;
    Ok(Starting(state))
}

fn backups(state: &AppState) -> R<std::sync::MutexGuard<'_, BackupState>> {
    state.backup.lock().map_err(join_err)
}

/// What every step needs.
struct Ctx {
    sf: Sf,
    target: String,
    api: String,
    root: PathBuf,
    /// The org's ID as the org reported it when the backup started.
    org_id: Option<String>,
}

/// Runs `fut` until it finishes or the backup is stopped. Dropping it stops sf.
pub(crate) async fn until_stopped<T>(
    stop: &mut watch::Receiver<bool>,
    fut: impl std::future::Future<Output = R<T>>,
) -> R<T> {
    if *stop.borrow() {
        return Err(SfError::Cancelled);
    }
    tokio::select! {
        r = fut => r,
        _ = stop.wait_for(|v| *v) => Err(SfError::Cancelled),
    }
}

/// A private temporary folder, removed with whatever is left in it.
pub(crate) struct TempDir(pub(crate) PathBuf);

impl TempDir {
    pub(crate) fn new(prefix: &str) -> R<Self> {
        Ok(Self(private_dir(prefix)?))
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Moves a finished file into the backup (copying it when the backup is on
/// another disk) and returns its size.
async fn move_into(from: PathBuf, to: PathBuf) -> R<u64> {
    tauri::async_runtime::spawn_blocking(move || -> R<u64> {
        let len = std::fs::metadata(&from)?.len();
        if std::fs::rename(&from, &to).is_err() {
            std::fs::copy(&from, &to).map_err(disk)?;
            let _ = std::fs::remove_file(&from);
        }
        Ok(len)
    })
    .await
    .map_err(join_err)?
}

pub(crate) fn now() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true)
}

/// The backup folder's name: the connection's name and when it started, like
/// "acme-prod backup 2026-12-13 02.14".
pub fn folder_name(org: &str, at: DateTime<Local>) -> String {
    let mut name: String = org
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, ' ' | '.' | '-' | '_' | '@') {
                c
            } else {
                '-'
            }
        })
        .take(60)
        .collect();
    name = name.trim_matches(|c: char| c == '.' || c == ' ').to_owned();
    if name.is_empty() {
        name = "org".into();
    }
    format!("{name} backup {}", at.format("%Y-%m-%d %H.%M"))
}

/// Makes a new folder in `parent` named `base`, or `base (2)` and so on when that
/// is taken, by a folder or by a zipped backup.
pub(crate) fn new_folder(parent: &Path, base: &str) -> R<PathBuf> {
    for n in 1..=99 {
        let name = if n == 1 {
            base.to_owned()
        } else {
            format!("{base} ({n})")
        };
        if parent.join(format!("{name}.zip")).exists() {
            continue;
        }
        let p = parent.join(name);
        match std::fs::create_dir(&p) {
            Ok(()) => return Ok(p),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(invalid(format!("Couldn't make the backup folder: {e}"))),
        }
    }
    Err(invalid(
        "Couldn't make the backup folder: too many with that name.",
    ))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pick {
    pub name: String,
    #[serde(default)]
    pub count: Option<u64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartInput {
    pub target: String,
    /// The connection's plan: folder, files, metadata, changes only.
    pub plan: Plan,
    /// The objects to back up with the counts the page has. Without them the
    /// backup lists and counts the org's objects itself, as a scheduled one does.
    #[serde(default)]
    pub objects: Option<Vec<Pick>>,
}

fn object_status(name: String, count: Option<u64>) -> ObjectStatus {
    ObjectStatus {
        name,
        expected: count,
        state: "waiting",
        records: 0,
        bytes: 0,
        message: None,
        rest: false,
        ms: 0,
        since: None,
    }
}

/// The objects to back up, checked, repeats dropped, with the file objects added
/// when files are wanted (their records list the files). The biggest go first, so
/// a long export doesn't start last.
pub fn plan_objects(picks: &[Pick], files: bool) -> R<Vec<ObjectStatus>> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    let mut add = |name: &str, count: Option<u64>| -> R<()> {
        let name = sf::check_api_name(name)?;
        if seen.insert(name.to_lowercase()) {
            out.push(object_status(name, count));
        }
        Ok(())
    };
    for p in picks {
        add(&p.name, p.count)?;
    }
    if files {
        for (object, _) in FILE_OBJECTS {
            add(object, None)?;
        }
    }
    if out.len() > MAX_OBJECTS {
        return Err(invalid(format!(
            "sfDesk backs up to {MAX_OBJECTS} objects at a time. Leave some out."
        )));
    }
    out.sort_by_key(|o| std::cmp::Reverse(o.expected.unwrap_or(u64::MAX)));
    Ok(out)
}

/// Whether a backup is running.
pub fn is_running(state: &AppState) -> bool {
    running_folder(state).is_some()
}

/// The folder of the backup that is running.
pub fn running_folder(state: &AppState) -> Option<PathBuf> {
    let b = backups(state).ok()?;
    let run = b.run.as_ref()?;
    matches!(run.snapshot().state, "running" | "stopping").then(|| run.folder.clone())
}

/// A system notification, sent from here with text sfDesk wrote.
pub fn notify(app: &AppHandle, title: &str, body: &str) {
    use tauri_plugin_notification::NotificationExt;
    let _ = app.notification().builder().title(title).body(body).show();
}

/// Starts a backup of `target` with `plan` into a new folder inside the plan's
/// folder. `objects` is the page's list; without it the backup works out what to
/// copy. Fails at once when the folder can't be used or a backup is running.
pub(crate) async fn start_job(
    app: Option<&AppHandle>,
    state: &AppState,
    target: &str,
    plan: Plan,
    objects: Option<Vec<Pick>>,
    trigger: &'static str,
) -> R<Arc<Run>> {
    let t = sf::check_target(target)?;
    let plan = crate::backup_plan::clean(plan);
    let parent = plan
        .folder
        .as_deref()
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
        .ok_or_else(|| invalid("The backup folder isn't there any more. Choose another."))?;
    let listed = match &objects {
        Some(picks) => {
            let list = plan_objects(picks, plan.files)?;
            if list.is_empty() && !plan.metadata {
                return Err(invalid("Pick at least one object to back up."));
            }
            Some(list)
        }
        None => None,
    };
    let _slot = reserve(state)?;
    let s = get_sf(state).await?;
    let api = data_api(&s, &t).await;
    // The org's own ID, not the plan's: a refreshed sandbox keeps its usernames.
    let org_id = crate::commands::org_class(state, &s, &t)
        .await
        .ok()
        .and_then(|o| o.org_id)
        .or_else(|| plan.org_id.clone());

    let name = if plan.name.trim().is_empty() {
        t.clone()
    } else {
        plan.name.clone()
    };
    let root = new_folder(&parent, &folder_name(&name, Local::now()))?;
    std::fs::create_dir(root.join("data")).map_err(disk)?;
    let (tx, _) = watch::channel(false);
    let id = {
        let mut b = backups(state)?;
        b.started += 1;
        b.started
    };
    let status = Status {
        id,
        username: t.clone(),
        org_name: name,
        parent: parent.to_string_lossy().into_owned(),
        folder: root.to_string_lossy().into_owned(),
        folder_name: root
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default(),
        started: now(),
        finished: None,
        state: "running",
        kind: "full",
        trigger,
        phase: if listed.is_some() {
            "fields"
        } else {
            "objects"
        },
        listed: 0,
        counted: 0,
        described: 0,
        error: None,
        sign_in: false,
        files_wanted: plan.files,
        metadata_wanted: plan.metadata,
        zip_wanted: plan.zip,
        objects: listed.clone().unwrap_or_default(),
        uncounted: Vec::new(),
        files: FilesStatus::default(),
        metadata: MetaStatus {
            state: "waiting",
            ..MetaStatus::default()
        },
        zip: ZipStatus {
            state: "waiting",
            ..ZipStatus::default()
        },
        removed: 0,
    };
    let run = Arc::new(Run {
        status: Mutex::new(status),
        stop: tx,
        by_person: AtomicBool::new(false),
        folder: root.clone(),
    });
    let info = Manifest {
        app: app
            .map(|a| a.package_info().version.to_string())
            .unwrap_or_else(|| env!("CARGO_PKG_VERSION").to_owned()),
        api: version(&api).to_owned(),
        org_id: org_id.clone(),
    };
    write_manifest(&run, &info, "running");
    backups(state)?.run = Some(run.clone());
    let ctx = Arc::new(Ctx {
        sf: s,
        target: t,
        api,
        root,
        org_id,
    });
    tauri::async_runtime::spawn(run_backup(
        app.cloned(),
        run.clone(),
        ctx,
        info,
        plan,
        listed.is_none(),
    ));
    Ok(run)
}

/// Starts a backup from the page. Returns its status; the page follows it with
/// `backup_status`.
#[tauri::command]
pub async fn backup_start(app: AppHandle, state: State<'_, AppState>, input: StartInput) -> R<Ran> {
    let started = Instant::now();
    let run = start_job(
        Some(&app),
        &state,
        &input.target,
        input.plan,
        input.objects,
        "manual",
    )
    .await?;
    let snap = run.snapshot();
    let shown = export_args("Account.soql", "data/Account.csv", false, &snap.username);
    Ok(Ran {
        command: sf::display_command("sf", &shown),
        ms: started.elapsed().as_millis() as u64,
        result: serde_json::to_value(snap).map_err(join_err)?,
    })
}

/// Starts a scheduled backup of `username`.
pub async fn start_scheduled(
    app: &AppHandle,
    state: &AppState,
    username: &str,
    plan: Plan,
) -> R<()> {
    start_job(Some(app), state, username, plan, None, "schedule")
        .await
        .map(|_| ())
}

/// The running backup, or the last one; null before the first.
#[tauri::command]
pub fn backup_status(state: State<'_, AppState>) -> R<Option<Status>> {
    status_of(&state)
}

pub(crate) fn status_of(state: &AppState) -> R<Option<Status>> {
    Ok(backups(state)?.run.as_ref().map(|r| r.snapshot()))
}

/// Stops the running backup. What it already copied stays in the folder.
#[tauri::command]
pub fn backup_stop(state: State<'_, AppState>) -> R<()> {
    if let Some(run) = backups(&state)?.run.clone() {
        if run.snapshot().state == "running" {
            run.by_person.store(true, Ordering::SeqCst);
            run.update(|s| s.state = "stopping");
            run.stop.send_replace(true);
        }
    }
    Ok(())
}

/// When each object was last copied into the folder (the start of that backup,
/// ten minutes early so nothing saved while it ran is missed), from earlier
/// backups of `username`, folders and zips. By lowercase object name.
pub fn last_copies(folder: &Path, username: &str, org_id: Option<&str>) -> HashMap<String, Copied> {
    let mut out: HashMap<String, Copied> = HashMap::new();
    let Ok(entries) = std::fs::read_dir(folder) else {
        return out;
    };
    for e in entries.flatten() {
        if let Some(json) = crate::backup_zip::read_manifest(&e.path()) {
            copies_in(&json, username, org_id, &mut out);
        }
    }
    out
}

/// An object an earlier backup copied: its name, and when changes since start.
#[derive(Debug, Clone, PartialEq)]
pub struct Copied {
    pub name: String,
    pub at: DateTime<Utc>,
}

/// Adds the objects one backup.json copied whole (or found unchanged) to `out`.
/// Only backups a restore would read count: of the same org, and full ones only
/// when they finished (a restore starts from the newest finished full backup).
pub fn copies_in(
    json: &Value,
    username: &str,
    org_id: Option<&str>,
    out: &mut HashMap<String, Copied>,
) {
    let same = json.pointer("/org/username").and_then(Value::as_str) == Some(username)
        && crate::backup_plan::same_org(json.pointer("/org/orgId").and_then(Value::as_str), org_id);
    let kind = json.get("kind").and_then(Value::as_str).unwrap_or("full");
    let state = json.get("state").and_then(Value::as_str);
    if kind == "full" && state.is_some_and(|s| s != "done") {
        return;
    }
    let by_sfdesk = json
        .get("createdBy")
        .and_then(Value::as_str)
        .is_some_and(|b| b.starts_with("sfDesk"));
    let Some(started) = json
        .get("started")
        .and_then(Value::as_str)
        .and_then(|t| DateTime::parse_from_rfc3339(t).ok())
    else {
        return;
    };
    if !same || !by_sfdesk {
        return;
    }
    let at = started.with_timezone(&Utc) - chrono::Duration::minutes(10);
    for o in json
        .get("objects")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let copied = matches!(
            o.get("state").and_then(Value::as_str),
            Some("done" | "empty" | "unchanged")
        );
        if let (true, Some(name)) = (copied, o.get("name").and_then(Value::as_str)) {
            let slot = out.entry(name.to_lowercase()).or_insert(Copied {
                name: name.to_owned(),
                at,
            });
            if at > slot.at {
                slot.at = at;
            }
        }
    }
}

/// A SOQL datetime.
fn soql_time(t: &DateTime<Utc>) -> String {
    t.format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

/// The query that counts an object's records changed since `since`, deleted ones
/// too (so it needs queryAll).
pub fn changes_count_soql(object: &str, field: &str, since: &str) -> String {
    format!("SELECT COUNT() FROM {object} WHERE {field} >= {since}")
}

/// Sends `SELECT COUNT()` queries 25 to a request, three requests at a time.
/// Each answer is the count or Salesforce's error, in the order asked.
async fn count_queries(
    run: &Arc<Run>,
    ctx: &Arc<Ctx>,
    queries: Vec<(String, String, bool)>,
    tick: fn(&mut Status, u64),
) -> R<Vec<(String, Result<u64, String>)>> {
    let found = Arc::new(Mutex::new(Vec::new()));
    let gate = Arc::new(Semaphore::new(EXPORTS));
    let mut tasks = Vec::new();
    for chunk in queries.chunks(COUNT_BATCH) {
        let Ok(permit) = gate.clone().acquire_owned().await else {
            break;
        };
        if run.stopped() {
            break;
        }
        let (run, ctx, found, chunk) = (run.clone(), ctx.clone(), found.clone(), chunk.to_vec());
        tasks.push(tauri::async_runtime::spawn(async move {
            let _permit = permit;
            let urls: Vec<String> = chunk
                .iter()
                .map(|(_, q, all)| {
                    let kind = if *all { "queryAll" } else { "query" };
                    format!("{}/{kind}?q={}", version(&ctx.api), encode(q))
                })
                .collect();
            let mut stop = run.stop.subscribe();
            let answer = until_stopped(
                &mut stop,
                batch(&ctx.sf, &ctx.target, &ctx.api, &urls, "counts"),
            )
            .await;
            let results: Vec<Result<u64, String>> = match answer {
                Ok((r, _, _)) => r
                    .into_iter()
                    .map(|r| r.map(|v| v.get("totalSize").and_then(Value::as_u64).unwrap_or(0)))
                    .collect(),
                Err(SfError::Cancelled) => return,
                Err(e) => {
                    let m = e.to_string();
                    if needs_sign_in(&format!("{m} {e:?}")) {
                        run.halt(m, true);
                        return;
                    }
                    chunk.iter().map(|_| Err(m.clone())).collect()
                }
            };
            run.update(|s| tick(s, chunk.len() as u64));
            if let Ok(mut f) = found.lock() {
                f.extend(chunk.into_iter().map(|(n, _, _)| n).zip(results));
            }
        }));
    }
    for t in tasks {
        let _ = t.await;
    }
    let out = found.lock().map(|f| f.clone()).unwrap_or_default();
    Ok(out)
}

/// Lists the org's objects and counts their records, for a backup that wasn't
/// given its objects: every object with records except those the plan leaves
/// out, plus those it tries though they can't be counted.
async fn find_objects(run: &Arc<Run>, ctx: &Arc<Ctx>, plan: &Plan) -> R<()> {
    let path = format!("{}/sobjects", ctx.api);
    let a = args(&[
        "api",
        "request",
        "rest",
        &path,
        "--method",
        "GET",
        "--target-org",
        &ctx.target,
        "--json",
    ]);
    let mut stop = run.stop.subscribe();
    let raw = until_stopped(&mut stop, ctx.sf.run_raw(&a, LIST_TIME)).await?;
    let body = rest_body(&raw)?;
    let skip: HashSet<String> = plan.leave_out.iter().map(|n| n.to_lowercase()).collect();
    let try_anyway: HashSet<String> = plan.also_try.iter().map(|n| n.to_lowercase()).collect();
    let files: HashSet<String> = FILE_OBJECTS.iter().map(|(o, _)| o.to_lowercase()).collect();
    let names: Vec<String> = backup_candidates(&body)
        .iter()
        .filter_map(|o| o["name"].as_str().map(str::to_owned))
        .filter(|n| {
            let l = n.to_lowercase();
            !skip.contains(&l) || (plan.files && files.contains(&l))
        })
        .collect();
    run.update(|s| s.listed = names.len() as u64);
    let queries = names
        .iter()
        .map(|n| {
            let (q, all) = count_soql(n);
            (n.clone(), q, all)
        })
        .collect();
    let counts = count_queries(run, ctx, queries, |s, n| s.counted += n).await?;
    if run.stopped() {
        return Err(SfError::Cancelled);
    }
    let mut picks = Vec::new();
    let mut uncounted = Vec::new();
    for (name, r) in counts {
        match r {
            Ok(0) => {}
            Ok(n) => picks.push(Pick {
                name,
                count: Some(n),
            }),
            Err(_) if try_anyway.contains(&name.to_lowercase()) => {
                picks.push(Pick { name, count: None })
            }
            Err(message) => uncounted.push(Uncounted { name, message }),
        }
    }
    uncounted.sort_by(|a, b| a.name.cmp(&b.name));
    let list = plan_objects(&picks, plan.files)?;
    run.update(|s| {
        s.objects = list;
        s.uncounted = uncounted;
    });
    Ok(())
}

/// Days a backup of changes builds on a full one; after that it makes a full one.
const FULL_EVERY: i64 = 7;

/// Whether the connection has a full backup that finished in the last week, for
/// a backup of changes to build on.
pub fn recent_full(
    history: &[crate::backup_plan::Past],
    username: &str,
    org_id: Option<&str>,
    now: DateTime<Utc>,
) -> bool {
    history.iter().any(|p| {
        p.username == username
            && crate::backup_plan::same_org(p.org_id.as_deref(), org_id)
            && p.kind == "full"
            && p.state == "done"
            && DateTime::parse_from_rfc3339(&p.started)
                .is_ok_and(|t| now - t.with_timezone(&Utc) < chrono::Duration::days(FULL_EVERY))
    })
}

/// What earlier backups of this org in the folder copied, when this backup can be
/// one of changes: a full backup of it finished in the last week. None otherwise.
async fn copies_to_build_on(
    parent: &Path,
    username: &str,
    org_id: Option<String>,
) -> R<Option<HashMap<String, Copied>>> {
    let (folder, user) = (parent.to_path_buf(), username.to_owned());
    tauri::async_runtime::spawn_blocking(move || {
        // A full copy once a week keeps the chain of changes short.
        let history = crate::backup_plan::read_history(&folder);
        if !recent_full(&history, &user, org_id.as_deref(), Utc::now()) {
            return None;
        }
        Some(last_copies(&folder, &user, org_id.as_deref()))
    })
    .await
    .map_err(join_err)
}

/// For a backup of changes: objects earlier backups copied that this one would
/// leave out because they have no records now. Their records were deleted since,
/// and the backup of changes has to say so (IsDeleted rows), or a restore would
/// think they were still there.
async fn add_emptied(run: &Arc<Run>, ctx: &Arc<Ctx>, parent: &Path, plan: &Plan) -> R<()> {
    let username = run.snapshot().username;
    let Some(copies) = copies_to_build_on(parent, &username, ctx.org_id.clone()).await? else {
        return Ok(());
    };
    let skip: HashSet<String> = plan.leave_out.iter().map(|n| n.to_lowercase()).collect();
    run.update(|s| {
        let have: HashSet<String> = s.objects.iter().map(|o| o.name.to_lowercase()).collect();
        let mut extra: Vec<&Copied> = copies
            .iter()
            .filter(|(k, _)| !have.contains(*k) && !skip.contains(*k))
            .map(|(_, c)| c)
            .filter(|c| sf::check_api_name(&c.name).is_ok())
            .collect();
        extra.sort_by(|a, b| a.name.cmp(&b.name));
        for c in extra {
            s.objects.push(object_status(c.name.clone(), Some(0)));
        }
    });
    Ok(())
}

/// For a backup of changes: which objects can copy only what changed (they were
/// copied into the folder before and have a change date), and which of those
/// have no changes at all, so no export is needed.
async fn plan_changes(
    run: &Arc<Run>,
    ctx: &Arc<Ctx>,
    parent: &Path,
    fields: &HashMap<String, Vec<String>>,
) -> R<()> {
    let username = run.snapshot().username;
    let Some(copies) = copies_to_build_on(parent, &username, ctx.org_id.clone()).await? else {
        return Ok(());
    };
    let mut queries = Vec::new();
    let mut since_of: HashMap<String, String> = HashMap::new();
    for o in run
        .snapshot()
        .objects
        .iter()
        .filter(|o| o.state == "waiting")
    {
        let Some(list) = fields.get(&o.name) else {
            continue;
        };
        let Some(copied) = copies.get(&o.name.to_lowercase()) else {
            continue;
        };
        let Some(field) = change_field(list) else {
            continue;
        };
        let since = soql_time(&copied.at);
        queries.push((
            o.name.clone(),
            changes_count_soql(&o.name, field, &since),
            true,
        ));
        since_of.insert(o.name.clone(), since);
    }
    if queries.is_empty() {
        return Ok(());
    }
    let counts = count_queries(run, ctx, queries, |_, _| {}).await?;
    run.update(|s| {
        s.kind = "changes";
        for (name, r) in counts {
            let Some(o) = s.objects.iter_mut().find(|o| o.name == name) else {
                continue;
            };
            o.since = since_of.get(&name).cloned();
            match r {
                Ok(0) => o.state = "unchanged",
                Ok(n) => o.expected = Some(n),
                // Counting failed: export the changes anyway.
                Err(_) => o.expected = None,
            }
        }
    });
    Ok(())
}

/// Deletes older backups of the connection so only the newest `keep` stay.
fn apply_retention(run: &Run, parent: &Path, keep: u32) {
    let s = run.snapshot();
    let history = crate::backup_plan::read_history(parent);
    let mut removed = 0;
    for path in crate::backup_plan::retention_victims(&history, &s.username, keep) {
        let p = PathBuf::from(&path);
        if p != run.folder
            && p.parent() == Some(parent)
            && crate::backup_zip::remove_backup(&p).is_ok()
        {
            removed += 1;
        }
    }
    run.update(|s| s.removed = removed);
}

async fn run_backup(
    app: Option<AppHandle>,
    run: Arc<Run>,
    ctx: Arc<Ctx>,
    info: Manifest,
    plan: Plan,
    find: bool,
) {
    let parent = PathBuf::from(&run.snapshot().parent);
    let started = Instant::now();
    if find {
        if let Err(e) = find_objects(&run, &ctx, &plan).await {
            if !matches!(e, SfError::Cancelled) {
                let m = e.to_string();
                run.halt(
                    format!("Couldn't list the org's objects: {m}"),
                    needs_sign_in(&format!("{m} {e:?}")),
                );
            }
        }
    }
    if plan.changes && !run.stopped() {
        if let Err(e) = add_emptied(&run, &ctx, &parent, &plan).await {
            if !matches!(e, SfError::Cancelled) {
                run.halt(format!("Couldn't work out what changed: {e}"), false);
            }
        }
    }
    let mut fields = HashMap::new();
    if !run.stopped() {
        run.update(|s| s.phase = "fields");
        let names: Vec<String> = run.snapshot().objects.into_iter().map(|o| o.name).collect();
        fields = describe_all(&run, &ctx, &names).await;
    }
    if plan.changes && !run.stopped() {
        if let Err(e) = plan_changes(&run, &ctx, &parent, &fields).await {
            if !matches!(e, SfError::Cancelled) {
                run.halt(format!("Couldn't work out what changed: {e}"), false);
            }
        }
    }
    if !run.stopped() {
        run.update(|s| s.phase = "records");
        export_all(&run, &ctx, &fields).await;
    }
    if plan.files && !run.stopped() {
        run.update(|s| s.phase = "files");
        if let Err(e) = back_up_files(&run, &ctx).await {
            if !matches!(e, SfError::Cancelled) {
                run.halt(format!("Couldn't back up the files: {e}"), false);
            }
        }
    }
    if plan.metadata && !run.stopped() {
        run.update(|s| s.phase = "metadata");
        let r = match TempDir::new("metadata") {
            Ok(tmp) => {
                crate::backup_meta::back_up_metadata(
                    &run,
                    &ctx.sf,
                    &ctx.target,
                    version(&ctx.api),
                    &ctx.root,
                    &tmp.0,
                )
                .await
            }
            Err(e) => Err(e),
        };
        if let Err(e) = r {
            if !matches!(e, SfError::Cancelled) {
                let m = clean_error(&e.to_string());
                if needs_sign_in(&format!("{m} {e:?}")) {
                    run.halt(m.clone(), true);
                }
                run.update(|s| {
                    s.metadata.state = "failed";
                    s.metadata.message = Some(m);
                });
            }
        }
    }
    let by_person = run.by_person.load(Ordering::SeqCst);
    let mut end = "done";
    run.update(|s| {
        s.phase = "summary";
        for o in s
            .objects
            .iter_mut()
            .filter(|o| matches!(o.state, "waiting" | "exporting"))
        {
            o.state = "skipped";
        }
        if matches!(s.metadata.state, "listing" | "retrieving") {
            s.metadata.state = "failed";
            s.metadata
                .message
                .get_or_insert_with(|| "The backup ended first.".into());
        }
        s.finished = Some(now());
        end = if s.error.is_some() {
            "failed"
        } else if by_person {
            "stopped"
        } else {
            "done"
        };
    });
    // backup.json says how the backup ended, also while it is being zipped.
    write_manifest(&run, &info, end);
    if end == "done" && plan.keep > 0 {
        apply_retention(&run, &parent, plan.keep);
        if run.snapshot().removed > 0 {
            write_manifest(&run, &info, end);
        }
    }
    if plan.zip {
        let failed = end == "failed";
        if by_person || failed {
            run.update(|s| {
                s.zip.state = "skipped";
                s.zip.message = Some(if failed {
                    "Not zipped, since the backup didn't finish.".into()
                } else {
                    "Not zipped, since you stopped the backup.".into()
                });
            });
        } else {
            zip_up(&run).await;
        }
    }
    run.update(|s| s.state = end);
    let s = run.snapshot();
    // A scheduled backup, or a long one, says how it went.
    if !by_person && (s.trigger == "schedule" || started.elapsed() > Duration::from_secs(120)) {
        let title = match s.state {
            "done" if has_problems(&s) => {
                format!("Backup of {} finished with problems", s.org_name)
            }
            "done" => format!("Backup of {} finished", s.org_name),
            _ => format!("Backup of {} didn't finish", s.org_name),
        };
        let records: u64 = s.objects.iter().map(|o| o.records).sum();
        let body = match &s.error {
            Some(e) => e.clone(),
            None => {
                let mut b = format!(
                    "{} records copied into “{}”.",
                    group(records),
                    s.folder_name
                );
                if has_problems(&s) {
                    b.push_str(" Some parts couldn't be copied: the backup's details list them.");
                }
                b
            }
        };
        if let Some(app) = &app {
            notify(app, &title, &body);
        }
    }
}

/// Packs the finished backup into one zip. When that fails or is stopped, the
/// backup stays a folder, complete, and the status says why.
async fn zip_up(run: &Arc<Run>) {
    run.update(|s| {
        s.phase = "zip";
        s.zip.state = "zipping";
    });
    let r = run.clone();
    let folder = run.folder.clone();
    let res = tauri::async_runtime::spawn_blocking(move || {
        crate::backup_zip::zip_backup(&folder, &|| *r.stop.borrow(), &|done, total| {
            r.update(|s| {
                s.zip.done = done;
                s.zip.total = total;
            })
        })
    })
    .await;
    run.update(|s| match res {
        Ok(Ok(z)) => {
            s.zip.state = "done";
            s.zip.size = z.size;
            s.folder = z.path.to_string_lossy().into_owned();
            s.folder_name = z
                .path
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            s.zip.message = z.left.map(|e| {
                format!("Zipped, but the folder couldn't be removed: {e}. Delete it yourself.")
            });
        }
        Ok(Err(crate::backup_zip::ZipError::Stopped)) => {
            s.zip.state = "skipped";
            s.zip.message =
                Some("Not zipped, since you stopped it. The backup is kept as a folder.".into());
        }
        Ok(Err(crate::backup_zip::ZipError::Failed(e))) => {
            s.zip.state = "failed";
            s.zip.message = Some(format!(
                "Couldn't zip the backup: {e}. It's kept as a folder."
            ));
        }
        Err(e) => {
            s.zip.state = "failed";
            s.zip.message = Some(format!(
                "Couldn't zip the backup: {e}. It's kept as a folder."
            ));
        }
    });
}

/// Reads every object's fields, 10 objects to a request. Objects that can't be
/// described are marked failed.
async fn describe_all(
    run: &Arc<Run>,
    ctx: &Arc<Ctx>,
    names: &[String],
) -> HashMap<String, Vec<String>> {
    let found = Arc::new(Mutex::new(HashMap::new()));
    let gate = Arc::new(Semaphore::new(EXPORTS));
    let mut tasks = Vec::new();
    for chunk in names.chunks(DESCRIBE_BATCH) {
        let Ok(permit) = gate.clone().acquire_owned().await else {
            break;
        };
        if run.stopped() {
            break;
        }
        let (run, ctx, found, chunk) = (run.clone(), ctx.clone(), found.clone(), chunk.to_vec());
        tasks.push(tauri::async_runtime::spawn(async move {
            let _permit = permit;
            let urls: Vec<String> = chunk
                .iter()
                .map(|n| format!("{}/sobjects/{n}/describe", version(&ctx.api)))
                .collect();
            let mut stop = run.stop.subscribe();
            let answer = until_stopped(
                &mut stop,
                batch(&ctx.sf, &ctx.target, &ctx.api, &urls, "describe"),
            )
            .await;
            match answer {
                Ok((results, _, _)) => {
                    for (name, r) in chunk.iter().zip(results) {
                        match r.map(|d| backup_fields(&d)) {
                            Ok(fields) if !fields.is_empty() => {
                                if let Ok(mut f) = found.lock() {
                                    f.insert(name.clone(), fields);
                                }
                            }
                            Ok(_) => run.object(name, |o| {
                                o.state = "failed";
                                o.message = Some(
                                    "Salesforce listed no fields that can be exported.".into(),
                                );
                            }),
                            Err(m) => run.object(name, |o| {
                                o.state = "failed";
                                o.message = Some(m);
                            }),
                        }
                    }
                }
                Err(SfError::Cancelled) => return,
                Err(e) => {
                    let m = e.to_string();
                    if needs_sign_in(&format!("{m} {e:?}")) {
                        run.halt(m, true);
                        return;
                    }
                    for name in &chunk {
                        run.object(name, |o| {
                            o.state = "failed";
                            o.message = Some(format!("Couldn't read its fields: {m}"));
                        });
                    }
                }
            }
            run.update(|s| s.described += chunk.len() as u64);
        }));
    }
    for t in tasks {
        let _ = t.await;
    }
    let out = found.lock().map(|f| f.clone()).unwrap_or_default();
    out
}

pub(crate) fn export_args(
    query_file: &str,
    output: &str,
    all_rows: bool,
    target: &str,
) -> Vec<String> {
    let wait = EXPORT_WAIT.to_string();
    let mut a = args(&[
        "data",
        "export",
        "bulk",
        "--query-file",
        query_file,
        "--output-file",
        output,
        "--result-format",
        "csv",
        "--wait",
        &wait,
    ]);
    if all_rows {
        a.push("--all-rows".into());
    }
    a.extend(args(&["--target-org", target, "--json"]));
    a
}

pub(crate) fn query_args(
    query_file: &str,
    output: &str,
    all_rows: bool,
    target: &str,
) -> Vec<String> {
    let mut a = args(&[
        "data",
        "query",
        "--file",
        query_file,
        "--result-format",
        "csv",
        "--output-file",
        output,
    ]);
    if all_rows {
        a.push("--all-rows".into());
    }
    a.extend(args(&["--target-org", target, "--json"]));
    a
}

/// What one object's export gave: its records, the file's size, and whether it
/// was read without the Bulk API.
struct Exported {
    records: u64,
    bytes: u64,
    rest: bool,
}

/// Exports one object into data/<Object>.csv.
async fn export_object(
    ctx: &Ctx,
    stop: &mut watch::Receiver<bool>,
    name: &str,
    fields: &[String],
    expected: Option<u64>,
    since: Option<&str>,
) -> R<Exported> {
    let (soql, all_rows) = backup_soql(name, fields, since);
    if soql.len() > MAX_SOQL {
        return Err(invalid(
            "It has too many fields for one query (Salesforce allows 100,000 characters).",
        ));
    }
    let tmp = TempDir::new("backup")?;
    let query = tmp.0.join("query.soql");
    std::fs::write(&query, &soql)?;
    let out = tmp.0.join("records.csv");
    let (q, o) = (
        query.to_string_lossy().into_owned(),
        out.to_string_lossy().into_owned(),
    );
    let mut rest = false;
    let records = match until_stopped(
        stop,
        ctx.sf
            .run_data(&export_args(&q, &o, all_rows, &ctx.target), EXPORT_TIME),
    )
    .await
    {
        Ok(r) => r
            .result
            .get("totalSize")
            .and_then(Value::as_u64)
            .unwrap_or(0),
        Err(e) if not_bulk(&e.to_string()) && expected.is_some_and(|n| n <= REST_MAX) => {
            rest = true;
            let _ = std::fs::remove_file(&out);
            let r = until_stopped(
                stop,
                ctx.sf
                    .run_data(&query_args(&q, &o, all_rows, &ctx.target), EXPORT_TIME),
            )
            .await?;
            let total = r
                .result
                .get("totalSize")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let got = r
                .result
                .get("records")
                .and_then(Value::as_array)
                .map_or(0, |a| a.len() as u64);
            if got < total {
                return Err(invalid(format!(
                    "The Bulk API doesn't take this object, and a plain query read only {} of its {} records.",
                    group(got),
                    group(total)
                )));
            }
            total
        }
        Err(e) => return Err(e),
    };
    if records == 0 || !out.exists() {
        return Ok(Exported {
            records: 0,
            bytes: 0,
            rest,
        });
    }
    let dest = ctx.root.join("data").join(format!("{name}.csv"));
    let bytes = move_into(out, dest).await?;
    Ok(Exported {
        records,
        bytes,
        rest,
    })
}

/// Exports every described object, three at a time.
async fn export_all(run: &Arc<Run>, ctx: &Arc<Ctx>, fields: &HashMap<String, Vec<String>>) {
    let order: Vec<(String, Option<u64>, Option<String>)> = run
        .snapshot()
        .objects
        .iter()
        .filter(|o| o.state == "waiting")
        .map(|o| (o.name.clone(), o.expected, o.since.clone()))
        .collect();
    let gate = Arc::new(Semaphore::new(EXPORTS));
    let mut tasks = Vec::new();
    for (name, expected, since) in order {
        let Some(list) = fields.get(&name).cloned() else {
            continue;
        };
        let Ok(permit) = gate.clone().acquire_owned().await else {
            break;
        };
        if run.stopped() {
            break;
        }
        let (run, ctx) = (run.clone(), ctx.clone());
        tasks.push(tauri::async_runtime::spawn(async move {
            let _permit = permit;
            run.object(&name, |o| o.state = "exporting");
            let started = Instant::now();
            let mut stop = run.stop.subscribe();
            let r = export_object(&ctx, &mut stop, &name, &list, expected, since.as_deref()).await;
            let ms = started.elapsed().as_millis() as u64;
            match r {
                Ok(e) => run.object(&name, |o| {
                    o.state = if e.records == 0 { "empty" } else { "done" };
                    o.records = e.records;
                    o.bytes = e.bytes;
                    o.rest = e.rest;
                    o.ms = ms;
                }),
                Err(SfError::Cancelled) => run.object(&name, |o| o.state = "skipped"),
                Err(e) => {
                    let m = clean_error(&e.to_string());
                    let sign_in = needs_sign_in(&format!("{m} {e:?}"));
                    if sign_in || m.starts_with(DISK) {
                        run.object(&name, |o| o.state = "skipped");
                        run.halt(e.to_string(), sign_in);
                        return;
                    }
                    run.object(&name, |o| {
                        o.state = "failed";
                        o.message = Some(m);
                        o.ms = ms;
                    });
                }
            }
        }));
    }
    for t in tasks {
        let _ = t.await;
    }
}

/// Reads an exported object's file list from its CSV.
fn listed_files(root: &Path, object: &'static str) -> R<Vec<FileItem>> {
    let path = root.join("data").join(format!("{object}.csv"));
    if !path.exists() {
        return Ok(Vec::new());
    }
    let mut reader = csv::ReaderBuilder::new()
        .has_headers(true)
        .flexible(true)
        .from_path(&path)
        .map_err(|e| invalid(format!("Couldn't read {object}.csv: {e}")))?;
    let header: Vec<String> = reader
        .headers()
        .map_err(|e| invalid(format!("Couldn't read {object}.csv: {e}")))?
        .iter()
        .map(|h| h.trim_start_matches('\u{feff}').to_owned())
        .collect();
    let rows = reader
        .records()
        .filter_map(Result::ok)
        .map(|r| r.iter().map(str::to_owned).collect::<Vec<_>>());
    Ok(file_items(object, &header, rows))
}

/// How one file went: where it is in the backup, or why it isn't there.
type FileResult = Result<String, String>;

/// Downloads one file into files/<Object>/.
async fn download(ctx: &Ctx, stop: &mut watch::Receiver<bool>, item: &FileItem) -> R<FileResult> {
    let field = FILE_OBJECTS
        .iter()
        .find(|(o, _)| *o == item.object)
        .map(|(_, f)| *f)
        .unwrap_or("Body");
    let name = file_name(&item.id, &item.name);
    let rel = format!("files/{}/{name}", item.object);
    let dest = ctx.root.join("files").join(item.object).join(&name);
    if item.size == 0 {
        std::fs::File::create(&dest).map_err(disk)?;
        return Ok(Ok(rel));
    }
    let tmp = TempDir::new("file")?;
    let out = tmp.0.join("file");
    let path = format!("{}/sobjects/{}/{}/{field}", ctx.api, item.object, item.id);
    let a = args(&[
        "api",
        "request",
        "rest",
        &path,
        "--method",
        "GET",
        "--stream-to-file",
        &out.to_string_lossy(),
        "--target-org",
        &ctx.target,
        "--json",
    ]);
    let mut problem = String::new();
    // A second try, for a connection that dropped.
    for _ in 0..2 {
        let _ = std::fs::remove_file(&out);
        let r = until_stopped(stop, ctx.sf.run_raw(&a, download_time(item.size))).await;
        let raw = match r {
            Err(SfError::Cancelled) => return Err(SfError::Cancelled),
            Err(e) => {
                problem = e.to_string();
                continue;
            }
            Ok(raw) => raw,
        };
        let got = std::fs::metadata(&out).map(|m| m.len()).unwrap_or(0);
        let mut start = Vec::new();
        if let Ok(f) = std::fs::File::open(&out) {
            use std::io::Read;
            let _ = f.take(4096).read_to_end(&mut start);
        }
        if let Some(m) = salesforce_error(&start) {
            if needs_sign_in(&m) {
                return Err(SfError::Command {
                    message: m,
                    name: None,
                });
            }
            problem = m;
            continue;
        }
        // sf ends only once the file is written, so a run that ended well saved
        // the whole file, even when Salesforce's size for it is off.
        let whole = got > 0 && (raw.ok || got == item.size);
        if !whole {
            problem = if got > 0 {
                cut_short(got, item.size)
            } else if raw.ok {
                "sf saved nothing.".into()
            } else {
                raw.error().to_string()
            };
            continue;
        }
        move_into(out, dest).await?;
        return Ok(Ok(rel));
    }
    Ok(Err(problem))
}

/// Downloads the files the exported Attachment, ContentVersion and Document
/// records list, four at a time, then writes files/files.csv.
async fn back_up_files(run: &Arc<Run>, ctx: &Arc<Ctx>) -> R<()> {
    let root = ctx.root.clone();
    let items = tauri::async_runtime::spawn_blocking(move || -> R<Vec<FileItem>> {
        let mut all = Vec::new();
        for (object, _) in FILE_OBJECTS {
            all.extend(listed_files(&root, object)?);
        }
        Ok(all)
    })
    .await
    .map_err(join_err)??;
    std::fs::create_dir_all(ctx.root.join("files")).map_err(disk)?;
    for (object, _) in FILE_OBJECTS {
        if items.iter().any(|i| i.object == *object) {
            std::fs::create_dir_all(ctx.root.join("files").join(object)).map_err(disk)?;
        }
    }
    run.update(|s| {
        s.files.total = items.len() as u64;
        s.files.total_bytes = items.iter().map(|i| i.size).sum();
    });
    let results: Arc<Mutex<Vec<Option<FileResult>>>> =
        Arc::new(Mutex::new(vec![None; items.len()]));
    let gate = Arc::new(Semaphore::new(DOWNLOADS));
    let mut tasks = Vec::new();
    for (i, item) in items.iter().cloned().enumerate() {
        let Ok(permit) = gate.clone().acquire_owned().await else {
            break;
        };
        if run.stopped() {
            break;
        }
        let (run, ctx, results) = (run.clone(), ctx.clone(), results.clone());
        tasks.push(tauri::async_runtime::spawn(async move {
            let _permit = permit;
            let mut stop = run.stop.subscribe();
            let r = match download(&ctx, &mut stop, &item).await {
                Ok(r) => r,
                Err(SfError::Cancelled) => return,
                Err(e) => {
                    let m = e.to_string();
                    let sign_in = needs_sign_in(&m);
                    if sign_in || m.starts_with(DISK) {
                        run.halt(m, sign_in);
                        return;
                    }
                    Err(m)
                }
            };
            run.update(|s| match &r {
                Ok(_) => {
                    s.files.done += 1;
                    s.files.bytes += item.size;
                }
                Err(m) => {
                    s.files.failed += 1;
                    if s.files.failures.len() < SHOWN_FAILURES {
                        s.files.failures.push(FileFailure {
                            object: item.object,
                            id: item.id.clone(),
                            name: item.name.clone(),
                            message: m.clone(),
                        });
                    }
                }
            });
            if let Ok(mut all) = results.lock() {
                all[i] = Some(r);
            }
        }));
    }
    for t in tasks {
        let _ = t.await;
    }
    let results = results.lock().map(|r| r.clone()).unwrap_or_default();
    let path = ctx.root.join("files").join("files.csv");
    tauri::async_runtime::spawn_blocking(move || write_file_list(&path, &items, &results))
        .await
        .map_err(join_err)?
}

/// files/files.csv: every file with the record it belongs to and where it is in
/// the backup, or why it isn't.
fn write_file_list(path: &Path, items: &[FileItem], results: &[Option<FileResult>]) -> R<()> {
    let mut w = csv::Writer::from_path(path)
        .map_err(|e| invalid(format!("Couldn't write files.csv: {e}")))?;
    let fail = |e: csv::Error| invalid(format!("Couldn't write files.csv: {e}"));
    w.write_record([
        "Object",
        "Id",
        "Name",
        "Size",
        "LinkedTo",
        "ContentDocumentId",
        "File",
        "Problem",
    ])
    .map_err(fail)?;
    for (i, item) in items.iter().enumerate() {
        let (file, problem) = match results.get(i).cloned().flatten() {
            Some(Ok(f)) => (f, String::new()),
            Some(Err(m)) => (String::new(), m),
            None => (
                String::new(),
                "Not downloaded: the backup stopped first.".into(),
            ),
        };
        w.write_record([
            item.object,
            &item.id,
            &item.name,
            &item.size.to_string(),
            &item.linked,
            &item.document,
            &file,
            &problem,
        ])
        .map_err(fail)?;
    }
    w.flush()?;
    Ok(())
}

/// What backup.json says besides the status.
struct Manifest {
    app: String,
    api: String,
    org_id: Option<String>,
}

/// Whether part of the backup failed: an object, a file or the metadata.
fn has_problems(s: &Status) -> bool {
    s.objects.iter().any(|o| o.state == "failed")
        || (s.files_wanted && s.files.failed > 0)
        || (s.metadata_wanted && s.metadata.state == "failed")
}

/// backup.json: when, from which org, and every object and file count, so the
/// backup explains itself later.
pub fn manifest_json(s: &Status, app: &str, api: &str, org_id: Option<&str>) -> Value {
    let objects: Vec<Value> = s
        .objects
        .iter()
        .map(|o| {
            let file = (o.state == "done").then(|| format!("data/{}.csv", o.name));
            json!({
                "name": o.name,
                "state": o.state,
                "records": o.records,
                "bytes": o.bytes,
                "file": file,
                "changedSince": o.since,
                "readWithoutBulkApi": o.rest,
                "problem": o.message,
            })
        })
        .collect();
    let uncounted: Vec<Value> = s
        .uncounted
        .iter()
        .map(|u| json!({ "name": u.name, "problem": u.message }))
        .collect();
    let bytes = s.objects.iter().map(|o| o.bytes).sum::<u64>() + s.files.bytes;
    json!({
        "createdBy": format!("sfDesk {app}"),
        "org": { "username": s.username, "name": s.org_name, "orgId": org_id },
        "apiVersion": api,
        "started": s.started,
        "finished": s.finished,
        "state": s.state,
        "kind": s.kind,
        "trigger": s.trigger,
        "problem": s.error,
        // "done" says the backup ran to its end; this says nothing in it failed.
        "complete": s.state == "done" && !has_problems(s),
        "records": s.objects.iter().map(|o| o.records).sum::<u64>(),
        "bytes": bytes,
        "objects": objects,
        "notCounted": uncounted,
        "metadata": if s.metadata_wanted {
            crate::backup_meta::meta_json(&s.metadata)
        } else {
            Value::Null
        },
        "olderBackupsDeleted": s.removed,
        "files": if s.files_wanted {
            json!({
                "list": "files/files.csv",
                "total": s.files.total,
                "saved": s.files.done,
                "failed": s.files.failed,
                "bytes": s.files.bytes,
            })
        } else {
            Value::Null
        },
    })
}

/// Writes backup.json, saying the backup is in `state`.
fn write_manifest(run: &Run, info: &Manifest, state: &'static str) {
    let mut s = run.snapshot();
    s.state = state;
    let v = manifest_json(&s, &info.app, &info.api, info.org_id.as_deref());
    if let Ok(text) = serde_json::to_string_pretty(&v) {
        let _ = std::fs::write(run.folder.join("backup.json"), text);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn strings(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn lists_objects_that_hold_records() {
        let body = json!({ "sobjects": [
            { "name": "Contact", "label": "Contact", "queryable": true, "retrieveable": true, "custom": false },
            { "name": "account", "label": "Account", "queryable": true, "retrieveable": true },
            { "name": "Invoice__c", "label": "Invoice", "queryable": true, "retrieveable": true, "custom": true },
            { "name": "Setting__mdt", "queryable": true, "retrieveable": true, "custom": true },
            { "name": "Order__e", "queryable": false, "retrieveable": false },
            { "name": "Remote__x", "queryable": true, "retrieveable": true },
            { "name": "Reading__b", "queryable": true, "retrieveable": true },
            { "name": "AccountChangeEvent", "queryable": true, "retrieveable": true },
            { "name": "FieldDefinition", "queryable": true, "retrieveable": false },
            { "name": "OldThing", "queryable": true, "retrieveable": true, "deprecatedAndHidden": true },
            { "name": "Bad Name", "queryable": true, "retrieveable": true },
        ]});
        let names: Vec<String> = backup_candidates(&body)
            .iter()
            .map(|o| o["name"].as_str().unwrap().to_owned())
            .collect();
        assert_eq!(names, strings(&["account", "Contact", "Invoice__c"]));
        assert_eq!(backup_candidates(&body)[2]["custom"], json!(true));
        assert_eq!(backup_candidates(&json!({})), Vec::<Value>::new());
    }

    #[test]
    fn counts_archived_activities_too() {
        assert_eq!(
            count_soql("Account"),
            ("SELECT COUNT() FROM Account".into(), false)
        );
        assert_eq!(
            count_soql("Task"),
            (
                "SELECT COUNT() FROM Task WHERE IsDeleted = false".into(),
                true
            )
        );
    }

    #[test]
    fn exports_every_plain_field() {
        let describe = json!({ "fields": [
            { "name": "Id", "type": "id" },
            { "name": "Name", "type": "string" },
            { "name": "BillingAddress", "type": "address" },
            { "name": "BillingCity", "type": "string" },
            { "name": "Spot__c", "type": "location" },
            { "name": "Body", "type": "base64" },
            { "name": "Old__c", "type": "string", "deprecatedAndHidden": true },
            { "name": "Meta", "type": "complexvalue" },
            { "name": "OldValue", "type": "anyType" },
        ]});
        assert_eq!(
            backup_fields(&describe),
            strings(&["Id", "Name", "BillingCity", "OldValue"])
        );
        assert!(backup_fields(&json!({})).is_empty());
        assert_eq!(
            backup_soql("Account", &strings(&["Id", "Name"]), None),
            ("SELECT Id, Name FROM Account".into(), false)
        );
        assert_eq!(
            backup_soql("Task", &strings(&["Id", "IsDeleted"]), None),
            (
                "SELECT Id, IsDeleted FROM Task WHERE IsDeleted = false".into(),
                true
            )
        );
        assert!(!backup_soql("Task", &strings(&["Id"]), None).1);
        // Changes since the last backup, deleted records included.
        let since = Some("2026-12-12T01:50:00Z");
        assert_eq!(
            backup_soql("Task", &strings(&["Id", "IsDeleted", "SystemModstamp"]), since),
            (
                "SELECT Id, IsDeleted, SystemModstamp FROM Task WHERE SystemModstamp >= 2026-12-12T01:50:00Z".into(),
                true
            )
        );
        // Without a change date it can't tell what changed, so it copies everything.
        assert_eq!(
            backup_soql("Account", &strings(&["Id"]), since),
            ("SELECT Id FROM Account".into(), false)
        );
        assert_eq!(
            backup_soql(
                "Thing",
                &strings(&["Id", "CreatedDate", "LastModifiedDate"]),
                since
            ),
            (
                "SELECT Id, CreatedDate, LastModifiedDate FROM Thing".into(),
                false
            )
        );
        // Field history is never changed once written: new rows are enough.
        assert_eq!(
            backup_soql("AccountHistory", &strings(&["Id", "CreatedDate"]), since).0,
            "SELECT Id, CreatedDate FROM AccountHistory WHERE CreatedDate >= 2026-12-12T01:50:00Z"
        );
        assert_eq!(
            changes_count_soql("Account", "SystemModstamp", "2026-12-12T01:50:00Z"),
            "SELECT COUNT() FROM Account WHERE SystemModstamp >= 2026-12-12T01:50:00Z"
        );
    }

    #[test]
    fn finds_what_earlier_backups_copied() {
        let older = json!({
            "createdBy": "sfDesk 1.0.0",
            "org": { "username": "admin@acme.com" },
            "started": "2026-12-10T02:00:00Z",
            "objects": [
                { "name": "Account", "state": "done" },
                { "name": "Case", "state": "failed" },
                { "name": "Vote", "state": "empty" },
            ],
        });
        let newer = json!({
            "createdBy": "sfDesk 1.0.0",
            "org": { "username": "admin@acme.com" },
            "started": "2026-12-12T02:00:00Z",
            "objects": [
                { "name": "Account", "state": "unchanged" },
                { "name": "Contact", "state": "skipped" },
            ],
        });
        let other = json!({
            "createdBy": "sfDesk 1.0.0",
            "org": { "username": "someone@else.com" },
            "started": "2026-12-12T03:00:00Z",
            "objects": [{ "name": "Case", "state": "done" }],
        });
        // A full backup that was stopped, and one of a refreshed sandbox (same
        // username, another org): a restore wouldn't read them, so changes can't
        // build on them.
        let stopped = json!({
            "createdBy": "sfDesk 1.0.0",
            "org": { "username": "admin@acme.com", "orgId": "00D000000000001AAA" },
            "kind": "full",
            "state": "stopped",
            "started": "2026-12-12T05:00:00Z",
            "objects": [{ "name": "Account", "state": "done" }],
        });
        let refreshed = json!({
            "createdBy": "sfDesk 1.0.0",
            "org": { "username": "admin@acme.com", "orgId": "00D000000000002AAA" },
            "kind": "full",
            "state": "done",
            "started": "2026-12-12T06:00:00Z",
            "objects": [{ "name": "Account", "state": "done" }],
        });
        let mut out = HashMap::new();
        for j in [&newer, &older, &other, &stopped, &refreshed] {
            copies_in(j, "admin@acme.com", Some("00D000000000001"), &mut out);
        }
        let t = |s: &str| DateTime::parse_from_rfc3339(s).unwrap().with_timezone(&Utc);
        let at = |k: &str| out.get(k).map(|c| c.at);
        // Ten minutes before the newest backup that copied it.
        assert_eq!(at("account"), Some(t("2026-12-12T01:50:00Z")));
        assert_eq!(at("vote"), Some(t("2026-12-10T01:50:00Z")));
        assert_eq!(out["vote"].name, "Vote");
        assert!(!out.contains_key("case"));
        assert!(!out.contains_key("contact"));
        // Without an org ID to go by, the refreshed one counts.
        let mut any = HashMap::new();
        copies_in(&refreshed, "admin@acme.com", None, &mut any);
        assert!(any.contains_key("account"));
        assert_eq!(
            soql_time(&t("2026-12-12T01:50:00Z")),
            "2026-12-12T01:50:00Z"
        );

        let past = |kind: &str, state: &str, started: &str| crate::backup_plan::Past {
            path: "/b/x".into(),
            folder_name: "x".into(),
            username: "admin@acme.com".into(),
            org_name: "acme".into(),
            started: started.into(),
            finished: None,
            state: state.into(),
            kind: kind.into(),
            trigger: "manual".into(),
            records: 0,
            bytes: 0,
            objects: 0,
            failed: 0,
            files: None,
            metadata: None,
            zip_bytes: None,
            org_id: Some("00D000000000001AAA".into()),
        };
        let now = t("2026-12-13T02:00:00Z");
        assert!(!recent_full(
            &[past("full", "done", "2026-12-08T02:00:00Z")],
            "admin@acme.com",
            Some("00D000000000009"),
            now
        ));
        assert!(recent_full(
            &[past("full", "done", "2026-12-08T02:00:00Z")],
            "admin@acme.com",
            Some("00D000000000001"),
            now
        ));
        assert!(!recent_full(
            &[past("full", "done", "2026-12-05T02:00:00Z")],
            "admin@acme.com",
            Some("00D000000000001"),
            now
        ));
        assert!(!recent_full(
            &[past("full", "stopped", "2026-12-12T02:00:00Z")],
            "admin@acme.com",
            Some("00D000000000001"),
            now
        ));
        assert!(!recent_full(
            &[past("changes", "done", "2026-12-12T02:00:00Z")],
            "admin@acme.com",
            Some("00D000000000001"),
            now
        ));
        assert!(!recent_full(
            &[past("full", "done", "2026-12-12T02:00:00Z")],
            "other@acme.com",
            Some("00D000000000001"),
            now
        ));
    }

    #[test]
    fn builds_composite_batches() {
        assert_eq!(version("services/data/v68.0"), "v68.0");
        assert_eq!(
            encode("SELECT COUNT() FROM Task WHERE IsDeleted = false"),
            "SELECT%20COUNT%28%29%20FROM%20Task%20WHERE%20IsDeleted%20%3D%20false"
        );
        let body: Value =
            serde_json::from_str(&batch_body(&strings(&["v68.0/sobjects/Account/describe"])))
                .unwrap();
        assert_eq!(body["haltOnError"], json!(false));
        assert_eq!(
            body["batchRequests"][0],
            json!({ "method": "GET", "url": "v68.0/sobjects/Account/describe" })
        );

        let answer = json!({ "hasErrors": true, "results": [
            { "statusCode": 200, "result": { "totalSize": 12, "done": true, "records": [] } },
            { "statusCode": 400, "result": [{ "errorCode": "MALFORMED_QUERY", "message": "Implementation restriction: ContentDocumentLink requires a filter by a single Id" }] },
        ]});
        let r = batch_results(&answer, 3);
        assert_eq!(r[0].as_ref().unwrap()["totalSize"], json!(12));
        assert_eq!(
            r[1].as_ref().unwrap_err(),
            "Implementation restriction: ContentDocumentLink requires a filter by a single Id"
        );
        assert_eq!(
            r[2].as_ref().unwrap_err(),
            "Salesforce didn't answer for this object."
        );
    }

    #[test]
    fn lists_files_from_exported_records() {
        let header = strings(&[
            "Id",
            "Title",
            "FileExtension",
            "ContentSize",
            "IsLatest",
            "FileType",
            "FirstPublishLocationId",
            "ContentDocumentId",
        ]);
        let rows = vec![
            strings(&[
                "068000000000001AAA",
                "Q3 report",
                "pdf",
                "1234",
                "true",
                "PDF",
                "001000000000001AAA",
                "069000000000001AAA",
            ]),
            strings(&[
                "068000000000002AAA",
                "Q3 report",
                "pdf",
                "1200",
                "false",
                "PDF",
                "001000000000001AAA",
                "069000000000001AAA",
            ]),
            strings(&[
                "068000000000003AAA",
                "notes.txt",
                "txt",
                "",
                "true",
                "TEXT",
                "",
                "069000000000003AAA",
            ]),
            strings(&[
                "068000000000004AAA",
                "Site",
                "",
                "",
                "true",
                "LINK",
                "",
                "069000000000004AAA",
            ]),
            strings(&["not an id", "x", "pdf", "1", "true", "PDF", "", ""]),
        ];
        let files = file_items("ContentVersion", &header, rows);
        assert_eq!(files.len(), 2);
        assert_eq!(files[0].name, "Q3 report.pdf");
        assert_eq!(files[0].size, 1234);
        assert_eq!(files[0].linked, "001000000000001AAA");
        assert_eq!(files[0].document, "069000000000001AAA");
        assert_eq!(files[1].name, "notes.txt");
        assert_eq!(files[1].size, 0);

        let header = strings(&["Id", "Name", "BodyLength", "ParentId"]);
        let a = file_items(
            "Attachment",
            &header,
            vec![strings(&[
                "00P000000000001AAA",
                "contract.pdf",
                "99",
                "001000000000001AAA",
            ])],
        );
        assert_eq!(
            (a[0].name.as_str(), a[0].size, a[0].linked.as_str()),
            ("contract.pdf", 99, "001000000000001AAA")
        );

        let header = strings(&["Id", "Name", "Type", "BodyLength", "Url", "FolderId"]);
        let d = file_items(
            "Document",
            &header,
            vec![
                strings(&[
                    "015000000000001AAA",
                    "Logo",
                    "png",
                    "500",
                    "",
                    "00l000000000001AAA",
                ]),
                strings(&[
                    "015000000000002AAA",
                    "Help",
                    "",
                    "0",
                    "https://example.com",
                    "00l000000000001AAA",
                ]),
            ],
        );
        assert_eq!(d.len(), 1);
        assert_eq!(d[0].name, "Logo.png");
        assert!(file_items("Attachment", &strings(&["Name"]), vec![strings(&["x"])]).is_empty());
        // A backup of changes lists deleted records; they have no file.
        let header = strings(&["Id", "Name", "BodyLength", "ParentId", "IsDeleted"]);
        let a = file_items(
            "Attachment",
            &header,
            vec![
                strings(&[
                    "00P000000000001AAA",
                    "a.pdf",
                    "10",
                    "001000000000001AAA",
                    "false",
                ]),
                strings(&[
                    "00P000000000002AAA",
                    "b.pdf",
                    "10",
                    "001000000000001AAA",
                    "true",
                ]),
            ],
        );
        assert_eq!(a.len(), 1);
        assert_eq!(a[0].id, "00P000000000001AAA");
    }

    #[test]
    fn names_files_safely() {
        assert_eq!(
            file_name("00P000000000001", "contract.pdf"),
            "00P000000000001 contract.pdf"
        );
        assert_eq!(
            file_name("00P000000000001", "a/b\\c:d*e?f\"g<h>i|j.txt"),
            "00P000000000001 a_b_c_d_e_f_g_h_i_j.txt"
        );
        assert_eq!(file_name("00P000000000001", "  ..  "), "00P000000000001");
        assert_eq!(
            file_name("00P000000000001", "line\nbreak.txt"),
            "00P000000000001 line_break.txt"
        );
        let long = format!("{}.pdf", "x".repeat(200));
        let named = file_name("00P000000000001", &long);
        assert!(named.ends_with("x.pdf"));
        assert_eq!(named.chars().count(), "00P000000000001 ".len() + 80);
        // Letters outside ASCII are kept, and never cut in half.
        let named = file_name("00P000000000001", &"é".repeat(100));
        assert_eq!(named.chars().count(), "00P000000000001 ".len() + 80);
    }

    #[test]
    fn explains_bad_downloads() {
        let error =
            br#"[{"errorCode":"NOT_FOUND","message":"The requested resource does not exist"}]"#;
        assert_eq!(
            salesforce_error(error).as_deref(),
            Some("The requested resource does not exist")
        );
        assert_eq!(salesforce_error(b"%PDF-1.7"), None);
        // A JSON file of the person's own isn't an error.
        assert_eq!(salesforce_error(br#"[{"message":"hello"}]"#), None);
        assert_eq!(salesforce_error(br#"{"a":1}"#), None);
        assert_eq!(
            cut_short(1000, 1_234_567),
            "The download stopped after 1,000 of 1,234,567 bytes."
        );
        assert_eq!(group(0), "0");
        assert_eq!(group(999), "999");
        assert_eq!(group(1000), "1,000");
    }

    #[test]
    fn spots_sign_in_and_bulk_problems() {
        assert!(needs_sign_in(
            "Error authenticating with the refresh token due to: expired access/refresh token"
        ));
        assert!(needs_sign_in(
            "INVALID_SESSION_ID: Session expired or invalid"
        ));
        assert!(!needs_sign_in(
            "Entity 'AccountFeed' is not supported by the Bulk API"
        ));
        assert!(not_bulk(
            "INVALIDENTITY: Entity 'AccountFeed' is not supported by the Bulk API."
        ));
        assert!(!not_bulk("MALFORMED_QUERY: unexpected token"));
    }

    #[test]
    fn plans_the_objects() {
        let picks = vec![
            Pick {
                name: "Contact".into(),
                count: Some(10),
            },
            Pick {
                name: "Account".into(),
                count: Some(500),
            },
            Pick {
                name: "contact".into(),
                count: Some(10),
            },
        ];
        let plan = plan_objects(&picks, false).unwrap();
        let names: Vec<&str> = plan.iter().map(|o| o.name.as_str()).collect();
        assert_eq!(names, ["Account", "Contact"]);
        let plan = plan_objects(&picks, true).unwrap();
        let names: Vec<&str> = plan.iter().map(|o| o.name.as_str()).collect();
        // Uncounted objects go first, then the biggest.
        assert_eq!(
            names,
            [
                "Attachment",
                "ContentVersion",
                "Document",
                "Account",
                "Contact"
            ]
        );
        // No objects is fine here: a backup may copy only metadata (start_job
        // refuses an empty one otherwise).
        assert!(plan_objects(&[], false).unwrap().is_empty());
        assert_eq!(plan_objects(&[], true).unwrap().len(), 3);
        assert!(plan_objects(
            &[Pick {
                name: "Bad Name".into(),
                count: None
            }],
            false
        )
        .is_err());
    }

    #[test]
    fn names_the_folder() {
        let at = Local.with_ymd_and_hms(2026, 12, 13, 2, 14, 0).unwrap();
        assert_eq!(
            folder_name("acme-prod", at),
            "acme-prod backup 2026-12-13 02.14"
        );
        assert_eq!(
            folder_name("admin@acme.com", at),
            "admin@acme.com backup 2026-12-13 02.14"
        );
        assert_eq!(folder_name("a/b:c", at), "a-b-c backup 2026-12-13 02.14");
        assert_eq!(folder_name("...", at), "org backup 2026-12-13 02.14");
    }

    #[test]
    fn makes_a_new_folder_each_time() {
        let dir = private_dir("backup-test").unwrap();
        let a = new_folder(&dir, "x backup").unwrap();
        let b = new_folder(&dir, "x backup").unwrap();
        assert!(a.ends_with("x backup"));
        assert!(b.ends_with("x backup (2)"));
        // A zipped backup of the same minute takes its name too.
        std::fs::write(dir.join("y backup.zip"), "zip").unwrap();
        assert!(new_folder(&dir, "y backup")
            .unwrap()
            .ends_with("y backup (2)"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn writes_the_file_list_and_summary() {
        let dir = private_dir("backup-test").unwrap();
        let items = vec![
            FileItem {
                object: "Attachment",
                id: "00P000000000001AAA".into(),
                name: "a.pdf".into(),
                size: 3,
                linked: "001000000000001AAA".into(),
                document: String::new(),
            },
            FileItem {
                object: "Attachment",
                id: "00P000000000002AAA".into(),
                name: "b, \"quoted\".pdf".into(),
                size: 4,
                linked: String::new(),
                document: String::new(),
            },
            FileItem {
                object: "Document",
                id: "015000000000001AAA".into(),
                name: "c.png".into(),
                size: 5,
                linked: String::new(),
                document: String::new(),
            },
        ];
        let results = vec![
            Some(Ok("files/Attachment/00P000000000001AAA a.pdf".to_string())),
            Some(Err("Gone".to_string())),
            None,
        ];
        let path = dir.join("files.csv");
        write_file_list(&path, &items, &results).unwrap();
        let mut r = csv::Reader::from_path(&path).unwrap();
        let rows: Vec<Vec<String>> = r
            .records()
            .map(|x| x.unwrap().iter().map(str::to_owned).collect())
            .collect();
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0][6], "files/Attachment/00P000000000001AAA a.pdf");
        assert_eq!(rows[1][2], "b, \"quoted\".pdf");
        assert_eq!(rows[1][7], "Gone");
        assert_eq!(rows[2][7], "Not downloaded: the backup stopped first.");
        let _ = std::fs::remove_dir_all(&dir);

        let mut objects = plan_objects(
            &[
                Pick {
                    name: "Account".into(),
                    count: Some(2),
                },
                Pick {
                    name: "Vote".into(),
                    count: None,
                },
            ],
            false,
        )
        .unwrap();
        // Vote has no count, so it comes first.
        assert_eq!(objects[0].name, "Vote");
        objects[1].state = "done";
        objects[1].records = 2;
        objects[0].state = "failed";
        objects[0].message = Some("Needs a filter".into());
        objects[1].bytes = 300;
        objects[1].since = Some("2026-12-12T01:50:00Z".into());
        let mut s = Status {
            id: 1,
            username: "admin@acme.com".into(),
            org_name: "acme".into(),
            parent: "/".into(),
            folder: "/x".into(),
            folder_name: "x".into(),
            started: "2026-12-13T00:00:00Z".into(),
            finished: Some("2026-12-13T00:05:00Z".into()),
            state: "done",
            kind: "changes",
            trigger: "schedule",
            phase: "summary",
            listed: 0,
            counted: 0,
            described: 2,
            error: None,
            sign_in: false,
            files_wanted: false,
            metadata_wanted: false,
            zip_wanted: false,
            objects,
            uncounted: vec![Uncounted {
                name: "Thing__x".into(),
                message: "Not supported".into(),
            }],
            files: FilesStatus::default(),
            metadata: MetaStatus::default(),
            zip: ZipStatus::default(),
            removed: 2,
        };
        let m = manifest_json(&s, "1.0.0", "v68.0", Some("00D000000000001AAA"));
        assert_eq!(m["records"], json!(2));
        assert_eq!(m["bytes"], json!(300));
        assert_eq!(m["kind"], json!("changes"));
        assert_eq!(m["trigger"], json!("schedule"));
        assert_eq!(
            m["objects"][1]["changedSince"],
            json!("2026-12-12T01:50:00Z")
        );
        assert_eq!(m["notCounted"][0]["name"], json!("Thing__x"));
        assert_eq!(m["olderBackupsDeleted"], json!(2));
        assert_eq!(m["metadata"], Value::Null);
        // The history reads it back.
        let past = crate::backup_plan::read_past(Path::new("/b/x"), &m).unwrap();
        assert_eq!(
            (past.records, past.bytes, past.objects, past.failed),
            (2, 300, 1, 1)
        );
        assert_eq!(past.kind, "changes");
        s.metadata_wanted = true;
        s.metadata.state = "done";
        s.metadata.components = 1200;
        let m = manifest_json(&s, "1.0.0", "v68.0", None);
        assert_eq!(m["metadata"]["components"], json!(1200));
        assert_eq!(m["metadata"]["folder"], json!("metadata"));
        assert_eq!(m["createdBy"], json!("sfDesk 1.0.0"));
        assert_eq!(m["objects"][1]["file"], json!("data/Account.csv"));
        assert_eq!(m["objects"][0]["file"], Value::Null);
        assert_eq!(m["objects"][0]["problem"], json!("Needs a filter"));
        assert_eq!(m["files"], Value::Null);
        // One object failed, so the backup is done but not complete.
        assert_eq!(m["state"], json!("done"));
        assert_eq!(m["complete"], json!(false));
        s.objects[0].state = "empty";
        assert_eq!(
            manifest_json(&s, "1.0.0", "v68.0", None)["complete"],
            json!(true)
        );
        s.files_wanted = true;
        s.files.failed = 1;
        assert_eq!(
            manifest_json(&s, "1.0.0", "v68.0", None)["complete"],
            json!(false)
        );
    }

    #[test]
    fn builds_the_commands() {
        assert_eq!(
            export_args("q.soql", "out.csv", true, "me@x.com"),
            strings(&[
                "data",
                "export",
                "bulk",
                "--query-file",
                "q.soql",
                "--output-file",
                "out.csv",
                "--result-format",
                "csv",
                "--wait",
                "720",
                "--all-rows",
                "--target-org",
                "me@x.com",
                "--json"
            ])
        );
        assert_eq!(
            query_args("q.soql", "out.csv", false, "me@x.com"),
            strings(&[
                "data",
                "query",
                "--file",
                "q.soql",
                "--result-format",
                "csv",
                "--output-file",
                "out.csv",
                "--target-org",
                "me@x.com",
                "--json"
            ])
        );
    }
}
