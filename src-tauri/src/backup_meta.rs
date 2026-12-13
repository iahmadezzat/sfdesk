//! A backup's metadata: the org's setup and code, from the Metadata API.
//!
//! `sf project generate manifest --from-org` lists every component the org has
//! (managed packages' own components left out), and `sf project retrieve start
//! --target-metadata-dir` retrieves them in parts of up to 5,000 components (a
//! retrieve takes at most 10,000 files). Components that are written into the
//! same file, like an object and its fields or a workflow and its rules, stay in
//! the same part, so no part overwrites another's file. The parts are merged
//! into the backup's `metadata` folder, with one package.xml for all of them, in
//! the Metadata API's format (deployable as it is).
//!
//! Both commands need a Salesforce project to run in, so they run in a private
//! temporary folder with an empty one.

use crate::backup::{until_stopped, Run};
use crate::commands::{args, R};
use crate::deploy::{manifest_xml, mdapi_root, parse_manifest, retrieve_messages, Item};
use crate::sf::{Sf, SfError};
use serde::Serialize;
use serde_json::Value;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

/// Components in one retrieve.
const PART: usize = 5000;
const LIST_TIME: Duration = Duration::from_secs(40 * 60);
const RETRIEVE_WAIT: &str = "60";
const RETRIEVE_TIME: Duration = Duration::from_secs(65 * 60);
/// Problems the page lists.
const SHOWN_PROBLEMS: usize = 50;

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetaStatus {
    /// waiting, listing, retrieving, done or failed.
    pub state: &'static str,
    pub components: u64,
    pub parts: u64,
    pub parts_done: u64,
    /// Components Salesforce couldn't retrieve, with why.
    pub problems: Vec<String>,
    pub problem_count: u64,
    /// Why the metadata wasn't backed up.
    pub message: Option<String>,
}

/// Types written into their parent's file, by the parent type.
const CHILDREN: &[(&str, &[&str])] = &[
    (
        "CustomObject",
        &[
            "CustomField",
            "ListView",
            "ValidationRule",
            "RecordType",
            "WebLink",
            "CompactLayout",
            "FieldSet",
            "BusinessProcess",
            "SharingReason",
            "Index",
        ],
    ),
    (
        "Workflow",
        &[
            "WorkflowAlert",
            "WorkflowFieldUpdate",
            "WorkflowFlowAction",
            "WorkflowKnowledgePublish",
            "WorkflowOutboundMessage",
            "WorkflowRule",
            "WorkflowSend",
            "WorkflowTask",
        ],
    ),
    (
        "SharingRules",
        &[
            "SharingCriteriaRule",
            "SharingOwnerRule",
            "SharingGuestRule",
            "SharingTerritoryRule",
        ],
    ),
    ("AssignmentRules", &["AssignmentRule"]),
    ("AutoResponseRules", &["AutoResponseRule"]),
    ("EscalationRules", &["EscalationRule"]),
    ("MatchingRules", &["MatchingRule"]),
    ("CustomLabels", &["CustomLabel"]),
    ("Bot", &["BotVersion"]),
];

/// Which file a component ends up in, as far as parts go: components with the
/// same family must be retrieved together.
pub fn family(kind: &str, member: &str) -> String {
    for (parent, children) in CHILDREN {
        if kind == *parent || children.contains(&kind) {
            // Labels all go into one file; the others into their parent's.
            let owner = if *parent == "CustomLabels" {
                ""
            } else if kind == *parent {
                member
            } else {
                member.split('.').next().unwrap_or(member)
            };
            return format!("{parent}:{owner}");
        }
    }
    format!("{kind}:{member}")
}

