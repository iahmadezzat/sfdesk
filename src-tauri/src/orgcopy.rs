//! Copying records from one org to another of the same family: a sandbox and its
//! production org, in either direction, or two sandboxes. The Copy tab of the
//! Import & Export page.
//!
//! Two jobs in the background, each followed by the page with `copy_status`:
//!
//! 1. `copy_check` (only reads): the records picked in the source and the records
//!    they point to, and which of them the target has already. A record is the
//!    same one when the target has its Id (a sandbox keeps production's), when an
//!    earlier copy made it (sfDesk remembers which record became which), or when a
//!    unique field says so. The rest are new.
//! 2. `copy_start`, with the person's choices: new records go in, parents first,
//!    with lookups pointed at the target's records. Lookups in a loop are set once
//!    everything is in. Records already there are updated only when asked.
//!
//! Users, queues, record types and the like are never copied: lookups to them
//! point at the target's own (see `orgcopy_rules`).
//!
//! Production orgs, and orgs that can't be checked, ask before anything is
//! written (see `guard`).

use crate::backup::{
    batch, encode, group, invalid, is_id, needs_sign_in, new_folder, now, post_args, until_stopped,
    version, BATCH_TIME,
};
use crate::commands::{args, get_sf, join_err, org_class, AppState, TempFile, R};
use crate::dataio::{clean_error, rest_body};
use crate::orgcopy_rules::{
    changed_record, copied, copy_order, differences, fields, filled_in, follows_standard, id_of,
    identity_fields, links_name, lookup_label, made_by_salesforce, match_by, new_record, quoted,
    read_links, same_record, same_username, setup_keys, status_after, text, truthy,
    username_condition, Emails, Ids, New, Rec, Rules, To,
};
use crate::orginfo::data_api;
use crate::restore::{key, meta, send_collections, Each, FieldCount, Meta, Problem, Writer};
use crate::sf::{self, Sf, SfError};
use chrono::Local;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{hash_map::Entry, HashMap, HashSet};
use std::fs::File;
use std::future::Future;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use tauri::{AppHandle, State};
use tokio::sync::{watch, Semaphore};

/// Most records one copy takes, the ones they point to included. They're kept in
/// memory between the check and the copy, and a Developer sandbox holds about
/// twice this many in all.
pub const MAX_RECORDS: usize = 50_000;
/// Requests at a time while reading.
const READING: usize = 3;
/// Records read in one request (Salesforce allows 2,000), queries in one batch,
/// and Ids in one query, whose text has to fit in a URL.
pub(crate) const RETRIEVE: usize = 1000;
pub(crate) const QUERIES: usize = 25;
pub(crate) const IDS: usize = 300;
/// Values looked for in one query, and the longest condition a person can write.
const VALUES: usize = 60;
/// Queries of more than a page followed at once. Salesforce keeps a person's last
/// 10 and forgets the others, and they may have some of their own open.
const OPEN: usize = 5;
const MAX_CONDITION: usize = 10_000;
/// Most objects picked, and how many rounds of parents of parents are followed.
const MAX_NODES: usize = 60;
const MAX_ROUNDS: usize = 25;
/// Problems listed per object on the page; the log has all of them.
const SHOWN_PROBLEMS: usize = 30;
/// Salesforce counts about 2 KB of storage for a record.
const RECORD_KB: u64 = 2;

// ---------------------------------------------------------------------------
// What the person asks for
// ---------------------------------------------------------------------------

/// One object of the copy. The first is the main one; the others are the records
/// whose `field` points to the records of the object at `parent`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Node {
    pub object: String,
    #[serde(default)]
    pub field: Option<String>,
    #[serde(default)]
    pub parent: Option<usize>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckInput {
    pub from: String,
    pub from_name: String,
    pub to: String,
    pub to_name: String,
    pub nodes: Vec<Node>,
    /// A SOQL condition on the main object, and the most records to take, newest
    /// first.
    #[serde(default)]
    pub condition: String,
    #[serde(default)]
    pub limit: Option<u32>,
    /// Bring the records that the copied ones point to when the target doesn't
    /// have them. Without it only the ones a record can't do without come.
    #[serde(default)]
    pub parents: bool,
    /// Put ".invalid" after email addresses.
    #[serde(default)]
    pub emails_off: bool,
    /// For tests on one org: lets both ends be the same one, and takes none of its
    /// records for the copied ones.
    #[serde(skip)]
    pub same_org: bool,
    #[serde(skip)]
    pub as_new: bool,
    /// Also for tests: something smaller than MAX_RECORDS.
    #[serde(skip)]
    pub most: Option<usize>,
}

/// The main object's condition, without a WHERE in front.
fn condition(raw: &str) -> R<String> {
    let c = raw.trim();
    let c = match c.get(..6) {
        Some(w) if w.eq_ignore_ascii_case("where ") => c[6..].trim(),
        _ => c,
    };
    if c.is_empty() {
        return Ok(String::new());
    }
    if c.len() > MAX_CONDITION {
        return Err(invalid(
            "That condition is too long. Keep it under 10,000 characters.",
        ));
    }
    let q = sf::check_soql(&format!("SELECT Id FROM X WHERE ({c})"))?;
    Ok(q["SELECT Id FROM X WHERE ".len()..].to_owned())
}

/// The nodes, checked: known names, and parents before their children.
fn check_nodes(nodes: &[Node]) -> R<Vec<Node>> {
    if nodes.is_empty() {
        return Err(invalid("Pick an object to copy."));
    }
    if nodes.len() > MAX_NODES {
        return Err(invalid(format!(
            "Pick up to {MAX_NODES} objects for one copy."
        )));
    }
    nodes
        .iter()
        .enumerate()
        .map(|(i, n)| {
            let object = sf::check_api_name(&n.object)?;
            if !copied(&object) {
                return Err(invalid(format!("sfDesk doesn't copy {object} records.")));
            }
            if i == 0 {
                return Ok(Node {
                    object,
                    field: None,
                    parent: None,
                });
            }
            let field = crate::records::check_field(n.field.as_deref().unwrap_or(""))?;
            let parent = n
                .parent
                .filter(|p| *p < i)
                .ok_or_else(|| invalid("Pick the objects again."))?;
            Ok(Node {
                object,
                field: Some(field),
                parent: Some(parent),
            })
        })
        .collect()
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

/// Lookups that will be empty, or owned by the person copying.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Blank {
    pub field: String,
    pub label: String,
    /// The objects the lookup points to.
    pub objects: Vec<String>,
    pub count: u64,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ObjectStatus {
    pub name: String,
    pub label: String,
    /// Whether the person picked it, rather than it coming with others that
    /// point to it.
    pub picked: bool,
    /// Checking: reading, ready or failed. Copying: queued, copying, done,
    /// failed, skipped (stopped first) or left (not picked).
    pub state: &'static str,
    pub message: Option<String>,
    pub records: u64,
    /// New to the target; there already and the same; there with other values.
    pub fresh: u64,
    /// New ones Salesforce makes itself when others go in.
    pub made: u64,
    pub same: u64,
    pub differs: u64,
    /// How the ones already there were found: by Id, from an earlier copy, by a
    /// unique field.
    pub by_id: u64,
    pub by_copy: u64,
    pub by_field: u64,
    /// Fields that differ, most first.
    pub fields: Vec<FieldCount>,
    /// Custom fields the target can't take.
    pub missing_fields: Vec<String>,
    pub blank: Vec<Blank>,
    /// New records that can't go in: a lookup they need has no record.
    pub blocked: u64,
    pub blocked_why: Option<String>,
    pub can_insert: bool,
    pub can_update: bool,
    /// New records keep the source's Created By and Created Date.
    pub keeps_created: bool,
    /// What copying does, and what it did.
    pub copy: bool,
    pub update: bool,
    pub inserted: u64,
    pub updated: u64,
    pub failed: u64,
    /// Records that are in, but without something: a lookup to a record that
    /// failed, or a status.
    pub partly: u64,
    pub problems: Vec<Problem>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Storage {
    pub needed_mb: u64,
    pub free_mb: u64,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub id: u64,
    pub from: String,
    pub from_name: String,
    pub to: String,
    pub to_name: String,
    /// checking, checked, copying, done, stopped or failed.
    pub state: &'static str,
    /// describe, read, parents, compare; insert, links, update or summary.
    pub phase: &'static str,
    pub started: String,
    pub finished: Option<String>,
    pub error: Option<String>,
    /// The org to sign in to again: from or to.
    pub sign_in: Option<&'static str>,
    pub objects: Vec<ObjectStatus>,
    /// Records read so far, while checking.
    pub read: u64,
    pub emails_off: bool,
    pub storage: Option<Storage>,
    /// Lookups set once the records they point to were in.
    pub linked: u64,
    /// The log folder, once copying started.
    pub log: Option<String>,
}

/// One of the two orgs.
#[derive(Clone)]
struct Side {
    target: String,
    api: String,
    org_id: String,
    sandbox: bool,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Org {
    From,
    To,
}

pub struct Run {
    status: Mutex<Status>,
    stop: watch::Sender<bool>,
    by_person: AtomicBool,
    book: Mutex<Option<Book>>,
    sf: Sf,
    from: Side,
    to: Side,
    /// Where the log folder goes, and the file of copied records.
    logs: PathBuf,
    links: PathBuf,
    links_forward: bool,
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

    fn side(&self, org: Org) -> &Side {
        match org {
            Org::From => &self.from,
            Org::To => &self.to,
        }
    }

    /// Ends the run on an error.
    fn fail(&self, e: &SfError, org: Option<Org>) {
        if matches!(e, SfError::Cancelled) {
            return;
        }
        let m = match e {
            SfError::Command { message, .. } => clean_error(message),
            e => e.to_string(),
        };
        let sign_in = needs_sign_in(&format!("{m} {e:?}"));
        self.update(|s| {
            if s.error.is_none() {
                s.error = Some(m);
                s.sign_in = org.filter(|_| sign_in).map(|o| match o {
                    Org::From => "from",
                    Org::To => "to",
                });
            }
        });
        self.stop.send_replace(true);
    }
}

impl Writer for Run {
    fn sf(&self) -> &Sf {
        &self.sf
    }

    fn api(&self) -> &str {
        &self.to.api
    }

    fn org(&self) -> String {
        self.to.target.clone()
    }

    fn stop(&self) -> &watch::Sender<bool> {
        &self.stop
    }

    fn halt(&self, message: String, sign_in: bool) {
        self.update(|s| {
            if s.error.is_none() {
                s.error = Some(message);
                s.sign_in = sign_in.then_some("to");
            }
        });
        self.stop.send_replace(true);
    }
}

#[derive(Default)]
pub struct CopyState {
    pub(crate) run: Option<Arc<Run>>,
    started: u64,
    /// A check or a copy is starting (between its checks and its run).
    starting: bool,
}

/// Holds the slot while a check or a copy starts, so two can't pass at once.
struct Starting<'a>(&'a AppState);

impl Drop for Starting<'_> {
    fn drop(&mut self) {
        if let Ok(mut c) = copies(self.0) {
            c.starting = false;
        }
    }
}

fn reserve(state: &AppState) -> R<Starting<'_>> {
    let mut c = copies(state)?;
    if c.starting || c.run.as_ref().is_some_and(|run| busy(&run.snapshot())) {
        return Err(invalid(
            "A copy is already running. Wait for it, or stop it.",
        ));
    }
    c.starting = true;
    Ok(Starting(state))
}

