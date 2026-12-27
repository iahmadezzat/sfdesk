//! The rules of a copy between two orgs that don't need an org to work out: which
//! records in the target are the same as ones in the source, what goes into a new
//! record, where its lookups point, and the order objects are copied in. The job
//! that reads and writes is in `orgcopy`.

use crate::backup::is_id;
use crate::restore::{key, stamp, usable, FieldMeta, Meta};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};

/// A record as Salesforce's REST API gives it, without its empty fields.
pub type Rec = Map<String, Value>;

/// Records that are part of an org's setup. They're never copied: a lookup to one
/// points at the target's own, found by Id (a sandbox keeps production's), or by
/// these fields when the Id isn't there. The last field has to have a value.
pub const SETUP: &[(&str, &[&str])] = &[
    ("User", &["Username"]),
    ("Group", &["Type", "DeveloperName"]),
    (
        "RecordType",
        &["SobjectType", "NamespacePrefix", "DeveloperName"],
    ),
    ("Profile", &["Name"]),
    ("UserRole", &["DeveloperName"]),
    ("BusinessHours", &["Name"]),
    ("EmailTemplate", &["NamespacePrefix", "DeveloperName"]),
    ("Folder", &["Type", "DeveloperName"]),
    ("Network", &["Name"]),
    ("PermissionSet", &["NamespacePrefix", "Name"]),
];

/// Files and the records around them: they need their contents copied too, which
/// sfDesk doesn't do yet.
const FILES: &[&str] = &[
    "Attachment",
    "ContentAsset",
    "ContentDistribution",
    "ContentDocument",
    "ContentDocumentLink",
    "ContentFolder",
    "ContentNote",
    "ContentVersion",
    "ContentWorkspace",
    "Document",
];

/// The fields a setup object is matched by, when it is one.
pub fn setup_keys(object: &str) -> Option<&'static [&'static str]> {
    SETUP.iter().find(|(o, _)| *o == object).map(|(_, k)| *k)
}

/// Whether an object's records can be copied at all, by its name.
pub fn copied(object: &str) -> bool {
    setup_keys(object).is_none()
        && object != "Organization"
        && !FILES.contains(&object)
        && !["__mdt", "__e", "__x", "__b", "ChangeEvent"]
            .iter()
            .any(|end| object.ends_with(end))
}

pub fn text<'a>(rec: &'a Rec, field: &str) -> Option<&'a str> {
    rec.get(field)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
}

pub fn truthy(rec: &Rec, field: &str) -> bool {
    rec.get(field).and_then(Value::as_bool).unwrap_or(false)
}

pub fn id_of(rec: &Rec) -> &str {
    text(rec, "Id").unwrap_or("")
}

// ---------------------------------------------------------------------------
// The same record in both orgs
// ---------------------------------------------------------------------------

/// Whether two records with the same Id are the same record: a sandbox keeps
/// production's Id and Created Date for what was copied into it. The name is
/// enough too, and an object with neither has only its Id to go by.
pub fn same_record(a: &Rec, b: &Rec) -> bool {
    let dates = (text(a, "CreatedDate"), text(b, "CreatedDate"));
    let names = (text(a, "Name"), text(b, "Name"));
    match (dates, names) {
        ((Some(x), Some(y)), _) if x == y => true,
        ((Some(x), Some(y)), _) if stamp(x).is_some() && stamp(x) == stamp(y) => true,
        (_, (Some(x), Some(y))) => x == y,
        ((None, _) | (_, None), (None, _) | (_, None)) => true,
        _ => false,
    }
}

/// The username production knows a user by: a sandbox adds ".<sandbox>" to it.
fn username_base(username: &str, sandbox: bool) -> String {
    let u = username.to_lowercase();
    if !sandbox {
        return u;
    }
    match (u.rfind('.'), u.find('@')) {
        (Some(dot), Some(at)) if dot > at => u[..dot].to_owned(),
        _ => u,
    }
}

/// Whether two usernames are the same person's: the same, or the same once the
/// part each sandbox adds is taken off.
pub fn same_username(from: &str, from_sandbox: bool, to: &str, to_sandbox: bool) -> bool {
    from.eq_ignore_ascii_case(to)
        || username_base(from, from_sandbox) == username_base(to, to_sandbox)
}

/// SOQL that finds the target's users who could be `usernames`.
pub fn username_condition(usernames: &[String], from_sandbox: bool, to_sandbox: bool) -> String {
    let mut parts = Vec::new();
    for u in usernames {
        let base = username_base(u, from_sandbox);
        parts.push(format!("Username = '{}'", escape(u)));
        parts.push(format!("Username = '{}'", escape(&base)));
        if to_sandbox {
            parts.push(format!("Username LIKE '{}.%'", escape_like(&base)));
        }
    }
    parts.dedup();
    parts.join(" OR ")
}

/// Text inside a SOQL string.
pub fn escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '\'' => out.push_str("\\'"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c => out.push(c),
        }
    }
    out
}

/// Text inside a SOQL LIKE pattern, where _ and % would stand for anything.
fn escape_like(s: &str) -> String {
    escape(s).replace('%', "\\%").replace('_', "\\_")
}

pub fn quoted<'a>(values: impl IntoIterator<Item = &'a str>) -> String {
    values
        .into_iter()
        .map(|v| format!("'{}'", escape(v)))
        .collect::<Vec<_>>()
        .join(",")
}

