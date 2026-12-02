//! The commands behind the Org Info page: what the org is (edition, instance,
//! release, locale), its limits, its licenses and who uses them, the packages
//! installed in it and its Digital Wallet consumption. All of them only read.
//!
//! Fields differ between editions and API versions, so each part is asked for
//! on its own and a part that fails leaves the others standing. The SOQL is
//! fixed text and goes to sf in a temporary file (see `devtools::query`).

use crate::commands::{args, get_sf, AppState, TempFile, QUICK, R};
use crate::devtools::{num, query, ran, shown_query, text};
use crate::sf::{self, Sf, SfError};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::Instant;
use tauri::State;

// ---------------------------------------------------------------------------
// The org itself
// ---------------------------------------------------------------------------

/// What the org is. Every field here is in every edition.
const ORG: &str = "SELECT Id, Name, OrganizationType, InstanceName, IsSandbox, TrialExpirationDate, \
                   NamespacePrefix, LanguageLocaleKey, DefaultLocaleSidKey, TimeZoneSidKey, CreatedDate, \
                   City, State, Country, FiscalYearStartMonth FROM Organization";

/// The bare minimum, for an org that refuses the query above.
const ORG_MIN: &str = "SELECT Id, Name, OrganizationType, InstanceName, IsSandbox, TrialExpirationDate FROM Organization";

/// Asked for separately: not every org has it.
const ORG_CURRENCY: &str = "SELECT DefaultCurrencyIsoCode FROM Organization";

/// The org's details, its default currency and the Salesforce release it runs.
#[tauri::command]
pub async fn org_overview(state: State<'_, AppState>, target: String) -> R<sf::Ran> {
    let t = sf::check_target(&target)?;
    let s = get_sf(&state).await?;
    let started = Instant::now();
    let (org, currency, release) = tokio::join!(
        query_or(&s, &t, ORG, ORG_MIN),
        query(&s, &t, ORG_CURRENCY, false, QUICK),
        release(&s, &t)
    );
    let org = org?.into_iter().next().ok_or_else(|| SfError::Command {
        message: "Salesforce didn't return this org's details.".into(),
        name: None,
    })?;
    let mut details = org_details(&org);
    if let Some(c) = currency.ok().and_then(|r| r.into_iter().next()) {
        details["currency"] = text(&c, "DefaultCurrencyIsoCode");
    }
    Ok(ran(
        shown_query(&t, ORG, false),
        started,
        json!({ "org": details, "release": release }),
    ))
}

/// Runs `full`, or `fallback` when Salesforce refuses `full` (a field this org
/// doesn't have, say).
async fn query_or(s: &Sf, target: &str, full: &str, fallback: &str) -> R<Vec<Value>> {
    match query(s, target, full, false, QUICK).await {
        Err(SfError::Command { .. }) => query(s, target, fallback, false, QUICK).await,
        other => other,
    }
}

pub fn org_details(r: &Value) -> Value {
    json!({
        "id": text(r, "Id"),
        "name": text(r, "Name"),
        "edition": text(r, "OrganizationType"),
        "instance": text(r, "InstanceName"),
        "sandbox": r.get("IsSandbox").and_then(Value::as_bool).map_or(Value::Null, Value::Bool),
        "trialExpires": text(r, "TrialExpirationDate"),
        "namespace": text(r, "NamespacePrefix"),
        "language": text(r, "LanguageLocaleKey"),
        "locale": text(r, "DefaultLocaleSidKey"),
        "timeZone": text(r, "TimeZoneSidKey"),
        "created": text(r, "CreatedDate"),
        "city": text(r, "City"),
        "state": text(r, "State"),
        "country": text(r, "Country"),
        "fiscalYearStart": num(r, "FiscalYearStartMonth"),
        "currency": Value::Null,
    })
}

/// The REST API version used when the org's own can't be read: Winter '27's.
pub const API_FALLBACK: &str = "68.0";

/// The newest API version each org offers, as read this run, by target.
fn versions() -> &'static Mutex<HashMap<String, String>> {
    static V: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    V.get_or_init(Default::default)
}

