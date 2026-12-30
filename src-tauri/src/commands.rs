//! The only actions the UI can ask for. Each one builds a fixed sf command from
//! validated values; there is no way to run an arbitrary command. What people type
//! on the Terminal page runs in their own shell, apart from all this, in terminal.rs.

use crate::guard;
use crate::icon;
use crate::install;
use crate::login_port;
use crate::settings::Settings;
use crate::sf::{self, exec, parse_json, Ran, Sf, SfError};
use crate::transfer;
use serde::Serialize;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};
use zeroize::Zeroizing;

pub(crate) type R<T> = Result<T, SfError>;

pub(crate) const QUICK: Duration = Duration::from_secs(90);
const LONG: Duration = Duration::from_secs(15 * 60);

pub struct AppState {
    pub sf: tokio::sync::Mutex<Option<Sf>>,
    pub settings: std::sync::Mutex<Settings>,
    pub dir: PathBuf,
    /// Stops a browser sign-in that is still waiting, when the person closes the dialog.
    pub login_cancel: std::sync::Mutex<Option<tokio::sync::oneshot::Sender<()>>>,
    /// Stops waiting for a scratch org that is still being created.
    pub scratch_cancel: std::sync::Mutex<Option<tokio::sync::oneshot::Sender<()>>>,
    /// Stops waiting for a SOQL query, a GraphQL query or anonymous Apex.
    pub query_cancel: Cancel,
    pub graphql_cancel: Cancel,
    pub apex_cancel: Cancel,
    /// The last file Save wrote to Downloads, so "Show in folder" can point at it.
    pub last_saved: std::sync::Mutex<Option<PathBuf>>,
    /// The connections file being imported, with its sign-ins, until the Import
    /// dialog closes. The sign-ins never go to the UI.
    pub import: std::sync::Mutex<Vec<crate::transfer::Entry>>,
    /// What each connection's org is, as the org itself reported it, for the
    /// production check before Apex runs. Kept for the session.
    pub org_classes: std::sync::Mutex<std::collections::HashMap<String, guard::OrgClass>>,
    /// Stops a Code Analyzer run (or its install), and a rule listing.
    pub analyzer_cancel: Cancel,
    pub analyzer_rules_cancel: Cancel,
    /// Code Analyzer reports saved in Downloads this session, which the page may open.
    pub analyzer_reports: std::sync::Mutex<Vec<PathBuf>>,
    /// The Import & Export page's file, checked upload, job results and exports.
    pub data: std::sync::Mutex<crate::dataio::DataState>,
    /// The Backup page's running backup, or the last one.
    pub backup: std::sync::Mutex<crate::backup::BackupState>,
    /// The Backup page's restore: comparing, applying, or the last one.
    pub restore: std::sync::Mutex<crate::restore::RestoreState>,
    /// The Import & Export page's copy between orgs: checking, copying, or the last one.
    pub copy: std::sync::Mutex<crate::orgcopy::CopyState>,
    /// The Deploy & Retrieve page's comparison with the org, until it closes.
    pub deploy: std::sync::Mutex<crate::deploy::DeployState>,
    /// Stops a comparison's retrieve, or a retrieve into the project.
    pub compare_cancel: Cancel,
    pub retrieve_cancel: Cancel,
}

impl AppState {
    pub fn new(dir: PathBuf, settings: crate::settings::Settings) -> Self {
        AppState {
            sf: tokio::sync::Mutex::new(None),
            settings: std::sync::Mutex::new(settings),
            dir,
            login_cancel: std::sync::Mutex::new(None),
            scratch_cancel: std::sync::Mutex::new(None),
            query_cancel: std::sync::Mutex::new(None),
            graphql_cancel: std::sync::Mutex::new(None),
            apex_cancel: std::sync::Mutex::new(None),
            last_saved: std::sync::Mutex::new(None),
            import: std::sync::Mutex::new(Vec::new()),
            org_classes: std::sync::Mutex::new(Default::default()),
            analyzer_cancel: std::sync::Mutex::new(None),
            analyzer_rules_cancel: std::sync::Mutex::new(None),
            analyzer_reports: std::sync::Mutex::new(Vec::new()),
            data: std::sync::Mutex::new(Default::default()),
            backup: std::sync::Mutex::new(Default::default()),
            restore: std::sync::Mutex::new(Default::default()),
            copy: std::sync::Mutex::new(Default::default()),
            deploy: std::sync::Mutex::new(Default::default()),
            compare_cancel: std::sync::Mutex::new(None),
            retrieve_cancel: std::sync::Mutex::new(None),
        }
    }
}

pub type Cancel = std::sync::Mutex<Option<tokio::sync::oneshot::Sender<()>>>;

/// Runs `fut` until it finishes or `slot` is told to cancel. Starting another run on
/// the same slot cancels the earlier one. Dropping the future kills sf (kill_on_drop).
pub(crate) async fn cancellable<T>(
    slot: &Cancel,
    fut: impl std::future::Future<Output = R<T>>,
) -> R<T> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    if let Some(old) = slot.lock().map_err(join_err)?.replace(tx) {
        let _ = old.send(());
    }
    tokio::select! {
        r = fut => r,
        _ = rx => Err(SfError::Cancelled),
    }
}

