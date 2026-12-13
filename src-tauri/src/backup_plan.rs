//! What the Backup page keeps for each connection (its plan: folder, objects left
//! out, files, metadata, changes only, schedule, how many to keep), the backups
//! already in a folder (history), keeping only the newest ones, and the clock that
//! starts scheduled backups while sfDesk is open.
//!
//! Plans live in backup-plans.json in the app's config folder, by username.

use crate::backup_zip::{is_zip, read_manifest, remove_backup};
use crate::commands::{join_err, AppState, R};
use crate::sf::{self, SfError};
use chrono::{DateTime, Datelike, Duration as Days, Local, NaiveTime, TimeZone, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State};

fn invalid(message: impl Into<String>) -> SfError {
    SfError::Invalid(message.into())
}

/// Most backups a history lists, and most objects a plan names.
const MAX_HISTORY: usize = 500;
const MAX_NAMES: usize = 3000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Schedule {
    /// off, day or week.
    pub every: String,
    /// "HH:MM" on this computer's clock.
    pub at: String,
    /// For a weekly backup: 0 Sunday to 6 Saturday.
    pub day: u8,
}

impl Default for Schedule {
    fn default() -> Self {
        Self {
            every: "off".into(),
            at: "02:00".into(),
            day: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Plan {
    /// Where backups go: each one gets a new folder inside it.
    pub folder: Option<String>,
    /// Objects with records that backups skip. Everything else with records is
    /// backed up, objects added to the org later too.
    pub leave_out: Vec<String>,
    /// Objects Salesforce wouldn't count that backups try anyway.
    pub also_try: Vec<String>,
    /// Attachments, documents and Salesforce Files.
    pub files: bool,
    /// The org's setup and code, from the Metadata API.
    pub metadata: bool,
    /// Copy only records changed since the last backup in the folder.
    pub changes: bool,
    /// Pack each finished backup into one .zip instead of leaving a folder.
    pub zip: bool,
    pub schedule: Schedule,
    /// Keep this many backups of the connection in the folder; 0 keeps all.
    pub keep: u32,
    /// The connection's name and org ID when the plan was saved, for scheduled
    /// backups.
    pub name: String,
    pub org_id: Option<String>,
    /// When the schedule last started a backup, or was turned on.
    pub last_auto: Option<String>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct PlansFile {
    plans: BTreeMap<String, Plan>,
}

fn file(dir: &Path) -> PathBuf {
    dir.join("backup-plans.json")
}

/// One change at a time to the file.
static FILE: Mutex<()> = Mutex::new(());

/// Every plan, by username; a missing or damaged file means none.
pub fn load(dir: &Path) -> BTreeMap<String, Plan> {
    std::fs::read_to_string(file(dir))
        .ok()
        .and_then(|s| serde_json::from_str::<PlansFile>(&s).ok())
        .map(|f| {
            f.plans
                .into_iter()
                .filter_map(|(k, p)| Some((sf::check_target(&k).ok()?, clean(p))))
                .collect()
        })
        .unwrap_or_default()
}

fn save(dir: &Path, plans: &BTreeMap<String, Plan>) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    let tmp = dir.join("backup-plans.json.tmp");
    let f = PlansFile {
        plans: plans.clone(),
    };
    std::fs::write(&tmp, serde_json::to_vec_pretty(&f)?)?;
    std::fs::rename(tmp, file(dir))
}

/// Applies `change` to the plans and writes them back.
fn change<T>(dir: &Path, change: impl FnOnce(&mut BTreeMap<String, Plan>) -> R<T>) -> R<T> {
    let _turn = FILE.lock().map_err(join_err)?;
    let mut plans = load(dir);
    let out = change(&mut plans)?;
    save(dir, &plans).map_err(|e| invalid(format!("Couldn't save the backup plan: {e}")))?;
    Ok(out)
}

/// "HH:MM", or None.
pub fn parse_at(at: &str) -> Option<NaiveTime> {
    let (h, m) = at.split_once(':')?;
    if h.len() != 2 || m.len() != 2 {
        return None;
    }
    NaiveTime::from_hms_opt(h.parse().ok()?, m.parse().ok()?, 0)
}

fn names(list: Vec<String>) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    list.into_iter()
        .filter_map(|n| sf::check_api_name(n.trim()).ok())
        .filter(|n| seen.insert(n.to_lowercase()))
        .take(MAX_NAMES)
        .collect()
}

/// A plan with only values sfDesk can use: a damaged file or an odd value from
/// the page falls back to the defaults.
pub fn clean(p: Plan) -> Plan {
    let schedule = Schedule {
        every: if matches!(p.schedule.every.as_str(), "day" | "week") {
            p.schedule.every
        } else {
            "off".into()
        },
        at: if parse_at(&p.schedule.at).is_some() {
            p.schedule.at
        } else {
            "02:00".into()
        },
        day: p.schedule.day.min(6),
    };
    Plan {
        folder: p
            .folder
            .filter(|f| !f.trim().is_empty() && Path::new(f).is_absolute() && f.len() < 4096),
        leave_out: names(p.leave_out),
        also_try: names(p.also_try),
        files: p.files,
        metadata: p.metadata,
        changes: p.changes,
        zip: p.zip,
        schedule,
        keep: p.keep.min(999),
        name: p
            .name
            .chars()
            .filter(|c| !c.is_control())
            .take(80)
            .collect(),
        org_id: p.org_id.filter(|id| {
            (id.len() == 15 || id.len() == 18)
                && id.starts_with("00D")
                && id.chars().all(|c| c.is_ascii_alphanumeric())
        }),
        last_auto: p
            .last_auto
            .filter(|t| DateTime::parse_from_rfc3339(t).is_ok()),
    }
}

/// A connection's plan; the default one when there is none.
pub fn plan_for(dir: &Path, username: &str) -> Plan {
    load(dir).remove(username).unwrap_or_default()
}

/// Notes that the schedule started a backup.
pub fn mark_started(dir: &Path, username: &str, at: DateTime<Utc>) {
    let _ = change(dir, |plans| {
        if let Some(p) = plans.get_mut(username) {
            p.last_auto = Some(at.to_rfc3339());
        }
        Ok(())
    });
}

#[tauri::command]
pub fn backup_plan_get(state: State<'_, AppState>, target: String) -> R<Plan> {
    let t = sf::check_target(&target)?;
    Ok(plan_for(&state.dir, &t))
}

/// Saves a connection's plan. Turning the schedule on, or changing it, starts its
/// clock now, so the first scheduled backup is the next one due, not one missed.
#[tauri::command]
pub fn backup_plan_set(state: State<'_, AppState>, target: String, plan: Plan) -> R<Plan> {
    let t = sf::check_target(&target)?;
    let mut plan = clean(plan);
    change(&state.dir, |plans| {
        let old = plans.get(&t);
        plan.last_auto = match old {
            Some(o) if o.schedule == plan.schedule => o.last_auto.clone(),
            _ if plan.schedule.every != "off" => Some(Utc::now().to_rfc3339()),
            _ => None,
        };
        plans.insert(t.clone(), plan.clone());
        Ok(plan)
    })
}

// ---------------------------------------------------------------------------
// The schedule
// ---------------------------------------------------------------------------

/// A local date and time, on a day the clocks change too.
fn local(date: chrono::NaiveDate, at: NaiveTime) -> Option<DateTime<Local>> {
    let naive = date.and_time(at);
    Local
        .from_local_datetime(&naive)
        .earliest()
        // In the hour the clocks skip, an hour later.
        .or_else(|| {
            Local
                .from_local_datetime(&(naive + Days::hours(1)))
                .earliest()
        })
}

/// The latest time the schedule names that isn't after `now`.
pub fn last_slot(s: &Schedule, now: DateTime<Local>) -> Option<DateTime<Local>> {
    let at = parse_at(&s.at)?;
    let today = now.date_naive();
    match s.every.as_str() {
        "day" => {
            let slot = local(today, at)?;
            if slot <= now {
                Some(slot)
            } else {
                local(today - Days::days(1), at)
            }
        }
        "week" => {
            let back = (today.weekday().num_days_from_sunday() + 7 - u32::from(s.day)) % 7;
            let day = today - Days::days(i64::from(back));
            let slot = local(day, at)?;
            if slot <= now {
                Some(slot)
            } else {
                local(day - Days::days(7), at)
            }
        }
        _ => None,
    }
}

/// Whether a scheduled backup is due: a time the schedule names has passed since
/// it last started one (or was turned on). One missed while sfDesk was closed runs
/// when it opens.
pub fn due(s: &Schedule, last: Option<&str>, now: DateTime<Local>) -> bool {
    let Some(slot) = last_slot(s, now) else {
        return false;
    };
    let Some(last) = last.and_then(|t| DateTime::parse_from_rfc3339(t).ok()) else {
        return false;
    };
    last < slot
}

/// Starts the backups whose time has come, one at a time, every minute while
/// sfDesk is open. The first look waits two minutes after it opens.
pub fn start_clock(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(120)).await;
        loop {
            let state = app.state::<AppState>();
            let now = Local::now();
            let ready = load(&state.dir)
                .into_iter()
                .find(|(_, p)| p.folder.is_some() && due(&p.schedule, p.last_auto.as_deref(), now));
            if let Some((username, plan)) = ready {
                if !crate::backup::is_running(&state) {
                    mark_started(&state.dir, &username, Utc::now());
                    if let Err(e) =
                        crate::backup::start_scheduled(&app, &state, &username, plan).await
                    {
                        crate::backup::notify(
                            &app,
                            "Scheduled backup didn't start",
                            &format!("{username}: {e}"),
                        );
                    }
                }
            }
            tokio::time::sleep(std::time::Duration::from_secs(60)).await;
        }
    });
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

