//! The commands behind the Deploy & Retrieve page: what a project holds, what
//! an org holds, package.xml files, comparing the project with the org before a
//! deploy or a retrieve, deploying (followed until Salesforce is done), quick
//! deploys of a validation, and retrieving into the project.
//!
//! Rules this module keeps:
//! - Metadata type names are checked before they go on sf's command line;
//!   member names only ever go into a package.xml file, escaped.
//! - Comparing never touches the project or the org's source tracking: the org's
//!   copy is retrieved in metadata format into a private temporary folder and
//!   converted there.
//! - Deploys to production (or an org that can't be checked) need the same
//!   confirmation as anonymous Apex (see `guard`). Validations don't change the
//!   org, so they don't ask.

use crate::analyzer::check_workspace;
use crate::commands::{args, cancel, cancellable, get_sf, join_err, org_class, AppState, QUICK, R};
use crate::devtools::check_id;
use crate::packages::check_package_path;
use crate::sf::{self, Ran, SfError};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::State;

/// Most members one package.xml may name. A retrieve returns at most 10,000 files.
const MAX_MEMBERS: usize = 10_000;
/// Largest file the comparison reads to tell whether it changed.
const MAX_COMPARE: u64 = 20 * 1024 * 1024;
/// Largest file the diff view shows.
const MAX_SHOW: u64 = 2 * 1024 * 1024;
/// Most files sfDesk lists in the project or the org's copy.
const MAX_FILES: usize = 100_000;
/// Reading the project, listing metadata or starting a deploy.
const LIST: Duration = Duration::from_secs(5 * 60);
/// Retrieving for a comparison or into the project.
const RETRIEVE: Duration = Duration::from_secs(35 * 60);

fn bad(m: impl Into<String>) -> SfError {
    SfError::Invalid(m.into())
}

// ---------------------------------------------------------------------------
// Checking what comes from the page
// ---------------------------------------------------------------------------

/// A metadata type, like ApexClass or CustomField. It goes on the command line.
pub fn check_type(t: &str) -> R<String> {
    let ok = !t.is_empty()
        && t.len() <= 80
        && t.starts_with(|c: char| c.is_ascii_alphabetic())
        && t.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
    if ok {
        Ok(t.to_owned())
    } else {
        Err(bad(format!("\"{t}\" isn't a metadata type.")))
    }
}

/// A member of a type: a component's full name, like Account.Region__c,
/// `Account-Account Layout` or `Reports/Pipeline`, or `*` for all of them. It
/// only goes into a package.xml file.
pub fn check_member(m: &str) -> R<String> {
    let ok = !m.trim().is_empty() && m.chars().count() <= 255 && !m.chars().any(char::is_control);
    if ok {
        Ok(m.to_owned())
    } else {
        Err(bad(
            "A component name is empty, too long or has a line break.",
        ))
    }
}

/// A test class, or a class and method: `AccountTest`, `ns.AccountTest`,
/// `AccountTest.testInsert`.
pub fn check_test_name(n: &str) -> R<String> {
    let n = n.trim();
    let part = |p: &str| {
        !p.is_empty()
            && p.len() <= 80
            && p.starts_with(|c: char| c.is_ascii_alphabetic())
            && p.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
    };
    let parts: Vec<&str> = n.split('.').collect();
    if (1..=3).contains(&parts.len()) && parts.iter().all(|p| part(p)) {
        Ok(n.to_owned())
    } else {
        Err(bad(format!("\"{n}\" isn't the name of a test class.")))
    }
}

/// One type and the members picked of it.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct Item {
    #[serde(rename = "type")]
    pub kind: String,
    pub members: Vec<String>,
}

/// The items, checked, sorted and without repeats.
pub fn check_items(items: &[Item]) -> R<Vec<Item>> {
    let mut by_type: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut count = 0usize;
    for it in items {
        let t = check_type(&it.kind)?;
        let list = by_type.entry(t).or_default();
        for m in &it.members {
            let m = check_member(m)?;
            if !list.contains(&m) {
                list.push(m);
                count += 1;
            }
        }
    }
    if count == 0 {
        return Err(bad("Pick at least one item."));
    }
    if count > MAX_MEMBERS {
        return Err(bad(format!(
            "That's {count} items. Salesforce takes up to 10,000 at a time."
        )));
    }
    Ok(by_type
        .into_iter()
        .filter(|(_, m)| !m.is_empty())
        .map(|(kind, mut members)| {
            // `*` first, then by name, as sf writes them.
            members.sort_by(|a, b| (a != "*").cmp(&(b != "*")).then_with(|| a.cmp(b)));
            Item { kind, members }
        })
        .collect())
}

/// An API version like 62.0.
pub fn check_version(v: &str) -> R<String> {
    let ok = v.split_once('.').is_some_and(|(a, b)| {
        (1..=3).contains(&a.len()) && a.chars().all(|c| c.is_ascii_digit()) && b == "0"
    });
    if ok {
        Ok(v.to_owned())
    } else {
        Err(bad("The API version should look like 62.0."))
    }
}

// ---------------------------------------------------------------------------
// package.xml
// ---------------------------------------------------------------------------

fn escape_xml(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(c),
        }
    }
    out
}

fn unescape_xml(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        let tail = &rest[i..];
        let Some(end) = tail.find(';').filter(|e| *e <= 10) else {
            out.push('&');
            rest = &tail[1..];
            continue;
        };
        let name = &tail[1..end];
        let c = match name {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            _ => name
                .strip_prefix("#x")
                .or_else(|| name.strip_prefix("#X"))
                .and_then(|h| u32::from_str_radix(h, 16).ok())
                .or_else(|| name.strip_prefix('#').and_then(|d| d.parse().ok()))
                .and_then(char::from_u32),
        };
        match c {
            Some(c) => {
                out.push(c);
                rest = &tail[end + 1..];
            }
            None => {
                out.push('&');
                rest = &tail[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// A package.xml for these items, written the way sf writes them.
pub fn manifest_xml(items: &[Item], version: Option<&str>) -> String {
    let mut s = String::from(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<Package xmlns=\"http://soap.sforce.com/2006/04/metadata\">\n",
    );
    for it in items {
        s.push_str("    <types>\n");
        for m in &it.members {
            s.push_str(&format!("        <members>{}</members>\n", escape_xml(m)));
        }
        s.push_str(&format!(
            "        <name>{}</name>\n    </types>\n",
            escape_xml(&it.kind)
        ));
    }
    if let Some(v) = version {
        s.push_str(&format!("    <version>{}</version>\n", escape_xml(v)));
    }
    s.push_str("</Package>\n");
    s
}

/// What a package.xml names.
#[derive(Debug, Default, Serialize, PartialEq)]
pub struct Manifest {
    pub items: Vec<Item>,
    pub version: Option<String>,
}

/// The text between each `<tag>` and `</tag>` in `s`, in order.
fn tag_texts<'a>(s: &'a str, tag: &str) -> Vec<&'a str> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let mut out = Vec::new();
    let mut rest = s;
    while let Some(i) = rest.find(&open) {
        let after = &rest[i + open.len()..];
        let Some(j) = after.find(&close) else { break };
        out.push(&after[..j]);
        rest = &after[j + close.len()..];
    }
    out
}

/// Reads a package.xml: each `<types>` block's members and name, and the version.
/// Comments are skipped. Anything that isn't a manifest is refused.
pub fn parse_manifest(text: &str) -> R<Manifest> {
    let text = text.trim_start_matches('\u{feff}');
    // Drop comments, so a commented-out type doesn't count.
    let mut clean = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(i) = rest.find("<!--") {
        clean.push_str(&rest[..i]);
        match rest[i..].find("-->") {
            Some(j) => rest = &rest[i + j + 3..],
            None => {
                rest = "";
                break;
            }
        }
    }
    clean.push_str(rest);
    if !clean.contains("<Package") {
        return Err(bad("That file isn't a package.xml."));
    }
    let mut items = Vec::new();
    for block in tag_texts(&clean, "types") {
        let name = tag_texts(block, "name")
            .first()
            .map(|n| unescape_xml(n.trim()));
        let Some(name) = name.filter(|n| !n.is_empty()) else {
            continue;
        };
        let members: Vec<String> = tag_texts(block, "members")
            .iter()
            .map(|m| unescape_xml(m.trim()))
            .filter(|m| !m.is_empty())
            .collect();
        items.push(Item {
            kind: name,
            members,
        });
    }
    let version = tag_texts(&clean, "version")
        .last()
        .map(|v| v.trim().to_owned())
        .filter(|v| check_version(v).is_ok());
    Ok(Manifest { items, version })
}

// ---------------------------------------------------------------------------
// The project
// ---------------------------------------------------------------------------

/// The project folder: it must have an sfdx-project.json.
fn project_root(p: &str) -> R<PathBuf> {
    let root = check_workspace(p)?;
    if !root.join("sfdx-project.json").is_file() {
        return Err(bad(
            "That folder has no sfdx-project.json. Choose the project's root folder.",
        ));
    }
    Ok(root)
}

/// The project's package folders, relative and checked, the default one first.
pub fn package_dirs(root: &Path) -> R<Vec<String>> {
    let text = std::fs::read_to_string(root.join("sfdx-project.json"))?;
    let v: Value =
        serde_json::from_str(&text).map_err(|_| bad("sfdx-project.json isn't valid JSON."))?;
    let mut dirs: Vec<(bool, String)> = Vec::new();
    for d in v
        .get("packageDirectories")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let Some(p) = d.get("path").and_then(Value::as_str) else {
            continue;
        };
        let rel = check_package_path(p)?;
        let rel = rel.trim_end_matches('/').to_owned();
        let real = crate::sf::real_path(&root.join(&rel));
        // Only folders that exist and are really inside the project.
        if real
            .as_ref()
            .is_ok_and(|r| r.starts_with(root) && r.is_dir())
            && !dirs.iter().any(|(_, x)| *x == rel)
        {
            let default = d.get("default").and_then(Value::as_bool).unwrap_or(false);
            dirs.push((default, rel));
        }
    }
    if dirs.is_empty() {
        return Err(bad(
            "sfdx-project.json lists no package folders that exist, like force-app.",
        ));
    }
    dirs.sort_by_key(|(default, _)| !*default);
    Ok(dirs.into_iter().map(|(_, d)| d).collect())
}

/// A path relative to `root` with `/`, or None when it isn't inside.
fn rel_to(root: &Path, p: &Path) -> Option<String> {
    let r = p.strip_prefix(root).ok()?;
    let s = r.to_string_lossy().replace('\\', "/");
    (!s.is_empty()).then_some(s)
}

/// Folders never looked into when listing a project's files.
const SKIP: &[&str] = &[
    "node_modules",
    ".git",
    ".sf",
    ".sfdx",
    ".localdevserver",
    ".husky",
    ".vscode",
    ".idea",
];

/// Every file under `dir`, without following links, up to `MAX_FILES`.
fn walk(dir: &Path, skip: bool) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&d) else {
            continue;
        };
        let mut list: Vec<_> = entries.flatten().collect();
        list.sort_by_key(|e| e.file_name());
        for e in list {
            let Ok(kind) = e.file_type() else { continue };
            let name = e.file_name().to_string_lossy().into_owned();
            if kind.is_dir() {
                if !(skip && SKIP.contains(&name.as_str())) {
                    stack.push(e.path());
                }
            } else if kind.is_file() {
                out.push(e.path());
                if out.len() >= MAX_FILES {
                    return out;
                }
            }
        }
    }
    out.sort();
    out
}

// ---------------------------------------------------------------------------
// .forceignore
// ---------------------------------------------------------------------------

/// The project's .forceignore, read the way git reads .gitignore, plus the files
/// sf always leaves out (dot files and .dup files).
#[derive(Debug, Default)]
pub struct Ignore {
    rules: Vec<Rule>,
}

#[derive(Debug)]
struct Rule {
    negate: bool,
    dir_only: bool,
    /// Matched against the whole path, not just a name at any depth.
    anchored: bool,
    parts: Vec<String>,
}

impl Ignore {
    pub fn parse(text: &str) -> Self {
        let mut rules = Vec::new();
        for line in [
            "**/*.dup",
            "**/.*",
            "**/package2-descriptor.json",
            "**/package2-manifest.json",
        ]
        .into_iter()
        .chain(text.lines())
        {
            let mut l = line.trim_end();
            if l.trim().is_empty() || l.starts_with('#') {
                continue;
            }
            l = l.trim_start();
            let negate = l.starts_with('!');
            if negate {
                l = &l[1..];
            }
            let dir_only = l.ends_with('/');
            let l = l.trim_end_matches('/');
            let anchored = l.contains('/');
            let l = l.trim_start_matches('/');
            if l.is_empty() {
                continue;
            }
            rules.push(Rule {
                negate,
                dir_only,
                anchored,
                parts: l.split('/').map(str::to_owned).collect(),
            });
        }
        Ignore { rules }
    }

    pub fn load(root: &Path) -> Self {
        Self::parse(&std::fs::read_to_string(root.join(".forceignore")).unwrap_or_default())
    }

    /// Whether a file, given relative to the project with `/`, is left out.
    pub fn denies(&self, rel: &str) -> bool {
        let segs: Vec<&str> = rel.split('/').filter(|s| !s.is_empty()).collect();
        let mut denied = false;
        for r in &self.rules {
            // The file itself, or any folder it's in.
            let hit = (1..=segs.len()).any(|n| {
                let is_dir = n < segs.len();
                (!r.dir_only || is_dir) && r.matches(&segs[..n])
            });
            if hit {
                denied = !r.negate;
            }
        }
        denied
    }
}

impl Rule {
    fn matches(&self, path: &[&str]) -> bool {
        let pat: Vec<&str> = self.parts.iter().map(String::as_str).collect();
        if self.anchored {
            glob_parts(&pat, path)
        } else {
            // A bare name matches at any depth.
            path.last().is_some_and(|last| glob(pat[0], last))
        }
    }
}

fn glob_parts(pat: &[&str], path: &[&str]) -> bool {
    match pat.first() {
        None => path.is_empty(),
        Some(&"**") => (0..=path.len()).any(|i| glob_parts(&pat[1..], &path[i..])),
        Some(p) => !path.is_empty() && glob(p, path[0]) && glob_parts(&pat[1..], &path[1..]),
    }
}

