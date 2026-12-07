//! Records picked in the Query and GraphQL results: deleting them, and the record
//! viewer (reading one record, saving changes to it, and finding which object an
//! id belongs to).
//!
//! Deleting: the ids go to Salesforce's sObject Collections delete (`DELETE
//! composite/sobjects?ids=…&allOrNone=false`) through `sf api request rest`, up to
//! 200 per request. Each record succeeds or fails on its own, so one locked record
//! doesn't stop the others. Salesforce moves deleted records to the org's Recycle
//! Bin where the object supports it.
//!
//! Every id is checked first: letters and digits only, 15 or 18 long, all of one
//! object (one key prefix), and at most `MAX_DELETE` of them. Only the Data API is
//! used; the Query page doesn't offer delete for Tooling API results.
//!
//! Saving: the changed fields go to `PATCH sobjects/{Object}/{Id}` as a JSON body
//! that is built here from checked field names and plain values, written to a
//! temporary file and passed as `--body @file`. On a production org the save runs
//! only once the person confirmed that org (see `guard`), as for anonymous Apex.

use crate::commands::{args, get_sf, org_class, AppState, TempFile, QUICK, R};
use crate::devtools::check_id;
use crate::orginfo::data_api;
use crate::sf::{self, Ran, SfError};
use serde_json::{json, Map, Value};
use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, State};

/// Most records one delete takes.
pub const MAX_DELETE: usize = 10_000;
/// Ids per request: the most an sObject Collections delete takes.
const BATCH: usize = 200;
/// Triggers and cascades can make a big batch slow, so each one gets a while.
const BATCH_TIMEOUT: Duration = Duration::from_secs(5 * 60);

/// Set by `records_delete_stop`; the running delete stops before its next batch.
static STOP: AtomicBool = AtomicBool::new(false);

/// One record id: letters and digits, 15 or 18 long, with a key prefix.
pub fn check_record_id(id: &str) -> R<String> {
    let id = check_id(id, "", "record")?;
    // An empty key prefix is not a record of any object.
    if id.starts_with("000") {
        return Err(SfError::Invalid("That isn't a valid record id.".into()));
    }
    Ok(id)
}

/// The ids to delete, checked: each a record id, repeats dropped (a 15-letter id
/// and its 18-letter form are the same record), all of one object, and not too many.
pub fn check_ids(ids: &[String]) -> R<Vec<String>> {
    if ids.is_empty() {
        return Err(SfError::Invalid("Pick the records to delete.".into()));
    }
    if ids.len() > MAX_DELETE {
        return Err(SfError::Invalid(
            "sfDesk deletes up to 10,000 records at a time. Pick fewer.".into(),
        ));
    }
    let mut seen = HashSet::new();
    let mut out = Vec::with_capacity(ids.len());
    for id in ids {
        let id = check_record_id(id)?;
        if seen.insert(id[..15].to_owned()) {
            out.push(id);
        }
    }
    let prefix = &out[0][..3];
    if out.iter().any(|id| &id[..3] != prefix) {
        return Err(SfError::Invalid(
            "These records aren't all of one object. Delete one object's records at a time.".into(),
        ));
    }
    Ok(out)
}

/// The REST path that deletes one batch. `api` is like services/data/v68.0.
pub fn delete_path(api: &str, ids: &[String]) -> String {
    format!(
        "{api}/composite/sobjects?ids={}&allOrNone=false",
        ids.join(",")
    )
}

/// `sf api request rest <path> --method DELETE`. sf refuses a DELETE without a
/// body ("No 'mode' found in 'body' entry"), so it gets an empty one: `body` is
/// `@` and an empty file.
pub(crate) fn delete_args(path: &str, body: &str, target: &str) -> Vec<String> {
    args(&[
        "api",
        "request",
        "rest",
        path,
        "--method",
        "DELETE",
        "--body",
        body,
        "--target-org",
        target,
        "--json",
    ])
}

/// An empty file for a DELETE's body (see `delete_args`), and how it's shown.
pub(crate) fn empty_body() -> R<TempFile> {
    TempFile::write("empty", "txt", "")
}
pub(crate) const EMPTY_SHOWN: &str = "@empty.txt";

