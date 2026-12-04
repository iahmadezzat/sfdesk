// The results side of the Code Analyzer page: ready to scan, scanning, and the
// violations, grouped, filtered and each with the code around it.

import { ArrowLeft, ChevronDown, ChevronRight, CircleCheck, Copy, ExternalLink, FileCode2, FileText, FolderOpen, Info, Lightbulb, ScanSearch, SlidersHorizontal, TriangleAlert, Wrench } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  ENGINES,
  SEVERITIES,
  engineLabel,
  filterViolations,
  groupViolations,
  lineText,
  listsSome,
  runLine,
  severityLabel,
  severityTone,
  tagLabel,
  where,
  type EngineKey,
  type EngineProblem,
  type GroupBy,
  type Project,
  type Results,
  type Severity,
  type Violation,
} from '../lib/analyzer';
import { getBackend, type AnalyzerRunInput, type SourceLines } from '../lib/backend';
import { errorText } from '../lib/types';
import { useStore } from '../state/store';
import { useUi } from '../theme/theme';
import { ErrorAlert, Working } from './Page';
import { Badge, SearchField, Select, ago } from './Panels';
import { CmdLine, IconButton, PrimaryButton, SecondaryButton, Spinner } from './ui';
import type { RunState } from './Analyzer';

/** A finished scan. */
/** Something in the project Code Analyzer couldn't be given, and why. */
export interface LeftOut {
  path: string;
  why: 'missing' | 'unreadable' | 'loop' | 'name' | string;
}

export interface Finished {
  results: Results;
  reports: string[];
  /** Parts of the project sfDesk left out because Code Analyzer would stop on them. */
  skipped: LeftOut[];
  ms: number;
  at: number;
  workspace: string;
  project: string;
  engines: EngineKey[];
}

const SHOW_ROWS = 300;

/** Width of an element, to choose between side by side and stacked. */
export function useWidth(initial = 1200): [(el: HTMLDivElement | null) => void, number] {
  const [width, setWidth] = useState(initial);
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: HTMLDivElement | null) => {
    observer.current?.disconnect();
    if (!el || typeof ResizeObserver === 'undefined') return;
    setWidth(el.clientWidth);
    observer.current = new ResizeObserver((entries) => setWidth(Math.round(entries[0]?.contentRect.width ?? el.clientWidth)));
    observer.current.observe(el);
  }, []);
  return [ref, width];
}

export function EmptyIcon({ children, tone: toneKey }: { children: ReactNode; tone?: 'green' }) {
  const { t, tone } = useUi();
  const [bg, fg] = toneKey ? tone(toneKey) : [t.chipBg, t.accentText];
  return (
    <span aria-hidden style={{ width: 56, height: 56, borderRadius: t.avatarRadiusLg, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: bg, color: fg }}>
      {children}
    </span>
  );
}

const names = (keys: EngineKey[]) => {
  const l = keys.map(engineLabel);
  return l.length <= 1 ? (l[0] ?? '') : `${l.slice(0, -1).join(', ')} and ${l[l.length - 1]}`;
};

/** What a scan will run, in one line: "5 engines · recommended rules · whole project". */
export function planText(input: AnalyzerRunInput, engines: EngineKey[], ruleSet: 'recommended' | 'all'): string {
  return [engines.length === 1 ? engineLabel(engines[0]) : `${engines.length} engines`, ruleSet === 'all' ? 'all rules' : 'recommended rules', input.targets.length ? `${input.targets.length} path${input.targets.length === 1 ? '' : 's'}` : 'whole project'].join(' · ');
}

const panel = (t: ReturnType<typeof useUi>['t']): CSSProperties => ({ minHeight: 0, display: 'flex', flexDirection: 'column', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, overflow: 'hidden' });