/// A record's values in `fields`, lower-cased, to match records by. None when the
/// last one, the name, is empty.
pub fn key_of(rec: &Rec, fields: &[&str]) -> Option<Vec<String>> {
    let named = rec.get(*fields.last()?)?;
    if named.is_null() || named.as_str() == Some("") {
        return None;
    }
    Some(
        fields
            .iter()
            .map(|f| match rec.get(*f) {
                None | Some(Value::Null) => String::new(),
                Some(Value::String(s)) => s.to_lowercase(),
                // 7 and 7.0 are one number.
                Some(v) => v.as_f64().map_or_else(|| v.to_string(), |n| n.to_string()),
            })
            .collect(),
    )
}

/// Source records matched to target ones with the same values in `fields`: the
/// source's Id (15 characters) and the target's. Values that several records of
/// one org share match nothing, as there's no telling which one is meant.
pub fn match_by(from: &[&Rec], to: &[Rec], fields: &[&str]) -> Vec<(String, String)> {
    let mut times: HashMap<Vec<String>, usize> = HashMap::new();
    for k in from.iter().filter_map(|f| key_of(f, fields)) {
        *times.entry(k).or_default() += 1;
    }
    let mut have: HashMap<Vec<String>, Option<&str>> = HashMap::new();
    for t in to {
        if let Some(k) = key_of(t, fields) {
            have.entry(k)
                .and_modify(|v| {
                    if *v != Some(id_of(t)) {
                        *v = None;
                    }
                })
                .or_insert(Some(id_of(t)));
        }
    }
    from.iter()
        .filter_map(|f| {
            let k = key_of(f, fields)?;
            let id = (*have.get(&k)?)?;
            (times.get(&k) == Some(&1)).then(|| (key(id_of(f)).to_owned(), id.to_owned()))
        })
        .collect()
}

/// Fields whose value says which record it is, and whether Salesforce keeps it
/// unique in both orgs. An external ID doesn't have to be: several records can
/// share a region's code. Numbers Salesforce hands out itself differ between orgs.
pub fn identity_fields(from: &Meta, to: &Meta) -> Vec<(String, bool)> {
    let ok = |f: &FieldMeta| {
        (f.unique || f.external_id)
            && !f.auto_number
            && !f.calculated
            && matches!(
                f.kind.as_str(),
                "string" | "email" | "phone" | "url" | "double" | "int"
            )
    };
    let mut out: Vec<(bool, String)> = from
        .fields
        .iter()
        .filter_map(|(n, f)| {
            let t = to.fields.get(n).filter(|t| ok(f) && ok(t))?;
            Some((!(f.unique && t.unique), n.clone()))
        })
        .collect();
    // Unique ones first: they can't match two records.
    out.sort();
    out.into_iter().map(|(shared, n)| (n, !shared)).collect()
}

// ---------------------------------------------------------------------------
// Fields
// ---------------------------------------------------------------------------

/// Fields read besides the ones that are copied, when the object has them.
const READ_TOO: &[&str] = &[
    "Id",
    "Name",
    "CreatedDate",
    "IsDeleted",
    "IsPersonAccount",
    "PersonContactId",
    "IsStandard",
    "IsDirect",
    "Status",
    "StatusCode",
    "CurrencyIsoCode",
    "Pricebook2Id",
    "Product2Id",
];

/// Which of an object's fields are copied, which are read, and which of the
/// source's the target can't take.
pub struct Fields {
    pub write: Vec<String>,
    pub read: Vec<String>,
    /// Labels of custom fields with data the target has no place for: it doesn't
    /// have them, the user can't edit them, or they're encrypted (Salesforce
    /// gives out only a mask of those).
    pub missing: Vec<String>,
}

pub fn fields(from: &Meta, to: &Meta) -> Fields {
    let mut write = Vec::new();
    let mut missing = Vec::new();
    for (name, f) in &from.fields {
        if !usable(f, name) || f.auto_number {
            continue;
        }
        let there = to
            .fields
            .get(name)
            .is_some_and(|t| usable(t, name) && (t.createable || t.updateable));
        if there && f.kind != "encryptedstring" {
            write.push(name.clone());
        } else if name.ends_with("__c") && (f.createable || f.updateable) {
            missing.push(if f.label.is_empty() {
                name.clone()
            } else {
                f.label.clone()
            });
        }
    }
    write.sort();
    missing.sort();
    let mut read = write.clone();
    for f in READ_TOO {
        if from.fields.contains_key(*f) && !read.iter().any(|r| r == f) {
            read.push((*f).to_owned());
        }
    }
    Fields {
        write,
        read,
        missing,
    }
}

/// Whether two values are the same value of a field of type `kind`.
pub fn same(kind: &str, a: &Value, b: Option<&Value>) -> bool {
    let Some(b) = b else { return false };
    if a == b {
        return true;
    }
    if let (Some(x), Some(y)) = (a.as_f64(), b.as_f64()) {
        return (x - y).abs() < 1e-9;
    }
    match (kind, a.as_str(), b.as_str()) {
        ("reference", Some(x), Some(y)) => key(x) == key(y),
        ("datetime", Some(x), Some(y)) => {
            matches!((stamp(x), stamp(y)), (Some(x), Some(y)) if x == y)
        }
        // Salesforce stores text with \n line breaks however it was sent.
        (_, Some(x), Some(y)) => x.replace("\r\n", "\n") == y.replace("\r\n", "\n"),
        _ => false,
    }
}

