//! The only actions the UI can ask for. Each one builds a fixed sf command from
//! validated values; there is no way to run an arbitrary command.

use crate::icon;
use crate::install;
use crate::settings::Settings;
use crate::sf::{self, exec, parse_json, Ran, Sf, SfError};
use serde::Serialize;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};

type R<T> = Result<T, SfError>;

const QUICK: Duration = Duration::from_secs(90);
const LONG: Duration = Duration::from_secs(15 * 60);

pub struct AppState {
    pub sf: tokio::sync::Mutex<Option<Sf>>,
    pub settings: std::sync::Mutex<Settings>,
    pub dir: PathBuf,
    /// Stops a browser sign-in that is still waiting, when the person closes the dialog.
    pub login_cancel: std::sync::Mutex<Option<tokio::sync::oneshot::Sender<()>>>,
    /// Stops waiting for a scratch org that is still being created.
    pub scratch_cancel: std::sync::Mutex<Option<tokio::sync::oneshot::Sender<()>>>,
    /// Stops a query that is still running.
    pub query_cancel: std::sync::Mutex<Option<tokio::sync::oneshot::Sender<()>>>,
    /// The last file Save CSV wrote, so "Show in folder" can point at it.
    pub last_saved: std::sync::Mutex<Option<PathBuf>>,
}

fn join_err(e: impl std::fmt::Display) -> SfError {
    SfError::Invalid(format!("Internal error: {e}"))
}

async fn get_sf(state: &AppState) -> R<Sf> {
    let mut cached = state.sf.lock().await;
    if let Some(s) = cached.as_ref() {
        return Ok(s.clone());
    }
    let user_path = state.settings.lock().map_err(join_err)?.sf_path.clone();
    let found = tauri::async_runtime::spawn_blocking(move || sf::locate(user_path.as_deref()))
        .await
        .map_err(join_err)??;
    *cached = Some(found.clone());
    Ok(found)
}

fn args(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| s.to_string()).collect()
}

// ---------------------------------------------------------------------------
// The Salesforce CLI itself
// ---------------------------------------------------------------------------

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliInfo {
    pub found: bool,
    pub path: Option<String>,
    pub version: Option<String>,
    pub node: Option<String>,
    pub npm_install: bool,
    pub installer: Option<String>,
}

pub fn version_from(v: &Value) -> (Option<String>, Option<String>) {
    let root = v.get("result").unwrap_or(v);
    let version = root
        .get("cliVersion")
        .and_then(Value::as_str)
        .map(|s| s.rsplit('/').next().unwrap_or(s).to_owned());
    let node = root
        .get("nodeVersion")
        .and_then(Value::as_str)
        .map(|s| s.trim_start_matches("node-v").to_owned());
    (version, node)
}

#[tauri::command]
pub async fn cli_info(state: State<'_, AppState>) -> R<CliInfo> {
    let installer = install::installer_file().map(str::to_owned);
    let s = match get_sf(&state).await {
        Ok(s) => s,
        Err(SfError::NotFound) => {
            return Ok(CliInfo {
                installer,
                ..Default::default()
            })
        }
        Err(e) => return Err(e),
    };
    let out = exec(
        &s.path,
        &args(&["version", "--json"]),
        None,
        s.env_path.as_ref(),
        QUICK,
    )
    .await?;
    let (version, node) = parse_json(&out.stdout)
        .map(|v| version_from(&v))
        .unwrap_or((None, None));
    Ok(CliInfo {
        found: true,
        path: Some(s.path.to_string_lossy().into_owned()),
        version,
        node,
        npm_install: s.is_npm_install(),
        installer,
    })
}

/// Forgets the cached location and looks for sf again.
#[tauri::command]
pub async fn cli_rescan(state: State<'_, AppState>) -> R<CliInfo> {
    *state.sf.lock().await = None;
    cli_info(state).await
}

