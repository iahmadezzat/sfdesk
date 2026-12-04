//! Code Analyzer: runs Salesforce Code Analyzer (`sf code-analyzer`, a plugin sf
//! installs on first use) on a project folder on this computer.
//!
//! sf gets the folder as its working directory, so its path never goes on a
//! command line. `--workspace` is `.`, or the parts of the project to scan when
//! a node_modules folder or a broken link would stop Code Analyzer (`Workspace`).
//! Settings chosen in sfDesk reach sf as a JSON configuration file that the core
//! writes from checked values; results come back as a JSON file the core reads
//! one violation at a time, so a scan of any size can be shown (the most severe
//! `MAX_LISTED`, with counts for all). Reports the person asks for are written
//! by sf to a private temporary folder, then copied to Downloads without
//! replacing anything, before the results are read. Nothing here touches an
//! org, except ApexGuru, which analyzes Apex in the org named with
//! `--target-org`.

use crate::commands::{args, cancel, cancellable, get_sf, join_err, save_download, AppState, R};
use crate::sf::{self, Ran, SfError};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::{AppHandle, State};

pub const PLUGIN: &str = "@salesforce/plugin-code-analyzer";

/// The engines Code Analyzer 5 ships with.
pub const ENGINES: &[&str] = &[
    "pmd",
    "cpd",
    "eslint",
    "retire-js",
    "regex",
    "flow",
    "sfge",
    "apexguru",
    "uibundle",
];

/// Report files sf can write, by extension.
pub const REPORTS: &[&str] = &["html", "json", "csv", "xml", "sarif"];

const RUN_TIMEOUT: Duration = Duration::from_secs(60 * 60);
const RULES_TIMEOUT: Duration = Duration::from_secs(10 * 60);
const INSTALL_TIMEOUT: Duration = Duration::from_secs(15 * 60);
/// The largest rule list read whole.
const MAX_JSON: u64 = 40 * 1024 * 1024;
/// The largest results file read. Results are read one violation at a time, so
/// this only bounds how long reading takes.
const MAX_RESULTS: u64 = 1024 * 1024 * 1024;
/// The most violations the page lists. The counts cover every violation, and the
/// reports have them all.
pub const MAX_LISTED: usize = 50_000;
const MAX_SOURCE: u64 = 4 * 1024 * 1024;

fn bad(msg: impl Into<String>) -> SfError {
    SfError::Invalid(msg.into())
}

// ---------------------------------------------------------------------------
// Values from the window
// ---------------------------------------------------------------------------

/// Text that goes into the configuration file: no control characters, not too long.
fn check_text(v: &str, max: usize, what: &str) -> R<String> {
    let v = v.trim();
    if v.chars().count() > max || v.chars().any(char::is_control) {
        return Err(bad(format!("Use a shorter {what}, on one line.")));
    }
    Ok(v.to_owned())
}

fn check_texts(list: &[String], max_items: usize, max: usize, what: &str) -> R<Vec<String>> {
    if list.len() > max_items {
        return Err(bad(format!("Use at most {max_items} {what}s.")));
    }
    list.iter()
        .map(|v| check_text(v, max, what))
        .filter(|v| !matches!(v, Ok(s) if s.is_empty()))
        .collect()
}

/// A rule selector: engines, rule names, tags and severities joined with `:` (and),
/// `,` (or) and parentheses. ESLint rule names add `@` and `/`.
pub fn check_selector(s: &str) -> R<String> {
    let ok = !s.is_empty()
        && s.len() <= 300
        && !s.starts_with('-')
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || "_-:(),.@/".contains(c));
    if ok {
        Ok(s.to_owned())
    } else {
        Err(bad(format!(
            "“{s}” isn't a rule selection Code Analyzer understands."
        )))
    }
}

/// A file, folder or glob inside the project, relative to it. sf splits these on
/// commas, and `..` would leave the project.
pub fn check_target(t: &str) -> R<String> {
    let t = t.trim().replace('\\', "/");
    let ok = !t.is_empty()
        && t.len() <= 300
        && !t.starts_with('-')
        && !t.starts_with('/')
        && !t.contains(',')
        && !t.contains('"')
        && !t.chars().any(char::is_control)
        && !(t.len() > 1 && t.as_bytes()[1] == b':')
        && !t.split('/').any(|part| part == "..");
    if ok {
        Ok(t)
    } else {
        Err(bad(format!(
            "“{t}” should be a file, folder or pattern inside the project, like force-app/main/default/classes."
        )))
    }
}

/// The project folder: an existing folder, by its full path.
pub fn check_workspace(p: &str) -> R<PathBuf> {
    let p = p.trim();
    if p.is_empty() || p.len() > 1000 || p.chars().any(char::is_control) {
        return Err(bad("Enter the full path of your project folder."));
    }
    let path = PathBuf::from(p);
    if !path.is_absolute() {
        return Err(bad(
            "Enter the full path of your project folder, like /Users/you/my-project.",
        ));
    }
    let real = crate::sf::real_path(&path).map_err(|_| bad("That folder doesn't exist."))?;
    if !real.is_dir() {
        return Err(bad("That's a file. Choose the folder it's in."));
    }
    Ok(real)
}

/// What Code Analyzer gets as `--workspace`: the whole project when it can
/// read all of it, or else the parts it can.
///
/// Code Analyzer lists every file under the workspace, node_modules included,
/// before it leaves out node_modules and dot folders, and the first broken link
/// stops the whole scan with ENOENT. Stale node_modules links are common. So
/// when the project has a node_modules folder, or something that can't be read,
/// sfDesk names the parts to scan instead: everything except node_modules, dot
/// files and folders (Code Analyzer skips their files anyway) and what can't be
/// read.
#[derive(Debug, Default, PartialEq)]
pub struct Workspace {
    /// Paths relative to the project, with `/`, or `.` for all of it.
    pub entries: Vec<String>,
    /// What was left out that Code Analyzer would have scanned.
    pub skipped: Vec<Skipped>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Skipped {
    pub path: String,
    /// `missing` (a link to something that isn't there), `unreadable`, `loop`
    /// (a link to a folder it's inside) or `name` (sf can't take the name).
    pub why: &'static str,
}

/// Files Code Analyzer leaves out by name.
const SKIP_FILES: &[&str] = &["code_analyzer_config.yml", "code_analyzer_config.yaml"];
/// Past this many entries sfDesk stops looking and lets Code Analyzer walk the project.
const MAX_WORKSPACE_WALK: usize = 200_000;

enum Dir {
    Whole,
    Parts(Vec<String>),
    Unreadable,
}

#[derive(Default)]
struct Walker {
    seen: usize,
    skipped: Vec<Skipped>,
}

/// Code Analyzer leaves these out by itself.
fn left_out(name: &str) -> bool {
    name.starts_with('.') || name == "node_modules" || SKIP_FILES.contains(&name)
}

impl Walker {
    /// `None` when the project is too big to check.
    fn dir(&mut self, abs: &Path, rel: &str, chain: &mut Vec<PathBuf>) -> Option<Dir> {
        let Ok(rd) = std::fs::read_dir(abs) else {
            return Some(Dir::Unreadable);
        };
        let mut names: Vec<std::ffi::OsString> =
            rd.filter_map(|e| e.ok().map(|e| e.file_name())).collect();
        names.sort();
        let mut whole = true;
        let mut parts = Vec::new();
        for name in names {
            self.seen += 1;
            if self.seen > MAX_WORKSPACE_WALK {
                return None;
            }
            let child = abs.join(&name);
            let n = name.to_string_lossy().into_owned();
            let r = if rel.is_empty() {
                n.clone()
            } else {
                format!("{rel}/{n}")
            };
            let meta = match std::fs::metadata(&child) {
                Ok(m) => m,
                Err(_) => {
                    whole = false;
                    if !left_out(&n) {
                        let link = std::fs::symlink_metadata(&child)
                            .map(|m| m.file_type().is_symlink())
                            .unwrap_or(false);
                        self.skip(r, if link { "missing" } else { "unreadable" });
                    }
                    continue;
                }
            };
            if n == "node_modules" && meta.is_dir() {
                whole = false;
                continue;
            }
            if left_out(&n) {
                continue;
            }
            if meta.is_dir() {
                let real = crate::sf::real_path(&child).unwrap_or_else(|_| child.clone());
                if chain.contains(&real) {
                    self.skip(r, "loop");
                    whole = false;
                    continue;
                }
                chain.push(real);
                let d = self.dir(&child, &r, chain);
                chain.pop();
                match d? {
                    Dir::Whole => parts.push(r),
                    Dir::Parts(p) => {
                        whole = false;
                        parts.extend(p);
                    }
                    Dir::Unreadable => {
                        self.skip(r, "unreadable");
                        whole = false;
                    }
                }
            } else {
                parts.push(r);
            }
        }
        Some(if whole { Dir::Whole } else { Dir::Parts(parts) })
    }

