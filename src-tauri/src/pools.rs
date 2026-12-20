//! Scratch org pools: a few scratch orgs kept ready, so one is there the moment it's
//! needed instead of minutes later. A pool names a Dev Hub, a scratch org definition,
//! how long each org lasts, how many to keep and the alias they get.
//!
//! sfDesk keeps the pools, and which orgs belong to which pool, in pools.json in its
//! config folder. The file holds usernames, aliases and the definition, never a sign-in.
//!
//! Orgs are only created when the person clicks Fill pool, one per call, since each
//! one counts against the Dev Hub's daily and active scratch org limits. Deleting an
//! org works only for an org that is in the pool, and sf itself refuses anything that
//! isn't a scratch org.

use crate::commands::{args, get_sf, AppState, TempFile, R};
use crate::sf::{self, Ran, SfError};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, State};

/// Most pools sfDesk keeps.
pub const MAX_POOLS: usize = 20;
/// Most orgs one pool keeps ready.
pub const MAX_SIZE: u8 = 10;
const MAX_NAME: usize = 40;
const MAX_PREFIX: usize = 40;
const MAX_FILE_NAME: usize = 120;
/// More members than this means the file was edited by hand; the rest are dropped.
const MAX_MEMBERS: usize = 50;

/// One pool. `members` are the usernames of its ready orgs, oldest first.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Pool {
    pub id: String,
    pub name: String,
    /// The Dev Hub's username.
    pub hub: String,
    /// The scratch org definition sf receives.
    pub definition: Value,
    /// The definition file the pool was made from, shown as a reminder only.
    #[serde(default)]
    pub file_name: Option<String>,
    pub days: u8,
    pub size: u8,
    /// Orgs are named `<prefix>-1`, `<prefix>-2` and so on.
    pub prefix: String,
    #[serde(default)]
    pub members: Vec<String>,
}

/// A pool as the edit form sends it. `id` is None for a new pool. Members can't be
/// set this way: only creating, taking and deleting orgs change them.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PoolInput {
    pub id: Option<String>,
    pub name: String,
    pub hub: String,
    pub definition: Value,
    #[serde(default)]
    pub file_name: Option<String>,
    pub days: u8,
    pub size: u8,
    pub prefix: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct PoolsFile {
    #[serde(default)]
    pools: Vec<Pool>,
}

fn bad(m: &str) -> SfError {
    SfError::Invalid(m.to_owned())
}

/// A pool id: lowercase letters and digits, as `new_id` makes them.
fn check_id(id: &str) -> R<String> {
    let ok = !id.is_empty()
        && id.len() <= 24
        && id
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit());
    if ok {
        Ok(id.to_owned())
    } else {
        Err(bad("That pool isn't valid."))
    }
}

fn new_id(taken: &[Pool]) -> String {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or_default();
    let mut n = nanos as u64;
    loop {
        let id = format!("p{n:x}");
        if !taken.iter().any(|p| p.id == id) {
            return id;
        }
        n = n.wrapping_add(1);
    }
}

/// Short text a person typed: trimmed, without control characters, at most `max` characters.
fn check_text(v: &str, max: usize, what: &str) -> R<String> {
    let v = v.trim();
    if v.is_empty() {
        return Err(SfError::Invalid(format!("Give the pool a {what}.")));
    }
    if v.chars().count() > max || v.chars().any(char::is_control) {
        return Err(SfError::Invalid(format!(
            "Use a shorter {what}, up to {max} characters."
        )));
    }
    Ok(v.to_owned())
}

/// The alias prefix: a valid alias that a number can follow.
pub fn check_prefix(p: &str) -> R<String> {
    let p = p.trim();
    // No spaces: sfDesk names the orgs it makes the way sf recommends.
    let ok = sf::check_alias(p).is_ok()
        && !p.contains(' ')
        && p.len() <= MAX_PREFIX
        && !p.ends_with('-')
        && !p.ends_with('.');
    if ok {
        Ok(p.to_owned())
    } else {
        Err(bad(
            "Start the org names with letters or numbers, like pool-qa. Dots, dashes and underscores can go in between.",
        ))
    }
}

