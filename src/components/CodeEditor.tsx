// A plain-text code editor (a textarea) with optional line numbers, Tab and
// Enter indentation, ⌘↵ to run, an autocomplete list at the caret, and line
// editing as in IntelliJ: ⌘/ comments lines, ⌘D duplicates, ⌥⇧↑/↓ moves lines.

import { Box, Calendar, CircleX, Code, Copy, Fingerprint, Hash, Key, Layers, Link2, List, Package, Quote, Sigma, SquareFunction, ToggleLeft, TriangleAlert, Type, Braces, Variable, WandSparkles, type LucideIcon } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { codePalette, codeVars } from '../lib/code-themes';
import { deleteLines, duplicate, indentLines, lineStart, moveLines, narrow, outdentLines, toggleBlockComment, toggleLineComment, type LineEdit } from '../lib/editing';
import { CantFormat } from '../lib/format';
import { highlightHtml, MAX_HIGHLIGHT, type Lang } from '../lib/highlight';
import type { Completion, Suggestion } from '../lib/soql-complete';
import { useStore } from '../state/store';
import { useUi } from '../theme/theme';
import { Spinner, srOnly } from './ui';

/** A problem in the text: underlined, and listed under the text with its fix. */
export interface EditorProblem {
  from: number;
  to: number;
  severity: 'error' | 'warning';
  message: string;
  fix?: { label: string; edits: { from: number; to: number; text: string }[] };
}

interface Props {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  onRun: () => void;
  placeholder?: string;
  /** Height of the text area. Leave out to fill the space. */
  height?: number;
  /** Spaces that Tab inserts. Leave out to let Tab move the focus. */
  indent?: number;
  lineNumbers?: boolean;
  /** A line to mark, like the line of a compile error. */
  markLine?: number | null;
  /** No wrapping: long lines scroll sideways. */
  noWrap?: boolean;
  complete?: (text: string, caret: number) => Completion | null;
  onNeed?: (names: string[]) => void;
  opensOn?: (typed: string, textBefore: string) => boolean;
  editorRef?: RefObject<HTMLTextAreaElement | null>;
  /** The bar under the text: Run and the page's switches. */
  toolbar: ReactNode;
  /** Lays the text out. Adds a Format button (and ⇧⌥F) at the end of the bar. */
  format?: (text: string) => string;
  /** What Copy copies, for its message: "query", "script". Adds a Copy button at the end of the bar. */
  copyWhat?: string;
  /** Problems to underline and list under the text. */
  problems?: EditorProblem[];
  /** A line over the list of problems, like why Run didn't run. */
  problemsNote?: string;
  /** ⌘S (Ctrl+S): save the text, see SavedButton. */
  onSave?: () => void;
  /** Colors the code (with the theme picked in Settings). */
  lang?: Lang;
  /**
   * Called with the selection whenever it changes, for a page that acts on it
   * (Run selection). The selection then stays marked while the editor doesn't
   * have focus, like after a click on Run.
   */
  onSelection?: (from: number, to: number) => void;
  style?: CSSProperties;
}

/** Problems listed before "Show more". */
const SHOW_PROBLEMS = 3;

const ICONS: Record<string, LucideIcon> = { object: Box, child: Layers, relationship: Link2, keyword: Code, function: Sigma, value: Quote, variable: Variable, class: Package, method: SquareFunction };

function fieldIcon(type: string | undefined): LucideIcon {
  switch (type) {
    case 'id':
      return Fingerprint;
    case 'reference':
      return Key;
    case 'int':
    case 'double':
    case 'currency':
    case 'percent':
    case 'long':
      return Hash;
    case 'date':
    case 'datetime':
    case 'time':
      return Calendar;
    case 'boolean':
      return ToggleLeft;
    case 'picklist':
    case 'multipicklist':
      return List;
    case 'address':
    case 'location':
    case 'complexvalue':
    case 'anyType':
      return Braces;
    default:
      return Type;
  }
}

const COPY = ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing', 'lineHeight', 'tabSize', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'textTransform', 'wordSpacing'] as const;

