//! sfDesk's own preferences. This file never holds tokens, passwords or auth URLs.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// "system", "light", "dark" or "colorful".
    pub theme: String,
    /// "ocean", "grape", "sunset", "forest", "rose" or "graphite".
    pub accent: String,
    /// Show the sf command behind each button.
    pub show_commands: bool,
    /// Check for app and CLI updates once a day.
    pub auto_update_check: bool,
    /// The app-wide active connection, stored by username because aliases can change.
    /// This is separate from the sf CLI's own default org.
    pub active_username: Option<String>,
    /// Category overrides by username: "prod" or "dev".
    pub categories: BTreeMap<String, String>,
    /// A path to sf picked by hand, used when sf isn't on the PATH.
    pub sf_path: Option<String>,
    /// When sfDesk last used each org (milliseconds since 1970), by username.
    pub last_used: BTreeMap<String, i64>,
    /// Connections made active or opened in the browser, newest first, by username.
    pub recent_connections: Vec<String>,
    /// How Connections groups the list: "type", "org" (each production org with its
    /// sandboxes and scratch orgs) or "none". Files from before it hold `groupByType`.
    pub group_by: Option<String>,
    /// The old on/off switch for grouping by type, read once into `group_by`.
    #[serde(skip_serializing)]
    pub group_by_type: bool,
    /// Org families picked by hand, by username: the username of the production or
    /// Developer Edition org it belongs with, or "" to keep it on its own.
    pub org_families: BTreeMap<String, String>,
    /// The icon shown in the Dock or taskbar: "orgs" or "sf".
    pub app_icon: String,
    /// Show the sidebar as a slim column of icons.
    pub sidebar_collapsed: bool,
    /// How many days before a scratch org expires to remind about it: 0 (off), 1, 3 or 7.
    pub expiry_reminder_days: u8,
    /// Expiry reminders the person dismissed, by username: the org's expiry date and
    /// the reminder ("soon", or "last" for its last day), like "2026-12-03/soon".
    pub expiry_dismissed: BTreeMap<String, String>,
    /// Show the Packages page. Off for people who don't build packages.
    pub show_packages: bool,
    /// Show scratch org pools on Connections.
    pub show_pools: bool,
    /// The pages Command-1 to 9 and 0 (Ctrl on Windows) open, in that order, "" for none.
    /// Empty: the pages in the sidebar's order.
    pub page_shortcuts: Vec<String>,
    /// Each connection's project folder, by username: the pages that work on a
    /// project (Deploy & Retrieve, Code Analyzer, Packages) open it when that
    /// connection is the active one.
    pub projects: BTreeMap<String, String>,
    /// The code editors' colors, one of CODE_THEMES.
    pub code_theme: String,
    /// How the Terminal page looks, apart from the rest of the app.
    pub terminal: TerminalLook,
}

/// How the terminal looks (src/lib/terminal-styles.ts).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct TerminalLook {
    /// Its colors, one of TERMINAL_STYLES. "app" uses the code editors' colors.
    pub style: String,
    /// "app" (light or dark as the app is), "light" or "dark".
    pub shade: String,
    /// A font by name, empty for the usual one.
    pub font: String,
    pub size: u8,
    /// "block", "bar" or "underline".
    pub cursor: String,
    pub blink: bool,
}

impl Default for TerminalLook {
    fn default() -> Self {
        TerminalLook {
            style: "app".into(),
            shade: "app".into(),
            font: String::new(),
            size: 13,
            cursor: "block".into(),
            blink: true,
        }
    }
}

impl TerminalLook {
    fn sanitized(mut self) -> TerminalLook {
        let usual = TerminalLook::default();
        if !TERMINAL_STYLES.contains(&self.style.as_str()) {
            self.style = usual.style;
        }
        if !["app", "light", "dark"].contains(&self.shade.as_str()) {
            self.shade = usual.shade;
        }
        if !["block", "bar", "underline"].contains(&self.cursor.as_str()) {
            self.cursor = usual.cursor;
        }
        // The name goes into the page's styles, so it holds words and nothing else.
        let word = |c: char| c.is_alphanumeric() || " ._-".contains(c);
        if self.font.chars().count() > 60 || !self.font.chars().all(word) {
            self.font.clear();
        }
        self.size = self.size.clamp(9, 24);
        self
    }
}