/// What happens to email addresses.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Emails {
    #[default]
    Keep,
    /// ".invalid" goes on the end, as Salesforce does to a sandbox's users, so
    /// mail to that address can't arrive. Only email fields: addresses in text
    /// stay, and so do the target's deliverability, automation and integrations.
    Off,
    /// Takes that ".invalid" off again, for records on their way to production.
    On,
}

const INVALID: &str = ".invalid";
/// After a record's Id, the address of one whose own is too long for ".invalid".
const STAND_IN: &str = "@example.invalid";
/// Longest email address Salesforce stores.
const EMAIL_LENGTH: usize = 80;

/// The address to write for `value`. None for one that stands in for an address
/// too long to switch off: the real one is only in the org it came from.
pub fn email(mode: Emails, value: &str, id: &str) -> Option<String> {
    Some(match mode {
        Emails::Keep => value.to_owned(),
        Emails::On if stands_in(value) => return None,
        Emails::On => value.strip_suffix(INVALID).unwrap_or(value).to_owned(),
        Emails::Off if value.ends_with(INVALID) => value.to_owned(),
        Emails::Off if value.len() + INVALID.len() > EMAIL_LENGTH => {
            format!("{}{STAND_IN}", id.to_lowercase())
        }
        Emails::Off => format!("{value}{INVALID}"),
    })
}

fn stands_in(value: &str) -> bool {
    value.strip_suffix(STAND_IN).is_some_and(is_id)
}

// ---------------------------------------------------------------------------
// Objects with rules of their own
// ---------------------------------------------------------------------------

/// Why a record isn't sent itself: Salesforce makes it when another one goes in.
pub fn made_by_salesforce(object: &str, rec: &Rec) -> Option<&'static str> {
    match object {
        "Contact" if truthy(rec, "IsPersonAccount") => Some("come with their person accounts"),
        "AccountContactRelation" if truthy(rec, "IsDirect") => Some("come with their contacts"),
        _ => None,
    }
}

/// Fields Salesforce refuses next to others, or works out itself. `with` is the
/// objects in the copy.
pub fn left_out(object: &str, field: &str, rec: &Rec, with: &HashSet<String>) -> bool {
    match object {
        "Account" if rec.contains_key("IsPersonAccount") => {
            if truthy(rec, "IsPersonAccount") {
                field == "Name"
            } else {
                field.starts_with("Person")
                    || field.ends_with("__pc")
                    || matches!(
                        field,
                        "FirstName" | "LastName" | "MiddleName" | "Suffix" | "Salutation"
                    )
            }
        }
        // One price or the other, and the price book entry says the product.
        "OpportunityLineItem" | "QuoteLineItem" | "OrderItem" => match field {
            "TotalPrice" => rec.contains_key("UnitPrice"),
            "Product2Id" => rec.contains_key("PricebookEntryId"),
            _ => false,
        },
        // Setting it makes a contact role, which is copied itself when picked.
        "Opportunity" => field == "ContactId" && with.contains("OpportunityContactRole"),
        // A series would make its other events again.
        "Task" | "Event" => field.starts_with("Recurrence") || field.starts_with("IsRecurrence"),
        "Order" | "Contract" => matches!(field, "StatusCode" | "ActivatedDate" | "ActivatedById"),
        _ => false,
    }
}

/// Whether a price book entry has the standard price, whatever that is in its org.
pub fn follows_standard(object: &str, rec: &Rec) -> bool {
    object == "PricebookEntry" && truthy(rec, "UseStandardPrice")
}

/// Orders and contracts go in as drafts, since Salesforce adds nothing to an
/// activated one. Gives the status to set once everything is in.
pub fn status_after(object: &str, rec: &Rec) -> Option<String> {
    if !matches!(object, "Order" | "Contract") {
        return None;
    }
    let code = text(rec, "StatusCode")?;
    let status = text(rec, "Status")?;
    (!code.eq_ignore_ascii_case("Draft")).then(|| status.to_owned())
}

// ---------------------------------------------------------------------------
// Records and where their lookups point
// ---------------------------------------------------------------------------

/// Where records of the source are in the target.
#[derive(Default)]
pub struct Ids {
    /// Source Id (15 characters) → the target record's Id.
    pub known: HashMap<String, String>,
    /// Records of the copy that aren't in yet.
    pub pending: HashSet<String>,
    /// Users who can't own records in the target: they aren't active there.
    pub inactive: HashSet<String>,
}

pub enum To {
    Id(String),
    /// It's part of the copy, and not in yet.
    Later,
    Missing,
}

impl Ids {
    pub fn find(&self, id: &str) -> To {
        let k = key(id);
        if let Some(to) = self.known.get(k) {
            To::Id(to.clone())
        } else if self.pending.contains(k) {
            To::Later
        } else {
            To::Missing
        }
    }
}

/// How records are written: what happens to emails, and the objects copied.
#[derive(Default)]
pub struct Rules {
    pub emails: Emails,
    pub with: HashSet<String>,
    /// What the target calls a draft Order or Contract, by object. "Draft" when it
    /// didn't say: the names can be changed, and follow the org's language.
    pub drafts: HashMap<String, String>,
}

/// A new record, ready to insert.
#[derive(Debug)]
pub struct New {
    pub rec: Rec,
    /// Lookups to records that aren't in yet: the field, and the source Id.
    pub later: Vec<(String, String)>,
    /// Lookups left blank: the target has no such record.
    pub blank: Vec<String>,
}

