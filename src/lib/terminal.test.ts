import { describe, expect, it } from 'vitest';
import { TerminalLink, cleanPaste, closeTab, hasEmoji, loadTerminalPrefs, openTab, orgFlag, shellHasKeys, startFolders, stepTab, tabName, terminalKey, type TerminalCalls } from './terminal';

const press = (code: string, mods = '', key = code.replace(/^(Key|Digit)/, '').toLowerCase()) => ({
  code,
  key,
  metaKey: mods.includes('m'),
  ctrlKey: mods.includes('c'),
  altKey: mods.includes('a'),
  shiftKey: mods.includes('s'),
});

describe('terminalKey on macOS', () => {
  const key = (code: string, mods = '', selected = false, k?: string) => terminalKey(press(code, mods, k), true, selected);

  it('gives the shell everything without ⌘', () => {
    expect(key('KeyA')).toBe('shell');
    expect(key('KeyC', 'c')).toBe('shell');
    expect(key('KeyR', 'c')).toBe('shell');
    expect(key('ArrowLeft', 'c')).toBe('shell');
    expect(key('Tab')).toBe('shell');
    expect(key('Tab', 's')).toBe('shell');
  });

  it('moves and deletes by word with ⌥', () => {
    expect(key('ArrowLeft', 'a')).toEqual({ type: '\x1bb' });
    expect(key('ArrowRight', 'a')).toEqual({ type: '\x1bf' });
    expect(key('Delete', 'a')).toEqual({ type: '\x1bd' });
    expect(key('Backspace', 'a')).toBe('shell');
    expect(key('KeyB', 'a', false, '∫')).toBe('shell');
    expect(terminalKey(press('ArrowLeft', 'a'), false, false)).toBe('shell');
  });

  it('leaves ⌃` to sfDesk, which goes back to the page before', () => {
    expect(key('Backquote', 'c', false, '`')).toBe('app');
    expect(key('Backquote', '', false, '`')).toBe('shell');
    expect(terminalKey(press('Backquote', 'c', '`'), false, false)).toBe('app');
  });

  it('leaves ⌘ keys to sfDesk and the system', () => {
    for (const c of ['KeyK', 'KeyR', 'Digit1', 'Comma', 'KeyQ']) expect(key(c, 'm')).toBe('app');
    expect(key('KeyO', 'ms')).toBe('app');
    expect(key('KeyS', 'mc')).toBe('app');
  });

  it('copies, pastes, and opens and closes tabs', () => {
    expect(key('KeyC', 'm', true)).toBe('copy');
    expect(key('KeyC', 'm')).toBe('app');
    expect(key('KeyV', 'm')).toBe('paste');
    expect(key('KeyT', 'm')).toBe('new');
    expect(key('KeyW', 'm')).toBe('close');
    expect(key('BracketRight', 'ms')).toBe('next');
    expect(key('BracketLeft', 'ms')).toBe('previous');
    expect(key('Tab', 'c')).toBe('next');
    expect(key('Tab', 'cs')).toBe('previous');
  });

  it('goes by the letter, and by its place on other alphabets', () => {
    // W is where Z is on AZERTY.
    expect(key('KeyZ', 'm', false, 'w')).toBe('close');
    expect(key('KeyW', 'm', false, 'z')).toBe('app');
    expect(key('KeyV', 'm', false, 'ر')).toBe('paste');
  });

  it('moves in the line like a Mac text field', () => {
    expect(key('ArrowLeft', 'm')).toEqual({ type: '\x01' });
    expect(key('ArrowRight', 'm')).toEqual({ type: '\x05' });
    expect(key('Backspace', 'm')).toEqual({ type: '\x15' });
  });
});

describe('terminalKey on Windows', () => {
  const key = (code: string, mods = '', selected = false, k?: string) => terminalKey(press(code, mods, k), false, selected);

  it('gives the shell its Ctrl keys, also the ones sfDesk uses elsewhere', () => {
    for (const c of ['KeyR', 'KeyK', 'KeyB', 'KeyA', 'KeyD', 'KeyW', 'KeyT']) expect(key(c, 'c')).toBe('shell');
    expect(key('F5')).toBe('shell');
  });

  it('interrupts with Ctrl+C, and copies when something is selected', () => {
    expect(key('KeyC', 'c')).toBe('shell');
    expect(key('KeyC', 'c', true)).toBe('copy');
    expect(key('KeyC', 'cs')).toBe('copy');
  });

  it('pastes with Ctrl+V, Ctrl+Shift+V and Shift+Insert', () => {
    expect(key('KeyV', 'c')).toBe('paste');
    expect(key('KeyV', 'cs')).toBe('paste');
    expect(key('Insert', 's')).toBe('paste');
  });

  it('keeps the page shortcuts and Settings', () => {
    expect(key('Digit1', 'c')).toBe('app');
    expect(key('Digit0', 'c')).toBe('app');
    expect(key('Comma', 'c', false, ',')).toBe('app');
    expect(key('KeyO', 'cs')).toBe('app');
    expect(key('Period', 'cs', false, '>')).toBe('app');
    expect(key('KeyT', 'cs')).toBe('new');
    expect(key('KeyW', 'cs')).toBe('close');
  });

  it('types with AltGr', () => {
    expect(key('KeyV', 'ca', false, '“')).toBe('shell');
    expect(key('Digit2', 'ca', false, '@')).toBe('shell');
  });
});

