//! The Health Check tab of Org Info: Salesforce's own Security Health Check (the
//! score and every setting it checks), plus checks sfDesk adds on top: who holds
//! the most powerful permissions and whether they still sign in, people who were
//! given a login and never used it, Apex code coverage, the API versions code is
//! saved at, Process Builder processes still running, and background Apex jobs
//! that failed this week.
//!
//! Every part is its own query, so a part this person can't read (or this
//! edition doesn't have) comes back with its error and leaves the others
//! standing. The SOQL is fixed text. All of it only reads.

use crate::commands::{get_sf, AppState, QUICK, R};
use crate::devtools::{num, query, ran, shown_query, text};
use crate::sf::{self, SfError};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::time::{Duration, Instant};
use tauri::State;

/// Salesforce's Health Check score (Tooling API).
const SCORE: &str = "SELECT Score, CustomBaselineId FROM SecurityHealthCheck";

/// Every setting Health Check looks at: the org's value, the baseline's, and
/// whether it meets it (Tooling API).
const RISKS: &str =
    "SELECT RiskType, Setting, SettingGroup, OrgValue, StandardValue, SettingRiskCategory \
                     FROM SecurityHealthCheckRisks";

/// Active users who can see or change everything, or manage users, and where
/// they got it: their profile or a permission set (group).
const POWERS: &str = "SELECT AssigneeId, Assignee.Name, Assignee.Username, Assignee.LastLoginDate, \
                      Assignee.UserType, Assignee.Profile.Name, PermissionSet.Label, PermissionSet.IsOwnedByProfile, \
                      PermissionSet.PermissionsModifyAllData, PermissionSet.PermissionsViewAllData, \
                      PermissionSet.PermissionsManageUsers FROM PermissionSetAssignment \
                      WHERE Assignee.IsActive = true AND (PermissionSet.PermissionsModifyAllData = true \
                      OR PermissionSet.PermissionsViewAllData = true OR PermissionSet.PermissionsManageUsers = true)";

/// Active people who were set up more than 30 days ago and have never signed in.
const NEVER: &str = "SELECT COUNT(Id) n FROM User WHERE IsActive = true AND UserType = 'Standard' \
                     AND LastLoginDate = null AND CreatedDate < LAST_N_DAYS:30";

const COVERAGE_ORG: &str = "SELECT PercentCovered FROM ApexOrgWideCoverage";
const COVERAGE: &str =
    "SELECT ApexClassOrTrigger.Name, NumLinesCovered, NumLinesUncovered FROM ApexCodeCoverageAggregate";

/// The org's own code (not installed packages') and the API version it's saved at.
const CODE: [(&str, &str); 5] = [
    ("class", "SELECT Name, ApiVersion FROM ApexClass WHERE NamespacePrefix = null"),
    ("trigger", "SELECT Name, ApiVersion FROM ApexTrigger WHERE NamespacePrefix = null"),
    ("page", "SELECT Name, ApiVersion FROM ApexPage WHERE NamespacePrefix = null"),
    ("aura", "SELECT DeveloperName, ApiVersion FROM AuraDefinitionBundle WHERE NamespacePrefix = null"),
    ("lwc", "SELECT DeveloperName, ApiVersion FROM LightningComponentBundle WHERE NamespacePrefix = null"),
];

/// Active Process Builder processes, which Salesforce no longer supports.
const PROCESSES: &str = "SELECT ApiName, Label, LastModifiedDate FROM FlowDefinitionView \
                         WHERE IsActive = true AND ProcessType = 'Workflow' ORDER BY Label";

/// Background Apex that failed in the last 7 days, by class.
const FAILED_JOBS: &str = "SELECT ApexClass.Name, JobType, COUNT(Id) n FROM AsyncApexJob \
                           WHERE Status = 'Failed' AND CreatedDate = LAST_N_DAYS:7 \
                           GROUP BY ApexClass.Name, JobType";