/// `*`, `?` and `[abc]` within one path segment.
fn glob(pat: &str, s: &str) -> bool {
    let p: Vec<char> = pat.chars().collect();
    let t: Vec<char> = s.chars().collect();
    fn go(p: &[char], t: &[char]) -> bool {
        match p.first() {
            None => t.is_empty(),
            Some('*') => (0..=t.len()).any(|i| go(&p[1..], &t[i..])),
            Some('?') => !t.is_empty() && go(&p[1..], &t[1..]),
            Some('[') => {
                let Some(end) = p.iter().position(|c| *c == ']').filter(|e| *e > 1) else {
                    return !t.is_empty() && t[0] == '[' && go(&p[1..], &t[1..]);
                };
                let Some(&c) = t.first() else { return false };
                let set = &p[1..end];
                let (neg, set) = match set.first() {
                    Some('!') | Some('^') => (true, &set[1..]),
                    _ => (false, set),
                };
                let mut hit = false;
                let mut i = 0;
                while i < set.len() {
                    if i + 2 < set.len() && set[i + 1] == '-' {
                        hit |= set[i] <= c && c <= set[i + 2];
                        i += 3;
                    } else {
                        hit |= set[i] == c;
                        i += 1;
                    }
                }
                hit != neg && go(&p[end + 1..], &t[1..])
            }
            Some(&c) => t.first() == Some(&c) && go(&p[1..], &t[1..]),
        }
    }
    go(&p, &t)
}

// ---------------------------------------------------------------------------
// What the project holds, and package.xml files in it
// ---------------------------------------------------------------------------

/// A private folder for one run's files, removed when it's dropped.
pub struct WorkDir(PathBuf);

impl WorkDir {
    pub fn new(what: &str) -> R<Self> {
        let dir = crate::commands::private_temp_dir(what)?;
        // The real path, so paths sf prints can be matched against it.
        let real = crate::sf::real_path(&dir).unwrap_or(dir);
        Ok(Self(real))
    }

    pub fn path(&self) -> &Path {
        &self.0
    }

    pub fn write(&self, name: &str, text: &str) -> R<PathBuf> {
        let p = self.0.join(name);
        std::fs::write(&p, text)?;
        Ok(p)
    }
}

impl Drop for WorkDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// `cd <project>`, quoted the way a shell needs it.
fn cd_line(root: &Path) -> String {
    format!(
        "cd {}",
        sf::display_command("", &[root.to_string_lossy().into_owned()]).trim_start()
    )
}

fn shown_in(root: &Path, a: &[String]) -> String {
    format!("{} && {}", cd_line(root), sf::display_command("sf", a))
}

/// Every component in the project's package folders, from
/// `sf project generate manifest`, which lists children like fields too.
#[tauri::command]
pub async fn deploy_inventory(state: State<'_, AppState>, project: String) -> R<Ran> {
    let root = project_root(&project)?;
    let dirs = package_dirs(&root)?;
    let work = WorkDir::new("inventory")?;
    let mut a = args(&["project", "generate", "manifest"]);
    for d in &dirs {
        a.extend(["--source-dir".into(), d.clone()]);
    }
    let out = work.path().to_string_lossy().into_owned();
    a.extend(args(&[
        "--output-dir",
        &out,
        "--name",
        "inventory.xml",
        "--json",
    ]));
    let mut shown = a.clone();
    if let Some(i) = shown.iter().position(|x| *x == out) {
        shown[i] = "<temporary folder>".into();
    }
    let cli = get_sf(&state).await?;
    let r = cli.run_data_in(&a, &root, LIST).await?;
    let text = std::fs::read_to_string(work.path().join("inventory.xml"))
        .map_err(|_| bad("sf didn't list the project's components."))?;
    let m = parse_manifest(&text)?;
    Ok(Ran {
        command: shown_in(&root, &shown),
        ms: r.ms,
        result: json!({ "items": m.items, "packageDirs": dirs }),
    })
}

/// A project file as a .forceignore line: its path from the project root with
/// forward slashes. Characters that mean something in a pattern are refused, so
/// the line matches that one file and nothing else.
fn ignore_line(root: &Path, file: &str) -> R<String> {
    let given = Path::new(file.trim());
    let full = if given.is_absolute() {
        given.to_path_buf()
    } else {
        root.join(given)
    };
    let real =
        crate::sf::real_path(&full).map_err(|_| bad("That file isn't in the project any more."))?;
    if !real.is_file() {
        return Err(bad("That isn't a file."));
    }
    let rel = rel_to(root, &real).ok_or_else(|| bad("That file isn't inside the project."))?;
    let ok = !rel.is_empty()
        && rel.len() <= 400
        && !rel.starts_with('/')
        && !rel
            .split('/')
            .any(|s| s.is_empty() || s == "." || s == ".." || s != s.trim())
        && !rel
            .chars()
            .any(|c| c.is_control() || matches!(c, '*' | '?' | '[' | ']' | '!' | '#' | '\\'));
    if !ok {
        return Err(bad(
            "sfDesk can't add that file's name to .forceignore. Add it yourself.",
        ));
    }
    Ok(rel)
}

/// Adds a line to .forceignore's text, after a note that says why. Nothing
/// changes when the line is already there.
fn with_ignored(text: &str, line: &str) -> Option<String> {
    if text.lines().any(|l| l.trim() == line) {
        return None;
    }
    let mut out = text.to_owned();
    if !out.is_empty() && !out.ends_with('\n') {
        out.push('\n');
    }
    if !out.is_empty() {
        out.push('\n');
    }
    out.push_str("# sf couldn't read this file. Added by sfDesk.\n");
    out.push_str(line);
    out.push('\n');
    Some(out)
}

/// Has sf skip one project file it can't read, by adding it to the project's
/// .forceignore. Such a file stops every deploy and retrieve in the project,
/// not only the ones that include it.
#[tauri::command]
pub fn deploy_ignore_file(project: String, file: String) -> R<Value> {
    let root = project_root(&project)?;
    let line = ignore_line(&root, &file)?;
    let path = root.join(".forceignore");
    let before = match std::fs::read_to_string(&path) {
        Ok(t) => {
            if !crate::sf::real_path(&path)?.starts_with(&root) {
                return Err(bad(".forceignore isn't inside the project."));
            }
            t
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(e.into()),
    };
    let Some(after) = with_ignored(&before, &line) else {
        return Ok(json!({ "added": false, "line": line }));
    };
    // Written beside it first, so a failed write never leaves half a file.
    let tmp = root.join(format!(".forceignore.sfdesk-{}.tmp", std::process::id()));
    std::fs::write(&tmp, after)?;
    std::fs::rename(&tmp, &path).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })?;
    Ok(json!({ "added": true, "line": line }))
}

// ---------------------------------------------------------------------------
// Editing Apex in the project
// ---------------------------------------------------------------------------

/// What can be opened to edit: the type, its folder and its file's extension.
const EDITABLE: &[(&str, &str, &str)] = &[
    ("ApexClass", "classes", "cls"),
    ("ApexTrigger", "triggers", "trigger"),
];
/// Apex code is at most 1,000,000 characters a class or trigger.
const MAX_SOURCE: u64 = 4 * 1024 * 1024;

fn editable_kind(kind: &str) -> R<(&'static str, &'static str)> {
    EDITABLE
        .iter()
        .find(|(k, _, _)| *k == kind)
        .map(|(_, folder, ext)| (*folder, *ext))
        .ok_or_else(|| bad("sfDesk edits Apex classes and triggers."))
}

/// An Apex name: a letter, then letters, digits and underscores.
fn check_apex_name(name: &str) -> R<String> {
    let ok = !name.is_empty()
        && name.len() <= 255
        && name.starts_with(|c: char| c.is_ascii_alphabetic())
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
    if ok {
        Ok(name.to_owned())
    } else {
        Err(bad(format!(
            "\"{name}\" isn't an Apex class or trigger name."
        )))
    }
}

/// The file of one Apex class or trigger in the project's package folders,
/// leaving out what .forceignore leaves out, as sf would.
fn source_path(root: &Path, kind: &str, name: &str) -> R<PathBuf> {
    let (folder, ext) = editable_kind(kind)?;
    let name = check_apex_name(name)?;
    let want = format!("{name}.{ext}").to_ascii_lowercase();
    let ignore = Ignore::load(root);
    for dir in package_dirs(root)? {
        for f in walk(&root.join(&dir), true) {
            let in_folder = f
                .parent()
                .and_then(Path::file_name)
                .is_some_and(|n| n.to_string_lossy() == folder);
            let named = f
                .file_name()
                .is_some_and(|n| n.to_string_lossy().to_ascii_lowercase() == want);
            if in_folder && named && rel_to(root, &f).is_some_and(|r| !ignore.denies(&r)) {
                return Ok(f);
            }
        }
    }
    Err(bad(format!(
        "{name} isn't in the project. Retrieve it first to edit it here."
    )))
}

/// An Apex file given by its path in the project, checked to be one.
fn source_file(root: &Path, file: &str) -> R<PathBuf> {
    let p = project_rel_path(root, file)?;
    let real = crate::sf::real_path(&p).map_err(|_| bad("That file isn't there any more."))?;
    let ok = real.starts_with(root)
        && real.is_file()
        && EDITABLE.iter().any(|(_, folder, ext)| {
            real.extension().is_some_and(|x| x == *ext)
                && real
                    .parent()
                    .and_then(Path::file_name)
                    .is_some_and(|n| n == *folder)
        });
    if ok {
        Ok(real)
    } else {
        Err(bad("That isn't an Apex class or trigger in the project."))
    }
}

/// A relative path inside the project, without `..` or a drive.
fn project_rel_path(root: &Path, file: &str) -> R<PathBuf> {
    let f = file.trim().replace('\\', "/");
    let ok = !f.is_empty()
        && f.len() <= 1000
        && !f.starts_with('/')
        && !f.contains(':')
        && !f.split('/').any(|s| s == ".." || s.is_empty())
        && !f.chars().any(char::is_control);
    if ok {
        Ok(root.join(f))
    } else {
        Err(bad("That isn't a file in the project."))
    }
}

fn read_source(p: &Path) -> R<String> {
    if std::fs::metadata(p)?.len() > MAX_SOURCE {
        return Err(bad("That file is too large to edit here."));
    }
    String::from_utf8(std::fs::read(p)?).map_err(|_| bad("That file isn't UTF-8 text."))
}

/// One Apex class or trigger from the project, to edit: `{path, text}`, the
/// path relative to the project.
#[tauri::command]
pub fn deploy_source_read(project: String, kind: String, name: String) -> R<Value> {
    let root = project_root(&project)?;
    let p = source_path(&root, &kind, &name)?;
    let text = read_source(&p)?;
    Ok(json!({ "path": rel_to(&root, &p), "text": text }))
}

/// What to write: the edited text with the line endings the file had, since a
/// text box gives back \n only.
pub fn with_endings(text: &str, base: &str) -> String {
    let lf = text.replace("\r\n", "\n");
    if base.contains("\r\n") {
        lf.replace('\n', "\r\n")
    } else {
        lf
    }
}

/// Saves an edited Apex file. `base` is the text it had when opened: if the file
/// changed since (in another editor, or a retrieve), nothing is written and the
/// answer carries the file's text now, so nothing is lost on either side.
#[tauri::command]
pub fn deploy_source_save(project: String, file: String, text: String, base: String) -> R<Value> {
    let root = project_root(&project)?;
    let p = source_file(&root, &file)?;
    if text.len() as u64 > MAX_SOURCE {
        return Err(bad("That's too much text for one Apex file."));
    }
    let now = read_source(&p)?;
    if now != base {
        return Ok(json!({ "saved": false, "changed": true, "text": now }));
    }
    let out = with_endings(&text, &base);
    if out == now {
        return Ok(json!({ "saved": true, "changed": false, "text": now }));
    }
    let dir = p.parent().ok_or_else(|| bad("That file has no folder."))?;
    // Written beside it first, so a failed write never leaves half a file.
    let tmp = dir.join(format!(".sfdesk-{}.tmp", std::process::id()));
    std::fs::write(&tmp, &out)?;
    std::fs::rename(&tmp, &p).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })?;
    Ok(json!({ "saved": true, "changed": false, "text": out }))
}

/// package.xml files in the project: in its root and its manifest folder.
#[tauri::command]
pub fn manifest_list(project: String) -> R<Vec<String>> {
    let root = project_root(&project)?;
    let mut found = Vec::new();
    let mut look = |dir: &Path, depth: u8| {
        let mut stack = vec![(dir.to_path_buf(), depth)];
        while let Some((d, left)) = stack.pop() {
            let Ok(entries) = std::fs::read_dir(&d) else {
                continue;
            };
            for e in entries.flatten() {
                let Ok(kind) = e.file_type() else { continue };
                let p = e.path();
                if kind.is_dir() && left > 0 {
                    stack.push((p, left - 1));
                } else if kind.is_file()
                    && p.extension().is_some_and(|x| x.eq_ignore_ascii_case("xml"))
                    && e.metadata().is_ok_and(|m| m.len() < 2 * 1024 * 1024)
                    && std::fs::read_to_string(&p).is_ok_and(|t| t.contains("<Package"))
                {
                    if let Some(rel) = rel_to(&root, &p) {
                        found.push(rel);
                    }
                }
                if found.len() >= 50 {
                    return;
                }
            }
        }
    };
    look(&root.join("manifest"), 2);
    if root.join("package.xml").is_file() {
        if let Some(rel) = rel_to(&root, &root.join("package.xml")) {
            found.push(rel);
        }
    }
    found.sort();
    found.dedup();
    Ok(found)
}

/// A file inside the project, given relative to it, that must be an .xml file.
fn manifest_path(root: &Path, file: &str) -> R<PathBuf> {
    let f = file.trim().replace('\\', "/");
    let ok = !f.is_empty()
        && f.len() <= 300
        && !f.starts_with('/')
        && !f.contains(':')
        && !f.split('/').any(|s| s == ".." || s.is_empty())
        && !f.chars().any(char::is_control)
        && f.to_ascii_lowercase().ends_with(".xml");
    if !ok {
        return Err(bad(
            "Use an .xml file inside the project, like manifest/package.xml.",
        ));
    }
    Ok(root.join(f))
}

/// Reads a package.xml in the project.
#[tauri::command]
pub fn manifest_read(project: String, file: String) -> R<Manifest> {
    let root = project_root(&project)?;
    let p = manifest_path(&root, &file)?;
    let real = crate::sf::real_path(&p).map_err(|_| bad("That file doesn't exist."))?;
    if !real.starts_with(&root) {
        return Err(bad("That file isn't inside the project."));
    }
    if std::fs::metadata(&real)?.len() > 2 * 1024 * 1024 {
        return Err(bad("That file is too large to be a package.xml."));
    }
    parse_manifest(&std::fs::read_to_string(&real)?)
}