    fn skip(&mut self, path: String, why: &'static str) {
        self.skipped.push(Skipped { path, why });
    }
}

/// A path part sf can take as a `--workspace` value: no `,` (it splits values
/// there), `*` or `?` (globs), `!`, and nothing Windows' batch files mangle.
fn nameable(part: &str) -> bool {
    !part
        .chars()
        .any(|c| c.is_control() || matches!(c, ',' | '*' | '?' | '!' | '"' | '%'))
}

/// The workspace for a project folder. It reads the folder, so call it off the main thread.
pub fn workspace_for(root: &Path) -> Workspace {
    let all = || Workspace {
        entries: vec![".".into()],
        skipped: Vec::new(),
    };
    let mut w = Walker::default();
    let real = crate::sf::real_path(root).unwrap_or_else(|_| root.to_path_buf());
    let parts = match w.dir(root, "", &mut vec![real]) {
        Some(Dir::Parts(p)) => p,
        _ => return all(),
    };
    let mut entries = Vec::new();
    for p in parts {
        if p.split('/').all(nameable) {
            entries.push(p);
        } else {
            w.skip(p, "name");
        }
    }
    // Windows runs sf through a batch file, whose command line can't be longer than 8,191 characters.
    if cfg!(windows) && entries.iter().map(|e| e.len() + 16).sum::<usize>() > 6000 {
        return all();
    }
    Workspace {
        entries,
        skipped: w.skipped,
    }
}

/// A relative path as an argument: one starting with a dash gets `./`, so it isn't read as a flag.
fn path_arg(e: &str) -> String {
    if e.starts_with('-') {
        format!("./{e}")
    } else {
        e.to_owned()
    }
}

impl Workspace {
    /// `--workspace` arguments.
    pub fn args(&self) -> Vec<String> {
        self.entries
            .iter()
            .flat_map(|e| ["--workspace".to_owned(), path_arg(e)])
            .collect()
    }

    /// Targets that fit the workspace: Code Analyzer refuses a target outside every
    /// workspace entry, so a folder that sfDesk split into parts becomes those parts.
    pub fn fit(&self, targets: &[String]) -> Vec<String> {
        if self.entries == ["."] {
            return targets.to_vec();
        }
        let mut out = Vec::new();
        for t in targets {
            if t.contains(['*', '?']) {
                out.push(t.clone());
                continue;
            }
            let norm = t.replace('\\', "/");
            let norm = norm.trim_start_matches("./").trim_end_matches('/');
            let inside = self
                .entries
                .iter()
                .any(|e| norm == e || norm.starts_with(&format!("{e}/")));
            let parts: Vec<String> = if norm.is_empty() || norm == "." {
                self.entries.clone()
            } else {
                self.entries
                    .iter()
                    .filter(|e| e.starts_with(&format!("{norm}/")))
                    .cloned()
                    .collect()
            };
            if inside || parts.is_empty() {
                out.push(t.clone());
            } else {
                out.extend(parts.iter().map(|e| path_arg(e)));
            }
        }
        out.dedup();
        out
    }
}

fn severity(v: u8) -> R<u8> {
    if (1..=5).contains(&v) {
        Ok(v)
    } else {
        Err(bad("Severity goes from 1 (critical) to 5 (info)."))
    }
}

fn check_tag(t: &str) -> R<String> {
    if !t.is_empty()
        && t.len() <= 40
        && t.chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        Ok(t.to_owned())
    } else {
        Err(bad(format!(
            "“{t}” can't be a tag: use letters and numbers."
        )))
    }
}

fn check_ext(e: &str) -> R<String> {
    let e = e.trim().to_ascii_lowercase();
    let ok = e.len() >= 2
        && e.len() <= 21
        && e.starts_with('.')
        && e[1..]
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    if ok {
        Ok(e)
    } else {
        Err(bad(format!("“{e}” isn't a file extension, like .cls.")))
    }
}

