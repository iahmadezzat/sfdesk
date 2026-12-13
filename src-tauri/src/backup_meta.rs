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
//! A retrieved profile (or permission set, or translation) only holds what it
//! says about the other components in the same retrieve. So when there's more
//! than one part, those go into every part, and their files from each part are
//! merged into one.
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

/// Types whose retrieved files only cover the components retrieved with them.
const IN_EVERY_PART: &[&str] = &[
    "Profile",
    "PermissionSet",
    "Translations",
    "CustomObjectTranslation",
];

/// The files of those types, by extension: merged instead of replaced.
const MERGED_FILES: &[&str] = &[
    "profile",
    "permissionset",
    "translation",
    "objectTranslation",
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
    let total: usize = items.iter().map(|i| i.members.len()).sum();
    if total > size {
        let (every, rest): (Vec<Item>, Vec<Item>) = items
            .iter()
            .cloned()
            .partition(|i| IN_EVERY_PART.contains(&i.kind.as_str()));
        if !every.is_empty() {
            let mut out = split(&rest, size);
            if out.is_empty() {
                out.push(Vec::new());
            }
            for part in out.iter_mut() {
                part.extend(every.iter().cloned());
            }
            return out;
        }
    }
    split(items, size)
}

fn split(items: &[Item], size: usize) -> Vec<Vec<Item>> {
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
            let merged = MERGED_FILES
                .iter()
                .any(|x| dest.extension().is_some_and(|d| d == *x));
            if merged && dest.is_file() {
                let (old, new) = (
                    std::fs::read_to_string(&dest)?,
                    std::fs::read_to_string(e.path())?,
                );
                if let Some(both) = merge_xml(&old, &new) {
                    std::fs::write(&dest, both)?;
                    continue;
                }
            }
            if std::fs::rename(e.path(), &dest).is_err() {
                std::fs::copy(e.path(), &dest)?;
            }
            n += 1;
        }
    }
    Ok(n)
}

/// A file's head, its top-level elements (tag and text), and its tail.
type Elements = (String, Vec<(String, String)>, String);

/// A Metadata API file split into what comes before its elements, its top-level
/// elements (tag and text), and what comes after. None when it isn't laid out
/// the way the Metadata API writes files.
fn elements(xml: &str) -> Option<Elements> {
    let lines: Vec<&str> = xml.lines().collect();
    let tag = |t: &str| -> String {
        t.trim_start_matches('<')
            .chars()
            .take_while(|c| !c.is_whitespace() && *c != '>' && *c != '/')
            .collect()
    };
    let root = lines.iter().position(|l| {
        let t = l.trim_start();
        t.starts_with('<') && !t.starts_with("<?") && !t.starts_with("<!--")
    })?;
    let name = tag(lines[root].trim_start());
    let close = lines
        .iter()
        .rposition(|l| l.trim() == format!("</{name}>"))?;
    if close <= root {
        return None;
    }
    let mut out = Vec::new();
    let mut i = root + 1;
    while i < close {
        let line = lines[i];
        let t = line.trim_start();
        if t.is_empty() {
            i += 1;
            continue;
        }
        if !t.starts_with('<') || t.starts_with("</") {
            return None;
        }
        let el = tag(t);
        if t.ends_with("/>") || t.contains(&format!("</{el}>")) {
            out.push((el, line.to_owned()));
            i += 1;
            continue;
        }
        let end = format!("{}</{el}>", &line[..line.len() - t.len()]);
        let j = (i + 1..close).find(|&j| lines[j].trim_end() == end)?;
        out.push((el, lines[i..=j].join("\n")));
        i = j + 1;
    }
    Some((lines[..=root].join("\n"), out, lines[close..].join("\n")))
}

