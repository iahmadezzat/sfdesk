//! The Import & Export page: loading records from a CSV or Excel file with the Bulk
//! API, and exporting records to a file.
//!
//! Import. `data_file_open` reads the file here, once: CSV in UTF-8 (or UTF-16, or
//! Windows-1252 when it isn't UTF-8), split on commas, semicolons, tabs or pipes,
//! whichever its header uses; or one sheet of a workbook, with numbers, dates and
//! checkboxes turned into text the way Salesforce reads them. The page maps columns
//! to fields, and `data_import_check` writes the file the Bulk API takes: each value
//! checked against its field and written in Salesforce's format, and the rows with
//! problems set aside. `data_import_start` hands that file to `sf data
//! import|update|upsert|delete bulk` without waiting. The page follows the job with
//! `data_job` and reads what happened with `data_import_results`.
//!
//! Export. `sf data export bulk` writes the records to a temporary file, and when
//! the job is done (`data_export_finish`) that file moves to Downloads, as it is
//! (CSV, JSON) or as an Excel workbook.
//!
//! Values in the file are the person's data: they go to Salesforce through files,
//! never on the command line.

use crate::commands::{args, get_sf, join_err, org_class, AppState, TempFile, QUICK, R};
use crate::devtools::check_id;
use crate::sf::{self, Ran, RawRun, SfError};
use calamine::{Data, Reader};
use chrono::{Local, NaiveDate, NaiveDateTime, NaiveTime, TimeZone, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, State};

/// Largest CSV file sfDesk reads, and largest workbook. A workbook is compressed,
/// so the same size holds several times more rows.
const MAX_CSV: u64 = 100 * 1024 * 1024;
const MAX_BOOK: u64 = 50 * 1024 * 1024;
/// Largest file one load sends. The Bulk API takes up to 150 MB per job, counted
/// after Salesforce encodes it, so this leaves room.
const MAX_UPLOAD: usize = 100 * 1024 * 1024;
/// Rows of the file the page shows, and example values per column.
const PREVIEW: usize = 20;
const EXAMPLES: usize = 3;
const EXAMPLE_ROWS: usize = 500;
/// Failed rows the page shows; saving the file gives all of them.
const SHOWN_FAILURES: usize = 500;
/// Rows a problem lists by number.
const PROBLEM_ROWS: usize = 5;
/// Excel's limit of rows on a sheet, after the header.
const EXCEL_ROWS: usize = 1_048_575;
/// Sending a big file to Salesforce, or downloading a big export, takes a while.
const UPLOAD: Duration = Duration::from_secs(20 * 60);
const DOWNLOAD: Duration = Duration::from_secs(60 * 60);

const CSV_KINDS: &[&str] = &["csv", "txt", "tsv"];
const BOOK_KINDS: &[&str] = &["xlsx", "xlsm", "xlsb", "xls", "ods"];

/// What the page is working with: the opened file, the checked upload, the files
/// of the last finished job, and the exports that are running.
#[derive(Default)]
pub struct DataState {
    file: Option<Arc<Loaded>>,
    /// How many checks have started. Each check's number names its upload, so a
    /// load or a save can ask for exactly the check the page is showing.
    checks: u64,
    prepared: Option<Arc<Prepared>>,
    results: Option<Arc<JobFiles>>,
    exports: HashMap<String, Export>,
}

fn data(state: &AppState) -> R<std::sync::MutexGuard<'_, DataState>> {
    state.data.lock().map_err(join_err)
}

fn invalid(message: impl Into<String>) -> SfError {
    SfError::Invalid(message.into())
}

// ---------------------------------------------------------------------------
// Reading a file
// ---------------------------------------------------------------------------

/// A file's rows as text, with the header's column names.
pub struct Loaded {
    path: PathBuf,
    name: String,
    excel: bool,
    sheets: Vec<String>,
    sheet: Option<String>,
    columns: Vec<String>,
    rows: Vec<Vec<String>>,
    /// Where each row is in the file: its line in a CSV file, its row on the sheet.
    lines: Vec<u32>,
    notes: Vec<String>,
}

/// What the page shows about an opened file.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileInfo {
    name: String,
    path: String,
    excel: bool,
    sheets: Vec<String>,
    sheet: Option<String>,
    columns: Vec<String>,
    rows: usize,
    /// A few different values from each column.
    examples: Vec<Vec<String>>,
    preview: Vec<Vec<String>>,
    notes: Vec<String>,
}

impl Loaded {
    fn info(&self) -> FileInfo {
        let examples = (0..self.columns.len())
            .map(|c| {
                let mut seen: Vec<String> = Vec::new();
                for row in self.rows.iter().take(EXAMPLE_ROWS) {
                    let v = row[c].trim();
                    if !v.is_empty() && !seen.iter().any(|s| s == v) {
                        seen.push(v.chars().take(80).collect());
                        if seen.len() == EXAMPLES {
                            break;
                        }
                    }
                }
                seen
            })
            .collect();
        FileInfo {
            name: self.name.clone(),
            path: self.path.to_string_lossy().into_owned(),
            excel: self.excel,
            sheets: self.sheets.clone(),
            sheet: self.sheet.clone(),
            columns: self.columns.clone(),
            rows: self.rows.len(),
            examples,
            preview: self.rows.iter().take(PREVIEW).cloned().collect(),
            notes: self.notes.clone(),
        }
    }
}

/// The file's text: UTF-8, or UTF-16 with its byte order mark, or else Windows-1252,
/// which is what Excel on Windows writes for "CSV" in Western Europe and the
/// Americas. The second value says when it wasn't UTF-8.
pub fn decode(bytes: &[u8]) -> (String, bool) {
    if let Some((enc, bom)) = encoding_rs::Encoding::for_bom(bytes) {
        let (text, _) = enc.decode_without_bom_handling(&bytes[bom..]);
        return (text.into_owned(), false);
    }
    match std::str::from_utf8(bytes) {
        Ok(s) => (s.to_owned(), false),
        Err(_) => {
            let (text, _) = encoding_rs::WINDOWS_1252.decode_without_bom_handling(bytes);
            (text.into_owned(), true)
        }
    }
}

/// The character between values: whichever of comma, semicolon, tab or pipe the
/// header line has most of, outside quotes. A comma when there are none.
pub fn sniff_delimiter(text: &str) -> u8 {
    const CHOICES: [char; 4] = [',', ';', '\t', '|'];
    let mut counts = [0usize; 4];
    let mut quoted = false;
    let mut seen = false;
    for c in text.chars() {
        match c {
            '"' => quoted = !quoted,
            '\n' | '\r' if !quoted && seen => break,
            _ if quoted => {}
            _ => {
                if let Some(i) = CHOICES.iter().position(|&d| d == c) {
                    counts[i] += 1;
                }
            }
        }
        if !c.is_whitespace() {
            seen = true;
        }
    }
    let best = (0..4).fold(0, |b, i| if counts[i] > counts[b] { i } else { b });
    CHOICES[best] as u8
}

/// Column names from a header row: trimmed, a name for each empty one, and " (2)"
/// after a name that is there already.
fn column_names(raw: &[String], unnamed: impl Fn(usize) -> String) -> Vec<String> {
    let mut out: Vec<String> = Vec::with_capacity(raw.len());
    for (i, name) in raw.iter().enumerate() {
        let name = name.trim().trim_start_matches('\u{feff}').trim();
        let base = if name.is_empty() {
            unnamed(i)
        } else {
            name.to_owned()
        };
        let mut name = base.clone();
        let mut n = 2;
        while out.iter().any(|o| o.eq_ignore_ascii_case(&name)) {
            name = format!("{base} ({n})");
            n += 1;
        }
        out.push(name);
    }
    out
}

/// Excel's letters for a column: A, B, …, Z, AA.
fn column_letters(mut i: usize) -> String {
    let mut s = Vec::new();
    loop {
        s.push(b'A' + (i % 26) as u8);
        if i < 26 {
            break;
        }
        i = i / 26 - 1;
    }
    s.reverse();
    String::from_utf8(s).unwrap_or_default()
}

/// A file's header and rows.
#[derive(Debug, Default, PartialEq)]
pub struct Table {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<String>>,
    pub lines: Vec<u32>,
    pub notes: Vec<String>,
}

/// Fits rows to the header: empty rows left out, short rows filled, and columns
/// with no name and no values dropped.
fn finish_table(
    header: Vec<String>,
    rows: Vec<(u32, Vec<String>)>,
    unnamed: impl Fn(usize) -> String,
) -> R<Table> {
    let width = header.len();
    let keep: Vec<usize> = (0..width)
        .filter(|&c| {
            !header[c].trim().is_empty()
                || rows
                    .iter()
                    .any(|(_, r)| r.get(c).is_some_and(|v| !v.trim().is_empty()))
        })
        .collect();
    if keep.is_empty() {
        return Err(invalid("The file has no columns."));
    }
    let names: Vec<String> = keep.iter().map(|&c| header[c].clone()).collect();
    let columns = column_names(&names, |i| unnamed(keep[i]));
    let mut extra = false;
    let mut table = Table {
        columns,
        ..Table::default()
    };
    for (line, row) in rows {
        if row.len() > width && row[width..].iter().any(|v| !v.trim().is_empty()) {
            extra = true;
        }
        table.rows.push(
            keep.iter()
                .map(|&c| row.get(c).cloned().unwrap_or_default())
                .collect(),
        );
        table.lines.push(line);
    }
    if extra {
        table.notes.push(
            "Some rows have more values than the header has columns. sfDesk left the extra values out."
                .into(),
        );
    }
    Ok(table)
}

/// Reads CSV text. The first row that isn't empty is the header.
pub fn read_csv(text: &str) -> R<Table> {
    let delimiter = sniff_delimiter(text);
    let mut reader = csv::ReaderBuilder::new()
        .delimiter(delimiter)
        .has_headers(false)
        .flexible(true)
        .from_reader(text.as_bytes());
    let mut header: Option<Vec<String>> = None;
    let mut rows = Vec::new();
    let mut record = csv::StringRecord::new();
    let (mut line, mut counted) = (1u32, 0usize);
    loop {
        match reader.read_record(&mut record) {
            Ok(true) => {}
            Ok(false) => break,
            Err(e) => {
                let line = e.position().map(|p| p.line()).unwrap_or(0);
                return Err(invalid(format!(
                    "Couldn't read the file at line {line}. Check that it's a CSV file."
                )));
            }
        }
        if record.iter().all(|v| v.trim().is_empty()) {
            continue;
        }
        // The line the row starts on. The reader's position is where it stopped
        // after the row before, so blank lines in between come first.
        let bytes = text.as_bytes();
        let mut at = record
            .position()
            .map(|p| p.byte() as usize)
            .unwrap_or(0)
            .min(bytes.len());
        while at < bytes.len() && (bytes[at] == b'\n' || bytes[at] == b'\r') {
            at += 1;
        }
        line += bytes[counted.min(at)..at]
            .iter()
            .filter(|&&b| b == b'\n')
            .count() as u32;
        counted = at;
        let cells: Vec<String> = record.iter().map(str::to_owned).collect();
        match header {
            None => header = Some(cells),
            Some(_) => rows.push((line, cells)),
        }
    }
    let header = header.ok_or_else(|| invalid("The file is empty."))?;
    let mut table = finish_table(header, rows, |i| format!("Column {}", i + 1))?;
    match delimiter {
        b';' => table
            .notes
            .insert(0, "Values are separated by semicolons.".into()),
        b'\t' => table
            .notes
            .insert(0, "Values are separated by tabs.".into()),
        b'|' => table
            .notes
            .insert(0, "Values are separated by vertical bars.".into()),
        _ => {}
    }
    Ok(table)
}

/// A number as Excel shows it: at most 15 significant digits, so 0.1 + 0.2 reads
/// 0.3, and whole numbers without a decimal point.
pub fn number_text(f: f64) -> String {
    if !f.is_finite() {
        return String::new();
    }
    let rounded: f64 = format!("{f:.14e}").parse().unwrap_or(f);
    if rounded.fract() == 0.0 && rounded.abs() < 1e15 {
        format!("{}", rounded as i64)
    } else {
        format!("{rounded}")
    }
}

/// One cell of a workbook as text. Dates become 2026-11-30, or 2026-11-30 09:15:00
/// with a time; a time alone becomes 09:15:00. Error cells (#N/A, #DIV/0!) are blank,
/// since #N/A means "clear the field" to the Bulk API.
pub fn cell_text(d: &Data) -> String {
    match d {
        Data::Empty | Data::Error(_) => String::new(),
        Data::String(s) => s.clone(),
        Data::Int(i) => i.to_string(),
        Data::Float(f) => number_text(*f),
        Data::Bool(b) => b.to_string(),
        Data::DateTime(dt) if dt.is_datetime() => {
            let (y, mo, d, h, mi, s, ms) = dt.to_ymd_hms_milli();
            let time = if ms > 0 {
                format!("{h:02}:{mi:02}:{s:02}.{ms:03}")
            } else {
                format!("{h:02}:{mi:02}:{s:02}")
            };
            if dt.as_f64() < 1.0 {
                time
            } else if (h, mi, s, ms) == (0, 0, 0, 0) {
                format!("{y:04}-{mo:02}-{d:02}")
            } else {
                format!("{y:04}-{mo:02}-{d:02} {time}")
            }
        }
        Data::DateTime(dt) => number_text(dt.as_f64()),
        Data::DateTimeIso(s) | Data::DurationIso(s) => s.clone(),
    }
}

