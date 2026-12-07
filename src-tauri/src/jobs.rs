//! The commands behind the Jobs page: scheduled jobs (CronTrigger: scheduled
//! Apex, but also scheduled reports, dashboards and flows) and Apex jobs
//! (AsyncApexJob: batch, queueable and future), and stopping them.
//!
//! The SOQL is fixed text. Stopping a job runs a short anonymous Apex script
//! that calls `System.abortJob` for each job, built only from checked job ids.
//! Like anonymous Apex, it asks before it runs on a production org (see
//! `guard`): a stopped nightly job there is everyone's problem.

use crate::commands::{args, get_sf, org_class, AppState, TempFile, QUICK, R};
use crate::devtools::{check_id, num, query, ran, shown_query, text};
use crate::sf::{self, Ran, SfError};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::time::Instant;
use tauri::State;

/// The Apex jobs people start themselves. Batch workers, test runs and
/// scheduled Apex (which shows with its schedule) are left out.
const KINDS: &str = "('BatchApex', 'Queueable', 'Future')";

const FIELDS: &str = "Id, ApexClassId, ApexClass.Name, ApexClass.NamespacePrefix, JobType, Status, \
                      ExtendedStatus, JobItemsProcessed, TotalJobItems, NumberOfErrors, MethodName, \
                      CreatedDate, CompletedDate, CreatedById, CreatedBy.Name";

/// Statuses of a job that hasn't finished: waiting in the flex queue
/// (Holding), queued, or running.
pub const ACTIVE: [&str; 4] = ["Holding", "Queued", "Preparing", "Processing"];

/// How many finished jobs the list shows. Salesforce keeps them for 7 days.
const RECENT: u32 = 500;

/// Every job still waiting or running. Read apart from the finished ones, so a
/// busy week of finished jobs can't push one out of the list.
fn active_query() -> String {
    let statuses = ACTIVE.map(|s| format!("'{s}'")).join(", ");
    format!(
        "SELECT {FIELDS} FROM AsyncApexJob WHERE JobType IN {KINDS} \
         AND Status IN ({statuses}) ORDER BY CreatedDate DESC LIMIT 2000"
    )
}

fn recent_query(limit: u32) -> String {
    format!(
        "SELECT {FIELDS} FROM AsyncApexJob WHERE JobType IN {KINDS} \
         AND Status IN ('Completed', 'Failed', 'Aborted') \
         ORDER BY CreatedDate DESC LIMIT {limit}"
    )
}

/// The jobs that failed, or finished with failed batches, read on their own: a
/// queueable that runs every few minutes can fill the newest 500 in days and
/// push older failures out of the week.
fn problems_query(limit: u32) -> String {
    format!(
        "SELECT {FIELDS} FROM AsyncApexJob WHERE JobType IN {KINDS} \
         AND (Status = 'Failed' OR (Status = 'Completed' AND NumberOfErrors > 0)) \
         ORDER BY CreatedDate DESC LIMIT {limit}"
    )
}

/// Waiting and running jobs, then the newest finished ones, then any failure
/// the newest finished ones don't reach.
fn merge_jobs(active: &[Value], recent: &[Value], problems: &[Value]) -> Vec<Value> {
    let id = |r: &Value| r.get("Id").and_then(Value::as_str).map(str::to_owned);
    let mut seen: HashSet<String> = active.iter().chain(recent).filter_map(id).collect();
    let older = problems
        .iter()
        .filter(|r| id(r).is_some_and(|i| seen.insert(i)));
    active
        .iter()
        .chain(recent)
        .chain(older)
        .map(job_row)
        .collect()
}

/// Every scheduled job in the org, soonest first. Deleted ones linger for a
/// while with the state DELETED.
const SCHEDULED: &str =
    "SELECT Id, CronJobDetail.Name, CronJobDetail.JobType, CronExpression, State, \
                         NextFireTime, PreviousFireTime, StartTime, EndTime, TimesTriggered, \
                         TimeZoneSidKey, CreatedById, CreatedBy.Name, CreatedDate FROM CronTrigger \
                         WHERE State != 'DELETED' ORDER BY NextFireTime ASC NULLS LAST LIMIT 2000";

