// The "Saved" menu in the Query, GraphQL and Anonymous Apex editors: save the
// editor's text under a name, then load it again on any org. The star fills
// when the editor holds a saved item as is.

import { Pencil, Search, Star, Trash2 } from 'lucide-react';
import { useEffect, useImperativeHandle, useMemo, useRef, useState, type KeyboardEvent, type Ref } from 'react';
import { findSaved, firstLine, nameProblem, sameName, SNIPPET_KINDS, snippetsOf, suggestName, textProblem, type Snippet, type SnippetKind } from '../lib/snippets';
import { errorText } from '../lib/types';
import { useStore } from '../state/store';
import { useUi } from '../theme/theme';
import { IconButton, PopHeader, Popover, PrimaryButton, SecondaryButton, Spinner, fieldStyle, srOnly } from './ui';

/** What ⌘S in the editor does: update the item the text came from, or ask for a name. */
export interface SavedHandle {
  save(): void;
}

interface Props {
  /** Whether the page is showing. Every editor page stays mounted, and only the one showing opens its menu. */
  visible: boolean;
  kind: SnippetKind;
  /** The editor's text now. */
  text: string;
  /** SOQL: whether the query runs with the Tooling API. */
  tooling?: boolean;
  /** The Apex tab's title, offered as the name. */
  title?: string;
  /** The saved item the editor's text was loaded from or saved as, so Update can offer it after edits. */
  origin: string | null;
  onOrigin: (id: string | null) => void;
  /** Puts a saved item in the editor. */
  onLoad: (s: Snippet) => void;
  handle?: Ref<SavedHandle>;
}

/** The toolbar button and its popover. Only one toolbar's menu shows at a time (s.pop). */
export function SavedButton({ visible, kind, text, tooling = false, title, origin, onOrigin, onLoad, handle }: Props) {
  const { s, act } = useStore();
  const { t, mac } = useUi();
  const open = visible && s.pop === 'saved';
  const all = s.snippets;
  const k = SNIPPET_KINDS[kind];
  const match = findSaved(all, kind, text, tooling);
  const from = origin ? (all.find((x) => x.id === origin && x.kind === kind) ?? null) : null;
  // Edited since it was loaded: Update puts the new text in that item.
  const changed = !match && from ? from : null;
  const [naming, setNaming] = useState<string | null>(null);

  const startNaming = () => setNaming(suggestName(kind, text, all, title));
  const update = async (target: Snippet) => {
    try {
      const saved = await act.saveSnippet({ id: target.id, kind, name: target.name, text, tooling });
      onOrigin(saved.id);
    } catch (e) {
      act.toast(`Couldn’t update “${target.name}”: ${errorText(e)}`, 'error');
    }
  };

  useImperativeHandle(handle, () => ({
    save() {
      if (match) {
        act.toast(`Already saved as “${match.name}”`);
        return;
      }
      const problem = textProblem(text);
      if (problem) {
        act.toast(problem, 'error');
        return;
      }
      if (changed) {
        update(changed);
        return;
      }
      act.set({ pop: 'saved' });
      startNaming();
    },
  }));

  // A closed menu forgets a half-typed name.
  useEffect(() => {
    if (!open) setNaming(null);
  }, [open]);

  const label = match ? `${k.title}. This ${k.one} is saved as “${match.name}”` : k.title;
  return (
    <span style={{ position: 'relative', flex: '0 0 auto' }}>
      <button
        type="button"
        className="od-act"
        onClick={() => act.set({ pop: open ? null : 'saved' })}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={label}
        title={match ? `Saved as “${match.name}” (${mac ? '⌘S' : 'Ctrl+S'} to save)` : `${k.title} (${mac ? '⌘S' : 'Ctrl+S'} to save)`}
        style={{ display: 'inline-flex', alignItems: 'center', gap: 6, height: 28, padding: '0 10px', border: 0, borderRadius: t.btnRadius, background: 'transparent', color: match ? t.accentText : t.text, fontSize: 12.5, fontWeight: match ? 600 : 400 }}
      >
        <Star size={14} strokeWidth={2} fill={match ? 'currentColor' : 'none'} aria-hidden />
        <span className="od-bar-label">Saved</span>
      </button>
      {open && (
        <SavedPopover
          kind={kind}
          text={text}
          tooling={tooling}
          match={match}
          changed={changed}
          naming={naming}
          setNaming={setNaming}
          onStartNaming={startNaming}
          onUpdate={update}
          onSaved={(saved) => onOrigin(saved.id)}
          onLoad={(sn) => {
            act.set({ pop: null });
            onOrigin(sn.id);
            onLoad(sn);
          }}
          onDeleted={(id) => id === origin && onOrigin(null)}
        />
      )}
    </span>
  );
}

