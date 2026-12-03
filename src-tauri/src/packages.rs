//! The commands behind the Packages page: a Dev Hub's packages and their
//! versions, building a new version (in the background, then asking how it's
//! going), promoting a version to released, creating a package, and installing
//! a version in the active connection.
//!
//! Building and creating read the project's sfdx-project.json, so they run in
//! the project folder. Installing changes the org, so a production org needs the
//! same confirmation as anonymous Apex (see `guard`).

use crate::analyzer::check_workspace;
use crate::commands::{args, get_sf, join_err, org_class, AppState, QUICK, R};
use crate::devtools::check_id;
use crate::sf::{self, Ran, SfError};
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::Path;
use std::time::Duration;
use tauri::State;

/// Starting a build or an install only queues it, but sf still checks the
/// project and the org first.
const START: Duration = Duration::from_secs(5 * 60);

fn bad(m: impl Into<String>) -> SfError {
    SfError::Invalid(m.into())
}

/// Text that goes on sf's command line. On Windows sf is a batch file, where
/// `%` expands variables and `"` ends the quoting, so those are refused.
fn check_arg(v: &str, max: usize, what: &str) -> R<String> {
    let v = v.trim();
    if v.chars().count() > max || v.chars().any(char::is_control) {
        return Err(bad(format!("Use a shorter {what}, on one line.")));
    }
    if v.contains('"') || v.contains('%') {
        return Err(bad(format!("A {what} can't contain \" or %.")));
    }
    if v.starts_with('-') {
        return Err(bad(format!("A {what} can't start with a dash.")));
    }
    Ok(v.to_owned())
}

/// A version number: major.minor.patch.build, where build may be NEXT.
pub fn check_version_number(v: &str) -> R<String> {
    let v = v.trim();
    let parts: Vec<&str> = v.split('.').collect();
    let num = |p: &str| !p.is_empty() && p.len() <= 9 && p.chars().all(|c| c.is_ascii_digit());
    let ok = parts.len() == 4
        && parts[..3].iter().all(|p| num(p))
        && (num(parts[3]) || parts[3] == "NEXT");
    if ok {
        Ok(v.to_owned())
    } else {
        Err(bad("Write the version number like 1.2.0.NEXT or 1.2.0.4."))
    }
}

/// A folder inside the project, like force-app.
pub fn check_package_path(p: &str) -> R<String> {
    let p = p.trim().replace('\\', "/");
    let ok = !p.is_empty()
        && p.len() <= 300
        && !p.starts_with('/')
        && !p.starts_with('-')
        && !p.contains(':')
        && !p.split('/').any(|s| s == "..")
        && !p.chars().any(|c| c.is_control() || c == '"' || c == '%');
    if ok {
        Ok(p)
    } else {
        Err(bad("Use a folder inside the project, like force-app."))
    }
}

/// The project folder for a build: it must have an sfdx-project.json.
fn project(p: &str) -> R<std::path::PathBuf> {
    let root = check_workspace(p)?;
    if !root.join("sfdx-project.json").is_file() {
        return Err(bad(
            "That folder has no sfdx-project.json. Choose the project's root folder.",
        ));
    }
    Ok(root)
}

// ---------------------------------------------------------------------------
// Reading what sf returns
// ---------------------------------------------------------------------------

fn s(v: &Value, k: &str) -> Value {
    match v.get(k) {
        Some(Value::String(x)) if !x.is_empty() && x != "N/A" => json!(x),
        Some(Value::Number(n)) => json!(n.to_string()),
        _ => Value::Null,
    }
}

/// sf writes some yes/no fields as booleans and others as "Yes" or "No".
fn yes(v: &Value, k: &str) -> bool {
    match v.get(k) {
        Some(Value::Bool(b)) => *b,
        Some(Value::String(x)) => x.eq_ignore_ascii_case("yes") || x.eq_ignore_ascii_case("true"),
        _ => false,
    }
}

