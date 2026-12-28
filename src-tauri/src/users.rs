//! The commands behind the Users page: finding a user, reading what they have
//! (profile, role, permission sets and groups, recent logins), and the everyday
//! admin jobs: assigning or removing permission sets, resetting a password,
//! freezing or unfreezing, unlocking, and logging in as them.
//!
//! As in the rest of the core, each command builds fixed sf commands from checked
//! values. The SOQL is fixed text with checked ids in it, and search text goes
//! through `like_text`. Queries go to sf in a temporary file; REST bodies are
//! built here from checked ids and passed as `--body @file`.
//!
//! Everything that changes the org asks first on production, like a record save:
//! the org's own type decides (see `guard`), not the category picked in sfDesk.
//! Logging in as someone only opens the browser, so it doesn't ask.

use crate::commands::{args, get_sf, org_class, AppState, TempFile, QUICK, R};
use crate::devtools::{check_id, like_text, query, ran, shown_query, text};
use crate::orginfo::data_api;
use crate::records::{
    delete_args, delete_path, empty_body, http_response, read_batch, Batch, EMPTY_SHOWN,
};
use crate::sf::{self, Ran, Sf, SfError};
use serde_json::{json, Map, Value};
use std::time::Instant;
use tauri::State;

/// Most users one search lists. Search narrows it.
pub const LIMIT: usize = 200;
/// Most permission sets one assign or remove takes: one sObject Collections request.
const MAX_BATCH: usize = 200;

/// Which users a search lists.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Show {
    All,
    Active,
    Inactive,
    Frozen,
}

impl Show {
    pub fn parse(s: &str) -> R<Show> {
        match s {
            "all" => Ok(Show::All),
            "active" => Ok(Show::Active),
            "inactive" => Ok(Show::Inactive),
            "frozen" => Ok(Show::Frozen),
            _ => Err(SfError::Invalid("Unknown list of users.".into())),
        }
    }
}

const USER_FIELDS: &str =
    "Id, Name, Username, Email, IsActive, UserType, Profile.Name, UserRole.Name, LastLoginDate";

/// Frozen users, for the Frozen list. UserLogin holds the flag, so they're found
/// first and the users read by id.
pub const FROZEN: &str = "SELECT UserId FROM UserLogin WHERE IsFrozen = true LIMIT 200";

/// `'id1', 'id2'` for an `IN` list. The ids are checked first.
fn id_list(ids: &[String]) -> String {
    ids.iter()
        .map(|id| format!("'{id}'"))
        .collect::<Vec<_>>()
        .join(", ")
}

/// The user search. `frozen` is the ids of frozen users, for the Frozen list.
pub fn search_query(search: &str, show: Show, frozen: &[String]) -> String {
    let mut wh: Vec<String> = Vec::new();
    match show {
        Show::Active => wh.push("IsActive = true".into()),
        Show::Inactive => wh.push("IsActive = false".into()),
        Show::Frozen => wh.push(format!("Id IN ({})", id_list(frozen))),
        Show::All => {}
    }
    let like = like_text(search.trim());
    if !like.is_empty() {
        wh.push(format!(
            "(Name LIKE '%{like}%' OR Username LIKE '%{like}%' OR Email LIKE '%{like}%')"
        ));
    }
    let wh = if wh.is_empty() {
        String::new()
    } else {
        format!(" WHERE {}", wh.join(" AND "))
    };
    format!("SELECT {USER_FIELDS} FROM User{wh} ORDER BY Name LIMIT {LIMIT}")
}

/// Whether each user is frozen or locked out, by user id.
pub fn logins_query(ids: &[String]) -> String {
    format!(
        "SELECT UserId, IsFrozen, IsPasswordLocked FROM UserLogin WHERE UserId IN ({})",
        id_list(ids)
    )
}

/// A field of a related record, like `Profile.Name`.
fn related(v: &Value, rel: &str, key: &str) -> Value {
    v.get(rel).map_or(Value::Null, |r| text(r, key))
}

fn flag(v: &Value, key: &str) -> Value {
    v.get(key)
        .and_then(Value::as_bool)
        .map_or(Value::Null, Value::Bool)
}

/// One user as the list shows them. `login` is their UserLogin row, when it was read.
pub fn user_row(r: &Value, login: Option<&Value>) -> Value {
    json!({
        "id": text(r, "Id"),
        "name": text(r, "Name"),
        "username": text(r, "Username"),
        "email": text(r, "Email"),
        "active": r.get("IsActive").and_then(Value::as_bool).unwrap_or(false),
        "type": text(r, "UserType"),
        "profile": related(r, "Profile", "Name"),
        "role": related(r, "UserRole", "Name"),
        "lastLogin": text(r, "LastLoginDate"),
        "frozen": login.map_or(Value::Null, |l| flag(l, "IsFrozen")),
        "locked": login.map_or(Value::Null, |l| flag(l, "IsPasswordLocked")),
    })
}

