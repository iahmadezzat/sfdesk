//! Restore: puts records from a backup back into an org.
//!
//! Two jobs in the background, each followed by the page with `restore_status`:
//!
//! 1. `restore_compare` (only reads): for each object picked, the records as they
//!    were at the backup (its full backup, with the backups of changes after it
//!    laid over, up to the one picked) against the org's records now, read with
//!    queryAll. Each backup record is gone for good, in the Recycle Bin, changed
//!    since (field by field), or the same.
//! 2. `restore_apply`, with the person's choices: records in the Recycle Bin are
//!    undeleted, so they keep their Id and what was deleted with them comes back
//!    too; records gone for good are inserted again, parents first, with lookups
//!    pointed at the new Ids; changed records get the backup's values back in the
//!    fields picked. Attachments, documents and Salesforce Files come back with
//!    their file from the backup. Every record's result goes into a log folder
//!    next to the backup.
//!
//! Production orgs, and orgs that can't be checked, ask before anything is
//! written (see `guard`).

use crate::backup::{
    batch, export_args, group, invalid, is_id, needs_sign_in, new_folder, not_bulk, now,
    query_args, until_stopped, version, TempDir, EXPORT_TIME, MAX_SOQL, REST_MAX,
};
use crate::backup_zip::{read_manifest, BackupFiles};
use crate::commands::{args, get_sf, join_err, org_class, AppState, TempFile, R};
use crate::dataio::{clean_error, rest_body};
use crate::orginfo::data_api;
use crate::sf::{self, Sf, SfError};
use base64::Engine;
use chrono::Local;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::State;
use tokio::sync::{watch, Semaphore};

/// Objects compared at a time (each is a Bulk API export).
const COMPARING: usize = 2;
/// Records in one insert or update request, and requests at a time.
const COLLECTION: usize = 200;
const SENDING: usize = 3;
/// Most bytes of record JSON in one request.
const MAX_BODY: usize = 6 << 20;
/// Ids undeleted by one anonymous Apex run, and checked by one query.
const UNDELETE_CHUNK: usize = 200;
/// Files bigger than this go back in Salesforce, not here.
const MAX_FILE: u64 = 35 << 20;
/// Problems listed per object on the page; the log has all of them.
const SHOWN_PROBLEMS: usize = 30;
/// How long one request may take.
const REQUEST_TIME: Duration = Duration::from_secs(5 * 60);

/// Fields never sent back: Salesforce sets them. The audit fields (CreatedDate,
/// CreatedById, LastModifiedDate, LastModifiedById) aren't here: they're
/// createable on insert when the org turned on "Set Audit Fields upon Record
/// Creation" and the user has that permission, and then records put back keep them.
const SYSTEM_FIELDS: &[&str] = &[
    "Id",
    "IsDeleted",
    "SystemModstamp",
    "LastViewedDate",
    "LastReferencedDate",
    "LastActivityDate",
    "MasterRecordId",
];

/// Objects whose records are files, and the field the file goes in.
const FILE_FIELD: &[(&str, &str)] = &[
    ("Attachment", "Body"),
    ("ContentVersion", "VersionData"),
    ("Document", "Body"),
];

/// A run that writes records into an org: a restore, or a copy between orgs.
pub(crate) trait Writer: Send + Sync + 'static {
    fn sf(&self) -> &Sf;
    /// `services/data/v68.0` in the org written to.
    fn api(&self) -> &str;
    fn org(&self) -> String;
    fn stop(&self) -> &watch::Sender<bool>;
    /// Stops the run on an error every request would hit.
    fn halt(&self, message: String, sign_in: bool);

    fn stopped(&self) -> bool {
        *self.stop().borrow()
    }
}

fn file_field(object: &str) -> Option<&'static str> {
    FILE_FIELD
        .iter()
        .find(|(o, _)| *o == object)
        .map(|(_, f)| *f)
}

// ---------------------------------------------------------------------------
// The backup's side: which backups make up the records at one backup
// ---------------------------------------------------------------------------

/// One backup that a restore reads from.
#[derive(Debug, Clone)]
pub struct Member {
    pub path: PathBuf,
    pub name: String,
    pub kind: String,
    pub started: String,
    pub manifest: Value,
}

impl Member {
    /// The object's state in this backup: done, empty, unchanged, failed...
    fn state(&self, object: &str) -> Option<&str> {
        self.manifest
            .get("objects")
            .and_then(Value::as_array)?
            .iter()
            .find(|o| o.get("name").and_then(Value::as_str) == Some(object))
            .and_then(|o| o.get("state").and_then(Value::as_str))
    }

    /// Whether this backup copied the object whole: a full copy, or one inside a
    /// backup of changes for an object with no change date.
    fn whole_copy(&self, object: &str) -> bool {
        let Some(o) = self
            .manifest
            .get("objects")
            .and_then(Value::as_array)
            .and_then(|l| {
                l.iter()
                    .find(|o| o.get("name").and_then(Value::as_str) == Some(object))
            })
        else {
            return false;
        };
        let state = o.get("state").and_then(Value::as_str);
        let since = o.get("changedSince").and_then(Value::as_str);
        matches!(state, Some("done" | "empty")) && since.is_none_or(str::is_empty)
    }

    fn records(&self, object: &str) -> u64 {
        self.manifest
            .get("objects")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .find(|o| o.get("name").and_then(Value::as_str) == Some(object))
            .and_then(|o| o.get("records").and_then(Value::as_u64))
            .unwrap_or(0)
    }
}

/// The backups that make up the records at `picked`: the newest full backup that
/// finished before it, then each backup of changes up to it, oldest first. The
/// bool is false when no full backup is there to start from.
pub fn chain(picked: &Path) -> R<(Vec<Member>, bool)> {
    let manifest =
        read_manifest(picked).ok_or_else(|| invalid("That backup isn't there any more."))?;
    let past = crate::backup_plan::read_past(picked, &manifest)
        .ok_or_else(|| invalid("sfDesk didn't make that backup, so it can't restore from it."))?;
    let me = Member {
        path: picked.to_path_buf(),
        name: past.folder_name.clone(),
        kind: past.kind.clone(),
        started: past.started.clone(),
        manifest,
    };
    if past.kind == "full" {
        return Ok((vec![me], true));
    }
    let parent = picked.parent().unwrap_or(Path::new("."));
    let mut history: Vec<_> = crate::backup_plan::read_history(parent)
        .into_iter()
        .filter(|p| {
            p.username == past.username
                && crate::backup_plan::same_org(p.org_id.as_deref(), past.org_id.as_deref())
                && p.started < past.started
                && !matches!(p.state.as_str(), "running" | "stopping")
        })
        .collect();
    history.sort_by(|a, b| a.started.cmp(&b.started));
    let base = history
        .iter()
        .rposition(|p| p.kind == "full" && p.state == "done");
    let mut out = Vec::new();
    if let Some(b) = base {
        for p in &history[b..] {
            if p.kind != "full" || out.is_empty() {
                if let Some(m) = read_manifest(Path::new(&p.path)) {
                    out.push(Member {
                        path: PathBuf::from(&p.path),
                        name: p.folder_name.clone(),
                        kind: p.kind.clone(),
                        started: p.started.clone(),
                        manifest: m,
                    });
                }
            }
        }
    }
    let whole = out.first().is_some_and(|m| m.kind == "full");
    out.push(me);
    Ok((out, whole))
}

/// The objects a restore can take from `members`, with the records the full
/// backup had (None when it had no full copy of the object).
pub fn source_objects(members: &[Member]) -> Vec<(String, Option<u64>)> {
    let mut out: Vec<(String, Option<u64>)> = Vec::new();
    let base = members.first().filter(|m| m.kind == "full");
    for (i, m) in members.iter().enumerate() {
        for o in m
            .manifest
            .get("objects")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let (Some(name), Some(state)) = (
                o.get("name").and_then(Value::as_str),
                o.get("state").and_then(Value::as_str),
            ) else {
                continue;
            };
            let has = state == "done" || (i == 0 && state == "empty");
            if !has || out.iter().any(|(n, _)| n == name) {
                continue;
            }
            let records = base
                .filter(|b| matches!(b.state(name), Some("done" | "empty")))
                .map(|b| b.records(name));
            out.push((name.to_owned(), records));
        }
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

/// A record as one row, by the column names of the newest backup.
type Row = Vec<String>;

/// Reads one backup's CSV of `object` into rows laid out as `header`.
fn read_csv(
    member: &Path,
    object: &str,
    header: &mut Vec<String>,
    mut each: impl FnMut(&[String], Row),
) -> R<bool> {
    let mut files = BackupFiles::open(member).map_err(|e| invalid(e.to_string()))?;
    let rel = format!("data/{object}.csv");
    let found = files
        .read(&rel, |r| {
            let mut csv = csv::ReaderBuilder::new().flexible(true).from_reader(r);
            let own: Vec<String> = csv.headers()?.iter().map(str::to_owned).collect();
            if header.is_empty() {
                header.clone_from(&own);
            }
            for name in &own {
                if !header.contains(name) {
                    header.push(name.clone());
                }
            }
            let at: Vec<usize> = own
                .iter()
                .map(|n| header.iter().position(|h| h == n).unwrap_or(0))
                .collect();
            for rec in csv.records() {
                let rec = rec?;
                let mut row = vec![String::new(); header.len()];
                for (i, v) in rec.iter().enumerate() {
                    if let Some(&j) = at.get(i) {
                        row[j] = v.to_owned();
                    }
                }
                each(header, row);
            }
            Ok(())
        })
        .map_err(|e| invalid(format!("Couldn't read {rel} in the backup: {e}")))?;
    Ok(found.is_some())
}

/// The records of `object` as they were at the last member: the full backup's,
/// with each backup of changes laid over (a newer copy replaces an older one; a
/// record a backup saw deleted goes). Calls `each` with the header and a row.
/// Returns false when there was no full copy to start from, so only records the
/// backups of changes saw are known.
pub fn effective_rows(
    members: &[Member],
    object: &str,
    mut each: impl FnMut(&[String], &[String]),
) -> R<bool> {
    let mut header: Vec<String> = Vec::new();
    // Read the newest first, so the header is the newest backup's.
    let mut layers: Vec<HashMap<String, Option<Row>>> = Vec::new();
    // The newest whole copy is the base: usually the full backup, but a backup of
    // changes copies an object with no change date whole, and that replaces
    // everything before it.
    let base_at = members.iter().rposition(|m| m.whole_copy(object));
    let start = base_at.map_or(0, |b| b + 1);
    for m in members[start..].iter().rev() {
        if m.state(object) != Some("done") {
            continue;
        }
        let mut layer = HashMap::new();
        read_csv(&m.path, object, &mut header, |h, row| {
            let id = col(h, "Id").map(|i| row[i].clone()).unwrap_or_default();
            if id.is_empty() {
                return;
            }
            let deleted = col(h, "IsDeleted").is_some_and(|i| row[i].eq_ignore_ascii_case("true"));
            layer
                .entry(id)
                .or_insert(if deleted { None } else { Some(row) });
        })?;
        layers.push(layer);
    }
    // Newest first: the first layer with the Id has its latest copy.
    let mut over: HashMap<String, Option<Row>> = HashMap::new();
    for layer in layers {
        for (id, row) in layer {
            over.entry(id).or_insert(row);
        }
    }
    let width = |h: &[String], mut row: Row| {
        row.resize(h.len(), String::new());
        row
    };
    let base = base_at.map(|b| &members[b]);
    if let Some(base) = base.filter(|b| b.state(object) == Some("done")) {
        read_csv(&base.path, object, &mut header, |h, row| {
            let id = col(h, "Id").map(|i| row[i].clone()).unwrap_or_default();
            match over.remove(&id) {
                Some(Some(newer)) => each(h, &width(h, newer)),
                Some(None) => {}
                None => each(h, &row),
            }
        })?;
    }
    let mut rest: Vec<(String, Row)> = over
        .into_iter()
        .filter_map(|(id, r)| r.map(|r| (id, r)))
        .collect();
    rest.sort_by(|a, b| a.0.cmp(&b.0));
    for (_, row) in rest {
        let row = width(&header, row);
        each(&header, &row);
    }
    Ok(base.is_some())
}

fn col(header: &[String], name: &str) -> Option<usize> {
    header.iter().position(|h| h.eq_ignore_ascii_case(name))
}

// ---------------------------------------------------------------------------
// The org's side
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Default)]
pub struct FieldMeta {
    pub label: String,
    pub kind: String,
    pub createable: bool,
    pub updateable: bool,
    pub nillable: bool,
    pub calculated: bool,
    pub refs: Vec<String>,
    /// Holds a value no other record has, or one another system knows it by.
    pub unique: bool,
    pub external_id: bool,
    pub auto_number: bool,
}

