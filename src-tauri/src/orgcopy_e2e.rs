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
    check_start, start, status_of, CheckInput, StartInput, IDS, QUERIES, RETRIEVE,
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
        let input: CheckInput = serde_json::from_value(input).unwrap();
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
        "A"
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
    let mut back = input(UAT, PROD);
    back["emailsOff"] = json!(false);
    let s = p.check(back).await;
    assert_eq!(s["state"], "checked", "{s:#}");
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
        let result = scenario(&state, &org, &format!("sfDesk e2e {stamp}"), &folder).await;
        clean_up(&org, &stamp).await;
        match result {
            Ok(()) => {
                let _ = std::fs::remove_dir_all(&folder);
                println!("\nPASSED");
            }
            Err(e) => panic!("{e}\n(logs kept in {})", folder.display()),
        }
    });
}
