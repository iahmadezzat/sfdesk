// The record viewer: every field of one record, in a panel beside the results it
// was opened from. Lookups open their record in the panel too, with a back
// button. Edit saves the changed fields after a review that names the object,
// the record and the org (and, on production, after the production check).
// Open in Salesforce opens the record's page in the browser.

import { ArrowLeft, ArrowRight, Copy, ExternalLink, Pencil, RefreshCw, TriangleAlert } from 'lucide-react';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { changesOf, copyText, draftOf, editKind, fieldMatches, groupFields, isEmpty, keyPrefix, placeErrors, prefixMap, recordTitle, saveOutcome, saveRequest, shownValue, type Change, type Draft } from '../lib/record-view';
import type { FieldInfo, ObjectInfo } from '../lib/soql';
import { errorText, isSfError, type Org, type ProductionOrg, type SfError } from '../lib/types';
import { refreshProps } from '../lib/refresh';
import { cmd, useStore, type Actions } from '../state/store';
import { useUi } from '../theme/theme';
import { Footer, Modal, Note } from './Dialogs';
import { RunError, useCopy, useRemembered } from './Page';
import { SearchField } from './Panels';
import { CloseButton, CmdLine, IconButton, KindAvatar, PrimaryButton, SecondaryButton, Spinner, SwitchTrack, fieldStyle } from './ui';

/** The panel's width. A page leaves this much room on its right when the panel fits beside it. */
export const PANEL_WIDTH = 440;

export interface RecordRef {
  id: string;
  /** The record's object when the results say; otherwise the id's key prefix finds it. */
  object: string | null;
  tooling: boolean;
}

/** What a page asks the viewer to show. `seq` changes with every click, so the same id opens afresh. */
export interface Viewing extends RecordRef {
  /** The connection the results came from. */
  username: string;
  seq: number;
  /** Start editing as soon as the record is in, when it can be edited. */
  edit?: boolean;
}

// Kept for the session, per connection and API: which object each key prefix
// names, and each object's fields.
const prefixCache = new Map<string, Promise<Record<string, string>>>();
const describeCache = new Map<string, Promise<ObjectInfo>>();
/** Production orgs confirmed this session, by username. */
const confirmedOrgs = new Map<string, ProductionOrg>();