#[derive(Debug, Clone, Default)]
pub struct Meta {
    pub label: String,
    pub createable: bool,
    pub updateable: bool,
    pub undeletable: bool,
    pub fields: HashMap<String, FieldMeta>,
}

impl Meta {
    /// Whether the user may set Created By and Created Date on insert.
    pub fn keeps_created(&self) -> bool {
        ["CreatedDate", "CreatedById"]
            .iter()
            .all(|n| self.fields.get(*n).is_some_and(|f| f.createable))
    }
}

/// What a describe says about an object and its fields.
pub fn meta(describe: &Value) -> Meta {
    let flag = |v: &Value, k: &str| v.get(k).and_then(Value::as_bool).unwrap_or(false);
    let text = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_owned();
    let fields = describe
        .get("fields")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|f| {
            let name = f.get("name").and_then(Value::as_str)?;
            Some((
                name.to_owned(),
                FieldMeta {
                    label: text(f, "label"),
                    kind: text(f, "type"),
                    createable: flag(f, "createable"),
                    updateable: flag(f, "updateable"),
                    nillable: flag(f, "nillable"),
                    calculated: flag(f, "calculated"),
                    refs: f
                        .get("referenceTo")
                        .and_then(Value::as_array)
                        .into_iter()
                        .flatten()
                        .filter_map(|r| r.as_str().map(str::to_owned))
                        .collect(),
                    unique: flag(f, "unique"),
                    external_id: flag(f, "externalId"),
                    auto_number: flag(f, "autoNumber"),
                },
            ))
        })
        .collect();
    Meta {
        label: text(describe, "label"),
        createable: flag(describe, "createable"),
        updateable: flag(describe, "updateable"),
        undeletable: flag(describe, "undeletable"),
        fields,
    }
}

/// Whether a field can carry a backup's value into the org.
pub(crate) fn usable(f: &FieldMeta, name: &str) -> bool {
    !SYSTEM_FIELDS.iter().any(|s| s.eq_ignore_ascii_case(name))
        && !f.calculated
        && !matches!(
            f.kind.as_str(),
            "address" | "location" | "base64" | "complexvalue" | "id"
        )
}

/// A CSV value as JSON for Salesforce, by the field's type.
pub fn json_value(kind: &str, v: &str) -> Value {
    match kind {
        "boolean" => Value::Bool(v.eq_ignore_ascii_case("true") || v == "1"),
        "int" => v
            .parse::<i64>()
            .map(Value::from)
            .or_else(|_| v.parse::<f64>().map(|n| Value::from(n as i64)))
            .unwrap_or_else(|_| Value::String(v.to_owned())),
        "double" | "currency" | "percent" => v
            .parse::<f64>()
            .ok()
            .and_then(serde_json::Number::from_f64)
            .map(Value::Number)
            .unwrap_or_else(|| Value::String(v.to_owned())),
        _ => Value::String(v.to_owned()),
    }
}

/// Whether two CSV values are the same value of a field of type `kind`.
pub fn same_value(kind: &str, a: &str, b: &str) -> bool {
    if a == b {
        return true;
    }
    match kind {
        "boolean" => a.eq_ignore_ascii_case(b),
        "int" | "double" | "currency" | "percent" => {
            matches!((a.parse::<f64>(), b.parse::<f64>()), (Ok(x), Ok(y)) if (x - y).abs() < 1e-9)
        }
        "datetime" => matches!((stamp(a), stamp(b)), (Some(x), Some(y)) if x == y),
        _ => false,
    }
}

/// A date and time as Salesforce writes it: "2026-12-12T01:50:00.000Z", or with
/// "+0000" from a plain query.
pub fn stamp(s: &str) -> Option<chrono::DateTime<chrono::FixedOffset>> {
    chrono::DateTime::parse_from_rfc3339(s)
        .or_else(|_| chrono::DateTime::parse_from_str(s, "%Y-%m-%dT%H:%M:%S%.f%z"))
        .ok()
}