/// The manifest's components in parts of up to `size`, families kept whole (a
/// family bigger than `size` is a part of its own).
pub fn parts(items: &[Item], size: usize) -> Vec<Vec<Item>> {
    // Families in the order they first appear.
    let mut order: Vec<String> = Vec::new();
    let mut members: std::collections::HashMap<String, Vec<(String, String)>> =
        std::collections::HashMap::new();
    for it in items {
        for m in &it.members {
            let f = family(&it.kind, m);
            let list = members.entry(f.clone()).or_insert_with(|| {
                order.push(f.clone());
                Vec::new()
            });
            list.push((it.kind.clone(), m.clone()));
        }
    }
    let mut out: Vec<Vec<(String, String)>> = Vec::new();
    let mut current: Vec<(String, String)> = Vec::new();
    for f in order {
        let list = members.remove(&f).unwrap_or_default();
        if !current.is_empty() && current.len() + list.len() > size {
            out.push(std::mem::take(&mut current));
        }
        current.extend(list);
    }
    if !current.is_empty() {
        out.push(current);
    }
    out.into_iter()
        .map(|part| {
            let mut by_kind: Vec<Item> = Vec::new();
            for (kind, m) in part {
                match by_kind.iter_mut().find(|i| i.kind == kind) {
                    Some(i) => i.members.push(m),
                    None => by_kind.push(Item {
                        kind,
                        members: vec![m],
                    }),
                }
            }
            by_kind
        })
        .collect()
}

/// Moves everything in `from` into `to`, folders merged, except the top
/// package.xml. Returns the files moved.
pub fn merge_into(from: &Path, to: &Path, top: bool) -> std::io::Result<u64> {
    std::fs::create_dir_all(to)?;
    let mut n = 0;
    for e in std::fs::read_dir(from)?.flatten() {
        let name = e.file_name();
        if top && name == "package.xml" {
            continue;
        }
        let dest = to.join(&name);
        if e.file_type()?.is_dir() {
            n += merge_into(&e.path(), &dest, false)?;
        } else {
            if std::fs::rename(e.path(), &dest).is_err() {
                std::fs::copy(e.path(), &dest)?;
            }
            n += 1;
        }
    }
    Ok(n)
}

/// An empty Salesforce project for the two commands to run in.
fn project(dir: &Path, api: &str) -> std::io::Result<()> {
    std::fs::create_dir_all(dir.join("force-app"))?;
    let v = api.trim_start_matches('v');
    std::fs::write(
        dir.join("sfdx-project.json"),
        format!(
            "{{\"packageDirectories\":[{{\"path\":\"force-app\",\"default\":true}}],\"sourceApiVersion\":\"{v}\"}}"
        ),
    )
}

/// Backs up the org's metadata into the backup's `metadata` folder.
pub async fn back_up_metadata(
    run: &Arc<Run>,
    sf: &Sf,
    target: &str,
    api_version: &str,
    root: &Path,
    tmp: &Path,
) -> R<()> {
    let set = |f: &dyn Fn(&mut MetaStatus)| run.update(|s| f(&mut s.metadata));
    set(&|m| m.state = "listing");
    project(tmp, api_version)?;
    let mut stop = run.stop.subscribe();

    let listed = tmp.join("listed");
    let a = args(&[
        "project",
        "generate",
        "manifest",
        "--from-org",
        target,
        "--output-dir",
        &listed.to_string_lossy(),
        "--name",
        "package.xml",
        "--json",
    ]);
    until_stopped(&mut stop, sf.run_data_in(&a, tmp, LIST_TIME)).await?;
    let text = std::fs::read_to_string(listed.join("package.xml"))
        .map_err(|_| SfError::Invalid("sf didn't list the org's metadata.".into()))?;
    let manifest = parse_manifest(&text)?;
    let all = parts(&manifest.items, PART);
    let components: u64 = manifest.items.iter().map(|i| i.members.len() as u64).sum();
    set(&|m| {
        m.state = "retrieving";
        m.components = components;
        m.parts = all.len() as u64;
    });

    let dest = root.join("metadata");
    std::fs::create_dir_all(&dest)
        .map_err(|e| SfError::Invalid(format!("{}: {e}", crate::backup::DISK)))?;
    for (i, part) in all.iter().enumerate() {
        let file = tmp.join(format!("part-{i}.xml"));
        std::fs::write(&file, manifest_xml(part, manifest.version.as_deref()))?;
        let md = tmp.join(format!("md-{i}"));
        let a = args(&[
            "project",
            "retrieve",
            "start",
            "--manifest",
            &file.to_string_lossy(),
            "--target-metadata-dir",
            &md.to_string_lossy(),
            "--unzip",
            "--target-org",
            target,
            "--wait",
            RETRIEVE_WAIT,
            "--json",
        ]);
        let raw = until_stopped(&mut stop, sf.run_raw_in(&a, tmp, RETRIEVE_TIME)).await?;
        let result = raw.json.as_ref().and_then(|j| j.get("result"));
        if !raw.ok && !result.is_some_and(|r| r.get("status").is_some()) {
            return Err(raw.error());
        }
        let problems = result.map(retrieve_messages).unwrap_or_default();
        if let Some(src) = mdapi_root(&md) {
            merge_into(&src, &dest, true)
                .map_err(|e| SfError::Invalid(format!("{}: {e}", crate::backup::DISK)))?;
        }
        let _ = std::fs::remove_dir_all(&md);
        run.update(|s| {
            let m = &mut s.metadata;
            m.parts_done += 1;
            m.problem_count += problems.len() as u64;
            for p in problems.iter() {
                if m.problems.len() < SHOWN_PROBLEMS {
                    m.problems.push(p.clone());
                }
            }
        });
    }
    std::fs::write(
        dest.join("package.xml"),
        manifest_xml(&manifest.items, manifest.version.as_deref()),
    )
    .map_err(|e| SfError::Invalid(format!("{}: {e}", crate::backup::DISK)))?;
    set(&|m| m.state = "done");
    Ok(())
}