/// Reads the whole health check at once. A part that fails is null in the
/// result, with its error under `errors`; only when every part fails is the
/// whole thing an error.
#[tauri::command]
pub async fn org_health(state: State<'_, AppState>, target: String) -> R<sf::Ran> {
    let t = sf::check_target(&target)?;
    let s = get_sf(&state).await?;
    let started = Instant::now();
    let slow = Duration::from_secs(3 * 60);
    let (score, risks, powers, never, cov_org, cov, processes, jobs, latest) = tokio::join!(
        query(&s, &t, SCORE, true, QUICK),
        query(&s, &t, RISKS, true, QUICK),
        query(&s, &t, POWERS, false, QUICK),
        query(&s, &t, NEVER, false, QUICK),
        query(&s, &t, COVERAGE_ORG, true, QUICK),
        query(&s, &t, COVERAGE, true, slow),
        query(&s, &t, PROCESSES, false, QUICK),
        query(&s, &t, FAILED_JOBS, false, QUICK),
        crate::orginfo::release(&s, &t),
    );
    let (classes, triggers, pages, aura, lwc) = tokio::join!(
        query(&s, &t, CODE[0].1, true, slow),
        query(&s, &t, CODE[1].1, true, slow),
        query(&s, &t, CODE[2].1, true, QUICK),
        query(&s, &t, CODE[3].1, true, QUICK),
        query(&s, &t, CODE[4].1, true, QUICK),
    );

    let mut errors = Map::new();
    let mut part = |key: &str, r: R<Value>| match r {
        Ok(v) => v,
        Err(e) => {
            errors.insert(key.into(), error_json(&e));
            Value::Null
        }
    };

    let standard = part(
        "standard",
        match (score, risks) {
            (Ok(score), Ok(risks)) => Ok(standard_check(&score, &risks)),
            (Err(e), _) | (_, Err(e)) => Err(e),
        },
    );
    let admins = part("admins", powers.map(|rows| admins(&rows)));
    let never = part(
        "neverSignedIn",
        never.map(|rows| rows.first().map_or(json!(0), |r| num(r, "n"))),
    );
    // The org-wide figure alone is enough; the per-class list is extra.
    let coverage = part(
        "coverage",
        cov_org.map(|org| coverage_json(&org, cov.as_deref().ok())),
    );
    let code = part(
        "code",
        code_json(&[
            (CODE[0].0, classes),
            (CODE[1].0, triggers),
            (CODE[2].0, pages),
            (CODE[3].0, aura),
            (CODE[4].0, lwc),
        ]),
    );
    let processes = part(
        "processes",
        processes.map(|rows| rows.iter().map(process).collect()),
    );
    let jobs = part("failedJobs", jobs.map(|rows| failed_jobs(&rows)));

    let parts = [
        &standard, &admins, &never, &coverage, &code, &processes, &jobs,
    ];
    if parts.iter().all(|p| p.is_null()) {
        // Nothing could be read: an expired sign-in, say. Its message is the answer.
        if let Some(e) = errors.get("admins").or_else(|| errors.values().next()) {
            return Err(SfError::Command {
                message: e["message"].as_str().unwrap_or_default().to_owned(),
                name: e["name"].as_str().map(str::to_owned),
            });
        }
    }
    let result = json!({
        "latest": latest.get("version").cloned().unwrap_or(Value::Null),
        "standard": standard,
        "admins": admins,
        "neverSignedIn": never,
        "coverage": coverage,
        "code": code,
        "processes": processes,
        "failedJobs": jobs,
        "errors": errors,
    });
    Ok(ran(shown_query(&t, SCORE, true), started, result))
}

fn error_json(e: &SfError) -> Value {
    let name = match e {
        SfError::Command { name, .. } => name.clone(),
        _ => None,
    };
    json!({ "message": e.to_string(), "name": name })
}

/// The score (a number from 0 to 100, which Salesforce sends as text) and every
/// setting, with `status` (HIGH_RISK, MEDIUM_RISK or MEETS_STANDARD) and
/// `category` (HIGH_RISK, MEDIUM_RISK, LOW_RISK or INFORMATIONAL).
pub fn standard_check(score: &[Value], risks: &[Value]) -> Value {
    let first = score.first();
    let value = first
        .and_then(|r| r.get("Score"))
        .and_then(|v| match v {
            Value::String(s) => s.trim().trim_end_matches('%').parse::<f64>().ok(),
            other => other.as_f64(),
        })
        .map_or(Value::Null, |n| json!(n.round() as i64));
    let custom = first
        .and_then(|r| r.get("CustomBaselineId"))
        .and_then(Value::as_str)
        .is_some_and(|s| !s.is_empty());
    let settings: Vec<Value> = risks
        .iter()
        .map(|r| {
            json!({
                "setting": text(r, "Setting"),
                "group": text(r, "SettingGroup"),
                "orgValue": text(r, "OrgValue"),
                "standardValue": text(r, "StandardValue"),
                "status": text(r, "RiskType"),
                "category": text(r, "SettingRiskCategory"),
            })
        })
        .collect();
    json!({ "score": value, "customBaseline": custom, "settings": settings })
}

fn flag(v: &Value, key: &str) -> bool {
    v.get(key).and_then(Value::as_bool).unwrap_or(false)
}