/// Reads one sheet of a workbook: the one named, or else the first that has cells.
/// Returns the sheet names, the sheet read, and its table.
pub fn read_book(path: &Path, sheet: Option<&str>) -> R<(Vec<String>, String, Table)> {
    let mut book = calamine::open_workbook_auto(path)
        .map_err(|e| invalid(format!("Couldn't read the workbook: {e}")))?;
    let sheets = book.sheet_names();
    if sheets.is_empty() {
        return Err(invalid("The workbook has no sheets."));
    }
    let mut ranges = Vec::new();
    let name = match sheet {
        Some(s) => sheets
            .iter()
            .find(|n| n.as_str() == s)
            .cloned()
            .ok_or_else(|| invalid(format!("The workbook has no sheet called \"{s}\".")))?,
        None => {
            let mut found = None;
            for n in &sheets {
                let range = book
                    .worksheet_range(n)
                    .map_err(|e| invalid(format!("Couldn't read the sheet \"{n}\": {e}")))?;
                if range.used_cells().next().is_some() {
                    found = Some(n.clone());
                    ranges.push(range);
                    break;
                }
            }
            found.unwrap_or_else(|| sheets[0].clone())
        }
    };
    let range = match ranges.pop() {
        Some(r) => r,
        None => book
            .worksheet_range(&name)
            .map_err(|e| invalid(format!("Couldn't read the sheet \"{name}\": {e}")))?,
    };
    let (row0, col0) = range.start().unwrap_or((0, 0));
    let mut header: Option<Vec<String>> = None;
    let mut rows = Vec::new();
    let mut errors = 0usize;
    for (i, cells) in range.rows().enumerate() {
        errors += cells.iter().filter(|c| matches!(c, Data::Error(_))).count();
        let texts: Vec<String> = cells.iter().map(cell_text).collect();
        if texts.iter().all(|v| v.trim().is_empty()) {
            continue;
        }
        match header {
            None => header = Some(texts),
            Some(_) => rows.push((row0 + i as u32 + 1, texts)),
        }
    }
    let header = header.ok_or_else(|| invalid(format!("The sheet \"{name}\" is empty.")))?;
    let mut table = finish_table(header, rows, |i| {
        format!("Column {}", column_letters(col0 as usize + i))
    })?;
    if errors > 0 {
        table.notes.push(format!(
            "{} with an Excel error, like #N/A or #DIV/0!, {} read as blank.",
            if errors == 1 {
                "One cell".to_owned()
            } else {
                format!("{errors} cells")
            },
            if errors == 1 { "is" } else { "are" }
        ));
    }
    Ok((sheets, name, table))
}

fn extension(path: &Path) -> String {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default()
}

fn load(path: &Path, sheet: Option<&str>) -> R<Loaded> {
    let ext = extension(path);
    let excel = BOOK_KINDS.contains(&ext.as_str());
    if !excel && !CSV_KINDS.contains(&ext.as_str()) {
        return Err(invalid(
            "sfDesk reads CSV files and Excel workbooks (.csv, .xlsx, .xls).",
        ));
    }
    let meta = std::fs::metadata(path)
        .map_err(|_| invalid("sfDesk couldn't open that file. It may have moved."))?;
    if !meta.is_file() {
        return Err(invalid("Choose a file, not a folder."));
    }
    let limit = if excel { MAX_BOOK } else { MAX_CSV };
    if meta.len() > limit {
        return Err(invalid(format!(
            "That file is over {} MB. Split it into smaller files.",
            limit / 1024 / 1024
        )));
    }
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let (sheets, sheet, table) = if excel {
        let (sheets, sheet, table) = read_book(path, sheet)?;
        (sheets, Some(sheet), table)
    } else {
        let bytes = std::fs::read(path)?;
        let (text, western) = decode(&bytes);
        let mut table = read_csv(&text)?;
        if western {
            table
                .notes
                .push("The file isn't UTF-8, so sfDesk read it as Windows (Western) text.".into());
        }
        (Vec::new(), None, table)
    };
    if table.rows.is_empty() {
        return Err(invalid("The file has a header but no rows."));
    }
    Ok(Loaded {
        path: path.to_path_buf(),
        name,
        excel,
        sheets,
        sheet,
        columns: table.columns,
        rows: table.rows,
        lines: table.lines,
        notes: table.notes,
    })
}

/// The system's file picker, for a CSV file or a workbook. None when cancelled.
#[tauri::command]
pub async fn data_file_pick(app: AppHandle, window: tauri::WebviewWindow) -> R<Option<String>> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        let kinds: Vec<&str> = CSV_KINDS.iter().chain(BOOK_KINDS).copied().collect();
        let picking = rfd::AsyncFileDialog::new()
            .set_title("Choose a CSV or Excel file")
            .add_filter("CSV or Excel", &kinds)
            .set_parent(&window)
            .pick_file();
        std::thread::spawn(move || {
            let picked = tauri::async_runtime::block_on(picking);
            let _ = tx.send(picked.map(|h| h.path().to_path_buf()));
        });
    })
    .map_err(join_err)?;
    let picked = rx.await.map_err(join_err)?;
    Ok(picked.map(|p| p.to_string_lossy().into_owned()))
}

/// Reads a CSV file or one sheet of a workbook (the first with cells, unless
/// `sheet` names one) and keeps it for the checks and the load.
#[tauri::command]
pub async fn data_file_open(
    state: State<'_, AppState>,
    path: String,
    sheet: Option<String>,
) -> R<FileInfo> {
    let path = PathBuf::from(path);
    if !path.is_absolute() {
        return Err(invalid("sfDesk couldn't open that file."));
    }
    let loaded = tauri::async_runtime::spawn_blocking(move || load(&path, sheet.as_deref()))
        .await
        .map_err(join_err)??;
    let info = loaded.info();
    let mut d = data(&state)?;
    d.file = Some(Arc::new(loaded));
    d.prepared = None;
    Ok(info)
}

/// Forgets the opened file and its checked upload.
#[tauri::command]
pub fn data_file_close(state: State<'_, AppState>) -> R<()> {
    let mut d = data(&state)?;
    d.file = None;
    d.prepared = None;
    Ok(())
}

// ---------------------------------------------------------------------------
// Values in Salesforce's formats
// ---------------------------------------------------------------------------

/// True, false and the usual ways of writing them.
pub fn boolean(s: &str) -> Option<&'static str> {
    match s.trim().to_ascii_lowercase().as_str() {
        "true" | "yes" | "y" | "1" | "t" | "x" | "checked" => Some("true"),
        "false" | "no" | "n" | "0" | "f" | "unchecked" => Some("false"),
        _ => None,
    }
}

/// A plain decimal number from what people write: "1,234.50", "1.234,5", "$ 99",
/// "(12)" for -12, "12%". None when it isn't a number. Each value is read on its
/// own, so "1,234" is 1234 and "1,5" is 1.5; a column of a file is read with
/// `number_in` instead, with one decimal point for the whole column.
pub fn number(s: &str) -> Option<String> {
    number_with(s, None)
}

/// Which mark a column of numbers uses for the decimal point.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Point {
    Dot,
    Comma,
}

/// A number written with `point` as its decimal point; the other mark, spaces
/// and apostrophes may group digits before it. None when it isn't one, or uses
/// the marks the other way round.
pub fn number_in(s: &str, point: Point) -> Option<String> {
    number_with(s, Some(point))
}

/// What one value says about the decimal point, if anything: "1,5" and
/// "1.234.567" use a comma, "1.5" and "1,234,567" a dot, "1,234.5" whichever
/// comes last. "1,234" and "1.234" could be either.
fn point_of(v: &str) -> Option<Point> {
    let t: String = v
        .chars()
        .filter(|c| c.is_ascii_digit() || matches!(c, '.' | ',' | 'e' | 'E'))
        .collect();
    if t.contains(['e', 'E']) {
        return None;
    }
    let one = |mark: char, point: Point| {
        let (int, frac) = t.split_once(mark)?;
        // A thousands group: 1 to 3 digits that don't start with 0, then 3 more.
        let group = !int.is_empty() && int.len() <= 3 && !int.starts_with('0') && frac.len() == 3;
        (!group).then_some(point)
    };
    match (t.matches(',').count(), t.matches('.').count()) {
        (0, 0) => None,
        (1, 0) => one(',', Point::Comma),
        (0, 1) => one('.', Point::Dot),
        (_, 0) => Some(Point::Dot),
        (0, _) => Some(Point::Comma),
        _ if t.rfind('.') > t.rfind(',') => Some(Point::Dot),
        _ => Some(Point::Comma),
    }
}

/// Which decimal point a column's numbers use: the first value that shows it
/// decides, or else the computer's usual one (`comma_here`). One answer for the
/// column means "1,234" and "1,5" in the same file are never read two ways.
pub fn decimal_point<'a>(values: impl Iterator<Item = &'a str>, comma_here: bool) -> Point {
    values
        .filter_map(point_of)
        .next()
        .unwrap_or(if comma_here { Point::Comma } else { Point::Dot })
}

/// Digits grouped before a decimal point: 1,234,567, or 12,34,567 as in India.
fn grouped_ok(int: &str, group: char) -> bool {
    let parts: Vec<&str> = int.split(group).collect();
    let n = parts.len();
    n == 1
        || parts.iter().enumerate().all(|(i, p)| match i {
            0 => (1..=3).contains(&p.len()),
            _ if i == n - 1 => p.len() == 3,
            _ => (2..=3).contains(&p.len()),
        })
}

fn number_with(s: &str, point: Option<Point>) -> Option<String> {
    let mut t: String = s
        .trim()
        .chars()
        .filter(|c| !matches!(c, ' ' | '\u{a0}' | '\u{202f}' | '\'' | '%'))
        .collect();
    let mut negative = false;
    if t.starts_with('(') && t.ends_with(')') {
        negative = true;
        t = t[1..t.len() - 1].to_owned();
    }
    let t = t.trim_start_matches(['$', '€', '£', '¥', '₹']);
    let t = match t.strip_prefix('-') {
        Some(rest) => {
            negative = !negative;
            rest
        }
        None => t.strip_prefix('+').unwrap_or(t),
    };
    let t = t.trim_start_matches(['$', '€', '£', '¥', '₹']);
    if t.is_empty()
        || !t
            .chars()
            .all(|c| c.is_ascii_digit() || c == '.' || c == ',')
    {
        // 1e6 and 1.5E-3: the parse below handles them.
        return scientific(t).map(|v| if negative { format!("-{v}") } else { v });
    }
    let commas = t.matches(',').count();
    let dots = t.matches('.').count();
    if let Some(point) = point {
        let (group, mark) = match point {
            Point::Dot => (',', '.'),
            Point::Comma => ('.', ','),
        };
        if t.matches(mark).count() > 1 {
            return None;
        }
        let (int, frac) = t.split_once(mark).unwrap_or((t, ""));
        if frac.contains(group) || !grouped_ok(int, group) {
            return None;
        }
        let plain = format!("{}.{frac}", int.replace(group, ""));
        return number_with(&format!("{}{plain}", if negative { "-" } else { "" }), None);
    }
    let grouped = |sep: char| {
        let mut parts = t.split(sep);
        let first = parts.next().unwrap_or("");
        !first.is_empty() && first.len() <= 3 && parts.all(|p| p.len() == 3)
    };
    let plain = match (commas, dots) {
        (0, 0) | (0, 1) => t.to_owned(),
        // 1,234,567 or 1,234 groups; 12,5 is a decimal comma.
        (_, 0) if grouped(',') => t.replace(',', ""),
        (1, 0) => t.replace(',', "."),
        // 1.234.567 groups thousands.
        (0, _) if grouped('.') => t.replace('.', ""),
        // Both: whichever comes last is the decimal point.
        (_, _) => {
            let last_comma = t.rfind(',').unwrap_or(0);
            let last_dot = t.rfind('.').unwrap_or(0);
            let (group, point) = if last_dot > last_comma {
                (',', '.')
            } else {
                ('.', ',')
            };
            let body = t.replace(group, "");
            if body.matches(point).count() != 1 {
                return None;
            }
            body.replace(point, ".")
        }
    };
    let (int, frac) = plain.split_once('.').unwrap_or((&plain, ""));
    if int.is_empty() && frac.is_empty() {
        return None;
    }
    if !int.chars().all(|c| c.is_ascii_digit()) || !frac.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let int = int.trim_start_matches('0');
    let int = if int.is_empty() { "0" } else { int };
    let frac = frac.trim_end_matches('0');
    let body = if frac.is_empty() {
        int.to_owned()
    } else {
        format!("{int}.{frac}")
    };
    Some(if negative && body != "0" {
        format!("-{body}")
    } else {
        body
    })
}

/// Scientific notation written out in full, digit for digit: 1.5E-3 is 0.0015, and
/// 123456789012345678e0 stays all 18 digits (a float would round it).
fn scientific(t: &str) -> Option<String> {
    let lower = t.to_ascii_lowercase();
    let (mantissa, exp) = lower.split_once('e')?;
    let exp_digits = exp.strip_prefix(['+', '-']).unwrap_or(exp);
    if exp_digits.is_empty() || !exp_digits.bytes().all(|c| c.is_ascii_digit()) {
        return None;
    }
    // Salesforce numbers have at most 18 digits; far bigger exponents aren't data.
    let exp: i64 = exp.parse().ok().filter(|e: &i64| e.abs() <= 1000)?;
    let (int, frac) = mantissa.split_once('.').unwrap_or((mantissa, ""));
    if (int.is_empty() && frac.is_empty())
        || !int.bytes().all(|c| c.is_ascii_digit())
        || !frac.bytes().all(|c| c.is_ascii_digit())
    {
        return None;
    }
    let digits = format!("{int}{frac}");
    let point = int.len() as i64 + exp;
    let plain = if point <= 0 {
        format!("0.{}{digits}", "0".repeat(point.unsigned_abs() as usize))
    } else if point as usize >= digits.len() {
        format!("{digits}{}", "0".repeat(point as usize - digits.len()))
    } else {
        let (a, b) = digits.split_at(point as usize);
        format!("{a}.{b}")
    };
    number(&plain)
}

