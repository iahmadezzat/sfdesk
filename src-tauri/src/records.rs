//! Deleting records picked in the Query page's results.
//!
//! The ids go to Salesforce's sObject Collections delete (`DELETE
//! composite/sobjects?ids=…&allOrNone=false`) through `sf api request rest`, up to
//! 200 per request. Each record succeeds or fails on its own, so one locked record
//! doesn't stop the others. Salesforce moves deleted records to the org's Recycle
//! Bin where the object supports it.
//!
//! Every id is checked first: letters and digits only, 15 or 18 long, all of one
//! object (one key prefix), and at most `MAX_DELETE` of them. Only the Data API is
//! used; the Query page doesn't offer delete for Tooling API results.

use crate::commands::{args, get_sf, AppState, R};
use crate::devtools::check_id;
use crate::sf::{self, Ran, SfError};
use serde_json::{json, Value};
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
const API: &str = "services/data/v60.0/composite/sobjects";

/// Set by `records_delete_stop`; the running delete stops before its next batch.
static STOP: AtomicBool = AtomicBool::new(false);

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
        let id = check_id(id, "", "record")?;
        // An empty key prefix is not a record of any object.
        if id.starts_with("000") {
            return Err(SfError::Invalid("That isn't a valid record id.".into()));
        }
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

/// The REST path that deletes one batch.
pub fn delete_path(ids: &[String]) -> String {
    format!("{API}?ids={}&allOrNone=false", ids.join(","))
}

/// The command shown for "Show sf commands": the first id stands for the rest.
fn shown_command(target: &str, ids: &[String]) -> String {
    let first = ids.first().map(String::as_str).unwrap_or_default();
    let more = if ids.len() > 1 { ",…" } else { "" };
    let path = format!("{API}?ids={first}{more}&allOrNone=false");
    let mut line = sf::display_command(
        "sf",
        &args(&[
            "api",
            "request",
            "rest",
            &path,
            "--method",
            "DELETE",
            "--target-org",
            target,
            "--json",
        ]),
    );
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
fn http_error(body: &Value, status: u64) -> (String, Option<String>) {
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
) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let ids = check_ids(&ids)?;
    let s = get_sf(&state).await?;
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
        let path = delete_path(chunk);
        let a = args(&[
            "api",
            "request",
            "rest",
            &path,
            "--method",
            "DELETE",
            "--target-org",
            &t,
            "--json",
        ]);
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
        command: shown_command(&t, &ids),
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
            delete_path(&ids(&["0015j00000ABCDe", "0015j00000ABCDf"])),
            "services/data/v60.0/composite/sobjects?ids=0015j00000ABCDe,0015j00000ABCDf&allOrNone=false"
        );
        let many: Vec<String> = (0..450).map(|i| format!("001{i:015}")).collect();
        let line = shown_command("me@acme.example", &many);
        assert!(line.contains("ids=001000000000000000,…&allOrNone=false"));
        assert!(line.contains("(3 requests of up to 200 records)"));
        assert!(!shown_command("me@acme.example", &many[..1]).contains("requests"));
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
}