/// The command shown for "Show sf commands": the first id stands for the rest.
fn shown_command(api: &str, target: &str, ids: &[String]) -> String {
    let first = ids.first().map(String::as_str).unwrap_or_default();
    let more = if ids.len() > 1 { ",…" } else { "" };
    let path = format!("{api}/composite/sobjects?ids={first}{more}&allOrNone=false");
    let mut line = sf::display_command("sf", &delete_args(&path, EMPTY_SHOWN, target));
    let requests = ids.len().div_ceil(BATCH);
    if requests > 1 {
        line.push_str(&format!(
            "   ({requests} requests of up to {BATCH} records)"
        ));
    }
    line
}

/// What one request did.
#[derive(Debug, PartialEq)]
pub enum Batch {
    /// Each id, with the reason when it wasn't deleted.
    Done(Vec<(String, Option<String>)>),
    /// The request as a whole failed, so none of its records were deleted.
    Error {
        message: String,
        name: Option<String>,
    },
}

/// Reads sf's JSON for one request. None when there is no HTTP response in it (sf
/// itself failed), so the caller reports sf's own error.
///
/// Salesforce answers in the order the ids were sent, and leaves out the id of a
/// record it couldn't delete, so results are matched to ids by position.
pub fn read_batch(chunk: &[String], json: Option<&Value>) -> Option<Batch> {
    let result = json?.get("result")?;
    let (status, body) = match result.get("statusCode") {
        Some(code) => (
            code.as_u64().unwrap_or(0),
            result.get("body").unwrap_or(&Value::Null),
        ),
        // Some sf versions return the response body itself.
        None if result.is_array() => (200, result),
        None => return None,
    };
    let items = body.as_array().filter(|list| {
        !list.is_empty()
            && list
                .iter()
                .all(|it| it.get("success").and_then(Value::as_bool).is_some())
    });
    let items = match items {
        Some(items) if (200..300).contains(&status) => items,
        _ => {
            let (message, name) = http_error(body, status);
            return Some(Batch::Error { message, name });
        }
    };
    let out = chunk
        .iter()
        .enumerate()
        .map(|(i, id)| {
            let outcome = match items.get(i) {
                Some(it) if it.get("success").and_then(Value::as_bool) == Some(true) => None,
                Some(it) => Some(item_error(it)),
                None => Some("Salesforce didn't say whether it deleted this record.".to_owned()),
            };
            (id.clone(), outcome)
        })
        .collect();
    Some(Batch::Done(out))
}

/// Why Salesforce didn't delete one record.
fn item_error(item: &Value) -> String {
    let first = item
        .get("errors")
        .and_then(Value::as_array)
        .and_then(|e| e.first());
    let text = |key: &str| {
        first
            .and_then(|e| e.get(key))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
    };
    text("message")
        .or_else(|| text("statusCode"))
        .unwrap_or("Salesforce didn't delete this record.")
        .to_owned()
}

/// The message and error code of a failed request, like an expired session.
pub(crate) fn http_error(body: &Value, status: u64) -> (String, Option<String>) {
    let first = body.as_array().and_then(|a| a.first()).unwrap_or(body);
    let message = first
        .get("message")
        .and_then(Value::as_str)
        .or_else(|| body.as_str())
        .map(|s| s.trim().chars().take(500).collect::<String>())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("Salesforce answered with HTTP status {status}."));
    let name = first
        .get("errorCode")
        .and_then(Value::as_str)
        .map(str::to_owned);
    (message, name)
}

/// What to report for a batch the delete didn't get to send, after an earlier failure.
fn not_sent(ids: &[String], message: &str) -> Vec<Value> {
    ids.iter()
        .map(|id| json!({ "id": id, "message": message }))
        .collect()
}