/// Which Apex class each scheduled Apex job runs. CronTrigger doesn't say;
/// its AsyncApexJob does (CronTriggerId, API 53.0 and later).
const SCHEDULED_CLASSES: &str = "SELECT CronTriggerId, ApexClassId, ApexClass.Name, ApexClass.NamespacePrefix \
                                 FROM AsyncApexJob WHERE JobType = 'ScheduledApex' AND CronTriggerId != null \
                                 ORDER BY CreatedDate DESC LIMIT 2000";

/// A field of a related record, like `CreatedBy.Name`.
fn related(v: &Value, rel: &str, key: &str) -> Value {
    v.get(rel).map_or(Value::Null, |r| text(r, key))
}

/// A class name with its package's namespace, as Apex writes it: `ns.Name`.
fn class_name(r: &Value) -> Value {
    let Some(class) = r.get("ApexClass").filter(|c| c.is_object()) else {
        return Value::Null;
    };
    let name = class.get("Name").and_then(Value::as_str).unwrap_or("");
    match class.get("NamespacePrefix").and_then(Value::as_str) {
        _ if name.is_empty() => Value::Null,
        Some(ns) if !ns.is_empty() => json!(format!("{ns}.{name}")),
        _ => json!(name),
    }
}

pub fn job_row(r: &Value) -> Value {
    json!({
        "id": text(r, "Id"),
        "classId": text(r, "ApexClassId"),
        "class": class_name(r),
        "type": text(r, "JobType"),
        "status": text(r, "Status"),
        "detail": text(r, "ExtendedStatus"),
        "processed": num(r, "JobItemsProcessed"),
        "total": num(r, "TotalJobItems"),
        "errors": num(r, "NumberOfErrors"),
        "method": text(r, "MethodName"),
        "created": text(r, "CreatedDate"),
        "completed": text(r, "CompletedDate"),
        "userId": text(r, "CreatedById"),
        "user": related(r, "CreatedBy", "Name"),
    })
}

/// `classes` maps a CronTrigger id to the class it runs and that class's id.
pub fn scheduled_row(r: &Value, classes: &HashMap<String, (Value, Value)>) -> Value {
    let id = r.get("Id").and_then(Value::as_str).unwrap_or("");
    let (class, class_id) = classes
        .get(id)
        .cloned()
        .unwrap_or((Value::Null, Value::Null));
    json!({
        "id": text(r, "Id"),
        "name": related(r, "CronJobDetail", "Name"),
        "kind": related(r, "CronJobDetail", "JobType"),
        "cron": text(r, "CronExpression"),
        "state": text(r, "State"),
        "next": text(r, "NextFireTime"),
        "previous": text(r, "PreviousFireTime"),
        "start": text(r, "StartTime"),
        "end": text(r, "EndTime"),
        "runs": num(r, "TimesTriggered"),
        "timeZone": text(r, "TimeZoneSidKey"),
        "userId": text(r, "CreatedById"),
        "user": related(r, "CreatedBy", "Name"),
        "created": text(r, "CreatedDate"),
        "class": class,
        "classId": class_id,
    })
}

/// The class behind each scheduled Apex job, newest job first.
pub fn scheduled_classes(rows: &[Value]) -> HashMap<String, (Value, Value)> {
    let mut out = HashMap::new();
    for r in rows {
        if let Some(id) = r.get("CronTriggerId").and_then(Value::as_str) {
            out.entry(id.to_owned())
                .or_insert_with(|| (class_name(r), text(r, "ApexClassId")));
        }
    }
    out
}

/// The org's daily allowance of async Apex runs, from `sf org list limits`.
pub fn async_limit(result: &Value) -> Value {
    crate::orginfo::limit_rows(result)
        .into_iter()
        .find(|l| l.get("name").and_then(Value::as_str) == Some("DailyAsyncApexExecutions"))
        .map_or(
            Value::Null,
            |l| json!({ "max": l.get("max"), "remaining": l.get("remaining") }),
        )
}

fn error_json(e: &SfError) -> Value {
    let name = match e {
        SfError::Command { name, .. } => name.clone(),
        _ => None,
    };
    json!({ "message": e.to_string(), "name": name })
}

