// Import on the Import & Export page: choose what to do and the object, choose a
// file, match its columns to fields, then check the rows and load them with the
// Bulk API, following the job until Salesforce is done and showing what failed.

import { ChevronDown, Download, FileSpreadsheet, FileText, Info, RotateCw, Upload } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { getBackend } from '../lib/backend';
import {
  OPERATIONS,
  autoMap,
  buildPlan,
  dayFirstHere,
  decimalCommaHere,
  fieldText,
  jobDone,
  jobStateText,
  lookupKeys,
  lookupTarget,
  mapProblems,
  matchFields,
  problemText,
  recordsText,
  requiredOnInsert,
  runText,
  targetFields,
  viaProblem,
  type CheckResult,
  type ColumnMap,
  type FileInfo,
  type ImportResults,
  type JobInfo,
  type Operation,
  type SaveWhich,
} from '../lib/dataio';
import type { Cell, ObjectInfo } from '../lib/soql';
import { errorText, isSfError, type Org, type ProductionOrg } from '../lib/types';
import { refreshProps } from '../lib/refresh';
import { cmd, useStore } from '../state/store';
import { useUi } from '../theme/theme';
import { Hint, Labeled, Note, ObjectPicker, Step, Steps, type DataPrefs } from './DataIO';
import { DataTable, MenuButton, RunError, ShowSaved, rowsText, type TableSort } from './Page';
import { Meter, StatCard, Tabs } from './Panels';
import { PrimaryButton, SecondaryButton, Spinner, Switch, fieldStyle } from './ui';

/** Production orgs confirmed on this page this session, by username. */
const confirmedOrgs = new Map<string, string>();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A load that has started: the org and job, and what it was for. */
interface Load {
  org: Org;
  id: string;
  total: number;
  info: ObjectInfo | null;
  op: Operation;
  hard: boolean;
  job: JobInfo | null;
}

type Run =
  | { at: 'idle' }
  | { at: 'confirm' }
  | { at: 'starting' }
  | { at: 'failed'; error: unknown }
  | ({ at: 'running' | 'reading' | 'stopping' } & Load)
  | ({ at: 'lost'; error: unknown } & Load)
  | ({ at: 'done'; results: ImportResults | null } & Load);

type Check = { key: string; at: 'checking' } | { key: string; at: 'done'; result: CheckResult } | { key: string; at: 'error'; error: unknown };

const VERBING: Record<Operation, string> = { insert: 'Inserting', update: 'Updating', upsert: 'Upserting', delete: 'Deleting' };
const DONE: Record<Operation, string> = { insert: 'inserted', update: 'updated', upsert: 'saved', delete: 'deleted' };

/** The file's name without its extension, for the files saved from it. */
const baseName = (name: string) => name.replace(/\.[^.]+$/, '') || 'records';