/// Deletes records by id, 200 per request. Reports progress as
/// `records-delete-progress` events ({done, total}) and returns
/// `{deleted: [id], failed: [{id, message}], stopped, skipped}`.
///
/// On production it first asks for a confirmation, like a record save: the org's
/// own type decides, not the category picked in sfDesk.
///
/// If the first request fails as a whole (say, an expired session), its error is
/// returned as it is, so the page can offer to sign in again. A later failure stops
/// the delete: the ids not done are reported as failed with that message, and the
/// ones before it keep their results.
#[tauri::command]
pub async fn records_delete(
    app: AppHandle,
    state: State<'_, AppState>,
    target: String,
    ids: Vec<String>,
    confirmed: Option<String>,
) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let ids = check_ids(&ids)?;
    let s = get_sf(&state).await?;
    let org = org_class(&state, &s, &t).await?;
    if !org.allows(&t, confirmed.as_deref()) {
        let confirm = org.key(&t);
        return Err(SfError::Production { org, confirm });
    }
    let api = data_api(&s, &t).await;
    let empty = empty_body()?;
    let body = format!("@{}", empty.arg());
    STOP.store(false, Ordering::SeqCst);
    let started = Instant::now();
    let total = ids.len();
    let mut deleted: Vec<String> = Vec::new();
    let mut failed: Vec<Value> = Vec::new();
    let mut stopped = false;
    for (n, chunk) in ids.chunks(BATCH).enumerate() {
        if STOP.load(Ordering::SeqCst) {
            stopped = true;
            break;
        }
        let path = delete_path(&api, chunk);
        let a = delete_args(&path, &body, &t);
        let batch = match s.run_raw(&a, BATCH_TIMEOUT).await {
            Ok(raw) => read_batch(chunk, raw.json.as_ref()).ok_or_else(|| raw.error()),
            Err(e) => Err(e),
        };
        let error = match batch {
            Ok(Batch::Done(items)) => {
                for (id, problem) in items {
                    match problem {
                        None => deleted.push(id),
                        Some(message) => failed.push(json!({ "id": id, "message": message })),
                    }
                }
                None
            }
            Ok(Batch::Error { message, name }) => Some(SfError::Command { message, name }),
            Err(e) => Some(e),
        };
        if let Some(e) = error {
            if n == 0 {
                return Err(e);
            }
            failed.extend(not_sent(&ids[n * BATCH..], &e.to_string()));
            break;
        }
        let _ = app.emit(
            "records-delete-progress",
            json!({ "done": deleted.len() + failed.len(), "total": total }),
        );
    }
    let skipped = total - deleted.len() - failed.len();
    Ok(Ran {
        command: shown_command(&api, &t, &ids),
        ms: started.elapsed().as_millis() as u64,
        result: json!({
            "deleted": deleted,
            "failed": failed,
            "stopped": stopped,
            "skipped": skipped,
        }),
    })
}

/// Stops a running delete before its next batch. Records already sent are deleted.
#[tauri::command]
pub fn records_delete_stop() -> R<()> {
    STOP.store(true, Ordering::SeqCst);
    Ok(())
}

// ---------------------------------------------------------------------------
// The record viewer
// ---------------------------------------------------------------------------

/// Most fields one save changes. An object has at most a few hundred.
const MAX_FIELDS: usize = 800;
/// Longest text value: a long text area holds up to 131,072 characters.
const MAX_TEXT: usize = 131_072;

/// A field's API name, such as Name, AccountId or ns__Amount__c.
pub fn check_field(name: &str) -> R<String> {
    sf::check_api_name(name)
        .map_err(|_| SfError::Invalid(format!("\"{name}\" isn't a field name.")))
}

/// One record with every field it has (`sf data get record`). The Tooling API
/// reads metadata records, such as an Apex class.
#[tauri::command]
pub async fn record_get(
    state: State<'_, AppState>,
    target: String,
    object: String,
    id: String,
    tooling: bool,
) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let object = sf::check_api_name(&object)?;
    let id = check_record_id(&id)?;
    let mut a = args(&[
        "data",
        "get",
        "record",
        "--sobject",
        &object,
        "--record-id",
        &id,
        "--target-org",
        &t,
    ]);
    if tooling {
        a.push("--use-tooling-api".into());
    }
    a.push("--json".into());
    let s = get_sf(&state).await?;
    s.run_data(&a, QUICK).await
}

/// The REST path that lists every object with its key prefix.
fn sobjects_path(api: &str, tooling: bool) -> String {
    if tooling {
        format!("{api}/tooling/sobjects")
    } else {
        format!("{api}/sobjects")
    }
}

