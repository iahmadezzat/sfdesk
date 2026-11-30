// Excel workbooks for query results: one sheet, a bold header row that stays in
// view, filters on every column, and each value written as its own type.

use crate::sf::SfError;
use rust_xlsxwriter::{ExcelDateTime, Format, FormatBorder, Workbook, XlsxError};
use serde_json::Value;

/// Excel's limits: rows on a sheet (one is the header), columns, and characters in a cell.
const MAX_ROWS: usize = 1_048_575;
const MAX_COLS: usize = 16_384;
const MAX_TEXT: usize = 32_767;

/// Rows looked at to size the columns, and the widest a column gets, in characters.
const WIDTH_ROWS: usize = 1_000;
const MAX_WIDTH: usize = 60;

/// A sheet name Excel accepts: at most 31 characters, none of `[]:*?/\`, and not
/// starting or ending with an apostrophe.
pub fn sheet_name(name: &str) -> String {
    let clean: String = name
        .chars()
        .filter(|c| !c.is_control())
        .map(|c| if "[]:*?/\\".contains(c) { '-' } else { c })
        .take(31)
        .collect();
    let clean = clean.trim().trim_matches('\'').trim();
    // "History" is reserved by Excel.
    if clean.is_empty() || clean.eq_ignore_ascii_case("history") {
        "Results".into()
    } else {
        clean.to_owned()
    }
}

/// A date with no time, like Salesforce returns for Date fields: "2026-11-30".
fn date_only(s: &str) -> Option<ExcelDateTime> {
    let b = s.as_bytes();
    let shape = b.len() == 10
        && b[4] == b'-'
        && b[7] == b'-'
        && b.iter()
            .enumerate()
            .all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit());
    if shape {
        ExcelDateTime::parse_from_str(s).ok()
    } else {
        None
    }
}

/// Text Excel can hold in one cell.
fn cell_text(s: &str) -> &str {
    match s.char_indices().nth(MAX_TEXT) {
        Some((i, _)) => &s[..i],
        None => s,
    }
}

fn shown_len(v: &Value) -> usize {
    match v {
        Value::Null => 0,
        Value::String(s) => s.lines().map(|l| l.chars().count()).max().unwrap_or(0),
        Value::Bool(true) => 4,
        Value::Bool(false) => 5,
        other => other.to_string().chars().count(),
    }
}

fn xlsx_err(e: XlsxError) -> SfError {
    SfError::Invalid(format!("Couldn't make the Excel file: {e}"))
}