export function ImportPanel({ visible, org, prefs, save }: { visible: boolean; org: Org; prefs: DataPrefs; save: (p: Partial<DataPrefs>) => void }) {
  const { act, native } = useStore();
  const { t } = useUi();
  const op = prefs.op;
  const [hard, setHard] = useState(false);

  // The object and its fields.
  const infoKey = prefs.object ? `${org.username}|${prefs.object}` : null;
  const [info, setInfo] = useState<{ key: string; value: ObjectInfo } | { key: string; error: unknown } | null>(null);
  useEffect(() => {
    if (!infoKey || !prefs.object || info?.key === infoKey) return;
    let gone = false;
    act
      .describeObject(org, prefs.object, false)
      .then((value) => !gone && setInfo({ key: infoKey, value }))
      .catch((error) => !gone && setInfo({ key: infoKey, error }));
    return () => {
      gone = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [infoKey]);
  const described = info?.key === infoKey && 'value' in info ? info.value : null;
  const describeError = info?.key === infoKey && 'error' in info ? info.error : null;
  const label = described?.label ?? prefs.object ?? '';
  const objectProblem = !described
    ? null
    : op === 'insert' && !described.createable
      ? `Salesforce doesn’t let you create ${label} records.`
      : op === 'update' && !described.updateable
        ? `Salesforce doesn’t let you change ${label} records.`
        : op === 'upsert' && !(described.createable && described.updateable)
          ? `Upsert both creates and changes records, and Salesforce doesn’t let you do both to ${label} records.`
          : op === 'delete' && !described.deletable
            ? `Salesforce doesn’t let you delete ${label} records.`
            : null;

  // The file.
  const [file, setFile] = useState<FileInfo | null>(null);
  const [opening, setOpening] = useState(false);
  const [fileError, setFileError] = useState<unknown>(null);
  const [dragging, setDragging] = useState(false);
  const [preview, setPreview] = useState(false);

  // The load.
  const [run, setRun] = useState<Run>({ at: 'idle' });
  const runId = useRef(0);
  const [askProd, setAskProd] = useState<ProductionOrg | null>(null);
  const busy = run.at !== 'idle' && run.at !== 'confirm' && run.at !== 'failed';
  useEffect(
    () => () => {
      runId.current++;
    },
    [],
  );

  const open = async (path: string, sheet: string | null = null) => {
    setOpening(true);
    setFileError(null);
    try {
      const b = await getBackend();
      const f = await b.dataFileOpen(path, sheet);
      setFile(f);
      setPreview(false);
      setRun({ at: 'idle' });
      setAskProd(null);
    } catch (e) {
      setFileError(e);
    } finally {
      setOpening(false);
    }
  };
  const choose = async () => {
    try {
      const b = await getBackend();
      const path = await b.dataFilePick();
      if (path) await open(path);
    } catch (e) {
      setFileError(e);
    }
  };
  const forget = () => {
    setFile(null);
    setRun({ at: 'idle' });
    setAskProd(null);
    getBackend()
      .then((b) => b.dataFileClose())
      .catch(() => {});
  };

  // Files dropped on the window, while this tab shows and nothing runs.
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    if (!visible || busy || !native) return;
    let stop: (() => void) | null = null;
    let gone = false;
    getBackend()
      .then((b) =>
        b.onFileDrop((e) => {
          if (document.querySelector('[aria-modal="true"]')) return;
          if (e.type === 'over') setDragging(true);
          else if (e.type === 'leave') setDragging(false);
          else {
            setDragging(false);
            if (e.paths[0]) openRef.current(e.paths[0]);
          }
        }),
      )
      .then((un) => {
        if (gone) un();
        else stop = un;
      })
      .catch(() => {});
    return () => {
      gone = true;
      stop?.();
      setDragging(false);
    };
  }, [visible, busy, native]);

  // Columns to fields: matched by name for each file, object and operation, then as the person changes them.
  const mapKey = file && described ? `${file.path}|${file.sheet}|${file.columns.join('\u0001')}|${infoKey}|${op}` : null;
  const auto = useMemo(() => (mapKey && file && described ? { key: mapKey, ...autoMap(file.columns, described, op) } : null), [mapKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const [edited, setEdited] = useState<{ key: string; map: ColumnMap[]; notes: (string | null)[] } | null>(null);
  const current = edited && edited.key === mapKey ? edited : auto;
  const setColumn = (i: number, m: ColumnMap) => {
    if (!current) return;
    const map = current.map.slice();
    const notes = current.notes.slice();
    map[i] = m;
    notes[i] = null;
    setEdited({ key: current.key, map, notes });
  };

  // Objects that lookups point to, described to find their external ID fields.
  const [related, setRelated] = useState<Record<string, { value: ObjectInfo } | 'loading' | 'error'>>({});
  const relKey = (o: string) => `${org.username}|${o.toLowerCase()}`;
  const relatedOf = (o: string) => {
    const r = related[relKey(o)];
    return r && typeof r === 'object' ? r.value : null;
  };
  const lookupOf = (name: string | null) => (name && described ? described.fields.find((f) => f.name === name) : undefined);
  const wanted = [...new Set((current?.map ?? []).map((m) => lookupTarget(lookupOf(m.field) ?? ({} as never)) ?? '').filter(Boolean))];
  useEffect(() => {
    for (const o of wanted) {
      const key = relKey(o);
      if (related[key]) continue;
      setRelated((p) => ({ ...p, [key]: 'loading' }));
      act
        .describeObject(org, o, false)
        .then((value) => setRelated((p) => ({ ...p, [key]: { value } })))
        .catch(() => setRelated((p) => ({ ...p, [key]: 'error' })));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted.join(), org.username]);

  // A column matched to a lookup by a field that turns out not to be an external ID is left out, saying why.
  useEffect(() => {
    if (!current || !described) return;
    let changed = false;
    const map = current.map.slice();
    const notes = current.notes.slice();
    current.map.forEach((m, i) => {
      if (!m.field || !m.via) return;
      const target = lookupTarget(lookupOf(m.field) ?? ({} as never));
      const rel = target ? relatedOf(target) : null;
      const problem = rel ? viaProblem(m.via, rel) : target && related[relKey(target)] === 'error' ? `sfDesk couldn’t read ${target}’s fields, so it can’t find records by ${m.via}.` : null;
      if (problem) {
        map[i] = { field: null, via: null };
        notes[i] = problem;
        changed = true;
      }
    });
    if (changed) setEdited({ key: current.key, map, notes });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, related]);

  // Upsert's match field: the person's choice, or an external ID field a column goes to, or Id.
  const [matchPick, setMatchPick] = useState<{ key: string; field: string } | null>(null);
  const matchOptions = described ? matchFields(described) : [];
  const mappedNames = new Set((current?.map ?? []).filter((m) => m.field && !m.via).map((m) => m.field as string));
  const matchBy = op !== 'upsert' ? null : matchPick?.key === infoKey ? matchPick.field : (matchOptions.find((f) => f.name !== 'Id' && mappedNames.has(f.name))?.name ?? 'Id');

  const problems = described && current ? mapProblems(described, current.map, op, matchBy) : [];
  const waiting = (current?.map ?? []).some((m) => {
    const target = m.via ? lookupTarget(lookupOf(m.field) ?? ({} as never)) : null;
    return !!target && !relatedOf(target);
  });
  const dayFirst = useMemo(() => dayFirstHere(), []);
  const decimalComma = useMemo(() => decimalCommaHere(), []);
  const plan =
    described && current && file && !objectProblem && !problems.length && !waiting
      ? buildPlan({ info: described, map: current.map, op, hardDelete: hard, matchBy, related: relatedOf, clearBlanks: prefs.clearBlanks, dates: prefs.dates, dayFirst, decimalComma })
      : null;
  const planKey = plan && file ? `${file.path}|${file.sheet}|${file.rows}|${JSON.stringify(plan)}` : null;

  // Every row is checked as soon as the mapping is complete, and again after each change.
  const [check, setCheck] = useState<Check | null>(null);
  useEffect(() => {
    if (!planKey || !plan || busy || check?.key === planKey) return;
    setCheck({ key: planKey, at: 'checking' });
    const timer = setTimeout(() => {
      getBackend()
        .then((b) => b.dataImportCheck(plan))
        // A check of the same mapping that started later (the one right before a load) wins.
        .then((result) => setCheck((c) => (c?.key === planKey && !(c.at === 'done' && c.result.id > result.id) ? { key: planKey, at: 'done', result } : c)))
        .catch((error) => setCheck((c) => (c?.key === planKey ? { key: planKey, at: 'error', error } : c)));
    }, 250);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planKey, busy]);
  const checked = check && check.key === planKey ? check : null;
  const ready = checked?.at === 'done' ? checked.result.ready : 0;

  // ---------------------------------------------------------------------------
  // Running the load
  // ---------------------------------------------------------------------------

  const follow = async (my: number, load: Load) => {
    let delay = 800;
    for (;;) {
      await sleep(delay);
      if (my !== runId.current) return;
      let job: JobInfo;
      try {
        const r = await act.tool(load.org, cmd.dataJob(load.org.target, load.id, false), (b, target) => b.dataJob(target, load.id, false), true);
        job = r.result as JobInfo;
      } catch (error) {
        if (my === runId.current) setRun((p) => ('id' in p ? { ...p, ...load, at: 'lost', error } : p));
        return;
      }
      if (my !== runId.current) return;
      if (!jobDone(job.state)) {
        setRun((p) => (p.at === 'running' || p.at === 'stopping' ? { ...p, job } : p));
        delay = Math.min(4000, delay + 400);
        continue;
      }
      if (job.processed === 0) {
        setRun({ ...load, at: 'done', job, results: null });
        return;
      }
      setRun({ ...load, at: 'reading', job });
      try {
        const r = await act.tool(load.org, cmd.dataResults(load.org.target, load.id), (b, target) => b.dataImportResults(target, load.id));
        if (my === runId.current) setRun({ ...load, at: 'done', job, results: r.result as ImportResults });
      } catch (error) {
        if (my === runId.current) setRun({ ...load, at: 'lost', job, error });
      }
      return;
    }
  };

  const begin = async (confirmed: string | null) => {
    if (!plan || !file) return;
    const my = ++runId.current;
    setAskProd(null);
    setRun({ at: 'starting' });
    try {
      const b = await getBackend();
      // Checked again right before sending, so the file Salesforce gets matches what's shown.
      const result = await b.dataImportCheck(plan);
      if (my !== runId.current) return;
      if (planKey) setCheck({ key: planKey, at: 'done', result });
      if (!result.ready) {
        setRun({ at: 'idle' });
        return;
      }
      const key = confirmed ?? confirmedOrgs.get(org.username) ?? null;
      // The load sends exactly the upload this check made, never a later or earlier one.
      const r = await act.tool(org, cmd.dataLoad(org.target, plan.operation, plan.object, plan.externalId), (bb, target) => bb.dataImportStart(target, result.id, key));
      if (key) confirmedOrgs.set(org.username, key);
      if (my !== runId.current) return;
      const { jobId, records } = r.result as { jobId: string; records: number };
      const load: Load = { org, id: jobId, total: records, info: described, op, hard, job: null };
      setRun({ ...load, at: 'running' });
      follow(my, load);
    } catch (e) {
      if (my !== runId.current) return;
      if (isSfError(e) && e.kind === 'production' && e.production) {
        setAskProd(e.production);
        setRun({ at: 'idle' });
      } else setRun({ at: 'failed', error: e });
    }
  };

  const stop = async () => {
    if (run.at !== 'running') return;
    const load = run;
    setRun({ ...load, at: 'stopping' });
    try {
      await act.tool(load.org, cmd.dataAbort(load.org.target, load.id, false), (b, target) => b.dataJobAbort(target, load.id, false));
    } catch (e) {
      // It may have finished meanwhile; following it shows how it ended.
      act.toast(`Couldn’t stop the job: ${errorText(e)}`, 'error');
      setRun((p) => (p.at === 'stopping' ? { ...p, at: 'running' } : p));
    }
  };

  const retry = () => {
    if (run.at !== 'lost') return;
    const my = ++runId.current;
    const { error: _e, at: _a, ...load } = run;
    setRun({ ...load, at: 'running' });
    follow(my, load);
  };

  const [saved, setSaved] = useState<string | null>(null);
  const saveRows = async (which: SaveWhich, format: 'csv' | 'xlsx', name: string, check?: number) => {
    try {
      const b = await getBackend();
      const f = await b.dataResultsSave(which, format, name, check);
      setSaved(f);
      act.toast(`Saved ${f} in Downloads`);
    } catch (e) {
      act.toast(`Couldn’t save: ${errorText(e)}`, 'error');
    }
  };
  const saveMenu = (which: SaveWhich, label: string, name: string) => (
    <MenuButton
      Icon={Download}
      label={label}
      items={[
        { label: 'Excel workbook (.xlsx)', onPick: () => saveRows(which, 'xlsx', name) },
        { label: 'CSV file', onPick: () => saveRows(which, 'csv', name) },
      ]}
    />
  );

  // ---------------------------------------------------------------------------
  // The page
  // ---------------------------------------------------------------------------

  const fileDone = !!file;
  const mapDone = !!plan;
  const opInfo = OPERATIONS.find((o) => o.key === op)!;
  const targets = useMemo(() => {
    if (!described) return [];
    return targetFields(described, op).sort((a, b) => (a.name === 'Id' ? -1 : b.name === 'Id' ? 1 : (a.label || a.name).localeCompare(b.label || b.name)));
  }, [described, op]);
  const mappedCount = (current?.map ?? []).filter((m) => m.field).length;
  const dateMapped = !!plan?.fields.some((f) => f.type === 'date' || f.type === 'datetime');
  const timeMapped = !!plan?.fields.some((f) => f.type === 'datetime');

  return (
    <Steps visible={visible}>
      <Step n={1} title="What to do" done={!!described && !objectProblem} off={busy}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: 18 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <span style={{ fontSize: 12, fontWeight: 600, color: t.text2 }}>Operation</span>
            <Tabs items={OPERATIONS.map((o) => ({ key: o.key, label: o.label }))} value={op} onChange={(k) => save({ op: k })} label="Operation" style={{ alignSelf: 'flex-start', minHeight: 32, alignItems: 'center', boxSizing: 'border-box' }} />
          </div>
          <ObjectPicker org={org} value={prefs.object} onPick={(object) => save({ object })} label="Object" />
        </div>
        <Hint>{opInfo.does}</Hint>
        {op === 'delete' && (
          <div style={{ maxWidth: 520 }}>
            <Switch on={hard} onClick={() => setHard((h) => !h)} title="Delete for good (hard delete)" hint="Skips the Recycle Bin, so the records can’t be restored. Needs the Bulk API Hard Delete permission." />
          </div>
        )}
        {prefs.object && !described && !describeError && (
          <Hint>
            <Spinner size={10} /> Reading {prefs.object}’s fields…
          </Hint>
        )}
        {!!describeError && <RunError error={describeError} org={org} />}
        {objectProblem && <Note tone="amber">{objectProblem}</Note>}
      </Step>

      <Step n={2} title="File" done={fileDone} off={busy}>
        {file ? (
          <FileCard file={file} opening={opening} onSheet={(sheet) => open(file.path, sheet)} onReload={() => open(file.path, file.sheet)} reloadKey={run.at === 'idle' || run.at === 'confirm' || run.at === 'failed'} onChoose={choose} onForget={forget} preview={preview} onPreview={() => setPreview((p) => !p)} />
        ) : (
          <DropZone dragging={dragging} opening={opening} native={native} onChoose={choose} />
        )}
        {!!fileError && <RunError error={fileError} org={org} />}
      </Step>

      <Step
        n={3}
        title="Columns and fields"
        done={mapDone}
        off={busy || !file || !described || !!objectProblem}
        aside={current && file ? <Hint>{`${mappedCount} of ${file.columns.length} columns go to fields`}</Hint> : undefined}
      >
        {!file || !described ? (
          <Hint>Choose an object and a file first.</Hint>
        ) : (
          current && (
            <>
              {op === 'upsert' && (
                <Labeled label="Match records by" style={{ maxWidth: 320 }}>
                  <NativeSelect value={matchBy ?? 'Id'} onChange={(v) => setMatchPick({ key: infoKey!, field: v })} options={matchOptions.map((f) => ({ value: f.name, label: f.name === 'Id' ? 'Record Id' : fieldText(f) }))} label="Match records by" />
                  <Hint>{matchOptions.length > 1 ? 'Rows whose value matches a record change it; the others become new records.' : `${label} has no external ID fields, so upsert matches by Id. Rows without one become new records.`}</Hint>
                </Labeled>
              )}
              {problems.map((p) => (
                <Note key={p} tone="amber">
                  {p}
                </Note>
              ))}
              <div role="table" aria-label="Columns and fields" style={{ border: `1px solid ${t.divider}`, borderRadius: t.cardRadius, background: t.contentBg }}>
                <div role="row" style={{ ...GRID, padding: '7px 12px', borderBottom: `1px solid ${t.divider}`, fontSize: 11.5, fontWeight: 600, color: t.text2, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  <span role="columnheader">Column in the file</span>
                  <span role="columnheader">Example values</span>
                  <span role="columnheader">Goes to</span>
                </div>
                {file.columns.map((col, i) => {
                  const m = current.map[i] ?? { field: null, via: null };
                  const f = lookupOf(m.field);
                  const target = f ? lookupTarget(f) : null;
                  const rel = target ? related[relKey(target)] : undefined;
                  const keys = rel && typeof rel === 'object' ? lookupKeys(rel.value) : [];
                  const examples = file.examples[i] ?? [];
                  return (
                    <div role="row" key={i} style={{ ...GRID, alignItems: 'start', padding: '8px 12px', borderTop: i ? `1px solid ${t.divider}` : undefined }}>
                      <span role="cell" style={{ paddingTop: 6, fontSize: 13, fontWeight: 600, overflowWrap: 'anywhere' }}>
                        {col}
                      </span>
                      <span role="cell" title={examples.join('\n')} style={{ paddingTop: 7, fontSize: 12.5, color: examples.length ? t.text2 : t.dashed, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {examples.length ? examples.join(', ') : 'Empty'}
                      </span>
                      <div role="cell" style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}>
                        <NativeSelect
                          label={`Field for ${col}`}
                          value={m.field ?? ''}
                          onChange={(v) => setColumn(i, { field: v || null, via: null })}
                          options={[{ value: '', label: 'Not imported' }, ...targets.map((x) => ({ value: x.name, label: `${fieldText(x)}${op === 'insert' && requiredOnInsert(x) ? ' · required' : ''}` }))]}
                          on={!!m.field}
                        />
                        {target && (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                            <span style={{ flex: '0 0 auto', fontSize: 12, color: t.text2 }}>Find the {(rel && typeof rel === 'object' ? rel.value.label : target)?.toLowerCase()} by</span>
                            <NativeSelect
                              label={`How ${col} finds the related record`}
                              value={m.via ?? ''}
                              onChange={(v) => setColumn(i, { field: m.field, via: v || null })}
                              options={[{ value: '', label: 'Record Id' }, ...keys.map((k) => ({ value: k.name, label: fieldText(k) }))]}
                              disabled={rel === 'loading' || !rel}
                              small
                            />
                          </div>
                        )}
                        {current.notes[i] && <Hint>{current.notes[i]}</Hint>}
                      </div>
                    </div>
                  );
                })}
              </div>
              {(op === 'update' || op === 'upsert' || dateMapped) && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 18 }}>
                  {(op === 'update' || op === 'upsert') && (
                    <Labeled label="Blank cells" style={{ width: 260 }}>
                      <NativeSelect
                        label="Blank cells"
                        value={prefs.clearBlanks ? 'clear' : 'keep'}
                        onChange={(v) => save({ clearBlanks: v === 'clear' })}
                        options={[
                          { value: 'keep', label: 'Leave the field as it is' },
                          { value: 'clear', label: 'Clear the field' },
                        ]}
                      />
                      {prefs.clearBlanks && <Hint>Required fields and checkboxes keep their value.</Hint>}
                    </Labeled>
                  )}
                  {dateMapped && (
                    <Labeled label="Dates like 03/04/2026" style={{ width: 280 }}>
                      <NativeSelect
                        label="Dates like 03/04/2026"
                        value={prefs.dates}
                        onChange={(v) => save({ dates: v as DataPrefs['dates'] })}
                        options={[
                          { value: 'auto', label: 'Work it out from the file' },
                          { value: 'mdy', label: 'Month first: March 4' },
                          { value: 'dmy', label: 'Day first: 3 April' },
                        ]}
                      />
                      {timeMapped && <Hint>Times without a time zone are read as this computer’s time.</Hint>}
                    </Labeled>
                  )}
                </div>
              )}
              {waiting && (
                <Hint>
                  <Spinner size={10} /> Reading the fields of related objects…
                </Hint>
              )}
            </>
          )
        )}
      </Step>

      <Step n={4} title="Check and load" off={!plan && !busy}>
        {run.at === 'idle' || run.at === 'confirm' || run.at === 'starting' || run.at === 'failed' ? (
          <>
            {!plan ? (
              <Hint>Finish the steps above, and sfDesk checks every row before anything is sent.</Hint>
            ) : !checked || checked.at === 'checking' ? (
              <Hint>
                <Spinner size={10} /> Checking {rowsText(file?.rows ?? 0)}…
              </Hint>
            ) : checked.at === 'error' ? (
              <RunError error={checked.error} org={org} />
            ) : (
              <CheckSummary result={checked.result} excel={!!file?.excel} onSave={file ? () => saveRows('setAside', file.excel ? 'xlsx' : 'csv', `${baseName(file.name)} - problems`, checked.result.id) : undefined} />
            )}
            {askProd && (
              <Note tone="red">
                <strong>{askProd.orgId ? `${org.name} is a production org.` : `sfDesk couldn’t check what kind of org ${org.name} is,`}</strong>{' '}
                {askProd.orgId ? `Salesforce reports it as ${askProd.orgName ?? 'this org'}${askProd.edition ? ` (${askProd.edition})` : ''}.` : 'so it treats it as production.'} Loading changes real data that people and automations use.
              </Note>
            )}
            {run.at === 'confirm' && plan && (
              <Note tone="red">
                <strong>
                  Delete {recordsText(ready, described)} from {org.name}?
                </strong>{' '}
                {hard ? 'They’re deleted for good and can’t be restored.' : 'They go to the Recycle Bin, where they can be restored for 15 days.'}
              </Note>
            )}
            {run.at === 'failed' && <RunError error={run.error} org={org} />}
            {plan && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <PrimaryButton
                  danger={op === 'delete' || !!askProd}
                  disabled={!ready || run.at === 'starting'}
                  onClick={() => {
                    if (op === 'delete' && run.at !== 'confirm' && !askProd) setRun({ at: 'confirm' });
                    else begin(askProd?.confirm ?? null);
                  }}
                >
                  {run.at === 'starting' && <Spinner size={12} color="#fff" />}
                  {run.at === 'starting' ? 'Sending…' : `${runText(op, ready, described, hard)}${askProd ? ' on production' : ''}`}
                </PrimaryButton>
                {(run.at === 'confirm' || askProd) && (
                  <SecondaryButton
                    onClick={() => {
                      setRun({ at: 'idle' });
                      setAskProd(null);
                    }}
                  >
                    Cancel
                  </SecondaryButton>
                )}
              </div>
            )}
          </>
        ) : run.at === 'done' ? (
          <Finished
            run={run}
            saved={saved}
            saveMenu={saveMenu}
            fileName={file ? baseName(file.name) : (run.info?.name ?? 'records')}
            onAnother={() => {
              forget();
              setSaved(null);
            }}
            onDone={() => {
              setRun({ at: 'idle' });
              setSaved(null);
            }}
          />
        ) : (
          <Progress run={run} onStop={stop} onRetry={retry} />
        )}
      </Step>
    </Steps>
  );
}

const GRID: CSSProperties = { display: 'grid', gridTemplateColumns: 'minmax(110px, 1fr) minmax(110px, 1.1fr) minmax(220px, 1.5fr)', columnGap: 14 };

/** A native menu in the field style. `on` shows the choice in the accent color. */
function NativeSelect({ value, options, onChange, label, on, disabled, small }: { value: string; options: { value: string; label: string }[]; onChange: (v: string) => void; label: string; on?: boolean; disabled?: boolean; small?: boolean }) {
  const { t, selBg } = useUi();
  return (
    <span style={{ position: 'relative', display: 'flex', alignItems: 'center', minWidth: 0, flex: '1 1 auto' }}>
      <select
        aria-label={label}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        style={{ ...fieldStyle(t), appearance: 'none', WebkitAppearance: 'none', width: '100%', height: small ? 28 : 32, padding: '0 28px 0 10px', fontSize: small ? 12.5 : 13, fontFamily: 'inherit', background: on ? selBg : t.fieldBg, color: on ? t.accentText : t.text, fontWeight: on ? 600 : 400, textOverflow: 'ellipsis', opacity: disabled ? 0.6 : 1 }}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <ChevronDown size={13} strokeWidth={2.2} aria-hidden style={{ position: 'absolute', right: 9, pointerEvents: 'none', color: t.text2 }} />
    </span>
  );
}

function DropZone({ dragging, opening, native, onChoose }: { dragging: boolean; opening: boolean; native: boolean; onChoose: () => void }) {
  const { t, a, selBg } = useUi();
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 14,
        flexWrap: 'wrap',
        padding: '18px 18px',
        borderRadius: t.cardRadius,
        border: `1.5px dashed ${dragging ? t.accent : t.dashed}`,
        background: dragging ? selBg : 'transparent',
        transition: 'background 0.12s, border-color 0.12s',
      }}
    >
      <span aria-hidden style={{ width: 40, height: 40, flex: '0 0 auto', borderRadius: 10, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: `rgba(${a.rgb}, 0.12)`, color: t.accentText }}>
        {opening ? <Spinner size={16} /> : <Upload size={19} strokeWidth={2} />}
      </span>
      <span style={{ flex: '1 1 220px', display: 'flex', flexDirection: 'column', gap: 2 }}>
        <strong style={{ fontSize: 13.5 }}>{opening ? 'Reading the file…' : native ? 'Drop a CSV or Excel file here' : 'Choose a CSV or Excel file'}</strong>
        <span style={{ fontSize: 12.5, color: t.text2 }}>The first row names the columns. Excel files can have several sheets.</span>
      </span>
      <SecondaryButton onClick={onChoose} disabled={opening}>
        Choose file…
      </SecondaryButton>
    </div>
  );
}

