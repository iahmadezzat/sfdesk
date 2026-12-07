//! The commands behind the Sandboxes page: a production org's sandboxes and
//! where each copy is, creating one (or cloning another), refreshing one,
//! activating or discarding a refreshed copy, signing in to one, and deleting one.
//!
//! Sandboxes belong to their production org, so every command here runs
//! against it. Creating and refreshing only start the copy (`--async`); the
//! page follows it by reading SandboxProcess, and signs in with
//! `sf org resume sandbox` once Salesforce is done. sf exits with status 68
//! while a copy is still going, which isn't a failure here.
//!
//! Text the person types (a description) goes to sf in a definition file, never
//! on the command line, which keeps `%` and `"` intact with sf.cmd on Windows.

use crate::commands::{args, get_sf, AppState, TempFile, QUICK, R};
use crate::devtools::{check_id, num, query, ran, shown_query, text};
use crate::sf::{self, Ran, Sf, SfError};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::time::{Duration, Instant};
use tauri::{AppHandle, State};

/// Starting a copy only queues it, but sf checks the org and the names first.
const START: Duration = Duration::from_secs(5 * 60);
/// Signing in asks Salesforce for the sandbox's sign-in, then the org's details.
const SIGN_IN: Duration = Duration::from_secs(3 * 60);
/// sf's exit status for a sandbox copy that has started but hasn't finished.
const STILL_COPYING: i64 = 68;

/// The license types `sf org create sandbox --license-type` takes.
pub const LICENSES: &[&str] = &["Developer", "Developer_Pro", "Partial", "Full"];
/// Days of field history a Full sandbox can copy: -1 is all of it.
pub const HISTORY_DAYS: &[i64] = &[-1, 0, 10, 20, 30, 60, 90, 120, 150, 180];
/// The placeholder shown for the definition file sfDesk writes.
const DEF_SHOWN: &str = "sandbox-def.json";

fn bad(m: impl Into<String>) -> SfError {
    SfError::Invalid(m.into())
}

/// A sandbox name: 1 to 10 letters and digits, starting with a letter.
pub fn check_sandbox_name(n: &str) -> R<String> {
    let n = n.trim();
    if n.is_empty() {
        return Err(bad("Give the sandbox a name."));
    }
    let ok = n.len() <= 10
        && n.starts_with(|c: char| c.is_ascii_alphabetic())
        && n.chars().all(|c| c.is_ascii_alphanumeric());
    if ok {
        Ok(n.to_owned())
    } else {
        Err(bad(
            "A sandbox name is up to 10 letters and numbers, starting with a letter.",
        ))
    }
}

/// A sandbox's description: one line of up to 255 characters.
pub fn check_description(d: &str) -> R<String> {
    let d = d.trim();
    if d.chars().count() > 1000 || d.chars().any(char::is_control) {
        return Err(bad(
            "Use a description of up to 1000 characters, on one line.",
        ));
    }
    Ok(d.to_owned())
}

/// An Apex class name. sf looks it up by name with SOQL, so only plain names pass.
pub fn check_class_name(n: &str) -> R<String> {
    let n = n.trim();
    let ok = !n.is_empty()
        && n.len() <= 40
        && n.starts_with(|c: char| c.is_ascii_alphabetic())
        && n.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
        && !n.ends_with('_')
        && !n.contains("__");
    if ok {
        Ok(n.to_owned())
    } else {
        Err(bad(format!("\"{n}\" isn't an Apex class name.")))
    }
}

// ---------------------------------------------------------------------------
// Reading the production org
// ---------------------------------------------------------------------------

/// Every sandbox of the production org, with its settings.
const INFO: &str =
    "SELECT Id, SandboxName, LicenseType, Description, AutoActivate, ApexClassId, SourceId, \
                    HistoryDays, CopyChatter, TemplateId, CreatedDate FROM SandboxInfo LIMIT 2000";
/// The bare minimum, for an org that refuses a field above.
const INFO_MIN: &str =
    "SELECT Id, SandboxName, LicenseType, Description FROM SandboxInfo LIMIT 2000";
/// Every copy Salesforce made or is making (creates and refreshes), newest first.
const COPIES: &str = "SELECT Id, SandboxInfoId, SandboxName, LicenseType, Status, CopyProgress, \
                      SandboxOrganization, StartDate, EndDate, ActivatedDate, CreatedDate, SourceId \
                      FROM SandboxProcess ORDER BY CreatedDate DESC LIMIT 2000";