/// Whether a lookup's field names who owns the record. Salesforce makes the
/// person copying the owner when it's left out.
pub fn is_owner(field: &str) -> bool {
    field == "OwnerId"
}

/// Whether Salesforce fills a lookup in itself when it's left out, with the person
/// copying, however the field says it's required.
pub fn filled_in(field: &str) -> bool {
    is_owner(field) || matches!(field, "CreatedById" | "LastModifiedById")
}

/// What to call a lookup: Salesforce labels its own "Account ID".
pub fn lookup_label<'a>(name: &'a str, f: &'a FieldMeta) -> &'a str {
    let label = f.label.strip_suffix(" ID").unwrap_or(&f.label);
    if label.is_empty() {
        name
    } else {
        label
    }
}

/// The record to insert for `rec`, or why it can't be.
pub fn new_record(
    object: &str,
    to: &Meta,
    write: &[String],
    rec: &Rec,
    ids: &Ids,
    rules: &Rules,
) -> Result<New, String> {
    let mut out = Rec::new();
    out.insert("attributes".into(), json!({ "type": object }));
    let (mut later, mut blank) = (Vec::new(), Vec::new());
    for name in write {
        let (Some(f), Some(v)) = (to.fields.get(name), rec.get(name)) else {
            continue;
        };
        if !f.createable || v.is_null() || left_out(object, name, rec, &rules.with) {
            continue;
        }
        if name == "Status" && status_after(object, rec).is_some() {
            let draft = rules.drafts.get(object).map_or("Draft", String::as_str);
            out.insert(name.clone(), json!(draft));
            continue;
        }
        if f.kind == "reference" {
            let Some(id) = v.as_str().filter(|v| is_id(v)) else {
                continue;
            };
            if is_owner(name) && ids.inactive.contains(key(id)) {
                blank.push(name.clone());
                continue;
            }
            let label = lookup_label(name, f);
            match ids.find(id) {
                To::Id(id) => {
                    out.insert(name.clone(), Value::String(id));
                }
                To::Later if f.nillable => later.push((name.clone(), id.to_owned())),
                To::Later => {
                    return Err(format!(
                        "It needs its {label} first, and that record needs this one."
                    ))
                }
                To::Missing if f.nillable || filled_in(name) => blank.push(name.clone()),
                To::Missing => {
                    return Err(format!(
                        "It needs its {label}, and that record isn't in the target."
                    ))
                }
            }
            continue;
        }
        if let Some(v) = value(f, v, id_of(rec), rules) {
            out.insert(name.clone(), v);
        }
    }
    Ok(New {
        rec: out,
        later,
        blank,
    })
}

/// What to write in a field for the source's value, when there's anything to.
fn value(f: &FieldMeta, v: &Value, id: &str, rules: &Rules) -> Option<Value> {
    match v.as_str() {
        Some(s) if f.kind == "email" => email(rules.emails, s, id).map(Value::String),
        _ => Some(v.clone()),
    }
}

/// The fields of a record already in the target that hold something else there.
/// Empty fields don't count: updating never clears a value. A lookup to a record
/// that isn't in the target doesn't either, since there's nothing to point it at.
/// Nor does the owner: sandbox records often belong to whoever copied them, which
/// is no reason to hand production's over.
pub fn differences(
    object: &str,
    to: &Meta,
    write: &[String],
    rec: &Rec,
    there: &Rec,
    ids: &Ids,
    rules: &Rules,
) -> Vec<String> {
    // A person account's contact has its account's values.
    if object == "Contact" && truthy(rec, "IsPersonAccount") {
        return Vec::new();
    }
    write
        .iter()
        .filter(|name| {
            let (Some(f), Some(v)) = (to.fields.get(*name), rec.get(*name)) else {
                return false;
            };
            if !f.updateable
                || v.is_null()
                || is_owner(name)
                || left_out(object, name, rec, &rules.with)
                || (*name == "UnitPrice" && follows_standard(object, rec))
            {
                return false;
            }
            if f.kind == "reference" {
                let Some(id) = v.as_str().filter(|v| is_id(v)) else {
                    return false;
                };
                return match ids.find(id) {
                    To::Id(id) => !same("reference", &Value::String(id), there.get(*name)),
                    To::Later => true,
                    To::Missing => false,
                };
            }
            // An address already there, either way, stays as it is.
            if f.kind == "email" && same(&f.kind, v, there.get(*name)) {
                return false;
            }
            value(f, v, id_of(rec), rules).is_some_and(|v| !same(&f.kind, &v, there.get(*name)))
        })
        .cloned()
        .collect()
}

/// The update for a record already in the target, in the fields that differ.
/// None when nothing is left to send.
pub fn changed_record(
    object: &str,
    to: &Meta,
    differ: &[String],
    rec: &Rec,
    target_id: &str,
    ids: &Ids,
    rules: &Rules,
) -> Option<Rec> {
    let mut out = Rec::new();
    out.insert("attributes".into(), json!({ "type": object }));
    out.insert("id".into(), Value::String(target_id.to_owned()));
    for name in differ {
        let (Some(f), Some(v)) = (to.fields.get(name), rec.get(name)) else {
            continue;
        };
        if f.kind == "reference" {
            if let Some(To::Id(id)) = v.as_str().map(|v| ids.find(v)) {
                out.insert(name.clone(), Value::String(id));
            }
        } else if let Some(v) = value(f, v, id_of(rec), rules) {
            out.insert(name.clone(), v);
        }
    }
    (out.len() > 2).then_some(out)
}