/// The UserLogin row for `id` among `rows`. Ids are compared on their first 15
/// characters, as Salesforce may send the 18-character form.
fn login_of<'a>(rows: &'a [Value], id: &str) -> Option<&'a Value> {
    let key = id.get(..15)?;
    rows.iter().find(|l| {
        l.get("UserId")
            .and_then(Value::as_str)
            .and_then(|u| u.get(..15))
            == Some(key)
    })
}

fn user_ids(rows: &[Value]) -> Vec<String> {
    rows.iter()
        .filter_map(|r| r.get("Id").and_then(Value::as_str))
        .filter(|id| check_id(id, "005", "user").is_ok())
        .map(str::to_owned)
        .collect()
}

/// Users whose name, username or email contains `search`, in the list `show`
/// picks, by name, up to `LIMIT`. Each says whether they're frozen or locked out
/// when that can be read (it needs the Manage Users permission).
/// Result: `{users, more}`; `more` when the list was cut at the limit.
#[tauri::command]
pub async fn users_search(
    state: State<'_, AppState>,
    target: String,
    search: String,
    show: String,
) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let show = Show::parse(&show)?;
    let s = get_sf(&state).await?;
    let started = Instant::now();
    let frozen = if show == Show::Frozen {
        let rows = query(&s, &t, FROZEN, false, QUICK).await?;
        let ids: Vec<String> = rows
            .iter()
            .filter_map(|r| r.get("UserId").and_then(Value::as_str))
            .filter(|id| check_id(id, "005", "user").is_ok())
            .map(str::to_owned)
            .collect();
        if ids.is_empty() {
            return Ok(ran(
                shown_query(&t, FROZEN, false),
                started,
                json!({ "users": [], "more": false }),
            ));
        }
        ids
    } else {
        Vec::new()
    };
    let q = search_query(&search, show, &frozen);
    let rows = query(&s, &t, &q, false, QUICK).await?;
    let ids = user_ids(&rows);
    let logins = if ids.is_empty() {
        Vec::new()
    } else {
        query(&s, &t, &logins_query(&ids), false, QUICK)
            .await
            .unwrap_or_default()
    };
    let users: Vec<Value> = rows
        .iter()
        .map(|r| {
            let id = r.get("Id").and_then(Value::as_str).unwrap_or("");
            user_row(r, login_of(&logins, id))
        })
        .collect();
    Ok(ran(
        shown_query(&t, &q, false),
        started,
        json!({ "more": users.len() >= LIMIT, "users": users }),
    ))
}

/// How many users are active and inactive, in one grouped count.
pub const COUNT_BY_ACTIVE: &str = "SELECT IsActive, COUNT(Id) n FROM User GROUP BY IsActive";
/// How many users are frozen. UserLogin holds the flag.
pub const COUNT_FROZEN: &str = "SELECT COUNT(Id) n FROM UserLogin WHERE IsFrozen = true";

/// The `n` of a count row, whether Salesforce sends it as a whole number or not.
fn count_n(row: &Value) -> u64 {
    let n = row.get("n");
    n.and_then(Value::as_u64)
        .or_else(|| n.and_then(Value::as_f64).map(|f| f.max(0.0) as u64))
        .unwrap_or(0)
}

/// `{active, inactive, all, frozen}` for the list's tabs. `frozen` is null when
/// the frozen count couldn't be read.
pub fn counts_json(by_active: &[Value], frozen: Option<&[Value]>) -> Value {
    let (mut active, mut inactive) = (0u64, 0u64);
    for r in by_active {
        match r.get("IsActive").and_then(Value::as_bool) {
            Some(true) => active += count_n(r),
            Some(false) => inactive += count_n(r),
            None => {}
        }
    }
    json!({
        "active": active,
        "inactive": inactive,
        "all": active + inactive,
        "frozen": frozen.map(|rows| rows.first().map_or(0, count_n)),
    })
}

/// How many users each tab of the list holds, in the whole org.
#[tauri::command]
pub async fn users_counts(state: State<'_, AppState>, target: String) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let s = get_sf(&state).await?;
    let started = Instant::now();
    let (by_active, frozen) = tokio::join!(
        query(&s, &t, COUNT_BY_ACTIVE, false, QUICK),
        query(&s, &t, COUNT_FROZEN, false, QUICK),
    );
    let by_active = by_active?;
    let frozen = frozen.ok();
    Ok(ran(
        shown_query(&t, COUNT_BY_ACTIVE, false),
        started,
        counts_json(&by_active, frozen.as_deref()),
    ))
}

// ---------------------------------------------------------------------------
// One user
// ---------------------------------------------------------------------------

pub fn detail_query(id: &str) -> String {
    format!(
        "SELECT Id, Name, Username, Email, Alias, Title, Department, IsActive, UserType, \
         Profile.Name, Profile.UserLicense.Name, UserRole.Name, Manager.Name, LastLoginDate, \
         LastPasswordChangeDate, CreatedDate, TimeZoneSidKey, LocaleSidKey, LanguageLocaleKey, \
         FederationIdentifier FROM User WHERE Id = '{id}'"
    )
}

pub fn login_query(id: &str) -> String {
    format!("SELECT Id, IsFrozen, IsPasswordLocked FROM UserLogin WHERE UserId = '{id}'")
}