/// Uses an sf the person picked by hand.
#[tauri::command]
pub async fn cli_locate(state: State<'_, AppState>, path: String) -> R<CliInfo> {
    if !sf::is_sf_file(Path::new(&path)) {
        return Err(SfError::Invalid(
            "Pick the file called sf (sf.cmd on Windows).".into(),
        ));
    }
    {
        let mut st = state.settings.lock().map_err(join_err)?;
        st.sf_path = Some(path);
        st.save(&state.dir)?;
    }
    cli_rescan(state).await
}

/// The newest released version, from the public npm registry. `sf` itself
/// can't tell us this on npm installs.
#[tauri::command]
pub async fn cli_latest() -> R<String> {
    tauri::async_runtime::spawn_blocking(|| {
        let mut resp = ureq::get("https://registry.npmjs.org/@salesforce/cli/latest")
            .call()
            .map_err(|e| SfError::Invalid(format!("Couldn't check for a new version: {e}")))?;
        let text = resp
            .body_mut()
            .read_to_string()
            .map_err(|e| SfError::Invalid(format!("Couldn't read the version: {e}")))?;
        let v: Value = serde_json::from_str(&text)
            .map_err(|e| SfError::Invalid(format!("Couldn't read the version: {e}")))?;
        v.get("version")
            .and_then(Value::as_str)
            .map(str::to_owned)
            .ok_or_else(|| SfError::Invalid("Couldn't read the version.".into()))
    })
    .await
    .map_err(join_err)?
}

/// Updates the CLI: `sf update` for installer installs, npm for npm installs.
#[tauri::command]
pub async fn cli_update(state: State<'_, AppState>) -> R<Ran> {
    let s = get_sf(&state).await?;
    if s.is_npm_install() {
        let env_path = s.env_path.clone().unwrap_or_default();
        let npm = which::which_in("npm", Some(&env_path), std::env::temp_dir()).map_err(|_| {
            SfError::Invalid("npm was not found, so the CLI can't be updated from here.".into())
        })?;
        let a = args(&["install", "--global", "@salesforce/cli@latest"]);
        let out = exec(&npm, &a, None, s.env_path.as_ref(), LONG).await?;
        if !out.status_ok {
            return Err(SfError::Command {
                message: last_line(&out.stderr),
                name: None,
            });
        }
        return Ok(Ran {
            command: sf::display_command("npm", &a),
            ms: out.ms,
            result: Value::Null,
        });
    }
    let a = args(&["update", "stable"]);
    let out = exec(&s.path, &a, None, s.env_path.as_ref(), LONG).await?;
    if !out.status_ok {
        return Err(SfError::Command {
            message: last_line(&out.stderr),
            name: None,
        });
    }
    Ok(Ran {
        command: sf::display_command("sf", &a),
        ms: out.ms,
        result: Value::Null,
    })
}

fn last_line(s: &str) -> String {
    s.lines()
        .rev()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("The update failed.")
        .to_owned()
}

#[derive(Clone, Serialize)]
struct InstallProgress {
    step: u8,
}

/// First run: download Salesforce's installer, check its signature, open it,
/// then look for sf again. Sends "install-progress" events with steps 0 to 4.
#[tauri::command]
pub async fn cli_install(app: AppHandle, state: State<'_, AppState>) -> R<CliInfo> {
    let emit = |step: u8| {
        let _ = app.emit("install-progress", InstallProgress { step });
    };
    emit(0);
    let file = tauri::async_runtime::spawn_blocking(install::download)
        .await
        .map_err(join_err)??;
    emit(1);
    let f2 = file.clone();
    tauri::async_runtime::spawn_blocking(move || install::verify(&f2))
        .await
        .map_err(join_err)??;
    emit(2);
    let f3 = file.clone();
    tauri::async_runtime::spawn_blocking(move || install::run(&f3))
        .await
        .map_err(join_err)??;
    emit(3);
    if let Some(dir) = file.parent() {
        let _ = std::fs::remove_dir_all(dir);
    }
    let info = cli_rescan(state).await?;
    if !info.found {
        return Err(SfError::Invalid(
            "The installer finished, but sf still wasn't found. If you cancelled it, try again."
                .into(),
        ));
    }
    emit(4);
    Ok(info)
}

