// The Terminal page: the person's own shell, in tabs. xterm draws it; the Rust core
// (src-tauri/src/terminal.rs) runs the shell. The page loads on first use, as xterm is
// bigger than any of the others.

import '@xterm/xterm/css/xterm.css';
import { FitAddon } from '@xterm/addon-fit';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal as Xterm } from '@xterm/xterm';
import { AtSign, FolderOpen, Palette, Plus, SquareTerminal, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { rememberProject } from '../lib/analyzer';
import { getBackend } from '../lib/backend';
import { TerminalLink, cleanPaste, closeTab, hasEmoji, loadTerminalPrefs, openTab, orgFlag, startFolders, stepTab, tabName, terminalKey, type Tabs } from '../lib/terminal';
import { terminalColors, terminalFont } from '../lib/terminal-styles';
import { errorText } from '../lib/types';
import { useLinkedProject, useStore } from '../state/store';
import { useUi } from '../theme/theme';
import { tilde } from './Analyzer';
import { Footer, Modal, Note } from './Dialogs';
import { MenuButton, ToolButton, useHeaderPad, useRemembered, type MenuGroup } from './Page';
import { CloseButton, PrimaryButton, SecondaryButton } from './ui';

interface Tab {
  id: number;
  name: string;
  /** Where to start; null is the home folder. */
  folder: string | null;
  /** Set once it has started. */
  shell: string | null;
  at: string | null;
}

/** What the page asks of one terminal. */
interface Pane {
  focus(): void;
  /** Types a word, with a space before it when there is none. */
  insert(text: string): void;
  /** A command is running in it. */
  busy(): Promise<boolean>;
}

let lastTab = 0;

/** A dialog open over this page. One left open on another page is there too, but hidden. */
const dialogShows = () => [...document.querySelectorAll('[aria-modal="true"]')].some((d) => d.getClientRects().length > 0);

export function TerminalView({ visible }: { visible: boolean }) {
  const { s, act } = useStore();
  const { t, mac } = useUi();
  const [prefs, savePrefs] = useRemembered('sfdesk.terminal', loadTerminalPrefs);
  const active = s.orgs.find((o) => o.username === s.settings.activeUsername) ?? null;
  const linked = useLinkedProject();
  const [home, setHome] = useState<string | null>(null);
  useEffect(() => {
    getBackend()
      .then((b) => b.homeDir())
      .then(setHome)
      .catch(() => {});
  }, []);

  // The first terminal opens with the page.
  const [{ all: tabs, current }, setTabs] = useState<Tabs<Tab>>(() => openTab({ all: [], current: null }, { id: ++lastTab, name: tabName(linked, null, []), folder: linked, shell: null, at: null }));
  const [closing, setClosing] = useState<Tab | null>(null);
  const panes = useRef(new Map<number, Pane>());
  const tab = tabs.find((x) => x.id === current) ?? null;

  const add = (folder: string | null) => {
    const id = ++lastTab;
    setTabs((s) => openTab(s, { id, name: tabName(folder, home, s.all.map((x) => x.name)), folder, shell: null, at: null }));
  };
  const choose = async () => {
    const b = await getBackend();
    const p = await b.pickFolder('Choose where the terminal starts', tab?.at ?? home).catch(() => null);
    if (!p) return;
    savePrefs((prev) => ({ recent: rememberProject(prev.recent, p) }));
    add(p);
  };
  const close = (id: number) => {
    setTabs((s) => closeTab(s, id));
    setClosing((c) => (c?.id === id ? null : c));
    // The tab that shows next takes the keys by itself. One that stays has to get them back.
    const stays = latest.current.tab;
    if (stays && stays.id !== id) panes.current.get(stays.id)?.focus();
  };
  const keep = () => {
    setClosing(null);
    if (closing) panes.current.get(closing.id)?.focus();
  };
  /** Closes a tab, after asking when that would stop a command. */
  const askClose = async (x: Tab) => {
    if (await panes.current.get(x.id)?.busy()) setClosing(x);
    else close(x.id);
  };
  const show = (id: number) => setTabs((s) => ({ ...s, current: id }));
  // What runs later uses the newest of these.
  const latest = useRef({ add, askClose, linked, tab });
  latest.current = { add, askClose, linked, tab };
  // The keys for tabs work wherever the focus is on this page. If they only worked in a
  // terminal, ⌘W anywhere else would close the window and stop them all.
  useEffect(() => {
    if (!visible) return;
    const onKey = (e: KeyboardEvent) => {
      const k = terminalKey(e, mac, false);
      if (k !== 'new' && k !== 'close' && k !== 'next' && k !== 'previous') return;
      const now = latest.current;
      // With no terminal left ⌘W closes the window, as on other pages, but not when it
      // is still held down from closing the last one.
      if (k === 'close' && !now.tab && !e.repeat) return;
      e.preventDefault();
      if (dialogShows()) return;
      if (k === 'next' || k === 'previous') setTabs((s) => stepTab(s, k === 'next' ? 1 : -1));
      else if (e.repeat) return;
      else if (k === 'new') now.add(now.linked);
      else if (now.tab) void now.askClose(now.tab);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [visible, mac]);
  const onStart = useCallback((id: number, shell: string, at: string | null) => setTabs((s) => ({ ...s, all: s.all.map((x) => (x.id === id ? { ...x, shell, at } : x)) })), []);
  /** The arrow keys are moving along the tabs, so the terminal that shows leaves the focus there. */
  const browsing = useRef(false);

  const folders = startFolders(linked, s.settings.projects, prefs.recent, home);
  const groups: MenuGroup[] = [
    ...(folders.length ? [{ label: 'New terminal in', items: folders.map((p) => ({ label: tilde(p, home), onPick: () => add(p) })) }] : []),
    { label: folders.length ? '' : 'New terminal in', items: [{ label: 'Home folder', onPick: () => add(null) }, { label: 'Choose a folder…', onPick: choose }] },
  ];

  const pad = useHeaderPad(12);
  const newKeys = mac ? '⌘T' : 'Ctrl+Shift+T';
  const tabStyle = (on: boolean): CSSProperties => ({
    flex: '0 0 auto',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    maxWidth: 200,
    height: 30,
    padding: '0 6px 0 10px',
    borderRadius: t.btnRadius,
    background: on ? t.contentBg : 'transparent',
    boxShadow: on ? `0 0 0 1px ${t.divider}, 0 1px 2px rgba(0,0,0,0.06)` : 'none',
    color: on ? t.text : t.text2,
    fontSize: 12.5,
    fontWeight: on ? 600 : 500,
    cursor: 'default',
  });

  return (
    <div style={{ flex: '1 1 auto', minHeight: 0, display: visible ? 'flex' : 'none', flexDirection: 'column' }}>
      <div data-tauri-drag-region style={{ padding: pad }}>
        <h1 style={{ margin: 0, fontSize: t.h1, lineHeight: 1.2, fontWeight: Number(t.h1w), letterSpacing: '-0.01em' }}>Terminal</h1>
        <p style={{ margin: '3px 0 0', fontSize: 12.5, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {tab?.shell ? `${tab.shell}, started in ${tab.at ? tilde(tab.at, home) : 'your home folder'}` : 'Your own shell'} · sf uses your default org unless you name one
        </p>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '6px 18px 6px 16px', borderTop: `1px solid ${t.divider}` }}>
        <div role="tablist" aria-label="Terminals" style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0, overflowX: 'auto', padding: 2 }}>
          {tabs.map((x) => {
            const on = x.id === current;
            return (
              <div
                key={x.id}
                role="tab"
                aria-selected={on}
                tabIndex={on ? 0 : -1}
                data-tab={x.id}
                className={`od-tab${on ? '' : ' od-act'}`}
                title={x.at ? tilde(x.at, home) : x.name}
                onClick={() => {
                  show(x.id);
                  panes.current.get(x.id)?.focus();
                }}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return;
                  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                    e.preventDefault();
                    const n = tabs[(tabs.indexOf(x) + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
                    browsing.current = n.id !== current;
                    show(n.id);
                    e.currentTarget.parentElement?.querySelector<HTMLElement>(`[data-tab="${n.id}"]`)?.focus();
                  } else if (e.key === 'Enter') panes.current.get(x.id)?.focus();
                  else if (e.key === 'Delete' || e.key === 'Backspace') void askClose(x);
                }}
                style={tabStyle(on)}
              >
                <span style={{ minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{x.name}</span>
                <button
                  type="button"
                  className="od-tab-x od-act"
                  tabIndex={-1}
                  aria-label={`Close ${x.name}`}
                  title={on ? `Close (${mac ? '⌘W' : 'Ctrl+Shift+W'})` : 'Close'}
                  onClick={(e) => {
                    e.stopPropagation();
                    void askClose(x);
                  }}
                  style={{ flex: '0 0 auto', width: 18, height: 18, padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: 0, borderRadius: 4, background: 'transparent', color: t.text2 }}
                >
                  <X size={12} strokeWidth={2.4} aria-hidden />
                </button>
              </div>
            );
          })}
        </div>
        <button type="button" className="od-act" onClick={() => add(linked)} aria-label="New terminal" title={`New terminal (${newKeys})`} style={{ flex: '0 0 auto', width: 30, height: 30, padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: 0, borderRadius: t.btnRadius, background: 'transparent', color: t.text2 }}>
          <Plus size={16} strokeWidth={2} aria-hidden />
        </button>
        <span style={{ flex: 1 }} />
        <button type="button" className="od-act" onClick={() => act.set({ pop: 'settings', settingsTab: 'terminal' })} aria-label="Terminal appearance" title="Style, font and cursor" style={{ flex: '0 0 auto', width: 30, height: 30, padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: 0, borderRadius: t.btnRadius, background: 'transparent', color: t.text2 }}>
          <Palette size={16} strokeWidth={1.9} aria-hidden />
        </button>
        <MenuButton Icon={FolderOpen} label="Open in" groups={groups} />
        <ToolButton
          Icon={AtSign}
          disabled={!active || !tab}
          title={active ? `Types --target-org ${active.name} for you, so the sf command runs on the active connection` : 'Choose an active connection first'}
          onClick={() => {
            const pane = tab && panes.current.get(tab.id);
            if (!pane || !active) return;
            pane.insert(orgFlag(active.target));
            pane.focus();
          }}
        >
          Insert connection
        </ToolButton>
      </div>

      {s.fromStore && !prefs.storeNoteRead && (
        <div style={{ margin: '0 18px 8px', display: 'flex', alignItems: 'center', gap: 6 }}>
          <div style={{ flex: 1 }}>
            <Note>Windows keeps what the Microsoft Store copy of sfDesk installs to itself. To install or update something for the whole computer, like sf update or npm install -g, use Windows Terminal instead.</Note>
          </div>
          <CloseButton label="Got it" onClick={() => savePrefs({ storeNoteRead: true })} />
        </div>
      )}

      <div style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', padding: '0 18px 16px' }}>
        {tabs.map((x) => (
          <TerminalPane key={x.id} tab={x} visible={visible && x.id === current} panes={panes.current} browsing={browsing} onStart={onStart} />
        ))}
        {!tabs.length && (
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, textAlign: 'center' }}>
            <span aria-hidden style={{ width: 56, height: 56, borderRadius: t.avatarRadiusLg, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: t.chipBg, color: t.accentText }}>
              <SquareTerminal size={28} strokeWidth={1.7} />
            </span>
            <strong style={{ fontSize: 16 }}>No terminal is open</strong>
            <PrimaryButton onClick={() => add(linked)}>New terminal</PrimaryButton>
          </div>
        )}
      </div>

      {closing && (
        <Modal onClose={keep} labelledBy="od-term-close" width={420}>
          <div style={{ padding: '22px 24px 4px', display: 'flex', flexDirection: 'column', gap: 10 }}>
            <h2 id="od-term-close" style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
              Close {closing.name}?
            </h2>
            <p style={{ margin: 0, fontSize: 13, lineHeight: 1.45, color: t.text2 }}>A command is still running in it. Closing the terminal stops it.</p>
          </div>
          <Footer>
            <SecondaryButton onClick={keep} style={{ flex: t.dlgBtnFlex }}>
              Cancel
            </SecondaryButton>
            <PrimaryButton danger onClick={() => close(closing.id)} style={{ flex: t.dlgBtnFlex }}>
              Close
            </PrimaryButton>
          </Footer>
        </Modal>
      )}
    </div>
  );
}

