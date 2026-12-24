// The Import & Export page. Import loads a CSV file or a sheet of a workbook into an
// object with the Bulk API (insert, update, upsert or delete), after matching its
// columns to fields and checking every row. Export saves an object's records, or
// what a query selects, as CSV, Excel or JSON with the Bulk API. Copy takes records,
// with the ones they belong to, from one org to another of the same family. The core
// reads the files and runs sf (src-tauri/src/dataio.rs and orgcopy.rs).

import { AlertTriangle, ArrowDownUp, Check, CheckCircle2, ChevronsUpDown, Search, XCircle } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { DateOrder, ExportFormat, Operation } from '../lib/dataio';
import { companions, filterObjects, objectKind } from '../lib/schema';
import type { Org } from '../lib/types';
import { useStore } from '../state/store';
import { rgba } from '../theme/tokens';
import { useUi } from '../theme/theme';
import { CopyPanel } from './DataCopy';
import { ExportPanel } from './DataExport';
import { ImportPanel } from './DataImport';
import { NoConnection, PageShell, useRemembered } from './Page';
import { Tabs } from './Panels';
import { srOnly } from './ui';
import { useSchema } from './useSchema';

type Tab = 'import' | 'export' | 'copy';

export interface DataPrefs {
  tab: Tab;
  op: Operation;
  object: string | null;
  clearBlanks: boolean;
  dates: DateOrder;
  exportObject: string | null;
  exportMode: 'fields' | 'query';
  format: ExportFormat;
  allRows: boolean;
  copyObject: string | null;
  copyParents: boolean;
  copyEmailsOff: boolean;
}

const OPS: Operation[] = ['insert', 'update', 'upsert', 'delete'];

function loadPrefs(raw: unknown): DataPrefs {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof DataPrefs, unknown>>;
  const name = (v: unknown) => (typeof v === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(v) ? v : null);
  return {
    tab: r.tab === 'export' || r.tab === 'copy' ? r.tab : 'import',
    op: OPS.includes(r.op as Operation) ? (r.op as Operation) : 'insert',
    object: name(r.object),
    clearBlanks: r.clearBlanks === true,
    dates: r.dates === 'mdy' || r.dates === 'dmy' ? r.dates : 'auto',
    exportObject: name(r.exportObject),
    exportMode: r.exportMode === 'query' ? 'query' : 'fields',
    format: r.format === 'xlsx' || r.format === 'json' ? r.format : 'csv',
    allRows: r.allRows === true,
    copyObject: name(r.copyObject),
    copyParents: r.copyParents !== false,
    copyEmailsOff: r.copyEmailsOff !== false,
  };
}

export function DataIOView({ visible }: { visible: boolean }) {
  const { s } = useStore();
  const { t } = useUi();
  const active = s.orgs.find((o) => o.username === s.settings.activeUsername) ?? null;
  const [prefs, save] = useRemembered('sfdesk.dataio', loadPrefs);
  const tabs = (
    <Tabs
      items={[
        { key: 'import', label: 'Import' },
        { key: 'export', label: 'Export' },
        { key: 'copy', label: 'Copy between orgs' },
      ]}
      value={prefs.tab}
      onChange={(tab) => save({ tab })}
      label="Import, export or copy"
    />
  );
  return (
    <PageShell visible={visible} title="Import & Export" org={active} right={tabs} sub={prefs.tab === 'copy' ? 'From one org to another of the same family' : undefined}>
      {active ? (
        <div style={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', borderTop: `1px solid ${t.divider}` }}>
          <ImportPanel visible={visible && prefs.tab === 'import'} org={active} prefs={prefs} save={save} />
          <ExportPanel visible={visible && prefs.tab === 'export'} org={active} prefs={prefs} save={save} />
          <CopyPanel visible={visible && prefs.tab === 'copy'} org={active} prefs={prefs} save={save} />
        </div>
      ) : (
        <NoConnection Icon={ArrowDownUp} what="import or export records" />
      )}
    </PageShell>
  );
}

// ---------------------------------------------------------------------------
// Shared pieces
// ---------------------------------------------------------------------------

/** The page's column of steps. */
export function Steps({ visible, children }: { visible: boolean; children: ReactNode }) {
  return <div style={{ display: visible ? 'flex' : 'none', flexDirection: 'column', gap: 26, maxWidth: 1040, padding: '20px 18px 48px' }}>{children}</div>;
}

/** One numbered step. A step that can't be used yet is dimmed; `done` puts a check in its number. */
export function Step({ n, title, done, off, aside, children }: { n: number; title: string; done?: boolean; off?: boolean; aside?: ReactNode; children?: ReactNode }) {
  const { t, a, dark } = useUi();
  return (
    <section aria-label={title} style={{ display: 'grid', gridTemplateColumns: '24px minmax(0, 1fr)', columnGap: 12, opacity: off ? 0.5 : 1 }}>
      <span
        aria-hidden
        style={{
          width: 24,
          height: 24,
          borderRadius: '50%',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: done ? t.accent : rgba(a.rgb, dark ? 0.22 : 0.12),
          color: done ? '#fff' : t.accentText,
          fontSize: 12,
          fontWeight: 700,
        }}
      >
        {done ? <Check size={13} strokeWidth={3} /> : n}
      </span>
      <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 10, pointerEvents: off ? 'none' : undefined }} inert={off || undefined}>
        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 10, minHeight: 24 }}>
          <h2 style={{ margin: 0, fontSize: 14, fontWeight: 700 }}>{title}</h2>
          {aside}
        </div>
        {children}
      </div>
    </section>
  );
}