export function ResultsPanel({
  run,
  project,
  input,
  problem,
  showCommand,
  group,
  onGroup,
  onRun,
  onStop,
  onOptions,
  engines,
  ruleSet,
}: {
  run: RunState;
  project: Project;
  input: AnalyzerRunInput | null;
  problem: string | null;
  showCommand: boolean;
  group: GroupBy;
  onGroup: (g: GroupBy) => void;
  onRun: () => void;
  onStop: () => void;
  onOptions: (e: EngineKey) => void;
  engines: EngineKey[];
  ruleSet: 'recommended' | 'all';
}) {
  const { t } = useUi();
  if (run.state === 'running') return <Running run={run} onStop={onStop} />;
  const done = run.state === 'done' ? run.done : run.state === 'error' ? run.prev : null;
  return (
    <div style={{ minHeight: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
      {run.state === 'error' && (
        <ErrorAlert
          action={
            <SecondaryButton onClick={onRun} style={{ flex: '0 0 auto', height: 28, margin: '-4px -4px -4px 0', fontSize: 12.5, fontWeight: 600 }}>
              Try again
            </SecondaryButton>
          }
        >
          The scan didn’t finish: {errorText(run.error)}
        </ErrorAlert>
      )}
      {done ? (
        <Done key={done.at} done={done} group={group} onGroup={onGroup} onOptions={onOptions} />
      ) : (
        <div style={{ ...panel(t), flex: '1 1 auto', alignItems: 'center', justifyContent: 'center', gap: 12, padding: '32px 20px', textAlign: 'center', overflow: 'auto' }}>
          <EmptyIcon>
            <ScanSearch size={28} strokeWidth={1.7} />
          </EmptyIcon>
          <strong style={{ fontSize: 16 }}>Ready to scan {project.name}</strong>
          {input && <span style={{ fontSize: 13, color: t.text2 }}>{planText(input, engines, ruleSet)}</span>}
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 6, maxWidth: 480 }}>
            {engines.map((k) => (
              <Badge key={k} tone="slate">
                {engineLabel(k)}
              </Badge>
            ))}
          </div>
          {problem ? (
            <span role="note" style={{ maxWidth: 420, fontSize: 12.5, lineHeight: 1.45, color: t.text2 }}>
              {problem}
            </span>
          ) : (
            <span style={{ maxWidth: 420, fontSize: 12.5, lineHeight: 1.45, color: t.text2 }}>Violations show here, with the code around each one. Report files go to your Downloads folder.</span>
          )}
          <PrimaryButton onClick={onRun} disabled={!!problem} style={{ marginTop: 2 }}>
            <ScanSearch size={15} strokeWidth={2} aria-hidden />
            Scan {project.name}
          </PrimaryButton>
          {showCommand && input && (
            <div style={{ width: 'min(560px, 100%)', textAlign: 'left' }}>
              <CmdLine>{runLine(input)}</CmdLine>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Running({ run, onStop }: { run: Extract<RunState, { state: 'running' }>; onStop: () => void }) {
  const { t } = useUi();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  const secs = Math.max(0, Math.floor((now - run.started) / 1000));
  const clock = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
  return (
    <div style={{ ...panel(t), flex: '1 1 auto' }}>
      <div style={{ padding: '6px 0 0' }}>
        <Working />
      </div>
      <div role="status" style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, padding: '32px 20px', textAlign: 'center' }}>
        <Spinner size={30} width={3} />
        <strong style={{ fontSize: 16 }}>Scanning {run.project}…</strong>
        <span style={{ maxWidth: 460, fontSize: 13, lineHeight: 1.5, color: t.text2 }}>
          {names(run.engines)} {run.engines.length === 1 ? 'is' : 'are'} checking the code. A big project can take a few minutes{run.engines.includes('sfge') ? ', and Graph Engine much longer' : ''}.
        </span>
        <span aria-label={`${secs} seconds`} style={{ fontSize: 22, fontWeight: 600, fontVariantNumeric: 'tabular-nums', color: t.text }}>
          {clock}
        </span>
        <SecondaryButton onClick={onStop}>Stop</SecondaryButton>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// A finished scan
// ---------------------------------------------------------------------------

function Done({ done, group, onGroup, onOptions }: { done: Finished; group: GroupBy; onGroup: (g: GroupBy) => void; onOptions: (e: EngineKey) => void }) {
  const { t, mac } = useUi();
  const { act } = useStore();
  const r = done.results;
  const [search, setSearch] = useState('');
  const [sevs, setSevs] = useState<Severity[]>([]);
  const [engine, setEngine] = useState('');
  const [selected, setSelected] = useState<number | null>(r.violations[0]?.id ?? null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [limit, setLimit] = useState(SHOW_ROWS);
  const [detailOnly, setDetailOnly] = useState(false);
  const [bodyRef, width] = useWidth(900);
  const side = width >= 620;
  const shown = useMemo(() => filterViolations(r.violations, { search, severities: sevs, engine }), [r.violations, search, sevs, engine]);
  const groups = useMemo(() => groupViolations(shown, group), [shown, group]);
  const picked = r.violations.find((v) => v.id === selected) ?? null;
  const inEngines = useMemo(() => ENGINES.filter((e) => r.violations.some((v) => v.engine === e.key)), [r.violations]);
  const filtered = !!search || sevs.length > 0 || !!engine;
  useEffect(() => setLimit(SHOW_ROWS), [search, sevs, engine, group]);

  const openReport = (name: string, reveal: boolean) =>
    getBackend()
      .then((b) => b.analyzerOpenReport(name, reveal))
      .catch((e) => act.toast(`Couldn’t open the report: ${errorText(e)}`, 'error'));

  let rows = 0;
  return (
    <div style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
      {/* What the scan found */}
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px 12px' }}>
        <div style={{ flex: '1 1 240px', minWidth: 0 }}>
          <strong style={{ fontSize: 15 }}>{r.total ? `${r.total.toLocaleString()} ${r.total === 1 ? 'violation' : 'violations'} in ${r.files.toLocaleString()} ${r.files === 1 ? 'file' : 'files'}` : 'No violations'}</strong>
          <div style={{ fontSize: 12, color: t.text2, marginTop: 2 }}>
            {done.project} · {names(done.engines)} · {(done.ms / 1000).toFixed(1)} s · {ago(new Date(done.at).toISOString())}
          </div>
        </div>
        {done.reports.length > 0 && (
          <div role="group" aria-label="Report files" style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 12, color: t.text2 }}>Reports</span>
            {done.reports.map((name) => {
              const ext = name.slice(name.lastIndexOf('.') + 1).toUpperCase();
              return (
                <SecondaryButton key={name} onClick={() => openReport(name, false)} title={`Open ${name}`} style={{ height: 26, padding: '0 9px 0 8px', fontSize: 12 }}>
                  <FileText size={12} strokeWidth={2} aria-hidden />
                  {ext}
                </SecondaryButton>
              );
            })}
            <IconButton label={mac ? 'Show in Finder' : 'Show in File Explorer'} onClick={() => openReport(done.reports[0], true)} style={{ width: 26, height: 26, border: t.btnBorder, background: t.btnBg }}>
              <FolderOpen size={13} strokeWidth={2} />
            </IconButton>
          </div>
        )}
      </div>

      <div role="group" aria-label="Filter by severity" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(96px, 1fr))', gap: 8 }}>
        {SEVERITIES.map((x) => (
          <SeverityTile key={x.n} n={x.n} count={r.counts[x.n]} on={sevs.includes(x.n)} onClick={() => setSevs((p) => (p.includes(x.n) ? p.filter((y) => y !== x.n) : [...p, x.n]))} />
        ))}
      </div>

      {done.skipped.length > 0 && <LeftOutBanner items={done.skipped} />}

      {listsSome(r) && <ListedSomeBanner listed={r.violations.length} total={r.total} html={done.reports.find((n) => n.toLowerCase().endsWith('.html')) ?? null} onOpen={(name) => openReport(name, false)} />}

      {r.problems.map((p, i) => (
        <ProblemBanner key={`${p.engine}-${i}`} p={p} onOptions={ENGINES.some((e) => e.key === p.engine) && p.engine !== 'retire-js' && p.engine !== 'uibundle' ? () => onOptions(p.engine as EngineKey) : null} />
      ))}

      {!r.total ? (
        <div style={{ ...panel(t), flex: '1 1 auto', alignItems: 'center', justifyContent: 'center', gap: 10, padding: '32px 20px', textAlign: 'center' }}>
          <EmptyIcon tone="green">
            <CircleCheck size={28} strokeWidth={1.8} />
          </EmptyIcon>
          <strong style={{ fontSize: 16 }}>No violations found</strong>
          <span style={{ maxWidth: 420, fontSize: 13, lineHeight: 1.5, color: t.text2 }}>
            {r.problems.length ? `The engines that ran found nothing in ${done.project}. Fix what stopped the others, then scan again.` : `${names(done.engines)} found nothing to fix in ${done.project}.`}
          </span>
          {r.versions['code-analyzer'] && <span style={{ fontSize: 12, color: t.text2 }}>Code Analyzer {r.versions['code-analyzer']}</span>}
        </div>
      ) : (
        <div ref={bodyRef} style={{ ...panel(t), flex: '1 1 auto' }}>
          {/* Toolbar */}
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: 8, borderBottom: `1px solid ${t.divider}`, background: t.dlgFootSticky }}>
            <SearchField value={search} onChange={setSearch} placeholder="Search rules, files, messages" width={side ? 240 : '100%'} />
            <Select
              label="Group by"
              value={group}
              onChange={onGroup}
              options={[
                { value: 'file', label: 'By file' },
                { value: 'rule', label: 'By rule' },
                { value: 'severity', label: 'By severity' },
                { value: 'engine', label: 'By engine' },
              ]}
            />
            {inEngines.length > 1 && <Select label="Engine" value={engine} onChange={setEngine} options={[{ value: '', label: 'All engines' }, ...inEngines.map((e) => ({ value: e.key, label: e.label }))]} />}
            <span style={{ flex: 1 }} />
            <span style={{ fontSize: 12, color: t.text2, whiteSpace: 'nowrap' }}>
              {filtered ? `${shown.length.toLocaleString()} of ${r.violations.length.toLocaleString()}` : listsSome(r) ? `${r.violations.length.toLocaleString()} of ${r.total.toLocaleString()} shown` : `${r.total.toLocaleString()} shown`}
            </span>
            {filtered && (
              <button
                type="button"
                className="od-act"
                onClick={() => {
                  setSearch('');
                  setSevs([]);
                  setEngine('');
                }}
                style={{ height: 24, padding: '0 8px', border: 0, borderRadius: 6, background: 'transparent', color: t.accentText, fontSize: 12.5 }}
              >
                Clear filters
              </button>
            )}
          </div>

          <div style={{ flex: '1 1 auto', minHeight: 0, display: 'flex' }}>
            {(side || !detailOnly || !picked) && (
              <div role="tree" aria-label="Violations" style={{ flex: side ? '0 0 42%' : '1 1 auto', minWidth: side ? 250 : 0, maxWidth: side ? 460 : undefined, overflow: 'auto', borderRight: side ? `1px solid ${t.divider}` : undefined }}>
                {!shown.length ? (
                  <div style={{ padding: '32px 16px', textAlign: 'center', fontSize: 13, color: t.text2 }}>No violations match these filters.</div>
                ) : (
                  groups.map((g) => {
                    if (rows >= limit) return null;
                    const closed = collapsed.has(g.key);
                    const items = closed ? [] : g.items.slice(0, Math.max(0, limit - rows));
                    rows += items.length + 1;
                    return (
                      <div key={g.key} role="group">
                        <GroupHeader
                          title={g.title}
                          sub={g.sub}
                          count={g.items.length}
                          worst={g.worst}
                          closed={closed}
                          mono={group === 'file'}
                          onClick={() =>
                            setCollapsed((p) => {
                              const n = new Set(p);
                              if (n.has(g.key)) n.delete(g.key);
                              else n.add(g.key);
                              return n;
                            })
                          }
                        />
                        {items.map((v) => (
                          <ViolationRow
                            key={v.id}
                            v={v}
                            group={group}
                            current={v.id === selected}
                            onClick={() => {
                              setSelected(v.id);
                              if (!side) setDetailOnly(true);
                            }}
                          />
                        ))}
                      </div>
                    );
                  })
                )}
                {rows >= limit && shown.length > limit && (
                  <div style={{ padding: 10, textAlign: 'center' }}>
                    <SecondaryButton onClick={() => setLimit((n) => n + SHOW_ROWS)} style={{ height: 28, fontSize: 12.5 }}>
                      Show more
                    </SecondaryButton>
                  </div>
                )}
              </div>
            )}
            {(side || (detailOnly && picked)) && (
              <div style={{ flex: '1 1 0', minWidth: 0, overflow: 'auto' }}>
                {picked ? (
                  <ViolationDetail key={picked.id} v={picked} workspace={done.workspace} onBack={side ? null : () => setDetailOnly(false)} />
                ) : (
                  <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24, fontSize: 13, color: t.text2 }}>Pick a violation to see the code.</div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function SeverityTile({ n, count, on, onClick }: { n: Severity; count: number; on: boolean; onClick: () => void }) {
  const { t, tone } = useUi();
  const [, fg, dot] = tone(severityTone(n));
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      title={on ? `Showing ${severityLabel(n).toLowerCase()} violations. Click to show all.` : `Show only ${severityLabel(n).toLowerCase()} violations`}
      style={{
        minWidth: 0,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-start',
        gap: 2,
        padding: '8px 12px',
        borderRadius: t.cardRadius,
        border: `1px solid ${on ? t.accent : t.divider}`,
        boxShadow: on ? `inset 0 0 0 1px ${t.accent}` : undefined,
        background: t.fieldBg,
        color: t.text,
        textAlign: 'left',
      }}
    >
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11.5, fontWeight: 600, color: t.text2, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
        <span aria-hidden style={{ width: 7, height: 7, borderRadius: '50%', background: dot }} />
        {severityLabel(n)}
      </span>
      <span style={{ fontSize: 20, fontWeight: 700, lineHeight: 1.15, fontVariantNumeric: 'tabular-nums', color: count ? fg : t.text2 }}>{count.toLocaleString()}</span>
    </button>
  );
}

function ProblemBanner({ p, onOptions }: { p: EngineProblem; onOptions: (() => void) | null }) {
  const { t, tone } = useUi();
  const [bg, fg] = tone('amber');
  const [open, setOpen] = useState(false);
  return (
    <div role="alert" style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '9px 12px', borderRadius: t.bannerRadius, background: bg, color: fg, fontSize: 13, lineHeight: 1.45 }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
        <TriangleAlert size={15} strokeWidth={2} aria-hidden style={{ flex: '0 0 auto', marginTop: 2 }} />
        <span style={{ flex: 1, minWidth: 0 }}>
          <strong style={{ fontWeight: 600 }}>{engineLabel(p.engine)} didn’t run.</strong> {p.summary}
        </span>
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} style={{ flex: '0 0 auto', padding: 0, border: 0, background: 'transparent', color: 'inherit', fontSize: 12.5, textDecoration: 'underline' }}>
          {open ? 'Hide details' : 'Details'}
        </button>
        {onOptions && (
          <button type="button" onClick={onOptions} style={{ flex: '0 0 auto', display: 'inline-flex', alignItems: 'center', gap: 4, padding: 0, border: 0, background: 'transparent', color: 'inherit', fontSize: 12.5, textDecoration: 'underline' }}>
            <SlidersHorizontal size={12} strokeWidth={2} aria-hidden />
            Options
          </button>
        )}
      </div>
      {open && <code style={{ display: 'block', padding: '6px 9px', borderRadius: 6, background: t.codeBg, color: t.text, fontFamily: t.mono, fontSize: 11.5, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', userSelect: 'text' }}>{p.detail}</code>}
    </div>
  );
}

/** The page lists the most severe violations when a scan finds too many. */
function ListedSomeBanner({ listed, total, html, onOpen }: { listed: number; total: number; html: string | null; onOpen: (name: string) => void }) {
  const { t } = useUi();
  return (
    <div role="status" style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '9px 12px', borderRadius: t.bannerRadius, background: t.chipBg, color: t.text, fontSize: 13, lineHeight: 1.45 }}>
      <Info size={15} strokeWidth={2} aria-hidden style={{ flex: '0 0 auto', marginTop: 2, color: t.text2 }} />
      <span style={{ flex: 1, minWidth: 0 }}>
        <strong style={{ fontWeight: 600 }}>
          Showing the {listed.toLocaleString()} most severe of {total.toLocaleString()} violations.
        </strong>{' '}
        <span style={{ color: t.text2 }}>{html ? 'The HTML report has all of them.' : 'To see all of them, turn on the HTML report under Report files and scan again.'}</span>
      </span>
      {html && (
        <button type="button" onClick={() => onOpen(html)} title={`Open ${html}`} style={{ flex: '0 0 auto', display: 'inline-flex', alignItems: 'center', gap: 4, padding: 0, border: 0, background: 'transparent', color: t.accentText, fontSize: 12.5 }}>
          <FileText size={12} strokeWidth={2} aria-hidden />
          Open report
        </button>
      )}
    </div>
  );
}

const WHY: Record<string, string> = {
  missing: 'a link to something that isn’t there',
  unreadable: 'can’t be read',
  loop: 'a link to a folder it’s inside',
  name: 'a name the sf command line can’t take',
};

function LeftOutBanner({ items }: { items: LeftOut[] }) {
  const { t } = useUi();
  const [open, setOpen] = useState(false);
  const n = items.length;
  return (
    <div role="status" style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '9px 12px', borderRadius: t.bannerRadius, background: t.chipBg, color: t.text, fontSize: 13, lineHeight: 1.45 }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
        <Info size={15} strokeWidth={2} aria-hidden style={{ flex: '0 0 auto', marginTop: 2, color: t.text2 }} />
        <span style={{ flex: 1, minWidth: 0 }}>
          <strong style={{ fontWeight: 600 }}>Left out {n === 1 ? items[0].path : `${n.toLocaleString()} items`}</strong>
          <span style={{ color: t.text2 }}>{n === 1 ? `, ${WHY[items[0].why] ?? 'it can’t be read'}. Code Analyzer stops on it, so sfDesk scanned the rest.` : ' that Code Analyzer would stop on, like broken links. sfDesk scanned the rest.'}</span>
        </span>
        {n > 1 && (
          <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} style={{ flex: '0 0 auto', padding: 0, border: 0, background: 'transparent', color: t.accentText, fontSize: 12.5 }}>
            {open ? 'Hide' : 'Show them'}
          </button>
        )}
      </div>
      {open && (
        <ul style={{ margin: 0, paddingLeft: 23, display: 'flex', flexDirection: 'column', gap: 2, fontSize: 12.5, color: t.text2, userSelect: 'text', WebkitUserSelect: 'text' }}>
          {items.slice(0, 50).map((x) => (
            <li key={x.path} style={{ overflowWrap: 'anywhere' }}>
              <code style={{ fontFamily: t.mono, fontSize: 11.5, color: t.text }}>{x.path}</code> · {WHY[x.why] ?? 'can’t be read'}
            </li>
          ))}
          {n > 50 && <li>and {(n - 50).toLocaleString()} more</li>}
        </ul>
      )}
    </div>
  );
}

function GroupHeader({ title, sub, count, worst, closed, mono, onClick }: { title: string; sub: string; count: number; worst: Severity; closed: boolean; mono: boolean; onClick: () => void }) {
  const { t } = useUi();
  const Chevron = closed ? ChevronRight : ChevronDown;
  return (
    <button
      type="button"
      aria-expanded={!closed}
      onClick={onClick}
      className="od-row"
      style={{ position: 'sticky', top: 0, zIndex: 1, width: '100%', display: 'flex', alignItems: 'center', gap: 6, padding: '7px 10px 7px 8px', border: 0, borderBottom: `1px solid ${t.divider}`, background: t.dlgFootSticky, color: t.text, textAlign: 'left' }}
    >
      <Chevron size={14} strokeWidth={2} aria-hidden style={{ flex: '0 0 auto', color: t.text2 }} />
      <span style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'baseline', gap: 6 }}>
        <strong style={{ fontSize: 12.5, fontWeight: 600, fontFamily: mono ? t.mono : undefined, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{title}</strong>
        {sub && <span style={{ flex: '0 1 auto', minWidth: 0, fontSize: 11.5, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', direction: mono ? 'rtl' : undefined, textAlign: 'left' }}>{sub}</span>}
      </span>
      <Badge tone={severityTone(worst)}>{count.toLocaleString()}</Badge>
    </button>
  );
}

function ViolationRow({ v, group, current, onClick }: { v: Violation; group: GroupBy; current: boolean; onClick: () => void }) {
  const { t, tone, selBg } = useUi();
  const [, , dot] = tone(severityTone(v.severity));
  const title = group === 'rule' ? (v.primary.file?.split('/').pop() ?? 'No file') : v.rule;
  const line = v.primary.startLine ? `${group === 'rule' ? '' : 'Line '}${v.primary.startLine}` : '';
  return (
    <button
      type="button"
      role="treeitem"
      aria-selected={current}
      onClick={onClick}
      className="od-row"
      style={{ width: '100%', display: 'flex', alignItems: 'flex-start', gap: 9, padding: '7px 10px 7px 28px', border: 0, borderBottom: `1px solid ${t.divider}`, background: current ? selBg : 'transparent', boxShadow: current ? `inset 2px 0 0 ${t.accent}` : undefined, color: t.text, textAlign: 'left' }}
    >
      <span aria-label={severityLabel(v.severity)} title={severityLabel(v.severity)} style={{ flex: '0 0 auto', width: 8, height: 8, marginTop: 5, borderRadius: '50%', background: dot }} />
      <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
        <span style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
          <span style={{ flex: 1, minWidth: 0, fontSize: 12.5, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{title}</span>
          {line && <span style={{ flex: '0 0 auto', fontSize: 11.5, color: t.text2, fontVariantNumeric: 'tabular-nums' }}>{group === 'rule' ? `:${line}` : line}</span>}
        </span>
        <span style={{ fontSize: 12, lineHeight: 1.4, color: t.text2, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{v.message}</span>
      </span>
    </button>
  );
}

// ---------------------------------------------------------------------------
// One violation
// ---------------------------------------------------------------------------

type Src = { state: 'loading' } | { state: 'ready'; data: SourceLines } | { state: 'error'; error: string };

function ViolationDetail({ v, workspace, onBack }: { v: Violation; workspace: string; onBack: (() => void) | null }) {
  const { t, tone, mac } = useUi();
  const { act } = useStore();
  const [bg, fg] = tone(severityTone(v.severity));
  const [src, setSrc] = useState<Src | null>(null);
  const file = v.primary.file;
  const start = v.primary.startLine;
  const end = v.primary.endLine && v.primary.endLine >= (start ?? 0) ? v.primary.endLine : start;

  useEffect(() => {
    if (!file || !start) return;
    let live = true;
    setSrc({ state: 'loading' });
    const from = Math.max(1, start - 4);
    const to = Math.min((end ?? start) + 4, start + 60);
    getBackend()
      .then((b) => b.analyzerSource(workspace, file, from, to))
      .then((data) => live && setSrc({ state: 'ready', data }))
      .catch((e) => live && setSrc({ state: 'error', error: errorText(e) }));
    return () => {
      live = false;
    };
  }, [workspace, file, start, end]);

  const openFile = (reveal: boolean) => {
    if (!file) return;
    getBackend()
      .then((b) => b.analyzerOpenFile(workspace, file, reveal))
      .catch((e) => act.toast(`Couldn’t open ${file}: ${errorText(e)}`, 'error'));
  };
  const copy = (text: string, what: string) =>
    navigator.clipboard
      .writeText(text)
      .then(() => act.toast(`Copied the ${what}`))
      .catch(() => act.toast('Couldn’t copy', 'error'));

  const others = v.locations.filter((l) => l !== v.primary && (l.file !== v.primary.file || l.startLine !== v.primary.startLine));

  return (
    <article style={{ display: 'flex', flexDirection: 'column', gap: 14, padding: '12px 16px 18px' }}>
      <header style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
        {onBack && (
          <IconButton label="Back to the list" onClick={onBack} style={{ flex: '0 0 auto', width: 28, height: 28, marginLeft: -6 }}>
            <ArrowLeft size={15} strokeWidth={2} />
          </IconButton>
        )}
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', height: 20, padding: '0 8px', borderRadius: 6, background: bg, color: fg, fontSize: 11.5, fontWeight: 700 }}>{severityLabel(v.severity)}</span>
            <span style={{ fontSize: 12, color: t.text2 }}>{engineLabel(v.engine)}</span>
            {v.tags
              .filter((x) => x !== 'Recommended')
              .slice(0, 5)
              .map((x) => (
                <span key={x} style={{ display: 'inline-flex', alignItems: 'center', height: 20, padding: '0 7px', borderRadius: 6, background: t.chipBg, fontSize: 11.5, color: t.text2 }}>
                  {tagLabel(x)}
                </span>
              ))}
          </div>
          <h2 style={{ margin: 0, fontSize: 16, fontWeight: 700, overflowWrap: 'anywhere', userSelect: 'text', WebkitUserSelect: 'text' }}>{v.rule}</h2>
        </div>
      </header>

      <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.55, userSelect: 'text', WebkitUserSelect: 'text', overflowWrap: 'anywhere' }}>{v.message || 'No message.'}</p>

      {file && (
        <div style={{ display: 'flex', flexDirection: 'column', borderRadius: 8, border: `1px solid ${t.divider}`, overflow: 'hidden' }}>
          <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '6px 8px', padding: '6px 6px 6px 10px', borderBottom: `1px solid ${t.divider}`, background: t.dlgFootSticky }}>
            <FileCode2 size={14} strokeWidth={1.9} aria-hidden style={{ flex: '0 0 auto', color: t.text2 }} />
            <span title={file} style={{ flex: '1 1 120px', minWidth: 0, fontFamily: t.mono, fontSize: 12, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', direction: 'rtl', textAlign: 'left', userSelect: 'text', WebkitUserSelect: 'text' }}>
              <bdi>{file}</bdi>
            </span>
            {start && <span style={{ fontSize: 12, color: t.text2, whiteSpace: 'nowrap' }}>{lineText(v.primary)}</span>}
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginLeft: 'auto' }}>
              <SecondaryButton onClick={() => openFile(false)} style={{ height: 26, padding: '0 10px', fontSize: 12 }}>
                Open file
              </SecondaryButton>
              <IconButton label={mac ? 'Show in Finder' : 'Show in File Explorer'} onClick={() => openFile(true)} style={{ width: 26, height: 26 }}>
                <FolderOpen size={13} strokeWidth={2} />
              </IconButton>
            </span>
          </div>
          {start && <Snippet src={src} start={start} end={end ?? start} sev={v.severity} />}
        </div>
      )}

      {others.length > 0 && (
        <DetailSection title={v.engine === 'cpd' ? 'The same code is also in' : 'Also involved'}>
          <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 4 }}>
            {others.map((l, i) => (
              <li key={i} style={{ display: 'flex', flexDirection: 'column', gap: 1, fontSize: 12 }}>
                <span style={{ fontFamily: t.mono, overflowWrap: 'anywhere', userSelect: 'text', WebkitUserSelect: 'text' }}>{where(l)}</span>
                {l.comment && <span style={{ color: t.text2 }}>{l.comment}</span>}
              </li>
            ))}
          </ul>
        </DetailSection>
      )}

      {v.fixes.map((f, i) => (
        <DetailSection
          key={`f${i}`}
          title={v.fixes.length > 1 ? `Fix ${i + 1}` : 'Fix'}
          Icon={Wrench}
          aside={lineText(f.location)}
          action={
            f.fixedCode ? (
              <button type="button" className="od-act" onClick={() => copy(f.fixedCode, 'fix')} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, height: 22, padding: '0 6px', border: 0, borderRadius: 6, background: 'transparent', color: t.accentText, fontSize: 12 }}>
                <Copy size={12} strokeWidth={2} aria-hidden />
                Copy
              </button>
            ) : undefined
          }
        >
          {f.fixedCode ? (
            <pre style={{ margin: 0, padding: '8px 10px', borderRadius: 8, background: tone('green')[0], fontFamily: t.mono, fontSize: 12, lineHeight: 1.5, whiteSpace: 'pre', overflow: 'auto', userSelect: 'text', WebkitUserSelect: 'text' }}>{f.fixedCode}</pre>
          ) : (
            <span style={{ fontSize: 12.5, color: t.text2 }}>Remove {lineText(f.location).toLowerCase() || 'this code'}.</span>
          )}
        </DetailSection>
      ))}

      {v.suggestions.length > 0 && (
        <DetailSection title={v.suggestions.length > 1 ? 'Suggestions' : 'Suggestion'} Icon={Lightbulb}>
          <ul style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13, lineHeight: 1.5 }}>
            {v.suggestions.map((x, i) => (
              <li key={i} style={{ userSelect: 'text', WebkitUserSelect: 'text' }}>
                {x.message}
                {x.location.startLine && x.location.startLine !== start && <span style={{ color: t.text2 }}> ({lineText(x.location)})</span>}
              </li>
            ))}
          </ul>
        </DetailSection>
      )}

      {v.resources.length > 0 && (
        <DetailSection title="Learn more">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {v.resources.map((u) => (
              <button key={u} type="button" onClick={() => act.openUrl(u)} title={u} style={{ alignSelf: 'flex-start', maxWidth: '100%', display: 'inline-flex', alignItems: 'center', gap: 5, padding: 0, border: 0, background: 'transparent', color: t.accentText, fontSize: 12.5, textAlign: 'left' }}>
                <ExternalLink size={12} strokeWidth={2} aria-hidden style={{ flex: '0 0 auto' }} />
                <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{u.replace(/^https:\/\/(www\.)?/, '')}</span>
              </button>
            ))}
          </div>
        </DetailSection>
      )}
    </article>
  );
}

function DetailSection({ title, aside, action, Icon, children }: { title: string; aside?: string; action?: ReactNode; Icon?: typeof Wrench; children: ReactNode }) {
  const { t } = useUi();
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        {Icon && <Icon size={13} strokeWidth={2} aria-hidden style={{ color: t.text2 }} />}
        <h3 style={{ margin: 0, fontSize: 12.5, fontWeight: 700 }}>{title}</h3>
        {aside && <span style={{ fontSize: 12, color: t.text2 }}>{aside}</span>}
        <span style={{ flex: 1 }} />
        {action}
      </div>
      {children}
    </section>
  );
}

