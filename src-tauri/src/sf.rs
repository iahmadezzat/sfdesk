//! Finding and running the Salesforce CLI.
//!
//! Rules this module enforces:
//! - `sf` is started with an argument list, never through a shell.
//! - Every argument that comes from the UI is validated before it is used.
//! - Secrets never go on the command line; they are written to stdin.
//! - Credentials are removed from the results of sf's own org and sign-in
//!   commands before they reach the UI. Data the person asked for (query rows,
//!   object and field lists, GraphQL responses, Apex results) is passed through
//!   as it is, so a field that happens to be called `url` or `password` stays.

use serde::Serialize;
use serde_json::Value;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

/// Keys that hold credentials in sf's org and sign-in results (`org list`,
/// `org display`, `org login`, `org open`, `org create scratch`). `url` is the
/// sign-in link `org open` returns, which carries a session.
const SECRET_KEYS: &[&str] = &[
    "accessToken",
    "refreshToken",
    "clientSecret",
    "sfdxAuthUrl",
    "password",
    "privateKey",
    "url",
];

#[derive(Debug, thiserror::Error)]
pub enum SfError {
    #[error("The Salesforce CLI was not found on this computer.")]
    NotFound,
    #[error("{0}")]
    Invalid(String),
    #[error("{message}")]
    Command {
        message: String,
        name: Option<String>,
    },
    /// One of sfDesk's own requests failed (see `net`). `message` says what to
    /// do; `detail` is the technical text, which the window keeps folded away.
    #[error("{message}")]
    Network { message: String, detail: String },
    #[error("The command took too long and was stopped.")]
    Timeout,
    #[error("Cancelled.")]
    Cancelled,
    #[error("Could not run the Salesforce CLI: {0}")]
    Io(#[from] std::io::Error),
    /// Apex was about to run on a production org (or one that couldn't be
    /// checked) that the person hasn't confirmed. The page asks, then runs
    /// again with `confirm`.
    #[error("{}", production_message(.org))]
    Production {
        org: crate::guard::OrgClass,
        confirm: String,
    },
    /// The port browser sign-ins wait on is taken. `holder` is what holds it,
    /// when sfDesk could tell.
    #[error("{}", crate::login_port::busy_message(*.port, .holder.as_ref()))]
    PortBusy {
        port: u16,
        holder: Option<crate::login_port::Holder>,
    },
}

fn production_message(org: &crate::guard::OrgClass) -> &'static str {
    if org.org_id.is_some() {
        "This is a production org. Apex runs for real there."
    } else {
        "sfDesk couldn't check what kind of org this is, so it treats it as production."
    }
}

impl Serialize for SfError {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut st = s.serialize_struct("SfError", 4)?;
        let kind = match self {
            SfError::NotFound => "notFound",
            SfError::Invalid(_) => "invalid",
            SfError::Command { .. } => "command",
            SfError::Network { .. } => "network",
            SfError::Timeout => "timeout",
            SfError::Cancelled => "cancelled",
            SfError::Io(_) => "io",
            SfError::Production { .. } => "production",
            SfError::PortBusy { .. } => "portBusy",
        };
        st.serialize_field("kind", kind)?;
        st.serialize_field("message", &self.to_string())?;
        let name = match self {
            SfError::Command { name, .. } => name.clone(),
            _ => None,
        };
        st.serialize_field("name", &name)?;
        if let SfError::Network { detail, .. } = self {
            st.serialize_field("detail", detail)?;
        }
        if let SfError::Production { org, confirm } = self {
            st.serialize_field(
                "production",
                &serde_json::json!({
                    "confirm": confirm,
                    "orgId": org.org_id,
                    "orgName": org.name,
                    "edition": org.edition,
                }),
            )?;
        }
        if let SfError::PortBusy { port, holder } = self {
            st.serialize_field(
                "portBusy",
                &serde_json::json!({ "port": port, "holder": holder }),
            )?;
        }
        st.end()
    }
}

/// What one command did: the command line as people would type it, how long it
/// took, and the cleaned JSON result.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Ran {
    pub command: String,
    pub ms: u64,
    pub result: Value,
}

/// `std::fs::canonicalize`, without the `\\?\` prefix Windows adds.
///
/// cmd.exe, which runs `sf.cmd`, can't start in a `\\?\C:\...` folder: it
/// falls back to C:\Windows. Every path sfDesk resolves goes through here, so
/// paths compared with each other always have the same form.
pub fn real_path(p: &Path) -> std::io::Result<PathBuf> {
    let real = std::fs::canonicalize(p)?;
    if cfg!(windows) {
        if let Some(plain) = strip_verbatim(&real.to_string_lossy()) {
            return Ok(PathBuf::from(plain));
        }
    }
    Ok(real)
}

