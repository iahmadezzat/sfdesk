// Export on the Import & Export page: pick an object's fields, or write a query,
// choose CSV, Excel or JSON, and export with the Bulk API. sfDesk follows the job
// and saves the file in Downloads once Salesforce is done.

import { useEffect, useMemo, useRef, useState } from 'react';
import { exportFields, exportName, exportQuery, exportQueryProblem, exportTypes, recordsText, type ExportFormat, type ExportSaved, type JobInfo, type JobState } from '../lib/dataio';
import { formatSoql } from '../lib/format';
import { parseSelect, type FieldInfo, type ObjectInfo } from '../lib/soql';
import { errorText, type Org } from '../lib/types';
import { cmd, useStore } from '../state/store';
import { useUi } from '../theme/theme';
import { CodeEditor } from './CodeEditor';
import { Hint, Labeled, Note, ObjectPicker, Step, Steps, type DataPrefs } from './DataIO';
import { RunError, ShowSaved } from './Page';
import { SearchField, Tabs } from './Panels';
import { PrimaryButton, SecondaryButton, Spinner, Switch, fieldStyle } from './ui';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const FORMATS: { key: ExportFormat; label: string; ext: string; does: string }[] = [
  { key: 'csv', label: 'CSV', ext: 'csv', does: 'Plain text with a row for each record. Opens in any spreadsheet, and Import reads it back.' },
  { key: 'xlsx', label: 'Excel', ext: 'xlsx', does: 'A workbook with numbers and checkboxes as real values. Over 1,048,575 records, sfDesk saves a CSV file instead.' },
  { key: 'json', label: 'JSON', ext: 'json', does: 'A list of records, for scripts and other tools.' },
];

/** An export that has started. */
interface Job {
  org: Org;
  id: string;
  object: string;
  info: ObjectInfo | null;
  processed: number;
}

type End = { kind: 'saved'; saved: ExportSaved } | { kind: 'stopped' } | { kind: 'failed'; message: string | null } | { kind: 'error'; error: unknown };

type Run =
  | { at: 'idle' }
  | { at: 'starting' }
  | { at: 'failed'; error: unknown }
  | ({ at: 'running' | 'stopping' | 'saving'; state: JobState | null } & Job)
  | ({ at: 'lost'; error: unknown } & Job)
  | ({ at: 'done'; end: End } & Job);