function Snippet({ src, start, end, sev }: { src: Src | null; start: number; end: number; sev: Severity }) {
  const { t, tone } = useUi();
  const [bg, , dot] = tone(severityTone(sev));
  if (!src || src.state === 'loading')
    return (
      <span role="status" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: 12, fontSize: 12.5, color: t.text2 }}>
        <Spinner size={12} />
        Reading the file…
      </span>
    );
  if (src.state === 'error') return <span style={{ display: 'block', padding: 12, fontSize: 12.5, color: t.text2 }}>Couldn’t read the code: {src.error}</span>;
  const { first, lines } = src.data;
  return (
    <div style={{ overflow: 'auto', padding: '6px 0', background: t.codeBg, fontFamily: t.mono, fontSize: 12, lineHeight: '19px', userSelect: 'text', WebkitUserSelect: 'text' }}>
      {lines.map((text, i) => {
        const n = first + i;
        const hit = n >= start && n <= end;
        return (
          <div key={n} style={{ display: 'flex', minWidth: 'max-content', background: hit ? bg : undefined, boxShadow: hit ? `inset 3px 0 0 ${dot}` : undefined }}>
            <span aria-hidden style={{ flex: '0 0 auto', width: 46, paddingRight: 12, textAlign: 'right', color: t.text2, userSelect: 'none', WebkitUserSelect: 'none' }}>
              {n}
            </span>
            <span style={{ whiteSpace: 'pre', paddingRight: 16, color: t.text }}>{text || ' '}</span>
          </div>
        );
      })}
    </div>
  );
}