/// The metadata's part of backup.json.
pub fn meta_json(m: &MetaStatus) -> Value {
    serde_json::json!({
        "folder": "metadata",
        "state": m.state,
        "components": m.components,
        "problems": m.problem_count,
        "problem": m.message,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(kind: &str, members: &[&str]) -> Item {
        Item {
            kind: kind.into(),
            members: members.iter().map(|m| m.to_string()).collect(),
        }
    }

    #[test]
    fn keeps_shared_files_together() {
        assert_eq!(family("CustomObject", "Account"), "CustomObject:Account");
        assert_eq!(
            family("CustomField", "Account.Tier__c"),
            "CustomObject:Account"
        );
        assert_eq!(family("WorkflowRule", "Case.Escalate"), "Workflow:Case");
        assert_eq!(family("CustomLabel", "Greeting"), "CustomLabels:");
        assert_eq!(family("CustomLabels", "CustomLabels"), "CustomLabels:");
        assert_eq!(family("ApexClass", "Foo"), "ApexClass:Foo");
    }

    #[test]
    fn splits_the_manifest_into_parts() {
        let items = vec![
            item("ApexClass", &["A", "B", "C"]),
            item("CustomObject", &["Account"]),
            item(
                "CustomField",
                &["Account.X__c", "Account.Y__c", "Contact.Z__c"],
            ),
        ];
        let p = parts(&items, 3);
        // A, B, C; then Account with its two fields; then Contact's field.
        assert_eq!(p.len(), 3);
        assert_eq!(p[0], vec![item("ApexClass", &["A", "B", "C"])]);
        assert_eq!(
            p[1],
            vec![
                item("CustomObject", &["Account"]),
                item("CustomField", &["Account.X__c", "Account.Y__c"])
            ]
        );
        assert_eq!(p[2], vec![item("CustomField", &["Contact.Z__c"])]);
        // A family bigger than a part stays whole.
        let big = vec![
            item("CustomObject", &["Account"]),
            item("CustomField", &["Account.A", "Account.B", "Account.C"]),
        ];
        assert_eq!(parts(&big, 2).len(), 1);
        assert!(parts(&[], 5).is_empty());
    }

    #[test]
    fn merges_parts() {
        let dir = crate::dataio::private_dir("meta-test").unwrap();
        let a = dir.join("a");
        std::fs::create_dir_all(a.join("classes")).unwrap();
        std::fs::write(a.join("package.xml"), "<Package/>").unwrap();
        std::fs::write(a.join("classes").join("A.cls"), "class A {}").unwrap();
        let b = dir.join("b");
        std::fs::create_dir_all(b.join("classes")).unwrap();
        std::fs::write(b.join("classes").join("B.cls"), "class B {}").unwrap();
        let out = dir.join("out");
        assert_eq!(merge_into(&a, &out, true).unwrap(), 1);
        assert_eq!(merge_into(&b, &out, true).unwrap(), 1);
        assert!(out.join("classes").join("A.cls").is_file());
        assert!(out.join("classes").join("B.cls").is_file());
        assert!(!out.join("package.xml").exists());
        project(&dir.join("p"), "v68.0").unwrap();
        let p = std::fs::read_to_string(dir.join("p").join("sfdx-project.json")).unwrap();
        assert!(p.contains("\"sourceApiVersion\":\"68.0\""));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