/// Code coverage as a number: sf gives 85, "85%" or {apexCodeCoveragePercentage: 85}.
fn coverage(v: &Value) -> Value {
    let c = v.get("CodeCoverage");
    let n = match c {
        Some(Value::Number(n)) => n.as_f64(),
        Some(Value::String(x)) => x.trim_end_matches('%').trim().parse::<f64>().ok(),
        Some(Value::Object(o)) => o.get("apexCodeCoveragePercentage").and_then(Value::as_f64),
        _ => None,
    };
    n.map(|x| json!(x)).unwrap_or(Value::Null)
}

pub fn package(r: &Value) -> Value {
    json!({
        "id": s(r, "Id"),
        "subscriberId": s(r, "SubscriberPackageId"),
        "name": s(r, "Name"),
        "description": s(r, "Description"),
        "namespace": s(r, "NamespacePrefix"),
        "type": s(r, "ContainerOptions"),
        "alias": s(r, "Alias"),
        "orgDependent": yes(r, "IsOrgDependent"),
        "errorUsername": s(r, "PackageErrorUsername"),
        "createdBy": s(r, "CreatedBy"),
    })
}

pub fn version(r: &Value) -> Value {
    json!({
        "id": s(r, "Id"),
        "versionId": s(r, "SubscriberPackageVersionId"),
        "packageId": s(r, "Package2Id"),
        "packageName": s(r, "Package2Name"),
        "name": s(r, "Name"),
        "description": s(r, "Description"),
        "version": s(r, "Version"),
        "alias": s(r, "Alias"),
        "released": yes(r, "IsReleased"),
        "passwordProtected": yes(r, "IsPasswordProtected"),
        "created": s(r, "CreatedDate"),
        "modified": s(r, "LastModifiedDate"),
        "installUrl": s(r, "InstallUrl"),
        "coverage": coverage(r),
        "coveragePassed": r.get("HasPassedCodeCoverageCheck").and_then(Value::as_bool),
        "validationSkipped": yes(r, "ValidationSkipped"),
        "branch": s(r, "Branch"),
        "tag": s(r, "Tag"),
        "ancestor": s(r, "AncestorVersion"),
        "buildSeconds": r.get("BuildDurationInSeconds").and_then(Value::as_f64),
        "createdBy": s(r, "CreatedBy"),
    })
}

/// A version build request (08c): where it is and, once done, what it made.
pub fn build(r: &Value) -> Value {
    let errors: Vec<Value> = match r.get("Error") {
        Some(Value::Array(a)) => a
            .iter()
            .filter_map(|e| e.as_str().map(|x| json!(x)))
            .take(50)
            .collect(),
        Some(Value::String(x)) if !x.is_empty() => vec![json!(x)],
        _ => vec![],
    };
    json!({
        "id": s(r, "Id"),
        "status": s(r, "Status"),
        "packageId": s(r, "Package2Id"),
        "packageName": s(r, "Package2Name"),
        "versionId": s(r, "SubscriberPackageVersionId"),
        "version": s(r, "VersionNumber"),
        "tag": s(r, "Tag"),
        "branch": s(r, "Branch"),
        "created": s(r, "CreatedDate"),
        "createdBy": s(r, "CreatedBy"),
        "errors": errors,
    })
}

/// An install request (0Hf).
pub fn install(r: &Value) -> Value {
    let errors: Vec<Value> = r
        .get("Errors")
        .and_then(|e| e.get("errors"))
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|e| e.get("message").and_then(Value::as_str).map(|x| json!(x)))
                .take(50)
                .collect()
        })
        .unwrap_or_default();
    json!({
        "id": s(r, "Id"),
        "status": s(r, "Status"),
        "versionId": s(r, "SubscriberPackageVersionKey"),
        "errors": errors,
    })
}

fn first(r: &Value) -> &Value {
    r.as_array().and_then(|a| a.first()).unwrap_or(r)
}

fn list(r: &Value, f: fn(&Value) -> Value) -> Value {
    Value::Array(
        r.as_array()
            .map(|l| l.iter().map(f).collect())
            .unwrap_or_default(),
    )
}

// ---------------------------------------------------------------------------
// Reading the Dev Hub
// ---------------------------------------------------------------------------