/// An alias for a new org in the pool: the prefix, a dash and a number from 1 to 9999.
pub fn check_pool_alias(prefix: &str, alias: &str) -> R<String> {
    let n = alias
        .strip_prefix(prefix)
        .and_then(|rest| rest.strip_prefix('-'))
        .unwrap_or_default();
    let ok = !n.is_empty()
        && n.len() <= 4
        && !n.starts_with('0')
        && n.chars().all(|c| c.is_ascii_digit());
    if ok {
        sf::check_alias(alias)
    } else {
        Err(SfError::Invalid(format!(
            "Orgs in this pool are named {prefix}-1, {prefix}-2 and so on."
        )))
    }
}

/// Only the name of a definition file, not where it was.
fn file_name(v: Option<&str>) -> Option<String> {
    let v = v?.trim();
    let base = v.rsplit(['/', '\\']).next().unwrap_or(v);
    let clean: String = base
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_FILE_NAME)
        .collect();
    (!clean.is_empty()).then_some(clean)
}

/// Checks a pool from the edit form against the other pools. Names and prefixes
/// must differ, so two pools never hand out the same aliases.
pub fn check_pool(input: PoolInput, others: &[Pool], members: Vec<String>) -> R<Pool> {
    let id = match input.id {
        Some(id) => check_id(&id)?,
        None => new_id(others),
    };
    let name = check_text(&input.name, MAX_NAME, "name")?;
    let hub = sf::check_target(&input.hub)?;
    sf::check_definition(&input.definition)?;
    if !(1..=30).contains(&input.days) {
        return Err(bad("A scratch org can last from 1 to 30 days."));
    }
    if !(1..=MAX_SIZE).contains(&input.size) {
        return Err(bad("A pool keeps from 1 to 10 orgs ready."));
    }
    let prefix = check_prefix(&input.prefix)?;
    let others = others.iter().filter(|p| p.id != id);
    for p in others {
        if p.name.eq_ignore_ascii_case(&name) {
            return Err(SfError::Invalid(format!(
                "There is already a pool called {name}."
            )));
        }
        if p.prefix.eq_ignore_ascii_case(&prefix) {
            return Err(SfError::Invalid(format!(
                "The pool {} already names its orgs {prefix}-1, {prefix}-2. Pick another start.",
                p.name
            )));
        }
    }
    Ok(Pool {
        id,
        name,
        hub,
        definition: input.definition,
        file_name: file_name(input.file_name.as_deref()),
        days: input.days,
        size: input.size,
        prefix,
        members,
    })
}

/// Keeps only pools and members that check out, so a hand-edited file can't break the app.
fn clean(pools: Vec<Pool>) -> Vec<Pool> {
    let mut out: Vec<Pool> = Vec::new();
    for p in pools.into_iter().take(MAX_POOLS) {
        let mut members: Vec<String> = Vec::new();
        for m in p.members.iter().take(MAX_MEMBERS) {
            if let Ok(m) = sf::check_target(m) {
                if !members.contains(&m) && !out.iter().any(|o| o.members.contains(&m)) {
                    members.push(m);
                }
            }
        }
        let input = PoolInput {
            id: Some(p.id),
            name: p.name,
            hub: p.hub,
            definition: p.definition,
            file_name: p.file_name,
            days: p.days,
            size: p.size,
            prefix: p.prefix,
        };
        if let Ok(pool) = check_pool(input, &out, members) {
            if !out.iter().any(|o| o.id == pool.id) {
                out.push(pool);
            }
        }
    }
    out
}

fn path(dir: &Path) -> PathBuf {
    dir.join("pools.json")
}

/// Reads the pools; a missing or damaged file means none.
pub fn load(dir: &Path) -> Vec<Pool> {
    std::fs::read_to_string(path(dir))
        .ok()
        .and_then(|s| serde_json::from_str::<PoolsFile>(&s).ok())
        .map(|f| clean(f.pools))
        .unwrap_or_default()
}

/// Writes atomically: a temp file, then a rename.
fn save(dir: &Path, pools: &[Pool]) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    let tmp = dir.join("pools.json.tmp");
    let file = PoolsFile {
        pools: pools.to_vec(),
    };
    std::fs::write(&tmp, serde_json::to_vec_pretty(&file)?)?;
    std::fs::rename(tmp, path(dir))
}

