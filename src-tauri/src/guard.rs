//! Which orgs need a confirmation before anonymous Apex runs there.
//!
//! The answer comes from the org itself (its Organization record), never from
//! the category the person picked for display, so labelling a production org
//! "Developer" can't skip the confirmation. When the org can't be asked, it is
//! treated as production.

use serde_json::Value;

/// Asks the org what it is. A fixed text, so it is safe on the command line.
pub const QUERY: &str =
    "SELECT Id, Name, IsSandbox, OrganizationType, TrialExpirationDate FROM Organization";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OrgClass {
    /// The org's ID, or None when the org couldn't be asked.
    pub org_id: Option<String>,
    /// The company name the org has in Salesforce.
    pub name: Option<String>,
    /// Salesforce's edition name, such as "Enterprise Edition".
    pub edition: Option<String>,
    pub production: bool,
    /// Whether Salesforce says it's a sandbox.
    pub sandbox: bool,
}

impl OrgClass {
    pub fn unverified() -> Self {
        OrgClass {
            org_id: None,
            name: None,
            edition: None,
            production: true,
            sandbox: false,
        }
    }

    /// What a confirmation has to name: the org's ID, or the connection when the
    /// org couldn't be asked.
    pub fn key(&self, target: &str) -> String {
        match &self.org_id {
            Some(id) => id.clone(),
            None => format!("unverified:{target}"),
        }
    }

    /// True when Apex may run: the org is not production, or the person
    /// confirmed this exact org.
    pub fn allows(&self, target: &str, confirmed: Option<&str>) -> bool {
        !self.production || confirmed == Some(self.key(target).as_str())
    }
}

/// Reads the result of `QUERY`. Sandboxes, Developer Edition orgs and trial orgs
/// (scratch orgs are trials) are not production. Anything else, including a
/// result that can't be read, is.
pub fn classify(result: &Value) -> OrgClass {
    let Some(rec) = result
        .get("records")
        .and_then(Value::as_array)
        .and_then(|r| r.first())
    else {
        return OrgClass::unverified();
    };
    let Some(id) = rec
        .get("Id")
        .and_then(Value::as_str)
        .filter(|id| is_org_id(id))
    else {
        return OrgClass::unverified();
    };
    let text = |k: &str| rec.get(k).and_then(Value::as_str).map(str::to_owned);
    let edition = text("OrganizationType");
    let trial = rec
        .get("TrialExpirationDate")
        .is_some_and(|v| v.as_str().is_some_and(|s| !s.is_empty()));
    let production = match (rec.get("IsSandbox").and_then(Value::as_bool), &edition) {
        (Some(true), _) => false,
        (Some(false), Some(e)) => e != "Developer Edition" && !trial,
        // Missing fields: don't guess.
        _ => true,
    };
    OrgClass {
        org_id: Some(id.to_owned()),
        name: text("Name"),
        edition,
        production,
        sandbox: rec.get("IsSandbox").and_then(Value::as_bool) == Some(true),
    }
}

fn is_org_id(id: &str) -> bool {
    id.starts_with("00D")
        && matches!(id.len(), 15 | 18)
        && id.chars().all(|c| c.is_ascii_alphanumeric())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn org(sandbox: bool, edition: &str, trial: Option<&str>) -> Value {
        json!({"records": [{
            "attributes": {"type": "Organization"},
            "Id": "00D5j00000A1cmEEAR",
            "Name": "Acme Inc",
            "IsSandbox": sandbox,
            "OrganizationType": edition,
            "TrialExpirationDate": trial
        }], "totalSize": 1, "done": true})
    }

    #[test]
    fn production_comes_from_the_org() {
        let prod = classify(&org(false, "Enterprise Edition", None));
        assert!(prod.production);
        assert_eq!(prod.org_id.as_deref(), Some("00D5j00000A1cmEEAR"));
        assert_eq!(prod.name.as_deref(), Some("Acme Inc"));
        assert!(!classify(&org(true, "Enterprise Edition", None)).production);
        assert!(!classify(&org(false, "Developer Edition", None)).production);
        assert!(
            !classify(&org(
                false,
                "Enterprise Edition",
                Some("2026-12-30T00:00:00.000+0000")
            ))
            .production
        );
    }

    #[test]
    fn unknown_orgs_count_as_production() {
        assert!(classify(&json!({"records": []})).production);
        assert!(classify(&json!(null)).production);
        assert!(classify(&json!({"records": [{"Id": "not an org"}]})).production);
        let missing = classify(&json!({"records": [{"Id": "00D5j00000A1cmEEAR"}]}));
        assert!(missing.production);
        assert_eq!(missing.org_id.as_deref(), Some("00D5j00000A1cmEEAR"));
    }

    #[test]
    fn a_display_category_cannot_skip_the_confirmation() {
        // The person relabelled this production org "Developer" in sfDesk. The
        // check never sees that label: it reads the org's own record.
        let class = classify(&org(false, "Unlimited Edition", None));
        let target = "admin@acme.example";
        assert!(!class.allows(target, None));
        assert!(!class.allows(target, Some("00D000000000001AAA")));
        assert!(!class.allows(target, Some("unverified:admin@acme.example")));
        assert!(class.allows(target, Some("00D5j00000A1cmEEAR")));
    }

    #[test]
    fn the_page_learns_which_org_to_confirm() {
        let org = classify(&org(false, "Enterprise Edition", None));
        let confirm = org.key("admin@acme.example");
        let e = serde_json::to_value(crate::sf::SfError::Production { org, confirm }).unwrap();
        assert_eq!(e["kind"], "production");
        assert_eq!(
            e["production"],
            json!({"confirm": "00D5j00000A1cmEEAR", "orgId": "00D5j00000A1cmEEAR", "orgName": "Acme Inc", "edition": "Enterprise Edition"})
        );
    }

    #[test]
    fn an_org_that_cant_be_asked_needs_its_own_confirmation() {
        let class = OrgClass::unverified();
        assert!(!class.allows("a@x.com", None));
        assert!(!class.allows("a@x.com", Some("unverified:b@x.com")));
        assert!(class.allows("a@x.com", Some("unverified:a@x.com")));
    }
}
