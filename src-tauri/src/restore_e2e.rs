//! A real backup and restore against a sandbox. It's ignored by `cargo test`;
//! run it by hand with a signed-in sandbox's alias or username:
//!
//! ```text
//! SFDESK_E2E_ORG=<sandbox> cargo test --lib restore_e2e -- --ignored --nocapture
//! ```
//!
//! It refuses any org that isn't a sandbox. It makes a few records named
//! "sfDesk e2e <stamp> …", takes a zipped full backup of Account, Contact and
//! Opportunity (and the file objects, when the org has few files), deletes and
//! changes some of them, compares the backup with the org, restores, and checks
//! the org. Then it takes a backup of changes, deletes once more and restores from
//! that. Everything it made is deleted at the end, from the Recycle Bin too.
//! The backups stay in a temp folder when something fails.

use crate::backup_plan::Plan;
use crate::commands::{args, get_sf, AppState, TempFile};
use crate::dataio::rest_body;
use crate::restore::{ApplyInput, Choice, CompareInput};
use crate::settings::Settings;
use crate::sf::Sf;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

pub(crate) type Res<T> = Result<T, String>;

macro_rules! ensure {
    ($cond:expr, $($msg:tt)+) => {
        if !$cond {
            return Err(format!($($msg)+));
        }
    };
}

pub(crate) struct Org {
    sf: Sf,
    pub(crate) target: String,
    pub(crate) api: String,
}

impl Org {
    /// The org to test in. Never anything but a sandbox.
    pub(crate) async fn sandbox(state: &AppState, target: String) -> Self {
        let sf = get_sf(state).await.expect("sf not found");
        let api = crate::orginfo::data_api(&sf, &target).await;
        let org = Org { sf, target, api };
        let info = org
            .query(
                "SELECT Id, Name, IsSandbox, OrganizationType FROM Organization",
                false,
            )
            .await
            .expect("couldn't ask the org what it is");
        let o = info.first().cloned().unwrap_or_default();
        println!(
            "org {} ({}, {}), IsSandbox {}, API {}",
            o["Name"], o["Id"], o["OrganizationType"], o["IsSandbox"], org.api
        );
        assert_eq!(
            o["IsSandbox"],
            Value::Bool(true),
            "SFDESK_E2E_ORG must be a sandbox"
        );
        org
    }

    async fn run(&self, a: &[&str]) -> Res<Value> {
        let mut list = args(a);
        list.extend(args(&["--target-org", &self.target, "--json"]));
        let raw = self
            .sf
            .run_raw(&list, Duration::from_secs(600))
            .await
            .map_err(|e| e.to_string())?;
        if !raw.ok {
            return Err(format!("sf {}: {}", a.join(" "), raw.error()));
        }
        raw.json
            .ok_or_else(|| format!("sf {} said nothing", a.join(" ")))
    }

    /// Records of a query; `all` includes deleted ones.
    pub(crate) async fn query(&self, soql: &str, all: bool) -> Res<Vec<Value>> {
        let file = TempFile::write("e2e", "soql", soql).map_err(|e| e.to_string())?;
        let f = file.arg();
        let mut a = vec!["data", "query", "--file", &f];
        if all {
            a.push("--all-rows");
        }
        let out = self.run(&a).await?;
        Ok(out
            .pointer("/result/records")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default())
    }

    pub(crate) async fn rest(&self, method: &str, path: &str, body: &Value) -> Res<Value> {
        let file = TempFile::write("e2e", "json", &body.to_string()).map_err(|e| e.to_string())?;
        let full = format!("{}/{path}", self.api);
        let mut list = args(&[
            "api",
            "request",
            "rest",
            &full,
            "--method",
            method,
            "--body",
            &format!("@{}", file.arg()),
        ]);
        list.extend(args(&["--target-org", &self.target, "--json"]));
        let raw = self
            .sf
            .run_raw(&list, Duration::from_secs(300))
            .await
            .map_err(|e| e.to_string())?;
        rest_body(&raw).map_err(|e| format!("{method} {path}: {e}"))
    }

