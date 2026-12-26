import { describe, expect, it } from 'vitest';
import { isRefreshShortcut, onWindowReturn, refreshButton, refreshProps, refreshShortcut, refreshWhat } from './refresh';

const key = (code: string, mods: Partial<Record<'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey', boolean>> = {}) => ({ code, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods });

describe('isRefreshShortcut', () => {
  it('is ⌘R on macOS, with or without Shift', () => {
    expect(isRefreshShortcut(key('KeyR', { metaKey: true }), true)).toBe(true);
    expect(isRefreshShortcut(key('KeyR', { metaKey: true, shiftKey: true }), true)).toBe(true);
    expect(isRefreshShortcut(key('KeyR', { ctrlKey: true }), true)).toBe(false);
    expect(isRefreshShortcut(key('KeyR', { metaKey: true, ctrlKey: true }), true)).toBe(false);
    expect(isRefreshShortcut(key('KeyR', { metaKey: true, altKey: true }), true)).toBe(false);
    expect(isRefreshShortcut(key('KeyR'), true)).toBe(false);
    expect(isRefreshShortcut(key('F5'), true)).toBe(false);
    expect(isRefreshShortcut(key('KeyT', { metaKey: true }), true)).toBe(false);
  });

  it('is Ctrl+R or F5 on Windows and Linux, as in a browser', () => {
    expect(isRefreshShortcut(key('KeyR', { ctrlKey: true }), false)).toBe(true);
    expect(isRefreshShortcut(key('KeyR', { ctrlKey: true, shiftKey: true }), false)).toBe(true);
    expect(isRefreshShortcut(key('F5'), false)).toBe(true);
    expect(isRefreshShortcut(key('F5', { shiftKey: true }), false)).toBe(true);
    expect(isRefreshShortcut(key('F5', { ctrlKey: true }), false)).toBe(true);
    expect(isRefreshShortcut(key('KeyR', { metaKey: true }), false)).toBe(false);
    expect(isRefreshShortcut(key('KeyR', { ctrlKey: true, altKey: true }), false)).toBe(false);
    expect(isRefreshShortcut(key('F5', { altKey: true }), false)).toBe(false);
    expect(isRefreshShortcut(key('KeyR'), false)).toBe(false);
  });

  it('is shown as each system writes it', () => {
    expect(refreshShortcut(true)).toBe('⌘R');
    expect(refreshShortcut(false)).toBe('Ctrl+R');
  });
});

describe('refreshProps', () => {
  it('names the keys in the tooltip and marks the button for ⌘R and ⌘K', () => {
    expect(refreshProps(true, 'Refresh', { what: 'Refresh the jobs' })).toEqual({ 'data-refresh': 'Refresh the jobs', title: 'Refresh (⌘R)', 'aria-keyshortcuts': 'Meta+R' });
    expect(refreshProps(false, 'Reload the record')).toEqual({ 'data-refresh': 'Reload the record', title: 'Reload the record (Ctrl+R)', 'aria-keyshortcuts': 'Control+R' });
  });

  it('puts a note after the keys', () => {
    expect(refreshProps(true, 'Refresh', { note: 'Updating every 5 seconds' }).title).toBe('Refresh (⌘R). Updating every 5 seconds.');
  });
});

interface Fake {
  disabled: boolean;
  shown: boolean;
  attrs: Record<string, string>;
  clicks: number;
  getAttribute(name: string): string | null;
  getClientRects(): { length: number };
  click(): void;
}

const button = (what: string, more: Partial<Pick<Fake, 'disabled' | 'shown'>> = {}): Fake => ({
  disabled: false,
  shown: true,
  attrs: { 'data-refresh': what },
  clicks: 0,
  getAttribute(name) {
    return this.attrs[name] ?? null;
  },
  getClientRects() {
    return { length: this.shown ? 1 : 0 };
  },
  click() {
    this.clicks++;
  },
  ...more,
});

/** A document with these buttons, and dialogs with theirs. */
const doc = (buttons: Fake[], dialogs: Fake[][] = []) => ({
  querySelectorAll(selector: string): ArrayLike<unknown> {
    if (selector === '[aria-modal="true"]') return dialogs.map((d) => doc(d));
    if (selector === 'button[data-refresh]') return [...buttons, ...dialogs.flat()];
    return [];
  },
});

describe('refreshButton', () => {
  it('picks the one that shows: pages kept open in the background are hidden', () => {
    const hidden = button('Refresh the jobs', { shown: false });
    const shown = button('Refresh the deployments');
    expect(refreshButton<Fake>(doc([hidden, shown]))).toBe(shown);
    expect(refreshButton<Fake>(doc([shown, button('Refresh the users', { shown: false })]))).toBe(shown);
  });

  it('picks the last one shown, so a panel over the page goes first', () => {
    const page = button('Refresh the users');
    const panel = button('Reload the record');
    expect(refreshButton<Fake>(doc([page, panel]))).toBe(panel);
  });

  it('returns a disabled one as it is, so a busy panel doesn’t pass the key to the page', () => {
    const page = button('Refresh the users');
    const panel = button('Reload the record', { disabled: true });
    expect(refreshButton<Fake>(doc([page, panel]))).toBe(panel);
  });

  it('looks only in the dialog on top when one is open', () => {
    const page = button('Refresh the jobs');
    expect(refreshButton<Fake>(doc([page], [[]]))).toBeNull();
    const inDialog = button('Refresh the pool');
    expect(refreshButton<Fake>(doc([page], [[button('Under it')], [inDialog]]))).toBe(inDialog);
  });

  it('is null when nothing on screen refreshes', () => {
    expect(refreshButton<Fake>(doc([]))).toBeNull();
    expect(refreshButton<Fake>(doc([button('Refresh', { shown: false })]))).toBeNull();
  });
});

describe('refreshWhat', () => {
  it('uses the words for ⌘K, then the button’s label', () => {
    expect(refreshWhat(button('Refresh the jobs'))).toBe('Refresh the jobs');
    const plain = button('');
    plain.attrs['aria-label'] = 'Refresh status';
    expect(refreshWhat(plain)).toBe('Refresh status');
    expect(refreshWhat(button(''))).toBe('Refresh');
  });
});

describe('onWindowReturn', () => {
  const setup = () => {
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState });
    const win = new EventTarget();
    let runs = 0;
    const stop = onWindowReturn(() => runs++, doc, win);
    const show = (state: DocumentVisibilityState) => {
      doc.visibilityState = state;
      doc.dispatchEvent(new Event('visibilitychange'));
    };
    return { win, show, stop, runs: () => runs };
  };

  it('runs when the window shows again, not when it hides', () => {
    const w = setup();
    w.show('hidden');
    expect(w.runs()).toBe(0);
    w.show('visible');
    expect(w.runs()).toBe(1);
  });

  it('runs when a window that stayed in sight gets the focus back', () => {
    const w = setup();
    w.win.dispatchEvent(new Event('focus'));
    expect(w.runs()).toBe(1);
  });

  it('doesn’t run for focus while the window is hidden', () => {
    const w = setup();
    w.show('hidden');
    w.win.dispatchEvent(new Event('focus'));
    expect(w.runs()).toBe(0);
  });

  it('stops listening', () => {
    const w = setup();
    w.stop();
    w.show('visible');
    w.win.dispatchEvent(new Event('focus'));
    expect(w.runs()).toBe(0);
  });
});
