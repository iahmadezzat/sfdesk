// Pretend files, checks and Bulk API jobs for the Import & Export page in the
// browser preview. The real app reads files and runs sf in the core
// (src-tauri/src/dataio.rs).

import type { CheckResult, FileInfo, ImportResults, JobInfo, Plan, Problem } from './dataio';
import { SIZE } from './mock-query';

const SAMPLE_PATH = '/Users/ahmad/Downloads/sample Opportunity.xlsx';
const CONTACTS_PATH = '/Users/ahmad/Downloads/Contacts.csv';

/** The sample workbook from the project files, as the core reads it. */
const SAMPLE_COLUMNS = ['Id', 'Name', 'Amount', 'CloseDate', 'IsWon', 'Account.Name', 'Region_Code__c', 'LastModifiedDate'];
const SAMPLE_ROWS = [
  ['0065j00000ABCdeAAH', 'Acme Corp - Renewal', '125000', '2026-12-15', 'true', 'Acme Corp', '02134', '2026-11-30T09:15:00.000+0000'],
  ['0065j00000ABCdfAAH', 'Globex - New Business', '48250.5', '2027-01-31', 'false', 'Globex', '00871', '2026-11-29T16:40:00.000+0000'],
  ['0065j00000ABCdgAAH', 'Initech - Upsell', '9900', '2026-12-01', 'true', 'Initech', '1-2', '2026-11-28T11:05:00.000+0000'],
];

const FIRST = ['Ana', 'Ben', 'Chloé', 'Dmitri', 'Esra', 'Farah', 'Gus', 'Hiro', 'Ines', 'Jamal', 'Kai', 'Lena', 'Mateo', 'Nora', 'Omar', 'Priya'];
const LAST = ['Okafor', 'Lindqvist', 'Nakamura', 'García', 'Haddad', 'Novak', 'Silva', 'Chen', 'Müller', 'Rossi', 'Kowalski', 'Dubois', 'Shah', 'Ivanova', 'Park', 'Moreau'];
const CITIES = ['Lisbon', 'Austin', 'Osaka', 'Nairobi', 'Toronto', 'Dubai', 'Berlin', 'Lyon'];
const CONTACT_COLUMNS = ['First Name', 'Last Name', 'Email', 'Phone', 'Account.ERP_Id__c', 'Birthdate', 'Mailing City', 'Notes'];
const CONTACT_ROWS = 2480;

function contactRow(i: number): string[] {
  const first = FIRST[i % FIRST.length];
  const last = LAST[(i * 7) % LAST.length];
  const email = i === 416 ? 'ana(at)example.com' : `${first}.${last}${i}@example.com`.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const birth = i === 1205 ? '31/02/1990' : `${String((i % 12) + 1).padStart(2, '0')}/${String((i % 27) + 1).padStart(2, '0')}/19${60 + (i % 40)}`;
  return [first, last, email, `+1 512 555 ${String(1000 + (i % 9000)).padStart(4, '0')}`, `ERP-${String(100 + (i % 340)).padStart(5, '0')}`, birth, CITIES[i % CITIES.length], i % 9 === 0 ? 'Met at the Austin roadshow' : ''];
}

interface MockFile {
  info: FileInfo;
  row: (i: number) => string[];
}

let opened: MockFile | null = null;
let checked: { plan: Plan; result: CheckResult } | null = null;
let checks = 0;

function examples(columns: string[], rows: number, row: (i: number) => string[]): string[][] {
  return columns.map((_, c) => {
    const seen: string[] = [];
    for (let i = 0; i < Math.min(rows, 500) && seen.length < 3; i++) {
      const v = row(i)[c].trim();
      if (v && !seen.includes(v)) seen.push(v);
    }
    return seen;
  });
}

function file(path: string, columns: string[], rows: number, row: (i: number) => string[], excel: boolean, notes: string[] = []): MockFile {
  return {
    row,
    info: {
      name: path.split('/').pop() ?? path,
      path,
      excel,
      sheets: excel ? ['Opportunity'] : [],
      sheet: excel ? 'Opportunity' : null,
      columns,
      rows,
      examples: examples(columns, rows, row),
      preview: Array.from({ length: Math.min(rows, 20) }, (_, i) => row(i)),
      notes,
    },
  };
}

