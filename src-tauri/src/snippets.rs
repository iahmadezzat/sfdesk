//! Saved queries and scripts: SOQL (with whether it uses the Tooling API),
//! GraphQL documents and anonymous Apex that people keep under a name, to reuse
//! on any org.
//!
//! They live in `snippets.json` in the app's config folder, next to
//! `settings.json`, as plain JSON, written the same safe way (a temp file, then a
//! rename). Nothing here runs sf. The file holds only what people typed and the
//! names they gave it: never tokens, passwords or auth URLs.

use crate::commands::{AppState, R};
use crate::sf::SfError;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::State;

/// What a saved item is: a SOQL query, a GraphQL document or anonymous Apex.
pub const KINDS: [&str; 3] = ["soql", "graphql", "apex"];
/// Longest name, in characters.
pub const MAX_NAME: usize = 80;
/// Largest text, in bytes (100 KB).
pub const MAX_TEXT: usize = 100 * 1024;
/// Most saved items, of all kinds together.
pub const MAX_ITEMS: usize = 500;
const FILE: &str = "snippets.json";
const VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Snippet {
    /// Made here, never by the window: "s" and 16 hex digits.
    pub id: String,
    /// "soql", "graphql" or "apex".
    pub kind: String,
    pub name: String,
    pub text: String,
    /// SOQL only: run it with the Tooling API.
    #[serde(default)]
    pub tooling: bool,
    /// When it was saved first and last, in milliseconds since 1970.
    #[serde(default)]
    pub created: i64,
    #[serde(default)]
    pub updated: i64,
}

/// What the window asks to save. Without an id it is a new item.
pub struct Draft<'a> {
    pub id: Option<&'a str>,
    pub kind: &'a str,
    pub name: &'a str,
    pub text: &'a str,
    pub tooling: bool,
}

#[derive(Serialize, Deserialize)]
struct Stored {
    version: u32,
    items: Vec<Snippet>,
}

/// The saved items, read once and then kept, so each change writes the file
/// without reading it again. Changes go one at a time.
static CACHE: Mutex<Option<Vec<Snippet>>> = Mutex::new(None);

fn invalid(msg: impl Into<String>) -> SfError {
    SfError::Invalid(msg.into())
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or_default()
}

fn new_id() -> R<String> {
    let mut bytes = [0u8; 8];
    getrandom::fill(&mut bytes).map_err(|e| invalid(format!("Internal error: {e}")))?;
    Ok(format!(
        "s{}",
        bytes.iter().map(|b| format!("{b:02x}")).collect::<String>()
    ))
}

pub fn check_kind(kind: &str) -> R<&'static str> {
    KINDS
        .iter()
        .find(|k| **k == kind)
        .copied()
        .ok_or_else(|| invalid("sfDesk saves SOQL queries, GraphQL queries and Apex scripts only."))
}

/// A name of 1 to 80 characters on one line, with the spaces around it trimmed.
pub fn check_name(name: &str) -> R<String> {
    let name = name.trim();
    if name.is_empty() {
        return Err(invalid("Give it a name."));
    }
    if name.chars().count() > MAX_NAME {
        return Err(invalid("Names can be up to 80 characters long."));
    }
    if name.chars().any(char::is_control) {
        return Err(invalid("Names must be on one line."));
    }
    Ok(name.to_owned())
}

/// The text to save: not empty, and at most 100 KB.
pub fn check_text(text: &str) -> R<()> {
    if text.trim().is_empty() {
        return Err(invalid("There is nothing to save yet."));
    }
    if text.len() > MAX_TEXT {
        return Err(invalid(
            "This is too long to save. sfDesk saves up to 100 KB of text.",
        ));
    }
    Ok(())
}

/// An id sfDesk made: "s" and 16 hex digits.
pub fn check_id(id: &str) -> R<&str> {
    let ok = id.len() == 17
        && id.starts_with('s')
        && id[1..]
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
    if ok {
        Ok(id)
    } else {
        Err(invalid("That saved item wasn’t found."))
    }
}

fn what(kind: &str) -> &'static str {
    match kind {
        "soql" => "query",
        "graphql" => "GraphQL query",
        _ => "script",
    }
}

fn same_name(a: &str, b: &str) -> bool {
    a.to_lowercase() == b.to_lowercase()
}

fn taken(kind: &str, name: &str) -> SfError {
    invalid(format!(
        "You already have a saved {} named “{name}”.",
        what(kind)
    ))
}

const GONE: &str = "That saved item wasn’t found. It may have been deleted.";