/// One change at a time to the file.
static FILE: Mutex<()> = Mutex::new(());

/// Reads the pools, applies `change` and writes them back. Returns every pool.
fn change(dir: &Path, change: impl FnOnce(&mut Vec<Pool>) -> R<()>) -> R<Vec<Pool>> {
    let _turn = FILE
        .lock()
        .map_err(|_| bad("Internal error: pools are locked."))?;
    let mut pools = load(dir);
    change(&mut pools)?;
    save(dir, &pools)?;
    Ok(pools)
}

fn find(dir: &Path, id: &str) -> R<Pool> {
    let id = check_id(id)?;
    let _turn = FILE
        .lock()
        .map_err(|_| bad("Internal error: pools are locked."))?;
    load(dir)
        .into_iter()
        .find(|p| p.id == id)
        .ok_or_else(|| bad("That pool isn't there any more."))
}

fn remove_members(pools: &mut [Pool], users: &[String]) {
    for p in pools.iter_mut() {
        p.members.retain(|m| !users.contains(m));
    }
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn pools_list(state: State<'_, AppState>) -> R<Vec<Pool>> {
    let _turn = FILE
        .lock()
        .map_err(|_| bad("Internal error: pools are locked."))?;
    Ok(load(&state.dir))
}

/// Adds a pool, or changes one. Its orgs stay as they are.
#[tauri::command]
pub fn pool_save(state: State<'_, AppState>, pool: PoolInput) -> R<Vec<Pool>> {
    change(&state.dir, |pools| {
        let existing = match &pool.id {
            Some(id) => Some(
                pools
                    .iter()
                    .position(|p| &p.id == id)
                    .ok_or_else(|| bad("That pool isn't there any more."))?,
            ),
            None => None,
        };
        if existing.is_none() && pools.len() >= MAX_POOLS {
            return Err(bad("sfDesk keeps up to 20 pools."));
        }
        let members = existing
            .map(|i| pools[i].members.clone())
            .unwrap_or_default();
        let checked = check_pool(pool, pools, members)?;
        match existing {
            Some(i) => pools[i] = checked,
            None => pools.push(checked),
        }
        Ok(())
    })
}

/// Forgets a pool. Its orgs are not touched: they stay as connections.
#[tauri::command]
pub fn pool_delete(state: State<'_, AppState>, id: String) -> R<Vec<Pool>> {
    let id = check_id(&id)?;
    change(&state.dir, |pools| {
        pools.retain(|p| p.id != id);
        Ok(())
    })
}

/// Hands out an org: it leaves the pool and is the person's to use.
#[tauri::command]
pub fn pool_take(state: State<'_, AppState>, id: String, username: String) -> R<Vec<Pool>> {
    let id = check_id(&id)?;
    let user = sf::check_target(&username)?;
    change(&state.dir, |pools| {
        let p = pools
            .iter_mut()
            .find(|p| p.id == id)
            .ok_or_else(|| bad("That pool isn't there any more."))?;
        if !p.members.contains(&user) {
            return Err(bad("That org isn't in this pool any more."));
        }
        p.members.retain(|m| *m != user);
        Ok(())
    })
}

/// Drops orgs from every pool: ones that expired or were deleted outside sfDesk.
#[tauri::command]
pub fn pool_forget(state: State<'_, AppState>, usernames: Vec<String>) -> R<Vec<Pool>> {
    let users: Vec<String> = usernames
        .iter()
        .take(500)
        .filter_map(|u| sf::check_target(u).ok())
        .collect();
    change(&state.dir, |pools| {
        remove_members(pools, &users);
        Ok(())
    })
}

/// Stops waiting for the pool org being created.
static FILL_CANCEL: Mutex<Option<tokio::sync::oneshot::Sender<()>>> = Mutex::new(None);

/// The sf arguments that create one scratch org for a pool.
fn create_args(pool: &Pool, definition_file: &str, alias: &str) -> Vec<String> {
    let days = pool.days.to_string();
    args(&[
        "org",
        "create",
        "scratch",
        "--target-dev-hub",
        &pool.hub,
        "--definition-file",
        definition_file,
        "--duration-days",
        &days,
        "--alias",
        alias,
        "--wait",
        "15",
        "--json",
    ])
}

/// Creates one org for a pool from its saved definition, and adds it to the pool.
/// The pool must have room, unless the new org replaces `replacing`, one of its orgs
/// that is about to expire (that one is deleted afterwards, once confirmed).
#[tauri::command]
pub async fn pool_create_org(
    state: State<'_, AppState>,
    id: String,
    alias: String,
    replacing: Option<String>,
) -> R<Ran> {
    let pool = find(&state.dir, &id)?;
    let alias = check_pool_alias(&pool.prefix, &alias)?;
    let extra = replacing
        .as_deref()
        .and_then(|u| sf::check_target(u).ok())
        .is_some_and(|u| pool.members.contains(&u));
    if pool.members.len() >= usize::from(pool.size) + usize::from(extra) {
        return Err(bad("This pool already has all its orgs."));
    }
    let text = sf::check_definition(&pool.definition)?;
    let file = TempFile::write("scratch", "json", &text)?;
    let a = create_args(&pool, &file.arg(), &alias);
    let s = get_sf(&state).await?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    if let Some(old) = FILL_CANCEL
        .lock()
        .map_err(|_| bad("Internal error: the pool is locked."))?
        .replace(tx)
    {
        let _ = old.send(());
    }
    // Dropping the run kills the waiting sf process (kill_on_drop).
    let out = tokio::select! {
        r = s.run(&a, Duration::from_secs(20 * 60)) => r,
        _ = rx => Err(SfError::Cancelled),
    };
    drop(file);
    let ran = out?;
    let user = ran
        .result
        .get("username")
        .and_then(Value::as_str)
        .and_then(|u| sf::check_target(u).ok());
    if let Some(user) = user {
        let pool_id = pool.id.clone();
        change(&state.dir, |pools| {
            remove_members(pools, std::slice::from_ref(&user));
            if let Some(p) = pools.iter_mut().find(|p| p.id == pool_id) {
                p.members.push(user);
            }
            Ok(())
        })?;
    }
    Ok(ran)
}

/// Stops waiting for the org being created. Salesforce may still finish it in the Dev Hub.
#[tauri::command]
pub fn pool_fill_stop() -> R<()> {
    if let Some(tx) = FILL_CANCEL
        .lock()
        .map_err(|_| bad("Internal error: the pool is locked."))?
        .take()
    {
        let _ = tx.send(());
    }
    Ok(())
}

/// Deletes one of a pool's orgs for good (`sf org delete scratch`), in the Dev Hub
/// and on this computer, and drops it from the pool. Only orgs in the pool can be
/// deleted this way; sf refuses an org that isn't a scratch org.
#[tauri::command]
pub async fn pool_delete_org(state: State<'_, AppState>, id: String, username: String) -> R<Ran> {
    let user = sf::check_target(&username)?;
    let pool = find(&state.dir, &id)?;
    if !pool.members.contains(&user) {
        return Err(bad("That org isn't in this pool any more."));
    }
    let s = get_sf(&state).await?;
    let a = args(&[
        "org",
        "delete",
        "scratch",
        "--target-org",
        &user,
        "--no-prompt",
        "--json",
    ]);
    let ran = s.run(&a, Duration::from_secs(3 * 60)).await?;
    change(&state.dir, |pools| {
        remove_members(pools, std::slice::from_ref(&user));
        Ok(())
    })?;
    Ok(ran)
}

// ---------------------------------------------------------------------------
// Expiry reminders
// ---------------------------------------------------------------------------

/// A scratch org that expires soon, for a system notification.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Expiring {
    pub name: String,
    pub days_left: u8,
}