/** A label above a control. */
export function Labeled({ label, children, style }: { label: string; children: ReactNode; style?: CSSProperties }) {
  const { t } = useUi();
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0, ...style }}>
      <span style={{ fontSize: 12, fontWeight: 600, color: t.text2 }}>{label}</span>
      {children}
    </label>
  );
}

/** A short line of help under a control. */
export function Hint({ children, tone }: { children: ReactNode; tone?: 'amber' | 'red' }) {
  const { t, tone: toneOf } = useUi();
  return <span style={{ fontSize: 12, lineHeight: 1.45, color: tone ? toneOf(tone)[1] : t.text2 }}>{children}</span>;
}

/** A colored message: green for done, amber for a warning, red for an error or a risk. */
export function Note({ tone: key, children }: { tone: 'amber' | 'red' | 'green'; children: ReactNode }) {
  const { t, tone } = useUi();
  const [bg, fg] = tone(key);
  const Icon = key === 'green' ? CheckCircle2 : key === 'red' ? XCircle : AlertTriangle;
  return (
    <div role={key === 'green' ? 'status' : 'alert'} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '9px 12px', borderRadius: t.bannerRadius, background: bg, color: fg, fontSize: 13, lineHeight: 1.45 }}>
      <Icon size={15} strokeWidth={2} aria-hidden style={{ flex: '0 0 auto', marginTop: 2 }} />
      <span style={{ minWidth: 0 }}>{children}</span>
    </div>
  );
}

/** Objects that can't be loaded or exported with the Bulk API, from their names. */
const NOT_BULK = new Set(['metadata', 'event', 'external', 'big']);

/**
 * A button with the chosen object that opens a search box over the org's objects.
 * Typing narrows the list; ↑ ↓ move, Return picks and Escape closes. `allow` says
 * which objects to list, when not every one the Bulk API takes.
 */
