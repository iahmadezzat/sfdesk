//! Copies between two orgs from start to finish.
//!
//! `cargo test` runs the ones with pretend orgs: `testdata/fake-sf.mjs` stands in
//! for the Salesforce CLI and refuses what Salesforce refuses. They need Node, as
//! the interface does.
//!
//! The last one is ignored: it copies records inside one real sandbox, as if it
//! were two, and deletes everything it made. Run it by hand:
//!
//! ```text
//! SFDESK_E2E_ORG=<sandbox> cargo test --lib orgcopy_e2e -- --ignored --nocapture
//! ```

#![cfg(unix)]

use crate::backup::{encode, version};
use crate::commands::AppState;
use crate::orgcopy::{
    self, check_start, queries, start, status_of, CheckInput, StartInput, IDS, QUERIES, RETRIEVE,
};
use crate::restore_e2e::{clean_up, Org, Res};
use crate::settings::Settings;
use crate::sf::SfError;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

const PROD: &str = "ann@acme.example";
const UAT: &str = "ann@acme.example.uat";

/// Two pretend orgs and an sfDesk that knows only them.
struct Pretend {
    dir: PathBuf,
    state: AppState,
}

impl Pretend {
    fn new(name: &str) -> Self {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("sfdesk-copy-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("logs")).unwrap();
        let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/testdata/fake-sf.mjs");
        let sf = dir.join("sf");
        std::fs::write(
            &sf,
            format!(
                "#!/bin/sh\nexec node '{}' '{}' \"$@\"\n",
                script.display(),
                dir.display()
            ),
        )
        .unwrap();
        std::fs::set_permissions(&sf, std::fs::Permissions::from_mode(0o755)).unwrap();
        let settings = Settings {
            sf_path: Some(sf.to_string_lossy().into_owned()),
            ..Settings::default()
        };
        let state = AppState::new(dir.join("app"), settings);
        Pretend { dir, state }
    }

    fn orgs(&self) -> Value {
        let text = std::fs::read_to_string(self.dir.join("orgs.json")).unwrap();
        serde_json::from_str(&text).unwrap()
    }

    /// The one record of an org's object with `field` = `value`.
    fn one(&self, org: &str, object: &str, field: &str, value: &str) -> Value {
        let all = self.orgs();
        let found: Vec<&Value> = all[org]["objects"][object]["records"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|r| r[field] == value)
            .collect();
        assert_eq!(found.len(), 1, "{org} {object} {field}={value}: {found:?}");
        found[0].clone()
    }

    fn count(&self, org: &str, object: &str) -> usize {
        self.orgs()[org]["objects"][object]["records"]
            .as_array()
            .unwrap()
            .len()
    }

    /// Changes the pretend orgs, as someone working in them would.
    fn edit(&self, f: impl FnOnce(&mut Value)) {
        let mut all = self.orgs();
        f(&mut all);
        std::fs::write(self.dir.join("orgs.json"), all.to_string()).unwrap();
    }

    async fn check(&self, input: Value) -> Value {
        self.check_most(input, None).await
    }

    async fn check_most(&self, input: Value, most: Option<usize>) -> Value {
        let mut input: CheckInput = serde_json::from_value(input).unwrap();
        input.most = most;
        check_start(&self.state, input, self.dir.join("logs"))
            .await
            .unwrap();
        finished(&self.state).await
    }

    async fn copy(&self, checked: &Value, choices: Value, confirmed: Option<&str>) -> Value {
        let input: StartInput = serde_json::from_value(
            json!({ "id": checked["id"], "choices": choices, "confirmed": confirmed }),
        )
        .unwrap();
        start(&self.state, input).await.unwrap();
        finished(&self.state).await
    }

    /// The file that remembers which record became which.
    fn links(&self) -> PathBuf {
        let orgs = "00D5a0000000001-00D7b0000000001.csv";
        self.dir.join("app").join("copied-records").join(orgs)
    }
}

impl Drop for Pretend {
    fn drop(&mut self) {
        if !std::thread::panicking() {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }
}

async fn finished(state: &AppState) -> Value {
    let from = Instant::now();
    loop {
        let s = serde_json::to_value(status_of(state).unwrap()).unwrap();
        if !matches!(s["state"].as_str(), Some("checking" | "copying")) {
            return s;
        }
        assert!(from.elapsed() < Duration::from_secs(600), "still busy: {s}");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

fn object<'a>(s: &'a Value, name: &str) -> &'a Value {
    s["objects"]
        .as_array()
        .unwrap()
        .iter()
        .find(|o| o["name"] == name)
        .unwrap_or_else(|| panic!("no {name} in {s:#}"))
}

/// Compares some of an object's numbers; the message shows all of them.
fn expect(s: &Value, name: &str, want: Value) {
    let o = object(s, name);
    for (k, v) in want.as_object().unwrap() {
        assert_eq!(&o[k], v, "{name}.{k} in {o:#}");
    }
}

/// Every object with something to do, copied and updated.
fn everything(s: &Value) -> Value {
    s["objects"]
        .as_array()
        .unwrap()
        .iter()
        .map(|o| json!({ "object": o["name"], "copy": true, "update": true }))
        .collect()
}

fn input(from: &str, to: &str) -> Value {
    json!({
        "from": from, "fromName": "from", "to": to, "toName": "to",
        "nodes": [
            { "object": "Account" },
            { "object": "Contact", "field": "AccountId", "parent": 0 },
            { "object": "Opportunity", "field": "AccountId", "parent": 0 },
            { "object": "OpportunityLineItem", "field": "OpportunityId", "parent": 2 },
            { "object": "Case", "field": "AccountId", "parent": 0 },
            { "object": "Order", "field": "AccountId", "parent": 0 },
            { "object": "OrderItem", "field": "OrderId", "parent": 5 },
            { "object": "AccountContactRelation", "field": "AccountId", "parent": 0 },
            { "object": "Invoice__c", "field": "Account__c", "parent": 0 },
            { "object": "Visit__c", "field": "Account__c", "parent": 0 },
        ],
        "condition": "where Name LIKE '%Harbor%' OR Name = 'Old Mill'",
        "parents": true,
        "emailsOff": true,
    })
}

#[tokio::test(flavor = "multi_thread")]
async fn copies_there_again_and_back() {
    let p = Pretend::new("round");

    // ---- Production to the sandbox: what copying would do ----
    let s = p.check(input(PROD, UAT)).await;
    assert_eq!(s["state"], "checked", "{s:#}");
    expect(
        &s,
        "Account",
        json!({ "picked": true, "fresh": 4, "differs": 1, "same": 0, "byId": 1, "blocked": 0 }),
    );
    assert_eq!(object(&s, "Account")["fields"][0]["name"], "Phone");
    // Di has no user in the sandbox: whoever copies owns what was theirs.
    assert_eq!(object(&s, "Account")["blank"][0]["field"], "OwnerId");
    assert_eq!(object(&s, "Account")["blank"][0]["count"], 1);
    expect(&s, "Contact", json!({ "fresh": 2, "made": 1 }));
    expect(
        &s,
        "AccountContactRelation",
        json!({ "fresh": 1, "made": 2 }),
    );
    expect(&s, "Opportunity", json!({ "fresh": 1 }));
    expect(&s, "OpportunityLineItem", json!({ "fresh": 1 }));
    expect(&s, "Case", json!({ "fresh": 2, "blank": [] }));
    expect(&s, "Order", json!({ "fresh": 1 }));
    expect(&s, "OrderItem", json!({ "fresh": 1 }));
    expect(
        &s,
        "Invoice__c",
        json!({ "fresh": 1, "same": 1, "byField": 1, "missingFields": ["Old Code"] }),
    );
    // Brought along: what the picked records point to, and nothing else.
    expect(&s, "Product2", json!({ "picked": false, "fresh": 1 }));
    expect(&s, "Pricebook2", json!({ "picked": false, "fresh": 1 }));
    expect(&s, "PricebookEntry", json!({ "picked": false, "fresh": 2 }));
    expect(&s, "Visit__c", json!({ "state": "failed" }));
    assert_eq!(s["objects"].as_array().unwrap().len(), 13, "{s:#}");
    assert_eq!(s["storage"]["freeMb"], 100);

    // ---- The copy ----
    let s = p.copy(&s, everything(&s), None).await;
    assert_eq!(s["state"], "done", "{s:#}");
    for o in s["objects"].as_array().unwrap() {
        assert_eq!(o["failed"], 0, "{o:#}");
        assert_eq!(o["problems"], json!([]), "{o:#}");
    }
    let id = |object: &str, field: &str, v: &str| p.one(UAT, object, field, v)["Id"].clone();
    let harbor = p.one(UAT, "Account", "Name", "Harbor Coffee");
    assert_eq!(harbor["ParentId"], id("Account", "Name", "Group Holdings"));
    assert_eq!(
        harbor["OwnerId"],
        id("User", "Username", "cy@acme.example.uat")
    );
    assert_eq!(
        harbor["RecordTypeId"],
        id("RecordType", "DeveloperName", "Reseller")
    );
    assert_eq!(p.one(UAT, "Account", "Name", "Old Mill")["Phone"], "100");
    let north = p.one(UAT, "Account", "Name", "Harbor North");
    assert_eq!(north["ParentId"], harbor["Id"]);
    // The loop between accounts and contacts is closed.
    let lena = p.one(UAT, "Contact", "FirstName", "Lena");
    assert_eq!(lena["AccountId"], harbor["Id"]);
    assert_eq!(harbor["Key_Contact__c"], lena["Id"]);
    assert_eq!(lena["ReportsToId"], id("Contact", "FirstName", "Max"));
    assert_eq!(lena["Email"], "lena@harbor.example.invalid");
    // Bo isn't active in the sandbox.
    assert_eq!(lena["OwnerId"], id("User", "Username", UAT));
    // The person account's contact is the one Salesforce made with it.
    let pia = p.one(UAT, "Account", "LastName", "Harbor");
    assert_eq!(pia["PersonEmail"], "pia@home.example.invalid");
    assert_eq!(p.count(UAT, "Contact"), 3);
    let again = p.one(UAT, "Case", "Subject", "Still leaks");
    assert_eq!(again["ContactId"], pia["PersonContactId"]);
    assert_eq!(again["ParentId"], id("Case", "Subject", "Machine leaks"));
    assert_eq!(p.count(UAT, "AccountContactRelation"), 3);
    assert_eq!(
        p.one(UAT, "AccountContactRelation", "Roles", "Decision Maker")["ContactId"],
        lena["Id"]
    );
    // The order is activated, after its product went in.
    assert_eq!(
        p.one(UAT, "Order", "Status", "Activated")["StatusCode"],
        "Activated"
    );
    assert_eq!(p.count(UAT, "OrderItem"), 1);
    let item = &p.orgs()[UAT]["objects"]["OpportunityLineItem"]["records"][0];
    let price = p.one(
        UAT,
        "PricebookEntry",
        "Id",
        item["PricebookEntryId"].as_str().unwrap(),
    );
    assert_eq!(price["Product2Id"], id("Product2", "Name", "Brewer"));
    assert_eq!(price["Pricebook2Id"], id("Pricebook2", "Name", "Wholesale"));
    assert_eq!(
        p.one(UAT, "Invoice__c", "Number__c", "INV-2")["Account__c"],
        harbor["Id"]
    );
    // The log names every record.
    let log = PathBuf::from(s["log"].as_str().unwrap());
    let csv = std::fs::read_to_string(log.join("Account.csv")).unwrap();
    assert_eq!(csv.lines().count(), 1 + 4 + 1, "{csv}");
    assert!(csv.contains(harbor["Id"].as_str().unwrap()));
    assert!(log.join("copy.json").is_file());

    // ---- Again: everything is there, and the same ----
    let s = p.check(input(PROD, UAT)).await;
    assert_eq!(s["state"], "checked", "{s:#}");
    for o in s["objects"].as_array().unwrap() {
        assert_eq!(o["fresh"], 0, "{o:#}");
        assert_eq!(o["differs"], 0, "{o:#}");
    }
    expect(&s, "Account", json!({ "same": 4, "byId": 1, "byCopy": 3 }));

    // ---- Back: a new contact and a changed phone, made in the sandbox ----
    let new = "0037b0000000099AAA";
    p.edit(|all| {
        let objects = &mut all[UAT]["objects"];
        for a in objects["Account"]["records"].as_array_mut().unwrap() {
            if a["Name"] == "Harbor Coffee" {
                a["Phone"] = json!("777");
            }
        }
        let contacts = objects["Contact"]["records"].as_array_mut().unwrap();
        contacts.push(json!({
            "Id": new, "CreatedDate": "2026-12-01T08:00:00.000+0000",
            "LastName": "Novak", "Name": "Novak", "Email": "novak@harbor.example.invalid",
            "AccountId": harbor["Id"], "ReportsToId": lena["Id"],
            "IsPersonAccount": false, "OwnerId": lena["OwnerId"],
        }));
    });
    // Production's addresses have to work, whatever was asked.
    let s = p.check(input(UAT, PROD)).await;
    assert_eq!(s["state"], "checked", "{s:#}");
    assert_eq!(s["emailsOff"], false);
    // Records that belong to someone else there keep their owner, and switched-off
    // addresses are the same ones.
    expect(
        &s,
        "Contact",
        json!({ "fresh": 1, "differs": 0, "same": 3 }),
    );
    expect(&s, "Account", json!({ "fresh": 0, "differs": 1 }));
    expect(&s, "Opportunity", json!({ "fresh": 0 }));

    // Production has to be named first.
    let choices = json!([
        { "object": "Contact", "copy": true },
        { "object": "Account", "update": true },
    ]);
    let ask: StartInput =
        serde_json::from_value(json!({ "id": s["id"], "choices": choices })).unwrap();
    let Err(SfError::Production { confirm, .. }) = start(&p.state, ask).await else {
        panic!("production didn't ask first");
    };
    let s = p.copy(&s, choices, Some(&confirm)).await;
    assert_eq!(s["state"], "done", "{s:#}");
    expect(&s, "Contact", json!({ "inserted": 1, "failed": 0 }));
    let novak = p.one(PROD, "Contact", "LastName", "Novak");
    assert_eq!(novak["Email"], "novak@harbor.example");
    assert_eq!(
        novak["ReportsToId"],
        p.one(PROD, "Contact", "FirstName", "Lena")["Id"]
    );
    assert_eq!(
        p.one(PROD, "Account", "Name", "Harbor Coffee")["Phone"],
        "777"
    );
    let di = p.one(PROD, "User", "Name", "Di");
    assert_eq!(
        p.one(PROD, "Account", "Name", "Harbor North")["OwnerId"],
        di["Id"]
    );
    assert_eq!(p.count(PROD, "Account"), 5);
}

#[tokio::test(flavor = "multi_thread")]
async fn brings_only_what_records_need() {
    let p = Pretend::new("needs");
    let ask = |nodes: Value, condition: &str, limit: Option<u32>| {
        json!({
            "from": PROD, "fromName": "p", "to": UAT, "toName": "u",
            "nodes": nodes, "condition": condition, "limit": limit,
        })
    };

    // A line item can't do without its opportunity and price; those can do without
    // the account.
    let nodes = json!([{ "object": "OpportunityLineItem" }]);
    let s = p.check(ask(nodes, "", None)).await;
    assert_eq!(s["state"], "checked", "{s:#}");
    let names: Vec<&str> = s["objects"]
        .as_array()
        .unwrap()
        .iter()
        .map(|o| o["name"].as_str().unwrap())
        .collect();
    assert_eq!(names.len(), 5, "{names:?}");
    expect(&s, "PricebookEntry", json!({ "fresh": 2 }));
    let blank: Vec<&str> = object(&s, "Opportunity")["blank"]
        .as_array()
        .unwrap()
        .iter()
        .map(|b| b["field"].as_str().unwrap())
        .collect();
    assert_eq!(blank, ["AccountId", "OwnerId"]);
    // Leaving its price out says so.
    let some = json!([
        { "object": "OpportunityLineItem", "copy": true },
        { "object": "Opportunity", "copy": true },
    ]);
    let s = p.copy(&s, some, None).await;
    assert_eq!(s["state"], "done", "{s:#}");
    expect(&s, "Opportunity", json!({ "inserted": 1, "state": "done" }));
    expect(&s, "Pricebook2", json!({ "state": "left" }));
    expect(
        &s,
        "OpportunityLineItem",
        json!({ "failed": 1, "state": "failed" }),
    );
    assert_eq!(
        object(&s, "OpportunityLineItem")["problems"][0]["message"],
        "It needs its PricebookEntry, and that record isn't in the target."
    );

    // The newest ones only, and lookups to the rest stay blank.
    let nodes = json!([{ "object": "Contact" }]);
    let s = p
        .check(ask(nodes, "IsPersonAccount = false", Some(1)))
        .await;
    expect(&s, "Contact", json!({ "records": 1, "fresh": 1 }));
    assert_eq!(s["objects"].as_array().unwrap().len(), 1);

    // A condition Salesforce doesn't take, and an org that's signed out.
    let nodes = json!([{ "object": "Account" }]);
    let s = p.check(ask(nodes.clone(), "Nope = 1", None)).await;
    assert_eq!(s["state"], "failed");
    let error = s["error"].as_str().unwrap();
    assert!(error.contains("No such column 'Nope'"), "{error}");
    let same: CheckInput = serde_json::from_value(json!({
        "from": UAT, "fromName": "u", "to": UAT, "toName": "u", "nodes": nodes,
    }))
    .unwrap();
    let e = check_start(&p.state, same, p.dir.join("logs")).await;
    assert!(e.unwrap_err().to_string().contains("same org"));
}

/// Accounts, with their contacts, cases and invoices.
fn accounts(from: &str, to: &str) -> Value {
    json!({
        "from": from, "fromName": "from", "to": to, "toName": "to",
        "nodes": [
            { "object": "Account" },
            { "object": "Contact", "field": "AccountId", "parent": 0 },
            { "object": "Case", "field": "AccountId", "parent": 0 },
            { "object": "Invoice__c", "field": "Account__c", "parent": 0 },
        ],
        "condition": "Name = 'Harbor Coffee' OR Name = 'Pia Harbor'",
        "parents": true,
    })
}

#[tokio::test(flavor = "multi_thread")]
async fn says_what_records_lost_when_others_failed() {
    let p = Pretend::new("lost");
    let s = p.check(accounts(PROD, UAT)).await;
    assert_eq!(s["state"], "checked", "{s:#}");
    let no = json!([
        { "object": "Account", "field": "Name", "value": "Harbor Coffee", "message": "No coffee here." },
        { "object": "Account", "field": "LastName", "value": "Harbor", "message": "No Pias here." },
    ]);
    p.edit(|all| all[UAT]["rules"] = no);
    let s = p.copy(&s, everything(&s), None).await;
    assert_eq!(s["state"], "done", "{s:#}");
    // Group Holdings went in. The contacts and cases did too, without an account.
    expect(&s, "Account", json!({ "inserted": 1, "failed": 2 }));
    expect(
        &s,
        "Contact",
        json!({ "inserted": 2, "failed": 0, "partly": 2 }),
    );
    let why = |object: &str| {
        s["objects"]
            .as_array()
            .unwrap()
            .iter()
            .find(|o| o["name"] == object)
            .unwrap()["problems"][0]["message"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    assert_eq!(
        why("Contact"),
        "It's in without its Account: the record that points to couldn't be copied."
    );
    // Pia's contact comes with their account, so it isn't there either.
    expect(
        &s,
        "Case",
        json!({ "inserted": 2, "failed": 0, "partly": 2 }),
    );
    assert_eq!(
        why("Case"),
        "It's in without its Account, Contact: the records those point to couldn't be copied."
    );
    // An invoice can't do without its account.
    expect(&s, "Invoice__c", json!({ "inserted": 0, "failed": 1 }));
    let log = PathBuf::from(s["log"].as_str().unwrap());
    let csv = std::fs::read_to_string(log.join("Contact.csv")).unwrap();
    assert_eq!(csv.matches(",created,").count(), 2, "{csv}");
    assert_eq!(csv.matches(",not finished,").count(), 2, "{csv}");

    // With the rule gone, the next copy adds what's missing and closes the gaps.
    p.edit(|all| all[UAT]["rules"] = json!([]));
    let s = p.check(accounts(PROD, UAT)).await;
    expect(&s, "Account", json!({ "fresh": 2, "same": 0 }));
    expect(&s, "Contact", json!({ "fresh": 0, "differs": 2 }));
    let s = p.copy(&s, everything(&s), None).await;
    assert_eq!(s["state"], "done", "{s:#}");
    for o in s["objects"].as_array().unwrap() {
        assert_eq!(o["problems"], json!([]), "{o:#}");
    }
    let s = p.check(accounts(PROD, UAT)).await;
    for o in s["objects"].as_array().unwrap() {
        assert_eq!(
            (&o["fresh"], &o["differs"]),
            (&json!(0), &json!(0)),
            "{o:#}"
        );
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn stopping_waits_for_what_is_on_its_way() {
    let p = Pretend::new("stop");
    let s = p.check(accounts(PROD, UAT)).await;
    let before = p.count(UAT, "Account");
    // The org saves records at once, but takes its time to say so.
    p.edit(|all| all[UAT]["slow"] = json!(1500));
    let ask = json!({ "id": s["id"], "choices": everything(&s) });
    start(&p.state, serde_json::from_value(ask).unwrap())
        .await
        .unwrap();
    while p.count(UAT, "Account") == before {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    orgcopy::stop(&p.state).unwrap();
    let s = finished(&p.state).await;
    assert_eq!(s["state"], "stopped", "{s:#}");
    // It knows of every record that's in, and started nothing else.
    let added = p.count(UAT, "Account") - before;
    expect(&s, "Account", json!({ "inserted": added, "failed": 0 }));
    expect(&s, "Case", json!({ "inserted": 0, "state": "skipped" }));
    let links = std::fs::read_to_string(p.links()).unwrap();
    assert_eq!(links.lines().count(), added, "{links}");
    let log = PathBuf::from(s["log"].as_str().unwrap());
    let csv = std::fs::read_to_string(log.join("Account.csv")).unwrap();
    assert_eq!(csv.lines().count(), 1 + added, "{csv}");
}

#[tokio::test(flavor = "multi_thread")]
async fn external_ids_match_only_when_one_record_has_them() {
    let p = Pretend::new("shared");
    p.check(accounts(PROD, UAT)).await;
    // An external ID that isn't unique: two production deals share EU.
    p.edit(|all| {
        for (org, deals) in [
            (
                PROD,
                vec![("EU", "Deal 1"), ("EU", "Deal 2"), ("US", "Deal 3")],
            ),
            (UAT, vec![("EU", "Other"), ("US", "Deal 3")]),
        ] {
            let object = &mut all[org]["objects"]["Opportunity"];
            object["fields"].as_array_mut().unwrap().push(json!({
                "name": "Region__c", "label": "Region", "type": "string", "externalId": true,
                "unique": false, "createable": true, "updateable": true, "nillable": true,
                "referenceTo": [],
            }));
            for (i, (region, name)) in deals.into_iter().enumerate() {
                let key = if org == PROD { "5a" } else { "7b" };
                object["records"].as_array_mut().unwrap().push(json!({
                    "Id": format!("006{key}00000009{i:02}AAA"), "Name": name, "StageName": "Won",
                    "Region__c": region, "CreatedDate": "2026-12-01T08:00:00.000+0000",
                    "OwnerId": "005000000000001AAA",
                }));
            }
        }
    });
    let ask = |condition: &str| {
        json!({
            "from": PROD, "fromName": "p", "to": UAT, "toName": "u",
            "nodes": [{ "object": "Opportunity" }], "condition": condition,
        })
    };
    let s = p.check(ask("Name = 'Deal 1' OR Name = 'Deal 3'")).await;
    expect(
        &s,
        "Opportunity",
        json!({ "fresh": 1, "same": 1, "byField": 1 }),
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn reads_every_page_and_stops_at_too_many() {
    let p = Pretend::new("pages");
    let nodes = json!([
        { "object": "Account" },
        { "object": "Contact", "field": "AccountId", "parent": 0 },
        { "object": "Case", "field": "AccountId", "parent": 0 },
        // The same cases again.
        { "object": "Case", "field": "ContactId", "parent": 1 },
    ]);
    let ask = json!({
        "from": PROD, "fromName": "p", "to": UAT, "toName": "u",
        "nodes": nodes, "condition": "Name LIKE '%Harbor%'",
    });
    // Three accounts, three contacts and two cases.
    let s = p.check_most(ask.clone(), Some(8)).await;
    assert_eq!(s["state"], "checked", "{s:#}");

    // More unfinished queries than Salesforce keeps for a person.
    let run = p.state.copy.lock().unwrap().run.clone().unwrap();
    let soql = vec!["SELECT Id FROM Account".to_owned(); 12];
    let found = queries(&run, orgcopy::Org::From, &soql).await.unwrap();
    let all = p.count(PROD, "Account");
    assert!(all > 4);
    for r in found {
        assert_eq!(r.len(), all);
    }

    let s = p.check_most(ask, Some(7)).await;
    assert_eq!(s["state"], "failed", "{s:#}");
    let error = s["error"].as_str().unwrap();
    assert!(error.contains("more than 7 records"), "{error}");
}

#[tokio::test(flavor = "multi_thread")]
async fn copies_nothing_it_cant_remember() {
    let p = Pretend::new("memory");
    let s = p.check(accounts(PROD, UAT)).await;
    // Something else is where the list of copied records goes.
    let folder = p.dir.join("app").join("copied-records");
    std::fs::create_dir_all(p.dir.join("app")).unwrap();
    std::fs::write(&folder, "").unwrap();
    let ask = json!({ "id": s["id"], "choices": everything(&s) });
    let e = start(&p.state, serde_json::from_value(ask).unwrap()).await;
    let e = e.unwrap_err().to_string();
    assert!(e.contains("nothing was copied"), "{e}");
    assert_eq!(p.count(UAT, "Account"), 1);
    // And a check doesn't go on without it.
    let again = p.check(accounts(PROD, UAT)).await;
    assert_eq!(again["state"], "failed", "{again:#}");

    // With it back, a line that was cut short costs only itself.
    std::fs::remove_file(&folder).unwrap();
    std::fs::create_dir(&folder).unwrap();
    std::fs::write(p.links(), "0015a00000").unwrap();
    let s = p.check(accounts(PROD, UAT)).await;
    let s = p.copy(&s, everything(&s), None).await;
    assert_eq!(s["state"], "done", "{s:#}");
    let s = p.check(accounts(PROD, UAT)).await;
    expect(&s, "Account", json!({ "fresh": 0, "byCopy": 2 }));
}

#[tokio::test(flavor = "multi_thread")]
async fn prices_that_follow_the_standard_one_get_the_targets() {
    let p = Pretend::new("prices");
    p.check(accounts(PROD, UAT)).await;
    let wholesale = p.one(PROD, "Pricebook2", "Name", "Wholesale")["Id"].clone();
    let grinder = p.one(UAT, "Product2", "Name", "Grinder")["Id"].clone();
    // The brewer's wholesale price follows its standard one, and so does the
    // grinder's, whose standard price isn't the same in the sandbox.
    p.edit(|all| {
        let entries = |all: &mut Value, org: &str| {
            let list = &mut all[org]["objects"]["PricebookEntry"]["records"];
            std::mem::take(list.as_array_mut().unwrap())
        };
        let mut prod = entries(all, PROD);
        for r in &mut prod {
            if r["Pricebook2Id"] == wholesale {
                r["UnitPrice"] = json!(900);
                r["UseStandardPrice"] = json!(true);
            }
        }
        prod.push(json!({
            "Id": "01u5a0000000099AAA", "CreatedDate": "2026-12-01T08:00:00.000+0000",
            "Product2Id": grinder, "Pricebook2Id": wholesale, "UnitPrice": 200,
            "UseStandardPrice": true, "IsActive": true,
        }));
        all[PROD]["objects"]["PricebookEntry"]["records"] = json!(prod);
        let mut uat = entries(all, UAT);
        uat[0]["UnitPrice"] = json!(180);
        all[UAT]["objects"]["PricebookEntry"]["records"] = json!(uat);
    });
    let ask = json!({
        "from": PROD, "fromName": "p", "to": UAT, "toName": "u",
        "nodes": [{ "object": "PricebookEntry" }],
    });
    // The sandbox's prices, and whether each follows the standard one.
    let prices = || {
        let orgs = p.orgs();
        let list = orgs[UAT]["objects"]["PricebookEntry"]["records"].as_array();
        let mut out: Vec<(i64, bool)> = list
            .unwrap()
            .iter()
            .map(|r| {
                (
                    r["UnitPrice"].as_i64().unwrap(),
                    r["UseStandardPrice"] == true,
                )
            })
            .collect();
        out.sort();
        out
    };
    let s = p.check(ask.clone()).await;
    expect(&s, "PricebookEntry", json!({ "fresh": 3, "differs": 1 }));
    let new = json!([
        { "object": "PricebookEntry", "copy": true },
        { "object": "Product2", "copy": true },
        { "object": "Pricebook2", "copy": true },
    ]);
    let s = p.copy(&s, new, None).await;
    expect(&s, "PricebookEntry", json!({ "inserted": 3, "failed": 0 }));
    assert_eq!(
        prices(),
        [(180, false), (180, true), (900, false), (900, true)]
    );

    // Updating moves the standard price first, and then what follows it.
    p.edit(|all| {
        let list = &mut all[UAT]["objects"]["PricebookEntry"]["records"];
        for r in list.as_array_mut().unwrap() {
            if r["UnitPrice"] == 180 && r["UseStandardPrice"] == true {
                r["UnitPrice"] = json!(500);
                r["UseStandardPrice"] = json!(false);
            }
        }
    });
    let s = p.check(ask.clone()).await;
    expect(&s, "PricebookEntry", json!({ "fresh": 0, "differs": 2 }));
    let s = p.copy(&s, everything(&s), None).await;
    expect(&s, "PricebookEntry", json!({ "updated": 2, "failed": 0 }));
    assert_eq!(
        prices(),
        [(200, false), (200, true), (900, false), (900, true)]
    );
    let s = p.check(ask).await;
    expect(&s, "PricebookEntry", json!({ "fresh": 0, "differs": 0 }));
}

// ---------------------------------------------------------------------------
// One real sandbox
// ---------------------------------------------------------------------------

macro_rules! ensure {
    ($cond:expr, $($msg:tt)+) => {
        if !$cond {
            return Err(format!($($msg)+));
        }
    };
}

/// Reads as much in one request as a copy ever does: a batch full of queries, each
/// with as many Ids as fit, and one request for many records.
async fn biggest_requests(org: &Org) -> Res<()> {
    let ids: Vec<String> = (0..IDS * QUERIES)
        .map(|i| format!("001000000{i:06}"))
        .collect();
    let urls: Vec<Value> = ids
        .chunks(IDS)
        .map(|c| {
            let soql = format!(
                "SELECT Id,Name,OwnerId,ParentId FROM Account WHERE Id IN ('{}')",
                c.join("','")
            );
            let url = format!("{}/query?q={}", version(&org.api), encode(&soql));
            json!({ "method": "GET", "url": url })
        })
        .collect();
    let r = org
        .rest(
            "POST",
            "composite/batch",
            &json!({ "haltOnError": false, "batchRequests": urls }),
        )
        .await?;
    ensure!(
        r["hasErrors"] == false,
        "{QUERIES} queries of {IDS} Ids: {}",
        r["results"][0]
    );
    let r = org
        .rest(
            "POST",
            "composite/sobjects/Account",
            &json!({ "ids": ids[..RETRIEVE], "fields": ["Id", "Name"] }),
        )
        .await?;
    ensure!(
        r.as_array().is_some_and(|l| l.len() == RETRIEVE),
        "{RETRIEVE} records at once: {}",
        r.to_string().chars().take(300).collect::<String>()
    );
    Ok(())
}

async fn scenario(state: &AppState, org: &Org, tag: &str, logs: &Path) -> Res<()> {
    let text = |v: &Value, k: &str| v[k].as_str().unwrap_or_default().to_owned();
    let records = |soql: String| async move { org.query(&soql, false).await };

    println!("\n0. The biggest requests a copy makes, for accounts that aren't there");
    biggest_requests(org).await?;

    println!("\n1. Accounts under each other, contacts who report to each other, a deal, cases");
    let a = org
        .insert("Account", vec![json!({ "Name": format!("{tag} A") })])
        .await?;
    let b = org
        .insert(
            "Account",
            vec![json!({ "Name": format!("{tag} B's"), "ParentId": a[0] })],
        )
        .await?;
    let boss = org
        .insert(
            "Contact",
            vec![
                json!({ "LastName": format!("{tag} Boss"), "AccountId": b[0], "Email": "boss@example.com" }),
            ],
        )
        .await?;
    org.insert(
        "Contact",
        vec![
            json!({ "LastName": format!("{tag} Aide"), "AccountId": b[0], "ReportsToId": boss[0] }),
        ],
    )
    .await?;
    let stage = records("SELECT ApiName FROM OpportunityStage WHERE IsActive = true AND IsClosed = false ORDER BY SortOrder LIMIT 1".into())
        .await?
        .first()
        .map(|r| text(r, "ApiName"))
        .unwrap_or_else(|| "Prospecting".into());
    org.insert(
        "Opportunity",
        vec![
            json!({ "Name": format!("{tag} Deal"), "StageName": stage, "CloseDate": "2030-01-31", "AccountId": b[0], "Amount": 12.5 }),
        ],
    )
    .await?;

    let input = |as_new: bool| CheckInput {
        from: org.target.clone(),
        from_name: "sandbox".into(),
        to: org.target.clone(),
        to_name: "itself".into(),
        nodes: serde_json::from_value(json!([
            { "object": "Account" },
            { "object": "Contact", "field": "AccountId", "parent": 0 },
            { "object": "Opportunity", "field": "AccountId", "parent": 0 },
        ]))
        .unwrap(),
        // B only: A has to come because B points to it.
        condition: format!("Name = '{tag} B\\'s'"),
        parents: true,
        emails_off: true,
        same_org: true,
        as_new,
        ..CheckInput::default()
    };
    let show = |s: &Value| {
        for o in s["objects"].as_array().into_iter().flatten() {
            println!("    {o}");
        }
        println!("    storage {}  error {}", s["storage"], s["error"]);
    };

    println!("\n2. Check against itself: everything is there, by Id, and the same");
    check_start(state, input(false), logs.to_owned())
        .await
        .map_err(|e| e.to_string())?;
    let s = finished(state).await;
    show(&s);
    ensure!(s["state"] == "checked", "the check ended {}", s["state"]);
    for (name, n) in [("Account", 1), ("Contact", 2), ("Opportunity", 1)] {
        let o = object(&s, name);
        ensure!(
            o["same"] == n && o["byId"] == n && o["fresh"] == 0,
            "{name}: {n} should be there and the same: {o}"
        );
    }

    println!("\n3. Check as if it were another org, and copy");
    check_start(state, input(true), logs.to_owned())
        .await
        .map_err(|e| e.to_string())?;
    let s = finished(state).await;
    show(&s);
    ensure!(s["state"] == "checked", "the check ended {}", s["state"]);
    ensure!(
        object(&s, "Account")["fresh"] == 2,
        "B should bring A along"
    );
    let ask: StartInput =
        serde_json::from_value(json!({ "id": s["id"], "choices": everything(&s) })).unwrap();
    start(state, ask).await.map_err(|e| e.to_string())?;
    let s = finished(state).await;
    show(&s);
    ensure!(s["state"] == "done", "the copy ended {}", s["state"]);
    for o in s["objects"].as_array().into_iter().flatten() {
        ensure!(o["failed"] == 0, "{} had problems", o["name"]);
    }

    println!("\n4. The copies point at each other, not at the first ones");
    let accounts = records(format!(
        "SELECT Id, Name, ParentId FROM Account WHERE Name LIKE '{tag}%'"
    ))
    .await?;
    ensure!(accounts.len() == 4, "4 accounts: {accounts:?}");
    let other = |list: &[Value], name: &str, field: &str, not: &str| {
        list.iter()
            .find(|r| text(r, field).ends_with(name) && text(r, "Id") != not)
            .cloned()
            .unwrap_or_default()
    };
    let a2 = other(&accounts, " A", "Name", &a[0]);
    let b2 = other(&accounts, " B's", "Name", &b[0]);
    ensure!(b2["ParentId"] == a2["Id"], "B's copy is under A's: {b2}");
    let contacts = records(format!(
        "SELECT Id, LastName, Email, AccountId, ReportsToId FROM Contact WHERE AccountId = '{}'",
        text(&b2, "Id")
    ))
    .await?;
    ensure!(contacts.len() == 2, "2 contacts under it: {contacts:?}");
    let boss2 = other(&contacts, " Boss", "LastName", &boss[0]);
    let aide2 = other(&contacts, " Aide", "LastName", "");
    ensure!(
        aide2["ReportsToId"] == boss2["Id"],
        "the aide's copy reports to the boss's: {aide2}"
    );
    ensure!(
        boss2["Email"] == "boss@example.com.invalid",
        "the email is switched off: {boss2}"
    );
    let deals = records(format!(
        "SELECT Id, Amount FROM Opportunity WHERE AccountId = '{}'",
        text(&b2, "Id")
    ))
    .await?;
    ensure!(
        deals.len() == 1 && deals[0]["Amount"] == 12.5,
        "the deal's copy: {deals:?}"
    );
    Ok(())
}

/// An activated order with a product whose price follows the standard one. Gives
/// back why not when the org doesn't have orders, or refuses them.
async fn sell(org: &Org, tag: &str) -> Res<()> {
    let one = |object: &'static str, rec: Value| async move {
        org.insert(object, vec![rec])
            .await
            .map(|ids| ids[0].clone())
    };
    let first = |soql: &'static str| async move {
        let r = org.query(soql, false).await?;
        r.into_iter().next().ok_or(format!("none for {soql}"))
    };
    let standard = first("SELECT Id FROM Pricebook2 WHERE IsStandard = true").await?;
    let draft = first("SELECT ApiName FROM OrderStatus WHERE StatusCode = 'Draft'").await?;
    let active = first("SELECT ApiName FROM OrderStatus WHERE StatusCode = 'Activated'").await?;
    println!("    draft orders are {draft}, activated ones {active}");
    let product = one(
        "Product2",
        json!({ "Name": format!("{tag} P"), "IsActive": true }),
    )
    .await?;
    let book = one(
        "Pricebook2",
        json!({ "Name": format!("{tag} W"), "IsActive": true }),
    )
    .await?;
    let price = |book: &Value, rest: Value| {
        let mut r = json!({ "Product2Id": product, "Pricebook2Id": book, "IsActive": true });
        r.as_object_mut()
            .unwrap()
            .extend(rest.as_object().unwrap().clone());
        r
    };
    one(
        "PricebookEntry",
        price(&standard["Id"], json!({ "UnitPrice": 25 })),
    )
    .await?;
    let follows = price(
        &json!(book),
        json!({ "UnitPrice": 25, "UseStandardPrice": true }),
    );
    let entry = one("PricebookEntry", follows).await?;
    let buyer = one("Account", json!({ "Name": format!("{tag} Buyer") })).await?;
    let order = one(
        "Order",
        json!({ "AccountId": buyer, "Pricebook2Id": book, "EffectiveDate": "2030-01-31", "Status": draft["ApiName"] }),
    )
    .await?;
    one(
        "OrderItem",
        json!({ "OrderId": order, "PricebookEntryId": entry, "Quantity": 2, "UnitPrice": 25 }),
    )
    .await?;
    let on = json!({ "attributes": { "type": "Order" }, "id": order, "Status": active["ApiName"] });
    let r = org
        .rest("PATCH", "composite/sobjects", &json!({ "records": [on] }))
        .await?;
    ensure!(r[0]["success"] == true, "activating: {r}");
    Ok(())
}

async fn sales(state: &AppState, org: &Org, tag: &str, logs: &Path) -> Res<()> {
    println!("\n5. An activated order, with a price that follows the standard one");
    if let Err(e) = sell(org, tag).await {
        println!("    SKIPPED, the org doesn't take it: {e}");
        return Ok(());
    }
    let input = CheckInput {
        from: org.target.clone(),
        to: org.target.clone(),
        nodes: serde_json::from_value(json!([
            { "object": "Account" },
            { "object": "Order", "field": "AccountId", "parent": 0 },
            { "object": "OrderItem", "field": "OrderId", "parent": 1 },
        ]))
        .unwrap(),
        condition: format!("Name = '{tag} Buyer'"),
        parents: true,
        same_org: true,
        as_new: true,
        ..CheckInput::default()
    };
    check_start(state, input, logs.to_owned())
        .await
        .map_err(|e| e.to_string())?;
    let s = finished(state).await;
    ensure!(s["state"] == "checked", "the check ended {s}");
    let ask = json!({ "id": s["id"], "choices": everything(&s) });
    start(state, serde_json::from_value(ask).unwrap())
        .await
        .map_err(|e| e.to_string())?;
    let s = finished(state).await;
    for o in s["objects"].as_array().into_iter().flatten() {
        println!("    {o}");
    }
    ensure!(s["state"] == "done", "the copy ended {}", s["state"]);
    for (name, n) in [("Product2", 1), ("Pricebook2", 1), ("PricebookEntry", 2)] {
        ensure!(object(&s, name)["inserted"] == n, "{n} {name} expected");
    }
    for o in s["objects"].as_array().into_iter().flatten() {
        ensure!(o["problems"] == json!([]), "{} had problems", o["name"]);
    }
    let prices = org
        .query(
            &format!("SELECT Id, UnitPrice FROM PricebookEntry WHERE UseStandardPrice = true AND Product2.Name = '{tag} P'"),
            false,
        )
        .await?;
    ensure!(
        prices.len() == 2 && prices.iter().all(|p| p["UnitPrice"] == 25.0),
        "both prices follow the standard one: {prices:?}"
    );
    let orders = org
        .query(
            &format!("SELECT Id, StatusCode, (SELECT Id FROM OrderItems) FROM Order WHERE Account.Name = '{tag} Buyer'"),
            false,
        )
        .await?;
    ensure!(
        orders.len() == 2
            && orders
                .iter()
                .all(|o| { o["StatusCode"] == "Activated" && o["OrderItems"]["totalSize"] == 1 }),
        "both orders are activated, with their product: {orders:?}"
    );
    Ok(())
}

/// Deletes what `sell` made, and its copies, and says what's still there. An
/// activated order can't be deleted, so they're drafts again first.
async fn clean_up_sales(org: &Org, tag: &str) -> Res<()> {
    let code = format!(
        "String p = '{tag}%';\n\
         List<Order> orders = [SELECT Id FROM Order WHERE Account.Name LIKE :p];\n\
         List<Product2> products = [SELECT Id FROM Product2 WHERE Name LIKE :p];\n\
         List<Pricebook2> books = [SELECT Id FROM Pricebook2 WHERE Name LIKE :p];\n\
         try {{\n\
           for (Order o : orders) o.Status = [SELECT ApiName FROM OrderStatus WHERE StatusCode = 'Draft' LIMIT 1].ApiName;\n\
           update orders;\n\
           delete orders;\n\
         }} catch (Exception e) {{ System.debug(e); }}\n\
         try {{ delete products; }} catch (Exception e) {{ System.debug(e); }}\n\
         try {{ delete books; }} catch (Exception e) {{ System.debug(e); }}\n\
         // An empty list ends the whole script, whatever catches it.\n\
         for (List<SObject> l : new List<List<SObject>>{{ orders, products, books }}) {{\n\
           if (!l.isEmpty()) {{ try {{ Database.emptyRecycleBin(l); }} catch (Exception e) {{ System.debug(e); }} }}\n\
         }}"
    );
    if let Err(e) = org.apex(&code).await {
        println!("cleaning up the order: {e}");
    }
    let mut left = Vec::new();
    for (object, field) in [
        ("Order", "Account.Name"),
        ("Product2", "Name"),
        ("Pricebook2", "Name"),
    ] {
        let soql = format!("SELECT Id FROM {object} WHERE {field} LIKE '{tag}%'");
        match org.query(&soql, false).await {
            Ok(r) if r.is_empty() => println!("no {object} left"),
            Ok(r) => left.push(format!("{object} {r:?}")),
            Err(e) => left.push(format!("{object} not checked ({e})")),
        }
    }
    ensure!(
        left.is_empty(),
        "CLEAN-UP INCOMPLETE, delete what's named {tag} by hand: {}",
        left.join(", ")
    );
    Ok(())
}

#[test]
#[ignore = "needs a signed-in sandbox: SFDESK_E2E_ORG=<alias> cargo test --lib orgcopy_e2e -- --ignored --nocapture"]
fn copies_inside_a_sandbox() {
    let Ok(target) = std::env::var("SFDESK_E2E_ORG") else {
        println!("SFDESK_E2E_ORG isn't set; nothing to do.");
        return;
    };
    tauri::async_runtime::block_on(async move {
        let stamp = chrono::Local::now().format("%Y%m%d%H%M%S").to_string();
        let folder = std::env::temp_dir().join(format!("sfdesk-copy-e2e-{stamp}"));
        std::fs::create_dir_all(&folder).unwrap();
        let state = AppState::new(folder.join("app"), Settings::default());
        let org = Org::sandbox(&state, target).await;
        let tag = format!("sfDesk e2e {stamp}");
        let mut result = scenario(&state, &org, &tag, &folder).await;
        if result.is_ok() {
            result = sales(&state, &org, &tag, &folder).await;
        }
        let cleaned = clean_up_sales(&org, &tag).await;
        clean_up(&org, &stamp).await;
        match result.and(cleaned) {
            Ok(()) => {
                let _ = std::fs::remove_dir_all(&folder);
                println!("\nPASSED");
            }
            Err(e) => panic!("{e}\n(logs kept in {})", folder.display()),
        }
    });
}