const COPIES_MIN: &str = "SELECT Id, SandboxInfoId, SandboxName, Status, CopyProgress, SandboxOrganization, \
                          StartDate, EndDate, CreatedDate FROM SandboxProcess ORDER BY CreatedDate DESC LIMIT 2000";

/// Runs the Tooling API query `full`, or `fallback` when Salesforce refuses it.
async fn tooling_or(s: &Sf, target: &str, full: &str, fallback: &str) -> R<Vec<Value>> {
    match query(s, target, full, true, QUICK).await {
        Err(SfError::Command { message, .. }) if !not_production(&message) => {
            query(s, target, fallback, true, QUICK).await
        }
        other => other,
    }
}

/// Salesforce's answer when the org has no sandboxes to manage: a sandbox, a
/// Developer Edition org, or a user without the Manage Sandboxes permission.
fn not_production(message: &str) -> bool {
    let m = message.to_ascii_lowercase();
    m.contains("not supported") && (m.contains("sandboxinfo") || m.contains("sandboxprocess"))
}

fn flag(v: &Value, key: &str) -> Value {
    v.get(key)
        .and_then(Value::as_bool)
        .map_or(Value::Null, Value::Bool)
}

pub fn info_row(r: &Value) -> Value {
    json!({
        "id": text(r, "Id"),
        "name": text(r, "SandboxName"),
        "type": text(r, "LicenseType"),
        "description": text(r, "Description"),
        "autoActivate": flag(r, "AutoActivate"),
        "apexClassId": text(r, "ApexClassId"),
        "sourceId": text(r, "SourceId"),
        "historyDays": num(r, "HistoryDays"),
        "copyChatter": flag(r, "CopyChatter"),
        "templateId": text(r, "TemplateId"),
        "created": text(r, "CreatedDate"),
    })
}

pub fn copy_row(r: &Value) -> Value {
    json!({
        "id": text(r, "Id"),
        "sandboxId": text(r, "SandboxInfoId"),
        "name": text(r, "SandboxName"),
        "type": text(r, "LicenseType"),
        "status": text(r, "Status"),
        "progress": num(r, "CopyProgress"),
        "orgId": text(r, "SandboxOrganization"),
        "started": text(r, "StartDate"),
        "ended": text(r, "EndDate"),
        "activated": text(r, "ActivatedDate"),
        "created": text(r, "CreatedDate"),
        "sourceId": text(r, "SourceId"),
    })
}

/// The production org's sandboxes and their copies. Only reads.
#[tauri::command]
pub async fn sandbox_list(state: State<'_, AppState>, target: String) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let s = get_sf(&state).await?;
    let started = Instant::now();
    let (infos, copies) = tokio::join!(
        tooling_or(&s, &t, INFO, INFO_MIN),
        tooling_or(&s, &t, COPIES, COPIES_MIN)
    );
    let (infos, copies) = (infos?, copies?);
    Ok(ran(
        shown_query(&t, INFO, true),
        started,
        json!({
            "sandboxes": infos.iter().map(info_row).collect::<Vec<_>>(),
            "copies": copies.iter().map(copy_row).collect::<Vec<_>>(),
        }),
    ))
}

/// Sandbox templates (Setup → Sandboxes → Sandbox Templates) are PartitionLevelScheme
/// records, which SandboxInfo.TemplateId points to. Salesforce doesn't document
/// reading them, so `sandbox_templates` tries the Tooling API, then the data API.
const TEMPLATES: &str =
    "SELECT Id, Name, Description FROM PartitionLevelScheme ORDER BY Name LIMIT 500";
const TEMPLATES_MIN: &str = "SELECT Id, Name FROM PartitionLevelScheme ORDER BY Name LIMIT 500";

pub fn template_row(r: &Value) -> Value {
    json!({
        "id": text(r, "Id"),
        "name": text(r, "Name"),
        "description": text(r, "Description"),
    })
}

