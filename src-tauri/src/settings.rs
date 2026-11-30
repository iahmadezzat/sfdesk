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
    /// Group the list by org type.
    pub group_by_type: bool,
    /// The icon shown in the Dock or taskbar: "orgs" or "sf".
    pub app_icon: String,
    /// Show the sidebar as a slim column of icons.
    pub sidebar_collapsed: bool,
}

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
            group_by_type: true,
            app_icon: crate::icon::DEFAULT.into(),
            sidebar_collapsed: false,
        }
    }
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
        self.categories.retain(|_, v| v == "prod" || v == "dev");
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
            ..Settings::default()
        };
        s.categories.insert("a@b.c".into(), "dev".into());
        s.categories.insert("x@y.z".into(), "weird".into());
        s.save(&dir).unwrap();
        let back = Settings::load(&dir);
        assert_eq!(back.theme, "system");
        assert_eq!(back.app_icon, "orgs");
        assert_eq!(back.categories.len(), 1);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn missing_fields_use_defaults() {
        let s: Settings = serde_json::from_str("{\"accent\":\"rose\"}").unwrap();
        assert_eq!(s.accent, "rose");
        assert!(s.auto_update_check);
        assert!(s.group_by_type);
        assert_eq!(s.app_icon, "orgs");
        assert!(!s.sidebar_collapsed);
    }
}