/// Apex jobs (waiting, running and finished this week), scheduled jobs, and
/// how much of the day's async Apex allowance is used. The Apex jobs and the
/// scheduled jobs are read on their own: when one can't be, it is null with its
/// error under `errors`. Only when neither can is the whole thing an error.
#[tauri::command]
pub async fn jobs_list(state: State<'_, AppState>, target: String) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let s = get_sf(&state).await?;
    let started = Instant::now();
    let active = active_query();
    let recent = recent_query(RECENT);
    let problems = problems_query(RECENT);
    let limits_args = args(&["org", "list", "limits", "--target-org", &t, "--json"]);
    let (active_rows, recent_rows, problem_rows, scheduled, classes, limits) = tokio::join!(
        query(&s, &t, &active, false, QUICK),
        query(&s, &t, &recent, false, QUICK),
        query(&s, &t, &problems, false, QUICK),
        query(&s, &t, SCHEDULED, false, QUICK),
        query(&s, &t, SCHEDULED_CLASSES, false, QUICK),
        s.run_data(&limits_args, QUICK),
    );

    let mut errors = Map::new();
    // The failures are extra too: without them the newest finished jobs still show.
    let failures_all = matches!(&problem_rows, Ok(p) if (p.len() as u32) < RECENT);
    let problem_rows = problem_rows.unwrap_or_default();
    let jobs = match (active_rows, recent_rows) {
        (Ok(a), Ok(r)) => {
            let full = r.len() as u32 >= RECENT;
            Ok((merge_jobs(&a, &r, &problem_rows), full))
        }
        (Err(e), _) | (_, Err(e)) => Err(e),
    };
    // The class names are extra: a scheduled job is still listed without one.
    let classes = classes
        .map(|rows| scheduled_classes(&rows))
        .unwrap_or_default();
    let scheduled = scheduled.map(|rows| {
        rows.iter()
            .map(|r| scheduled_row(r, &classes))
            .collect::<Vec<_>>()
    });

    let (jobs, recent_full) = match jobs {
        Ok((rows, full)) => (Value::Array(rows), full),
        Err(e) => {
            if scheduled.is_err() {
                // Nothing could be read, like an expired sign-in: its message is the answer.
                return Err(e);
            }
            errors.insert("jobs".into(), error_json(&e));
            (Value::Null, false)
        }
    };
    let scheduled = match scheduled {
        Ok(rows) => Value::Array(rows),
        Err(e) => {
            errors.insert("scheduled".into(), error_json(&e));
            Value::Null
        }
    };
    let daily = limits.map_or(Value::Null, |r| async_limit(&r.result));
    let result = json!({
        "jobs": jobs,
        "scheduled": scheduled,
        "recentLimit": RECENT,
        "recentFull": recent_full,
        "failuresAll": failures_all,
        "asyncDaily": daily,
        "errors": errors,
    });
    Ok(ran(shown_query(&t, &recent, false), started, result))
}

/// The most jobs one abort stops.
const ABORT_MAX: usize = 200;

/// An Apex job (AsyncApexJob, 707) or a scheduled job (CronTrigger, 08e).
pub fn check_job_id(id: &str) -> R<String> {
    if id.starts_with("08e") {
        check_id(id, "08e", "scheduled job")
    } else {
        check_id(id, "707", "Apex job")
    }
}

/// What the script writes to the debug log before the jobs it couldn't stop.
const MARK: &str = "sfDesk abort: ";