/// Reads templates with one API: with their descriptions, or without when
/// Salesforce refuses that field.
async fn templates_with(s: &Sf, target: &str, tooling: bool) -> R<(Vec<Value>, &'static str)> {
    match query(s, target, TEMPLATES, tooling, QUICK).await {
        Err(SfError::Command { message, .. })
            if message.to_ascii_lowercase().contains("description") =>
        {
            Ok((
                query(s, target, TEMPLATES_MIN, tooling, QUICK).await?,
                TEMPLATES_MIN,
            ))
        }
        other => Ok((other?, TEMPLATES)),
    }
}

/// The production org's sandbox templates, for Partial Copy and Full sandboxes.
/// Only reads. When Salesforce won't list them, the result says so
/// (`listed: false`) instead of failing, and the page asks for an ID.
#[tauri::command]
pub async fn sandbox_templates(state: State<'_, AppState>, target: String) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let s = get_sf(&state).await?;
    let started = Instant::now();
    let mut refused = String::new();
    for tooling in [true, false] {
        match templates_with(&s, &t, tooling).await {
            Ok((rows, soql)) => {
                return Ok(ran(
                    shown_query(&t, soql, tooling),
                    started,
                    json!({ "listed": true, "templates": rows.iter().map(template_row).collect::<Vec<_>>() }),
                ))
            }
            Err(SfError::Command { message, .. }) => refused = message,
            Err(e) => return Err(e),
        }
    }
    Ok(ran(
        shown_query(&t, TEMPLATES, true),
        started,
        json!({ "listed": false, "templates": [], "message": refused }),
    ))
}

// ---------------------------------------------------------------------------
// Starting a copy
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateInput {
    /// The production org.
    pub target: String,
    pub name: String,
    /// Developer, Developer_Pro, Partial or Full. Left out when cloning: the
    /// new sandbox takes the source's type.
    #[serde(default)]
    pub license_type: Option<String>,
    /// The sandbox to clone, by name.
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    /// An Apex class (implementing SandboxPostCopy) that runs after each copy.
    #[serde(default)]
    pub apex_class: Option<String>,
    /// A sandbox template, for Partial Copy and Full sandboxes.
    #[serde(default)]
    pub template_id: Option<String>,
    /// Days of field history to copy, for Full sandboxes.
    #[serde(default)]
    pub history_days: Option<i64>,
    /// Copy archived Chatter data, for Full sandboxes.
    #[serde(default)]
    pub copy_chatter: bool,
    /// The connection name the sandbox gets when sf signs in to it.
    #[serde(default)]
    pub alias: Option<String>,
}

fn some(v: &Option<String>) -> Option<&str> {
    v.as_deref().map(str::trim).filter(|v| !v.is_empty())
}

/// The definition file for the options sf only takes from a file, or None when
/// none of them is set.
pub fn create_definition(i: &CreateInput) -> R<Option<String>> {
    let license = some(&i.license_type);
    let cloning = some(&i.source).is_some();
    let full = license == Some("Full") || cloning;
    let mut def = Map::new();
    if let Some(d) = some(&i.description) {
        def.insert("Description".into(), json!(check_description(d)?));
    }
    if let Some(c) = some(&i.apex_class) {
        def.insert("ApexClassName".into(), json!(check_class_name(c)?));
    }
    if let Some(t) = some(&i.template_id) {
        if matches!(license, Some("Developer" | "Developer_Pro")) {
            return Err(bad(
                "Sandbox templates are for Partial Copy and Full sandboxes.",
            ));
        }
        def.insert(
            "TemplateId".into(),
            json!(check_id(t, "", "sandbox template")?),
        );
    } else if license == Some("Partial") {
        return Err(bad(
            "A Partial Copy sandbox needs a sandbox template, which picks the records it copies.",
        ));
    }
    if let Some(days) = i.history_days.filter(|d| *d != 0) {
        if !HISTORY_DAYS.contains(&days) {
            return Err(bad("Pick how many days of field history to copy."));
        }
        if !full {
            return Err(bad("Only Full sandboxes copy field history."));
        }
        def.insert("HistoryDays".into(), json!(days));
    }
    if i.copy_chatter {
        if !full {
            return Err(bad("Only Full sandboxes copy Chatter data."));
        }
        def.insert("CopyChatter".into(), json!(true));
    }
    if def.is_empty() {
        return Ok(None);
    }
    serde_json::to_string_pretty(&Value::Object(def))
        .map(Some)
        .map_err(|e| bad(e.to_string()))
}