/// A plain decimal from `number` rounded to `scale` places, half away from zero
/// as Salesforce rounds, digit for digit.
pub fn round_decimal(n: &str, scale: usize) -> String {
    let (negative, body) = match n.strip_prefix('-') {
        Some(rest) => (true, rest),
        None => (false, n),
    };
    let (int, frac) = body.split_once('.').unwrap_or((body, ""));
    if frac.len() <= scale {
        return n.to_owned();
    }
    let mut digits: Vec<u8> = int.bytes().chain(frac.bytes().take(scale)).collect();
    if frac.as_bytes()[scale] >= b'5' {
        let mut i = digits.len();
        loop {
            if i == 0 {
                digits.insert(0, b'1');
                break;
            }
            i -= 1;
            if digits[i] == b'9' {
                digits[i] = b'0';
            } else {
                digits[i] += 1;
                break;
            }
        }
    }
    let split = digits.len() - scale;
    let text = String::from_utf8(digits).unwrap_or_default();
    let (a, b) = text.split_at(split);
    let plain = if b.is_empty() {
        a.to_owned()
    } else {
        format!("{a}.{b}")
    };
    let sign = if negative { "-" } else { "" };
    number(&format!("{sign}{plain}")).unwrap_or(plain)
}

/// Digits before the decimal point.
fn int_digits(n: &str) -> u32 {
    let int = n.trim_start_matches('-').split('.').next().unwrap_or("");
    if int == "0" {
        0
    } else {
        int.len() as u32
    }
}

/// How the file writes dates like 03/04/2026.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Order {
    MonthFirst,
    DayFirst,
}

/// The three numbers of 30/11/2026, 11-30-26 or 30.11.2026, when the year is last.
fn numeric_date(s: &str) -> Option<(u32, u32, i32)> {
    let s = s.trim();
    let sep = s.chars().find(|c| matches!(c, '/' | '.' | '-'))?;
    let parts: Vec<&str> = s.split(sep).collect();
    if parts.len() != 3
        || !parts
            .iter()
            .all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()))
    {
        return None;
    }
    if parts[0].len() > 2 || parts[1].len() > 2 || !(parts[2].len() == 2 || parts[2].len() == 4) {
        return None;
    }
    let year: i32 = parts[2].parse().ok()?;
    // Two-digit years as Excel reads them: 00-29 are 2000s, 30-99 are 1900s.
    let year = match (parts[2].len(), year) {
        (2, y) if y < 30 => 2000 + y,
        (2, y) => 1900 + y,
        (_, y) => y,
    };
    Some((parts[0].parse().ok()?, parts[1].parse().ok()?, year))
}

/// Which order a column's dates are in: day first when one starts with 13 or
/// more, month first when one has 13 or more in the middle, or else the
/// computer's usual order.
pub fn date_order<'a>(values: impl Iterator<Item = &'a str>, day_first: bool) -> Order {
    for v in values {
        let date = v.trim().split([' ', 'T']).next().unwrap_or("");
        if let Some((a, b, _)) = numeric_date(date) {
            if a > 12 && b <= 12 {
                return Order::DayFirst;
            }
            if b > 12 && a <= 12 {
                return Order::MonthFirst;
            }
        }
    }
    if day_first {
        Order::DayFirst
    } else {
        Order::MonthFirst
    }
}

/// A date: 2026-11-30, 2026/11/30, or with the year last in `order`. Anything
/// else, including text after the date, is not one.
pub fn parse_date(s: &str, order: Order) -> Option<NaiveDate> {
    let s = s.trim();
    let b = s.as_bytes();
    if b.len() > 4 && b[..4].iter().all(u8::is_ascii_digit) && (b[4] == b'-' || b[4] == b'/') {
        let parts: Vec<&str> = s.split(b[4] as char).collect();
        let digits = |p: &str, max: usize| {
            !p.is_empty() && p.len() <= max && p.bytes().all(|c| c.is_ascii_digit())
        };
        if parts.len() != 3 || !digits(parts[1], 2) || !digits(parts[2], 2) {
            return None;
        }
        let y = parts[0].parse().ok()?;
        let m = parts[1].parse().ok()?;
        let d = parts[2].parse().ok()?;
        return NaiveDate::from_ymd_opt(y, m, d);
    }
    let (a, b, y) = numeric_date(s)?;
    let (m, d) = match order {
        Order::MonthFirst => (a, b),
        Order::DayFirst => (b, a),
    };
    NaiveDate::from_ymd_opt(y, m, d)
}

/// A time of day: 9:15, 09:15:30, 09:15:30.250, 9:15 PM.
pub fn parse_time(s: &str) -> Option<NaiveTime> {
    let s = s.trim().to_ascii_lowercase();
    let (clock, half) = if let Some(c) = s.strip_suffix("pm").or_else(|| s.strip_suffix("p.m.")) {
        (c.trim(), Some(12))
    } else if let Some(c) = s.strip_suffix("am").or_else(|| s.strip_suffix("a.m.")) {
        (c.trim(), Some(0))
    } else {
        (s.as_str(), None)
    };
    let mut parts = clock.split(':');
    let h: u32 = parts.next()?.trim().parse().ok()?;
    let m: u32 = parts.next()?.trim().parse().ok()?;
    let (sec, milli) = match parts.next() {
        Some(rest) => {
            let (sec, frac) = rest.split_once('.').unwrap_or((rest, ""));
            let milli = if frac.is_empty() {
                0
            } else if frac.chars().all(|c| c.is_ascii_digit()) {
                format!("{:0<3}", &frac[..frac.len().min(3)]).parse().ok()?
            } else {
                return None;
            };
            (sec.trim().parse().ok()?, milli)
        }
        None => (0, 0),
    };
    if parts.next().is_some() {
        return None;
    }
    let h = match half {
        Some(add) if (1..=12).contains(&h) => h % 12 + add,
        Some(_) => return None,
        None => h,
    };
    NaiveTime::from_hms_milli_opt(h, m, sec, milli)
}

/// A date and time as Salesforce stores it, in UTC: 2026-11-30T08:15:00.000Z.
/// One with a time zone (Z, +01:00, +0100) keeps its moment; one without is a time
/// on this computer's clock. A date alone is midnight.
pub fn parse_datetime(s: &str, order: Order) -> Option<String> {
    let s = s.trim();
    let fmt = |u: chrono::DateTime<Utc>| u.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string();
    if let Some(zoned) = zoned(s) {
        return Some(fmt(zoned));
    }
    let (date, time) = match s.split_once('T').or_else(|| s.split_once(' ')) {
        Some((d, t)) => (d, Some(t)),
        None => (s, None),
    };
    let date = parse_date(date, order)?;
    let time = match time {
        Some(t) => parse_time(t)?,
        None => NaiveTime::MIN,
    };
    let local = NaiveDateTime::new(date, time);
    let utc = match Local.from_local_datetime(&local).earliest() {
        Some(l) => l.with_timezone(&Utc),
        // A time the clocks skip when they go forward.
        None => Utc.from_utc_datetime(&local),
    };
    Some(fmt(utc))
}

/// An ISO date and time that names its time zone.
fn zoned(s: &str) -> Option<chrono::DateTime<Utc>> {
    let b = s.as_bytes();
    if b.len() < 17 || b[10] != b'T' && b[10] != b' ' {
        return None;
    }
    let mut t = s.replace(' ', "T");
    if t.ends_with('z') {
        t.pop();
        t.push('Z');
    }
    // +0000 to +00:00, as RFC 3339 wants. `get` rather than slicing: the text can
    // hold letters of any length, and slicing through one would stop the app.
    let n = t.len();
    let offset = n > 5
        && t.get(n - 5..).is_some_and(|tail| {
            (tail.starts_with('+') || tail.starts_with('-'))
                && tail.bytes().skip(1).all(|c| c.is_ascii_digit())
        });
    if offset {
        t.insert(n - 2, ':');
    }
    chrono::DateTime::parse_from_rfc3339(&t)
        .ok()
        .or_else(|| {
            // Without seconds: 2026-11-30T09:15Z.
            let (head, zone) = (t.get(..16)?, t.get(16..)?);
            chrono::DateTime::parse_from_rfc3339(&format!("{head}:00{zone}")).ok()
        })
        .map(|d| d.with_timezone(&Utc))
}

// ---------------------------------------------------------------------------
// Checking the rows and writing the upload
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Op {
    Insert,
    Update,
    Upsert,
    Delete,
    HardDelete,
}

impl Op {
    pub fn parse(s: &str) -> R<Op> {
        Ok(match s {
            "insert" => Op::Insert,
            "update" => Op::Update,
            "upsert" => Op::Upsert,
            "delete" => Op::Delete,
            "hardDelete" => Op::HardDelete,
            _ => return Err(invalid("Pick insert, update, upsert or delete.")),
        })
    }

    /// The sf command: `sf data <this> bulk`.
    fn command(self) -> &'static str {
        match self {
            Op::Insert => "import",
            Op::Update => "update",
            Op::Upsert => "upsert",
            Op::Delete | Op::HardDelete => "delete",
        }
    }

    fn deletes(self) -> bool {
        matches!(self, Op::Delete | Op::HardDelete)
    }
}

/// What the page asks to load: the object, the operation, and which column goes
/// to which field, with what the page knows of each field.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub object: String,
    pub operation: String,
    /// The field an upsert matches records by: Id or an external ID field.
    #[serde(default)]
    pub external_id: Option<String>,
    pub fields: Vec<Target>,
    /// On update and upsert, blank cells clear the field instead of leaving it.
    #[serde(default)]
    pub clear_blanks: bool,
    /// "mdy" or "dmy" for dates like 03/04/2026; anything else works it out from
    /// the column, then from `day_first`, the computer's usual order.
    #[serde(default)]
    pub dates: String,
    #[serde(default)]
    pub day_first: bool,
    /// The computer writes one and a half as 1,5. A column's numbers are read
    /// with the decimal point its values show, and with this one when none does.
    #[serde(default)]
    pub decimal_comma: bool,
}

/// One column and the field it goes to.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    pub column: usize,
    /// The field's API name, or Relationship.ExternalIdField for a lookup found by
    /// an external ID.
    pub name: String,
    pub label: String,
    /// The field's type, as describe gives it: string, double, date, reference…
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub length: u32,
    #[serde(default)]
    pub precision: u32,
    #[serde(default)]
    pub scale: u32,
    /// A blank cell is a problem: a required field on insert.
    #[serde(default)]
    pub required: bool,
    /// The field can be empty, so a blank cell can clear it.
    #[serde(default)]
    pub nillable: bool,
    /// A restricted picklist's values.
    #[serde(default)]
    pub values: Option<Vec<String>>,
    /// The field that finds each record (Id, or the upsert's external ID): every row
    /// needs one, and no two rows the same.
    #[serde(default)]
    pub key: bool,
}

/// A field name, or Relationship.Field for a lookup by external ID.
fn check_target_field(name: &str) -> R<String> {
    let ok = |n: &str| {
        !n.is_empty()
            && n.len() <= 80
            && n.starts_with(|c: char| c.is_ascii_alphabetic())
            && n.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
    };
    let valid = match name.split_once('.') {
        Some((rel, field)) => ok(rel) && ok(field),
        None => ok(name),
    };
    if valid {
        Ok(name.to_owned())
    } else {
        Err(invalid(format!("\"{name}\" isn't a field name.")))
    }
}

/// What is wrong with one value.
#[derive(Debug, Clone, PartialEq)]
pub enum Issue {
    Blank,
    NotId,
    NotBoolean,
    NotNumber,
    /// A number written with the other decimal point from the rest of its column,
    /// such as 12,5 among 1.5 and 2.25.
    MixedPoint,
    NotWhole,
    TooBig(u32),
    NotDate,
    NotDateTime,
    NotTime,
    NotPicklist,
    NotEmail,
    TooLong(u32),
    Repeated,
}

impl Issue {
    pub fn message(&self) -> String {
        match self {
            Issue::Blank => "is blank".into(),
            Issue::NotId => "isn't a record ID".into(),
            Issue::NotBoolean => "isn't true or false".into(),
            Issue::NotNumber => "isn't a number".into(),
            Issue::MixedPoint => {
                "writes the decimal point differently from the rest of the column".into()
            }
            Issue::NotWhole => "isn't a whole number".into(),
            Issue::TooBig(0) => "has too many digits".into(),
            Issue::TooBig(n) => format!("has more than {n} digits before the decimal point"),
            Issue::NotDate => "isn't a date".into(),
            Issue::NotDateTime => "isn't a date and time".into(),
            Issue::NotTime => "isn't a time".into(),
            Issue::NotPicklist => "isn't one of the picklist's values".into(),
            Issue::NotEmail => "isn't an email address".into(),
            Issue::TooLong(n) => format!("is longer than {n} characters"),
            Issue::Repeated => "repeats a value from an earlier row".into(),
        }
    }
}

/// How a field's values are checked.
enum Kind {
    Id,
    Boolean,
    Whole(Point),
    Number(Point),
    Date(Order),
    DateTime(Order),
    Time,
    Picklist(Option<HashMap<String, String>>, bool),
    Email,
    Text,
}

fn is_record_id(s: &str) -> bool {
    (s.len() == 15 || s.len() == 18) && s.chars().all(|c| c.is_ascii_alphanumeric())
}

fn is_email(s: &str) -> bool {
    match s.split_once('@') {
        Some((local, domain)) => {
            !local.is_empty()
                && !domain.contains('@')
                && domain.contains('.')
                && !domain.starts_with('.')
                && !domain.ends_with('.')
                && !s.chars().any(char::is_whitespace)
        }
        None => false,
    }
}

struct Field<'a> {
    target: &'a Target,
    kind: Kind,
}