function cached<T>(cache: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> {
  let p = cache.get(key);
  if (!p) {
    p = load();
    cache.set(key, p);
    // A failure isn't kept, so the next try asks again.
    p.catch(() => cache.delete(key));
  }
  return p;
}

const api = (tooling: boolean) => (tooling ? 'tooling' : 'data');

function prefixesOf(act: Actions, org: Org, tooling: boolean) {
  return cached(prefixCache, `${org.username}|${api(tooling)}`, () => act.tool(org, cmd.prefixes(org.target, tooling), (b, target) => b.sobjectPrefixes(target, tooling)).then((r) => prefixMap(r.result)));
}

function describeOf(act: Actions, org: Org, object: string, tooling: boolean) {
  return cached(describeCache, `${org.username}|${api(tooling)}|${object.toLowerCase()}`, () => act.describeObject(org, object, tooling));
}

/** The record's object and API: from the results when they say, otherwise from the id's key prefix. */
async function objectOf(act: Actions, org: Org, ref: RecordRef): Promise<{ object: string; tooling: boolean }> {
  if (ref.object) return { object: ref.object, tooling: ref.tooling };
  const prefix = keyPrefix(ref.id);
  const found = (await prefixesOf(act, org, ref.tooling))[prefix];
  if (found) return { object: found, tooling: ref.tooling };
  // A Tooling API record can point at a data record, like the user who changed it.
  if (ref.tooling) {
    const data = (await prefixesOf(act, org, false))[prefix];
    if (data) return { object: data, tooling: false };
  }
  const e: SfError = { kind: 'invalid', message: `sfDesk couldn’t tell which object the id ${ref.id} belongs to.`, name: null };
  throw e;
}

/** Opens a record's page in Salesforce with `sf org open --path /{id}`. */
export async function openInSalesforce(act: Actions, org: Org, id: string, what = 'the record') {
  act.toast(`Opening ${what} in your browser`);
  try {
    await act.tool(org, cmd.openRecord(org.target, id), (b, target) => b.orgOpen(target, 'record', false, id));
  } catch (e) {
    act.toast(`Couldn’t open ${what}: ${errorText(e)}`, 'error');
  }
}

/** Whether the window's main area is at least `min` wide, so the viewer fits beside the page instead of over it. */
export function useRoomFor(ref: RefObject<HTMLElement | null>, min: number, on: boolean): boolean {
  const [room, setRoom] = useState(true);
  useLayoutEffect(() => {
    const el = ref.current?.closest('main');
    if (!on || !el) return;
    const check = () => setRoom(el.clientWidth >= min);
    check();
    const watch = new ResizeObserver(check);
    watch.observe(el);
    return () => watch.disconnect();
  }, [ref, min, on]);
  return room;
}

interface Loaded {
  ref: RecordRef;
  object: ObjectInfo;
  tooling: boolean;
  record: Record<string, unknown>;
}

type ServerErrors = { byField: Record<string, string[]>; general: string[] };

/** Salesforce's "not found" answers, in plain words. */
function loadError(e: unknown, org: Org): unknown {
  const name = isSfError(e) ? (e.name ?? '') : '';
  if (name === 'ENTITY_IS_DELETED') return 'This record was deleted.';
  if (name === 'NOT_FOUND' || /requested resource does not exist/i.test(errorText(e))) return `This record isn’t in ${org.name}, or you can’t see it.`;
  return e;
}

function orgLabel(p: ProductionOrg): string {
  const details = [p.edition, p.orgId && `org ID ${p.orgId}`].filter(Boolean).join(', ');
  return `${p.orgName ?? 'this org'}${details ? ` (${details})` : ''}`;
}

const plural = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

export function RecordViewer({ org, start, overlay, onClose, onSaved }: { org: Org; start: Viewing; overlay: boolean; onClose: () => void; /** After a save, so the page that opened it can read the record again. */ onSaved?: () => void }) {
  const { s, act } = useStore();
  const { t, mac, tone, switchStyle } = useUi();
  const copy = useCopy();
  const showCmds = s.settings.showCommands;
  const [prefs, setPrefs] = useRemembered('sfdesk.record', (raw) => ({ empty: typeof raw === 'object' && raw !== null && (raw as { empty?: unknown }).empty === true }));
  const [stack, setStack] = useState<RecordRef[]>(() => [{ id: start.id, object: start.object, tooling: start.tooling }]);
  /** A record asked for while there are unsaved changes, or 'close'. */
  const [pending, setPending] = useState<Viewing | 'close' | null>(null);
  const [data, setData] = useState<Loaded | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [reloads, setReloads] = useState(0);
  const [filter, setFilter] = useState('');
  const [editing, setEditing] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [touched, setTouched] = useState<ReadonlySet<string>>(() => new Set());
  const [server, setServer] = useState<ServerErrors | null>(null);
  const [review, setReview] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<unknown>(null);
  const [prod, setProd] = useState<ProductionOrg | null>(null);
  const panel = useRef<HTMLElement | null>(null);
  const scroller = useRef<HTMLDivElement | null>(null);
  const cur = stack[stack.length - 1];
  const ready = data && data.ref === cur ? data : null;

  const { changes, problems } = useMemo(() => (ready && editing ? changesOf(ready.object.fields, ready.record, drafts) : { changes: [] as Change[], problems: {} as Record<string, string> }), [ready, editing, drafts]);
  const problemNames = Object.keys(problems);
  const dirty = changes.length > 0 || problemNames.length > 0;
  const toFix = problemNames.filter((n) => touched.has(n)).length;

  const stopEditing = () => {
    setEditing(false);
    setDrafts({});
    setTouched(new Set());
    setServer(null);
    setReview(false);
    setSaveError(null);
  };
  const go = (ref: RecordRef) => {
    stopEditing();
    setPending(null);
    setFilter('');
    setStack([{ id: ref.id, object: ref.object, tooling: ref.tooling }]);
  };

  // A new click in the results shows that record, unless there are changes to keep.
  const lastSeq = useRef(start.seq);
  /** Set while the panel was opened to edit and the record isn't in yet. */
  const editWhenReady = useRef(!!start.edit);
  useEffect(() => {
    if (start.seq === lastSeq.current) return;
    lastSeq.current = start.seq;
    editWhenReady.current = !!start.edit && !dirty;
    if (dirty) setPending(start);
    else go(start);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [start.seq]);

  // Focus moves to the panel, so Escape closes it, and back where it was when it closes.
  useEffect(() => {
    const back = document.activeElement;
    return () => {
      if (back instanceof HTMLElement && back.isConnected) back.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    panel.current?.focus({ preventScroll: true });
  }, [start.seq]);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError(null);
    // A reload keeps the fields on screen until the new ones arrive.
    setData((d) => (d && d.ref === cur ? d : null));
    (async () => {
      try {
        const { object, tooling } = await objectOf(act, org, cur);
        const [info, r] = await Promise.all([
          describeOf(act, org, object, tooling),
          act.tool(org, cmd.recordGet(org.target, object, cur.id, tooling), (b, target) => b.recordGet(target, object, cur.id, tooling)),
        ]);
        const record = r.result && typeof r.result === 'object' && !Array.isArray(r.result) ? (r.result as Record<string, unknown>) : {};
        if (live) setData({ ref: cur, object: info, tooling, record });
      } catch (e) {
        if (live) setError(e);
      } finally {
        if (live) setLoading(false);
      }
    })();
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cur, reloads, org.username]);
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [cur]);

  const info = ready?.object ?? null;
  const record = ready?.record ?? null;
  const id = typeof record?.Id === 'string' ? record.Id : cur.id;
  const title = info && record ? recordTitle(info.fields, record, id) : cur.id;
  const objectName = info?.name ?? cur.object;
  const objectLabel = info?.label && info.label !== info.name ? info.label : null;
  const groups = useMemo(() => (info ? groupFields(info.fields) : []), [info]);
  const editable = !!ready && !ready.tooling && ready.object.updateable !== false && ready.object.fields.some((f) => editKind(f));
  const editHint = !ready ? undefined : ready.tooling ? 'Tooling API records are read-only here' : ready.object.updateable === false ? `You can’t edit ${objectLabel ?? ready.object.name} records` : !editable ? 'None of these fields can be changed' : undefined;
  const changed = useMemo(() => new Set(changes.map((c) => c.field.name)), [changes]);
  useEffect(() => {
    if (!ready || !editWhenReady.current) return;
    editWhenReady.current = false;
    if (editable && stack.length === 1) setEditing(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  const onDraft = useCallback((name: string, value: Draft) => {
    setDrafts((d) => ({ ...d, [name]: value }));
    setServer((sv) => (sv && sv.byField[name] ? { ...sv, byField: { ...sv.byField, [name]: [] } } : sv));
  }, []);
  const onBlur = useCallback((name: string) => setTouched((p) => (p.has(name) ? p : new Set([...p, name]))), []);
  const onOpen = useCallback((ref: RecordRef) => {
    setFilter('');
    setStack((st) => [...st, ref]);
  }, []);
  // The rows are memoized, so their callbacks stay the same from one render to the next.
  const copyRef = useRef(copy);
  copyRef.current = copy;
  const onCopy = useCallback((f: FieldInfo, value: unknown) => copyRef.current(copyText(value), f.label || f.name), []);

  const close = () => {
    if (editing && dirty) setPending('close');
    else onClose();
  };
  const discard = () => {
    const next = pending;
    setPending(null);
    stopEditing();
    if (next === 'close') onClose();
    else if (next) {
      // The record waiting for the discard opens the way it was asked for.
      editWhenReady.current = !!next.edit;
      go(next);
    }
  };
  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key !== 'Escape' || review || e.defaultPrevented) return;
    const el = e.target as HTMLElement;
    if (el.getAttribute('type') === 'search' && filter) {
      setFilter('');
      return;
    }
    if (editing) {
      if (!dirty) stopEditing();
      return;
    }
    e.preventDefault();
    onClose();
  };

  const startReview = () => {
    if (problemNames.length) {
      setTouched((p) => new Set([...p, ...problemNames]));
      panel.current?.querySelector<HTMLElement>(`[data-field="${problemNames[0]}"]`)?.focus();
      return;
    }
    if (!changes.length) return;
    setSaveError(null);
    setProd(confirmedOrgs.get(org.username) ?? null);
    setReview(true);
  };

  const save = async () => {
    if (!ready || !changes.length || saving) return;
    const { values, lookups } = saveRequest(changes);
    const object = ready.object.name;
    const n = changes.length;
    setSaving(true);
    setSaveError(null);
    try {
      // The username, unlike an alias, always means the same org, so the production check can't be pointed elsewhere.
      const r = await act.tool(org, cmd.recordUpdate(org.target, object, id), (b, target) => b.recordUpdate(target, object, id, values, lookups, prod?.confirm ?? null));
      // The production check passed: this org isn't asked about again this session.
      if (prod) confirmedOrgs.set(org.username, prod);
      const out = saveOutcome(r.result);
      if (out.saved) {
        stopEditing();
        act.toast(`Saved ${n === 1 ? 'the change' : `${n} changes`} to ${recordTitle(ready.object.fields, { ...ready.record, ...values }, id)}`);
        setReloads((x) => x + 1);
        onSaved?.();
      } else {
        const placed = placeErrors(out.errors.length ? out.errors : [{ message: 'Salesforce didn’t save the record.', code: null, fields: [] }], ready.object.fields);
        setServer(placed);
        setTouched(new Set());
        setReview(false);
        scroller.current?.scrollTo({ top: 0 });
      }
    } catch (e) {
      if (isSfError(e) && e.kind === 'production' && e.production) setProd(e.production);
      else setSaveError(e);
    } finally {
      setSaving(false);
    }
  };

  // Which fields show: those matching the filter, and empty ones only when asked, or when they can be filled in.
  const q = filter.trim();
  let hiddenEmpty = 0;
  const shownGroups = groups.map((g) => ({
    ...g,
    fields: g.fields.filter((f) => {
      const v = record?.[f.name];
      if (!fieldMatches(f, shownValue(f, v).text, q)) return false;
      if (!prefs.empty && isEmpty(v) && !(editing && (editKind(f) || f.name in drafts))) {
        hiddenEmpty++;
        return false;
      }
      return true;
    }),
  }));
  const anyShown = shownGroups.some((g) => g.fields.length > 0);
  const [warnBg, warnFg] = tone('amber');

  const host = panel.current?.closest('main') ?? null;
  const small: CSSProperties = { height: 28, fontSize: 12.5 };

  return (
    <aside
      ref={panel}
      tabIndex={-1}
      aria-label="Record"
      aria-busy={loading}
      onKeyDown={onKeyDown}
      style={{
        position: 'absolute',
        top: 0,
        right: 0,
        bottom: 0,
        zIndex: 4,
        width: PANEL_WIDTH,
        maxWidth: '100%',
        boxSizing: 'border-box',
        padding: t.insPad,
        display: 'flex',
        outline: 'none',
        background: overlay ? (mac ? 'transparent' : t.dlgBg) : t.insOuterBg,
        borderLeft: t.insOuterBorder,
        boxShadow: overlay && !mac ? '0 0 40px rgba(0,0,0,0.25)' : 'none',
      }}
    >
      <div
        style={{
          flex: 1,
          minWidth: 0,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          borderRadius: t.insRadius,
          background: overlay && mac ? t.dlgBg : t.insBg,
          border: t.insBorder,
          boxShadow: overlay && mac ? t.glassShadow : t.insShadow,
          backdropFilter: t.sideBlur,
          WebkitBackdropFilter: t.sideBlur,
          color: t.text,
          animation: 'od-in 0.18s ease-out',
        }}
      >
        <div style={{ flex: '0 0 auto', display: 'flex', alignItems: 'flex-start', gap: 6, padding: '14px 12px 0 16px' }}>
          {stack.length > 1 && (
            <IconButton label="Back" onClick={() => setStack((st) => st.slice(0, -1))} disabled={editing} style={{ width: 28, height: 28, margin: '-2px 0 0 -8px' }}>
              <ArrowLeft size={16} strokeWidth={2} aria-hidden />
            </IconButton>
          )}
          <div style={{ flex: 1, minWidth: 0 }}>
            <h2 style={{ margin: 0, fontSize: 17, fontWeight: 700, lineHeight: 1.3, overflowWrap: 'anywhere' }}>{title}</h2>
            <p style={{ margin: '3px 0 0', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '2px 6px', fontSize: 12.5, color: t.text2 }}>
              {(objectLabel ?? objectName) && <span>{objectLabel ?? objectName}</span>}
              {objectLabel && objectName && <span style={{ fontFamily: t.mono, fontSize: 11.5 }}>{objectName}</span>}
              {(ready?.tooling ?? cur.tooling) && <span>· Tooling API</span>}
              {loading && ready && <Spinner size={10} />}
            </p>
          </div>
          <CloseButton label="Close record" onClick={close} />
        </div>

        <div ref={scroller} style={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', padding: '10px 16px 16px', display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
            <code style={{ padding: '3px 7px', borderRadius: 6, background: t.codeBg, fontFamily: t.mono, fontSize: 12, userSelect: 'text', overflowWrap: 'anywhere' }}>{id}</code>
            <IconButton label="Copy the record id" onClick={() => copy(id, 'the record id')} style={{ width: 26, height: 26 }}>
              <Copy size={13} strokeWidth={2} aria-hidden />
            </IconButton>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
            <PrimaryButton onClick={() => openInSalesforce(act, org, id, title)} style={{ ...small, padding: '0 12px 0 10px' }}>
              <ExternalLink size={13} strokeWidth={2.2} aria-hidden />
              Open in Salesforce
            </PrimaryButton>
            {!editing && (
              <SecondaryButton onClick={() => setEditing(true)} disabled={!editable || loading} title={editHint} style={{ ...small, padding: '0 12px 0 10px' }}>
                <Pencil size={13} strokeWidth={2} aria-hidden />
                Edit
              </SecondaryButton>
            )}
            <span style={{ flex: 1 }} />
            <IconButton label="Reload the record" {...refreshProps(mac, 'Reload the record')} onClick={() => setReloads((x) => x + 1)} disabled={loading || editing} style={{ width: 28, height: 28 }}>
              <RefreshCw size={14} strokeWidth={2} aria-hidden />
            </IconButton>
          </div>
          {showCmds && (
            <code style={{ marginTop: -4, padding: '5px 8px', borderRadius: 6, background: t.codeBg, fontFamily: t.mono, fontSize: 11.5, color: t.text2, overflowWrap: 'anywhere', userSelect: 'text', display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span>{cmd.openRecord(org.target, id)}</span>
              {objectName && <span>{cmd.recordGet(org.target, objectName, id, ready?.tooling ?? cur.tooling)}</span>}
            </code>
          )}

          {pending && (
            <div role="alert" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px 10px', padding: '9px 12px', borderRadius: t.bannerRadius, background: warnBg, color: warnFg, fontSize: 12.5, lineHeight: 1.45 }}>
              <TriangleAlert size={15} strokeWidth={2} aria-hidden />
              <span style={{ flex: '1 1 200px' }}>Your changes to {title} aren’t saved.</span>
              <span style={{ display: 'flex', gap: 6 }}>
                <SecondaryButton onClick={() => setPending(null)} style={small}>
                  Keep editing
                </SecondaryButton>
                <PrimaryButton danger onClick={discard} style={small}>
                  Discard changes
                </PrimaryButton>
              </span>
            </div>
          )}

          {server && server.general.length > 0 && (
            <div role="alert" style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '9px 12px', borderRadius: t.bannerRadius, background: tone('red')[0], color: tone('red')[1], fontSize: 12.5, lineHeight: 1.45, overflowWrap: 'anywhere' }}>
              <TriangleAlert size={15} strokeWidth={2} aria-hidden style={{ flex: '0 0 auto', marginTop: 1 }} />
              <span style={{ display: 'flex', flexDirection: 'column', gap: 2, userSelect: 'text' }}>
                <strong>Salesforce didn’t save the record.</strong>
                {server.general.map((m, i) => (
                  <span key={i}>{m}</span>
                ))}
              </span>
            </div>
          )}
          {server && !server.general.length && Object.values(server.byField).some((m) => m.length) && (
            <div role="alert" style={{ padding: '9px 12px', borderRadius: t.bannerRadius, background: tone('red')[0], color: tone('red')[1], fontSize: 12.5 }}>
              Salesforce didn’t save the record. The fields below say why.
            </div>
          )}

          {error !== null && !loading ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'flex-start' }}>
              <RunError error={loadError(error, org)} org={org} />
              <SecondaryButton onClick={() => setReloads((x) => x + 1)} style={small}>
                Try again
              </SecondaryButton>
            </div>
          ) : !ready ? (
            <div role="status" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '16px 0', fontSize: 12.5, color: t.text2 }}>
              <Spinner size={12} />
              Loading the record from {org.name}…
            </div>
          ) : (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 2 }}>
                <SearchField value={filter} onChange={setFilter} placeholder="Filter fields" width="100%" />
                <button
                  type="button"
                  role="switch"
                  aria-checked={prefs.empty}
                  onClick={() => setPrefs({ empty: !prefs.empty })}
                  style={{ flex: '0 0 auto', display: 'inline-flex', alignItems: 'center', gap: 7, height: 28, padding: '0 2px', border: 0, background: 'transparent', color: t.text, fontSize: 12.5, whiteSpace: 'nowrap' }}
                >
                  <SwitchTrack on={prefs.empty} sw={switchStyle(prefs.empty)} />
                  Empty fields
                </button>
              </div>

              {shownGroups.map((g) =>
                g.fields.length ? (
                  <section key={g.key} aria-label={g.label}>
                    <h3 style={{ margin: '6px 0 2px', fontSize: 13, fontWeight: 700 }}>{g.label}</h3>
                    {g.fields.map((f) => {
                      const v = ready.record[f.name];
                      const kind = editing ? editKind(f) : null;
                      const errs = [...(kind && touched.has(f.name) && problems[f.name] ? [problems[f.name]] : []), ...(server?.byField[f.name] ?? [])];
                      return (
                        <FieldRow
                          key={f.name}
                          f={f}
                          value={v}
                          kind={kind}
                          draft={kind ? (f.name in drafts ? drafts[f.name] : draftOf(f, v)) : ''}
                          errors={errs.length ? errs.join(' ') : null}
                          changed={changed.has(f.name)}
                          links={!editing}
                          tooling={ready.tooling}
                          onDraft={onDraft}
                          onBlur={onBlur}
                          onOpen={onOpen}
                          onCopy={onCopy}
                        />
                      );
                    })}
                  </section>
                ) : null,
              )}
              {!anyShown && <p style={{ margin: '12px 0', fontSize: 12.5, color: t.text2, textAlign: 'center' }}>{q ? `No fields match “${q}”.` : 'Every field of this record is empty.'}</p>}
              {hiddenEmpty > 0 && (
                <p style={{ margin: '4px 0 0', fontSize: 12.5, color: t.text2 }}>
                  {plural(hiddenEmpty, 'empty field', 'empty fields')} hidden.{' '}
                  <button type="button" onClick={() => setPrefs({ empty: true })} style={{ padding: 0, border: 0, background: 'transparent', color: t.accentText, font: 'inherit', fontWeight: 600, cursor: 'pointer' }}>
                    Show them
                  </button>
                </p>
              )}
            </>
          )}
        </div>

        {editing && (
          <div style={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 8, padding: '10px 12px 10px 16px', borderTop: `1px solid ${t.divider}`, background: t.dlgFootSticky }}>
            <span role="status" style={{ flex: 1, minWidth: 0, fontSize: 12.5, color: toFix ? t.danger : t.text2 }}>
              {toFix ? plural(toFix, 'field to fix', 'fields to fix') : changes.length ? plural(changes.length, 'change', 'changes') : 'No changes yet'}
            </span>
            <SecondaryButton onClick={stopEditing} style={small}>
              Cancel
            </SecondaryButton>
            <PrimaryButton onClick={startReview} disabled={!dirty} style={small}>
              Review changes…
            </PrimaryButton>
          </div>
        )}
      </div>

      {review &&
        ready &&
        host &&
        createPortal(
          <ReviewDialog
            org={org}
            object={ready.object}
            id={id}
            title={title}
            changes={changes}
            prod={prod}
            saving={saving}
            error={saveError}
            showCmds={showCmds}
            onCancel={() => {
              if (!saving) setReview(false);
            }}
            onSave={save}
          />,
          host,
        )}
    </aside>
  );
}