/// A backup found in a folder, from its backup.json.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Past {
    pub path: String,
    pub folder_name: String,
    pub username: String,
    pub org_name: String,
    pub started: String,
    pub finished: Option<String>,
    pub state: String,
    /// full or changes.
    pub kind: String,
    /// manual or schedule.
    pub trigger: String,
    pub records: u64,
    pub bytes: u64,
    pub objects: u64,
    pub failed: u64,
    pub files: Option<Value>,
    pub metadata: Option<Value>,
    /// The size of the zip, when the backup is one.
    pub zip_bytes: Option<u64>,
    /// The org's ID, when the backup knew it.
    pub org_id: Option<String>,
}

/// Whether two org IDs name the same org; true when either is unknown. A
/// refreshed sandbox keeps its usernames but gets a new org ID.
pub fn same_org(a: Option<&str>, b: Option<&str>) -> bool {
    match (a, b) {
        (Some(a), Some(b)) if !a.is_empty() && !b.is_empty() => {
            a.get(..15).unwrap_or(a) == b.get(..15).unwrap_or(b)
        }
        _ => true,
    }
}

/// What a backup.json says, when sfDesk wrote it.
pub fn read_past(path: &Path, json: &Value) -> Option<Past> {
    let by = json.get("createdBy").and_then(Value::as_str)?;
    if !by.starts_with("sfDesk") {
        return None;
    }
    let s = |k: &str| json.get(k).and_then(Value::as_str).unwrap_or("").to_owned();
    let org = json.get("org").cloned().unwrap_or(Value::Null);
    let objects = json
        .get("objects")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let state_of = |o: &Value| {
        o.get("state")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned()
    };
    Some(Past {
        path: path.to_string_lossy().into_owned(),
        folder_name: path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default(),
        username: org
            .get("username")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned(),
        org_name: org
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned(),
        started: s("started"),
        finished: json
            .get("finished")
            .and_then(Value::as_str)
            .map(str::to_owned),
        state: s("state"),
        kind: json
            .get("kind")
            .and_then(Value::as_str)
            .unwrap_or("full")
            .to_owned(),
        trigger: json
            .get("trigger")
            .and_then(Value::as_str)
            .unwrap_or("manual")
            .to_owned(),
        records: json.get("records").and_then(Value::as_u64).unwrap_or(0),
        bytes: json.get("bytes").and_then(Value::as_u64).unwrap_or(0),
        objects: objects.iter().filter(|o| state_of(o) == "done").count() as u64,
        failed: objects.iter().filter(|o| state_of(o) == "failed").count() as u64,
        files: json.get("files").filter(|v| !v.is_null()).cloned(),
        metadata: json.get("metadata").filter(|v| !v.is_null()).cloned(),
        zip_bytes: (path.is_file() && is_zip(path))
            .then(|| std::fs::metadata(path).map(|m| m.len()).unwrap_or(0)),
        org_id: org
            .get("orgId")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_owned),
    })
}