/// `{prefix: object}` from the org's global describe, so an id whose object isn't
/// known can be opened. The first object listed for a prefix wins, as Salesforce
/// lists the main object before others that share it.
pub fn prefix_map(body: &Value) -> Value {
    let mut out = Map::new();
    let list = body
        .get("sobjects")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default();
    for o in list {
        let prefix = o.get("keyPrefix").and_then(Value::as_str).unwrap_or("");
        let Some(name) = o.get("name").and_then(Value::as_str) else {
            continue;
        };
        let ok = prefix.len() == 3
            && prefix != "000"
            && prefix.chars().all(|c| c.is_ascii_alphanumeric())
            && sf::check_api_name(name).is_ok();
        if ok && !out.contains_key(prefix) {
            out.insert(prefix.to_owned(), Value::String(name.to_owned()));
        }
    }
    Value::Object(out)
}

/// Which object each key prefix belongs to, from `GET sobjects` (the Tooling API's
/// list when `tooling`). The response headers and everything but the prefixes are
/// left out. The page keeps the answer for the session.
#[tauri::command]
pub async fn sobject_prefixes(state: State<'_, AppState>, target: String, tooling: bool) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let s = get_sf(&state).await?;
    let path = sobjects_path(&data_api(&s, &t).await, tooling);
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
    let raw = s.run_raw(&a, QUICK).await?;
    let Some(response) = http_response(raw.json.as_ref()) else {
        return Err(raw.error());
    };
    let status = response
        .get("statusCode")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let body = response.get("body").unwrap_or(&Value::Null);
    if !(200..300).contains(&status) {
        let (message, name) = http_error(body, status);
        return Err(SfError::Command { message, name });
    }
    Ok(Ran {
        command: sf::display_command("sf", &a),
        ms: raw.ms,
        result: prefix_map(body),
    })
}

/// The HTTP response in `sf api request rest --json` output, if there is one.
pub(crate) fn http_response(json: Option<&Value>) -> Option<&Value> {
    json?
        .get("result")
        .filter(|r| r.get("statusCode").is_some())
}

/// The JSON body of a save: the changed fields and their new values. Names must
/// be field names (not Id), values plain text, numbers, true or false, or null to
/// clear a field. `lookups` names the fields whose value is a record id, which is
/// checked like any other id.
pub fn update_body(values: &Map<String, Value>, lookups: &[String]) -> R<String> {
    if values.is_empty() {
        return Err(SfError::Invalid("Change a field first.".into()));
    }
    if values.len() > MAX_FIELDS {
        return Err(SfError::Invalid(
            "That's too many fields for one save.".into(),
        ));
    }
    let mut body = Map::new();
    for (name, value) in values {
        let name = check_field(name)?;
        if name.eq_ignore_ascii_case("id") {
            return Err(SfError::Invalid("A record's Id can't be changed.".into()));
        }
        let value = match value {
            Value::Null | Value::Bool(_) | Value::Number(_) => value.clone(),
            Value::String(s) if s.contains('\0') => {
                return Err(SfError::Invalid(format!(
                    "{name} has a character Salesforce doesn't take."
                )))
            }
            Value::String(s) if s.chars().count() > MAX_TEXT => {
                return Err(SfError::Invalid(format!("{name} is too long.")))
            }
            Value::String(_) => value.clone(),
            _ => return Err(SfError::Invalid(format!("{name} must be a single value."))),
        };
        body.insert(name, value);
    }
    for name in lookups {
        let value = values
            .get(name)
            .ok_or_else(|| SfError::Invalid(format!("{name} isn't being changed.")))?;
        match value {
            Value::Null => {}
            Value::String(id) => {
                check_record_id(id).map_err(|_| {
                    SfError::Invalid(format!(
                        "{name} needs a record id, 15 or 18 letters and digits."
                    ))
                })?;
            }
            _ => {
                return Err(SfError::Invalid(format!(
                    "{name} needs a record id, 15 or 18 letters and digits."
                )))
            }
        }
    }
    serde_json::to_string(&Value::Object(body)).map_err(|e| SfError::Invalid(e.to_string()))
}

