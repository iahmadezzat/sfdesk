import { describe, expect, it } from 'vitest';
import { PAGE_DIGITS, isTerminalShortcut, pageDigit, pageKeys, pageShortcut, pickPageKey, savedPageKeys } from './page-keys';

const ALL = ['connections', 'schema', 'query', 'graphql', 'data', 'apex', 'tests', 'logs', 'jobs', 'packages', 'deploy', 'users'] as const;
const SHOWN = ALL.filter((v) => v !== 'packages');
const DEFAULT = pageKeys([], SHOWN, ALL);

const press = (code: string, key: string, on: Partial<KeyboardEvent> = {}) => ({ code, key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...on });

describe('pageKeys', () => {
  it('follows the sidebar until something is picked', () => {
    expect(DEFAULT).toEqual(['connections', 'schema', 'query', 'graphql', 'data', 'apex', 'tests', 'logs', 'jobs', 'deploy']);
    expect(pageKeys([], ALL, ALL)[9]).toBe('packages');
    expect(pageKeys([], ['connections', 'schema'], ALL)).toEqual(['connections', 'schema', '', '', '', '', '', '', '', '']);
  });

  it('keeps the picked pages, hidden ones too, and drops unknown ones', () => {
    expect(pageKeys(['users', '', 'packages', 'gone'], SHOWN, ALL)).toEqual(['users', '', 'packages', '', '', '', '', '', '', '']);
  });
});

describe('pickPageKey', () => {
  it('gives a digit a page that had none', () => {
    const keys = pickPageKey(DEFAULT, 3, 'users');
    expect(keys[3]).toBe('users');
    expect(keys).not.toContain('graphql');
    expect(keys.filter((v, i) => v !== DEFAULT[i])).toEqual(['users']);
  });

  it('swaps with the digit that opened the page', () => {
    const keys = pickPageKey(DEFAULT, 0, 'query');
    expect([keys[0], keys[2]]).toEqual(['query', 'connections']);
    expect(new Set(keys).size).toBe(10);
  });

  it('clears a digit, and only that one', () => {
    const keys = pickPageKey(pickPageKey(DEFAULT, 1, ''), 4, '');
    expect(keys.map((v, i) => (v ? null : i)).filter((i) => i !== null)).toEqual([1, 4]);
    // A page picked again for its own digit stays.
    expect(pickPageKey(DEFAULT, 2, 'query')).toEqual(DEFAULT);
  });
});

describe('going through a list with the arrow keys', () => {
  it('moves one other digit when every step starts from the keys it had', () => {
    const steps = ALL.slice(1, 5).map((page) => pickPageKey(DEFAULT, 0, page));
    const last = steps[steps.length - 1];
    expect(DEFAULT.flatMap((v, i) => (v === last[i] ? [] : [i]))).toEqual([0, 4]);
  });
});

describe('savedPageKeys', () => {
  it('saves nothing for the sidebar order, so it goes on following the sidebar', () => {
    expect(savedPageKeys(DEFAULT, SHOWN)).toEqual([]);
    const picked = pickPageKey(DEFAULT, 0, 'query');
    expect(savedPageKeys(picked, SHOWN)).toEqual(picked);
    expect(savedPageKeys(pickPageKey(picked, 0, 'connections'), SHOWN)).toEqual([]);
  });

  it('keeps every digit cleared apart from the sidebar order', () => {
    const none = PAGE_DIGITS.map(() => '' as const);
    const saved = savedPageKeys(none, SHOWN);
    expect(saved).toHaveLength(10);
    expect(pageKeys(saved, SHOWN, ALL)).toEqual(none);
  });
});