impl Field<'_> {
    /// The value to send, or what is wrong with it. `clear` says whether a blank
    /// cell clears the field.
    fn value(&self, raw: &str, clear: bool) -> Result<String, Issue> {
        let t = self.target;
        let v = raw.trim();
        if v.is_empty() || v == "#N/A" {
            if t.required || t.key {
                return Err(Issue::Blank);
            }
            let boolean = matches!(self.kind, Kind::Boolean);
            return Ok(if (clear || v == "#N/A") && t.nillable && !boolean {
                "#N/A".into()
            } else {
                String::new()
            });
        }
        let too_long = |s: &str| t.length > 0 && s.chars().count() > t.length as usize;
        match &self.kind {
            Kind::Id => {
                if is_record_id(v) {
                    Ok(v.to_owned())
                } else {
                    Err(Issue::NotId)
                }
            }
            Kind::Boolean => boolean(v).map(str::to_owned).ok_or(Issue::NotBoolean),
            Kind::Whole(point) | Kind::Number(point) => {
                let mut n = number_in(v, *point).ok_or(if number(v).is_some() {
                    Issue::MixedPoint
                } else {
                    Issue::NotNumber
                })?;
                if matches!(self.kind, Kind::Whole(_)) && n.contains('.') {
                    return Err(Issue::NotWhole);
                }
                if t.precision > 0 {
                    let allowed = t.precision.saturating_sub(t.scale);
                    // Salesforce rounds extra decimals; so does this, so the file and the
                    // org agree on what was sent. Rounding can carry into a new digit
                    // (99.996 is 100.00), so the size is checked after.
                    n = round_decimal(&n, t.scale as usize);
                    if int_digits(&n) > allowed {
                        return Err(Issue::TooBig(allowed));
                    }
                }
                Ok(n)
            }
            Kind::Date(order) => parse_date(v.split([' ', 'T']).next().unwrap_or(v), *order)
                .map(|d| d.format("%Y-%m-%d").to_string())
                .ok_or(Issue::NotDate),
            Kind::DateTime(order) => parse_datetime(v, *order).ok_or(Issue::NotDateTime),
            Kind::Time => parse_time(v)
                .map(|t| t.format("%H:%M:%S%.3fZ").to_string())
                .ok_or(Issue::NotTime),
            Kind::Picklist(values, multi) => {
                let parts: Vec<&str> = if *multi {
                    v.split(';')
                        .map(str::trim)
                        .filter(|p| !p.is_empty())
                        .collect()
                } else {
                    vec![v]
                };
                let mut out = Vec::with_capacity(parts.len());
                for p in parts {
                    match values {
                        Some(allowed) => match allowed.get(&p.to_lowercase()) {
                            Some(exact) => out.push(exact.clone()),
                            None => return Err(Issue::NotPicklist),
                        },
                        None => out.push(p.to_owned()),
                    }
                }
                let joined = out.join(";");
                if too_long(&joined) {
                    return Err(Issue::TooLong(t.length));
                }
                Ok(joined)
            }
            Kind::Email => {
                if !is_email(v) {
                    Err(Issue::NotEmail)
                } else if too_long(v) {
                    Err(Issue::TooLong(t.length))
                } else {
                    Ok(v.to_owned())
                }
            }
            Kind::Text => {
                if too_long(v) {
                    Err(Issue::TooLong(t.length))
                } else {
                    Ok(v.to_owned())
                }
            }
        }
    }
}

/// One kind of problem in one column, with the first rows it is in.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Problem {
    pub field: String,
    pub message: String,
    pub count: usize,
    pub rows: Vec<u32>,
}

/// The checked rows: the upload file's text, and the rows set aside.
#[derive(Debug)]
pub struct Checked {
    pub csv: String,
    pub ready: usize,
    /// Each row set aside, with what is wrong in it.
    pub set_aside: Vec<(usize, String)>,
    pub problems: Vec<Problem>,
}

/// The fields of a plan, checked against the operation and the file.
fn plan_fields<'a>(
    plan: &'a Plan,
    op: Op,
    columns: usize,
    rows: &[Vec<String>],
) -> R<Vec<Field<'a>>> {
    if plan.fields.is_empty() {
        return Err(invalid("Map at least one column to a field."));
    }
    let mut names = HashSet::new();
    let mut out = Vec::with_capacity(plan.fields.len());
    for t in &plan.fields {
        check_target_field(&t.name)?;
        if t.column >= columns {
            return Err(invalid(
                "A mapped column isn't in the file. Choose the file again.",
            ));
        }
        if !names.insert(t.name.to_ascii_lowercase()) {
            return Err(invalid(format!("Two columns go to {}. Pick one.", t.label)));
        }
        let column = || rows.iter().map(|r| r[t.column].as_str());
        let order = match plan.dates.as_str() {
            "mdy" => Order::MonthFirst,
            "dmy" => Order::DayFirst,
            _ => date_order(column(), plan.day_first),
        };
        let kind = match t.kind.as_str() {
            _ if t.name.contains('.') => Kind::Text,
            "id" | "reference" => Kind::Id,
            "boolean" => Kind::Boolean,
            "int" | "long" => Kind::Whole(decimal_point(column(), plan.decimal_comma)),
            "double" | "currency" | "percent" => {
                Kind::Number(decimal_point(column(), plan.decimal_comma))
            }
            "date" => Kind::Date(order),
            "datetime" => Kind::DateTime(order),
            "time" => Kind::Time,
            "picklist" | "multipicklist" => Kind::Picklist(
                t.values
                    .as_ref()
                    .map(|vals| vals.iter().map(|v| (v.to_lowercase(), v.clone())).collect()),
                t.kind == "multipicklist",
            ),
            "email" => Kind::Email,
            _ => Kind::Text,
        };
        out.push(Field { target: t, kind });
    }
    let has = |n: &str| out.iter().any(|f| f.target.name.eq_ignore_ascii_case(n));
    match op {
        Op::Delete | Op::HardDelete => {
            if out.len() != 1 || !has("Id") {
                return Err(invalid(
                    "Deleting finds records by Id only. Map one column to Id.",
                ));
            }
        }
        Op::Update if !has("Id") => {
            return Err(invalid(
                "Updating finds each record by its Id. Map a column to Id.",
            ));
        }
        Op::Upsert => {
            let key = plan.external_id.as_deref().unwrap_or("");
            if key.is_empty() || !has(key) {
                return Err(invalid(
                    "Map a column to the field upsert matches records by.",
                ));
            }
        }
        _ => {}
    }
    Ok(out)
}

/// Checks every row and writes the CSV the Bulk API takes: field names in the
/// header, values in Salesforce's formats, LF line endings. Rows with a problem are
/// left out of it and reported.
pub fn check_rows(plan: &Plan, columns: usize, rows: &[Vec<String>], lines: &[u32]) -> R<Checked> {
    let op = Op::parse(&plan.operation)?;
    let fields = plan_fields(plan, op, columns, rows)?;
    let clear = plan.clear_blanks && matches!(op, Op::Update | Op::Upsert);
    let mut writer = csv::WriterBuilder::new()
        .terminator(csv::Terminator::Any(b'\n'))
        .from_writer(Vec::new());
    let csv_err = |e: csv::Error| join_err(e);
    writer
        .write_record(fields.iter().map(|f| f.target.name.as_str()))
        .map_err(csv_err)?;
    // Problems by field and message, in the order they are first found.
    let mut problems: Vec<Problem> = Vec::new();
    let mut set_aside = Vec::new();
    let mut seen: Vec<HashSet<String>> = fields.iter().map(|_| HashSet::new()).collect();
    let mut ready = 0;
    let mut values = Vec::with_capacity(fields.len());
    for (i, row) in rows.iter().enumerate() {
        values.clear();
        let mut issues: Vec<(usize, Issue)> = Vec::new();
        for (k, f) in fields.iter().enumerate() {
            match f.value(&row[f.target.column], clear) {
                Ok(v) => values.push(v),
                Err(issue) => {
                    issues.push((k, issue));
                    values.push(String::new());
                }
            }
        }
        if issues.is_empty() {
            for (k, f) in fields.iter().enumerate() {
                if f.target.key {
                    // Ids are the same record in their 15 and 18 letter forms; external
                    // IDs match without regard to case.
                    let v = &values[k];
                    let key = if matches!(f.kind, Kind::Id) {
                        v[..15].to_owned()
                    } else {
                        v.to_lowercase()
                    };
                    if !seen[k].insert(key) {
                        issues.push((k, Issue::Repeated));
                    }
                }
            }
        }
        if issues.is_empty() {
            writer.write_record(&values).map_err(csv_err)?;
            ready += 1;
            continue;
        }
        let line = lines.get(i).copied().unwrap_or(i as u32 + 2);
        let mut text = Vec::new();
        for (k, issue) in issues {
            let field = fields[k].target.label.clone();
            let message = issue.message();
            text.push(format!("{field} {message}"));
            match problems
                .iter_mut()
                .find(|p| p.field == field && p.message == message)
            {
                Some(p) => {
                    p.count += 1;
                    if p.rows.len() < PROBLEM_ROWS {
                        p.rows.push(line);
                    }
                }
                None => problems.push(Problem {
                    field,
                    message,
                    count: 1,
                    rows: vec![line],
                }),
            }
        }
        set_aside.push((i, text.join("; ")));
    }
    let bytes = writer.into_inner().map_err(join_err)?;
    if bytes.len() > MAX_UPLOAD {
        return Err(invalid(format!(
            "These rows come to {} MB, and one load takes up to {} MB. Split the file.",
            bytes.len() / 1024 / 1024,
            MAX_UPLOAD / 1024 / 1024
        )));
    }
    Ok(Checked {
        csv: String::from_utf8(bytes).map_err(join_err)?,
        ready,
        set_aside,
        problems,
    })
}

/// The checked upload, ready for `data_import_start`. It never changes: a new
/// check makes a new one.
pub struct Prepared {
    /// The check that made it.
    id: u64,
    file: TempFile,
    object: String,
    op: Op,
    external_id: Option<String>,
    ready: usize,
    set_aside: Vec<(usize, String)>,
    source: Arc<Loaded>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckResult {
    /// Names this check's upload for `data_import_start` and saving its set-aside rows.
    id: u64,
    rows: usize,
    ready: usize,
    set_aside: usize,
    problems: Vec<Problem>,
}

/// Checks the opened file's rows against the mapping and keeps the upload file.
#[tauri::command]
pub async fn data_import_check(state: State<'_, AppState>, plan: Plan) -> R<CheckResult> {
    let object = sf::check_api_name(&plan.object)?;
    let op = Op::parse(&plan.operation)?;
    let external_id = match op {
        Op::Upsert => Some(check_target_field(
            plan.external_id.as_deref().unwrap_or(""),
        )?),
        _ => None,
    };
    let (source, id) = {
        let mut d = data(&state)?;
        let source = d
            .file
            .clone()
            .ok_or_else(|| invalid("Choose a file first."))?;
        d.checks += 1;
        (source, d.checks)
    };
    let file = source.clone();
    let checked = tauri::async_runtime::spawn_blocking(move || {
        check_rows(&plan, file.columns.len(), &file.rows, &file.lines)
    })
    .await
    .map_err(join_err)??;
    let result = CheckResult {
        id,
        rows: source.rows.len(),
        ready: checked.ready,
        set_aside: checked.set_aside.len(),
        problems: checked.problems,
    };
    let upload = TempFile::write("records", "csv", &checked.csv)?;
    data(&state)?.keep(Prepared {
        id,
        file: upload,
        object,
        op,
        external_id,
        ready: checked.ready,
        set_aside: checked.set_aside,
        source,
    });
    Ok(result)
}

fn start_args(p: &Prepared, file: &str, target: &str) -> Vec<String> {
    let mut a = args(&[
        "data",
        p.op.command(),
        "bulk",
        "--file",
        file,
        "--sobject",
        &p.object,
        "--wait",
        "0",
        "--line-ending",
        "LF",
    ]);
    if let Some(field) = &p.external_id {
        a.extend(args(&["--external-id", field]));
    }
    if p.op.deletes() {
        if p.op == Op::HardDelete {
            a.push("--hard-delete".into());
        }
    } else {
        a.extend(args(&["--column-delimiter", "COMMA"]));
    }
    a.extend(args(&["--target-org", target, "--json"]));
    a
}

/// The job id in what `sf data … bulk --wait 0` returns: `jobId` from import and
/// update, `jobInfo.id` from upsert and delete.
pub fn started_job(result: &Value) -> Option<String> {
    result
        .get("jobId")
        .or_else(|| result.pointer("/jobInfo/id"))
        .and_then(Value::as_str)
        .map(str::to_owned)
}

impl DataState {
    /// Keeps a finished check's upload only while it's the newest check of the open
    /// file. A check that started later (for another mapping, say) wins even when
    /// this one finishes after it, and a file opened meanwhile starts the checks
    /// over. An upload not kept is deleted with its temporary file.
    fn keep(&mut self, p: Prepared) -> bool {
        let newest = self.checks == p.id
            && self
                .file
                .as_ref()
                .is_some_and(|f| Arc::ptr_eq(f, &p.source));
        if newest {
            self.prepared = Some(Arc::new(p));
        }
        newest
    }

    /// The upload check `check` made, while it's still the one kept.
    fn prepared(&self, check: u64) -> R<Arc<Prepared>> {
        match &self.prepared {
            Some(p) if p.id == check => Ok(p.clone()),
            Some(_) => Err(invalid(
                "The rows were checked again since. Wait for the check to finish and try once more.",
            )),
            None => Err(invalid("Check the file first.")),
        }
    }
}

fn prepared(state: &AppState, check: u64) -> R<Arc<Prepared>> {
    data(state)?.prepared(check)
}

/// Sends the upload that check `check` made to Salesforce as a Bulk API job, without
/// waiting for it to run. On a production org, or one that can't be checked, it
/// starts only when `confirmed` names that org (see `guard`).
#[tauri::command]
pub async fn data_import_start(
    state: State<'_, AppState>,
    target: String,
    check: u64,
    confirmed: Option<String>,
) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let prepared = prepared(&state, check)?;
    if prepared.ready == 0 {
        return Err(invalid("No rows are ready to load."));
    }
    let s = get_sf(&state).await?;
    let org = org_class(&state, &s, &t).await?;
    if !org.allows(&t, confirmed.as_deref()) {
        let confirm = org.key(&t);
        return Err(SfError::Production { org, confirm });
    }
    let a = start_args(&prepared, &prepared.file.arg(), &t);
    let shown = start_args(&prepared, "records.csv", &t);
    let r = s.run_data(&a, UPLOAD).await?;
    let job = started_job(&r.result)
        .ok_or_else(|| invalid("sf started the load but didn't say which job it is."))?;
    Ok(Ran {
        command: sf::display_command("sf", &shown),
        ms: r.ms,
        result: json!({ "jobId": job, "records": prepared.ready }),
    })
}