fn copies(state: &AppState) -> R<std::sync::MutexGuard<'_, CopyState>> {
    state.copy.lock().map_err(join_err)
}

fn busy(s: &Status) -> bool {
    matches!(s.state, "checking" | "copying")
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

/// Starts reading what a copy would do. Changes nothing.
#[tauri::command]
pub async fn copy_check(
    app: AppHandle,
    state: State<'_, AppState>,
    input: CheckInput,
) -> R<Status> {
    use tauri::Manager;
    let logs = app
        .path()
        .download_dir()
        .map_err(|_| invalid("Couldn't find your Downloads folder."))?;
    check_start(&state, input, logs).await
}

/// One org of the copy, asked who it is.
async fn side(state: &AppState, s: &Sf, target: &str, name: &str) -> R<Side> {
    let class = org_class(state, s, target).await?;
    let org_id = class.org_id.ok_or_else(|| {
        invalid(format!(
            "{name} didn't say which org it is, so sfDesk can't copy with it. Check its connection, and that you can see its Company Information."
        ))
    })?;
    Ok(Side {
        target: target.to_owned(),
        api: data_api(s, target).await,
        org_id,
        sandbox: class.sandbox,
    })
}

pub(crate) async fn check_start(state: &AppState, input: CheckInput, logs: PathBuf) -> R<Status> {
    let (from, to) = (sf::check_target(&input.from)?, sf::check_target(&input.to)?);
    let nodes = check_nodes(&input.nodes)?;
    let condition = condition(&input.condition)?;
    let limit = input.limit.filter(|n| *n > 0);
    let _slot = reserve(state)?;
    let name = |n: &str, t: &str| -> String {
        let n = n.trim();
        if n.is_empty() { t } else { n }.chars().take(80).collect()
    };
    let (from_name, to_name) = (name(&input.from_name, &from), name(&input.to_name, &to));
    let s = get_sf(state).await?;
    let from = side(state, &s, &from, &from_name).await?;
    let to = side(state, &s, &to, &to_name).await?;
    if key(&from.org_id) == key(&to.org_id) && !input.same_org {
        return Err(invalid(
            "Both connections are the same org. Pick another one to copy to.",
        ));
    }
    let (file, links_forward) = links_name(&from.org_id, &to.org_id);
    let id = {
        let mut c = copies(state)?;
        c.started += 1;
        c.started
    };
    let status = Status {
        id,
        from: from.target.clone(),
        from_name,
        to: to.target.clone(),
        to_name,
        state: "checking",
        phase: "describe",
        started: now(),
        // Only a sandbox's addresses are switched off, whatever the page asks:
        // production's have to work.
        emails_off: input.emails_off && to.sandbox,
        ..Status::default()
    };
    let run = Arc::new(Run {
        status: Mutex::new(status),
        stop: watch::channel(false).0,
        by_person: AtomicBool::new(false),
        book: Mutex::new(None),
        sf: s,
        from,
        to,
        logs,
        links: state.dir.join("copied-records").join(file),
        links_forward,
    });
    copies(state)?.run = Some(run.clone());
    let snapshot = run.snapshot();
    let ask = Ask {
        nodes,
        condition,
        limit,
        parents: input.parents,
        as_new: input.as_new,
        most: input.most.unwrap_or(MAX_RECORDS),
    };
    tauri::async_runtime::spawn(check(run, ask));
    Ok(snapshot)
}

/// The copy checking or copying, or the last one.
#[tauri::command]
pub fn copy_status(state: State<'_, AppState>) -> R<Option<Status>> {
    status_of(&state)
}

pub(crate) fn status_of(state: &AppState) -> R<Option<Status>> {
    Ok(copies(state)?.run.as_ref().map(|r| r.snapshot()))
}

/// Stops checking or copying. Records already in the target stay, and the log
/// says which they are.
#[tauri::command]
pub fn copy_stop(state: State<'_, AppState>) -> R<()> {
    stop(&state)
}

pub(crate) fn stop(state: &AppState) -> R<()> {
    if let Some(run) = copies(state)?.run.clone() {
        if busy(&run.snapshot()) {
            run.by_person.store(true, Ordering::SeqCst);
            run.stop.send_replace(true);
        }
    }
    Ok(())
}

/// Puts the last copy away, so the page starts again.
#[tauri::command]
pub fn copy_clear(state: State<'_, AppState>) -> R<()> {
    let mut c = copies(&state)?;
    if c.run.as_ref().is_some_and(|run| busy(&run.snapshot())) {
        return Err(invalid("The copy is still running. Stop it first."));
    }
    c.run = None;
    Ok(())
}

/// Shows a copy's log folder in Finder or File Explorer.
#[tauri::command]
pub fn copy_reveal(state: State<'_, AppState>) -> R<()> {
    let log = copies(&state)?
        .run
        .as_ref()
        .and_then(|r| r.snapshot().log)
        .ok_or_else(|| invalid("There's no log yet."))?;
    tauri_plugin_opener::reveal_item_in_dir(Path::new(&log))
        .map_err(|e| invalid(format!("Couldn't show the folder: {e}")))
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Choice {
    pub object: String,
    /// Insert the records the target doesn't have.
    #[serde(default)]
    pub copy: bool,
    /// Update the ones it has with other values.
    #[serde(default)]
    pub update: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartInput {
    pub id: u64,
    pub choices: Vec<Choice>,
    #[serde(default)]
    pub confirmed: Option<String>,
}

/// Copies what was checked, as chosen. Into a production org, or one that can't be
/// checked, only once `confirmed` names it.
#[tauri::command]
pub async fn copy_start(state: State<'_, AppState>, input: StartInput) -> R<Status> {
    start(&state, input).await
}

pub(crate) async fn start(state: &AppState, input: StartInput) -> R<Status> {
    let _slot = reserve(state)?;
    let run = copies(state)?
        .run
        .clone()
        .filter(|r| r.snapshot().id == input.id)
        .ok_or_else(|| invalid("Check again: that check isn't there any more."))?;
    let snap = run.snapshot();
    if snap.state != "checked" {
        return Err(invalid("Check again before copying."));
    }
    let picked: Vec<Choice> = input
        .choices
        .into_iter()
        .filter_map(|c| {
            let o = snap
                .objects
                .iter()
                .find(|o| o.name == c.object && o.state == "ready")?;
            let copy = c.copy && o.fresh > 0 && o.can_insert;
            let update = c.update && o.differs > 0 && o.can_update;
            (copy || update).then_some(Choice { copy, update, ..c })
        })
        .collect();
    if picked.is_empty() {
        return Err(invalid("Pick something to copy."));
    }
    let org = org_class(state, &run.sf, &snap.to).await?;
    if !org.allows(&snap.to, input.confirmed.as_deref()) {
        let confirm = org.key(&snap.to);
        return Err(SfError::Production { org, confirm });
    }
    // Without it, nobody would know later which record became which. Inside one
    // org (only tests do that) there's nothing to remember.
    let links = if key(&run.from.org_id) == key(&run.to.org_id) {
        None
    } else {
        Some(open_links(&run.links).map_err(|e| {
            invalid(format!(
                "Couldn't open the list of copied records ({}), so nothing was copied: {e}",
                run.links.display()
            ))
        })?)
    };
    let log = new_folder(&run.logs, &log_name(&snap.from_name, &snap.to_name))?;
    let book = run
        .book
        .lock()
        .map_err(join_err)?
        .take()
        .ok_or_else(|| invalid("Check again before copying."))?;
    let out = Out {
        ids: Mutex::default(),
        refused: Mutex::default(),
        dir: log.clone(),
        logs: Mutex::default(),
        links: Mutex::new(links),
    };
    run.stop.send_replace(false);
    run.update(|s| {
        s.state = "copying";
        s.phase = "insert";
        s.started = now();
        s.finished = None;
        s.log = Some(log.to_string_lossy().into_owned());
        for o in s.objects.iter_mut() {
            if let Some(c) = picked.iter().find(|c| c.object == o.name) {
                (o.copy, o.update, o.state) = (c.copy, c.update, "queued");
            } else if o.state == "ready" {
                o.state = "left";
            }
        }
    });
    let snapshot = run.snapshot();
    tauri::async_runtime::spawn(copy(run, book, picked, out));
    Ok(snapshot)
}

/// The log folder's name: "acme-prod to acme-uat copy 2026-12-23 21.40".
fn log_name(from: &str, to: &str) -> String {
    crate::backup::folder_name(&format!("{} to {to}", from.trim()), Local::now())
        .replacen(" backup ", " copy ", 1)
}

// ---------------------------------------------------------------------------
// Reading from an org
// ---------------------------------------------------------------------------

/// Runs reads a few at a time and gives their results in order. The first error
/// ends them all.
async fn all<T, F>(jobs: Vec<F>) -> R<Vec<T>>
where
    T: Send + 'static,
    F: Future<Output = R<T>> + Send + 'static,
{
    let gate = Arc::new(Semaphore::new(READING));
    let mut tasks = Vec::new();
    for job in jobs {
        let gate = gate.clone();
        tasks.push(tauri::async_runtime::spawn(async move {
            let _permit = gate.acquire_owned().await.map_err(join_err)?;
            job.await
        }));
    }
    let mut out = Vec::new();
    let mut failed = None;
    for t in tasks {
        if failed.is_some() {
            t.abort();
            continue;
        }
        match t.await.map_err(join_err)? {
            Ok(v) => out.push(v),
            Err(e) => failed = Some(e),
        }
    }
    failed.map_or(Ok(out), Err)
}

/// Sends GET requests in composite batches. Each has its own answer.
async fn gets(run: &Arc<Run>, org: Org, urls: Vec<String>) -> R<Vec<Result<Value, String>>> {
    let jobs = urls
        .chunks(QUERIES)
        .map(|chunk| {
            let (run, chunk) = (run.clone(), chunk.to_vec());
            async move {
                let side = run.side(org);
                let mut stop = run.stop.subscribe();
                until_stopped(
                    &mut stop,
                    batch(&run.sf, &side.target, &side.api, &chunk, "read"),
                )
                .await
                .map(|(r, _, _)| r)
            }
        })
        .collect();
    Ok(all(jobs).await?.into_iter().flatten().collect())
}

/// One GET request on its own, for what Salesforce refuses in a batch: the list of
/// an org's objects.
async fn get_one(run: &Run, org: Org, what: &str) -> R<Value> {
    let side = run.side(org);
    let a = args(&[
        "api",
        "request",
        "rest",
        &format!("{}/{what}", side.api),
        "--method",
        "GET",
        "--target-org",
        &side.target,
        "--json",
    ]);
    let mut stop = run.stop.subscribe();
    let raw = until_stopped(&mut stop, run.sf.run_raw(&a, BATCH_TIME)).await?;
    rest_body(&raw)
}

/// A record without its empty fields and Salesforce's `attributes`.
fn tidy(v: Value) -> Option<Rec> {
    match v {
        Value::Object(mut r) => {
            r.remove("attributes");
            r.retain(|_, v| !v.is_null());
            Some(r)
        }
        _ => None,
    }
}

/// Reads one page of each query, adds its records to the query's, and gives the
/// pages after them, with how many records the queries have in all.
async fn pages(
    run: &Arc<Run>,
    org: Org,
    ask: Vec<(usize, String)>,
    out: &mut [Vec<Rec>],
) -> R<(Vec<(usize, String)>, usize)> {
    let (at, urls): (Vec<usize>, Vec<String>) = ask.into_iter().unzip();
    let (mut next, mut total) = (Vec::new(), 0);
    for (i, r) in at.into_iter().zip(gets(run, org, urls).await?) {
        let mut r = r.map_err(|message| SfError::Command {
            message,
            name: None,
        })?;
        total += r.get("totalSize").and_then(Value::as_u64).unwrap_or(0) as usize;
        if let Some(url) = r.get("nextRecordsUrl").and_then(Value::as_str) {
            next.push((i, url.trim_start_matches("/services/data/").to_owned()));
        }
        if let Some(Value::Array(list)) = r.get_mut("records").map(Value::take) {
            out[i].extend(list.into_iter().filter_map(tidy));
        }
    }
    Ok((next, total))
}

/// Runs queries and gives every record of each, however many pages it takes. More
/// than `most` records in all is an error, found before they're all read.
async fn queries_up_to(
    run: &Arc<Run>,
    org: Org,
    soql: &[String],
    most: Option<usize>,
) -> R<Vec<Vec<Rec>>> {
    let v = version(&run.side(org).api).to_owned();
    let first = |i: usize| (i, format!("{v}/query?q={}", encode(&soql[i])));
    let mut out: Vec<Vec<Rec>> = soql.iter().map(|_| Vec::new()).collect();
    let mut open: Vec<(usize, String)> = Vec::new();
    let mut total = 0;
    let all: Vec<usize> = (0..soql.len()).collect();
    for wave in all.chunks(QUERIES * READING) {
        let ask = wave.iter().map(|i| first(*i)).collect();
        let (more, n) = pages(run, org, ask, &mut out).await?;
        open.extend(more);
        total += n;
        if let Some(most) = most.filter(|m| total > *m) {
            return Err(too_many(most));
        }
    }
    // Past a handful, Salesforce has let go of the first ones: those are asked
    // again, a few at a time, each to its end.
    let again = open.len() > OPEN;
    for some in open.chunks(OPEN) {
        let mut next = some.to_vec();
        if again {
            for (i, url) in &mut next {
                out[*i].clear();
                *url = first(*i).1;
            }
        }
        while !next.is_empty() {
            next = pages(run, org, next, &mut out).await?.0;
        }
    }
    Ok(out)
}

pub(crate) async fn queries(run: &Arc<Run>, org: Org, soql: &[String]) -> R<Vec<Vec<Rec>>> {
    queries_up_to(run, org, soql, None).await
}

/// `SELECT <fields> FROM <object> WHERE <field> IN (<ids>)`, in queries for all of
/// the Ids.
fn in_ids(object: &str, fields: &[&str], field: &str, ids: &[String]) -> Vec<String> {
    ids.chunks(IDS)
        .map(|c| {
            format!(
                "SELECT {} FROM {object} WHERE {field} IN ({})",
                fields.join(","),
                quoted(c.iter().map(String::as_str))
            )
        })
        .collect()
}

/// The records whose `field` holds one of `ids`.
async fn select_in(
    run: &Arc<Run>,
    org: Org,
    object: &str,
    fields: &[&str],
    field: &str,
    ids: &[String],
) -> R<Vec<Rec>> {
    let found = queries(run, org, &in_ids(object, fields, field, ids)).await?;
    Ok(found.into_iter().flatten().collect())
}

/// Whether Salesforce refused one request, and may still answer others.
fn refused_only(e: &SfError) -> bool {
    matches!(e, SfError::Command { message, name } if !needs_sign_in(&format!("{message} {name:?}")))
}

/// Records by their Ids, with `fields`. Ones that aren't there, are in the Recycle
/// Bin, or can't be seen are left out.
async fn retrieve(
    run: &Arc<Run>,
    org: Org,
    object: &str,
    ids: &[String],
    fields: &[String],
) -> R<Vec<Rec>> {
    let jobs = ids
        .chunks(RETRIEVE)
        .map(|chunk| {
            let run = run.clone();
            let path = format!("{}/composite/sobjects/{object}", run.side(org).api);
            let body = json!({ "ids": chunk, "fields": fields }).to_string();
            async move {
                let file = TempFile::write("copy", "json", &body)?;
                let a = post_args(
                    &path,
                    &format!("@{}", file.arg()),
                    &run.side(org).target.clone(),
                );
                let mut stop = run.stop.subscribe();
                let raw = until_stopped(&mut stop, run.sf.run_raw(&a, BATCH_TIME)).await?;
                let body = rest_body(&raw)?;
                let list = match body {
                    Value::Array(l) => l,
                    _ => {
                        return Err(invalid(
                            "Salesforce didn't answer with the records it was asked for.",
                        ))
                    }
                };
                Ok(list
                    .into_iter()
                    .filter_map(tidy)
                    .filter(|r| is_id(id_of(r)) && !truthy(r, "IsDeleted"))
                    .collect::<Vec<Rec>>())
            }
        })
        .collect();
    Ok(all(jobs).await?.into_iter().flatten().collect())
}

/// What an org has: its objects, by name and by the first characters of an Id.
#[derive(Default)]
struct Catalog {
    objects: HashMap<String, Listed>,
    prefixes: HashMap<String, String>,
}

struct Listed {
    createable: bool,
    queryable: bool,
}

impl Catalog {
    fn read(body: &Value) -> Self {
        let flag = |o: &Value, k: &str| o.get(k).and_then(Value::as_bool).unwrap_or(false);
        let mut out = Catalog::default();
        for o in body
            .get("sobjects")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            if let Some(name) = o.get("name").and_then(Value::as_str) {
                out.objects.insert(
                    name.to_owned(),
                    Listed {
                        createable: flag(o, "createable"),
                        queryable: flag(o, "queryable"),
                    },
                );
            }
        }
        if let Value::Object(map) = crate::records::prefix_map(body) {
            out.prefixes = map
                .into_iter()
                .filter_map(|(k, v)| Some((k, v.as_str()?.to_owned())))
                .collect();
        }
        out
    }

    fn object_of(&self, id: &str) -> Option<&str> {
        self.prefixes.get(id.get(..3)?).map(String::as_str)
    }
}

// ---------------------------------------------------------------------------
// Checking
// ---------------------------------------------------------------------------

struct Ask {
    nodes: Vec<Node>,
    condition: String,
    limit: Option<u32>,
    parents: bool,
    as_new: bool,
    /// The most records one copy takes.
    most: usize,
}

/// One object of the copy, with its records.
struct Obj {
    name: String,
    picked: bool,
    from: Meta,
    to: Meta,
    write: Vec<String>,
    read: Vec<String>,
    /// Records the target doesn't have.
    fresh: Vec<Rec>,
    /// Records it has: the source's, and the target's Id.
    there: Vec<(Rec, String)>,
    differ: Vec<Differs>,
}

/// One of the records the target has: its place in `there`, and the fields that
/// differ.
type Differs = (usize, Vec<String>);

/// Everything a check found, for the copy.
#[derive(Default)]
struct Book {
    objs: Vec<Obj>,
    ids: Ids,
    rules: Rules,
    /// Records of the source the copy doesn't take: the target has no match, and
    /// they weren't asked for. By Id (15 characters).
    out: HashMap<String, (String, Rec)>,
    /// How each match was found.
    how: HashMap<String, How>,
    /// The source's standard price book.
    standard: HashSet<String>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum How {
    Id,
    Copy,
    Field,
}

impl Book {
    fn at(&self, name: &str) -> Option<usize> {
        self.objs.iter().position(|o| o.name == name)
    }

    /// Whether a record goes ahead of others of its object: a standard price.
    fn goes_first(&self, object: &str, rec: &Rec) -> bool {
        object == "PricebookEntry"
            && text(rec, "Pricebook2Id").is_some_and(|p| self.standard.contains(key(p)))
    }

    fn count(&self) -> usize {
        self.objs
            .iter()
            .map(|o| o.fresh.len() + o.there.len())
            .sum()
    }
}

/// The Ids a record's lookups hold: the field, the Id, and whether the record can
/// go in without it.
fn lookups<'a>(o: &'a Obj, rec: &'a Rec, rules: &'a Rules) -> Vec<(&'a str, &'a str, bool)> {
    let mut out: Vec<(&str, &str, bool)> = o
        .write
        .iter()
        .filter_map(|n| {
            let f = o.to.fields.get(n)?;
            let id = rec.get(n)?.as_str()?;
            if f.kind != "reference"
                || !is_id(id)
                || crate::orgcopy_rules::left_out(&o.name, n, rec, &rules.with)
            {
                return None;
            }
            Some((n.as_str(), id, !f.nillable && f.createable && !filled_in(n)))
        })
        .collect();
    // A person account's contact goes in with its account.
    if o.name == "Contact" && truthy(rec, "IsPersonAccount") {
        if let Some(id) = text(rec, "AccountId") {
            out.retain(|(f, _, _)| *f != "AccountId");
            out.push(("AccountId", id, true));
        }
    }
    out
}

async fn check(run: Arc<Run>, ask: Ask) {
    let result = check_all(&run, &ask).await;
    let by_person = run.by_person.load(Ordering::SeqCst);
    if let Err(e) = &result {
        run.fail(e, None);
    }
    run.update(|s| {
        for o in s.objects.iter_mut().filter(|o| o.state == "reading") {
            o.state = "failed";
            o.message
                .get_or_insert_with(|| "The check ended first.".into());
        }
        s.finished = Some(now());
        s.state = if s.error.is_some() {
            "failed"
        } else if by_person {
            "stopped"
        } else {
            "checked"
        };
    });
    if let Ok(book) = result {
        if let Ok(mut b) = run.book.lock() {
            *b = Some(book);
        }
    }
}

/// Marks which org an error came from, so the page can offer to sign in there.
trait Blame<T> {
    fn blame(self, run: &Run, org: Org) -> R<T>;
}

impl<T> Blame<T> for R<T> {
    fn blame(self, run: &Run, org: Org) -> R<T> {
        if let Err(e) = &self {
            run.fail(e, Some(org));
        }
        self
    }
}

async fn check_all(run: &Arc<Run>, ask: &Ask) -> R<Book> {
    // Both orgs' objects, and the target's storage.
    let (from, to, limits) = tokio::join!(
        get_one(run, Org::From, "sobjects"),
        get_one(run, Org::To, "sobjects"),
        get_one(run, Org::To, "limits"),
    );
    let from = Catalog::read(&from.blame(run, Org::From)?);
    let to = Catalog::read(&to.blame(run, Org::To)?);
    // Without the limits, the page just says nothing about storage.
    let limits = limits.ok();
    let cx = Cx { run, ask, from, to };

    let mut book = Book {
        rules: Rules {
            // A sandbox's switched-off addresses work again in production.
            emails: if run.snapshot().emails_off {
                Emails::Off
            } else if !run.to.sandbox && run.from.sandbox {
                Emails::On
            } else {
                Emails::Keep
            },
            with: ask.nodes.iter().map(|n| n.object.clone()).collect(),
            ..Rules::default()
        },
        ..Book::default()
    };
    let mut names: Vec<String> = Vec::new();
    for n in &ask.nodes {
        if !names.contains(&n.object) {
            names.push(n.object.clone());
        }
    }
    cx.describe(&mut book, &names, true).await?;
    // Ones that can't be copied don't come.
    let Book { objs, rules, .. } = &mut book;
    rules.with.retain(|n| objs.iter().any(|o| &o.name == n));

    // 1. The records picked.
    run.update(|s| s.phase = "read");
    let picked = cx.pick(&mut book).await?;

    // 2. Those records and the ones they point to, round by round: which are in
    //    the target, and which come along.
    let links = match std::fs::read_to_string(&run.links) {
        Ok(t) => read_links(&t, run.links_forward),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => HashMap::new(),
        // Going on without it would copy the same records again.
        Err(e) => {
            return Err(invalid(format!(
                "Couldn't read which records earlier copies made ({}): {e}",
                run.links.display()
            )))
        }
    };
    let mut setup: HashMap<String, HashSet<String>> = HashMap::new();
    cx.gather(&mut book, picked, &links, &mut setup).await?;
    run.update(|s| s.phase = "compare");
    cx.price_book_entries(&mut book).await?;
    cx.people(&mut book).await?;
    cx.setup(&mut book, setup).await?;
    cx.drafts(&mut book).await?;

    // 3. What copying would do.
    cx.compare(&mut book).await?;
    predict(run, &book);
    storage(run, &book, limits.as_ref());
    Ok(book)
}

/// What the check's steps share.
struct Cx<'a> {
    run: &'a Arc<Run>,
    ask: &'a Ask,
    from: Catalog,
    to: Catalog,
}

impl Cx<'_> {
    /// Describes objects in both orgs and adds them to the book. An object that
    /// can't be copied is listed with why.
    async fn describe(&self, book: &mut Book, names: &[String], picked: bool) -> R<()> {
        let run = self.run;
        let mut add = Vec::new();
        let listed: HashSet<String> = run.snapshot().objects.into_iter().map(|o| o.name).collect();
        for n in names.iter().filter(|n| !listed.contains(*n)) {
            let why = match (self.from.objects.get(n), self.to.objects.get(n)) {
                (None, _) => Some("The source doesn't have this object, or you can't see it."),
                (_, None) => Some("The target doesn't have this object, or you can't see it."),
                (Some(f), _) if !f.queryable => Some("Salesforce doesn't let these be read."),
                (_, Some(t)) if !t.createable => {
                    Some("Salesforce doesn't let you create these in the target.")
                }
                _ => None,
            };
            run.update(|s| {
                s.objects.push(ObjectStatus {
                    name: n.clone(),
                    label: n.clone(),
                    picked,
                    state: if why.is_some() { "failed" } else { "reading" },
                    message: why.map(str::to_owned),
                    ..ObjectStatus::default()
                });
            });
            if why.is_none() {
                add.push(n.clone());
            }
        }
        let urls = |org: Org| -> Vec<String> {
            let v = version(&run.side(org).api);
            add.iter()
                .map(|n| format!("{v}/sobjects/{n}/describe"))
                .collect()
        };
        let from = gets(run, Org::From, urls(Org::From))
            .await
            .blame(run, Org::From)?;
        let to = gets(run, Org::To, urls(Org::To))
            .await
            .blame(run, Org::To)?;
        for ((name, from), to) in add.into_iter().zip(from).zip(to) {
            let (from, to) = match (from, to) {
                (Ok(f), Ok(t)) => (meta(&f), meta(&t)),
                (Err(m), _) | (_, Err(m)) => {
                    run.object(&name, |o| {
                        o.state = "failed";
                        o.message = Some(m);
                    });
                    continue;
                }
            };
            let f = fields(&from, &to);
            let label = if from.label.is_empty() {
                name.clone()
            } else {
                from.label.clone()
            };
            run.object(&name, |o| {
                o.label = label;
                o.missing_fields = f.missing;
                o.can_insert = to.createable;
                o.can_update = to.updateable;
                o.keeps_created = to.keeps_created();
            });
            book.objs.push(Obj {
                name,
                picked,
                from,
                to,
                write: f.write,
                read: f.read,
                fresh: Vec::new(),
                there: Vec::new(),
                differ: Vec::new(),
            });
        }
        Ok(())
    }

    /// The Ids of the records picked, by object: the main object's, then each
    /// related object's, by the records above it.
    async fn pick(&self, book: &mut Book) -> R<Vec<(String, Vec<String>)>> {
        let run = self.run;
        let main = &self.ask.nodes[0].object;
        if book.at(main).is_none() {
            let why = run
                .snapshot()
                .objects
                .into_iter()
                .find(|o| &o.name == main)
                .and_then(|o| o.message)
                .unwrap_or_default();
            return Err(invalid(format!("{main} can't be copied. {why}")));
        }
        let filter = if self.ask.condition.is_empty() {
            String::new()
        } else {
            format!(" WHERE {}", self.ask.condition)
        };
        // Count first: it's quick, and says when it's too many.
        let v = version(&run.from.api).to_owned();
        let count = gets(
            run,
            Org::From,
            vec![format!(
                "{v}/query?q={}",
                encode(&format!("SELECT COUNT() FROM {main}{filter}"))
            )],
        )
        .await
        .blame(run, Org::From)?
        .remove(0)
        .map_err(|m| invalid(format!("Salesforce didn't take the condition: {m}")))?
        .get("totalSize")
        .and_then(Value::as_u64)
        .unwrap_or(0);
        let take = self.ask.limit.map_or(count, |l| count.min(u64::from(l)));
        let most = self.ask.most;
        if take > most as u64 {
            return Err(invalid(format!(
                "That's {} {main} records. sfDesk copies up to {} at a time: narrow them down with a condition, or take only the newest ones.",
                group(take),
                group(most as u64)
            )));
        }
        let newest = book
            .at(main)
            .is_some_and(|i| book.objs[i].from.fields.contains_key("CreatedDate"));
        let mut q = format!("SELECT Id FROM {main}{filter}");
        if self.ask.limit.is_some() {
            if newest {
                q.push_str(" ORDER BY CreatedDate DESC");
            }
            q.push_str(&format!(" LIMIT {take}"));
        }
        let ids = |recs: Vec<Rec>| -> Vec<String> {
            recs.iter()
                .map(|r| id_of(r).to_owned())
                .filter(|i| is_id(i))
                .collect()
        };
        let root = if take == 0 {
            Vec::new()
        } else {
            let r = queries(run, Org::From, &[q]).await.blame(run, Org::From)?;
            ids(r.into_iter().flatten().collect())
        };
        run.update(|s| s.read += root.len() as u64);

        // An object can be picked under several others: each record counts once.
        let mut all: HashSet<String> = root.iter().map(|i| key(i).to_owned()).collect();
        let mut found: Vec<Vec<String>> = vec![root];
        for n in &self.ask.nodes[1..] {
            let above = &found[n.parent.unwrap_or(0)];
            let field = n.field.as_deref().unwrap_or("Id");
            if above.is_empty() || book.at(&n.object).is_none() {
                found.push(Vec::new());
                continue;
            }
            let soql = in_ids(&n.object, &["Id"], field, above);
            let got = match queries_up_to(run, Org::From, &soql, Some(most)).await {
                Ok(r) => ids(r.into_iter().flatten().collect()),
                // Some objects can't be looked up this way; the rest still can.
                Err(e) if refused_only(&e) => {
                    run.object(&n.object, |o| {
                        o.message = Some(format!(
                            "Couldn't find its records by {field}: {}",
                            clean_error(&e.to_string())
                        ));
                    });
                    Vec::new()
                }
                Err(e) => return Err(e).blame(run, Org::From),
            };
            run.update(|s| s.read += got.len() as u64);
            all.extend(got.iter().map(|i| key(i).to_owned()));
            if all.len() > most {
                return Err(too_many(most));
            }
            found.push(got);
        }
        let mut out: Vec<(String, Vec<String>)> = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();
        for (n, ids) in self.ask.nodes.iter().zip(found) {
            let ids: Vec<String> = ids
                .into_iter()
                .filter(|i| seen.insert(key(i).to_owned()))
                .collect();
            match out.iter_mut().find(|(o, _)| o == &n.object) {
                Some((_, list)) => list.extend(ids),
                None => out.push((n.object.clone(), ids)),
            }
        }
        Ok(out)
    }

    /// Reads the picked records and finds them in the target; then the records the
    /// new ones point to, and so on up, until nothing new turns up.
    async fn gather(
        &self,
        book: &mut Book,
        picked: Vec<(String, Vec<String>)>,
        links: &HashMap<String, String>,
        setup: &mut HashMap<String, HashSet<String>>,
    ) -> R<()> {
        let run = self.run;
        let mut looked: HashSet<String> = HashSet::new();
        let mut round = picked;
        let mut wanted: HashSet<String> = round
            .iter()
            .flat_map(|(_, ids)| ids.iter().map(|i| key(i).to_owned()))
            .collect();
        let mut first = true;
        for _ in 0..MAX_ROUNDS {
            // Where each object's new records start in this round, to follow only those.
            let mut fresh_at: HashMap<String, usize> = HashMap::new();
            for (object, ids) in &round {
                let ids: Vec<String> = ids
                    .iter()
                    .filter(|i| looked.insert(key(i).to_owned()))
                    .cloned()
                    .collect();
                if ids.is_empty() {
                    if first {
                        run.object(object, |o| {
                            if o.state == "reading" {
                                o.state = "ready";
                            }
                        });
                    }
                    continue;
                }
                if book.at(object).is_none() {
                    self.describe(book, std::slice::from_ref(object), false)
                        .await?;
                }
                let Some(i) = book.at(object) else { continue };
                fresh_at
                    .entry(object.clone())
                    .or_insert(book.objs[i].fresh.len());
                let recs = retrieve(run, Org::From, object, &ids, &book.objs[i].read)
                    .await
                    .blame(run, Org::From)?;
                run.update(|s| {
                    if !first {
                        s.read += recs.len() as u64;
                    }
                });
                if object == "Pricebook2" {
                    let standard = recs.iter().filter(|r| truthy(r, "IsStandard"));
                    book.standard
                        .extend(standard.map(|r| key(id_of(r)).to_owned()));
                }
                let found = self
                    .find(&book.objs[i], &recs, links, &book.ids)
                    .await
                    .blame(run, Org::To)?;
                for r in recs {
                    let k = key(id_of(&r)).to_owned();
                    if let Some((to, how)) = found.get(&k) {
                        book.ids.known.insert(k.clone(), to.clone());
                        book.how.insert(k, *how);
                        if first {
                            book.objs[i].there.push((r, to.clone()));
                        }
                    } else if wanted.contains(&k) {
                        book.ids.pending.insert(k);
                        book.objs[i].fresh.push(r);
                    } else {
                        book.out.insert(k, (object.clone(), r));
                    }
                }
                let o = &book.objs[i];
                run.object(object, |s| {
                    s.records = (o.fresh.len() + o.there.len()) as u64;
                    s.fresh = o.fresh.len() as u64;
                    s.state = "ready";
                });
            }
            if book.count() > self.ask.most {
                return Err(too_many(self.ask.most));
            }
            run.update(|s| s.phase = "parents");

            // The records this round's new ones point to, and which of them have to
            // come. The ones already in the target are looked up for the records
            // they're in too, but bring nothing with them.
            let mut next: HashMap<String, Vec<String>> = HashMap::new();
            let mut promote: Vec<String> = Vec::new();
            let ask_for = |object: &str, id: &str, next: &mut HashMap<String, Vec<String>>| {
                next.entry(object.to_owned())
                    .or_default()
                    .push(id.to_owned());
            };
            let mut products: Vec<String> = Vec::new();
            for o in &book.objs {
                let from = fresh_at.get(&o.name).copied().unwrap_or(o.fresh.len());
                let new = o.fresh[from..].iter().map(|r| (r, true));
                let old = first
                    .then(|| o.there.iter().map(|(r, _)| (r, false)))
                    .into_iter()
                    .flatten();
                for (r, new) in new.chain(old) {
                    if new && o.name == "PricebookEntry" {
                        products.extend(text(r, "Product2Id").map(str::to_owned));
                    }
                    for (_, id, needed) in lookups(o, r, &book.rules) {
                        let k = key(id);
                        let bring = new && (needed || self.ask.parents);
                        let Some(object) = self.from.object_of(id) else {
                            continue;
                        };
                        if setup_keys(object).is_some() || !self.can_come(object) {
                            setup
                                .entry(object.to_owned())
                                .or_default()
                                .insert(id.to_owned());
                            continue;
                        }
                        if bring && wanted.insert(k.to_owned()) && book.out.contains_key(k) {
                            promote.push(k.to_owned());
                        }
                        if !looked.contains(k) {
                            ask_for(object, id, &mut next);
                        }
                    }
                }
            }
            // A price in another price book needs the product's standard price first.
            if !products.is_empty() {
                products.sort();
                products.dedup();
                let standard = select_in(
                    run,
                    Org::From,
                    "PricebookEntry",
                    &["Id", "Pricebook2Id"],
                    "Pricebook2.IsStandard = true AND Product2Id",
                    &products,
                )
                .await
                .blame(run, Org::From)?;
                for r in standard {
                    let id = id_of(&r).to_owned();
                    book.standard
                        .extend(text(&r, "Pricebook2Id").map(|p| key(p).to_owned()));
                    if wanted.insert(key(&id).to_owned()) && book.out.contains_key(key(&id)) {
                        promote.push(key(&id).to_owned());
                    }
                    if !looked.contains(key(&id)) {
                        ask_for("PricebookEntry", &id, &mut next);
                    }
                }
            }
            first = false;
            // Ones read before and left out, that a record can't do without after all:
            // read again as part of the copy.
            for k in promote {
                if let Some((object, r)) = book.out.remove(&k) {
                    looked.remove(&k);
                    next.entry(object).or_default().push(id_of(&r).to_owned());
                }
            }
            if next.is_empty() {
                break;
            }
            round = next.into_iter().collect();
            round.sort_by(|a, b| a.0.cmp(&b.0));
        }
        self.tidy_up(book);
        Ok(())
    }

    /// Takes objects off the list that nothing of comes along: every record of them
    /// that others point to is in the target already, or stays out.
    fn tidy_up(&self, book: &mut Book) {
        book.objs
            .retain(|o| o.picked || !o.fresh.is_empty() || !o.there.is_empty());
        let names: HashSet<String> = book.objs.iter().map(|o| o.name.clone()).collect();
        self.run.update(|s| {
            s.objects
                .retain(|o| o.picked || o.state == "failed" || names.contains(&o.name));
        });
    }

    /// Whether records of an object can be brought along.
    fn can_come(&self, object: &str) -> bool {
        copied(object)
            && self.from.objects.get(object).is_some_and(|o| o.queryable)
            && self.to.objects.get(object).is_some_and(|o| o.createable)
    }

    /// Which of `recs` the target has, and as which record.
    async fn find(
        &self,
        o: &Obj,
        recs: &[Rec],
        links: &HashMap<String, String>,
        known: &Ids,
    ) -> R<HashMap<String, (String, How)>> {
        let run = self.run;
        let mut out: HashMap<String, (String, How)> = HashMap::new();
        // The standard price book is the same one everywhere.
        if o.name == "Pricebook2" {
            if let Some(r) = recs.iter().find(|r| truthy(r, "IsStandard")) {
                let q = "SELECT Id FROM Pricebook2 WHERE IsStandard = true".to_owned();
                let std = queries(run, Org::To, &[q])
                    .await?
                    .into_iter()
                    .flatten()
                    .next();
                if let Some(t) = std {
                    out.insert(key(id_of(r)).to_owned(), (id_of(&t).to_owned(), How::Field));
                }
            }
        }
        if self.ask.as_new {
            return Ok(out);
        }
        // By Id: the same one, or the one an earlier copy made.
        let native = |id: &str| self.to.object_of(id) == Some(o.name.as_str());
        let mut ids: Vec<String> = Vec::new();
        for r in recs {
            let id = id_of(r);
            ids.extend(links.get(key(id)).cloned());
            if native(id) {
                ids.push(id.to_owned());
            }
        }
        ids.sort();
        ids.dedup();
        let facts: Vec<&str> = ["Id", "Name", "CreatedDate"]
            .into_iter()
            .filter(|f| *f == "Id" || o.to.fields.contains_key(*f))
            .collect();
        let there: HashMap<String, Rec> = select_in(run, Org::To, &o.name, &facts, "Id", &ids)
            .await?
            .into_iter()
            .map(|r| (key(id_of(&r)).to_owned(), r))
            .collect();
        for r in recs {
            let k = key(id_of(r));
            let copied = links.get(k).and_then(|l| there.get(key(l)));
            let same = there.get(k).filter(|t| same_record(r, t));
            if let Some(t) = copied {
                out.insert(k.to_owned(), (id_of(t).to_owned(), How::Copy));
            } else if let Some(t) = same {
                out.insert(k.to_owned(), (id_of(t).to_owned(), How::Id));
            }
        }
        // By a field that says which record it is. One that's another record's
        // match already is taken.
        let mut taken: HashSet<String> = known
            .known
            .values()
            .chain(out.values().map(|(id, _)| id))
            .map(|id| key(id).to_owned())
            .collect();
        for (f, unique) in identity_fields(&o.from, &o.to) {
            let left: Vec<&Rec> = recs
                .iter()
                .filter(|r| r.contains_key(&f) && !out.contains_key(key(id_of(r))))
                .collect();
            if left.is_empty() {
                continue;
            }
            let there = self.with_values(Org::To, o, &f, &left).await?;
            let mut same = if unique {
                match_by(&left, &there, &[f.as_str()])
            } else {
                // Records this copy doesn't take can have the same value.
                let values: Vec<&Rec> = there.iter().collect();
                let from = self
                    .with_values(Org::From, o, &f, &values)
                    .await
                    .blame(run, Org::From)?;
                match_by(&from.iter().collect::<Vec<_>>(), &there, &[f.as_str()])
            };
            let asked: HashSet<&str> = left.iter().map(|r| key(id_of(r))).collect();
            same.retain(|(k, _)| asked.contains(k.as_str()));
            for (k, to) in same {
                if taken.insert(key(&to).to_owned()) {
                    out.insert(k, (to, How::Field));
                }
            }
        }
        Ok(out)
    }

    /// The records of an org that have one of the values `recs` have in `field`.
    async fn with_values(&self, org: Org, o: &Obj, field: &str, recs: &[&Rec]) -> R<Vec<Rec>> {
        let number =
            o.to.fields
                .get(field)
                .is_some_and(|m| matches!(m.kind.as_str(), "double" | "int"));
        let soql: Vec<String> = recs
            .chunks(VALUES)
            .map(|c| {
                let list = if number {
                    c.iter()
                        .filter_map(|r| r.get(field))
                        .map(Value::to_string)
                        .collect::<Vec<_>>()
                        .join(",")
                } else {
                    quoted(c.iter().filter_map(|r| text(r, field)))
                };
                format!(
                    "SELECT Id, {field} FROM {} WHERE {field} IN ({list})",
                    o.name
                )
            })
            .collect();
        let found = queries(self.run, org, &soql).await?;
        // A value asked for in two queries brings its records twice.
        let mut seen: HashSet<String> = HashSet::new();
        Ok(found
            .into_iter()
            .flatten()
            .filter(|r| seen.insert(key(id_of(r)).to_owned()))
            .collect())
    }

    /// Price book entries are the same one when their product, price book and
    /// currency are: the target allows only one.
    async fn price_book_entries(&self, book: &mut Book) -> R<()> {
        let Some(i) = book.at("PricebookEntry") else {
            return Ok(());
        };
        if self.ask.as_new {
            return Ok(());
        }
        let place = |r: &Rec, ids: &Ids| -> Option<[String; 3]> {
            let to = |f: &str| match ids.find(text(r, f)?) {
                To::Id(id) => Some(key(&id).to_owned()),
                _ => None,
            };
            Some([
                to("Product2Id")?,
                to("Pricebook2Id")?,
                text(r, "CurrencyIsoCode").unwrap_or("").to_owned(),
            ])
        };
        let mut products: Vec<String> = book.objs[i]
            .fresh
            .iter()
            .filter_map(|r| place(r, &book.ids))
            .map(|p| p[0].clone())
            .collect();
        products.sort();
        products.dedup();
        if products.is_empty() {
            return Ok(());
        }
        let mut f = vec!["Id", "Product2Id", "Pricebook2Id"];
        if book.objs[i].to.fields.contains_key("CurrencyIsoCode") {
            f.push("CurrencyIsoCode");
        }
        let there = select_in(
            self.run,
            Org::To,
            "PricebookEntry",
            &f,
            "Product2Id",
            &products,
        )
        .await
        .blame(self.run, Org::To)?;
        let have: HashMap<[String; 3], String> = there
            .iter()
            .filter_map(|t| {
                Some((
                    [
                        key(text(t, "Product2Id")?).to_owned(),
                        key(text(t, "Pricebook2Id")?).to_owned(),
                        text(t, "CurrencyIsoCode").unwrap_or("").to_owned(),
                    ],
                    id_of(t).to_owned(),
                ))
            })
            .collect();
        let picked = book.objs[i].picked;
        for r in std::mem::take(&mut book.objs[i].fresh) {
            let k = key(id_of(&r)).to_owned();
            match place(&r, &book.ids).and_then(|p| have.get(&p)) {
                Some(id) => {
                    book.ids.pending.remove(&k);
                    book.ids.known.insert(k.clone(), id.clone());
                    book.how.insert(k, How::Field);
                    if picked {
                        book.objs[i].there.push((r, id.clone()));
                    }
                }
                None => book.objs[i].fresh.push(r),
            }
        }
        self.tidy_up(book);
        Ok(())
    }

    /// Finds the contacts of person accounts the target has: they're in it too.
    async fn people(&self, book: &mut Book) -> R<()> {
        let Some(i) = book.at("Contact") else {
            return Ok(());
        };
        let pairs: Vec<(String, String)> = book.objs[i]
            .fresh
            .iter()
            .filter(|r| truthy(r, "IsPersonAccount"))
            .filter_map(|r| {
                let account = book.ids.known.get(key(text(r, "AccountId")?))?;
                Some((id_of(r).to_owned(), account.clone()))
            })
            .collect();
        let found = person_contacts(self.run, pairs)
            .await
            .blame(self.run, Org::To)?;
        let picked = book.objs[i].picked;
        for r in std::mem::take(&mut book.objs[i].fresh) {
            let k = key(id_of(&r)).to_owned();
            match found.get(&k) {
                Some(to) => {
                    book.ids.pending.remove(&k);
                    book.ids.known.insert(k.clone(), to.clone());
                    book.how.insert(k, How::Field);
                    if picked {
                        book.objs[i].there.push((r, to.clone()));
                    }
                }
                None => book.objs[i].fresh.push(r),
            }
        }
        self.tidy_up(book);
        Ok(())
    }

    /// Finds the target's users, queues, record types and other setup records that
    /// lookups point to.
    async fn setup(&self, book: &mut Book, setup: HashMap<String, HashSet<String>>) -> R<()> {
        let run = self.run;
        for (object, ids) in setup {
            let ids: Vec<String> = {
                let mut v: Vec<String> = ids.into_iter().collect();
                v.sort();
                v
            };
            if !self.to.objects.get(&object).is_some_and(|o| o.queryable) {
                continue;
            }
            let keys = setup_keys(&object).unwrap_or(&[]);
            let mut f = vec!["Id"];
            f.extend(keys);
            // A sandbox keeps production's Ids for all of these.
            let user = object == "User";
            let mut there_fields = f.clone();
            if user {
                there_fields.push("IsActive");
            }
            let native: Vec<String> = ids
                .iter()
                .filter(|i| self.to.object_of(i) == Some(object.as_str()))
                .cloned()
                .collect();
            let there = match select_in(run, Org::To, &object, &there_fields, "Id", &native).await {
                Ok(r) => r,
                // An object that can't be asked about leaves its lookups blank.
                Err(e) if refused_only(&e) => continue,
                Err(e) => return Err(e).blame(run, Org::To),
            };
            let inactive = |r: &Rec, k: &str, ids: &mut Ids| {
                if user && !truthy(r, "IsActive") {
                    ids.inactive.insert(k.to_owned());
                }
            };
            for r in &there {
                let k = key(id_of(r)).to_owned();
                inactive(r, &k, &mut book.ids);
                book.ids.known.insert(k, id_of(r).to_owned());
            }
            // The rest were made after the sandbox was: found by their names.
            let left: Vec<String> = ids
                .into_iter()
                .filter(|i| !book.ids.known.contains_key(key(i)))
                .collect();
            let Some(name) = keys.last().filter(|_| !left.is_empty()) else {
                continue;
            };
            let from = select_in(run, Org::From, &object, &f, "Id", &left)
                .await
                .blame(run, Org::From)?;
            let values: Vec<String> = {
                let mut v: Vec<String> = from
                    .iter()
                    .filter_map(|r| text(r, name).map(str::to_owned))
                    .collect();
                v.sort();
                v.dedup();
                v
            };
            let soql: Vec<String> = values
                .chunks(if user { 20 } else { VALUES })
                .map(|c| {
                    let filter = if user {
                        username_condition(c, run.from.sandbox, run.to.sandbox)
                    } else {
                        format!("{name} IN ({})", quoted(c.iter().map(String::as_str)))
                    };
                    format!(
                        "SELECT {} FROM {object} WHERE {filter}",
                        there_fields.join(",")
                    )
                })
                .collect();
            let there: Vec<Rec> = queries(run, Org::To, &soql)
                .await
                .blame(run, Org::To)?
                .into_iter()
                .flatten()
                .collect();
            if user {
                for r in &from {
                    let u = text(r, "Username").unwrap_or("");
                    let mut same = there.iter().filter(|t| {
                        same_username(
                            u,
                            run.from.sandbox,
                            text(t, "Username").unwrap_or(""),
                            run.to.sandbox,
                        )
                    });
                    if let (Some(t), None) = (same.next(), same.next()) {
                        let k = key(id_of(r)).to_owned();
                        inactive(t, &k, &mut book.ids);
                        book.ids.known.insert(k, id_of(t).to_owned());
                    }
                }
            } else {
                let refs: Vec<&Rec> = from.iter().collect();
                book.ids.known.extend(match_by(&refs, &there, keys));
            }
        }
        Ok(())
    }

    /// What the target calls a draft order or contract: every new one starts as one.
    async fn drafts(&self, book: &mut Book) -> R<()> {
        for object in ["Order", "Contract"] {
            if !book
                .at(object)
                .is_some_and(|i| !book.objs[i].fresh.is_empty())
            {
                continue;
            }
            let q = format!("SELECT ApiName, IsDefault, SortOrder, StatusCode FROM {object}Status");
            let mut found = match queries(self.run, Org::To, &[q]).await {
                Ok(r) => r.concat(),
                // Not every org has it. Then it's "Draft", as Salesforce ships it.
                Err(e) if refused_only(&e) => continue,
                Err(e) => return Err(e).blame(self.run, Org::To),
            };
            found
                .retain(|r| text(r, "StatusCode").is_some_and(|c| c.eq_ignore_ascii_case("Draft")));
            found.sort_by_key(|r| {
                let at = r.get("SortOrder").and_then(Value::as_f64);
                (!truthy(r, "IsDefault"), at.map_or(i64::MAX, |n| n as i64))
            });
            if let Some(name) = found.first().and_then(|r| text(r, "ApiName")) {
                book.rules.drafts.insert(object.to_owned(), name.to_owned());
            }
        }
        Ok(())
    }

    /// Compares the records the target has already with the source's.
    async fn compare(&self, book: &mut Book) -> R<()> {
        let run = self.run;
        for i in 0..book.objs.len() {
            let o = &book.objs[i];
            if o.there.is_empty() {
                continue;
            }
            let mut read: Vec<String> = o
                .write
                .iter()
                .filter(|n| o.to.fields.get(*n).is_some_and(|f| f.updateable))
                .cloned()
                .collect();
            read.push("Id".into());
            let ids: Vec<String> = o.there.iter().map(|(_, id)| id.clone()).collect();
            let now: HashMap<String, Rec> = retrieve(run, Org::To, &o.name, &ids, &read)
                .await
                .blame(run, Org::To)?
                .into_iter()
                .map(|r| (key(id_of(&r)).to_owned(), r))
                .collect();
            let mut counts: HashMap<String, u64> = HashMap::new();
            let mut differ = Vec::new();
            for (at, (r, id)) in o.there.iter().enumerate() {
                let Some(t) = now.get(key(id)) else { continue };
                let d = differences(&o.name, &o.to, &o.write, r, t, &book.ids, &book.rules);
                for f in &d {
                    *counts.entry(f.clone()).or_default() += 1;
                }
                if !d.is_empty() {
                    differ.push((at, d));
                }
            }
            let mut counts: Vec<FieldCount> = counts
                .into_iter()
                .map(|(name, count)| FieldCount {
                    label: o
                        .to
                        .fields
                        .get(&name)
                        .map(|f| f.label.clone())
                        .unwrap_or_default(),
                    name,
                    count,
                })
                .collect();
            counts.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.name.cmp(&b.name)));
            run.object(&o.name, |s| {
                s.differs = differ.len() as u64;
                s.same = (o.there.len() - differ.len()) as u64;
                s.fields = counts;
            });
            book.objs[i].differ = differ;
        }
        Ok(())
    }
}