/// One entry per user, with what they can do and where it comes from.
pub fn admins(rows: &[Value]) -> Value {
    struct User {
        name: Value,
        username: Value,
        last_login: Value,
        user_type: Value,
        profile: Value,
        modify_all: bool,
        view_all: bool,
        manage_users: bool,
        sets: Vec<String>,
    }
    let mut users: BTreeMap<String, User> = BTreeMap::new();
    for r in rows {
        let Some(id) = r.get("AssigneeId").and_then(Value::as_str) else {
            continue;
        };
        let who = r.get("Assignee").cloned().unwrap_or(Value::Null);
        let set = r.get("PermissionSet").cloned().unwrap_or(Value::Null);
        let u = users.entry(id.to_owned()).or_insert_with(|| User {
            name: text(&who, "Name"),
            username: text(&who, "Username"),
            last_login: text(&who, "LastLoginDate"),
            user_type: text(&who, "UserType"),
            profile: who.get("Profile").map_or(Value::Null, |p| text(p, "Name")),
            modify_all: false,
            view_all: false,
            manage_users: false,
            sets: Vec::new(),
        });
        u.modify_all |= flag(&set, "PermissionsModifyAllData");
        u.view_all |= flag(&set, "PermissionsViewAllData");
        u.manage_users |= flag(&set, "PermissionsManageUsers");
        if !flag(&set, "IsOwnedByProfile") {
            if let Some(label) = set.get("Label").and_then(Value::as_str) {
                if !u.sets.iter().any(|s| s == label) {
                    u.sets.push(label.to_owned());
                }
            }
        }
    }
    users
        .into_iter()
        .map(|(id, u)| {
            json!({
                "id": id,
                "name": u.name,
                "username": u.username,
                "lastLogin": u.last_login,
                "userType": u.user_type,
                "profile": u.profile,
                "modifyAll": u.modify_all,
                "viewAll": u.view_all,
                "manageUsers": u.manage_users,
                "permissionSets": u.sets,
            })
        })
        .collect()
}

/// The org-wide percentage, and each class or trigger's covered and uncovered
/// lines when those could be read too.
pub fn coverage_json(org: &[Value], classes: Option<&[Value]>) -> Value {
    let org_wide = org
        .first()
        .map_or(Value::Null, |r| num(r, "PercentCovered"));
    let classes = classes.map_or(Value::Null, |rows| {
        rows.iter()
            .map(|r| {
                json!({
                    "name": r.get("ApexClassOrTrigger").map_or(Value::Null, |c| text(c, "Name")),
                    "covered": num(r, "NumLinesCovered"),
                    "uncovered": num(r, "NumLinesUncovered"),
                })
            })
            .collect()
    });
    json!({ "orgWide": org_wide, "classes": classes })
}

/// `[kind, name, version]` for every piece of code that could be read. Fails
/// only when none of the kinds could.
pub fn code_json(parts: &[(&str, R<Vec<Value>>)]) -> R<Value> {
    let mut out = Vec::new();
    let mut first_error = None;
    let mut any = false;
    for (kind, r) in parts {
        match r {
            Ok(rows) => {
                any = true;
                for row in rows {
                    let name = row
                        .get("Name")
                        .or_else(|| row.get("DeveloperName"))
                        .cloned()
                        .unwrap_or(Value::Null);
                    let version = row.get("ApiVersion").and_then(Value::as_f64);
                    if let Some(v) = version {
                        out.push(json!([kind, name, v]));
                    }
                }
            }
            Err(e) => {
                first_error.get_or_insert_with(|| error_json(e));
            }
        }
    }
    if any {
        return Ok(Value::Array(out));
    }
    let e = first_error.unwrap_or_else(|| json!({ "message": "Nothing could be read." }));
    Err(SfError::Command {
        message: e["message"].as_str().unwrap_or_default().to_owned(),
        name: e["name"].as_str().map(str::to_owned),
    })
}

fn process(r: &Value) -> Value {
    json!({
        "name": text(r, "ApiName"),
        "label": text(r, "Label"),
        "modified": text(r, "LastModifiedDate"),
    })
}