/// The arguments to create (or clone) a sandbox. `def_file` is where the
/// definition file is, when there is one.
pub fn create_args(i: &CreateInput, def_file: Option<&str>) -> R<Vec<String>> {
    let t = sf::check_target(&i.target)?;
    let name = check_sandbox_name(&i.name)?;
    let mut a = args(&["org", "create", "sandbox", "--name", &name]);
    match (some(&i.source), some(&i.license_type)) {
        (Some(src), _) => {
            let src = check_sandbox_name(src)?;
            if src.eq_ignore_ascii_case(&name) {
                return Err(bad("A clone needs a name of its own."));
            }
            a.extend(["--source-sandbox-name".into(), src]);
        }
        (None, Some(l)) if LICENSES.contains(&l) => {
            a.extend(["--license-type".into(), l.to_owned()]);
        }
        _ => return Err(bad("Pick the type of sandbox.")),
    }
    if let Some(f) = def_file {
        a.extend(["--definition-file".into(), f.to_owned()]);
    }
    if let Some(al) = some(&i.alias) {
        a.extend(["--alias".into(), sf::check_alias(al)?]);
    }
    a.extend(args(&[
        "--target-org",
        &t,
        "--async",
        "--no-prompt",
        "--json",
    ]));
    Ok(a)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RefreshInput {
    /// The production org.
    pub target: String,
    pub name: String,
    /// Another sandbox to copy from, by name. None copies production (or, for
    /// a clone, the sandbox it was cloned from).
    #[serde(default)]
    pub source: Option<String>,
    /// Swap in the new copy as soon as it's ready. Otherwise it waits for
    /// `sandbox_activate`, and the current copy keeps working until then.
    pub auto_activate: bool,
}

pub fn refresh_args(i: &RefreshInput) -> R<Vec<String>> {
    let t = sf::check_target(&i.target)?;
    let name = check_sandbox_name(&i.name)?;
    let mut a = args(&["org", "refresh", "sandbox", "--name", &name]);
    if let Some(src) = some(&i.source) {
        let src = check_sandbox_name(src)?;
        if src.eq_ignore_ascii_case(&name) {
            return Err(bad("A sandbox can't be refreshed from itself."));
        }
        a.extend(["--source-sandbox-name".into(), src]);
    }
    if !i.auto_activate {
        a.push("--no-auto-activate".into());
    }
    a.extend(args(&[
        "--target-org",
        &t,
        "--async",
        "--no-prompt",
        "--json",
    ]));
    Ok(a)
}

/// Runs a create or refresh. sf's status is 68 when the copy has started and
/// is still going, which is what `--async` asks for.
async fn start(s: &Sf, a: &[String], shown: String) -> R<Ran> {
    let r = s.run_raw(a, START).await?;
    let status = r
        .json
        .as_ref()
        .and_then(|v| v.get("status"))
        .and_then(Value::as_i64);
    let result = r.json.as_ref().and_then(|v| v.get("result"));
    match (status, result) {
        (Some(0 | STILL_COPYING), Some(res)) if res.is_object() => Ok(Ran {
            command: shown,
            ms: r.ms,
            result: copy_row(res),
        }),
        _ => Err(r.error()),
    }
}

/// Starts creating a sandbox, or a clone of one. Returns the copy at once;
/// `sandbox_list` follows it.
#[tauri::command]
pub async fn sandbox_create(state: State<'_, AppState>, input: CreateInput) -> R<Ran> {
    let def = create_definition(&input)?;
    let file = match &def {
        Some(text) => Some(TempFile::write("sandbox", "json", text)?),
        None => None,
    };
    let a = create_args(&input, file.as_ref().map(TempFile::arg).as_deref())?;
    let shown = sf::display_command("sf", &create_args(&input, def.as_ref().map(|_| DEF_SHOWN))?);
    let s = get_sf(&state).await?;
    let out = start(&s, &a, shown).await;
    drop(file);
    out
}

/// Starts refreshing a sandbox: everything in it is replaced by a new copy.
#[tauri::command]
pub async fn sandbox_refresh(state: State<'_, AppState>, input: RefreshInput) -> R<Ran> {
    let a = refresh_args(&input)?;
    let s = get_sf(&state).await?;
    start(&s, &a, sf::display_command("sf", &a)).await
}

// ---------------------------------------------------------------------------
// After a copy
// ---------------------------------------------------------------------------

/// What signing in to a sandbox did: `done` with the sandbox's username, or not
/// yet (Salesforce is still finishing the copy) with sf's message.
pub fn sign_in_result(json: &Value) -> Option<Value> {
    let status = json.get("status").and_then(Value::as_i64)?;
    let mut res = json.get("result").cloned()?;
    if !res.is_object() || !(status == 0 || status == STILL_COPYING) {
        return None;
    }
    sf::scrub(&mut res);
    Some(json!({
        "done": status == 0,
        "username": text(&res, "SandboxUsername"),
        "status": text(&res, "Status"),
        "message": text(&res, "Message"),
    }))
}

/// Signs in to a sandbox whose copy is done, with the production org's sign-in:
/// Salesforce signs in the production user's copy in the sandbox, without a
/// browser, and sf adds it to its connections. A sandbox that was connected
/// before a refresh is signed in again.
#[tauri::command]
pub async fn sandbox_sign_in(state: State<'_, AppState>, target: String, name: String) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let name = check_sandbox_name(&name)?;
    let a = args(&[
        "org",
        "resume",
        "sandbox",
        "--name",
        &name,
        "--target-org",
        &t,
        "--json",
    ]);
    let s = get_sf(&state).await?;
    let r = s.run_raw(&a, SIGN_IN).await?;
    match r.json.as_ref().and_then(sign_in_result) {
        Some(result) => Ok(Ran {
            command: sf::display_command("sf", &a),
            ms: r.ms,
            result,
        }),
        None => Err(r.error()),
    }
}

pub fn activate_args(target: &str, copy: &str, activate: bool) -> R<Vec<String>> {
    let t = sf::check_target(target)?;
    let id = check_id(copy, "0GR", "sandbox copy")?;
    let action = if activate {
        "RefreshAction=ACTIVATE"
    } else {
        "RefreshAction=DISCARD"
    };
    Ok(args(&[
        "data",
        "update",
        "record",
        "--sobject",
        "SandboxProcess",
        "--record-id",
        &id,
        "--values",
        action,
        "--use-tooling-api",
        "--target-org",
        &t,
        "--json",
    ]))
}

/// A refresh made without activating waits for this: activate swaps the new
/// copy in (and deletes the current one); discard throws the new copy away.
#[tauri::command]
pub async fn sandbox_activate(
    state: State<'_, AppState>,
    target: String,
    copy: String,
    activate: bool,
) -> R<Ran> {
    let a = activate_args(&target, &copy, activate)?;
    let s = get_sf(&state).await?;
    s.run_data(&a, QUICK).await
}

pub fn delete_args(target: &str, id: &str) -> R<Vec<String>> {
    let t = sf::check_target(target)?;
    let id = check_id(id, "0GQ", "sandbox")?;
    Ok(args(&[
        "data",
        "delete",
        "record",
        "--sobject",
        "SandboxInfo",
        "--record-id",
        &id,
        "--use-tooling-api",
        "--target-org",
        &t,
        "--json",
    ]))
}

/// Deletes a sandbox and everything in it, which frees its license. It can't be
/// undone. Works for any sandbox of the production org, not only ones sf made
/// (`sf org delete sandbox` needs a sign-in sf saved when it created it).
#[tauri::command]
pub async fn sandbox_delete(state: State<'_, AppState>, target: String, id: String) -> R<Ran> {
    let a = delete_args(&target, &id)?;
    let s = get_sf(&state).await?;
    s.run_data(&a, QUICK).await
}

// ---------------------------------------------------------------------------
// Telling the person
// ---------------------------------------------------------------------------

/// A sandbox copy that ended while sfDesk was in the background.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Ended {
    pub name: String,
    /// "ready", "activate" (a refresh waiting to be activated) or "stopped".
    pub outcome: String,
}