export function ExportPanel({ visible, org, prefs, save }: { visible: boolean; org: Org; prefs: DataPrefs; save: (p: Partial<DataPrefs>) => void }) {
  const { act } = useStore();
  const { t } = useUi();
  const mode = prefs.exportMode;

  // The object and its fields.
  const infoKey = prefs.exportObject ? `${org.username}|${prefs.exportObject}` : null;
  const [info, setInfo] = useState<{ key: string; value: ObjectInfo } | { key: string; error: unknown } | null>(null);
  useEffect(() => {
    if (!infoKey || !prefs.exportObject || info?.key === infoKey) return;
    let gone = false;
    act
      .describeObject(org, prefs.exportObject, false)
      .then((value) => !gone && setInfo({ key: infoKey, value }))
      .catch((error) => !gone && setInfo({ key: infoKey, error }));
    return () => {
      gone = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [infoKey]);
  const described = info?.key === infoKey && 'value' in info ? info.value : null;
  const describeError = info?.key === infoKey && 'error' in info ? info.error : null;

  // The fields to export: all of them until the person changes that.
  const fields = useMemo(() => (described ? exportFields(described).sort((a, b) => (a.name === 'Id' ? -1 : b.name === 'Id' ? 1 : (a.label || a.name).localeCompare(b.label || b.name))) : []), [described]);
  const [pick, setPick] = useState<{ key: string; names: Set<string> } | null>(null);
  const picked = useMemo(() => (pick && pick.key === infoKey ? pick.names : new Set(fields.map((f) => f.name))), [pick, infoKey, fields]);
  const setPicked = (names: Set<string>) => infoKey && setPick({ key: infoKey, names });
  const [where, setWhere] = useState('');
  const [search, setSearch] = useState('');

  // A query of the person's own.
  const [text, setText] = useState('');
  const started = useRef('');
  const builtQuery = described ? exportQuery(described, picked, where) : '';
  const query = mode === 'query' ? text : builtQuery;
  const object = mode === 'query' ? (parseSelect(text)?.object ?? null) : (described?.name ?? null);
  const showMode = (m: 'fields' | 'query') => {
    // The picked fields start the query, one clause to a line, unless the person has edited it.
    if (m === 'query' && mode === 'fields' && (!text.trim() || text === started.current)) {
      const next = described ? builtQuery.replace(` FROM ${described.name}`, `\nFROM ${described.name}`).replace(' WHERE ', '\nWHERE ') : prefs.exportObject ? `SELECT Id\nFROM ${prefs.exportObject}` : '';
      started.current = next;
      setText(next);
    }
    save({ exportMode: m });
  };

  const problem =
    mode === 'fields'
      ? !described
        ? null
        : !picked.size || ![...picked].some((n) => fields.some((f) => f.name === n))
          ? 'Pick at least one field.'
          : exportQueryProblem(builtQuery)
      : !text.trim()
        ? null
        : (exportQueryProblem(text) ?? (object ? null : 'Name the object after FROM.'));
  const canRun = !!query.trim() && !!object && !problem;
  const format = FORMATS.find((f) => f.key === prefs.format) ?? FORMATS[0];
  const name = exportName(object ?? 'Export');

  // ---------------------------------------------------------------------------
  // Running the export
  // ---------------------------------------------------------------------------

  const [run, setRun] = useState<Run>({ at: 'idle' });
  const runId = useRef(0);
  useEffect(
    () => () => {
      runId.current++;
    },
    [],
  );
  const busy = run.at === 'starting' || run.at === 'running' || run.at === 'stopping' || run.at === 'saving' || run.at === 'lost';

  const follow = async (my: number, job: Job) => {
    let delay = 700;
    for (;;) {
      await sleep(delay);
      if (my !== runId.current) return;
      let state: JobInfo;
      try {
        const r = await act.tool(job.org, cmd.dataJob(job.org.target, job.id, true), (b, target) => b.dataJob(target, job.id, true), true);
        state = r.result as JobInfo;
      } catch (error) {
        if (my === runId.current) setRun((p) => ('id' in p && p.id === job.id ? { ...job, processed: p.processed, at: 'lost', error } : p));
        return;
      }
      if (my !== runId.current) return;
      const done = { ...job, processed: state.processed };
      if (state.state === 'Aborted') {
        setRun({ ...done, at: 'done', end: { kind: 'stopped' } });
        return;
      }
      if (state.state === 'Failed') {
        setRun({ ...done, at: 'done', end: { kind: 'failed', message: state.errorMessage ?? null } });
        return;
      }
      if (state.state !== 'JobComplete') {
        setRun((p) => ((p.at === 'running' || p.at === 'stopping') && p.id === job.id ? { ...p, processed: state.processed, state: state.state } : p));
        delay = Math.min(4000, delay + 400);
        continue;
      }
      setRun({ ...done, at: 'saving', state: state.state });
      try {
        const r = await act.tool(job.org, cmd.dataExportResume(job.id), (b) => b.dataExportFinish(job.id));
        if (my === runId.current) setRun({ ...done, at: 'done', end: { kind: 'saved', saved: r.result as ExportSaved } });
      } catch (error) {
        if (my === runId.current) setRun({ ...done, at: 'done', end: { kind: 'error', error } });
      }
      return;
    }
  };

  const begin = async () => {
    if (!canRun || !object) return;
    const my = ++runId.current;
    setRun({ at: 'starting' });
    try {
      // Excel writes numbers and checkboxes as values, so it needs the object's field types.
      let types: ObjectInfo | null = described && described.name.toLowerCase() === object.toLowerCase() ? described : null;
      if (!types && format.key === 'xlsx') types = await act.describeObject(org, object, false).catch(() => null);
      const columns = parseSelect(query)?.fields ?? [];
      const q = query.trim();
      const r = await act.tool(org, cmd.dataExport(org.target, format.key === 'json', prefs.allRows), (b, target) =>
        b.dataExportStart({ target, query: q, format: format.key, allRows: prefs.allRows, name, ...exportTypes(types, columns) }),
      );
      if (my !== runId.current) return;
      const { jobId } = r.result as { jobId: string };
      const job: Job = { org, id: jobId, object, info: types, processed: 0 };
      setRun({ ...job, at: 'running', state: null });
      follow(my, job);
    } catch (e) {
      if (my === runId.current) setRun({ at: 'failed', error: e });
    }
  };

  const stop = async () => {
    if (run.at !== 'running') return;
    const job = run;
    setRun({ ...job, at: 'stopping' });
    try {
      await act.tool(job.org, cmd.dataAbort(job.org.target, job.id, true), (b, target) => b.dataJobAbort(target, job.id, true));
    } catch (e) {
      // It may have finished meanwhile; following it shows how it ended.
      act.toast(`Couldn’t stop the export: ${errorText(e)}`, 'error');
      setRun((p) => (p.at === 'stopping' ? { ...p, at: 'running' } : p));
    }
  };

  const retry = () => {
    if (run.at !== 'lost') return;
    const my = ++runId.current;
    const job: Job = { org: run.org, id: run.id, object: run.object, info: run.info, processed: run.processed };
    setRun({ ...job, at: 'running', state: null });
    follow(my, job);
  };

  // ---------------------------------------------------------------------------
  // The page
  // ---------------------------------------------------------------------------

  const shownFields = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? fields.filter((f) => f.name.toLowerCase().includes(q) || (f.label ?? '').toLowerCase().includes(q)) : fields;
  }, [fields, search]);
  const toggle = (f: FieldInfo) => {
    const next = new Set(picked);
    if (next.has(f.name)) next.delete(f.name);
    else next.add(f.name);
    setPicked(next);
  };
  const pickShown = (on: boolean) => {
    const next = new Set(picked);
    for (const f of shownFields) {
      if (on) next.add(f.name);
      else next.delete(f.name);
    }
    setPicked(next);
  };
  const pickedCount = fields.filter((f) => picked.has(f.name)).length;

  return (
    <Steps visible={visible}>
      <Step n={1} title="What to export" done={canRun} off={busy}>
        <Tabs
          items={[
            { key: 'fields', label: 'Pick fields' },
            { key: 'query', label: 'Write a query' },
          ]}
          value={mode}
          onChange={showMode}
          label="How to choose the records"
          style={{ alignSelf: 'flex-start' }}
        />
        {mode === 'fields' ? (
          <>
            <ObjectPicker
              org={org}
              value={prefs.exportObject}
              onPick={(exportObject) => {
                if (exportObject !== prefs.exportObject) {
                  setWhere('');
                  setSearch('');
                }
                save({ exportObject });
              }}
              label="Object"
            />
            {prefs.exportObject && !described && !describeError && (
              <Hint>
                <Spinner size={10} /> Reading {prefs.exportObject}’s fields…
              </Hint>
            )}
            {!!describeError && <RunError error={describeError} org={org} />}
            {described && (
              <>
                <div style={{ display: 'flex', flexDirection: 'column', border: `1px solid ${t.divider}`, borderRadius: t.cardRadius, background: t.contentBg }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: '8px 10px', borderBottom: `1px solid ${t.divider}` }}>
                    <SearchField value={search} onChange={setSearch} placeholder="Search fields" label="Search fields" width={220} />
                    <SecondaryButton onClick={() => pickShown(true)} style={{ height: 28, fontSize: 12.5 }}>
                      {search.trim() ? 'Pick these' : 'Pick all'}
                    </SecondaryButton>
                    <SecondaryButton onClick={() => pickShown(false)} style={{ height: 28, fontSize: 12.5 }}>
                      {search.trim() ? 'Leave these out' : 'Pick none'}
                    </SecondaryButton>
                    <span style={{ flex: 1 }} />
                    <Hint>
                      {pickedCount} of {fields.length} fields
                    </Hint>
                  </div>
                  <div role="group" aria-label={`${described.label ?? described.name} fields`} style={{ maxHeight: 290, overflowY: 'auto', display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gridAutoRows: 38, alignContent: 'start', gap: 2, padding: 6 }}>
                    {!shownFields.length && <span style={{ padding: '8px 6px', fontSize: 12.5, color: t.text2 }}>No fields match “{search.trim()}”.</span>}
                    {shownFields.map((f) => (
                      <label key={f.name} title={f.name} style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, padding: '4px 6px', borderRadius: t.fieldRadius, fontSize: 13, cursor: 'pointer' }}>
                        <input type="checkbox" checked={picked.has(f.name)} onChange={() => toggle(f)} style={{ flex: '0 0 auto', width: 14, height: 14, margin: 0, accentColor: t.accent }} />
                        <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                          <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{f.label || f.name}</span>
                          {f.label && f.label !== f.name && <span style={{ fontSize: 11.5, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{f.name}</span>}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
                <Labeled label="Only records where (optional)" style={{ maxWidth: 620 }}>
                  <input
                    value={where}
                    onChange={(e) => setWhere(e.target.value)}
                    placeholder={described.fields.some((f) => f.name === 'CreatedDate') ? 'CreatedDate = THIS_YEAR' : "Name LIKE 'A%'"}
                    spellCheck={false}
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="off"
                    style={{ ...fieldStyle(t), height: 32, padding: '0 10px', fontSize: 13, fontFamily: t.mono }}
                  />
                  <Hint>A SOQL condition. Leave it empty to export every record.</Hint>
                </Labeled>
              </>
            )}
          </>
        ) : (
          <CodeEditor
            id="export-soql"
            lang="soql"
            label="Query to export"
            value={text}
            onChange={setText}
            onRun={begin}
            height={140}
            placeholder="SELECT Id, Name, Account.Name FROM Opportunity WHERE IsWon = true"
            format={(q) => formatSoql(q)}
            copyWhat="query"
            toolbar={<span style={{ fontSize: 12.5, color: t.text2 }}>Fields of related records work, like Account.Name. Related lists and totals don’t.</span>}
          />
        )}
        {problem && <Note tone="amber">{problem}</Note>}
      </Step>

      <Step n={2} title="Format" done={canRun} off={busy || !canRun}>
        <Tabs items={FORMATS.map((f) => ({ key: f.key, label: f.label }))} value={format.key} onChange={(f) => save({ format: f })} label="Format" style={{ alignSelf: 'flex-start' }} />
        <Hint>{format.does}</Hint>
        <div style={{ maxWidth: 520 }}>
          <Switch on={prefs.allRows} onClick={() => save({ allRows: !prefs.allRows })} title="Include deleted and archived records" hint="Adds records in the Recycle Bin and archived activities." />
        </div>
      </Step>

      <Step n={3} title="Export" off={!canRun && run.at === 'idle'}>
        {run.at === 'idle' || run.at === 'starting' || run.at === 'failed' ? (
          <>
            {run.at === 'failed' && <RunError error={run.error} org={org} />}
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <PrimaryButton disabled={!canRun || run.at === 'starting'} onClick={begin}>
                {run.at === 'starting' && <Spinner size={12} color="#fff" />}
                {run.at === 'starting' ? 'Starting…' : `Export ${described && object === described.name ? (described.labelPlural ?? described.name) : (object ?? 'records')}`}
              </PrimaryButton>
              {canRun && <Hint>{`Saves “${name}.${format.ext}” in Downloads.`}</Hint>}
            </div>
          </>
        ) : run.at === 'done' ? (
          <Finished run={run} onAgain={() => setRun({ at: 'idle' })} />
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '12px 14px', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, background: t.contentBg }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              {run.at !== 'lost' && <Spinner size={13} />}
              <span style={{ flex: '1 1 200px', display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
                <strong style={{ fontSize: 13.5 }}>Exporting {run.info?.labelPlural ?? run.object}</strong>
                <span style={{ fontSize: 12.5, color: t.text2, fontVariantNumeric: 'tabular-nums' }}>
                  {run.at === 'saving'
                    ? `Saving ${recordsText(run.processed, run.info)} in Downloads…`
                    : run.at === 'stopping'
                      ? 'Stopping…'
                      : run.at === 'lost'
                        ? `On ${run.org.name}`
                        : run.processed
                          ? `${recordsText(run.processed, run.info)} so far. On ${run.org.name}.`
                          : run.state === 'InProgress'
                            ? `Salesforce is collecting the records… On ${run.org.name}.`
                            : `Sent to ${run.org.name}. Waiting for Salesforce to start…`}
                </span>
              </span>
              {run.at === 'running' && (
                <SecondaryButton onClick={stop} style={{ height: 28, fontSize: 12.5 }}>
                  Stop
                </SecondaryButton>
              )}
              {run.at === 'lost' && (
                <SecondaryButton onClick={retry} style={{ height: 28, fontSize: 12.5 }}>
                  Check again
                </SecondaryButton>
              )}
            </div>
            {run.at === 'lost' && <RunError error={run.error} org={run.org} />}
          </div>
        )}
      </Step>
    </Steps>
  );
}

function Finished({ run, onAgain }: { run: Extract<Run, { at: 'done' }>; onAgain: () => void }) {
  const end = run.end;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {end.kind === 'saved' && end.saved.file ? (
        <Note tone={end.saved.csvInstead ? 'amber' : 'green'}>
          <strong>
            Saved “{end.saved.file}” in Downloads, with {recordsText(end.saved.records, run.info)}.
          </strong>
          {end.saved.csvInstead ? ' That’s more rows than an Excel sheet holds, so sfDesk saved a CSV file instead.' : ''}
        </Note>
      ) : end.kind === 'saved' ? (
        <Note tone="amber">The query found no records, so there was nothing to save.</Note>
      ) : end.kind === 'stopped' ? (
        <Note tone="amber">Stopped. Nothing was saved.</Note>
      ) : end.kind === 'failed' ? (
        <Note tone="red">
          <strong>Salesforce couldn’t run the export.</strong>
          {end.message ? ` ${end.message}` : ''}
        </Note>
      ) : (
        <RunError error={end.error} org={run.org} />
      )}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        {end.kind === 'saved' && end.saved.file && <ShowSaved />}
        <PrimaryButton onClick={onAgain}>{end.kind === 'saved' && end.saved.file ? 'Done' : 'Back'}</PrimaryButton>
      </div>
    </div>
  );
}