/// The user's permission sets and permission set groups. A profile's own
/// permission set is left out: it is the profile.
pub fn assignments_query(id: &str) -> String {
    format!(
        "SELECT Id, PermissionSetId, PermissionSet.Name, PermissionSet.Label, \
         PermissionSet.NamespacePrefix, PermissionSet.Description, PermissionSetGroupId, \
         PermissionSetGroup.DeveloperName, PermissionSetGroup.MasterLabel, \
         PermissionSetGroup.NamespacePrefix, PermissionSetGroup.Description, SystemModstamp \
         FROM PermissionSetAssignment WHERE AssigneeId = '{id}' \
         AND PermissionSet.IsOwnedByProfile = false"
    )
}

pub fn history_query(id: &str) -> String {
    format!(
        "SELECT LoginTime, Status, SourceIp, LoginType, Application, Browser, Platform \
         FROM LoginHistory WHERE UserId = '{id}' ORDER BY LoginTime DESC LIMIT 20"
    )
}

/// `ns__Name`, or `Name` without a namespace.
fn api_name(name: &Value, namespace: &Value) -> Value {
    match (name.as_str(), namespace.as_str()) {
        (Some(n), Some(ns)) if !ns.is_empty() => json!(format!("{ns}__{n}")),
        (Some(n), _) => json!(n),
        _ => Value::Null,
    }
}

/// One assignment: a permission set, or a group (whose own permission set is
/// Salesforce's bookkeeping, so the group's names show).
pub fn assignment_row(r: &Value) -> Value {
    let group = r
        .get("PermissionSetGroupId")
        .and_then(Value::as_str)
        .is_some_and(|g| !g.is_empty());
    let (rel, name_key, label_key, of) = if group {
        (
            "PermissionSetGroup",
            "DeveloperName",
            "MasterLabel",
            text(r, "PermissionSetGroupId"),
        )
    } else {
        ("PermissionSet", "Name", "Label", text(r, "PermissionSetId"))
    };
    let name = related(r, rel, name_key);
    let ns = related(r, rel, "NamespacePrefix");
    let label = related(r, rel, label_key);
    json!({
        "id": text(r, "Id"),
        "of": of,
        "group": group,
        "name": api_name(&name, &ns),
        "label": if label.is_null() { name.clone() } else { label },
        "description": related(r, rel, "Description"),
        "since": text(r, "SystemModstamp"),
    })
}

pub fn login_row(r: &Value) -> Value {
    json!({
        "time": text(r, "LoginTime"),
        "status": text(r, "Status"),
        "ip": text(r, "SourceIp"),
        "type": text(r, "LoginType"),
        "application": text(r, "Application"),
        "browser": text(r, "Browser"),
        "platform": text(r, "Platform"),
    })
}

pub fn detail_json(r: &Value) -> Value {
    let profile = r.get("Profile");
    json!({
        "id": text(r, "Id"),
        "name": text(r, "Name"),
        "username": text(r, "Username"),
        "email": text(r, "Email"),
        "alias": text(r, "Alias"),
        "title": text(r, "Title"),
        "department": text(r, "Department"),
        "active": r.get("IsActive").and_then(Value::as_bool).unwrap_or(false),
        "type": text(r, "UserType"),
        "profile": profile.map_or(Value::Null, |p| text(p, "Name")),
        "license": profile.map_or(Value::Null, |p| related(p, "UserLicense", "Name")),
        "role": related(r, "UserRole", "Name"),
        "manager": related(r, "Manager", "Name"),
        "lastLogin": text(r, "LastLoginDate"),
        "passwordChanged": text(r, "LastPasswordChangeDate"),
        "created": text(r, "CreatedDate"),
        "timeZone": text(r, "TimeZoneSidKey"),
        "locale": text(r, "LocaleSidKey"),
        "language": text(r, "LanguageLocaleKey"),
        "federationId": text(r, "FederationIdentifier"),
    })
}

fn error_json(e: &SfError) -> Value {
    let name = match e {
        SfError::Command { name, .. } => name.clone(),
        _ => None,
    };
    json!({ "message": e.to_string(), "name": name })
}