/// Objects in an order that puts parents first, going by what their records point
/// to. In a loop, the one whose required lookups are already in goes first, as its
/// other lookups can be set afterwards.
pub fn copy_order(
    names: &[String],
    refs: &HashMap<String, HashSet<String>>,
    required: &HashMap<String, HashSet<String>>,
) -> Vec<String> {
    let mut left: Vec<String> = names.to_vec();
    let mut out = Vec::new();
    let waits = |map: &HashMap<String, HashSet<String>>, n: &String, left: &[String]| {
        map.get(n).map_or(0, |r| {
            r.iter().filter(|r| *r != n && left.contains(r)).count()
        })
    };
    while !left.is_empty() {
        let at = (0..left.len())
            .min_by_key(|&i| {
                (
                    waits(required, &left[i], &left),
                    waits(refs, &left[i], &left),
                )
            })
            .unwrap_or(0);
        out.push(left.remove(at));
    }
    out
}

// ---------------------------------------------------------------------------
// Which record became which, kept between copies
// ---------------------------------------------------------------------------

/// The file that remembers a pair of orgs' copied records, and whether `from` is
/// the pair's first org. One file serves both directions.
pub fn links_name(from: &str, to: &str) -> (String, bool) {
    let (a, b) = (key(from), key(to));
    if a <= b {
        (format!("{a}-{b}.csv"), true)
    } else {
        (format!("{b}-{a}.csv"), false)
    }
}