/// `\\?\C:\x` becomes `C:\x` and `\\?\UNC\server\share` becomes
/// `\\server\share`, when the result still means the same file: short
/// enough for the old limit, and no part that Windows would trim (a trailing
/// dot or space) or treat as a device name.
pub fn strip_verbatim(s: &str) -> Option<String> {
    let (plain, rest) = if let Some(r) = s.strip_prefix(r"\\?\UNC\") {
        (format!(r"\\{r}"), r)
    } else {
        let r = s.strip_prefix(r"\\?\")?;
        let b = r.as_bytes();
        if b.len() < 3 || !b[0].is_ascii_alphabetic() || b[1] != b':' || b[2] != b'\\' {
            return None;
        }
        (r.to_string(), &r[3..])
    };
    if plain.len() >= 260 {
        return None;
    }
    const DEVICES: [&str; 22] = [
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
        "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ];
    for part in rest.split('\\').filter(|x| !x.is_empty()) {
        let stem = part.split('.').next().unwrap_or("").trim_end();
        if part.ends_with('.')
            || part.ends_with(' ')
            || part == ".."
            || DEVICES.iter().any(|d| d.eq_ignore_ascii_case(stem))
        {
            return None;
        }
    }
    Some(plain)
}

/// A located `sf` executable plus the PATH its child processes should see.
#[derive(Debug, Clone)]
pub struct Sf {
    pub path: PathBuf,
    pub env_path: Option<OsString>,
}

impl Sf {
    /// True when `sf` was installed with npm rather than Salesforce's installer.
    /// `sf update` does not work for npm installs.
    pub fn is_npm_install(&self) -> bool {
        let real = real_path(&self.path).unwrap_or_else(|_| self.path.clone());
        let s = real.to_string_lossy().replace('\\', "/");
        s.contains("/node_modules/") || s.contains("/npm/")
    }

    /// Runs one of sf's org or sign-in commands. Credentials are removed from
    /// the result (see `scrub`).
    pub async fn run(&self, args: &[String], timeout: Duration) -> Result<Ran, SfError> {
        self.run_json(args, None, timeout, Output::Org).await
    }

    /// Runs a command that returns the org's data or metadata (`data query`,
    /// `sobject list`, `sobject describe`). The result is passed through as it
    /// is: it is what the person asked to see, and sf puts no credentials in it.
    pub async fn run_data(&self, args: &[String], timeout: Duration) -> Result<Ran, SfError> {
        self.run_json(args, None, timeout, Output::Data).await
    }

    /// `run_data` in a project folder, for commands that read its sfdx-project.json.
    pub async fn run_data_in(
        &self,
        args: &[String],
        cwd: &Path,
        timeout: Duration,
    ) -> Result<Ran, SfError> {
        self.run_json_in(args, None, Some(cwd), timeout, Output::Data)
            .await
    }

    /// Runs sf and returns its parsed JSON whether or not the command succeeded,
    /// for commands that put useful results in a failure (a GraphQL error
    /// response, an Apex compile error). The JSON is not cleaned, so this is
    /// for data commands, or for results that stay in the core.
    pub async fn run_raw(&self, args: &[String], timeout: Duration) -> Result<RawRun, SfError> {
        self.run_raw_opt(args, None, timeout).await
    }

    /// `run_raw` in a project folder (deploy and retrieve read its sfdx-project.json).
    pub async fn run_raw_in(
        &self,
        args: &[String],
        cwd: &Path,
        timeout: Duration,
    ) -> Result<RawRun, SfError> {
        self.run_raw_opt(args, Some(cwd), timeout).await
    }

    async fn run_raw_opt(
        &self,
        args: &[String],
        cwd: Option<&Path>,
        timeout: Duration,
    ) -> Result<RawRun, SfError> {
        let out = exec_in(&self.path, args, None, cwd, self.env_path.as_ref(), timeout).await?;
        let json = parse_json(&out.stdout);
        let ok = out.status_ok
            && json
                .as_ref()
                .map(|v| v.get("status").and_then(Value::as_i64).unwrap_or(0) == 0)
                .unwrap_or(true);
        Ok(RawRun {
            ms: out.ms,
            json,
            ok,
            stderr: out.stderr,
        })
    }

    async fn run_json(
        &self,
        args: &[String],
        stdin: Option<&str>,
        timeout: Duration,
        output: Output,
    ) -> Result<Ran, SfError> {
        self.run_json_in(args, stdin, None, timeout, output).await
    }

    async fn run_json_in(
        &self,
        args: &[String],
        stdin: Option<&str>,
        cwd: Option<&Path>,
        timeout: Duration,
        output: Output,
    ) -> Result<Ran, SfError> {
        let out = exec_in(
            &self.path,
            args,
            stdin,
            cwd,
            self.env_path.as_ref(),
            timeout,
        )
        .await?;
        let mut command = display_command("sf", args);
        if stdin.is_some() {
            command.push_str("   (secret sent through stdin)");
        }
        let parsed = parse_json(&out.stdout);
        let success = out.status_ok
            && parsed
                .as_ref()
                .map(|v| v.get("status").and_then(Value::as_i64).unwrap_or(0) == 0)
                .unwrap_or(true);
        if !success {
            return Err(command_error(parsed.as_ref(), &out.stderr));
        }
        Ok(Ran {
            command,
            ms: out.ms,
            result: result_of(parsed, output),
        })
    }
}

/// What a command returns: sf's own org and sign-in details, which may hold
/// credentials, or the org's data, which is passed through as it is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Output {
    Org,
    Data,
}

/// The `result` of sf's JSON output, with credentials removed from org results.
pub fn result_of(parsed: Option<Value>, output: Output) -> Value {
    let mut result = match parsed {
        Some(v) => v.get("result").cloned().unwrap_or(v),
        None => Value::Null,
    };
    if output == Output::Org {
        scrub(&mut result);
    }
    result
}

/// What `Sf::run_raw` saw.
pub struct RawRun {
    pub ms: u64,
    pub json: Option<Value>,
    pub ok: bool,
    pub stderr: String,
}

impl RawRun {
    /// The error sf reported, for when the JSON holds nothing more useful.
    pub fn error(&self) -> SfError {
        command_error(self.json.as_ref(), &self.stderr)
    }
}

pub struct ExecOut {
    pub status_ok: bool,
    pub stdout: String,
    pub stderr: String,
    pub ms: u64,
}

/// Runs a program with an argument list (no shell), optional stdin and a timeout.
pub async fn exec(
    program: &Path,
    args: &[String],
    stdin: Option<&str>,
    env_path: Option<&OsString>,
    timeout: Duration,
) -> Result<ExecOut, SfError> {
    exec_in(program, args, stdin, None, env_path, timeout).await
}

/// `exec` in a working folder, for commands that read the project they run in
/// (Code Analyzer, packaging).
pub async fn exec_in(
    program: &Path,
    args: &[String],
    stdin: Option<&str>,
    cwd: Option<&Path>,
    env_path: Option<&OsString>,
    timeout: Duration,
) -> Result<ExecOut, SfError> {
    let mut cmd = Command::new(program);
    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }
    cmd.args(args)
        .env("SF_DISABLE_AUTOUPDATE", "true")
        .env("SF_AUTOUPDATE_DISABLE", "true")
        .env("SF_USE_PROGRESS_BAR", "false")
        .env("NO_COLOR", "1")
        .env("FORCE_COLOR", "0")
        .stdin(if stdin.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(p) = env_path {
        cmd.env("PATH", p);
    }
    #[cfg(unix)]
    {
        // Its own process group, so a run that is stopped can be stopped whole
        // (see `Tree`).
        cmd.process_group(0).kill_on_drop(true);
    }
    #[cfg(windows)]
    {
        // CREATE_NO_WINDOW: don't flash a console window for each command.
        // No kill_on_drop: `Tree` ends cmd.exe together with what it started,
        // and taskkill can only find those while cmd.exe is still running.
        cmd.creation_flags(0x0800_0000);
    }
    let started = Instant::now();
    let mut child = cmd.spawn()?;
    let mut tree = Tree(child.id());
    if let Some(input) = stdin {
        if let Some(mut pipe) = child.stdin.take() {
            pipe.write_all(input.as_bytes()).await?;
            pipe.shutdown().await?;
        }
    }
    let output = tokio::time::timeout(timeout, child.wait_with_output())
        .await
        .map_err(|_| SfError::Timeout)??;
    // It ended on its own, so there is nothing left to stop.
    tree.0 = None;
    Ok(ExecOut {
        status_ok: output.status.success(),
        stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
        ms: started.elapsed().as_millis() as u64,
    })
}

/// The processes of one run, stopped together when the run is dropped before it
/// ends (cancelled, or timed out).
///
/// Stopping only the process sfDesk started isn't enough: the installer's `sf`
/// is a shell script that starts node without `exec`, and on Windows `sf.cmd`
/// runs under cmd.exe. node kept running, and a cancelled browser sign-in held
/// port 1717 until sf gave up on it, so the next sign-in failed with "Cannot
/// start the OAuth redirect server on port 1717".
struct Tree(Option<u32>);

impl Drop for Tree {
    fn drop(&mut self) {
        if let Some(pid) = self.0.take() {
            kill_tree(pid);
        }
    }
}

/// sf runs in its own process group, whose id is its pid.
#[cfg(unix)]
fn kill_tree(pid: u32) {
    if let Ok(group) = libc::pid_t::try_from(pid) {
        // SAFETY: killpg only sends a signal; a group that has already gone is an error we ignore.
        unsafe {
            libc::killpg(group, libc::SIGKILL);
        }
    }
}

/// taskkill /T follows the parent links from cmd.exe down. It runs on its own
/// thread so a cancel doesn't wait for it.
#[cfg(windows)]
fn kill_tree(pid: u32) {
    use std::os::windows::process::CommandExt;
    let system = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    let taskkill = PathBuf::from(system).join("System32").join("taskkill.exe");
    std::thread::spawn(move || {
        let _ = std::process::Command::new(taskkill)
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(0x0800_0000)
            .status();
    });
}

/// `--json` output can be preceded by warnings on some installs; parse from the first `{`.
pub fn parse_json(stdout: &str) -> Option<Value> {
    let start = stdout.find('{')?;
    serde_json::from_str(stdout[start..].trim()).ok()
}

fn command_error(parsed: Option<&Value>, stderr: &str) -> SfError {
    if let Some(v) = parsed {
        let message = v
            .get("message")
            .and_then(Value::as_str)
            .map(str::to_owned)
            .unwrap_or_else(|| "The command failed.".to_owned());
        let name = v.get("name").and_then(Value::as_str).map(str::to_owned);
        return SfError::Command { message, name };
    }
    let line = stderr
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("The command failed.");
    SfError::Command {
        message: line.to_owned(),
        name: None,
    }
}

/// Removes credentials anywhere in an org or sign-in result: the fields that
/// hold them, and any text that is one (an access token, a `force://` sign-in
/// URL, a front-door link with a session), whatever field it is in. Not for
/// query or other data results, where these names can be ordinary fields.
pub fn scrub(v: &mut Value) {
    match v {
        Value::Object(map) => {
            // Keep the fact that an org signs in with JWT, without the key path.
            if map.contains_key("privateKey") {
                map.insert("usesJwt".into(), Value::Bool(true));
            }
            map.retain(|k, v| !SECRET_KEYS.contains(&k.as_str()) && !is_secret(v));
            for child in map.values_mut() {
                scrub(child);
            }
        }
        Value::Array(items) => {
            items.retain(|v| !is_secret(v));
            items.iter_mut().for_each(scrub);
        }
        _ => {}
    }
}

/// Text that is a credential on its own.
fn is_secret(v: &Value) -> bool {
    let Some(s) = v.as_str() else {
        return false;
    };
    let s = s.trim();
    let lower = s.to_ascii_lowercase();
    // An access token: the org ID, "!", then the session part.
    let token = s.len() > 40
        && s.starts_with("00D")
        && s.split_once('!').is_some_and(|(org, rest)| {
            (15..=18).contains(&org.len())
                && org.chars().all(|c| c.is_ascii_alphanumeric())
                && rest
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || ".!_-".contains(c))
        });
    token
        || lower.starts_with("force://")
        || (lower.contains("frontdoor.jsp") && (lower.contains("sid=") || lower.contains("otp=")))
}