/// What a save returned: `{saved: true}`, or `{saved: false, errors: [{message,
/// code, fields}]}` with Salesforce's reasons (a validation rule, a required
/// field), which the page shows next to each field. A request that failed as a
/// whole, such as an expired session, is an error.
pub fn save_result(response: &Value) -> R<Value> {
    let status = response
        .get("statusCode")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let body = response.get("body").unwrap_or(&Value::Null);
    if (200..300).contains(&status) {
        return Ok(json!({ "saved": true, "errors": [] }));
    }
    let items = body.as_array().filter(|list| {
        !list.is_empty()
            && list
                .iter()
                .all(|e| e.get("message").and_then(Value::as_str).is_some())
    });
    match items {
        Some(items) if status != 401 => {
            let errors: Vec<Value> = items
                .iter()
                .map(|e| {
                    let fields: Vec<Value> = e
                        .get("fields")
                        .and_then(Value::as_array)
                        .map(|f| f.iter().filter(|x| x.is_string()).cloned().collect())
                        .unwrap_or_default();
                    json!({
                        "message": e.get("message").and_then(Value::as_str).unwrap_or("").trim(),
                        "code": e.get("errorCode").and_then(Value::as_str),
                        "fields": fields,
                    })
                })
                .collect();
            Ok(json!({ "saved": false, "errors": errors }))
        }
        _ => {
            let (message, name) = http_error(body, status);
            Err(SfError::Command { message, name })
        }
    }
}

/// The command shown for a save, with the body file named as people would.
fn update_args(path: &str, body: &str, target: &str) -> Vec<String> {
    args(&[
        "api",
        "request",
        "rest",
        path,
        "--method",
        "PATCH",
        "--body",
        body,
        "--target-org",
        target,
        "--json",
    ])
}