/// The Dev Hub's packages.
#[tauri::command]
pub async fn package_list(state: State<'_, AppState>, hub: String) -> R<Ran> {
    let h = sf::check_target(&hub)?;
    let cli = get_sf(&state).await?;
    let a = args(&[
        "package",
        "list",
        "--target-dev-hub",
        &h,
        "--verbose",
        "--json",
    ]);
    let r = cli.run_data(&a, QUICK).await?;
    Ok(Ran {
        result: list(&r.result, package),
        ..r
    })
}

/// One package's versions, with code coverage.
#[tauri::command]
pub async fn package_versions(state: State<'_, AppState>, hub: String, package: String) -> R<Ran> {
    let h = sf::check_target(&hub)?;
    let p = check_id(&package, "0Ho", "package")?;
    let cli = get_sf(&state).await?;
    let a = args(&[
        "package",
        "version",
        "list",
        "--target-dev-hub",
        &h,
        "--packages",
        &p,
        "--verbose",
        "--json",
    ]);
    let r = cli.run_data(&a, QUICK).await?;
    Ok(Ran {
        result: list(&r.result, version),
        ..r
    })
}

/// Version builds of the last week: builds started anywhere (sfDesk, the
/// command line, CI) that are still running, and where each one is.
#[tauri::command]
pub async fn package_builds(state: State<'_, AppState>, hub: String) -> R<Ran> {
    let h = sf::check_target(&hub)?;
    let cli = get_sf(&state).await?;
    let a = args(&[
        "package",
        "version",
        "create",
        "list",
        "--target-dev-hub",
        &h,
        "--created-last-days",
        "7",
        "--json",
    ]);
    let r = cli.run_data(&a, QUICK).await?;
    Ok(Ran {
        result: list(&r.result, build),
        ..r
    })
}

/// Where one build is.
#[tauri::command]
pub async fn package_build_report(state: State<'_, AppState>, hub: String, id: String) -> R<Ran> {
    let h = sf::check_target(&hub)?;
    let id = check_id(&id, "08c", "version build")?;
    let cli = get_sf(&state).await?;
    let a = args(&[
        "package",
        "version",
        "create",
        "report",
        "--package-create-request-id",
        &id,
        "--target-dev-hub",
        &h,
        "--json",
    ]);
    let r = cli.run_data(&a, QUICK).await?;
    Ok(Ran {
        result: build(first(&r.result)),
        ..r
    })
}

// ---------------------------------------------------------------------------
// Changing the Dev Hub
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BuildInput {
    pub hub: String,
    pub project: String,
    pub package: String,
    #[serde(default)]
    pub version_number: Option<String>,
    #[serde(default)]
    pub version_name: Option<String>,
    #[serde(default)]
    pub version_description: Option<String>,
    /// None builds without an installation key.
    #[serde(default)]
    pub key: Option<String>,
    pub code_coverage: bool,
    pub skip_validation: bool,
    pub async_validation: bool,
    #[serde(default)]
    pub branch: Option<String>,
    #[serde(default)]
    pub tag: Option<String>,
}