/// The command line as a person would type it, for the "Show sf commands" setting.
pub fn display_command(program: &str, args: &[String]) -> String {
    let mut s = program.to_owned();
    for a in args {
        s.push(' ');
        // Quoted when a shell would split it or read it as syntax, like a rule
        // selector's parentheses or a glob.
        if a.is_empty()
            || a.chars()
                .any(|c| c.is_whitespace() || "\"'()<>|&;*?$`!#{}[]".contains(c))
        {
            push_double_quoted(&mut s, a);
        } else {
            s.push_str(a);
        }
    }
    s
}

/// `a` in double quotes the way bash and zsh read it back: `"`, `$` and `` ` ``
/// get a backslash, and so does a backslash that would otherwise escape one of
/// them or the closing quote. Other backslashes, like the ones in a Windows
/// path, stay as they are. The UI's `shellArg` (src/lib/shell.ts) matches this.
fn push_double_quoted(s: &mut String, a: &str) {
    let slashes = |s: &mut String, n: usize| s.push_str(&"\\".repeat(n));
    s.push('"');
    let mut run = 0;
    for c in a.chars() {
        match c {
            '\\' => {
                run += 1;
                continue;
            }
            '"' | '$' | '`' => {
                slashes(s, run * 2 + 1);
                s.push(c);
            }
            _ => {
                slashes(s, run);
                s.push(c);
            }
        }
        run = 0;
    }
    slashes(s, run * 2);
    s.push('"');
}

// ---------------------------------------------------------------------------
// Validation of values that come from the UI
// ---------------------------------------------------------------------------

/// Spaces may go inside a connection name but not at either end. sf takes
/// aliases with spaces (`sf alias set` only warns), and people make them in
/// Terminal or VS Code, like "Acme UAT". A name always reaches sf as one
/// argument of its own, never through a shell, and on Windows Rust quotes it
/// for sf.cmd, so a space can't split it into two.
fn spaces_inside(v: &str) -> bool {
    !v.starts_with(' ') && !v.ends_with(' ')
}

/// Aliases: letters, digits, dot, dash, underscore and spaces inside, not
/// starting with a dash.
pub fn check_alias(a: &str) -> Result<String, SfError> {
    let ok = !a.is_empty()
        && a.len() <= 80
        && !a.starts_with('-')
        && spaces_inside(a)
        && a.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ' '));
    if ok {
        Ok(a.to_owned())
    } else {
        Err(SfError::Invalid(
            "Use only letters, numbers, spaces, dots, dashes and underscores in a connection name."
                .into(),
        ))
    }
}

/// A target org is an alias or a Salesforce username (which looks like an email).
/// Aliases made outside sfDesk can also hold `:` and `/`: people paste the org's
/// URL as its name, like "https://acme--uat.sandbox.lightning.force.com/". Neither
/// is special to a shell or to cmd.exe, and a target never becomes part of a file
/// path (backup folders and saved files clean their names), so sf gets it as is.
/// Names sfDesk makes go through `check_alias` and stay without them.
pub fn check_target(t: &str) -> Result<String, SfError> {
    let ok = !t.is_empty()
        && t.len() <= 255
        && !t.starts_with('-')
        && spaces_inside(t)
        && t.chars().all(|c| {
            c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '@' | '+' | ' ' | ':' | '/')
        });
    if ok {
        Ok(t.to_owned())
    } else {
        Err(SfError::Invalid(
            "That connection name or username isn't valid.".into(),
        ))
    }
}

/// Editions a scratch org can be created as (the values `sf org create scratch --edition` takes).
pub const EDITIONS: &[&str] = &[
    "developer",
    "enterprise",
    "group",
    "professional",
    "partner-developer",
    "partner-enterprise",
    "partner-group",
    "partner-professional",
];

/// Largest scratch org definition sfDesk will write for sf. Real ones are a few KB.
const MAX_DEFINITION: usize = 64 * 1024;

/// A scratch org definition, built in the app or read from a file the person chose.
/// It must be a JSON object; the edition must be a known one and features plain names
/// (optionally with a number, like `MaxCustomLabels:5000`). Returns the JSON to write.
pub fn check_definition(def: &Value) -> Result<String, SfError> {
    let bad = |m: &str| SfError::Invalid(m.to_owned());
    let obj = def
        .as_object()
        .ok_or_else(|| bad("The scratch org definition must be a JSON object."))?;
    if let Some(e) = obj.get("edition") {
        let e = e
            .as_str()
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase()
            .replace(' ', "-");
        if !EDITIONS.contains(&e.as_str()) {
            return Err(bad("That edition isn't one a scratch org can use."));
        }
    }
    if let Some(f) = obj.get("features") {
        let list = f
            .as_array()
            .ok_or_else(|| bad("Features must be a list of names."))?;
        for item in list {
            let name = item.as_str().unwrap_or_default();
            let (base, qty) = name.split_once(':').unwrap_or((name, ""));
            let ok = !base.is_empty()
                && base.len() <= 80
                && base.chars().next().is_some_and(|c| c.is_ascii_alphabetic())
                && base.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
                && (qty.is_empty() == !name.contains(':'))
                && qty.len() <= 9
                && qty.chars().all(|c| c.is_ascii_digit());
            if !ok {
                return Err(SfError::Invalid(format!(
                    "\"{name}\" isn't a valid scratch org feature name."
                )));
            }
        }
    }
    let text = serde_json::to_string_pretty(def).map_err(|e| bad(&e.to_string()))?;
    if text.len() > MAX_DEFINITION {
        return Err(bad("That definition file is too large."));
    }
    Ok(text)
}