/// Writes the picked items to a package.xml in the project. An existing file is
/// replaced only with `replace`; otherwise the answer says it's there.
#[tauri::command]
pub fn manifest_save(
    project: String,
    file: String,
    items: Vec<Item>,
    version: Option<String>,
    replace: bool,
) -> R<Value> {
    let root = project_root(&project)?;
    let p = manifest_path(&root, &file)?;
    let items = check_items(&items)?;
    let version = version.as_deref().map(check_version).transpose()?;
    let parent = p.parent().ok_or_else(|| bad("That file has no folder."))?;
    // The deepest folder that already exists must be in the project before any
    // folder is made, so a link inside the project can't lead outside it.
    let mut have = parent;
    while !have.exists() {
        have = have
            .parent()
            .ok_or_else(|| bad("That file has no folder."))?;
    }
    if !crate::sf::real_path(have)?.starts_with(&root) {
        return Err(bad("That folder isn't inside the project."));
    }
    std::fs::create_dir_all(parent)?;
    let real_parent = crate::sf::real_path(parent)?;
    if !real_parent.starts_with(&root) {
        return Err(bad("That folder isn't inside the project."));
    }
    let target = real_parent.join(p.file_name().unwrap_or_default());
    if target.exists() && !replace {
        return Ok(json!({ "saved": false, "exists": true }));
    }
    // Written beside it first, so a failed write never leaves half a file.
    let tmp = real_parent.join(format!(".sfdesk-{}.tmp", std::process::id()));
    std::fs::write(&tmp, manifest_xml(&items, version.as_deref()))?;
    std::fs::rename(&tmp, &target).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })?;
    Ok(json!({ "saved": true, "exists": false, "path": rel_to(&root, &target) }))
}

// ---------------------------------------------------------------------------
// What the org holds
// ---------------------------------------------------------------------------

/// The org's metadata types, with each type's child types (like CustomField
/// under CustomObject) as types of their own.
#[tauri::command]
pub async fn metadata_types(state: State<'_, AppState>, target: String) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let a = args(&[
        "org",
        "list",
        "metadata-types",
        "--target-org",
        &t,
        "--json",
    ]);
    let cli = get_sf(&state).await?;
    let r = cli.run_data(&a, LIST).await?;
    Ok(Ran {
        result: types_of(&r.result),
        ..r
    })
}

pub fn types_of(r: &Value) -> Value {
    let mut out: BTreeMap<String, Value> = BTreeMap::new();
    for o in r
        .get("metadataObjects")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let Some(name) = o
            .get("xmlName")
            .and_then(Value::as_str)
            .filter(|n| check_type(n).is_ok())
        else {
            continue;
        };
        let children: Vec<&str> = o
            .get("childXmlNames")
            .and_then(Value::as_array)
            .map(|c| {
                c.iter()
                    .filter_map(Value::as_str)
                    .filter(|n| check_type(n).is_ok())
                    .collect()
            })
            .unwrap_or_default();
        out.insert(
            name.to_owned(),
            json!({
                "name": name,
                "folder": o.get("directoryName").and_then(Value::as_str),
                "inFolder": o.get("inFolder").and_then(Value::as_bool).unwrap_or(false),
                "parent": Value::Null,
            }),
        );
        for c in children {
            out.entry(c.to_owned()).or_insert_with(
                || json!({ "name": c, "folder": Value::Null, "inFolder": false, "parent": name }),
            );
        }
    }
    json!({
        "types": out.into_values().collect::<Vec<_>>(),
        "namespace": r.get("organizationNamespace").and_then(Value::as_str).filter(|s| !s.is_empty()),
    })
}

/// The folder type and the record a folder-based type's items are queried from.
fn folder_kind(t: &str) -> Option<(&'static str, &'static str, &'static str)> {
    // (object to query, field that holds the folder, Folder.Type values)
    match t {
        "Report" => Some(("Report", "OwnerId", "'Report'")),
        "Dashboard" => Some(("Dashboard", "FolderId", "'Dashboard'")),
        "Document" => Some(("Document", "FolderId", "'Document'")),
        "EmailTemplate" => Some(("EmailTemplate", "FolderId", "'Email', 'EmailTemplate'")),
        _ => None,
    }
}

/// The components of one type in the org. Reports, dashboards, documents and
/// email templates live in folders, which `org list metadata` lists one at a
/// time, so they're queried instead: the folders, then what's in them.
#[tauri::command]
pub async fn metadata_members(state: State<'_, AppState>, target: String, kind: String) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let k = check_type(&kind)?;
    let cli = get_sf(&state).await?;
    if let Some((object, field, types)) = folder_kind(&k) {
        let folders = format!(
            "SELECT Id, DeveloperName, NamespacePrefix, ParentId, LastModifiedDate, LastModifiedBy.Name FROM Folder WHERE Type IN ({types}) AND DeveloperName != null"
        );
        let items = format!(
            "SELECT Id, DeveloperName, NamespacePrefix, {field}, LastModifiedDate, LastModifiedBy.Name FROM {object}"
        );
        let q = |soql: &str| {
            args(&[
                "data",
                "query",
                "--query",
                soql,
                "--target-org",
                &t,
                "--json",
            ])
        };
        let (fa, ia) = (q(&folders), q(&items));
        let (f, i) = tokio::join!(cli.run_data(&fa, LIST), cli.run_data(&ia, LIST));
        let (f, i) = (f?, i?);
        return Ok(Ran {
            command: format!(
                "{}\n{}",
                sf::display_command("sf", &fa),
                sf::display_command("sf", &ia)
            ),
            ms: f.ms.max(i.ms),
            result: Value::Array(folder_members(&f.result, &i.result, field)),
        });
    }
    let a = args(&[
        "org",
        "list",
        "metadata",
        "--metadata-type",
        &k,
        "--target-org",
        &t,
        "--json",
    ]);
    let r = cli.run_data(&a, LIST).await?;
    Ok(Ran {
        result: Value::Array(members_of(&r.result)),
        ..r
    })
}

fn text(v: &Value, k: &str) -> Value {
    match v.get(k) {
        Some(Value::String(s)) if !s.is_empty() => json!(s),
        _ => Value::Null,
    }
}

/// `org list metadata` returns one object, not a list, when there's one.
pub fn members_of(r: &Value) -> Vec<Value> {
    let list: Vec<&Value> = match r {
        Value::Array(a) => a.iter().collect(),
        Value::Object(_) => vec![r],
        _ => vec![],
    };
    let mut out: Vec<Value> = list
        .into_iter()
        .filter(|m| m.get("fullName").and_then(Value::as_str).is_some_and(|n| !n.is_empty()))
        .map(|m| {
            json!({
                "name": m["fullName"],
                "modified": text(m, "lastModifiedDate").as_str().filter(|d| !d.starts_with("1970")).map(str::to_owned),
                "modifiedBy": text(m, "lastModifiedByName"),
                "namespace": text(m, "namespacePrefix"),
                "managed": text(m, "manageableState"),
            })
        })
        .collect();
    out.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
    out
}

fn records(r: &Value) -> Vec<&Value> {
    r.get("records")
        .and_then(Value::as_array)
        .map(|a| a.iter().collect())
        .unwrap_or_default()
}

/// Folders and their items as members: `Folder` and `Folder/Item`, with
/// namespaces. Items in someone's private folder can't be retrieved, so they're
/// left out; unfiled public ones go in `unfiled$public`.
pub fn folder_members(folders: &Value, items: &Value, field: &str) -> Vec<Value> {
    let full = |rec: &Value| -> Option<String> {
        let dev = rec
            .get("DeveloperName")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())?;
        Some(
            match rec
                .get("NamespacePrefix")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            {
                Some(ns) => format!("{ns}__{dev}"),
                None => dev.to_owned(),
            },
        )
    };
    let modified = |rec: &Value| {
        json!({
            "modified": text(rec, "LastModifiedDate"),
            "modifiedBy": rec.get("LastModifiedBy").map(|u| text(u, "Name")).unwrap_or(Value::Null),
        })
    };
    let id15 = |v: Option<&Value>| -> String {
        v.and_then(Value::as_str)
            .unwrap_or("")
            .chars()
            .take(15)
            .collect()
    };
    // A subfolder's name in package.xml is its whole path: Sales/EMEA, then Sales/EMEA/Pipeline.
    let mut own: HashMap<String, (String, String)> = HashMap::new();
    for f in records(folders) {
        let (Some(_), Some(name)) = (f.get("Id").and_then(Value::as_str), full(f)) else {
            continue;
        };
        own.insert(id15(f.get("Id")), (name, id15(f.get("ParentId"))));
    }
    let path_of = |id: &str| -> String {
        let mut parts = Vec::new();
        let mut seen = HashSet::new();
        let mut at = id.to_owned();
        // A parent that isn't listed ends the path; one that loops back is ignored.
        while seen.insert(at.clone()) {
            let Some((name, parent)) = own.get(&at) else {
                break;
            };
            parts.push(name.clone());
            at = parent.clone();
        }
        parts.reverse();
        parts.join("/")
    };
    let names: HashMap<String, String> = own.keys().map(|id| (id.clone(), path_of(id))).collect();
    let mut out = Vec::new();
    for f in records(folders) {
        let Some(name) = names.get(&id15(f.get("Id"))) else {
            continue;
        };
        let m = modified(f);
        out.push(json!({ "name": name, "folder": true, "modified": m["modified"], "modifiedBy": m["modifiedBy"], "namespace": text(f, "NamespacePrefix") }));
    }
    for it in records(items) {
        let Some(name) = full(it) else { continue };
        let owner: String = it
            .get(field)
            .and_then(Value::as_str)
            .unwrap_or("")
            .chars()
            .take(15)
            .collect();
        let folder = if owner.starts_with("00D") {
            "unfiled$public".to_owned()
        } else if let Some(f) = names.get(&owner) {
            f.clone()
        } else {
            continue;
        };
        let m = modified(it);
        out.push(json!({ "name": format!("{folder}/{name}"), "folder": false, "modified": m["modified"], "modifiedBy": m["modifiedBy"], "namespace": text(it, "NamespacePrefix") }));
    }
    out.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
    out
}

// ---------------------------------------------------------------------------
// Comparing the project with the org
// ---------------------------------------------------------------------------

/// The state of the page's comparison and the cancel slots for its long runs.
#[derive(Default)]
pub struct DeployState {
    compare: Option<Compare>,
    next: u32,
}