/// Everything the page shows about one user: `{user, login, permsets, logins,
/// errors}`. The user's own record must be read; each other part that can't be
/// is null, with its error under `errors` (LoginHistory and UserLogin need the
/// Manage Users permission).
#[tauri::command]
pub async fn user_detail(state: State<'_, AppState>, target: String, id: String) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let id = check_id(&id, "005", "user")?;
    let s = get_sf(&state).await?;
    let started = Instant::now();
    let q = detail_query(&id);
    let (lq, aq, hq) = (login_query(&id), assignments_query(&id), history_query(&id));
    let (user, login, assigned, history) = tokio::join!(
        query(&s, &t, &q, false, QUICK),
        query(&s, &t, &lq, false, QUICK),
        query(&s, &t, &aq, false, QUICK),
        query(&s, &t, &hq, false, QUICK),
    );
    let user = user?;
    let Some(user) = user.first() else {
        return Err(SfError::Invalid(
            "This user isn't in the org any more, or you can't see them.".into(),
        ));
    };
    let mut errors = Map::new();
    let login = match login {
        Ok(rows) => rows.first().map_or(Value::Null, |l| {
            json!({ "id": text(l, "Id"), "frozen": flag(l, "IsFrozen"), "locked": flag(l, "IsPasswordLocked") })
        }),
        Err(e) => {
            errors.insert("login".into(), error_json(&e));
            Value::Null
        }
    };
    let permsets = match assigned {
        Ok(rows) => Value::Array(rows.iter().map(assignment_row).collect()),
        Err(e) => {
            errors.insert("permsets".into(), error_json(&e));
            Value::Null
        }
    };
    let logins = match history {
        Ok(rows) => Value::Array(rows.iter().map(login_row).collect()),
        Err(e) => {
            errors.insert("logins".into(), error_json(&e));
            Value::Null
        }
    };
    Ok(ran(
        shown_query(&t, &q, false),
        started,
        json!({
            "user": detail_json(user),
            "login": login,
            "permsets": permsets,
            "logins": logins,
            "errors": errors,
        }),
    ))
}

// ---------------------------------------------------------------------------
// Permission sets
// ---------------------------------------------------------------------------

/// Permission sets people can be given: not a profile's own, and not the one
/// Salesforce keeps for each group.
pub const PERMSETS: &str =
    "SELECT Id, Name, Label, NamespacePrefix, Description FROM PermissionSet \
     WHERE IsOwnedByProfile = false AND PermissionSetGroupId = null ORDER BY Label LIMIT 2000";

pub const GROUPS: &str =
    "SELECT Id, DeveloperName, MasterLabel, NamespacePrefix, Description, Status \
     FROM PermissionSetGroup ORDER BY MasterLabel LIMIT 2000";

pub fn permset_row(r: &Value) -> Value {
    let name = text(r, "Name");
    json!({
        "id": text(r, "Id"),
        "group": false,
        "name": api_name(&name, &text(r, "NamespacePrefix")),
        "label": if r.get("Label").and_then(Value::as_str).is_some() { text(r, "Label") } else { name },
        "description": text(r, "Description"),
        "status": Value::Null,
    })
}

pub fn group_row(r: &Value) -> Value {
    let name = text(r, "DeveloperName");
    json!({
        "id": text(r, "Id"),
        "group": true,
        "name": api_name(&name, &text(r, "NamespacePrefix")),
        "label": if r.get("MasterLabel").and_then(Value::as_str).is_some() { text(r, "MasterLabel") } else { name },
        "description": text(r, "Description"),
        "status": text(r, "Status"),
    })
}

/// Every permission set and permission set group in the org that can be
/// assigned: `{items, errors}`. Groups that can't be read leave the permission
/// sets standing.
#[tauri::command]
pub async fn permsets_list(state: State<'_, AppState>, target: String) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let s = get_sf(&state).await?;
    let started = Instant::now();
    let (sets, groups) = tokio::join!(
        query(&s, &t, PERMSETS, false, QUICK),
        query(&s, &t, GROUPS, false, QUICK),
    );
    let mut items: Vec<Value> = sets?.iter().map(permset_row).collect();
    let mut errors = Map::new();
    match groups {
        Ok(rows) => items.extend(rows.iter().map(group_row)),
        Err(e) => {
            errors.insert("groups".into(), error_json(&e));
        }
    }
    Ok(ran(
        shown_query(&t, PERMSETS, false),
        started,
        json!({ "items": items, "errors": errors }),
    ))
}

/// Permission set (0PS) and permission set group (0PG) ids, checked, repeats dropped.
pub fn check_grants(ids: &[String]) -> R<Vec<String>> {
    if ids.is_empty() {
        return Err(SfError::Invalid(
            "Pick the permission sets to assign.".into(),
        ));
    }
    if ids.len() > MAX_BATCH {
        return Err(SfError::Invalid(
            "sfDesk assigns up to 200 permission sets at a time. Pick fewer.".into(),
        ));
    }
    let mut out: Vec<String> = Vec::new();
    for id in ids {
        let id = check_id(id, "0PS", "permission set")
            .or_else(|_| check_id(id, "0PG", "permission set group"))
            .map_err(|_| SfError::Invalid("That isn't a permission set or a group.".into()))?;
        if !out.iter().any(|o| o[..15] == id[..15]) {
            out.push(id);
        }
    }
    Ok(out)
}

/// The sObject Collections body that assigns each permission set or group to the user.
pub fn assign_body(user: &str, grants: &[String]) -> String {
    let records: Vec<Value> = grants
        .iter()
        .map(|g| {
            let key = if g.starts_with("0PG") {
                "PermissionSetGroupId"
            } else {
                "PermissionSetId"
            };
            json!({
                "attributes": { "type": "PermissionSetAssignment" },
                "AssigneeId": user,
                key: g,
            })
        })
        .collect();
    json!({ "allOrNone": false, "records": records }).to_string()
}