/// Longest SOQL query Salesforce accepts.
const MAX_SOQL: usize = 100_000;

/// A query from the Query page, as one line. It must be a single SOQL SELECT
/// statement: sf sends it to Salesforce's query API, which only reads data.
/// `//` comments outside quoted values go (to the end of their line), as
/// Salesforce has none in SOQL. Line breaks and runs of spaces outside quoted
/// values become one space, so the query can be shown as the command a person
/// would type.
pub fn check_soql(q: &str) -> Result<String, SfError> {
    let bad = |m: &str| Err(SfError::Invalid(m.to_owned()));
    let mut out = String::with_capacity(q.len());
    let mut quoted = false;
    let mut escaped = false;
    let mut space = false;
    let mut chars = q.trim().chars().peekable();
    while let Some(c) = chars.next() {
        if quoted {
            out.push(if c.is_control() { ' ' } else { c });
            if escaped {
                escaped = false;
            } else if c == '\\' {
                escaped = true;
            } else if c == '\'' {
                quoted = false;
            }
        } else if c == '/' && chars.peek() == Some(&'/') {
            while chars.next_if(|&n| n != '\n').is_some() {}
            space = true;
        } else if c.is_whitespace() || c.is_control() {
            space = true;
        } else {
            if space && !out.is_empty() {
                out.push(' ');
            }
            space = false;
            if c == '\'' {
                quoted = true;
            }
            out.push(c);
        }
    }
    if out.is_empty() {
        return bad("Type a query first.");
    }
    if out.len() > MAX_SOQL {
        return bad("That query is too long. Salesforce allows up to 100,000 characters.");
    }
    let select = out
        .get(..6)
        .is_some_and(|h| h.eq_ignore_ascii_case("select"))
        && out[6..].starts_with(' ');
    if !select {
        return bad("Start the query with SELECT. The Query page only reads data.");
    }
    Ok(out)
}

/// An object's API name, such as Account, ApexClass or ns__Invoice__c.
pub fn check_api_name(n: &str) -> Result<String, SfError> {
    let ok = !n.is_empty()
        && n.len() <= 80
        && n.starts_with(|c: char| c.is_ascii_alphabetic())
        && n.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
    if ok {
        Ok(n.to_owned())
    } else {
        Err(SfError::Invalid(format!("\"{n}\" isn't an object name.")))
    }
}

/// The parts of `sf sobject describe` that Query autocomplete, the record viewer
/// and the schema browser use. A full describe can be several hundred KB because
/// of picklist values and URLs.
pub fn slim_describe(v: &Value) -> Value {
    let pick = |from: &Value, keys: &[&str]| {
        let mut m = serde_json::Map::new();
        for k in keys {
            if let Some(x) = from.get(*k) {
                m.insert((*k).to_owned(), x.clone());
            }
        }
        m
    };
    let list = |key: &str| {
        v.get(key)
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
    };
    let mut out = pick(
        v,
        &[
            "name",
            "label",
            "labelPlural",
            "queryable",
            "custom",
            "keyPrefix",
            "createable",
            "updateable",
            "deletable",
            "customSetting",
        ],
    );
    let fields: Vec<Value> = list("fields")
        .iter()
        .map(|f| {
            let mut m = pick(
                f,
                &[
                    "name",
                    "label",
                    "type",
                    "relationshipName",
                    "referenceTo",
                    "custom",
                    "length",
                    "precision",
                    "scale",
                    "nillable",
                    "createable",
                    "updateable",
                    "unique",
                    "externalId",
                    "calculated",
                    "calculatedFormula",
                    "nameField",
                    "defaultedOnCreate",
                    "inlineHelpText",
                    "restrictedPicklist",
                    "dependentPicklist",
                    "cascadeDelete",
                    "relationshipOrder",
                    "autoNumber",
                    "extraTypeInfo",
                    "controllerName",
                    "digits",
                    "defaultValueFormula",
                ],
            );
            // A plain default, like a checkbox that starts checked. Picklist defaults are below.
            if let Some(d) = f
                .get("defaultValue")
                .filter(|d| d.is_string() || d.is_number() || d.is_boolean())
            {
                m.insert("defaultValue".into(), d.clone());
            }
            // Drop what's empty, to keep the payload small. A relationship order of 0 is
            // the first master of a master-detail field, so it stays.
            m.retain(|k, x| {
                !(x.is_null()
                    || x == &Value::Bool(false)
                    || x.as_str() == Some("")
                    || (x.as_f64() == Some(0.0) && k != "relationshipOrder"))
            });
            // Active picklist values, for autocomplete in WHERE clauses.
            let values: Vec<Value> = f
                .get("picklistValues")
                .and_then(Value::as_array)
                .map(|vals| {
                    vals.iter()
                        .filter(|p| p.get("active").and_then(Value::as_bool).unwrap_or(true))
                        .filter_map(|p| p.get("value").filter(|x| x.is_string()).cloned())
                        .take(500)
                        .collect()
                })
                .unwrap_or_default();
            if !values.is_empty() {
                m.insert("picklistValues".into(), Value::Array(values));
            }
            // Labels where they differ from the values, for the record viewer.
            let labels: serde_json::Map<String, Value> = f
                .get("picklistValues")
                .and_then(Value::as_array)
                .map(|vals| {
                    vals.iter()
                        .filter(|p| p.get("active").and_then(Value::as_bool).unwrap_or(true))
                        .filter_map(|p| {
                            let v = p.get("value")?.as_str()?;
                            let l = p.get("label")?.as_str()?;
                            (v != l).then(|| (v.to_owned(), Value::String(l.to_owned())))
                        })
                        .take(500)
                        .collect()
                })
                .unwrap_or_default();
            if !labels.is_empty() {
                m.insert("picklistLabels".into(), Value::Object(labels));
            }
            // The value a new record starts with, for the schema browser.
            let default = f
                .get("picklistValues")
                .and_then(Value::as_array)
                .and_then(|vals| {
                    vals.iter().find(|p| {
                        p.get("defaultValue").and_then(Value::as_bool) == Some(true)
                            && p.get("active").and_then(Value::as_bool).unwrap_or(true)
                    })
                })
                .and_then(|p| p.get("value"))
                .filter(|x| x.is_string());
            if let Some(d) = default {
                m.insert("picklistDefault".into(), d.clone());
            }
            Value::Object(m)
        })
        .collect();
    out.insert("fields".into(), Value::Array(fields));
    // Child relationships, for subqueries like (SELECT Id FROM Contacts).
    let children: Vec<Value> = list("childRelationships")
        .iter()
        .filter(|c| c.get("relationshipName").is_some_and(Value::is_string))
        .map(|c| {
            let mut m = pick(
                c,
                &[
                    "relationshipName",
                    "childSObject",
                    "field",
                    "cascadeDelete",
                    "restrictedDelete",
                ],
            );
            m.retain(|_, x| x != &Value::Bool(false));
            Value::Object(m)
        })
        .collect();
    if !children.is_empty() {
        out.insert("childRelationships".into(), Value::Array(children));
    }
    // Record types, without the Master one every object has, for the schema browser.
    let types: Vec<Value> = list("recordTypeInfos")
        .iter()
        .filter(|r| r.get("master").and_then(Value::as_bool) != Some(true))
        .filter(|r| r.get("developerName").is_some_and(Value::is_string))
        .take(500)
        .map(|r| {
            let mut m = pick(
                r,
                &[
                    "name",
                    "developerName",
                    "recordTypeId",
                    "active",
                    "defaultRecordTypeMapping",
                ],
            );
            m.retain(|_, x| !(x.is_null() || x == &Value::Bool(false)));
            Value::Object(m)
        })
        .collect();
    if !types.is_empty() {
        out.insert("recordTypeInfos".into(), Value::Array(types));
    }
    Value::Object(out)
}