    /// Inserts records of one object; all or none.
    pub(crate) async fn insert(&self, object: &str, records: Vec<Value>) -> Res<Vec<String>> {
        let records: Vec<Value> = records
            .into_iter()
            .map(|mut r| {
                r["attributes"] = json!({ "type": object });
                r
            })
            .collect();
        let out = self
            .rest(
                "POST",
                "composite/sobjects",
                &json!({ "allOrNone": true, "records": records }),
            )
            .await?;
        let list = out.as_array().cloned().unwrap_or_default();
        // With allOrNone, the good records say they were rolled back: show every
        // record's own errors, the one that failed among them.
        let errors: Vec<String> = list
            .iter()
            .enumerate()
            .filter(|(_, r)| r["success"].as_bool() != Some(true))
            .map(|(i, r)| format!("record {}: {}", i + 1, r["errors"]))
            .collect();
        ensure!(
            errors.is_empty(),
            "inserting {object}: {}",
            errors.join("; ")
        );
        Ok(list
            .iter()
            .map(|r| r["id"].as_str().unwrap_or_default().to_owned())
            .collect())
    }

    pub(crate) async fn apex(&self, code: &str) -> Res<()> {
        let file = TempFile::write("e2e", "apex", code).map_err(|e| e.to_string())?;
        let out = self.run(&["apex", "run", "--file", &file.arg()]).await;
        match out {
            Ok(v) if v.pointer("/result/success").and_then(Value::as_bool) != Some(false) => Ok(()),
            Ok(v) => Err(format!("Apex failed: {}", v["result"])),
            Err(e) => Err(format!("Apex failed: {e}")),
        }
    }

    async fn count(&self, soql: &str) -> Res<u64> {
        let out = self.run(&["data", "query", "--query", soql]).await?;
        Ok(out
            .pointer("/result/totalSize")
            .and_then(Value::as_u64)
            .unwrap_or(0))
    }
}

fn quoted(ids: &[&str]) -> String {
    ids.iter()
        .map(|i| format!("'{i}'"))
        .collect::<Vec<_>>()
        .join(", ")
}

/// Polls `status` until `busy` says it's done, printing each new line.
async fn wait(
    what: &str,
    limit: Duration,
    status: impl Fn() -> Option<Value>,
    busy: impl Fn(&Value) -> bool,
) -> Res<Value> {
    let start = Instant::now();
    let mut last = String::new();
    loop {
        let s = status().ok_or_else(|| format!("{what}: no status"))?;
        let line = format!(
            "{what}: {} {}",
            s["state"].as_str().unwrap_or(""),
            s["phase"].as_str().unwrap_or("")
        );
        if line != last {
            println!("  {line} ({} s)", start.elapsed().as_secs());
            last = line;
        }
        if !busy(&s) {
            return Ok(s);
        }
        ensure!(
            start.elapsed() < limit,
            "{what}: still busy after {} s",
            limit.as_secs()
        );
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
}

fn backup_status(state: &AppState) -> Option<Value> {
    crate::backup::status_of(state)
        .ok()
        .flatten()
        .and_then(|s| serde_json::to_value(s).ok())
}

fn restore_status(state: &AppState) -> Option<Value> {
    crate::restore::status_of(state)
        .ok()
        .flatten()
        .and_then(|s| serde_json::to_value(s).ok())
}

fn object<'a>(s: &'a Value, name: &str) -> &'a Value {
    s["objects"]
        .as_array()
        .and_then(|l| l.iter().find(|o| o["name"] == name))
        .unwrap_or(&Value::Null)
}

fn num(v: &Value, k: &str) -> u64 {
    v[k].as_u64().unwrap_or(0)
}