export const MOCK_PICKED = SAMPLE_PATH;

export function mockOpenFile(path: string): FileInfo {
  const lower = path.toLowerCase();
  if (!/\.(csv|txt|tsv|xlsx|xlsm|xlsb|xls|ods)$/.test(lower)) throw { kind: 'invalid', message: 'sfDesk reads CSV files and Excel workbooks (.csv, .xlsx, .xls).', name: null };
  opened = lower.endsWith('.csv') || path === CONTACTS_PATH ? file(path, CONTACT_COLUMNS, CONTACT_ROWS, contactRow, false) : file(path, SAMPLE_COLUMNS, SAMPLE_ROWS.length, (i) => SAMPLE_ROWS[i], true);
  checked = null;
  return opened.info;
}

export function mockCloseFile() {
  opened = null;
  checked = null;
}

// ---------------------------------------------------------------------------
// Checking rows, roughly as the core does
// ---------------------------------------------------------------------------

const ID = /^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/;
const BOOLS = new Set(['true', 'false', 'yes', 'no', 'y', 'n', '1', '0']);

function issue(t: Plan['fields'][number], raw: string): string | null {
  const v = raw.trim();
  if (!v) return t.required || t.key ? 'is blank' : null;
  if (t.name.includes('.')) return null;
  switch (t.type) {
    case 'id':
    case 'reference':
      return ID.test(v) ? null : 'isn’t a record ID';
    case 'boolean':
      return BOOLS.has(v.toLowerCase()) ? null : 'isn’t true or false';
    case 'int':
    case 'double':
    case 'currency':
    case 'percent':
      return /^-?[\d,]*\.?\d+%?$/.test(v.replace(/[$€£\s]/g, '')) ? null : 'isn’t a number';
    case 'date': {
      const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
      const parts = iso ? [Number(iso[2]), Number(iso[3])] : v.split(/[/.-]/).slice(0, 2).map(Number);
      const [m, d] = iso ? parts : parts[0] > 12 ? [parts[1], parts[0]] : parts;
      return m >= 1 && m <= 12 && d >= 1 && d <= (m === 2 ? 29 : 31) && !(m === 2 && d > 28 && v.startsWith('31')) ? null : 'isn’t a date';
    }
    case 'email':
      return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v) ? null : 'isn’t an email address';
    default:
      if (t.values && !t.values.some((x) => x.toLowerCase() === v.toLowerCase())) return 'isn’t one of the picklist’s values';
      return t.length && v.length > t.length ? `is longer than ${t.length} characters` : null;
  }
}

export function mockCheck(plan: Plan): CheckResult {
  if (!opened) throw { kind: 'invalid', message: 'Choose a file first.', name: null };
  const problems: Problem[] = [];
  let setAside = 0;
  const line = (i: number) => i + 2;
  for (let i = 0; i < opened.info.rows; i++) {
    const row = opened.row(i);
    let bad = false;
    for (const t of plan.fields) {
      const message = issue(t, row[t.column] ?? '');
      if (!message) continue;
      bad = true;
      const p = problems.find((x) => x.field === t.label && x.message === message);
      if (p) {
        p.count++;
        if (p.rows.length < 5) p.rows.push(line(i));
      } else problems.push({ field: t.label, message, count: 1, rows: [line(i)] });
    }
    if (bad) setAside++;
  }
  const result = { id: ++checks, rows: opened.info.rows, ready: opened.info.rows - setAside, setAside, problems };
  checked = { plan, result };
  return result;
}

// ---------------------------------------------------------------------------
// Jobs
// ---------------------------------------------------------------------------

interface MockJob {
  query: boolean;
  started: number;
  total: number;
  fails: number;
  object: string;
  operation: string;
  stopped: number | null;
  name?: string;
  format?: string;
}

const jobs = new Map<string, MockJob>();
let jobCount = 0;