fn too_many(most: usize) -> SfError {
    invalid(format!(
        "With the records that belong to them, that's more than {} records, the most sfDesk copies at a time. Narrow them down with a condition, take only the newest ones, or pick fewer related objects.",
        group(most as u64)
    ))
}

/// Says per object what copying would do: which lookups end up blank, and which
/// records can't go in.
fn predict(run: &Run, book: &Book) {
    // As if every new record were in.
    let ids = Ids {
        known: book
            .ids
            .known
            .iter()
            .map(|(k, v)| (k.clone(), v.clone()))
            .chain(book.ids.pending.iter().map(|k| (k.clone(), k.clone())))
            .collect(),
        pending: HashSet::new(),
        inactive: book.ids.inactive.clone(),
    };
    for o in &book.objs {
        let mut blank: HashMap<String, u64> = HashMap::new();
        let (mut blocked, mut why, mut made) = (0, None, HashMap::<&str, u64>::new());
        for r in &o.fresh {
            if let Some(w) = made_by_salesforce(&o.name, r) {
                *made.entry(w).or_default() += 1;
                continue;
            }
            match new_record(&o.name, &o.to, &o.write, r, &ids, &book.rules) {
                Ok(n) => {
                    for f in n.blank {
                        *blank.entry(f).or_default() += 1;
                    }
                }
                Err(m) => {
                    blocked += 1;
                    why.get_or_insert(m);
                }
            }
        }
        let mut blank: Vec<Blank> = blank
            .into_iter()
            .map(|(field, count)| {
                let f = o.to.fields.get(&field);
                Blank {
                    label: f
                        .map_or(field.as_str(), |f| lookup_label(&field, f))
                        .to_owned(),
                    objects: f.map(|f| f.refs.clone()).unwrap_or_default(),
                    field,
                    count,
                }
            })
            .collect();
        blank.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.field.cmp(&b.field)));
        let how = |h: How| {
            o.there
                .iter()
                .filter(|(r, _)| book.how.get(key(id_of(r))) == Some(&h))
                .count() as u64
        };
        let by_salesforce: u64 = made.values().sum();
        let made: Vec<String> = made
            .into_iter()
            .map(|(w, n)| format!("{} {w}.", group(n)))
            .collect();
        run.object(&o.name, |s| {
            s.records = (o.fresh.len() + o.there.len()) as u64;
            s.fresh = o.fresh.len() as u64 - by_salesforce;
            s.made = by_salesforce;
            s.by_id = how(How::Id);
            s.by_copy = how(How::Copy);
            s.by_field = how(How::Field);
            s.blank = blank;
            s.blocked = blocked;
            s.blocked_why = why;
            s.state = "ready";
            if !made.is_empty() {
                s.message = Some(made.join(" "));
            }
        });
    }
}