/// Stops each job, and writes the ones Salesforce refused, with why, to the
/// debug log as JSON, so one refusal doesn't stop the rest.
pub fn abort_script(ids: &[String]) -> String {
    let quoted = |keep: fn(&str) -> bool| {
        ids.iter()
            .filter(|id| keep(id))
            .map(|id| format!("'{id}'"))
            .collect::<Vec<_>>()
            .join(", ")
    };
    let list = quoted(|_| true);
    let apex = quoted(|id| id.starts_with("707"));
    // `System.abortJob` doesn't refuse a job that already finished: it marks it
    // Aborted, rewriting what happened. So finished Apex jobs are looked up
    // first and left alone. If that lookup fails, the jobs are stopped as asked.
    format!(
        "List<String> sfdeskIds = new List<String>{{ {list} }};\n\
         List<String> sfdeskApexIds = new List<String>{{ {apex} }};\n\
         Map<String, String> sfdeskFailed = new Map<String, String>();\n\
         Set<String> sfdeskDone = new Set<String>();\n\
         try {{\n    \
             for (AsyncApexJob j : [SELECT Id FROM AsyncApexJob WHERE Id IN :sfdeskApexIds AND Status IN ('Completed', 'Failed', 'Aborted')]) {{\n        \
                 sfdeskDone.add(String.valueOf(j.Id));\n        \
                 sfdeskDone.add(String.valueOf(j.Id).left(15));\n    \
             }}\n\
         }} catch (Exception e) {{\n\
         }}\n\
         for (String jobId : sfdeskIds) {{\n    \
             if (sfdeskDone.contains(jobId)) {{\n        \
                 sfdeskFailed.put(jobId, '{FINISHED}');\n        \
                 continue;\n    \
             }}\n    \
             try {{\n        System.abortJob(jobId);\n    }} catch (Exception e) {{\n        \
                 sfdeskFailed.put(jobId, e.getMessage());\n    }}\n\
         }}\n\
         System.debug(LoggingLevel.ERROR, '{MARK}' + JSON.serialize(sfdeskFailed));\n"
    )
}

/// What the page says about a job that finished before the abort reached it.
const FINISHED: &str = "It had already finished, so it was left as it was.";

/// The jobs the script couldn't stop, by id, from its debug log. None when the
/// log doesn't have the script's line (sf sent no log), so it isn't known.
pub fn abort_failures(logs: &str) -> Option<Map<String, Value>> {
    logs.lines()
        .filter(|l| l.contains("|USER_DEBUG|"))
        .find_map(|l| l.split_once(MARK))
        .and_then(|(_, rest)| serde_json::from_str::<Value>(rest.trim()).ok())
        .and_then(|v| v.as_object().cloned())
}

/// `{aborted: [id], failed: [{id, message}], checked}`. `checked` is false when
/// the log didn't say which jobs Salesforce refused; the page then reads the
/// jobs again to see.
pub fn abort_outcome(ids: &[String], result: &Value) -> Value {
    let logs = result.get("logs").and_then(Value::as_str).unwrap_or("");
    let failures = abort_failures(logs);
    let refused = |id: &str| failures.as_ref().and_then(|f| f.get(id));
    let aborted: Vec<&String> = ids.iter().filter(|id| refused(id).is_none()).collect();
    let failed: Vec<Value> = ids
        .iter()
        .filter_map(|id| {
            refused(id).map(|m| {
                json!({ "id": id, "message": m.as_str().unwrap_or("Salesforce didn't stop this job.") })
            })
        })
        .collect();
    json!({ "aborted": aborted, "failed": failed, "checked": failures.is_some() })
}