/** `reloadKey`: ⌘R reads the file again too, but not over an import that runs or shows its results. */
function FileCard({ file, opening, onSheet, onReload, reloadKey, onChoose, onForget, preview, onPreview }: { file: FileInfo; opening: boolean; onSheet: (s: string) => void; onReload: () => void; reloadKey: boolean; onChoose: () => void; onForget: () => void; preview: boolean; onPreview: () => void }) {
  const { t, a, mac } = useUi();
  const [sort, setSort] = useState<TableSort>(null);
  const Icon = file.excel ? FileSpreadsheet : FileText;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', padding: '10px 12px', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, background: t.contentBg }}>
        <span aria-hidden style={{ width: 36, height: 36, flex: '0 0 auto', borderRadius: 9, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: file.excel ? 'rgba(33,115,70,0.14)' : `rgba(${a.rgb}, 0.12)`, color: file.excel ? '#1d7a46' : t.accentText }}>
          {opening ? <Spinner size={15} /> : <Icon size={18} strokeWidth={2} />}
        </span>
        <span style={{ flex: '1 1 240px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
          <strong title={file.path} style={{ fontSize: 13.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {file.name}
          </strong>
          <span style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 12.5, color: t.text2 }}>
            {rowsText(file.rows)} · {file.columns.length} {file.columns.length === 1 ? 'column' : 'columns'}
            {file.sheets.length > 1 && file.sheet ? (
              <>
                {' · Sheet'}
                <span style={{ width: 170 }}>
                  <NativeSelect label="Sheet" value={file.sheet} onChange={onSheet} options={file.sheets.map((s) => ({ value: s, label: s }))} small />
                </span>
              </>
            ) : file.sheet ? (
              ` · Sheet ${file.sheet}`
            ) : null}
          </span>
        </span>
        <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <SecondaryButton onClick={onPreview} style={{ height: 28, fontSize: 12.5 }} aria-pressed={preview}>
            {preview ? 'Hide rows' : 'Show rows'}
          </SecondaryButton>
          <SecondaryButton onClick={onReload} disabled={opening} {...(reloadKey ? refreshProps(mac, 'Read the file again, after changing it', { what: 'Read the file again' }) : { title: 'Read the file again, after changing it' })} style={{ height: 28, fontSize: 12.5 }}>
            <RotateCw size={13} strokeWidth={2} aria-hidden />
            Read again
          </SecondaryButton>
          <SecondaryButton onClick={onChoose} disabled={opening} style={{ height: 28, fontSize: 12.5 }}>
            Choose another…
          </SecondaryButton>
          <SecondaryButton onClick={onForget} disabled={opening} style={{ height: 28, fontSize: 12.5 }} title="Close the file">
            Close
          </SecondaryButton>
        </span>
      </div>
      {file.notes.map((n) => (
        <span key={n} style={{ display: 'flex', alignItems: 'flex-start', gap: 6, fontSize: 12, color: t.text2 }}>
          <Info size={13} strokeWidth={2} aria-hidden style={{ flex: '0 0 auto', marginTop: 1 }} />
          {n}
        </span>
      ))}
      {preview && (
        <div style={{ maxHeight: 300, overflow: 'auto', border: `1px solid ${t.divider}`, borderRadius: t.cardRadius }}>
          <DataTable columns={file.columns} rows={file.preview as Cell[][]} max={20} sort={sort} onSort={setSort} />
        </div>
      )}
    </div>
  );
}

function CheckSummary({ result, excel, onSave }: { result: CheckResult; excel: boolean; onSave?: () => void }) {
  const { t } = useUi();
  const [all, setAll] = useState(false);
  if (!result.setAside) {
    return <Note tone="green">{result.rows === 1 ? 'The row is ready.' : `All ${rowsText(result.rows)} are ready.`}</Note>;
  }
  const shown = all ? result.problems : result.problems.slice(0, 6);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <Note tone={result.ready ? 'amber' : 'red'}>
        {result.ready
          ? `${result.setAside.toLocaleString()} of ${rowsText(result.rows)} ${result.setAside === 1 ? 'has a problem, so it’s' : 'have problems, so they’re'} left out. The other ${rowsText(result.ready)} can go.`
          : 'None of the rows can be loaded. Fix the file, then read it again.'}
      </Note>
      <ul style={{ margin: 0, padding: '0 0 0 18px', display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13, lineHeight: 1.45 }}>
        {shown.map((p) => (
          <li key={`${p.field}|${p.message}`}>{problemText(p, excel)}</li>
        ))}
      </ul>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        {result.problems.length > shown.length && (
          <button type="button" className="od-act" onClick={() => setAll(true)} style={{ height: 28, padding: '0 8px', border: 0, borderRadius: t.btnRadius, background: 'transparent', color: t.accentText, fontSize: 12.5 }}>
            Show all {result.problems.length} problems
          </button>
        )}
        {onSave && (
          <SecondaryButton onClick={onSave} style={{ height: 28, fontSize: 12.5 }}>
            Save the rows left out
          </SecondaryButton>
        )}
      </div>
    </div>
  );
}