/// The notification's title and text. sfDesk writes them itself from checked
/// sandbox names, so the window can't put other words in a system notification.
pub fn ended_text(items: &[Ended]) -> R<(String, String)> {
    if items.is_empty() || items.len() > 20 {
        return Err(bad("Nothing to tell."));
    }
    let mut lines = Vec::new();
    let mut ready = 0;
    let mut stopped = 0;
    for e in items {
        let n = check_sandbox_name(&e.name)?;
        lines.push(match e.outcome.as_str() {
            "ready" => {
                ready += 1;
                format!("{n} is ready to use.")
            }
            "activate" => {
                ready += 1;
                format!("The new copy of {n} is ready to activate.")
            }
            "stopped" => {
                stopped += 1;
                format!("Salesforce stopped copying {n}.")
            }
            _ => return Err(bad("Unknown sandbox outcome.")),
        });
    }
    let title = match (ready, stopped) {
        (1, 0) => "Sandbox ready".to_owned(),
        (_, 0) => format!("{ready} sandboxes ready"),
        (0, 1) => "Sandbox copy stopped".to_owned(),
        _ => "Sandbox copies ended".to_owned(),
    };
    Ok((title, lines.join("\n")))
}

/// Shows a system notification about sandbox copies that ended.
#[tauri::command]
pub fn sandbox_notify(app: AppHandle, items: Vec<Ended>) -> R<()> {
    use tauri_plugin_notification::NotificationExt;
    let (title, body) = ended_text(&items)?;
    app.notification()
        .builder()
        .title(title)
        .body(body)
        .show()
        .map_err(|e| bad(format!("Couldn't show a notification: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn create(name: &str) -> CreateInput {
        CreateInput {
            target: "admin@acme.com".into(),
            name: name.into(),
            license_type: Some("Developer".into()),
            source: None,
            description: None,
            apex_class: None,
            template_id: None,
            history_days: None,
            copy_chatter: false,
            alias: None,
        }
    }

    #[test]
    fn checks_sandbox_names() {
        assert_eq!(check_sandbox_name(" uat2 ").unwrap(), "uat2");
        assert_eq!(check_sandbox_name("Hotfix1").unwrap(), "Hotfix1");
        for n in [
            "",
            "1uat",
            "user-test",
            "uat test",
            "elevenchars",
            "--name",
            "ü",
        ] {
            assert!(check_sandbox_name(n).is_err(), "{n}");
        }
    }

    #[test]
    fn checks_class_names() {
        assert!(check_class_name("PrepareSandbox").is_ok());
        assert!(check_class_name("Prep_Sandbox2").is_ok());
        for n in [
            "",
            "2Prep",
            "Prep'; DELETE",
            "a__b",
            "Prep_",
            "Name With Space",
        ] {
            assert!(check_class_name(n).is_err(), "{n}");
        }
    }

    #[test]
    fn creates_a_developer_sandbox() {
        let mut i = create("uat2");
        i.alias = Some("acme-uat2".into());
        assert_eq!(create_definition(&i).unwrap(), None);
        assert_eq!(
            create_args(&i, None).unwrap().join(" "),
            "org create sandbox --name uat2 --license-type Developer --alias acme-uat2 \
             --target-org admin@acme.com --async --no-prompt --json"
        );
    }

    #[test]
    fn clones_a_sandbox() {
        let mut i = create("uat2");
        i.license_type = None;
        i.source = Some("UAT".into());
        let line = create_args(&i, None).unwrap().join(" ");
        assert!(line.contains("--source-sandbox-name UAT"));
        assert!(!line.contains("--license-type"));
        i.source = Some("uat2".into());
        assert!(create_args(&i, None).is_err());
    }

    #[test]
    fn refuses_unknown_types() {
        let mut i = create("uat2");
        i.license_type = Some("Huge".into());
        assert!(create_args(&i, None).is_err());
        i.license_type = None;
        assert!(create_args(&i, None).is_err());
    }

    #[test]
    fn puts_typed_text_in_the_definition_file() {
        let mut i = create("full2");
        i.license_type = Some("Full".into());
        i.description = Some("  Release \"rehearsal\" at 100% ".into());
        i.apex_class = Some("PrepareSandbox".into());
        i.history_days = Some(30);
        i.copy_chatter = true;
        let def: Value = serde_json::from_str(&create_definition(&i).unwrap().unwrap()).unwrap();
        assert_eq!(
            def,
            json!({
                "Description": "Release \"rehearsal\" at 100%",
                "ApexClassName": "PrepareSandbox",
                "HistoryDays": 30,
                "CopyChatter": true,
            })
        );
        let line = create_args(&i, Some(DEF_SHOWN)).unwrap().join(" ");
        assert!(line.contains("--license-type Full --definition-file sandbox-def.json"));
        assert!(!line.contains("rehearsal"));
    }

    #[test]
    fn keeps_full_sandbox_options_to_full_sandboxes() {
        let mut i = create("dev2");
        i.history_days = Some(30);
        assert!(create_definition(&i).is_err());
        let mut i = create("dev2");
        i.copy_chatter = true;
        assert!(create_definition(&i).is_err());
        let mut i = create("dev2");
        i.template_id = Some("1ts5j000000AbCdAAK".into());
        assert!(create_definition(&i).is_err());
        let mut i = create("full2");
        i.license_type = Some("Full".into());
        i.history_days = Some(45);
        assert!(create_definition(&i).is_err());
        i.history_days = Some(-1);
        assert!(create_definition(&i).is_ok());
        let mut i = create("dev2");
        i.description = Some("line one\nline two".into());
        assert!(create_definition(&i).is_err());
    }

    #[test]
    fn needs_a_template_for_partial_copies() {
        let mut i = create("part2");
        i.license_type = Some("Partial".into());
        assert!(create_definition(&i).is_err());
        i.template_id = Some("1ps5j000000AbCdAAK".into());
        let def: Value = serde_json::from_str(&create_definition(&i).unwrap().unwrap()).unwrap();
        assert_eq!(def, json!({ "TemplateId": "1ps5j000000AbCdAAK" }));
    }

    #[test]
    fn refreshes() {
        let i = RefreshInput {
            target: "admin@acme.com".into(),
            name: "UAT".into(),
            source: None,
            auto_activate: true,
        };
        assert_eq!(
            refresh_args(&i).unwrap().join(" "),
            "org refresh sandbox --name UAT --target-org admin@acme.com --async --no-prompt --json"
        );
        let i = RefreshInput {
            source: Some("QA".into()),
            auto_activate: false,
            ..i
        };
        assert_eq!(
            refresh_args(&i).unwrap().join(" "),
            "org refresh sandbox --name UAT --source-sandbox-name QA --no-auto-activate \
             --target-org admin@acme.com --async --no-prompt --json"
        );
        let i = RefreshInput {
            source: Some("uat".into()),
            ..i
        };
        assert!(refresh_args(&i).is_err());
    }

    #[test]
    fn activates_and_deletes_by_id() {
        let a = activate_args("admin@acme.com", "0GR5j000000AbCdGAK", true).unwrap();
        assert!(a.join(" ").contains("--sobject SandboxProcess --record-id 0GR5j000000AbCdGAK --values RefreshAction=ACTIVATE --use-tooling-api"));
        let a = activate_args("admin@acme.com", "0GR5j000000AbCdGAK", false).unwrap();
        assert!(a.contains(&"RefreshAction=DISCARD".to_string()));
        assert!(activate_args("admin@acme.com", "0GQ5j000000AbCdGAK", true).is_err());
        let a = delete_args("admin@acme.com", "0GQ5j000000AbCdGAK").unwrap();
        assert!(a
            .join(" ")
            .contains("--sobject SandboxInfo --record-id 0GQ5j000000AbCdGAK --use-tooling-api"));
        assert!(delete_args("admin@acme.com", "0GR5j000000AbCdGAK").is_err());
        assert!(delete_args("admin@acme.com", "0GQ5j0'00AbCdGAK").is_err());
    }

    #[test]
    fn reads_rows() {
        let info = json!({
            "attributes": {"type": "SandboxInfo"},
            "Id": "0GQ5j000000AbCdGAK", "SandboxName": "UAT", "LicenseType": "PARTIAL",
            "Description": "Testing", "AutoActivate": true, "HistoryDays": 0, "CopyChatter": false,
            "TemplateId": "1ps5j000000AbCdAAK", "CreatedDate": "2026-01-02T03:04:05.000+0000"
        });
        let row = info_row(&info);
        assert_eq!(row["name"], "UAT");
        assert_eq!(row["templateId"], "1ps5j000000AbCdAAK");
        assert_eq!(row["type"], "PARTIAL");
        assert_eq!(row["autoActivate"], true);
        assert_eq!(row["apexClassId"], Value::Null);
        assert!(row.get("attributes").is_none());
        let copy = json!({
            "Id": "0GR5j000000AbCdGAK", "SandboxInfoId": "0GQ5j000000AbCdGAK", "SandboxName": "UAT",
            "Status": "Processing", "CopyProgress": 45, "SandboxOrganization": null,
            "StartDate": "2026-12-07T09:00:00.000+0000", "EndDate": null
        });
        let row = copy_row(&copy);
        assert_eq!(row["progress"], 45);
        assert_eq!(row["status"], "Processing");
        assert_eq!(row["orgId"], Value::Null);
    }

    #[test]
    fn reads_templates() {
        let row = template_row(&json!({
            "attributes": {"type": "PartitionLevelScheme"},
            "Id": "1ps5j000000AbCdAAK", "Name": "Sales data", "Description": "Accounts and opportunities"
        }));
        assert_eq!(
            row,
            json!({ "id": "1ps5j000000AbCdAAK", "name": "Sales data", "description": "Accounts and opportunities" })
        );
        let bare = template_row(&json!({ "Id": "1ps5j000000AbCeAAK", "Name": "Cases" }));
        assert_eq!(bare["description"], Value::Null);
    }

    #[test]
    fn reads_what_sf_returns_for_a_new_copy() {
        // `sf org create sandbox --async --json` on a real org (IDs changed): status 68,
        // and the SandboxProcess with the description from the definition file.
        let out = json!({"status": 68, "result": {
            "attributes": {"type": "SandboxProcess", "url": "/services/data/v68.0/tooling/sobjects/SandboxProcess/0GR5j000000AbCdGAK"},
            "Id": "0GR5j000000AbCdGAK", "Status": "Pending", "SandboxName": "sfdtest",
            "SandboxInfoId": "0GQ5j000000AbCdGAK", "LicenseType": "DEVELOPER",
            "CreatedDate": "2026-12-07T15:48:51.000+0000", "CopyProgress": 0,
            "SandboxOrganization": null, "SourceId": null, "Description": "sfDesk test sandbox",
            "EndDate": null, "Features": null, "SandboxUsername": "admin@acme.com.sfdtest"
        }, "warnings": []});
        let row = copy_row(&out["result"]);
        assert_eq!(row["id"], "0GR5j000000AbCdGAK");
        assert_eq!(row["sandboxId"], "0GQ5j000000AbCdGAK");
        assert_eq!(row["status"], "Pending");
        assert_eq!(row["progress"], 0);
        assert_eq!(row["type"], "DEVELOPER");
        assert_eq!(row["started"], Value::Null);
    }

    #[test]
    fn reads_a_sign_in() {
        let done = json!({"status": 0, "result": {"Id": "0GR", "Status": "Completed", "SandboxUsername": "admin@acme.com.uat", "accessToken": "00D!x"}});
        let r = sign_in_result(&done).unwrap();
        assert_eq!(r["done"], true);
        assert_eq!(r["username"], "admin@acme.com.uat");
        let waiting = json!({"status": 68, "result": {"Status": "Processing", "Message": "The sandbox creation has not completed."}});
        let r = sign_in_result(&waiting).unwrap();
        assert_eq!(r["done"], false);
        assert_eq!(r["message"], "The sandbox creation has not completed.");
        assert!(sign_in_result(&json!({"status": 1, "message": "No sandbox"})).is_none());
    }

    #[test]
    fn tells_what_ended() {
        let one = |n: &str, o: &str| Ended {
            name: n.into(),
            outcome: o.into(),
        };
        let (title, body) = ended_text(&[one("UAT", "ready")]).unwrap();
        assert_eq!(title, "Sandbox ready");
        assert_eq!(body, "UAT is ready to use.");
        let (title, body) = ended_text(&[one("UAT", "ready"), one("QA", "activate")]).unwrap();
        assert_eq!(title, "2 sandboxes ready");
        assert!(body.contains("The new copy of QA is ready to activate."));
        let (title, _) = ended_text(&[one("QA", "stopped")]).unwrap();
        assert_eq!(title, "Sandbox copy stopped");
        assert!(ended_text(&[one("<b>hi</b>", "ready")]).is_err());
        assert!(ended_text(&[one("UAT", "exploded")]).is_err());
        assert!(ended_text(&[]).is_err());
    }

    #[test]
    fn spots_orgs_without_sandboxes() {
        assert!(not_production(
            "sObject type 'SandboxInfo' is not supported. If you are attempting to use a custom object, be sure to append the '__c'"
        ));
        assert!(!not_production(
            "No such column 'CopyChatter' on entity 'SandboxInfo'."
        ));
    }
}