/// One file from two retrieves of the same profile (or permission set, or
/// translation): every element of both, once, in the order Salesforce writes
/// them. None when either isn't laid out as expected.
pub fn merge_xml(old: &str, new: &str) -> Option<String> {
    let (head, a, tail) = elements(old)?;
    let (_, b, _) = elements(new)?;
    // Tags in Salesforce's order: the first file's, with the second's new ones
    // after the tag they follow there.
    let mut order: Vec<String> = Vec::new();
    for (t, _) in &a {
        if !order.contains(t) {
            order.push(t.clone());
        }
    }
    let mut after: Option<usize> = None;
    for (t, _) in &b {
        match order.iter().position(|o| o == t) {
            Some(i) => after = Some(i),
            None => {
                let at = after.map_or(0, |i| i + 1);
                order.insert(at, t.clone());
                after = Some(at);
            }
        }
    }
    let mut seen = std::collections::HashSet::new();
    let mut body = Vec::new();
    for t in &order {
        for (_, text) in a.iter().chain(b.iter()).filter(|(x, _)| x == t) {
            if seen.insert(text.clone()) {
                body.push(text.clone());
            }
        }
    }
    Some(format!("{head}\n{}\n{tail}\n", body.join("\n")))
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
        // Profiles go into every part when there's more than one.
        let with_profiles = vec![
            item("ApexClass", &["A", "B", "C"]),
            item("Profile", &["Admin", "Standard"]),
            item("CustomField", &["Contact.Z__c"]),
        ];
        let p = parts(&with_profiles, 3);
        assert_eq!(p.len(), 2);
        for part in &p {
            assert!(part.contains(&item("Profile", &["Admin", "Standard"])));
        }
        assert_eq!(p[1][0], item("CustomField", &["Contact.Z__c"]));
        // One part is left as it is.
        assert_eq!(parts(&with_profiles, 10).len(), 1);
        assert_eq!(parts(&with_profiles, 10)[0], with_profiles);
    }

    #[test]
    fn merges_a_profile_from_two_parts() {
        let one = r#"<?xml version="1.0" encoding="UTF-8"?>
<Profile xmlns="http://soap.sforce.com/2006/04/metadata">
    <classAccesses>
        <apexClass>A</apexClass>
        <enabled>true</enabled>
    </classAccesses>
    <custom>false</custom>
    <userLicense>Salesforce</userLicense>
    <userPermissions>
        <enabled>true</enabled>
        <name>ApiEnabled</name>
    </userPermissions>
</Profile>
"#;
        let two = r#"<?xml version="1.0" encoding="UTF-8"?>
<Profile xmlns="http://soap.sforce.com/2006/04/metadata">
    <custom>false</custom>
    <fieldPermissions>
        <editable>true</editable>
        <field>Contact.Z__c</field>
        <readable>true</readable>
    </fieldPermissions>
    <userLicense>Salesforce</userLicense>
    <userPermissions>
        <enabled>true</enabled>
        <name>ApiEnabled</name>
    </userPermissions>
</Profile>
"#;
        let m = merge_xml(one, two).unwrap();
        assert_eq!(
            m,
            r#"<?xml version="1.0" encoding="UTF-8"?>
<Profile xmlns="http://soap.sforce.com/2006/04/metadata">
    <classAccesses>
        <apexClass>A</apexClass>
        <enabled>true</enabled>
    </classAccesses>
    <custom>false</custom>
    <fieldPermissions>
        <editable>true</editable>
        <field>Contact.Z__c</field>
        <readable>true</readable>
    </fieldPermissions>
    <userLicense>Salesforce</userLicense>
    <userPermissions>
        <enabled>true</enabled>
        <name>ApiEnabled</name>
    </userPermissions>
</Profile>
"#
        );
        assert!(merge_xml("not xml", two).is_none());
        // Through merge_into: the second part's file is merged, not replaced.
        let dir = crate::dataio::private_dir("meta-merge").unwrap();
        for (n, text) in [("a", one), ("b", two)] {
            std::fs::create_dir_all(dir.join(n).join("profiles")).unwrap();
            std::fs::write(dir.join(n).join("profiles").join("Admin.profile"), text).unwrap();
        }
        let out = dir.join("out");
        merge_into(&dir.join("a"), &out, true).unwrap();
        merge_into(&dir.join("b"), &out, true).unwrap();
        assert_eq!(
            std::fs::read_to_string(out.join("profiles").join("Admin.profile")).unwrap(),
            m
        );
        let _ = std::fs::remove_dir_all(&dir);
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