/// An API version as Salesforce writes it: "68.0".
fn api_version_ok(v: &str) -> bool {
    v.split_once('.').is_some_and(|(major, minor)| {
        (2..=3).contains(&major.len())
            && minor.len() == 1
            && major
                .chars()
                .chain(minor.chars())
                .all(|c| c.is_ascii_digit())
    })
}

/// `services/data/v68.0`: where sfDesk's REST requests go, at the newest API
/// version the org offers. It's read once per org each run (Org Info reads it
/// too), and API_FALLBACK stands in when it can't be read.
pub(crate) async fn data_api(s: &Sf, target: &str) -> String {
    let known = versions().lock().ok().and_then(|m| m.get(target).cloned());
    let v = match known {
        Some(v) => v,
        None => {
            let read = release(s, target).await;
            let v = read
                .get("version")
                .and_then(Value::as_str)
                .filter(|v| api_version_ok(v))
                .unwrap_or(API_FALLBACK)
                .to_owned();
            if let Ok(mut m) = versions().lock() {
                m.insert(target.to_owned(), v.clone());
            }
            v
        }
    };
    format!("services/data/v{v}")
}

/// The newest API version the org offers, with its release name ("Winter '27"),
/// from the list at /services/data. When that can't be read (a Salesforce CLI
/// without `api request`), the API version sf connects with, without a name.
/// Null when neither can be read. What's found is remembered for `data_api`.
pub(crate) async fn release(s: &Sf, target: &str) -> Value {
    let found = read_release(s, target).await;
    if let Some(v) = found.get("version").and_then(Value::as_str) {
        if api_version_ok(v) {
            if let Ok(mut m) = versions().lock() {
                m.insert(target.to_owned(), v.to_owned());
            }
        }
    }
    found
}

async fn read_release(s: &Sf, target: &str) -> Value {
    let a = args(&[
        "api",
        "request",
        "rest",
        "services/data",
        "--target-org",
        target,
        "--json",
    ]);
    let found = match s.run_raw(&a, QUICK).await {
        Ok(raw) if raw.ok => raw
            .json
            .as_ref()
            .and_then(|v| v.get("result"))
            .map_or(Value::Null, newest_release),
        _ => Value::Null,
    };
    if !found.is_null() {
        return found;
    }
    let a = args(&["org", "display", "--target-org", target, "--json"]);
    match s.run(&a, QUICK).await {
        Ok(r) => r.result.get("apiVersion").and_then(Value::as_str).map_or(
            Value::Null,
            |v| json!({ "version": v, "label": Value::Null }),
        ),
        Err(_) => Value::Null,
    }
}

/// The newest entry of `/services/data`'s version list. sf returns the list
/// as the result's `body`, or (older versions) as the result itself.
pub fn newest_release(result: &Value) -> Value {
    let list = result
        .get("body")
        .unwrap_or(result)
        .as_array()
        .cloned()
        .unwrap_or_default();
    let version = |v: &Value| {
        v.get("version")
            .and_then(Value::as_str)
            .and_then(|s| s.parse::<f64>().ok())
    };
    list.iter()
        .filter(|v| version(v).is_some())
        .max_by(|a, b| {
            version(a)
                .partial_cmp(&version(b))
                .unwrap_or(std::cmp::Ordering::Equal)
        })
        .map_or(
            Value::Null,
            |v| json!({ "version": text(v, "version"), "label": text(v, "label") }),
        )
}

// ---------------------------------------------------------------------------
// Sandboxes
// ---------------------------------------------------------------------------

/// A production org's sandboxes, newest copy first. sf asks the same table when it
/// works out which production org a sandbox came from.
const SANDBOXES: &str = "SELECT SandboxName, SandboxOrganization, Status FROM SandboxProcess \
                         ORDER BY CreatedDate DESC LIMIT 2000";

/// The org IDs of a production org's sandboxes, so Connections can group them with
/// it. Only reads. Orgs without sandboxes, or users who may not see them, fail.
#[tauri::command]
pub async fn org_sandboxes(state: State<'_, AppState>, target: String) -> R<sf::Ran> {
    let t = sf::check_target(&target)?;
    let s = get_sf(&state).await?;
    let started = Instant::now();
    let rows = query(&s, &t, SANDBOXES, true, QUICK).await?;
    Ok(ran(
        shown_query(&t, SANDBOXES, true),
        started,
        json!({ "records": sandbox_rows(&rows) }),
    ))
}