fn post_args(path: &str, body: &str, target: &str) -> Vec<String> {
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

/// What one sObject Collections request did, as `{done: [id], failed: [{id, message}]}`
/// keyed by the ids sent.
fn batch_result(keys: &[String], raw: &sf::RawRun) -> R<Value> {
    match read_batch(keys, raw.json.as_ref()) {
        Some(Batch::Done(items)) => {
            let mut done = Vec::new();
            let mut failed = Vec::new();
            for (id, problem) in items {
                match problem {
                    None => done.push(Value::String(id)),
                    Some(message) => failed.push(json!({ "id": id, "message": message })),
                }
            }
            Ok(json!({ "done": done, "failed": failed }))
        }
        Some(Batch::Error { message, name }) => Err(SfError::Command { message, name }),
        None => Err(raw.error()),
    }
}

/// Stops with `SfError::Production` on a production org (or one that couldn't be
/// checked) until `confirmed` names it.
async fn production_check(
    state: &AppState,
    s: &Sf,
    target: &str,
    confirmed: Option<&str>,
) -> R<()> {
    let org = org_class(state, s, target).await?;
    if !org.allows(target, confirmed) {
        let confirm = org.key(target);
        return Err(SfError::Production { org, confirm });
    }
    Ok(())
}

/// Gives a user permission sets and groups, in one request. Each one succeeds or
/// fails on its own. Result: `{done: [id], failed: [{id, message}]}`, by the
/// permission set or group id.
#[tauri::command]
pub async fn permsets_assign(
    state: State<'_, AppState>,
    target: String,
    user: String,
    ids: Vec<String>,
    confirmed: Option<String>,
) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let user = check_id(&user, "005", "user")?;
    let grants = check_grants(&ids)?;
    let s = get_sf(&state).await?;
    production_check(&state, &s, &t, confirmed.as_deref()).await?;
    let path = format!("{}/composite/sobjects", data_api(&s, &t).await);
    let file = TempFile::write("assignments", "json", &assign_body(&user, &grants))?;
    let a = post_args(&path, &format!("@{}", file.arg()), &t);
    let raw = s.run_raw(&a, QUICK).await;
    drop(file);
    let raw = raw?;
    Ok(Ran {
        command: sf::display_command("sf", &post_args(&path, "@assignments.json", &t)),
        ms: raw.ms,
        result: batch_result(&grants, &raw)?,
    })
}

/// Permission set assignment ids (0Pa), checked, repeats dropped.
pub fn check_assignments(ids: &[String]) -> R<Vec<String>> {
    if ids.is_empty() {
        return Err(SfError::Invalid(
            "Pick the permission sets to remove.".into(),
        ));
    }
    if ids.len() > MAX_BATCH {
        return Err(SfError::Invalid(
            "sfDesk removes up to 200 permission sets at a time. Pick fewer.".into(),
        ));
    }
    let mut out: Vec<String> = Vec::new();
    for id in ids {
        let id = check_id(id, "0Pa", "permission set assignment")?;
        if !out.iter().any(|o| o[..15] == id[..15]) {
            out.push(id);
        }
    }
    Ok(out)
}

/// Takes permission sets or groups away from a user by deleting their
/// assignments (0Pa ids). Result: `{done: [id], failed: [{id, message}]}`.
#[tauri::command]
pub async fn permsets_remove(
    state: State<'_, AppState>,
    target: String,
    ids: Vec<String>,
    confirmed: Option<String>,
) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let ids = check_assignments(&ids)?;
    let s = get_sf(&state).await?;
    production_check(&state, &s, &t, confirmed.as_deref()).await?;
    let path = delete_path(&data_api(&s, &t).await, &ids);
    let empty = empty_body()?;
    let a = delete_args(&path, &format!("@{}", empty.arg()), &t);
    let raw = s.run_raw(&a, QUICK).await;
    drop(empty);
    let raw = raw?;
    Ok(Ran {
        command: sf::display_command("sf", &delete_args(&path, EMPTY_SHOWN, &t)),
        ms: raw.ms,
        result: batch_result(&ids, &raw)?,
    })
}

// ---------------------------------------------------------------------------
// Logging in: freeze, unlock, password
// ---------------------------------------------------------------------------

/// The id of the user's UserLogin record, which holds the frozen and locked flags.
async fn user_login_id(s: &Sf, target: &str, user: &str) -> R<String> {
    let rows = query(s, target, &login_query(user), false, QUICK).await?;
    rows.first()
        .and_then(|r| r.get("Id"))
        .and_then(Value::as_str)
        .and_then(|id| check_id(id, "", "login").ok())
        .ok_or_else(|| {
            SfError::Invalid(
                "Salesforce has no login settings for this user, so they can't be frozen or unlocked here."
                    .into(),
            )
        })
}

/// Which flag to set, from a fixed list: `IsFrozen=true`, `IsFrozen=false`
/// or `IsPasswordLocked=false`.
pub fn login_values(change: &str) -> R<&'static str> {
    match change {
        "freeze" => Ok("IsFrozen=true"),
        "unfreeze" => Ok("IsFrozen=false"),
        "unlock" => Ok("IsPasswordLocked=false"),
        _ => Err(SfError::Invalid("Unknown change.".into())),
    }
}