/// Whether the new records fit in the target.
fn storage(run: &Run, book: &Book, limits: Option<&Value>) {
    let free = limits
        .and_then(|l| l.pointer("/DataStorageMB/Remaining"))
        .and_then(Value::as_i64);
    let new: u64 = book.objs.iter().map(|o| o.fresh.len() as u64).sum();
    if let Some(free) = free {
        run.update(|s| {
            s.storage = Some(Storage {
                needed_mb: (new * RECORD_KB).div_ceil(1024),
                free_mb: u64::try_from(free).unwrap_or(0),
            })
        });
    }
}

// ---------------------------------------------------------------------------
// Copying
// ---------------------------------------------------------------------------

/// What the copy's steps write to.
struct Out {
    ids: Mutex<Ids>,
    /// The source's records that didn't go in, by Id (15 characters).
    refused: Mutex<HashSet<String>>,
    /// The log folder, and each object's file in it: every record's Id in both
    /// orgs, what was done and any problem. Each line is written as its answer
    /// comes, so a copy that's cut short still says what it did.
    dir: PathBuf,
    logs: Mutex<HashMap<String, csv::Writer<File>>>,
    /// The file that remembers which record became which, written the same way, so
    /// nothing is copied twice.
    links: Mutex<Option<File>>,
}