/** One shell and its screen. It stays when another tab or page shows. */
function TerminalPane({ tab, visible, panes, browsing, onStart }: { tab: Tab; visible: boolean; panes: Map<number, Pane>; browsing: { current: boolean }; onStart: (id: number, shell: string, at: string | null) => void }) {
  const { s, act } = useStore();
  const { t, mac, dark } = useUi();
  const host = useRef<HTMLDivElement>(null);
  const { codeTheme, terminal: look } = s.settings;
  const { style, shade } = look;
  const colors = useMemo(() => terminalColors({ style, shade }, { codeTheme, dark }), [style, shade, codeTheme, dark]);
  const looks = useMemo(
    () => ({
      theme: colors,
      fontFamily: terminalFont(look.font, mac),
      fontSize: look.size,
      cursorStyle: look.cursor,
      cursorBlink: look.blink && !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    }),
    [colors, look, mac],
  );
  const xterm = useRef<{ term: Xterm; fit: () => void } | null>(null);
  const first = useRef({ looks, folder: tab.folder });

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const term = new Xterm({
      // The unicode addon needs it.
      allowProposedApi: true,
      ...first.current.looks,
      // Programs pick colors for a black screen. This keeps them readable on a white one.
      minimumContrastRatio: 4.5,
      scrollback: 10000,
      linkHandler: { activate: (e, url) => openLink(e, url), hover: (_, url) => linkTip(url), leave: () => linkTip(null) },
    });
    // With the address, as a program can print a link that says another one.
    const linkTip = (url: string | null) => (el.title = url === null ? '' : `${url}\n${mac ? '⌘' : 'Ctrl'}-click to open`);
    const openLink = (e: MouseEvent, url: string) => {
      if (!(mac ? e.metaKey : e.ctrlKey)) return;
      if (/^https:\/\//i.test(url)) getBackend().then((b) => b.openUrl(url)).catch(() => act.toast("Couldn't open the link", 'error'));
      else act.toast('sfDesk only opens https links. Copy it to open it yourself.');
    };
    const fitter = new FitAddon();
    term.loadAddon(fitter);
    term.loadAddon(new Unicode11Addon());
    term.unicode.activeVersion = '11';
    term.loadAddon(new WebLinksAddon(openLink, { hover: (_, url) => linkTip(url), leave: () => linkTip(null) }));
    term.open(el);
    // A hidden terminal has no size, and keeps the one it had.
    const fit = () => {
      if (el.offsetWidth > 0 && el.offsetHeight > 0) fitter.fit();
    };
    fit();
    xterm.current = { term, fit };

    let gone = false;
    let link: TerminalLink | null = null;
    let id: number | null = null;
    /** The shell ended or never started, and Enter starts one. */
    let ended = false;
    let windows = false;
    /** Something was entered since the shell started. */
    let entered = false;

    const start = async () => {
      ended = false;
      entered = false;
      const b = await getBackend();
      if (gone) return;
      const mine = new TerminalLink(b);
      link = mine;
      const over = (text: string) => {
        if (gone || link !== mine) return;
        ended = true;
        id = null;
        mine.close();
        // Turn off what the last program left on: its own screen, the mouse, a hidden cursor.
        // Leaving a screen that isn't on would move the cursor to the top.
        const screen = term.buffer.active.type === 'alternate' ? '\x1b[?1049l' : '';
        term.write(`${screen}\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?2004l\x1b[?25h\x1b[0m`, () => {
          term.write(`${term.buffer.active.cursorX > 0 ? '\r\n' : ''}${text}\r\n`);
        });
      };
      try {
        const at = await b.terminalOpen(
          { cols: term.cols, rows: term.rows, folder: first.current.folder },
          {
            output: (bytes) => !gone && term.write(bytes, () => mine.seen(bytes.length)),
            // After the output before it is drawn.
            exit: () => term.write('', () => over('\x1b[2mThe shell ended. Press Enter to start a new one.\x1b[0m')),
          },
        );
        mine.opened(at.id);
        if (gone) return;
        if (!ended) id = at.id;
        onStart(tab.id, at.shell, at.folder);
        windows = at.windowsBuild !== null;
        // Older Windows wraps lines again itself, and then xterm mustn't.
        if (at.windowsBuild !== null) term.options.windowsPty = { backend: 'conpty', buildNumber: at.windowsBuild };
        if (at.missing) act.toast("That folder isn't there any more, so the terminal started in your home folder");
        // The window may have changed size meanwhile.
        mine.resize(term.cols, term.rows);
      } catch (e) {
        over(`\x1b[31m${errorText(e)}\x1b[0m\r\n\x1b[2mPress Enter to try again.\x1b[0m`);
      }
    };

    term.onData((data) => {
      if (!ended) {
        entered ||= data.includes('\r');
        link?.type(data);
      } else if (data === '\r') void start();
    });
    term.onBinary((data) => !ended && link?.type(data, true));
    term.onResize(({ cols, rows }) => link?.resize(cols, rows));

    // An input method has this key, and xterm.js reads what it typed from its text field.
    let method = false;
    term.attachCustomKeyEventHandler((e) => {
      if (e.type === 'keypress') return !hasEmoji(e.key);
      if (e.type !== 'keydown') return true;
      if (e.keyCode === 229) {
        method = true;
        setTimeout(() => (method = false), 0);
      }
      const k = terminalKey(e, mac, term.hasSelection());
      if (k === 'shell') return true;
      // The app's shortcuts go on to the app and the tabs' to the page, and a paste comes back as one.
      if (typeof k !== 'object' && k !== 'copy') return false;
      e.preventDefault();
      e.stopPropagation();
      if (typeof k === 'object') term.input(k.type);
      else if (term.hasSelection()) {
        navigator.clipboard.writeText(term.getSelection()).catch(() => act.toast("Couldn't copy to the clipboard", 'error'));
        // So the next Ctrl+C stops the command again.
        if (!mac) term.clearSelection();
      }
      return false;
    });
    const onInput = (e: Event) => {
      const { data, inputType, isComposing } = e as InputEvent;
      if (method || isComposing || inputType !== 'insertText' || !data || !hasEmoji(data)) return;
      e.stopPropagation();
      term.input(data);
    };
    el.addEventListener('input', onInput, true);
    const onPaste = (e: ClipboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const text = e.clipboardData?.getData('text/plain');
      if (text) term.paste(cleanPaste(text));
    };
    el.addEventListener('paste', onPaste, true);

    let frame = 0;
    const sizes = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    });
    sizes.observe(el);

    panes.set(tab.id, {
      focus: () => term.focus(),
      insert: (text) => {
        if (ended) return;
        const buf = term.buffer.active;
        const before = buf.getLine(buf.baseY + buf.cursorY)?.translateToString(false, 0, buf.cursorX) ?? '';
        term.input(!before || before.endsWith(' ') ? text : ` ${text}`);
      },
      busy: async () => {
        if (id === null) return false;
        if (await (await getBackend()).terminalBusy(id).catch(() => false)) return true;
        // PowerShell runs its own commands itself, so nothing shows from outside. But a
        // prompt leaves the cursor after it, and a command at the start of a line.
        return windows && entered && term.buffer.active.cursorX === 0;
      },
    });
    void start();

    return () => {
      gone = true;
      panes.delete(tab.id);
      cancelAnimationFrame(frame);
      sizes.disconnect();
      el.removeEventListener('input', onInput, true);
      el.removeEventListener('paste', onPaste, true);
      link?.close();
      xterm.current = null;
      term.dispose();
    };
  }, [tab.id, mac, panes, onStart, act]);

  useEffect(() => {
    if (!xterm.current) return;
    const { fontFamily, fontSize, ...rest } = looks;
    // A hidden tab gets a new font or size once it shows: xterm.js measures the letters
    // when that changes, and on an older macOS it can't while they are hidden.
    Object.assign(xterm.current.term.options, visible ? looks : rest);
    // Another font or size fits other rows and columns.
    xterm.current.fit();
  }, [looks, visible]);

  // Ready to type in as soon as it shows, unless something is open over it.
  useEffect(() => {
    if (!visible || !xterm.current) return;
    xterm.current.fit();
    if (browsing.current) browsing.current = false;
    else if (!dialogShows()) xterm.current.term.focus();
  }, [visible, browsing]);

  return (
    <div
      role="tabpanel"
      aria-label={`Terminal, ${tab.name}`}
      style={{ flex: '1 1 auto', minHeight: 0, display: visible ? 'flex' : 'none', padding: '10px 4px 8px 12px', boxSizing: 'border-box', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, background: colors.background, overflow: 'hidden' }}
    >
      <div ref={host} data-terminal="" style={{ flex: '1 1 auto', minWidth: 0, minHeight: 0, overflow: 'hidden' }} />
    </div>
  );
}