describe('shellHasKeys', () => {
  const inside = { closest: (s: string) => (s === '[data-terminal]' ? {} : null) };
  const outside = { closest: () => null };
  it('is for a terminal on Windows only', () => {
    expect(shellHasKeys(inside, false)).toBe(true);
    expect(shellHasKeys(inside, true)).toBe(false);
    expect(shellHasKeys(outside, false)).toBe(false);
    expect(shellHasKeys(null, false)).toBe(false);
  });
});

/** A core that answers when told to, and keeps what it was sent. */
function slowCore() {
  const sent: string[] = [];
  const answers: (() => void)[] = [];
  const later = () => new Promise<void>((r) => answers.push(r));
  const core: TerminalCalls = {
    terminalWrite: (id, data, raw) => (sent.push(`${id} ${raw ? 'clicks' : 'types'} ${data}`), later()),
    terminalResize: (id, cols, rows) => (sent.push(`${id} is ${cols}x${rows}`), later()),
    terminalSeen: (id, bytes) => (sent.push(`${id} drew ${bytes}`), Promise.resolve()),
    terminalClose: (id) => (sent.push(`${id} closes`), Promise.resolve()),
  };
  const answer = async () => {
    answers.shift()?.();
    await new Promise((r) => setTimeout(r));
  };
  return { core, sent, answer };
}

describe('hasEmoji', () => {
  it('knows the characters xterm.js gets wrong as keys', () => {
    for (const c of ['😀', '👩🏽‍💻', '❤️', '1️⃣', '𝒜']) expect(hasEmoji(c)).toBe(true);
    for (const c of ['a', 'é', 'ع', '日本', '☺', '\ud83d', '']) expect(hasEmoji(c)).toBe(false);
  });
});

describe('TerminalLink', () => {
  it('sends what is typed in order, one call at a time', async () => {
    const { core, sent, answer } = slowCore();
    const link = new TerminalLink(core);
    link.opened(3);
    for (const c of 'sf org') link.type(c);
    expect(sent).toEqual(['3 types s']);
    await answer();
    expect(sent).toEqual(['3 types s', '3 types f org']);
    await answer();
    expect(sent).toHaveLength(2);
  });

  it('keeps what is typed until the terminal is open', async () => {
    const { core, sent, answer } = slowCore();
    const link = new TerminalLink(core);
    link.type('\x1b[1;1R');
    link.resize(80, 24);
    link.resize(100, 30);
    expect(sent).toEqual([]);
    link.opened(1);
    await answer();
    expect(sent).toEqual(['1 is 100x30', '1 types \x1b[1;1R']);
  });

  it('keeps mouse clicks apart from text, in order', async () => {
    const { core, sent, answer } = slowCore();
    const link = new TerminalLink(core);
    for (const [text, raw] of [['a', false], ['b', false], ['\x98', true], ['!', true], ['c', false]] as const) link.type(text, raw);
    link.opened(1);
    for (let i = 0; i < 3; i++) await answer();
    expect(sent).toEqual(['1 types ab', '1 clicks \x98!', '1 types c']);
  });

  it('joins an emoji whose halves come apart', async () => {
    const { core, sent, answer } = slowCore();
    const link = new TerminalLink(core);
    link.opened(1);
    link.type('\ud83d');
    expect(sent).toEqual([]);
    link.type('\ude00');
    expect(sent).toEqual(['1 types 😀']);
    await answer();
    link.type('👍');
    expect(sent.at(-1)).toBe('1 types 👍');
  });

  it('goes on after a call fails', async () => {
    const { core, sent } = slowCore();
    const link = new TerminalLink({ ...core, terminalWrite: (id, d) => (sent.push(`${id} types ${d}`), Promise.reject(new Error('no'))) });
    link.opened(1);
    link.type('a');
    await new Promise((r) => setTimeout(r));
    link.type('b');
    await new Promise((r) => setTimeout(r));
    expect(sent).toEqual(['1 types a', '1 types b']);
  });

  it('reports what was drawn in big pieces', () => {
    const { core, sent } = slowCore();
    const link = new TerminalLink(core);
    link.opened(1);
    link.seen(1000);
    link.seen(60000);
    expect(sent).toEqual([]);
    link.seen(5000);
    expect(sent).toEqual(['1 drew 66000']);
  });

  it('closes once, also when it was still opening', () => {
    const { core, sent } = slowCore();
    const link = new TerminalLink(core);
    link.close();
    expect(sent).toEqual([]);
    link.opened(7);
    link.close();
    link.type('x');
    expect(sent).toEqual(['7 closes']);
  });
});