/// The arguments for a build, and the same with the key hidden for showing.
pub fn build_args(i: &BuildInput) -> R<(Vec<String>, Vec<String>)> {
    let h = sf::check_target(&i.hub)?;
    let p = check_id(&i.package, "0Ho", "package")?;
    if i.skip_validation && i.code_coverage {
        return Err(bad("Code coverage needs validation. Turn one of them off."));
    }
    if i.skip_validation && i.async_validation {
        return Err(bad(
            "Choose skip validation or validate afterwards, not both.",
        ));
    }
    let mut a = args(&["package", "version", "create", "--package", &p]);
    // The installation key has to go on sf's command line: sf takes it from no
    // file, environment variable or prompt. So while sf runs, a program on this
    // computer that lists processes can read it. It is never stored or logged,
    // and `secret` hides it wherever the command is shown. SECURITY.md says so.
    let mut secret: Option<usize> = None;
    match i.key.as_deref().map(str::trim) {
        Some(k) if !k.is_empty() => {
            let k = check_arg(k, 200, "installation key")?;
            a.push("--installation-key".into());
            secret = Some(a.len());
            a.push(k);
        }
        Some(_) => return Err(bad("Enter the installation key, or build without one.")),
        None => a.push("--installation-key-bypass".into()),
    }
    if let Some(v) = i.version_number.as_deref().filter(|v| !v.trim().is_empty()) {
        a.extend(["--version-number".into(), check_version_number(v)?]);
    }
    if let Some(v) = i.version_name.as_deref().filter(|v| !v.trim().is_empty()) {
        a.extend(["--version-name".into(), check_arg(v, 255, "version name")?]);
    }
    if let Some(v) = i
        .version_description
        .as_deref()
        .filter(|v| !v.trim().is_empty())
    {
        a.extend([
            "--version-description".into(),
            check_arg(v, 255, "description")?,
        ]);
    }
    if let Some(v) = i.branch.as_deref().filter(|v| !v.trim().is_empty()) {
        a.extend(["--branch".into(), check_arg(v, 240, "branch")?]);
    }
    if let Some(v) = i.tag.as_deref().filter(|v| !v.trim().is_empty()) {
        a.extend(["--tag".into(), check_arg(v, 240, "tag")?]);
    }
    if i.code_coverage {
        a.push("--code-coverage".into());
    }
    if i.skip_validation {
        a.push("--skip-validation".into());
    }
    if i.async_validation {
        a.push("--async-validation".into());
    }
    a.extend(args(&["--target-dev-hub", &h, "--wait", "0", "--json"]));
    let mut shown = a.clone();
    if let Some(at) = secret {
        shown[at] = "<installation key>".into();
    }
    Ok((a, shown))
}

/// Starts building a new version. It returns at once with the build request;
/// `package_build_report` follows it.
#[tauri::command]
pub async fn package_build(state: State<'_, AppState>, input: BuildInput) -> R<Ran> {
    let root = project(&input.project)?;
    let (a, shown) = build_args(&input)?;
    let cli = get_sf(&state).await?;
    let r = cli.run_data_in(&a, &root, START).await?;
    Ok(Ran {
        command: shown_in(&root, &shown),
        result: build(first(&r.result)),
        ms: r.ms,
    })
}

fn shown_in(root: &Path, a: &[String]) -> String {
    format!(
        "cd {} && {}",
        sf::display_command("", &[root.to_string_lossy().into_owned()]).trim_start(),
        sf::display_command("sf", a)
    )
}

