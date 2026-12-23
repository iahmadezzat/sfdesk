import { describe, expect, it } from 'vitest';
import { PAGE_DIGITS, pageDigit, pageKeys, pageShortcut, pickPageKey, savedPageKeys } from './page-keys';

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