/// The backups sfDesk made in `folder`, folders and zips, newest first.
pub fn read_history(folder: &Path) -> Vec<Past> {
    let Ok(entries) = std::fs::read_dir(folder) else {
        return Vec::new();
    };
    let mut out: Vec<Past> = entries
        .flatten()
        .filter_map(|e| {
            let json = read_manifest(&e.path())?;
            read_past(&e.path(), &json)
        })
        .collect();
    out.sort_by(|a, b| b.started.cmp(&a.started));
    out.truncate(MAX_HISTORY);
    out
}

/// A backup sfDesk made: a real folder, or a zip, with sfDesk's backup.json.
fn backup_dir(path: &str) -> R<(PathBuf, Value)> {
    let p = PathBuf::from(path);
    let gone = || invalid("That backup isn't there any more.");
    if !p.is_absolute() {
        return Err(gone());
    }
    let json = read_manifest(&p).ok_or_else(gone)?;
    read_past(&p, &json)
        .ok_or_else(|| invalid("sfDesk didn't make that folder, so it leaves it alone."))?;
    Ok((p, json))
}

/// The backups in a plan's folder, newest first.
#[tauri::command]
pub async fn backup_history(folder: String) -> R<Vec<Past>> {
    let p = PathBuf::from(&folder);
    if !p.is_absolute() {
        return Ok(Vec::new());
    }
    tauri::async_runtime::spawn_blocking(move || read_history(&p))
        .await
        .map_err(join_err)
}