/// Saves the rows set aside by the check, with what is wrong in each.
fn set_aside_table(p: &Prepared) -> (Vec<String>, Vec<Vec<String>>) {
    let mut columns = vec!["Problem".to_owned()];
    columns.extend(p.source.columns.iter().cloned());
    let rows = p
        .set_aside
        .iter()
        .map(|(i, why)| {
            let mut row = vec![why.clone()];
            row.extend(p.source.rows[*i].iter().cloned());
            row
        })
        .collect();
    (columns, rows)
}

// ---------------------------------------------------------------------------
// Following a job
// ---------------------------------------------------------------------------

/// The body of `sf api request rest` output, or the error Salesforce answered with.
pub(crate) fn rest_body(raw: &RawRun) -> R<Value> {
    let result = raw.json.as_ref().and_then(|j| j.get("result"));
    let parse = |v: Value| match v {
        Value::String(s) => serde_json::from_str(&s).unwrap_or(Value::String(s)),
        other => other,
    };
    match result {
        Some(r) if r.get("statusCode").is_some() => {
            let status = r["statusCode"].as_u64().unwrap_or(0);
            let body = parse(r.get("body").cloned().unwrap_or(Value::Null));
            if (200..300).contains(&status) {
                Ok(body)
            } else {
                let (message, name) = crate::records::http_error(&body, status);
                Err(SfError::Command { message, name })
            }
        }
        Some(r) if raw.ok => Ok(parse(r.clone())),
        _ => Err(raw.error()),
    }
}

/// The parts of a Bulk API job the page shows.
pub fn job_info(b: &Value) -> Value {
    let num = |k: &str| b.get(k).and_then(Value::as_u64).unwrap_or(0);
    json!({
        "id": b.get("id"),
        "state": b.get("state"),
        "operation": b.get("operation"),
        "object": b.get("object"),
        "processed": num("numberRecordsProcessed"),
        "failed": num("numberRecordsFailed"),
        "errorMessage": b.get("errorMessage"),
    })
}

fn job_path(api: &str, id: &str, query: bool) -> String {
    format!("{api}/jobs/{}/{id}", if query { "query" } else { "ingest" })
}

/// Where a load (`query` false) or an export job is.
#[tauri::command]
pub async fn data_job(
    state: State<'_, AppState>,
    target: String,
    id: String,
    query: bool,
) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let id = check_id(&id, "750", "job")?;
    let s = get_sf(&state).await?;
    let path = job_path(&crate::orginfo::data_api(&s, &t).await, &id, query);
    let a = args(&[
        "api",
        "request",
        "rest",
        &path,
        "--target-org",
        &t,
        "--json",
    ]);
    let raw = s.run_raw(&a, QUICK).await?;
    let body = rest_body(&raw)?;
    Ok(Ran {
        command: sf::display_command("sf", &a),
        ms: raw.ms,
        result: job_info(&body),
    })
}

/// Stops a job. Records Salesforce already saved stay saved.
#[tauri::command]
pub async fn data_job_abort(
    state: State<'_, AppState>,
    target: String,
    id: String,
    query: bool,
) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let id = check_id(&id, "750", "job")?;
    let s = get_sf(&state).await?;
    let path = job_path(&crate::orginfo::data_api(&s, &t).await, &id, query);
    let body = TempFile::write("abort", "json", r#"{"state":"Aborted"}"#)?;
    let shape = |b: &str| {
        args(&[
            "api",
            "request",
            "rest",
            &path,
            "--method",
            "PATCH",
            "--body",
            b,
            "--target-org",
            &t,
            "--json",
        ])
    };
    let a = shape(&format!("@{}", body.arg()));
    let raw = s.run_raw(&a, QUICK).await;
    drop(body);
    let raw = raw?;
    // A job that already finished can't be stopped; its export stays, so it can still be saved.
    let result = rest_body(&raw).map(|b| job_info(&b))?;
    if query {
        if let Some(e) = data(&state)?.exports.remove(&id) {
            if let Some(dir) = e.path.parent() {
                let _ = std::fs::remove_dir_all(dir);
            }
        }
    }
    Ok(Ran {
        command: sf::display_command("sf", &shape("@abort.json")),
        ms: raw.ms,
        result,
    })
}

/// A finished load's result files, in a folder of their own that goes when a newer
/// job's results replace them.
pub struct JobFiles {
    dir: PathBuf,
    id: String,
}

impl JobFiles {
    fn file(&self, which: &str) -> PathBuf {
        self.dir.join(format!("{}-{which}-records.csv", self.id))
    }
}

impl Drop for JobFiles {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// A folder only this user can read, in the temporary folder.
pub(crate) fn private_dir(prefix: &str) -> R<PathBuf> {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or_default();
    let dir = std::env::temp_dir().join(format!("sfdesk-{prefix}-{}-{nanos}", std::process::id()));
    let mut b = std::fs::DirBuilder::new();
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut b, 0o700);
    b.create(&dir)?;
    Ok(dir)
}

/// The text of a Bulk API error without its code and field list:
/// "REQUIRED_FIELD_MISSING:Required fields are missing: [Name]:Name --" reads
/// "Required fields are missing: [Name]".
pub fn clean_error(e: &str) -> String {
    let s = e.trim().trim_end_matches("--").trim_end();
    let s = s.trim_end_matches(':').trim_end();
    let (code, rest) = match s.split_once(':') {
        Some((c, r))
            if !c.is_empty() && c.chars().all(|ch| ch.is_ascii_uppercase() || ch == '_') =>
        {
            (Some(c), r.trim())
        }
        _ => (None, s),
    };
    let fields = |f: &str| {
        f.split(',').all(|p| {
            let p = p.trim();
            !p.is_empty()
                && p.chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.')
        })
    };
    let rest = match rest.rsplit_once(':') {
        Some((m, f)) if !m.trim().is_empty() && fields(f) => m.trim(),
        _ => rest,
    };
    let text = if rest.is_empty() {
        code.unwrap_or(s)
    } else {
        rest
    };
    let mut chars = text.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().chain(chars).collect(),
        None => "Salesforce didn't say why.".into(),
    }
}

/// A results file: its header and rows.
fn read_results(path: &Path) -> R<(Vec<String>, Vec<Vec<String>>)> {
    if !path.exists() {
        return Ok((Vec::new(), Vec::new()));
    }
    let bytes = std::fs::read(path)?;
    let (text, _) = decode(&bytes);
    let mut reader = csv::ReaderBuilder::new()
        .flexible(true)
        .from_reader(text.as_bytes());
    let columns: Vec<String> = reader
        .headers()
        .map_err(join_err)?
        .iter()
        .map(str::to_owned)
        .collect();
    let mut rows = Vec::new();
    for record in reader.records() {
        let record = record.map_err(join_err)?;
        let mut row: Vec<String> = record.iter().map(str::to_owned).collect();
        row.resize(columns.len(), String::new());
        rows.push(row);
    }
    Ok((columns, rows))
}

/// Results files' sf__ columns, named for people.
fn friendly_columns(columns: &[String]) -> Vec<String> {
    columns
        .iter()
        .map(|c| match c.as_str() {
            "sf__Error" => "Error".to_owned(),
            "sf__Id" => "Record Id".to_owned(),
            "sf__Created" => "Created".to_owned(),
            other => other.to_owned(),
        })
        .collect()
}

/// Failed rows grouped by error, most common first.
pub fn error_groups(columns: &[String], rows: &[Vec<String>]) -> Vec<Value> {
    let Some(at) = columns.iter().position(|c| c == "sf__Error") else {
        return Vec::new();
    };
    let mut groups: Vec<(String, usize)> = Vec::new();
    for row in rows {
        let message = clean_error(&row[at]);
        match groups.iter_mut().find(|(m, _)| *m == message) {
            Some(g) => g.1 += 1,
            None => groups.push((message, 1)),
        }
    }
    groups.sort_by_key(|g| std::cmp::Reverse(g.1));
    groups
        .into_iter()
        .take(50)
        .map(|(message, count)| json!({ "message": message, "count": count }))
        .collect()
}

/// What a finished load did: counts, the errors grouped, and the first failed rows.
/// The result files stay for `data_results_save`.
#[tauri::command]
pub async fn data_import_results(state: State<'_, AppState>, target: String, id: String) -> R<Ran> {
    let t = sf::check_target(&target)?;
    let id = check_id(&id, "750", "job")?;
    let s = get_sf(&state).await?;
    let dir = private_dir("results")?;
    let files = JobFiles {
        dir,
        id: id.clone(),
    };
    let a = args(&[
        "data",
        "bulk",
        "results",
        "--job-id",
        &id,
        "--target-org",
        &t,
        "--json",
    ]);
    let r = s.run_data_in(&a, &files.dir, DOWNLOAD).await?;
    let files = Arc::new(files);
    let read = files.clone();
    let (failed, unprocessed) = tauri::async_runtime::spawn_blocking(move || {
        Ok::<_, SfError>((
            read_results(&read.file("failed"))?,
            read_results(&read.file("unprocessed"))?,
        ))
    })
    .await
    .map_err(join_err)??;
    let num = |k: &str| r.result.get(k).and_then(Value::as_u64).unwrap_or(0);
    let errors = error_groups(&failed.0, &failed.1);
    let mut columns = friendly_columns(&failed.0);
    let mut rows: Vec<Vec<String>> = failed.1.iter().take(SHOWN_FAILURES).cloned().collect();
    // sf__Id is empty for failed inserts, and repeats the Id column on updates.
    if let Some(at) = failed.0.iter().position(|c| c == "sf__Id") {
        let has_id = failed.0.iter().any(|c| c.eq_ignore_ascii_case("Id"));
        if has_id || rows.iter().all(|r| r[at].is_empty()) {
            columns.remove(at);
            for row in &mut rows {
                row.remove(at);
            }
        }
    }
    let success = files.file("success").exists() && num("successfulRecords") > 0;
    data(&state)?.results = Some(files);
    Ok(Ran {
        command: sf::display_command("sf", &a),
        ms: r.ms,
        result: json!({
            "processed": num("processedRecords"),
            "successful": num("successfulRecords"),
            "failed": failed.1.len().max(num("failedRecords") as usize),
            "unprocessed": unprocessed.1.len(),
            "errors": errors,
            "failures": { "columns": columns, "rows": rows, "total": failed.1.len() },
            "hasSuccess": success,
        }),
    })
}

// ---------------------------------------------------------------------------
// Saving files
// ---------------------------------------------------------------------------

/// Text that is a plain number, without leading zeros that would be lost.
fn plain_number(s: &str) -> Option<f64> {
    let digits = s.strip_prefix('-').unwrap_or(s);
    let (int, frac) = digits.split_once('.').unwrap_or((digits, ""));
    // Excel keeps 15 significant digits; longer numbers stay text so none are lost.
    let significant = format!("{int}{frac}").trim_start_matches('0').len();
    let ok = !int.is_empty()
        && significant <= 15
        && int.chars().all(|c| c.is_ascii_digit())
        && (int == "0" || !int.starts_with('0'))
        && frac.chars().all(|c| c.is_ascii_digit())
        && !(digits.contains('.') && frac.is_empty());
    if ok {
        s.parse().ok()
    } else {
        None
    }
}

/// Rows of text as workbook values: numbers and true/false where `numbers` and
/// `booleans` say so (or, when `guess`, wherever the text is one), the rest text.
fn sheet_values(
    columns: &[String],
    rows: Vec<Vec<String>>,
    numbers: &[String],
    booleans: &[String],
    guess: bool,
) -> Vec<Vec<Value>> {
    let is_num: Vec<bool> = columns
        .iter()
        .map(|c| guess || numbers.contains(c))
        .collect();
    let is_bool: Vec<bool> = columns
        .iter()
        .map(|c| guess || booleans.contains(c))
        .collect();
    rows.into_iter()
        .map(|row| {
            row.into_iter()
                .enumerate()
                .map(|(c, v)| {
                    if v.is_empty() {
                        return Value::Null;
                    }
                    if is_num.get(c) == Some(&true) {
                        if let Some(n) = plain_number(&v).and_then(serde_json::Number::from_f64) {
                            return Value::Number(n);
                        }
                    }
                    if is_bool.get(c) == Some(&true) && (v == "true" || v == "false") {
                        return Value::Bool(v == "true");
                    }
                    Value::String(v)
                })
                .collect()
        })
        .collect()
}

fn csv_bytes(columns: &[String], rows: &[Vec<String>]) -> R<Vec<u8>> {
    let mut w = csv::WriterBuilder::new()
        .terminator(csv::Terminator::Any(b'\n'))
        .from_writer(Vec::new());
    w.write_record(columns).map_err(join_err)?;
    for row in rows {
        w.write_record(row).map_err(join_err)?;
    }
    w.into_inner().map_err(join_err)
}