function SavedPopover({
  kind,
  text,
  tooling,
  match,
  changed,
  naming,
  setNaming,
  onStartNaming,
  onUpdate,
  onSaved,
  onLoad,
  onDeleted,
}: {
  kind: SnippetKind;
  text: string;
  tooling: boolean;
  match: Snippet | null;
  changed: Snippet | null;
  naming: string | null;
  setNaming: (v: string | null) => void;
  onStartNaming: () => void;
  onUpdate: (s: Snippet) => Promise<void>;
  onSaved: (s: Snippet) => void;
  onLoad: (s: Snippet) => void;
  onDeleted: (id: string) => void;
}) {
  const { s, act } = useStore();
  const { t } = useUi();
  const k = SNIPPET_KINDS[kind];
  const [search, setSearch] = useState('');
  const mine = useMemo(() => snippetsOf(s.snippets, kind), [s.snippets, kind]);
  const shown = useMemo(() => snippetsOf(s.snippets, kind, search), [s.snippets, kind, search]);
  const searchBox = useRef<HTMLInputElement | null>(null);
  const list = useRef<HTMLDivElement | null>(null);
  const empty = textProblem(text);
  const [busy, setBusy] = useState(false);

  // Opening puts the cursor in the search box, or on Save as… when there is nothing to search.
  useEffect(() => {
    if (searchBox.current) searchBox.current.focus();
    else list.current?.closest('[role="dialog"]')?.querySelector<HTMLButtonElement>('button:not([disabled]):not([aria-label="Close"])')?.focus();
  }, []);

  const rows = () => [...(list.current?.querySelectorAll<HTMLButtonElement>('[data-snip-row]') ?? [])];
  const onListKey = (e: KeyboardEvent) => {
    const r = rows();
    const i = r.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      r[Math.min(r.length - 1, i + 1)]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (i === 0) searchBox.current?.focus();
      else r[i - 1]?.focus();
    }
  };

  return (
    <Popover label={k.title} style={{ right: 0, top: 34, width: 440, maxWidth: 'min(440px, 70vw)', maxHeight: 440, gap: 10, padding: 12, overflow: 'hidden' }}>
      <PopHeader title={k.title} onClose={() => act.set({ pop: null })} />

      {naming !== null ? (
        <SaveForm
          kind={kind}
          text={text}
          tooling={tooling}
          name={naming}
          setName={setNaming}
          onDone={(saved) => {
            setNaming(null);
            if (saved) onSaved(saved);
          }}
        />
      ) : (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 30 }}>
          {match ? (
            <span style={{ flex: '1 1 auto', minWidth: 0, display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, color: t.text2 }}>
              <Star size={13} strokeWidth={2} fill="currentColor" aria-hidden style={{ flex: '0 0 auto', color: t.accentText }} />
              <span style={{ minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                This {k.one} is saved as <strong style={{ color: t.text, fontWeight: 600 }}>{match.name}</strong>
              </span>
            </span>
          ) : (
            <span style={{ flex: '1 1 auto', minWidth: 0, fontSize: 12.5, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {changed ? (
                <>
                  Changed since you opened <strong style={{ color: t.text, fontWeight: 600 }}>{changed.name}</strong>
                </>
              ) : empty ? (
                `Type a ${k.one} to save it.`
              ) : (
                `Keep this ${k.one} to use again on any org.`
              )}
            </span>
          )}
          {changed && (
            <SecondaryButton
              disabled={busy || !!empty}
              onClick={async () => {
                setBusy(true);
                await onUpdate(changed);
                setBusy(false);
              }}
              style={{ flex: '0 0 auto', height: 28, fontSize: 12.5, maxWidth: 180 }}
              title={`Replace the saved text of “${changed.name}” with this one`}
            >
              {busy && <Spinner size={11} />}
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>Update “{changed.name}”</span>
            </SecondaryButton>
          )}
          <PrimaryButton disabled={!!empty} onClick={onStartNaming} style={{ flex: '0 0 auto', height: 28, padding: '0 12px', fontSize: 12.5 }}>
            Save as…
          </PrimaryButton>
        </div>
      )}

      {mine.length > 0 && (
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, height: 30, padding: '0 10px', boxSizing: 'border-box', borderRadius: t.searchRadius, background: t.fieldBg, border: t.fieldBorder, boxShadow: t.fieldUnderline, color: t.text2 }}>
          <Search size={13} strokeWidth={2} aria-hidden />
          <span style={srOnly}>Search {k.title.toLowerCase()}</span>
          <input
            ref={searchBox}
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                rows()[0]?.focus();
              } else if (e.key === 'Enter') {
                const first = shown[0];
                if (first) {
                  e.preventDefault();
                  onLoad(first);
                }
              } else if (e.key === 'Escape' && search) {
                e.preventDefault();
                e.stopPropagation();
                setSearch('');
              }
            }}
            placeholder={`Search ${mine.length} saved`}
            spellCheck={false}
            autoComplete="off"
            style={{ flex: 1, minWidth: 0, height: 26, padding: 0, border: 0, background: 'transparent', color: t.text, fontSize: 12.5, outline: 'none' }}
          />
        </label>
      )}

      <div ref={list} onKeyDown={onListKey} style={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 1, margin: '0 -4px' }}>
        {shown.map((sn) => (
          <SnippetRow key={sn.id} sn={sn} current={match?.id === sn.id} onLoad={() => onLoad(sn)} onDeleted={() => onDeleted(sn.id)} />
        ))}
        {!mine.length && <div style={{ padding: '14px 8px 8px', fontSize: 12.5, lineHeight: 1.45, color: t.text2, textAlign: 'center' }}>Nothing saved yet. Saved {k.one === 'script' ? 'scripts' : 'queries'} show here, ready to open on any connection.</div>}
        {mine.length > 0 && !shown.length && <div style={{ padding: '14px 8px 8px', fontSize: 12.5, color: t.text2, textAlign: 'center', overflowWrap: 'anywhere' }}>Nothing saved matches “{search.trim()}”.</div>}
      </div>
    </Popover>
  );
}