struct Compare {
    id: u32,
    /// Holds the org's copy until the next comparison.
    _work: WorkDir,
    files: Vec<CompareFile>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CompareFile {
    /// What the page shows: the project's path, or where the org's file goes.
    pub path: String,
    /// `changed`, `same`, `projectOnly` or `orgOnly`.
    pub state: &'static str,
    #[serde(rename = "type")]
    pub kind: Option<String>,
    pub name: Option<String>,
    pub binary: bool,
    #[serde(skip)]
    pub local: Option<PathBuf>,
    #[serde(skip)]
    pub org: Option<PathBuf>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CompareInput {
    pub project: String,
    pub target: String,
    pub items: Vec<Item>,
    #[serde(default)]
    pub version: Option<String>,
    /// "deploy" (the project goes to the org) or "retrieve".
    pub direction: String,
    /// The org tracks source changes, so sf can tell about conflicts.
    #[serde(default)]
    pub tracks: bool,
}

/// Component types whose files live in a folder named after the component.
const FOLDER_TYPES: &[&str] = &[
    "LightningComponentBundle",
    "AuraDefinitionBundle",
    "CustomObject",
    "CustomObjectTranslation",
    "Bot",
    "Territory2Model",
    "WaveTemplateBundle",
    "LightningTypeBundle",
    "DigitalExperienceBundle",
    "GenAiPlannerBundle",
];

/// A file's name without `-meta.xml` and its last extension: `Foo.cls-meta.xml`
/// and `Foo.cls` give `Foo`, `Type.Record.md-meta.xml` gives `Type.Record`.
pub fn stem(name: &str) -> &str {
    let n = name.strip_suffix("-meta.xml").unwrap_or(name);
    n.rsplit_once('.')
        .map(|(s, _)| s)
        .filter(|s| !s.is_empty())
        .unwrap_or(n)
}

/// The files of a component in the project, from the one file sf names for it.
pub fn component_files(anchor: &Path, kind: &str) -> Vec<PathBuf> {
    let Some(dir) = anchor.parent() else {
        return vec![];
    };
    let name = anchor
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let stem = stem(&name).to_owned();
    let dir_name = dir.file_name().map(|n| n.to_string_lossy().into_owned());
    if FOLDER_TYPES.contains(&kind) && dir_name.as_deref() == Some(stem.as_str()) {
        return walk(dir, true);
    }
    let mut out = Vec::new();
    if let Ok(entries) = std::fs::read_dir(dir) {
        for e in entries.flatten() {
            let n = e.file_name().to_string_lossy().into_owned();
            let Ok(kind) = e.file_type() else { continue };
            if kind.is_file() && (n == stem || n.starts_with(&format!("{stem}."))) {
                out.push(e.path());
            } else if kind.is_dir() && n == stem {
                // A static resource's unzipped files, or an Experience Builder site.
                out.extend(walk(&e.path(), true));
            }
        }
    }
    out.sort();
    out
}

/// Whether two files hold the same thing: line endings, a byte order mark and a
/// final line break don't count.
pub fn same_content(a: &[u8], b: &[u8]) -> bool {
    if a == b {
        return true;
    }
    if is_binary(a) || is_binary(b) {
        return false;
    }
    let norm = |x: &[u8]| -> Vec<u8> {
        let x = x.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(x);
        let mut out = Vec::with_capacity(x.len());
        let mut i = 0;
        while i < x.len() {
            if x[i] == b'\r' && x.get(i + 1) == Some(&b'\n') {
                i += 1;
                continue;
            }
            out.push(x[i]);
            i += 1;
        }
        while out.last() == Some(&b'\n') {
            out.pop();
        }
        out
    };
    norm(a) == norm(b)
}

/// A NUL byte near the start means it isn't text.
pub fn is_binary(b: &[u8]) -> bool {
    b.iter().take(8000).any(|c| *c == 0)
}

fn read_capped(p: &Path) -> Option<Vec<u8>> {
    let len = std::fs::metadata(p).ok()?.len();
    if len > MAX_COMPARE {
        return None;
    }
    std::fs::read(p).ok()
}

/// "Entity of type 'ApexClass' named 'Foo' cannot be found" → (ApexClass, Foo).
pub fn not_found(problem: &str) -> Option<(String, String)> {
    let rest = problem.split("Entity of type '").nth(1)?;
    let (kind, rest) = rest.split_once('\'')?;
    let rest = rest.split("named '").nth(1)?;
    let name = &rest[..rest.rfind("' cannot be found")?];
    Some((kind.to_owned(), name.to_owned()))
}

/// The problems a retrieve reports, from `messages` (one object or a list).
pub(crate) fn retrieve_messages(r: &Value) -> Vec<String> {
    let m = r.get("messages");
    let list: Vec<&Value> = match m {
        Some(Value::Array(a)) => a.iter().collect(),
        Some(o @ Value::Object(_)) => vec![o],
        _ => vec![],
    };
    list.into_iter()
        .filter_map(|x| x.get("problem").and_then(Value::as_str))
        .map(str::to_owned)
        .collect()
}

/// Whether a file sf converted belongs to what was picked: the component itself,
/// all of its type, or a child of a picked component (a field of a picked object).
fn picked(items: &[Item], kind: &str, name: &str) -> bool {
    items.iter().any(|it| {
        (it.kind == kind && it.members.iter().any(|m| m == "*" || m == name))
            || it.members.iter().any(|m| {
                name.len() > m.len()
                    && name.starts_with(m.as_str())
                    && name.as_bytes()[m.len()] == b'.'
            })
    })
}

/// The folder in `md` that holds the retrieved package.xml.
pub(crate) fn mdapi_root(md: &Path) -> Option<PathBuf> {
    let mut stack = vec![(md.to_path_buf(), 0u8)];
    while let Some((d, depth)) = stack.pop() {
        if d.join("package.xml").is_file() {
            return Some(d);
        }
        if depth < 3 {
            for e in std::fs::read_dir(&d).ok()?.flatten() {
                if e.file_type().is_ok_and(|k| k.is_dir()) {
                    stack.push((e.path(), depth + 1));
                }
            }
        }
    }
    None
}

/// Retrieves the picked items from the org into `work` and converts them to
/// source format there. Returns the converted folder, which components each
/// file belongs to, and the retrieve's problems.
async fn org_copy(
    cli: &sf::Sf,
    root: &Path,
    work: &WorkDir,
    manifest: &Path,
    target: &str,
) -> R<(PathBuf, Vec<(PathBuf, String, String)>, Vec<String>, u64)> {
    let md = work.path().join("md");
    let a = args(&[
        "project",
        "retrieve",
        "start",
        "--manifest",
        &manifest.to_string_lossy(),
        "--target-metadata-dir",
        &md.to_string_lossy(),
        "--unzip",
        "--target-org",
        target,
        "--wait",
        "30",
        "--json",
    ]);
    let raw = sf::exec_in(
        &cli.path,
        &a,
        None,
        Some(root),
        cli.env_path.as_ref(),
        RETRIEVE,
    )
    .await?;
    let json = sf::parse_json(&raw.stdout);
    let result = json.as_ref().and_then(|j| j.get("result"));
    let ok = raw.status_ok || result.is_some_and(|r| r.get("status").is_some());
    if !ok {
        return Err(sf::RawRun {
            ms: raw.ms,
            json,
            ok: false,
            stderr: raw.stderr,
        }
        .error());
    }
    let messages = result.map(retrieve_messages).unwrap_or_default();
    let mut ms = raw.ms;
    let org = work.path().join("org");
    std::fs::create_dir_all(&org)?;
    let mut tags = Vec::new();
    // Nothing came back (all new, say): there's nothing to convert.
    let Some(src) = mdapi_root(&md).filter(|d| {
        std::fs::read_dir(d)
            .is_ok_and(|mut it| it.any(|e| e.is_ok_and(|e| e.file_name() != "package.xml")))
    }) else {
        return Ok((org, tags, messages, ms));
    };
    let c = args(&[
        "project",
        "convert",
        "mdapi",
        "--root-dir",
        &src.to_string_lossy(),
        "--output-dir",
        &org.to_string_lossy(),
        "--json",
    ]);
    let conv = sf::exec_in(&cli.path, &c, None, Some(root), cli.env_path.as_ref(), LIST).await?;
    ms += conv.ms;
    let cj = sf::parse_json(&conv.stdout);
    if !conv.status_ok {
        return Err(sf::RawRun {
            ms: conv.ms,
            json: cj,
            ok: false,
            stderr: conv.stderr,
        }
        .error());
    }
    for f in cj
        .as_ref()
        .and_then(|j| j.get("result"))
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let (Some(p), Some(t), Some(n)) = (
            f.get("filePath").and_then(Value::as_str),
            f.get("type").and_then(Value::as_str),
            f.get("fullName").and_then(Value::as_str),
        ) else {
            continue;
        };
        // sf prints paths relative to where it ran.
        let abs = crate::sf::real_path(&root.join(p)).unwrap_or_else(|_| root.join(p));
        if abs.starts_with(&org) {
            tags.push((abs, t.to_owned(), n.to_owned()));
        }
    }
    Ok((org, tags, messages, ms))
}

/// Which component a converted file belongs to: the file itself, or the bundle
/// folder it's in.
fn tag_of<'a>(
    file: &Path,
    tags: &'a [(PathBuf, String, String)],
) -> Option<&'a (PathBuf, String, String)> {
    tags.iter().find(|(p, _, _)| p == file).or_else(|| {
        tags.iter()
            .filter(|(p, _, _)| file.starts_with(p))
            .max_by_key(|(p, _, _)| p.as_os_str().len())
    })
}

/// The project's files by file name, to find the one that matches an org file.
struct LocalIndex {
    by_name: HashMap<String, Vec<String>>,
}

impl LocalIndex {
    fn build(root: &Path, dirs: &[String], ignore: &Ignore) -> Self {
        let mut by_name: HashMap<String, Vec<String>> = HashMap::new();
        for d in dirs {
            for f in walk(&root.join(d), true) {
                let Some(rel) = rel_to(root, &f) else {
                    continue;
                };
                if ignore.denies(&rel) {
                    continue;
                }
                let name = rel.rsplit('/').next().unwrap_or(&rel).to_owned();
                by_name.entry(name).or_default().push(rel);
            }
        }
        LocalIndex { by_name }
    }

    /// The project file whose path ends with the org file's path, like
    /// force-app/main/default/classes/Foo.cls or src/classes/Foo.cls for
    /// classes/Foo.cls.
    fn find(&self, org_rel: &str) -> Option<&String> {
        let name = org_rel.rsplit('/').next()?;
        let tail = format!("/{org_rel}");
        self.by_name
            .get(name)?
            .iter()
            .find(|l| l.ends_with(&tail) || *l == org_rel)
    }
}

/// Puts the project's and the org's files side by side. `anchors` are the files
/// sf names for each picked component in the project (for a deploy), so files
/// the org doesn't have yet are found too.
#[allow(clippy::too_many_arguments)]
pub fn pair_files(
    root: &Path,
    org: &Path,
    tags: &[(PathBuf, String, String)],
    items: &[Item],
    index_dirs: &[String],
    anchors: &[(String, String, PathBuf)],
    ignore: &Ignore,
    retrieve_into: Option<&str>,
) -> Vec<CompareFile> {
    let index = LocalIndex::build(root, index_dirs, ignore);
    let mut out: Vec<CompareFile> = Vec::new();
    let mut seen_local: HashSet<String> = HashSet::new();
    for f in walk(org, false) {
        let Some(full) = rel_to(org, &f) else {
            continue;
        };
        // convert mdapi writes source format under main/default; projects may not use it.
        let rel = full
            .strip_prefix("main/default/")
            .map(str::to_owned)
            .unwrap_or(full);
        let tag = tag_of(&f, tags);
        if let Some((_, kind, name)) = tag {
            // A parent sf wrote around a picked child, like an object around its field.
            if !picked(items, kind, name) {
                continue;
            }
        }
        let local = index.find(&rel).cloned();
        let (path, state) = match &local {
            Some(l) => {
                seen_local.insert(l.clone());
                let same = match (read_capped(&root.join(l)), read_capped(&f)) {
                    (Some(a), Some(b)) => same_content(&a, &b),
                    _ => false,
                };
                (l.clone(), if same { "same" } else { "changed" })
            }
            None => (
                match retrieve_into {
                    Some(d) => format!("{d}/main/default/{rel}"),
                    None => rel.clone(),
                },
                "orgOnly",
            ),
        };
        let binary = read_capped(&f).is_some_and(|b| is_binary(&b));
        out.push(CompareFile {
            path,
            state,
            kind: tag.map(|t| t.1.clone()),
            name: tag.map(|t| t.2.clone()),
            binary,
            local: local.map(|l| root.join(l)),
            org: Some(f),
        });
    }
    for (kind, name, anchor) in anchors {
        for f in component_files(anchor, kind) {
            let Some(rel) = rel_to(root, &f) else {
                continue;
            };
            if seen_local.contains(&rel) || ignore.denies(&rel) {
                continue;
            }
            seen_local.insert(rel.clone());
            let binary = read_capped(&f).is_some_and(|b| is_binary(&b));
            out.push(CompareFile {
                path: rel,
                state: "projectOnly",
                kind: Some(kind.clone()),
                name: Some(name.clone()),
                binary,
                local: Some(f),
                org: None,
            });
        }
    }
    let rank = |s: &str| match s {
        "changed" => 0,
        "projectOnly" => 1,
        "orgOnly" => 2,
        _ => 3,
    };
    out.sort_by(|a, b| {
        rank(a.state)
            .cmp(&rank(b.state))
            .then_with(|| a.path.cmp(&b.path))
    });
    out
}

/// The files sf names for each picked component in the project, from
/// `project deploy preview`, plus conflicts and what .forceignore leaves out.
async fn local_anchors(
    cli: &sf::Sf,
    root: &Path,
    manifest: &Path,
    target: &str,
    tracks: bool,
) -> R<(Vec<(String, String, PathBuf)>, Vec<Value>, u64)> {
    let mut a = args(&[
        "project",
        "deploy",
        "preview",
        "--manifest",
        &manifest.to_string_lossy(),
        "--target-org",
        target,
    ]);
    // Without source tracking there's nothing to conflict with, and asking fails.
    if !tracks {
        a.push("--ignore-conflicts".into());
    }
    a.push("--json".into());
    let r = cli.run_data_in(&a, root, LIST).await?;
    let mut anchors = Vec::new();
    let mut conflicts = Vec::new();
    let list = |k: &str| {
        r.result
            .get(k)
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
    };
    for f in list("toDeploy").iter().chain(list("conflicts").iter()) {
        let (Some(t), Some(n), Some(p)) = (
            f.get("type").and_then(Value::as_str),
            f.get("fullName").and_then(Value::as_str),
            f.get("path").and_then(Value::as_str),
        ) else {
            continue;
        };
        let abs = crate::sf::real_path(&root.join(p)).unwrap_or_else(|_| root.join(p));
        if !abs.starts_with(root) {
            continue;
        }
        if f.get("conflict").and_then(Value::as_bool) == Some(true) {
            conflicts.push(json!({ "type": t, "name": n, "path": rel_to(root, &abs) }));
        }
        anchors.push((t.to_owned(), n.to_owned(), abs));
    }
    anchors.dedup();
    Ok((anchors, conflicts, r.ms))
}

/// Compares the picked items in the project with the org. For a deploy, files
/// only the project has are found from sf's own list of what the deploy sends.
#[tauri::command]
pub async fn deploy_compare(state: State<'_, AppState>, input: CompareInput) -> R<Ran> {
    let root = project_root(&input.project)?;
    let t = sf::check_target(&input.target)?;
    let items = check_items(&input.items)?;
    let version = input.version.as_deref().map(check_version).transpose()?;
    let deploying = match input.direction.as_str() {
        "deploy" => true,
        "retrieve" => false,
        _ => return Err(bad("Compare for a deploy or a retrieve.")),
    };
    let dirs = package_dirs(&root)?;
    let work = WorkDir::new("compare")?;
    let manifest = work.write("package.xml", &manifest_xml(&items, version.as_deref()))?;
    let cli = get_sf(&state).await?;
    let job = async {
        if deploying {
            let (copy, anchors) = tokio::join!(
                org_copy(&cli, &root, &work, &manifest, &t),
                local_anchors(&cli, &root, &manifest, &t, input.tracks)
            );
            let (copy, anchors) = (copy?, anchors?);
            Ok::<_, SfError>((copy, anchors))
        } else {
            Ok((
                org_copy(&cli, &root, &work, &manifest, &t).await?,
                (vec![], vec![], 0),
            ))
        }
    };
    let ((org, tags, messages, ms1), (anchors, conflicts, ms2)) =
        cancellable(&state.compare_cancel, job).await?;
    let ignore = Ignore::load(&root);
    let files = {
        let root = root.clone();
        let items = items.clone();
        let dirs = dirs.clone();
        let into = (!deploying).then(|| dirs[0].clone());
        tauri::async_runtime::spawn_blocking(move || {
            pair_files(
                &root,
                &org,
                &tags,
                &items,
                &dirs,
                &anchors,
                &ignore,
                into.as_deref(),
            )
        })
        .await
        .map_err(join_err)?
    };
    let mut missing = Vec::new();
    let mut notes = Vec::new();
    for m in messages {
        match not_found(&m) {
            Some((kind, name)) => missing.push(json!({ "type": kind, "name": name })),
            None => notes.push(m),
        }
    }
    let mut st = state.deploy.lock().map_err(join_err)?;
    st.next += 1;
    let id = st.next;
    let shown = files.clone();
    st.compare = Some(Compare {
        id,
        _work: work,
        files,
    });
    let line = |a: &[&str]| sf::display_command("sf", &args(a));
    let mut lines = vec![
        cd_line(&root),
        line(&[
            "project",
            "retrieve",
            "start",
            "--manifest",
            "package.xml",
            "--target-metadata-dir",
            "org-copy",
            "--unzip",
            "--target-org",
            &t,
            "--json",
        ]),
        line(&[
            "project",
            "convert",
            "mdapi",
            "--root-dir",
            "org-copy",
            "--output-dir",
            "org-source",
            "--json",
        ]),
    ];
    if deploying {
        lines.push(line(&[
            "project",
            "deploy",
            "preview",
            "--manifest",
            "package.xml",
            "--target-org",
            &t,
            "--json",
        ]));
    }
    Ok(Ran {
        command: lines.join(" && "),
        ms: ms1.max(ms2),
        result: json!({
            "id": id,
            "files": shown,
            "missing": missing,
            "conflicts": conflicts,
            "notes": notes,
        }),
    })
}