/** Where a character of the text sits inside the textarea, in pixels, measured with a hidden copy. */
function caretPoint(ta: HTMLTextAreaElement, pos: number): { top: number; left: number; height: number } {
  const cs = getComputedStyle(ta);
  const div = document.createElement('div');
  for (const p of COPY) div.style[p] = cs[p];
  Object.assign(div.style, {
    position: 'absolute',
    visibility: 'hidden',
    top: '0',
    left: '-9999px',
    boxSizing: 'border-box',
    width: `${ta.clientWidth}px`,
    whiteSpace: ta.wrap === 'off' ? 'pre' : 'pre-wrap',
    overflowWrap: ta.wrap === 'off' ? 'normal' : 'break-word',
  });
  div.textContent = ta.value.slice(0, pos);
  const mark = document.createElement('span');
  const next = ta.value[pos];
  mark.textContent = next && next !== '\n' ? next : '.';
  div.appendChild(mark);
  document.body.appendChild(div);
  const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.5;
  const point = { top: mark.offsetTop - ta.scrollTop, left: mark.offsetLeft - ta.scrollLeft, height: lh };
  div.remove();
  return point;
}

/** Inserts text the way typing does, so Undo works. `select` is the selection after it (else the caret goes after the text). */
function insertText(ta: HTMLTextAreaElement, from: number, to: number, text: string, fallback: (v: string) => void, select?: [number, number]) {
  ta.focus();
  ta.setSelectionRange(from, to);
  let ok = false;
  try {
    // An empty insert deletes the selection; WebKit only does that with "delete".
    ok = text || from === to ? document.execCommand('insertText', false, text) : document.execCommand('delete');
  } catch {
    ok = false;
  }
  const [s, e] = select ?? [from + text.length, from + text.length];
  if (ok) {
    if (select) ta.setSelectionRange(s, e);
  } else {
    fallback(ta.value.slice(0, from) + text + ta.value.slice(to));
    requestAnimationFrame(() => ta.setSelectionRange(s, e));
  }
}

/** The comment marks each language has: SOQL has none in Salesforce, so sfDesk takes // lines out before a query runs. */
const COMMENTS: Record<Lang, { line: string; block: boolean }> = {
  apex: { line: '//', block: true },
  soql: { line: '//', block: false },
  graphql: { line: '#', block: false },
};