/// File extensions by language, for the languages an engine knows.
fn check_extensions(
    map: &BTreeMap<String, Vec<String>>,
    languages: &[&str],
) -> R<Map<String, Value>> {
    let mut out = Map::new();
    for (lang, exts) in map {
        if !languages.contains(&lang.as_str()) {
            return Err(bad(format!("“{lang}” isn't a language this engine reads.")));
        }
        if exts.len() > 30 {
            return Err(bad("Use at most 30 extensions for a language."));
        }
        let list = exts.iter().map(|e| check_ext(e)).collect::<R<Vec<_>>>()?;
        out.insert(lang.clone(), json!(list));
    }
    Ok(out)
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct PmdOptions {
    pub java_command: Option<String>,
    pub custom_rulesets: Vec<String>,
    pub java_classpath_entries: Vec<String>,
    pub file_extensions: BTreeMap<String, Vec<String>>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct CpdOptions {
    pub java_command: Option<String>,
    pub minimum_tokens: BTreeMap<String, u32>,
    pub skip_duplicate_files: Option<bool>,
    pub file_extensions: BTreeMap<String, Vec<String>>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct EslintOptions {
    pub eslint_config_file: Option<String>,
    pub eslint_ignore_file: Option<String>,
    pub auto_discover_eslint_config: Option<bool>,
    pub disable_javascript_base_config: Option<bool>,
    pub disable_lwc_base_config: Option<bool>,
    pub disable_slds_base_config: Option<bool>,
    pub disable_typescript_base_config: Option<bool>,
    pub disable_react_base_config: Option<bool>,
    pub file_extensions: BTreeMap<String, Vec<String>>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct FlowOptions {
    pub python_command: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct SfgeOptions {
    pub java_command: Option<String>,
    pub java_max_heap_size: Option<String>,
    pub java_thread_count: Option<u32>,
    pub java_thread_timeout: Option<u32>,
    pub disable_limit_reached_violations: Option<bool>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct ApexGuruOptions {
    pub api_timeout_ms: Option<u32>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RegexRule {
    pub name: String,
    pub regex: String,
    #[serde(default)]
    pub regex_ignore: Option<String>,
    pub file_extensions: Vec<String>,
    pub description: String,
    #[serde(default)]
    pub violation_message: Option<String>,
    #[serde(default)]
    pub severity: Option<u8>,
    #[serde(default)]
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct RegexOptions {
    pub custom_rules: Vec<RegexRule>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct Engines {
    pub pmd: PmdOptions,
    pub cpd: CpdOptions,
    pub eslint: EslintOptions,
    pub flow: FlowOptions,
    pub sfge: SfgeOptions,
    pub apexguru: ApexGuruOptions,
    pub regex: RegexOptions,
}

/// A change to one rule: its severity, its tags, or turning it off.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct RuleOverride {
    pub severity: Option<u8>,
    pub tags: Option<Vec<String>>,
    pub disabled: Option<bool>,
}

/// The settings sfDesk passes as a configuration file, instead of the project's own.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct Config {
    pub engines: Engines,
    /// Files to leave out, as globs relative to the project.
    pub ignores: Vec<String>,
    /// Rule changes by engine, then rule name.
    pub rules: BTreeMap<String, BTreeMap<String, RuleOverride>>,
}

fn opt_text(out: &mut Map<String, Value>, key: &str, v: &Option<String>, what: &str) -> R<()> {
    if let Some(v) = v {
        let v = check_text(v, 1000, what)?;
        if !v.is_empty() {
            out.insert(key.into(), json!(v));
        }
    }
    Ok(())
}

fn opt_bool(out: &mut Map<String, Value>, key: &str, v: Option<bool>) {
    if let Some(b) = v {
        out.insert(key.into(), json!(b));
    }
}

const PMD_LANGUAGES: &[&str] = &["apex", "html", "javascript", "visualforce", "xml"];
const CPD_LANGUAGES: &[&str] = &[
    "apex",
    "html",
    "javascript",
    "typescript",
    "visualforce",
    "xml",
];
const ESLINT_LANGUAGES: &[&str] = &["javascript", "typescript", "html", "css", "other"];

impl Config {
    /// The configuration file's contents. `root` is the project folder, so paths in
    /// it (custom rulesets, an ESLint config) are relative to the project.
    pub fn to_json(&self, root: &Path) -> R<Value> {
        let e = &self.engines;
        let mut engines = Map::new();

        let mut pmd = Map::new();
        opt_text(&mut pmd, "java_command", &e.pmd.java_command, "Java path")?;
        let rulesets = check_texts(&e.pmd.custom_rulesets, 50, 1000, "ruleset")?;
        if !rulesets.is_empty() {
            pmd.insert("custom_rulesets".into(), json!(rulesets));
        }
        let classpath = check_texts(&e.pmd.java_classpath_entries, 50, 1000, "classpath entry")?;
        if !classpath.is_empty() {
            pmd.insert("java_classpath_entries".into(), json!(classpath));
        }
        if !e.pmd.file_extensions.is_empty() {
            pmd.insert(
                "file_extensions".into(),
                Value::Object(check_extensions(&e.pmd.file_extensions, PMD_LANGUAGES)?),
            );
        }
        if !pmd.is_empty() {
            engines.insert("pmd".into(), Value::Object(pmd));
        }

        let mut cpd = Map::new();
        opt_text(&mut cpd, "java_command", &e.cpd.java_command, "Java path")?;
        if !e.cpd.minimum_tokens.is_empty() {
            let mut tokens = Map::new();
            for (lang, n) in &e.cpd.minimum_tokens {
                if !CPD_LANGUAGES.contains(&lang.as_str()) {
                    return Err(bad(format!(
                        "“{lang}” isn't a language the copy-paste detector reads."
                    )));
                }
                if !(10..=10_000).contains(n) {
                    return Err(bad("Minimum tokens go from 10 to 10,000."));
                }
                tokens.insert(lang.clone(), json!(n));
            }
            cpd.insert("minimum_tokens".into(), Value::Object(tokens));
        }
        opt_bool(&mut cpd, "skip_duplicate_files", e.cpd.skip_duplicate_files);
        if !e.cpd.file_extensions.is_empty() {
            cpd.insert(
                "file_extensions".into(),
                Value::Object(check_extensions(&e.cpd.file_extensions, CPD_LANGUAGES)?),
            );
        }
        if !cpd.is_empty() {
            engines.insert("cpd".into(), Value::Object(cpd));
        }

        let mut eslint = Map::new();
        opt_text(
            &mut eslint,
            "eslint_config_file",
            &e.eslint.eslint_config_file,
            "ESLint config path",
        )?;
        opt_text(
            &mut eslint,
            "eslint_ignore_file",
            &e.eslint.eslint_ignore_file,
            "ESLint ignore path",
        )?;
        opt_bool(
            &mut eslint,
            "auto_discover_eslint_config",
            e.eslint.auto_discover_eslint_config,
        );
        opt_bool(
            &mut eslint,
            "disable_javascript_base_config",
            e.eslint.disable_javascript_base_config,
        );
        opt_bool(
            &mut eslint,
            "disable_lwc_base_config",
            e.eslint.disable_lwc_base_config,
        );
        opt_bool(
            &mut eslint,
            "disable_slds_base_config",
            e.eslint.disable_slds_base_config,
        );
        opt_bool(
            &mut eslint,
            "disable_typescript_base_config",
            e.eslint.disable_typescript_base_config,
        );
        opt_bool(
            &mut eslint,
            "disable_react_base_config",
            e.eslint.disable_react_base_config,
        );
        if !e.eslint.file_extensions.is_empty() {
            eslint.insert(
                "file_extensions".into(),
                Value::Object(check_extensions(
                    &e.eslint.file_extensions,
                    ESLINT_LANGUAGES,
                )?),
            );
        }
        if !eslint.is_empty() {
            engines.insert("eslint".into(), Value::Object(eslint));
        }

        let mut flow = Map::new();
        opt_text(
            &mut flow,
            "python_command",
            &e.flow.python_command,
            "Python path",
        )?;
        if !flow.is_empty() {
            engines.insert("flow".into(), Value::Object(flow));
        }

        let mut sfge = Map::new();
        opt_text(&mut sfge, "java_command", &e.sfge.java_command, "Java path")?;
        if let Some(h) = &e.sfge.java_max_heap_size {
            let h = h.trim();
            if !h.is_empty() {
                let digits = h.trim_end_matches(|c: char| "kKmMgG".contains(c));
                if digits.is_empty()
                    || digits.len() > 6
                    || !digits.chars().all(|c| c.is_ascii_digit())
                    || h.len() - digits.len() > 1
                {
                    return Err(bad("Write the heap size like 4g or 2048m."));
                }
                sfge.insert("java_max_heap_size".into(), json!(h));
            }
        }
        if let Some(n) = e.sfge.java_thread_count {
            if !(1..=64).contains(&n) {
                return Err(bad("Use 1 to 64 threads."));
            }
            sfge.insert("java_thread_count".into(), json!(n));
        }
        if let Some(ms) = e.sfge.java_thread_timeout {
            if !(1_000..=3_600_000).contains(&ms) {
                return Err(bad("A path timeout goes from 1 second to 1 hour."));
            }
            sfge.insert("java_thread_timeout".into(), json!(ms));
        }
        opt_bool(
            &mut sfge,
            "disable_limit_reached_violations",
            e.sfge.disable_limit_reached_violations,
        );
        if !sfge.is_empty() {
            engines.insert("sfge".into(), Value::Object(sfge));
        }

        if let Some(ms) = e.apexguru.api_timeout_ms {
            if !(10_000..=3_600_000).contains(&ms) {
                return Err(bad("ApexGuru's timeout goes from 10 seconds to 1 hour."));
            }
            engines.insert("apexguru".into(), json!({ "api_timeout_ms": ms }));
        }

        if !e.regex.custom_rules.is_empty() {
            if e.regex.custom_rules.len() > 100 {
                return Err(bad("Use at most 100 custom rules."));
            }
            let mut rules = Map::new();
            for r in &e.regex.custom_rules {
                let name = r.name.trim();
                if name.is_empty()
                    || name.len() > 80
                    || !name
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
                {
                    return Err(bad("Name each custom rule with letters, numbers, - and _."));
                }
                if rules.contains_key(name) {
                    return Err(bad(format!("Two custom rules are called {name}.")));
                }
                let regex = check_text(&r.regex, 2000, "pattern")?;
                if !regex.starts_with('/') || regex.len() < 3 || regex[1..].rfind('/').is_none() {
                    return Err(bad(format!("Write {name}'s pattern like /TODO/gi.")));
                }
                let description = check_text(&r.description, 500, "description")?;
                if description.is_empty() {
                    return Err(bad(format!("Describe what {name} looks for.")));
                }
                if r.file_extensions.is_empty() || r.file_extensions.len() > 30 {
                    return Err(bad(format!(
                        "Give {name} the file extensions it checks, like .cls."
                    )));
                }
                let exts = r
                    .file_extensions
                    .iter()
                    .map(|e| check_ext(e))
                    .collect::<R<Vec<_>>>()?;
                let mut rule = Map::new();
                rule.insert("regex".into(), json!(regex));
                if let Some(ig) = &r.regex_ignore {
                    let ig = check_text(ig, 2000, "pattern")?;
                    if !ig.is_empty() {
                        if !ig.starts_with('/') || ig.len() < 3 {
                            return Err(bad(format!(
                                "Write {name}'s ignore pattern like /safe/gi."
                            )));
                        }
                        rule.insert("regex_ignore".into(), json!(ig));
                    }
                }
                rule.insert("file_extensions".into(), json!(exts));
                rule.insert("description".into(), json!(description));
                if let Some(m) = &r.violation_message {
                    let m = check_text(m, 500, "message")?;
                    if !m.is_empty() {
                        rule.insert("violation_message".into(), json!(m));
                    }
                }
                if let Some(sev) = r.severity {
                    rule.insert("severity".into(), json!(severity(sev)?));
                }
                if !r.tags.is_empty() {
                    let tags = r
                        .tags
                        .iter()
                        .take(20)
                        .map(|t| check_tag(t))
                        .collect::<R<Vec<_>>>()?;
                    rule.insert("tags".into(), json!(tags));
                }
                rules.insert(name.to_owned(), Value::Object(rule));
            }
            engines.insert("regex".into(), json!({ "custom_rules": rules }));
        }

        let mut rules = Map::new();
        for (engine, list) in &self.rules {
            if !ENGINES.contains(&engine.as_str()) {
                return Err(bad(format!("Code Analyzer has no engine called {engine}.")));
            }
            if list.len() > 2000 {
                return Err(bad("That's too many rule changes."));
            }
            let mut by_rule = Map::new();
            for (name, o) in list {
                let ok = !name.is_empty()
                    && name.len() <= 150
                    && name
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || "_-@/.:".contains(c));
                if !ok {
                    return Err(bad(format!("“{name}” isn't a rule name.")));
                }
                let mut ov = Map::new();
                if let Some(s) = o.severity {
                    ov.insert("severity".into(), json!(severity(s)?));
                }
                if let Some(tags) = &o.tags {
                    let tags = tags
                        .iter()
                        .take(20)
                        .map(|t| check_tag(t))
                        .collect::<R<Vec<_>>>()?;
                    ov.insert("tags".into(), json!(tags));
                }
                if let Some(d) = o.disabled {
                    ov.insert("disabled".into(), json!(d));
                }
                if !ov.is_empty() {
                    by_rule.insert(name.clone(), Value::Object(ov));
                }
            }
            if !by_rule.is_empty() {
                rules.insert(engine.clone(), Value::Object(by_rule));
            }
        }

        let ignores = check_texts(&self.ignores, 100, 300, "pattern")?;

        let mut out = Map::new();
        out.insert("config_root".into(), json!(root.to_string_lossy()));
        if !rules.is_empty() {
            out.insert("rules".into(), Value::Object(rules));
        }
        if !engines.is_empty() {
            out.insert("engines".into(), Value::Object(engines));
        }
        if !ignores.is_empty() {
            out.insert("ignores".into(), json!({ "files": ignores }));
        }
        Ok(Value::Object(out))
    }
}

/// What to analyze, and how.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RunInput {
    pub workspace: String,
    pub selectors: Vec<String>,
    #[serde(default)]
    pub targets: Vec<String>,
    /// Needed by ApexGuru, which analyzes Apex in an org.
    #[serde(default)]
    pub target_org: Option<String>,
    #[serde(default)]
    pub include_fixes: bool,
    #[serde(default)]
    pub include_suggestions: bool,
    #[serde(default)]
    pub no_suppressions: bool,
    /// Report files to save in Downloads, by extension.
    #[serde(default)]
    pub reports: Vec<String>,
    /// None uses the project's own code-analyzer.yml, if it has one.
    #[serde(default)]
    pub config: Option<Config>,
}

/// The checked parts of a run.
#[derive(Debug, Clone, PartialEq)]
pub struct Plan {
    pub selectors: Vec<String>,
    pub targets: Vec<String>,
    pub target_org: Option<String>,
    pub reports: Vec<String>,
    pub fixes: bool,
    pub suggestions: bool,
    pub no_suppressions: bool,
}

pub fn plan(input: &RunInput) -> R<Plan> {
    if input.selectors.is_empty() {
        return Err(bad("Choose at least one engine or rule to run."));
    }
    if input.selectors.len() > 60 {
        return Err(bad(
            "That's too many rule selections. Combine some of them.",
        ));
    }
    let selectors = input
        .selectors
        .iter()
        .map(|s| check_selector(s))
        .collect::<R<Vec<_>>>()?;
    if input.targets.len() > 50 {
        return Err(bad("Use at most 50 files or folders."));
    }
    let targets = input
        .targets
        .iter()
        .map(|t| check_target(t))
        .collect::<R<Vec<_>>>()?;
    let target_org = match &input.target_org {
        Some(t) => Some(sf::check_target(t)?),
        None => None,
    };
    let mut reports = Vec::new();
    for r in &input.reports {
        if !REPORTS.contains(&r.as_str()) {
            return Err(bad(format!("Code Analyzer can't write a .{r} report.")));
        }
        if !reports.contains(r) {
            reports.push(r.clone());
        }
    }
    Ok(Plan {
        selectors,
        targets,
        target_org,
        reports,
        fixes: input.include_fixes,
        suggestions: input.include_suggestions,
        no_suppressions: input.no_suppressions,
    })
}

/// The run's arguments. `results` and `reports` are the files sf writes, and
/// `config` the configuration file, if sfDesk passes one.
pub fn run_args(
    p: &Plan,
    ws: &Workspace,
    results: &str,
    reports: &[String],
    config: Option<&str>,
) -> Vec<String> {
    let mut a = args(&["code-analyzer", "run"]);
    a.extend(ws.args());
    for t in ws.fit(&p.targets) {
        a.extend(["--target".into(), t]);
    }
    for s in &p.selectors {
        a.extend(["--rule-selector".into(), s.clone()]);
    }
    if let Some(c) = config {
        a.extend(["--config-file".into(), c.to_owned()]);
    }
    if let Some(o) = &p.target_org {
        a.extend(["--target-org".into(), o.clone()]);
    }
    if p.fixes {
        a.push("--include-fixes".into());
    }
    if p.suggestions {
        a.push("--include-suggestions".into());
    }
    if p.no_suppressions {
        a.push("--no-suppressions".into());
    }
    a.extend(["--output-file".into(), results.to_owned()]);
    for r in reports {
        a.extend(["--output-file".into(), r.clone()]);
    }
    a
}

/// The command as people would type it in the project folder.
pub fn shown_command(workspace: &Path, a: &[String], names: &[(String, String)]) -> String {
    let shown: Vec<String> = a
        .iter()
        .map(|x| {
            names
                .iter()
                .find(|(real, _)| real == x)
                .map(|(_, nice)| nice.clone())
                .unwrap_or_else(|| x.clone())
        })
        .collect();
    format!(
        "cd {} && {}",
        sf::display_command("", &[workspace.to_string_lossy().into_owned()]).trim_start(),
        sf::display_command("sf", &shown)
    )
}

/// The project's workspace, read off the main thread.
async fn project_workspace(root: &Path) -> R<Workspace> {
    let r = root.to_path_buf();
    let ws = tauri::async_runtime::spawn_blocking(move || workspace_for(&r))
        .await
        .map_err(join_err)?;
    if ws.entries.is_empty() {
        return Err(bad(
            "sfDesk couldn't read anything to scan in this folder. Check that it's your project folder.",
        ));
    }
    Ok(ws)
}

/// A private folder for one run's files, removed afterwards.
struct WorkDir(PathBuf);

impl WorkDir {
    fn new() -> R<Self> {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or_default();
        let dir =
            std::env::temp_dir().join(format!("sfdesk-analyzer-{}-{nanos}", std::process::id()));
        let mut b = std::fs::DirBuilder::new();
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut b, 0o700);
        b.create(&dir)?;
        if dir.to_string_lossy().contains(',') {
            return Err(bad(
                "Code Analyzer can't write to a temporary folder whose path has a comma.",
            ));
        }
        Ok(Self(dir))
    }

    fn file(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }
}

impl Drop for WorkDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// The error sf printed, without its formatting.
pub fn error_text(stderr: &str, stdout: &str) -> String {
    let strip = |s: &str| -> String {
        let mut out = String::new();
        let mut chars = s.chars().peekable();
        while let Some(c) = chars.next() {
            if c == '\u{1b}' {
                for n in chars.by_ref() {
                    if n.is_ascii_alphabetic() {
                        break;
                    }
                }
            } else {
                out.push(c);
            }
        }
        out
    };
    let text = strip(stderr);
    let lines: Vec<&str> = text.lines().map(str::trim_end).collect();
    if let Some(i) = lines
        .iter()
        .position(|l| l.trim_start().starts_with("Error"))
    {
        let first = lines[i].trim_start();
        let first = first
            .find("):")
            .map(|k| first[k + 2..].trim())
            .unwrap_or(first);
        let mut msg = first.to_owned();
        for l in &lines[i + 1..] {
            if l.trim().is_empty() {
                break;
            }
            msg.push('\n');
            msg.push_str(l.trim());
        }
        return msg.chars().take(1500).collect();
    }
    let other = strip(stdout);
    let tail: Vec<&str> = text
        .lines()
        .chain(other.lines())
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    let start = tail.len().saturating_sub(6);
    let msg = tail[start..].join("\n");
    if msg.is_empty() {
        "Code Analyzer stopped without saying why.".into()
    } else {
        msg.chars().take(1500).collect()
    }
}

fn read_json(path: &Path, what: &str) -> R<Value> {
    let size = std::fs::metadata(path)
        .map_err(|_| bad(format!("Code Analyzer didn't write its {what}.")))?
        .len();
    if size > MAX_JSON {
        return Err(bad(format!("Code Analyzer's {what} is too big to read.")));
    }
    let text = std::fs::read_to_string(path)?;
    serde_json::from_str(&text).map_err(|_| bad(format!("Couldn't read Code Analyzer's {what}.")))
}

/// Violations Code Analyzer reports when an engine couldn't run.
const ENGINE_ERRORS: &[&str] = &["UnexpectedEngineError", "UninstantiableEngineError"];

/// Where a violation sorts on the page: most severe first, then by file, line
/// and rule. `seq` keeps sf's order for the rest.
#[derive(Debug, PartialEq, Eq, PartialOrd, Ord)]
struct Rank {
    severity: u8,
    file: String,
    line: u64,
    rule: String,
    seq: usize,
}

#[derive(Debug)]
struct Listed {
    rank: Rank,
    v: Value,
}

impl PartialEq for Listed {
    fn eq(&self, o: &Self) -> bool {
        self.rank == o.rank
    }
}
impl Eq for Listed {}
impl PartialOrd for Listed {
    fn partial_cmp(&self, o: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(o))
    }
}
impl Ord for Listed {
    fn cmp(&self, o: &Self) -> std::cmp::Ordering {
        self.rank.cmp(&o.rank)
    }
}

/// sf writes paths relative to the project, with either separator.
fn clean_path(f: &str) -> String {
    f.replace('\\', "/")
        .trim_start_matches("./")
        .trim_start_matches('/')
        .to_owned()
}

/// Code Analyzer's results, read one violation at a time. Counts cover every
/// violation; the list keeps the `keep` that sort first, so a scan with
/// hundreds of thousands of violations doesn't have to fit in memory or in
/// the page. Engine errors are always kept.
struct Tally {
    keep: usize,
    seq: usize,
    /// The kept violations, the one that sorts last on top.
    heap: std::collections::BinaryHeap<Listed>,
    problems: Vec<Value>,
    total: u64,
    counts: [u64; 5],
    files: std::collections::HashSet<String>,
    versions: Value,
}

impl Tally {
    fn new(keep: usize) -> Self {
        Self {
            keep,
            seq: 0,
            heap: std::collections::BinaryHeap::new(),
            problems: Vec::new(),
            total: 0,
            counts: [0; 5],
            files: std::collections::HashSet::new(),
            versions: json!({}),
        }
    }

    fn add(&mut self, v: Value) {
        let rule = v.get("rule").and_then(Value::as_str).unwrap_or_default();
        if ENGINE_ERRORS.contains(&rule) {
            self.problems.push(v);
            return;
        }
        // The page reads anything else as moderate.
        let severity = v
            .get("severity")
            .and_then(Value::as_f64)
            .filter(|s| s.fract() == 0.0 && (1.0..=5.0).contains(s))
            .map(|s| s as u8)
            .unwrap_or(3);
        self.total += 1;
        self.counts[usize::from(severity - 1)] += 1;
        let locations = v.get("locations").and_then(Value::as_array);
        let primary = v
            .get("primaryLocationIndex")
            .and_then(Value::as_u64)
            .and_then(|i| locations?.get(usize::try_from(i).ok()?))
            .or_else(|| locations?.first());
        let file = primary
            .and_then(|l| l.get("file"))
            .and_then(Value::as_str)
            .map(clean_path)
            .unwrap_or_default();
        if !file.is_empty() && !self.files.contains(&file) {
            self.files.insert(file.clone());
        }
        let rank = Rank {
            severity,
            file,
            line: primary
                .and_then(|l| l.get("startLine"))
                .and_then(Value::as_u64)
                .unwrap_or(0),
            rule: rule.to_owned(),
            seq: self.seq,
        };
        self.seq += 1;
        if self.heap.len() < self.keep {
            self.heap.push(Listed { rank, v });
        } else if self.heap.peek().is_some_and(|last| rank < last.rank) {
            self.heap.pop();
            self.heap.push(Listed { rank, v });
        }
    }

    /// sf's results, with only the kept violations, plus `total`, `counts` and
    /// `files` for all of them and `listed` for how many are in the list.
    fn into_value(self) -> Value {
        let kept = self.heap.into_sorted_vec();
        let listed = kept.len();
        let mut violations = self.problems;
        violations.extend(kept.into_iter().map(|l| l.v));
        let c = self.counts;
        json!({
            "versions": self.versions,
            "violations": violations,
            "total": self.total,
            "counts": { "1": c[0], "2": c[1], "3": c[2], "4": c[3], "5": c[4] },
            "files": self.files.len(),
            "listed": listed,
        })
    }
}

/// The top level of the results file: everything but `versions` and
/// `violations` is skipped.
struct Top<'a>(&'a mut Tally);

impl<'de> serde::de::Visitor<'de> for Top<'_> {
    type Value = ();
    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str("Code Analyzer results")
    }
    fn visit_map<A: serde::de::MapAccess<'de>>(self, mut map: A) -> Result<(), A::Error> {
        while let Some(key) = map.next_key::<String>()? {
            match key.as_str() {
                "violations" => map.next_value_seed(Each(&mut *self.0))?,
                "versions" => self.0.versions = map.next_value()?,
                _ => {
                    map.next_value::<serde::de::IgnoredAny>()?;
                }
            }
        }
        Ok(())
    }
}