describe('pageShortcut', () => {
  it('is written as the system writes it', () => {
    expect(pageShortcut(true, DEFAULT, 'connections')).toBe('⌘1');
    expect(pageShortcut(true, DEFAULT, 'deploy')).toBe('⌘0');
    expect(pageShortcut(false, DEFAULT, 'deploy')).toBe('Ctrl+0');
    expect(pageShortcut(true, DEFAULT, 'users')).toBeNull();
    expect(pageShortcut(true, pickPageKey(DEFAULT, 5, 'users'), 'users')).toBe('⌘6');
  });

  it('is the terminal’s own one until a digit opens it', () => {
    const none = PAGE_DIGITS.map(() => '' as const);
    expect(pageShortcut<string>(true, none, 'terminal')).toBe('⌃`');
    expect(pageShortcut<string>(false, none, 'terminal')).toBe('Ctrl+`');
    expect(pageShortcut<string>(true, pickPageKey<string>(none, 7, 'terminal'), 'terminal')).toBe('⌘8');
  });
});

describe('isTerminalShortcut', () => {
  const key = (code: string, k: string, mods = '') => ({ code, key: k, metaKey: mods.includes('m'), ctrlKey: mods.includes('c'), altKey: mods.includes('a'), shiftKey: mods.includes('s') });

  it('is Control with the key left of the 1, whatever that types', () => {
    for (const mac of [true, false]) {
      expect(isTerminalShortcut(key('Backquote', '`', 'c'), mac)).toBe(true);
      expect(isTerminalShortcut(key('Backquote', 'ذ', 'c'), mac)).toBe(true);
      expect(isTerminalShortcut(key('IntlBackslash', '`', 'c'), mac)).toBe(true);
    }
  });

  it('finds that key on a European Mac keyboard, where it has another name', () => {
    expect(isTerminalShortcut(key('IntlBackslash', '^', 'c'), true)).toBe(true);
    expect(isTerminalShortcut(key('IntlBackslash', '§', 'c'), true)).toBe(true);
    // On Windows that name is the key next to the left Shift.
    expect(isTerminalShortcut(key('IntlBackslash', '<', 'c'), false)).toBe(false);
  });

  it('leaves the other modifiers alone: ⌘` goes through the windows on a Mac', () => {
    for (const mods of ['', 'm', 'mc', 'ca', 'cs']) expect(isTerminalShortcut(key('Backquote', '`', mods), true)).toBe(false);
    expect(isTerminalShortcut(key('Digit1', '1', 'c'), true)).toBe(false);
  });
});

describe('pageDigit', () => {
  it('reads the number row and the keypad', () => {
    PAGE_DIGITS.forEach((d, i) => {
      for (const code of [`Digit${d}`, `Numpad${d}`]) {
        expect(pageDigit(press(code, d, { metaKey: true }), true)).toBe(i);
        expect(pageDigit(press(code, d, { ctrlKey: true }), false)).toBe(i);
      }
    });
  });

  it('reads the number row by its place, and digits in any alphabet', () => {
    expect(pageDigit(press('Digit1', '&', { metaKey: true }), true)).toBe(0);
    expect(pageDigit(press('Numpad3', '٣', { metaKey: true }), true)).toBe(2);
  });

  it('leaves the keypad alone with Num Lock off', () => {
    expect(pageDigit(press('Numpad1', 'End', { ctrlKey: true }), false)).toBeNull();
    expect(pageDigit(press('Numpad5', 'Clear', { ctrlKey: true }), false)).toBeNull();
  });

  it('wants Command on macOS and Ctrl on Windows, alone', () => {
    expect(pageDigit(press('Digit1', '1'), true)).toBeNull();
    expect(pageDigit(press('Digit1', '1', { ctrlKey: true }), true)).toBeNull();
    expect(pageDigit(press('Digit1', '1', { metaKey: true }), false)).toBeNull();
    expect(pageDigit(press('Numpad1', '1', { metaKey: true, ctrlKey: true }), true)).toBeNull();
    expect(pageDigit(press('Numpad1', '1', { ctrlKey: true, altKey: true }), false)).toBeNull();
    expect(pageDigit(press('Digit1', '!', { metaKey: true, shiftKey: true }), true)).toBeNull();
    expect(pageDigit(press('NumpadAdd', '+', { metaKey: true }), true)).toBeNull();
  });
});