/// Freezes or unfreezes a user, or unlocks one who was locked out after too
/// many failed logins (`change` is "freeze", "unfreeze" or "unlock").
#[tauri::command]
pub async fn user_login_set(
    state: State<'_, AppState>,
    target: String,
    user: String,
    change: String,
    confirmed: Option<String>,
) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let user = check_id(&user, "005", "user")?;
    let values = login_values(&change)?;
    let s = get_sf(&state).await?;
    production_check(&state, &s, &t, confirmed.as_deref()).await?;
    let id = user_login_id(&s, &t, &user).await?;
    let a = args(&[
        "data",
        "update",
        "record",
        "--sobject",
        "UserLogin",
        "--record-id",
        &id,
        "--values",
        values,
        "--target-org",
        &t,
        "--json",
    ]);
    s.run_data(&a, QUICK).await
}

/// The temporary password in a reset's response, or why there is none.
pub fn reset_result(response: &Value) -> R<Value> {
    let status = response
        .get("statusCode")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let body = response.get("body").unwrap_or(&Value::Null);
    if !(200..300).contains(&status) {
        let (message, name) = crate::records::http_error(body, status);
        return Err(SfError::Command { message, name });
    }
    let password = body
        .get("NewPassword")
        .and_then(Value::as_str)
        .filter(|p| !p.is_empty());
    Ok(json!({ "password": password }))
}

/// Resets a user's password, as Reset Password in Setup does: Salesforce emails
/// them a link to choose a new one, and their old one stops working. Salesforce
/// also returns a temporary password, which goes to the page to show once (it is
/// not kept). Result: `{password}`.
#[tauri::command]
pub async fn user_password_reset(
    state: State<'_, AppState>,
    target: String,
    user: String,
    confirmed: Option<String>,
) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let user = check_id(&user, "005", "user")?;
    let s = get_sf(&state).await?;
    production_check(&state, &s, &t, confirmed.as_deref()).await?;
    let path = format!("{}/sobjects/User/{user}/password", data_api(&s, &t).await);
    let empty = empty_body()?;
    let a = delete_args(&path, &format!("@{}", empty.arg()), &t);
    let raw = s.run_raw(&a, QUICK).await;
    drop(empty);
    let raw = raw?;
    let Some(response) = http_response(raw.json.as_ref()) else {
        return Err(raw.error());
    };
    Ok(Ran {
        command: sf::display_command("sf", &delete_args(&path, EMPTY_SHOWN, &t)),
        ms: raw.ms,
        result: reset_result(response)?,
    })
}

// ---------------------------------------------------------------------------
// Opening Salesforce
// ---------------------------------------------------------------------------

/// The `--path` for a user's page: their page in Setup, or Salesforce's
/// "log in as" link, which needs the org's ID. Neither has a `%` in it, which
/// cmd.exe would read on Windows.
pub fn open_path(page: &str, user: &str, org_id: Option<&str>) -> R<String> {
    match page {
        "setup" => Ok(format!(
            "lightning/setup/ManageUsers/page?address=/{user}?noredirect=1"
        )),
        "loginAs" => {
            let org = org_id
                .and_then(|o| check_id(o, "00D", "org").ok())
                .ok_or_else(|| {
                    SfError::Invalid(
                        "sfDesk couldn't read this org's ID, so it can't log in as this user."
                            .into(),
                    )
                })?;
            // The 15-character ids, as Salesforce's own Login links use.
            Ok(format!(
                "servlet/servlet.su?oid={}&suorgadminid={}\
                 &retURL=/lightning/setup/ManageUsers/home&targetURL=/",
                &org[..15],
                &user[..15]
            ))
        }
        _ => Err(SfError::Invalid("Unknown page.".into())),
    }
}