// ---------------------------------------------------------------------------
// Connections
// ---------------------------------------------------------------------------

/// `sf org list --all`. Without status checks it returns at once; with them it
/// refreshes each org's token, which takes a second or two per org.
#[tauri::command]
pub async fn org_list(state: State<'_, AppState>, check_status: bool) -> R<Ran> {
    let s = get_sf(&state).await?;
    let mut a = args(&["org", "list", "--all", "--json"]);
    if !check_status {
        a.push("--skip-connection-status".into());
    }
    s.run(&a, LONG).await
}

#[tauri::command]
pub async fn org_display(state: State<'_, AppState>, target: String) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let s = get_sf(&state).await?;
    s.run(
        &args(&["org", "display", "--target-org", &t, "--json"]),
        QUICK,
    )
    .await
}

/// Opens an org in the browser. `page` is "home" or "setup"; nothing else is accepted.
#[tauri::command]
pub async fn org_open(
    state: State<'_, AppState>,
    target: String,
    page: String,
    private: bool,
) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let mut a = args(&["org", "open", "--target-org", &t]);
    match page.as_str() {
        "home" => {}
        "setup" => a.extend(args(&["--path", "lightning/setup/SetupOneHome/home"])),
        _ => return Err(SfError::Invalid("Unknown page.".into())),
    }
    if private {
        a.push("--private".into());
    }
    a.push("--json".into());
    let s = get_sf(&state).await?;
    s.run(&a, QUICK).await
}

/// Browser sign-in. The CLI opens the default browser and waits for the person.
#[tauri::command]
pub async fn org_login_web(
    state: State<'_, AppState>,
    instance_url: String,
    alias: Option<String>,
    set_default: bool,
) -> R<Ran> {
    let url = sf::check_instance_url(&instance_url)?;
    let mut a = args(&["org", "login", "web", "--instance-url", &url]);
    if let Some(al) = alias.filter(|s| !s.is_empty()) {
        a.extend(["--alias".to_string(), sf::check_alias(&al)?]);
    }
    if set_default {
        a.push("--set-default".into());
    }
    a.push("--json".into());
    let s = get_sf(&state).await?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    if let Some(old) = state.login_cancel.lock().map_err(join_err)?.replace(tx) {
        let _ = old.send(());
    }
    // Dropping the run future kills the waiting sf process (kill_on_drop).
    tokio::select! {
        r = s.run(&a, Duration::from_secs(10 * 60)) => r,
        _ = rx => Err(SfError::Cancelled),
    }
}

/// Cancels a browser sign-in that is still waiting for the person.
#[tauri::command]
pub fn org_login_cancel(state: State<'_, AppState>) -> R<()> {
    if let Some(tx) = state.login_cancel.lock().map_err(join_err)?.take() {
        let _ = tx.send(());
    }
    Ok(())
}

/// A file sfDesk writes for one sf run (a scratch org definition, a query), removed afterwards.
struct TempFile(PathBuf);

impl TempFile {
    fn write(prefix: &str, ext: &str, text: &str) -> R<Self> {
        use std::io::Write;
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or_default();
        let path = std::env::temp_dir().join(format!(
            "sfdesk-{prefix}-{}-{nanos}.{ext}",
            std::process::id()
        ));
        let mut f = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)?;
        f.write_all(text.as_bytes())?;
        Ok(Self(path))
    }

    fn arg(&self) -> String {
        self.0.to_string_lossy().into_owned()
    }
}