const newJobId = () => `7505j00000${String(4200 + ++jobCount).padStart(5, '0')}AAA`.slice(0, 18);

/** How long a pretend job takes, by its size. */
const duration = (total: number) => Math.min(9000, 1600 + total * 2.5);

export function mockStartImport(check: number): { jobId: string; records: number } {
  if (!checked) throw { kind: 'invalid', message: 'Check the file first.', name: null };
  if (checked.result.id !== check) throw { kind: 'invalid', message: 'The rows were checked again since. Wait for the check to finish and try once more.', name: null };
  const id = newJobId();
  const { plan, result } = checked;
  // The sample's third row breaks a validation rule; big files have a few duplicates.
  const fails = opened?.info.excel ? (plan.fields.some((f) => f.name === 'Region_Code__c') ? 1 : 0) : Math.min(3, result.ready);
  jobs.set(id, { query: false, started: Date.now(), total: result.ready, fails, object: plan.object, operation: plan.operation, stopped: null });
  return { jobId: id, records: result.ready };
}

export function mockStartExport(object: string, name: string, format: string): string {
  const id = newJobId();
  jobs.set(id, { query: true, started: Date.now(), total: SIZE[object] ?? 240, fails: 0, object, operation: 'query', stopped: null, name, format });
  return id;
}

export function mockJob(id: string): JobInfo {
  const j = jobs.get(id);
  if (!j) throw { kind: 'command', message: 'The requested resource does not exist', name: 'NOT_FOUND' };
  const now = j.stopped ?? Date.now();
  const share = Math.min(1, Math.max(0, (now - j.started - 600) / duration(j.total)));
  const processed = Math.round(j.total * share);
  const state = j.stopped ? 'Aborted' : now - j.started < 600 ? 'UploadComplete' : share < 1 ? 'InProgress' : 'JobComplete';
  return { id, state, operation: j.operation, object: j.object, processed, failed: j.query ? 0 : Math.round(j.fails * share), errorMessage: null };
}

export function mockAbort(id: string): JobInfo {
  const j = jobs.get(id);
  if (j && !j.stopped) j.stopped = Date.now();
  return mockJob(id);
}

export function mockResults(id: string): ImportResults {
  const info = mockJob(id);
  const failed = info.failed;
  const excel = opened?.info.excel ?? true;
  const columns = excel ? ['Error', 'Name', 'Amount', 'CloseDate', 'IsWon', 'Region_Code__c'] : ['Error', 'FirstName', 'LastName', 'Email', 'Account.ERP_Id__c'];
  const rows = Array.from({ length: failed }, (_, i) =>
    excel
      ? ['Region code must be 5 digits.', 'Initech - Upsell', '9900', '2026-12-01', 'true', '1-2']
      : [i === 0 ? 'Foreign key external ID: ERP-00377 not found for field ERP_Id__c in entity Account' : 'Use one of these records?', FIRST[i], LAST[i], `${FIRST[i]}.${LAST[i]}@example.com`.toLowerCase(), i === 0 ? 'ERP-00377' : 'ERP-00102'],
  );
  const errors = excel ? (failed ? [{ message: 'Region code must be 5 digits.', count: failed }] : []) : failed ? [{ message: 'Use one of these records?', count: failed - 1 }, { message: 'Foreign key external ID: ERP-00377 not found for field ERP_Id__c in entity Account', count: 1 }].filter((e) => e.count) : [];
  return {
    processed: info.processed,
    successful: info.processed - failed,
    failed,
    unprocessed: info.state === 'Aborted' ? jobs.get(id)!.total - info.processed : 0,
    errors,
    failures: { columns, rows, total: failed },
    hasSuccess: info.processed > failed,
  };
}

export function mockFinishExport(id: string): { file: string | null; records: number } {
  const j = jobs.get(id);
  if (!j) throw { kind: 'invalid', message: 'sfDesk lost track of this export. Export again.', name: null };
  jobs.delete(id);
  return { file: `${j.name}.${j.format}`, records: j.total };
}

export const MOCK_CONTACTS = CONTACTS_PATH;