impl Out {
    fn ids(&self) -> MutexGuard<'_, Ids> {
        self.ids.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn refused(&self) -> MutexGuard<'_, HashSet<String>> {
        self.refused.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn log(&self, run: &Run, object: &str, from: &str, to: &str, action: &str, problem: &str) {
        let mut logs = self.logs.lock().unwrap_or_else(|e| e.into_inner());
        let mut write = || -> std::io::Result<()> {
            let w = match logs.entry(object.to_owned()) {
                Entry::Occupied(w) => w.into_mut(),
                Entry::Vacant(v) => {
                    let mut w = csv::Writer::from_path(self.dir.join(format!("{object}.csv")))?;
                    w.write_record(["Source Id", "Target Id", "Action", "Problem"])?;
                    v.insert(w)
                }
            };
            w.write_record([from, to, action, problem])?;
            w.flush()
        };
        if let Err(e) = write() {
            run.halt(
                format!("Couldn't write the log, so sfDesk stopped copying: {e}"),
                false,
            );
        }
    }

    fn link(&self, run: &Run, from: &str, to: &str) {
        let mut links = self.links.lock().unwrap_or_else(|e| e.into_inner());
        let Some(f) = links.as_mut() else { return };
        let (a, b) = if run.links_forward {
            (from, to)
        } else {
            (to, from)
        };
        if let Err(e) = f.write_all(format!("{a},{b}\n").as_bytes()) {
            run.halt(
                format!("Couldn't save which records were copied, so sfDesk stopped before copying more: {e}"),
                false,
            );
        }
    }