/// Longest GraphQL document or Apex script sfDesk passes to sf.
const MAX_SCRIPT: usize = 1_000_000;

/// A GraphQL document from the GraphQL page. It may hold queries and fragments
/// but no mutation or subscription: the page only reads data.
pub fn check_graphql(q: &str) -> Result<String, SfError> {
    let bad = |m: &str| Err(SfError::Invalid(m.to_owned()));
    let q = q.trim();
    if q.is_empty() {
        return bad("Type a query first.");
    }
    if q.len() > MAX_SCRIPT {
        return bad("That query is too long.");
    }
    if q.contains('\0') {
        return bad("The query has a character sf can't take.");
    }
    if let Some(op) = graphql_write_operation(q) {
        return Err(SfError::Invalid(format!(
            "The GraphQL page only reads data, so it doesn't run a {op}."
        )));
    }
    Ok(q.to_owned())
}

/// "mutation" or "subscription" if the document defines one, looking only at
/// top-level keywords (outside braces, parentheses, strings and comments).
pub fn graphql_write_operation(q: &str) -> Option<&'static str> {
    let c: Vec<char> = q.chars().collect();
    let (mut i, mut braces, mut parens) = (0usize, 0usize, 0usize);
    while i < c.len() {
        match c[i] {
            '#' => {
                while i < c.len() && c[i] != '\n' {
                    i += 1;
                }
            }
            '"' if c.get(i + 1) == Some(&'"') && c.get(i + 2) == Some(&'"') => {
                i += 3;
                while i < c.len()
                    && !(c[i] == '"' && c.get(i + 1) == Some(&'"') && c.get(i + 2) == Some(&'"'))
                {
                    i += if c[i] == '\\' { 2 } else { 1 };
                }
                i += 2;
            }
            '"' => {
                i += 1;
                while i < c.len() && c[i] != '"' && c[i] != '\n' {
                    i += if c[i] == '\\' { 2 } else { 1 };
                }
            }
            '{' => braces += 1,
            '}' => braces = braces.saturating_sub(1),
            '(' => parens += 1,
            ')' => parens = parens.saturating_sub(1),
            ch if ch.is_ascii_alphabetic() || ch == '_' => {
                let start = i;
                while i < c.len() && (c[i].is_ascii_alphanumeric() || c[i] == '_') {
                    i += 1;
                }
                if braces == 0 && parens == 0 {
                    let word: String = c[start..i].iter().collect();
                    match word.as_str() {
                        "mutation" => return Some("mutation"),
                        "subscription" => return Some("subscription"),
                        _ => {}
                    }
                }
                continue;
            }
            _ => {}
        }
        i += 1;
    }
    None
}

/// The text to write for `sf api request graphql --body <file>`. sf builds the JSON
/// request by pasting the file between quotes, escaping only `"` and line breaks
/// (as written on this OS). So backslashes and other control characters are escaped
/// here, and every line break is written the way this OS writes it.
pub fn graphql_body(q: &str) -> String {
    let eol = if cfg!(windows) { "\r\n" } else { "\n" };
    let q = q.replace("\r\n", "\n").replace('\r', "\n");
    let mut out = String::with_capacity(q.len() + 16);
    for ch in q.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str(eol),
            c if c.is_control() => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out
}

/// An anonymous Apex script.
pub fn check_apex(code: &str) -> Result<String, SfError> {
    let bad = |m: &str| Err(SfError::Invalid(m.to_owned()));
    if code.trim().is_empty() {
        return bad("Type some Apex first.");
    }
    if code.len() > MAX_SCRIPT {
        return bad("That script is too long.");
    }
    if code.contains('\0') {
        return bad("The script has a character sf can't take.");
    }
    Ok(code.to_owned())
}

/// Sign-in URLs must be https and point at a Salesforce domain.
pub fn check_instance_url(u: &str) -> Result<String, SfError> {
    const SUFFIXES: &[&str] = &[
        ".salesforce.com",
        ".force.com",
        ".salesforce.mil",
        ".cloudforce.com",
        ".sfcrmproducts.cn",
    ];
    let bad = || {
        SfError::Invalid("Use an https:// address on a Salesforce domain, such as https://yourcompany.my.salesforce.com".into())
    };
    let rest = u.strip_prefix("https://").ok_or_else(bad)?;
    let host = rest.trim_end_matches('/');
    let host_ok = !host.is_empty()
        && host.len() <= 253
        && host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
        && SUFFIXES
            .iter()
            .any(|s| host.to_ascii_lowercase().ends_with(s));
    if host_ok {
        Ok(format!("https://{}", host.to_ascii_lowercase()))
    } else {
        Err(bad())
    }
}

// ---------------------------------------------------------------------------
// Finding sf
// ---------------------------------------------------------------------------

/// Apps opened from Finder don't inherit the Terminal's PATH, so on macOS and
/// Linux we ask the user's login shell for it (with a short timeout).
#[cfg(unix)]
pub fn login_shell_path() -> Option<OsString> {
    use std::process::Command as StdCommand;
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    let mut child = StdCommand::new(shell)
        .args(["-ilc", "printf '\\n__SFDESK_PATH__%s' \"$PATH\""])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let deadline = Instant::now() + Duration::from_secs(4);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(50)),
            _ => {
                let _ = child.kill();
                return None;
            }
        }
    }
    let out = child.wait_with_output().ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    let p = text.rsplit("__SFDESK_PATH__").next()?.trim();
    if p.is_empty() {
        None
    } else {
        Some(OsString::from(p))
    }
}

#[cfg(not(unix))]
pub fn login_shell_path() -> Option<OsString> {
    None
}

fn home() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
}

/// Folders where sf is commonly installed, added to the search PATH.
fn extra_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    #[cfg(unix)]
    {
        dirs.extend(
            [
                "/usr/local/bin",
                "/opt/homebrew/bin",
                "/usr/local/lib/sf/bin",
                "/usr/bin",
            ]
            .iter()
            .map(PathBuf::from),
        );
        if let Some(h) = home() {
            for rel in [
                ".npm-global/bin",
                ".volta/bin",
                ".local/bin",
                ".local/share/sf/client/bin",
            ] {
                dirs.push(h.join(rel));
            }
            if let Ok(entries) = std::fs::read_dir(h.join(".nvm/versions/node")) {
                for e in entries.flatten() {
                    dirs.push(e.path().join("bin"));
                }
            }
        }
    }
    #[cfg(windows)]
    {
        for var in ["ProgramFiles", "ProgramFiles(x86)"] {
            if let Some(p) = std::env::var_os(var) {
                dirs.push(PathBuf::from(p).join("sf").join("bin"));
            }
        }
        if let Some(p) = std::env::var_os("LOCALAPPDATA") {
            dirs.push(PathBuf::from(p).join("sf").join("bin"));
        }
        if let Some(p) = std::env::var_os("APPDATA") {
            dirs.push(PathBuf::from(p).join("npm"));
        }
    }
    dirs
}