fn show(s: &Value) {
    for o in s["objects"].as_array().into_iter().flatten() {
        println!(
            "    {:<16} {:<9} inBackup {:>6}  gone {:>3}  bin {:>3}  changed {:>3}  added {:>5}  undeleted {:>3}  inserted {:>3}  updated {:>3}  failed {:>3}  fields {}  {}",
            o["name"].as_str().unwrap_or(""),
            o["state"].as_str().unwrap_or(""),
            num(o, "inBackup"),
            num(o, "gone"),
            num(o, "bin"),
            num(o, "changed"),
            num(o, "added"),
            num(o, "undeleted"),
            num(o, "inserted"),
            num(o, "updated"),
            num(o, "failed"),
            o["fields"]
                .as_array()
                .map(|f| f
                    .iter()
                    .map(|x| format!("{}={}", x["name"].as_str().unwrap_or(""), num(x, "count")))
                    .collect::<Vec<_>>()
                    .join(","))
                .unwrap_or_default(),
            o["message"].as_str().unwrap_or("")
        );
        for p in o["problems"].as_array().into_iter().flatten() {
            println!(
                "      problem {}: {}",
                p["id"].as_str().unwrap_or(""),
                p["message"].as_str().unwrap_or("")
            );
        }
    }
    if let Some(e) = s["error"].as_str() {
        println!("    error: {e}");
    }
}

async fn back_up(state: &AppState, org: &Org, plan: &Plan, objects: &[&str]) -> Res<Value> {
    let picks: Vec<crate::backup::Pick> = serde_json::from_value(json!(objects
        .iter()
        .map(|n| json!({ "name": n }))
        .collect::<Vec<_>>()))
    .map_err(|e| e.to_string())?;
    crate::backup::start_job(
        None,
        state,
        &org.target,
        plan.clone(),
        Some(picks),
        "manual",
    )
    .await
    .map_err(|e| format!("backup didn't start: {e}"))?;
    let s = wait(
        "backup",
        Duration::from_secs(40 * 60),
        || backup_status(state),
        |s| matches!(s["state"].as_str(), Some("running" | "stopping")),
    )
    .await?;
    for o in s["objects"].as_array().into_iter().flatten() {
        println!(
            "    {:<16} {:<10} {:>7} records {}",
            o["name"].as_str().unwrap_or(""),
            o["state"].as_str().unwrap_or(""),
            num(o, "records"),
            o["message"].as_str().unwrap_or("")
        );
    }
    println!("    files {}  zip {}", s["files"], s["zip"]);
    ensure!(
        s["state"] == "done",
        "backup ended {}: {}",
        s["state"],
        s["error"]
    );
    // Every object and file has to be in the backup, or the steps after it test
    // nothing.
    for o in s["objects"].as_array().into_iter().flatten() {
        ensure!(
            matches!(o["state"].as_str(), Some("done" | "empty" | "unchanged")),
            "{} wasn't backed up ({}): {}",
            o["name"],
            o["state"],
            o["message"]
        );
    }
    ensure!(
        num(&s["files"], "failed") == 0,
        "files that failed: {}",
        s["files"]["failures"]
    );
    Ok(s)
}

async fn compare(state: &AppState, org: &Org, backup: &str, objects: &[&str]) -> Res<Value> {
    crate::restore::compare_start(
        state,
        CompareInput {
            target: org.target.clone(),
            target_name: org.target.clone(),
            backup: backup.to_owned(),
            objects: objects.iter().map(|o| o.to_string()).collect(),
        },
    )
    .await
    .map_err(|e| format!("compare didn't start: {e}"))?;
    let s = wait(
        "compare",
        Duration::from_secs(30 * 60),
        || restore_status(state),
        |s| s["state"] == "comparing",
    )
    .await?;
    show(&s);
    ensure!(
        s["state"] == "compared",
        "compare ended {}: {}",
        s["state"],
        s["error"]
    );
    Ok(s)
}

async fn apply(state: &AppState, s: &Value, choices: Vec<Choice>) -> Res<Value> {
    crate::restore::apply_start(
        state,
        ApplyInput {
            id: s["id"].as_u64().unwrap_or(0),
            choices,
            confirmed: None,
        },
    )
    .await
    .map_err(|e| format!("restore didn't start: {e}"))?;
    let s = wait(
        "restore",
        Duration::from_secs(30 * 60),
        || restore_status(state),
        |s| s["state"] == "applying",
    )
    .await?;
    show(&s);
    println!(
        "    linked {}  files {}  log {}",
        s["linked"], s["files"], s["log"]
    );
    ensure!(
        s["state"] == "done",
        "restore ended {}: {}",
        s["state"],
        s["error"]
    );
    Ok(s)
}