    /// Of a record's lookups, the labels of those to records that failed.
    fn lost(&self, o: &Obj, rec: &Rec, lookups: &[String], ids: &Ids) -> Vec<String> {
        let refused = self.refused();
        let gone = |id: &str| refused.contains(key(id)) && !ids.known.contains_key(key(id));
        lookups
            .iter()
            .filter(|f| text(rec, f).is_some_and(gone))
            .map(|f| label_of(o, f))
            .collect()
    }

    /// A record that wasn't written.
    fn failed(&self, run: &Run, object: &str, from: &str, problem: String) {
        self.refused().insert(key(from).to_owned());
        self.log(run, object, from, "", "failed", &problem);
        run.object(object, |o| {
            o.failed += 1;
            show(o, from, problem);
        });
    }

    /// A record that's in, but without something.
    fn partly(&self, run: &Run, object: &str, from: &str, to: &str, problem: String) {
        self.log(run, object, from, to, "not finished", &problem);
        run.object(object, |o| {
            o.partly += 1;
            show(o, from, problem);
        });
    }
}

/// What the page calls a lookup.
fn label_of(o: &Obj, field: &str) -> String {
    let f = o.to.fields.get(field);
    f.map_or(field, |f| lookup_label(field, f)).to_owned()
}

/// Lists a problem on the page, while there's room.
fn show(o: &mut ObjectStatus, id: &str, message: String) {
    if o.problems.len() < SHOWN_PROBLEMS {
        o.problems.push(Problem {
            id: id.to_owned(),
            message,
        });
    }
}