/// The PATH used to look for sf and to run it: the login shell's PATH (or the
/// app's own), plus common install folders.
pub fn search_path() -> OsString {
    let mut parts: Vec<PathBuf> = Vec::new();
    if let Some(p) = login_shell_path() {
        parts.extend(std::env::split_paths(&p));
    }
    if let Some(p) = std::env::var_os("PATH") {
        parts.extend(std::env::split_paths(&p));
    }
    parts.extend(extra_dirs());
    let mut seen = std::collections::HashSet::new();
    parts.retain(|p| seen.insert(p.clone()));
    std::env::join_paths(parts).unwrap_or_default()
}

/// Finds sf: a path the user picked wins, otherwise search the PATH.
pub fn locate(user_path: Option<&str>) -> Result<Sf, SfError> {
    let env_path = search_path();
    if let Some(p) = user_path {
        let pb = PathBuf::from(p);
        if is_sf_file(&pb) {
            return Ok(Sf {
                path: pb,
                env_path: Some(env_path),
            });
        }
    }
    let cwd = std::env::temp_dir();
    match which::which_in("sf", Some(&env_path), cwd) {
        Ok(path) => Ok(Sf {
            path,
            env_path: Some(env_path),
        }),
        Err(_) => Err(SfError::NotFound),
    }
}

