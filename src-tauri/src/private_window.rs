//! Opening Salesforce in a private window.
//!
//! `sf org open --private` finds the default browser and starts it in its private
//! mode. For Microsoft Edge it passes `--inPrivate`, but on macOS Edge only knows
//! `--inprivate`: it ignores the other spelling and opens the page in a normal
//! window, in whichever profile was used last. (Windows doesn't mind the case.)
//! So when Edge is the default browser on a Mac, sfDesk asks sf for the link and
//! starts Edge itself. Every other browser is left to sf.

use crate::commands::{QUICK, R};
use crate::sf::{Ran, Sf};

/// Runs an `sf org open` command, given without `--private` and `--json`, so that
/// the page opens in a private window.
pub async fn open(s: &Sf, mut args: Vec<String>) -> R<Ran> {
    #[cfg(target_os = "macos")]
    if let Some(edge) = edge::if_default() {
        return edge::open(s, args, &edge).await;
    }
    args.extend(["--private".to_string(), "--json".to_string()]);
    s.run(&args, QUICK).await
}

/// Edge and its Beta, Dev and Canary versions, by bundle identifier.
#[cfg(any(target_os = "macos", test))]
fn is_edge(bundle_id: &str) -> bool {
    let id = bundle_id.to_ascii_lowercase();
    id == "com.microsoft.edgemac" || id.starts_with("com.microsoft.edgemac.")
}

/// What `/usr/bin/open` needs to show `link` in an InPrivate window. `-n` because
/// a running Edge never sees the arguments otherwise: the new copy hands them to
/// the running one and quits. The link comes after `--args`, or Edge would get it
/// apart from the switch and open it in a normal window.
#[cfg(any(target_os = "macos", test))]
fn open_args(app: &str, link: &str) -> Vec<String> {
    ["-n", "-a", app, "--args", "--inprivate", link]
        .map(String::from)
        .to_vec()
}

#[cfg(target_os = "macos")]
mod edge {
    use super::{is_edge, open_args};
    use crate::commands::{login_link, QUICK, R};
    use crate::sf::{self, Ran, Sf, SfError};
    use objc2::rc::autoreleasepool;
    use objc2_app_kit::NSWorkspace;
    use objc2_foundation::{ns_string, NSBundle, NSURL};
    use std::path::Path;
    use std::time::Duration;

    /// Where Edge is, when it's the browser macOS opens web pages in.
    pub fn if_default() -> Option<String> {
        default_browser().and_then(|(id, app)| is_edge(&id).then_some(app))
    }

    /// The default browser's bundle identifier and path.
    pub(super) fn default_browser() -> Option<(String, String)> {
        autoreleasepool(|_| {
            let page = NSURL::URLWithString(ns_string!("https://login.salesforce.com/"))?;
            let app = NSWorkspace::sharedWorkspace().URLForApplicationToOpenURL(&page)?;
            let id = NSBundle::bundleWithURL(&app)?.bundleIdentifier()?;
            Some((id.to_string(), app.path()?.to_string()))
        })
    }

    /// The link signs in whoever opens it, so it goes from sf to Edge and never to
    /// the window, not even in an error.
    pub async fn open(s: &Sf, mut args: Vec<String>, app: &str) -> R<Ran> {
        args.extend(["--url-only".to_string(), "--json".to_string()]);
        let run = s.run_raw(&args, QUICK).await?;
        if !run.ok {
            return Err(run.error());
        }
        let (link, result) = login_link(run.json)?;
        let opened = sf::exec(
            Path::new("/usr/bin/open"),
            &open_args(app, &link),
            None,
            None,
            Duration::from_secs(30),
        )
        .await?;
        if !opened.status_ok {
            return Err(SfError::Invalid("Microsoft Edge didn't start.".into()));
        }
        Ok(Ran {
            command: sf::display_command("sf", &args),
            ms: run.ms,
            result,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_edge() {
        assert!(is_edge("com.microsoft.edgemac"));
        assert!(is_edge("com.microsoft.edgemac.Beta"));
        assert!(!is_edge("com.google.Chrome"));
        assert!(!is_edge("com.apple.Safari"));
        assert!(!is_edge("com.microsoft.edgemacs"));
    }

    #[test]
    fn asks_edge_for_an_inprivate_window() {
        assert_eq!(
            open_args(
                "/Applications/Microsoft Edge.app",
                "https://acme.my.salesforce.com/secur/frontdoor.jsp?otp=abc"
            ),
            [
                "-n",
                "-a",
                "/Applications/Microsoft Edge.app",
                "--args",
                // Lower case: Edge on a Mac ignores sf's `--inPrivate`.
                "--inprivate",
                "https://acme.my.salesforce.com/secur/frontdoor.jsp?otp=abc"
            ]
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn finds_the_default_browser() {
        let (id, app) = edge::default_browser().unwrap();
        assert!(id.contains('.'), "{id}");
        assert!(app.ends_with(".app"), "{app}");
    }
}