/// The terminal's styles.
pub const TERMINAL_STYLES: [&str; 14] = [
    "app",
    "classic",
    "github",
    "vscode",
    "one",
    "solarized",
    "gruvbox",
    "catppuccin",
    "dracula",
    "monokai",
    "nord",
    "tokyo-night",
    "green",
    "amber",
];

/// The code editors' color themes (src/lib/code-themes.ts).
pub const CODE_THEMES: [&str; 10] = [
    "sfdesk",
    "vscode",
    "github",
    "one",
    "xcode",
    "solarized",
    "dracula",
    "monokai",
    "nord",
    "tokyo-night",
];

impl Default for Settings {
    fn default() -> Self {
        Settings {
            theme: "system".into(),
            accent: "ocean".into(),
            show_commands: false,
            auto_update_check: true,
            active_username: None,
            categories: BTreeMap::new(),
            sf_path: None,
            last_used: BTreeMap::new(),
            recent_connections: Vec::new(),
            group_by: None,
            group_by_type: true,
            org_families: BTreeMap::new(),
            app_icon: crate::icon::DEFAULT.into(),
            sidebar_collapsed: false,
            expiry_reminder_days: 3,
            expiry_dismissed: BTreeMap::new(),
            show_packages: true,
            show_pools: true,
            page_shortcuts: Vec::new(),
            projects: BTreeMap::new(),
            code_theme: "sfdesk".into(),
            terminal: TerminalLook::default(),
        }
    }
}

/// A connection's project folder: a full path, not a relative one or a URL.
/// Whether it still holds a project is checked when a page opens it.
fn project_ok(username: &str, path: &str) -> bool {
    let p = Path::new(path);
    !username.is_empty()
        && username.len() <= 255
        && !path.is_empty()
        && path.len() <= 1000
        && !path.chars().any(char::is_control)
        && p.is_absolute()
}

/// The ways Connections can group the list.
pub const GROUP_BY: [&str; 3] = ["type", "org", "none"];

/// The reminder choices: off, or 1, 3 or 7 days before a scratch org expires.
pub const REMINDER_DAYS: &[u8] = &[0, 1, 3, 7];

/// A dismissed reminder: "YYYY-MM-DD/soon" or "YYYY-MM-DD/last".
fn dismissal_ok(user: &str, v: &str) -> bool {
    let Some((date, stage)) = v.split_once('/') else {
        return false;
    };
    let b = date.as_bytes();
    let date_ok = b.len() == 10
        && b.iter().enumerate().all(|(i, c)| {
            if i == 4 || i == 7 {
                *c == b'-'
            } else {
                c.is_ascii_digit()
            }
        });
    date_ok && (stage == "soon" || stage == "last") && crate::sf::check_target(user).is_ok()
}

impl Settings {
    pub fn file(dir: &Path) -> PathBuf {
        dir.join("settings.json")
    }

    /// Reads settings; a missing or damaged file falls back to defaults.
    pub fn load(dir: &Path) -> Settings {
        std::fs::read_to_string(Self::file(dir))
            .ok()
            .and_then(|s| serde_json::from_str::<Settings>(&s).ok())
            .unwrap_or_default()
            .sanitized()
    }

    /// Writes atomically: a temp file, then a rename.
    pub fn save(&self, dir: &Path) -> std::io::Result<()> {
        std::fs::create_dir_all(dir)?;
        let tmp = dir.join("settings.json.tmp");
        std::fs::write(&tmp, serde_json::to_vec_pretty(self)?)?;
        std::fs::rename(tmp, Self::file(dir))
    }

