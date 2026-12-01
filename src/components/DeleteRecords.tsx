// Deleting records picked in the Query page's results: the bar that shows what is
// picked, and the dialog that confirms, runs and reports the delete.

import { Trash2 } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { getBackend } from '../lib/backend';
import { KINDS } from '../lib/orgs';
import { deleteOutcome, groupFailures, labelColumn, MAX_DELETE, recordLabel, rowId, type DeleteOutcome } from '../lib/records';
import type { Cell } from '../lib/soql';
import { isSfError, type Org, type ProductionOrg } from '../lib/types';
import { cmd, useStore } from '../state/store';
import { useUi } from '../theme/theme';
import { Footer, Modal, Note } from './Dialogs';
import { RunError, rowsText, useCopy } from './Page';
import { Meter } from './Panels';
import { CmdLine, KindAvatar, PrimaryButton, SecondaryButton, Spinner } from './ui';

const records = (n: number, object: string) => rowsText(n, `${object} record`, `${object} records`);
const notMatch = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'doesn’t' : 'don’t'} match the search`;

/** What is picked in the results, with Select all, Clear and Delete. */
export function SelectionBar({
  object,
  count,
  hidden,
  unmatched = 0,
  searching = false,
  allDrawn,
  total,
  onSelectAll,
  onClear,
  onDelete,
}: {
  object: string;
  /** Picked rows still in the results. */
  count: number;
  /** Picked rows the table doesn't draw. */
  hidden: number;
  /** Of those, the ones the search in the results hides. */
  unmatched?: number;
  /** The results are narrowed by a search. */
  searching?: boolean;
  /** Every row the table draws is picked. */
  allDrawn: boolean;
  /** Rows with an id in the results (in the rows the search finds, while searching). */
  total: number;
  onSelectAll: () => void;
  onClear: () => void;
  onDelete: () => void;
}) {
  const { t, selBg } = useUi();
  const tooMany = count > MAX_DELETE;
  // Picked rows past the first ones the table draws, and whether every row found is picked.
  const past = hidden - unmatched;
  const all = !unmatched && count === total && total > 1;
  const notes = [unmatched > 0 ? (unmatched === count ? 'none match the search' : notMatch(unmatched)) : null, past > 0 ? `${past.toLocaleString()} not shown in the table` : null].filter(Boolean).join(', ');
  const link = { height: 24, padding: '0 6px', border: 0, borderRadius: 6, background: 'transparent', color: t.accentText, fontSize: 12.5, fontWeight: 600 } as const;
  return (
    <div role="group" aria-label="Selected records" style={{ flex: '0 0 auto', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 8px', minHeight: 36, padding: '4px 6px 4px 12px', boxSizing: 'border-box', borderRadius: t.cardRadius, background: selBg, fontSize: 12.5, animation: 'od-in 0.14s ease-out' }}>
      <span role="status" style={{ flex: '1 1 200px', minWidth: 0, lineHeight: '24px' }}>
        <strong style={{ fontWeight: 600 }}>{all ? `All ${searching ? rowsText(count, `matching ${object} record`, `matching ${object} records`) : records(count, object)} selected` : `${records(count, object)} selected`}</strong>
        {hidden > 0 && <span style={{ color: t.text2 }}>{all ? `, including ${hidden.toLocaleString()} not shown in the table` : ` (${notes})`}</span>}
        {count - unmatched < total && allDrawn && (
          <button type="button" className="od-act" onClick={onSelectAll} style={{ ...link, marginLeft: 6 }}>
            Select all {total.toLocaleString()}
            {searching && ' matching'}
          </button>
        )}
        {tooMany && <span style={{ color: t.danger }}> · sfDesk deletes up to {MAX_DELETE.toLocaleString()} at a time.</span>}
      </span>
      <span style={{ display: 'flex', alignItems: 'center', gap: 8, marginLeft: 'auto' }}>
        <button type="button" className="od-act" onClick={onClear} style={{ ...link, height: 28, padding: '0 10px', color: t.text, fontWeight: 500 }}>
          Clear selection
        </button>
        <SecondaryButton danger onClick={onDelete} disabled={tooMany} style={{ height: 28, padding: '0 12px 0 10px', fontSize: 12.5 }}>
          <Trash2 size={13} strokeWidth={2} aria-hidden />
          Delete {rowsText(count, 'record', 'records')}…
        </SecondaryButton>
      </span>
    </div>
  );
}

type Step = { at: 'confirm' } | { at: 'running'; done: number } | { at: 'error'; error: unknown } | { at: 'report'; outcome: DeleteOutcome };

/**
 * Confirms and runs a delete. Closes with a toast when every record went; otherwise
 * stays open and lists what wasn't deleted, and why.
 */
export function DeleteRecordsDialog({
  org,
  object,
  ids,
  columns,
  rows,
  idCol,
  hidden,
  unmatched = 0,
  unfetched,
  onClose,
  onDeleted,
}: {
  org: Org;
  object: string;
  /** The ids to delete, checked and without repeats. */
  ids: string[];
  columns: string[];
  rows: Cell[][];
  idCol: number;
  /** How many of them the table doesn't draw. */
  hidden: number;
  /** Of those, how many the search in the results hides. */
  unmatched?: number;
  /** Matching records Salesforce found that sf didn't fetch, which this delete leaves alone. */
  unfetched: number;
  onClose: () => void;
  onDeleted: (ids: string[]) => void;
}) {
  const { s, act } = useStore();
  const { t } = useUi();
  const copy = useCopy();
  const [step, setStep] = useState<Step>({ at: 'confirm' });
  const [stopping, setStopping] = useState(false);
  /** The production org the core asked about. The next Delete passes its answer back. */
  const [askProd, setAskProd] = useState<ProductionOrg | null>(null);
  const n = ids.length;
  const running = step.at === 'running';
  const nameCol = labelColumn(columns);
  const byId = useMemo(() => {
    const m = new Map<string, Cell[]>();
    for (const r of rows) {
      const id = rowId(r, idCol);
      if (id && !m.has(id)) m.set(id, r);
    }
    return m;
  }, [rows, idCol]);
  const label = (id: string) => {
    const r = byId.get(id);
    return r ? recordLabel(r, idCol, nameCol) : id;
  };
  const prod = org.kind === 'prod' || org.detectedKind === 'prod';

  // Whether this is production is decided by the core, from the org itself. When
  // the dialog already said so (the button reads Delete on production), the
  // click was the answer; otherwise it asks here first.
  const run = async (confirm: string | null = askProd?.confirm ?? null) => {
    setStep({ at: 'running', done: 0 });
    setStopping(false);
    try {
      const r = await act.tool(org, cmd.recordsDelete(org.target), (b, target) => b.recordsDelete(target, ids, confirm, (done) => setStep({ at: 'running', done })));
      const outcome = deleteOutcome(r.result);
      onDeleted(outcome.deleted);
      const gone = outcome.deleted.length;
      if (!outcome.failed.length && !outcome.stopped) {
        act.toast(`Deleted ${records(gone, object)}`);
        onClose();
        return;
      }
      const left = outcome.failed.length;
      act.toast(outcome.stopped && !left ? `Stopped. Deleted ${records(gone, object)}.` : `Deleted ${records(gone, object)}. ${left.toLocaleString()} ${left === 1 ? 'wasn’t' : 'weren’t'} deleted.`, gone ? 'ok' : 'error');
      setStep({ at: 'report', outcome });
    } catch (e) {
      if (isSfError(e) && e.kind === 'production' && e.production) {
        const asked = e.production;
        setAskProd(asked);
        if (prod && confirm === null) return run(asked.confirm);
        setStep({ at: 'confirm' });
      } else setStep({ at: 'error', error: e });
    }
  };

  const stop = () => {
    setStopping(true);
    getBackend()
      .then((b) => b.recordsDeleteStop())
      .catch(() => {});
  };

  const close = () => {
    if (!running) onClose();
  };

  const preview = ids.slice(0, 5);
  const box = { maxHeight: 190, overflow: 'auto', padding: '2px 12px', borderRadius: t.cardRadius, background: t.fieldBg, border: t.fieldBorder } as const;
  const idText = { fontFamily: t.mono, fontSize: 11.5, color: t.text2, flex: '0 0 auto' } as const;

  let title: string;
  let body: ReactNode;
  let footer: ReactNode;
  if (step.at === 'report') {
    const { deleted, failed, stopped, skipped } = step.outcome;
    const groups = groupFailures(failed);
    title = deleted.length ? `Deleted ${deleted.length.toLocaleString()} of ${records(n, object)}` : `Couldn’t delete ${n === 1 ? `the ${object} record` : `these ${records(n, object)}`}`;
    body = (
      <>
        {stopped && skipped > 0 && <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: t.text2 }}>You stopped the delete. The other {records(skipped, object)} weren’t sent, so they’re still in {org.name}.</p>}
        {failed.length > 0 && (
          <>
            <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: t.text2 }}>
              {failed.length === 1 ? 'Salesforce didn’t delete this record. It’s still selected in the results.' : `Salesforce didn’t delete these ${failed.length.toLocaleString()} records. They’re still selected in the results.`}
            </p>
            <div style={{ ...box, maxHeight: 260 }}>
              {groups.map((g, gi) => (
                <div key={g.message} style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '9px 0', borderBottom: gi < groups.length - 1 ? `1px solid ${t.divider}` : 0 }}>
                  <span style={{ fontSize: 12.5, fontWeight: 600, color: t.danger, overflowWrap: 'anywhere', userSelect: 'text', WebkitUserSelect: 'text' }}>{g.message}</span>
                  {g.ids.slice(0, 4).map((id) => (
                    <span key={id} style={{ display: 'flex', gap: 10, justifyContent: 'space-between', fontSize: 12.5, minWidth: 0 }}>
                      <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label(id)}</span>
                      <span style={idText}>{id}</span>
                    </span>
                  ))}
                  {g.ids.length > 4 && <span style={{ fontSize: 12, color: t.text2 }}>and {(g.ids.length - 4).toLocaleString()} more</span>}
                </div>
              ))}
            </div>
          </>
        )}
      </>
    );
    footer = (
      <>
        {failed.length > 0 && (
          <SecondaryButton onClick={() => copy(['Id\tRecord\tReason', ...failed.map((f) => `${f.id}\t${label(f.id).replace(/[\t\r\n]+/g, ' ')}\t${f.message.replace(/[\t\r\n]+/g, ' ')}`)].join('\r\n') + '\r\n', 'the errors')} style={{ flex: t.dlgBtnFlex }}>
            Copy errors
          </SecondaryButton>
        )}
        <PrimaryButton onClick={onClose} style={{ flex: t.dlgBtnFlex }}>
          Done
        </PrimaryButton>
      </>
    );
  } else {
    const onProd = prod || !!askProd;
    title = running ? `Deleting ${records(n, object)}…` : onProd ? `Delete ${records(n, object)} in production?` : `Delete ${records(n, object)}?`;
    body = (
      <>
        <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: t.text2 }}>
          They’re deleted in {org.name} for everyone. Salesforce moves deleted records to the org’s Recycle Bin, where they can be restored for 15 days, if the object supports it. Records that depend on them may be deleted too.
        </p>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
          <KindAvatar kind={org.kind} size={18} letter radius="5px" />
          <strong style={{ fontWeight: 600, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{org.name}</strong>
          <span style={{ color: t.text2, whiteSpace: 'nowrap' }}>· {KINDS[org.kind].label}</span>
        </div>
        <div style={box}>
          {preview.map((id, i) => (
            <div key={id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, padding: '7px 0', fontSize: 13, borderBottom: i < preview.length - 1 || n > preview.length ? `1px solid ${t.divider}` : 0 }}>
              <span style={{ fontWeight: 600, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label(id)}</span>
              <span style={idText}>{id}</span>
            </div>
          ))}
          {n > preview.length && <div style={{ padding: '7px 0', fontSize: 12.5, color: t.text2 }}>and {(n - preview.length).toLocaleString()} more</div>}
        </div>
        {hidden > 0 && unmatched === 0 && (
          <p style={{ margin: 0, fontSize: 12.5, lineHeight: 1.5, color: t.text2 }}>
            {hidden === n ? `None of these are shown in the table` : `${hidden.toLocaleString()} of these ${hidden === 1 ? 'isn’t' : 'aren’t'} shown in the table`}, which draws the first rows only. All {n.toLocaleString()} are deleted.
          </p>
        )}
        {unmatched > 0 && (
          <p style={{ margin: 0, fontSize: 12.5, lineHeight: 1.5, color: t.text2 }}>
            {unmatched === n ? 'None of these match the search' : `${unmatched.toLocaleString()} of these ${unmatched === 1 ? 'doesn’t' : 'don’t'} match the search`}, so the table doesn’t show {unmatched === 1 ? 'it' : 'them'}.
            {hidden > unmatched && ` ${(hidden - unmatched).toLocaleString()} more ${hidden - unmatched === 1 ? 'isn’t' : 'aren’t'} shown because the table draws the first rows only.`} All {n.toLocaleString()} are deleted.
          </p>
        )}
        {unfetched > 0 && <p style={{ margin: 0, fontSize: 12.5, lineHeight: 1.5, color: t.text2 }}>Salesforce found {unfetched.toLocaleString()} more matching records that sf didn’t fetch. They aren’t deleted.</p>}
        {askProd && !running ? (
          <Note>
            <strong>{askProd.orgId ? `${org.name} is a production org.` : `sfDesk couldn’t check what kind of org ${org.name} is,`}</strong> {askProd.orgId ? `Salesforce reports it as ${askProd.orgName ?? 'this org'}${askProd.edition ? ` (${askProd.edition})` : ''}.` : 'so it treats it as production.'} Deleting removes real data that people and automations use.
          </Note>
        ) : (
          prod && !running && <Note><strong>{org.name} is a production org.</strong> Deleting removes real data that people and automations use.</Note>
        )}
        {step.at === 'error' && <RunError error={step.error} org={org} />}
        {step.at === 'error' && <p style={{ margin: 0, fontSize: 12.5, color: t.text2 }}>Run the query again to see which records are still there.</p>}
        {running && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <Meter value={step.done / n} tone="accent" height={6} label="Records done" />
            <span style={{ fontSize: 12, color: t.text2, fontVariantNumeric: 'tabular-nums' }}>
              {stopping ? 'Stopping after this batch…' : `${step.done.toLocaleString()} of ${n.toLocaleString()} done`}
            </span>
          </div>
        )}
        {s.settings.showCommands && <CmdLine>{cmd.recordsDelete(org.target)}</CmdLine>}
      </>
    );
    footer = (
      <>
        {running ? (
          n > 200 && (
            <SecondaryButton onClick={stop} disabled={stopping} style={{ flex: t.dlgBtnFlex }}>
              Stop
            </SecondaryButton>
          )
        ) : (
          <SecondaryButton onClick={close} style={{ flex: t.dlgBtnFlex }}>
            Cancel
          </SecondaryButton>
        )}
        <PrimaryButton danger onClick={() => void run()} disabled={running} style={{ flex: t.dlgBtnFlex }}>
          {running && <Spinner size={12} color="#ffffff" />}
          {running ? 'Deleting…' : step.at === 'error' ? 'Try again' : onProd ? 'Delete on production' : `Delete ${rowsText(n, 'record', 'records')}`}
        </PrimaryButton>
      </>
    );
  }

  return (
    <Modal onClose={close} labelledBy="od-records-del" width={540}>
      <div style={{ padding: '22px 24px 4px', display: 'flex', flexDirection: 'column', gap: 12 }}>
        <h2 id="od-records-del" style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
          {title}
        </h2>
        {body}
      </div>
      <Footer>{footer}</Footer>
    </Modal>
  );
}