/// `[{SandboxName, SandboxOrganization, Status}]` with nothing else from the records.
fn sandbox_rows(rows: &[Value]) -> Vec<Value> {
    rows.iter()
        .map(|r| {
            json!({
                "SandboxName": text(r, "SandboxName"),
                "SandboxOrganization": text(r, "SandboxOrganization"),
                "Status": text(r, "Status"),
            })
        })
        .collect()
}

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------

/// The org's limits and how much of each is left (`sf org list limits`).
#[tauri::command]
pub async fn org_limits(state: State<'_, AppState>, target: String) -> R<sf::Ran> {
    let t = sf::check_target(&target)?;
    let s = get_sf(&state).await?;
    let a = args(&["org", "list", "limits", "--target-org", &t, "--json"]);
    let r = s.run_data(&a, QUICK).await?;
    Ok(sf::Ran {
        result: Value::Array(limit_rows(&r.result)),
        ..r
    })
}

/// `[{name, max, remaining}]`, leaving out anything that isn't a limit.
pub fn limit_rows(result: &Value) -> Vec<Value> {
    result
        .as_array()
        .map(|list| {
            list.iter()
                .filter(|l| l.get("name").and_then(Value::as_str).is_some())
                .filter(|l| l.get("max").and_then(Value::as_f64).is_some())
                .map(|l| {
                    json!({
                        "name": text(l, "name"),
                        "max": num(l, "max"),
                        "remaining": num(l, "remaining"),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

// ---------------------------------------------------------------------------
// Licenses and users
// ---------------------------------------------------------------------------

const USER_LICENSES: &str =
    "SELECT Id, Name, Status, TotalLicenses, UsedLicenses FROM UserLicense ORDER BY Name";

const PS_LICENSES: &str =
    "SELECT Id, MasterLabel, DeveloperName, Status, TotalLicenses, UsedLicenses, \
                           ExpirationDate FROM PermissionSetLicense ORDER BY MasterLabel";

const PS_LICENSES_MIN: &str =
    "SELECT Id, MasterLabel, DeveloperName, Status, TotalLicenses, UsedLicenses \
                               FROM PermissionSetLicense ORDER BY MasterLabel";

const BY_PROFILE: &str =
    "SELECT Profile.Name, COUNT(Id) n FROM User WHERE IsActive = true GROUP BY Profile.Name";

/// Active people (not portal or automated users) who haven't signed in for 90
/// days, or ever: each holds a license someone else could use.
const DORMANT: &str =
    "SELECT COUNT(Id) n FROM User WHERE IsActive = true AND UserType = 'Standard' \
                       AND (LastLoginDate < LAST_N_DAYS:90 OR LastLoginDate = null)";

/// User and permission set licenses, active users per profile, and how many
/// active users haven't signed in for 90 days. A part the person can't read
/// comes back as null; only when none can be read is it an error.
#[tauri::command]
pub async fn org_licenses(state: State<'_, AppState>, target: String) -> R<sf::Ran> {
    let t = sf::check_target(&target)?;
    let s = get_sf(&state).await?;
    let started = Instant::now();
    let (users, sets, profiles, dormant) = tokio::join!(
        query(&s, &t, USER_LICENSES, false, QUICK),
        query_or(&s, &t, PS_LICENSES, PS_LICENSES_MIN),
        query(&s, &t, BY_PROFILE, false, QUICK),
        query(&s, &t, DORMANT, false, QUICK)
    );
    let users = match (users, &sets, &profiles) {
        (Err(e), Err(_), Err(_)) => return Err(e),
        (u, _, _) => u,
    };
    let list = |r: R<Vec<Value>>, f: fn(&Value) -> Value| {
        r.map_or(Value::Null, |rows| rows.iter().map(f).collect())
    };
    let result = json!({
        "user": list(users, user_license),
        "permissionSet": list(sets, set_license),
        "profiles": profiles.map_or(Value::Null, |rows| profile_counts(&rows)),
        "dormant": dormant
            .ok()
            .and_then(|r| r.into_iter().next())
            .map_or(Value::Null, |r| num(&r, "n")),
    });
    Ok(ran(shown_query(&t, USER_LICENSES, false), started, result))
}

pub fn user_license(r: &Value) -> Value {
    json!({
        "id": text(r, "Id"),
        "name": text(r, "Name"),
        "status": text(r, "Status"),
        "total": num(r, "TotalLicenses"),
        "used": num(r, "UsedLicenses"),
    })
}

pub fn set_license(r: &Value) -> Value {
    json!({
        "id": text(r, "Id"),
        "name": text(r, "MasterLabel"),
        "apiName": text(r, "DeveloperName"),
        "status": text(r, "Status"),
        "total": num(r, "TotalLicenses"),
        "used": num(r, "UsedLicenses"),
        "expires": text(r, "ExpirationDate"),
    })
}

/// `[{name, users}]`, most users first. Salesforce returns `Profile.Name` as
/// `Name` in aggregate results; `p` is read too, for the field aliased.
pub fn profile_counts(rows: &[Value]) -> Value {
    let mut out: Vec<(String, i64)> = rows
        .iter()
        .map(|r| {
            let name = r
                .get("p")
                .or_else(|| r.get("Name"))
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned();
            let n = r.get("n").and_then(Value::as_f64).unwrap_or(0.0) as i64;
            (name, n)
        })
        .filter(|(_, n)| *n > 0)
        .collect();
    out.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    out.into_iter()
        .map(|(name, n)| json!({ "name": name, "users": n }))
        .collect()
}

// ---------------------------------------------------------------------------
// Installed packages
// ---------------------------------------------------------------------------

/// Packages installed in the org (`sf package installed list`).
#[tauri::command]
pub async fn org_packages(state: State<'_, AppState>, target: String) -> R<sf::Ran> {
    let t = sf::check_target(&target)?;
    let s = get_sf(&state).await?;
    let a = args(&["package", "installed", "list", "--target-org", &t, "--json"]);
    let r = s.run_data(&a, QUICK).await?;
    let list: Vec<Value> = r
        .result
        .as_array()
        .map(|l| l.iter().map(package).collect())
        .unwrap_or_default();
    Ok(sf::Ran {
        result: Value::Array(list),
        ..r
    })
}

pub fn package(r: &Value) -> Value {
    json!({
        "id": text(r, "Id"),
        "packageId": text(r, "SubscriberPackageId"),
        "name": text(r, "SubscriberPackageName"),
        "namespace": text(r, "SubscriberPackageNamespace"),
        "versionId": text(r, "SubscriberPackageVersionId"),
        "versionName": text(r, "SubscriberPackageVersionName"),
        "version": text(r, "SubscriberPackageVersionNumber"),
    })
}

// ---------------------------------------------------------------------------
// Digital Wallet
// ---------------------------------------------------------------------------

/// The standard action behind Setup's Digital Wallet: it returns each
/// consumption card (Data 360 and Agentforce credits, for example) with the
/// units used, the entitlement and the alerts already triggered.
const WALLET_ACTION: &str = "actions/standard/computeConsumption";

/// The org's Digital Wallet consumption cards. An org without Digital Wallet
/// (it needs Enterprise or Unlimited Edition with Data 360, and the View
/// Consumption permission) is not an error: the result says it isn't available
/// and why, in Salesforce's words.
#[tauri::command]
pub async fn org_wallet(state: State<'_, AppState>, target: String) -> R<sf::Ran> {
    let t = sf::check_target(&target)?;
    let s = get_sf(&state).await?;
    let file = TempFile::write("wallet", "json", r#"{"inputs":[{}]}"#)?;
    let path = format!("{}/{WALLET_ACTION}", data_api(&s, &t).await);
    let flags = args(&["--method", "POST", "--target-org", &t, "--json"]);
    let mut a = args(&[
        "api",
        "request",
        "rest",
        &path,
        "--body",
        // `sf api request rest` reads a file only when the path starts with
        // `@`; anything else is sent as the body itself.
        &format!("@{}", file.arg()),
    ]);
    a.extend(flags.iter().cloned());
    let mut shown = args(&["api", "request", "rest", &path, "--body", "@inputs.json"]);
    shown.extend(flags);
    let raw = s.run_raw(&a, QUICK).await;
    drop(file);
    let raw = raw?;
    // No HTTP response at all (a sign-in that expired, no network): a real error.
    let Some(response) = raw
        .json
        .as_ref()
        .and_then(|v| v.get("result"))
        .filter(|r| r.get("statusCode").is_some())
    else {
        return Err(raw.error());
    };
    Ok(sf::Ran {
        command: sf::display_command("sf", &shown),
        ms: raw.ms,
        result: wallet_result(response),
    })
}

/// `{available, cards, message}` from the action's HTTP response.
pub fn wallet_result(response: &Value) -> Value {
    let status = response
        .get("statusCode")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let body = response.get("body").cloned().unwrap_or(Value::Null);
    let first = body
        .as_array()
        .and_then(|l| l.first())
        .cloned()
        .unwrap_or(Value::Null);
    let message = |v: &Value| -> String {
        let from = |e: &Value| e.get("message").and_then(Value::as_str).map(str::to_owned);
        v.as_array()
            .and_then(|l| l.iter().find_map(from))
            .or_else(|| from(v))
            .or_else(|| v.as_str().map(str::to_owned))
            .unwrap_or_default()
    };
    if status >= 400 {
        return json!({ "available": false, "cards": [], "message": message(&body), "status": status });
    }
    if first.get("isSuccess") == Some(&Value::Bool(false)) {
        let errors = first.get("errors").cloned().unwrap_or(Value::Null);
        return json!({ "available": false, "cards": [], "message": message(&errors), "status": status });
    }
    let cards = first
        .get("outputValues")
        .and_then(|o| o.get("cards"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    json!({ "available": true, "cards": cards, "message": "", "status": status })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_wallet_action() {
        let ok = json!({ "statusCode": 200, "body": [{
            "actionName": "computeConsumption", "isSuccess": true, "errors": null,
            "outputValues": { "cards": [{ "cardDefinitionDeveloperName": "DataCloudCredits", "unitsConsumed": 12.5, "totalEntitlement": 100 }] }
        }]});
        let r = wallet_result(&ok);
        assert_eq!(r["available"], true);
        assert_eq!(r["cards"][0]["unitsConsumed"], 12.5);

        let missing = json!({ "statusCode": 404, "body": [{ "errorCode": "NOT_FOUND", "message": "The requested resource does not exist" }] });
        let r = wallet_result(&missing);
        assert_eq!(r["available"], false);
        assert_eq!(r["message"], "The requested resource does not exist");

        let refused = json!({ "statusCode": 200, "body": [{ "isSuccess": false, "errors": [{ "statusCode": "INSUFFICIENT_ACCESS", "message": "You need View Consumption." }] }] });
        let r = wallet_result(&refused);
        assert_eq!(r["available"], false);
        assert_eq!(r["message"], "You need View Consumption.");
    }

    #[test]
    fn reads_org_details() {
        let r = json!({
            "attributes": {"type": "Organization"},
            "Id": "00D5j00000A1cmEEAR", "Name": "Acme Inc", "OrganizationType": "Enterprise Edition",
            "InstanceName": "NA224", "IsSandbox": false, "TrialExpirationDate": null,
            "NamespacePrefix": null, "LanguageLocaleKey": "en_US", "FiscalYearStartMonth": 2,
            "CreatedDate": "2014-03-03T10:00:00.000+0000"
        });
        let d = org_details(&r);
        assert_eq!(d["edition"], "Enterprise Edition");
        assert_eq!(d["sandbox"], false);
        assert_eq!(d["trialExpires"], Value::Null);
        assert_eq!(d["fiscalYearStart"], 2);
        // Fields the minimal query leaves out are null, not missing.
        assert_eq!(d["timeZone"], Value::Null);
        assert!(d.get("currency").is_some());
    }

    #[test]
    fn finds_the_newest_release() {
        let body = json!({"body": [
            {"label": "Spring '24", "url": "/services/data/v60.0", "version": "60.0"},
            {"label": "Winter '27", "url": "/services/data/v68.0", "version": "68.0"},
            {"label": "Summer '26", "url": "/services/data/v67.0", "version": "67.0"},
            {"label": "Winter '11", "url": "/services/data/v9.0", "version": "9.0"}
        ]});
        assert_eq!(newest_release(&body)["label"], "Winter '27");
        assert_eq!(newest_release(&body)["version"], "68.0");
        assert!(api_version_ok("68.0") && api_version_ok("100.0") && api_version_ok(API_FALLBACK));
        for bad in ["68", "v68.0", "68.0/x", "6.0", "68.10", "../68.0", ""] {
            assert!(!api_version_ok(bad), "{bad}");
        }
        let bare = json!([{"label": "Spring '26", "version": "66.0"}]);
        assert_eq!(newest_release(&bare)["version"], "66.0");
        assert_eq!(newest_release(&json!({"body": "Not found"})), Value::Null);
        assert_eq!(newest_release(&json!([])), Value::Null);
    }

    #[test]
    fn keeps_only_limits() {
        let r = json!([
            {"name": "DailyApiRequests", "max": 1_015_000, "remaining": 973_797},
            {"name": "DataStorageMB", "max": 1.2E4, "remaining": -40},
            {"name": "Broken"},
            "nonsense"
        ]);
        let rows = limit_rows(&r);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[1]["max"], 12_000);
        assert_eq!(rows[1]["remaining"], -40);
        assert!(limit_rows(&json!({"not": "a list"})).is_empty());
    }

    #[test]
    fn reads_licenses() {
        let u = user_license(
            &json!({"Id": "1005j000000AAAA", "Name": "Salesforce", "Status": "Active", "TotalLicenses": 150, "UsedLicenses": 142}),
        );
        assert_eq!(u["name"], "Salesforce");
        assert_eq!(u["used"], 142);
        let p = set_license(
            &json!({"MasterLabel": "Sales Cloud Einstein", "DeveloperName": "SalesCloudEinstein", "Status": "Active", "TotalLicenses": 20, "UsedLicenses": 3, "ExpirationDate": "2027-01-31"}),
        );
        assert_eq!(p["apiName"], "SalesCloudEinstein");
        assert_eq!(p["expires"], "2027-01-31");
        let q = set_license(
            &json!({"MasterLabel": "Identity Connect", "TotalLicenses": 5, "UsedLicenses": 0}),
        );
        assert_eq!(q["expires"], Value::Null);
    }

    #[test]
    fn counts_users_per_profile() {
        let rows = vec![
            json!({"p": "Sales User", "n": 40}),
            json!({"Name": "System Administrator", "n": 6}),
            json!({"p": "Customer Community User", "n": 1.2E2}),
            json!({"p": "Empty", "n": 0}),
            json!({"p": null, "n": 2}),
        ];
        let out = profile_counts(&rows);
        let names: Vec<&str> = out
            .as_array()
            .unwrap()
            .iter()
            .map(|r| r["name"].as_str().unwrap())
            .collect();
        assert_eq!(
            names,
            [
                "Customer Community User",
                "Sales User",
                "System Administrator",
                ""
            ]
        );
        assert_eq!(out[0]["users"], 120);
    }

    #[test]
    fn keeps_only_sandbox_fields() {
        let rows = vec![json!({
            "attributes": {"type": "SandboxProcess"},
            "SandboxName": "uat", "SandboxOrganization": "00D7a00000UatXY", "Status": "Completed", "Extra": 1
        })];
        let out = sandbox_rows(&rows);
        assert_eq!(
            out[0],
            json!({"SandboxName": "uat", "SandboxOrganization": "00D7a00000UatXY", "Status": "Completed"})
        );
    }

    #[test]
    fn reads_packages() {
        let p = package(&json!({
            "Id": "0A35j000000AAAA", "SubscriberPackageId": "0335j000000AAAA",
            "SubscriberPackageName": "Salesforce Connected Apps", "SubscriberPackageNamespace": "sf_com_apps",
            "SubscriberPackageVersionId": "04t5j000000AAAA", "SubscriberPackageVersionName": "Winter '16",
            "SubscriberPackageVersionNumber": "1.7.0.1"
        }));
        assert_eq!(p["name"], "Salesforce Connected Apps");
        assert_eq!(p["namespace"], "sf_com_apps");
        assert_eq!(p["version"], "1.7.0.1");
    }
}