/// Opens the list of copied records to add to it.
fn open_links(path: &Path) -> std::io::Result<File> {
    if let Some(folder) = path.parent() {
        std::fs::create_dir_all(folder)?;
    }
    // A line that was cut short mustn't take the next one with it.
    let cut = std::fs::read(path).is_ok_and(|t| t.last().is_some_and(|c| *c != b'\n'));
    let mut f = File::options().create(true).append(true).open(path)?;
    if cut {
        f.write_all(b"\n")?;
    }
    Ok(f)
}

/// A field set once every record is in: the record, the field, and the source Id
/// it points to, or the value itself.
struct After {
    object: String,
    id: String,
    field: String,
    value: AfterValue,
}

enum AfterValue {
    Lookup(String),
    Status(String),
}

async fn copy(run: Arc<Run>, mut book: Book, picked: Vec<Choice>, out: Out) {
    let picks = |f: fn(&Choice) -> bool| -> HashSet<&str> {
        picked
            .iter()
            .filter(|c| f(c))
            .map(|c| c.object.as_str())
            .collect()
    };
    let (copies, updates) = (picks(|c| c.copy), picks(|c| c.update));
    // Records of objects left out aren't coming: lookups to them stay blank.
    for o in book
        .objs
        .iter()
        .filter(|o| !copies.contains(o.name.as_str()))
    {
        for r in &o.fresh {
            if made_by_salesforce(&o.name, r).is_none() {
                book.ids.pending.remove(key(id_of(r)));
            }
        }
    }
    // What a field is left out for only counts when it's really copied.
    book.rules.with.retain(|o| copies.contains(o.as_str()));
    let order = order_of(&book, &copies);
    *out.ids() = std::mem::take(&mut book.ids);
    let out = Arc::new(out);

    // 1. New records, parents first.
    let mut after: Vec<After> = Vec::new();
    for name in &order {
        if run.stopped() {
            break;
        }
        let Some(o) = book.objs.iter().find(|o| &o.name == name) else {
            continue;
        };
        run.object(name, |s| s.state = "copying");
        // A product's standard price has to be in before its other prices.
        let (first, then): (Vec<&Rec>, Vec<&Rec>) =
            o.fresh.iter().partition(|r| book.goes_first(&o.name, r));
        for wave in [first, then] {
            if !wave.is_empty() && !run.stopped() {
                after.extend(insert(&run, &out, o, &wave, &book.rules).await);
            }
        }
        if name == "Account" && !run.stopped() {
            new_people(&run, &out, &book, o).await;
        }
    }

    // 2. Lookups in loops, and statuses that had to wait.
    if !after.is_empty() && !run.stopped() {
        run.update(|s| s.phase = "links");
        set_after(&run, &out, &book, after).await;
    }

    // 3. Records already there, in the fields that differ.
    for o in book
        .objs
        .iter()
        .filter(|o| updates.contains(o.name.as_str()))
    {
        if run.stopped() {
            break;
        }
        run.update(|s| s.phase = "update");
        run.object(&o.name, |s| s.state = "copying");
        // The same here, for the ones that follow it.
        let (first, then): (Vec<&Differs>, Vec<&Differs>) = o
            .differ
            .iter()
            .partition(|(at, _)| book.goes_first(&o.name, &o.there[*at].0));
        for wave in [first, then] {
            if !wave.is_empty() && !run.stopped() {
                update(&run, &out, o, &wave, &book.rules).await;
            }
        }
    }

    run.update(|s| s.phase = "summary");
    finish(&run, &out.dir);
}

/// The objects to copy, parents first, by where their new records really point.
fn order_of(book: &Book, copies: &HashSet<&str>) -> Vec<String> {
    let mut home: HashMap<&str, &str> = HashMap::new();
    for o in &book.objs {
        for r in &o.fresh {
            // A person account's contact goes in with its account.
            let person = o.name == "Contact" && truthy(r, "IsPersonAccount");
            home.insert(key(id_of(r)), if person { "Account" } else { &o.name });
        }
    }
    let mut refs: HashMap<String, HashSet<String>> = HashMap::new();
    let mut required = refs.clone();
    for o in &book.objs {
        for r in &o.fresh {
            for (_, id, needed) in lookups(o, r, &book.rules) {
                let Some(to) = home.get(key(id)).filter(|t| **t != o.name) else {
                    continue;
                };
                refs.entry(o.name.clone())
                    .or_default()
                    .insert((*to).to_owned());
                if needed {
                    required
                        .entry(o.name.clone())
                        .or_default()
                        .insert((*to).to_owned());
                }
            }
        }
    }
    let names: Vec<String> = book
        .objs
        .iter()
        .filter(|o| copies.contains(o.name.as_str()) && !o.fresh.is_empty())
        .map(|o| o.name.clone())
        .collect();
    copy_order(&names, &refs, &required)
}

/// Inserts records of one object. Gives back the lookups to set afterwards.
async fn insert(
    run: &Arc<Run>,
    out: &Arc<Out>,
    o: &Obj,
    recs: &[&Rec],
    rules: &Rules,
) -> Vec<After> {
    let mut after: Vec<After> = Vec::new();
    let mut items: Vec<(String, Rec)> = Vec::new();
    let mut refused: Vec<(String, String)> = Vec::new();
    // Lookups left blank because the record they point to didn't go in.
    let mut lost: Vec<(String, Vec<String>)> = Vec::new();
    let mut follow: Vec<(usize, Priced)> = Vec::new();
    {
        let ids = out.ids();
        for r in recs {
            if made_by_salesforce(&o.name, r).is_some() {
                continue;
            }
            let from = id_of(r).to_owned();
            match new_record(&o.name, &o.to, &o.write, r, &ids, rules) {
                Ok(New { rec, later, blank }) => {
                    let blank = out.lost(o, r, &blank, &ids);
                    if !blank.is_empty() {
                        lost.push((from.clone(), blank));
                    }
                    let mut put = |field: String, value: AfterValue| {
                        after.push(After {
                            object: o.name.clone(),
                            id: from.clone(),
                            field,
                            value,
                        })
                    };
                    for (field, to) in later {
                        put(field, AfterValue::Lookup(to));
                    }
                    if let Some(s) = status_after(&o.name, r) {
                        put("Status".into(), AfterValue::Status(s));
                    }
                    if follows_standard(&o.name, r) {
                        follow.extend(priced(r, &ids).map(|p| (items.len(), p)));
                    }
                    items.push((from, rec));
                }
                Err(m) => refused.push((from, m)),
            }
        }
    }
    for (from, m) in refused {
        out.ids().pending.remove(key(&from));
        out.failed(run, &o.name, &from, m);
    }
    let each: Each<String> = {
        let (run, out, object) = (run.clone(), out.clone(), o.name.clone());
        Arc::new(move |from: String, r| match r {
            Ok(to) => {
                {
                    let mut ids = out.ids();
                    ids.pending.remove(key(&from));
                    ids.known.insert(key(&from).to_owned(), to.clone());
                }
                out.link(&run, &from, &to);
                out.log(&run, &object, &from, &to, "created", "");
                run.object(&object, |s| s.inserted += 1);
            }
            Err(m) => {
                out.ids().pending.remove(key(&from));
                out.failed(&run, &object, &from, m);
            }
        })
    };
    set_standard_prices(run, o, &mut items, follow).await;
    send_collections(run, "POST", items, each).await;
    for (from, fields) in lost {
        let to = out.ids().known.get(key(&from)).cloned();
        if let Some(to) = to {
            out.partly(run, &o.name, &from, &to, without(&fields));
        }
    }
    let ids = out.ids();
    after.retain(|a| ids.known.contains_key(key(&a.id)));
    after
}