#[tauri::command]
pub fn deploy_compare_cancel(state: State<'_, AppState>) -> R<()> {
    cancel(&state.compare_cancel)
}

/// Forgets the comparison and removes the org's copy.
#[tauri::command]
pub fn deploy_compare_close(state: State<'_, AppState>) -> R<()> {
    state.deploy.lock().map_err(join_err)?.compare = None;
    Ok(())
}

fn read_side(p: Option<&PathBuf>) -> R<(Value, bool)> {
    let Some(p) = p else {
        return Ok((Value::Null, false));
    };
    let len = std::fs::metadata(p)?.len();
    if len > MAX_SHOW {
        return Ok((Value::Null, true));
    }
    let bytes = std::fs::read(p)?;
    let bytes = bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&bytes);
    Ok((json!(String::from_utf8_lossy(bytes)), false))
}

/// Both sides of one compared file, as text, for the diff view.
#[tauri::command]
pub fn deploy_compare_file(state: State<'_, AppState>, id: u32, index: usize) -> R<Value> {
    let st = state.deploy.lock().map_err(join_err)?;
    let c = st
        .compare
        .as_ref()
        .filter(|c| c.id == id)
        .ok_or_else(|| bad("Compare again: this comparison is gone."))?;
    let f = c
        .files
        .get(index)
        .ok_or_else(|| bad("That file isn't in the comparison."))?;
    if f.binary {
        return Ok(json!({ "binary": true, "tooLarge": false, "project": null, "org": null }));
    }
    let (project, big1) = read_side(f.local.as_ref())?;
    let (org, big2) = read_side(f.org.as_ref())?;
    Ok(json!({ "binary": false, "tooLarge": big1 || big2, "project": project, "org": org }))
}

// ---------------------------------------------------------------------------
// Deploying
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DeployInput {
    pub project: String,
    pub target: String,
    pub items: Vec<Item>,
    #[serde(default)]
    pub version: Option<String>,
    /// None leaves it to Salesforce: no tests in sandboxes, local tests in
    /// production when there's Apex.
    #[serde(default)]
    pub test_level: Option<String>,
    #[serde(default)]
    pub tests: Vec<String>,
    /// Validate only: Salesforce checks everything and saves nothing.
    pub check_only: bool,
    pub ignore_warnings: bool,
    pub ignore_conflicts: bool,
    #[serde(default)]
    pub confirmed: Option<String>,
}

pub const TEST_LEVELS: &[&str] = &[
    "NoTestRun",
    "RunSpecifiedTests",
    // Beta since Spring '26: Salesforce picks the tests from what the deploy changes.
    "RunRelevantTests",
    "RunLocalTests",
    "RunAllTestsInOrg",
];

/// The deploy's arguments, after the manifest path.
pub fn deploy_flags(i: &DeployInput, target: &str) -> R<Vec<String>> {
    let mut a = args(&["--target-org", target]);
    match i.test_level.as_deref() {
        None => {
            if !i.tests.is_empty() {
                return Err(bad("Choose to run specified tests to name test classes."));
            }
        }
        Some(l) if TEST_LEVELS.contains(&l) => {
            a.extend(["--test-level".into(), l.to_owned()]);
            if l == "RunSpecifiedTests" {
                if i.tests.is_empty() {
                    return Err(bad("Name at least one test class to run."));
                }
                if i.tests.len() > 150 {
                    return Err(bad("Name up to 150 test classes."));
                }
                let mut seen = HashSet::new();
                for t in &i.tests {
                    let n = check_test_name(t)?;
                    if seen.insert(n.clone()) {
                        a.extend(["--tests".into(), n]);
                    }
                }
            } else if !i.tests.is_empty() {
                return Err(bad("Choose to run specified tests to name test classes."));
            }
        }
        Some(_) => return Err(bad("That isn't a test level.")),
    }
    if i.check_only {
        a.push("--dry-run".into());
    }
    if i.ignore_warnings {
        a.push("--ignore-warnings".into());
    }
    if i.ignore_conflicts {
        a.push("--ignore-conflicts".into());
    }
    a.extend(args(&["--async", "--json"]));
    Ok(a)
}

/// Starts a deploy (or a validation) of the picked items from the project, and
/// returns its id at once; `deploy_status` follows it. A deploy to production,
/// or to an org that can't be checked, needs `confirmed` to name that org.
#[tauri::command]
pub async fn deploy_start(state: State<'_, AppState>, input: DeployInput) -> R<Ran> {
    let root = project_root(&input.project)?;
    let t = sf::check_target(&input.target)?;
    let items = check_items(&input.items)?;
    let version = input.version.as_deref().map(check_version).transpose()?;
    let flags = deploy_flags(&input, &t)?;
    let cli = get_sf(&state).await?;
    if !input.check_only {
        let org = org_class(&state, &cli, &t).await?;
        if !org.allows(&t, input.confirmed.as_deref()) {
            let confirm = org.key(&t);
            return Err(SfError::Production { org, confirm });
        }
    }
    let work = WorkDir::new("deploy")?;
    let manifest = work.write("package.xml", &manifest_xml(&items, version.as_deref()))?;
    let mut a = args(&[
        "project",
        "deploy",
        "start",
        "--manifest",
        &manifest.to_string_lossy(),
    ]);
    a.extend(flags.iter().cloned());
    let mut shown = args(&["project", "deploy", "start", "--manifest", "package.xml"]);
    shown.extend(flags);
    let raw = cli.run_raw_in(&a, &root, LIST).await?;
    drop(work);
    let json = raw.json.as_ref();
    let result = json.and_then(|j| j.get("result"));
    if !raw.ok {
        return Err(raw.error());
    }
    let id = result.and_then(|r| r.get("id")).and_then(Value::as_str);
    let status = result
        .and_then(|r| r.get("status"))
        .and_then(Value::as_str)
        .unwrap_or("Queued");
    Ok(Ran {
        command: shown_in(&root, &shown),
        ms: raw.ms,
        result: json!({ "id": id, "status": status }),
    })
}

fn num(v: &Value, k: &str) -> u64 {
    match v.get(k) {
        Some(Value::Number(n)) => n.as_u64().unwrap_or(0),
        Some(Value::String(s)) => s.parse().unwrap_or(0),
        _ => 0,
    }
}

fn flag(v: &Value, k: &str) -> bool {
    match v.get(k) {
        Some(Value::Bool(b)) => *b,
        Some(Value::String(s)) => s == "true",
        _ => false,
    }
}

/// One object or a list of them, as Salesforce sends either.
fn many(v: Option<&Value>) -> Vec<&Value> {
    match v {
        Some(Value::Array(a)) => a.iter().collect(),
        Some(o @ Value::Object(_)) => vec![o],
        _ => vec![],
    }
}

/// The parts of a deploy's result the page shows.
pub fn deploy_info(body: &Value) -> Value {
    let r = body.get("deployResult").unwrap_or(body);
    let details = r.get("details").unwrap_or(&Value::Null);
    let failures: Vec<Value> = many(details.get("componentFailures"))
        .into_iter()
        .take(500)
        .map(|f| {
            json!({
                "type": text(f, "componentType"),
                "name": text(f, "fullName"),
                "file": text(f, "fileName"),
                "problem": text(f, "problem"),
                "problemType": text(f, "problemType"),
                "line": f.get("lineNumber").and_then(Value::as_u64),
                "column": f.get("columnNumber").and_then(Value::as_u64),
            })
        })
        .collect();
    let successes: Vec<Value> = many(details.get("componentSuccesses"))
        .into_iter()
        .filter(|f| text(f, "fullName").as_str() != Some("package.xml"))
        .take(2000)
        .map(|f| {
            json!({
                "type": text(f, "componentType"),
                "name": text(f, "fullName"),
                "file": text(f, "fileName"),
                "created": flag(f, "created"),
                "changed": flag(f, "changed"),
                "deleted": flag(f, "deleted"),
            })
        })
        .collect();
    let tests = details.get("runTestResult").unwrap_or(&Value::Null);
    let test_failures: Vec<Value> = many(tests.get("failures"))
        .into_iter()
        .take(500)
        .map(|f| {
            json!({
                "name": text(f, "name"),
                "method": text(f, "methodName"),
                "message": text(f, "message"),
                "stack": text(f, "stackTrace"),
                "ms": f.get("time").and_then(Value::as_f64),
            })
        })
        .collect();
    let coverage_warnings: Vec<Value> = many(tests.get("codeCoverageWarnings"))
        .into_iter()
        .take(200)
        .map(|w| json!({ "name": text(w, "name"), "message": text(w, "message") }))
        .collect();
    json!({
        "id": text(r, "id"),
        "status": text(r, "status"),
        "done": flag(r, "done"),
        "success": flag(r, "success"),
        "checkOnly": flag(r, "checkOnly"),
        "stateDetail": text(r, "stateDetail"),
        "errorMessage": text(r, "errorMessage"),
        "created": text(r, "createdDate"),
        "started": text(r, "startDate"),
        "completed": text(r, "completedDate"),
        "createdBy": text(r, "createdByName"),
        "runTests": flag(r, "runTestsEnabled"),
        "components": { "total": num(r, "numberComponentsTotal"), "deployed": num(r, "numberComponentsDeployed"), "errors": num(r, "numberComponentErrors") },
        "tests": { "total": num(r, "numberTestsTotal"), "completed": num(r, "numberTestsCompleted"), "errors": num(r, "numberTestErrors") },
        "failures": failures,
        "successes": successes,
        "testFailures": test_failures,
        "coverageWarnings": coverage_warnings,
        "validatedId": text(body, "validatedDeployRequestId"),
    })
}

/// The body of `sf api request rest` output, or the error Salesforce answered with.
fn rest_body(raw: &sf::RawRun) -> R<Value> {
    let result = raw.json.as_ref().and_then(|j| j.get("result"));
    let parse = |v: Value| match v {
        Value::String(s) => serde_json::from_str(&s).unwrap_or(Value::String(s)),
        other => other,
    };
    match result {
        Some(r) if r.get("statusCode").is_some() => {
            let status = r["statusCode"].as_u64().unwrap_or(0);
            let body = parse(r.get("body").cloned().unwrap_or(Value::Null));
            if (200..300).contains(&status) {
                Ok(body)
            } else {
                let (message, name) = crate::records::http_error(&body, status);
                Err(SfError::Command { message, name })
            }
        }
        Some(r) if raw.ok => Ok(parse(r.clone())),
        _ => Err(raw.error()),
    }
}

/// Where a deploy is. With `details`, also each component's and test's result.
#[tauri::command]
pub async fn deploy_status(
    state: State<'_, AppState>,
    target: String,
    id: String,
    details: bool,
) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let id = check_id(&id, "0Af", "deploy")?;
    let cli = get_sf(&state).await?;
    let api = crate::orginfo::data_api(&cli, &t).await;
    let mut path = format!("{api}/metadata/deployRequest/{id}");
    if details {
        path.push_str("?includeDetails=true");
    }
    let a = args(&[
        "api",
        "request",
        "rest",
        &path,
        "--target-org",
        &t,
        "--json",
    ]);
    let raw = cli.run_raw(&a, QUICK).await?;
    let body = rest_body(&raw)?;
    Ok(Ran {
        command: sf::display_command("sf", &a),
        ms: raw.ms,
        result: deploy_info(&body),
    })
}

/// A time Salesforce gave (`2026-12-18T03:11:02.000+0000`) as a SOQL
/// datetime in UTC (`2026-12-18T03:11:02Z`).
fn soql_time(t: &str) -> Option<String> {
    let at = chrono::DateTime::parse_from_str(t, "%Y-%m-%dT%H:%M:%S%.f%z")
        .or_else(|_| chrono::DateTime::parse_from_rfc3339(t))
        .ok()?;
    Some(
        at.with_timezone(&chrono::Utc)
            .format("%Y-%m-%dT%H:%M:%SZ")
            .to_string(),
    )
}

/// Failed tests that ran outside any async job and any test run since
/// `since`: a deploy's tests write neither, unlike a run from the Apex Tests
/// page, an IDE or the Developer Console.
fn live_failures_query(since: &str) -> String {
    format!(
        "SELECT ApexClassId, ApexClass.Name, MethodName, Message, StackTrace, RunTime \
         FROM ApexTestResult \
         WHERE AsyncApexJobId = null AND ApexTestRunResultId = null \
         AND Outcome IN ('Fail', 'CompileFail') AND TestTimestamp >= {since} \
         ORDER BY TestTimestamp LIMIT 500"
    )
}

/// The test class in a failure's stack trace, from the line for its test
/// method: `Class.PhiSdmDealsTest.shouldSave: line 12, column 1` gives
/// `PhiSdmDealsTest`. The trace lists the innermost call first and the test
/// method last, so a helper with the same method name can't win. Apex names
/// ignore case.
fn class_from_stack(stack: &str, method: &str) -> Option<String> {
    if method.is_empty() {
        return None;
    }
    let tail = format!(".{}:", method.to_ascii_lowercase());
    stack.lines().rev().find_map(|line| {
        let rest = line.trim().strip_prefix("Class.")?;
        let at = rest.to_ascii_lowercase().find(&tail)?;
        Some(rest[..at].to_owned()).filter(|c| !c.is_empty())
    })
}

/// ApexTestResult rows as the page's test failures, each test once.
pub fn live_test_failures(rows: &[Value]) -> Vec<Value> {
    let mut seen = HashSet::new();
    rows.iter()
        .filter_map(|r| {
            let method = r.get("MethodName").and_then(Value::as_str).unwrap_or("");
            let stack = r.get("StackTrace").and_then(Value::as_str).unwrap_or("");
            // A class the deploy brings has an ID only inside the deploy, so
            // ApexClass has no name for it: the stack trace still does.
            let name = r
                .get("ApexClass")
                .and_then(|c| c.get("Name"))
                .and_then(Value::as_str)
                .filter(|n| !n.is_empty())
                .map(str::to_owned)
                .or_else(|| class_from_stack(stack, method))
                .unwrap_or_default();
            let class = r.get("ApexClassId").and_then(Value::as_str).unwrap_or("");
            let key = format!(
                "{class}|{}|{}",
                name.to_ascii_lowercase(),
                method.to_ascii_lowercase()
            );
            if !seen.insert(key) {
                return None;
            }
            Some(json!({
                "name": name,
                "method": method,
                "message": text(r, "Message"),
                "stack": text(r, "StackTrace"),
                "ms": r.get("RunTime").and_then(Value::as_f64),
            }))
        })
        .collect()
}

