//! The commands behind the Debug Logs and Apex Tests pages: debug logs, the trace
//! flags that turn logging on for a user, Apex test runs and code coverage.
//!
//! Like the rest of the core, each command builds fixed sf commands from checked
//! values. The SOQL here is fixed text with checked ids in it, and goes to sf in a
//! temporary file, which keeps characters like `%`, `<` and `>` intact on Windows.

use crate::commands::{args, get_sf, AppState, TempFile, QUICK, R};
use crate::sf::{self, Ran, Sf, SfError};
use serde_json::{json, Value};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::State;

/// A Salesforce record id: 15 or 18 letters and digits, starting with its object's prefix.
pub fn check_id(id: &str, prefix: &str, what: &str) -> R<String> {
    let ok = (id.len() == 15 || id.len() == 18)
        && id.starts_with(prefix)
        && id.chars().all(|c| c.is_ascii_alphanumeric());
    if ok {
        Ok(id.to_owned())
    } else {
        Err(SfError::Invalid(format!("That isn't a valid {what} id.")))
    }
}

/// Text for a SOQL `LIKE '%…%'` pattern: quotes and backslashes escaped, and `%`
/// and `_` matched as themselves.
pub fn like_text(text: &str) -> String {
    let mut out = String::new();
    for c in text.chars().filter(|c| !c.is_control()).take(80) {
        match c {
            '\\' => out.push_str("\\\\"),
            '\'' => out.push_str("\\'"),
            '%' => out.push_str("\\%"),
            '_' => out.push_str("\\_"),
            _ => out.push(c),
        }
    }
    out
}

/// A time as Salesforce writes it: `2026-12-01T09:30:00.000Z`.
pub fn iso_utc(secs: i64) -> String {
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    // Howard Hinnant's days-to-civil algorithm.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.000Z",
        rem / 3600,
        rem % 3600 / 60,
        rem % 60
    )
}

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or_default()
}

/// The command a person would type for a query, for "Show sf commands".
pub(crate) fn shown_query(target: &str, soql: &str, tooling: bool) -> String {
    let mut a = args(&["data", "query", "--query", soql, "--target-org", target]);
    if tooling {
        a.push("--use-tooling-api".into());
    }
    a.push("--json".into());
    sf::display_command("sf", &a)
}

/// Runs one of this module's own queries and returns its records.
pub(crate) async fn query(
    s: &Sf,
    target: &str,
    soql: &str,
    tooling: bool,
    timeout: Duration,
) -> R<Vec<Value>> {
    let file = TempFile::write("query", "soql", soql)?;
    let mut a = args(&[
        "data",
        "query",
        "--file",
        &file.arg(),
        "--target-org",
        target,
    ]);
    if tooling {
        a.push("--use-tooling-api".into());
    }
    a.push("--json".into());
    let r = s.run_data(&a, timeout).await;
    drop(file);
    Ok(records(&r?.result))
}

fn records(v: &Value) -> Vec<Value> {
    v.get("records")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}

pub(crate) fn text(v: &Value, key: &str) -> Value {
    v.get(key)
        .and_then(Value::as_str)
        .map_or(Value::Null, |s| Value::String(s.to_owned()))
}

/// A field of a related record, like `LogUser.Name`.
fn related(v: &Value, rel: &str, key: &str) -> Value {
    v.get(rel).map_or(Value::Null, |r| text(r, key))
}

/// A number, which aggregate queries can send as 1.2E5.
pub(crate) fn num(v: &Value, key: &str) -> Value {
    match v.get(key).and_then(Value::as_f64) {
        Some(n) if n.fract() == 0.0 && n.abs() < 9.0e15 => json!(n as i64),
        Some(n) => json!(n),
        None => Value::Null,
    }
}

fn first_id(rows: &[Value]) -> Option<String> {
    rows.first()
        .and_then(|r| r.get("Id"))
        .and_then(Value::as_str)
        .map(str::to_owned)
}

pub(crate) fn ran(command: String, started: Instant, result: Value) -> Ran {
    Ran {
        command,
        ms: started.elapsed().as_millis() as u64,
        result,
    }
}

// ---------------------------------------------------------------------------
// Debug logs
// ---------------------------------------------------------------------------

const LOG_TOTALS: &str = "SELECT COUNT(Id) n, SUM(LogLength) b FROM ApexLog";

/// The newest debug logs, newest first, with how many logs the org keeps and
/// their total size (Salesforce allows 1,000 MB).
#[tauri::command]
pub async fn logs_list(state: State<'_, AppState>, target: String, limit: u32) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let limit = limit.clamp(1, 2000);
    let s = get_sf(&state).await?;
    let started = Instant::now();
    let q = format!(
        "SELECT Id, LogUserId, LogUser.Name, Operation, Request, Application, Status, \
         DurationMilliseconds, LogLength, StartTime, Location FROM ApexLog \
         ORDER BY StartTime DESC LIMIT {limit}"
    );
    let (rows, totals) = tokio::join!(
        query(&s, &t, &q, true, QUICK),
        query(&s, &t, LOG_TOTALS, false, QUICK)
    );
    let logs: Vec<Value> = rows?.iter().map(log_row).collect();
    // The totals are extra; a log list without them is still useful.
    let totals = totals.ok().and_then(|r| r.into_iter().next());
    let result = json!({
        "logs": logs,
        "total": totals.as_ref().map_or(Value::Null, |r| num(r, "n")),
        "bytes": totals.as_ref().map_or(Value::Null, |r| num(r, "b")),
    });
    Ok(ran(shown_query(&t, &q, true), started, result))
}

fn log_row(r: &Value) -> Value {
    json!({
        "id": text(r, "Id"),
        "userId": text(r, "LogUserId"),
        "user": related(r, "LogUser", "Name"),
        "operation": text(r, "Operation"),
        "request": text(r, "Request"),
        "application": text(r, "Application"),
        "status": text(r, "Status"),
        "durationMs": num(r, "DurationMilliseconds"),
        "size": num(r, "LogLength"),
        "start": text(r, "StartTime"),
        "location": text(r, "Location"),
    })
}