export function ObjectPicker({ org, value, onPick, label, allow }: { org: Org; value: string | null; onPick: (name: string) => void; label: string; allow?: (name: string) => boolean }) {
  const { t, a, dark, mac } = useUi();
  const [open, setOpen] = useState(false);
  const { names, failed } = useSchema(org, open || !value);
  const usable = useMemo(() => names.filter((n) => (allow ? allow(n) : !NOT_BULK.has(objectKind(n)))), [names, allow]);
  const hidden = useMemo(() => companions(usable), [usable]);
  const [query, setQuery] = useState('');
  const shown = useMemo(() => filterObjects(usable, { search: query, filter: 'all', withCompanions: false, hidden }).slice(0, 400), [usable, query, hidden]);
  const [cursor, setCursor] = useState(0);
  const box = useRef<HTMLDivElement | null>(null);
  const list = useRef<HTMLDivElement | null>(null);
  const button = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open]);
  useLayoutEffect(() => {
    list.current?.querySelector(`[data-i="${cursor}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [cursor, open]);

  const start = (q: string) => {
    const rows = filterObjects(usable, { search: q, filter: 'all', withCompanions: false, hidden });
    const at = q.trim() ? 0 : rows.findIndex((n) => n === value);
    setCursor(Math.max(0, at));
  };
  const show = () => {
    setQuery('');
    start('');
    setOpen(true);
  };
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  const pick = (name: string | undefined) => {
    if (!name) return;
    onPick(name);
    close();
  };

  return (
    <div ref={box} style={{ position: 'relative', display: 'inline-flex', flexDirection: 'column', gap: 5, minWidth: 0 }}>
      <span style={{ fontSize: 12, fontWeight: 600, color: t.text2 }} id={`${label}-label`}>
        {label}
      </span>
      <button
        ref={button}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-labelledby={`${label}-label`}
        onClick={() => (open ? setOpen(false) : show())}
        style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, width: 260, maxWidth: '100%', height: 32, padding: '0 10px', boxSizing: 'border-box', borderRadius: t.fieldRadius, border: t.fieldBorder, boxShadow: t.fieldUnderline, background: t.fieldBg, color: value ? t.text : t.text2, fontSize: 13, fontWeight: value ? 600 : 400, textAlign: 'left' }}
      >
        <span style={{ minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{value ?? 'Choose an object'}</span>
        <ChevronsUpDown size={14} strokeWidth={2} aria-hidden style={{ flex: '0 0 auto', color: t.text2 }} />
      </button>
      {open && (
        <div
          role="dialog"
          aria-label={label}
          style={{ position: 'absolute', zIndex: 8, top: 62, left: 0, width: 320, maxWidth: 'calc(100vw - 32px)', display: 'flex', flexDirection: 'column', gap: 8, padding: 10, boxSizing: 'border-box', borderRadius: t.popRadius, background: t.glassBgStrong, border: t.glassBorder, boxShadow: t.glassShadow, backdropFilter: t.glassBlur, WebkitBackdropFilter: t.glassBlur, animation: 'od-in 0.15s ease-out' }}
        >
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, height: 30, padding: '0 9px', boxSizing: 'border-box', borderRadius: t.searchRadius, background: t.fieldBg, border: t.fieldBorder, color: t.text2 }}>
            <Search size={13} strokeWidth={2} aria-hidden />
            <span style={srOnly}>Search objects</span>
            <input
              autoFocus
              role="combobox"
              aria-expanded
              aria-controls="od-object-list"
              aria-autocomplete="list"
              aria-activedescendant={shown[cursor] ? `od-obj-${cursor}` : undefined}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                start(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown' || (mac && e.ctrlKey && e.key === 'n')) {
                  e.preventDefault();
                  setCursor((c) => Math.min(shown.length - 1, c + 1));
                } else if (e.key === 'ArrowUp' || (mac && e.ctrlKey && e.key === 'p')) {
                  e.preventDefault();
                  setCursor((c) => Math.max(0, c - 1));
                } else if (e.key === 'PageDown' || e.key === 'PageUp') {
                  e.preventDefault();
                  setCursor((c) => Math.max(0, Math.min(shown.length - 1, c + (e.key === 'PageDown' ? 8 : -8))));
                } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  pick(shown[cursor]);
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  if (query) {
                    setQuery('');
                    start('');
                  } else close();
                } else if (e.key === 'Tab') e.preventDefault();
              }}
              placeholder="Search objects"
              spellCheck={false}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              style={{ flex: 1, minWidth: 0, height: 26, padding: 0, border: 0, outline: 'none', background: 'transparent', color: t.text, fontSize: 13 }}
            />
          </label>
          <div ref={list} id="od-object-list" role="listbox" aria-label="Objects" style={{ maxHeight: 280, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 1, margin: '0 -4px' }}>
            {!names.length && <span style={{ padding: '10px 8px', fontSize: 12.5, color: t.text2 }}>{failed ? `Couldn’t read the objects of ${org.name}. Check its connection.` : 'Loading objects…'}</span>}
            {!!names.length && !shown.length && <span style={{ padding: '10px 8px', fontSize: 12.5, color: t.text2 }}>No objects match “{query.trim()}”.</span>}
            {shown.map((n, i) => {
              const on = n === value;
              const here = i === cursor;
              return (
                <div
                  key={n}
                  id={`od-obj-${i}`}
                  data-i={i}
                  role="option"
                  aria-selected={here}
                  onMouseMove={() => !here && setCursor(i)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pick(n)}
                  style={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: '5px 8px', borderRadius: t.fieldRadius, background: here ? (on ? rgba(a.rgb, dark ? 0.3 : 0.16) : 'rgba(127,127,127,0.13)') : on ? rgba(a.rgb, dark ? 0.22 : 0.1) : 'transparent', fontSize: 13, cursor: 'pointer' }}
                >
                  <span style={{ minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', fontWeight: on ? 600 : 400 }}>{n}</span>
                  {objectKind(n) === 'custom' && <span style={{ flex: '0 0 auto', fontSize: 11, color: t.text2 }}>custom</span>}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