impl Drop for TempFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// Creates a scratch org from a Dev Hub. The definition (edition, features, settings) is
/// checked, written to a temporary file for sf, and removed when sf is done.
#[tauri::command]
pub async fn org_create_scratch(
    state: State<'_, AppState>,
    hub: String,
    alias: Option<String>,
    days: u8,
    definition: Value,
    set_default: bool,
) -> R<Ran> {
    let hub = sf::check_target(&hub)?;
    if !(1..=30).contains(&days) {
        return Err(SfError::Invalid(
            "A scratch org can last from 1 to 30 days.".into(),
        ));
    }
    let text = sf::check_definition(&definition)?;
    let file = TempFile::write("scratch", "json", &text)?;
    let days = days.to_string();
    let mut a = args(&[
        "org",
        "create",
        "scratch",
        "--target-dev-hub",
        &hub,
        "--duration-days",
        &days,
        "--wait",
        "15",
    ]);
    a.extend(["--definition-file".to_string(), file.arg()]);
    if let Some(al) = alias.filter(|s| !s.is_empty()) {
        a.extend(["--alias".to_string(), sf::check_alias(&al)?]);
    }
    if set_default {
        a.push("--set-default".into());
    }
    a.push("--json".into());
    let s = get_sf(&state).await?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    if let Some(old) = state.scratch_cancel.lock().map_err(join_err)?.replace(tx) {
        let _ = old.send(());
    }
    let out = tokio::select! {
        r = s.run(&a, Duration::from_secs(20 * 60)) => r,
        _ = rx => Err(SfError::Cancelled),
    };
    drop(file);
    out
}

/// Stops waiting for a scratch org. Salesforce may still finish creating it in the Dev Hub.
#[tauri::command]
pub fn org_create_scratch_cancel(state: State<'_, AppState>) -> R<()> {
    if let Some(tx) = state.scratch_cancel.lock().map_err(join_err)?.take() {
        let _ = tx.send(());
    }
    Ok(())
}

/// Signs out on this computer only. The org itself is not touched.
#[tauri::command]
pub async fn org_logout(state: State<'_, AppState>, target: String) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let s = get_sf(&state).await?;
    s.run(
        &args(&["org", "logout", "--target-org", &t, "--no-prompt", "--json"]),
        QUICK,
    )
    .await
}

/// Renames a connection: sets the new alias, then removes the old one.
#[tauri::command]
pub async fn alias_set(
    state: State<'_, AppState>,
    alias: String,
    username: String,
    old_alias: Option<String>,
) -> R<Ran> {
    let al = sf::check_alias(&alias)?;
    let user = sf::check_target(&username)?;
    let s = get_sf(&state).await?;
    let set = s
        .run(
            &args(&["alias", "set", &format!("{al}={user}"), "--json"]),
            QUICK,
        )
        .await?;
    let mut command = set.command;
    let mut ms = set.ms;
    if let Some(old) = old_alias.filter(|o| !o.is_empty() && *o != al) {
        let old = sf::check_alias(&old)?;
        let unset = s
            .run(&args(&["alias", "unset", &old, "--json"]), QUICK)
            .await?;
        command = format!("{command}  ·  {}", unset.command);
        ms += unset.ms;
    }
    Ok(Ran {
        command,
        ms,
        result: Value::Null,
    })
}

/// Sets or clears the sf CLI's global default org or Dev Hub. This is what sf
/// uses in Terminal; it is separate from sfDesk's active connection.
#[tauri::command]
pub async fn config_default(
    state: State<'_, AppState>,
    kind: String,
    target: Option<String>,
) -> R<Ran> {
    let key = match kind.as_str() {
        "org" => "target-org",
        "devhub" => "target-dev-hub",
        _ => return Err(SfError::Invalid("Unknown setting.".into())),
    };
    let a = match target {
        Some(t) => args(&[
            "config",
            "set",
            &format!("{key}={}", sf::check_target(&t)?),
            "--global",
            "--json",
        ]),
        None => args(&["config", "unset", key, "--global", "--json"]),
    };
    let s = get_sf(&state).await?;
    s.run(&a, QUICK).await
}