/// One backup's backup.json, for its details and to compare two backups.
#[tauri::command]
pub fn backup_manifest(path: String) -> R<Value> {
    Ok(backup_dir(&path)?.1)
}

/// Shows a backup's folder or zip in Finder or File Explorer.
#[tauri::command]
pub fn backup_reveal(path: String) -> R<()> {
    let (p, _) = backup_dir(&path)?;
    tauri_plugin_opener::reveal_item_in_dir(&p)
        .map_err(|e| invalid(format!("Couldn't show the folder: {e}")))
}

/// Deletes a backup's folder or zip, after the page asked. Only backups sfDesk
/// made, and never the one being written.
#[tauri::command]
pub async fn backup_delete(state: State<'_, AppState>, path: String) -> R<()> {
    let (p, _) = backup_dir(&path)?;
    if crate::backup::running_folder(&state).is_some_and(|f| f == p) {
        return Err(invalid("That backup is still running. Stop it first."));
    }
    tauri::async_runtime::spawn_blocking(move || remove_backup(&p))
        .await
        .map_err(join_err)?
        .map_err(|e| invalid(format!("Couldn't delete the backup: {e}")))
}

/// The backups of `username` to delete so only the newest `keep` stay. When
/// backups copy changes only, the newest full backup and everything after it
/// stay too: they're needed to put the records back together. Backups still
/// running, and other connections' backups, are never picked.
pub fn retention_victims(history: &[Past], username: &str, keep: u32) -> Vec<String> {
    if keep == 0 {
        return Vec::new();
    }
    let mine: Vec<&Past> = history
        .iter()
        .filter(|p| p.username == username && p.state != "running" && p.state != "stopping")
        .collect();
    // Newest first: the newest full backup that finished, and what came after it.
    let base = mine
        .iter()
        .position(|p| p.kind == "full" && p.state == "done")
        .unwrap_or(0);
    let protect = (keep as usize).max(base + 1);
    mine.iter().skip(protect).map(|p| p.path.clone()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn at(y: i32, mo: u32, d: u32, h: u32, mi: u32) -> DateTime<Local> {
        Local.with_ymd_and_hms(y, mo, d, h, mi, 0).unwrap()
    }

    fn daily(at: &str) -> Schedule {
        Schedule {
            every: "day".into(),
            at: at.into(),
            day: 0,
        }
    }

    #[test]
    fn reads_times() {
        assert_eq!(parse_at("02:30"), NaiveTime::from_hms_opt(2, 30, 0));
        assert_eq!(parse_at("2:30"), None);
        assert_eq!(parse_at("24:00"), None);
        assert_eq!(parse_at("ab:cd"), None);
    }

    #[test]
    fn finds_the_last_slot() {
        // Sunday 13 December 2026.
        let now = at(2026, 12, 13, 9, 0);
        assert_eq!(
            last_slot(&daily("02:00"), now),
            Some(at(2026, 12, 13, 2, 0))
        );
        assert_eq!(
            last_slot(&daily("22:00"), now),
            Some(at(2026, 12, 12, 22, 0))
        );
        let weekly = |day: u8, t: &str| Schedule {
            every: "week".into(),
            at: t.into(),
            day,
        };
        assert_eq!(
            last_slot(&weekly(0, "02:00"), now),
            Some(at(2026, 12, 13, 2, 0))
        );
        assert_eq!(
            last_slot(&weekly(0, "10:00"), now),
            Some(at(2026, 12, 6, 10, 0))
        );
        assert_eq!(
            last_slot(&weekly(5, "18:00"), now),
            Some(at(2026, 12, 11, 18, 0))
        );
        assert_eq!(last_slot(&Schedule::default(), now), None);
    }

    #[test]
    fn knows_when_a_backup_is_due() {
        let now = at(2026, 12, 13, 9, 0);
        let s = daily("02:00");
        let iso = |d: DateTime<Local>| d.to_rfc3339();
        assert!(due(&s, Some(&iso(at(2026, 12, 12, 2, 1))), now));
        assert!(!due(&s, Some(&iso(at(2026, 12, 13, 2, 1))), now));
        // Turned on at 3 AM: the first one is tomorrow.
        assert!(!due(&s, Some(&iso(at(2026, 12, 13, 3, 0))), now));
        // Closed for a week: one catch-up backup, not seven.
        assert!(due(&s, Some(&iso(at(2026, 12, 6, 2, 1))), now));
        assert!(!due(&s, None, now));
        assert!(!due(
            &Schedule::default(),
            Some(&iso(at(2026, 1, 1, 0, 0))),
            now
        ));
    }

    #[test]
    fn cleans_plans() {
        let p = clean(Plan {
            folder: Some("relative/path".into()),
            leave_out: vec!["Account".into(), "account".into(), "Bad Name".into()],
            schedule: Schedule {
                every: "hourly".into(),
                at: "9".into(),
                day: 9,
            },
            keep: 5000,
            org_id: Some("001000000000001".into()),
            last_auto: Some("yesterday".into()),
            ..Plan::default()
        });
        assert_eq!(p.folder, None);
        assert_eq!(p.leave_out, vec!["Account".to_string()]);
        assert_eq!(
            p.schedule,
            Schedule {
                every: "off".into(),
                at: "02:00".into(),
                day: 6
            }
        );
        assert_eq!(p.keep, 999);
        assert_eq!(p.org_id, None);
        assert_eq!(p.last_auto, None);
    }

    #[test]
    fn keeps_plans_by_connection() {
        let dir = crate::dataio::private_dir("plan-test").unwrap();
        assert_eq!(plan_for(&dir, "a@x.com"), Plan::default());
        change(&dir, |plans| {
            plans.insert(
                "a@x.com".into(),
                Plan {
                    files: true,
                    ..Plan::default()
                },
            );
            Ok(())
        })
        .unwrap();
        assert!(plan_for(&dir, "a@x.com").files);
        mark_started(&dir, "a@x.com", Utc::now());
        assert!(plan_for(&dir, "a@x.com").last_auto.is_some());
        std::fs::write(file(&dir), "not json").unwrap();
        assert_eq!(plan_for(&dir, "a@x.com"), Plan::default());
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn past(path: &str, user: &str, kind: &str, state: &str, started: &str) -> Past {
        Past {
            path: path.into(),
            folder_name: path.into(),
            username: user.into(),
            org_name: String::new(),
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
            org_id: None,
        }
    }

    #[test]
    fn same_org_goes_by_the_first_15_characters() {
        assert!(same_org(
            Some("00D000000000001"),
            Some("00D000000000001AAA")
        ));
        assert!(!same_org(Some("00D000000000001"), Some("00D000000000002")));
        assert!(same_org(None, Some("00D000000000002")));
        assert!(same_org(Some(""), Some("00D000000000002")));
    }

    #[test]
    fn keeps_the_newest_backups() {
        let h = vec![
            past("6", "a", "full", "running", "6"),
            past("5", "a", "full", "done", "5"),
            past("4", "b", "full", "done", "4"),
            past("3", "a", "full", "failed", "3"),
            past("2", "a", "full", "done", "2"),
            past("1", "a", "full", "done", "1"),
        ];
        assert_eq!(
            retention_victims(&h, "a", 2),
            vec!["2".to_string(), "1".to_string()]
        );
        assert_eq!(retention_victims(&h, "a", 0), Vec::<String>::new());
        assert_eq!(retention_victims(&h, "a", 9), Vec::<String>::new());
        // Changes only: the full backup they build on stays.
        let h = vec![
            past("4", "a", "changes", "done", "4"),
            past("3", "a", "changes", "done", "3"),
            past("2", "a", "full", "done", "2"),
            past("1", "a", "full", "done", "1"),
        ];
        assert_eq!(retention_victims(&h, "a", 1), vec!["1".to_string()]);
    }

    #[test]
    fn reads_history() {
        let dir = crate::dataio::private_dir("history-test").unwrap();
        let write = |name: &str, v: Value| {
            std::fs::create_dir(dir.join(name)).unwrap();
            std::fs::write(dir.join(name).join("backup.json"), v.to_string()).unwrap();
        };
        write(
            "old",
            json!({ "createdBy": "sfDesk 1.0.0", "org": { "username": "a@x.com" }, "started": "2026-12-01T00:00:00Z", "state": "done", "records": 5, "objects": [{ "state": "done" }, { "state": "failed" }] }),
        );
        write(
            "new",
            json!({ "createdBy": "sfDesk 1.0.0", "org": { "username": "a@x.com" }, "started": "2026-12-12T00:00:00Z", "state": "done", "kind": "changes", "trigger": "schedule" }),
        );
        write("other", json!({ "createdBy": "Someone else" }));
        write(
            "zipped",
            json!({ "createdBy": "sfDesk 1.0.0", "org": { "username": "a@x.com" }, "started": "2026-12-13T00:00:00Z", "state": "done" }),
        );
        let z = crate::backup_zip::zip_backup(&dir.join("zipped"), &|| false, &|_, _| {}).unwrap();
        std::fs::write(dir.join("half.zip.part"), "x").unwrap();
        std::fs::create_dir(dir.join("empty")).unwrap();
        let h = read_history(&dir);
        assert_eq!(h.len(), 3);
        assert_eq!(h[0].folder_name, "zipped.zip");
        assert_eq!(h[0].zip_bytes, Some(z.size));
        assert_eq!(h[1].zip_bytes, None);
        assert!(backup_dir(&z.path.to_string_lossy()).is_ok());
        let h = &h[1..];
        assert_eq!(h[0].folder_name, "new");
        assert_eq!(
            (h[0].kind.as_str(), h[0].trigger.as_str()),
            ("changes", "schedule")
        );
        assert_eq!(
            (h[1].records, h[1].objects, h[1].failed, h[1].kind.as_str()),
            (5, 1, 1, "full")
        );
        assert!(backup_dir(&dir.join("other").to_string_lossy()).is_err());
        assert!(backup_dir(&dir.join("old").to_string_lossy()).is_ok());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
