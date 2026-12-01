//! The commands behind the Org Info page: what the org is (edition, instance,
//! release, locale), its limits, its licenses and who uses them, and the
//! packages installed in it. All of them only read.
//!
//! Fields differ between editions and API versions, so each part is asked for
//! on its own and a part that fails leaves the others standing. The SOQL is
//! fixed text and goes to sf in a temporary file (see `devtools::query`).

use crate::commands::{args, get_sf, AppState, QUICK, R};
use crate::devtools::{num, query, ran, shown_query, text};
use crate::sf::{self, Sf, SfError};
use serde_json::{json, Value};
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

/// The newest API version the org offers, with its release name ("Winter '27"),
/// from the list at /services/data. When that can't be read (a Salesforce CLI
/// without `api request`), the API version sf connects with, without a name.
/// Null when neither can be read.
async fn release(s: &Sf, target: &str) -> Value {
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

#[cfg(test)]
mod tests {
    use super::*;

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