pub(crate) fn cancel(slot: &Cancel) -> R<()> {
    if let Some(tx) = slot.lock().map_err(join_err)?.take() {
        let _ = tx.send(());
    }
    Ok(())
}

pub(crate) fn join_err(e: impl std::fmt::Display) -> SfError {
    SfError::Invalid(format!("Internal error: {e}"))
}

pub(crate) async fn get_sf(state: &AppState) -> R<Sf> {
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

pub(crate) fn args(list: &[&str]) -> Vec<String> {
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

/// The newest released version, from the place `cli_update` gets it from.
#[tauri::command]
pub async fn cli_latest(state: State<'_, AppState>) -> R<String> {
    let npm = get_sf(&state).await?.is_npm_install();
    tauri::async_runtime::spawn_blocking(move || crate::latest::version(npm))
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

/// The `--path` for a page `org_open` opens: none for "landing", so Salesforce
/// opens the org's own landing page; the Lightning home page for "home"; Setup
/// for "setup", Health Check for "health", Deployment Status for "deploys", the
/// sandbox list for "sandboxes", and `/{id}` for "record", which needs a checked
/// record id. Nothing else. The window asks for "home" only for scratch orgs,
/// which otherwise usually open in Setup.
pub fn open_path(page: &str, record: Option<&str>) -> R<Option<String>> {
    let path = match page {
        "landing" => return Ok(None),
        "home" => "lightning/page/home".into(),
        "setup" => "lightning/setup/SetupOneHome/home".into(),
        "health" => "lightning/setup/HealthCheck/home".into(),
        "deploys" => "lightning/setup/DeployStatus/home".into(),
        "sandboxes" => "lightning/setup/DataManagementCreateTestInstance/home".into(),
        "record" => {
            let id = record.ok_or_else(|| SfError::Invalid("Pick a record to open.".into()))?;
            format!("/{}", crate::records::check_record_id(id)?)
        }
        _ => return Err(SfError::Invalid("Unknown page.".into())),
    };
    Ok(Some(path))
}

/// Opens an org in the browser. `page` is "landing", "home", "setup", "health",
/// "deploys", "sandboxes" or "record" (with `record`, the record's id); nothing
/// else is accepted.
#[tauri::command]
pub async fn org_open(
    state: State<'_, AppState>,
    target: String,
    page: String,
    private: bool,
    record: Option<String>,
) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let mut a = args(&["org", "open", "--target-org", &t]);
    if let Some(path) = open_path(&page, record.as_deref())? {
        a.extend(["--path".to_string(), path]);
    }
    let s = get_sf(&state).await?;
    if private {
        return crate::private_window::open(&s, a).await;
    }
    a.push("--json".into());
    s.run(&a, QUICK).await
}

/// Copies an org's login link, the one `sf org open --url-only` makes. `page` is
/// one `org_open` takes, except "record". The link signs in whoever opens it, so
/// it goes from here to the clipboard and the window never sees it: the result
/// only says whose link it is, and whether it works once (`once`).
#[tauri::command]
pub async fn org_copy_link(state: State<'_, AppState>, target: String, page: String) -> R<Ran> {
    let a = link_args(&sf::check_target(&target)?, &page)?;
    let s = get_sf(&state).await?;
    let run = s.run_raw(&a, QUICK).await?;
    if !run.ok {
        return Err(run.error());
    }
    let (link, result) = login_link(run.json)?;
    crate::clipboard::copy_secret(link).await?;
    Ok(Ran {
        command: sf::display_command("sf", &a),
        ms: run.ms,
        result,
    })
}

fn link_args(target: &str, page: &str) -> R<Vec<String>> {
    let mut a = args(&["org", "open", "--target-org", target]);
    if let Some(path) = open_path(page, None)? {
        a.extend(["--path".to_string(), path]);
    }
    a.extend(args(&["--url-only", "--json"]));
    Ok(a)
}

/// The link in sf's answer, and what the window may know about it. Current
/// versions of sf ask Salesforce for a link that works once (it carries an
/// `otp`); older ones put the session itself in it (`sid`), which works until
/// the session ends.
pub(crate) fn login_link(json: Option<Value>) -> R<(String, Value)> {
    let link = json
        .as_ref()
        .and_then(|v| v.pointer("/result/url"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|u| u.starts_with("https://") && !u.contains(char::is_whitespace))
        .ok_or_else(|| SfError::Invalid("The Salesforce CLI didn't return a link.".into()))?
        .to_owned();
    let once = link
        .split_once('?')
        .is_some_and(|(_, query)| query.split('&').any(|p| p.starts_with("otp=")));
    let mut result = sf::result_of(json, sf::Output::Org);
    if let Some(map) = result.as_object_mut() {
        map.insert("once".into(), Value::Bool(once));
    }
    Ok((link, result))
}

/// Browser sign-in. The CLI opens the default browser and waits for the person.
/// With `stop_waiting`, an earlier sf sign-in still waiting on the port is
/// stopped first (the person chose to, after a "port taken" error).
#[tauri::command]
pub async fn org_login_web(
    state: State<'_, AppState>,
    instance_url: String,
    alias: Option<String>,
    set_default: bool,
    stop_waiting: Option<bool>,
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
    // Dropping the run future stops the waiting sf process and what it started,
    // which frees the port for the next sign-in.
    tokio::select! {
        r = sign_in(&s, &a, stop_waiting.unwrap_or(false)) => r,
        _ = rx => Err(SfError::Cancelled),
    }
}

/// Runs `sf org login web` once the port it waits on is free. Only one sign-in
/// can wait there at a time, and sf's own error doesn't say what holds it.
async fn sign_in(s: &Sf, a: &[String], stop_waiting: bool) -> R<Ran> {
    login_port::make_free(stop_waiting).await?;
    match s.run(a, Duration::from_secs(10 * 60)).await {
        // Something took the port after the check.
        Err(e) if login_port::is_busy_error(&e) => Err(login_port::busy_error().await),
        r => r,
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
/// A path in the temporary folder that no other call in this run gets. The time alone
/// isn't enough: parallel calls (a backup runs several exports at once) can read the
/// same time, since macOS counts microseconds.
pub(crate) fn temp_path(prefix: &str, ext: &str) -> PathBuf {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let n = NEXT.fetch_add(1, Ordering::Relaxed);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or_default();
    let mut name = format!("sfdesk-{prefix}-{}-{nanos}-{n}", std::process::id());
    if !ext.is_empty() {
        name.push('.');
        name.push_str(ext);
    }
    std::env::temp_dir().join(name)
}

/// Tries a new temporary path a few times when one is taken, which only a file left
/// behind by an earlier run could do.
fn new_in_temp<T>(
    prefix: &str,
    ext: &str,
    mut make: impl FnMut(&Path) -> std::io::Result<T>,
) -> R<(PathBuf, T)> {
    let mut tries = 0;
    loop {
        let path = temp_path(prefix, ext);
        match make(&path) {
            Ok(v) => return Ok((path, v)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists && tries < 4 => tries += 1,
            Err(e) => return Err(e.into()),
        }
    }
}

/// A new folder only this user can read, in the temporary folder.
pub(crate) fn private_temp_dir(prefix: &str) -> R<PathBuf> {
    let (dir, ()) = new_in_temp(prefix, "", |p| {
        let mut b = std::fs::DirBuilder::new();
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut b, 0o700);
        b.create(p)
    })?;
    Ok(dir)
}

pub(crate) struct TempFile(PathBuf);

impl TempFile {
    pub(crate) fn write(prefix: &str, ext: &str, text: &str) -> R<Self> {
        use std::io::Write;
        let (path, mut f) = new_in_temp(prefix, ext, |p| {
            let mut opts = std::fs::OpenOptions::new();
            opts.write(true).create_new(true);
            // Only this user can read it. Windows already keeps the temp folder per user.
            #[cfg(unix)]
            std::os::unix::fs::OpenOptionsExt::mode(&mut opts, 0o600);
            opts.open(p)
        })?;
        let file = Self(path);
        f.write_all(text.as_bytes())?;
        Ok(file)
    }

    pub(crate) fn arg(&self) -> String {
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

/// Deletes a scratch org for good (`sf org delete scratch`): in its Dev Hub, and its
/// connection on this computer. sf refuses an org that isn't a scratch org.
pub(crate) async fn delete_scratch(s: &Sf, user: &str) -> R<Ran> {
    s.run(
        &args(&[
            "org",
            "delete",
            "scratch",
            "--target-org",
            user,
            "--no-prompt",
            "--json",
        ]),
        Duration::from_secs(3 * 60),
    )
    .await
}

/// Deletes one scratch org, for the Connections page. A pool it was in drops it when
/// the connections are listed again.
#[tauri::command]
pub async fn org_delete_scratch(state: State<'_, AppState>, username: String) -> R<Ran> {
    let user = sf::check_target(&username)?;
    let s = get_sf(&state).await?;
    delete_scratch(&s, &user).await
}

/// Renames a connection: sets the new alias, then removes the old one. The new
/// name follows sfDesk's own rules; the old one may have been made anywhere, so
/// it only has to be a name sf can be given (like an org URL used as a name). Both
/// are checked before anything runs, so a bad old name can't leave two behind.
#[tauri::command]
pub async fn alias_set(
    state: State<'_, AppState>,
    alias: String,
    username: String,
    old_alias: Option<String>,
) -> R<Ran> {
    let al = sf::check_alias(&alias)?;
    let user = sf::check_target(&username)?;
    let old = old_alias
        .filter(|o| !o.is_empty() && *o != al)
        .map(|o| sf::check_target(&o))
        .transpose()?;
    let s = get_sf(&state).await?;
    let set = s
        .run(
            &args(&["alias", "set", &format!("{al}={user}"), "--json"]),
            QUICK,
        )
        .await?;
    let mut command = set.command;
    let mut ms = set.ms;
    if let Some(old) = old {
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
    let out = cancellable(
        &state.query_cancel,
        s.run_data(&a, Duration::from_secs(10 * 60)),
    )
    .await;
    drop(file);
    out.map(|r| Ran {
        command: sf::display_command("sf", &shown),
        ..r
    })
}

/// Stops a running query.
#[tauri::command]
pub fn data_query_cancel(state: State<'_, AppState>) -> R<()> {
    cancel(&state.query_cancel)
}

/// The names of every object in the org (`sf sobject list`). sf has no Tooling API
/// version of this, so the Query page lists common Tooling objects itself.
#[tauri::command]
pub async fn sobject_list(state: State<'_, AppState>, target: String) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let s = get_sf(&state).await?;
    s.run_data(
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
    let r = s.run_data(&a, QUICK).await?;
    Ok(Ran {
        result: sf::slim_describe(&r.result),
        ..r
    })
}

/// Largest file sfDesk will write to Downloads.
const MAX_SAVE: usize = 256 * 1024 * 1024;

/// Kinds of text file the app saves: query results, GraphQL responses, Apex logs,
/// schema diagrams.
const SAVE_KINDS: &[&str] = &["csv", "json", "log", "svg"];

/// A safe file name in the Downloads folder: letters, numbers, spaces, dots, dashes
/// and underscores, then the extension. `n` above 1 adds " (n)" to avoid a clash.
pub fn download_file_name(name: &str, ext: &str, n: u32) -> String {
    let mut base: String = name
        .trim()
        .trim_end_matches(&format!(".{ext}"))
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
        base = "sfdesk".into();
    }
    if n > 1 {
        format!("{base} ({n}).{ext}")
    } else {
        format!("{base}.{ext}")
    }
}

/// Saves text (query results, a GraphQL response, an Apex log) in the Downloads
/// folder, without replacing an existing file. Returns the file name.
#[tauri::command]
pub async fn save_file(
    app: AppHandle,
    state: State<'_, AppState>,
    name: String,
    ext: String,
    content: String,
) -> R<String> {
    if !SAVE_KINDS.contains(&ext.as_str()) {
        return Err(SfError::Invalid(
            "sfDesk doesn't save that kind of file.".into(),
        ));
    }
    if content.len() > MAX_SAVE {
        return Err(SfError::Invalid(
            "That's too much to save as one file.".into(),
        ));
    }
    save_download(&app, &state, name, ext, content.into_bytes()).await
}

/// The bytes of a PNG picture sent from the window in base64, or an error if it
/// isn't one.
pub fn png_bytes(data: &str) -> R<Vec<u8>> {
    use base64::Engine;
    const SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data.trim().as_bytes())
        .map_err(|_| SfError::Invalid("That picture couldn't be read.".into()))?;
    if !bytes.starts_with(SIGNATURE) {
        return Err(SfError::Invalid("That isn't a PNG picture.".into()));
    }
    if bytes.len() > MAX_SAVE {
        return Err(SfError::Invalid(
            "That's too much to save as one file.".into(),
        ));
    }
    Ok(bytes)
}

/// Saves a picture (a schema diagram) as a PNG file in the Downloads folder. `data`
/// is the picture in base64. Returns the file name.
#[tauri::command]
pub async fn save_png(
    app: AppHandle,
    state: State<'_, AppState>,
    name: String,
    data: String,
) -> R<String> {
    if data.len() > MAX_SAVE / 3 * 4 + 4 {
        return Err(SfError::Invalid(
            "That's too much to save as one file.".into(),
        ));
    }
    let bytes = png_bytes(&data)?;
    save_download(&app, &state, name, "png".into(), bytes).await
}

/// Saves a table of results as an Excel workbook in the Downloads folder. Returns
/// the file name.
#[tauri::command]
pub async fn save_xlsx(
    app: AppHandle,
    state: State<'_, AppState>,
    name: String,
    sheet: String,
    columns: Vec<String>,
    rows: Vec<Vec<Value>>,
) -> R<String> {
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        crate::xlsx::workbook(&sheet, &columns, &rows)
    })
    .await
    .map_err(join_err)??;
    if bytes.len() > MAX_SAVE {
        return Err(SfError::Invalid(
            "That's too much to save as one file.".into(),
        ));
    }
    save_download(&app, &state, name, "xlsx".into(), bytes).await
}

/// Writes a new file in Downloads, adding " (2)" and so on rather than replacing a
/// file, and remembers it for "Show in Finder".
pub(crate) async fn save_download(
    app: &AppHandle,
    state: &State<'_, AppState>,
    name: String,
    ext: String,
    bytes: Vec<u8>,
) -> R<String> {
    use tauri::Manager;
    let dir = app
        .path()
        .download_dir()
        .map_err(|_| SfError::Invalid("Couldn't find your Downloads folder.".into()))?;
    let (path, file_name) =
        tauri::async_runtime::spawn_blocking(move || -> R<(PathBuf, String)> {
            use std::io::Write;
            for n in 1..=999 {
                let file_name = download_file_name(&name, &ext, n);
                let path = dir.join(&file_name);
                match std::fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&path)
                {
                    Ok(mut f) => {
                        f.write_all(&bytes)?;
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

/// Where the macOS window buttons are, so the sidebar and page titles can line up
/// with them. Nothing on Windows.
#[tauri::command]
pub async fn window_buttons(
    window: tauri::WebviewWindow,
) -> R<Option<crate::chrome::WindowButtons>> {
    Ok(crate::chrome::window_buttons(window).await)
}

// ---------------------------------------------------------------------------
// Moving connections to another computer
// ---------------------------------------------------------------------------

/// What an export saved, and the connections that went without their sign-in.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Exported {
    file: String,
    /// In the file, but whoever imports it signs in to them in the browser.
    without_sign_in: Vec<String>,
    /// Scratch orgs whose sign-in couldn't be read. They can't be signed in to
    /// another way, so they are not in the file.
    left_out: Vec<String>,
}

/// Saves connections to a file in Downloads. Without a password it is a plain list
/// to share. With one, each connection's sign-in is read from sf and the file is
/// locked with the password.
#[tauri::command]
pub async fn connections_export(
    app: AppHandle,
    state: State<'_, AppState>,
    name: String,
    connections: Vec<transfer::Connection>,
    password: Option<String>,
) -> R<Exported> {
    if connections.is_empty() {
        return Err(SfError::Invalid("Pick at least one connection.".into()));
    }
    if connections.len() > transfer::MAX_CONNECTIONS {
        return Err(SfError::Invalid(
            "That's too many connections for one file.".into(),
        ));
    }
    let list = connections
        .into_iter()
        .map(|c| {
            let user = c.username.clone();
            c.checked()
                .ok_or_else(|| SfError::Invalid(format!("{user} can't be exported.")))
        })
        .collect::<R<Vec<_>>>()?;

    let Some(password) = password.map(Zeroizing::new) else {
        let text = transfer::list_file(&list)?;
        let file = save_download(&app, &state, name, "json".into(), text.into_bytes()).await?;
        return Ok(Exported {
            file,
            without_sign_in: vec![],
            left_out: vec![],
        });
    };
    transfer::check_password(&password)?;

    let s = get_sf(&state).await?;
    let entries = read_sign_ins(&s, list).await?;
    let (entries, left): (Vec<_>, Vec<_>) = entries
        .into_iter()
        .partition(|e| e.sign_in.is_some() || e.connection.kind != "scratch");
    let without_sign_in = entries
        .iter()
        .filter(|e| e.sign_in.is_none())
        .map(|e| e.connection.username.clone())
        .collect();
    let left_out = left.into_iter().map(|e| e.connection.username).collect();
    if entries.is_empty() {
        return Err(SfError::Invalid(
            "None of these could be exported. Their sign-ins couldn't be read.".into(),
        ));
    }
    let text = tauri::async_runtime::spawn_blocking(move || {
        transfer::locked_file(&entries, &password, transfer::EXPORT_COST)
    })
    .await
    .map_err(join_err)??;
    let file = save_download(&app, &state, name, "json".into(), text.into_bytes()).await?;
    Ok(Exported {
        file,
        without_sign_in,
        left_out,
    })
}

/// Each connection's sign-in, from `sf org display --verbose`, four at a time. A
/// connection signed in with a JWT key or an access token, or whose sign-in has
/// expired, has none.
async fn read_sign_ins(s: &Sf, list: Vec<transfer::Connection>) -> R<Vec<transfer::Entry>> {
    let gate = std::sync::Arc::new(tokio::sync::Semaphore::new(4));
    let jobs: Vec<_> = list
        .into_iter()
        .map(|connection| {
            let s = s.clone();
            let gate = gate.clone();
            tauri::async_runtime::spawn(async move {
                let _turn = gate.acquire_owned().await.ok();
                let a = args(&[
                    "org",
                    "display",
                    "--target-org",
                    &connection.username,
                    "--verbose",
                    "--json",
                ]);
                let sign_in = match s.run_raw(&a, QUICK).await {
                    Ok(run) if run.ok => run
                        .json
                        .as_ref()
                        .and_then(|v| v.pointer("/result/sfdxAuthUrl"))
                        .and_then(Value::as_str)
                        .and_then(transfer::check_sign_in),
                    _ => None,
                };
                transfer::Entry {
                    connection,
                    sign_in,
                }
            })
        })
        .collect();
    let mut out = Vec::with_capacity(jobs.len());
    for job in jobs {
        out.push(job.await.map_err(join_err)?);
    }
    Ok(out)
}

/// One connection in a file being imported. Its sign-in stays in the backend.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportItem {
    #[serde(flatten)]
    connection: transfer::Connection,
    has_sign_in: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Opened {
    /// The file is locked and no password was given, so nothing is listed yet.
    locked: bool,
    connections: Vec<ImportItem>,
}

/// Reads a connections file the person picked. A locked file needs its password;
/// without one this only says that it is locked.
#[tauri::command]
pub async fn connections_open(
    state: State<'_, AppState>,
    content: String,
    password: Option<String>,
) -> R<Opened> {
    let password = password.map(Zeroizing::new);
    let given = password.is_some();
    let opened = tauri::async_runtime::spawn_blocking(move || {
        transfer::open(&content, password.as_deref().map(String::as_str))
    })
    .await
    .map_err(join_err)??;
    let connections = opened
        .entries
        .iter()
        .map(|e| ImportItem {
            connection: e.connection.clone(),
            has_sign_in: e.sign_in.is_some(),
        })
        .collect();
    *state.import.lock().map_err(join_err)? = opened.entries;
    Ok(Opened {
        locked: opened.locked && !given,
        connections,
    })
}

/// Adds one connection from the opened file with its sign-in, using
/// `sf org login sfdx-url`. The sign-in goes to sf in a file only this user can
/// read, removed as soon as sf is done.
#[tauri::command]
pub async fn connections_import(
    state: State<'_, AppState>,
    username: String,
    alias: Option<String>,
) -> R<Ran> {
    let user = sf::check_target(&username)?;
    let sign_in = state
        .import
        .lock()
        .map_err(join_err)?
        .iter()
        .find(|e| e.connection.username == user)
        .and_then(|e| e.sign_in.clone())
        .ok_or_else(|| {
            SfError::Invalid(
                "This connection has no sign-in in the file. Sign in to it in the browser.".into(),
            )
        })?;
    let file = TempFile::write("signin", "txt", &sign_in)?;
    drop(sign_in);
    let mut a = args(&["org", "login", "sfdx-url", "--sfdx-url-file", &file.arg()]);
    let mut shown = args(&["org", "login", "sfdx-url", "--sfdx-url-file", "sign-in.txt"]);
    if let Some(al) = alias.filter(|s| !s.is_empty()) {
        let al = sf::check_alias(&al)?;
        a.extend(["--alias".to_string(), al.clone()]);
        shown.extend(["--alias".to_string(), al]);
    }
    a.push("--json".into());
    shown.push("--json".into());
    let s = get_sf(&state).await?;
    let out = s.run(&a, QUICK).await;
    drop(file);
    out.map(|r| Ran {
        command: sf::display_command("sf", &shown),
        ..r
    })
}

/// Forgets the file being imported and its sign-ins.
#[tauri::command]
pub fn connections_close(state: State<'_, AppState>) -> R<()> {
    state.import.lock().map_err(join_err)?.clear();
    Ok(())
}

/// Shows the last saved file in Finder or File Explorer.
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

/// The system's folder picker, for a project folder. Returns the folder, or None
/// when the person cancels. `start` is where it opens, if that folder exists.
#[tauri::command]
pub async fn pick_folder(
    app: AppHandle,
    window: tauri::WebviewWindow,
    title: String,
    start: Option<String>,
) -> R<Option<String>> {
    let title: String = title.chars().filter(|c| !c.is_control()).take(80).collect();
    let start = start
        .map(std::path::PathBuf::from)
        .filter(|p| p.is_absolute() && p.is_dir());
    let (tx, rx) = tokio::sync::oneshot::channel();
    // Like Tauri's dialog plugin: the dialog starts on the main thread (macOS needs
    // that), and another thread waits for it.
    app.run_on_main_thread(move || {
        let mut d = rfd::AsyncFileDialog::new()
            .set_title(&title)
            .set_parent(&window);
        if let Some(dir) = start {
            d = d.set_directory(dir);
        }
        let picking = d.pick_folder();
        std::thread::spawn(move || {
            let picked = tauri::async_runtime::block_on(picking);
            let _ = tx.send(picked.map(|h| h.path().to_path_buf()));
        });
    })
    .map_err(join_err)?;
    let picked = rx.await.map_err(join_err)?;
    Ok(picked.map(|p| p.to_string_lossy().into_owned()))
}

// ---------------------------------------------------------------------------
// GraphQL and anonymous Apex
// ---------------------------------------------------------------------------

/// Runs a GraphQL query with `sf api request graphql`. The result is the HTTP status
/// and the response body. GraphQL reports problems inside the body (`errors`), and
/// sf exits with an error for HTTP errors, so both come back as results to show.
/// Response headers are left out. The body is the person's data and is passed
/// through as it is.
#[tauri::command]
pub async fn graphql_query(state: State<'_, AppState>, target: String, query: String) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let q = sf::check_graphql(&query)?;
    let file = TempFile::write("graphql", "graphql", &sf::graphql_body(&q))?;
    let flags = args(&["--target-org", &t, "--json"]);
    let mut a = args(&["api", "request", "graphql", "--body", &file.arg()]);
    a.extend(flags.iter().cloned());
    let mut shown = args(&["api", "request", "graphql", "--body", "query.graphql"]);
    shown.extend(flags);

    let s = get_sf(&state).await?;
    let raw = cancellable(
        &state.graphql_cancel,
        s.run_raw(&a, Duration::from_secs(5 * 60)),
    )
    .await;
    drop(file);
    let raw = raw?;
    let response = raw
        .json
        .as_ref()
        .and_then(|v| v.get("result"))
        .filter(|r| r.get("statusCode").is_some());
    let Some(response) = response else {
        return Err(raw.error());
    };
    let result = serde_json::json!({
        "statusCode": response.get("statusCode").cloned().unwrap_or(Value::Null),
        "body": response.get("body").cloned().unwrap_or(Value::Null),
    });
    Ok(Ran {
        command: sf::display_command("sf", &shown),
        ms: raw.ms,
        result,
    })
}

#[tauri::command]
pub fn graphql_cancel(state: State<'_, AppState>) -> R<()> {
    cancel(&state.graphql_cancel)
}

/// Runs anonymous Apex with `sf apex run`, asking for a detailed debug log. A compile
/// error or an exception is a result too (success false), with the line, the
/// message and the log, so the page can show what went wrong.
///
/// On a production org, or one that can't be checked, it runs only when
/// `confirmed` names that org (see `guard`); otherwise it returns
/// `SfError::Production` for the page to ask. The page passes the username as
/// `target`, which always means the same org, unlike an alias.
#[tauri::command]
pub async fn apex_run(
    state: State<'_, AppState>,
    target: String,
    code: String,
    confirmed: Option<String>,
) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let code = sf::check_apex(&code)?;
    let s = get_sf(&state).await?;
    let org = cancellable(&state.apex_cancel, org_class(&state, &s, &t)).await?;
    if !org.allows(&t, confirmed.as_deref()) {
        let confirm = org.key(&t);
        return Err(SfError::Production { org, confirm });
    }
    let file = TempFile::write("apex", "apex", &code)?;
    let flags = args(&["--target-org", &t, "--debug-level", "DETAIL", "--json"]);
    let mut a = args(&["apex", "run", "--file", &file.arg()]);
    a.extend(flags.iter().cloned());
    let mut shown = args(&["apex", "run", "--file", "script.apex"]);
    shown.extend(flags);

    let raw = cancellable(
        &state.apex_cancel,
        s.run_raw(&a, Duration::from_secs(10 * 60)),
    )
    .await;
    drop(file);
    let raw = raw?;
    let json = raw.json.as_ref();
    let found = if raw.ok {
        json.and_then(|v| v.get("result"))
    } else {
        // sf puts the compile problem or exception, and the log, in the error's data.
        json.and_then(|v| v.get("data"))
            .filter(|d| d.get("compiled").is_some())
    };
    let Some(found) = found else {
        return Err(raw.error());
    };
    let result = found.clone();
    Ok(Ran {
        command: sf::display_command("sf", &shown),
        ms: raw.ms,
        result,
    })
}

/// Asks the org what it is, once per session. An org that can't be asked (no
/// access to its Organization record, say) counts as production and isn't
/// remembered, so the next run asks again.
pub(crate) async fn org_class(state: &AppState, s: &Sf, target: &str) -> R<guard::OrgClass> {
    if let Some(known) = state.org_classes.lock().map_err(join_err)?.get(target) {
        return Ok(known.clone());
    }
    let a = args(&[
        "data",
        "query",
        "--query",
        guard::QUERY,
        "--target-org",
        target,
        "--json",
    ]);
    let org = match s.run_data(&a, QUICK).await {
        Ok(r) => guard::classify(&r.result),
        // sf ran but the org didn't answer; Apex will show the real problem.
        Err(SfError::Command { .. }) => guard::OrgClass::unverified(),
        Err(e) => return Err(e),
    };
    if org.org_id.is_some() {
        state
            .org_classes
            .lock()
            .map_err(join_err)?
            .insert(target.to_owned(), org.clone());
    }
    Ok(org)
}

#[tauri::command]
pub fn apex_cancel(state: State<'_, AppState>) -> R<()> {
    cancel(&state.apex_cancel)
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

    /// Parallel calls in the same microsecond each get their own file (a backup's
    /// exports used to collide on macOS with "File exists").
    #[test]
    fn temp_files_written_at_once_never_share_a_name() {
        let files: Vec<TempFile> = std::thread::scope(|sc| {
            let jobs: Vec<_> = (0..16)
                .map(|_| sc.spawn(|| TempFile::write("same", "txt", "x").unwrap()))
                .collect();
            jobs.into_iter().map(|j| j.join().unwrap()).collect()
        });
        let mut names: Vec<String> = files.iter().map(TempFile::arg).collect();
        names.sort();
        names.dedup();
        assert_eq!(names.len(), 16);
        let a = private_temp_dir("same").unwrap();
        let b = private_temp_dir("same").unwrap();
        assert_ne!(a, b);
        let _ = std::fs::remove_dir(a);
        let _ = std::fs::remove_dir(b);
    }

    #[test]
    fn names_downloaded_files() {
        let name = |n: &str, ext: &str, i: u32| download_file_name(n, ext, i);
        assert_eq!(
            name("Account 2026-11-30 14.05", "csv", 1),
            "Account 2026-11-30 14.05.csv"
        );
        assert_eq!(name("Account", "csv", 2), "Account (2).csv");
        assert_eq!(name("../../etc/passwd", "log", 1), "-..-etc-passwd.log");
        assert_eq!(name("..", "csv", 1), "sfdesk.csv");
        assert_eq!(name("a/b\\c:d", "json", 1), "a-b-c-d.json");
        assert_eq!(name("x.csv", "csv", 1), "x.csv");
        assert_eq!(name("", "log", 1), "sfdesk.log");
        assert_eq!(name(&"y".repeat(200), "csv", 1).len(), 84);
    }

    #[test]
    fn reads_only_png_pictures() {
        use base64::Engine;
        let b64 = |b: &[u8]| base64::engine::general_purpose::STANDARD.encode(b);
        let png = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR";
        assert_eq!(png_bytes(&b64(png)).unwrap(), png.to_vec());
        assert_eq!(
            png_bytes(&format!(" {}\n", b64(png))).unwrap(),
            png.to_vec()
        );
        assert!(png_bytes(&b64(b"<svg></svg>")).is_err());
        assert!(png_bytes("not base64!").is_err());
        assert!(png_bytes("").is_err());
    }

    #[test]
    fn opens_only_known_pages() {
        let path = |page: &str, record: Option<&str>| open_path(page, record).unwrap();
        assert_eq!(path("landing", None), None);
        assert_eq!(path("landing", Some("0015j00000ABCDeEAG")), None);
        assert_eq!(path("home", None).as_deref(), Some("lightning/page/home"));
        assert_eq!(
            path("home", Some("0015j00000ABCDeEAG")).as_deref(),
            Some("lightning/page/home")
        );
        assert_eq!(
            path("setup", Some("0015j00000ABCDeEAG")).as_deref(),
            Some("lightning/setup/SetupOneHome/home")
        );
        assert_eq!(
            path("health", None).as_deref(),
            Some("lightning/setup/HealthCheck/home")
        );
        assert_eq!(
            path("deploys", None).as_deref(),
            Some("lightning/setup/DeployStatus/home")
        );
        assert_eq!(
            path("sandboxes", None).as_deref(),
            Some("lightning/setup/DataManagementCreateTestInstance/home")
        );
        assert_eq!(
            path("record", Some("0015j00000ABCDeEAG")).as_deref(),
            Some("/0015j00000ABCDeEAG")
        );
        assert!(open_path("record", None).is_err());
        assert!(open_path("record", Some("lightning/setup/Users/home")).is_err());
        assert!(open_path("record", Some("/0015j00000ABCDeEAG")).is_err());
        assert!(open_path("record", Some("0015j00000ABCD?EAG")).is_err());
        assert!(open_path("record", Some("000000000000000AAA")).is_err());
        assert!(open_path("lightning/page/home", None).is_err());
    }

    #[test]
    fn asks_sf_for_the_link_only() {
        assert_eq!(
            link_args("acme-uat", "landing").unwrap().join(" "),
            "org open --target-org acme-uat --url-only --json"
        );
        assert_eq!(
            link_args("acme-qa", "home").unwrap().join(" "),
            "org open --target-org acme-qa --path lightning/page/home --url-only --json"
        );
        assert!(link_args("acme-uat", "record").is_err());
        assert!(link_args("acme-uat", "servlet/servlet.su").is_err());
    }

    #[test]
    fn keeps_the_login_link_from_the_window() {
        let answer = |url: &str| {
            Some(serde_json::json!({
                "status": 0,
                "result": {"orgId": "00D5j00000A1cmEEAR", "url": url, "username": "u@acme.com"},
                "warnings": ["This command will expose sensitive information"]
            }))
        };
        let once = "https://acme.my.salesforce.com/secur/frontdoor.jsp?otp=abc&cshc=x";
        let (link, result) = login_link(answer(once)).unwrap();
        assert_eq!(link, once);
        assert_eq!(
            result,
            serde_json::json!({"orgId": "00D5j00000A1cmEEAR", "username": "u@acme.com", "once": true})
        );

        // A link from an older sf holds the session, so it works more than once.
        let session = "https://acme.my.salesforce.com/secur/frontdoor.jsp?sid=00D!otp=";
        let (link, result) = login_link(answer(session)).unwrap();
        assert_eq!(link, session);
        assert_eq!(result["once"], false);
        assert!(!result.to_string().contains("frontdoor"));

        assert!(login_link(answer("")).is_err());
        assert!(login_link(answer("file:///etc/hosts")).is_err());
        assert!(login_link(Some(serde_json::json!({"status": 0}))).is_err());
        assert!(login_link(None).is_err());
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