/** One field: its label and API name, and its value or, in Edit, a box to change it. */
const FieldRow = memo(function FieldRow({
  f,
  value,
  kind,
  draft,
  errors,
  changed,
  links,
  tooling,
  onDraft,
  onBlur,
  onOpen,
  onCopy,
}: {
  f: FieldInfo;
  value: unknown;
  kind: ReturnType<typeof editKind>;
  draft: Draft;
  errors: string | null;
  changed: boolean;
  links: boolean;
  tooling: boolean;
  onDraft: (name: string, value: Draft) => void;
  onBlur: (name: string) => void;
  onOpen: (ref: RecordRef) => void;
  onCopy: (f: FieldInfo, value: unknown) => void;
}) {
  const { t } = useUi();
  const inputId = `rv-${f.name}`;
  const errId = `${inputId}-error`;
  const shown = shownValue(f, value);
  const target = f.referenceTo?.length === 1 ? f.referenceTo[0] : null;
  return (
    <div className="od-frow" style={{ display: 'grid', gridTemplateColumns: '132px minmax(0, 1fr)', gap: 12, padding: '7px 0', borderBottom: `1px solid ${t.divider}` }}>
      <div style={{ minWidth: 0 }}>
        <label htmlFor={kind ? inputId : undefined} style={{ display: 'block', fontSize: 12.5, lineHeight: 1.35, color: changed ? t.accentText : t.text2, fontWeight: changed ? 600 : 400, overflowWrap: 'anywhere' }}>
          {f.label || f.name}
          {kind && !f.nillable && kind !== 'checkbox' && <span aria-hidden> *</span>}
        </label>
        <div style={{ marginTop: 1, fontFamily: t.mono, fontSize: 10.5, color: t.text2, opacity: 0.8, overflowWrap: 'anywhere', userSelect: 'text' }}>{f.name}</div>
      </div>
      <div style={{ minWidth: 0 }}>
        {kind ? (
          <>
            <Editor f={f} kind={kind} id={inputId} draft={draft} invalid={!!errors} describedBy={errors ? errId : undefined} onDraft={onDraft} onBlur={onBlur} />
            {errors && (
              <div id={errId} style={{ marginTop: 4, fontSize: 12, lineHeight: 1.4, color: t.danger, overflowWrap: 'anywhere' }}>
                {errors}
              </div>
            )}
          </>
        ) : (
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 4 }}>
            <div style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: 1.4, overflowWrap: 'anywhere', userSelect: 'text' }} title={shown.raw}>
              {isEmpty(value) ? (
                <span style={{ color: t.text2, opacity: 0.6 }}>—</span>
              ) : f.type === 'reference' && typeof value === 'string' ? (
                <>
                  {links ? (
                    <button type="button" className="od-idlink" onClick={() => onOpen({ id: value, object: tooling ? null : target, tooling })} title="Show this record" style={{ padding: 0, border: 0, background: 'transparent', color: t.accentText, fontFamily: t.mono, fontSize: 12, textAlign: 'left' }}>
                      {value}
                    </button>
                  ) : (
                    <span style={{ fontFamily: t.mono, fontSize: 12 }}>{value}</span>
                  )}
                  {target && <span style={{ color: t.text2, fontSize: 12 }}> · {target}</span>}
                </>
              ) : f.type === 'id' ? (
                <span style={{ fontFamily: t.mono, fontSize: 12 }}>{shown.text}</span>
              ) : (
                <span style={{ display: 'block', whiteSpace: 'pre-wrap', maxHeight: 220, overflowY: 'auto' }}>
                  {shown.text}
                  {(f.type === 'picklist' || f.type === 'multipicklist') && shown.raw && <span style={{ display: 'block', fontFamily: t.mono, fontSize: 11, color: t.text2 }}>{shown.raw}</span>}
                </span>
              )}
            </div>
            {!isEmpty(value) && (
              <button
                type="button"
                className="od-act od-frow-copy"
                onClick={() => onCopy(f, value)}
                aria-label={`Copy ${f.label || f.name}`}
                title="Copy"
                style={{ flex: '0 0 auto', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 22, height: 22, margin: '-2px -4px -2px 0', padding: 0, border: 0, borderRadius: 5, background: 'transparent', color: t.text2 }}
              >
                <Copy size={12} strokeWidth={2} aria-hidden />
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
});

/** The box for changing a field, by its type. */
function Editor({ f, kind, id, draft, invalid, describedBy, onDraft, onBlur }: { f: FieldInfo; kind: NonNullable<ReturnType<typeof editKind>>; id: string; draft: Draft; invalid: boolean; describedBy?: string; onDraft: (name: string, value: Draft) => void; onBlur: (name: string) => void }) {
  const { t } = useUi();
  const text = typeof draft === 'string' ? draft : '';
  const base: CSSProperties = { ...fieldStyle(t), display: 'block', width: '100%', height: 28, padding: '0 8px', fontSize: 12.5, ...(invalid ? { border: `1px solid ${t.danger}`, boxShadow: `0 0 0 1px ${t.danger}` } : {}) };
  const common = { id, 'data-field': f.name, 'aria-invalid': invalid || undefined, 'aria-describedby': describedBy, onBlur: () => onBlur(f.name) };
  const set = (v: Draft) => onDraft(f.name, v);
  const label = (v: string) => f.picklistLabels?.[v] ?? v;

  if (kind === 'checkbox') return <input type="checkbox" {...common} checked={draft === true} onChange={(e) => set(e.target.checked)} style={{ display: 'block', width: 15, height: 15, margin: '5px 0', accentColor: t.accent }} />;
  if (kind === 'textarea') return <textarea {...common} rows={3} value={text} onChange={(e) => set(e.target.value)} style={{ ...base, height: 'auto', minHeight: 60, padding: '6px 8px', resize: 'vertical', lineHeight: 1.4, fontFamily: 'inherit' }} />;
  if (kind === 'picklist') {
    const values = [...(f.picklistValues ?? [])];
    if (text && !values.includes(text)) values.unshift(text);
    return (
      <select {...common} value={text} onChange={(e) => set(e.target.value)} style={{ ...base, padding: '0 4px' }}>
        {(f.nillable || !text) && <option value="">{f.nillable ? 'None' : 'Pick a value'}</option>}
        {values.map((v) => (
          <option key={v} value={v}>
            {label(v)}
          </option>
        ))}
      </select>
    );
  }
  if (kind === 'multipicklist') {
    const on = new Set(text ? text.split(';') : []);
    const values = [...(f.picklistValues ?? [])];
    for (const v of on) if (!values.includes(v)) values.push(v);
    const toggle = (v: string) => {
      const next = new Set(on);
      if (next.has(v)) next.delete(v);
      else next.add(v);
      set(values.filter((x) => next.has(x)).join(';'));
    };
    return (
      <div role="group" aria-label={f.label} aria-describedby={describedBy} style={{ ...base, height: 'auto', maxHeight: 132, overflowY: 'auto', padding: '5px 8px', display: 'flex', flexDirection: 'column', gap: 3 }}>
        {values.length ? (
          values.map((v, i) => (
            <label key={v} style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12.5 }}>
              <input type="checkbox" {...(i === 0 ? common : { onBlur: common.onBlur })} checked={on.has(v)} onChange={() => toggle(v)} style={{ width: 14, height: 14, margin: 0, accentColor: t.accent }} />
              {label(v)}
            </label>
          ))
        ) : (
          <span style={{ fontSize: 12.5, color: t.text2 }}>This field has no values to pick.</span>
        )}
      </div>
    );
  }
  const type = kind === 'email' ? 'email' : kind === 'url' ? 'url' : kind === 'phone' ? 'tel' : kind === 'date' ? 'date' : kind === 'datetime' ? 'datetime-local' : kind === 'time' ? 'time' : 'text';
  const placeholder = kind === 'lookup' ? `${f.referenceTo?.length === 1 ? `${f.referenceTo[0]} ` : ''}record id` : kind === 'number' ? (f.scale ? `0.${'0'.repeat(Math.min(f.scale, 8))}` : '0') : undefined;
  return (
    <input
      {...common}
      type={type}
      step={kind === 'datetime' || kind === 'time' ? 1 : undefined}
      inputMode={kind === 'number' ? 'decimal' : undefined}
      value={text}
      placeholder={placeholder}
      spellCheck={kind === 'text' ? undefined : false}
      autoComplete="off"
      onChange={(e) => set(e.target.value)}
      style={{ ...base, fontFamily: kind === 'lookup' ? t.mono : undefined, fontVariantNumeric: kind === 'number' ? 'tabular-nums' : undefined }}
    />
  );
}