/// Stops Apex jobs and scheduled jobs with `System.abortJob`: a job waiting in
/// the queue or the flex queue never runs, a running batch job stops before its
/// next batch, and a scheduled job is removed from the schedule.
///
/// On a production org, or one that can't be checked, it runs only when
/// `confirmed` names that org (see `guard`); otherwise it returns
/// `SfError::Production` for the page to ask.
#[tauri::command]
pub async fn jobs_abort(
    state: State<'_, AppState>,
    target: String,
    ids: Vec<String>,
    confirmed: Option<String>,
) -> R<Ran> {
    let t = sf::check_target(&target)?;
    if ids.is_empty() || ids.len() > ABORT_MAX {
        return Err(SfError::Invalid(format!(
            "Pick between 1 and {ABORT_MAX} jobs to stop."
        )));
    }
    let mut ids = ids
        .iter()
        .map(|id| check_job_id(id))
        .collect::<R<Vec<_>>>()?;
    let mut seen = HashSet::new();
    ids.retain(|id| seen.insert(id.clone()));
    let s = get_sf(&state).await?;
    let org = org_class(&state, &s, &t).await?;
    if !org.allows(&t, confirmed.as_deref()) {
        let confirm = org.key(&t);
        return Err(SfError::Production { org, confirm });
    }
    let file = TempFile::write("abort-jobs", "apex", &abort_script(&ids))?;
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
        "abort-jobs.apex",
        "--target-org",
        &t,
        "--json",
    ]);
    let r = s.run_data(&a, QUICK).await;
    drop(file);
    let r = r?;
    if r.result.get("success").and_then(Value::as_bool) == Some(false) {
        let why = r
            .result
            .get("exceptionMessage")
            .or_else(|| r.result.get("compileProblem"))
            .and_then(Value::as_str)
            .unwrap_or("Salesforce didn't stop the jobs.");
        return Err(SfError::Command {
            message: why.to_owned(),
            name: None,
        });
    }
    Ok(Ran {
        command: sf::display_command("sf", &shown),
        result: abort_outcome(&ids, &r.result),
        ms: r.ms,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn job_rows_keep_what_the_page_shows() {
        let r = json!({
            "attributes": {"type": "AsyncApexJob"},
            "Id": "7075j00000AbCdEAAV",
            "ApexClassId": "01p5j00000XyZ12AAB",
            "ApexClass": {"attributes": {}, "Name": "NightlyCleanupBatch", "NamespacePrefix": null},
            "JobType": "BatchApex",
            "Status": "Failed",
            "ExtendedStatus": "First error: Too many SOQL queries: 101",
            "JobItemsProcessed": 12,
            "TotalJobItems": 40,
            "NumberOfErrors": 1,
            "MethodName": null,
            "CreatedDate": "2026-12-07T08:00:00.000+0000",
            "CompletedDate": null,
            "CreatedById": "0055j000001AbCdAAA",
            "CreatedBy": {"attributes": {}, "Name": "Maya Chen"}
        });
        let row = job_row(&r);
        assert_eq!(row["class"], "NightlyCleanupBatch");
        assert_eq!(row["type"], "BatchApex");
        assert_eq!(row["detail"], "First error: Too many SOQL queries: 101");
        assert_eq!(row["processed"], 12);
        assert_eq!(row["total"], 40);
        assert_eq!(row["errors"], 1);
        assert_eq!(row["user"], "Maya Chen");
        assert_eq!(row["completed"], Value::Null);
        assert_eq!(row["method"], Value::Null);
    }

    #[test]
    fn packaged_classes_carry_their_namespace() {
        let r = json!({"ApexClass": {"Name": "SyncJob", "NamespacePrefix": "acme"}});
        assert_eq!(class_name(&r), "acme.SyncJob");
        assert_eq!(class_name(&json!({"ApexClass": null})), Value::Null);
        assert_eq!(class_name(&json!({})), Value::Null);
    }

    #[test]
    fn scheduled_jobs_get_their_class_from_the_newest_apex_job() {
        let classes = scheduled_classes(&[
            json!({"CronTriggerId": "08e5j00000AAAAAAAA", "ApexClassId": "01p000000000002AAA", "ApexClass": {"Name": "NewerSchedule"}}),
            json!({"CronTriggerId": "08e5j00000AAAAAAAA", "ApexClassId": "01p000000000001AAA", "ApexClass": {"Name": "OlderSchedule"}}),
            json!({"CronTriggerId": null, "ApexClass": {"Name": "Nothing"}}),
        ]);
        assert_eq!(classes.len(), 1);
        let row = scheduled_row(
            &json!({
                "Id": "08e5j00000AAAAAAAA",
                "CronJobDetail": {"Name": "Nightly cleanup", "JobType": "7"},
                "CronExpression": "0 0 2 * * ?",
                "State": "WAITING",
                "NextFireTime": "2026-12-08T02:00:00.000+0000",
                "TimesTriggered": 31,
                "CreatedBy": {"Name": "Alex Morgan"}
            }),
            &classes,
        );
        assert_eq!(row["name"], "Nightly cleanup");
        assert_eq!(row["kind"], "7");
        assert_eq!(row["cron"], "0 0 2 * * ?");
        assert_eq!(row["runs"], 31);
        assert_eq!(row["class"], "NewerSchedule");
        assert_eq!(row["classId"], "01p000000000002AAA");
        assert_eq!(row["user"], "Alex Morgan");

        let report = scheduled_row(
            &json!({"Id": "08e5j00000BBBBBBBB", "CronJobDetail": {"Name": "Weekly pipeline", "JobType": "8"}}),
            &classes,
        );
        assert_eq!(report["class"], Value::Null);
    }

    #[test]
    fn the_daily_async_allowance_comes_from_the_limits() {
        let limits = json!([
            {"name": "DailyApiRequests", "max": 100000, "remaining": 99000},
            {"name": "DailyAsyncApexExecutions", "max": 250000, "remaining": 249120}
        ]);
        assert_eq!(
            async_limit(&limits),
            json!({"max": 250000, "remaining": 249120})
        );
        assert_eq!(async_limit(&json!([])), Value::Null);
    }

    #[test]
    fn only_job_ids_can_be_aborted() {
        assert!(check_job_id("7075j00000AbCdEAAV").is_ok());
        assert!(check_job_id("08e5j00000AAAAAAAA").is_ok());
        assert!(check_job_id("08e5j00000AAAAA").is_ok());
        assert!(check_job_id("0015j00000AbCdEAAV").is_err());
        assert!(check_job_id("707'); delete x;").is_err());
        assert!(check_job_id("").is_err());
    }

    #[test]
    fn the_script_stops_every_job_and_reports_refusals() {
        let ids = vec![
            "7075j00000AbCdEAAV".to_owned(),
            "08e5j00000AAAAAAAA".to_owned(),
        ];
        let code = abort_script(&ids);
        assert!(code.contains(
            "sfdeskIds = new List<String>{ '7075j00000AbCdEAAV', '08e5j00000AAAAAAAA' }"
        ));
        assert!(code.contains("System.abortJob(jobId);"));
        assert!(code.contains("catch (Exception e)"));
        assert!(code.contains("'sfDesk abort: ' + JSON.serialize(sfdeskFailed)"));
        // Finished Apex jobs are looked up first, so they aren't marked Aborted.
        assert!(code.contains("sfdeskApexIds = new List<String>{ '7075j00000AbCdEAAV' }"));
        assert!(code.contains("Status IN ('Completed', 'Failed', 'Aborted')"));
        assert!(code.contains(&format!("sfdeskFailed.put(jobId, '{FINISHED}');")));
        assert!(!FINISHED.contains('\''));
        let scheduled = abort_script(&["08e5j00000AAAAAAAA".to_owned()]);
        assert!(scheduled.contains("sfdeskApexIds = new List<String>{  }"));
    }

    /// Rows as ApexphiDev returned them on 2026-12-07.
    fn real_row(
        id: &str,
        class: Value,
        kind: &str,
        status: &str,
        detail: Value,
        errors: u32,
        completed: Value,
    ) -> Value {
        json!({
            "Id": id, "ApexClassId": "01pFV006OtHNYzgYIH", "ApexClass": class,
            "JobType": kind, "Status": status, "ExtendedStatus": detail,
            "JobItemsProcessed": 0, "TotalJobItems": 0, "NumberOfErrors": errors, "MethodName": null,
            "CreatedDate": "2026-12-07T15:45:12.000+0000", "CompletedDate": completed,
            "CreatedById": "005a3000000RXskAAG", "CreatedBy": {"Name": "Ahmad Ezzat"}
        })
    }

    #[test]
    fn real_rows_from_a_sandbox_read_cleanly() {
        // A failed queueable has no CompletedDate and no "First error:" prefix.
        let queueable = job_row(&real_row(
            "707FV00sgbeukEuYAI",
            json!({"Name": "SfdeskTestQueueable", "NamespacePrefix": null}),
            "Queueable",
            "Failed",
            json!("sfDesk test: queueable failed on purpose"),
            0,
            Value::Null,
        ));
        assert_eq!(queueable["completed"], Value::Null);
        assert_eq!(
            queueable["detail"],
            "sfDesk test: queueable failed on purpose"
        );
        // Once its class is deleted, a job keeps ApexClassId but ApexClass is null.
        let orphan = job_row(&real_row(
            "707FV00sgbeAadYYAS",
            Value::Null,
            "BatchApex",
            "Completed",
            json!("First error: sfDesk test: batch 2 failed on purpose"),
            1,
            json!("2026-12-07T15:45:24.000+0000"),
        ));
        assert_eq!(orphan["class"], Value::Null);
        assert_eq!(orphan["classId"], "01pFV006OtHNYzgYIH");
        assert_eq!(orphan["errors"], 1);
    }

    #[test]
    fn failures_older_than_the_newest_jobs_are_added_once() {
        let row =
            |id: &str, status: &str| json!({"Id": id, "Status": status, "JobType": "Queueable"});
        let active = [row("707A", "Processing")];
        let recent = [row("707B", "Completed"), row("707C", "Failed")];
        let problems = [row("707C", "Failed"), row("707D", "Failed")];
        let ids: Vec<Value> = merge_jobs(&active, &recent, &problems)
            .iter()
            .map(|r| r["id"].clone())
            .collect();
        assert_eq!(
            ids,
            vec![json!("707A"), json!("707B"), json!("707C"), json!("707D")]
        );
    }

    #[test]
    fn refusals_are_read_from_the_debug_log() {
        // The log echoes the script, which has the mark too; only the debug line counts.
        let logs = "68.0 APEX_CODE,DEBUG\n\
            Execute Anonymous: System.debug(LoggingLevel.ERROR, 'sfDesk abort: ' + JSON.serialize(sfdeskFailed));\n\
            10:00:00.5 (5123456)|USER_DEBUG|[7]|ERROR|sfDesk abort: {\"08e5j00000AAAAAAAA\":\"Invalid id: 08e5j00000AAAAAAAA\"}\n\
            10:00:00.6 (6123456)|CUMULATIVE_LIMIT_USAGE\n";
        let ids = vec![
            "7075j00000AbCdEAAV".to_owned(),
            "08e5j00000AAAAAAAA".to_owned(),
        ];
        let out = abort_outcome(&ids, &json!({"success": true, "logs": logs}));
        assert_eq!(out["aborted"], json!(["7075j00000AbCdEAAV"]));
        assert_eq!(
            out["failed"],
            json!([{"id": "08e5j00000AAAAAAAA", "message": "Invalid id: 08e5j00000AAAAAAAA"}])
        );
        assert_eq!(out["checked"], true);

        let none = abort_outcome(
            &ids,
            &json!({"success": true, "logs": "|USER_DEBUG|[7]|ERROR|sfDesk abort: {}"}),
        );
        assert_eq!(none["aborted"].as_array().map(Vec::len), Some(2));
        assert_eq!(none["checked"], true);

        // The line ApexphiDev wrote on 2026-12-07 for two finished jobs and a made-up one.
        let real = "17:59:14.39 (173875032)|USER_DEBUG|[23]|ERROR|sfDesk abort: \
            {\"707000000000000AAA\":\"Job does not exist or is already aborted.\",\
            \"707FV00sgbeAadYYAS\":\"It had already finished, so it was left as it was.\"}";
        let mixed = vec![
            "707FV00sgLYDsPsYQL".to_owned(),
            "707FV00sgbeAadYYAS".to_owned(),
            "707000000000000AAA".to_owned(),
        ];
        let out = abort_outcome(&mixed, &json!({"success": true, "logs": real}));
        assert_eq!(out["aborted"], json!(["707FV00sgLYDsPsYQL"]));
        assert_eq!(out["failed"][0]["message"], FINISHED);
        assert_eq!(out["failed"].as_array().map(Vec::len), Some(2));

        let unknown = abort_outcome(&ids, &json!({"success": true}));
        assert_eq!(unknown["aborted"].as_array().map(Vec::len), Some(2));
        assert_eq!(unknown["checked"], false);
    }

    #[test]
    fn the_queries_leave_out_workers_tests_and_deleted_schedules() {
        assert!(active_query().contains("JobType IN ('BatchApex', 'Queueable', 'Future')"));
        assert!(recent_query(500).ends_with("LIMIT 500"));
        assert!(problems_query(500)
            .contains("Status = 'Failed' OR (Status = 'Completed' AND NumberOfErrors > 0)"));
        assert!(SCHEDULED.contains("State != 'DELETED'"));
        for s in ACTIVE {
            assert!(active_query().contains(&format!("'{s}'")));
        }
    }
}