/// One log's text (`sf apex get log`).
#[tauri::command]
pub async fn log_body(state: State<'_, AppState>, target: String, id: String) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let id = check_id(&id, "07L", "debug log")?;
    let s = get_sf(&state).await?;
    let a = args(&[
        "apex",
        "get",
        "log",
        "--log-id",
        &id,
        "--target-org",
        &t,
        "--json",
    ]);
    let r = s.run_data(&a, Duration::from_secs(5 * 60)).await?;
    let log = log_text(&r.result).ok_or_else(|| SfError::Command {
        message: "Salesforce returned no text for this log. It may have been deleted.".into(),
        name: None,
    })?;
    Ok(Ran {
        result: json!({ "log": log }),
        ..r
    })
}

/// `sf apex get log` returns `[{"log": "…"}]`; older versions return `["…"]`.
fn log_text(v: &Value) -> Option<String> {
    let first = v.as_array().and_then(|a| a.first()).unwrap_or(v);
    first
        .get("log")
        .and_then(Value::as_str)
        .or_else(|| first.as_str())
        .map(str::to_owned)
}

/// Most ids one delete request carries. Salesforce takes up to 200.
const DELETE_BATCH: usize = 100;

/// Deletes debug logs. They go in batches through the REST API; if that isn't
/// available (an older Salesforce CLI), one at a time.
#[tauri::command]
pub async fn logs_delete(state: State<'_, AppState>, target: String, ids: Vec<String>) -> R<Ran> {
    let t = sf::check_target(&target)?;
    if ids.is_empty() || ids.len() > 10_000 {
        return Err(SfError::Invalid("Pick the logs to delete.".into()));
    }
    let ids = ids
        .iter()
        .map(|id| check_id(id, "07L", "debug log"))
        .collect::<R<Vec<_>>>()?;
    let s = get_sf(&state).await?;
    let api = crate::orginfo::data_api(&s, &t).await;
    let empty = crate::records::empty_body()?;
    let body = format!("@{}", empty.arg());
    let started = Instant::now();
    let mut deleted: Vec<String> = Vec::new();
    let mut failed: Vec<Value> = Vec::new();
    let mut command = String::new();
    for chunk in ids.chunks(DELETE_BATCH) {
        let url = format!("{api}/composite/sobjects?ids={}", chunk.join(","));
        let a = crate::records::delete_args(&url, &body, &t);
        if command.is_empty() {
            command = sf::display_command(
                "sf",
                &crate::records::delete_args(&url, crate::records::EMPTY_SHOWN, &t),
            );
        }
        let raw = s.run_raw(&a, QUICK).await?;
        let items = raw
            .json
            .as_ref()
            .and_then(|v| v.get("result"))
            .and_then(|r| r.get("body"))
            .and_then(Value::as_array)
            .cloned();
        match items {
            Some(items) => {
                for it in items {
                    let id = it.get("id").and_then(Value::as_str).unwrap_or_default();
                    if it.get("success").and_then(Value::as_bool) == Some(true) {
                        deleted.push(id.to_owned());
                    } else {
                        failed.push(json!({ "id": id, "message": first_error(&it) }));
                    }
                }
            }
            None => {
                for id in chunk {
                    let a = args(&[
                        "data",
                        "delete",
                        "record",
                        "--sobject",
                        "ApexLog",
                        "--record-id",
                        id,
                        "--target-org",
                        &t,
                        "--json",
                    ]);
                    match s.run_data(&a, QUICK).await {
                        Ok(_) => deleted.push(id.clone()),
                        Err(e) => failed.push(json!({ "id": id, "message": e.to_string() })),
                    }
                }
            }
        }
    }
    Ok(ran(
        command,
        started,
        json!({ "deleted": deleted, "failed": failed }),
    ))
}

fn first_error(item: &Value) -> String {
    item.get("errors")
        .and_then(Value::as_array)
        .and_then(|e| e.first())
        .and_then(|e| e.get("message"))
        .and_then(Value::as_str)
        .unwrap_or("Salesforce didn't delete it.")
        .to_owned()
}

// ---------------------------------------------------------------------------
// Turning logging on for a user (trace flags)
// ---------------------------------------------------------------------------

/// How much a log records. Each is a debug level sfDesk adds to the org the first
/// time it's used, named so people can tell where it came from.
pub struct Detail {
    pub name: &'static str,
    pub levels: &'static str,
}

pub fn detail(key: &str) -> R<Detail> {
    let d = match key {
        "standard" => Detail {
            name: "sfDesk_Standard",
            levels: "ApexCode=FINEST ApexProfiling=INFO Callout=INFO Database=FINEST System=DEBUG Validation=INFO Visualforce=INFO Workflow=INFO",
        },
        "debug" => Detail {
            name: "sfDesk_DebugOnly",
            levels: "ApexCode=DEBUG ApexProfiling=NONE Callout=NONE Database=NONE System=NONE Validation=NONE Visualforce=NONE Workflow=NONE",
        },
        "finest" => Detail {
            name: "sfDesk_Everything",
            levels: "ApexCode=FINEST ApexProfiling=FINEST Callout=FINEST Database=FINEST System=FINEST Validation=FINEST Visualforce=FINEST Workflow=FINEST",
        },
        _ => return Err(SfError::Invalid("Pick how much the logs record.".into())),
    };
    Ok(d)
}