/** Lists each change, names the record and the org, and saves. On production it says so first. */
function ReviewDialog({
  org,
  object,
  id,
  title,
  changes,
  prod,
  saving,
  error,
  showCmds,
  onCancel,
  onSave,
}: {
  org: Org;
  object: ObjectInfo;
  id: string;
  title: string;
  changes: Change[];
  prod: ProductionOrg | null;
  saving: boolean;
  error: unknown;
  showCmds: boolean;
  onCancel: () => void;
  onSave: () => void;
}) {
  const { t } = useUi();
  const n = changes.length;
  const label = object.label && object.label !== object.name ? object.label : object.name;
  const valueText = (f: FieldInfo, v: unknown) => (isEmpty(v) ? null : shownValue(f, v).text);
  const empty = <span style={{ fontStyle: 'italic', color: t.text2 }}>empty</span>;
  return (
    <Modal labelledBy="rv-review-title" onClose={onCancel} width={540}>
      <div style={{ padding: '22px 24px 0', display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div>
          <h2 id="rv-review-title" style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>
            {n === 1 ? 'Save this change?' : `Save these ${n} changes?`}
          </h2>
          <p style={{ margin: '6px 0 0', fontSize: 13, lineHeight: 1.6, color: t.text2, overflowWrap: 'anywhere' }}>
            {label} <strong style={{ color: t.text }}>{title}</strong> <span style={{ fontFamily: t.mono, fontSize: 12 }}>{id}</span> in{' '}
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, verticalAlign: 'bottom' }}>
              <KindAvatar kind={org.kind} size={16} letter radius="4px" />
              <strong style={{ color: t.text }}>{org.name}</strong>
            </span>
            {org.name !== org.username && <> ({org.username})</>}
          </p>
        </div>
        <ul aria-label="Changes" style={{ listStyle: 'none', margin: 0, padding: 0, border: `1px solid ${t.divider}`, borderRadius: t.cardRadius }}>
          {changes.map((c, i) => {
            const before = valueText(c.field, c.before);
            const after = valueText(c.field, c.after);
            return (
              <li key={c.field.name} style={{ padding: '8px 12px', borderTop: i ? `1px solid ${t.divider}` : 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
                <span style={{ fontSize: 12.5, fontWeight: 600 }}>
                  {c.field.label || c.field.name} <span style={{ fontFamily: t.mono, fontSize: 11, fontWeight: 400, color: t.text2 }}>{c.field.name}</span>
                </span>
                <span style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: '2px 8px', fontSize: 13, lineHeight: 1.45, overflowWrap: 'anywhere' }}>
                  <span style={{ color: t.text2, whiteSpace: 'pre-wrap', maxHeight: 72, overflowY: 'auto' }}>{before ?? empty}</span>
                  <ArrowRight size={12} strokeWidth={2.2} aria-label="becomes" style={{ flex: '0 0 auto', alignSelf: 'center', color: t.text2 }} />
                  <span style={{ fontWeight: 600, whiteSpace: 'pre-wrap', maxHeight: 72, overflowY: 'auto' }}>{after ?? empty}</span>
                </span>
              </li>
            );
          })}
        </ul>
        {prod && (
          <Note>
            {prod.orgId ? (
              <>
                <strong>{org.name} is a production org.</strong> Salesforce reports it as {orgLabel(prod)}. Saving changes real data that people and automations use.
              </>
            ) : (
              <>
                <strong>sfDesk couldn’t check what kind of org {org.name} is,</strong> so it treats it as production. Saving changes real data there.
              </>
            )}
          </Note>
        )}
        {showCmds && <CmdLine>{cmd.recordUpdate(org.target, object.name, id)}</CmdLine>}
        {error !== null && <RunError error={error} org={org} />}
      </div>
      <Footer>
        <SecondaryButton onClick={onCancel} disabled={saving}>
          Cancel
        </SecondaryButton>
        <PrimaryButton danger={!!prod} onClick={onSave} disabled={saving}>
          {saving && <Spinner size={12} />}
          {saving ? 'Saving…' : prod ? 'Save on production' : 'Save'}
        </PrimaryButton>
      </Footer>
    </Modal>
  );
}