fn choice(object: &str, put_back: bool, roll_back: bool, fields: Option<&[&str]>) -> Choice {
    Choice {
        object: object.to_owned(),
        put_back,
        roll_back,
        fields: fields.map(|f| f.iter().map(|x| x.to_string()).collect()),
    }
}

fn id(r: &Value) -> String {
    r["Id"].as_str().unwrap_or_default().to_owned()
}

async fn scenario(state: &AppState, org: &Org, stamp: &str, folder: &Path) -> Res<()> {
    let tag = format!("sfDesk e2e {stamp}");
    let files_in_org = org.count("SELECT COUNT() FROM Attachment").await?
        + org
            .count("SELECT COUNT() FROM ContentVersion WHERE IsLatest = true")
            .await?
        + org.count("SELECT COUNT() FROM Document").await?;
    let files = files_in_org <= 400;
    println!(
        "files in the org: {files_in_org}, so files are {}",
        if files {
            "on"
        } else {
            "off (too many to download for a test)"
        }
    );

    // Two Account text fields this user can write: the one rolled back, and one
    // left changed. Field-level security hides some (Rating, in one sandbox).
    let describe = org
        .run(&["sobject", "describe", "--sobject", "Account"])
        .await?;
    let usable: Vec<String> = describe
        .pointer("/result/fields")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|f| f["createable"] == true && f["updateable"] == true)
        .filter_map(|f| f["name"].as_str().map(str::to_owned))
        .collect();
    let picks: Vec<&str> = [
        "Phone",
        "Fax",
        "Website",
        "Site",
        "AccountNumber",
        "Description",
    ]
    .into_iter()
    .filter(|f| usable.iter().any(|u| u == f))
    .collect();
    ensure!(picks.len() >= 2, "Account needs two of Phone, Fax, Website, Site, AccountNumber, Description writable; has {picks:?}");
    let (f1, f2) = (picks[0], picks[1]);
    println!("changing Account {f1} (rolled back) and {f2} (left as changed)");

    // Records to play with.
    let stage = org
        .query(
            "SELECT ApiName FROM OpportunityStage WHERE IsActive = true AND IsClosed = false ORDER BY SortOrder LIMIT 1",
            false,
        )
        .await?
        .first()
        .and_then(|r| r["ApiName"].as_str().map(str::to_owned))
        .unwrap_or_else(|| "Prospecting".into());
    let parents = org
        .insert(
            "Account",
            vec![
                json!({ "Name": format!("{tag} A"), f1: "111" }),
                json!({ "Name": format!("{tag} B"), f1: "222", f2: "333" }),
            ],
        )
        .await?;
    let (a, b) = (parents[0].clone(), parents[1].clone());
    let contacts = org
        .insert(
            "Contact",
            vec![
                json!({ "LastName": format!("{tag} C1"), "AccountId": a }),
                json!({ "LastName": format!("{tag} C2"), "AccountId": a, "Email": "c2@example.com" }),
            ],
        )
        .await?;
    let (c1, c2) = (contacts[0].clone(), contacts[1].clone());
    let c2_made = org
        .query(
            &format!("SELECT CreatedDate, CreatedById FROM Contact WHERE Id = '{c2}'"),
            false,
        )
        .await?
        .first()
        .cloned()
        .unwrap_or_default();
    let opp = org
        .insert(
            "Opportunity",
            vec![json!({
                "Name": format!("{tag} O"),
                "StageName": stage,
                "CloseDate": chrono::Local::now().date_naive().to_string(),
                "AccountId": a,
                "Amount": 1000,
            })],
        )
        .await?[0]
        .clone();
    let mut att = String::new();
    let mut doc = String::new();
    if files {
        use base64::Engine;
        let b64 = base64::engine::general_purpose::STANDARD;
        att = org
            .insert(
                "Attachment",
                vec![json!({ "Name": format!("{tag}.txt"), "ParentId": a, "Body": b64.encode(b"attachment from the sfDesk restore test") })],
            )
            .await?[0]
            .clone();
        let cv = org
            .insert(
                "ContentVersion",
                vec![json!({ "Title": format!("{tag} file"), "PathOnClient": "e2e.txt", "VersionData": b64.encode(b"a Salesforce File from the sfDesk restore test"), "FirstPublishLocationId": a })],
            )
            .await?[0]
            .clone();
        doc = org
            .query(
                &format!("SELECT ContentDocumentId FROM ContentVersion WHERE Id = '{cv}'"),
                false,
            )
            .await?
            .first()
            .and_then(|r| r["ContentDocumentId"].as_str().map(str::to_owned))
            .unwrap_or_default();
    }
    println!("made A {a}, B {b}, C1 {c1}, C2 {c2}, O {opp}, attachment {att}, file {doc}");

    // 1. A zipped full backup.
    let mut objects = vec!["Account", "Contact", "Opportunity"];
    if files {
        objects.extend(["Attachment", "ContentVersion"]);
    }
    let plan = Plan {
        folder: Some(folder.to_string_lossy().into_owned()),
        files,
        changes: true,
        zip: true,
        name: "e2e".into(),
        ..Plan::default()
    };
    println!("\n1. Full backup, zipped");
    let full = back_up(state, org, &plan, &objects).await?;
    let zip = full["folder"].as_str().unwrap_or_default().to_owned();
    ensure!(
        full["kind"] == "full",
        "the first backup should be full, it's {}",
        full["kind"]
    );
    ensure!(
        zip.ends_with(".zip") && Path::new(&zip).is_file(),
        "the backup should be a zip, it's {zip}"
    );

    // 2. Delete and change. C2, the attachment and the file go for good; A goes to
    // the Recycle Bin and takes C1 and O with it; B gets new values in f1 and f2.
    println!("\n2. Deleting and changing records");
    let mut gone = vec![c2.as_str()];
    org.rest("DELETE", &format!("sobjects/Contact/{c2}"), &json!({}))
        .await?;
    if files {
        org.rest("DELETE", &format!("sobjects/Attachment/{att}"), &json!({}))
            .await?;
        org.rest(
            "DELETE",
            &format!("sobjects/ContentDocument/{doc}"),
            &json!({}),
        )
        .await?;
        gone.extend([att.as_str(), doc.as_str()]);
    }
    org.apex(&format!(
        "Database.emptyRecycleBin(new List<Id>{{{}}});",
        quoted(&gone)
    ))
    .await?;
    org.rest("DELETE", &format!("sobjects/Account/{a}"), &json!({}))
        .await?;
    org.rest(
        "PATCH",
        &format!("sobjects/Account/{b}"),
        &json!({ f1: "999", f2: "888" }),
    )
    .await?;
    tokio::time::sleep(Duration::from_secs(3)).await;

    // 3. Compare and restore: put back everything, roll back only B's f1.
    println!("\n3. Compare with the org");
    let s = compare(state, org, &zip, &objects).await?;
    let acc = object(&s, "Account");
    ensure!(
        num(acc, "bin") >= 1,
        "Account: A should be in the Recycle Bin"
    );
    ensure!(num(acc, "changed") >= 1, "Account: B should be changed");
    let fields: Vec<&str> = acc["fields"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|f| f["name"].as_str())
        .collect();
    ensure!(
        fields.contains(&f1) && fields.contains(&f2),
        "Account: {f1} and {f2} should differ, got {fields:?}"
    );
    // Records just emptied from the Recycle Bin still look deleted to queryAll
    // for a while, so they can count as in the bin: the restore finds out when
    // the undelete is refused, and inserts them again (checked in step 5).
    let con = object(&s, "Contact");
    ensure!(
        num(con, "gone") + num(con, "bin") >= 2,
        "Contact: C2 should be gone and C1 in the Recycle Bin"
    );
    ensure!(
        num(con, "bin") >= 1,
        "Contact: C1 should be in the Recycle Bin"
    );
    ensure!(
        num(object(&s, "Opportunity"), "bin") >= 1,
        "Opportunity: O should be in the Recycle Bin"
    );
    if files {
        ensure!(
            num(object(&s, "Attachment"), "gone") + num(object(&s, "Attachment"), "bin") >= 1,
            "Attachment: it should be gone for good"
        );
        ensure!(
            num(object(&s, "ContentVersion"), "gone") + num(object(&s, "ContentVersion"), "bin")
                >= 1,
            "ContentVersion: the file should be gone"
        );
    }

    println!("\n4. Restore");
    let mut choices = vec![
        choice("Account", true, true, Some(&[f1])),
        choice("Contact", true, false, None),
        choice("Opportunity", true, false, None),
    ];
    if files {
        choices.extend([
            choice("Attachment", true, false, None),
            choice("ContentVersion", true, false, None),
        ]);
    }
    let done = apply(state, &s, choices).await?;
    let failed: u64 = done["objects"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|o| num(o, "failed"))
        .sum();
    ensure!(failed == 0, "{failed} records failed");

    println!("\n5. Checking the org");
    let back = org
        .query(&format!("SELECT Id FROM Account WHERE Id = '{a}'"), false)
        .await?;
    ensure!(back.len() == 1, "A should be back with its old Id");
    let b_now = org
        .query(
            &format!("SELECT {f1}, {f2} FROM Account WHERE Id = '{b}'"),
            false,
        )
        .await?;
    ensure!(
        b_now.first().map(|r| r[f1] == "222") == Some(true),
        "B's {f1} should be rolled back to 222: {b_now:?}"
    );
    ensure!(
        b_now.first().map(|r| r[f2] == "888") == Some(true),
        "B's {f2} should stay 888: {b_now:?}"
    );
    let cons = org
        .query(&format!("SELECT Id, LastName, AccountId, Email FROM Contact WHERE LastName LIKE '{tag} C%' ORDER BY LastName"), false)
        .await?;
    println!("  contacts now: {cons:?}");
    ensure!(
        cons.iter().any(|r| id(r) == c1),
        "C1 should be back with its old Id"
    );
    let c2_new = cons
        .iter()
        .find(|r| r["LastName"] == format!("{tag} C2"))
        .ok_or("C2 should be inserted again")?;
    ensure!(
        id(c2_new) != c2,
        "C2 can't have its old Id after it was emptied from the Recycle Bin"
    );
    ensure!(c2_new["AccountId"] == a.as_str(), "C2 should point at A");
    ensure!(
        c2_new["Email"] == "c2@example.com",
        "C2 should have its email back"
    );
    // With "Set Audit Fields upon Record Creation" it keeps who made it and when.
    let c2_now = org
        .query(
            &format!(
                "SELECT CreatedDate, CreatedById FROM Contact WHERE Id = '{}'",
                id(c2_new)
            ),
            false,
        )
        .await?
        .first()
        .cloned()
        .unwrap_or_default();
    if object(&s, "Contact")["keepsCreated"] == true {
        ensure!(
            c2_now["CreatedDate"] == c2_made["CreatedDate"]
                && c2_now["CreatedById"] == c2_made["CreatedById"],
            "C2 should keep its Created By and Created Date: was {c2_made}, now {c2_now}"
        );
        println!("  C2 kept its Created By and Created Date");
    } else {
        println!("  audit fields can't be set here, so C2 shows the restore as created");
    }
    let opps = org
        .query(
            &format!("SELECT Id FROM Opportunity WHERE Id = '{opp}'"),
            false,
        )
        .await?;
    ensure!(opps.len() == 1, "O should be back with its old Id");
    if files {
        let atts = org
            .query(
                &format!(
                    "SELECT Id, ParentId, BodyLength FROM Attachment WHERE Name = '{tag}.txt'"
                ),
                false,
            )
            .await?;
        println!("  attachments now: {atts:?}");
        ensure!(
            atts.len() == 1 && atts[0]["ParentId"] == a.as_str(),
            "the attachment should be on A again"
        );
        ensure!(
            num(&atts[0], "BodyLength") == b"attachment from the sfDesk restore test".len() as u64,
            "the attachment's body should be back"
        );
        let cvs = org
            .query(&format!("SELECT Id, ContentDocumentId, ContentSize FROM ContentVersion WHERE Title = '{tag} file' AND IsLatest = true"), false)
            .await?;
        println!("  files now: {cvs:?}");
        ensure!(cvs.len() == 1, "the file should be back");
        let linked = org
            .count(&format!(
                "SELECT COUNT() FROM ContentDocumentLink WHERE LinkedEntityId = '{a}' AND ContentDocumentId = '{}'",
                cvs[0]["ContentDocumentId"].as_str().unwrap_or("")
            ))
            .await?;
        ensure!(linked == 1, "the file should be shared with A again");
    }
    let log = done["log"].as_str().unwrap_or_default();
    ensure!(
        Path::new(log).join("restore.json").is_file(),
        "the log should have restore.json: {log}"
    );
    let contact_log =
        std::fs::read_to_string(Path::new(log).join("Contact.csv")).unwrap_or_default();
    println!("  Contact.csv:\n{contact_log}");
    ensure!(
        contact_log.contains(&c2) && contact_log.contains(&id(c2_new)),
        "the log should map C2's old Id to its new one"
    );

    // 6. A backup of changes, then C1 goes for good, and comes back from the chain.
    crate::restore::status_of(state).ok();
    println!("\n6. Backup of changes, not zipped");
    let plan2 = Plan { zip: false, ..plan };
    let changes = back_up(state, org, &plan2, &objects).await?;
    ensure!(
        changes["kind"] == "changes",
        "the second backup should be of changes, it's {}",
        changes["kind"]
    );
    let changes_folder = changes["folder"].as_str().unwrap_or_default().to_owned();
    org.rest("DELETE", &format!("sobjects/Contact/{c1}"), &json!({}))
        .await?;
    org.apex(&format!(
        "Database.emptyRecycleBin(new List<Id>{{'{c1}'}});"
    ))
    .await?;
    org.rest(
        "PATCH",
        &format!("sobjects/Opportunity/{opp}"),
        &json!({ "Amount": 5 }),
    )
    .await?;
    tokio::time::sleep(Duration::from_secs(3)).await;

    println!("\n7. Compare the backup of changes (with the full one before it)");
    let s = compare(state, org, &changes_folder, &["Contact", "Opportunity"]).await?;
    ensure!(
        s["chain"].as_array().map(Vec::len) == Some(2),
        "the restore should read the full backup and the backup of changes: {}",
        s["chain"]
    );
    ensure!(s["whole"] == true, "a full backup starts the chain");
    ensure!(
        num(object(&s, "Contact"), "gone") + num(object(&s, "Contact"), "bin") >= 1,
        "Contact: C1 should be gone for good"
    );
    ensure!(
        num(object(&s, "Opportunity"), "changed") >= 1,
        "Opportunity: O's amount changed"
    );

    println!("\n8. Restore from it");
    apply(
        state,
        &s,
        vec![
            choice("Contact", true, false, None),
            choice("Opportunity", false, true, None),
        ],
    )
    .await?;
    let cons = org
        .query(
            &format!("SELECT Id, AccountId FROM Contact WHERE LastName = '{tag} C1'"),
            false,
        )
        .await?;
    ensure!(
        cons.len() == 1 && id(&cons[0]) != c1 && cons[0]["AccountId"] == a.as_str(),
        "C1 should be inserted again under A: {cons:?}"
    );
    let o = org
        .query(
            &format!("SELECT Amount FROM Opportunity WHERE Id = '{opp}'"),
            false,
        )
        .await?;
    ensure!(
        o.first().and_then(|r| r["Amount"].as_f64()) == Some(1000.0),
        "O's amount should be 1000 again: {o:?}"
    );
    Ok(())
}