/// What a trace flag is on. Users (people, Automated Process, Platform
/// Integration) get USER_DEBUG flags that make logs; Apex classes and triggers
/// get CLASS_TRACING flags, which only change how much detail logs record inside
/// that code.
pub fn trace_entity(id: &str) -> R<(String, &'static str)> {
    let checked = check_id(id, "005", "user")
        .map(|id| (id, "USER_DEBUG"))
        .or_else(|_| check_id(id, "01p", "Apex class").map(|id| (id, "CLASS_TRACING")))
        .or_else(|_| check_id(id, "01q", "Apex trigger").map(|id| (id, "CLASS_TRACING")));
    checked
        .map_err(|_| SfError::Invalid("Pick a user, Apex class or Apex trigger to trace.".into()))
}

/// Which kind of user a User row is: the Automated Process user, the Platform
/// Integration user or anyone else.
pub fn user_kind(u: &Value) -> &'static str {
    let get = |k: &str| u.get(k).and_then(Value::as_str).unwrap_or_default();
    if get("UserType") == "AutomatedProcess"
        || get("Alias") == "autoproc"
        || get("Name") == "Automated Process"
    {
        "automatedProcess"
    } else if get("UserType") == "CloudIntegrationUser"
        || get("Name") == "Platform Integration User"
    {
        "platformIntegration"
    } else {
        "user"
    }
}

fn id_list(ids: &[String]) -> String {
    ids.iter()
        .map(|id| format!("'{id}'"))
        .collect::<Vec<_>>()
        .join(", ")
}