/// Only well-formed items, each id once, at most `MAX_ITEMS`. A hand-edited or
/// damaged file can't break the app.
fn sanitized(items: Vec<Snippet>) -> Vec<Snippet> {
    let mut seen = std::collections::HashSet::new();
    items
        .into_iter()
        .filter_map(|mut s| {
            check_id(&s.id).ok()?;
            s.kind = check_kind(&s.kind).ok()?.to_owned();
            s.name = check_name(&s.name).ok()?;
            check_text(&s.text).ok()?;
            if s.kind != "soql" {
                s.tooling = false;
            }
            seen.insert(s.id.clone()).then_some(s)
        })
        .take(MAX_ITEMS)
        .collect()
}

fn file(dir: &Path) -> PathBuf {
    dir.join(FILE)
}

/// Reads the saved items. A missing file is an empty list. A damaged one is kept
/// as snippets.damaged.json, so nothing in it is lost when the next save writes
/// a fresh file. A file that can't be read at all is an error, so a save can't
/// replace it with a shorter list.
pub fn load(dir: &Path) -> R<Vec<Snippet>> {
    let text = match std::fs::read_to_string(file(dir)) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(invalid(format!("Couldn’t read your saved items: {e}"))),
    };
    match serde_json::from_str::<Stored>(&text) {
        Ok(s) => Ok(sanitized(s.items)),
        Err(_) => {
            let _ = std::fs::copy(file(dir), dir.join("snippets.damaged.json"));
            Ok(Vec::new())
        }
    }
}

/// Writes atomically: a temp file, then a rename.
pub fn store(dir: &Path, items: &[Snippet]) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    let tmp = dir.join("snippets.json.tmp");
    let body = Stored {
        version: VERSION,
        items: items.to_vec(),
    };
    std::fs::write(&tmp, serde_json::to_vec_pretty(&body)?)?;
    std::fs::rename(tmp, file(dir))
}

/// Saves a new item, or replaces the text (and name) of the one with `id`.
pub fn upsert(
    items: &mut Vec<Snippet>,
    d: &Draft,
    now: i64,
    make_id: impl FnOnce() -> R<String>,
) -> R<Snippet> {
    let kind = check_kind(d.kind)?;
    let name = check_name(d.name)?;
    check_text(d.text)?;
    let tooling = kind == "soql" && d.tooling;
    let me = d.id.map(check_id).transpose()?;
    if items
        .iter()
        .any(|s| s.kind == kind && same_name(&s.name, &name) && Some(s.id.as_str()) != me)
    {
        return Err(taken(kind, &name));
    }
    if let Some(id) = me {
        let s = items
            .iter_mut()
            .find(|s| s.id == id && s.kind == kind)
            .ok_or_else(|| invalid(GONE))?;
        s.name = name;
        s.text = d.text.to_owned();
        s.tooling = tooling;
        s.updated = now;
        return Ok(s.clone());
    }
    if items.len() >= MAX_ITEMS {
        return Err(invalid(
            "sfDesk keeps up to 500 saved items. Delete some you no longer need first.",
        ));
    }
    let s = Snippet {
        id: make_id()?,
        kind: kind.to_owned(),
        name,
        text: d.text.to_owned(),
        tooling,
        created: now,
        updated: now,
    };
    items.push(s.clone());
    Ok(s)
}

pub fn rename(items: &mut [Snippet], id: &str, name: &str, now: i64) -> R<Snippet> {
    let id = check_id(id)?;
    let name = check_name(name)?;
    let kind = items
        .iter()
        .find(|s| s.id == id)
        .map(|s| s.kind.clone())
        .ok_or_else(|| invalid(GONE))?;
    if items
        .iter()
        .any(|s| s.kind == kind && s.id != id && same_name(&s.name, &name))
    {
        return Err(taken(&kind, &name));
    }
    let s = items
        .iter_mut()
        .find(|s| s.id == id)
        .ok_or_else(|| invalid(GONE))?;
    s.name = name;
    s.updated = now;
    Ok(s.clone())
}

pub fn remove(items: &mut Vec<Snippet>, id: &str) -> R<()> {
    let id = check_id(id)?;
    let before = items.len();
    items.retain(|s| s.id != id);
    if items.len() == before {
        return Err(invalid(GONE));
    }
    Ok(())
}

fn lock() -> R<std::sync::MutexGuard<'static, Option<Vec<Snippet>>>> {
    CACHE
        .lock()
        .map_err(|e| invalid(format!("Internal error: {e}")))
}