/// The Apex tests a running deploy has failed so far. Its status counts them
/// but lists none until it ends: `runTestResult` stays empty, even with
/// details, which also carry every component (about 2 MB for 1,400). The
/// tests a deploy runs write their results to ApexTestResult as they go, with
/// no async job and no test run, and Salesforce runs one deploy at a time in
/// an org, so such failures since this deploy started are its own.
#[tauri::command]
pub async fn deploy_test_failures(
    state: State<'_, AppState>,
    target: String,
    since: String,
) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let since = soql_time(&since)
        .ok_or_else(|| SfError::Invalid("That isn't a time Salesforce gave.".into()))?;
    let cli = get_sf(&state).await?;
    let soql = live_failures_query(&since);
    let started = std::time::Instant::now();
    let rows = crate::devtools::query(&cli, &t, &soql, false, QUICK).await?;
    Ok(Ran {
        command: crate::devtools::shown_query(&t, &soql, false),
        ms: started.elapsed().as_millis() as u64,
        result: Value::Array(live_test_failures(&rows)),
    })
}

/// Asks Salesforce to stop a deploy. It stops between steps, and nothing is saved.
#[tauri::command]
pub async fn deploy_cancel(state: State<'_, AppState>, target: String, id: String) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let id = check_id(&id, "0Af", "deploy")?;
    let cli = get_sf(&state).await?;
    let api = crate::orginfo::data_api(&cli, &t).await;
    let path = format!("{api}/metadata/deployRequest/{id}");
    let body = crate::commands::TempFile::write(
        "cancel",
        "json",
        r#"{"deployResult":{"status":"Canceling"}}"#,
    )?;
    let shape = |b: &str| {
        args(&[
            "api",
            "request",
            "rest",
            &path,
            "--method",
            "PATCH",
            "--body",
            b,
            "--target-org",
            &t,
            "--json",
        ])
    };
    let a = shape(&format!("@{}", body.arg()));
    let raw = cli.run_raw(&a, QUICK).await;
    drop(body);
    let raw = raw?;
    let result = rest_body(&raw).map(|b| deploy_info(&b))?;
    Ok(Ran {
        command: sf::display_command("sf", &shape("@cancel.json")),
        ms: raw.ms,
        result,
    })
}

/// Deploys a validation that passed, without running its tests again.
#[tauri::command]
pub async fn deploy_quick(
    state: State<'_, AppState>,
    target: String,
    id: String,
    confirmed: Option<String>,
) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let id = check_id(&id, "0Af", "validation")?;
    let cli = get_sf(&state).await?;
    let org = org_class(&state, &cli, &t).await?;
    if !org.allows(&t, confirmed.as_deref()) {
        let confirm = org.key(&t);
        return Err(SfError::Production { org, confirm });
    }
    let a = args(&[
        "project",
        "deploy",
        "quick",
        "--job-id",
        &id,
        "--target-org",
        &t,
        "--async",
        "--json",
    ]);
    let r = cli.run_data(&a, LIST).await?;
    let new_id = r
        .result
        .get("id")
        .and_then(Value::as_str)
        .map(str::to_owned);
    Ok(Ran {
        result: json!({ "id": new_id, "status": r.result.get("status") }),
        ..r
    })
}

// ---------------------------------------------------------------------------
// Deployment status: the org's recent deployments, from any tool
// ---------------------------------------------------------------------------

const HISTORY_FIELDS: &str =
    "Id, Status, Type, ChangeSetName, CheckOnly, TestLevel, RunTestsEnabled, \
     CreatedDate, StartDate, CompletedDate, CreatedBy.Name, CanceledBy.Name, \
     NumberComponentsTotal, NumberComponentsDeployed, NumberComponentErrors, \
     NumberTestsTotal, NumberTestsCompleted, NumberTestErrors, ErrorMessage, StateDetail";

/// The fields every API version since DeployRequest arrived (49.0) has, for an
/// org that refuses one of the others.
const HISTORY_BASIC: &str =
    "Id, Status, CheckOnly, RunTestsEnabled, CreatedDate, StartDate, CompletedDate, \
     NumberComponentsTotal, NumberComponentsDeployed, NumberComponentErrors, \
     NumberTestsTotal, NumberTestsCompleted, NumberTestErrors, ErrorMessage, StateDetail";

fn history_query(fields: &str) -> String {
    format!("SELECT {fields} FROM DeployRequest ORDER BY CreatedDate DESC LIMIT 200")
}

/// One row of the Deployment status list.
pub fn deploy_rows(rows: &[Value]) -> Vec<Value> {
    use crate::devtools::num as n;
    let by = |r: &Value, rel: &str| r.get(rel).map_or(Value::Null, |u| text(u, "Name"));
    rows.iter()
        .filter(|r| r.get("Id").and_then(Value::as_str).is_some())
        .map(|r| {
            json!({
                "id": text(r, "Id"),
                "status": text(r, "Status"),
                "kind": text(r, "Type"),
                "changeSet": text(r, "ChangeSetName"),
                "checkOnly": flag(r, "CheckOnly"),
                "testLevel": text(r, "TestLevel"),
                "runTests": flag(r, "RunTestsEnabled"),
                "created": text(r, "CreatedDate"),
                "started": text(r, "StartDate"),
                "completed": text(r, "CompletedDate"),
                "createdBy": by(r, "CreatedBy"),
                "canceledBy": by(r, "CanceledBy"),
                "components": { "total": n(r, "NumberComponentsTotal"), "deployed": n(r, "NumberComponentsDeployed"), "errors": n(r, "NumberComponentErrors") },
                "tests": { "total": n(r, "NumberTestsTotal"), "completed": n(r, "NumberTestsCompleted"), "errors": n(r, "NumberTestErrors") },
                "errorMessage": text(r, "ErrorMessage"),
                "stateDetail": text(r, "StateDetail"),
            })
        })
        .collect()
}

/// Whether sf said a field or relationship isn't there (an older API version).
fn missing_field(e: &SfError) -> bool {
    matches!(e, SfError::Command { message, name } if message.contains("No such column")
        || message.contains("Didn't understand relationship")
        || name.as_deref() == Some("INVALID_FIELD"))
}

/// The org's deployments of the last 30 days or so (what Salesforce keeps),
/// newest first: running, queued, and finished ones, from sfDesk, sf, change
/// sets or any other tool.
#[tauri::command]
pub async fn deploy_history(state: State<'_, AppState>, target: String) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let cli = get_sf(&state).await?;
    let started = std::time::Instant::now();
    let mut q = history_query(HISTORY_FIELDS);
    let rows = match crate::devtools::query(&cli, &t, &q, true, QUICK).await {
        Err(e) if missing_field(&e) => {
            q = history_query(HISTORY_BASIC);
            crate::devtools::query(&cli, &t, &q, true, QUICK).await?
        }
        other => other?,
    };
    Ok(crate::devtools::ran(
        crate::devtools::shown_query(&t, &q, true),
        started,
        Value::Array(deploy_rows(&rows)),
    ))
}

// ---------------------------------------------------------------------------
// Retrieving into the project
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RetrieveInput {
    pub project: String,
    pub target: String,
    pub items: Vec<Item>,
    #[serde(default)]
    pub version: Option<String>,
    pub ignore_conflicts: bool,
}

/// The files a retrieve wrote, with paths relative to the project.
pub fn retrieve_info(r: &Value, root: &Path) -> Value {
    let files: Vec<Value> = r
        .get("files")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .take(MAX_MEMBERS)
        .map(|f| {
            let p = f.get("filePath").and_then(Value::as_str).unwrap_or("");
            let rel = rel_to(root, &root.join(p)).unwrap_or_else(|| p.replace('\\', "/"));
            json!({
                "type": text(f, "type"),
                "name": text(f, "fullName"),
                "state": text(f, "state"),
                "path": rel,
                "problem": text(f, "error"),
            })
        })
        .collect();
    let mut missing = Vec::new();
    let mut notes = Vec::new();
    for m in retrieve_messages(r) {
        match not_found(&m) {
            Some((kind, name)) => missing.push(json!({ "type": kind, "name": name })),
            None => notes.push(json!(m)),
        }
    }
    json!({
        "status": text(r, "status"),
        "success": flag(r, "success"),
        "files": files,
        "missing": missing,
        "notes": notes,
    })
}

/// Retrieves the picked items from the org into the project with
/// `sf project retrieve start`, which writes them in the package folders.
#[tauri::command]
pub async fn retrieve_start(state: State<'_, AppState>, input: RetrieveInput) -> R<Ran> {
    let root = project_root(&input.project)?;
    let t = sf::check_target(&input.target)?;
    let items = check_items(&input.items)?;
    let version = input.version.as_deref().map(check_version).transpose()?;
    let work = WorkDir::new("retrieve")?;
    let manifest = work.write("package.xml", &manifest_xml(&items, version.as_deref()))?;
    let mut flags = args(&["--target-org", &t]);
    if input.ignore_conflicts {
        flags.push("--ignore-conflicts".into());
    }
    flags.extend(args(&["--wait", "30", "--json"]));
    let mut a = args(&[
        "project",
        "retrieve",
        "start",
        "--manifest",
        &manifest.to_string_lossy(),
    ]);
    a.extend(flags.iter().cloned());
    let mut shown = args(&["project", "retrieve", "start", "--manifest", "package.xml"]);
    shown.extend(flags);
    let cli = get_sf(&state).await?;
    let raw = cancellable(&state.retrieve_cancel, cli.run_raw_in(&a, &root, RETRIEVE)).await?;
    drop(work);
    let result = raw
        .json
        .as_ref()
        .and_then(|j| j.get("result"))
        .filter(|r| r.get("files").is_some());
    let Some(result) = result else {
        return Err(raw.error());
    };
    Ok(Ran {
        command: shown_in(&root, &shown),
        ms: raw.ms,
        result: retrieve_info(result, &root),
    })
}