/// Who and what has a trace flag, until when, and at which level.
#[tauri::command]
pub async fn trace_list(state: State<'_, AppState>, target: String) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let s = get_sf(&state).await?;
    let started = Instant::now();
    let q = "SELECT Id, TracedEntityId, LogType, StartDate, ExpirationDate, DebugLevelId FROM TraceFlag \
             WHERE LogType IN ('USER_DEBUG', 'CLASS_TRACING') ORDER BY ExpirationDate DESC";
    let (flags, levels) = tokio::join!(
        query(&s, &t, q, true, QUICK),
        query(
            &s,
            &t,
            "SELECT Id, DeveloperName FROM DebugLevel",
            true,
            QUICK
        )
    );
    let flags = flags?;
    let levels = levels.unwrap_or_default();
    let ids = |prefix: &str, what: &str| -> Vec<String> {
        let mut v: Vec<String> = flags
            .iter()
            .filter_map(|f| f.get("TracedEntityId").and_then(Value::as_str))
            .filter_map(|id| check_id(id, prefix, what).ok())
            .collect();
        v.sort();
        v.dedup();
        v
    };
    let (users, classes, triggers) = (
        ids("005", "user"),
        ids("01p", "class"),
        ids("01q", "trigger"),
    );
    let lookup = |sobject: &'static str, fields: &'static str, ids: Vec<String>| {
        let s = &s;
        let t = &t;
        async move {
            if ids.is_empty() {
                return Vec::new();
            }
            let q = format!(
                "SELECT {fields} FROM {sobject} WHERE Id IN ({})",
                id_list(&ids)
            );
            query(s, t, &q, false, QUICK).await.unwrap_or_default()
        }
    };
    let (users, classes, triggers) = tokio::join!(
        lookup("User", "Id, Name, Username, UserType, Alias", users),
        lookup("ApexClass", "Id, Name, NamespacePrefix", classes),
        lookup(
            "ApexTrigger",
            "Id, Name, NamespacePrefix, TableEnumOrId",
            triggers
        ),
    );
    let find = |rows: &[Value], id: &str| {
        rows.iter()
            .find(|r| r.get("Id").and_then(Value::as_str) == Some(id))
            .cloned()
    };
    let out: Vec<Value> = flags
        .iter()
        .map(|f| {
            let eid = f
                .get("TracedEntityId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let lid = f
                .get("DebugLevelId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let level = find(&levels, lid).unwrap_or(Value::Null);
            let (kind, name, detail) = if eid.starts_with("01p") {
                let c = find(&classes, eid).unwrap_or(Value::Null);
                ("class", text(&c, "Name"), text(&c, "NamespacePrefix"))
            } else if eid.starts_with("01q") {
                let c = find(&triggers, eid).unwrap_or(Value::Null);
                ("trigger", text(&c, "Name"), text(&c, "TableEnumOrId"))
            } else {
                let u = find(&users, eid).unwrap_or(Value::Null);
                (user_kind(&u), text(&u, "Name"), text(&u, "Username"))
            };
            json!({
                "id": text(f, "Id"),
                "entityId": eid,
                "kind": kind,
                "name": name,
                "detail": detail,
                "start": text(f, "StartDate"),
                "expires": text(f, "ExpirationDate"),
                "level": text(&level, "DeveloperName"),
            })
        })
        .collect();
    Ok(ran(shown_query(&t, q, true), started, Value::Array(out)))
}

/// Turns on a trace flag for `minutes` (up to 24 hours) on a user, Apex class
/// or Apex trigger: updates the one it has, or adds one.
#[tauri::command]
pub async fn trace_start(
    state: State<'_, AppState>,
    target: String,
    entity_id: String,
    minutes: u32,
    level: String,
) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let (eid, log_type) = trace_entity(&entity_id)?;
    if !(1..=1440).contains(&minutes) {
        return Err(SfError::Invalid(
            "Salesforce keeps logging on for up to 24 hours at a time.".into(),
        ));
    }
    let d = detail(&level)?;
    let s = get_sf(&state).await?;
    let started = Instant::now();

    let q = format!(
        "SELECT Id FROM DebugLevel WHERE DeveloperName = '{}'",
        d.name
    );
    let level_id = match first_id(&query(&s, &t, &q, true, QUICK).await?) {
        Some(id) => id,
        None => {
            let values = format!("DeveloperName={0} MasterLabel={0} {1}", d.name, d.levels);
            create(&s, &t, "DebugLevel", &values).await?
        }
    };
    let level_id = check_id(&level_id, "7dl", "debug level")?;

    let now = now_secs();
    let dates = format!(
        "StartDate={} ExpirationDate={} DebugLevelId={level_id}",
        iso_utc(now),
        iso_utc(now + i64::from(minutes) * 60)
    );
    let q = format!(
        "SELECT Id FROM TraceFlag WHERE LogType = '{log_type}' AND TracedEntityId = '{eid}'"
    );
    let (id, command) = match first_id(&query(&s, &t, &q, true, QUICK).await?) {
        Some(id) => {
            let id = check_id(&id, "7tf", "trace flag")?;
            let a = args(&[
                "data",
                "update",
                "record",
                "--sobject",
                "TraceFlag",
                "--record-id",
                &id,
                "--values",
                &dates,
                "--use-tooling-api",
                "--target-org",
                &t,
                "--json",
            ]);
            s.run_data(&a, QUICK).await?;
            (id, sf::display_command("sf", &a))
        }
        None => {
            let values = format!("TracedEntityId={eid} LogType={log_type} {dates}");
            let id = create(&s, &t, "TraceFlag", &values).await?;
            let shown = args(&[
                "data",
                "create",
                "record",
                "--sobject",
                "TraceFlag",
                "--values",
                &values,
                "--use-tooling-api",
                "--target-org",
                &t,
                "--json",
            ]);
            (id, sf::display_command("sf", &shown))
        }
    };
    Ok(ran(
        command,
        started,
        json!({ "id": id, "expires": iso_utc(now + i64::from(minutes) * 60) }),
    ))
}

/// Adds a Tooling API record and returns its id.
async fn create(s: &Sf, target: &str, sobject: &str, values: &str) -> R<String> {
    let a = args(&[
        "data",
        "create",
        "record",
        "--sobject",
        sobject,
        "--values",
        values,
        "--use-tooling-api",
        "--target-org",
        target,
        "--json",
    ]);
    let r = s.run_data(&a, QUICK).await?;
    r.result
        .get("id")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .ok_or_else(|| SfError::Command {
            message: format!("Salesforce didn't return the new {sobject}."),
            name: None,
        })
}

/// Turns a trace flag off by removing it.
#[tauri::command]
pub async fn trace_stop(state: State<'_, AppState>, target: String, id: String) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let id = check_id(&id, "7tf", "trace flag")?;
    let s = get_sf(&state).await?;
    let a = args(&[
        "data",
        "delete",
        "record",
        "--sobject",
        "TraceFlag",
        "--record-id",
        &id,
        "--use-tooling-api",
        "--target-org",
        &t,
        "--json",
    ]);
    s.run_data(&a, QUICK).await
}

/// Active users whose name or username contains `search`; with none, the users
/// who signed in most recently.
#[tauri::command]
pub async fn users_find(state: State<'_, AppState>, target: String, search: String) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let like = like_text(search.trim());
    let fields =
        "SELECT Id, Name, Username, Profile.Name, LastLoginDate FROM User WHERE IsActive = true";
    let q = if like.is_empty() {
        format!("{fields} ORDER BY LastLoginDate DESC NULLS LAST LIMIT 25")
    } else {
        format!(
            "{fields} AND (Name LIKE '%{like}%' OR Username LIKE '%{like}%') ORDER BY Name LIMIT 25"
        )
    };
    let s = get_sf(&state).await?;
    let started = Instant::now();
    let rows = query(&s, &t, &q, false, QUICK).await?;
    let users: Vec<Value> = rows
        .iter()
        .map(|r| {
            json!({
                "id": text(r, "Id"),
                "name": text(r, "Name"),
                "username": text(r, "Username"),
                "profile": related(r, "Profile", "Name"),
                "lastLogin": text(r, "LastLoginDate"),
            })
        })
        .collect();
    Ok(ran(
        shown_query(&t, &q, false),
        started,
        Value::Array(users),
    ))
}

pub const SPECIAL_USERS_QUERY: &str = "SELECT Id, Name, Username, UserType, Alias FROM User \
     WHERE UserType IN ('AutomatedProcess', 'CloudIntegrationUser') OR Alias = 'autoproc' \
     OR Name IN ('Automated Process', 'Platform Integration User') LIMIT 20";

/// The org's Automated Process and Platform Integration users, which Setup
/// lists as their own kinds of traced entity.
#[tauri::command]
pub async fn trace_special(state: State<'_, AppState>, target: String) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let s = get_sf(&state).await?;
    let started = Instant::now();
    let rows = query(&s, &t, SPECIAL_USERS_QUERY, false, QUICK).await?;
    Ok(ran(
        shown_query(&t, SPECIAL_USERS_QUERY, false),
        started,
        Value::Array(special_users(&rows)),
    ))
}

/// One user of each special kind; an exact UserType match wins over a name.
pub fn special_users(rows: &[Value]) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    for kind in ["automatedProcess", "platformIntegration"] {
        let mut hits: Vec<&Value> = rows.iter().filter(|r| user_kind(r) == kind).collect();
        hits.sort_by_key(|r| {
            !matches!(
                r.get("UserType").and_then(Value::as_str),
                Some("AutomatedProcess" | "CloudIntegrationUser")
            )
        });
        if let Some(r) = hits.first() {
            out.push(json!({
                "id": text(r, "Id"),
                "kind": kind,
                "name": text(r, "Name"),
                "username": text(r, "Username"),
            }));
        }
    }
    out
}

/// Apex classes or triggers whose name contains `search`; with none, the most
/// recently changed.
pub fn code_query(kind: &str, search: &str) -> R<String> {
    let (sobject, fields) = match kind {
        "class" => ("ApexClass", "Id, Name, NamespacePrefix"),
        "trigger" => ("ApexTrigger", "Id, Name, NamespacePrefix, TableEnumOrId"),
        _ => return Err(SfError::Invalid("Pick Apex classes or triggers.".into())),
    };
    let like = like_text(search.trim());
    Ok(if like.is_empty() {
        format!("SELECT {fields} FROM {sobject} ORDER BY LastModifiedDate DESC LIMIT 25")
    } else {
        format!(
            "SELECT {fields} FROM {sobject} WHERE Name LIKE '%{like}%' ORDER BY NamespacePrefix NULLS FIRST, Name LIMIT 25"
        )
    })
}

