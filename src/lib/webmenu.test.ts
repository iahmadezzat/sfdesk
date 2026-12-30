import { afterEach, describe, expect, it, vi } from 'vitest';
import { installWebMenu, isTextField, onSelection } from './webmenu';

describe('isTextField', () => {
  it('is any field that takes text', () => {
    expect(isTextField({ tagName: 'TEXTAREA' })).toBe(true);
    for (const type of ['text', 'search', 'password', 'number', 'date']) expect(isTextField({ tagName: 'INPUT', type })).toBe(true);
  });

  it('is not a checkbox, a button or a field that is switched off', () => {
    expect(isTextField({ tagName: 'INPUT', type: 'checkbox' })).toBe(false);
    expect(isTextField({ tagName: 'BUTTON', type: 'button' })).toBe(false);
    expect(isTextField({ tagName: 'INPUT', type: 'text', disabled: true })).toBe(false);
    expect(isTextField({ tagName: 'DIV' })).toBe(false);
  });
});

describe('onSelection', () => {
  const lines = [
    { left: 100, top: 20, right: 300, bottom: 40 },
    { left: 20, top: 40, right: 120, bottom: 60 },
  ];

  it('is on any line of the selected text', () => {
    expect(onSelection(150, 30, lines)).toBe(true);
    expect(onSelection(30, 50, lines)).toBe(true);
  });

  it('is not beside it, or with nothing selected', () => {
    expect(onSelection(30, 30, lines)).toBe(false);
    expect(onSelection(150, 30, [])).toBe(false);
  });
});

describe('installWebMenu', () => {
  class FakeElement {
    constructor(
      readonly tagName: string,
      readonly type?: string,
      readonly inside?: string,
    ) {}
    closest(selector: string) {
      return this.inside === selector ? this : null;
    }
  }
  let listener: ((e: unknown) => void) | null = null;
  const box = { left: 0, top: 0, right: 50, bottom: 20 };
  const install = (selected: boolean) => {
    vi.stubGlobal('Element', FakeElement);
    vi.stubGlobal('window', {
      addEventListener: (_: string, f: (e: unknown) => void) => (listener = f),
      removeEventListener: () => (listener = null),
      getSelection: () => ({ isCollapsed: !selected, rangeCount: 1, getRangeAt: () => ({ getClientRects: () => [box] }) }),
    });
    return installWebMenu();
  };
  /** Whether a right-click there opens the webview's menu. */
  const opens = (el: FakeElement, x = 10, y = 10) => {
    const preventDefault = vi.fn();
    listener?.({ target: el, clientX: x, clientY: y, preventDefault });
    return !preventDefault.mock.calls.length;
  };
  afterEach(() => vi.unstubAllGlobals());

  it('opens in text fields and nowhere else', () => {
    install(false);
    expect(opens(new FakeElement('INPUT', 'search'))).toBe(true);
    expect(opens(new FakeElement('TEXTAREA'))).toBe(true);
    expect(opens(new FakeElement('DIV'))).toBe(false);
    expect(opens(new FakeElement('BUTTON', 'button'))).toBe(false);
  });

  it('opens on selected text, for Copy, but not away from it', () => {
    install(true);
    expect(opens(new FakeElement('CODE'))).toBe(true);
    expect(opens(new FakeElement('CODE'), 200, 10)).toBe(false);
  });

  it('opens in a terminal', () => {
    install(false);
    expect(opens(new FakeElement('DIV', undefined, '[data-terminal]'))).toBe(true);
  });

  it('stops when uninstalled', () => {
    install(false)();
    expect(listener).toBeNull();
  });
});