/// What a price is for, in the target: the product (15 characters) and currency.
type Priced = (String, String);

fn priced(rec: &Rec, ids: &Ids) -> Option<Priced> {
    let To::Id(product) = ids.find(text(rec, "Product2Id")?) else {
        return None;
    };
    let currency = text(rec, "CurrencyIsoCode").unwrap_or("").to_owned();
    Some((key(&product).to_owned(), currency))
}

/// Gives the price book entries that follow the standard price the one the target
/// has now: Salesforce refuses them with any other price, and without one.
async fn set_standard_prices<T>(
    run: &Arc<Run>,
    o: &Obj,
    items: &mut [(T, Rec)],
    follow: Vec<(usize, Priced)>,
) {
    let mut products: Vec<String> = follow.iter().map(|(_, (p, _))| p.clone()).collect();
    products.sort();
    products.dedup();
    if products.is_empty() {
        return;
    }
    let mut f = vec!["Id", "Product2Id", "UnitPrice"];
    if o.to.fields.contains_key("CurrencyIsoCode") {
        f.push("CurrencyIsoCode");
    }
    let of = "Pricebook2.IsStandard = true AND Product2Id";
    // Without an answer they go with the source's price, and Salesforce says
    // what's wrong with it.
    let found = select_in(run, Org::To, &o.name, &f, of, &products)
        .await
        .unwrap_or_default();
    let prices: HashMap<Priced, &Value> = found
        .iter()
        .filter_map(|r| {
            let product = key(text(r, "Product2Id")?).to_owned();
            let currency = text(r, "CurrencyIsoCode").unwrap_or("").to_owned();
            Some(((product, currency), r.get("UnitPrice")?))
        })
        .collect();
    for (at, what) in follow {
        if let Some(price) = prices.get(&what) {
            items[at].1.insert("UnitPrice".into(), (*price).clone());
        }
    }
}

/// What's missing from a record whose lookups point to ones that failed.
fn without(fields: &[String]) -> String {
    match fields {
        [one] => {
            format!("It's in without its {one}: the record that points to couldn't be copied.")
        }
        _ => format!(
            "It's in without its {}: the records those point to couldn't be copied.",
            fields.join(", ")
        ),
    }
}

/// The contacts that belong to the target's person accounts: from each pair of a
/// source contact and the target's account, the source contact's Id (15
/// characters) and the target contact's.
async fn person_contacts(
    run: &Arc<Run>,
    pairs: Vec<(String, String)>,
) -> R<HashMap<String, String>> {
    let ids: Vec<String> = pairs.iter().map(|(_, a)| a.clone()).collect();
    let fields = ["Id", "PersonContactId"];
    let found = select_in(run, Org::To, "Account", &fields, "Id", &ids).await?;
    let contact: HashMap<&str, &str> = found
        .iter()
        .filter_map(|r| Some((key(id_of(r)), text(r, "PersonContactId")?)))
        .collect();
    Ok(pairs
        .iter()
        .filter_map(|(c, a)| Some((key(c).to_owned(), (*contact.get(key(a))?).to_owned())))
        .collect())
}

/// After accounts went in: lookups to person accounts' contacts can point at the
/// ones Salesforce made with them.
async fn new_people(run: &Arc<Run>, out: &Out, book: &Book, accounts: &Obj) {
    let pairs: Vec<(String, String)> = {
        let ids = out.ids();
        accounts
            .fresh
            .iter()
            .filter_map(|r| {
                let contact = text(r, "PersonContactId")?;
                let account = ids.known.get(key(id_of(r)))?;
                Some((contact.to_owned(), account.clone()))
            })
            .collect()
    };
    let found = if pairs.is_empty() {
        HashMap::new()
    } else {
        person_contacts(run, pairs).await.unwrap_or_default()
    };
    let mut ids = out.ids();
    let contacts = book.objs.iter().filter(|o| o.name == "Contact");
    for r in contacts.flat_map(|o| &o.fresh) {
        let k = key(id_of(r));
        // One whose account failed isn't there either, and lookups to it say so.
        if truthy(r, "IsPersonAccount") && ids.pending.remove(k) && !found.contains_key(k) {
            out.refused().insert(k.to_owned());
        }
    }
    for (from, to) in &found {
        ids.known.insert(from.clone(), to.clone());
    }
    drop(ids);
    for (from, to) in &found {
        out.link(run, from, to);
    }
}

/// Sets fields that had to wait: one update per record, with all of its fields.
async fn set_after(run: &Arc<Run>, out: &Arc<Out>, book: &Book, after: Vec<After>) {
    let mut records: Vec<(String, String, Rec, u64)> = Vec::new();
    let mut at: HashMap<String, usize> = HashMap::new();
    for a in after {
        let Some(o) = book.objs.iter().find(|o| o.name == a.object) else {
            continue;
        };
        let to = |id: &str| match out.ids().find(id) {
            To::Id(to) => Some(to),
            _ => None,
        };
        let Some(me) = to(&a.id) else { continue };
        let (value, lookup) = match a.value {
            AfterValue::Status(s) => (s, 0),
            AfterValue::Lookup(id) => match to(&id) {
                Some(to) => (to, 1),
                None => {
                    let m = without(&[label_of(o, &a.field)]);
                    out.partly(run, &o.name, &a.id, &me, m);
                    continue;
                }
            },
        };
        if !o.to.fields.get(&a.field).is_some_and(|f| f.updateable) {
            let m = format!(
                "It's in without its {}: Salesforce sets that only when a record is made, and the record it points to went in later.",
                label_of(o, &a.field)
            );
            out.partly(run, &o.name, &a.id, &me, m);
            continue;
        }
        let i = *at.entry(key(&a.id).to_owned()).or_insert_with(|| {
            let mut rec = Rec::new();
            rec.insert("attributes".into(), json!({ "type": a.object }));
            rec.insert("id".into(), Value::String(me));
            records.push((a.object.clone(), a.id.clone(), rec, 0));
            records.len() - 1
        });
        records[i].2.insert(a.field, Value::String(value));
        records[i].3 += lookup;
    }
    let mut objects: Vec<String> = Vec::new();
    for (object, ..) in &records {
        if !objects.contains(object) {
            objects.push(object.clone());
        }
    }
    for object in objects {
        if run.stopped() {
            return;
        }
        let items: Vec<((String, u64), Rec)> = records
            .iter()
            .filter(|r| r.0 == object)
            .map(|(_, from, rec, n)| ((from.clone(), *n), rec.clone()))
            .collect();
        let each: Each<(String, u64)> = {
            let (run, out, object) = (run.clone(), out.clone(), object.clone());
            Arc::new(move |(from, lookups), r| match r {
                Ok(_) => run.update(|s| s.linked += lookups),
                Err(m) => {
                    let to = out.ids().known.get(key(&from)).cloned().unwrap_or_default();
                    let m = format!("It's in, but its last fields couldn't be set: {m}");
                    out.partly(&run, &object, &from, &to, m);
                }
            })
        };
        send_collections(run, "PATCH", items, each).await;
    }
}

/// Gives records already in the target the source's values in the fields that
/// differ.
async fn update(run: &Arc<Run>, out: &Arc<Out>, o: &Obj, differ: &[&Differs], rules: &Rules) {
    let mut items: Vec<((String, String), Rec)> = Vec::new();
    let mut lost: Vec<(&str, &str, Vec<String>)> = Vec::new();
    let mut follow: Vec<(usize, Priced)> = Vec::new();
    let mut nothing = 0;
    {
        let ids = out.ids();
        for (at, differ) in differ {
            let (r, to) = &o.there[*at];
            let lookups = out.lost(o, r, differ, &ids);
            if !lookups.is_empty() {
                lost.push((id_of(r), to, lookups));
            }
            match changed_record(&o.name, &o.to, differ, r, to, &ids, rules) {
                Some(mut rec) => {
                    // Following the standard price, or not any more, takes a price.
                    if let Some(price) = r
                        .get("UnitPrice")
                        .filter(|_| rec.contains_key("UseStandardPrice"))
                    {
                        rec.insert("UnitPrice".into(), price.clone());
                        if follows_standard(&o.name, r) {
                            follow.extend(priced(r, &ids).map(|p| (items.len(), p)));
                        }
                    }
                    items.push(((id_of(r).to_owned(), to.clone()), rec));
                }
                // Only a lookup to a record that didn't go in.
                None => nothing += 1,
            }
        }
    }
    if nothing > 0 {
        run.object(&o.name, |s| s.differs -= nothing);
    }
    for (from, to, fields) in lost {
        let m = format!(
            "Its {} still differs: the record to point it at couldn't be copied.",
            fields.join(", ")
        );
        out.partly(run, &o.name, from, to, m);
    }
    let each: Each<(String, String)> = {
        let (run, out, object) = (run.clone(), out.clone(), o.name.clone());
        Arc::new(move |(from, to), r| match r {
            Ok(_) => {
                out.log(&run, &object, &from, &to, "updated", "");
                run.object(&object, |s| s.updated += 1);
            }
            Err(m) => out.failed(&run, &object, &from, m),
        })
    };
    set_standard_prices(run, o, &mut items, follow).await;
    send_collections(run, "PATCH", items, each).await;
}

/// Says how it went, on the page and in the log folder.
fn finish(run: &Run, log_dir: &Path) {
    let by_person = run.by_person.load(Ordering::SeqCst);
    run.update(|s| {
        let cut = by_person || s.error.is_some();
        for o in s.objects.iter_mut() {
            if matches!(o.state, "queued" | "copying") {
                let some = o.inserted + o.updated > 0;
                o.state = match (some, cut) {
                    (true, _) => "done",
                    (false, true) => "skipped",
                    (false, false) if o.failed > 0 => "failed",
                    (false, false) => "done",
                };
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
        "createdBy": "sfDesk copy",
        "from": { "name": s.from_name, "username": s.from, "orgId": run.from.org_id },
        "to": { "name": s.to_name, "username": s.to, "orgId": run.to.org_id },
        "started": s.started,
        "finished": s.finished,
        "state": s.state,
        "problem": s.error,
        "emailsSwitchedOff": s.emails_off,
        "lookupsSetAfterwards": s.linked,
        "objects": s.objects.iter().filter(|o| o.copy || o.update).map(|o| json!({
            "name": o.name,
            "created": o.inserted,
            "updated": o.updated,
            "failed": o.failed,
            "notFinished": o.partly,
            "log": format!("{}.csv", o.name),
        })).collect::<Vec<_>>(),
    });
    if let Ok(t) = serde_json::to_string_pretty(&summary) {
        let _ = std::fs::write(log_dir.join("copy.json"), t);
    }
}
