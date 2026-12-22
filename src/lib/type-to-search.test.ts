import { describe, expect, it } from 'vitest';
import { startsSearch, typesCharacter } from './type-to-search';

const key = (k: string, mods: Partial<Record<'metaKey' | 'ctrlKey' | 'altKey' | 'defaultPrevented', boolean>> = {}) => ({
  key: k,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  defaultPrevented: false,
  ...mods,
});

describe('typesCharacter', () => {
  it('is a letter, digit or symbol in any alphabet', () => {
    for (const k of ['a', 'A', '7', '-', '@', 'é', 'ش', '東', '😀']) expect(typesCharacter(key(k), true)).toBe(true);
  });

  it('is not a key that does something else, Space included', () => {
    for (const k of ['Enter', 'Escape', 'Tab', 'Backspace', 'ArrowDown', 'F5', 'Shift', 'Dead', 'Process', ' ', '\u00a0', '']) {
      expect(typesCharacter(key(k), true)).toBe(false);
    }
  });

  it('is not a shortcut', () => {
    expect(typesCharacter(key('k', { metaKey: true }), true)).toBe(false);
    expect(typesCharacter(key('k', { ctrlKey: true }), false)).toBe(false);
  });

  it('counts Option on macOS, where it types symbols, and not Alt elsewhere', () => {
    expect(typesCharacter(key('@', { altKey: true }), true)).toBe(true);
    expect(typesCharacter(key('f', { altKey: true }), false)).toBe(false);
  });
});

describe('startsSearch', () => {
  const body = { tagName: 'BODY' };
  const page = { querySelector: () => null };
  /** A page with this over it. */
  const under = (role: string) => ({ querySelector: (sel: string) => (sel.includes(role) ? {} : null) });

  it('starts from the page, a button or a checkbox', () => {
    for (const target of [body, { tagName: 'BUTTON', type: 'button' }, { tagName: 'INPUT', type: 'checkbox' }, {}, null]) {
      expect(startsSearch({ ...key('a'), target }, true, null, page)).toBe(true);
    }
  });

  it('leaves text fields their keys', () => {
    for (const target of [{ tagName: 'INPUT', type: 'text' }, { tagName: 'INPUT', type: 'search' }, { tagName: 'TEXTAREA' }]) {
      expect(startsSearch({ ...key('a'), target }, true, null, page)).toBe(false);
    }
  });

  it('starts from a drop-down chosen from with the mouse, not from one reached with Tab', () => {
    const select = { tagName: 'SELECT', type: 'select-one' };
    expect(startsSearch({ ...key('a'), target: select }, true, select, page)).toBe(true);
    expect(startsSearch({ ...key('a'), target: select }, true, null, page)).toBe(false);
    expect(startsSearch({ ...key('a'), target: select }, true, { ...select }, page)).toBe(false);
  });

  it('waits while a dialog or a menu is open', () => {
    expect(startsSearch({ ...key('a'), target: body }, true, null, under('aria-modal'))).toBe(false);
    expect(startsSearch({ ...key('a'), target: body }, true, null, under('role="menu"'))).toBe(false);
  });

  it('is not a shortcut or Space', () => {
    expect(startsSearch({ ...key('k', { metaKey: true }), target: body }, true, null, page)).toBe(false);
    expect(startsSearch({ ...key(' '), target: body }, true, null, page)).toBe(false);
  });

  it('leaves a key something else has used', () => {
    expect(startsSearch({ ...key('a', { defaultPrevented: true }), target: body }, true, null, page)).toBe(false);
  });
});