/// Promotes a version to released. It can't be undone: a released version
/// can't be deleted, and its metadata can't be taken out of later versions.
#[tauri::command]
pub async fn package_promote(state: State<'_, AppState>, hub: String, version: String) -> R<Ran> {
    let h = sf::check_target(&hub)?;
    let v = check_id(&version, "04t", "package version")?;
    let cli = get_sf(&state).await?;
    let a = args(&[
        "package",
        "version",
        "promote",
        "--package",
        &v,
        "--target-dev-hub",
        &h,
        "--no-prompt",
        "--json",
    ]);
    cli.run_data(&a, QUICK).await
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateInput {
    pub hub: String,
    pub project: String,
    pub name: String,
    /// "Unlocked" or "Managed".
    pub kind: String,
    pub path: String,
    #[serde(default)]
    pub description: Option<String>,
    pub no_namespace: bool,
    pub org_dependent: bool,
    #[serde(default)]
    pub error_username: Option<String>,
}

pub fn create_args(i: &CreateInput) -> R<Vec<String>> {
    let h = sf::check_target(&i.hub)?;
    let name = check_arg(&i.name, 80, "package name")?;
    if name.is_empty() {
        return Err(bad("Give the package a name."));
    }
    let kind = match i.kind.as_str() {
        "Unlocked" | "Managed" => i.kind.clone(),
        _ => return Err(bad("A package is unlocked or managed.")),
    };
    if kind == "Managed" && (i.org_dependent || i.no_namespace) {
        return Err(bad(
            "Org-dependent and no-namespace are for unlocked packages only.",
        ));
    }
    let path = check_package_path(&i.path)?;
    let mut a = args(&[
        "package",
        "create",
        "--name",
        &name,
        "--package-type",
        &kind,
        "--path",
        &path,
    ]);
    if let Some(d) = i.description.as_deref().filter(|d| !d.trim().is_empty()) {
        a.extend(["--description".into(), check_arg(d, 255, "description")?]);
    }
    if i.no_namespace {
        a.push("--no-namespace".into());
    }
    if i.org_dependent {
        a.push("--org-dependent".into());
    }
    if let Some(u) = i.error_username.as_deref().filter(|u| !u.trim().is_empty()) {
        a.extend([
            "--error-notification-username".into(),
            sf::check_target(u.trim())?,
        ]);
    }
    a.extend(args(&["--target-dev-hub", &h, "--json"]));
    Ok(a)
}

/// Creates a package for a folder of the project. sf adds it to the project's
/// sfdx-project.json.
#[tauri::command]
pub async fn package_create(state: State<'_, AppState>, input: CreateInput) -> R<Ran> {
    let root = project(&input.project)?;
    let a = create_args(&input)?;
    if !root.join(input.path.trim()).is_dir() {
        return Err(bad(format!(
            "The project has no folder called {}.",
            input.path.trim()
        )));
    }
    let cli = get_sf(&state).await?;
    let r = cli.run_data_in(&a, &root, QUICK).await?;
    Ok(Ran {
        command: shown_in(&root, &a),
        ..r
    })
}

// ---------------------------------------------------------------------------
// Installing in the active connection
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct InstallInput {
    pub target: String,
    pub version: String,
    #[serde(default)]
    pub key: Option<String>,
    /// "AdminsOnly" or "AllUsers".
    pub security: String,
    /// "Mixed", "DeprecateOnly" or "Delete": what happens to metadata an unlocked
    /// package no longer has.
    pub upgrade: String,
    /// "all" or "package".
    pub compile: String,
    #[serde(default)]
    pub confirmed: Option<String>,
}

pub fn install_args(i: &InstallInput) -> R<(Vec<String>, Vec<String>)> {
    let t = sf::check_target(&i.target)?;
    let v = check_id(&i.version, "04t", "package version")?;
    let security = match i.security.as_str() {
        "AdminsOnly" | "AllUsers" => i.security.as_str(),
        _ => return Err(bad("Choose who gets access.")),
    };
    let upgrade = match i.upgrade.as_str() {
        "Mixed" | "DeprecateOnly" | "Delete" => i.upgrade.as_str(),
        _ => return Err(bad("Choose what happens to removed metadata.")),
    };
    let compile = match i.compile.as_str() {
        "all" | "package" => i.compile.as_str(),
        _ => return Err(bad("Choose which Apex to compile.")),
    };
    let mut a = args(&["package", "install", "--package", &v, "--target-org", &t]);
    // On sf's command line, as for building a version: sf has no other way to take it.
    let mut secret = None;
    if let Some(k) = i.key.as_deref().map(str::trim).filter(|k| !k.is_empty()) {
        a.push("--installation-key".into());
        secret = Some(a.len());
        a.push(check_arg(k, 200, "installation key")?);
    }
    a.extend(args(&[
        "--security-type",
        security,
        "--upgrade-type",
        upgrade,
        "--apex-compile",
        compile,
        "--wait",
        "0",
        "--no-prompt",
        "--json",
    ]));
    let mut shown = a.clone();
    if let Some(at) = secret {
        shown[at] = "<installation key>".into();
    }
    Ok((a, shown))
}

/// Starts installing a version in an org. On production, or an org that can't
/// be checked, it needs `confirmed` to name that org.
#[tauri::command]
pub async fn package_install(state: State<'_, AppState>, input: InstallInput) -> R<Ran> {
    let (a, shown) = install_args(&input)?;
    let t = sf::check_target(&input.target)?;
    let cli = get_sf(&state).await?;
    let org = org_class(&state, &cli, &t).await?;
    if !org.allows(&t, input.confirmed.as_deref()) {
        let confirm = org.key(&t);
        return Err(SfError::Production { org, confirm });
    }
    let r = cli.run_data(&a, START).await?;
    Ok(Ran {
        command: sf::display_command("sf", &shown),
        result: install(first(&r.result)),
        ms: r.ms,
    })
}

/// Where an install is.
#[tauri::command]
pub async fn package_install_report(
    state: State<'_, AppState>,
    target: String,
    id: String,
) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let id = check_id(&id, "0Hf", "install request")?;
    let cli = get_sf(&state).await?;
    let a = args(&[
        "package",
        "install",
        "report",
        "--request-id",
        &id,
        "--target-org",
        &t,
        "--json",
    ]);
    let r = cli.run_data(&a, QUICK).await?;
    Ok(Ran {
        result: install(first(&r.result)),
        ..r
    })
}

