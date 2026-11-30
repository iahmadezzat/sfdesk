//! Finding and running the Salesforce CLI.
//!
//! Rules this module enforces:
//! - `sf` is started with an argument list, never through a shell.
//! - Every argument that comes from the UI is validated before it is used.
//! - Secrets never go on the command line; they are written to stdin.
//! - Token-like fields are removed from every result before it reaches the UI.

use serde::Serialize;
use serde_json::Value;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

/// Keys that may hold credentials. They are stripped from every result.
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
    #[error("The command took too long and was stopped.")]
    Timeout,
    #[error("Cancelled.")]
    Cancelled,
    #[error("Could not run the Salesforce CLI: {0}")]
    Io(#[from] std::io::Error),
}

impl Serialize for SfError {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut st = s.serialize_struct("SfError", 3)?;
        let kind = match self {
            SfError::NotFound => "notFound",
            SfError::Invalid(_) => "invalid",
            SfError::Command { .. } => "command",
            SfError::Timeout => "timeout",
            SfError::Cancelled => "cancelled",
            SfError::Io(_) => "io",
        };
        st.serialize_field("kind", kind)?;
        st.serialize_field("message", &self.to_string())?;
        let name = match self {
            SfError::Command { name, .. } => name.clone(),
            _ => None,
        };
        st.serialize_field("name", &name)?;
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
        let real = std::fs::canonicalize(&self.path).unwrap_or_else(|_| self.path.clone());
        let s = real.to_string_lossy().replace('\\', "/");
        s.contains("/node_modules/") || s.contains("/npm/")
    }

    pub async fn run(&self, args: &[String], timeout: Duration) -> Result<Ran, SfError> {
        self.run_with_stdin(args, None, timeout).await
    }

    pub async fn run_with_stdin(
        &self,
        args: &[String],
        stdin: Option<&str>,
        timeout: Duration,
    ) -> Result<Ran, SfError> {
        let out = exec(&self.path, args, stdin, self.env_path.as_ref(), timeout).await?;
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
        let mut result = match parsed {
            Some(v) => v.get("result").cloned().unwrap_or(v),
            None => Value::Null,
        };
        scrub(&mut result);
        Ok(Ran {
            command,
            ms: out.ms,
            result,
        })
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
    let mut cmd = Command::new(program);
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
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    if let Some(p) = env_path {
        cmd.env("PATH", p);
    }
    #[cfg(windows)]
    {
        // CREATE_NO_WINDOW: don't flash a console window for each command.
        cmd.creation_flags(0x0800_0000);
    }
    let started = Instant::now();
    let mut child = cmd.spawn()?;
    if let Some(input) = stdin {
        if let Some(mut pipe) = child.stdin.take() {
            pipe.write_all(input.as_bytes()).await?;
            pipe.shutdown().await?;
        }
    }
    let output = tokio::time::timeout(timeout, child.wait_with_output())
        .await
        .map_err(|_| SfError::Timeout)??;
    Ok(ExecOut {
        status_ok: output.status.success(),
        stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
        ms: started.elapsed().as_millis() as u64,
    })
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

/// Removes credential-like fields anywhere in a JSON value.
pub fn scrub(v: &mut Value) {
    match v {
        Value::Object(map) => {
            // Keep the fact that an org signs in with JWT, without the key path.
            if map.contains_key("privateKey") {
                map.insert("usesJwt".into(), Value::Bool(true));
            }
            for key in SECRET_KEYS {
                map.remove(*key);
            }
            for child in map.values_mut() {
                scrub(child);
            }
        }
        Value::Array(items) => items.iter_mut().for_each(scrub),
        _ => {}
    }
}

/// The command line as a person would type it, for the "Show sf commands" setting.
pub fn display_command(program: &str, args: &[String]) -> String {
    let mut s = program.to_owned();
    for a in args {
        s.push(' ');
        if a.is_empty()
            || a.chars()
                .any(|c| c.is_whitespace() || c == '"' || c == '\'')
        {
            s.push('"');
            s.push_str(&a.replace('"', "\\\""));
            s.push('"');
        } else {
            s.push_str(a);
        }
    }
    s
}

// ---------------------------------------------------------------------------
// Validation of values that come from the UI
// ---------------------------------------------------------------------------

/// Aliases: letters, digits, dot, dash and underscore, not starting with a dash.
pub fn check_alias(a: &str) -> Result<String, SfError> {
    let ok = !a.is_empty()
        && a.len() <= 80
        && !a.starts_with('-')
        && a.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'));
    if ok {
        Ok(a.to_owned())
    } else {
        Err(SfError::Invalid(
            "Use only letters, numbers, dots, dashes and underscores in a connection name.".into(),
        ))
    }
}

/// A target org is an alias or a Salesforce username (which looks like an email).
pub fn check_target(t: &str) -> Result<String, SfError> {
    let ok = !t.is_empty()
        && t.len() <= 255
        && !t.starts_with('-')
        && t.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '@' | '+'));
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
    use super::*;
    use serde_json::json;

    #[test]
    fn aliases() {
        assert!(check_alias("acme-prod").is_ok());
        assert!(check_alias("acme.uat_2").is_ok());
        assert!(check_alias("").is_err());
        assert!(check_alias("-rf").is_err());
        assert!(check_alias("a b").is_err());
        assert!(check_alias("x&calc").is_err());
        assert!(check_alias("x%PATH%").is_err());
    }

    #[test]
    fn targets() {
        assert!(check_target("admin+uat@acme.example.com.uat").is_ok());
        assert!(check_target("--json").is_err());
        assert!(check_target("a|b").is_err());
        assert!(check_target("a\"b").is_err());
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
    fn scrubs_secrets() {
        let mut v = json!({"result": {"accessToken": "x", "nested": [{"refreshToken": "y", "username": "u"}], "url": "https://frontdoor"}});
        scrub(&mut v);
        assert_eq!(v, json!({"result": {"nested": [{"username": "u"}]}}));
        let mut jwt = json!({"username": "u", "privateKey": "/keys/server.key"});
        scrub(&mut jwt);
        assert_eq!(jwt, json!({"username": "u", "usesJwt": true}));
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
}