/// Deletes everything the test made, from the Recycle Bin too.
pub(crate) async fn clean_up(org: &Org, stamp: &str) {
    let p = format!("sfDesk e2e {stamp}%");
    let code = format!(
        "String p = '{p}';\n\
         try {{ delete [SELECT Id FROM ContentDocument WHERE Title LIKE :p]; }} catch (Exception e) {{ System.debug(e); }}\n\
         try {{ delete [SELECT Id FROM Opportunity WHERE Name LIKE :p]; }} catch (Exception e) {{ System.debug(e); }}\n\
         try {{ delete [SELECT Id FROM Contact WHERE LastName LIKE :p]; }} catch (Exception e) {{ System.debug(e); }}\n\
         try {{ delete [SELECT Id FROM Account WHERE Name LIKE :p]; }} catch (Exception e) {{ System.debug(e); }}\n\
         List<List<SObject>> bins = new List<List<SObject>>{{\n\
           [SELECT Id FROM Account WHERE Name LIKE :p AND IsDeleted = true ALL ROWS],\n\
           [SELECT Id FROM Contact WHERE LastName LIKE :p AND IsDeleted = true ALL ROWS],\n\
           [SELECT Id FROM Opportunity WHERE Name LIKE :p AND IsDeleted = true ALL ROWS],\n\
           [SELECT Id FROM ContentDocument WHERE Title LIKE :p AND IsDeleted = true ALL ROWS]\n\
         }};\n\
         for (List<SObject> l : bins) {{ if (!l.isEmpty()) {{ try {{ Database.emptyRecycleBin(l); }} catch (Exception e) {{ System.debug(e); }} }} }}"
    );
    if let Err(e) = org.apex(&code).await {
        println!("CLEAN-UP FAILED, delete records named {p} by hand: {e}");
        return;
    }
    // The Apex above only logs a delete the org refused, so look for what's left.
    let mut left = Vec::new();
    for (object, field) in [
        ("ContentDocument", "Title"),
        ("Opportunity", "Name"),
        ("Contact", "LastName"),
        ("Account", "Name"),
    ] {
        let soql = format!("SELECT Id FROM {object} WHERE {field} LIKE '{p}'");
        match org.query(&soql, false).await {
            Ok(r) if r.is_empty() => {}
            Ok(r) => left.push(format!("{} {object}", r.len())),
            Err(e) => left.push(format!("{object} not checked ({e})")),
        }
    }
    if left.is_empty() {
        println!("cleaned up {p}: none left");
    } else {
        println!(
            "CLEAN-UP INCOMPLETE, delete records named {p} by hand: {}",
            left.join(", ")
        );
    }
}