/// Builds a workbook with one sheet. Numbers stay numbers, true and false become
/// Excel's TRUE and FALSE, dates become Excel dates, and text stays text, so IDs and
/// codes keep their leading zeros.
pub fn workbook(sheet: &str, columns: &[String], rows: &[Vec<Value>]) -> Result<Vec<u8>, SfError> {
    if columns.is_empty() {
        return Err(SfError::Invalid("There are no columns to save.".into()));
    }
    if columns.len() > MAX_COLS {
        return Err(SfError::Invalid(format!(
            "Excel holds at most {MAX_COLS} columns. Save as CSV instead."
        )));
    }
    if rows.len() > MAX_ROWS {
        return Err(SfError::Invalid(
            "Excel holds at most 1,048,575 rows on a sheet. Save as CSV instead.".into(),
        ));
    }

    let mut book = Workbook::new();
    let ws = book.add_worksheet();
    ws.set_name(sheet_name(sheet)).map_err(xlsx_err)?;

    let header = Format::new()
        .set_bold()
        .set_border_bottom(FormatBorder::Thin);
    let date = Format::new().set_num_format("yyyy-mm-dd");

    for (c, name) in columns.iter().enumerate() {
        ws.write_string_with_format(0, c as u16, cell_text(name), &header)
            .map_err(xlsx_err)?;
    }
    for (r, row) in rows.iter().enumerate() {
        let r = (r + 1) as u32;
        for (c, v) in row.iter().take(columns.len()).enumerate() {
            let c = c as u16;
            match v {
                Value::Null => {}
                Value::Bool(b) => {
                    ws.write_boolean(r, c, *b).map_err(xlsx_err)?;
                }
                Value::Number(n) => match n.as_f64().filter(|f| f.is_finite()) {
                    Some(f) => {
                        ws.write_number(r, c, f).map_err(xlsx_err)?;
                    }
                    None => {
                        ws.write_string(r, c, n.to_string()).map_err(xlsx_err)?;
                    }
                },
                Value::String(s) => match date_only(s) {
                    Some(d) => {
                        ws.write_datetime_with_format(r, c, &d, &date)
                            .map_err(xlsx_err)?;
                    }
                    None if s.is_empty() => {}
                    None => {
                        ws.write_string(r, c, cell_text(s)).map_err(xlsx_err)?;
                    }
                },
                other => {
                    ws.write_string(r, c, cell_text(&other.to_string()))
                        .map_err(xlsx_err)?;
                }
            }
        }
    }

    for (c, name) in columns.iter().enumerate() {
        let widest = rows
            .iter()
            .take(WIDTH_ROWS)
            .filter_map(|row| row.get(c))
            .map(shown_len)
            .chain([name.chars().count() + 3])
            .max()
            .unwrap_or(0);
        ws.set_column_width(c as u16, (widest + 2).clamp(8, MAX_WIDTH) as f64)
            .map_err(xlsx_err)?;
    }
    ws.set_freeze_panes(1, 0).map_err(xlsx_err)?;
    ws.autofilter(0, 0, rows.len() as u32, (columns.len() - 1) as u16)
        .map_err(xlsx_err)?;

    book.save_to_buffer().map_err(xlsx_err)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn cols(names: &[&str]) -> Vec<String> {
        names.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn sheet_names_follow_excel_rules() {
        assert_eq!(sheet_name("Account"), "Account");
        assert_eq!(sheet_name("uiapi.query.Account"), "uiapi.query.Account");
        assert_eq!(sheet_name("a/b:c*d?[e]\\f"), "a-b-c-d--e--f");
        assert_eq!(sheet_name("'quoted'"), "quoted");
        assert_eq!(sheet_name(""), "Results");
        assert_eq!(sheet_name("History"), "Results");
        assert_eq!(sheet_name(&"x".repeat(40)).chars().count(), 31);
    }

    #[test]
    fn spots_dates_without_times() {
        assert!(date_only("2026-11-30").is_some());
        assert!(date_only("2026-11-30T10:00:00.000+0000").is_none());
        assert!(date_only("2026-13-40").is_none());
        assert!(date_only("00123").is_none());
        assert!(date_only("2026/11/30").is_none());
    }

    #[test]
    fn cuts_text_at_excels_limit() {
        let long = "é".repeat(MAX_TEXT + 5);
        assert_eq!(cell_text(&long).chars().count(), MAX_TEXT);
        assert_eq!(cell_text("short"), "short");
    }

    #[test]
    fn writes_a_workbook() {
        let rows = vec![
            vec![
                json!("001000000000001AAA"),
                json!("00123"),
                json!(42.5),
                json!(true),
                json!("2026-11-30"),
                json!(null),
            ],
            vec![
                json!("001000000000002AAA"),
                json!("line one\nline two"),
                json!(-3),
                json!(false),
                json!("2026-11-30T10:00:00.000+0000"),
                json!({"a": 1}),
            ],
        ];
        let bytes = workbook(
            "Account",
            &cols(&["Id", "Code", "Amount", "Active", "Day", "Other"]),
            &rows,
        )
        .unwrap();
        assert_eq!(&bytes[..2], b"PK");
    }

    #[test]
    fn writes_a_header_only_workbook() {
        let bytes = workbook("Account", &cols(&["Id"]), &[]).unwrap();
        assert_eq!(&bytes[..2], b"PK");
    }

    #[test]
    fn refuses_what_excel_cant_hold() {
        assert!(workbook("A", &[], &[]).is_err());
        let wide: Vec<String> = (0..=MAX_COLS).map(|i| format!("C{i}")).collect();
        assert!(workbook("A", &wide, &[]).is_err());
    }
}