/// An Id's first 15 characters: lookups may carry either length.
pub(crate) fn key(id: &str) -> &str {
    id.get(..15).unwrap_or(id)
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FieldCount {
    pub name: String,
    pub label: String,
    pub count: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Problem {
    pub id: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ObjectStatus {
    pub name: String,
    pub label: String,
    /// Comparing: waiting, comparing, compared, failed. Applying: queued,
    /// applying, restored, failed, skipped (stopped first) or left (not picked).
    pub state: &'static str,
    pub message: Option<String>,
    /// Records the backup had, and how each is in the org now.
    pub in_backup: u64,
    pub gone: u64,
    pub bin: u64,
    pub changed: u64,
    pub same: u64,
    /// Records in the org now that the backup didn't have.
    pub added: u64,
    /// Fields that differ in the changed records, most first.
    pub fields: Vec<FieldCount>,
    /// Whether the backup had the whole object (a full copy to start from).
    pub whole: bool,
    /// Salesforce wouldn't list deleted records (no queryAll), so Recycle Bin
    /// records count as gone.
    pub bin_unknown: bool,
    pub can_insert: bool,
    pub can_undelete: bool,
    pub can_update: bool,
    /// Records inserted again keep the backup's Created By and Created Date
    /// (the user may set audit fields), instead of the user and now.
    pub keeps_created: bool,
    /// What applying does, and what it did.
    pub put_back: bool,
    pub roll_back: bool,
    pub undeleted: u64,
    pub inserted: u64,
    pub updated: u64,
    pub failed: u64,
    pub problems: Vec<Problem>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FilesStatus {
    pub total: u64,
    pub done: u64,
    pub failed: u64,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub id: u64,
    pub target: String,
    pub target_name: String,
    pub backup: String,
    pub backup_name: String,
    pub backup_started: String,
    /// The backups read, oldest first, and whether a full one starts them.
    pub chain: Vec<String>,
    pub whole: bool,
    /// The org IDs of the backup and the target, when they're known and differ.
    pub other_org: Option<String>,
    /// comparing, compared, applying, done, stopped or failed.
    pub state: &'static str,
    /// compare, undelete, insert, links, update or summary.
    pub phase: &'static str,
    pub started: String,
    pub finished: Option<String>,
    pub error: Option<String>,
    pub sign_in: bool,
    pub objects: Vec<ObjectStatus>,
    pub files: FilesStatus,
    /// Lookups set again once the records they point to were back.
    pub linked: u64,
    /// The log folder, once applying started.
    pub log: Option<String>,
}

/// What the compare found for one object, for applying.
#[derive(Default)]
struct Work {
    meta: Meta,
    /// Gone records, in a CSV with `header`.
    header: Vec<String>,
    gone: Option<PathBuf>,
    gone_ids: Vec<String>,
    /// Recycle Bin records: their Id, and the Id to undelete (a Salesforce
    /// File's document).
    bin: Vec<(String, String)>,
    /// Changed records: Id and the backup's value of each field that differs.
    updates: Vec<(String, Vec<(String, String)>)>,
}

pub struct Run {
    status: Mutex<Status>,
    stop: watch::Sender<bool>,
    by_person: AtomicBool,
    work: Mutex<HashMap<String, Work>>,
    tmp: TempDir,
    sf: Sf,
    api: String,
}

impl Run {
    fn update(&self, f: impl FnOnce(&mut Status)) {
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

    fn target(&self) -> String {
        self.snapshot().target
    }
}

impl Writer for Run {
    fn sf(&self) -> &Sf {
        &self.sf
    }

    fn api(&self) -> &str {
        &self.api
    }

    fn org(&self) -> String {
        self.target()
    }

    fn stop(&self) -> &watch::Sender<bool> {
        &self.stop
    }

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
pub struct RestoreState {
    run: Option<Arc<Run>>,
    started: u64,
    /// A comparison or a restore is starting (between its checks and its run).
    starting: bool,
}

/// Holds the restore slot while a comparison or a restore starts, so two can't
/// pass the checks at once. Frees it when dropped.
struct Starting<'a>(&'a AppState);

impl Drop for Starting<'_> {
    fn drop(&mut self) {
        if let Ok(mut r) = restores(self.0) {
            r.starting = false;
        }
    }
}

fn reserve(state: &AppState) -> R<Starting<'_>> {
    let mut r = restores(state)?;
    if r.starting || r.run.as_ref().is_some_and(|run| busy(&run.snapshot())) {
        return Err(invalid(
            "A restore is already running. Wait for it, or stop it.",
        ));
    }
    r.starting = true;
    Ok(Starting(state))
}

fn restores(state: &AppState) -> R<std::sync::MutexGuard<'_, RestoreState>> {
    state.restore.lock().map_err(join_err)
}

fn busy(s: &Status) -> bool {
    matches!(s.state, "comparing" | "applying")
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

/// What a backup holds for a restore: the backups it reads (a full one and the
/// backups of changes after it) and the objects, with the full backup's count.
#[tauri::command]
pub async fn restore_source(path: String) -> R<Value> {
    let p = PathBuf::from(&path);
    if !p.is_absolute() {
        return Err(invalid("That backup isn't there any more."));
    }
    tauri::async_runtime::spawn_blocking(move || {
        let (members, whole) = chain(&p)?;
        let objects: Vec<Value> = source_objects(&members)
            .into_iter()
            .map(|(name, records)| json!({ "name": name, "records": records }))
            .collect();
        let last = members.last().map(|m| m.manifest.clone()).unwrap_or(Value::Null);
        Ok(json!({
            "chain": members.iter().map(|m| json!({ "name": m.name, "kind": m.kind, "started": m.started })).collect::<Vec<_>>(),
            "whole": whole,
            "objects": objects,
            "orgId": last.pointer("/org/orgId").cloned().unwrap_or(Value::Null),
            "username": last.pointer("/org/username").cloned().unwrap_or(Value::Null),
        }))
    })
    .await
    .map_err(join_err)?
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompareInput {
    pub target: String,
    pub target_name: String,
    pub backup: String,
    pub objects: Vec<String>,
}

/// Starts comparing the picked objects of a backup with the org. Only reads.
#[tauri::command]
pub async fn restore_compare(state: State<'_, AppState>, input: CompareInput) -> R<Status> {
    compare_start(&state, input).await
}

pub(crate) async fn compare_start(state: &AppState, input: CompareInput) -> R<Status> {
    let t = sf::check_target(&input.target)?;
    let backup = PathBuf::from(&input.backup);
    if !backup.is_absolute() {
        return Err(invalid("That backup isn't there any more."));
    }
    let mut names: Vec<String> = Vec::new();
    for n in &input.objects {
        let n = sf::check_api_name(n)?;
        if !names.contains(&n) {
            names.push(n);
        }
    }
    if names.is_empty() {
        return Err(invalid("Pick at least one object to compare."));
    }
    let _slot = reserve(state)?;
    if crate::backup::running_folder(state).is_some_and(|f| f == backup) {
        return Err(invalid("That backup is still running."));
    }
    let b = backup.clone();
    let (members, whole) = tauri::async_runtime::spawn_blocking(move || chain(&b))
        .await
        .map_err(join_err)??;
    let s = get_sf(state).await?;
    let api = data_api(&s, &t).await;
    let org = org_class(state, &s, &t).await.ok();
    let backup_org = members
        .last()
        .and_then(|m| m.manifest.pointer("/org/orgId"))
        .and_then(Value::as_str)
        .map(|id| id.get(..15).unwrap_or(id).to_owned());
    let target_org = org
        .and_then(|o| o.org_id)
        .map(|id| id.get(..15).unwrap_or(&id).to_owned());
    let other_org = match (backup_org, target_org) {
        (Some(a), Some(b)) if a != b => Some(a),
        _ => None,
    };
    let last = members.last().cloned();
    let (tx, _) = watch::channel(false);
    let id = {
        let mut r = restores(state)?;
        r.started += 1;
        r.started
    };
    let status = Status {
        id,
        target: t.clone(),
        target_name: input.target_name.chars().take(80).collect(),
        backup: input.backup.clone(),
        backup_name: last.as_ref().map(|m| m.name.clone()).unwrap_or_default(),
        backup_started: last.as_ref().map(|m| m.started.clone()).unwrap_or_default(),
        chain: members.iter().map(|m| m.name.clone()).collect(),
        whole,
        other_org,
        state: "comparing",
        phase: "compare",
        started: now(),
        finished: None,
        error: None,
        sign_in: false,
        objects: names
            .iter()
            .map(|n| ObjectStatus {
                name: n.clone(),
                label: n.clone(),
                state: "waiting",
                message: None,
                in_backup: 0,
                gone: 0,
                bin: 0,
                changed: 0,
                same: 0,
                added: 0,
                fields: Vec::new(),
                whole: false,
                bin_unknown: false,
                keeps_created: false,
                can_insert: false,
                can_undelete: false,
                can_update: false,
                put_back: false,
                roll_back: false,
                undeleted: 0,
                inserted: 0,
                updated: 0,
                failed: 0,
                problems: Vec::new(),
            })
            .collect(),
        files: FilesStatus::default(),
        linked: 0,
        log: None,
    };
    let run = Arc::new(Run {
        status: Mutex::new(status),
        stop: tx,
        by_person: AtomicBool::new(false),
        work: Mutex::new(HashMap::new()),
        tmp: TempDir::new("restore")?,
        sf: s,
        api,
    });
    restores(state)?.run = Some(run.clone());
    let snapshot = run.snapshot();
    tauri::async_runtime::spawn(compare_all(run, members, names));
    Ok(snapshot)
}

/// The restore comparing or applying, or the last one.
#[tauri::command]
pub fn restore_status(state: State<'_, AppState>) -> R<Option<Status>> {
    status_of(&state)
}

pub(crate) fn status_of(state: &AppState) -> R<Option<Status>> {
    Ok(restores(state)?.run.as_ref().map(|r| r.snapshot()))
}

/// Stops comparing or applying. What was already written to the org stays, and
/// the log says what it was.
#[tauri::command]
pub fn restore_stop(state: State<'_, AppState>) -> R<()> {
    if let Some(run) = restores(&state)?.run.clone() {
        if busy(&run.snapshot()) {
            run.by_person.store(true, Ordering::SeqCst);
            run.stop.send_replace(true);
        }
    }
    Ok(())
}

/// Puts away the last restore, so the page starts again.
#[tauri::command]
pub fn restore_clear(state: State<'_, AppState>) -> R<()> {
    let mut r = restores(&state)?;
    if r.run.as_ref().is_some_and(|run| busy(&run.snapshot())) {
        return Err(invalid("The restore is still running. Stop it first."));
    }
    r.run = None;
    Ok(())
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Choice {
    pub object: String,
    /// Undelete what's in the Recycle Bin and insert again what's gone.
    #[serde(default)]
    pub put_back: bool,
    /// Give changed records the backup's values again.
    #[serde(default)]
    pub roll_back: bool,
    /// The fields to roll back; all that differ when None.
    #[serde(default)]
    pub fields: Option<Vec<String>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyInput {
    pub id: u64,
    pub choices: Vec<Choice>,
    #[serde(default)]
    pub confirmed: Option<String>,
}

/// Writes the compared records back into the org, as chosen. On a production
/// org, or one that can't be checked, only once `confirmed` names it.
#[tauri::command]
pub async fn restore_apply(state: State<'_, AppState>, input: ApplyInput) -> R<Status> {
    apply_start(&state, input).await
}

pub(crate) async fn apply_start(state: &AppState, input: ApplyInput) -> R<Status> {
    let _slot = reserve(state)?;
    let run = restores(state)?
        .run
        .clone()
        .filter(|r| r.snapshot().id == input.id)
        .ok_or_else(|| invalid("Compare again: that comparison isn't there any more."))?;
    let snap = run.snapshot();
    if snap.state != "compared" {
        return Err(invalid(match snap.state {
            "applying" => "The restore is already running.",
            "comparing" => "Wait for the comparison to finish.",
            _ => "Compare again before restoring.",
        }));
    }
    let mut picked: Vec<Choice> = Vec::new();
    for c in input.choices {
        let Some(o) = snap.objects.iter().find(|o| o.name == c.object) else {
            continue;
        };
        if o.state != "compared" {
            continue;
        }
        let put_back = c.put_back && (o.gone > 0 || o.bin > 0);
        let roll_back = c.roll_back && o.changed > 0 && o.can_update;
        if put_back || roll_back {
            picked.push(Choice {
                put_back,
                roll_back,
                ..c
            });
        }
    }
    if picked.is_empty() {
        return Err(invalid("Pick something to restore."));
    }
    let org = org_class(state, &run.sf, &snap.target).await?;
    if !org.allows(&snap.target, input.confirmed.as_deref()) {
        let confirm = org.key(&snap.target);
        return Err(SfError::Production { org, confirm });
    }
    if crate::backup::running_folder(state).is_some_and(|f| f == Path::new(&snap.backup)) {
        return Err(invalid("That backup is still running."));
    }
    // The log goes next to the backup.
    let parent = Path::new(&snap.backup)
        .parent()
        .map(Path::to_path_buf)
        .ok_or_else(|| invalid("That backup isn't there any more."))?;
    let name = snap.target_name.trim();
    let name = if name.is_empty() { &snap.target } else { name };
    let base = crate::backup::folder_name(name, Local::now()).replacen(" backup ", " restore ", 1);
    let log = new_folder(&parent, &base)?;
    run.stop.send_replace(false);
    run.update(|s| {
        s.state = "applying";
        s.phase = "undelete";
        s.log = Some(log.to_string_lossy().into_owned());
        s.error = None;
        s.sign_in = false;
        for o in s.objects.iter_mut() {
            match picked.iter().find(|c| c.object == o.name) {
                Some(c) => {
                    o.put_back = c.put_back;
                    o.roll_back = c.roll_back;
                    o.state = "queued";
                }
                None => {
                    if o.state == "compared" {
                        o.state = "left";
                    }
                }
            }
        }
    });
    let snapshot = run.snapshot();
    tauri::async_runtime::spawn(apply_all(run, picked, log));
    Ok(snapshot)
}

// ---------------------------------------------------------------------------
// Comparing
// ---------------------------------------------------------------------------

async fn compare_all(run: Arc<Run>, members: Vec<Member>, names: Vec<String>) {
    let members = Arc::new(members);
    // Describe them all first, ten to a request.
    let mut metas: HashMap<String, Meta> = HashMap::new();
    for chunk in names.chunks(10) {
        if run.stopped() {
            break;
        }
        let urls: Vec<String> = chunk
            .iter()
            .map(|n| format!("{}/sobjects/{n}/describe", version(&run.api)))
            .collect();
        let mut stop = run.stop.subscribe();
        let target = run.target();
        match until_stopped(
            &mut stop,
            batch(&run.sf, &target, &run.api, &urls, "describe"),
        )
        .await
        {
            Ok((results, _, _)) => {
                for (name, r) in chunk.iter().zip(results) {
                    match r {
                        Ok(d) => {
                            let m = meta(&d);
                            run.object(name, |o| {
                                if !m.label.is_empty() {
                                    o.label = m.label.clone();
                                }
                                o.can_insert = m.createable;
                                o.can_update = m.updateable;
                                o.can_undelete = m.undeletable;
                                o.keeps_created = m.keeps_created();
                            });
                            metas.insert(name.clone(), m);
                        }
                        Err(m) => run.object(name, |o| {
                            o.state = "failed";
                            o.message =
                                Some(if m.contains("NOT_FOUND") || m.contains("not found") {
                                    "This org doesn't have this object.".into()
                                } else {
                                    m
                                });
                        }),
                    }
                }
            }
            Err(SfError::Cancelled) => break,
            Err(e) => {
                let m = e.to_string();
                let sign_in = needs_sign_in(&format!("{m} {e:?}"));
                run.halt(format!("Couldn't read the org's objects: {m}"), sign_in);
                break;
            }
        }
    }
    let gate = Arc::new(Semaphore::new(COMPARING));
    let mut tasks = Vec::new();
    for name in names {
        let Some(m) = metas.remove(&name) else {
            continue;
        };
        let Ok(permit) = gate.clone().acquire_owned().await else {
            break;
        };
        if run.stopped() {
            break;
        }
        let (run, members) = (run.clone(), members.clone());
        tasks.push(tauri::async_runtime::spawn(async move {
            let _permit = permit;
            run.object(&name, |o| o.state = "comparing");
            match compare_object(&run, &members, &name, m).await {
                Ok(()) => run.object(&name, |o| o.state = "compared"),
                Err(SfError::Cancelled) => {}
                Err(e) => {
                    let m = clean_error(&e.to_string());
                    if needs_sign_in(&format!("{m} {e:?}")) {
                        run.halt(m.clone(), true);
                    }
                    run.object(&name, |o| {
                        o.state = "failed";
                        o.message = Some(m);
                    });
                }
            }
        }));
    }
    for t in tasks {
        let _ = t.await;
    }
    let by_person = run.by_person.load(Ordering::SeqCst);
    run.update(|s| {
        for o in s
            .objects
            .iter_mut()
            .filter(|o| matches!(o.state, "waiting" | "comparing"))
        {
            o.state = "failed";
            o.message
                .get_or_insert_with(|| "The comparison ended first.".into());
        }
        s.finished = Some(now());
        s.state = if s.error.is_some() {
            "failed"
        } else if by_person {
            "stopped"
        } else {
            "compared"
        };
    });
}

/// The org's copy of one record, while comparing.
struct Now {
    stamp: String,
    deleted: bool,
    seen: bool,
}

/// What one object's comparison found.
#[derive(Default)]
pub struct Found {
    pub in_backup: u64,
    pub gone: u64,
    pub bin: u64,
    pub changed: u64,
    pub same: u64,
    pub added: u64,
    pub fields: Vec<(String, u64)>,
    pub whole: bool,
}

/// Exports the org's records of one object (queryAll, so the Recycle Bin is in
/// it) into `out`.
async fn export_now(
    run: &Run,
    stop: &mut watch::Receiver<bool>,
    object: &str,
    fields: &[String],
    all_rows: bool,
    out: &Path,
) -> R<()> {
    let soql = format!("SELECT {} FROM {object}", fields.join(", "));
    if soql.len() > MAX_SOQL {
        return Err(invalid(
            "It has too many fields for one query (Salesforce allows 100,000 characters).",
        ));
    }
    let query = out.with_extension("soql");
    std::fs::write(&query, &soql)?;
    let (q, o) = (
        query.to_string_lossy().into_owned(),
        out.to_string_lossy().into_owned(),
    );
    let target = run.target();
    let bulk = until_stopped(
        stop,
        run.sf
            .run_data(&export_args(&q, &o, all_rows, &target), EXPORT_TIME),
    )
    .await;
    match bulk {
        Ok(_) => Ok(()),
        Err(e) if not_bulk(&e.to_string()) => {
            let _ = std::fs::remove_file(out);
            let r = until_stopped(
                stop,
                run.sf
                    .run_data(&query_args(&q, &o, all_rows, &target), EXPORT_TIME),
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
            if got < total || total > REST_MAX {
                return Err(invalid(format!(
                    "The Bulk API doesn't take this object, and a plain query read only {} of its {} records.",
                    group(got),
                    group(total)
                )));
            }
            Ok(())
        }
        Err(e) => Err(e),
    }
}

async fn compare_object(run: &Arc<Run>, members: &Arc<Vec<Member>>, name: &str, m: Meta) -> R<()> {
    // The backup's columns that the org still has.
    let mut header: Vec<String> = Vec::new();
    for member in members.iter().rev() {
        if matches!(member.state(name), Some("done")) {
            let path = member.path.clone();
            let obj = name.to_owned();
            header = tauri::async_runtime::spawn_blocking(move || {
                let mut h = Vec::new();
                let mut files = BackupFiles::open(&path).map_err(|e| invalid(e.to_string()))?;
                files
                    .read(&format!("data/{obj}.csv"), |r| {
                        let mut csv = csv::Reader::from_reader(r);
                        h = csv.headers()?.iter().map(str::to_owned).collect();
                        Ok(())
                    })
                    .map_err(|e| invalid(e.to_string()))?;
                Ok::<_, SfError>(h)
            })
            .await
            .map_err(join_err)??;
            break;
        }
    }
    if header.is_empty() {
        // Only an empty full copy: nothing to put back.
        run.object(name, |o| o.whole = true);
        return Ok(());
    }
    let has = |f: &str| m.fields.contains_key(f);
    let mut fields: Vec<String> = header
        .iter()
        .filter(|h| has(h) && sf::check_api_name(h).is_ok())
        .filter(|h| {
            m.fields.get(*h).is_some_and(|f| {
                !matches!(
                    f.kind.as_str(),
                    "address" | "location" | "base64" | "complexvalue"
                )
            })
        })
        .cloned()
        .collect();
    for must in ["Id", "IsDeleted", "SystemModstamp"] {
        if has(must) && !fields.iter().any(|f| f == must) {
            fields.push(must.to_owned());
        }
    }
    if !fields.iter().any(|f| f == "Id") {
        return Err(invalid("Salesforce doesn't let its records be read by Id."));
    }
    let all_rows = has("IsDeleted");
    let dir = run.tmp.0.join(name);
    std::fs::create_dir_all(&dir)?;
    let current = dir.join("now.csv");
    let mut stop = run.stop.subscribe();
    let mut bin_unknown = false;
    if let Err(e) = export_now(run, &mut stop, name, &fields, all_rows, &current).await {
        let give_up =
            |e: &SfError| matches!(e, SfError::Cancelled) || needs_sign_in(&e.to_string());
        if !all_rows || give_up(&e) {
            return Err(e);
        }
        // A Bulk job can fail for a moment: try queryAll once more. Some objects
        // don't take it at all; then deleted records can't be told from ones
        // still in the Recycle Bin, and the page says so.
        if let Err(e) = export_now(run, &mut stop, name, &fields, true, &current).await {
            if give_up(&e) {
                return Err(e);
            }
            export_now(run, &mut stop, name, &fields, false, &current).await?;
            bin_unknown = true;
        }
    }
    let (members, obj, run2) = (members.clone(), name.to_owned(), run.clone());
    let (found, work) = tauri::async_runtime::spawn_blocking(move || {
        compare_files(&members, &obj, m, &current, &dir, &|| run2.stopped())
    })
    .await
    .map_err(join_err)??;
    let labels: HashMap<String, String> = work
        .meta
        .fields
        .iter()
        .map(|(k, f)| (k.clone(), f.label.clone()))
        .collect();
    run.object(name, |o| {
        o.in_backup = found.in_backup;
        o.gone = found.gone;
        o.bin = found.bin;
        o.changed = found.changed;
        o.same = found.same;
        o.added = found.added;
        o.whole = found.whole;
        o.bin_unknown = bin_unknown;
        if bin_unknown && found.gone > 0 {
            o.message = Some(
                "Salesforce wouldn't list its deleted records, so ones still in the Recycle Bin count as gone, and putting them back inserts copies. Undelete those in Setup first.".into(),
            );
        }
        o.fields = found
            .fields
            .iter()
            .map(|(f, n)| FieldCount {
                name: f.clone(),
                label: labels.get(f).cloned().unwrap_or_else(|| f.clone()),
                count: *n,
            })
            .collect();
        if !o.can_undelete && found.bin > 0 && o.can_insert {
            o.message = Some("Salesforce doesn't undelete these, so records in the Recycle Bin are inserted again.".into());
        }
    });
    if let Ok(mut w) = run.work.lock() {
        w.insert(name.to_owned(), work);
    }
    Ok(())
}

/// Compares the backup's records of `object` with the org's (the CSV at
/// `current`), writing the gone ones into `dir`.
fn compare_files(
    members: &[Member],
    object: &str,
    meta: Meta,
    current: &Path,
    dir: &Path,
    stopped: &dyn Fn() -> bool,
) -> R<(Found, Work)> {
    let read_err = |e: csv::Error| invalid(format!("Couldn't read the org's records: {e}"));
    // 1. The org's records now: when each last changed, and whether it is in the
    //    Recycle Bin.
    let mut now: HashMap<String, Now> = HashMap::new();
    if current.exists() {
        let mut csv = csv::Reader::from_path(current).map_err(read_err)?;
        let h: Vec<String> = csv
            .headers()
            .map_err(read_err)?
            .iter()
            .map(str::to_owned)
            .collect();
        let (id, stamp, del) = (
            col(&h, "Id"),
            col(&h, "SystemModstamp"),
            col(&h, "IsDeleted"),
        );
        for rec in csv.records() {
            let rec = rec.map_err(read_err)?;
            let Some(i) = id.and_then(|i| rec.get(i)).filter(|i| !i.is_empty()) else {
                continue;
            };
            now.insert(
                key(i).to_owned(),
                Now {
                    stamp: stamp.and_then(|s| rec.get(s)).unwrap_or("").to_owned(),
                    deleted: del
                        .and_then(|d| rec.get(d))
                        .is_some_and(|v| v.eq_ignore_ascii_case("true")),
                    seen: false,
                },
            );
        }
    }
    if stopped() {
        return Err(SfError::Cancelled);
    }
    // 2. The backup's records, one by one.
    let mut found = Found::default();
    let mut work = Work {
        meta,
        ..Work::default()
    };
    let gone_path = dir.join("gone.csv");
    let mut gone: Option<csv::Writer<std::fs::File>> = None;
    let mut changed: HashMap<String, Row> = HashMap::new();
    let mut header: Vec<String> = Vec::new();
    let mut failure: Option<String> = None;
    let doc = object == "ContentVersion";
    let whole = effective_rows(members, object, |h, row| {
        if failure.is_some() {
            return;
        }
        if header.is_empty() {
            header = h.to_vec();
        }
        let Some(id) = col(h, "Id").map(|i| row[i].as_str()).filter(|i| is_id(i)) else {
            return;
        };
        // Older versions of a Salesforce File aren't backed up as files.
        if doc && col(h, "IsLatest").is_some_and(|i| row[i].eq_ignore_ascii_case("false")) {
            return;
        }
        found.in_backup += 1;
        let state = now.get_mut(key(id));
        let keep = state.as_ref().is_none_or(|n| n.deleted);
        if keep {
            // Gone and Recycle Bin records both go in the file: a Recycle Bin
            // record is inserted again when it can't be undeleted.
            if gone.is_none() {
                match csv::Writer::from_path(&gone_path) {
                    Ok(mut w) => {
                        if let Err(e) = w.write_record(h) {
                            failure = Some(e.to_string());
                        }
                        gone = Some(w);
                    }
                    Err(e) => failure = Some(e.to_string()),
                }
            }
            if let Some(w) = gone.as_mut() {
                if let Err(e) = w.write_record(row) {
                    failure = Some(e.to_string());
                }
            }
        }
        match state {
            None => {
                found.gone += 1;
                work.gone_ids.push(id.to_owned());
            }
            Some(n) => {
                n.seen = true;
                if n.deleted {
                    found.bin += 1;
                    let undelete = if doc {
                        col(h, "ContentDocumentId")
                            .map(|i| row[i].clone())
                            .filter(|d| is_id(d))
                            .unwrap_or_else(|| id.to_owned())
                    } else {
                        id.to_owned()
                    };
                    work.bin.push((id.to_owned(), undelete));
                } else {
                    let then = col(h, "SystemModstamp")
                        .map(|i| row[i].as_str())
                        .unwrap_or("");
                    let later = matches!(
                        (stamp(then), stamp(&n.stamp)),
                        (Some(a), Some(b)) if b > a
                    );
                    if later {
                        changed.insert(key(id).to_owned(), row.to_vec());
                    } else {
                        found.same += 1;
                    }
                }
            }
        }
    })?;
    found.whole = whole;
    if let Some(e) = failure {
        return Err(invalid(format!(
            "Couldn't write the records to put back: {e}"
        )));
    }
    if let Some(mut w) = gone {
        w.flush()?;
        work.gone = Some(gone_path);
    }
    found.added = now.values().filter(|n| !n.seen && !n.deleted).count() as u64;
    drop(now);
    if stopped() {
        return Err(SfError::Cancelled);
    }
    // 3. The changed ones, field by field: only fields the org lets be updated.
    let mut counts: HashMap<String, u64> = HashMap::new();
    if !changed.is_empty() && current.exists() {
        let mut csv = csv::Reader::from_path(current).map_err(read_err)?;
        let h: Vec<String> = csv
            .headers()
            .map_err(read_err)?
            .iter()
            .map(str::to_owned)
            .collect();
        let id = col(&h, "Id");
        let pairs: Vec<(usize, usize, String, String)> = header
            .iter()
            .enumerate()
            .filter_map(|(bi, name)| {
                let f = work.meta.fields.get(name)?;
                if !f.updateable || !usable(f, name) {
                    return None;
                }
                let ni = col(&h, name)?;
                Some((bi, ni, name.clone(), f.kind.clone()))
            })
            .collect();
        for rec in csv.records() {
            let rec = rec.map_err(read_err)?;
            let Some(i) = id.and_then(|i| rec.get(i)) else {
                continue;
            };
            let Some(then) = changed.remove(key(i)) else {
                continue;
            };
            let mut diffs = Vec::new();
            for (bi, ni, name, kind) in &pairs {
                let (a, b) = (then[*bi].as_str(), rec.get(*ni).unwrap_or(""));
                if !same_value(kind, a, b) {
                    diffs.push((name.clone(), a.to_owned()));
                    *counts.entry(name.clone()).or_default() += 1;
                }
            }
            if diffs.is_empty() {
                found.same += 1;
            } else {
                found.changed += 1;
                work.updates.push((i.to_owned(), diffs));
            }
        }
    }
    // Changed records the second read didn't find count as the same.
    found.same += changed.len() as u64;
    let mut fields: Vec<(String, u64)> = counts.into_iter().collect();
    fields.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    found.fields = fields;
    work.header = header;
    Ok((found, work))
}

// ---------------------------------------------------------------------------
// Applying
// ---------------------------------------------------------------------------

/// One record's result, for the log.
#[derive(Debug, Clone)]
struct Logged {
    old: String,
    new: String,
    action: &'static str,
    problem: String,
}

/// Objects in an order that puts parents first: an object comes after the
/// objects its lookups point to, where it can. Lookups to itself, and loops,
/// are set once everything is in.
pub fn insert_order(names: &[String], refs: &HashMap<String, Vec<String>>) -> Vec<String> {
    let mut left: Vec<String> = names.to_vec();
    let mut out = Vec::new();
    while !left.is_empty() {
        let ready = left.iter().position(|n| {
            refs.get(n)
                .is_none_or(|rs| rs.iter().all(|r| r == n || !left.contains(r)))
        });
        // A loop: take the one the fewest others wait on.
        let i = ready.unwrap_or_else(|| {
            (0..left.len())
                .min_by_key(|&i| {
                    refs.get(&left[i]).map_or(0, |rs| {
                        rs.iter()
                            .filter(|r| **r != left[i] && left.contains(r))
                            .count()
                    })
                })
                .unwrap_or(0)
        });
        out.push(left.remove(i));
    }
    out
}

/// Where restored records' lookups point.
#[derive(Default)]
struct Ids {
    /// Old Id (15 characters) → the new record's Id.
    new: HashMap<String, String>,
    /// Records not in the org (gone, or in the Recycle Bin and not undeleted).
    missing: HashSet<String>,
    /// Gone records still to be inserted: lookups to them are set afterwards.
    pending: HashSet<String>,
}

/// A lookup set once the record it points to is back: the new record, its
/// object, the field, and the old Id it pointed to.
struct Link {
    object: String,
    id: String,
    field: String,
    old: String,
}

/// Inserting a record, or updating one (only some fields, perhaps).
#[derive(Clone, Copy)]
enum Mode<'a> {
    Insert,
    Update(Option<&'a HashSet<String>>),
}

/// A backup row as a record to insert or update. Lookups to records that came
/// back point at them; lookups to records that aren't in the org are left out,
/// or listed in `later` when the record they point to is still to come.
fn record_json(
    object: &str,
    meta: &Meta,
    header: &[String],
    row: &[String],
    mode: Mode,
    ids: &Ids,
    later: &mut Vec<(String, String)>,
) -> Result<Map<String, Value>, String> {
    let (insert, only) = match mode {
        Mode::Insert => (true, None),
        Mode::Update(only) => (false, only),
    };
    let mut rec = Map::new();
    rec.insert("attributes".into(), json!({ "type": object }));
    for (i, name) in header.iter().enumerate() {
        let Some(f) = meta.fields.get(name) else {
            continue;
        };
        if only.is_some_and(|o| !o.contains(name)) {
            continue;
        }
        let allowed = if insert { f.createable } else { f.updateable };
        if !allowed || !usable(f, name) {
            continue;
        }
        // A new Salesforce File starts a new document.
        if insert
            && object == "ContentVersion"
            && matches!(name.as_str(), "ContentDocumentId" | "ContentBodyId")
        {
            continue;
        }
        let v = row.get(i).map(String::as_str).unwrap_or("");
        if v.is_empty() {
            if !insert {
                rec.insert(name.clone(), Value::Null);
            }
            continue;
        }
        if f.kind == "reference" && is_id(v) {
            let k = key(v);
            if let Some(n) = ids.new.get(k) {
                rec.insert(name.clone(), Value::String(n.clone()));
                continue;
            }
            if ids.pending.contains(k) {
                later.push((name.clone(), v.to_owned()));
                if !insert || f.nillable {
                    continue;
                }
                return Err(format!(
                    "Its {name} record isn't back yet, and Salesforce needs it first."
                ));
            }
            if ids.missing.contains(k) {
                if f.nillable || !insert {
                    // An update leaves a lookup it can't blank as it is.
                    if !insert && f.nillable {
                        rec.insert(name.clone(), Value::Null);
                    }
                    continue;
                }
                return Err(format!(
                    "Its {name} record isn't in the org any more. Put that object back too."
                ));
            }
        }
        rec.insert(name.clone(), json_value(&f.kind, v));
    }
    Ok(rec)
}

/// Sends a request with a JSON body through `sf api request rest`. Stopping the job
/// lets one that's on its way end: Salesforce may have saved its records already,
/// and they'd be in the org without the log knowing.
async fn send<W: Writer>(run: &W, method: &str, path: &str, body: &str) -> R<Value> {
    let file = TempFile::write("restore", "json", body)?;
    let target = run.org();
    let a = args(&[
        "api",
        "request",
        "rest",
        path,
        "--method",
        method,
        "--body",
        &format!("@{}", file.arg()),
        "--header",
        "Sforce-Duplicate-Rule-Header: allowSave=true",
        "--header",
        "Sforce-Auto-Assign: FALSE",
        "--target-org",
        &target,
        "--json",
    ]);
    let raw = run.sf().run_raw(&a, REQUEST_TIME).await;
    drop(file);
    match raw {
        Err(SfError::Timeout) => Err(invalid(
            "Salesforce took too long to answer, so this may be saved anyway. Look for it in the org before trying again.",
        )),
        raw => rest_body(&raw?),
    }
}

/// Each record's answer from an sObject collection request: its Id, or why not.
pub fn collection_results(body: &Value, n: usize) -> Vec<Result<String, String>> {
    let list = body.as_array();
    (0..n)
        .map(|i| {
            let Some(r) = list.and_then(|l| l.get(i)) else {
                return Err("Salesforce didn't answer for this record.".into());
            };
            if r.get("success").and_then(Value::as_bool) == Some(true) {
                return Ok(r.get("id").and_then(Value::as_str).unwrap_or("").to_owned());
            }
            Err(r
                .get("errors")
                .and_then(Value::as_array)
                .map(|es| {
                    es.iter()
                        .map(|e| {
                            let code = e.get("statusCode").and_then(Value::as_str).unwrap_or("");
                            let msg = e.get("message").and_then(Value::as_str).unwrap_or("");
                            clean_error(&format!("{code}: {msg}"))
                        })
                        .collect::<Vec<_>>()
                        .join(" ")
                })
                .filter(|m| !m.is_empty())
                .unwrap_or_else(|| "Salesforce refused it.".into()))
        })
        .collect()
}

/// Records in requests of at most COLLECTION records and MAX_BODY bytes.
fn packs<T>(items: Vec<(T, Map<String, Value>)>) -> Vec<Vec<(T, Map<String, Value>)>> {
    let mut out: Vec<Vec<(T, Map<String, Value>)>> = Vec::new();
    let mut size = 0;
    for (t, rec) in items {
        let len = Value::Object(rec.clone()).to_string().len();
        if out
            .last()
            .is_none_or(|p| p.len() >= COLLECTION || size + len > MAX_BODY)
        {
            out.push(Vec::new());
            size = 0;
        }
        size += len;
        if let Some(p) = out.last_mut() {
            p.push((t, rec));
        }
    }
    out
}

/// What happens with each record's answer: its tag, and its Id or why not.
pub(crate) type Each<T> = Arc<dyn Fn(T, Result<String, String>) + Send + Sync>;

/// Sends records in sObject collection requests, a few at a time. `each` gets
/// each record's tag and its answer.
pub(crate) async fn send_collections<W: Writer, T: Send + Clone + 'static>(
    run: &Arc<W>,
    method: &'static str,
    items: Vec<(T, Map<String, Value>)>,
    each: Each<T>,
) {
    let path = format!("{}/composite/sobjects", run.api());
    let gate = Arc::new(Semaphore::new(SENDING));
    let mut tasks = Vec::new();
    for pack in packs(items) {
        let Ok(permit) = gate.clone().acquire_owned().await else {
            break;
        };
        if run.stopped() {
            break;
        }
        let (run, path, each) = (run.clone(), path.clone(), each.clone());
        tasks.push(tauri::async_runtime::spawn(async move {
            let _permit = permit;
            let records: Vec<Value> = pack.iter().map(|(_, r)| Value::Object(r.clone())).collect();
            let body = json!({ "allOrNone": false, "records": records }).to_string();
            match send(&*run, method, &path, &body).await {
                Ok(answer) => {
                    for ((tag, _), r) in pack
                        .into_iter()
                        .zip(collection_results(&answer, records.len()))
                    {
                        each(tag, r);
                    }
                }
                Err(e) => {
                    let m = clean_error(&e.to_string());
                    if needs_sign_in(&format!("{m} {e:?}")) {
                        run.halt(m.clone(), true);
                    }
                    for (tag, _) in pack {
                        each(tag, Err(m.clone()));
                    }
                }
            }
        }));
    }
    for t in tasks {
        let _ = t.await;
    }
}

/// What the undelete script writes to the debug log before the records
/// Salesforce refused.
const UNDELETE_MARK: &str = "sfDesk undelete: ";

/// Anonymous Apex that undeletes records; each one succeeds or fails alone. The
/// ones Salesforce refused go to the debug log as JSON, Id → "CODE: message".
pub fn undelete_apex(ids: &[String]) -> String {
    let list: Vec<String> = ids
        .iter()
        .filter(|i| is_id(i))
        .map(|i| format!("'{i}'"))
        .collect();
    format!(
        "List<Id> sfdeskIds = new List<Id>{{{}}};\n\
         List<Database.UndeleteResult> sfdeskResults = Database.undelete(sfdeskIds, false);\n\
         Map<String, String> sfdeskFailed = new Map<String, String>();\n\
         for (Integer i = 0; i < sfdeskResults.size(); i++) {{\n    \
             if (!sfdeskResults[i].isSuccess()) {{\n        \
                 List<Database.Error> errs = sfdeskResults[i].getErrors();\n        \
                 sfdeskFailed.put(String.valueOf(sfdeskIds[i]), errs.isEmpty() ? '' : String.valueOf(errs[0].getStatusCode()) + ': ' + errs[0].getMessage());\n    \
             }}\n\
         }}\n\
         System.debug(LoggingLevel.ERROR, '{UNDELETE_MARK}' + JSON.serialize(sfdeskFailed));\n",
        list.join(", ")
    )
}

/// Why Salesforce refused each record, by 15-character Id, from the undelete
/// script's debug log. None when sf sent no log with the line.
pub fn undelete_failures(logs: &str) -> Option<HashMap<String, String>> {
    let map = logs
        .lines()
        .filter(|l| l.contains("|USER_DEBUG|"))
        .find_map(|l| l.split_once(UNDELETE_MARK))
        .and_then(|(_, rest)| serde_json::from_str::<Value>(rest.trim()).ok())?;
    Some(
        map.as_object()?
            .iter()
            .map(|(id, m)| (key(id).to_owned(), m.as_str().unwrap_or("").to_owned()))
            .collect(),
    )
}

/// Whether Salesforce refused an undelete because the record isn't in the
/// Recycle Bin. A record emptied from it still shows as deleted to queryAll for
/// a while, so the compare counts it in the bin; it's inserted again instead.
pub fn not_in_bin(message: &str) -> bool {
    let m = message.to_ascii_lowercase();
    m.contains("recycle bin") || m.starts_with("entity_is_deleted")
}

/// Which of `ids` are in the org now (not in the Recycle Bin), by a query.
async fn present(run: &Run, object: &str, ids: &[String]) -> R<HashSet<String>> {
    let list: Vec<String> = ids
        .iter()
        .filter(|i| is_id(i))
        .map(|i| format!("'{i}'"))
        .collect();
    let soql = format!("SELECT Id FROM {object} WHERE Id IN ({})", list.join(", "));
    let file = TempFile::write("restore-check", "soql", &soql)?;
    let target = run.target();
    let a = args(&[
        "data",
        "query",
        "--file",
        &file.arg(),
        "--target-org",
        &target,
        "--json",
    ]);
    let mut stop = run.stop.subscribe();
    let r = until_stopped(&mut stop, run.sf.run_data(&a, REQUEST_TIME)).await;
    drop(file);
    Ok(r?
        .result
        .get("records")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|r| r.get("Id").and_then(Value::as_str))
        .map(|i| key(i).to_owned())
        .collect())
}

/// Undeletes one object's Recycle Bin records, a chunk at a time, and checks
/// which came back. Returns the ones Salesforce says aren't in the Recycle Bin
/// any more (emptied since the compare looked), when `insertable`: they're
/// inserted again like gone ones.
async fn undelete(
    run: &Arc<Run>,
    object: &str,
    bin: &[(String, String)],
    insertable: bool,
    log: &mut Vec<Logged>,
    ids: &mut Ids,
) -> Vec<String> {
    let mut emptied = Vec::new();
    for chunk in bin.chunks(UNDELETE_CHUNK) {
        if run.stopped() {
            return emptied;
        }
        let todo: Vec<String> = {
            let mut seen = HashSet::new();
            chunk
                .iter()
                .map(|(_, u)| u.clone())
                .filter(|u| seen.insert(u.clone()))
                .collect()
        };
        let file = match TempFile::write("undelete", "apex", &undelete_apex(&todo)) {
            Ok(f) => f,
            Err(e) => {
                run.halt(e.to_string(), false);
                return emptied;
            }
        };
        let target = run.target();
        let a = args(&[
            "apex",
            "run",
            "--file",
            &file.arg(),
            "--target-org",
            &target,
            "--json",
        ]);
        let mut stop = run.stop.subscribe();
        let raw = until_stopped(&mut stop, run.sf.run_raw(&a, REQUEST_TIME)).await;
        drop(file);
        let refused = raw
            .as_ref()
            .ok()
            .filter(|r| r.ok)
            .and_then(|r| r.json.as_ref())
            .and_then(|j| j.pointer("/result/logs"))
            .and_then(Value::as_str)
            .and_then(undelete_failures)
            .unwrap_or_default();
        let problem = match raw {
            Err(SfError::Cancelled) => return emptied,
            Err(e) => Some(clean_error(&e.to_string())),
            Ok(r) if r.ok => None,
            Ok(r) => Some(
                r.json
                    .as_ref()
                    .and_then(|j| {
                        j.pointer("/data/exceptionMessage")
                            .or_else(|| j.pointer("/data/compileProblem"))
                    })
                    .and_then(Value::as_str)
                    .map(str::to_owned)
                    .unwrap_or_else(|| clean_error(&r.error().to_string())),
            ),
        };
        let mine: Vec<String> = chunk.iter().map(|(id, _)| id.clone()).collect();
        // The check is a query; one that fails is tried again before giving up.
        let mut back = None;
        for _ in 0..2 {
            match present(run, object, &mine).await {
                Ok(b) => {
                    back = Some(b);
                    break;
                }
                Err(SfError::Cancelled) => return emptied,
                Err(_) => tokio::time::sleep(Duration::from_secs(3)).await,
            }
        }
        let mut done = 0;
        let mut failed = Vec::new();
        for (id, undelete) in chunk {
            let why = refused.get(key(undelete)).filter(|m| !m.is_empty());
            let back_now = back.as_ref().is_some_and(|b| b.contains(key(id)));
            if !back_now && insertable && why.is_some_and(|m| not_in_bin(m)) {
                emptied.push(id.clone());
                continue;
            }
            // Without the check, records the undelete ran on without an error count as back.
            let unchecked = back.is_none() && problem.is_none();
            if unchecked || back.as_ref().is_some_and(|b| b.contains(key(id))) {
                done += 1;
                ids.missing.remove(key(id));
                log.push(Logged {
                    old: id.clone(),
                    new: id.clone(),
                    action: "undeleted",
                    problem: if unchecked {
                        "sfDesk couldn't check afterwards that it came back.".into()
                    } else {
                        String::new()
                    },
                });
            } else {
                let m = problem
                    .clone()
                    .or_else(|| why.map(|m| clean_error(m)))
                    .unwrap_or_else(|| "Salesforce didn't undelete it. It may have been emptied from the Recycle Bin.".into());
                failed.push(Problem {
                    id: id.clone(),
                    message: m.clone(),
                });
                log.push(Logged {
                    old: id.clone(),
                    new: String::new(),
                    action: "failed",
                    problem: m,
                });
            }
        }
        run.object(object, |o| {
            o.undeleted += done;
            o.failed += failed.len() as u64;
            for p in failed {
                if o.problems.len() < SHOWN_PROBLEMS {
                    o.problems.push(p);
                }
            }
        });
    }
    emptied
}

/// The files of a backup, by record Id: where each is in the backup.
fn file_paths(backup: &Path) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let Ok(mut files) = BackupFiles::open(backup) else {
        return out;
    };
    let _ = files.read("files/files.csv", |r| {
        let mut csv = csv::Reader::from_reader(r);
        let h: Vec<String> = csv.headers()?.iter().map(str::to_owned).collect();
        let (id, file) = (col(&h, "Id"), col(&h, "File"));
        for rec in csv.records().flatten() {
            if let (Some(i), Some(f)) = (id.and_then(|i| rec.get(i)), file.and_then(|f| rec.get(f)))
            {
                if !f.is_empty() {
                    out.insert(key(i).to_owned(), f.to_owned());
                }
            }
        }
        Ok(())
    });
    out
}

/// Inserts one object's gone records again. Returns the lookups to set later.
async fn insert_object(
    run: &Arc<Run>,
    object: &str,
    work: &Work,
    members: &[PathBuf],
    log: Arc<Mutex<Vec<Logged>>>,
    ids: Arc<Mutex<Ids>>,
) -> Vec<Link> {
    let Some(path) = work.gone.clone() else {
        return Vec::new();
    };
    let header = work.header.clone();
    let rows: Vec<Row> = match tauri::async_runtime::spawn_blocking(move || -> R<Vec<Row>> {
        let mut csv = csv::Reader::from_path(path).map_err(|e| invalid(e.to_string()))?;
        csv.records()
            .map(|r| {
                r.map(|r| r.iter().map(str::to_owned).collect())
                    .map_err(|e| invalid(e.to_string()))
            })
            .collect()
    })
    .await
    {
        Ok(Ok(r)) => r,
        other => {
            let e = match other {
                Ok(Err(e)) => e.to_string(),
                Err(e) => e.to_string(),
                Ok(Ok(_)) => String::new(),
            };
            run.object(object, |o| {
                o.state = "failed";
                o.message = Some(format!("Couldn't read the records to put back: {e}"));
            });
            return Vec::new();
        }
    };
    let id_col = col(&header, "Id");
    let id_of = |row: &Row| id_col.map(|i| row[i].clone()).unwrap_or_default();
    // Only the gone ones are inserted; the Recycle Bin ones were undeleted.
    let gone: HashSet<&str> = work.gone_ids.iter().map(|i| key(i)).collect();
    let mut links = Vec::new();
    let mut items: Vec<(String, Map<String, Value>)> = Vec::new();
    {
        let ids = ids.lock().unwrap_or_else(|e| e.into_inner());
        let mut problems = Vec::new();
        for row in &rows {
            let old = id_of(row);
            if !gone.contains(key(&old)) {
                continue;
            }
            let mut later = Vec::new();
            match record_json(
                object,
                &work.meta,
                &header,
                row,
                Mode::Insert,
                &ids,
                &mut later,
            ) {
                Ok(rec) => {
                    for (field, to) in later {
                        links.push(Link {
                            object: object.to_owned(),
                            id: old.clone(),
                            field,
                            old: to,
                        });
                    }
                    items.push((old, rec));
                }
                Err(m) => problems.push((old, m)),
            }
        }
        drop(ids);
        let mut l = log.lock().unwrap_or_else(|e| e.into_inner());
        for (old, m) in &problems {
            l.push(Logged {
                old: old.clone(),
                new: String::new(),
                action: "failed",
                problem: m.clone(),
            });
        }
        run.object(object, |o| {
            o.failed += problems.len() as u64;
            for (old, m) in problems {
                if o.problems.len() < SHOWN_PROBLEMS {
                    o.problems.push(Problem {
                        id: old,
                        message: m,
                    });
                }
            }
        });
    }
    let record = {
        let (run, log, ids, object) = (run.clone(), log.clone(), ids.clone(), object.to_owned());
        Arc::new(move |old: String, r: Result<String, String>| {
            let mut l = log.lock().unwrap_or_else(|e| e.into_inner());
            match r {
                Ok(new) => {
                    let mut ids = ids.lock().unwrap_or_else(|e| e.into_inner());
                    ids.new.insert(key(&old).to_owned(), new.clone());
                    ids.pending.remove(key(&old));
                    ids.missing.remove(key(&old));
                    l.push(Logged {
                        old,
                        new,
                        action: "inserted",
                        problem: String::new(),
                    });
                    run.object(&object, |o| o.inserted += 1);
                }
                Err(m) => {
                    ids.lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .pending
                        .remove(key(&old));
                    l.push(Logged {
                        old: old.clone(),
                        new: String::new(),
                        action: "failed",
                        problem: m.clone(),
                    });
                    run.object(&object, |o| {
                        o.failed += 1;
                        if o.problems.len() < SHOWN_PROBLEMS {
                            o.problems.push(Problem {
                                id: old,
                                message: m,
                            });
                        }
                    });
                }
            }
        })
    };
    match file_field(object) {
        None => send_collections(run, "POST", items, record).await,
        Some(field) => insert_files(run, object, field, items, members, record).await,
    }
    // Lookups whose new record didn't go in have nothing to set.
    let ids = ids.lock().unwrap_or_else(|e| e.into_inner());
    links.retain(|l| ids.new.contains_key(key(&l.id)));
    links
}

/// Inserts attachments, documents or Salesforce Files one at a time, each with
/// its file from the backup.
async fn insert_files(
    run: &Arc<Run>,
    object: &str,
    field: &'static str,
    items: Vec<(String, Map<String, Value>)>,
    members: &[PathBuf],
    record: Each<String>,
) {
    // Where each record's file is, in the newest backup that has it.
    let paths: Arc<Vec<(PathBuf, HashMap<String, String>)>> = {
        let members = members.to_vec();
        Arc::new(
            tauri::async_runtime::spawn_blocking(move || {
                members
                    .iter()
                    .rev()
                    .map(|m| (m.clone(), file_paths(m)))
                    .collect()
            })
            .await
            .unwrap_or_default(),
        )
    };
    run.update(|s| s.files.total += items.len() as u64);
    let path = format!("{}/sobjects/{object}", run.api);
    let gate = Arc::new(Semaphore::new(SENDING));
    let mut tasks = Vec::new();
    for (old, mut rec) in items {
        let Ok(permit) = gate.clone().acquire_owned().await else {
            break;
        };
        if run.stopped() {
            break;
        }
        let (run, paths, path, record) = (run.clone(), paths.clone(), path.clone(), record.clone());
        tasks.push(tauri::async_runtime::spawn(async move {
            let _permit = permit;
            let k = key(&old).to_owned();
            let bytes =
                tauri::async_runtime::spawn_blocking(move || -> Result<Option<Vec<u8>>, String> {
                    for (backup, list) in paths.iter() {
                        let Some(rel) = list.get(&k) else { continue };
                        let mut files = BackupFiles::open(backup).map_err(|e| e.to_string())?;
                        return files
                            .read(rel, |r| {
                                let mut buf = Vec::new();
                                r.take(MAX_FILE + 1).read_to_end(&mut buf)?;
                                Ok(buf)
                            })
                            .map_err(|e| e.to_string());
                    }
                    Ok(None)
                })
                .await
                .map_err(|e| e.to_string())
                .and_then(|r| r);
            let r = match bytes {
                Ok(Some(b)) if b.len() as u64 > MAX_FILE => Err(format!(
                    "The file is over {} MB: upload it in Salesforce.",
                    MAX_FILE >> 20
                )),
                Ok(Some(b)) => {
                    let size = b.len() as u64;
                    rec.remove("attributes");
                    rec.insert(
                        field.into(),
                        Value::String(base64::engine::general_purpose::STANDARD.encode(&b)),
                    );
                    match send(&*run, "POST", &path, &Value::Object(rec).to_string()).await {
                        Ok(v) => {
                            run.update(|s| s.files.bytes += size);
                            Ok(v.get("id").and_then(Value::as_str).unwrap_or("").to_owned())
                        }
                        Err(e) => Err(clean_error(&e.to_string())),
                    }
                }
                // A document that is only a web address has no file.
                Ok(None) if rec.contains_key("Url") => {
                    rec.remove("attributes");
                    match send(&*run, "POST", &path, &Value::Object(rec).to_string()).await {
                        Ok(v) => Ok(v.get("id").and_then(Value::as_str).unwrap_or("").to_owned()),
                        Err(e) => Err(clean_error(&e.to_string())),
                    }
                }
                Ok(None) => Err("The backup has no copy of its file (files were off).".into()),
                Err(e) => Err(format!("Couldn't read its file in the backup: {e}")),
            };
            run.update(|s| {
                if r.is_ok() {
                    s.files.done += 1;
                } else {
                    s.files.failed += 1;
                }
            });
            record(old, r);
        }));
    }
    for t in tasks {
        let _ = t.await;
    }
}

/// Writes one object's log: every record's old Id, new Id, what was done and
/// any problem.
fn write_log(dir: &Path, object: &str, rows: &[Logged]) -> std::io::Result<()> {
    let mut w = csv::Writer::from_path(dir.join(format!("{object}.csv")))?;
    w.write_record(["Old Id", "New Id", "Action", "Problem"])?;
    for r in rows {
        w.write_record([r.old.as_str(), r.new.as_str(), r.action, r.problem.as_str()])?;
    }
    w.flush()
}

async fn apply_all(run: Arc<Run>, picked: Vec<Choice>, log_dir: PathBuf) {
    let works: HashMap<String, Work> = run
        .work
        .lock()
        .map(|mut w| {
            picked
                .iter()
                .filter_map(|c| w.remove(&c.object).map(|x| (c.object.clone(), x)))
                .collect()
        })
        .unwrap_or_default();
    let members: Vec<PathBuf> = {
        let s = run.snapshot();
        let parent = Path::new(&s.backup)
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_default();
        s.chain.iter().map(|n| parent.join(n)).collect()
    };
    let logs: HashMap<String, Arc<Mutex<Vec<Logged>>>> = picked
        .iter()
        .map(|c| (c.object.clone(), Arc::new(Mutex::new(Vec::new()))))
        .collect();
    let put_back: Vec<String> = picked
        .iter()
        .filter(|c| c.put_back)
        .map(|c| c.object.clone())
        .collect();
    // Recycle Bin records of objects Salesforce doesn't undelete are inserted
    // again, like gone ones.
    let mut works = works;
    for (name, w) in works.iter_mut() {
        if !w.meta.undeletable && w.meta.createable && put_back.contains(name) {
            let bin = std::mem::take(&mut w.bin);
            w.gone_ids.extend(bin.into_iter().map(|(id, _)| id));
        }
    }
    let ids = Arc::new(Mutex::new(Ids::default()));
    {
        let mut i = ids.lock().unwrap_or_else(|e| e.into_inner());
        for (name, w) in &works {
            for g in &w.gone_ids {
                i.missing.insert(key(g).to_owned());
                if picked.iter().any(|c| &c.object == name && c.put_back) {
                    i.pending.insert(key(g).to_owned());
                }
            }
            for (b, _) in &w.bin {
                i.missing.insert(key(b).to_owned());
            }
        }
    }
    let refs: HashMap<String, Vec<String>> = works
        .iter()
        .map(|(n, w)| {
            let mut r: Vec<String> = w
                .meta
                .fields
                .values()
                .flat_map(|f| f.refs.clone())
                .collect();
            r.sort();
            r.dedup();
            (n.clone(), r)
        })
        .collect();
    let order = insert_order(&put_back, &refs);

    // 1. The Recycle Bin: undeleting brings back what was deleted with them too.
    run.update(|s| s.phase = "undelete");
    for name in &order {
        let Some(w) = works.get_mut(name) else {
            continue;
        };
        if run.stopped() || w.bin.is_empty() {
            continue;
        }
        run.object(name, |o| o.state = "applying");
        let mut log = Vec::new();
        let mut i = std::mem::take(&mut *ids.lock().unwrap_or_else(|e| e.into_inner()));
        let emptied = undelete(&run, name, &w.bin, w.meta.createable, &mut log, &mut i).await;
        // Emptied from the Recycle Bin since the compare: inserted with the gone ones.
        for id in &emptied {
            i.pending.insert(key(id).to_owned());
        }
        *ids.lock().unwrap_or_else(|e| e.into_inner()) = i;
        if let Some(l) = logs.get(name) {
            l.lock().unwrap_or_else(|e| e.into_inner()).extend(log);
        }
        if !emptied.is_empty() {
            let n = emptied.len();
            run.object(name, |o| {
                o.message.get_or_insert_with(|| {
                    format!(
                        "{n} {} emptied from the Recycle Bin, so {} inserted again.",
                        if n == 1 { "record was" } else { "records were" },
                        if n == 1 { "it was" } else { "they were" }
                    )
                });
            });
            w.gone_ids.extend(emptied);
        }
    }

    // 2. Records gone for good: inserted again, parents first.
    run.update(|s| s.phase = "insert");
    let mut links: Vec<Link> = Vec::new();
    for name in &order {
        let Some(w) = works.get(name) else { continue };
        if run.stopped() {
            break;
        }
        if w.gone_ids.is_empty() {
            continue;
        }
        run.object(name, |o| o.state = "applying");
        if !w.meta.createable {
            let n = w.gone_ids.len() as u64;
            run.object(name, |o| {
                o.failed += n;
                o.message = Some("Salesforce doesn't let records of this object be created, so gone ones can't be put back.".into());
            });
            continue;
        }
        let log = logs.get(name).cloned().unwrap_or_default();
        links.extend(insert_object(&run, name, w, &members, log, ids.clone()).await);
    }

    // 3. Lookups to records that came back after the record pointing to them.
    if !links.is_empty() && !run.stopped() {
        run.update(|s| s.phase = "links");
        let items: Vec<((), Map<String, Value>)> = {
            let ids = ids.lock().unwrap_or_else(|e| e.into_inner());
            links
                .iter()
                .filter_map(|l| {
                    let me = ids.new.get(key(&l.id))?;
                    let to = ids.new.get(key(&l.old))?;
                    let mut rec = Map::new();
                    rec.insert("attributes".into(), json!({ "type": l.object }));
                    rec.insert("id".into(), Value::String(me.clone()));
                    rec.insert(l.field.clone(), Value::String(to.clone()));
                    Some(((), rec))
                })
                .collect()
        };
        let run2 = run.clone();
        send_collections(
            &run,
            "PATCH",
            items,
            Arc::new(move |_, r| {
                if r.is_ok() {
                    run2.update(|s| s.linked += 1);
                }
            }),
        )
        .await;
    }

    // 4. Changed records: the backup's values again, in the fields picked.
    run.update(|s| s.phase = "update");
    for c in picked.iter().filter(|c| c.roll_back) {
        let Some(w) = works.get(&c.object) else {
            continue;
        };
        if run.stopped() {
            break;
        }
        run.object(&c.object, |o| o.state = "applying");
        let only: Option<HashSet<String>> = c.fields.as_ref().map(|f| f.iter().cloned().collect());
        let items: Vec<(String, Map<String, Value>)> = {
            let ids = ids.lock().unwrap_or_else(|e| e.into_inner());
            w.updates
                .iter()
                .filter_map(|(id, diffs)| {
                    let header: Vec<String> = diffs.iter().map(|(f, _)| f.clone()).collect();
                    let row: Vec<String> = diffs.iter().map(|(_, v)| v.clone()).collect();
                    let mut later = Vec::new();
                    let mut rec = record_json(
                        &c.object,
                        &w.meta,
                        &header,
                        &row,
                        Mode::Update(only.as_ref()),
                        &ids,
                        &mut later,
                    )
                    .ok()?;
                    if rec.len() <= 1 {
                        return None;
                    }
                    rec.insert("id".into(), Value::String(id.clone()));
                    Some((id.clone(), rec))
                })
                .collect()
        };
        let (run2, log, object) = (
            run.clone(),
            logs.get(&c.object).cloned().unwrap_or_default(),
            c.object.clone(),
        );
        send_collections(
            &run,
            "PATCH",
            items,
            Arc::new(move |id: String, r| {
                let mut l = log.lock().unwrap_or_else(|e| e.into_inner());
                match r {
                    Ok(_) => {
                        l.push(Logged {
                            old: id.clone(),
                            new: id,
                            action: "rolled back",
                            problem: String::new(),
                        });
                        run2.object(&object, |o| o.updated += 1);
                    }
                    Err(m) => {
                        l.push(Logged {
                            old: id.clone(),
                            new: String::new(),
                            action: "failed",
                            problem: m.clone(),
                        });
                        run2.object(&object, |o| {
                            o.failed += 1;
                            if o.problems.len() < SHOWN_PROBLEMS {
                                o.problems.push(Problem { id, message: m });
                            }
                        });
                    }
                }
            }),
        )
        .await;
    }

    // 5. The log and the summary.
    run.update(|s| s.phase = "summary");
    for (name, l) in &logs {
        let rows = l.lock().map(|r| r.clone()).unwrap_or_default();
        if !rows.is_empty() {
            let _ = write_log(&log_dir, name, &rows);
        }
    }
    let by_person = run.by_person.load(Ordering::SeqCst);
    run.update(|s| {
        for o in s.objects.iter_mut() {
            match o.state {
                "queued" | "applying" if by_person || s.error.is_some() => {
                    o.state = if o.undeleted + o.inserted + o.updated > 0 {
                        "restored"
                    } else {
                        "skipped"
                    }
                }
                "queued" | "applying" => {
                    o.state = if o.failed > 0 && o.undeleted + o.inserted + o.updated == 0 {
                        "failed"
                    } else {
                        "restored"
                    }
                }
                _ => {}
            }
        }
        s.finished = Some(now());
        s.state = if s.error.is_some() {
            "failed"
        } else if by_person {
            "stopped"
        } else {
            "done"
        };
    });
    let s = run.snapshot();
    let summary = json!({
        "createdBy": "sfDesk restore",
        "target": s.target,
        "backup": s.backup_name,
        "backupsRead": s.chain,
        "started": s.started,
        "finished": s.finished,
        "state": s.state,
        "problem": s.error,
        "lookupsSetAfterwards": s.linked,
        "objects": s.objects.iter().filter(|o| o.put_back || o.roll_back).map(|o| json!({
            "name": o.name,
            "putBack": o.put_back,
            "rolledBack": o.roll_back,
            "undeleted": o.undeleted,
            "inserted": o.inserted,
            "updated": o.updated,
            "failed": o.failed,
            "log": format!("{}.csv", o.name),
        })).collect::<Vec<_>>(),
        "files": { "total": s.files.total, "restored": s.files.done, "failed": s.files.failed, "bytes": s.files.bytes },
    });
    if let Ok(text) = serde_json::to_string_pretty(&summary) {
        let _ = std::fs::write(log_dir.join("restore.json"), text);
    }
}

/// Shows a restore's log folder in Finder or File Explorer.
#[tauri::command]
pub fn restore_reveal(state: State<'_, AppState>) -> R<()> {
    let log = restores(&state)?
        .run
        .as_ref()
        .and_then(|r| r.snapshot().log)
        .ok_or_else(|| invalid("There's no restore log yet."))?;
    tauri_plugin_opener::reveal_item_in_dir(Path::new(&log))
        .map_err(|e| invalid(format!("Couldn't show the folder: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("sfdesk-restore-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn backup(
        dir: &Path,
        name: &str,
        kind: &str,
        started: &str,
        objects: &[(&str, &str, &str)],
    ) -> PathBuf {
        let root = dir.join(name);
        std::fs::create_dir_all(root.join("data")).unwrap();
        let list: Vec<Value> = objects
            .iter()
            .map(|(o, state, csv)| {
                if !csv.is_empty() {
                    std::fs::write(root.join("data").join(format!("{o}.csv")), csv).unwrap();
                }
                // A backup of changes copies only what changed since then.
                let since = (kind == "changes").then_some(started);
                json!({ "name": o, "state": state, "records": csv.lines().count().saturating_sub(1), "changedSince": since })
            })
            .collect();
        std::fs::write(
            root.join("backup.json"),
            json!({ "createdBy": "sfDesk 1.0.0", "org": { "username": "a@x.com", "orgId": "00D000000000001" }, "started": started, "state": "done", "kind": kind, "objects": list }).to_string(),
        )
        .unwrap();
        root
    }

    const A: &str = "001000000000001AAA";
    const B: &str = "001000000000002AAA";
    const C: &str = "001000000000003AAA";
    const D: &str = "001000000000004AAA";

    #[test]
    fn lays_backups_of_changes_over_the_full_one() {
        let dir = scratch("chain");
        let full = format!("Id,Name,IsDeleted\n{A},Acme,false\n{B},Beta,false\n{C},Gamma,false\n");
        backup(
            &dir,
            "x backup 1",
            "full",
            "2026-12-10T02:00:00Z",
            &[("Account", "done", &full)],
        );
        // B renamed, C deleted, D created; a new column appeared.
        let ch1 = format!("Id,Name,IsDeleted,Rating\n{B},Beta 2,false,Hot\n{C},Gamma,true,\n");
        backup(
            &dir,
            "x backup 2",
            "changes",
            "2026-12-11T02:00:00Z",
            &[("Account", "done", &ch1)],
        );
        let ch2 = format!("Id,Name,IsDeleted\n{D},Delta,false\n");
        let last = backup(
            &dir,
            "x backup 3",
            "changes",
            "2026-12-12T02:00:00Z",
            &[("Account", "done", &ch2)],
        );
        // A later backup isn't part of it.
        backup(
            &dir,
            "x backup 4",
            "changes",
            "2026-12-13T02:00:00Z",
            &[(
                "Account",
                "done",
                &format!("Id,Name,IsDeleted\n{A},Gone,true\n"),
            )],
        );

        let (members, whole) = chain(&last).unwrap();
        assert!(whole);
        assert_eq!(
            members.iter().map(|m| m.name.as_str()).collect::<Vec<_>>(),
            ["x backup 1", "x backup 2", "x backup 3"]
        );
        assert_eq!(
            source_objects(&members),
            vec![("Account".to_owned(), Some(3))]
        );

        let mut rows = Vec::new();
        let mut header = Vec::new();
        assert!(effective_rows(&members, "Account", |h, r| {
            header = h.to_vec();
            rows.push(r.to_vec());
        })
        .unwrap());
        let name = col(&header, "Name").unwrap();
        let got: Vec<(String, String)> = rows
            .iter()
            .map(|r| (r[0].clone(), r[name].clone()))
            .collect();
        assert_eq!(
            got,
            vec![
                (A.into(), "Acme".into()),
                (B.into(), "Beta 2".into()),
                (D.into(), "Delta".into())
            ]
        );
        assert!(header.contains(&"Rating".to_owned()));
        let rating = col(&header, "Rating").unwrap();
        assert_eq!(rows[1][rating], "Hot");
        assert_eq!(rows[0][rating], "");

        // Without a full backup before it, only what the changes saw.
        let lone = scratch("lone");
        let only = backup(
            &lone,
            "y backup 1",
            "changes",
            "2026-12-11T02:00:00Z",
            &[("Account", "done", &ch1)],
        );
        let (members, whole) = chain(&only).unwrap();
        assert!(!whole);
        let mut n = 0;
        assert!(!effective_rows(&members, "Account", |_, _| n += 1).unwrap());
        assert_eq!(n, 1);
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&lone);
    }

    #[test]
    fn a_whole_copy_in_a_backup_of_changes_starts_again() {
        let dir = scratch("whole");
        let full = format!("Id,Name\n{A},Acme\n{B},Beta\n{C},Gamma\n");
        backup(
            &dir,
            "z backup 1",
            "full",
            "2026-12-10T02:00:00Z",
            &[("Vote", "done", &full)],
        );
        // No change date: the backup of changes copied it whole, without C, which
        // was deleted since. Nothing says so but its absence.
        let whole = format!("Id,Name\n{A},Acme\n{B},Beta 2\n");
        let last = backup(
            &dir,
            "z backup 2",
            "changes",
            "2026-12-11T02:00:00Z",
            &[("Vote", "done", &whole)],
        );
        let json_path = last.join("backup.json");
        let mut m: Value =
            serde_json::from_str(&std::fs::read_to_string(&json_path).unwrap()).unwrap();
        m["objects"][0]["changedSince"] = Value::Null;
        std::fs::write(&json_path, m.to_string()).unwrap();
        let (members, _) = chain(&last).unwrap();
        let mut got = Vec::new();
        assert!(effective_rows(&members, "Vote", |h, r| {
            got.push(r[col(h, "Name").unwrap()].clone());
        })
        .unwrap());
        assert_eq!(got, ["Acme", "Beta 2"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn leaves_out_backups_of_another_org() {
        let dir = scratch("other-org");
        let full = format!("Id,Name,IsDeleted\n{A},Acme,false\n");
        let first = backup(
            &dir,
            "o backup 1",
            "full",
            "2026-12-10T02:00:00Z",
            &[("Account", "done", &full)],
        );
        let ch = format!("Id,Name,IsDeleted\n{B},Beta,false\n");
        let last = backup(
            &dir,
            "o backup 2",
            "changes",
            "2026-12-11T02:00:00Z",
            &[("Account", "done", &ch)],
        );
        // The sandbox was refreshed in between: same username, another org.
        let json_path = first.join("backup.json");
        let mut m: Value =
            serde_json::from_str(&std::fs::read_to_string(&json_path).unwrap()).unwrap();
        m["org"]["orgId"] = json!("00D000000000009");
        std::fs::write(&json_path, m.to_string()).unwrap();
        let (members, whole) = chain(&last).unwrap();
        assert!(!whole);
        assert_eq!(members.len(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn describe() -> Value {
        json!({
            "label": "Account", "createable": true, "updateable": true, "undeletable": true,
            "fields": [
                { "name": "Id", "type": "id", "createable": false, "updateable": false, "nillable": false },
                { "name": "Name", "label": "Account Name", "type": "string", "createable": true, "updateable": true, "nillable": false },
                { "name": "Rating", "label": "Rating", "type": "picklist", "createable": true, "updateable": true, "nillable": true },
                { "name": "NumberOfEmployees", "label": "Employees", "type": "int", "createable": true, "updateable": true, "nillable": true },
                { "name": "ParentId", "label": "Parent Account", "type": "reference", "referenceTo": ["Account"], "createable": true, "updateable": true, "nillable": true },
                { "name": "IsDeleted", "type": "boolean", "createable": false, "updateable": false, "nillable": false },
                { "name": "SystemModstamp", "type": "datetime", "createable": false, "updateable": false, "nillable": false },
                { "name": "Score__c", "label": "Score", "type": "double", "calculated": true, "createable": false, "updateable": false, "nillable": true }
            ]
        })
    }

    #[test]
    fn compares_a_backup_with_the_org() {
        let dir = scratch("compare");
        let full = format!(
            "Id,Name,Rating,NumberOfEmployees,ParentId,IsDeleted,SystemModstamp,Score__c\n\
             {A},Acme,Hot,10,,false,2026-12-01T00:00:00.000Z,1\n\
             {B},Beta,Warm,20,{A},false,2026-12-01T00:00:00.000Z,2\n\
             {C},Gamma,,30,,false,2026-12-01T00:00:00.000Z,3\n\
             {D},Delta,,40,,false,2026-12-01T00:00:00.000Z,4\n"
        );
        let last = backup(
            &dir,
            "x backup 1",
            "full",
            "2026-12-10T02:00:00Z",
            &[("Account", "done", &full)],
        );
        let (members, _) = chain(&last).unwrap();
        // Now: A the same, B changed (Rating, employees 20.0 is the same), C in
        // the Recycle Bin, D gone, E new.
        let now = dir.join("now.csv");
        std::fs::write(
            &now,
            format!(
                "Id,Name,Rating,NumberOfEmployees,ParentId,IsDeleted,SystemModstamp,Score__c\n\
                 {A},Acme,Hot,10,,false,2026-12-01T00:00:00.000Z,9\n\
                 {B},Beta,Cold,20.0,{A},false,2026-12-12T00:00:00.000Z,2\n\
                 {C},Gamma,,30,,true,2026-12-12T00:00:00.000Z,3\n\
                 001000000000005AAA,Epsilon,,1,,false,2026-12-12T00:00:00.000Z,0\n"
            ),
        )
        .unwrap();
        let work_dir = dir.join("work");
        std::fs::create_dir_all(&work_dir).unwrap();
        let (found, work) = compare_files(
            &members,
            "Account",
            meta(&describe()),
            &now,
            &work_dir,
            &|| false,
        )
        .unwrap();
        assert_eq!(
            (
                found.in_backup,
                found.same,
                found.changed,
                found.bin,
                found.gone,
                found.added
            ),
            (4, 1, 1, 1, 1, 1)
        );
        assert_eq!(found.fields, vec![("Rating".to_owned(), 1)]);
        assert_eq!(
            work.updates,
            vec![(B.to_owned(), vec![("Rating".to_owned(), "Warm".to_owned())])]
        );
        assert_eq!(work.bin, vec![(C.to_owned(), C.to_owned())]);
        assert_eq!(work.gone_ids, vec![D.to_owned()]);
        let gone = std::fs::read_to_string(work.gone.as_ref().unwrap()).unwrap();
        // Recycle Bin records are in it too, for objects Salesforce won't undelete.
        let lines: Vec<&str> = gone.lines().collect();
        assert_eq!(lines.len(), 3);
        assert!(lines[1].starts_with(C) && lines[2].starts_with(D));

        // The gone record as JSON to insert: only fields Salesforce takes.
        let header = work.header.clone();
        let row: Vec<String> = lines[2].split(',').map(str::to_owned).collect();
        let mut later = Vec::new();
        let rec = record_json(
            "Account",
            &work.meta,
            &header,
            &row,
            Mode::Insert,
            &Ids::default(),
            &mut later,
        )
        .unwrap();
        assert_eq!(
            Value::Object(rec),
            json!({ "attributes": { "type": "Account" }, "Name": "Delta", "NumberOfEmployees": 40 })
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn points_lookups_at_restored_records() {
        let m = meta(&describe());
        let header: Vec<String> = ["Id", "Name", "ParentId"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        let row = |parent: &str| vec![B.to_owned(), "Beta".to_owned(), parent.to_owned()];
        let mut ids = Ids::default();
        ids.new
            .insert(key(A).to_owned(), "001NEW000000001AAA".into());
        let mut later = Vec::new();
        let rec = record_json(
            "Account",
            &m,
            &header,
            &row(A),
            Mode::Insert,
            &ids,
            &mut later,
        )
        .unwrap();
        assert_eq!(rec["ParentId"], "001NEW000000001AAA");
        // Still to come: left out now, set afterwards.
        ids.pending.insert(key(C).to_owned());
        let rec = record_json(
            "Account",
            &m,
            &header,
            &row(C),
            Mode::Insert,
            &ids,
            &mut later,
        )
        .unwrap();
        assert!(!rec.contains_key("ParentId"));
        assert_eq!(later, vec![("ParentId".to_owned(), C.to_owned())]);
        // Not in the org and not coming back: left out.
        ids.missing.insert(key(D).to_owned());
        let rec = record_json(
            "Account",
            &m,
            &header,
            &row(D),
            Mode::Insert,
            &ids,
            &mut Vec::new(),
        )
        .unwrap();
        assert!(!rec.contains_key("ParentId"));
        // An update blanks it instead, and only the fields picked go.
        let only: HashSet<String> = ["ParentId".to_owned()].into();
        let rec = record_json(
            "Account",
            &m,
            &header,
            &row(D),
            Mode::Update(Some(&only)),
            &ids,
            &mut Vec::new(),
        )
        .unwrap();
        assert_eq!(
            Value::Object(rec),
            json!({ "attributes": { "type": "Account" }, "ParentId": null })
        );
    }

    /// With "Set Audit Fields upon Record Creation", Salesforce makes the audit
    /// fields createable, and records put back keep who made them and when.
    #[test]
    fn keeps_created_by_when_the_user_may_set_audit_fields() {
        let audit = |createable: bool| {
            let mut d = describe();
            let fields = d["fields"].as_array_mut().unwrap();
            for (name, kind) in [
                ("CreatedDate", "datetime"),
                ("CreatedById", "reference"),
                ("LastModifiedDate", "datetime"),
                ("LastModifiedById", "reference"),
            ] {
                fields.push(json!({ "name": name, "type": kind, "referenceTo": ["User"], "createable": createable, "updateable": false, "nillable": false }));
            }
            meta(&d)
        };
        let header: Vec<String> = [
            "Id",
            "Name",
            "CreatedDate",
            "CreatedById",
            "LastModifiedDate",
            "LastModifiedById",
            "SystemModstamp",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        let user = "005000000000001AAA";
        let row: Vec<String> = [
            D,
            "Delta",
            "2024-03-01T09:00:00.000Z",
            user,
            "2025-01-02T10:00:00.000Z",
            user,
            "2025-01-02T10:00:00.000Z",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        let insert = |m: &Meta| {
            record_json(
                "Account",
                m,
                &header,
                &row,
                Mode::Insert,
                &Ids::default(),
                &mut Vec::new(),
            )
            .unwrap()
        };
        let allowed = audit(true);
        assert!(allowed.keeps_created());
        assert_eq!(
            Value::Object(insert(&allowed)),
            json!({
                "attributes": { "type": "Account" },
                "Name": "Delta",
                "CreatedDate": "2024-03-01T09:00:00.000Z",
                "CreatedById": user,
                "LastModifiedDate": "2025-01-02T10:00:00.000Z",
                "LastModifiedById": user,
            })
        );
        // Without the permission they aren't createable, and nothing is sent.
        let not = audit(false);
        assert!(!not.keeps_created());
        assert!(!meta(&describe()).keeps_created());
        assert_eq!(
            Value::Object(insert(&not)),
            json!({ "attributes": { "type": "Account" }, "Name": "Delta" })
        );
        // A roll back never writes them: they aren't updateable.
        let rec = record_json(
            "Account",
            &allowed,
            &header,
            &row,
            Mode::Update(None),
            &Ids::default(),
            &mut Vec::new(),
        )
        .unwrap();
        assert!(!rec.contains_key("CreatedDate") && !rec.contains_key("LastModifiedById"));
    }

    #[test]
    fn orders_parents_first() {
        let refs: HashMap<String, Vec<String>> = [
            (
                "Contact".to_owned(),
                vec!["Account".to_owned(), "Contact".to_owned()],
            ),
            (
                "Opportunity".to_owned(),
                vec!["Account".to_owned(), "Contact".to_owned()],
            ),
            (
                "Account".to_owned(),
                vec!["Account".to_owned(), "User".to_owned()],
            ),
            ("A__c".to_owned(), vec!["B__c".to_owned()]),
            ("B__c".to_owned(), vec!["A__c".to_owned()]),
        ]
        .into();
        let names: Vec<String> = ["Opportunity", "Contact", "Account"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        assert_eq!(
            insert_order(&names, &refs),
            ["Account", "Contact", "Opportunity"]
        );
        let loop_: Vec<String> = ["A__c", "B__c"].iter().map(|s| s.to_string()).collect();
        assert_eq!(insert_order(&loop_, &refs).len(), 2);
    }

    #[test]
    fn reads_salesforce_answers() {
        let body = json!([
            { "id": "001A", "success": true, "errors": [] },
            { "success": false, "errors": [{ "statusCode": "REQUIRED_FIELD_MISSING", "message": "Required fields are missing: [Name]", "fields": ["Name"] }] }
        ]);
        let r = collection_results(&body, 3);
        assert_eq!(r[0], Ok("001A".to_owned()));
        assert!(r[1]
            .as_ref()
            .unwrap_err()
            .contains("Required fields are missing"));
        assert!(r[2].is_err());
        assert_eq!(json_value("boolean", "true"), json!(true));
        assert_eq!(json_value("int", "20.0"), json!(20));
        assert_eq!(json_value("currency", "12.5"), json!(12.5));
        assert_eq!(json_value("string", "007"), json!("007"));
        assert!(same_value("int", "20", "20.0"));
        assert!(same_value(
            "datetime",
            "2026-12-01T00:00:00.000Z",
            "2026-12-01T00:00:00Z"
        ));
        assert!(!same_value("string", "a", "A"));
        assert!(same_value(
            "datetime",
            "2026-12-01T00:00:00.000Z",
            "2026-12-01T00:00:00.000+0000"
        ));
        assert!(
            stamp("2026-12-12T00:00:00.000+0000").unwrap()
                > stamp("2026-12-01T00:00:00.000Z").unwrap()
        );
        let apex = undelete_apex(&[A.to_owned(), "bad' id".to_owned()]);
        assert!(apex.starts_with(&format!("List<Id> sfdeskIds = new List<Id>{{'{A}'}};\n")));
        assert!(apex.contains("Database.undelete(sfdeskIds, false)"));
        assert!(!apex.contains("bad"));
        assert!(apex.ends_with(&format!(
            "System.debug(LoggingLevel.ERROR, '{UNDELETE_MARK}' + JSON.serialize(sfdeskFailed));\n"
        )));
    }

    /// Records emptied from the Recycle Bin still look deleted to queryAll for a
    /// while (seen on a sandbox: 9 minutes on), so the undelete is the first to
    /// know, and they're inserted again.
    #[test]
    fn reads_why_records_werent_undeleted() {
        let logs = format!(
            "68.0 APEX_CODE,DEBUG\n\
             02:10:00.1 (1)|USER_DEBUG|[9]|ERROR|sfDesk undelete: {{\"{A}\":\"UNDELETE_FAILED: Entity is not in the recycle bin\",\"{B}\":\"FIELD_CUSTOM_VALIDATION_EXCEPTION: Name is taken\"}}\n\
             02:10:00.2 (2)|CODE_UNIT_FINISHED|execute_anonymous_apex\n"
        );
        let f = undelete_failures(&logs).unwrap();
        assert_eq!(f.len(), 2);
        assert!(not_in_bin(&f[key(A)]));
        assert!(!not_in_bin(&f[key(B)]));
        assert!(not_in_bin("ENTITY_IS_DELETED: entity is deleted"));
        assert!(undelete_failures("no debug line").is_none());
        assert_eq!(
            undelete_failures("|USER_DEBUG|[9]|ERROR|sfDesk undelete: {}").map(|f| f.len()),
            Some(0)
        );
    }
}