#[tauri::command]
pub async fn code_find(
    state: State<'_, AppState>,
    target: String,
    kind: String,
    search: String,
) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let q = code_query(&kind, &search)?;
    let s = get_sf(&state).await?;
    let started = Instant::now();
    let rows = query(&s, &t, &q, false, QUICK).await?;
    let out: Vec<Value> = rows
        .iter()
        .map(|r| {
            json!({
                "id": text(r, "Id"),
                "name": text(r, "Name"),
                "namespace": text(r, "NamespacePrefix"),
                "object": text(r, "TableEnumOrId"),
            })
        })
        .collect();
    Ok(ran(shown_query(&t, &q, false), started, Value::Array(out)))
}

// ---------------------------------------------------------------------------
// Apex tests
// ---------------------------------------------------------------------------

/// Blanks out comments and string literals, keeping line breaks and positions.
fn code_only(src: &str) -> String {
    let b: Vec<char> = src.chars().collect();
    let mut out = String::with_capacity(src.len());
    let mut i = 0;
    while i < b.len() {
        let c = b[i];
        let next = b.get(i + 1).copied();
        if c == '/' && next == Some('/') {
            while i < b.len() && b[i] != '\n' {
                out.push(' ');
                i += 1;
            }
        } else if c == '/' && next == Some('*') {
            out.push_str("  ");
            i += 2;
            while i < b.len() && !(b[i] == '*' && b.get(i + 1) == Some(&'/')) {
                out.push(if b[i] == '\n' { '\n' } else { ' ' });
                i += 1;
            }
            if i < b.len() {
                out.push_str("  ");
                i += 2;
            }
        } else if c == '\'' {
            out.push(' ');
            i += 1;
            while i < b.len() && b[i] != '\'' && b[i] != '\n' {
                if b[i] == '\\' && i + 1 < b.len() {
                    out.push(' ');
                    i += 1;
                }
                out.push(' ');
                i += 1;
            }
            if i < b.len() {
                out.push(' ');
                i += 1;
            }
        } else {
            out.push(c);
            i += 1;
        }
    }
    out
}

fn word_at(s: &[u8], at: usize, word: &[u8]) -> bool {
    let end = at + word.len();
    end <= s.len()
        && s[at..end].eq_ignore_ascii_case(word)
        && (at == 0 || !(s[at - 1].is_ascii_alphanumeric() || s[at - 1] == b'_'))
        && (end == s.len() || !(s[end].is_ascii_alphanumeric() || s[end] == b'_'))
}

/// How many test methods a class has: methods marked `@isTest` or `testMethod`.
/// A class without any isn't a test class (a test data factory, say).
pub fn test_methods(body: &str) -> u32 {
    let code = code_only(body);
    let s = code.as_bytes();
    let mut n = 0;
    let mut i = 0;
    while i < s.len() {
        if word_at(s, i, b"testmethod") {
            n += 1;
            i += 10;
        } else if s[i] == b'@' && word_at(s, i + 1, b"istest") {
            // What the annotation is on: read to the next `(` `{` or `;`, skipping
            // the annotation's own (SeeAllData=true) if it has one.
            let mut j = i + 7;
            while j < s.len() && s[j].is_ascii_whitespace() {
                j += 1;
            }
            if s.get(j) == Some(&b'(') {
                while j < s.len() && s[j] != b')' {
                    j += 1;
                }
                j += 1;
            }
            let start = j.min(s.len());
            while j < s.len() && !matches!(s[j], b'(' | b'{' | b';') {
                j += 1;
            }
            let decl = &s[start..j.min(s.len())];
            let is_class = (0..decl.len()).any(|k| word_at(decl, k, b"class"));
            if !is_class && s.get(j) == Some(&b'(') {
                n += 1;
            }
            i = j.max(i + 1);
        } else {
            i += 1;
        }
    }
    n
}

/// The org's own test classes (not ones from installed packages), with how many
/// test methods each has. Reads every class's source to find them.
#[tauri::command]
pub async fn test_classes(state: State<'_, AppState>, target: String) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let s = get_sf(&state).await?;
    let started = Instant::now();
    // An org with its own namespace (a packaging or namespaced dev org) keeps its
    // classes under that namespace, so they count as the org's own too.
    let namespace = query(
        &s,
        &t,
        "SELECT NamespacePrefix FROM Organization",
        false,
        QUICK,
    )
    .await
    .ok()
    .and_then(|rows| {
        rows.first()
            .and_then(|r| r.get("NamespacePrefix"))
            .and_then(Value::as_str)
            .map(str::to_owned)
    })
    .unwrap_or_default();
    let q = own_classes_query(&namespace);
    let rows = query(&s, &t, &q, true, Duration::from_secs(5 * 60)).await?;
    let all = rows.len();
    let classes: Vec<Value> = rows
        .iter()
        .filter_map(|r| {
            let methods = test_methods(r.get("Body")?.as_str()?);
            (methods > 0).then(
                || json!({ "id": text(r, "Id"), "name": text(r, "Name"), "methods": methods }),
            )
        })
        .collect();
    Ok(ran(
        shown_query(&t, &q, true),
        started,
        json!({ "classes": classes, "allClasses": all, "namespace": namespace }),
    ))
}

/// The org's own Apex classes with their source: those without a namespace,
/// and those in the org's own namespace when it has one. Classes from
/// installed packages are left out (their source is hidden anyway).
pub fn own_classes_query(namespace: &str) -> String {
    let ns_ok = !namespace.is_empty()
        && namespace.len() <= 15
        && namespace
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_');
    if ns_ok {
        format!("SELECT Id, Name, Body FROM ApexClass WHERE NamespacePrefix = null OR NamespacePrefix = '{namespace}' ORDER BY Name")
    } else {
        "SELECT Id, Name, Body FROM ApexClass WHERE NamespacePrefix = null ORDER BY Name".into()
    }
}