#[test]
#[ignore = "needs a signed-in sandbox: SFDESK_E2E_ORG=<alias> cargo test --lib restore_e2e -- --ignored --nocapture"]
fn backs_up_and_restores_a_sandbox() {
    let Ok(target) = std::env::var("SFDESK_E2E_ORG") else {
        println!("SFDESK_E2E_ORG isn't set; nothing to do.");
        return;
    };
    tauri::async_runtime::block_on(async move {
        let stamp = chrono::Local::now().format("%Y%m%d%H%M%S").to_string();
        let folder: PathBuf = std::env::temp_dir().join(format!("sfdesk-e2e-{stamp}"));
        std::fs::create_dir_all(&folder).unwrap();
        let state = AppState::new(folder.join("app"), Settings::default());
        std::fs::create_dir_all(&state.dir).unwrap();
        let org = Org::sandbox(&state, target).await;

        let backups = folder.join("backups");
        std::fs::create_dir_all(&backups).unwrap();
        let result = scenario(&state, &org, &stamp, &backups).await;
        clean_up(&org, &stamp).await;
        match result {
            Ok(()) => {
                let _ = std::fs::remove_dir_all(&folder);
                println!("\nPASSED");
            }
            Err(e) => panic!("{e}\n(backups kept in {})", folder.display()),
        }
    });
}
