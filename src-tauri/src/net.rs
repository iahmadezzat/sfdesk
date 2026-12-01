//! The few HTTPS requests sfDesk makes itself: the Salesforce CLI's latest
//! version (npm registry) and the CLI installer (Salesforce's download site).
//!
//! They trust what the computer trusts (the macOS keychain, the Windows
//! certificate store), the same as the sfDesk updater and the browser. A list of
//! certificate authorities built into the app would fail behind antivirus web
//! protection, a company proxy or a VPN that checks HTTPS traffic with its own
//! certificate, with "invalid peer certificate: UnknownIssuer".

use std::time::Duration;
use ureq::tls::{RootCerts, TlsConfig};
use ureq::Agent;

/// An agent that checks certificates with the operating system.
pub fn agent(timeout: Option<Duration>) -> Agent {
    Agent::config_builder()
        .tls_config(
            TlsConfig::builder()
                .root_certs(RootCerts::PlatformVerifier)
                .build(),
        )
        .timeout_global(timeout)
        .build()
        .into()
}

/// A short reason for a failed request, in words people can act on.
pub fn why(e: &ureq::Error) -> String {
    let text = e.to_string();
    if text.contains("certificate") {
        format!("the connection isn't trusted. A VPN, proxy or antivirus may be inspecting HTTPS ({text})")
    } else if matches!(e, ureq::Error::Timeout(_)) {
        "it took too long to answer. Check your internet connection".into()
    } else if matches!(e, ureq::Error::HostNotFound | ureq::Error::ConnectionFailed) {
        format!("it couldn't be reached ({text}). Check your internet connection")
    } else {
        text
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
    fn reasons_read_as_advice() {
        assert!(why(&ureq::Error::HostNotFound).contains("internet connection"));
        assert!(why(&ureq::Error::ConnectionFailed).contains("couldn't be reached"));
    }
}