    /// Keeps only known values, so a hand-edited file can't break the app.
    pub fn sanitized(mut self) -> Settings {
        if !["system", "light", "dark", "colorful"].contains(&self.theme.as_str()) {
            self.theme = "system".into();
        }
        if !["ocean", "grape", "sunset", "forest", "rose", "graphite"]
            .contains(&self.accent.as_str())
        {
            self.accent = "ocean".into();
        }
        if !crate::icon::CHOICES.contains(&self.app_icon.as_str()) {
            self.app_icon = crate::icon::DEFAULT.into();
        }
        if !CODE_THEMES.contains(&self.code_theme.as_str()) {
            self.code_theme = "sfdesk".into();
        }
        self.terminal = self.terminal.sanitized();
        self.categories.retain(|_, v| v == "prod" || v == "dev");
        if !self
            .group_by
            .as_deref()
            .is_some_and(|g| GROUP_BY.contains(&g))
        {
            let legacy = if self.group_by_type { "type" } else { "none" };
            self.group_by = Some(legacy.into());
        }
        self.org_families.retain(|u, p| {
            u != p
                && crate::sf::check_target(u).is_ok()
                && (p.is_empty() || crate::sf::check_target(p).is_ok())
        });
        if self.org_families.len() > 500 {
            self.org_families = self.org_families.into_iter().take(500).collect();
        }
        self.recent_connections
            .retain(|u| crate::sf::check_target(u).is_ok());
        self.recent_connections.truncate(50);
        if !REMINDER_DAYS.contains(&self.expiry_reminder_days) {
            self.expiry_reminder_days = 3;
        }
        self.expiry_dismissed.retain(|u, v| dismissal_ok(u, v));
        if self.expiry_dismissed.len() > 500 {
            self.expiry_dismissed = self.expiry_dismissed.into_iter().take(500).collect();
        }
        // A bad entry goes blank rather than away: the others keep their places. The window
        // knows which pages there are.
        self.page_shortcuts.truncate(10);
        for page in &mut self.page_shortcuts {
            if page.len() > 20 || !page.bytes().all(|b| b.is_ascii_lowercase()) {
                page.clear();
            }
        }
        self.projects.retain(|u, p| project_ok(u, p));
        if self.projects.len() > 500 {
            self.projects = self.projects.into_iter().take(500).collect();
        }
        self
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip_and_sanitize() {
        let dir = std::env::temp_dir().join(format!("sfdesk-test-{}", std::process::id()));
        let mut s = Settings {
            theme: "neon".into(),
            app_icon: "../../evil".into(),
            code_theme: "__proto__".into(),
            ..Settings::default()
        };
        s.categories.insert("a@b.c".into(), "dev".into());
        s.categories.insert("x@y.z".into(), "weird".into());
        let home = if cfg!(windows) {
            "C:\\Users\\me\\lh"
        } else {
            "/Users/me/lh"
        };
        s.projects.insert("a@b.c".into(), home.into());
        s.projects.insert("x@y.z".into(), "relative/lh".into());
        s.projects.insert("".into(), home.into());
        s.save(&dir).unwrap();
        let back = Settings::load(&dir);
        assert_eq!(back.theme, "system");
        assert_eq!(back.app_icon, "orgs");
        assert_eq!(back.code_theme, "sfdesk");
        assert_eq!(back.categories.len(), 1);
        assert_eq!(back.projects.len(), 1);
        assert_eq!(back.projects["a@b.c"], home);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn missing_fields_use_defaults() {
        let s: Settings = serde_json::from_str("{\"accent\":\"rose\"}").unwrap();
        assert_eq!(s.accent, "rose");
        assert!(s.auto_update_check);
        assert_eq!(s.clone().sanitized().group_by.as_deref(), Some("type"));
        assert_eq!(s.app_icon, "orgs");
        assert_eq!(s.code_theme, "sfdesk");
        let d: Settings = serde_json::from_str("{\"codeTheme\":\"dracula\"}").unwrap();
        assert_eq!(d.sanitized().code_theme, "dracula");
        assert!(!s.sidebar_collapsed);
        assert_eq!(s.expiry_reminder_days, 3);
        assert!(s.expiry_dismissed.is_empty());
    }

    #[test]
    fn keeps_only_a_known_terminal_look() {
        let s: Settings = serde_json::from_str("{\"accent\":\"rose\"}").unwrap();
        assert_eq!(s.terminal, TerminalLook::default());
        let picked = "{\"terminal\":{\"style\":\"nord\",\"shade\":\"dark\",\"font\":\"MesloLGS NF\",\"size\":15,\"cursor\":\"bar\",\"blink\":false}}";
        let s: Settings = serde_json::from_str(picked).unwrap();
        assert_eq!(s.terminal.clone().sanitized(), s.terminal);
        assert_eq!(s.terminal.font, "MesloLGS NF");
        let odd = "{\"terminal\":{\"style\":\"neon\",\"shade\":\"dim\",\"font\":\"x'; color: red\",\"size\":200,\"cursor\":\"cat\"}}";
        let s: Settings = serde_json::from_str(odd).unwrap();
        let usual = TerminalLook {
            size: 24,
            ..TerminalLook::default()
        };
        assert_eq!(s.sanitized().terminal, usual);
    }

    #[test]
    fn group_by_reads_the_old_switch() {
        let off: Settings = serde_json::from_str("{\"groupByType\":false}").unwrap();
        assert_eq!(off.sanitized().group_by.as_deref(), Some("none"));
        let on: Settings = serde_json::from_str("{\"groupByType\":true}").unwrap();
        assert_eq!(on.sanitized().group_by.as_deref(), Some("type"));
        let org: Settings =
            serde_json::from_str("{\"groupByType\":false,\"groupBy\":\"org\"}").unwrap();
        let org = org.sanitized();
        assert_eq!(org.group_by.as_deref(), Some("org"));
        let bad: Settings = serde_json::from_str("{\"groupBy\":\"color\"}").unwrap();
        assert_eq!(bad.sanitized().group_by.as_deref(), Some("type"));
        // The old switch is read, never written back.
        let saved = serde_json::to_string(&org).unwrap();
        assert!(saved.contains("\"groupBy\":\"org\""));
        assert!(!saved.contains("groupByType"));
    }

    #[test]
    fn keeps_only_valid_org_families() {
        let mut s = Settings::default();
        for (u, p) in [
            ("admin@acme.com.uat", "admin@acme.com"),
            ("solo@acme.com.qa", ""),
            ("self@acme.com", "self@acme.com"),
            ("--bad", "admin@acme.com"),
            ("ok@acme.com.dev", "--target-org"),
        ] {
            s.org_families.insert(u.into(), p.into());
        }
        let s = s.sanitized();
        assert_eq!(
            s.org_families.keys().collect::<Vec<_>>(),
            vec!["admin@acme.com.uat", "solo@acme.com.qa"]
        );
    }

    #[test]
    fn keeps_recent_connections_in_order() {
        let mut s: Settings =
            serde_json::from_str("{\"recentConnections\":[\"b@x.y\",\"--bad\",\"a@x.y\"]}")
                .unwrap();
        s = s.sanitized();
        assert_eq!(s.recent_connections, vec!["b@x.y", "a@x.y"]);
        let old: Settings = serde_json::from_str("{}").unwrap();
        assert!(old.sanitized().recent_connections.is_empty());
        s.recent_connections = (0..80).map(|i| format!("u{i}@x.y")).collect();
        assert_eq!(s.sanitized().recent_connections.len(), 50);
    }

    #[test]
    fn page_shortcuts_keep_their_places() {
        let s: Settings =
            serde_json::from_str("{\"pageShortcuts\":[\"query\",\"\",\"../evil\",\"users\"]}")
                .unwrap();
        assert_eq!(s.sanitized().page_shortcuts, vec!["query", "", "", "users"]);
        let long = Settings {
            page_shortcuts: vec!["jobs".into(); 40],
            ..Settings::default()
        };
        assert_eq!(long.sanitized().page_shortcuts.len(), 10);
        let old: Settings = serde_json::from_str("{}").unwrap();
        assert!(old.sanitized().page_shortcuts.is_empty());
    }

    #[test]
    fn keeps_only_known_reminder_values() {
        let mut s = Settings {
            expiry_reminder_days: 5,
            ..Settings::default()
        };
        for (u, v) in [
            ("a@b.c", "2026-12-03/soon"),
            ("d@e.f", "2026-12-03/last"),
            ("g@h.i", "2026-12-03/later"),
            ("j@k.l", "12-03-2026/soon"),
            ("--bad", "2026-12-03/soon"),
        ] {
            s.expiry_dismissed.insert(u.into(), v.into());
        }
        let s = s.sanitized();
        assert_eq!(s.expiry_reminder_days, 3);
        assert_eq!(
            s.expiry_dismissed.keys().collect::<Vec<_>>(),
            vec!["a@b.c", "d@e.f"]
        );
        let off = Settings {
            expiry_reminder_days: 0,
            ..Settings::default()
        };
        assert_eq!(off.sanitized().expiry_reminder_days, 0);
    }
}