/// Longest list of class names one run takes: Windows limits a command line to
/// about 8,000 characters.
const MAX_CLASS_ARGS: usize = 6000;

/// Starts a test run in the org and returns its id; the run continues there.
/// `all` runs every test in the org except those in installed packages.
#[tauri::command]
pub async fn test_run(
    state: State<'_, AppState>,
    target: String,
    classes: Vec<String>,
    all: bool,
) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let mut a = args(&["apex", "run", "test", "--target-org", &t]);
    if all {
        a.extend(args(&["--test-level", "RunLocalTests"]));
    } else {
        if classes.is_empty() {
            return Err(SfError::Invalid("Pick the test classes to run.".into()));
        }
        a.extend(args(&["--test-level", "RunSpecifiedTests"]));
        let mut len = 0;
        for c in &classes {
            let c = sf::check_api_name(c)?;
            len += c.len() + 15;
            a.push("--class-names".into());
            a.push(c);
        }
        if len > MAX_CLASS_ARGS {
            return Err(SfError::Invalid(
                "That's too many classes for one run. Pick fewer, or run all tests.".into(),
            ));
        }
    }
    a.extend(args(&["--code-coverage", "--json"]));
    let s = get_sf(&state).await?;
    let r = s.run_data(&a, QUICK).await?;
    let id = r
        .result
        .get("testRunId")
        .and_then(Value::as_str)
        .ok_or_else(|| SfError::Command {
            message: "Salesforce didn't start the run.".into(),
            name: None,
        })?;
    let id = check_id(id, "707", "test run")?;
    Ok(Ran {
        result: json!({ "testRunId": id }),
        ..r
    })
}

/// Where a run is: each class's place in the queue, and the results so far.
#[tauri::command]
pub async fn test_progress(state: State<'_, AppState>, target: String, run_id: String) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let id = check_id(&run_id, "707", "test run")?;
    let s = get_sf(&state).await?;
    let started = Instant::now();
    let q1 = format!(
        "SELECT Id, ApexClassId, ApexClass.Name, Status, ExtendedStatus FROM ApexTestQueueItem \
         WHERE ParentJobId = '{id}'"
    );
    let q2 = format!(
        "SELECT ApexClass.Name, MethodName, Outcome, RunTime, Message, StackTrace FROM ApexTestResult \
         WHERE AsyncApexJobId = '{id}'"
    );
    let (queue, results) = tokio::join!(
        query(&s, &t, &q1, false, QUICK),
        query(&s, &t, &q2, false, QUICK)
    );
    let queue: Vec<Value> = queue?
        .iter()
        .map(|r| {
            json!({
                "classId": text(r, "ApexClassId"),
                "class": related(r, "ApexClass", "Name"),
                "status": text(r, "Status"),
                "detail": text(r, "ExtendedStatus"),
            })
        })
        .collect();
    let results: Vec<Value> = results?.iter().map(result_row).collect();
    Ok(ran(
        shown_query(&t, &q1, false),
        started,
        json!({ "queue": queue, "results": results }),
    ))
}

fn result_row(r: &Value) -> Value {
    json!({
        "class": related(r, "ApexClass", "Name"),
        "method": text(r, "MethodName"),
        "outcome": text(r, "Outcome"),
        "runTime": num(r, "RunTime"),
        "message": text(r, "Message"),
        "stackTrace": text(r, "StackTrace"),
    })
}

/// A finished run's full results with code coverage (`sf apex get test`). sf
/// exits with an error when tests failed, so the results are read either way.
#[tauri::command]
pub async fn test_result(state: State<'_, AppState>, target: String, run_id: String) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let id = check_id(&run_id, "707", "test run")?;
    let a = args(&[
        "apex",
        "get",
        "test",
        "--test-run-id",
        &id,
        "--code-coverage",
        "--target-org",
        &t,
        "--json",
    ]);
    let s = get_sf(&state).await?;
    let raw = s.run_raw(&a, Duration::from_secs(10 * 60)).await?;
    let result = raw
        .json
        .as_ref()
        .and_then(|v| v.get("result"))
        .filter(|r| r.get("summary").is_some());
    let Some(result) = result else {
        return Err(raw.error());
    };
    Ok(Ran {
        command: sf::display_command("sf", &a),
        ms: raw.ms,
        result: slim_result(result),
    })
}