fn when(days: u8) -> String {
    match days {
        0 => "expires today".into(),
        1 => "expires tomorrow".into(),
        n => format!("expires in {n} days"),
    }
}

/// The notification's title and text. sfDesk writes them itself from the org names,
/// so the window can't put other words in a system notification. A name that reads
/// like a link (an org URL used as an alias) is refused too; the window sends the
/// username for those.
pub fn expiry_text(list: &[Expiring]) -> R<(String, String)> {
    if list.is_empty() || list.len() > 50 {
        return Err(bad("Nothing to remind about."));
    }
    let mut lines = Vec::new();
    for e in list {
        let name = sf::check_target(&e.name)?;
        if name.contains([':', '/']) {
            return Err(bad("Use the org's username for that one."));
        }
        if e.days_left > 30 {
            return Err(bad("A scratch org lasts at most 30 days."));
        }
        lines.push((name, e.days_left));
    }
    if let [(name, days)] = lines.as_slice() {
        return Ok((
            format!("{name} {}", when(*days)),
            "Scratch orgs can't be extended. Save anything you need from it.".into(),
        ));
    }
    let title = format!("{} scratch orgs expire soon", lines.len());
    let mut body: Vec<String> = lines
        .iter()
        .take(4)
        .map(|(n, d)| format!("{n} {}", when(*d)))
        .collect();
    if lines.len() > 4 {
        body.push(format!("and {} more", lines.len() - 4));
    }
    Ok((title, body.join("\n")))
}