/// The violations, handed to the tally one by one.
struct Each<'a>(&'a mut Tally);

impl<'de> serde::de::DeserializeSeed<'de> for Each<'_> {
    type Value = ();
    fn deserialize<D: serde::Deserializer<'de>>(self, d: D) -> Result<(), D::Error> {
        d.deserialize_any(self)
    }
}

impl<'de> serde::de::Visitor<'de> for Each<'_> {
    type Value = ();
    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str("a list of violations")
    }
    fn visit_unit<E>(self) -> Result<(), E> {
        Ok(())
    }
    fn visit_seq<A: serde::de::SeqAccess<'de>>(self, mut seq: A) -> Result<(), A::Error> {
        while let Some(v) = seq.next_element::<Value>()? {
            self.0.add(v);
        }
        Ok(())
    }
}

/// Reads Code Analyzer's results: see `Tally`.
fn tally_results(r: impl std::io::Read, keep: usize) -> R<Value> {
    use serde::Deserializer as _;
    let mut tally = Tally::new(keep);
    let mut de = serde_json::Deserializer::from_reader(r);
    de.deserialize_map(Top(&mut tally))
        .and_then(|()| de.end())
        .map_err(|_| bad("Couldn't read Code Analyzer's results."))?;
    Ok(tally.into_value())
}