/// The parts of a run's results the page shows. The per-test coverage records
/// are left out: a large run has one for every test and class it touched.
pub fn slim_result(r: &Value) -> Value {
    let tests: Vec<Value> = r
        .get("tests")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .map(|x| {
                    json!({
                        "class": related(x, "ApexClass", "Name"),
                        "method": text(x, "MethodName"),
                        "outcome": text(x, "Outcome"),
                        "runTime": num(x, "RunTime"),
                        "message": text(x, "Message"),
                        "stackTrace": text(x, "StackTrace"),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    let coverage = r
        .get("coverage")
        .and_then(|c| c.get("coverage"))
        .cloned()
        .unwrap_or_else(|| json!([]));
    json!({
        "summary": r.get("summary").cloned().unwrap_or(Value::Null),
        "tests": tests,
        "coverage": coverage,
    })
}

/// Stops a run: classes still waiting or running are aborted, with a short
/// anonymous Apex script, which is how Salesforce lets a run be stopped.
#[tauri::command]
pub async fn test_abort(state: State<'_, AppState>, target: String, run_id: String) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let id = check_id(&run_id, "707", "test run")?;
    let code = format!(
        "List<ApexTestQueueItem> items = [SELECT Id FROM ApexTestQueueItem WHERE ParentJobId = '{id}' \
         AND Status IN ('Holding', 'Queued', 'Preparing', 'Processing')];\n\
         for (ApexTestQueueItem i : items) {{ i.Status = 'Aborted'; }}\n\
         update items;\n"
    );
    let file = TempFile::write("abort", "apex", &code)?;
    let a = args(&[
        "apex",
        "run",
        "--file",
        &file.arg(),
        "--target-org",
        &t,
        "--json",
    ]);
    let shown = args(&[
        "apex",
        "run",
        "--file",
        "stop-test-run.apex",
        "--target-org",
        &t,
        "--json",
    ]);
    let s = get_sf(&state).await?;
    let r = s.run_data(&a, QUICK).await;
    drop(file);
    let r = r?;
    if r.result.get("success").and_then(Value::as_bool) == Some(false) {
        let why = r
            .result
            .get("exceptionMessage")
            .or_else(|| r.result.get("compileProblem"))
            .and_then(Value::as_str)
            .unwrap_or("Salesforce didn't stop the run.");
        return Err(SfError::Command {
            message: why.to_owned(),
            name: None,
        });
    }
    Ok(Ran {
        command: sf::display_command("sf", &shown),
        ..r
    })
}

/// Recent test runs in the org, from any tool.
#[tauri::command]
pub async fn test_runs(state: State<'_, AppState>, target: String) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let s = get_sf(&state).await?;
    let started = Instant::now();
    let q =
        "SELECT AsyncApexJobId, StartTime, EndTime, Status, ClassesEnqueued, ClassesCompleted, \
             MethodsEnqueued, MethodsCompleted, MethodsFailed, TestTime, IsAllTests, User.Name \
             FROM ApexTestRunResult ORDER BY StartTime DESC LIMIT 25";
    let rows = query(&s, &t, q, false, QUICK).await?;
    let runs: Vec<Value> = rows
        .iter()
        .map(|r| {
            json!({
                "id": text(r, "AsyncApexJobId"),
                "start": text(r, "StartTime"),
                "end": text(r, "EndTime"),
                "status": text(r, "Status"),
                "classes": num(r, "ClassesEnqueued"),
                "classesDone": num(r, "ClassesCompleted"),
                "methods": num(r, "MethodsEnqueued"),
                "methodsDone": num(r, "MethodsCompleted"),
                "failed": num(r, "MethodsFailed"),
                "testTime": num(r, "TestTime"),
                "allTests": r.get("IsAllTests").cloned().unwrap_or(Value::Null),
                "user": related(r, "User", "Name"),
            })
        })
        .collect();
    Ok(ran(shown_query(&t, q, false), started, Value::Array(runs)))
}

// ---------------------------------------------------------------------------
// Code coverage
// ---------------------------------------------------------------------------

/// Coverage of every class and trigger from the tests run so far, and the org's
/// overall coverage, which a production deployment needs at 75% or more.
#[tauri::command]
pub async fn coverage_list(state: State<'_, AppState>, target: String) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let s = get_sf(&state).await?;
    let started = Instant::now();
    let q =
        "SELECT ApexClassOrTriggerId, ApexClassOrTrigger.Name, NumLinesCovered, NumLinesUncovered \
             FROM ApexCodeCoverageAggregate";
    let (rows, org) = tokio::join!(
        query(&s, &t, q, true, Duration::from_secs(3 * 60)),
        query(
            &s,
            &t,
            "SELECT PercentCovered FROM ApexOrgWideCoverage",
            true,
            QUICK
        )
    );
    let items: Vec<Value> = rows?
        .iter()
        .map(|r| {
            let id = r
                .get("ApexClassOrTriggerId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            json!({
                "id": id,
                "name": related(r, "ApexClassOrTrigger", "Name"),
                "trigger": id.starts_with("01q"),
                "covered": num(r, "NumLinesCovered"),
                "uncovered": num(r, "NumLinesUncovered"),
            })
        })
        .collect();
    let org_wide = org
        .ok()
        .and_then(|r| r.into_iter().next())
        .map_or(Value::Null, |r| num(&r, "PercentCovered"));
    Ok(ran(
        shown_query(&t, q, true),
        started,
        json!({ "orgWide": org_wide, "items": items }),
    ))
}

/// A class's or trigger's source with the lines tests covered and missed.
#[tauri::command]
pub async fn coverage_detail(state: State<'_, AppState>, target: String, id: String) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let trigger = id.starts_with("01q");
    let id = check_id(&id, if trigger { "01q" } else { "01p" }, "class")?;
    let s = get_sf(&state).await?;
    let started = Instant::now();
    let q1 = format!(
        "SELECT Coverage FROM ApexCodeCoverageAggregate WHERE ApexClassOrTriggerId = '{id}'"
    );
    let q2 = format!(
        "SELECT Name, Body FROM {} WHERE Id = '{id}'",
        if trigger { "ApexTrigger" } else { "ApexClass" }
    );
    let (cov, src) = tokio::join!(
        query(&s, &t, &q1, true, QUICK),
        query(&s, &t, &q2, true, QUICK)
    );
    let src = src?.into_iter().next().ok_or_else(|| SfError::Command {
        message: "That class isn't in the org any more.".into(),
        name: None,
    })?;
    let cov = cov?
        .into_iter()
        .next()
        .and_then(|r| r.get("Coverage").cloned())
        .unwrap_or(Value::Null);
    let lines = |key: &str| cov.get(key).cloned().unwrap_or_else(|| json!([]));
    Ok(ran(
        shown_query(&t, &q1, true),
        started,
        json!({
            "name": text(&src, "Name"),
            "body": text(&src, "Body"),
            "covered": lines("coveredLines"),
            "uncovered": lines("uncoveredLines"),
        }),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn traces_users_classes_and_triggers() {
        assert_eq!(
            trace_entity("0055j00000AbCdEAAZ").unwrap(),
            ("0055j00000AbCdEAAZ".into(), "USER_DEBUG")
        );
        assert_eq!(trace_entity("01p5j00000AbCdE").unwrap().1, "CLASS_TRACING");
        assert_eq!(
            trace_entity("01q5j00000AbCdEAAZ").unwrap().1,
            "CLASS_TRACING"
        );
        assert!(trace_entity("00Q5j00000AbCdEAAZ").is_err());
        assert!(trace_entity("01p5j00000AbCdE' OR Id != '").is_err());
    }

    #[test]
    fn finds_the_special_users() {
        let rows = vec![
            json!({"Id": "005A", "Name": "Automated Process", "Username": "a@x", "UserType": "Standard"}),
            json!({"Id": "005B", "Name": "Automated Process", "Username": "autoproc@00d", "UserType": "AutomatedProcess", "Alias": "autoproc"}),
            json!({"Id": "005C", "Name": "Platform Integration User", "Username": "integ@00d", "UserType": "CloudIntegrationUser"}),
            json!({"Id": "005D", "Name": "Maya Chen", "Username": "maya@x", "UserType": "Standard"}),
        ];
        let out = special_users(&rows);
        assert_eq!(out.len(), 2);
        assert_eq!(out[0]["id"], "005B");
        assert_eq!(out[0]["kind"], "automatedProcess");
        assert_eq!(out[1]["id"], "005C");
        assert_eq!(out[1]["kind"], "platformIntegration");
        assert_eq!(user_kind(&rows[3]), "user");
    }

    #[test]
    fn searches_classes_and_triggers() {
        let q = code_query("trigger", "Acc'ount").unwrap();
        assert!(q.starts_with("SELECT Id, Name, NamespacePrefix, TableEnumOrId FROM ApexTrigger"));
        assert!(q.contains("LIKE '%Acc\\'ount%'"));
        assert!(code_query("class", "")
            .unwrap()
            .contains("ORDER BY LastModifiedDate DESC"));
        assert!(code_query("ApexPage", "x").is_err());
    }

    #[test]
    fn includes_the_orgs_own_namespace() {
        assert!(own_classes_query("").ends_with("WHERE NamespacePrefix = null ORDER BY Name"));
        assert!(own_classes_query("phidoc")
            .contains("WHERE NamespacePrefix = null OR NamespacePrefix = 'phidoc' ORDER BY Name"));
        // Anything that isn't a namespace is ignored.
        assert!(!own_classes_query("x' OR Name != '").contains("NamespacePrefix = '"));
        assert!(!own_classes_query("averyveryverylongname").contains("NamespacePrefix = '"));
    }

    #[test]
    fn checks_ids() {
        assert!(check_id("07L5j00000ABCDeEAG", "07L", "log").is_ok());
        assert!(check_id("07L5j00000ABCDe", "07L", "log").is_ok());
        assert!(check_id("0055j00000ABCDeEAG", "07L", "log").is_err());
        assert!(check_id("07L5j00000ABCD'EAG", "07L", "log").is_err());
        assert!(check_id("07L5j", "07L", "log").is_err());
    }

    #[test]
    fn escapes_search_text() {
        assert_eq!(like_text("O'Brien"), "O\\'Brien");
        assert_eq!(like_text("50%_off\\"), "50\\%\\_off\\\\");
        assert_eq!(like_text("a\nb"), "ab");
        assert_eq!(like_text(&"x".repeat(200)).len(), 80);
    }

    #[test]
    fn writes_times_as_salesforce_does() {
        assert_eq!(iso_utc(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso_utc(1_796_131_800), "2026-12-01T13:30:00.000Z");
        assert_eq!(iso_utc(951_782_400), "2000-02-29T00:00:00.000Z");
        assert_eq!(iso_utc(1_798_761_599), "2026-12-31T23:59:59.000Z");
    }

    #[test]
    fn counts_test_methods() {
        let class = "@isTest\nprivate class AccountTest {\n  @TestSetup static void data() {}\n  @isTest static void inserts() {}\n  @IsTest(SeeAllData=true)\n  static void reads() {}\n  static testMethod void legacy() {}\n  // @isTest static void commented() {}\n  static String s = '@isTest void x()';\n  static void helper() {}\n}";
        assert_eq!(test_methods(class), 3);
        assert_eq!(
            test_methods(
                "@isTest public class Factory { public static Account a() { return null; } }"
            ),
            0
        );
        assert_eq!(
            test_methods("public class Service { public void run() {} }"),
            0
        );
        assert_eq!(
            test_methods("@isTest(isParallel=true) class T { @isTest static void a() {} }"),
            1
        );
    }

    #[test]
    fn reads_log_text_from_either_shape() {
        assert_eq!(log_text(&json!([{"log": "hi"}])).as_deref(), Some("hi"));
        assert_eq!(log_text(&json!(["hi"])).as_deref(), Some("hi"));
        assert_eq!(log_text(&json!([])), None);
    }

    #[test]
    fn names_debug_levels() {
        assert_eq!(detail("standard").unwrap().name, "sfDesk_Standard");
        assert!(detail("debug").unwrap().levels.contains("ApexCode=DEBUG"));
        assert!(detail("all of it").is_err());
    }

    #[test]
    fn slims_test_results() {
        let r = json!({
            "summary": {"outcome": "Failed", "testsRan": 2},
            "tests": [{"ApexClass": {"Name": "AccountTest"}, "MethodName": "inserts", "Outcome": "Fail", "RunTime": 31, "Message": "boom", "StackTrace": "Class.AccountTest.inserts: line 4, column 1"}],
            "coverage": {"coverage": [{"name": "AccountService", "coveredPercent": 80}], "records": [{"big": true}]}
        });
        let s = slim_result(&r);
        assert_eq!(s["tests"][0]["class"], "AccountTest");
        assert_eq!(s["tests"][0]["runTime"], 31);
        assert_eq!(s["coverage"][0]["name"], "AccountService");
        assert!(s.get("records").is_none());
    }
}