function Progress({ run, onStop, onRetry }: { run: Extract<Run, Load>; onStop: () => void; onRetry: () => void }) {
  const { t } = useUi();
  const job = run.job;
  const processed = job?.processed ?? 0;
  const failed = job?.failed ?? 0;
  const title = `${run.hard ? 'Deleting for good' : VERBING[run.op]} ${recordsText(run.total, run.info)}`;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '12px 14px', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, background: t.contentBg }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        {run.at !== 'lost' && <Spinner size={13} />}
        <span style={{ flex: '1 1 200px', display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
          <strong style={{ fontSize: 13.5 }}>{title}</strong>
          <span style={{ fontSize: 12.5, color: t.text2 }}>
            {run.at === 'reading' ? 'Reading the results…' : run.at === 'stopping' ? 'Stopping…' : run.at === 'lost' ? `On ${run.org.name}` : job ? `${jobStateText(job)} On ${run.org.name}.` : `Sent to ${run.org.name}. Waiting for Salesforce…`}
          </span>
        </span>
        {run.at === 'running' && (
          <SecondaryButton onClick={onStop} style={{ height: 28, fontSize: 12.5 }}>
            Stop
          </SecondaryButton>
        )}
        {run.at === 'lost' && (
          <SecondaryButton onClick={onRetry} style={{ height: 28, fontSize: 12.5 }}>
            Check again
          </SecondaryButton>
        )}
      </div>
      <Meter value={run.total ? processed / run.total : 0} tone="accent" label="Records processed" />
      <span style={{ fontSize: 12.5, color: t.text2, fontVariantNumeric: 'tabular-nums' }}>
        {processed.toLocaleString()} of {run.total.toLocaleString()} processed{failed ? ` · ${failed.toLocaleString()} failed` : ''}
      </span>
      {run.at === 'lost' && <RunError error={run.error} org={run.org} />}
    </div>
  );
}