fn read_results(path: &Path) -> R<Value> {
    let size = std::fs::metadata(path)
        .map_err(|_| bad("Code Analyzer didn't write its results."))?
        .len();
    if size > MAX_RESULTS {
        return Err(bad(
            "Code Analyzer found more violations than sfDesk can read.",
        ));
    }
    let f = std::fs::File::open(path)?;
    tally_results(std::io::BufReader::with_capacity(1 << 16, f), MAX_LISTED)
}

/// What to add to an error about the results, so it doesn't send people to a
/// report they already have.
pub fn reports_note(saved: &[String]) -> String {
    if let Some(html) = saved.iter().find(|n| n.ends_with(".html")) {
        format!(" The HTML report has every violation. It's in Downloads as “{html}”.")
    } else if !saved.is_empty() {
        format!(
            " Your {} in Downloads: {}. To read them in a browser, also turn on the HTML report under Report files.",
            if saved.len() == 1 { "report is" } else { "reports are" },
            saved.join(", ")
        )
    } else {
        " Turn on the HTML report under Report files, then scan again to read them in a browser."
            .into()
    }
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

/// The plugin's version, and the Java and Python versions some engines need.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tools {
    pub plugin: Option<String>,
    pub java: Option<String>,
    pub python: Option<String>,
}

/// `java -version` prints `openjdk version "21.0.2" …` or `java version "1.8.0_401"`.
pub fn java_version(out: &str) -> Option<String> {
    let i = out.find("version \"")?;
    let rest = &out[i + 9..];
    let v = &rest[..rest.find('"')?];
    let v = v
        .strip_prefix("1.")
        .filter(|s| s.starts_with('8') || s.starts_with('7'))
        .unwrap_or(v);
    Some(v.split(['_', '+']).next().unwrap_or(v).to_owned())
}

/// `python3 --version` prints `Python 3.12.1`.
pub fn python_version(out: &str) -> Option<String> {
    let line = out.lines().find(|l| l.trim().starts_with("Python 3"))?;
    Some(line.trim()["Python ".len()..].to_owned())
}

/// The plugin in `sf plugins --json`, which is a list (or a list in `result`).
pub fn plugin_version(stdout: &str) -> Option<String> {
    let start = stdout.find(['[', '{'])?;
    let v: Value = serde_json::from_str(stdout[start..].trim()).ok()?;
    let list = v.get("result").cloned().unwrap_or(v);
    list.as_array()?
        .iter()
        .find(|p| p.get("name").and_then(Value::as_str) == Some(PLUGIN))
        .and_then(|p| p.get("version").and_then(Value::as_str))
        .map(str::to_owned)
}

async fn tool_version(
    s: &sf::Sf,
    names: &[&str],
    arg: &str,
    parse: fn(&str) -> Option<String>,
) -> Option<String> {
    let cwd = std::env::temp_dir();
    for name in names {
        let Ok(path) = which::which_in(name, s.env_path.clone(), &cwd) else {
            continue;
        };
        if let Ok(out) = sf::exec(
            &path,
            &[arg.to_owned()],
            None,
            s.env_path.as_ref(),
            Duration::from_secs(20),
        )
        .await
        {
            if let Some(v) = parse(&format!("{}\n{}", out.stderr, out.stdout)) {
                return Some(v);
            }
        }
    }
    None
}

#[tauri::command]
pub async fn analyzer_tools(state: State<'_, AppState>) -> R<Tools> {
    let s = get_sf(&state).await?;
    let plugins = sf::exec(
        &s.path,
        &args(&["plugins", "--json"]),
        None,
        s.env_path.as_ref(),
        Duration::from_secs(90),
    )
    .await?;
    let pythons: &[&str] = if cfg!(windows) {
        &["python", "python3"]
    } else {
        &["python3", "python"]
    };
    let (java, python) = tokio::join!(
        tool_version(&s, &["java"], "-version", java_version),
        tool_version(&s, pythons, "--version", python_version)
    );
    Ok(Tools {
        plugin: plugin_version(&plugins.stdout),
        java,
        python,
    })
}

/// Installs Code Analyzer (`sf plugins install`). Salesforce signs the plugin, so sf
/// installs it without asking.
#[tauri::command]
pub async fn analyzer_install(state: State<'_, AppState>) -> R<Ran> {
    let s = get_sf(&state).await?;
    let a = args(&["plugins", "install", PLUGIN]);
    let out = cancellable(
        &state.analyzer_cancel,
        sf::exec(&s.path, &a, None, s.env_path.as_ref(), INSTALL_TIMEOUT),
    )
    .await?;
    if !out.status_ok {
        return Err(SfError::Command {
            message: error_text(&out.stderr, &out.stdout),
            name: None,
        });
    }
    Ok(Ran {
        command: sf::display_command("sf", &a),
        ms: out.ms,
        result: Value::Null,
    })
}

/// What sfDesk knows about a project folder.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub path: String,
    pub name: String,
    /// The parts of sfdx-project.json the pages use, if it has one.
    pub sfdx: Option<Value>,
    /// code-analyzer.yml or .yaml, when the project has its own settings.
    pub config_file: Option<String>,
    /// An ESLint configuration in the project folder.
    pub eslint_config: Option<String>,
    pub counts: Counts,
    /// More files than sfDesk counted.
    pub partial: bool,
}

#[derive(Debug, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Counts {
    pub apex: u32,
    pub triggers: u32,
    pub lwc: u32,
    pub aura: u32,
    pub visualforce: u32,
    pub flows: u32,
    pub javascript: u32,
    pub files: u32,
}

const SKIP_DIRS: &[&str] = &[
    "node_modules",
    ".git",
    ".sf",
    ".sfdx",
    ".localdevserver",
    ".husky",
    "coverage",
    ".vscode",
    ".idea",
];
const MAX_WALK: u32 = 60_000;

/// Counts the kinds of source files under `root`, up to `MAX_WALK` entries.
pub fn count_files(root: &Path) -> (Counts, bool) {
    let mut c = Counts::default();
    let mut stack = vec![(root.to_path_buf(), 0u8)];
    let mut seen = 0u32;
    while let Some((dir, depth)) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            seen += 1;
            if seen > MAX_WALK {
                return (c, true);
            }
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            let name = entry.file_name().to_string_lossy().to_lowercase();
            if kind.is_dir() {
                if depth < 20 && !SKIP_DIRS.contains(&name.as_str()) {
                    stack.push((entry.path(), depth + 1));
                }
                continue;
            }
            if !kind.is_file() {
                continue;
            }
            c.files += 1;
            let path = entry
                .path()
                .to_string_lossy()
                .replace('\\', "/")
                .to_lowercase();
            if name.ends_with(".cls") {
                c.apex += 1;
            } else if name.ends_with(".trigger") {
                c.triggers += 1;
            } else if name.ends_with(".flow-meta.xml") || name.ends_with(".flow") {
                c.flows += 1;
            } else if name.ends_with(".page") || name.ends_with(".component") {
                c.visualforce += 1;
            } else if name.ends_with(".cmp") || (name.ends_with(".app") && path.contains("/aura/"))
            {
                c.aura += 1;
            } else if name.ends_with(".js")
                || name.ends_with(".ts")
                || name.ends_with(".mjs")
                || name.ends_with(".cjs")
            {
                c.javascript += 1;
                if path.contains("/lwc/")
                    && !name.ends_with(".test.js")
                    && !path.contains("/__tests__/")
                {
                    let parent = entry
                        .path()
                        .parent()
                        .and_then(|p| p.file_name())
                        .map(|n| n.to_string_lossy().to_lowercase());
                    if parent.as_deref()
                        == Some(name.trim_end_matches(".js").trim_end_matches(".ts"))
                    {
                        c.lwc += 1;
                    }
                }
            }
        }
    }
    (c, false)
}