/// Reads the project's sfdx-project.json again after `package create` changed it.
#[tauri::command]
pub fn package_project(project: String) -> R<Value> {
    let root = self::project(&project)?;
    let text = std::fs::read_to_string(root.join("sfdx-project.json"))?;
    let v: Value = serde_json::from_str(&text).map_err(join_err)?;
    Ok(json!({
        "packageDirectories": v.get("packageDirectories").cloned().unwrap_or(json!([])),
        "packageAliases": v.get("packageAliases").cloned().unwrap_or(json!({})),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn build_input() -> BuildInput {
        BuildInput {
            hub: "hub@acme.com".into(),
            project: "/tmp".into(),
            package: "0Ho5g000000XyZaCAK".into(),
            version_number: Some("1.4.0.NEXT".into()),
            version_name: Some("Spring".into()),
            version_description: None,
            key: None,
            code_coverage: true,
            skip_validation: false,
            async_validation: false,
            branch: None,
            tag: Some("v1.4".into()),
        }
    }

    #[test]
    fn builds_without_a_key() {
        let (a, shown) = build_args(&build_input()).unwrap();
        assert_eq!(a, shown);
        let line = a.join(" ");
        assert!(line.starts_with(
            "package version create --package 0Ho5g000000XyZaCAK --installation-key-bypass"
        ));
        assert!(line.contains(
            "--version-number 1.4.0.NEXT --version-name Spring --tag v1.4 --code-coverage"
        ));
        assert!(line.ends_with("--target-dev-hub hub@acme.com --wait 0 --json"));
    }

    #[test]
    fn hides_the_installation_key() {
        let mut i = build_input();
        i.key = Some("s3cret".into());
        let (a, shown) = build_args(&i).unwrap();
        assert!(a.contains(&"s3cret".to_string()));
        assert!(!shown.contains(&"s3cret".to_string()));
        assert!(shown.contains(&"<installation key>".to_string()));
        i.key = Some("  ".into());
        assert!(build_args(&i).is_err());
    }

    #[test]
    fn refuses_conflicting_options() {
        let mut i = build_input();
        i.skip_validation = true;
        assert!(build_args(&i).is_err());
        i.code_coverage = false;
        i.async_validation = true;
        assert!(build_args(&i).is_err());
        i.async_validation = false;
        assert!(build_args(&i).is_ok());
    }

    #[test]
    fn checks_text_for_the_command_line() {
        let mut i = build_input();
        i.version_name = Some("50% off".into());
        assert!(build_args(&i).is_err());
        i.version_name = Some("say \"hi\"".into());
        assert!(build_args(&i).is_err());
        i.version_name = Some("--json".into());
        assert!(build_args(&i).is_err());
        i.version_name = Some("Fixes & features".into());
        assert!(build_args(&i).is_ok());
    }

    #[test]
    fn checks_version_numbers() {
        assert!(check_version_number("1.0.0.NEXT").is_ok());
        assert!(check_version_number("12.3.45.6").is_ok());
        assert!(check_version_number("1.0.0").is_err());
        assert!(check_version_number("1.0.0.LATEST").is_err());
        assert!(check_version_number("1.a.0.1").is_err());
    }

    #[test]
    fn checks_package_paths() {
        assert_eq!(check_package_path("force-app").unwrap(), "force-app");
        assert_eq!(check_package_path("pkgs\\core").unwrap(), "pkgs/core");
        assert!(check_package_path("/etc").is_err());
        assert!(check_package_path("../x").is_err());
        assert!(check_package_path("C:/x").is_err());
    }

    #[test]
    fn create_args_for_unlocked_and_managed() {
        let mut i = CreateInput {
            hub: "hub".into(),
            project: "/tmp".into(),
            name: "Core".into(),
            kind: "Unlocked".into(),
            path: "force-app".into(),
            description: Some("Shared code".into()),
            no_namespace: true,
            org_dependent: true,
            error_username: None,
        };
        let a = create_args(&i).unwrap().join(" ");
        assert_eq!(a, "package create --name Core --package-type Unlocked --path force-app --description Shared code --no-namespace --org-dependent --target-dev-hub hub --json");
        i.kind = "Managed".into();
        assert!(create_args(&i).is_err());
        i.no_namespace = false;
        i.org_dependent = false;
        assert!(create_args(&i).is_ok());
        i.kind = "Other".into();
        assert!(create_args(&i).is_err());
    }

    #[test]
    fn install_args_hide_the_key() {
        let i = InstallInput {
            target: "me@acme.com.uat".into(),
            version: "04t5g000000AbCdAAK".into(),
            key: Some("pw".into()),
            security: "AdminsOnly".into(),
            upgrade: "Mixed".into(),
            compile: "all".into(),
            confirmed: None,
        };
        let (a, shown) = install_args(&i).unwrap();
        assert!(a.contains(&"pw".to_string()));
        assert_eq!(shown.join(" "), "package install --package 04t5g000000AbCdAAK --target-org me@acme.com.uat --installation-key <installation key> --security-type AdminsOnly --upgrade-type Mixed --apex-compile all --wait 0 --no-prompt --json");
        let mut bad_sec = i;
        bad_sec.security = "Everyone".into();
        assert!(install_args(&bad_sec).is_err());
    }

    #[test]
    fn reads_versions_and_coverage() {
        let v = version(&json!({
            "Id": "05i000000000001AAA",
            "SubscriberPackageVersionId": "04t000000000001AAA",
            "Version": "1.2.0.3",
            "IsReleased": true,
            "IsPasswordProtected": false,
            "CodeCoverage": { "apexCodeCoveragePercentage": 81 },
            "HasPassedCodeCoverageCheck": true,
            "Branch": "N/A",
        }));
        assert_eq!(v["released"], json!(true));
        assert_eq!(v["coverage"], json!(81.0));
        assert_eq!(v["branch"], Value::Null);
        assert_eq!(coverage(&json!({ "CodeCoverage": "76%" })), json!(76.0));
        assert_eq!(coverage(&json!({ "CodeCoverage": "N/A" })), Value::Null);
        let p = package(
            &json!({ "Name": "Core", "ContainerOptions": "Unlocked", "IsOrgDependent": "Yes" }),
        );
        assert_eq!(p["orgDependent"], json!(true));
    }

    #[test]
    fn reads_build_and_install_errors() {
        let b = build(
            &json!({ "Id": "08c000000000001AAA", "Status": "Error", "Error": ["Missing field X", "Y"] }),
        );
        assert_eq!(b["errors"], json!(["Missing field X", "Y"]));
        let running = build(
            &json!({ "Id": "08c000000000002AAA", "Status": "VerifyingMetadata", "Package2Name": "Core", "VersionNumber": null, "Error": [] }),
        );
        assert_eq!(running["packageName"], json!("Core"));
        assert_eq!(running["version"], Value::Null);
        assert_eq!(running["errors"], json!([]));
        let i = install(
            &json!({ "Id": "0Hf000000000001AAA", "Status": "ERROR", "Errors": { "errors": [{ "message": "Needs feature Z" }] } }),
        );
        assert_eq!(i["errors"], json!(["Needs feature Z"]));
    }
}