/// Saves changed fields of one Data API record with `PATCH sobjects/{object}/{id}`.
///
/// On a production org, or one that can't be checked, it saves only when
/// `confirmed` names that org (see `guard`); otherwise it returns
/// `SfError::Production` for the page to ask. The page passes the username as
/// `target`, which always means the same org, unlike an alias.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn record_update(
    state: State<'_, AppState>,
    target: String,
    object: String,
    id: String,
    values: Map<String, Value>,
    lookups: Vec<String>,
    confirmed: Option<String>,
) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let object = sf::check_api_name(&object)?;
    let id = check_record_id(&id)?;
    let body = update_body(&values, &lookups)?;
    let s = get_sf(&state).await?;
    let org = org_class(&state, &s, &t).await?;
    if !org.allows(&t, confirmed.as_deref()) {
        let confirm = org.key(&t);
        return Err(SfError::Production { org, confirm });
    }
    let path = format!("{}/sobjects/{object}/{id}", data_api(&s, &t).await);
    let file = TempFile::write("record", "json", &body)?;
    // `sf api request rest` reads a file only when the value starts with `@`.
    let a = update_args(&path, &format!("@{}", file.arg()), &t);
    let shown = update_args(&path, "@record.json", &t);
    let raw = s.run_raw(&a, QUICK).await;
    drop(file);
    let raw = raw?;
    let Some(response) = http_response(raw.json.as_ref()) else {
        return Err(raw.error());
    };
    Ok(Ran {
        command: sf::display_command("sf", &shown),
        ms: raw.ms,
        result: save_result(response)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ids(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn checks_record_ids() {
        let ok = check_ids(&ids(&["0015j00000ABCDeEAG", "0015j00000ABCDf"])).unwrap();
        assert_eq!(ok, ids(&["0015j00000ABCDeEAG", "0015j00000ABCDf"]));
        assert!(check_ids(&[]).is_err());
        assert!(check_ids(&ids(&["0015j00000ABCD'EAG"])).is_err());
        assert!(check_ids(&ids(&["001 5j0000ABCDeEAG"])).is_err());
        assert!(check_ids(&ids(&["0015j"])).is_err());
        assert!(check_ids(&ids(&["0015j00000ABCDeEAGX"])).is_err());
        assert!(check_ids(&ids(&["000000000000000AAA"])).is_err());
        let many: Vec<String> = (0..=MAX_DELETE)
            .map(|i| format!("001{i:05}0000000000"))
            .collect();
        assert!(check_ids(&many).is_err());
        assert_eq!(check_ids(&many[..MAX_DELETE]).unwrap().len(), MAX_DELETE);
    }

    #[test]
    fn drops_repeated_ids() {
        let ok = check_ids(&ids(&[
            "0015j00000ABCDeEAG",
            "0015j00000ABCDe",
            "0015j00000ABCDeEAG",
            "0015j00000ABCDf",
        ]))
        .unwrap();
        assert_eq!(ok, ids(&["0015j00000ABCDeEAG", "0015j00000ABCDf"]));
        // Ids are case-sensitive: these are two records.
        assert_eq!(
            check_ids(&ids(&["0015j00000abcde", "0015j00000ABCDE"]))
                .unwrap()
                .len(),
            2
        );
    }

    #[test]
    fn deletes_one_object_at_a_time() {
        assert!(check_ids(&ids(&["0015j00000ABCDeEAG", "0035j00000ABCDeEAG"])).is_err());
    }

    #[test]
    fn builds_the_request() {
        assert_eq!(
            delete_path(
                "services/data/v68.0",
                &ids(&["0015j00000ABCDe", "0015j00000ABCDf"])
            ),
            "services/data/v68.0/composite/sobjects?ids=0015j00000ABCDe,0015j00000ABCDf&allOrNone=false"
        );
        let many: Vec<String> = (0..450).map(|i| format!("001{i:015}")).collect();
        let line = shown_command("services/data/v68.0", "me@acme.example", &many);
        assert!(line.contains("ids=001000000000000000,…&allOrNone=false"));
        assert!(line.contains("(3 requests of up to 200 records)"));
        assert!(
            !shown_command("services/data/v68.0", "me@acme.example", &many[..1])
                .contains("requests")
        );
        // sf refuses a DELETE with no body.
        let a = delete_args("services/data/v68.0/x", "@/tmp/e.txt", "me@acme.example");
        let at = a.iter().position(|x| x == "--body").unwrap();
        assert_eq!(a[at + 1], "@/tmp/e.txt");
        assert!(line.contains("--method DELETE --body @empty.txt --target-org"));
    }

    #[test]
    fn reads_each_record_by_position() {
        let chunk = ids(&["0015j00000AAAAA", "0015j00000BBBBB", "0015j00000CCCCC"]);
        let json = json!({"status": 0, "result": {"statusCode": 200, "body": [
            {"id": "0015j00000AAAAAEAG", "success": true, "errors": []},
            {"success": false, "errors": [{"statusCode": "DELETE_FAILED", "message": "Your attempt to delete Acme could not be completed because it is associated with the following cases.: 00001024", "fields": []}]},
            {"success": false, "errors": [{"statusCode": "ENTITY_IS_DELETED", "message": "", "fields": []}]}
        ]}});
        let Some(Batch::Done(items)) = read_batch(&chunk, Some(&json)) else {
            panic!("expected results");
        };
        assert_eq!(items[0], ("0015j00000AAAAA".to_owned(), None));
        assert_eq!(items[1].0, "0015j00000BBBBB");
        assert!(items[1]
            .1
            .as_deref()
            .unwrap()
            .starts_with("Your attempt to delete Acme"));
        assert_eq!(items[2].1.as_deref(), Some("ENTITY_IS_DELETED"));
    }

    #[test]
    fn reports_missing_answers() {
        let chunk = ids(&["0015j00000AAAAA", "0015j00000BBBBB"]);
        let json = json!({"result": {"statusCode": 200, "body": [{"success": true}]}});
        let Some(Batch::Done(items)) = read_batch(&chunk, Some(&json)) else {
            panic!("expected results");
        };
        assert_eq!(items[0].1, None);
        assert!(items[1].1.as_deref().unwrap().contains("didn't say"));
    }

    #[test]
    fn reads_a_failed_request() {
        let chunk = ids(&["0015j00000AAAAA"]);
        let expired = json!({"status": 1, "result": {"statusCode": 401, "body": [
            {"message": "Session expired or invalid", "errorCode": "INVALID_SESSION_ID"}
        ]}});
        assert_eq!(
            read_batch(&chunk, Some(&expired)),
            Some(Batch::Error {
                message: "Session expired or invalid".into(),
                name: Some("INVALID_SESSION_ID".into())
            })
        );
        let text = json!({"result": {"statusCode": 503, "body": "Service Unavailable"}});
        assert_eq!(
            read_batch(&chunk, Some(&text)),
            Some(Batch::Error {
                message: "Service Unavailable".into(),
                name: None
            })
        );
        let empty = json!({"result": {"statusCode": 500, "body": null}});
        assert!(matches!(
            read_batch(&chunk, Some(&empty)),
            Some(Batch::Error { message, .. }) if message.contains("HTTP status 500")
        ));
        // A 200 without per-record results is not taken as success.
        let odd = json!({"result": {"statusCode": 200, "body": {"ok": true}}});
        assert!(matches!(
            read_batch(&chunk, Some(&odd)),
            Some(Batch::Error { .. })
        ));
    }

    #[test]
    fn reads_a_bare_body() {
        let chunk = ids(&["0015j00000AAAAA"]);
        let json = json!({"status": 0, "result": [{"id": "0015j00000AAAAAEAG", "success": true}]});
        assert_eq!(
            read_batch(&chunk, Some(&json)),
            Some(Batch::Done(vec![("0015j00000AAAAA".into(), None)]))
        );
    }

    #[test]
    fn leaves_sf_errors_to_the_caller() {
        let chunk = ids(&["0015j00000AAAAA"]);
        let sf_error = json!({"status": 1, "name": "NoOrgFound", "message": "No authorization information found"});
        assert_eq!(read_batch(&chunk, Some(&sf_error)), None);
        assert_eq!(read_batch(&chunk, None), None);
    }

    #[test]
    fn lists_ids_not_sent() {
        let rest = not_sent(&ids(&["0015j00000AAAAA", "0015j00000BBBBB"]), "Timed out");
        assert_eq!(rest.len(), 2);
        assert_eq!(rest[1]["id"], "0015j00000BBBBB");
        assert_eq!(rest[1]["message"], "Timed out");
    }

    fn values(v: Value) -> Map<String, Value> {
        v.as_object().unwrap().clone()
    }

    #[test]
    fn checks_one_record_id() {
        assert_eq!(
            check_record_id("0015j00000ABCDeEAG").unwrap(),
            "0015j00000ABCDeEAG"
        );
        assert!(check_record_id("0015j00000ABCDe").is_ok());
        assert!(check_record_id("000000000000000AAA").is_err());
        assert!(check_record_id("--json").is_err());
        assert!(check_record_id("0015j00000ABCDeEAG/x").is_err());
        assert!(check_record_id("").is_err());
    }

    #[test]
    fn builds_a_save_body_from_plain_values() {
        let body = update_body(
            &values(json!({
                "Name": "Acme \"West\"",
                "AnnualRevenue": 1250000.5,
                "NumberOfEmployees": 42,
                "Active__c": true,
                "Description": null,
                "ParentId": "0015j00000ABCDeEAG",
                "OwnerId": null
            })),
            &ids(&["ParentId", "OwnerId"]),
        )
        .unwrap();
        let back: Value = serde_json::from_str(&body).unwrap();
        assert_eq!(back["Name"], "Acme \"West\"");
        assert_eq!(back["AnnualRevenue"], 1250000.5);
        assert_eq!(back["Active__c"], true);
        assert_eq!(back["Description"], Value::Null);
        assert_eq!(back["ParentId"], "0015j00000ABCDeEAG");
        // The order the fields came in is kept.
        assert!(body.starts_with("{\"Name\":"));
    }

    #[test]
    fn refuses_bad_save_bodies() {
        let none: Vec<String> = vec![];
        assert!(update_body(&Map::new(), &none).is_err());
        assert!(update_body(&values(json!({"Bad Name": "x"})), &none).is_err());
        assert!(update_body(&values(json!({"Name\"": "x"})), &none).is_err());
        assert!(update_body(&values(json!({"--json": "x"})), &none).is_err());
        assert!(update_body(&values(json!({"Id": "0015j00000ABCDeEAG"})), &none).is_err());
        assert!(update_body(&values(json!({"Owner": {"Id": "x"}})), &none).is_err());
        assert!(update_body(&values(json!({"Tags__c": ["a", "b"]})), &none).is_err());
        assert!(update_body(&values(json!({"Notes__c": "a\u{0}b"})), &none).is_err());
        let long = "x".repeat(MAX_TEXT + 1);
        assert!(update_body(&values(json!({ "Notes__c": long })), &none).is_err());
        let fine = "é".repeat(MAX_TEXT);
        assert!(update_body(&values(json!({ "Notes__c": fine })), &none).is_ok());
        let many: Map<String, Value> = (0..=MAX_FIELDS)
            .map(|i| (format!("F{i}__c"), Value::Bool(true)))
            .collect();
        assert!(update_body(&many, &none).is_err());
    }

    #[test]
    fn checks_lookup_values() {
        let lookups = ids(&["ParentId"]);
        assert!(update_body(&values(json!({"ParentId": "0015j00000ABCDeEAG"})), &lookups).is_ok());
        assert!(update_body(&values(json!({"ParentId": null})), &lookups).is_ok());
        assert!(update_body(&values(json!({"ParentId": "Acme Corp"})), &lookups).is_err());
        assert!(update_body(&values(json!({"ParentId": "000000000000000AAA"})), &lookups).is_err());
        assert!(update_body(&values(json!({"ParentId": 5})), &lookups).is_err());
        // A lookup that isn't among the changes can't be checked, so it's refused.
        assert!(update_body(&values(json!({"Name": "x"})), &lookups).is_err());
    }

    #[test]
    fn reads_a_save() {
        let ok = json!({"statusCode": 204, "headers": {"x": "y"}, "body": ""});
        assert_eq!(
            save_result(&ok).unwrap(),
            json!({"saved": true, "errors": []})
        );

        let invalid = json!({"statusCode": 400, "body": [
            {"message": "Amount can't be negative.", "errorCode": "FIELD_CUSTOM_VALIDATION_EXCEPTION", "fields": ["Amount"]},
            {"message": "Required fields are missing: [Name]", "errorCode": "REQUIRED_FIELD_MISSING", "fields": ["Name"]},
            {"message": " Close date is in the past ", "errorCode": "FIELD_CUSTOM_VALIDATION_EXCEPTION", "fields": []}
        ]});
        let r = save_result(&invalid).unwrap();
        assert_eq!(r["saved"], false);
        assert_eq!(r["errors"][0]["fields"], json!(["Amount"]));
        assert_eq!(r["errors"][1]["code"], "REQUIRED_FIELD_MISSING");
        assert_eq!(r["errors"][2]["message"], "Close date is in the past");

        let gone = json!({"statusCode": 404, "body": [{"message": "The requested resource does not exist", "errorCode": "NOT_FOUND"}]});
        assert_eq!(
            save_result(&gone).unwrap()["errors"][0]["fields"],
            json!([])
        );

        let expired = json!({"statusCode": 401, "body": [{"message": "Session expired or invalid", "errorCode": "INVALID_SESSION_ID"}]});
        assert!(matches!(
            save_result(&expired),
            Err(SfError::Command { message, name }) if message == "Session expired or invalid" && name.as_deref() == Some("INVALID_SESSION_ID")
        ));

        let down = json!({"statusCode": 503, "body": "Service Unavailable"});
        assert!(
            matches!(save_result(&down), Err(SfError::Command { message, .. }) if message == "Service Unavailable")
        );
    }

    #[test]
    fn maps_key_prefixes_to_objects() {
        let body = json!({"encoding": "UTF-8", "sobjects": [
            {"name": "Account", "keyPrefix": "001", "label": "Account"},
            {"name": "AccountShare", "keyPrefix": "00r"},
            {"name": "AccountFeed", "keyPrefix": null},
            {"name": "Invoice__c", "keyPrefix": "a0X"},
            {"name": "Other__c", "keyPrefix": "a0X"},
            {"name": "EntityDefinition", "keyPrefix": "000"},
            {"name": "Bad Name", "keyPrefix": "a0Y"},
            {"name": "Odd", "keyPrefix": "a/Z"}
        ]});
        assert_eq!(
            prefix_map(&body),
            json!({"001": "Account", "00r": "AccountShare", "a0X": "Invoice__c"})
        );
        assert_eq!(prefix_map(&json!({})), json!({}));
        let api = "services/data/v68.0";
        assert_eq!(sobjects_path(api, false), "services/data/v68.0/sobjects");
        assert_eq!(
            sobjects_path(api, true),
            "services/data/v68.0/tooling/sobjects"
        );
    }

    #[test]
    fn shows_the_save_command_without_the_temp_file() {
        let line = sf::display_command(
            "sf",
            &update_args(
                "services/data/v68.0/sobjects/Account/0015j00000ABCDeEAG",
                "@record.json",
                "me@acme.example",
            ),
        );
        assert_eq!(line, "sf api request rest services/data/v68.0/sobjects/Account/0015j00000ABCDeEAG --method PATCH --body @record.json --target-org me@acme.example --json");
        assert!(http_response(Some(&json!({"result": {"statusCode": 204}}))).is_some());
        assert!(http_response(Some(&json!({"status": 1, "message": "No org"}))).is_none());
    }
}