function Finished({
  run,
  saved,
  saveMenu,
  fileName,
  onAnother,
  onDone,
}: {
  run: Extract<Run, { at: 'done' }>;
  saved: string | null;
  saveMenu: (which: SaveWhich, label: string, name: string) => ReactNode;
  fileName: string;
  onAnother: () => void;
  onDone: () => void;
}) {
  const { t } = useUi();
  const [sort, setSort] = useState<TableSort>(null);
  const r = run.results;
  const job = run.job;
  const failedJob = job?.state === 'Failed';
  const stopped = job?.state === 'Aborted';
  const ok = r?.successful ?? 0;
  const headline = !r
    ? failedJob
      ? 'Salesforce couldn’t load the file.'
      : stopped
        ? 'Stopped before any record was saved.'
        : 'Salesforce didn’t process any rows.'
    : `${recordsText(ok, run.info)} ${run.hard ? 'deleted for good' : DONE[run.op]}${stopped ? ' before the job was stopped' : ''}${r.failed ? `, ${rowsText(r.failed)} failed` : ''}.`;
  const tone: 'green' | 'amber' | 'red' = !r || (!ok && (r.failed || failedJob)) ? 'red' : r.failed || r.unprocessed || stopped || failedJob ? 'amber' : 'green';
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <Note tone={tone}>
        <strong>{headline}</strong>
        {failedJob && job?.errorMessage ? ` ${job.errorMessage}` : ''}
        {!r && !failedJob ? ' Nothing changed in the org.' : ''}
      </Note>
      {r && (
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <StatCard label="Succeeded" value={r.successful.toLocaleString()} tone={r.successful ? 'green' : undefined} />
          <StatCard label="Failed" value={r.failed.toLocaleString()} tone={r.failed ? 'red' : undefined} />
          {(r.unprocessed > 0 || stopped || failedJob) && <StatCard label="Not processed" value={r.unprocessed.toLocaleString()} tone={r.unprocessed ? 'amber' : undefined} />}
        </div>
      )}
      {r && r.errors.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <strong style={{ fontSize: 13 }}>Why rows failed</strong>
          <ul style={{ margin: 0, padding: '0 0 0 18px', display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13, lineHeight: 1.45 }}>
            {r.errors.map((e) => (
              <li key={e.message}>
                {e.message} <span style={{ color: t.text2 }}>({rowsText(e.count)})</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {r && r.failures.rows.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {r.failures.total > r.failures.rows.length && <span style={{ fontSize: 12.5, color: t.text2 }}>The first {r.failures.rows.length.toLocaleString()} of {r.failures.total.toLocaleString()} failed rows. Save them to see all.</span>}
          <div style={{ maxHeight: 320, overflow: 'auto', border: `1px solid ${t.divider}`, borderRadius: t.cardRadius }}>
            <DataTable columns={r.failures.columns} rows={r.failures.rows as Cell[][]} max={500} sort={sort} onSort={setSort} />
          </div>
        </div>
      )}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        {r && r.failed > 0 && saveMenu('failed', 'Save failed rows', `${fileName} - failed`)}
        {r?.hasSuccess && saveMenu('success', run.op === 'insert' ? 'Save new record Ids' : 'Save succeeded rows', `${fileName} - ${run.op === 'insert' ? 'new Ids' : 'succeeded'}`)}
        {r && r.unprocessed > 0 && saveMenu('unprocessed', 'Save rows not processed', `${fileName} - not processed`)}
        {saved && <ShowSaved />}
        <span style={{ flex: 1 }} />
        <SecondaryButton onClick={onDone}>Done</SecondaryButton>
        <PrimaryButton onClick={onAnother}>Load another file</PrimaryButton>
      </div>
    </div>
  );
}