// ---------------------------------------------------------------------------
// Query
// ---------------------------------------------------------------------------

/// Runs a SOQL query with `sf data query`. The query goes to sf in a temporary file,
/// which keeps long queries and characters like `%` and `>` intact on Windows, where
/// sf is a .cmd script. The command shown to the person is the `--query` form they
/// would type. `tooling` queries the Tooling API (metadata such as Apex classes);
/// `all_rows` includes deleted and archived records, which the Tooling API can't do.
#[tauri::command]
pub async fn data_query(
    state: State<'_, AppState>,
    target: String,
    query: String,
    tooling: bool,
    all_rows: bool,
) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let q = sf::check_soql(&query)?;
    if tooling && all_rows {
        return Err(SfError::Invalid(
            "The Tooling API can't include deleted records. Turn one of them off.".into(),
        ));
    }
    let file = TempFile::write("query", "soql", &q)?;
    let mut flags = args(&["--target-org", &t]);
    if tooling {
        flags.push("--use-tooling-api".into());
    }
    if all_rows {
        flags.push("--all-rows".into());
    }
    flags.push("--json".into());
    let mut a = args(&["data", "query", "--file", &file.arg()]);
    a.extend(flags.iter().cloned());
    let mut shown = args(&["data", "query", "--query", &q]);
    shown.extend(flags);

    let s = get_sf(&state).await?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    if let Some(old) = state.query_cancel.lock().map_err(join_err)?.replace(tx) {
        let _ = old.send(());
    }
    let out = tokio::select! {
        r = s.run(&a, Duration::from_secs(10 * 60)) => r,
        _ = rx => Err(SfError::Cancelled),
    };
    drop(file);
    out.map(|r| Ran {
        command: sf::display_command("sf", &shown),
        ..r
    })
}

/// Stops a running query.
#[tauri::command]
pub fn data_query_cancel(state: State<'_, AppState>) -> R<()> {
    if let Some(tx) = state.query_cancel.lock().map_err(join_err)?.take() {
        let _ = tx.send(());
    }
    Ok(())
}

/// The names of every object in the org (`sf sobject list`). sf has no Tooling API
/// version of this, so the Query page lists common Tooling objects itself.
#[tauri::command]
pub async fn sobject_list(state: State<'_, AppState>, target: String) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let s = get_sf(&state).await?;
    s.run(
        &args(&[
            "sobject",
            "list",
            "--sobject",
            "all",
            "--target-org",
            &t,
            "--json",
        ]),
        QUICK,
    )
    .await
}

/// One object's fields (`sf sobject describe`), trimmed to what the field list shows.
#[tauri::command]
pub async fn sobject_describe(
    state: State<'_, AppState>,
    target: String,
    name: String,
    tooling: bool,
) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let n = sf::check_api_name(&name)?;
    let mut a = args(&["sobject", "describe", "--sobject", &n, "--target-org", &t]);
    if tooling {
        a.push("--use-tooling-api".into());
    }
    a.push("--json".into());
    let s = get_sf(&state).await?;
    let r = s.run(&a, QUICK).await?;
    Ok(Ran {
        result: sf::slim_describe(&r.result),
        ..r
    })
}

/// Largest CSV sfDesk will write.
const MAX_CSV: usize = 256 * 1024 * 1024;

/// A safe file name for a CSV in the Downloads folder: letters, numbers, spaces,
/// dots, dashes and underscores, ending in .csv.
pub fn csv_file_name(name: &str, n: u32) -> String {
    let mut base: String = name
        .trim()
        .trim_end_matches(".csv")
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, ' ' | '.' | '-' | '_') {
                c
            } else {
                '-'
            }
        })
        .take(80)
        .collect();
    base = base.trim_matches(|c: char| c == '.' || c == ' ').to_owned();
    if base.is_empty() {
        base = "query".into();
    }
    if n > 1 {
        format!("{base} ({n}).csv")
    } else {
        format!("{base}.csv")
    }
}