/// A file the user picked must exist and be called sf, sf.cmd or sf.exe.
pub fn is_sf_file(p: &Path) -> bool {
    let name = p
        .file_name()
        .map(|n| n.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    p.is_file() && matches!(name.as_str(), "sf" | "sf.cmd" | "sf.exe")
}

#[cfg(test)]
mod tests {

    #[test]
    fn drops_the_windows_verbatim_prefix_when_it_is_safe() {
        assert_eq!(
            strip_verbatim(r"\\?\C:\work\proj").as_deref(),
            Some(r"C:\work\proj")
        );
        assert_eq!(
            strip_verbatim(r"\\?\UNC\server\share\proj").as_deref(),
            Some(r"\\server\share\proj")
        );
        assert_eq!(strip_verbatim(r"C:\work"), None);
        assert_eq!(strip_verbatim(r"\\?\C:\work\con.txt"), None);
        assert_eq!(strip_verbatim(r"\\?\C:\work\trailing. "), None);
        assert_eq!(strip_verbatim(r"\\?\Volume{abc}\x"), None);
        let long = format!(r"\\?\C:\{}", "a".repeat(300));
        assert_eq!(strip_verbatim(&long), None);
    }

    use super::*;
    use serde_json::json;

    #[test]
    fn aliases() {
        assert!(check_alias("acme-prod").is_ok());
        assert!(check_alias("acme.uat_2").is_ok());
        assert!(check_alias("").is_err());
        assert!(check_alias("-rf").is_err());
        assert!(check_alias("x&calc").is_err());
        assert!(check_alias("x%PATH%").is_err());
        // Spaces inside a name, like ones made in Terminal or VS Code.
        assert!(check_alias("MMHD XP").is_ok());
        assert!(check_alias("Acme  UAT 2").is_ok());
        assert!(check_alias(" acme").is_err());
        assert!(check_alias("acme ").is_err());
        assert!(check_alias(" ").is_err());
        assert!(check_alias("- rf").is_err());
        assert!(check_alias("a\tb").is_err());
        assert!(check_alias("a\nb").is_err());
        assert!(check_alias("a b&calc").is_err());
    }

    #[test]
    fn targets() {
        assert!(check_target("admin+uat@acme.example.com.uat").is_ok());
        assert!(check_target("--json").is_err());
        assert!(check_target("a|b").is_err());
        assert!(check_target("a\"b").is_err());
        assert!(check_target("MMHD XP").is_ok());
        assert!(check_target(" MMHD XP").is_err());
        assert!(check_target("MMHD XP ").is_err());
        assert!(check_target("- -json").is_err());
        assert!(check_target("a\tb").is_err());
        assert!(check_target("a b|c").is_err());
        assert!(check_target("a b\"c").is_err());
        // An org's URL used as its alias, made in Terminal or VS Code.
        assert!(check_target("https://mantrac--mantracdsc.sandbox.lightning.force.com/").is_ok());
        assert!(check_target("acme.my.salesforce.com/").is_ok());
        assert!(check_target("https://acme.my.salesforce.com/?x=1").is_err());
        assert!(check_target("https://acme.my.salesforce.com/#x").is_err());
        assert!(check_target("https://a/b&calc").is_err());
        assert!(check_target("https://a/%PATH%").is_err());
        assert!(check_target("-https://a/").is_err());
        // New names made in sfDesk still can't hold them.
        assert!(check_alias("https://acme.my.salesforce.com/").is_err());
    }

    /// A URL used as a name needs no quotes in the shown command, and a pasted
    /// copy hands sf the same text.
    #[test]
    fn shows_url_names_as_typed() {
        let a: Vec<String> = [
            "org",
            "logout",
            "--target-org",
            "https://acme--uat.sandbox.lightning.force.com/",
            "--no-prompt",
        ]
        .map(String::from)
        .to_vec();
        assert_eq!(
            display_command("sf", &a),
            "sf org logout --target-org https://acme--uat.sandbox.lightning.force.com/ --no-prompt"
        );
    }

    /// A name with a space reaches sf as one argument, and the shown command
    /// quotes it so a pasted copy does too.
    #[test]
    fn shows_spaced_names_quoted() {
        let a: Vec<String> = ["org", "open", "--target-org", "MMHD XP"]
            .map(String::from)
            .to_vec();
        assert_eq!(
            display_command("sf", &a),
            "sf org open --target-org \"MMHD XP\""
        );
    }

    #[test]
    fn instance_urls() {
        assert_eq!(
            check_instance_url("https://Acme.my.salesforce.com/").unwrap(),
            "https://acme.my.salesforce.com"
        );
        assert!(check_instance_url("https://test.salesforce.com").is_ok());
        assert!(check_instance_url("http://login.salesforce.com").is_err());
        assert!(check_instance_url("https://evil.example.com").is_err());
        assert!(check_instance_url("https://salesforce.com.evil.io").is_err());
        assert!(check_instance_url("https://a.salesforce.com/path?x=1").is_err());
    }

    #[test]
    fn checks_scratch_definitions() {
        let ok = json!({ "edition": "Developer", "features": ["MultiCurrency", "MaxCustomLabels:5000"], "settings": { "lightningExperienceSettings": { "enableS1DesktopEnabled": true } } });
        assert!(check_definition(&ok).unwrap().contains("MultiCurrency"));
        assert!(check_definition(&json!({ "edition": "Partner Developer" })).is_ok());
        assert!(check_definition(&json!({})).is_ok());
        assert!(check_definition(&json!([])).is_err());
        assert!(check_definition(&json!({ "edition": "ultimate" })).is_err());
        assert!(check_definition(&json!({ "features": "MultiCurrency" })).is_err());
        assert!(check_definition(&json!({ "features": ["Multi Currency"] })).is_err());
        assert!(check_definition(&json!({ "features": ["--flag"] })).is_err());
        assert!(check_definition(&json!({ "features": ["Labels:"] })).is_err());
        assert!(check_definition(&json!({ "features": ["Labels:5:6"] })).is_err());
        let big = "x".repeat(70 * 1024);
        assert!(check_definition(&json!({ "description": big })).is_err());
    }

    #[test]
    fn checks_soql() {
        assert_eq!(
            check_soql("  select Id,\n\tName\r\nFROM   Account  ").unwrap(),
            "select Id, Name FROM Account"
        );
        assert_eq!(
            check_soql("SELECT Id FROM Account WHERE Name = 'Acme  Inc\\'s\nx'").unwrap(),
            "SELECT Id FROM Account WHERE Name = 'Acme  Inc\\'s x'"
        );
        assert_eq!(
            check_soql("SELECT Id FROM Account WHERE Name LIKE 'A%' AND Amount__c > 5").unwrap(),
            "SELECT Id FROM Account WHERE Name LIKE 'A%' AND Amount__c > 5"
        );
        // Comments go; // inside a quoted value stays.
        assert_eq!(
            check_soql("// Recent ones\nSELECT Id,\n  // Name,\n  Phone // the main one\nFROM Account WHERE Website = 'https://acme.com' // and more\r\nLIMIT 5").unwrap(),
            "SELECT Id, Phone FROM Account WHERE Website = 'https://acme.com' LIMIT 5"
        );
        assert!(check_soql("// SELECT Id FROM Account").is_err());
        assert!(check_soql("// note\ndelete from Account").is_err());
        assert!(check_soql("").is_err());
        assert!(check_soql("   \n ").is_err());
        assert!(check_soql("SELECTId FROM Account").is_err());
        assert!(check_soql("FIND {Acme} RETURNING Account").is_err());
        assert!(check_soql("--json").is_err());
        assert!(check_soql("delete from Account").is_err());
        assert!(check_soql(&format!(
            "SELECT Id FROM Account WHERE Name = '{}'",
            "x".repeat(100_000)
        ))
        .is_err());
    }

    #[test]
    fn checks_api_names() {
        assert!(check_api_name("Account").is_ok());
        assert!(check_api_name("ns__Invoice__c").is_ok());
        assert!(check_api_name("ApexClass").is_ok());
        assert!(check_api_name("").is_err());
        assert!(check_api_name("--json").is_err());
        assert!(check_api_name("_x").is_err());
        assert!(check_api_name("Account Name").is_err());
        assert!(check_api_name(&"A".repeat(81)).is_err());
    }

    #[test]
    fn slims_describes() {
        let v = json!({"name": "Account", "label": "Account", "queryable": true, "keyPrefix": "001", "customSetting": false, "urls": {"x": "/y"}, "fields": [
            {"name": "OwnerId", "label": "Owner ID", "type": "reference", "relationshipName": "Owner", "referenceTo": ["User"], "custom": false, "picklistValues": [], "updateable": true, "inlineHelpText": null, "length": 18, "digits": 0, "precision": 0, "defaultValue": null},
            {"name": "Rating", "label": "Rating", "type": "picklist", "picklistValues": [
                {"value": "Hot", "label": "Hot", "active": true, "defaultValue": false}, {"value": "Old", "label": "Old", "active": false, "defaultValue": true}, {"value": "W", "label": "Warm", "active": true, "defaultValue": true}
            ]},
            {"name": "Invoice__c", "label": "Invoice", "type": "reference", "referenceTo": ["Invoice__c"], "cascadeDelete": true, "relationshipOrder": 0, "length": 18},
            {"name": "Number__c", "label": "Number", "type": "string", "autoNumber": true, "calculated": false, "defaultValue": {"x": 1}, "defaultValueFormula": null},
            {"name": "Active__c", "label": "Active", "type": "boolean", "defaultValue": true, "defaultedOnCreate": true},
            {"name": "Due__c", "label": "Due", "type": "date", "defaultValueFormula": "TODAY() + 30"},
            {"name": "Notes__c", "label": "Notes", "type": "textarea", "extraTypeInfo": "richtextarea", "length": 32768},
            {"name": "Sub__c", "label": "Sub", "type": "picklist", "dependentPicklist": true, "controllerName": "Rating"}
        ], "childRelationships": [
            {"relationshipName": "Contacts", "childSObject": "Contact", "field": "AccountId", "cascadeDelete": false},
            {"relationshipName": null, "childSObject": "AccountShare", "field": "AccountId"}
        ], "recordTypeInfos": [
            {"name": "Customer", "developerName": "Customer", "recordTypeId": "012000000000001AAA", "active": true, "available": true, "defaultRecordTypeMapping": true, "master": false, "urls": {"layout": "/x"}},
            {"name": "Old", "developerName": "Old", "recordTypeId": "012000000000002AAA", "active": false, "defaultRecordTypeMapping": false, "master": false},
            {"name": "Master", "developerName": "Master", "recordTypeId": "012000000000000AAA", "active": true, "master": true}
        ]});
        assert_eq!(
            slim_describe(&v),
            json!({"name": "Account", "label": "Account", "queryable": true, "keyPrefix": "001", "customSetting": false, "fields": [
                {"name": "OwnerId", "label": "Owner ID", "type": "reference", "relationshipName": "Owner", "referenceTo": ["User"], "length": 18, "updateable": true},
                {"name": "Rating", "label": "Rating", "type": "picklist", "picklistValues": ["Hot", "W"], "picklistLabels": {"W": "Warm"}, "picklistDefault": "W"},
                {"name": "Invoice__c", "label": "Invoice", "type": "reference", "referenceTo": ["Invoice__c"], "cascadeDelete": true, "relationshipOrder": 0, "length": 18},
                {"name": "Number__c", "label": "Number", "type": "string", "autoNumber": true},
                {"name": "Active__c", "label": "Active", "type": "boolean", "defaultValue": true, "defaultedOnCreate": true},
                {"name": "Due__c", "label": "Due", "type": "date", "defaultValueFormula": "TODAY() + 30"},
                {"name": "Notes__c", "label": "Notes", "type": "textarea", "extraTypeInfo": "richtextarea", "length": 32768},
                {"name": "Sub__c", "label": "Sub", "type": "picklist", "dependentPicklist": true, "controllerName": "Rating"}
            ], "childRelationships": [
                {"relationshipName": "Contacts", "childSObject": "Contact", "field": "AccountId"}
            ], "recordTypeInfos": [
                {"name": "Customer", "developerName": "Customer", "recordTypeId": "012000000000001AAA", "active": true, "defaultRecordTypeMapping": true},
                {"name": "Old", "developerName": "Old", "recordTypeId": "012000000000002AAA"}
            ]})
        );
    }

    #[test]
    fn scrub_keeps_field_order() {
        let mut v = json!({"Name": "a", "url": "x", "Id": "1", "Amount": 2});
        scrub(&mut v);
        let keys: Vec<&String> = v.as_object().unwrap().keys().collect();
        assert_eq!(keys, ["Name", "Id", "Amount"]);
    }

    #[test]
    fn checks_graphql() {
        let q = "query accounts {\n  uiapi { query { Account(first: 5) { edges { node { Id Name { value } } } } } }\n}";
        assert!(check_graphql(q).is_ok());
        assert!(check_graphql("{ uiapi { query { Account { edges { node { Id } } } } } }").is_ok());
        assert!(check_graphql("fragment F on Account { Id }\nquery { uiapi { query { Account { edges { node { ...F } } } } } }").is_ok());
        // Words inside selections, strings, comments and arguments don't count.
        assert!(check_graphql("query { mutation subscription }").is_ok());
        assert!(check_graphql("# mutation\nquery Q($a: String = \"mutation\") { x }").is_ok());
        assert!(
            check_graphql("query { x(where: { Name: { eq: \"\"\"mutation { }\"\"\" } }) }").is_ok()
        );
        assert!(
            check_graphql("mutation { uiapi { AccountCreate(input: {}) { Record { Id } } } }")
                .is_err()
        );
        assert!(check_graphql("query A { x }\n  mutation B { y }").is_err());
        assert!(check_graphql("subscription { x }").is_err());
        assert!(check_graphql("   ").is_err());
    }

    #[test]
    fn writes_graphql_bodies() {
        let eol = if cfg!(windows) { "\r\n" } else { "\n" };
        assert_eq!(
            graphql_body("query {\r\n  a(s: \"x\\\"y\")\tb\n}"),
            format!("query {{{eol}  a(s: \"x\\\\\"y\")\\u0009b{eol}}}")
        );
    }

    #[test]
    fn checks_apex() {
        assert!(check_apex("System.debug('hi');").is_ok());
        assert!(check_apex("  \n ").is_err());
        assert!(check_apex("a\0b").is_err());
    }

    #[test]
    fn scrubs_secrets() {
        let mut v = json!({"result": {"accessToken": "x", "nested": [{"refreshToken": "y", "username": "u"}], "url": "https://frontdoor"}});
        scrub(&mut v);
        assert_eq!(v, json!({"result": {"nested": [{"username": "u"}]}}));
        let mut jwt = json!({"username": "u", "privateKey": "/keys/server.key"});
        scrub(&mut jwt);
        assert_eq!(jwt, json!({"username": "u", "usesJwt": true}));
    }

    #[test]
    fn scrubs_credentials_under_any_name() {
        let token = "00D5g000004AbCdEAG!AQ0AQHb7kKqZr.Yy1x_2wB3c4D5e6F7g8H9i0J";
        let mut v = json!({
            "username": "u",
            "instanceUrl": "https://acme.my.salesforce.com",
            "loginUrl": "https://login.salesforce.com",
            "authUrl": "force://PlatformCLI::5Aep861@acme.my.salesforce.com",
            "openLink": "https://acme.my.salesforce.com/secur/frontdoor.jsp?sid=00D!abc",
            "session": token,
            "list": [token, "kept"]
        });
        scrub(&mut v);
        assert_eq!(
            v,
            json!({
                "username": "u",
                "instanceUrl": "https://acme.my.salesforce.com",
                "loginUrl": "https://login.salesforce.com",
                "list": ["kept"]
            })
        );
    }

    #[test]
    fn org_results_lose_credentials_and_data_results_keep_every_field() {
        let org = json!({"status": 0, "result": {"username": "u", "accessToken": "x", "url": "https://acme.my.salesforce.com/secur/frontdoor.jsp?sid=x"}});
        assert_eq!(result_of(Some(org), Output::Org), json!({"username": "u"}));

        // Query rows are the person's data, so fields named like credentials stay.
        let rows = json!({"status": 0, "result": {"records": [{
            "attributes": {"type": "Website__c", "url": "/services/data/v65.0/sobjects/Website__c/a01"},
            "url": "https://example.com",
            "password": "shown on purpose",
            "privateKey": "a field",
            "Notes__c": "force://not-a-sign-in-here"
        }], "totalSize": 1, "done": true}});
        let kept = rows["result"].clone();
        assert_eq!(result_of(Some(rows), Output::Data), kept);
    }

    #[test]
    fn parses_json_after_noise() {
        let v = parse_json("Warning: something\n{\"status\":0,\"result\":[]}").unwrap();
        assert_eq!(v["status"], 0);
    }

    #[test]
    fn displays_commands() {
        let args: Vec<String> = ["org", "open", "--path", "a b"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        assert_eq!(display_command("sf", &args), "sf org open --path \"a b\"");
    }

    #[test]
    fn displayed_commands_paste_back_the_same_text() {
        let shown = |a: &str| display_command("sf", &[a.to_string()]);
        assert_eq!(shown(r#"say "hi""#), r#"sf "say \"hi\"""#);
        assert_eq!(shown("Name = '$(x)' `y`"), r#"sf "Name = '\$(x)' \`y\`""#);
        assert_eq!(shown(r"Name = 'a\'b'"), r#"sf "Name = 'a\'b'""#);
        assert_eq!(shown(r#"a \" b"#), r#"sf "a \\\" b""#);
        assert_eq!(shown(r"C:\My Files\"), r#"sf "C:\My Files\\""#);
        assert_eq!(shown(r"C:\Users\me"), r"sf C:\Users\me");
    }

    fn block_on<F: std::future::Future>(f: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(f)
    }

    /// Runs `program` and drops the run after a second, the way Cancel does.
    fn cancel_after_a_second(program: &Path, args: &[String]) {
        block_on(async {
            tokio::select! {
                _ = exec(program, args, None, None, Duration::from_secs(60)) => panic!("the run ended early"),
                _ = tokio::time::sleep(Duration::from_secs(1)) => {}
            }
        });
    }

    /// True until `check` says the process is gone, for up to five seconds.
    fn gone_soon(check: impl Fn() -> bool) -> bool {
        (0..50).any(|_| {
            let gone = check();
            if !gone {
                std::thread::sleep(Duration::from_millis(100));
            }
            gone
        })
    }

    /// A process is gone once only its zombie is left for init to collect.
    #[cfg(unix)]
    fn running(pid: &str) -> bool {
        let out = std::process::Command::new("ps")
            .args(["-o", "stat=", "-p", pid])
            .output()
            .unwrap();
        let stat = String::from_utf8_lossy(&out.stdout);
        let stat = stat.trim();
        !stat.is_empty() && !stat.starts_with('Z')
    }

    /// Stopping a run stops what it started too, like the node the installer's
    /// `sf` script starts without `exec`.
    #[cfg(unix)]
    #[test]
    fn a_stopped_run_stops_what_it_started() {
        for timed_out in [false, true] {
            let file = std::env::temp_dir().join(format!(
                "sfdesk-tree-{}-{timed_out}.pid",
                std::process::id()
            ));
            let _ = std::fs::remove_file(&file);
            let script = format!("sleep 60 & echo $! > '{}'; wait", file.display());
            let args = vec!["-c".to_string(), script];
            let sh = Path::new("/bin/sh");
            if timed_out {
                let r = block_on(exec(sh, &args, None, None, Duration::from_secs(1)));
                assert!(matches!(r, Err(SfError::Timeout)));
            } else {
                cancel_after_a_second(sh, &args);
            }
            let pid = std::fs::read_to_string(&file).unwrap();
            let _ = std::fs::remove_file(&file);
            assert!(
                gone_soon(|| !running(pid.trim())),
                "the child of a stopped run is still running (timed out: {timed_out})"
            );
        }
    }

    /// On Windows sf.cmd runs node under cmd.exe; here cmd.exe runs ping.
    #[cfg(windows)]
    #[test]
    fn a_stopped_run_stops_what_it_started() {
        let system = std::env::var_os("SystemRoot").unwrap();
        let cmd = PathBuf::from(system).join("System32").join("cmd.exe");
        let args = ["/C", "ping", "-n", "47", "127.0.0.1"].map(String::from);
        cancel_after_a_second(&cmd, &args);
        let script = "@(Get-CimInstance Win32_Process -Filter \"Name='PING.EXE'\" | Where-Object { $_.CommandLine -like '*-n 47*' }).Count";
        let left =
            || block_on(crate::login_port::powershell(script)).map(|out| out.trim().to_string());
        assert!(
            gone_soon(|| left().as_deref() == Some("0")),
            "ping is still running after its run was stopped: {:?}",
            left()
        );
    }
}