export function CodeEditor({ id, label, value, onChange, onRun, placeholder, height, indent, lineNumbers, markLine, noWrap, complete, onNeed, opensOn, editorRef, toolbar, format, copyWhat, problems, problemsNote, onSave, lang, onSelection, style }: Props) {
  const { t, a, dark, selBg, mac, tone } = useUi();
  const { s: app, act } = useStore();
  const pal = codePalette(app.settings.codeTheme, dark);
  /** The colored copy of the text, drawn under the text area (whose own letters are clear). */
  const colored = useMemo(() => (lang && value.length <= MAX_HIGHLIGHT ? highlightHtml(value, lang) : null), [lang, value]);
  const paint = useRef<HTMLDivElement | null>(null);
  const ownRef = useRef<HTMLTextAreaElement | null>(null);
  const ta = editorRef ?? ownRef;
  const gutter = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const [at, setAt] = useState<{ top: number; left: number; above: boolean } | null>(null);
  const accepting = useRef(false);
  /** Where the line starts on which a suggestion last added ")" or ";", so typing them steps over. */
  const autoTail = useRef<number | null>(null);
  const [scrolled, setScrolled] = useState(0);
  /** The copy of the text that draws the underlines, kept over the text area. */
  const mirror = useRef<HTMLDivElement | null>(null);
  const [allProblems, setAllProblems] = useState(false);

  const comp = open && complete ? complete(value, caret) : null;
  const items = comp?.items ?? [];
  const showList = !!comp && (items.length > 0 || !!comp.loading || !!comp.hint);

  // Fetch what the list needs, like the fields of a related object.
  const needKey = comp?.need.join('|') ?? '';
  useEffect(() => {
    if (needKey && onNeed) onNeed(needKey.split('|'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needKey]);

  // A new word starts at the top of the list.
  const listKey = `${comp?.from}|${comp?.prefix}`;
  useEffect(() => setActive(0), [listKey]);
  const current = Math.min(active, Math.max(0, items.length - 1));

  // Keep the list under the start of the word, or above it near the bottom of the window.
  useLayoutEffect(() => {
    const el = ta.current;
    if (!showList || !el || !comp) {
      setAt(null);
      return;
    }
    const p = caretPoint(el, comp.from);
    const box = el.parentElement?.getBoundingClientRect();
    const top = el.offsetTop + p.top + p.height + 2;
    const below = box ? window.innerHeight - (box.top + top) : 400;
    const width = Math.min(400, (el.parentElement?.clientWidth ?? 400) - 16);
    const left = Math.max(4, Math.min(el.offsetLeft + p.left - 30, (el.parentElement?.clientWidth ?? 400) - width - 8));
    setAt(below < 250 ? { top: el.offsetTop + p.top - 4, left, above: true } : { top, left, above: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showList, comp?.from, value, scrolled]);

  // Keep the highlighted item in view.
  useEffect(() => {
    const row = listRef.current?.querySelector<HTMLElement>(`[data-i="${current}"]`);
    row?.scrollIntoView({ block: 'nearest' });
  }, [current, showList]);

  /** The selection while the editor doesn't have focus, drawn under the text (with onSelection). */
  const [held, setHeld] = useState<[number, number] | null>(null);
  const heldLayer = useRef<HTMLDivElement | null>(null);
  const selectionCb = useRef(onSelection);
  useLayoutEffect(() => {
    selectionCb.current = onSelection;
  });
  const reportSelection = () => {
    const el = ta.current;
    if (el && selectionCb.current) selectionCb.current(el.selectionStart, el.selectionEnd);
  };
  // React's onSelect misses selections made from code (Go to line, say) now that
  // browsers fire selectionchange at the text area, so listen for it directly.
  // Older engines fire it at the document, for the focused text area.
  const wantsSelection = !!onSelection;
  useEffect(() => {
    if (!wantsSelection) return;
    const onChange = (e: Event) => {
      const el = ta.current;
      if (el && (e.target === el || document.activeElement === el)) reportSelection();
    };
    document.addEventListener('selectionchange', onChange);
    return () => document.removeEventListener('selectionchange', onChange);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantsSelection]);
  // Text set from outside (a saved script, say) can move the selection without a select event.
  useEffect(() => {
    const el = ta.current;
    if (!el || !onSelection) return;
    reportSelection();
    setHeld((h) => (h && document.activeElement !== el && el.selectionStart !== el.selectionEnd ? [el.selectionStart, el.selectionEnd] : null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const syncCaret = () => {
    const el = ta.current;
    if (el) setCaret(el.selectionStart);
    reportSelection();
  };

  const accept = (s: Suggestion) => {
    const el = ta.current;
    if (!el || !comp) return;
    // A choice right after a comma gets a space first: "Id, Name", not "Id,Name".
    const text = comp.from > 0 && el.value[comp.from - 1] === ',' ? ` ${s.insert}` : s.insert;
    accepting.current = true;
    insertText(el, comp.from, comp.to, text, onChange);
    accepting.current = false;
    const pos = comp.from + text.length - (s.back ?? 0);
    autoTail.current = /[);]$/.test(text) && s.back ? el.value.lastIndexOf('\n', pos - 1) + 1 : null;
    el.setSelectionRange(pos, pos);
    setCaret(pos);
    setOpen(!!s.again);
  };

  /** Formats the whole text the way typing would, so Undo brings the old layout back. */
  const runFormat = () => {
    const el = ta.current;
    if (!format || !el || !value.trim()) return;
    let next: string;
    try {
      next = format(value);
    } catch (e) {
      if (e instanceof CantFormat) act.toast(e.message);
      else act.toast("Couldn't format this", 'error');
      return;
    }
    if (next === value) return;
    setOpen(false);
    insertText(el, 0, value.length, next, onChange);
    el.setSelectionRange(0, 0);
    el.scrollTop = 0;
  };
  /** Makes a line edit (comment, duplicate, move…) as one step that Undo takes back. */
  const applyEdit = (el: HTMLTextAreaElement, ed: LineEdit | null) => {
    if (!ed) return;
    setOpen(false);
    autoTail.current = null;
    const { from, to, text } = narrow(el.value, ed);
    insertText(el, from, to, text, onChange, [ed.start, ed.end]);
    setCaret(ed.start);
  };
  const comments = lang ? COMMENTS[lang] : null;

  const copyAll = () => {
    if (!copyWhat) return;
    navigator.clipboard
      .writeText(value)
      .then(() => act.toast(`Copied the ${copyWhat}`))
      .catch(() => act.toast("Couldn't copy to the clipboard", 'error'));
  };

  // Problems. The word being completed isn't marked while its suggestions are open.
  const busy = showList && comp ? comp : null;
  const shown = (problems ?? []).filter((p) => p.to > p.from && !(busy && p.from <= busy.to && p.to >= busy.from)).sort((x, y) => x.from - y.from);
  const colorOf = (p: EditorProblem, text = false) => (p.severity === 'error' ? t.danger : tone('amber')[text ? 1 : 2]);

  // The underlines are drawn by a copy of the text with clear letters, kept over the text area as it scrolls and wraps.
  const syncMirror = () => {
    const el = ta.current;
    if (!el) return;
    for (const m of [mirror.current, paint.current, heldLayer.current]) {
      if (!m) continue;
      m.style.width = `${el.clientWidth}px`;
      m.style.transform = `translate(${-el.scrollLeft}px, ${-el.scrollTop}px)`;
    }
  };
  useLayoutEffect(syncMirror);
  useEffect(() => {
    const el = ta.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => syncMirror());
    ro.observe(el);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const underlined: ReactNode[] = [];
  if (shown.length) {
    let pos = 0;
    shown.forEach((p, i) => {
      const from = Math.max(p.from, pos);
      if (p.to <= from) return;
      underlined.push(value.slice(pos, from));
      underlined.push(
        <span key={i} style={{ textDecorationLine: 'underline', textDecorationStyle: 'wavy', textDecorationColor: colorOf(p), textDecorationSkipInk: 'none', textUnderlineOffset: 3 }}>
          {value.slice(from, p.to)}
        </span>,
      );
      pos = p.to;
    });
    underlined.push(value.slice(pos));
  }

  /** Selects a problem's text. */
  const reveal = (p: EditorProblem) => {
    const el = ta.current;
    if (!el) return;
    setOpen(false);
    el.focus();
    el.setSelectionRange(p.from, p.to);
  };
  /** Makes a problem's fix as one edit, so Undo takes it back. */
  const applyFix = (p: EditorProblem) => {
    const el = ta.current;
    if (!el || !p.fix?.edits.length) return;
    const edits = [...p.fix.edits].sort((x, y) => x.from - y.from);
    const from = edits[0].from;
    const to = Math.max(...edits.map((e) => e.to));
    let out = '';
    let pos = from;
    for (const e of edits) {
      out += value.slice(pos, e.from) + e.text;
      pos = Math.max(pos, e.to);
    }
    setOpen(false);
    insertText(el, from, to, out + value.slice(pos, to), onChange);
  };

  const lines = useMemo(() => (lineNumbers ? value.split('\n').length : 0), [lineNumbers, value]);
  const fontSize = 13;
  const lineHeight = 1.55;
  // Line numbers sit beside the text area, not over its padding, so text
  // scrolled sideways goes under the edge instead of over the numbers.
  const gutterW = lineNumbers ? 18 + String(Math.max(lines, 9)).length * 8 : 0;
  const padLeft = lineNumbers ? 10 : 12;

  return (
    <div className="od-editor" style={{ position: 'relative', display: 'flex', flexDirection: 'column', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, background: t.fieldBg, ...(lang ? (codeVars(pal) as CSSProperties) : null), ...style }}>
      <label htmlFor={id} style={srOnly}>
        {label}
      </label>
      <div style={{ position: 'relative', flex: height ? '0 0 auto' : '1 1 auto', minHeight: 0, display: 'flex', background: (lang && pal.bg) || undefined, borderRadius: `calc(${t.cardRadius} - 1px) calc(${t.cardRadius} - 1px) 0 0` }}>
        {lineNumbers && (
          <div
            ref={gutter}
            aria-hidden
            style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: gutterW, overflow: 'hidden', padding: '10px 0', boxSizing: 'border-box', borderRight: `1px solid ${lang && pal.bg ? `${pal.gutter}40` : t.divider}`, color: lang && pal.bg ? pal.gutter : t.text2, fontFamily: t.mono, fontSize: 12, lineHeight: `${fontSize * lineHeight}px`, textAlign: 'right', userSelect: 'none', pointerEvents: 'none' }}
          >
            {Array.from({ length: lines }, (_, i) => (
              <div key={i} style={{ paddingRight: 8, color: markLine === i + 1 ? t.danger : undefined, fontWeight: markLine === i + 1 ? 700 : undefined, background: markLine === i + 1 ? (dark ? 'rgba(255,69,58,0.14)' : 'rgba(224,68,58,0.1)') : undefined }}>
                {i + 1}
              </div>
            ))}
          </div>
        )}
        {held && held[1] > held[0] && (
          <div aria-hidden style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: gutterW, overflow: 'hidden', pointerEvents: 'none' }}>
            <div
              ref={heldLayer}
              style={{ boxSizing: 'border-box', padding: `10px 12px 10px ${padLeft}px`, fontFamily: t.mono, fontSize, lineHeight, tabSize: 4, whiteSpace: noWrap ? 'pre' : 'pre-wrap', overflowWrap: noWrap ? 'normal' : 'break-word', color: 'transparent' }}
            >
              {value.slice(0, held[0])}
              <span style={{ background: `var(--hl-sel, ${selBg})`, borderRadius: 2 }}>{value.slice(held[0], held[1])}</span>
              {value.slice(held[1])}
            </div>
          </div>
        )}
        {colored !== null && (
          <div aria-hidden className="od-hl" style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: gutterW, overflow: 'hidden', pointerEvents: 'none' }}>
            <div
              ref={paint}
              style={{ boxSizing: 'border-box', padding: `10px 12px 10px ${padLeft}px`, fontFamily: t.mono, fontSize, lineHeight, tabSize: 4, whiteSpace: noWrap ? 'pre' : 'pre-wrap', overflowWrap: noWrap ? 'normal' : 'break-word', color: pal.fg ?? t.text }}
              dangerouslySetInnerHTML={{ __html: colored }}
            />
          </div>
        )}
        {shown.length > 0 && (
          <div aria-hidden style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: gutterW, overflow: 'hidden', pointerEvents: 'none' }}>
            <div
              ref={mirror}
              style={{ boxSizing: 'border-box', padding: `10px 12px 10px ${padLeft}px`, fontFamily: t.mono, fontSize, lineHeight, tabSize: 4, whiteSpace: noWrap ? 'pre' : 'pre-wrap', overflowWrap: noWrap ? 'normal' : 'break-word', color: 'transparent' }}
            >
              {underlined}
            </div>
          </div>
        )}
        <textarea
          id={id}
          ref={ta}
          value={value}
          className={colored !== null ? 'od-code-hl' : undefined}
          wrap={noWrap ? 'off' : 'soft'}
          role={complete ? 'combobox' : undefined}
          aria-autocomplete={complete ? 'list' : undefined}
          aria-expanded={complete ? showList : undefined}
          aria-controls={complete && showList ? `${id}-list` : undefined}
          aria-activedescendant={showList && items.length ? `${id}-opt-${current}` : undefined}
          onChange={(e) => {
            onChange(e.target.value);
            setCaret(e.target.selectionStart);
            if (!complete || accepting.current) return;
            const ev = e.nativeEvent as InputEvent;
            const typed = ev.inputType === 'insertText' || ev.inputType === 'insertLineBreak' ? (ev.data ?? '\n') : null;
            const before = e.target.value.slice(0, e.target.selectionStart);
            if (typed && typed.length === 1 && opensOn?.(typed, before)) setOpen(true);
            else if (typed && /^[A-Za-z0-9_]$/.test(typed)) setOpen((o) => o);
            else if (ev.inputType?.startsWith('delete')) setOpen((o) => o && /[A-Za-z0-9_.']$/.test(before));
            else setOpen(false);
          }}
          onSelect={syncCaret}
          onClick={() => {
            syncCaret();
            setOpen(false);
          }}
          onBlur={(e) => {
            setOpen(false);
            const { selectionStart: from, selectionEnd: to } = e.currentTarget;
            if (onSelection && to > from) setHeld([from, to]);
          }}
          onFocus={() => setHeld(null)}
          onScroll={(e) => {
            if (gutter.current) gutter.current.scrollTop = e.currentTarget.scrollTop;
            syncMirror();
            if (open) setScrolled((n) => n + 1);
          }}
          onKeyDown={(e) => {
            const el = e.currentTarget;
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              setOpen(false);
              onRun();
              return;
            }
            if (onSave && e.code === 'KeyS' && (mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) && !e.altKey && !e.shiftKey) {
              e.preventDefault();
              setOpen(false);
              onSave();
              return;
            }
            if (format && e.code === 'KeyF' && e.shiftKey && e.altKey && !e.metaKey && !e.ctrlKey) {
              e.preventDefault();
              runFormat();
              return;
            }
            // Line editing, as in IntelliJ. ⌘ is Ctrl on Windows.
            const cmd = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
            const { selectionStart: from, selectionEnd: to } = el;
            // ⌘/ comments lines (Ctrl+/; the / key, here or on the keypad, or one that types /, like Shift+7 on a German keyboard).
            const slash = e.code === 'Slash' || e.code === 'NumpadDivide';
            if (comments && cmd && !e.altKey && (slash ? !e.shiftKey : e.key === '/')) {
              e.preventDefault();
              applyEdit(el, toggleLineComment(el.value, from, to, comments.line));
              return;
            }
            // ⌥⌘/ (Ctrl+Shift+/) adds or takes away a block comment, in Apex only.
            if (comments?.block && slash && (mac ? e.metaKey && e.altKey && !e.ctrlKey && !e.shiftKey : e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey)) {
              e.preventDefault();
              applyEdit(el, toggleBlockComment(el.value, from, to));
              return;
            }
            if (cmd && !e.altKey && !e.shiftKey && e.code === 'KeyD') {
              e.preventDefault();
              applyEdit(el, duplicate(el.value, from, to));
              return;
            }
            // ⌘⌫ deletes the line on a Mac. Windows keeps Ctrl+Y for Redo, as in other text boxes.
            if (mac && e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && e.key === 'Backspace') {
              e.preventDefault();
              applyEdit(el, deleteLines(el.value, from, to));
              return;
            }
            if (e.altKey && e.shiftKey && !e.metaKey && !e.ctrlKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
              e.preventDefault();
              applyEdit(el, moveLines(el.value, from, to, e.key === 'ArrowUp' ? -1 : 1));
              return;
            }
            if (complete && e.key === ' ' && e.ctrlKey) {
              e.preventDefault();
              setCaret(el.selectionStart);
              setOpen(true);
              return;
            }
            // After a suggestion added "();", typing ")" or ";" steps over the one it added,
            // and Enter starts the next line after the ";" rather than before it.
            if ((e.key === ')' || e.key === ';' || (e.key === 'Enter' && !showList)) && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && autoTail.current !== null) {
              const at = el.selectionStart;
              const eol = el.value.indexOf('\n', at);
              const end = eol < 0 ? el.value.length : eol;
              const rest = el.value.slice(at, end);
              if (at === el.selectionEnd && el.value.lastIndexOf('\n', at - 1) + 1 === autoTail.current && (rest === ')' || rest === ');' || rest === ';')) {
                if (e.key === 'Enter') {
                  autoTail.current = null;
                  el.setSelectionRange(end, end);
                } else if (rest[0] === e.key) {
                  e.preventDefault();
                  if (rest.length === 1) autoTail.current = null;
                  el.setSelectionRange(at + 1, at + 1);
                  setCaret(at + 1);
                  setOpen(false);
                  return;
                }
              }
            }
            if (showList && items.length) {
              const move = (n: number) => {
                e.preventDefault();
                setActive(Math.max(0, Math.min(items.length - 1, current + n)));
              };
              if (e.key === 'ArrowDown') return move(1);
              if (e.key === 'ArrowUp') return move(-1);
              if (e.key === 'PageDown') return move(8);
              if (e.key === 'PageUp') return move(-8);
              if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey && !e.altKey) {
                e.preventDefault();
                accept(items[current]);
                return;
              }
            }
            if (open && e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              setOpen(false);
              return;
            }
            if (open && ['ArrowLeft', 'ArrowRight', 'Home', 'End', 'ArrowUp', 'ArrowDown'].includes(e.key)) setOpen(false);
            if (!indent) return;
            if (e.key === 'Tab' && !e.metaKey && !e.ctrlKey && !e.altKey) {
              const { selectionStart: s0, selectionEnd: s1 } = el;
              e.preventDefault();
              // Shift+Tab takes one level of indent off the line, or off every selected line.
              if (e.shiftKey) applyEdit(el, outdentLines(el.value, s0, s1, indent));
              // Tab with a selection indents every line it touches.
              else if (s0 !== s1) applyEdit(el, indentLines(el.value, s0, s1, indent));
              else insertText(el, s0, s1, ' '.repeat(indent - ((s0 - lineStart(el.value, s0)) % indent)), onChange);
              return;
            }
            if (e.key === '}' && !e.metaKey && !e.ctrlKey && !e.altKey) {
              // A closing brace on an empty line moves back one level.
              const s0 = el.selectionStart;
              const before = el.value.slice(lineStart(el.value, s0), s0);
              if (s0 === el.selectionEnd && before.length >= indent && /^ +$/.test(before)) {
                e.preventDefault();
                insertText(el, s0 - indent, s0, '}', onChange);
              }
              return;
            }
            if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !showList) {
              // Keep the line's indent, and add a level after an opening brace.
              const s0 = el.selectionStart;
              const line = el.value.slice(lineStart(el.value, s0), s0);
              const lead = /^[ \t]*/.exec(line)?.[0] ?? '';
              const opens = /[{([]\s*$/.test(line);
              e.preventDefault();
              insertText(el, s0, el.selectionEnd, `\n${lead}${opens ? ' '.repeat(indent) : ''}`, onChange);
            }
          }}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          placeholder={placeholder}
          style={{
            display: 'block',
            flex: '1 1 auto',
            width: `calc(100% - ${gutterW}px)`,
            marginLeft: gutterW,
            boxSizing: 'border-box',
            height: height ?? '100%',
            minHeight: 64,
            maxHeight: height ? '45vh' : undefined,
            resize: height ? 'vertical' : 'none',
            padding: `10px 12px 10px ${padLeft}px`,
            border: 0,
            outline: 'none',
            background: 'transparent',
            color: colored !== null ? 'transparent' : t.text,
            caretColor: (lang && pal.fg) || t.text,
            fontFamily: t.mono,
            fontSize,
            lineHeight,
            tabSize: 4,
            whiteSpace: noWrap ? 'pre' : undefined,
            overflow: 'auto',
          }}
        />
      </div>

      {showList && at && comp && (
        <div
          onMouseDown={(e) => e.preventDefault()}
          style={{
            position: 'absolute',
            zIndex: 8,
            left: at.left,
            top: at.above ? undefined : at.top,
            bottom: at.above ? `calc(100% - ${at.top}px)` : undefined,
            width: 400,
            maxWidth: 'calc(100% - 16px)',
            display: 'flex',
            flexDirection: 'column',
            borderRadius: t.fieldRadius,
            background: t.glassBgStrong,
            border: t.glassBorder,
            boxShadow: t.glassShadow,
            backdropFilter: t.glassBlur,
            WebkitBackdropFilter: t.glassBlur,
            color: t.text,
            overflow: 'hidden',
          }}
        >
          {comp.loading && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px', fontSize: 12, color: t.text2 }}>
              <Spinner size={11} />
              Loading fields of {comp.loading}…
            </div>
          )}
          {comp.hint && !comp.loading && <div style={{ padding: '6px 10px', fontSize: 12, color: t.text2, borderBottom: items.length ? `1px solid ${t.divider}` : 0 }}>{comp.hint}</div>}
          {items.length > 0 && (
            <div ref={listRef} id={`${id}-list`} role="listbox" aria-label="Suggestions" style={{ maxHeight: 8.5 * 26, overflowY: 'auto', padding: 3 }}>
              {items.map((s, i) => {
                const Icon = s.kind === 'field' ? fieldIcon(s.type) : ICONS[s.kind];
                const on = i === current;
                const match = comp.prefix && s.label.toLowerCase().startsWith(comp.prefix.toLowerCase()) ? comp.prefix.length : 0;
                return (
                  <div
                    key={`${s.kind}-${s.label}-${i}`}
                    id={`${id}-opt-${i}`}
                    data-i={i}
                    role="option"
                    aria-selected={on}
                    onClick={() => accept(s)}
                    style={{ display: 'flex', alignItems: 'center', gap: 8, height: 26, padding: '0 8px', borderRadius: 6, background: on ? selBg : 'transparent', cursor: 'pointer', fontSize: 12.5 }}
                  >
                    <Icon size={13} strokeWidth={2} aria-hidden style={{ flex: '0 0 auto', color: s.kind === 'keyword' || s.kind === 'value' ? t.text2 : s.kind === 'object' || s.kind === 'child' ? '#d97706' : s.kind === 'function' ? (dark ? '#80e3a2' : '#17663a') : s.kind === 'relationship' ? (dark ? '#c4a7ff' : '#7a3fd6') : `rgb(${a.rgb})` }} />
                    <span style={{ flex: '1 1 auto', minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', fontFamily: t.mono, fontSize: 12.5 }}>
                      {match ? (
                        <>
                          <strong style={{ color: t.accentText }}>{s.label.slice(0, match)}</strong>
                          {s.label.slice(match)}
                        </>
                      ) : (
                        s.label
                      )}
                    </span>
                    {s.detail && <span style={{ flex: '0 1 auto', minWidth: 0, maxWidth: '45%', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', fontSize: 11.5, color: t.text2 }}>{s.detail}</span>}
                  </div>
                );
              })}
            </div>
          )}
          {items[current]?.doc && items[current].doc !== items[current].label && (
            <div style={{ padding: '6px 11px 7px', borderTop: `1px solid ${t.divider}`, fontSize: 12, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{items[current].doc}</div>
          )}
        </div>
      )}

      {shown.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 1, padding: '4px 6px', borderTop: `1px solid ${t.divider}` }}>
          {problemsNote && (
            <div role="alert" style={{ padding: '5px 6px 3px', fontSize: 12.5, fontWeight: 600, color: t.danger }}>
              {problemsNote}
            </div>
          )}
          {(allProblems ? shown : shown.slice(0, SHOW_PROBLEMS)).map((p, i) => {
            const Icon = p.severity === 'error' ? CircleX : TriangleAlert;
            return (
              <div key={`${p.from}-${p.to}-${i}`} style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 28, padding: '0 2px 0 6px' }}>
                <Icon size={14} strokeWidth={2} aria-hidden style={{ flex: '0 0 auto', color: colorOf(p, true) }} />
                <button
                  type="button"
                  onClick={() => reveal(p)}
                  title="Show it in the text"
                  style={{ flex: '1 1 auto', minWidth: 0, padding: '4px 0', border: 0, background: 'transparent', color: t.text, fontFamily: 'inherit', fontSize: 12.5, lineHeight: 1.4, textAlign: 'left', cursor: 'pointer' }}
                >
                  <span style={srOnly}>{p.severity === 'error' ? 'Error: ' : 'Warning: '}</span>
                  {p.message}
                  {value.includes('\n') && <span style={{ marginLeft: 8, color: t.text2, fontSize: 11.5, whiteSpace: 'nowrap' }}>Line {value.slice(0, p.from).split('\n').length}</span>}
                </button>
                {p.fix && (
                  <button
                    type="button"
                    className="od-act"
                    onClick={() => applyFix(p)}
                    style={{ flex: '0 0 auto', height: 24, padding: '0 10px', border: 0, borderRadius: t.btnRadius, background: t.chipBg, color: t.accentText, fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap' }}
                  >
                    {p.fix.label}
                  </button>
                )}
              </div>
            );
          })}
          {shown.length > SHOW_PROBLEMS && (
            <button
              type="button"
              className="od-act"
              aria-expanded={allProblems}
              onClick={() => setAllProblems((v) => !v)}
              style={{ alignSelf: 'flex-start', height: 24, margin: '0 0 2px 22px', padding: '0 8px', border: 0, borderRadius: t.btnRadius, background: 'transparent', color: t.accentText, fontSize: 12 }}
            >
              {allProblems ? 'Show fewer' : `Show ${shown.length - SHOW_PROBLEMS} more`}
            </button>
          )}
        </div>
      )}

      {/* One line: as it narrows, notes shorten and then go, and quiet buttons keep only their icons (styles.css). */}
      <div className="od-codebar" style={{ display: 'flex', flexWrap: 'nowrap', alignItems: 'center', gap: '6px 12px', padding: '8px 10px', borderTop: `1px solid ${t.divider}` }}>
        {toolbar}
        {(format || copyWhat) && (
          <span style={{ display: 'inline-flex', gap: 2 }}>
            {format && (
              <BarButton Icon={WandSparkles} onClick={runFormat} disabled={!value.trim()} title={`Format (${mac ? '⇧⌥F' : 'Shift+Alt+F'})`}>
                Format
              </BarButton>
            )}
            {copyWhat && (
              <BarButton Icon={Copy} onClick={copyAll} disabled={!value} title={`Copy the ${copyWhat}`}>
                Copy
              </BarButton>
            )}
          </span>
        )}
      </div>
    </div>
  );
}

/** A quiet button for the editor's bar, like Pin on the Apex page. Its label goes when the bar is narrow. */
function BarButton({ Icon, children, onClick, disabled, title }: { Icon: LucideIcon; children: string; onClick: () => void; disabled?: boolean; title: string }) {
  const { t } = useUi();
  return (
    <button
      type="button"
      className="od-act"
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={children}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 6, height: 28, padding: '0 10px', border: 0, borderRadius: t.btnRadius, background: 'transparent', color: t.text, fontSize: 12.5, opacity: disabled ? 0.45 : 1 }}
    >
      <Icon size={14} strokeWidth={2} aria-hidden />
      <span className="od-bar-label">{children}</span>
    </button>
  );
}
