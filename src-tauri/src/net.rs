//! The few HTTPS requests sfDesk makes itself: the Salesforce CLI's latest
//! version (Salesforce's download site, or the npm registry for npm installs)
//! and the CLI installer (Salesforce's download site).
//!
//! They trust what the computer trusts (the macOS keychain, the Windows
//! certificate store), the same as the sfDesk updater and the browser. A list of
//! certificate authorities built into the app would fail behind antivirus web
//! protection, a company proxy or a VPN that checks HTTPS traffic with its own
//! certificate, with "invalid peer certificate: UnknownIssuer".

use crate::sf::SfError;
use std::time::Duration;
use ureq::tls::{RootCerts, TlsConfig};
use ureq::Agent;

/// Says who is asking, with a link. Salesforce's download site answers 403 to
/// ureq's own "ureq/3.x" and to a bare "sfDesk/1.0.0", and serves the installer
/// to this (checked 2026-12-17, after a Microsoft Store tester got
/// "Download failed: http status: 403.").
pub const USER_AGENT: &str = concat!(
    "sfDesk/",
    env!("CARGO_PKG_VERSION"),
    " (+https://github.com/iahmadezzat/sfdesk)"
);

/// An agent that checks certificates with the operating system.
pub fn agent(timeout: Option<Duration>) -> Agent {
    Agent::config_builder()
        .user_agent(USER_AGENT)
        .tls_config(
            TlsConfig::builder()
                .root_certs(RootCerts::PlatformVerifier)
                .build(),
        )
        .timeout_global(timeout)
        .build()
        .into()
}

/// A site sfDesk asks, as people know it and as an IT team would allow it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Site {
    /// Starts sentences as well as sitting inside them.
    pub name: &'static str,
    pub host: &'static str,
}

pub const SALESFORCE: Site = Site {
    name: "Salesforce's download site",
    host: "developer.salesforce.com",
};

pub const NPM: Site = Site {
    name: "npm",
    host: "registry.npmjs.org",
};

impl Site {
    /// The answer came from something in between. A firewall that blocks a site
    /// often answers in its place, with its own certificate (which the computer
    /// may not trust), a refusal or its own page, so all of those end up here.
    fn blocked(&self) -> String {
        format!(
            "This network may be blocking {}. Try another network, or ask your IT team to allow {}.",
            self.name, self.host
        )
    }

    /// What to tell someone whose request failed. `what` is the sentence that
    /// says what didn't happen. The technical text goes in the error's detail.
    pub fn failed(&self, what: &str, e: &ureq::Error) -> SfError {
        let detail = e.to_string();
        // Forbidden, proxy sign-in required, blocked for legal reasons, and
        // network sign-in required: a proxy's answers more than the site's.
        let refused = matches!(e, ureq::Error::StatusCode(403 | 407 | 451 | 511));
        let advice = if refused || detail.contains("certificate") {
            self.blocked()
        } else {
            match e {
                ureq::Error::Timeout(_) => format!(
                    "{} took too long to answer. Check your internet connection and try again.",
                    self.name
                ),
                ureq::Error::StatusCode(code) => format!(
                    "{} answered with an error ({code}). Try again later.",
                    self.name
                ),
                _ => format!(
                    "{} couldn't be reached. Check your internet connection and try again.",
                    self.name
                ),
            }
        };
        SfError::Network {
            message: format!("{what} {advice}"),
            detail,
        }
    }

    /// The site answered with something else than what sfDesk asked for, such
    /// as a firewall's or a Wi-Fi sign-in page.
    pub fn unreadable(&self, what: &str, detail: String) -> SfError {
        SfError::Network {
            message: format!("{what} {}", self.blocked()),
            detail,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agent_uses_the_system_trust() {
        let a = agent(Some(Duration::from_secs(5)));
        assert!(matches!(
            a.config().tls_config().root_certs(),
            RootCerts::PlatformVerifier
        ));
    }

    #[test]
    fn agent_says_who_is_asking() {
        let a = agent(None);
        match a.config().user_agent() {
            ureq::config::AutoHeaderValue::Provided(ua) => {
                assert!(ua.starts_with("sfDesk/"), "{ua}");
                assert!(ua.contains("(+https://"), "{ua}");
            }
            _ => panic!("no sfDesk user agent"),
        }
    }

    /// The message and the detail of a failed request to npm.
    fn failed(e: ureq::Error) -> (String, String) {
        match NPM.failed("It didn't work.", &e) {
            SfError::Network { message, detail } => (message, detail),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn an_untrusted_certificate_reads_as_a_blocked_site() {
        // What a FortiGate firewall that blocks npm looked like (2026-12-22).
        let (message, detail) = failed(ureq::Error::Io(std::io::Error::other(
            "invalid peer certificate: UnknownIssuer",
        )));
        assert_eq!(
            message,
            "It didn't work. This network may be blocking npm. Try another network, or ask your IT team to allow registry.npmjs.org."
        );
        assert_eq!(detail, "io: invalid peer certificate: UnknownIssuer");
    }

    #[test]
    fn a_refusal_reads_as_a_blocked_site() {
        // A proxy whose certificate the computer trusts refuses with a status.
        for code in [403, 407, 451, 511] {
            let (message, detail) = failed(ureq::Error::StatusCode(code));
            assert!(message.contains("may be blocking npm"), "{message}");
            assert_eq!(detail, format!("http status: {code}"));
        }
    }

    #[test]
    fn failures_read_as_advice() {
        for e in [ureq::Error::HostNotFound, ureq::Error::ConnectionFailed] {
            let (message, _) = failed(e);
            assert!(message.contains("npm couldn't be reached"), "{message}");
            assert!(message.contains("internet connection"), "{message}");
        }
        let (message, _) = failed(ureq::Error::StatusCode(503));
        assert!(
            message.contains("answered with an error (503)"),
            "{message}"
        );
    }

    #[test]
    fn technical_text_stays_out_of_the_message() {
        let (message, detail) = failed(ureq::Error::Io(std::io::Error::other("os error 54")));
        assert!(!message.contains("os error"), "{message}");
        assert!(detail.contains("os error 54"), "{detail}");
    }
}