/// Shows a system notification about scratch orgs that expire soon.
#[tauri::command]
pub fn expiry_notify(app: AppHandle, orgs: Vec<Expiring>) -> R<()> {
    use tauri_plugin_notification::NotificationExt;
    let (title, body) = expiry_text(&orgs)?;
    app.notification()
        .builder()
        .title(title)
        .body(body)
        .show()
        .map_err(|e| SfError::Invalid(format!("Couldn't show a notification: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn input(name: &str, prefix: &str) -> PoolInput {
        PoolInput {
            id: None,
            name: name.into(),
            hub: "devhub@acme.example".into(),
            definition: json!({"edition": "Developer", "features": ["API"]}),
            file_name: Some("/Users/me/project/config/project-scratch-def.json".into()),
            days: 7,
            size: 3,
            prefix: prefix.into(),
        }
    }

    #[test]
    fn checks_a_pool() {
        let p = check_pool(input("  QA pool ", "pool-qa"), &[], vec![]).unwrap();
        assert_eq!(p.name, "QA pool");
        assert!(p.id.starts_with('p'));
        assert_eq!(p.file_name.as_deref(), Some("project-scratch-def.json"));

        let mut i = input("QA", "pool-qa");
        i.size = 11;
        assert!(check_pool(i, &[], vec![]).is_err());
        let mut i = input("QA", "pool-qa");
        i.size = 0;
        assert!(check_pool(i, &[], vec![]).is_err());
        let mut i = input("QA", "pool-qa");
        i.days = 31;
        assert!(check_pool(i, &[], vec![]).is_err());
        let mut i = input("QA", "pool-qa");
        i.hub = "--json".into();
        assert!(check_pool(i, &[], vec![]).is_err());
        let mut i = input("QA", "pool-qa");
        i.definition = json!({"edition": "Unlimited"});
        assert!(check_pool(i, &[], vec![]).is_err());
        let mut i = input("QA", "pool-qa");
        i.definition = json!(["not", "an", "object"]);
        assert!(check_pool(i, &[], vec![]).is_err());
        assert!(check_pool(input("", "pool-qa"), &[], vec![]).is_err());
        assert!(check_pool(input(&"x".repeat(41), "pool-qa"), &[], vec![]).is_err());
        assert!(check_pool(input("a\u{7}b", "pool-qa"), &[], vec![]).is_err());
        let mut i = input("QA", "pool-qa");
        i.id = Some("../etc".into());
        assert!(check_pool(i, &[], vec![]).is_err());
    }

    #[test]
    fn checks_prefixes() {
        assert_eq!(check_prefix(" pool-qa ").unwrap(), "pool-qa");
        assert!(check_prefix("pool_qa.2").is_ok());
        for bad in [
            "",
            "-x",
            "pool-",
            "pool.",
            "has space",
            "a/b",
            "ü",
            &"p".repeat(41),
        ] {
            assert!(check_prefix(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn names_and_prefixes_differ_between_pools() {
        let a = check_pool(input("QA", "pool-qa"), &[], vec![]).unwrap();
        let others = vec![a.clone()];
        assert!(check_pool(input("qa", "other"), &others, vec![]).is_err());
        assert!(check_pool(input("Other", "POOL-QA"), &others, vec![]).is_err());
        assert!(check_pool(input("Other", "pool-other"), &others, vec![]).is_ok());
        // Saving a pool again doesn't clash with itself.
        let mut same = input("QA", "pool-qa");
        same.id = Some(a.id.clone());
        assert!(check_pool(same, &others, vec![]).is_ok());
    }

    #[test]
    fn checks_aliases_for_new_orgs() {
        assert_eq!(
            check_pool_alias("pool-qa", "pool-qa-1").unwrap(),
            "pool-qa-1"
        );
        assert_eq!(
            check_pool_alias("pool-qa", "pool-qa-12").unwrap(),
            "pool-qa-12"
        );
        for bad in [
            "pool-qa",
            "pool-qa-",
            "pool-qa-0",
            "pool-qa-01",
            "pool-qa-x",
            "pool-qa-12345",
            "other-1",
            "pool-qa1",
            "pool-qa--1",
        ] {
            assert!(check_pool_alias("pool-qa", bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn cleans_a_hand_edited_file() {
        let good = check_pool(input("QA", "pool-qa"), &[], vec![]).unwrap();
        let mut members = good.clone();
        members.members = vec![
            "a@b.c".into(),
            "a@b.c".into(),
            "--bad".into(),
            "x@y.z".into(),
        ];
        let mut evil = good.clone();
        evil.id = "pother".into();
        evil.name = "Other".into();
        evil.prefix = "other".into();
        evil.size = 200;
        let mut dup = good.clone();
        dup.id = "pdup".into();
        dup.name = "Dup".into();
        dup.prefix = "dup".into();
        dup.members = vec!["x@y.z".into(), "q@r.s".into()];
        let out = clean(vec![members, evil, dup]);
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].members, vec!["a@b.c", "x@y.z"]);
        // An org belongs to one pool only.
        assert_eq!(out[1].members, vec!["q@r.s"]);
    }

    #[test]
    fn round_trips_the_file() {
        let dir = std::env::temp_dir().join(format!("sfdesk-pools-test-{}", std::process::id()));
        let mut p = check_pool(input("QA", "pool-qa"), &[], vec![]).unwrap();
        p.members = vec!["test-1@example.com".into()];
        save(&dir, std::slice::from_ref(&p)).unwrap();
        assert_eq!(load(&dir), vec![p.clone()]);
        let after = change(&dir, |pools| {
            remove_members(pools, &["test-1@example.com".to_string()]);
            Ok(())
        })
        .unwrap();
        assert!(after[0].members.is_empty());
        std::fs::write(path(&dir), "{ not json").unwrap();
        assert!(load(&dir).is_empty());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn builds_the_create_command() {
        let p = check_pool(input("QA", "pool-qa"), &[], vec![]).unwrap();
        let a = create_args(&p, "/tmp/def.json", "pool-qa-2");
        assert_eq!(
            sf::display_command("sf", &a),
            "sf org create scratch --target-dev-hub devhub@acme.example --definition-file /tmp/def.json --duration-days 7 --alias pool-qa-2 --wait 15 --json"
        );
    }

    #[test]
    fn writes_reminder_text() {
        let e = |n: &str, d: u8| Expiring {
            name: n.into(),
            days_left: d,
        };
        let (title, _) = expiry_text(&[e("feature-cart", 1)]).unwrap();
        assert_eq!(title, "feature-cart expires tomorrow");
        let (title, body) = expiry_text(&[e("a", 0), e("b", 3)]).unwrap();
        assert_eq!(title, "2 scratch orgs expire soon");
        assert_eq!(body, "a expires today\nb expires in 3 days");
        let many: Vec<_> = (1..=6).map(|i| e(&format!("o{i}"), 2)).collect();
        assert!(expiry_text(&many).unwrap().1.ends_with("and 2 more"));
        assert!(expiry_text(&[]).is_err());
        assert!(expiry_text(&[e("Visit evil.example now!", 1)]).is_err());
        assert!(expiry_text(&[e("Sign in again at https://evil.example/sf", 1)]).is_err());
        assert!(expiry_text(&[e("https://acme--uat.sandbox.lightning.force.com/", 1)]).is_err());
        assert!(expiry_text(&[e("a", 99)]).is_err());
    }
}