/** Name it and save. A name already in use offers to update that item instead. */
function SaveForm({ kind, text, tooling, name, setName, onDone }: { kind: SnippetKind; text: string; tooling: boolean; name: string; setName: (v: string) => void; onDone: (saved: Snippet | null) => void }) {
  const { s, act } = useStore();
  const { t } = useUi();
  const k = SNIPPET_KINDS[kind];
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const existing = name.trim() ? sameName(s.snippets, kind, name) : null;
  const submit = async () => {
    if (busy) return;
    // A name in use updates that item; anything else wrong shows here before saving.
    const problem = existing ? textProblem(text) : nameProblem(name, kind, s.snippets) ?? textProblem(text);
    if (problem) {
      setError(problem);
      input.current?.focus();
      return;
    }
    setBusy(true);
    try {
      const saved = await act.saveSnippet({ id: existing?.id ?? null, kind, name: existing ? existing.name : name.trim(), text, tooling });
      onDone(saved);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      style={{ display: 'flex', flexDirection: 'column', gap: 6 }}
    >
      <label htmlFor="od-snip-name" style={{ fontSize: 12.5, fontWeight: 600 }}>
        Name
      </label>
      <div style={{ display: 'flex', gap: 8 }}>
        <input
          ref={input}
          id="od-snip-name"
          value={name}
          maxLength={120}
          onChange={(e) => {
            setName(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              onDone(null);
            }
          }}
          placeholder={`Name this ${k.one}`}
          spellCheck={false}
          autoComplete="off"
          aria-invalid={!!error}
          aria-describedby="od-snip-hint"
          style={{ ...fieldStyle(t), flex: '1 1 auto', height: 30, fontSize: 13 }}
        />
        <SecondaryButton onClick={() => onDone(null)} style={{ flex: '0 0 auto', height: 30, fontSize: 12.5 }}>
          Cancel
        </SecondaryButton>
        <PrimaryButton type="submit" disabled={busy} style={{ flex: '0 0 auto', height: 30, padding: '0 14px', fontSize: 12.5 }}>
          {busy && <Spinner size={11} />}
          {existing ? 'Update' : 'Save'}
        </PrimaryButton>
      </div>
      <span id="od-snip-hint" role={error ? 'alert' : undefined} style={{ fontSize: 12, lineHeight: 1.4, color: error ? t.danger : t.text2, overflowWrap: 'anywhere' }}>
        {error ?? (existing ? `“${existing.name}” is already saved. Update replaces its text with this one.` : kind === 'soql' ? `Saved with the ${tooling ? 'Tooling API' : 'Data API'} switch as it is now.` : 'Saved items work on any connection.')}
      </span>
    </form>
  );
}

function SnippetRow({ sn, current, onLoad, onDeleted }: { sn: Snippet; current: boolean; onLoad: () => void; onDeleted: () => void }) {
  const { s, act } = useStore();
  const { t, selBg } = useUi();
  const [mode, setMode] = useState<'show' | 'rename' | 'delete'>('show');
  const [draft, setDraft] = useState(sn.name);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const row = useRef<HTMLDivElement | null>(null);
  const back = () => {
    setMode('show');
    setError(null);
    setTimeout(() => row.current?.querySelector<HTMLButtonElement>('[data-snip-row]')?.focus(), 0);
  };
  const rename = async () => {
    const name = draft.trim();
    if (name === sn.name) return back();
    const problem = nameProblem(name, sn.kind, s.snippets, sn.id);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    try {
      await act.renameSnippet(sn.id, name);
      back();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const line = firstLine(sn);

  if (mode === 'rename') {
    return (
      <div ref={row} style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '6px 8px', borderRadius: t.fieldRadius, background: selBg }}>
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            rename();
          }}
          style={{ display: 'flex', gap: 6 }}
        >
          <input
            autoFocus
            aria-label={`New name for ${sn.name}`}
            value={draft}
            maxLength={120}
            onChange={(e) => {
              setDraft(e.target.value);
              setError(null);
            }}
            onFocus={(e) => e.target.select()}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                setDraft(sn.name);
                back();
              }
            }}
            aria-invalid={!!error}
            style={{ ...fieldStyle(t), flex: '1 1 auto', height: 28, fontSize: 13 }}
          />
          <PrimaryButton type="submit" disabled={busy} style={{ flex: '0 0 auto', height: 28, padding: '0 12px', fontSize: 12.5 }}>
            Rename
          </PrimaryButton>
        </form>
        {error && (
          <span role="alert" style={{ fontSize: 12, color: t.danger }}>
            {error}
          </span>
        )}
      </div>
    );
  }

  if (mode === 'delete') {
    return (
      <div ref={row} role="group" aria-label={`Delete ${sn.name}?`} style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 44, padding: '4px 8px', borderRadius: t.fieldRadius, background: selBg }}>
        <span style={{ flex: '1 1 auto', minWidth: 0, fontSize: 12.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          Delete <strong>{sn.name}</strong>?
        </span>
        <SecondaryButton autoFocus onClick={back} style={{ flex: '0 0 auto', height: 28, fontSize: 12.5 }}>
          Cancel
        </SecondaryButton>
        <PrimaryButton
          danger
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            await act.deleteSnippet(sn.id);
            onDeleted();
          }}
          style={{ flex: '0 0 auto', height: 28, padding: '0 12px', fontSize: 12.5 }}
        >
          Delete
        </PrimaryButton>
      </div>
    );
  }

  return (
    <div ref={row} className="od-snip" style={{ position: 'relative', display: 'flex', alignItems: 'center', borderRadius: t.fieldRadius, background: current ? selBg : 'transparent' }}>
      <button
        type="button"
        data-snip-row
        className={current ? undefined : 'od-act'}
        aria-current={current || undefined}
        onClick={onLoad}
        title={sn.text.length > 600 ? `${sn.text.slice(0, 600)}…` : sn.text}
        style={{ flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'stretch', gap: 2, padding: '7px 64px 7px 8px', border: 0, borderRadius: t.fieldRadius, background: 'transparent', color: t.text, textAlign: 'left' }}
      >
        <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          {current && <Star size={12} strokeWidth={2} fill="currentColor" aria-hidden style={{ flex: '0 0 auto', color: t.accentText }} />}
          <span style={{ minWidth: 0, fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{sn.name}</span>
          {sn.kind === 'soql' && sn.tooling && <span style={{ flex: '0 0 auto', padding: '1px 6px', borderRadius: t.pillRadius, background: t.chipBg, color: t.accentText, fontSize: 10.5, fontWeight: 600 }}>Tooling API</span>}
        </span>
        <code style={{ fontFamily: t.mono, fontSize: 11.5, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', userSelect: 'none' }}>{line}</code>
      </button>
      <span className="od-snip-x" style={{ position: 'absolute', right: 4, top: '50%', transform: 'translateY(-50%)', display: 'flex', gap: 2 }}>
        <IconButton
          label={`Rename ${sn.name}`}
          className="od-act"
          onClick={() => {
            setDraft(sn.name);
            setMode('rename');
          }}
          style={{ width: 26, height: 26 }}
        >
          <Pencil size={13} strokeWidth={2} aria-hidden />
        </IconButton>
        <IconButton label={`Delete ${sn.name}`} className="od-act" onClick={() => setMode('delete')} style={{ width: 26, height: 26 }}>
          <Trash2 size={13} strokeWidth={2} aria-hidden />
        </IconButton>
      </span>
    </div>
  );
}