#[tauri::command]
pub fn retrieve_cancel(state: State<'_, AppState>) -> R<()> {
    cancel(&state.retrieve_cancel)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(t: &str, m: &[&str]) -> Item {
        Item {
            kind: t.into(),
            members: m.iter().map(|s| s.to_string()).collect(),
        }
    }

    #[test]
    fn checks_types_members_and_tests() {
        assert!(check_type("ApexClass").is_ok());
        assert!(check_type("CustomField").is_ok());
        assert!(check_type("--json").is_err());
        assert!(check_type("Apex Class").is_err());
        assert!(check_type("").is_err());
        assert!(check_member("Account-Account %28Marketing%29 Layout").is_ok());
        assert!(check_member("Reports/Pipeline").is_ok());
        assert!(check_member("a\nb").is_err());
        assert!(check_member("  ").is_err());
        assert!(check_test_name("AccountTest").is_ok());
        assert!(check_test_name("ns.AccountTest.testInsert").is_ok());
        assert!(check_test_name("Account Test").is_err());
        assert!(check_test_name("--tests").is_err());
        assert!(check_version("62.0").is_ok());
        assert!(check_version("62").is_err());
        assert!(check_version("62.1").is_err());
    }

    #[test]
    fn sorts_items_and_refuses_too_many() {
        let items = check_items(&[
            item("CustomObject", &["Account", "*", "Account"]),
            item("ApexClass", &["Zed", "Alpha"]),
            item("ApexClass", &["Alpha", "Beta"]),
        ])
        .unwrap();
        assert_eq!(
            items,
            vec![
                item("ApexClass", &["Alpha", "Beta", "Zed"]),
                item("CustomObject", &["*", "Account"])
            ]
        );
        assert!(check_items(&[item("ApexClass", &[])]).is_err());
        let many: Vec<String> = (0..10_001).map(|i| format!("C{i}")).collect();
        let refs: Vec<&str> = many.iter().map(String::as_str).collect();
        assert!(check_items(&[item("ApexClass", &refs)]).is_err());
    }

    #[test]
    fn writes_and_reads_package_xml() {
        let items = vec![
            item("ApexClass", &["A&B", "Foo"]),
            item("Layout", &["Account-Account Layout"]),
        ];
        let xml = manifest_xml(&items, Some("62.0"));
        assert_eq!(
            xml,
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<Package xmlns=\"http://soap.sforce.com/2006/04/metadata\">\n    <types>\n        <members>A&amp;B</members>\n        <members>Foo</members>\n        <name>ApexClass</name>\n    </types>\n    <types>\n        <members>Account-Account Layout</members>\n        <name>Layout</name>\n    </types>\n    <version>62.0</version>\n</Package>\n"
        );
        let back = parse_manifest(&xml).unwrap();
        assert_eq!(back.items, items);
        assert_eq!(back.version.as_deref(), Some("62.0"));
    }

    #[test]
    fn reads_package_xml_as_people_write_it() {
        let text = "\u{feff}<?xml version=\"1.0\"?>\n<Package xmlns=\"http://soap.sforce.com/2006/04/metadata\">\n<!-- <types><members>Old</members><name>ApexPage</name></types> -->\n<types><name>CustomObject</name>\n<members> Account </members><members>*</members></types>\n<types><members>x</members></types>\n<types><members>Caf&#xe9; &#38; co</members><name>ApexClass</name></types>\n<version>61.0</version></Package>";
        let m = parse_manifest(text).unwrap();
        assert_eq!(
            m.items,
            vec![
                item("CustomObject", &["Account", "*"]),
                item("ApexClass", &["Café & co"])
            ]
        );
        assert_eq!(m.version.as_deref(), Some("61.0"));
        assert!(parse_manifest("<html></html>").is_err());
        assert_eq!(unescape_xml("a & b &bogus; &#xZZ;"), "a & b &bogus; &#xZZ;");
    }

    #[test]
    fn reads_forceignore_like_gitignore() {
        let ig = Ignore::parse("# tests\n**/__tests__/**\n**/jsconfig.json\nforce-app/main/default/profiles/\n*.log\n!keep.log\n/root-only.txt\n");
        assert!(ig.denies("force-app/main/default/lwc/foo/__tests__/foo.test.js"));
        assert!(ig.denies("force-app/main/default/lwc/jsconfig.json"));
        assert!(ig.denies("force-app/main/default/profiles/Admin.profile-meta.xml"));
        assert!(!ig.denies("force-app/main/default/profiles"));
        assert!(ig.denies("force-app/debug.log"));
        assert!(!ig.denies("force-app/keep.log"));
        assert!(ig.denies("root-only.txt"));
        assert!(!ig.denies("force-app/root-only.txt"));
        assert!(ig.denies("force-app/main/default/lwc/foo/.eslintrc.json"));
        assert!(ig.denies("force-app/main/default/classes/Foo.cls.dup"));
        assert!(!ig.denies("force-app/main/default/classes/Foo.cls"));
        assert!(glob("[a-c]x?", "bxz"));
        assert!(!glob("[!a-c]x", "bx"));
    }

    #[test]
    fn finds_component_names_and_files() {
        assert_eq!(stem("Foo.cls-meta.xml"), "Foo");
        assert_eq!(stem("Foo.cls"), "Foo");
        assert_eq!(stem("Type.Record.md-meta.xml"), "Type.Record");
        assert_eq!(
            stem("Account-Account Layout.layout-meta.xml"),
            "Account-Account Layout"
        );
        assert_eq!(stem("README"), "README");

        let w = WorkDir::new("test-files").unwrap();
        let d = w.path();
        let mk = |p: &str| {
            let f = d.join(p);
            std::fs::create_dir_all(f.parent().unwrap()).unwrap();
            std::fs::write(&f, p).unwrap();
            f
        };
        let cls = mk("classes/Foo.cls-meta.xml");
        mk("classes/Foo.cls");
        mk("classes/FooTest.cls");
        mk("classes/FooTest.cls-meta.xml");
        let lwc = mk("lwc/card/card.js-meta.xml");
        mk("lwc/card/card.js");
        mk("lwc/card/helper.js");
        mk("lwc/card/__tests__/card.test.js");
        let obj = mk("objects/Account/Account.object-meta.xml");
        mk("objects/Account/fields/Region__c.field-meta.xml");
        let res = mk("staticresources/Logo.resource-meta.xml");
        mk("staticresources/Logo/img/a.png");
        let names =
            |v: Vec<PathBuf>| -> Vec<String> { v.iter().map(|p| rel_to(d, p).unwrap()).collect() };
        assert_eq!(
            names(component_files(&cls, "ApexClass")),
            ["classes/Foo.cls", "classes/Foo.cls-meta.xml"]
        );
        assert_eq!(
            names(component_files(&lwc, "LightningComponentBundle")),
            [
                "lwc/card/__tests__/card.test.js",
                "lwc/card/card.js",
                "lwc/card/card.js-meta.xml",
                "lwc/card/helper.js"
            ]
        );
        assert_eq!(
            names(component_files(&obj, "CustomObject")),
            [
                "objects/Account/Account.object-meta.xml",
                "objects/Account/fields/Region__c.field-meta.xml"
            ]
        );
        assert_eq!(
            names(component_files(&res, "StaticResource")),
            [
                "staticresources/Logo/img/a.png",
                "staticresources/Logo.resource-meta.xml"
            ]
        );
        // A class that happens to share its folder's name is still one class.
        let odd = mk("classes2/classes2.cls-meta.xml");
        mk("classes2/Other.cls");
        assert_eq!(
            names(component_files(&odd, "ApexClass")),
            ["classes2/classes2.cls-meta.xml"]
        );
    }

    #[test]
    fn compares_contents_without_line_ending_noise() {
        assert!(same_content(b"a\r\nb\r\n", b"a\nb"));
        assert!(same_content(b"\xef\xbb\xbfa\n", b"a\n"));
        assert!(!same_content(b"a\nb", b"a\nc"));
        assert!(!same_content(b"a\0b", b"a\0c"));
        assert!(same_content(b"a\0b", b"a\0b"));
        assert!(is_binary(b"PK\x03\x04\0\0"));
        assert!(!is_binary(b"public class Foo {}"));
    }

    #[test]
    fn reads_missing_components() {
        assert_eq!(
            not_found("Entity of type 'ApexClass' named 'Foo' cannot be found"),
            Some(("ApexClass".into(), "Foo".into()))
        );
        assert_eq!(
            not_found("Entity of type 'Layout' named 'Account-Account Layout' cannot be found"),
            Some(("Layout".into(), "Account-Account Layout".into()))
        );
        assert_eq!(not_found("Something else"), None);
        let r = json!({ "messages": { "fileName": "unpackaged/package.xml", "problem": "Entity of type 'ApexClass' named 'Gone' cannot be found" } });
        assert_eq!(retrieve_messages(&r).len(), 1);
    }

    #[test]
    fn keeps_what_was_picked() {
        let items = vec![
            item("CustomObject", &["Account"]),
            item("CustomField", &["Case.Tier__c"]),
            item("ApexClass", &["*"]),
        ];
        assert!(picked(&items, "CustomObject", "Account"));
        assert!(picked(&items, "CustomField", "Account.Region__c"));
        assert!(picked(&items, "CustomField", "Case.Tier__c"));
        assert!(!picked(&items, "CustomObject", "Case"));
        assert!(!picked(&items, "CustomObject", "AccountX"));
        assert!(picked(&items, "ApexClass", "Anything"));
    }

    #[test]
    fn pairs_project_and_org_files() {
        let w = WorkDir::new("test-pair").unwrap();
        let root = w.path().join("proj");
        let org = w.path().join("org");
        let put = |base: &Path, p: &str, text: &str| {
            let f = base.join(p);
            std::fs::create_dir_all(f.parent().unwrap()).unwrap();
            std::fs::write(&f, text).unwrap();
            f
        };
        let pd = "force-app/main/default";
        put(
            &root,
            &format!("{pd}/classes/Foo.cls"),
            "class Foo { v2 }\n",
        );
        put(
            &root,
            &format!("{pd}/classes/Foo.cls-meta.xml"),
            "<meta/>\r\n",
        );
        let anchor_new = put(&root, &format!("{pd}/classes/Bar.cls-meta.xml"), "<meta/>");
        put(&root, &format!("{pd}/classes/Bar.cls"), "class Bar {}");
        put(
            &root,
            &format!("{pd}/lwc/card/__tests__/card.test.js"),
            "test",
        );
        // A second package folder that doesn't use main/default.
        put(&root, "src/classes/Baz.cls", "class Baz {}");
        // What convert mdapi writes: source format under main/default.
        put(&org, "main/default/classes/Foo.cls", "class Foo { v1 }\n");
        put(&org, "main/default/classes/Foo.cls-meta.xml", "<meta/>\n");
        put(&org, "main/default/classes/Baz.cls", "class Baz {}");
        put(
            &org,
            "main/default/objects/Account/fields/Old__c.field-meta.xml",
            "<f/>",
        );
        let org_real = crate::sf::real_path(&org).unwrap();
        let root_real = crate::sf::real_path(&root).unwrap();
        let tags = vec![
            (
                org_real.join("main/default/classes/Foo.cls"),
                "ApexClass".to_string(),
                "Foo".to_string(),
            ),
            (
                org_real.join("main/default/classes/Foo.cls-meta.xml"),
                "ApexClass".to_string(),
                "Foo".to_string(),
            ),
            (
                org_real.join("main/default/classes/Baz.cls"),
                "ApexClass".to_string(),
                "Baz".to_string(),
            ),
            (
                org_real.join("main/default/objects/Account/fields/Old__c.field-meta.xml"),
                "CustomField".to_string(),
                "Account.Old__c".to_string(),
            ),
        ];
        let items = vec![
            item("ApexClass", &["Foo", "Bar", "Baz"]),
            item("CustomObject", &["Account"]),
        ];
        let anchors = vec![(
            "ApexClass".to_string(),
            "Bar".to_string(),
            crate::sf::real_path(&anchor_new).unwrap(),
        )];
        let files = pair_files(
            &root_real,
            &org_real,
            &tags,
            &items,
            &["force-app".into(), "src".into()],
            &anchors,
            &Ignore::parse(""),
            None,
        );
        let got: Vec<(&str, &str)> = files.iter().map(|f| (f.path.as_str(), f.state)).collect();
        assert_eq!(
            got,
            vec![
                ("force-app/main/default/classes/Foo.cls", "changed"),
                ("force-app/main/default/classes/Bar.cls", "projectOnly"),
                (
                    "force-app/main/default/classes/Bar.cls-meta.xml",
                    "projectOnly"
                ),
                ("objects/Account/fields/Old__c.field-meta.xml", "orgOnly"),
                ("force-app/main/default/classes/Foo.cls-meta.xml", "same"),
                ("src/classes/Baz.cls", "same"),
            ]
        );
        // Retrieving: org-only files go into the first package folder.
        let files = pair_files(
            &root_real,
            &org_real,
            &tags,
            &items,
            &["force-app".into()],
            &[],
            &Ignore::parse(""),
            Some("force-app"),
        );
        assert!(files.iter().any(|f| f.path
            == "force-app/main/default/objects/Account/fields/Old__c.field-meta.xml"
            && f.state == "orgOnly"));
        assert!(!files.iter().any(|f| f.state == "projectOnly"));
    }

    #[test]
    fn lists_org_types_with_children() {
        let r = json!({ "metadataObjects": [
            { "xmlName": "CustomObject", "directoryName": "objects", "inFolder": false, "childXmlNames": ["CustomField", "ListView"] },
            { "xmlName": "Report", "directoryName": "reports", "inFolder": true, "childXmlNames": [] },
            { "xmlName": "Bad Name", "childXmlNames": [] },
        ], "organizationNamespace": "" });
        let v = types_of(&r);
        let names: Vec<&str> = v["types"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["name"].as_str().unwrap())
            .collect();
        assert_eq!(names, ["CustomField", "CustomObject", "ListView", "Report"]);
        assert_eq!(v["types"][0]["parent"], json!("CustomObject"));
        assert_eq!(v["types"][3]["inFolder"], json!(true));
        assert_eq!(v["namespace"], Value::Null);
    }

    #[test]
    fn lists_members_and_folders() {
        let one = json!({ "fullName": "Foo", "lastModifiedDate": "2026-11-30T10:00:00.000Z", "lastModifiedByName": "Ana", "manageableState": "unmanaged" });
        assert_eq!(members_of(&one).len(), 1);
        assert_eq!(
            members_of(
                &json!([one, { "fullName": "Bar", "lastModifiedDate": "1970-01-01T00:00:00.000Z" }])
            )[0]["name"],
            json!("Bar")
        );
        assert_eq!(members_of(&json!([one]))[0]["modifiedBy"], json!("Ana"));
        let folders = json!({ "records": [
            { "Id": "00l5j000000AbcdAAA", "DeveloperName": "Sales", "NamespacePrefix": null },
            { "Id": "00l5j000000AbceAAA", "DeveloperName": "Pkg", "NamespacePrefix": "acme" },
            { "Id": "00l5j000000AbcfAAA", "DeveloperName": "EMEA", "ParentId": "00l5j000000AbcdAAA" },
            { "Id": "00l5j000000AbcgAAA", "DeveloperName": "Loop", "ParentId": "00l5j000000AbcgAAA" },
        ] });
        let items = json!({ "records": [
            { "DeveloperName": "Pipeline", "OwnerId": "00l5j000000AbcdAAA" },
            { "DeveloperName": "Forecast", "OwnerId": "00l5j000000AbcfAAA" },
            { "DeveloperName": "Mine", "OwnerId": "0055j000000XyzaAAA" },
            { "DeveloperName": "Loose", "OwnerId": "00D5j000000Org1EAA" },
            { "DeveloperName": "Kpi", "NamespacePrefix": "acme", "OwnerId": "00l5j000000Abce" },
        ] });
        let m = folder_members(&folders, &items, "OwnerId");
        let names: Vec<&str> = m.iter().map(|x| x["name"].as_str().unwrap()).collect();
        assert_eq!(
            names,
            [
                "Loop",
                "Sales",
                "Sales/EMEA",
                "Sales/EMEA/Forecast",
                "Sales/Pipeline",
                "acme__Pkg",
                "acme__Pkg/acme__Kpi",
                "unfiled$public/Loose"
            ]
        );
    }

    #[test]
    fn ignores_a_file_sf_cant_read() {
        let base = std::env::temp_dir().join(format!("sfdesk-ignore-{}", std::process::id()));
        let root = base.join("proj");
        let dir = root.join("force-app/main/default/objectTranslations");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(root.join("sfdx-project.json"), "{}").unwrap();
        let bad_file = dir.join("AccountName__c.fieldTranslation-meta.xml");
        std::fs::write(&bad_file, "<x/>").unwrap();
        std::fs::write(dir.join("Odd[1].xml"), "<x/>").unwrap();
        std::fs::write(base.join("outside.xml"), "<x/>").unwrap();
        let project = root.to_string_lossy().to_string();
        let line =
            "force-app/main/default/objectTranslations/AccountName__c.fieldTranslation-meta.xml";

        // sf names the file by its full path; a path inside the project works too.
        let r = deploy_ignore_file(project.clone(), bad_file.to_string_lossy().into()).unwrap();
        assert_eq!(r, json!({ "added": true, "line": line }));
        let text = std::fs::read_to_string(root.join(".forceignore")).unwrap();
        assert_eq!(
            text,
            format!("# sf couldn't read this file. Added by sfDesk.\n{line}\n")
        );
        let again = deploy_ignore_file(project.clone(), line.into()).unwrap();
        assert_eq!(again["added"], json!(false));

        // Only files in the project, named so the line matches nothing else.
        let outside = base.join("outside.xml").to_string_lossy().to_string();
        assert!(deploy_ignore_file(project.clone(), outside).is_err());
        assert!(deploy_ignore_file(project.clone(), "../outside.xml".into()).is_err());
        assert!(deploy_ignore_file(
            project.clone(),
            "force-app/main/default/objectTranslations/Odd[1].xml".into()
        )
        .is_err());
        assert!(deploy_ignore_file(project.clone(), "force-app".into()).is_err());
        assert!(deploy_ignore_file(project.clone(), "missing.xml".into()).is_err());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn edits_apex_in_the_project() {
        let base = std::env::temp_dir().join(format!("sfdesk-edit-{}", std::process::id()));
        let root = base.join("proj");
        let classes = root.join("force-app/main/default/classes");
        let skipped = root.join("force-app/main/default/old/classes");
        std::fs::create_dir_all(&classes).unwrap();
        std::fs::create_dir_all(&skipped).unwrap();
        std::fs::create_dir_all(root.join("force-app/main/default/triggers")).unwrap();
        std::fs::write(
            root.join("sfdx-project.json"),
            r#"{"packageDirectories":[{"path":"force-app","default":true}]}"#,
        )
        .unwrap();
        std::fs::write(root.join(".forceignore"), "**/old/**\n").unwrap();
        std::fs::write(classes.join("Foo.cls"), "public class Foo {\r\n}\r\n").unwrap();
        std::fs::write(skipped.join("Bar.cls"), "public class Bar {}").unwrap();
        let project = root.to_string_lossy().to_string();

        let r = deploy_source_read(project.clone(), "ApexClass".into(), "foo".into()).unwrap();
        let path = "force-app/main/default/classes/Foo.cls";
        assert_eq!(r["path"], json!(path));
        let base_text = r["text"].as_str().unwrap().to_owned();
        assert!(deploy_source_read(project.clone(), "ApexClass".into(), "Bar".into()).is_err());
        assert!(deploy_source_read(project.clone(), "ApexPage".into(), "Foo".into()).is_err());
        assert!(deploy_source_read(project.clone(), "ApexClass".into(), "../Foo".into()).is_err());

        // Saved with the file's own line endings.
        let edited = "public class Foo {\n    // hi\n}\n".to_string();
        let saved =
            deploy_source_save(project.clone(), path.into(), edited, base_text.clone()).unwrap();
        assert_eq!(saved["saved"], json!(true));
        let on_disk = std::fs::read_to_string(classes.join("Foo.cls")).unwrap();
        assert_eq!(on_disk, "public class Foo {\r\n    // hi\r\n}\r\n");

        // Changed since it was opened: nothing is written.
        let stale =
            deploy_source_save(project.clone(), path.into(), "x".into(), base_text).unwrap();
        assert_eq!(
            stale,
            json!({ "saved": false, "changed": true, "text": on_disk })
        );
        assert_eq!(
            std::fs::read_to_string(classes.join("Foo.cls")).unwrap(),
            on_disk
        );

        // Only Apex files inside the project.
        assert!(deploy_source_save(
            project.clone(),
            "sfdx-project.json".into(),
            "x".into(),
            "".into()
        )
        .is_err());
        assert!(deploy_source_save(
            project.clone(),
            "../proj/force-app/main/default/classes/Foo.cls".into(),
            "x".into(),
            on_disk.clone()
        )
        .is_err());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn adds_to_an_existing_forceignore() {
        assert_eq!(
            with_ignored("**/jsconfig.json", "a/b.xml").as_deref(),
            Some("**/jsconfig.json\n\n# sf couldn't read this file. Added by sfDesk.\na/b.xml\n")
        );
        assert_eq!(
            with_ignored("x\n", "a/b.xml").as_deref(),
            Some("x\n\n# sf couldn't read this file. Added by sfDesk.\na/b.xml\n")
        );
        assert_eq!(with_ignored("x\n  a/b.xml\n", "a/b.xml"), None);
    }

    #[cfg(unix)]
    #[test]
    fn saves_a_manifest_only_inside_the_project() {
        let base = std::env::temp_dir().join(format!("sfdesk-save-{}", std::process::id()));
        let root = base.join("proj");
        let outside = base.join("outside");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(root.join("sfdx-project.json"), "{}").unwrap();
        std::os::unix::fs::symlink(&outside, root.join("link")).unwrap();
        let project = root.to_string_lossy().to_string();
        let items = vec![item("ApexClass", &["Foo"])];
        let r = manifest_save(
            project.clone(),
            "manifest/new/package.xml".into(),
            items.clone(),
            None,
            false,
        )
        .unwrap();
        assert_eq!(r["path"], json!("manifest/new/package.xml"));
        assert!(root.join("manifest/new/package.xml").is_file());
        let again = manifest_save(
            project.clone(),
            "manifest/new/package.xml".into(),
            items.clone(),
            None,
            false,
        )
        .unwrap();
        assert_eq!(again["exists"], json!(true));
        assert!(manifest_save(
            project.clone(),
            "link/deep/package.xml".into(),
            items,
            None,
            false
        )
        .is_err());
        assert!(!outside.join("deep").exists());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn builds_deploy_flags() {
        let mut i = DeployInput {
            project: "/p".into(),
            target: "me@acme.com".into(),
            items: vec![],
            version: None,
            test_level: None,
            tests: vec![],
            check_only: false,
            ignore_warnings: false,
            ignore_conflicts: false,
            confirmed: None,
        };
        assert_eq!(
            deploy_flags(&i, "me@acme.com").unwrap().join(" "),
            "--target-org me@acme.com --async --json"
        );
        i.test_level = Some("RunSpecifiedTests".into());
        assert!(deploy_flags(&i, "t").is_err());
        i.tests = vec!["FooTest".into(), "BarTest.one".into(), "FooTest".into()];
        i.check_only = true;
        i.ignore_warnings = true;
        assert_eq!(
            deploy_flags(&i, "t").unwrap().join(" "),
            "--target-org t --test-level RunSpecifiedTests --tests FooTest --tests BarTest.one --dry-run --ignore-warnings --async --json"
        );
        i.test_level = Some("RunLocalTests".into());
        assert!(deploy_flags(&i, "t").is_err());
        i.tests.clear();
        assert!(deploy_flags(&i, "t").is_ok());
        i.test_level = Some("RunRelevantTests".into());
        assert_eq!(
            deploy_flags(&i, "t").unwrap().join(" "),
            "--target-org t --test-level RunRelevantTests --dry-run --ignore-warnings --async --json"
        );
        i.test_level = Some("RunEverything".into());
        assert!(deploy_flags(&i, "t").is_err());
        i.test_level = Some("RunLocalTests".into());
        i.tests = vec!["Bad Name".into()];
        i.test_level = Some("RunSpecifiedTests".into());
        assert!(deploy_flags(&i, "t").is_err());
    }

    #[test]
    fn reads_failed_tests_while_a_deploy_runs() {
        assert_eq!(
            soql_time("2026-12-18T03:11:02.000+0000").as_deref(),
            Some("2026-12-18T03:11:02Z")
        );
        assert_eq!(
            soql_time("2026-12-18T05:11:02+02:00").as_deref(),
            Some("2026-12-18T03:11:02Z")
        );
        assert_eq!(
            soql_time("2026-12-18T03:11:02.000Z").as_deref(),
            Some("2026-12-18T03:11:02Z")
        );
        // Nothing but a time reaches the query.
        assert_eq!(soql_time("2026-12-18T03:11:02Z OR Id != null"), None);
        assert_eq!(soql_time(""), None);
        assert!(live_failures_query("2026-12-18T03:11:02Z")
            .contains("AsyncApexJobId = null AND ApexTestRunResultId = null AND Outcome IN ('Fail', 'CompileFail') AND TestTimestamp >= 2026-12-18T03:11:02Z"));

        // As a real org sent them during a validation: a class the validation
        // brings has no ApexClass name, so it comes from the stack trace.
        let rows = vec![
            json!({ "ApexClassId": "01pFW002FPEVaHEYY1", "ApexClass": null, "MethodName": "getWorkflow_CompletedStep_ShowsWhoCompletedItAndWhen",
                "Message": "System.SObjectException: SObject row was retrieved via SOQL without querying the requested field: PhiSdm_Case_Step__c.Team__c",
                "StackTrace": "Class.PhiSdmCaseWorkflow.stepOf: line 40, column 1\nClass.PhiSdmCaseWorkflowActivityTest.getWorkflow_CompletedStep_ShowsWhoCompletedItAndWhen: line 108, column 1", "RunTime": 192 }),
            json!({ "ApexClassId": "01p000000000001AAA", "ApexClass": { "Name": "AccountTest" }, "MethodName": "one", "Message": "Assert failed", "StackTrace": null, "RunTime": 8 }),
            // The same test again: listed once.
            json!({ "ApexClassId": "01p000000000001AAA", "ApexClass": { "Name": "AccountTest" }, "MethodName": "one", "Message": "Assert failed", "StackTrace": null, "RunTime": 8 }),
            json!({ "ApexClassId": "01p000000000002AAA", "MethodName": "two", "Message": "Compile error", "StackTrace": null }),
        ];
        let v = live_test_failures(&rows);
        assert_eq!(v.len(), 3);
        assert_eq!(v[0]["name"], json!("PhiSdmCaseWorkflowActivityTest"));
        assert_eq!(
            v[0]["method"],
            json!("getWorkflow_CompletedStep_ShowsWhoCompletedItAndWhen")
        );
        assert_eq!(v[0]["ms"], json!(192.0));
        assert_eq!(v[1]["name"], json!("AccountTest"));
        assert_eq!(v[1]["stack"], Value::Null);
        assert_eq!(v[2]["name"], json!(""));
        assert_eq!(
            class_from_stack("Class.ns.FooTest.RunsIt: line 3, column 1", "runsIt").as_deref(),
            Some("ns.FooTest")
        );
        assert_eq!(
            class_from_stack("Class.FooTest.other: line 3", "runsIt"),
            None
        );
        // A helper with the test's method name is called from the test: the
        // test's own line comes last.
        assert_eq!(
            class_from_stack(
                "Class.TestFactory.insertAccount: line 9, column 1\nClass.AccountTest.insertAccount: line 5, column 1",
                "insertAccount"
            )
            .as_deref(),
            Some("AccountTest")
        );
    }

    #[test]
    fn reads_deploy_results() {
        let body = json!({ "validatedDeployRequestId": null, "deployResult": {
            "id": "0Af5j00000AbCdEFG", "status": "Failed", "done": true, "success": false, "checkOnly": true,
            "numberComponentsTotal": 3, "numberComponentsDeployed": 2, "numberComponentErrors": 1,
            "numberTestsTotal": 4, "numberTestsCompleted": 3, "numberTestErrors": 1, "runTestsEnabled": true,
            "details": {
                "componentFailures": { "componentType": "ApexClass", "fullName": "Foo", "fileName": "classes/Foo.cls", "problem": "Missing ';'", "problemType": "Error", "lineNumber": 3, "columnNumber": 9 },
                "componentSuccesses": [{ "componentType": "", "fullName": "package.xml" }, { "componentType": "ApexClass", "fullName": "Bar", "created": "true" }],
                "runTestResult": { "failures": [{ "name": "BarTest", "methodName": "one", "message": "Assert failed", "stackTrace": "Class.BarTest.one: line 4", "time": 12.0 }], "codeCoverageWarnings": { "name": "Bar", "message": "Test coverage of selected Apex Class is 50%" } }
            }
        } });
        let v = deploy_info(&body);
        assert_eq!(v["status"], json!("Failed"));
        assert_eq!(
            v["components"],
            json!({ "total": 3, "deployed": 2, "errors": 1 })
        );
        assert_eq!(v["failures"][0]["line"], json!(3));
        assert_eq!(v["successes"].as_array().unwrap().len(), 1);
        assert_eq!(v["successes"][0]["created"], json!(true));
        assert_eq!(v["testFailures"][0]["method"], json!("one"));
        assert_eq!(v["coverageWarnings"][0]["name"], json!("Bar"));
        // While it runs, the REST answer has no details.
        let v = deploy_info(
            &json!({ "deployResult": { "id": "0Af5j00000AbCdEFG", "status": "InProgress", "done": false, "numberComponentsTotal": "10" } }),
        );
        assert_eq!(v["components"]["total"], json!(10));
        assert_eq!(v["failures"], json!([]));
    }

    #[test]
    fn reads_retrieve_results() {
        let root = Path::new("/p");
        let r = json!({ "status": "Succeeded", "success": true, "files": [
            { "fullName": "Foo", "type": "ApexClass", "state": "Changed", "filePath": "/p/force-app/main/default/classes/Foo.cls" },
            { "fullName": "Bar", "type": "ApexClass", "state": "Created", "filePath": "force-app/main/default/classes/Bar.cls" },
        ], "messages": [{ "problem": "Entity of type 'ApexPage' named 'Gone' cannot be found" }, { "problem": "Something odd" }] });
        let v = retrieve_info(&r, root);
        assert_eq!(
            v["files"][0]["path"],
            json!("force-app/main/default/classes/Foo.cls")
        );
        assert_eq!(
            v["files"][1]["path"],
            json!("force-app/main/default/classes/Bar.cls")
        );
        assert_eq!(
            v["missing"],
            json!([{ "type": "ApexPage", "name": "Gone" }])
        );
        assert_eq!(v["notes"], json!(["Something odd"]));
    }

    #[test]
    fn checks_manifest_paths() {
        let root = Path::new("/p");
        assert!(manifest_path(root, "manifest/package.xml").is_ok());
        assert!(manifest_path(root, "package.xml").is_ok());
        assert!(manifest_path(root, "../package.xml").is_err());
        assert!(manifest_path(root, "/etc/package.xml").is_err());
        assert!(manifest_path(root, "manifest/package.json").is_err());
        assert!(manifest_path(root, "C:/x.xml").is_err());
        assert!(manifest_path(root, "manifest//package.xml").is_err());
    }
    #[test]
    fn reads_deployment_history() {
        let rows = vec![
            json!({ "attributes": {}, "Id": "0Af5j00000AbCdEFG", "Status": "InProgress", "Type": "Changeset", "ChangeSetName": "Spring fixes",
                "CheckOnly": false, "TestLevel": "RunLocalTests", "RunTestsEnabled": true, "CreatedDate": "2026-12-01T10:00:00.000+0000",
                "StartDate": "2026-12-01T10:00:05.000+0000", "CompletedDate": null, "CreatedBy": { "Name": "Alex Doe" }, "CanceledBy": null,
                "NumberComponentsTotal": 40, "NumberComponentsDeployed": 12, "NumberComponentErrors": 0,
                "NumberTestsTotal": 0, "NumberTestsCompleted": 0, "NumberTestErrors": 0, "ErrorMessage": null, "StateDetail": "Processing Type: ApexClass" }),
            json!({ "Id": "0Af5j00000AbCdEFH", "Status": "Failed", "CheckOnly": true, "NumberComponentsTotal": 3.0, "ErrorMessage": "Code coverage is 70%" }),
            json!({ "Status": "Succeeded" }),
        ];
        let v = deploy_rows(&rows);
        assert_eq!(v.len(), 2);
        assert_eq!(v[0]["changeSet"], json!("Spring fixes"));
        assert_eq!(v[0]["createdBy"], json!("Alex Doe"));
        assert_eq!(v[0]["canceledBy"], Value::Null);
        assert_eq!(
            v[0]["components"],
            json!({ "total": 40, "deployed": 12, "errors": 0 })
        );
        assert_eq!(v[0]["completed"], Value::Null);
        assert_eq!(v[1]["checkOnly"], json!(true));
        assert_eq!(v[1]["components"]["total"], json!(3));
        assert_eq!(v[1]["errorMessage"], json!("Code coverage is 70%"));
        assert!(missing_field(&SfError::Command {
            message: "No such column 'ChangeSetName' on entity 'DeployRequest'".into(),
            name: Some("INVALID_FIELD".into())
        }));
        assert!(!missing_field(&SfError::Command {
            message: "Session expired".into(),
            name: None
        }));
        assert!(
            history_query(HISTORY_FIELDS).contains("FROM DeployRequest ORDER BY CreatedDate DESC")
        );
    }
}