/// Source Id (15 characters) → target Id, from a links file. The newest line for a
/// record wins.
pub fn read_links(content: &str, forward: bool) -> HashMap<String, String> {
    content
        .lines()
        .filter_map(|l| l.split_once(','))
        .filter(|(a, b)| is_id(a) && is_id(b))
        .map(|(a, b)| {
            let (from, to) = if forward { (a, b) } else { (b, a) };
            (key(from).to_owned(), to.to_owned())
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const ACC: &str = "001AA0000000001AAA";
    const ACC2: &str = "001AA0000000002AAA";
    const CON: &str = "003AA0000000001AAA";
    const NEW: &str = "001BB0000000009AAA";
    const USER: &str = "005AA0000000001AAA";

    fn rec(v: Value) -> Rec {
        v.as_object().cloned().unwrap()
    }

    fn meta(fields: Value) -> Meta {
        crate::restore::meta(&json!({ "createable": true, "updateable": true, "fields": fields }))
    }

    fn field(name: &str, kind: &str) -> Value {
        json!({ "name": name, "label": name, "type": kind, "createable": true, "updateable": true, "nillable": true })
    }

    fn lookup(name: &str, required: bool) -> Value {
        json!({ "name": name, "label": name, "type": "reference", "createable": true, "updateable": true, "nillable": !required })
    }

    fn names(m: &Meta) -> Vec<String> {
        let mut n: Vec<String> = m.fields.keys().cloned().collect();
        n.sort();
        n
    }

    #[test]
    fn setup_records_and_files_are_never_copied() {
        for no in [
            "User",
            "Group",
            "RecordType",
            "Organization",
            "ContentVersion",
            "Attachment",
            "Rate__mdt",
            "Order_Event__e",
        ] {
            assert!(!copied(no), "{no}");
        }
        for yes in [
            "Account",
            "Invoice__c",
            "PricebookEntry",
            "Task",
            "Campaign",
        ] {
            assert!(copied(yes), "{yes}");
        }
    }

    #[test]
    fn the_same_id_is_the_same_record_when_its_date_or_name_agrees() {
        let a = rec(
            json!({ "Id": ACC, "CreatedDate": "2026-01-02T03:04:05.000+0000", "Name": "Acme" }),
        );
        assert!(same_record(&a, &a));
        // A renamed account is still the same one.
        assert!(same_record(
            &a,
            &rec(json!({ "CreatedDate": "2026-01-02T03:04:05.000Z", "Name": "Acme Inc" }))
        ));
        assert!(same_record(&a, &rec(json!({ "Name": "Acme" }))));
        assert!(!same_record(
            &a,
            &rec(json!({ "CreatedDate": "2026-05-05T00:00:00.000+0000", "Name": "Other" }))
        ));
        assert!(same_record(&Rec::new(), &Rec::new()));
    }

    #[test]
    fn a_user_is_the_same_person_in_every_sandbox() {
        assert!(same_username(
            "Ann@acme.com",
            false,
            "ann@acme.com.uat",
            true
        ));
        assert!(same_username(
            "ann@acme.com.uat",
            true,
            "ann@acme.com",
            false
        ));
        assert!(same_username(
            "ann@acme.com.uat",
            true,
            "ann@acme.com.dev",
            true
        ));
        assert!(same_username("ann@acme.com", true, "ann@acme.com", true));
        assert!(!same_username(
            "ann@acme.com",
            false,
            "ann@acme.net.uat",
            true
        ));
        assert!(!same_username(
            "ann@acme.com",
            false,
            "bo@acme.com.uat",
            true
        ));
        assert!(!same_username(
            "ann@acme.com",
            false,
            "ann@acme.com.uat",
            false
        ));
        assert_eq!(
            username_condition(&["a_n@x.com".into()], false, true),
            "Username = 'a_n@x.com' OR Username LIKE 'a\\_n@x.com.%'"
        );
    }

    #[test]
    fn soql_text_is_escaped() {
        assert_eq!(quoted(["O'Neil", "a\\b"]), "'O\\'Neil','a\\\\b'");
    }

    #[test]
    fn records_match_by_their_fields_only_when_one_has_them() {
        let from = [
            rec(
                json!({ "Id": "012AA0000000001AAA", "SobjectType": "Account", "DeveloperName": "Partner" }),
            ),
            rec(
                json!({ "Id": "012AA0000000002AAA", "SobjectType": "Case", "DeveloperName": "Partner" }),
            ),
            rec(
                json!({ "Id": "012AA0000000003AAA", "SobjectType": "Lead", "DeveloperName": "Twice" }),
            ),
            rec(json!({ "Id": "012AA0000000004AAA", "SobjectType": "Lead" })),
        ];
        let to = [
            rec(
                json!({ "Id": "012BB0000000001AAA", "SobjectType": "Account", "DeveloperName": "PARTNER" }),
            ),
            rec(
                json!({ "Id": "012BB0000000002AAA", "SobjectType": "Lead", "DeveloperName": "Twice" }),
            ),
            rec(
                json!({ "Id": "012BB0000000003AAA", "SobjectType": "Lead", "DeveloperName": "Twice" }),
            ),
            rec(json!({ "Id": "012BB0000000004AAA", "SobjectType": "Lead" })),
        ];
        let refs: Vec<&Rec> = from.iter().collect();
        assert_eq!(
            match_by(&refs, &to, setup_keys("RecordType").unwrap()),
            [(
                "012AA0000000001".to_owned(),
                "012BB0000000001AAA".to_owned()
            )]
        );
    }

    #[test]
    fn values_several_records_share_match_nothing() {
        let one =
            |n: u8, v: Value| rec(json!({ "Id": format!("001AA000000000{n}AAA"), "Ext__c": v }));
        let (a, b, c) = (one(1, json!("EU")), one(2, json!("eu")), one(3, json!(7)));
        let to = [one(8, json!("EU")), one(9, json!(7.0))];
        assert_eq!(match_by(&[&a, &b], &to, &["Ext__c"]), []);
        assert_eq!(match_by(&[&a, &c], &to, &["Ext__c"]).len(), 2);
    }

    #[test]
    fn identity_fields_leave_out_numbers_salesforce_hands_out() {
        let m = meta(json!([
            { "name": "Ext__c", "type": "string", "externalId": true },
            { "name": "Key__c", "type": "string", "unique": true },
            { "name": "Auto__c", "type": "string", "unique": true, "autoNumber": true },
            { "name": "Name", "type": "string" },
        ]));
        let own = |n: &str, unique| (n.to_owned(), unique);
        assert_eq!(
            identity_fields(&m, &m),
            [own("Key__c", true), own("Ext__c", false)]
        );
        // One of the orgs lets several records have it.
        let loose = meta(json!([{ "name": "Key__c", "type": "string", "externalId": true }]));
        assert_eq!(identity_fields(&m, &loose), [own("Key__c", false)]);
        assert!(identity_fields(&m, &meta(json!([]))).is_empty());
    }

    #[test]
    fn fields_the_target_cant_take_are_named() {
        let from = meta(json!([
            field("Name", "string"),
            field("Region__c", "picklist"),
            field("Old__c", "string"),
            field("Secret__c", "encryptedstring"),
            { "name": "Total__c", "type": "currency", "calculated": true, "createable": false },
            { "name": "Id", "type": "id" },
            { "name": "CreatedDate", "type": "datetime" },
        ]));
        let to = meta(json!([
            field("Name", "string"),
            field("Region__c", "picklist"),
            field("Secret__c", "encryptedstring"),
        ]));
        let f = fields(&from, &to);
        assert_eq!(f.write, ["Name", "Region__c"]);
        assert_eq!(f.missing, ["Old__c", "Secret__c"]);
        assert_eq!(f.read, ["Name", "Region__c", "Id", "CreatedDate"]);
    }

    #[test]
    fn emails_are_switched_off_and_on_again() {
        let to = |mode, v: &str| email(mode, v, CON).unwrap_or_default();
        assert_eq!(to(Emails::Off, "a@x.com"), "a@x.com.invalid");
        assert_eq!(to(Emails::Off, "a@x.com.invalid"), "a@x.com.invalid");
        assert_eq!(to(Emails::On, "a@x.com.invalid"), "a@x.com");
        assert_eq!(to(Emails::On, "a@x.com"), "a@x.com");
        assert_eq!(to(Emails::Keep, "a@x.com"), "a@x.com");
        // One too long for that gets another address, which never goes back.
        let long = format!("{}@x.com", "a".repeat(70));
        let off = to(Emails::Off, &long);
        assert!(off.len() <= EMAIL_LENGTH && off.ends_with(INVALID), "{off}");
        assert_eq!(email(Emails::On, &off, CON), None);
        let m = meta(json!([field("Email", "email")]));
        let on = Rules {
            emails: Emails::On,
            ..Rules::default()
        };
        let back = rec(json!({ "Id": CON, "Email": off }));
        let there = rec(json!({ "Email": long }));
        let ids = Ids::default();
        assert!(differences("Contact", &m, &names(&m), &back, &there, &ids, &on).is_empty());
        let n = new_record("Contact", &m, &names(&m), &back, &ids, &on).unwrap();
        assert!(!n.rec.contains_key("Email"));
    }

    #[test]
    fn lookups_point_at_the_targets_records() {
        let m = meta(json!([
            field("LastName", "string"),
            field("Email", "email"),
            lookup("AccountId", false),
            lookup("ReportsToId", false),
            lookup("OwnerId", true),
            lookup("Gone__c", false),
        ]));
        let mut ids = Ids::default();
        ids.known.insert(key(ACC).into(), NEW.into());
        ids.known.insert(key(USER).into(), USER.into());
        ids.pending.insert(key(CON).into());
        let rules = Rules {
            emails: Emails::Off,
            ..Rules::default()
        };
        let r = rec(
            json!({ "Id": "003AA0000000002AAA", "LastName": "Lee", "Email": "lee@x.com", "AccountId": ACC, "ReportsToId": CON, "OwnerId": USER, "Gone__c": ACC2 }),
        );
        let n = new_record("Contact", &m, &names(&m), &r, &ids, &rules).unwrap();
        assert_eq!(n.rec["AccountId"], NEW);
        assert_eq!(n.rec["OwnerId"], USER);
        assert_eq!(n.rec["Email"], "lee@x.com.invalid");
        assert_eq!(n.later, [("ReportsToId".to_owned(), CON.to_owned())]);
        assert_eq!(n.blank, ["Gone__c"]);
        assert!(!n.rec.contains_key("Id") && !n.rec.contains_key("Gone__c"));

        // An owner who isn't active there leaves the record to whoever copies it.
        ids.inactive.insert(key(USER).into());
        let n = new_record("Contact", &m, &names(&m), &r, &ids, &rules).unwrap();
        assert!(!n.rec.contains_key("OwnerId"));
        assert_eq!(n.blank, ["Gone__c", "OwnerId"]);
    }

    #[test]
    fn salesforce_fills_in_people_the_target_doesnt_have() {
        let m = meta(json!([
            lookup("OwnerId", true),
            lookup("CreatedById", true),
            lookup("LastModifiedById", true),
        ]));
        let r = rec(
            json!({ "Id": ACC, "OwnerId": USER, "CreatedById": USER, "LastModifiedById": USER }),
        );
        let (ids, rules) = (Ids::default(), Rules::default());
        let n = new_record("Account", &m, &names(&m), &r, &ids, &rules).unwrap();
        assert_eq!(n.blank, ["CreatedById", "LastModifiedById", "OwnerId"]);
    }

    #[test]
    fn a_record_that_needs_a_missing_parent_says_which() {
        let m = meta(json!([lookup("Invoice__c", true)]));
        let r = rec(json!({ "Id": CON, "Invoice__c": ACC }));
        let e = new_record(
            "Line__c",
            &m,
            &names(&m),
            &r,
            &Ids::default(),
            &Rules::default(),
        )
        .unwrap_err();
        assert!(e.contains("Invoice__c"), "{e}");
        let mut ids = Ids::default();
        ids.pending.insert(key(ACC).into());
        assert!(new_record("Line__c", &m, &names(&m), &r, &ids, &Rules::default()).is_err());
    }

    #[test]
    fn person_and_business_accounts_send_their_own_fields() {
        let m = meta(json!([
            field("Name", "string"),
            field("LastName", "string"),
            field("PersonEmail", "email"),
            field("Tier__pc", "string"),
        ]));
        let with = |person: bool| {
            let r = rec(
                json!({ "Id": ACC, "IsPersonAccount": person, "Name": "Ann Lee", "LastName": "Lee", "PersonEmail": "a@x.com", "Tier__pc": "Gold" }),
            );
            let n = new_record(
                "Account",
                &m,
                &names(&m),
                &r,
                &Ids::default(),
                &Rules::default(),
            );
            let mut k: Vec<String> = n.unwrap().rec.keys().cloned().collect();
            k.retain(|k| k != "attributes");
            k
        };
        assert_eq!(with(true), ["LastName", "PersonEmail", "Tier__pc"]);
        assert_eq!(with(false), ["Name"]);
    }

    #[test]
    fn records_salesforce_makes_itself_arent_sent() {
        assert!(made_by_salesforce("Contact", &rec(json!({ "IsPersonAccount": true }))).is_some());
        assert!(made_by_salesforce("Contact", &rec(json!({ "IsPersonAccount": false }))).is_none());
        assert!(
            made_by_salesforce("AccountContactRelation", &rec(json!({ "IsDirect": true })))
                .is_some()
        );
    }

    #[test]
    fn line_items_send_one_price_and_no_product() {
        let r = rec(
            json!({ "UnitPrice": 5, "TotalPrice": 10, "PricebookEntryId": ACC, "Product2Id": ACC2 }),
        );
        let none = HashSet::new();
        assert!(left_out("OpportunityLineItem", "TotalPrice", &r, &none));
        assert!(left_out("OpportunityLineItem", "Product2Id", &r, &none));
        assert!(!left_out("OpportunityLineItem", "UnitPrice", &r, &none));
    }

    #[test]
    fn a_price_that_follows_the_standard_one_is_the_targets_own() {
        let m = meta(json!([
            field("UnitPrice", "currency"),
            field("UseStandardPrice", "boolean"),
        ]));
        let price =
            |n: u8, follows: bool| rec(json!({ "UnitPrice": n, "UseStandardPrice": follows }));
        let (ids, rules) = (Ids::default(), Rules::default());
        let diff =
            |a: &Rec, b: &Rec| differences("PricebookEntry", &m, &names(&m), a, b, &ids, &rules);
        assert!(diff(&price(5, true), &price(7, true)).is_empty());
        assert_eq!(
            diff(&price(5, true), &price(7, false)),
            ["UseStandardPrice"]
        );
        assert_eq!(diff(&price(5, false), &price(7, false)), ["UnitPrice"]);
    }

    #[test]
    fn activated_orders_go_in_as_drafts() {
        let m = meta(json!([
            field("Status", "picklist"),
            field("StatusCode", "picklist")
        ]));
        let r = rec(json!({ "Id": ACC, "Status": "Shipped", "StatusCode": "Activated" }));
        let mut rules = Rules::default();
        let add = |rules: &Rules| {
            new_record("Order", &m, &names(&m), &r, &Ids::default(), rules).unwrap()
        };
        assert_eq!(add(&rules).rec["Status"], "Draft");
        // As the target calls it.
        rules.drafts.insert("Order".into(), "Entwurf".into());
        let n = add(&rules);
        assert_eq!(n.rec["Status"], "Entwurf");
        assert!(!n.rec.contains_key("StatusCode"));
        assert_eq!(status_after("Order", &r).as_deref(), Some("Shipped"));
        let draft = rec(json!({ "Status": "Draft", "StatusCode": "Draft" }));
        assert_eq!(status_after("Order", &draft), None);
        assert_eq!(status_after("Case", &r), None);
    }

    #[test]
    fn differences_leave_blanks_and_switched_off_emails_alone() {
        let m = meta(json!([
            field("Name", "string"),
            field("Phone", "phone"),
            field("Email__c", "email"),
            field("Amount__c", "currency"),
            field("Notes__c", "textarea"),
            lookup("ParentId", false),
        ]));
        let mut ids = Ids::default();
        ids.known.insert(key(ACC2).into(), NEW.into());
        let rules = Rules {
            emails: Emails::Off,
            ..Rules::default()
        };
        let r = rec(
            json!({ "Id": ACC, "Name": "Acme", "Email__c": "a@x.com", "Amount__c": 5, "Notes__c": "a\r\nb", "ParentId": ACC2 }),
        );
        let there = |email: &str, parent: &str, name: &str| {
            rec(
                json!({ "Name": name, "Phone": "123", "Email__c": email, "Amount__c": 5.0, "Notes__c": "a\nb", "ParentId": parent }),
            )
        };
        let diff = |t: &Rec, ids: &Ids| differences("Account", &m, &names(&m), &r, t, ids, &rules);
        // The phone is only in the target, and stays.
        assert!(diff(&there("a@x.com", NEW, "Acme"), &ids).is_empty());
        assert!(diff(&there("a@x.com.invalid", NEW, "Acme"), &ids).is_empty());
        assert_eq!(
            diff(&there("b@x.com", ACC, "Old"), &ids),
            ["Email__c", "Name", "ParentId"]
        );
        // A person account's contact changes with its account.
        let mut person = r.clone();
        person.insert("IsPersonAccount".into(), json!(true));
        let old = there("b@x.com", ACC, "Old");
        assert!(differences("Contact", &m, &names(&m), &person, &old, &ids, &rules).is_empty());
        // A parent the target doesn't have leaves the lookup as it is.
        assert!(diff(&there("a@x.com", ACC, "Acme"), &Ids::default()).is_empty());

        let up = changed_record(
            "Account",
            &m,
            &["Name".into(), "ParentId".into()],
            &r,
            "001BB0000000001AAA",
            &ids,
            &rules,
        )
        .unwrap();
        assert_eq!(up["id"], "001BB0000000001AAA");
        assert_eq!(up["ParentId"], NEW);
        assert!(changed_record(
            "Account",
            &m,
            &["ParentId".into()],
            &r,
            ACC,
            &Ids::default(),
            &rules
        )
        .is_none());
    }

    #[test]
    fn parents_go_first_and_loops_start_with_what_can_wait() {
        let names: Vec<String> = ["Line__c", "Contact", "Account", "Invoice__c"]
            .map(String::from)
            .to_vec();
        let set = |l: &[&str]| l.iter().map(|s| s.to_string()).collect::<HashSet<_>>();
        let refs = HashMap::from([
            ("Line__c".to_owned(), set(&["Invoice__c"])),
            ("Contact".to_owned(), set(&["Account", "Contact"])),
            // An account's main contact: a loop with Contact.
            ("Account".to_owned(), set(&["Contact", "Account"])),
            ("Invoice__c".to_owned(), set(&["Account"])),
        ]);
        let required = HashMap::from([
            ("Line__c".to_owned(), set(&["Invoice__c"])),
            ("Contact".to_owned(), set(&["Account"])),
        ]);
        assert_eq!(
            copy_order(&names, &refs, &required),
            ["Account", "Contact", "Invoice__c", "Line__c"]
        );
    }

    #[test]
    fn links_work_in_both_directions() {
        let (prod, uat) = ("00DAA0000000001AAA", "00DBB0000000001AAA");
        let (name, forward) = links_name(prod, uat);
        assert_eq!(name, "00DAA0000000001-00DBB0000000001.csv");
        assert!(forward);
        assert_eq!(links_name(uat, prod), (name, false));
        let file = format!("{ACC},001BB0000000001AAA\nbad line\n{ACC},{NEW}\n");
        assert_eq!(read_links(&file, true)[key(ACC)], NEW);
        assert_eq!(read_links(&file, false)[key(NEW)], ACC);
    }
}