/// Saves query results as a CSV in the Downloads folder, without replacing an
/// existing file. Returns the file name.
#[tauri::command]
pub async fn save_csv(
    app: AppHandle,
    state: State<'_, AppState>,
    name: String,
    content: String,
) -> R<String> {
    use tauri::Manager;
    if content.len() > MAX_CSV {
        return Err(SfError::Invalid(
            "That's too much to save as one file.".into(),
        ));
    }
    let dir = app
        .path()
        .download_dir()
        .map_err(|_| SfError::Invalid("Couldn't find your Downloads folder.".into()))?;
    let (path, file_name) =
        tauri::async_runtime::spawn_blocking(move || -> R<(PathBuf, String)> {
            use std::io::Write;
            for n in 1..=999 {
                let file_name = csv_file_name(&name, n);
                let path = dir.join(&file_name);
                match std::fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&path)
                {
                    Ok(mut f) => {
                        f.write_all(content.as_bytes())?;
                        return Ok((path, file_name));
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                    Err(e) => return Err(e.into()),
                }
            }
            Err(SfError::Invalid(
                "Couldn't pick a file name in Downloads.".into(),
            ))
        })
        .await
        .map_err(join_err)??;
    *state.last_saved.lock().map_err(join_err)? = Some(path);
    Ok(file_name)
}

/// Shows the last saved CSV in Finder or File Explorer.
#[tauri::command]
pub fn reveal_saved(state: State<'_, AppState>) -> R<()> {
    let path = state
        .last_saved
        .lock()
        .map_err(join_err)?
        .clone()
        .ok_or_else(|| SfError::Invalid("Nothing has been saved yet.".into()))?;
    tauri_plugin_opener::reveal_item_in_dir(&path)
        .map_err(|e| SfError::Invalid(format!("Couldn't show the file: {e}")))
}

// ---------------------------------------------------------------------------
// sfDesk's own settings
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn settings_get(state: State<'_, AppState>) -> R<Settings> {
    Ok(state.settings.lock().map_err(join_err)?.clone())
}

#[tauri::command]
pub fn settings_set(app: AppHandle, state: State<'_, AppState>, settings: Settings) -> R<Settings> {
    let clean = settings.sanitized();
    let mut st = state.settings.lock().map_err(join_err)?;
    let icon_changed = st.app_icon != clean.app_icon;
    // The sf path is only changed through cli_locate, which checks it.
    let keep_path = st.sf_path.clone();
    *st = Settings {
        sf_path: keep_path,
        ..clean
    };
    st.save(&state.dir)?;
    if icon_changed {
        icon::apply(&app, &st.app_icon);
    }
    Ok(st.clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn names_csv_files() {
        assert_eq!(
            csv_file_name("Account 2026-11-30 14.05", 1),
            "Account 2026-11-30 14.05.csv"
        );
        assert_eq!(csv_file_name("Account", 2), "Account (2).csv");
        assert_eq!(csv_file_name("../../etc/passwd", 1), "-..-etc-passwd.csv");
        assert_eq!(csv_file_name("..", 1), "query.csv");
        assert_eq!(csv_file_name("a/b\\c:d", 1), "a-b-c-d.csv");
        assert_eq!(csv_file_name("x.csv", 1), "x.csv");
        assert_eq!(csv_file_name("", 1), "query.csv");
        assert_eq!(csv_file_name(&"y".repeat(200), 1).len(), 84);
    }

    #[test]
    fn reads_versions() {
        let v = json!({"cliVersion": "@salesforce/cli/2.159.7", "nodeVersion": "node-v22.23.5"});
        assert_eq!(
            version_from(&v),
            (Some("2.159.7".into()), Some("22.23.5".into()))
        );
        let wrapped = json!({"status": 0, "result": v});
        assert_eq!(version_from(&wrapped).0.as_deref(), Some("2.159.7"));
    }
}