/// Saves the rows set aside by the check (`setAside`), or a finished load's
/// `failed`, `success` or `unprocessed` rows, in Downloads as CSV or Excel.
#[tauri::command]
pub async fn data_results_save(
    app: AppHandle,
    state: State<'_, AppState>,
    which: String,
    format: String,
    name: String,
    check: Option<u64>,
) -> R<String> {
    let excel = match format.as_str() {
        "csv" => false,
        "xlsx" => true,
        _ => return Err(invalid("Save as CSV or Excel.")),
    };
    let (columns, rows) = match which.as_str() {
        "setAside" => {
            let p = prepared(
                &state,
                check.ok_or_else(|| invalid("Check the file first."))?,
            )?;
            tauri::async_runtime::spawn_blocking(move || set_aside_table(&p))
                .await
                .map_err(join_err)?
        }
        "failed" | "success" | "unprocessed" => {
            let files = data(&state)?
                .results
                .clone()
                .ok_or_else(|| invalid("There are no results to save."))?;
            let (columns, rows) =
                tauri::async_runtime::spawn_blocking(move || read_results(&files.file(&which)))
                    .await
                    .map_err(join_err)??;
            (friendly_columns(&columns), rows)
        }
        _ => return Err(invalid("sfDesk doesn't save that.")),
    };
    if columns.is_empty() || rows.is_empty() {
        return Err(invalid("There are no rows to save."));
    }
    let sheet = crate::xlsx::sheet_name(&name);
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        if excel {
            let values = sheet_values(&columns, rows, &[], &[], true);
            crate::xlsx::workbook(&sheet, &columns, &values)
        } else {
            csv_bytes(&columns, &rows)
        }
    })
    .await
    .map_err(join_err)??;
    let ext = if excel { "xlsx" } else { "csv" };
    crate::commands::save_download(&app, &state, name, ext.into(), bytes).await
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

/// An export that is running: where sf writes it, and how to save it.
#[derive(Clone)]
pub struct Export {
    path: PathBuf,
    format: String,
    name: String,
    numbers: Vec<String>,
    booleans: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportInput {
    pub target: String,
    pub query: String,
    /// csv, json or xlsx.
    pub format: String,
    /// Deleted and archived records too.
    #[serde(default)]
    pub all_rows: bool,
    /// The file name, without its extension.
    pub name: String,
    /// Columns to write as numbers, and as TRUE and FALSE, in a workbook.
    #[serde(default)]
    pub numbers: Vec<String>,
    #[serde(default)]
    pub booleans: Vec<String>,
}

fn export_args(
    query_file: &str,
    output: &str,
    json_out: bool,
    all_rows: bool,
    target: &str,
) -> Vec<String> {
    let mut a = args(&[
        "data",
        "export",
        "bulk",
        "--query-file",
        query_file,
        "--output-file",
        output,
        "--result-format",
        if json_out { "json" } else { "csv" },
        "--wait",
        "0",
    ]);
    if all_rows {
        a.push("--all-rows".into());
    }
    a.extend(args(&["--target-org", target, "--json"]));
    a
}

/// Starts a Bulk API query job that exports the records `query` selects. The page
/// follows it with `data_job` and saves it with `data_export_finish`.
#[tauri::command]
pub async fn data_export_start(state: State<'_, AppState>, input: ExportInput) -> R<Ran> {
    let t = sf::check_target(&input.target)?;
    let query = sf::check_soql(&input.query)?;
    let json_out = match input.format.as_str() {
        "csv" | "xlsx" => false,
        "json" => true,
        _ => return Err(invalid("Export as CSV, Excel or JSON.")),
    };
    let dir = private_dir("export")?;
    let output = dir.join(if json_out {
        "records.json"
    } else {
        "records.csv"
    });
    let query_file = TempFile::write("export", "soql", &query)?;
    let a = export_args(
        &query_file.arg(),
        &output.to_string_lossy(),
        json_out,
        input.all_rows,
        &t,
    );
    let shown = export_args(
        "export.soql",
        &format!("{}.{}", input.name, if json_out { "json" } else { "csv" }),
        json_out,
        input.all_rows,
        &t,
    );
    let s = get_sf(&state).await?;
    let r = s.run_data(&a, QUICK).await;
    drop(query_file);
    let r = match r {
        Ok(r) => r,
        Err(e) => {
            let _ = std::fs::remove_dir_all(&dir);
            return Err(e);
        }
    };
    let job = r
        .result
        .get("jobId")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .ok_or_else(|| invalid("sf started the export but didn't say which job it is."))?;
    data(&state)?.exports.insert(
        job.clone(),
        Export {
            path: output,
            format: input.format,
            name: input.name,
            numbers: input.numbers,
            booleans: input.booleans,
        },
    );
    Ok(Ran {
        command: sf::display_command("sf", &shown),
        ms: r.ms,
        result: json!({ "jobId": job }),
    })
}

/// Moves a finished file into Downloads under a name no file has yet, and returns
/// that name.
fn move_to_downloads(dir: &Path, from: &Path, name: &str, ext: &str) -> R<(PathBuf, String)> {
    for n in 1..=999 {
        let file_name = crate::commands::download_file_name(name, ext, n);
        let path = dir.join(&file_name);
        // Claim the name first, so another save can't take it.
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(_) => {
                if std::fs::rename(from, &path).is_err() {
                    // Another disk: copy instead.
                    std::fs::copy(from, &path)?;
                    let _ = std::fs::remove_file(from);
                }
                return Ok((path, file_name));
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.into()),
        }
    }
    Err(invalid("Couldn't pick a file name in Downloads."))
}

