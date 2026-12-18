// Pieces of the Deploy & Retrieve page: the component picker, the compared
// files and their diff, and a deploy's progress and results, which the
// Deployment status tab shows too.

import { ChevronDown, ChevronRight, CircleCheck, CircleSlash, CircleX, FileDiff, FilePlus2, FileMinus2, FileText, Hourglass, Pencil, TriangleAlert } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  fileProblem,
  inProject,
  typeWords,
  COMMON_TYPES,
  compareCounts,
  deployFinished,
  deployStatusText,
  deployTone,
  deployWaiting,
  progressText,
  setPicked,
  stateHint,
  stateLabel,
  stateTone,
  typeLabel,
  typeState,
  type CompareFile,
  type DeployInfo,
  type Direction,
  type FileSides,
  type FileState,
  type Member,
  type Picked,
  type RetrieveResult,
} from '../lib/deploy';
import { diffTexts, foldRows, type DiffRow } from '../lib/diff';
import { useUi } from '../theme/theme';
import { getBackend } from '../lib/backend';
import { ErrorAlert, Placeholder, RunError } from './Page';
import { Badge, SearchField, Section, ago, stamp } from './Panels';
import { useWidth } from './AnalyzerResults';
import { EDITABLE } from './DeployEdit';
import { IconButton, SecondaryButton, Spinner } from './ui';
import { errorText, type Org } from '../lib/types';
import { useStore } from '../state/store';

/** How many members a type shows before asking for a search. */
const MAX_SHOWN = 400;

export interface TypeNode {
  name: string;
  /** The type's members, or null while they aren't read yet (org types load when opened). */
  members: Member[] | null;
  loading?: boolean;
  error?: unknown;
  inFolder?: boolean;
}

const memberOf = (name: string): Member => ({ name, modified: null, modifiedBy: null, namespace: null, managed: null });
export const membersFrom = (names: string[]) => names.map(memberOf);

function TriBox({ state, onChange, label, disabled }: { state: 'all' | 'some' | 'none'; onChange: (on: boolean) => void; label: string; disabled?: boolean }) {
  const { t } = useUi();
  const ref = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === 'some';
  }, [state]);
  return <input ref={ref} type="checkbox" aria-label={label} checked={state === 'all'} disabled={disabled} onChange={() => onChange(state !== 'all')} style={{ margin: 0, flex: '0 0 auto', accentColor: t.accent }} />;
}

/**
 * Types with their members as a tree of checkboxes. `onOpen` asks for a type's
 * members when it opens and they aren't read yet.
 */