/// The parts of sfdx-project.json sfDesk shows.
pub fn sfdx_summary(v: &Value) -> Value {
    let dirs: Vec<Value> = v
        .get("packageDirectories")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .take(50)
                .map(|d| {
                    let mut m = Map::new();
                    for k in [
                        "path",
                        "package",
                        "versionName",
                        "versionNumber",
                        "versionDescription",
                        "default",
                        "definitionFile",
                    ] {
                        if let Some(x) = d.get(k) {
                            if x.is_string() || x.is_boolean() {
                                m.insert(k.into(), x.clone());
                            }
                        }
                    }
                    Value::Object(m)
                })
                .collect()
        })
        .unwrap_or_default();
    let aliases: Map<String, Value> = v
        .get("packageAliases")
        .and_then(Value::as_object)
        .map(|m| {
            m.iter()
                .take(500)
                .filter(|(_, id)| id.is_string())
                .map(|(k, id)| (k.clone(), id.clone()))
                .collect()
        })
        .unwrap_or_default();
    json!({
        "namespace": v.get("namespace").and_then(Value::as_str).unwrap_or(""),
        "sourceApiVersion": v.get("sourceApiVersion").and_then(Value::as_str),
        "packageDirectories": dirs,
        "packageAliases": aliases,
    })
}

pub fn inspect_project(root: &Path) -> Project {
    let name = root
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| root.to_string_lossy().into_owned());
    let sfdx = std::fs::read_to_string(root.join("sfdx-project.json"))
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .map(|v| sfdx_summary(&v));
    let config_file = ["code-analyzer.yml", "code-analyzer.yaml"]
        .iter()
        .find(|f| root.join(f).is_file())
        .map(|f| f.to_string());
    let eslint_config = [
        "eslint.config.js",
        "eslint.config.mjs",
        "eslint.config.cjs",
        ".eslintrc.js",
        ".eslintrc.cjs",
        ".eslintrc.json",
        ".eslintrc.yml",
        ".eslintrc.yaml",
    ]
    .iter()
    .find(|f| root.join(f).is_file())
    .map(|f| f.to_string());
    let (counts, partial) = count_files(root);
    Project {
        path: root.to_string_lossy().into_owned(),
        name,
        sfdx,
        config_file,
        eslint_config,
        counts,
        partial,
    }
}

/// Checks a project folder and says what's in it.
#[tauri::command]
pub async fn project_inspect(path: String) -> R<Project> {
    let root = check_workspace(&path)?;
    tauri::async_runtime::spawn_blocking(move || inspect_project(&root))
        .await
        .map_err(join_err)
}

/// Runs Code Analyzer. The result is sf's JSON results, plus the reports saved in
/// Downloads (`reports`, file names) and the project path.
#[tauri::command]
pub async fn analyzer_run(app: AppHandle, state: State<'_, AppState>, input: RunInput) -> R<Ran> {
    let root = check_workspace(&input.workspace)?;
    let p = plan(&input)?;
    let config = match &input.config {
        Some(c) => Some(c.to_json(&root)?),
        None => None,
    };
    let s = get_sf(&state).await?;
    let ws = project_workspace(&root).await?;
    let work = WorkDir::new()?;
    let results = work.file("results.json");
    let mut names = vec![(
        results.to_string_lossy().into_owned(),
        "results.json".to_owned(),
    )];
    let report_files: Vec<String> = p
        .reports
        .iter()
        .map(|ext| {
            let f = work
                .file(&format!("code-analyzer-report.{ext}"))
                .to_string_lossy()
                .into_owned();
            names.push((f.clone(), format!("code-analyzer-report.{ext}")));
            f
        })
        .collect();
    let config_path = match &config {
        Some(c) => {
            let f = work.file("code-analyzer.json");
            std::fs::write(&f, serde_json::to_vec_pretty(c).map_err(join_err)?)?;
            names.push((
                f.to_string_lossy().into_owned(),
                "code-analyzer.json".to_owned(),
            ));
            Some(f.to_string_lossy().into_owned())
        }
        None => None,
    };
    let a = run_args(
        &p,
        &ws,
        &results.to_string_lossy(),
        &report_files,
        config_path.as_deref(),
    );
    let command = shown_command(&root, &a, &names);
    let out = cancellable(
        &state.analyzer_cancel,
        sf::exec_in(
            &s.path,
            &a,
            None,
            Some(&root),
            s.env_path.as_ref(),
            RUN_TIMEOUT,
        ),
    )
    .await?;
    if !out.status_ok {
        return Err(SfError::Command {
            message: error_text(&out.stderr, &out.stdout),
            name: None,
        });
    }
    // Reports are saved before the results are read, so they're there even
    // when the results can't be shown.
    let project = root
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "project".into());
    let stamp = chrono_stamp();
    let mut saved = Vec::new();
    for (ext, f) in p.reports.iter().zip(&report_files) {
        let bytes = tokio::fs::read(f)
            .await
            .map_err(|_| bad(format!("Code Analyzer didn't write the .{ext} report.")))?;
        let name = save_download(
            &app,
            &state,
            format!("Code Analyzer {project} {stamp}"),
            ext.clone(),
            bytes,
        )
        .await?;
        if let Some(path) = state.last_saved.lock().map_err(join_err)?.clone() {
            state.analyzer_reports.lock().map_err(join_err)?.push(path);
        }
        saved.push(name);
    }
    let data = tauri::async_runtime::spawn_blocking(move || read_results(&results))
        .await
        .map_err(join_err)?
        .map_err(|e| match e {
            SfError::Invalid(m) => bad(format!("{m}{}", reports_note(&saved))),
            e => e,
        })?;
    Ok(Ran {
        command,
        ms: out.ms,
        result: json!({ "results": data, "reports": saved, "workspace": root.to_string_lossy(), "skipped": ws.skipped }),
    })
}

/// A date and time for report names, like 2026-12-01 0930.
fn chrono_stamp() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or_default();
    let (y, m, d, hh, mm) = civil(secs);
    format!("{y:04}-{m:02}-{d:02} {hh:02}{mm:02}")
}

/// UTC date and time from seconds since 1970 (Howard Hinnant's days-to-civil).
fn civil(secs: i64) -> (i64, u32, u32, u32, u32) {
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let y = yoe + era * 400 + i64::from(m <= 2);
    (y, m, d, (rem / 3600) as u32, ((rem % 3600) / 60) as u32)
}

#[tauri::command]
pub fn analyzer_cancel(state: State<'_, AppState>) -> R<()> {
    cancel(&state.analyzer_cancel)
}

/// Every rule Code Analyzer has for this project: `{rules: [{name, description,
/// engine, severity, tags, resources}]}`.
#[tauri::command]
pub async fn analyzer_rules(
    state: State<'_, AppState>,
    workspace: String,
    config: Option<Config>,
) -> R<Ran> {
    let root = check_workspace(&workspace)?;
    let config = match &config {
        Some(c) => Some(c.to_json(&root)?),
        None => None,
    };
    let s = get_sf(&state).await?;
    let ws = project_workspace(&root).await?;
    let work = WorkDir::new()?;
    let out_file = work.file("rules.json");
    let mut a = args(&["code-analyzer", "rules"]);
    a.extend(ws.args());
    a.extend(["--rule-selector".into(), "all".into()]);
    let mut names = vec![(
        out_file.to_string_lossy().into_owned(),
        "rules.json".to_owned(),
    )];
    if let Some(c) = &config {
        let f = work.file("code-analyzer.json");
        std::fs::write(&f, serde_json::to_vec_pretty(c).map_err(join_err)?)?;
        let f = f.to_string_lossy().into_owned();
        names.push((f.clone(), "code-analyzer.json".into()));
        a.extend(["--config-file".into(), f]);
    }
    a.extend([
        "--output-file".into(),
        out_file.to_string_lossy().into_owned(),
    ]);
    let command = shown_command(&root, &a, &names);
    let out = cancellable(
        &state.analyzer_rules_cancel,
        sf::exec_in(
            &s.path,
            &a,
            None,
            Some(&root),
            s.env_path.as_ref(),
            RULES_TIMEOUT,
        ),
    )
    .await?;
    if !out.status_ok {
        return Err(SfError::Command {
            message: error_text(&out.stderr, &out.stdout),
            name: None,
        });
    }
    Ok(Ran {
        command,
        ms: out.ms,
        result: read_json(&out_file, "rule list")?,
    })
}

#[tauri::command]
pub fn analyzer_rules_cancel(state: State<'_, AppState>) -> R<()> {
    cancel(&state.analyzer_rules_cancel)
}

/// A file inside the project, by its path relative to the project. Links and `..`
/// can't lead outside it.
pub fn project_file(root: &Path, file: &str) -> R<PathBuf> {
    let rel = file.trim().replace('\\', "/");
    let rel = rel.trim_start_matches('/');
    if rel.is_empty() || rel.len() > 1000 || rel.chars().any(char::is_control) {
        return Err(bad("That isn't a file in the project."));
    }
    let real = crate::sf::real_path(&root.join(rel))
        .map_err(|_| bad("That file isn't there any more."))?;
    if !real.starts_with(root) || !real.is_file() {
        return Err(bad("That isn't a file in the project."));
    }
    Ok(real)
}

/// Lines `from` to `to` of a file in the project, with a few lines around them.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    pub first: u32,
    pub lines: Vec<String>,
    pub total: u32,
}

pub fn source_lines(text: &str, from: u32, to: u32, around: u32) -> Source {
    let all: Vec<&str> = text.lines().collect();
    let total = all.len() as u32;
    let from = from.max(1);
    let to = to.max(from).min(from + 400);
    let first = from.saturating_sub(around).max(1);
    let last = (to + around).min(total);
    let lines = if total == 0 || first > total {
        Vec::new()
    } else {
        all[(first - 1) as usize..last as usize]
            .iter()
            .map(|l| l.chars().take(2000).collect())
            .collect()
    };
    Source {
        first,
        lines,
        total,
    }
}