/// Opens a user's page in Setup, or logs in as them ("loginAs"), in the browser.
/// Logging in as someone needs "Administrators Can Log in as Any User" in the
/// org's login access policies, or the user granting access; otherwise
/// Salesforce says so in the browser.
#[tauri::command]
pub async fn user_open(
    state: State<'_, AppState>,
    target: String,
    user: String,
    page: String,
    private: bool,
) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let user = check_id(&user, "005", "user")?;
    let s = get_sf(&state).await?;
    let org_id = if page == "loginAs" {
        org_class(&state, &s, &t).await?.org_id
    } else {
        None
    };
    let path = open_path(&page, &user, org_id.as_deref())?;
    let mut a = args(&["org", "open", "--target-org", &t, "--path", &path]);
    if private {
        return crate::private_window::open(&s, a).await;
    }
    a.push("--json".into());
    s.run(&a, QUICK).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ids(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn builds_the_search() {
        assert_eq!(
            search_query("", Show::Active, &[]),
            format!("SELECT {USER_FIELDS} FROM User WHERE IsActive = true ORDER BY Name LIMIT 200")
        );
        assert_eq!(
            search_query("  ", Show::All, &[]),
            format!("SELECT {USER_FIELDS} FROM User ORDER BY Name LIMIT 200")
        );
        let q = search_query("o'brien 50%", Show::Inactive, &[]);
        assert!(q.contains("WHERE IsActive = false AND (Name LIKE '%o\\'brien 50\\%%'"));
        assert!(q.contains("OR Email LIKE '%o\\'brien 50\\%%')"));
        let q = search_query(
            "jo",
            Show::Frozen,
            &ids(&["0055j00000AbCdEAAV", "0055j00000AbCdF"]),
        );
        assert!(q.contains(
            "WHERE Id IN ('0055j00000AbCdEAAV', '0055j00000AbCdF') AND (Name LIKE '%jo%'"
        ));
        assert!(Show::parse("frozen").is_ok());
        assert!(Show::parse("everyone").is_err());
    }

    #[test]
    fn reads_a_user_row() {
        let r = json!({
            "Id": "0055j00000AbCdEAAV",
            "Name": "Maya Chen",
            "Username": "maya@acme.example",
            "Email": "maya@acme.example",
            "IsActive": true,
            "UserType": "Standard",
            "Profile": { "Name": "Sales User" },
            "UserRole": null,
            "LastLoginDate": "2026-12-01T09:30:00.000+0000",
        });
        let logins = vec![
            json!({ "UserId": "0055j00000AbCdE", "IsFrozen": true, "IsPasswordLocked": false }),
        ];
        let row = user_row(&r, login_of(&logins, "0055j00000AbCdEAAV"));
        assert_eq!(row["profile"], "Sales User");
        assert_eq!(row["role"], Value::Null);
        assert_eq!(row["frozen"], true);
        assert_eq!(row["locked"], false);
        // Without UserLogin rows the flags are unknown, not false.
        let row = user_row(&r, login_of(&[], "0055j00000AbCdEAAV"));
        assert_eq!(row["frozen"], Value::Null);
    }

    #[test]
    fn reads_assignments() {
        let set = json!({
            "Id": "0Pa5j00000Asg01CAA",
            "PermissionSetId": "0PS5j00000Prm01GAA",
            "PermissionSet": { "Name": "Report_Builder", "Label": "Report Builder", "NamespacePrefix": null, "Description": null },
            "PermissionSetGroupId": null,
            "PermissionSetGroup": null,
            "SystemModstamp": "2026-11-02T10:00:00.000+0000",
        });
        let row = assignment_row(&set);
        assert_eq!(row["group"], false);
        assert_eq!(row["of"], "0PS5j00000Prm01GAA");
        assert_eq!(row["name"], "Report_Builder");
        assert_eq!(row["label"], "Report Builder");
        let group = json!({
            "Id": "0Pa5j00000Asg02CAA",
            "PermissionSetId": "0PS5j00000Agg01GAA",
            "PermissionSet": { "Name": "X00ex00000018ozT_128_09_04_11_1", "Label": "X00ex", "NamespacePrefix": null },
            "PermissionSetGroupId": "0PG5j00000Grp01GAA",
            "PermissionSetGroup": { "DeveloperName": "Sales_Manager", "MasterLabel": "Sales Manager", "NamespacePrefix": "acme", "Description": "Bundle" },
        });
        let row = assignment_row(&group);
        assert_eq!(row["group"], true);
        assert_eq!(row["of"], "0PG5j00000Grp01GAA");
        assert_eq!(row["name"], "acme__Sales_Manager");
        assert_eq!(row["label"], "Sales Manager");
        assert_eq!(row["description"], "Bundle");
    }

    #[test]
    fn checks_what_to_assign() {
        let ok = check_grants(&ids(&[
            "0PS5j00000Prm01GAA",
            "0PG5j00000Grp01GAA",
            "0PS5j00000Prm01",
        ]))
        .unwrap();
        assert_eq!(ok, ids(&["0PS5j00000Prm01GAA", "0PG5j00000Grp01GAA"]));
        assert!(check_grants(&[]).is_err());
        assert!(check_grants(&ids(&["0055j00000AbCdEAAV"])).is_err());
        assert!(check_grants(&ids(&["0PS5j00000Prm0'GAA"])).is_err());
        let many: Vec<String> = (0..=MAX_BATCH)
            .map(|i| format!("0PS{i:05}0000000000"))
            .collect();
        assert!(check_grants(&many).is_err());
        assert!(check_assignments(&ids(&["0Pa5j00000Asg01CAA"])).is_ok());
        assert!(check_assignments(&ids(&["0PS5j00000Prm01GAA"])).is_err());
    }

    #[test]
    fn builds_the_assign_body() {
        let body: Value = serde_json::from_str(&assign_body(
            "0055j00000AbCdEAAV",
            &ids(&["0PS5j00000Prm01GAA", "0PG5j00000Grp01GAA"]),
        ))
        .unwrap();
        assert_eq!(body["allOrNone"], false);
        assert_eq!(
            body["records"][0],
            json!({ "attributes": { "type": "PermissionSetAssignment" }, "AssigneeId": "0055j00000AbCdEAAV", "PermissionSetId": "0PS5j00000Prm01GAA" })
        );
        assert_eq!(
            body["records"][1]["PermissionSetGroupId"],
            "0PG5j00000Grp01GAA"
        );
        assert!(body["records"][1].get("PermissionSetId").is_none());
    }

    #[test]
    fn reads_batch_results() {
        let raw = sf::RawRun {
            ms: 10,
            ok: true,
            stderr: String::new(),
            json: Some(
                json!({ "status": 0, "result": { "statusCode": 200, "body": [
                { "id": "0Pa5j00000Asg09CAA", "success": true, "errors": [] },
                { "success": false, "errors": [{ "statusCode": "FIELD_INTEGRITY_EXCEPTION", "message": "The user license doesn't allow the permission: Manage Flows" }] },
            ] } }),
            ),
        };
        let r = batch_result(&ids(&["0PS5j00000Prm01GAA", "0PS5j00000Prm02GAA"]), &raw).unwrap();
        assert_eq!(r["done"], json!(["0PS5j00000Prm01GAA"]));
        assert_eq!(r["failed"][0]["id"], "0PS5j00000Prm02GAA");
        assert_eq!(
            r["failed"][0]["message"],
            "The user license doesn't allow the permission: Manage Flows"
        );
        let expired = sf::RawRun {
            ms: 10,
            ok: false,
            stderr: String::new(),
            json: Some(
                json!({ "status": 1, "result": { "statusCode": 401, "body": [
                { "message": "Session expired or invalid", "errorCode": "INVALID_SESSION_ID" },
            ] } }),
            ),
        };
        match batch_result(&ids(&["0PS5j00000Prm01GAA"]), &expired) {
            Err(SfError::Command { name, .. }) => {
                assert_eq!(name.as_deref(), Some("INVALID_SESSION_ID"))
            }
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn picks_the_login_change() {
        assert_eq!(login_values("freeze").unwrap(), "IsFrozen=true");
        assert_eq!(login_values("unfreeze").unwrap(), "IsFrozen=false");
        assert_eq!(login_values("unlock").unwrap(), "IsPasswordLocked=false");
        assert!(login_values("IsActive=false").is_err());
    }

    #[test]
    fn reads_a_password_reset() {
        let ok =
            reset_result(&json!({ "statusCode": 200, "body": { "NewPassword": "2sv0xHAuM" } }))
                .unwrap();
        assert_eq!(ok["password"], "2sv0xHAuM");
        let none = reset_result(&json!({ "statusCode": 204, "body": null })).unwrap();
        assert_eq!(none["password"], Value::Null);
        let denied = reset_result(&json!({ "statusCode": 403, "body": [
            { "message": "insufficient access rights on object id", "errorCode": "INSUFFICIENT_ACCESS" },
        ] }));
        assert!(
            matches!(denied, Err(SfError::Command { name: Some(n), .. }) if n == "INSUFFICIENT_ACCESS")
        );
    }

    #[test]
    fn builds_user_pages() {
        assert_eq!(
            open_path("setup", "0055j00000AbCdEAAV", None).unwrap(),
            "lightning/setup/ManageUsers/page?address=/0055j00000AbCdEAAV?noredirect=1"
        );
        assert_eq!(
            open_path("loginAs", "0055j00000AbCdEAAV", Some("00D5j00000A1cmEEAR")).unwrap(),
            "servlet/servlet.su?oid=00D5j00000A1cmE&suorgadminid=0055j00000AbCdE&retURL=/lightning/setup/ManageUsers/home&targetURL=/"
        );
        assert!(open_path("loginAs", "0055j00000AbCdEAAV", None).is_err());
        assert!(open_path("loginAs", "0055j00000AbCdEAAV", Some("00D5j0'000A1cmEEAR")).is_err());
        assert!(open_path("home", "0055j00000AbCdEAAV", None).is_err());
        for p in [
            open_path("setup", "0055j00000AbCdEAAV", None).unwrap(),
            open_path("loginAs", "0055j00000AbCdEAAV", Some("00D5j00000A1cmEEAR")).unwrap(),
        ] {
            assert!(!p.contains('%'));
        }
    }

    #[test]
    fn counts_users_by_tab() {
        let rows = vec![
            json!({ "attributes": { "type": "AggregateResult" }, "IsActive": true, "n": 9 }),
            json!({ "attributes": { "type": "AggregateResult" }, "IsActive": false, "n": 2.0 }),
        ];
        let frozen = vec![json!({ "n": 4 })];
        let c = counts_json(&rows, Some(&frozen));
        assert_eq!(
            c,
            json!({ "active": 9, "inactive": 2, "all": 11, "frozen": 4 })
        );
        // No inactive users means no row for them; a failed frozen count is null.
        let c = counts_json(&rows[..1], None);
        assert_eq!(
            c,
            json!({ "active": 9, "inactive": 0, "all": 9, "frozen": null })
        );
        assert_eq!(counts_json(&[], Some(&[]))["frozen"], 0);
    }
}