/// Downloads a finished export's records and saves them in Downloads. Returns the
/// file name and how many records it holds; none are saved when there are none.
#[tauri::command]
pub async fn data_export_finish(app: AppHandle, state: State<'_, AppState>, id: String) -> R<Ran> {
    use tauri::Manager;
    let id = check_id(&id, "750", "job")?;
    let export = data(&state)?
        .exports
        .get(&id)
        .cloned()
        .ok_or_else(|| invalid("sfDesk lost track of this export. Export again."))?;
    let work = export
        .path
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_default();
    let cleanup = || {
        let _ = std::fs::remove_dir_all(&work);
    };
    let a = args(&["data", "export", "resume", "--job-id", &id, "--json"]);
    let s = get_sf(&state).await?;
    let r = s.run_data(&a, DOWNLOAD).await;
    data(&state)?.exports.remove(&id);
    let r = match r {
        Ok(r) => r,
        Err(e) => {
            cleanup();
            return Err(e);
        }
    };
    let records = r
        .result
        .get("totalSize")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    if records == 0 {
        cleanup();
        return Ok(Ran {
            command: sf::display_command("sf", &a),
            ms: r.ms,
            result: json!({ "file": null, "records": 0 }),
        });
    }
    let downloads = app
        .path()
        .download_dir()
        .map_err(|_| invalid("Couldn't find your Downloads folder."))?;
    let saved = tauri::async_runtime::spawn_blocking(move || -> R<(PathBuf, String, bool)> {
        let path = &export.path;
        if export.format != "xlsx" {
            let ext = if export.format == "json" {
                "json"
            } else {
                "csv"
            };
            let (p, n) = move_to_downloads(&downloads, path, &export.name, ext)?;
            return Ok((p, n, false));
        }
        let (columns, rows) = read_results(path)?;
        if rows.len() > EXCEL_ROWS {
            // Too many rows for a sheet: the CSV is kept instead.
            let (p, n) = move_to_downloads(&downloads, path, &export.name, "csv")?;
            return Ok((p, n, true));
        }
        let sheet = crate::xlsx::sheet_name(&export.name);
        let values = sheet_values(&columns, rows, &export.numbers, &export.booleans, false);
        let bytes = crate::xlsx::workbook(&sheet, &columns, &values)?;
        let book = path.with_extension("xlsx");
        std::fs::write(&book, bytes)?;
        let (p, n) = move_to_downloads(&downloads, &book, &export.name, "xlsx")?;
        Ok((p, n, false))
    })
    .await
    .map_err(join_err)?;
    cleanup();
    let (path, file, as_csv) = saved?;
    *state.last_saved.lock().map_err(join_err)? = Some(path);
    Ok(Ran {
        command: sf::display_command("sf", &a),
        ms: r.ms,
        result: json!({ "file": file, "records": records, "csvInstead": as_csv }),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn strings(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn decodes_text() {
        assert_eq!(decode(b"Name\nAcme"), ("Name\nAcme".into(), false));
        assert_eq!(decode(b"\xEF\xBB\xBFName"), ("Name".into(), false));
        // "Café" in Windows-1252.
        assert_eq!(decode(b"Caf\xE9"), ("Café".into(), true));
        // UTF-16 little-endian with its mark.
        assert_eq!(decode(b"\xFF\xFEA\0b\0"), ("Ab".into(), false));
    }

    #[test]
    fn finds_the_delimiter() {
        assert_eq!(sniff_delimiter("Name,Amount\n1,2"), b',');
        assert_eq!(sniff_delimiter("Name;Amount;Close\n1,5;2;3"), b';');
        assert_eq!(sniff_delimiter("Name\tAmount\n"), b'\t');
        assert_eq!(sniff_delimiter("\"a;b\",c\n"), b',');
        assert_eq!(sniff_delimiter("\n\nName|Amount"), b'|');
        assert_eq!(sniff_delimiter("Name"), b',');
    }

    #[test]
    fn reads_csv() {
        let t = read_csv("\nName,Amount,\nAcme,\"1,200\",\n\n\"Two\nlines\",5,\n,,\n").unwrap();
        assert_eq!(t.columns, strings(&["Name", "Amount"]));
        assert_eq!(
            t.rows,
            vec![strings(&["Acme", "1,200"]), strings(&["Two\nlines", "5"])]
        );
        assert_eq!(t.lines, vec![3, 5]);
        let semi = read_csv("A;B\n1;2\n").unwrap();
        assert_eq!(semi.rows, vec![strings(&["1", "2"])]);
        assert_eq!(
            semi.notes,
            strings(&["Values are separated by semicolons."])
        );
        assert!(read_csv("\n\n").is_err());
    }

    #[test]
    fn names_columns() {
        let t = read_csv("Name,,name,Name\na,b,c,d\n").unwrap();
        assert_eq!(
            t.columns,
            strings(&["Name", "Column 2", "name (2)", "Name (3)"])
        );
        let short = read_csv("A,B,C\n1\n1,2,3,4\n").unwrap();
        assert_eq!(short.rows[0], strings(&["1", "", ""]));
        assert_eq!(short.notes.len(), 1);
        assert_eq!(column_letters(0), "A");
        assert_eq!(column_letters(25), "Z");
        assert_eq!(column_letters(26), "AA");
        assert_eq!(column_letters(701), "ZZ");
    }

    #[test]
    fn writes_numbers_as_excel_shows_them() {
        assert_eq!(number_text(125000.0), "125000");
        assert_eq!(number_text(48250.5), "48250.5");
        assert_eq!(number_text(0.1 + 0.2), "0.3");
        assert_eq!(number_text(-3.0), "-3");
        assert_eq!(number_text(5551234567.0), "5551234567");
    }

    #[test]
    fn reads_workbook_cells() {
        use calamine::{ExcelDateTime, ExcelDateTimeType};
        let date =
            |v: f64| Data::DateTime(ExcelDateTime::new(v, ExcelDateTimeType::DateTime, false));
        assert_eq!(cell_text(&date(46356.0)), "2026-11-30");
        assert_eq!(cell_text(&date(46356.385416666664)), "2026-11-30 09:15:00");
        assert_eq!(cell_text(&date(0.5)), "12:00:00");
        assert_eq!(cell_text(&Data::Bool(true)), "true");
        assert_eq!(cell_text(&Data::Int(7)), "7");
        assert_eq!(cell_text(&Data::Float(9900.0)), "9900");
        assert_eq!(cell_text(&Data::String("02134".into())), "02134");
        assert_eq!(cell_text(&Data::Error(calamine::CellErrorType::NA)), "");
    }

    #[test]
    fn reads_the_sample_workbook() {
        let dir = private_dir("test-book").unwrap();
        let path = dir.join("sample.xlsx");
        let mut book = rust_xlsxwriter::Workbook::new();
        let ws = book.add_worksheet();
        ws.set_name("Opportunity").unwrap();
        let date = rust_xlsxwriter::Format::new().set_num_format("yyyy-mm-dd");
        for (c, h) in [
            "Id",
            "Name",
            "Amount",
            "CloseDate",
            "IsWon",
            "Region_Code__c",
        ]
        .iter()
        .enumerate()
        {
            ws.write_string(0, c as u16, *h).unwrap();
        }
        ws.write_string(1, 0, "0065j00000ABCdeAAG").unwrap();
        ws.write_string(1, 1, "Acme - Renewal").unwrap();
        ws.write_number(1, 2, 48250.5).unwrap();
        ws.write_number_with_format(1, 3, 46356.0, &date).unwrap();
        ws.write_boolean(1, 4, true).unwrap();
        ws.write_string(1, 5, "02134").unwrap();
        book.save(&path).unwrap();
        let (sheets, sheet, t) = read_book(&path, None).unwrap();
        assert_eq!(sheets, strings(&["Opportunity"]));
        assert_eq!(sheet, "Opportunity");
        assert_eq!(
            t.columns,
            strings(&[
                "Id",
                "Name",
                "Amount",
                "CloseDate",
                "IsWon",
                "Region_Code__c"
            ])
        );
        assert_eq!(
            t.rows,
            vec![strings(&[
                "0065j00000ABCdeAAG",
                "Acme - Renewal",
                "48250.5",
                "2026-11-30",
                "true",
                "02134"
            ])]
        );
        assert_eq!(t.lines, vec![2]);
        assert!(read_book(&path, Some("Nope")).is_err());
        let loaded = load(&path, None).unwrap();
        assert!(loaded.excel);
        assert_eq!(loaded.info().examples[2], strings(&["48250.5"]));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn reads_numbers() {
        let n = |s: &str| number(s);
        assert_eq!(n("125000").as_deref(), Some("125000"));
        assert_eq!(n("1,234.50").as_deref(), Some("1234.5"));
        assert_eq!(n("1.234,5").as_deref(), Some("1234.5"));
        assert_eq!(n("1.234.567").as_deref(), Some("1234567"));
        assert_eq!(n("12,5").as_deref(), Some("12.5"));
        assert_eq!(n("1,234").as_deref(), Some("1234"));
        assert_eq!(n("$ 99").as_deref(), Some("99"));
        assert_eq!(n("-€5.00").as_deref(), Some("-5"));
        assert_eq!(n("(12)").as_deref(), Some("-12"));
        assert_eq!(n("12%").as_deref(), Some("12"));
        assert_eq!(n("0.50").as_deref(), Some("0.5"));
        assert_eq!(n(".5").as_deref(), Some("0.5"));
        assert_eq!(n("007").as_deref(), Some("7"));
        assert_eq!(n("1e3").as_deref(), Some("1000"));
        assert_eq!(n("1 234 567").as_deref(), Some("1234567"));
        assert_eq!(n("-0").as_deref(), Some("0"));
        assert_eq!(n("abc"), None);
        assert_eq!(n("1.2.3,4,5"), None);
        assert_eq!(n("1-2"), None);
        assert_eq!(n(""), None);
        assert_eq!(n("."), None);
    }

    #[test]
    fn reads_a_columns_numbers_with_one_decimal_point() {
        let p = |list: &[&str], here| decimal_point(list.iter().copied(), here);
        // 1,234 could be either; 12,5 settles it.
        assert_eq!(p(&["1,234", "12,5"], false), Point::Comma);
        assert_eq!(p(&["1.234", "1,234.5"], true), Point::Dot);
        assert_eq!(p(&["1.234.567"], false), Point::Comma);
        assert_eq!(p(&["1,234,567"], true), Point::Dot);
        assert_eq!(p(&["0,250"], false), Point::Comma);
        assert_eq!(p(&["$ 2.50"], true), Point::Dot);
        // Nothing settles it: the computer's own way.
        assert_eq!(p(&["1,234", "1.234", "12", "1e3"], false), Point::Dot);
        assert_eq!(p(&["1,234", "1.234", "12", "1e3"], true), Point::Comma);

        let n = |s: &str, point| number_in(s, point);
        assert_eq!(n("1,234", Point::Comma).as_deref(), Some("1.234"));
        assert_eq!(n("1,234", Point::Dot).as_deref(), Some("1234"));
        assert_eq!(n("1.234", Point::Comma).as_deref(), Some("1234"));
        assert_eq!(n("1.234", Point::Dot).as_deref(), Some("1.234"));
        assert_eq!(n("€ 1.234,50", Point::Comma).as_deref(), Some("1234.5"));
        assert_eq!(n("(1.234)", Point::Comma).as_deref(), Some("-1234"));
        assert_eq!(n("-1 234,5", Point::Comma).as_deref(), Some("-1234.5"));
        assert_eq!(n("12,34,567.5", Point::Dot).as_deref(), Some("1234567.5"));
        assert_eq!(n(",5", Point::Comma).as_deref(), Some("0.5"));
        assert_eq!(n("1e3", Point::Comma).as_deref(), Some("1000"));
        assert_eq!(n("12,5", Point::Dot), None);
        assert_eq!(n("1.5", Point::Comma), None);
        assert_eq!(n("1,234.5", Point::Comma), None);
        assert_eq!(n("1.2.3", Point::Dot), None);

        // In a file: a value that goes against its column is flagged, not guessed.
        let rows = vec![strings(&["1,5"]), strings(&["1,234"]), strings(&["2.5"])];
        let p = plan("insert", vec![target(0, "Rate__c", "double")]);
        let fields = plan_fields(&p, Op::Insert, 1, &rows).unwrap();
        assert_eq!(fields[0].value("1,5", false), Ok("1.5".into()));
        assert_eq!(fields[0].value("1,234", false), Ok("1.234".into()));
        assert_eq!(fields[0].value("2.5", false), Err(Issue::MixedPoint));
    }

    #[test]
    fn reads_scientific_numbers_exactly() {
        let n = |s: &str| number(s);
        assert_eq!(
            n("123456789012345678e0").as_deref(),
            Some("123456789012345678")
        );
        assert_eq!(n("1.5E-3").as_deref(), Some("0.0015"));
        assert_eq!(n("-2.5e2").as_deref(), Some("-250"));
        assert_eq!(
            n("1.23456789012345678E+17").as_deref(),
            Some("123456789012345678")
        );
        assert_eq!(n(".5e1").as_deref(), Some("5"));
        assert_eq!(n("12e-1").as_deref(), Some("1.2"));
        assert_eq!(n("1e"), None);
        assert_eq!(n("e5"), None);
        assert_eq!(n("1e5e3"), None);
        assert_eq!(n("1,5e3"), None);
        assert_eq!(n("1e99999"), None);
        assert_eq!(n("inf"), None);
        assert_eq!(n("NaN"), None);
    }

    #[test]
    fn rounds_decimals_like_salesforce() {
        assert_eq!(round_decimal("0.125", 2), "0.13");
        assert_eq!(round_decimal("-0.125", 2), "-0.13");
        assert_eq!(round_decimal("9.995", 2), "10");
        assert_eq!(round_decimal("99.996", 2), "100");
        assert_eq!(round_decimal("-0.004", 2), "0");
        assert_eq!(round_decimal("12.5", 0), "13");
        assert_eq!(round_decimal("1.2", 2), "1.2");
        assert_eq!(
            round_decimal("12345678901234567.891", 2),
            "12345678901234567.89"
        );
    }

    #[test]
    fn odd_text_never_stops_the_app() {
        // Letters of every length, at every place in the shapes the parsers look for.
        let shapes = [
            "2026-11-30",
            "2026-11-30T09:15:00.000+0000",
            "2026-11-30 09:15Z",
            "2026-11-30T10:15:00+01:00",
            "11/30/2026 9:15 PM",
            "09:15:30.250",
            "1,234.50",
            "(12)",
            "1.5E-3",
        ];
        for shape in shapes {
            for (i, _) in shape.char_indices().chain([(shape.len(), ' ')]) {
                for odd in ["é", "€", "😀", "\u{301}"] {
                    for text in [
                        format!("{}{odd}{}", &shape[..i], &shape[i..]),
                        format!("{}{odd}", &shape[..i]),
                    ] {
                        let _ = parse_date(&text, Order::MonthFirst);
                        let _ = parse_date(&text, Order::DayFirst);
                        let _ = parse_datetime(&text, Order::MonthFirst);
                        let _ = parse_time(&text);
                        let _ = number(&text);
                        let _ = number_in(&text, Point::Comma);
                        let _ = number_in(&text, Point::Dot);
                        let _ = decimal_point([text.as_str()].into_iter(), true);
                        let _ = date_order([text.as_str()].into_iter(), true);
                    }
                }
            }
        }
        assert_eq!(parse_date("2026-11-1é", Order::MonthFirst), None);
        assert_eq!(parse_datetime("2026-11-1é", Order::MonthFirst), None);
        assert_eq!(parse_datetime("2026-11-30T09:1é", Order::MonthFirst), None);
        assert_eq!(
            parse_datetime("2026-11-30T09:15:00+01é", Order::MonthFirst),
            None
        );
    }

    #[test]
    fn reads_booleans() {
        assert_eq!(boolean("TRUE"), Some("true"));
        assert_eq!(boolean("Yes"), Some("true"));
        assert_eq!(boolean("0"), Some("false"));
        assert_eq!(boolean("maybe"), None);
    }

    #[test]
    fn reads_dates() {
        let d = |s: &str, o| parse_date(s, o).map(|d| d.to_string());
        assert_eq!(
            d("2026-11-30", Order::MonthFirst).as_deref(),
            Some("2026-11-30")
        );
        assert_eq!(
            d("2026/11/30", Order::DayFirst).as_deref(),
            Some("2026-11-30")
        );
        assert_eq!(
            d("11/30/2026", Order::MonthFirst).as_deref(),
            Some("2026-11-30")
        );
        assert_eq!(
            d("30.11.2026", Order::DayFirst).as_deref(),
            Some("2026-11-30")
        );
        assert_eq!(d("3/4/26", Order::DayFirst).as_deref(), Some("2026-04-03"));
        assert_eq!(
            d("3/4/45", Order::MonthFirst).as_deref(),
            Some("1945-03-04")
        );
        assert_eq!(
            d("2026-1-5", Order::MonthFirst).as_deref(),
            Some("2026-01-05")
        );
        assert_eq!(d("2026-11-30abc", Order::MonthFirst), None);
        assert_eq!(d("2026-11-30-1", Order::MonthFirst), None);
        assert_eq!(d("2026-11-", Order::MonthFirst), None);
        assert_eq!(d("30/11/2026", Order::MonthFirst), None);
        assert_eq!(d("2026-02-30", Order::MonthFirst), None);
        assert_eq!(d("Nov 30", Order::MonthFirst), None);
        let o = |list: &[&str], day_first| date_order(list.iter().copied(), day_first);
        assert_eq!(o(&["03/04/2026", "30/11/2026"], false), Order::DayFirst);
        assert_eq!(
            o(&["03/04/2026", "11/30/2026 10:00"], true),
            Order::MonthFirst
        );
        assert_eq!(o(&["03/04/2026"], true), Order::DayFirst);
        assert_eq!(o(&["2026-11-30"], false), Order::MonthFirst);
    }

    #[test]
    fn reads_times() {
        let t = |s: &str| parse_time(s).map(|t| t.format("%H:%M:%S%.3f").to_string());
        assert_eq!(t("9:15").as_deref(), Some("09:15:00.000"));
        assert_eq!(t("09:15:30.25").as_deref(), Some("09:15:30.250"));
        assert_eq!(t("9:15 PM").as_deref(), Some("21:15:00.000"));
        assert_eq!(t("12:00 am").as_deref(), Some("00:00:00.000"));
        assert_eq!(t("25:00"), None);
        assert_eq!(t("13:00 pm"), None);
        assert_eq!(t("noon"), None);
    }

    #[test]
    fn reads_dates_and_times() {
        let dt = |s: &str| parse_datetime(s, Order::MonthFirst);
        assert_eq!(
            dt("2026-11-30T09:15:00.000+0000").as_deref(),
            Some("2026-11-30T09:15:00.000Z")
        );
        assert_eq!(
            dt("2026-11-30T09:15:00Z").as_deref(),
            Some("2026-11-30T09:15:00.000Z")
        );
        assert_eq!(
            dt("2026-11-30T10:15:00+01:00").as_deref(),
            Some("2026-11-30T09:15:00.000Z")
        );
        assert_eq!(
            dt("2026-11-30 09:15Z").as_deref(),
            Some("2026-11-30T09:15:00.000Z")
        );
        // Without a zone: this computer's time, so only the shape is fixed here.
        let local = dt("11/30/2026 9:15 AM").unwrap();
        assert!(local.ends_with('Z') && local.len() == 24, "{local}");
        assert!(dt("2026-11-30").is_some());
        assert_eq!(dt("tomorrow"), None);
    }

    fn target(column: usize, name: &str, kind: &str) -> Target {
        Target {
            column,
            name: name.into(),
            label: name.into(),
            kind: kind.into(),
            length: 0,
            precision: 0,
            scale: 0,
            required: false,
            nillable: true,
            values: None,
            key: false,
        }
    }

    fn plan(op: &str, fields: Vec<Target>) -> Plan {
        Plan {
            object: "Opportunity".into(),
            operation: op.into(),
            external_id: None,
            fields,
            clear_blanks: false,
            dates: String::new(),
            day_first: false,
            decimal_comma: false,
        }
    }

    #[test]
    fn checks_and_writes_rows() {
        let rows = vec![
            strings(&["Acme", "125000", "2026-11-30", "true", "02134"]),
            strings(&["Globex, Inc.", "48,250.50", "12/31/2026", "no", "00871"]),
            strings(&["", "lots", "soon", "maybe", "1-2"]),
            strings(&["Initech \"East\"", "", "", "", "toolong"]),
        ];
        let mut name = target(0, "Name", "string");
        name.required = true;
        let mut code = target(4, "Region_Code__c", "string");
        code.length = 5;
        let p = plan(
            "insert",
            vec![
                name,
                target(1, "Amount", "currency"),
                target(2, "CloseDate", "date"),
                target(3, "IsWon", "boolean"),
                code,
            ],
        );
        let c = check_rows(&p, 5, &rows, &[2, 3, 4, 5]).unwrap();
        assert_eq!(c.ready, 2);
        assert_eq!(
            c.csv,
            "Name,Amount,CloseDate,IsWon,Region_Code__c\nAcme,125000,2026-11-30,true,02134\n\"Globex, Inc.\",48250.5,2026-12-31,false,00871\n"
        );
        assert_eq!(c.set_aside.len(), 2);
        assert_eq!(c.set_aside[0].0, 2);
        assert_eq!(
            c.set_aside[0].1,
            "Name is blank; Amount isn't a number; CloseDate isn't a date; IsWon isn't true or false"
        );
        assert_eq!(
            c.set_aside[1].1,
            "Region_Code__c is longer than 5 characters"
        );
        assert_eq!(c.problems.len(), 5);
        assert_eq!(
            c.problems[0],
            Problem {
                field: "Name".into(),
                message: "is blank".into(),
                count: 1,
                rows: vec![4]
            }
        );
    }

    #[test]
    fn clears_blanks_only_when_asked() {
        let rows = vec![strings(&["0065j00000ABCdeAAG", "", "#N/A"])];
        let mut id = target(0, "Id", "id");
        id.key = true;
        let mut fixed = target(2, "StageName", "picklist");
        fixed.nillable = false;
        let mut p = plan("update", vec![id, target(1, "Amount", "currency"), fixed]);
        let keep = check_rows(&p, 3, &rows, &[2]).unwrap();
        assert!(
            keep.csv.ends_with("\n0065j00000ABCdeAAG,,\n"),
            "{}",
            keep.csv
        );
        p.clear_blanks = true;
        let clear = check_rows(&p, 3, &rows, &[2]).unwrap();
        assert!(
            clear.csv.ends_with("\n0065j00000ABCdeAAG,#N/A,\n"),
            "{}",
            clear.csv
        );
        // Inserts never clear.
        let mut insert = p.clone();
        insert.operation = "insert".into();
        insert.fields.remove(0);
        let ins = check_rows(&insert, 3, &rows, &[2]).unwrap();
        assert!(ins.csv.ends_with("\n,\n"), "{}", ins.csv);
    }

    #[test]
    fn finds_records_by_key() {
        let rows = vec![
            strings(&["0065j00000ABCde"]),
            strings(&["0065j00000ABCdeAAG"]),
            strings(&["nope"]),
            strings(&[""]),
        ];
        let mut id = target(0, "Id", "id");
        id.key = true;
        let c = check_rows(&plan("delete", vec![id.clone()]), 1, &rows, &[2, 3, 4, 5]).unwrap();
        assert_eq!(c.ready, 1);
        let messages: Vec<&str> = c.problems.iter().map(|p| p.message.as_str()).collect();
        assert_eq!(
            messages,
            [
                "repeats a value from an earlier row",
                "isn't a record ID",
                "is blank"
            ]
        );
        // Deletes take the Id alone; updates need it.
        assert!(check_rows(
            &plan("delete", vec![id.clone(), target(0, "Name", "string")]),
            1,
            &rows,
            &[]
        )
        .is_err());
        assert!(check_rows(
            &plan("update", vec![target(0, "Name", "string")]),
            1,
            &rows,
            &[]
        )
        .is_err());
        let mut up = plan("upsert", vec![target(0, "Legacy_Id__c", "string")]);
        assert!(check_rows(&up, 1, &rows, &[]).is_err());
        up.external_id = Some("Legacy_Id__c".into());
        assert!(check_rows(&up, 1, &rows, &[]).is_ok());
    }

    #[test]
    fn checks_types() {
        let mut amount = target(0, "Amount", "currency");
        amount.precision = 6;
        amount.scale = 2;
        let f = Field {
            target: &amount,
            kind: Kind::Number(Point::Dot),
        };
        assert_eq!(f.value("1234.567", false), Ok("1234.57".into()));
        assert_eq!(f.value("0.125", false), Ok("0.13".into()));
        assert_eq!(f.value("12345", false), Err(Issue::TooBig(4)));
        // Rounding up adds a digit, which no longer fits.
        assert_eq!(f.value("9999.996", false), Err(Issue::TooBig(4)));
        let mut big = target(0, "Big__c", "double");
        big.precision = 18;
        let f = Field {
            target: &big,
            kind: Kind::Number(Point::Dot),
        };
        assert_eq!(
            f.value("123456789012345678e0", false),
            Ok("123456789012345678".into())
        );
        assert_eq!(
            f.value("1.23456789012345678E17", false),
            Ok("123456789012345678".into())
        );
        let whole = target(0, "Seats__c", "int");
        let f = Field {
            target: &whole,
            kind: Kind::Whole(Point::Dot),
        };
        assert_eq!(f.value("12", false), Ok("12".into()));
        assert_eq!(f.value("12.5", false), Err(Issue::NotWhole));
        let mut stage = target(0, "StageName", "picklist");
        stage.values = Some(strings(&["Prospecting", "Closed Won"]));
        let p = Plan {
            fields: vec![stage],
            ..plan("insert", vec![])
        };
        let fields = plan_fields(&p, Op::Insert, 1, &[]).unwrap();
        assert_eq!(
            fields[0].value("closed won", false),
            Ok("Closed Won".into())
        );
        assert_eq!(fields[0].value("Lost", false), Err(Issue::NotPicklist));
        let email = target(0, "Email", "email");
        let f = Field {
            target: &email,
            kind: Kind::Email,
        };
        assert_eq!(
            f.value("ana@example.com", false),
            Ok("ana@example.com".into())
        );
        assert_eq!(f.value("ana at example", false), Err(Issue::NotEmail));
        let account = target(0, "AccountId", "reference");
        let f = Field {
            target: &account,
            kind: Kind::Id,
        };
        assert_eq!(f.value("Acme", false), Err(Issue::NotId));
        let multi = Plan {
            fields: vec![Target {
                values: Some(strings(&["A", "B"])),
                ..target(0, "Tags__c", "multipicklist")
            }],
            ..plan("insert", vec![])
        };
        let fields = plan_fields(&multi, Op::Insert, 1, &[]).unwrap();
        assert_eq!(fields[0].value("a; b", false), Ok("A;B".into()));
        let time = target(0, "Opens__c", "time");
        let f = Field {
            target: &time,
            kind: Kind::Time,
        };
        assert_eq!(f.value("9:30 PM", false), Ok("21:30:00.000Z".into()));
    }

    #[test]
    fn refuses_bad_plans() {
        let rows = vec![strings(&["a"])];
        assert!(check_rows(&plan("insert", vec![]), 1, &rows, &[]).is_err());
        assert!(check_rows(
            &plan("insert", vec![target(3, "Name", "string")]),
            1,
            &rows,
            &[]
        )
        .is_err());
        assert!(check_rows(
            &plan("insert", vec![target(0, "Name; DROP", "string")]),
            1,
            &rows,
            &[]
        )
        .is_err());
        assert!(check_rows(
            &plan(
                "insert",
                vec![target(0, "Name", "string"), target(0, "name", "string")]
            ),
            1,
            &rows,
            &[]
        )
        .is_err());
        assert!(check_rows(
            &plan("merge", vec![target(0, "Name", "string")]),
            1,
            &rows,
            &[]
        )
        .is_err());
        assert!(check_target_field("Account.ERP_Id__c").is_ok());
        assert!(check_target_field("Account.").is_err());
        assert!(check_target_field("a.b.c").is_err());
    }

    #[test]
    fn builds_start_commands() {
        let p = Prepared {
            id: 1,
            file: TempFile::write("test", "csv", "Id\n").unwrap(),
            object: "Opportunity".into(),
            op: Op::Upsert,
            external_id: Some("Legacy_Id__c".into()),
            ready: 1,
            set_aside: vec![],
            source: Arc::new(load_test()),
        };
        assert_eq!(
            sf::display_command("sf", &start_args(&p, "records.csv", "me@acme.com")),
            "sf data upsert bulk --file records.csv --sobject Opportunity --wait 0 --line-ending LF --external-id Legacy_Id__c --column-delimiter COMMA --target-org me@acme.com --json"
        );
        let hard = Prepared {
            op: Op::HardDelete,
            external_id: None,
            ..p
        };
        assert_eq!(
            sf::display_command("sf", &start_args(&hard, "records.csv", "me@acme.com")),
            "sf data delete bulk --file records.csv --sobject Opportunity --wait 0 --line-ending LF --hard-delete --target-org me@acme.com --json"
        );
        assert_eq!(
            started_job(&json!({"jobId": "750A"})).as_deref(),
            Some("750A")
        );
        assert_eq!(
            started_job(&json!({"jobInfo": {"id": "750B"}})).as_deref(),
            Some("750B")
        );
        assert_eq!(started_job(&json!({})), None);
    }

    fn load_test() -> Loaded {
        Loaded {
            path: PathBuf::from("/tmp/x.csv"),
            name: "x.csv".into(),
            excel: false,
            sheets: vec![],
            sheet: None,
            columns: strings(&["Id", "Name"]),
            rows: vec![strings(&["1", "a"]), strings(&["2", "b"])],
            lines: vec![2, 3],
            notes: vec![],
        }
    }

    #[test]
    fn keeps_only_the_newest_check() {
        let source = Arc::new(load_test());
        let upload = |id: u64, source: &Arc<Loaded>, ready: usize| Prepared {
            id,
            file: TempFile::write("test", "csv", "Id\n").unwrap(),
            object: "Opportunity".into(),
            op: Op::Insert,
            external_id: None,
            ready,
            set_aside: vec![],
            source: source.clone(),
        };
        let mut d = DataState {
            file: Some(source.clone()),
            ..Default::default()
        };
        // Check 1 (mapping A) and check 2 (mapping B) start; 2 finishes first.
        d.checks = 2;
        assert!(d.keep(upload(2, &source, 2)));
        assert!(!d.keep(upload(1, &source, 1)));
        assert_eq!(d.prepared(2).unwrap().ready, 2);
        // A load or save for the older check is refused, not given the newer upload.
        assert!(d.prepared(1).is_err());
        // A check of a file that has since been replaced isn't kept.
        let other = Arc::new(load_test());
        d.checks = 3;
        assert!(!d.keep(upload(3, &other, 3)));
        assert_eq!(d.prepared(2).unwrap().ready, 2);
        assert!(d.prepared(3).is_err());
        assert!(DataState::default().prepared(1).is_err());
    }

    #[test]
    fn lists_rows_set_aside() {
        let p = Prepared {
            id: 1,
            file: TempFile::write("test", "csv", "Id\n").unwrap(),
            object: "Opportunity".into(),
            op: Op::Insert,
            external_id: None,
            ready: 1,
            set_aside: vec![(1, "Name is blank".into())],
            source: Arc::new(load_test()),
        };
        let (columns, rows) = set_aside_table(&p);
        assert_eq!(columns, strings(&["Problem", "Id", "Name"]));
        assert_eq!(rows, vec![strings(&["Name is blank", "2", "b"])]);
    }

    #[test]
    fn reads_job_answers() {
        let body = json!({"id": "750x", "state": "InProgress", "operation": "insert", "object": "Account", "numberRecordsProcessed": 5, "numberRecordsFailed": 1});
        let info = job_info(&body);
        assert_eq!(info["processed"], 5);
        assert_eq!(info["failed"], 1);
        assert_eq!(info["state"], "InProgress");
        let raw = |v: Value, ok| RawRun {
            ms: 1,
            json: Some(v),
            ok,
            stderr: String::new(),
        };
        assert_eq!(
            rest_body(&raw(
                json!({"result": {"statusCode": 200, "body": {"id": "750x"}}}),
                true
            ))
            .unwrap()["id"],
            "750x"
        );
        assert_eq!(
            rest_body(&raw(
                json!({"result": {"statusCode": 200, "body": "{\"id\":\"750y\"}"}}),
                true
            ))
            .unwrap()["id"],
            "750y"
        );
        let e = rest_body(&raw(json!({"result": {"statusCode": 404, "body": [{"message": "Not found", "errorCode": "NOT_FOUND"}]}}), false)).unwrap_err();
        assert_eq!(e.to_string(), "Not found");
    }

    #[test]
    fn cleans_bulk_errors() {
        assert_eq!(
            clean_error("REQUIRED_FIELD_MISSING:Required fields are missing: [Name]:Name --"),
            "Required fields are missing: [Name]"
        );
        assert_eq!(
            clean_error("INVALID_CROSS_REFERENCE_KEY:invalid cross reference id:--"),
            "Invalid cross reference id"
        );
        assert_eq!(
            clean_error("FIELD_CUSTOM_VALIDATION_EXCEPTION:Amount must be positive:Amount --"),
            "Amount must be positive"
        );
        assert_eq!(
            clean_error("STRING_TOO_LONG:Name: data value too large: x (max length=80):Name --"),
            "Name: data value too large: x (max length=80)"
        );
        assert_eq!(clean_error("UNABLE_TO_LOCK_ROW:--"), "UNABLE_TO_LOCK_ROW");
        assert_eq!(clean_error(""), "Salesforce didn't say why.");
    }

    #[test]
    fn groups_failures() {
        let columns = strings(&["sf__Id", "sf__Error", "Name"]);
        let rows = vec![
            strings(&[
                "",
                "REQUIRED_FIELD_MISSING:Required fields are missing: [Name]:Name --",
                "",
            ]),
            strings(&[
                "",
                "FIELD_CUSTOM_VALIDATION_EXCEPTION:Too big:Amount --",
                "a",
            ]),
            strings(&[
                "",
                "REQUIRED_FIELD_MISSING:Required fields are missing: [Name]:Name --",
                "",
            ]),
        ];
        let groups = error_groups(&columns, &rows);
        assert_eq!(
            groups[0],
            json!({"message": "Required fields are missing: [Name]", "count": 2})
        );
        assert_eq!(groups[1], json!({"message": "Too big", "count": 1}));
        assert_eq!(
            friendly_columns(&columns),
            strings(&["Record Id", "Error", "Name"])
        );
    }

    #[test]
    fn types_sheet_values() {
        let columns = strings(&["Code", "Amount", "Won", "Name"]);
        let rows = vec![
            strings(&["00871", "48250.5", "true", "12"]),
            strings(&["", "1e5", "x", "-3"]),
        ];
        let typed = sheet_values(
            &columns,
            rows.clone(),
            &strings(&["Amount"]),
            &strings(&["Won"]),
            false,
        );
        assert_eq!(
            typed[0],
            vec![json!("00871"), json!(48250.5), json!(true), json!("12")]
        );
        assert_eq!(
            typed[1],
            vec![Value::Null, json!("1e5"), json!("x"), json!("-3")]
        );
        let guessed = sheet_values(&columns, rows, &[], &[], true);
        assert_eq!(
            guessed[0],
            vec![json!("00871"), json!(48250.5), json!(true), json!(12.0)]
        );
        assert_eq!(guessed[1][3], json!(-3.0));
        assert_eq!(plain_number("0.5"), Some(0.5));
        assert_eq!(plain_number("5."), None);
        assert_eq!(plain_number("1234567890123456"), None);
        // More digits than Excel keeps stay text.
        assert_eq!(plain_number("0.1234567890123456"), None);
        assert_eq!(
            plain_number("0.000123456789012345"),
            Some(0.000123456789012345)
        );
    }

    #[test]
    fn builds_export_commands() {
        assert_eq!(
            sf::display_command("sf", &export_args("export.soql", "Opportunity.csv", false, true, "me@acme.com")),
            "sf data export bulk --query-file export.soql --output-file Opportunity.csv --result-format csv --wait 0 --all-rows --target-org me@acme.com --json"
        );
    }

    #[test]
    fn moves_files_without_replacing() {
        let dir = private_dir("test-move").unwrap();
        let src = dir.join("a.csv");
        std::fs::write(&src, "x").unwrap();
        std::fs::write(dir.join("Export.csv"), "old").unwrap();
        let (path, name) = move_to_downloads(&dir, &src, "Export", "csv").unwrap();
        assert_eq!(name, "Export (2).csv");
        assert_eq!(std::fs::read_to_string(path).unwrap(), "x");
        assert_eq!(
            std::fs::read_to_string(dir.join("Export.csv")).unwrap(),
            "old"
        );
        assert!(!src.exists());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