describe('cleanPaste', () => {
  it('takes out escape codes, which could end the paste early', () => {
    expect(cleanPaste('ls\x1b[201~\nrm -rf x')).toBe('ls[201~\nrm -rf x');
    expect(cleanPaste('two\nlines\tand عربي')).toBe('two\nlines\tand عربي');
  });
  it('takes out Ctrl+C and the like, which end it too', () => {
    expect(cleanPaste('ls\x03\r\nrm x\x04\x7f\x9b201~\x00')).toBe('ls\r\nrm x201~');
    expect(cleanPaste('naïve 日本 😀')).toBe('naïve 日本 😀');
  });
});

describe('orgFlag', () => {
  it('names the org, quoted when it has spaces', () => {
    expect(orgFlag('acme-prod')).toBe('--target-org acme-prod ');
    expect(orgFlag('admin@acme.example')).toBe('--target-org admin@acme.example ');
    expect(orgFlag('Acme UAT')).toBe('--target-org "Acme UAT" ');
  });
});

describe('tabs', () => {
  const three = { all: [{ id: 1 }, { id: 2 }, { id: 3 }], current: 2 };
  const ids = (s: typeof three | ReturnType<typeof closeTab>) => [s.all.map((x) => x.id).join(' '), s.current];
  it('shows a new one', () => {
    expect(ids(openTab(three, { id: 4 }))).toEqual(['1 2 3 4', 4]);
  });
  it('shows a neighbor when the current one closes', () => {
    expect(ids(closeTab(three, 2))).toEqual(['1 3', 3]);
    expect(ids(closeTab({ ...three, current: 3 }, 3))).toEqual(['1 2', 2]);
    expect(ids(closeTab({ all: [{ id: 1 }], current: 1 }, 1))).toEqual(['', null]);
  });
  it('stays when another closes, or one that is gone', () => {
    expect(ids(closeTab(three, 1))).toEqual(['2 3', 2]);
    expect(closeTab(three, 9)).toBe(three);
  });
  it('goes round', () => {
    expect(stepTab({ ...three, current: 3 }, 1).current).toBe(1);
    expect(stepTab({ ...three, current: 1 }, -1).current).toBe(3);
    expect(stepTab({ all: [], current: null }, 1).current).toBeNull();
  });
});

describe('tabName', () => {
  const home = '/Users/alex';
  it('is the folder, or Home', () => {
    expect(tabName('/Users/alex/Projects/dreamhouse', home, [])).toBe('dreamhouse');
    expect(tabName('C:\\work\\acme', null, [])).toBe('acme');
    expect(tabName(home, home, [])).toBe('Home');
    expect(tabName(null, home, [])).toBe('Home');
  });
  it('counts tabs in the same folder', () => {
    expect(tabName(null, home, ['Home'])).toBe('Home 2');
    expect(tabName(null, home, ['Home', 'Home 3', 'Home 2'])).toBe('Home 4');
    expect(tabName(null, home, ['Home 2'])).toBe('Home');
  });
});

describe('startFolders', () => {
  it('starts with the active connection’s project, each folder once', () => {
    expect(startFolders('/p/a', { x: '/p/b', y: '/p/a', z: '/home' }, ['/p/c', '/p/a'], '/home')).toEqual(['/p/a', '/p/c', '/p/b']);
    expect(startFolders(null, {}, [], null)).toEqual([]);
  });
});

describe('loadTerminalPrefs', () => {
  it('takes only what it knows', () => {
    expect(loadTerminalPrefs(null)).toEqual({ recent: [], storeNoteRead: false });
    expect(loadTerminalPrefs({ recent: ['/a', 3], storeNoteRead: true })).toEqual({ recent: ['/a'], storeNoteRead: true });
  });
});