#[tauri::command]
pub async fn analyzer_source(workspace: String, file: String, from: u32, to: u32) -> R<Source> {
    let root = check_workspace(&workspace)?;
    let path = project_file(&root, &file)?;
    tauri::async_runtime::spawn_blocking(move || -> R<Source> {
        if std::fs::metadata(&path)?.len() > MAX_SOURCE {
            return Err(bad("That file is too big to show here."));
        }
        let bytes = std::fs::read(&path)?;
        Ok(source_lines(&String::from_utf8_lossy(&bytes), from, to, 4))
    })
    .await
    .map_err(join_err)?
}

/// Opens a project file in the app the computer uses for it, or shows it in its folder.
#[tauri::command]
pub fn analyzer_open_file(workspace: String, file: String, reveal: bool) -> R<()> {
    let root = check_workspace(&workspace)?;
    let path = project_file(&root, &file)?;
    let r = if reveal {
        tauri_plugin_opener::reveal_item_in_dir(&path)
    } else {
        tauri_plugin_opener::open_path(&path, None::<&str>)
    };
    r.map_err(|e| bad(format!("Couldn't open the file: {e}")))
}

/// Opens a report saved this session, or shows it in its folder.
#[tauri::command]
pub fn analyzer_open_report(state: State<'_, AppState>, name: String, reveal: bool) -> R<()> {
    let path = state
        .analyzer_reports
        .lock()
        .map_err(join_err)?
        .iter()
        .rev()
        .find(|p| {
            p.file_name()
                .map(|n| n.to_string_lossy() == name.as_str())
                .unwrap_or(false)
        })
        .cloned()
        .ok_or_else(|| bad("That report isn't in Downloads any more."))?;
    let r = if reveal {
        tauri_plugin_opener::reveal_item_in_dir(&path)
    } else {
        tauri_plugin_opener::open_path(&path, None::<&str>)
    };
    r.map_err(|e| bad(format!("Couldn't open the report: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input() -> RunInput {
        RunInput {
            workspace: "/tmp".into(),
            selectors: vec![
                "pmd:Recommended".into(),
                "eslint:(Security,Performance):(1,2)".into(),
            ],
            targets: vec![
                "force-app/main/default/classes".into(),
                "force-app/**/*.trigger".into(),
            ],
            target_org: None,
            include_fixes: true,
            include_suggestions: false,
            no_suppressions: true,
            reports: vec!["html".into(), "sarif".into(), "html".into()],
            config: None,
        }
    }

    #[test]
    fn plans_and_builds_arguments() {
        let mut p = plan(&input()).unwrap();
        assert_eq!(p.reports, vec!["html", "sarif"]);
        (p.fixes, p.suggestions, p.no_suppressions) = (true, false, true);
        let a = run_args(
            &p,
            &Workspace {
                entries: vec![".".into()],
                skipped: vec![],
            },
            "/t/results.json",
            &["/t/r.html".into()],
            Some("/t/c.json"),
        );
        assert_eq!(
            a.join(" "),
            "code-analyzer run --workspace . --target force-app/main/default/classes --target force-app/**/*.trigger \
             --rule-selector pmd:Recommended --rule-selector eslint:(Security,Performance):(1,2) --config-file /t/c.json \
             --include-fixes --no-suppressions --output-file /t/results.json --output-file /t/r.html"
        );
        let shown = shown_command(
            Path::new("/Users/me/my project"),
            &a,
            &[("/t/results.json".into(), "results.json".into())],
        );
        assert!(shown.starts_with("cd \"/Users/me/my project\" && sf code-analyzer run"));
        assert!(shown.contains("--output-file results.json"));
    }

    #[test]
    fn refuses_unsafe_values() {
        assert!(check_selector("pmd:Recommended").is_ok());
        assert!(check_selector("@lwc/lwc/no-api-reassignments").is_ok());
        assert!(check_selector("--json").is_err());
        assert!(check_selector("pmd Recommended").is_err());
        assert!(check_selector("pmd;rm").is_err());
        assert!(check_target("../secrets").is_err());
        assert!(check_target("force-app/../../x").is_err());
        assert!(check_target("/etc/passwd").is_err());
        assert!(check_target("C:/Windows").is_err());
        assert!(check_target("a,b").is_err());
        assert_eq!(check_target("force-app\\main").unwrap(), "force-app/main");
        assert!(check_workspace("relative/path").is_err());
        assert!(check_workspace("/definitely/not/here/sfdesk").is_err());
        let mut i = input();
        i.reports = vec!["exe".into()];
        assert!(plan(&i).is_err());
        let mut i = input();
        i.selectors.clear();
        assert!(plan(&i).is_err());
        let mut i = input();
        i.target_org = Some("me@x.com; rm".into());
        assert!(plan(&i).is_err());
    }

    #[test]
    fn writes_a_configuration_file() {
        let mut c = Config::default();
        c.engines.pmd.custom_rulesets = vec!["rules/apex.xml".into(), "  ".into()];
        c.engines
            .pmd
            .file_extensions
            .insert("apex".into(), vec![".CLS".into(), ".trigger".into()]);
        c.engines.cpd.minimum_tokens.insert("apex".into(), 75);
        c.engines.eslint.disable_react_base_config = Some(true);
        c.engines.sfge.java_max_heap_size = Some("4g".into());
        c.engines.sfge.java_thread_count = Some(4);
        c.engines.regex.custom_rules.push(RegexRule {
            name: "NoTodo".into(),
            regex: "/TODO/gi".into(),
            regex_ignore: None,
            file_extensions: vec![".cls".into()],
            description: "No TODO comments".into(),
            violation_message: None,
            severity: Some(4),
            tags: vec!["Custom".into()],
        });
        c.ignores = vec!["**/staticresources/**".into()];
        c.rules.insert(
            "pmd".into(),
            BTreeMap::from([(
                "ApexDoc".to_string(),
                RuleOverride {
                    disabled: Some(true),
                    ..Default::default()
                },
            )]),
        );
        let v = c.to_json(Path::new("/p")).unwrap();
        assert_eq!(v["config_root"], "/p");
        assert_eq!(
            v["engines"]["pmd"]["custom_rulesets"],
            json!(["rules/apex.xml"])
        );
        assert_eq!(
            v["engines"]["pmd"]["file_extensions"]["apex"],
            json!([".cls", ".trigger"])
        );
        assert_eq!(v["engines"]["cpd"]["minimum_tokens"]["apex"], 75);
        assert_eq!(v["engines"]["eslint"]["disable_react_base_config"], true);
        assert_eq!(v["engines"]["sfge"]["java_max_heap_size"], "4g");
        assert_eq!(
            v["engines"]["regex"]["custom_rules"]["NoTodo"]["severity"],
            4
        );
        assert_eq!(v["ignores"]["files"], json!(["**/staticresources/**"]));
        assert_eq!(v["rules"]["pmd"]["ApexDoc"]["disabled"], true);
        assert!(v.get("engines").unwrap().get("flow").is_none());

        let mut c = Config::default();
        c.engines
            .pmd
            .file_extensions
            .insert("cobol".into(), vec![".cbl".into()]);
        assert!(c.to_json(Path::new("/p")).is_err());
        let mut c = Config::default();
        c.engines.sfge.java_max_heap_size = Some("lots".into());
        assert!(c.to_json(Path::new("/p")).is_err());
        let mut c = Config::default();
        c.rules.insert("nope".into(), BTreeMap::new());
        assert!(c.to_json(Path::new("/p")).is_err());
        let mut c = Config::default();
        c.engines.regex.custom_rules.push(RegexRule {
            name: "Bad name".into(),
            regex: "/x/".into(),
            regex_ignore: None,
            file_extensions: vec![".cls".into()],
            description: "x".into(),
            violation_message: None,
            severity: None,
            tags: vec![],
        });
        assert!(c.to_json(Path::new("/p")).is_err());
        // An empty configuration only names the project.
        assert_eq!(
            Config::default().to_json(Path::new("/p")).unwrap(),
            json!({ "config_root": "/p" })
        );
    }

    #[test]
    fn reads_tool_versions() {
        assert_eq!(
            java_version("openjdk version \"21.0.2\" 2024-01-16\nOpenJDK Runtime"),
            Some("21.0.2".into())
        );
        assert_eq!(
            java_version("java version \"1.8.0_401\""),
            Some("8.0".into())
        );
        assert_eq!(java_version("command not found"), None);
        assert_eq!(python_version("Python 3.12.1\n"), Some("3.12.1".into()));
        assert_eq!(python_version("Python 2.7.18"), None);
        let list =
            r#"[{"name":"@salesforce/plugin-code-analyzer","version":"5.16.0","type":"user"}]"#;
        assert_eq!(plugin_version(list), Some("5.16.0".into()));
        assert_eq!(
            plugin_version(&format!("warning\n{{\"status\":0,\"result\":{list}}}")),
            Some("5.16.0".into())
        );
        assert_eq!(plugin_version("[]"), None);
    }

    #[test]
    fn reads_sf_errors() {
        let e = "\u{1b}[31mError (1): Rule selector 'pmd:Nope' matched no rules.\u{1b}[39m\nTry again.\n\nmore";
        assert_eq!(
            error_text(e, ""),
            "Rule selector 'pmd:Nope' matched no rules.\nTry again."
        );
        assert_eq!(error_text("", "a\nb"), "a\nb");
        assert_eq!(
            error_text("", ""),
            "Code Analyzer stopped without saying why."
        );
    }

    #[test]
    fn shows_source_around_a_line() {
        let text = (1..=20)
            .map(|n| format!("line {n}"))
            .collect::<Vec<_>>()
            .join("\n");
        let s = source_lines(&text, 10, 11, 2);
        assert_eq!(s.first, 8);
        assert_eq!(s.lines.first().unwrap(), "line 8");
        assert_eq!(s.lines.last().unwrap(), "line 13");
        assert_eq!(s.total, 20);
        let s = source_lines(&text, 1, 1, 4);
        assert_eq!(s.first, 1);
        assert_eq!(s.lines.len(), 5);
        let s = source_lines(&text, 50, 52, 4);
        assert!(s.lines.is_empty());
    }

    #[test]
    fn keeps_files_inside_the_project() {
        let root = std::env::temp_dir().join(format!("sfdesk-ca-test-{}", std::process::id()));
        let classes = root.join("force-app/main/default/classes");
        let lwc = root.join("force-app/main/default/lwc/hello");
        std::fs::create_dir_all(&classes).unwrap();
        std::fs::create_dir_all(&lwc).unwrap();
        std::fs::create_dir_all(root.join("node_modules/x")).unwrap();
        std::fs::write(classes.join("A.cls"), "public class A {}").unwrap();
        std::fs::write(classes.join("A.cls-meta.xml"), "<x/>").unwrap();
        std::fs::write(lwc.join("hello.js"), "export default 1").unwrap();
        std::fs::write(lwc.join("hello.html"), "<template></template>").unwrap();
        std::fs::write(root.join("node_modules/x/index.js"), "").unwrap();
        std::fs::write(root.join("sfdx-project.json"), r#"{"packageDirectories":[{"path":"force-app","default":true,"package":"App"}],"namespace":"","packageAliases":{"App":"0Ho000000000001"}}"#).unwrap();
        std::fs::write(root.join("code-analyzer.yml"), "engines: {}").unwrap();
        let real = check_workspace(&root.to_string_lossy()).unwrap();
        let p = inspect_project(&real);
        assert_eq!(p.counts.apex, 1);
        assert_eq!(p.counts.lwc, 1);
        assert_eq!(p.counts.javascript, 1);
        assert_eq!(p.config_file.as_deref(), Some("code-analyzer.yml"));
        assert_eq!(
            p.sfdx.as_ref().unwrap()["packageDirectories"][0]["package"],
            "App"
        );
        assert!(project_file(&real, "force-app/main/default/classes/A.cls").is_ok());
        assert!(project_file(&real, "/force-app/main/default/classes/A.cls").is_ok());
        assert!(project_file(&real, "../etc/passwd").is_err());
        assert!(project_file(&real, "force-app").is_err());
        std::fs::remove_dir_all(&root).unwrap();
    }

    fn found(rule: &str, severity: Value, file: &str, line: u64) -> Value {
        json!({
            "rule": rule,
            "engine": "pmd",
            "severity": severity,
            "tags": ["Recommended"],
            "primaryLocationIndex": 0,
            "locations": [{ "file": file, "startLine": line }],
            "message": "m",
            "resources": [],
        })
    }

    #[test]
    fn reads_results_one_violation_at_a_time() {
        let mut list = vec![
            found("ApexDoc", json!(4), "classes/B.cls", 3),
            found("ApexCRUDViolation", json!(2), "classes/A.cls", 9),
            found("ApexDoc", json!(4), "classes/A.cls", 1),
            found("UnexpectedEngineError", json!(1), "", 0),
            found("AvoidGlobalModifier", json!(3), "./classes/C.cls", 2),
            found("Odd", json!("high"), "classes\\C.cls", 5),
            found("ApexDoc", json!(4), "classes/A.cls", 7),
        ];
        list.push(json!({ "rule": "NoLocations", "severity": 5 }));
        let raw = json!({
            "runDir": "/tmp",
            "violationCounts": { "total": 8 },
            "versions": { "code-analyzer": "5.17.0", "pmd": "7.26.0" },
            "violations": list,
        });
        let text = serde_json::to_vec_pretty(&raw).unwrap();

        // Everything fits.
        let all = tally_results(text.as_slice(), 100).unwrap();
        assert_eq!(all["total"], 7);
        assert_eq!(all["listed"], 7);
        assert_eq!(
            all["counts"],
            json!({ "1": 0, "2": 1, "3": 2, "4": 3, "5": 1 })
        );
        // classes/A.cls, B.cls and C.cls (written two ways).
        assert_eq!(all["files"], 3);
        assert_eq!(all["versions"]["pmd"], "7.26.0");
        assert!(all.get("runDir").is_none());

        // Only the three that sort first are listed, engine errors first, but
        // the counts still cover everything.
        let some = tally_results(text.as_slice(), 3).unwrap();
        assert_eq!(some["total"], 7);
        assert_eq!(some["listed"], 3);
        assert_eq!(some["counts"], all["counts"]);
        assert_eq!(some["files"], 3);
        let rules: Vec<&str> = some["violations"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v["rule"].as_str().unwrap())
            .collect();
        assert_eq!(
            rules,
            [
                "UnexpectedEngineError",
                "ApexCRUDViolation",
                "AvoidGlobalModifier",
                "Odd"
            ]
        );

        // Ties keep going by file, then line.
        let lows = tally_results(text.as_slice(), 6).unwrap();
        let tail: Vec<(String, u64)> = lows["violations"].as_array().unwrap()[4..]
            .iter()
            .map(|v| {
                let l = &v["locations"][0];
                (
                    l["file"].as_str().unwrap().to_owned(),
                    l["startLine"].as_u64().unwrap(),
                )
            })
            .collect();
        assert_eq!(
            tail,
            [
                ("classes/A.cls".to_owned(), 1),
                ("classes/A.cls".to_owned(), 7),
                ("classes/B.cls".to_owned(), 3)
            ]
        );
    }

    #[test]
    fn reads_results_without_violations() {
        let empty = tally_results(br#"{"violations": [], "versions": {}}"#.as_slice(), 10).unwrap();
        assert_eq!(empty["total"], 0);
        assert_eq!(empty["violations"], json!([]));
        let none = tally_results(br#"{"violations": null}"#.as_slice(), 10).unwrap();
        assert_eq!(none["listed"], 0);
        assert!(tally_results(br#"{"violations": [}"#.as_slice(), 10).is_err());
        assert!(tally_results(b"[]".as_slice(), 10).is_err());
        assert!(tally_results(br#"{"violations": []} extra"#.as_slice(), 10).is_err());
    }

    #[test]
    fn points_to_saved_reports() {
        let html = reports_note(&[
            "Code Analyzer p 2026-12-04 0215.csv".into(),
            "Code Analyzer p 2026-12-04 0215.html".into(),
        ]);
        assert!(html.contains("HTML report has every violation"));
        assert!(html.contains("“Code Analyzer p 2026-12-04 0215.html”"));
        assert!(!html.contains("turn on"));
        let csv = reports_note(&["a.csv".into()]);
        assert!(csv.contains("Your report is in Downloads: a.csv."));
        assert!(csv.contains("also turn on the HTML report"));
        let none = reports_note(&[]);
        assert!(none.contains("Turn on the HTML report"));
    }

    #[test]
    fn dates_report_names() {
        assert_eq!(civil(0), (1970, 1, 1, 0, 0));
        assert_eq!(civil(1_796_115_600), (2026, 12, 1, 9, 0));
    }

    #[cfg(unix)]
    #[test]
    fn workspace_leaves_out_what_code_analyzer_cant_read() {
        use std::os::unix::fs::symlink;
        let root = std::env::temp_dir().join(format!("sfdesk-ws-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let mk = |p: &str| std::fs::create_dir_all(root.join(p)).unwrap();
        let touch = |p: &str| std::fs::write(root.join(p), "x").unwrap();
        mk("force-app/main/default/classes");
        touch("force-app/main/default/classes/A.cls");
        touch("sfdx-project.json");
        mk(".sfdx/tools");
        mk("output/import-regression/src");
        touch("output/import-regression/src/a.js");
        touch("output/import-regression/package.json");
        symlink(
            root.join("gone"),
            root.join("output/import-regression/node_modules"),
        )
        .unwrap();
        symlink(root.join("nowhere.txt"), root.join("output/stale.txt")).unwrap();
        mk("output/weird,name");
        mk("scripts/back");
        symlink(root.join("scripts"), root.join("scripts/back/up")).unwrap();
        touch("scripts/run.sh");

        let ws = workspace_for(&root);
        assert_eq!(
            ws.entries,
            [
                "force-app",
                "output/import-regression/package.json",
                "output/import-regression/src",
                "scripts/run.sh",
                "sfdx-project.json"
            ]
        );
        assert_eq!(
            ws.skipped,
            [
                Skipped {
                    path: "output/stale.txt".into(),
                    why: "missing"
                },
                Skipped {
                    path: "scripts/back/up".into(),
                    why: "loop"
                },
                Skipped {
                    path: "output/weird,name".into(),
                    why: "name"
                },
            ]
        );
        assert_eq!(
            ws.fit(&[
                "output".into(),
                "force-app/main/default/classes".into(),
                "scripts/**/*.sh".into()
            ]),
            [
                "output/import-regression/package.json",
                "output/import-regression/src",
                "force-app/main/default/classes",
                "scripts/**/*.sh"
            ]
        );
        assert!(ws
            .args()
            .starts_with(&["--workspace".into(), "force-app".into()]));

        // Nothing to leave out: Code Analyzer gets the whole project.
        std::fs::remove_dir_all(root.join("output")).unwrap();
        std::fs::remove_dir_all(root.join("scripts")).unwrap();
        let ws = workspace_for(&root);
        assert_eq!(ws.entries, ["."]);
        assert!(ws.skipped.is_empty());
        std::fs::remove_dir_all(&root).unwrap();
    }
}