/// Runs `change` on a copy of the saved items and writes the file. The kept list
/// changes only once the file is written, so a failed write changes nothing.
fn change<T>(dir: &Path, change: impl FnOnce(&mut Vec<Snippet>) -> R<T>) -> R<T> {
    let mut cache = lock()?;
    let mut items = match cache.as_ref() {
        Some(items) => items.clone(),
        None => load(dir)?,
    };
    let out = change(&mut items)?;
    store(dir, &items).map_err(|e| invalid(format!("Couldn’t save: {e}")))?;
    *cache = Some(items);
    Ok(out)
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn snippets_list(state: State<'_, AppState>) -> R<Vec<Snippet>> {
    let mut cache = lock()?;
    if cache.is_none() {
        *cache = Some(load(&state.dir)?);
    }
    Ok(cache.clone().unwrap_or_default())
}

/// Saves a new item (no `id`), or replaces the one with `id`.
#[tauri::command]
pub fn snippets_save(
    state: State<'_, AppState>,
    id: Option<String>,
    kind: String,
    name: String,
    text: String,
    tooling: bool,
) -> R<Snippet> {
    let draft = Draft {
        id: id.as_deref(),
        kind: &kind,
        name: &name,
        text: &text,
        tooling,
    };
    change(&state.dir, |items| upsert(items, &draft, now_ms(), new_id))
}

#[tauri::command]
pub fn snippets_rename(state: State<'_, AppState>, id: String, name: String) -> R<Snippet> {
    change(&state.dir, |items| rename(items, &id, &name, now_ms()))
}

#[tauri::command]
pub fn snippets_delete(state: State<'_, AppState>, id: String) -> R<()> {
    change(&state.dir, |items| remove(items, &id))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ids() -> impl FnMut() -> R<String> {
        let mut n = 0u64;
        move || {
            n += 1;
            Ok(format!("s{n:016x}"))
        }
    }

    fn draft<'a>(
        id: Option<&'a str>,
        kind: &'a str,
        name: &'a str,
        text: &'a str,
        tooling: bool,
    ) -> Draft<'a> {
        Draft {
            id,
            kind,
            name,
            text,
            tooling,
        }
    }

    fn add(
        items: &mut Vec<Snippet>,
        next: &mut impl FnMut() -> R<String>,
        kind: &str,
        name: &str,
        text: &str,
    ) -> R<Snippet> {
        upsert(items, &draft(None, kind, name, text, false), 1, next)
    }

    #[test]
    fn checks_values() {
        assert!(check_kind("soql").is_ok());
        assert!(check_kind("graphql").is_ok());
        assert!(check_kind("apex").is_ok());
        assert!(check_kind("SOQL").is_err());
        assert!(check_kind("shell").is_err());

        assert_eq!(check_name("  Open cases  ").unwrap(), "Open cases");
        assert!(check_name("   ").is_err());
        assert!(check_name("two\nlines").is_err());
        assert!(check_name(&"é".repeat(80)).is_ok());
        assert!(check_name(&"é".repeat(81)).is_err());

        assert!(check_text("SELECT Id FROM Account").is_ok());
        assert!(check_text(" \n ").is_err());
        assert!(check_text(&"x".repeat(MAX_TEXT)).is_ok());
        assert!(check_text(&"x".repeat(MAX_TEXT + 1)).is_err());

        assert!(check_id("s0123456789abcdef").is_ok());
        assert!(check_id("s0123456789ABCDEF").is_err());
        assert!(check_id("x0123456789abcdef").is_err());
        assert!(check_id("s0123").is_err());
        assert!(check_id("s../../etc/passwd").is_err());
    }

    #[test]
    fn makes_ids() {
        let a = new_id().unwrap();
        let b = new_id().unwrap();
        assert!(check_id(&a).is_ok());
        assert_ne!(a, b);
    }

    #[test]
    fn saves_updates_renames_and_deletes() {
        let mut items = Vec::new();
        let mut next = ids();
        let a = upsert(
            &mut items,
            &draft(None, "soql", "Open cases", "SELECT Id FROM Case", true),
            10,
            &mut next,
        )
        .unwrap();
        assert_eq!(a.id, "s0000000000000001");
        assert!(a.tooling);
        assert_eq!((a.created, a.updated), (10, 10));
        // Tooling is for SOQL only.
        let gq = "query { uiapi { query { Account { edges { node { Id } } } } } }";
        let g = upsert(
            &mut items,
            &draft(None, "graphql", "Accounts", gq, true),
            11,
            &mut next,
        )
        .unwrap();
        assert!(!g.tooling);

        // The same name is fine for another kind, but not twice for one kind.
        assert!(add(
            &mut items,
            &mut next,
            "apex",
            "Open cases",
            "System.debug(1);"
        )
        .is_ok());
        let e = add(
            &mut items,
            &mut next,
            "soql",
            "open CASES",
            "SELECT Id FROM Case",
        )
        .unwrap_err();
        assert!(e.to_string().contains("already have a saved query"));

        // Updating by id keeps when it was created, and changes the text.
        let text = "SELECT Id, Subject FROM Case";
        let u = upsert(
            &mut items,
            &draft(Some(&a.id), "soql", "Open cases", text, false),
            20,
            &mut next,
        )
        .unwrap();
        assert_eq!(u.id, a.id);
        assert_eq!(u.text, text);
        assert!(!u.tooling);
        assert_eq!((u.created, u.updated), (10, 20));
        assert_eq!(items.len(), 3);
        // Not an id of another kind, or one that isn't there.
        let apex = draft(Some(&a.id), "apex", "X", "System.debug(2);", false);
        assert!(upsert(&mut items, &apex, 21, &mut next).is_err());
        let missing = draft(
            Some("s00000000000000ff"),
            "soql",
            "X",
            "SELECT Id FROM User",
            false,
        );
        assert!(upsert(&mut items, &missing, 21, &mut next).is_err());

        let r = rename(&mut items, &g.id, "  All accounts ", 30).unwrap();
        assert_eq!(r.name, "All accounts");
        assert!(rename(&mut items, &a.id, "", 30).is_err());
        add(
            &mut items,
            &mut next,
            "soql",
            "Users",
            "SELECT Id FROM User",
        )
        .unwrap();
        assert!(rename(&mut items, &a.id, "users", 30).is_err());
        // Renaming to its own name in other letter case is fine.
        assert!(rename(&mut items, &a.id, "OPEN cases", 31).is_ok());

        remove(&mut items, &g.id).unwrap();
        assert!(remove(&mut items, &g.id).is_err());
        assert!(items.iter().all(|s| s.id != g.id));
    }

    #[test]
    fn keeps_at_most_500() {
        let mut items = Vec::new();
        let mut next = ids();
        for i in 0..MAX_ITEMS {
            let name = format!("Script {i}");
            add(&mut items, &mut next, "apex", &name, "System.debug(1);").unwrap();
        }
        let e = add(
            &mut items,
            &mut next,
            "apex",
            "One more",
            "System.debug(1);",
        )
        .unwrap_err();
        assert!(e.to_string().contains("up to 500"));
        // Updating one is still fine.
        let id = items[0].id.clone();
        let d = draft(Some(&id), "apex", "Script 0", "System.debug(2);", false);
        assert!(upsert(&mut items, &d, 2, &mut next).is_ok());
    }

    #[test]
    fn round_trips_and_sanitizes() {
        let dir = std::env::temp_dir().join(format!("sfdesk-snippets-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        assert!(load(&dir).unwrap().is_empty());

        let mut items = Vec::new();
        let mut next = ids();
        add(
            &mut items,
            &mut next,
            "soql",
            "Accounts",
            "SELECT Id FROM Account",
        )
        .unwrap();
        store(&dir, &items).unwrap();
        assert_eq!(load(&dir).unwrap(), items);

        // Hand-edited: a bad kind, a bad id, a repeated id and an empty text are dropped.
        let raw = r#"{"version":1,"items":[
            {"id":"s0000000000000001","kind":"soql","name":"A","text":"SELECT Id FROM A"},
            {"id":"s0000000000000001","kind":"soql","name":"B","text":"SELECT Id FROM B"},
            {"id":"s0000000000000002","kind":"bash","name":"C","text":"rm -rf /"},
            {"id":"../x","kind":"apex","name":"D","text":"System.debug(1);"},
            {"id":"s0000000000000003","kind":"apex","name":"E","text":"  "},
            {"id":"s0000000000000004","kind":"apex","name":"F","text":"System.debug(1);","tooling":true}
        ]}"#;
        std::fs::write(dir.join(FILE), raw).unwrap();
        let back = load(&dir).unwrap();
        let names: Vec<&str> = back.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, ["A", "F"]);
        assert!(!back[1].tooling);

        // A damaged file is kept aside, and reads as empty.
        std::fs::write(dir.join(FILE), "{not json").unwrap();
        assert!(load(&dir).unwrap().is_empty());
        let kept = std::fs::read_to_string(dir.join("snippets.damaged.json")).unwrap();
        assert_eq!(kept, "{not json");
        let _ = std::fs::remove_dir_all(dir);
    }
}