/// `[{name, type, count}]`, most failures first. Aggregate results name the
/// grouped relationship field `Name`.
pub fn failed_jobs(rows: &[Value]) -> Value {
    let mut out: Vec<(String, String, i64)> = rows
        .iter()
        .map(|r| {
            let name = r
                .get("Name")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned();
            let kind = r
                .get("JobType")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned();
            let n = r.get("n").and_then(Value::as_f64).unwrap_or(0.0) as i64;
            (name, kind, n)
        })
        .filter(|(_, _, n)| *n > 0)
        .collect();
    out.sort_by(|a, b| b.2.cmp(&a.2).then_with(|| a.0.cmp(&b.0)));
    out.into_iter()
        .map(|(name, kind, n)| json!({ "name": name, "type": kind, "count": n }))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_standard_check() {
        let score = vec![json!({"Score": "84", "CustomBaselineId": null})];
        let risks = vec![json!({
            "RiskType": "HIGH_RISK", "Setting": "Minimum password length", "SettingGroup": "Password Policies",
            "OrgValue": "8 characters", "StandardValue": "12 characters", "SettingRiskCategory": "HIGH_RISK"
        })];
        let v = standard_check(&score, &risks);
        assert_eq!(v["score"], json!(84));
        assert_eq!(v["customBaseline"], json!(false));
        assert_eq!(v["settings"][0]["status"], json!("HIGH_RISK"));
        assert_eq!(v["settings"][0]["orgValue"], json!("8 characters"));
        // A number, a percentage, or nothing at all.
        assert_eq!(
            standard_check(&[json!({"Score": 71.6})], &[])["score"],
            json!(72)
        );
        assert_eq!(
            standard_check(
                &[json!({"Score": "90%", "CustomBaselineId": "0Hx000000000001"})],
                &[]
            )["customBaseline"],
            json!(true)
        );
        assert_eq!(standard_check(&[], &[])["score"], Value::Null);
    }

    #[test]
    fn groups_powers_by_user() {
        let rows = vec![
            json!({"AssigneeId": "005A", "Assignee": {"Name": "Ana Admin", "Username": "ana@x.com", "LastLoginDate": "2026-11-30T10:00:00.000+0000", "UserType": "Standard", "Profile": {"Name": "System Administrator"}},
                   "PermissionSet": {"Label": "X00ex", "IsOwnedByProfile": true, "PermissionsModifyAllData": true, "PermissionsViewAllData": true, "PermissionsManageUsers": true}}),
            json!({"AssigneeId": "005B", "Assignee": {"Name": "Ben", "Username": "ben@x.com", "LastLoginDate": null, "UserType": "Standard", "Profile": {"Name": "Standard User"}},
                   "PermissionSet": {"Label": "Data Steward", "IsOwnedByProfile": false, "PermissionsModifyAllData": false, "PermissionsViewAllData": true, "PermissionsManageUsers": false}}),
            json!({"AssigneeId": "005B", "Assignee": {"Name": "Ben"},
                   "PermissionSet": {"Label": "User Admin", "IsOwnedByProfile": false, "PermissionsModifyAllData": false, "PermissionsViewAllData": false, "PermissionsManageUsers": true}}),
        ];
        let v = admins(&rows);
        let list = v.as_array().unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0]["modifyAll"], json!(true));
        assert_eq!(list[0]["profile"], json!("System Administrator"));
        assert_eq!(list[0]["permissionSets"], json!([]));
        assert_eq!(list[1]["modifyAll"], json!(false));
        assert_eq!(list[1]["viewAll"], json!(true));
        assert_eq!(list[1]["manageUsers"], json!(true));
        assert_eq!(
            list[1]["permissionSets"],
            json!(["Data Steward", "User Admin"])
        );
        assert_eq!(list[1]["lastLogin"], Value::Null);
    }

    #[test]
    fn reads_coverage() {
        let v = coverage_json(
            &[json!({"PercentCovered": 78})],
            Some(&[
                json!({"ApexClassOrTrigger": {"Name": "Invoice"}, "NumLinesCovered": 3, "NumLinesUncovered": 9}),
            ]),
        );
        assert_eq!(v["orgWide"], json!(78));
        assert_eq!(
            v["classes"][0],
            json!({"name": "Invoice", "covered": 3, "uncovered": 9})
        );
        assert_eq!(
            coverage_json(&[], None),
            json!({"orgWide": null, "classes": null})
        );
    }

    #[test]
    fn lists_code_versions() {
        let ok = code_json(&[
            (
                "class",
                Ok(vec![
                    json!({"Name": "Invoice", "ApiVersion": 28.0}),
                    json!({"Name": "NoVersion"}),
                ]),
            ),
            (
                "lwc",
                Ok(vec![json!({"DeveloperName": "card", "ApiVersion": 62.0})]),
            ),
            (
                "aura",
                Err(SfError::Command {
                    message: "sObject type 'AuraDefinitionBundle' is not supported.".into(),
                    name: Some("INVALID_TYPE".into()),
                }),
            ),
        ])
        .unwrap();
        assert_eq!(
            ok,
            json!([["class", "Invoice", 28.0], ["lwc", "card", 62.0]])
        );
        let none = code_json(&[(
            "class",
            Err(SfError::Command {
                message: "No access".into(),
                name: Some("INSUFFICIENT_ACCESS".into()),
            }),
        )]);
        assert!(
            matches!(none, Err(SfError::Command { ref message, .. }) if message == "No access")
        );
    }

    #[test]
    fn counts_failed_jobs() {
        let rows = vec![
            json!({"Name": "Nightly", "JobType": "BatchApex", "n": 2}),
            json!({"Name": "Sync", "JobType": "Queueable", "n": 7}),
            json!({"Name": null, "JobType": "Future", "n": 0}),
        ];
        assert_eq!(
            failed_jobs(&rows),
            json!([{"name": "Sync", "type": "Queueable", "count": 7}, {"name": "Nightly", "type": "BatchApex", "count": 2}])
        );
    }
}