export function Picker({
  nodes,
  picked,
  onChange,
  onOpen,
  org,
  emptyText,
  sortCommon,
  onEdit,
  editing,
}: {
  nodes: TypeNode[];
  picked: Picked;
  /** Gets a function from the picked items to the new ones. */
  onChange: (update: (p: Picked) => Picked) => void;
  onOpen: (type: string) => Promise<Member[] | null>;
  org: Org | null;
  emptyText: ReactNode;
  sortCommon: boolean;
  /** Opens an Apex class or trigger to edit; left out where files can't be edited. */
  onEdit?: (type: string, name: string) => void;
  /** The file being read to edit. */
  editing?: string | null;
}) {
  const { t } = useUi();
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState('');
  const q = search.trim().toLowerCase();

  const ordered = useMemo(() => {
    const rank = (n: TypeNode) => (picked[n.name]?.length ? 0 : sortCommon && COMMON_TYPES.includes(n.name) ? 1 : 2);
    return [...nodes].sort((a, b) => rank(a) - rank(b) || (sortCommon && rank(a) === 1 ? COMMON_TYPES.indexOf(a.name) - COMMON_TYPES.indexOf(b.name) : a.name < b.name ? -1 : 1));
    // Picked types move up only when the list is opened again, not while picking.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodes, sortCommon]);

  const shown = useMemo(() => {
    if (!q) return ordered.map((n) => ({ n, members: n.members, forced: false }));
    const out: { n: TypeNode; members: Member[] | null; forced: boolean }[] = [];
    for (const n of ordered) {
      const typeHit = n.name.toLowerCase().includes(q) || typeLabel(n.name).toLowerCase().includes(q);
      const hits = n.members?.filter((m) => m.name.toLowerCase().includes(q)) ?? null;
      if (typeHit) out.push({ n, members: n.members, forced: false });
      else if (hits?.length) out.push({ n, members: hits, forced: true });
    }
    return out;
  }, [ordered, q]);

  const toggleOpen = (type: string) => {
    setOpen((p) => {
      const next = new Set(p);
      if (next.has(type)) next.delete(type);
      else next.add(type);
      return next;
    });
    const n = nodes.find((x) => x.name === type);
    if (n && !n.members && !n.loading) onOpen(type);
  };

  const pickType = async (n: TypeNode, on: boolean) => {
    let members = n.members;
    if (!members) {
      if (!on) {
        onChange((p) => setPicked(p, n.name, p[n.name] ?? [], false));
        return;
      }
      members = await onOpen(n.name);
      if (!members) return;
    }
    const names = members.map((m) => m.name);
    onChange((p) => setPicked(p, n.name, on ? names : [...names, '*'], on, names));
  };

  const loadedCount = nodes.filter((n) => n.members).length;
  const rowStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, minHeight: 32, padding: '0 10px 0 6px', borderBottom: `1px solid ${t.divider}` };
  return (
    <div style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <div style={{ padding: 8, borderBottom: `1px solid ${t.divider}` }}>
        <SearchField value={search} onChange={setSearch} placeholder="Find a type or component" width="100%" />
      </div>
      <div role="tree" aria-label="Components" aria-multiselectable style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto' }}>
        {!nodes.length ? (
          <Placeholder>{emptyText}</Placeholder>
        ) : !shown.length ? (
          <Placeholder>
            Nothing matches “{search.trim()}”.{loadedCount < nodes.length ? ' Components of types you haven’t opened aren’t searched.' : ''}
          </Placeholder>
        ) : (
          shown.map(({ n, members, forced }) => {
            const isOpen = forced || open.has(n.name);
            const known = n.members?.map((m) => m.name) ?? [];
            const state = typeState(picked, n.name, known);
            const pickedHere = picked[n.name] ?? [];
            const count = pickedHere.includes('*') ? 'all' : pickedHere.length ? `${pickedHere.length}${n.members ? ` of ${n.members.length}` : ''}` : n.members ? String(n.members.length) : '';
            return (
              <div key={n.name} role="treeitem" aria-expanded={isOpen} aria-selected={state === 'all'}>
                <div className="od-row" style={rowStyle}>
                  <button type="button" onClick={() => toggleOpen(n.name)} aria-label={isOpen ? `Close ${n.name}` : `Open ${n.name}`} style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 20, height: 20, padding: 0, border: 0, background: 'transparent', color: t.text2 }}>
                    {n.loading ? <Spinner size={11} /> : isOpen ? <ChevronDown size={14} strokeWidth={2.2} /> : <ChevronRight size={14} strokeWidth={2.2} />}
                  </button>
                  <TriBox state={state} label={`Pick every ${n.name}`} onChange={(on) => pickType(n, on)} disabled={n.loading} />
                  <button type="button" onClick={() => toggleOpen(n.name)} title={n.name} style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'baseline', gap: 6, padding: '6px 0', border: 0, background: 'transparent', color: t.text, textAlign: 'left' }}>
                    <span style={{ fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{typeLabel(n.name)}</span>
                    {typeLabel(n.name) !== n.name && <span style={{ flex: '0 1 auto', minWidth: 0, fontSize: 11.5, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{n.name}</span>}
                  </button>
                  {count && <span style={{ flex: '0 0 auto', fontSize: 11.5, fontWeight: pickedHere.length ? 700 : 400, color: pickedHere.length ? t.accentText : t.text2, fontVariantNumeric: 'tabular-nums' }}>{count}</span>}
                </div>
                {isOpen && (
                  <div role="group">
                    {n.error !== undefined && n.error !== null && org ? (
                      <div style={{ padding: '8px 10px 8px 34px' }}>
                        <RunError error={n.error} org={org} />
                      </div>
                    ) : !members ? (
                      <span role="status" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px 8px 36px', fontSize: 12.5, color: t.text2 }}>
                        <Spinner size={11} />
                        Reading {typeLabel(n.name).toLowerCase()}…
                      </span>
                    ) : !members.length ? (
                      <span style={{ display: 'block', padding: '8px 10px 8px 36px', fontSize: 12.5, color: t.text2 }}>None here.</span>
                    ) : (
                      <>
                        {members.slice(0, MAX_SHOWN).map((m) => {
                          const on = pickedHere.includes('*') || pickedHere.includes(m.name);
                          const installed = m.managed === 'installed' || m.managed === 'installedEditable';
                          return (
                            <label key={m.name} role="treeitem" aria-selected={on} className="od-row" style={{ ...rowStyle, minHeight: 30, paddingLeft: 34, cursor: 'default' }} title={m.modified ? `Changed ${stamp(m.modified)}${m.modifiedBy ? ` by ${m.modifiedBy}` : ''}` : undefined}>
                              <input type="checkbox" checked={on} onChange={() => onChange((p) => setPicked(p, n.name, [m.name], !on, known))} style={{ margin: 0, accentColor: t.accent }} />
                              <span style={{ flex: 1, minWidth: 0, fontSize: 12.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{m.name}</span>
                              {installed && (
                                <Badge tone="gray" title="From an installed package: deploys can’t change it">
                                  Package
                                </Badge>
                              )}
                              {m.modified && <span style={{ flex: '0 0 auto', fontSize: 11.5, color: t.text2 }}>{ago(m.modified)}</span>}
                              {onEdit && EDITABLE.includes(n.name) && (
                                <IconButton label={`Edit ${m.name}`} onClick={() => onEdit(n.name, m.name)} disabled={!!editing} style={{ width: 24, height: 24, margin: '-2px -4px -2px 0' }}>
                                  {editing === m.name ? <Spinner size={11} /> : <Pencil size={13} strokeWidth={2} />}
                                </IconButton>
                              )}
                            </label>
                          );
                        })}
                        {members.length > MAX_SHOWN && <span style={{ display: 'block', padding: '7px 10px 7px 36px', fontSize: 12, color: t.text2 }}>{(members.length - MAX_SHOWN).toLocaleString()} more. Search to find one, or tick the type to pick them all.</span>}
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Compared files
// ---------------------------------------------------------------------------

const STATE_ORDER: FileState[] = ['changed', 'projectOnly', 'orgOnly', 'same'];

function FileIcon({ state, dir }: { state: FileState; dir: Direction }) {
  const { t, tone } = useUi();
  const toneKey = stateTone(state, dir);
  const color = toneKey ? tone(toneKey)[2] : t.text2;
  const Icon = state === 'changed' ? FileDiff : state === 'same' ? FileText : (state === 'projectOnly') === (dir === 'deploy') ? FilePlus2 : FileMinus2;
  return <Icon size={14} strokeWidth={2} color={color} aria-hidden style={{ flex: '0 0 auto' }} />;
}

export function FileList({ files, dir, current, onPick, showSame }: { files: CompareFile[]; dir: Direction; current: number | null; onPick: (i: number) => void; showSame: boolean }) {
  const { t, selBg } = useUi();
  const groups = STATE_ORDER.map((s) => ({ s, list: files.map((f, i) => ({ f, i })).filter(({ f }) => f.state === s) })).filter((g) => g.list.length && (showSame || g.s !== 'same'));
  if (!groups.length) return <Placeholder>{files.length ? 'Every file is the same in the project and the org.' : 'No files to compare.'}</Placeholder>;
  return (
    <div role="listbox" aria-label="Compared files" style={{ display: 'flex', flexDirection: 'column' }}>
      {groups.map((g) => (
        <div key={g.s} role="group" aria-label={stateLabel(g.s, dir)}>
          <div style={{ position: 'sticky', top: 0, zIndex: 1, display: 'flex', alignItems: 'center', gap: 6, padding: '6px 10px', background: t.dlgFootSticky, borderBottom: `1px solid ${t.divider}`, fontSize: 11.5, fontWeight: 700, color: t.text2, textTransform: 'uppercase', letterSpacing: '0.04em' }} title={stateHint(g.s, dir)}>
            {stateLabel(g.s, dir)}
            <span style={{ fontWeight: 400 }}>{g.list.length}</span>
          </div>
          {g.list.map(({ f, i }) => {
            const slash = f.path.lastIndexOf('/');
            const on = current === i;
            return (
              <button key={i} type="button" role="option" aria-selected={on} className="od-row" data-state={on ? 'on' : undefined} onClick={() => onPick(i)} title={f.path} style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', padding: '6px 10px', border: 0, borderBottom: `1px solid ${t.divider}`, background: on ? selBg : 'transparent', color: t.text, textAlign: 'left' }}>
                <FileIcon state={f.state} dir={dir} />
                <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                  <span style={{ fontSize: 12.5, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{f.path.slice(slash + 1)}</span>
                  <span style={{ fontSize: 11.5, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', direction: 'rtl', textAlign: 'left' }}>{slash > 0 ? f.path.slice(0, slash) : ' '}</span>
                </span>
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}

export function CompareSummary({ files, dir }: { files: CompareFile[]; dir: Direction }) {
  const c = compareCounts(files);
  return (
    <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: 6 }}>
      {STATE_ORDER.filter((s) => c[s]).map((s) => (
        <Badge key={s} tone={stateTone(s, dir) ?? 'gray'} title={stateHint(s, dir)}>
          {c[s].toLocaleString()} {stateLabel(s, dir).toLowerCase()}
        </Badge>
      ))}
    </span>
  );
}

// ---------------------------------------------------------------------------
// The diff
// ---------------------------------------------------------------------------

function Marked({ text, marks, color }: { text: string; marks?: [number, number][]; color: string }) {
  if (!marks?.length) return <>{text || ' '}</>;
  const parts: ReactNode[] = [];
  let at = 0;
  marks.forEach(([from, to], i) => {
    if (from > at) parts.push(text.slice(at, from));
    parts.push(
      <mark key={i} style={{ background: color, color: 'inherit', borderRadius: 2 }}>
        {text.slice(from, to)}
      </mark>,
    );
    at = to;
  });
  if (at < text.length) parts.push(text.slice(at));
  return <>{parts}</>;
}

/**
 * One file's change, old above new: for a deploy the org's version is the old
 * one, for a retrieve the project's.
 */
export function DiffView({ file, sides, dir, loading, error, org }: { file: CompareFile; sides: FileSides | null; dir: Direction; loading: boolean; error: unknown; org: Org }) {
  const { t, tone } = useUi();
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [whole, setWhole] = useState(false);
  useEffect(() => {
    setOpen(new Set());
  }, [file.path]);
  const oldName = dir === 'deploy' ? 'Org' : 'Project';
  const newName = dir === 'deploy' ? 'Project' : 'Org';
  const diff = useMemo(() => {
    if (!sides || sides.binary || sides.tooLarge) return null;
    const oldText = dir === 'deploy' ? sides.org : sides.project;
    const newText = dir === 'deploy' ? sides.project : sides.org;
    // A file the action leaves alone shows as it is, not as removed.
    if (newText === null) return diffTexts(oldText ?? '', oldText ?? '');
    return diffTexts(oldText ?? '', newText);
  }, [sides, dir]);
  const blocks = useMemo(() => (diff ? foldRows(diff.rows, 3) : []), [diff]);

  const [addBg, , addSolid] = tone('green');
  const [delBg, , delSolid] = tone('red');
  const mark = (c: string) => `color-mix(in srgb, ${c} 38%, transparent)`;
  const header = (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', borderBottom: `1px solid ${t.divider}`, minWidth: 0 }}>
      <FileIcon state={file.state} dir={dir} />
      <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        <strong style={{ fontSize: 12.5, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', userSelect: 'text', WebkitUserSelect: 'text' }}>{file.path}</strong>
        <span style={{ fontSize: 11.5, color: t.text2 }}>
          {stateHint(file.state, dir)}
          {file.type && file.name ? ` · ${file.type} ${file.name}` : ''}
        </span>
      </span>
      {diff && !diff.sameText && (
        <span style={{ flex: '0 0 auto', fontSize: 12, fontFamily: t.mono, fontVariantNumeric: 'tabular-nums' }}>
          <span style={{ color: tone('green')[1] }}>+{diff.added}</span> <span style={{ color: tone('red')[1] }}>−{diff.removed}</span>
        </span>
      )}
      {diff && blocks.some((b) => b.kind === 'fold') && (
        <button type="button" className="od-act" onClick={() => setWhole((w) => !w)} style={{ flex: '0 0 auto', height: 24, padding: '0 8px', border: 0, borderRadius: 6, background: 'transparent', color: t.accentText, fontSize: 12, fontWeight: 600 }}>
          {whole ? 'Changes only' : 'Whole file'}
        </button>
      )}
    </div>
  );

  let body: ReactNode;
  if (error !== null && error !== undefined) body = <div style={{ padding: 12 }}><RunError error={error} org={org} /></div>;
  else if (loading || !sides) body = <span role="status" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: 14, fontSize: 12.5, color: t.text2 }}><Spinner size={12} />Reading the file…</span>;
  else if (sides.binary) body = <Placeholder>A binary file, like an image or a zip: it can’t be shown as text. {file.state === 'same' ? 'Both copies are the same.' : 'The copies differ.'}</Placeholder>;
  else if (sides.tooLarge) body = <Placeholder>This file is over 2 MB, too big to show here.</Placeholder>;
  else if (diff?.sameText && file.state !== 'same' && sides.project !== null && sides.org !== null) body = <Placeholder>The same text: only line endings, a byte order mark or the last line break differ.</Placeholder>;
  else if (diff) {
    const rows: { r: DiffRow; key: string }[] = [];
    const folds: { at: number; count: number; idx: number }[] = [];
    blocks.forEach((b, bi) => {
      if (b.kind === 'fold' && !whole && !open.has(bi)) {
        folds.push({ at: rows.length, count: b.rows.length, idx: bi });
        rows.push({ r: b.rows[0], key: `fold-${bi}` });
      } else b.rows.forEach((r, ri) => rows.push({ r, key: `${bi}-${ri}` }));
    });
    const numStyle: CSSProperties = { width: 1, padding: '0 8px', textAlign: 'right', color: t.text2, userSelect: 'none', WebkitUserSelect: 'none', verticalAlign: 'top', whiteSpace: 'nowrap' };
    body = (
      <table style={{ borderCollapse: 'collapse', minWidth: '100%', fontFamily: t.mono, fontSize: 12, lineHeight: '19px' }}>
        <thead style={{ position: 'sticky', top: 0, zIndex: 1 }}>
          <tr style={{ background: t.dlgFootSticky }}>
            <th style={{ ...numStyle, fontWeight: 600, fontFamily: 'inherit', fontSize: 11 }}>{oldName}</th>
            <th style={{ ...numStyle, fontWeight: 600, fontFamily: 'inherit', fontSize: 11 }}>{newName}</th>
            <th style={{ width: 14 }} />
            <th style={{ textAlign: 'left', fontWeight: 400, fontSize: 11, color: t.text2, fontFamily: 'inherit', padding: '2px 0' }}>{dir === 'deploy' ? 'Red is the org’s version now, green is what the deploy puts there.' : 'Red is the project’s file now, green is what the retrieve writes.'}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ r, key }) => {
            const fold = folds.find((f) => `fold-${f.idx}` === key);
            if (fold) {
              return (
                <tr key={key}>
                  <td colSpan={4} style={{ padding: 0 }}>
                    <button type="button" className="od-act" onClick={() => setOpen((p) => new Set(p).add(fold.idx))} style={{ display: 'block', width: '100%', height: 24, border: 0, borderTop: `1px solid ${t.divider}`, borderBottom: `1px solid ${t.divider}`, background: t.codeBg, color: t.accentText, fontSize: 11.5, fontFamily: 'inherit', textAlign: 'left', paddingLeft: 12 }}>
                      Show {fold.count.toLocaleString()} unchanged {fold.count === 1 ? 'line' : 'lines'}
                    </button>
                  </td>
                </tr>
              );
            }
            const bg = r.kind === 'add' ? addBg : r.kind === 'del' ? delBg : undefined;
            return (
              <tr key={key} style={{ background: bg }}>
                <td style={numStyle}>{r.a ?? ''}</td>
                <td style={numStyle}>{r.b ?? ''}</td>
                <td style={{ width: 14, textAlign: 'center', color: r.kind === 'add' ? tone('green')[1] : r.kind === 'del' ? tone('red')[1] : t.text2, userSelect: 'none', WebkitUserSelect: 'none', verticalAlign: 'top' }}>{r.kind === 'add' ? '+' : r.kind === 'del' ? '−' : ''}</td>
                <td style={{ whiteSpace: 'pre', paddingRight: 16, userSelect: 'text', WebkitUserSelect: 'text' }}>
                  <Marked text={r.text} marks={r.marks} color={mark(r.kind === 'add' ? addSolid : delSolid)} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    );
  }
  return (
    <div style={{ flex: '1 1 auto', minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      {header}
      <div style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto' }}>{body}</div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// A deploy's progress and results
// ---------------------------------------------------------------------------

export function StatusIcon({ status, size = 16 }: { status: string; size?: number }) {
  const { tone, t } = useUi();
  if (deployWaiting(status)) return <Hourglass size={size - 1} strokeWidth={2} color={t.text2} aria-hidden style={{ flex: '0 0 auto' }} />;
  if (!deployFinished(status)) return <Spinner size={size - 3} />;
  if (status === 'Succeeded') return <CircleCheck size={size} strokeWidth={2.2} color={tone('green')[2]} aria-hidden style={{ flex: '0 0 auto' }} />;
  if (status === 'Canceled') return <CircleSlash size={size} strokeWidth={2.2} color={t.text2} aria-hidden style={{ flex: '0 0 auto' }} />;
  if (status === 'SucceededPartial') return <TriangleAlert size={size} strokeWidth={2.2} color={tone('amber')[2]} aria-hidden style={{ flex: '0 0 auto' }} />;
  return <CircleX size={size} strokeWidth={2.2} color={tone('red')[2]} aria-hidden style={{ flex: '0 0 auto' }} />;
}

/**
 * Errors, test failures, coverage warnings and what deployed, for a finished
 * deploy. While one runs, the component errors and failed tests so far.
 */
export function DeployDetails({ info, detailsLoading }: { info: DeployInfo; detailsLoading: boolean }) {
  const { t, tone } = useUi();
  const [showAll, setShowAll] = useState(false);
  const finished = deployFinished(info.status);
  // "3", "3 so far" while it runs, or "3 of 5" when Salesforce counted more than it listed.
  const howMany = (listed: number, counted: number) => `${listed.toLocaleString()}${counted > listed ? ` of ${counted.toLocaleString()}` : finished ? '' : ' so far'}`;
  const [redBg, redFg] = tone('red');
  // Salesforce fails a deploy on coverage alone without an error message.
  const coverageOnly = finished && info.status === 'Failed' && !info.failures.length && !info.testFailures.length && info.coverageWarnings.length > 0;
  const listStyle: CSSProperties = { display: 'flex', flexDirection: 'column', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, overflow: 'hidden' };
  const itemStyle = (i: number): CSSProperties => ({ display: 'flex', flexDirection: 'column', gap: 3, padding: '8px 12px', borderTop: i ? `1px solid ${t.divider}` : 0, fontSize: 12.5, lineHeight: 1.45, userSelect: 'text', WebkitUserSelect: 'text' });
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {(info.errorMessage || coverageOnly) && (
        <div role="alert" style={{ padding: '9px 12px', borderRadius: t.bannerRadius, background: redBg, color: redFg, fontSize: 13, lineHeight: 1.45, overflowWrap: 'anywhere', userSelect: 'text', WebkitUserSelect: 'text' }}>
          {info.errorMessage || 'It failed on code coverage: the tests ran, but they don’t cover enough of the Apex it deploys. See Code coverage below.'}
        </div>
      )}
      {finished && detailsLoading && (
        <span role="status" style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: t.text2 }}>
          <Spinner size={12} />
          Reading the results…
        </span>
      )}
      {info.failures.length > 0 && (
        <Section title="Component errors" aside={howMany(info.failures.length, info.components.errors)}>
          <div style={listStyle}>
            {info.failures.map((f, i) => (
              <div key={i} style={itemStyle(i)}>
                <span style={{ display: 'flex', alignItems: 'baseline', gap: 6, flexWrap: 'wrap' }}>
                  <strong style={{ fontWeight: 600 }}>{f.name || f.file}</strong>
                  <span style={{ fontSize: 11.5, color: t.text2 }}>
                    {f.type}
                    {f.file ? ` · ${f.file}` : ''}
                    {f.line !== null ? `:${f.line}${f.column !== null ? `:${f.column}` : ''}` : ''}
                  </span>
                  {f.problemType === 'Warning' && <Badge tone="amber">Warning</Badge>}
                </span>
                <span style={{ color: f.problemType === 'Warning' ? t.text : redFg, overflowWrap: 'anywhere' }}>{f.problem}</span>
              </div>
            ))}
          </div>
        </Section>
      )}
      {info.testFailures.length > 0 && (
        <Section title="Test failures" aside={howMany(info.testFailures.length, info.tests.errors)}>
          <div style={listStyle}>
            {info.testFailures.map((f, i) => (
              <div key={i} style={itemStyle(i)}>
                <strong style={{ fontWeight: 600 }}>{f.name ? `${f.name}.${f.method}` : f.method}</strong>
                <span style={{ color: redFg, overflowWrap: 'anywhere' }}>{f.message}</span>
                {f.stack && <code style={{ fontFamily: t.mono, fontSize: 11.5, color: t.text2, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{f.stack}</code>}
              </div>
            ))}
          </div>
        </Section>
      )}
      {info.coverageWarnings.length > 0 && (
        <Section title="Code coverage" aside="Each class and trigger needs 75% to deploy to production">
          <div style={listStyle}>
            {info.coverageWarnings.map((w, i) => (
              <div key={i} style={itemStyle(i)}>
                {w.name && <strong style={{ fontWeight: 600 }}>{w.name}</strong>}
                <span>{w.message}</span>
              </div>
            ))}
          </div>
        </Section>
      )}
      {info.successes.length > 0 && (
        <Section title={info.checkOnly ? 'Checked' : 'Deployed'} aside={`${info.successes.length.toLocaleString()} ${info.successes.length === 1 ? 'component' : 'components'}`}>
          <div style={listStyle}>
            {(showAll ? info.successes : info.successes.slice(0, 12)).map((c, i) => (
              <div key={i} style={{ ...itemStyle(i), flexDirection: 'row', alignItems: 'baseline', gap: 8, padding: '6px 12px' }}>
                <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  <strong style={{ fontWeight: 600 }}>{c.name}</strong> <span style={{ fontSize: 11.5, color: t.text2 }}>{c.type}</span>
                </span>
                <span style={{ fontSize: 11.5, color: t.text2 }}>{c.created ? 'New' : c.deleted ? 'Deleted' : c.changed ? 'Changed' : 'No change'}</span>
              </div>
            ))}
            {info.successes.length > 12 && !showAll && (
              <button type="button" className="od-act" onClick={() => setShowAll(true)} style={{ height: 30, border: 0, borderTop: `1px solid ${t.divider}`, background: 'transparent', color: t.accentText, fontSize: 12.5, fontWeight: 600 }}>
                Show all {info.successes.length.toLocaleString()}
              </button>
            )}
          </div>
        </Section>
      )}
    </div>
  );
}

/**
 * Where a deploy is: its status, then, while it runs, a ring each for its
 * components and its tests (as Salesforce's Deployment Status page shows them),
 * or its place in the queue while it waits. A finished one gets its counts.
 * `ahead` is how many deployments sent before it are still running or waiting,
 * when the list is known.
 */
export function DeployHeadline({ info, now, actions, ahead }: { info: DeployInfo; now: number; actions?: ReactNode; ahead?: number }) {
  const { t } = useUi();
  const finished = deployFinished(info.status);
  const waiting = deployWaiting(info.status);
  const started = info.started ?? info.created;
  const took = started ? Math.max(0, (info.completed ? Date.parse(info.completed) : now) - Date.parse(started)) : null;
  const progress = progressText(info.components, info.tests);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <StatusIcon status={info.status} size={20} />
        <strong style={{ fontSize: 15 }}>{deployStatusText(info.status, info.checkOnly)}</strong>
        <Badge tone={deployTone(info.status)}>{info.checkOnly ? 'Validation' : 'Deploy'}</Badge>
        {took !== null && Number.isFinite(took) && <span style={{ fontSize: 12.5, color: t.text2 }}>{finished ? `took ${clock(took)}` : waiting ? `waiting ${clock(took)}` : clock(took)}</span>}
        <span style={{ flex: 1 }} />
        {actions}
      </div>
      {finished ? (
        progress && <span style={{ fontSize: 12.5, color: t.text2 }}>{progress}</span>
      ) : waiting ? (
        <QueueNote ahead={ahead} />
      ) : (
        <>
          {info.stateDetail && <span style={{ fontSize: 12.5, color: t.text2, overflowWrap: 'anywhere' }}>{info.stateDetail}</span>}
          <DeployRings info={info} />
        </>
      )}
    </div>
  );
}

/** A running deploy's components and tests, each as a ring with its counts and errors. */
export function DeployRings({ info }: { info: DeployInfo }) {
  const [ref, width] = useWidth();
  const c = info.components;
  const tt = info.tests;
  const componentsDone = c.total > 0 && c.deployed + c.errors >= c.total;
  // Side by side with their counts next to them when there's room; in a narrow pane the counts go under the rings.
  const stacked = width < 480;
  return (
    <div ref={ref} style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
      <ProgressRing
        stacked={stacked}
        label="Components"
        total={c.total}
        ok={c.deployed}
        errors={c.errors}
        okWord={info.checkOnly ? 'checked' : 'deployed'}
        errorWord={c.errors === 1 ? 'error' : 'errors'}
        none="No errors"
        notYet="Salesforce is counting them"
      />
      {(info.runTests || tt.total > 0) && (
        <ProgressRing
          stacked={stacked}
          label="Apex tests"
          total={tt.total}
          ok={tt.completed}
          errors={tt.errors}
          okWord="passed"
          errorWord="failed"
          none="No failures"
          notYet={componentsDone ? 'Starting' : 'They run after the components'}
        />
      )}
    </div>
  );
}

const RING = 96;
const RING_STROKE = 9;

function ProgressRing({ label, total, ok, errors, okWord, errorWord, none, notYet, stacked }: { label: string; total: number; ok: number; errors: number; okWord: string; errorWord: string; none: string; notYet: string; stacked: boolean }) {
  const { t, tone } = useUi();
  const done = ok + errors;
  const r = (RING - RING_STROKE) / 2;
  const len = 2 * Math.PI * r;
  const part = (n: number) => (total > 0 ? Math.min(1, Math.max(0, n / total)) * len : 0);
  const okLen = part(ok);
  const errLen = Math.min(part(errors), len - okLen);
  const red = tone('red')[2];
  // A finished stage with nothing wrong turns green.
  const okColor = total > 0 && done >= total && !errors ? tone('green')[2] : t.accent;
  const arc = (stroke: string, length: number, offset: number) => (
    <circle cx={RING / 2} cy={RING / 2} r={r} fill="none" stroke={stroke} strokeWidth={RING_STROKE} strokeDasharray={`${length} ${len}`} strokeDashoffset={-offset} style={{ transition: 'stroke-dasharray 0.4s ease, stroke-dashoffset 0.4s ease' }} />
  );
  const counted = total > 0;
  return (
    <div role="group" aria-label={label} style={{ flex: stacked ? '1 1 130px' : '1 1 230px', boxSizing: 'border-box', display: 'flex', flexDirection: stacked ? 'column' : 'row', alignItems: 'center', gap: stacked ? 10 : 16, padding: stacked ? '14px 12px' : '12px 16px', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, textAlign: stacked ? 'center' : undefined }}>
      <span
        role="meter"
        aria-label={`${label} done`}
        aria-valuemin={0}
        aria-valuemax={Math.max(total, 1)}
        aria-valuenow={Math.min(done, Math.max(total, 1))}
        aria-valuetext={counted ? `${done.toLocaleString()} of ${total.toLocaleString()}` : notYet}
        style={{ position: 'relative', flex: '0 0 auto', width: RING, height: RING }}
      >
        <svg width={RING} height={RING} viewBox={`0 0 ${RING} ${RING}`} aria-hidden style={{ display: 'block', transform: 'rotate(-90deg)' }}>
          <circle cx={RING / 2} cy={RING / 2} r={r} fill="none" stroke={t.codeBg} strokeWidth={RING_STROKE} />
          {okLen > 0 && arc(okColor, okLen, 0)}
          {errLen > 0 && arc(red, errLen, okLen)}
        </svg>
        <span style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', lineHeight: 1.15 }}>
          <strong style={{ fontSize: counted && done >= 10_000 ? 16 : 20, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{counted ? done.toLocaleString() : '–'}</strong>
          {counted && <span style={{ fontSize: 11.5, color: t.text2, fontVariantNumeric: 'tabular-nums' }}>of {total.toLocaleString()}</span>}
        </span>
      </span>
      <span style={{ display: 'flex', flexDirection: 'column', alignItems: stacked ? 'center' : 'flex-start', gap: 3, minWidth: 0, fontSize: 12.5 }}>
        <strong style={{ fontSize: 13.5, fontWeight: 600 }}>{label}</strong>
        {counted ? (
          <>
            <span style={{ fontVariantNumeric: 'tabular-nums' }}>
              {ok.toLocaleString()} {okWord}
            </span>
            <span style={{ color: errors ? t.danger : t.text2, fontWeight: errors ? 600 : undefined, fontVariantNumeric: 'tabular-nums' }}>{errors ? `${errors.toLocaleString()} ${errorWord}` : none}</span>
          </>
        ) : (
          <span style={{ color: t.text2 }}>{notYet}</span>
        )}
      </span>
    </div>
  );
}

/** A deploy waiting its turn: Salesforce runs one deployment at a time in an org. */
function QueueNote({ ahead }: { ahead?: number }) {
  const { t } = useUi();
  const line =
    ahead === undefined
      ? 'It starts when the deployments ahead of it finish.'
      : ahead === 0
        ? 'Nothing sent before it is still running, so it should start in a moment.'
        : `${ahead.toLocaleString()} ${ahead === 1 ? 'deployment' : 'deployments'} sent before it ${ahead === 1 ? 'is' : 'are'} still running or waiting.`;
  return (
    <div role="status" style={{ display: 'flex', flexDirection: 'column', gap: 2, padding: '12px 16px', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, fontSize: 12.5, lineHeight: 1.5 }}>
      <strong style={{ fontSize: 13.5, fontWeight: 600 }}>Waiting in the queue</strong>
      <span style={{ color: t.text2 }}>Salesforce runs one deployment at a time in an org. {line}</span>
    </div>
  );
}

export const clock = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

// ---------------------------------------------------------------------------
// A retrieve's results
// ---------------------------------------------------------------------------

export function RetrieveDetails({ result }: { result: RetrieveResult }) {
  const { t, tone } = useUi();
  const order = ['Created', 'Changed', 'Deleted', 'Unchanged'];
  const groups = order.map((s) => ({ s, list: result.files.filter((f) => f.state === s && !f.problem) })).filter((g) => g.list.length);
  const failed = result.files.filter((f) => f.problem || f.state === 'Failed');
  const label: Record<string, string> = { Created: 'New in the project', Changed: 'Changed', Deleted: 'Deleted', Unchanged: 'Already the same' };
  const listStyle: CSSProperties = { display: 'flex', flexDirection: 'column', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, overflow: 'hidden' };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {failed.length > 0 && (
        <Section title="Couldn’t retrieve" aside={String(failed.length)}>
          <div style={listStyle}>
            {failed.map((f, i) => (
              <div key={i} style={{ padding: '7px 12px', borderTop: i ? `1px solid ${t.divider}` : 0, fontSize: 12.5, lineHeight: 1.45 }}>
                <strong style={{ fontWeight: 600 }}>{f.name}</strong> <span style={{ fontSize: 11.5, color: t.text2 }}>{f.type}</span>
                <div style={{ color: tone('red')[1], overflowWrap: 'anywhere' }}>{f.problem}</div>
              </div>
            ))}
          </div>
        </Section>
      )}
      {result.missing.length > 0 && (
        <Section title="Not in the org" aside={String(result.missing.length)}>
          <span style={{ fontSize: 12.5, lineHeight: 1.5, color: t.text2 }}>{result.missing.map((m) => `${m.name} (${m.type})`).join(', ')}</span>
        </Section>
      )}
      {groups.map((g) => (
        <Section key={g.s} title={label[g.s] ?? g.s} aside={`${g.list.length.toLocaleString()} ${g.list.length === 1 ? 'file' : 'files'}`}>
          <div style={listStyle}>
            {g.list.slice(0, 300).map((f, i) => (
              <div key={i} title={f.path} style={{ display: 'flex', alignItems: 'baseline', gap: 8, padding: '6px 12px', borderTop: i ? `1px solid ${t.divider}` : 0, fontSize: 12.5 }}>
                <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', userSelect: 'text', WebkitUserSelect: 'text' }}>{f.path || f.name}</span>
                <span style={{ flex: '0 0 auto', fontSize: 11.5, color: t.text2 }}>{f.type}</span>
              </div>
            ))}
            {g.list.length > 300 && <div style={{ padding: '6px 12px', borderTop: `1px solid ${t.divider}`, fontSize: 12, color: t.text2 }}>And {(g.list.length - 300).toLocaleString()} more.</div>}
          </div>
        </Section>
      ))}
      {result.notes.length > 0 && (
        <Section title="Notes from Salesforce">
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, lineHeight: 1.5, color: t.text2 }}>
            {result.notes.map((n, i) => (
              <li key={i}>{n}</li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}

/**
 * An error from sf, or, when sf stopped at a file in the project it can't read,
 * what is wrong with that file and a way to have sf skip it. One such file stops
 * every deploy, retrieve and listing in the project, so this is worth a fix.
 */
export function ProjectError({ error, org, project, onIgnored, onRetry }: { error: unknown; org: Org; project: string; onIgnored: () => void; onRetry?: () => void }) {
  const { t, mac } = useUi();
  const { act } = useStore();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<unknown>(null);
  const problem = fileProblem(errorText(error));
  if (!problem) return <RunError error={error} org={org} />;
  const shown = inProject(problem.file, project);
  const name = shown.split('/').pop() ?? shown;
  // sf names it by its full path; when that is inside the project, it can be shown there.
  const inside = !/^([A-Za-z]:)?\//.test(shown);
  const type = problem.type ? typeWords(problem.type) : null;
  const why =
    problem.kind === 'child'
      ? problem.type === 'CustomObjectTranslation'
        ? 'A field translation belongs in its object’s translation folder, like objectTranslations/Account-en_US/, so sf can’t tell which object it’s for.'
        : `It’s part of a ${type ?? 'bigger component'} but isn’t in that component’s folder, so sf can’t tell which one it belongs to.`
      : problem.kind === 'source'
        ? `It describes a ${type ?? 'component'}, but the ${type ?? 'component'}’s own files aren’t next to it.`
        : 'sf doesn’t recognize it as metadata. Files that aren’t metadata belong outside the package folders.';
  const ignore = async () => {
    setBusy(true);
    setFailed(null);
    try {
      const b = await getBackend();
      await b.deployIgnoreFile(project, problem.file);
      act.toast(`sf now skips ${name}`);
      onIgnored();
    } catch (e) {
      setFailed(e);
    } finally {
      setBusy(false);
    }
  };
  const reveal = () => {
    getBackend()
      .then((b) => b.analyzerOpenFile(project, shown, true))
      .catch((e) => setFailed(e));
  };
  const small = { height: 28, padding: '0 12px', fontSize: 12.5 } as const;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <ErrorAlert>
        <strong style={{ display: 'block', fontWeight: 600 }}>sf can’t read {name}</strong>
        <span style={{ display: 'block', margin: '2px 0 6px', fontFamily: t.mono, fontSize: 11.5 }}>{shown}</span>
        {why} Every deploy and retrieve in this project stops at it until it’s moved or ignored.
      </ErrorAlert>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        <SecondaryButton onClick={ignore} disabled={busy} style={small} title="Adds it to the project’s .forceignore, so sf skips it everywhere, in sfDesk and in the terminal">
          {busy && <Spinner size={12} />}
          Ignore this file
        </SecondaryButton>
        {inside && (
          <SecondaryButton onClick={reveal} style={small}>
            {mac ? 'Show in Finder' : 'Show in File Explorer'}
          </SecondaryButton>
        )}
        {onRetry && (
          <SecondaryButton onClick={onRetry} style={small}>
            List again
          </SecondaryButton>
        )}
      </div>
      <span style={{ fontSize: 12, lineHeight: 1.45, color: t.text2 }}>Ignore this file adds it to the project’s .forceignore, so sf skips it here and in the terminal.</span>
      {failed !== null && <RunError error={failed} org={org} />}
    </div>
  );
}
