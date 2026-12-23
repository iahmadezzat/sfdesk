import { describe, expect, it } from 'vitest';
import { commandsShortcut, fuzzy, groupEntries, highlightParts, isCommandsShortcut, isOpenOrgShortcut, isPaletteShortcut, matchEntry, openOrgShortcut, paletteShortcut, pushRecent, rankEntries, wordStart, type PaletteEntry } from './palette';

const E = (id: string, group: string, title: string, more: Partial<PaletteEntry> = {}): PaletteEntry => ({ id, group, title, ...more });

const ENTRIES: PaletteEntry[] = [
  E('page:connections', 'Pages', 'Connections'),
  E('page:query', 'Pages', 'Query'),
  E('page:apex', 'Pages', 'Anonymous Apex'),
  E('page:orginfo', 'Pages', 'Org Limits'),
  E('org-switch:uat', 'Connections', 'Switch to acme-uat', { subtitle: 'admin@acme.example.uat · Sandbox', keywords: 'active connection org change use', boost: 6 }),
  E('org-open:uat', 'Connections', 'Open acme-uat in browser', { subtitle: 'admin@acme.example.uat · Sandbox', keywords: 'salesforce web', boost: 2 }),
  E('org-setup:uat', 'Connections', 'Open acme-uat Setup', { subtitle: 'admin@acme.example.uat · Sandbox', keywords: 'salesforce web settings' }),
  E('org-switch:dev', 'Connections', 'Switch to my-dev-ed', { subtitle: 'me@dev.example · Developer', keywords: 'active connection org change use', boost: 6 }),
  E('action:tests', 'Actions', 'Run all tests', { keywords: 'apex test run local' }),
  E('theme:dark', 'Actions', 'Appearance: Dark', { keywords: 'theme mode color light dark' }),
  E('snippet:1', 'Saved', 'Open cases by priority', { subtitle: 'Query · SELECT Id FROM Case' }),
];

const ids = (query: string) => rankEntries(ENTRIES, query).map((r) => r.entry.id);

describe('wordStart', () => {
  it('knows where words start', () => {
    expect(wordStart('acme-uat', 0)).toBe(true);
    expect(wordStart('acme-uat', 5)).toBe(true);
    expect(wordStart('acme-uat', 6)).toBe(false);
    expect(wordStart('ApexClass', 4)).toBe(true);
    expect(wordStart('ApexClass', 5)).toBe(false);
  });
});

describe('fuzzy', () => {
  it('scores the word as is above letters in order', () => {
    const exact = fuzzy('limit', 'Org Limits')!;
    const loose = fuzzy('ol', 'Org Limits')!;
    expect(exact.hits).toEqual([4, 5, 6, 7, 8]);
    expect(loose.hits).toEqual([0, 4]);
    expect(exact.score).toBeGreaterThan(loose.score);
  });

  it('prefers the start and word starts', () => {
    expect(fuzzy('que', 'Query')!.score).toBeGreaterThan(fuzzy('que', 'Saved queries')!.score);
    expect(fuzzy('uat', 'acme-uat')!.hits).toEqual([5, 6, 7]);
    expect(fuzzy('test', 'Contest tests')!.hits).toEqual([8, 9, 10, 11]);
  });

  it('needs every letter, in order', () => {
    expect(fuzzy('xyz', 'Query')).toBeNull();
    expect(fuzzy('yq', 'Query')).toBeNull();
    expect(fuzzy('', 'Query')).toEqual({ score: 0, hits: [] });
  });
});

describe('login words', () => {
  const entries = [
    E('org-link:prod', 'Connections', 'Copy login link for acme-prod', { subtitle: 'The active connection', keywords: 'url frontdoor clipboard', boost: -8 }),
    E('org-link:uat', 'Connections', 'Copy login link for acme-uat', { subtitle: 'admin@acme.example.uat · Sandbox', keywords: 'url frontdoor clipboard', boost: -10 }),
    E('page:logs', 'Pages', 'Debug Logs', { keywords: 'page go to open' }),
    E('action:add', 'Actions', 'Add a connection', { keywords: 'sign in log in login org new', exact: ['login', 'log in', 'sign in'] }),
  ];
  const first = (query: string) => rankEntries(entries, query)[0]?.entry.id;
  it('add a connection when typed alone', () => {
    for (const q of ['login', 'Log in', 'sign  in ', 'sign']) expect(first(q)).toBe('action:add');
  });
  it('leave "log" to the logs', () => {
    expect(first('log')).toBe('page:logs');
  });
  it('copy the link once "link" or the org is typed too', () => {
    expect(first('login link')).toBe('org-link:prod');
    expect(first('link')).toBe('org-link:prod');
    expect(first('login uat')).toBe('org-link:uat');
    expect(first('url')).toBe('org-link:prod');
  });
});

describe('deleting a scratch org', () => {
  const orgs = ['foo', 'demo'];
  const about = { subtitle: 'test@example.com · Scratch org · Connected' };
  const entries = [
    ...orgs.map((o) => E(`org-switch:${o}`, 'Connections', `Switch to ${o}`, { ...about, keywords: 'active connection org change use', boost: 6 })),
    ...orgs.flatMap((o) => [E(`org-open:${o}`, 'Connections', `Open ${o} in browser`, { ...about, keywords: 'salesforce web', boost: 2 }), E(`org-link:${o}`, 'Connections', `Copy login link for ${o}`, { ...about, keywords: 'url frontdoor clipboard', boost: -10 })]),
    ...orgs.map((o) => E(`org-delete:${o}`, 'Connections', `Delete ${o}…`, { ...about, keywords: 'scratch org remove for good', boost: -60 })),
  ];
  const found = (query: string) => rankEntries(entries, query).map((r) => r.entry.id);
  it('comes after everything else about the org', () => {
    for (const q of ['foo', 'org foo', 'scratch foo', 'scratch org foo']) {
      const aboutFoo = found(q).filter((id) => id.endsWith(':foo'));
      expect(found(q)[0]).toBe('org-switch:foo');
      expect(aboutFoo.at(-1)).toBe('org-delete:foo');
    }
    // "de" starts both "Delete" and the org's name.
    expect(found('de')[0]).toBe('org-switch:demo');
  });
  it('is there once "delete" is typed', () => {
    expect(found('delete foo')).toEqual(['org-delete:foo']);
    expect(found('delete')).toEqual(['org-delete:foo', 'org-delete:demo']);
    expect(found('delete scratch org demo')).toEqual(['org-delete:demo']);
  });
});

describe('matchEntry', () => {
  it('needs every word typed', () => {
    expect(matchEntry(ENTRIES[4], 'switch uat')).not.toBeNull();
    expect(matchEntry(ENTRIES[4], 'switch prod')).toBeNull();
  });

  it('finds words in the subtitle and keywords only as typed', () => {
    expect(matchEntry(ENTRIES[9], 'theme')).not.toBeNull();
    expect(matchEntry(ENTRIES[9], 'theme')!.hits).toEqual([]);
    expect(matchEntry(ENTRIES[10], 'case')).not.toBeNull();
    // Letters scattered through "my-dev-ed … active connection org change use" don't count.
    expect(matchEntry(ENTRIES[7], 'uat')).toBeNull();
  });

  it('drops weak letter-in-order title matches', () => {
    expect(matchEntry(ENTRIES[8], 'rat')).not.toBeNull();
    expect(matchEntry(ENTRIES[8], 'uat')).toBeNull();
    expect(matchEntry(ENTRIES[3], 'ol')).not.toBeNull();
  });

  it('adds the boost and the bonus for the whole phrase', () => {
    const plain = matchEntry({ ...ENTRIES[4], boost: 0 }, 'acme')!.score;
    expect(matchEntry(ENTRIES[4], 'acme')!.score).toBe(plain + 6);
    const apart = matchEntry(E('x', 'g', 'Run all tests'), 'run tests')!.score;
    const together = matchEntry(E('x', 'g', 'Run all tests'), 'all tests')!.score;
    expect(together).toBeGreaterThan(apart);
  });
});

describe('rankEntries', () => {
  it('keeps every entry, in order, without a query', () => {
    expect(ids('')).toEqual(ENTRIES.map((e) => e.id));
  });

  it('puts the best match first and switching before opening', () => {
    expect(ids('uat')).toEqual(['org-switch:uat', 'org-open:uat', 'org-setup:uat']);
    expect(ids('query')[0]).toBe('page:query');
    expect(ids('apex')[0]).toBe('page:apex');
    expect(ids('setup')[0]).toBe('org-setup:uat');
  });
});

describe('groupEntries', () => {
  it('keeps the group order and puts recent picks first without a query', () => {
    const groups = groupEntries(rankEntries(ENTRIES, ''), ['Pages', 'Connections', 'Actions', 'Saved'], '', ['action:tests', 'gone', 'page:query'], 5);
    expect(groups.map((g) => g.group)).toEqual(['Recent', 'Pages', 'Connections', 'Actions', 'Saved']);
    expect(groups[0].items.map((r) => r.entry.id)).toEqual(['action:tests', 'page:query']);
    expect(groups[1].items.map((r) => r.entry.id)).not.toContain('page:query');
  });

  it('shows at most so many recent picks', () => {
    const groups = groupEntries(rankEntries(ENTRIES, ''), ['Pages'], '', ['page:query', 'page:apex', 'page:connections'], 2);
    expect(groups[0].items).toHaveLength(2);
  });

  it('puts the group with the best match first when something is typed', () => {
    const groups = groupEntries(rankEntries(ENTRIES, 'open'), ['Pages', 'Connections', 'Actions', 'Saved'], 'open', ['snippet:1']);
    expect(groups.map((g) => g.group)).toEqual(['Connections', 'Saved']);
  });
});

describe('shortcuts', () => {
  const key = (code: string, mods: Partial<Record<'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey', boolean>> = {}) => ({ code, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods });

  it('opens the palette with Command-K on macOS and Ctrl+K on Windows', () => {
    expect(isPaletteShortcut(key('KeyK', { metaKey: true }), true)).toBe(true);
    expect(isPaletteShortcut(key('KeyK', { ctrlKey: true }), true)).toBe(false);
    expect(isPaletteShortcut(key('KeyK', { ctrlKey: true }), false)).toBe(true);
    expect(isPaletteShortcut(key('KeyK', { metaKey: true }), false)).toBe(false);
    expect(isPaletteShortcut(key('KeyK', { metaKey: true, shiftKey: true }), true)).toBe(false);
    expect(isPaletteShortcut(key('KeyJ', { metaKey: true }), true)).toBe(false);
    expect(paletteShortcut(true)).toBe('⌘K');
    expect(paletteShortcut(false)).toBe('Ctrl+K');
  });

  it('shows or hides sf commands with Shift-Command-period', () => {
    expect(isCommandsShortcut(key('Period', { metaKey: true, shiftKey: true }), true)).toBe(true);
    expect(isCommandsShortcut(key('Period', { metaKey: true }), true)).toBe(false);
    expect(isCommandsShortcut(key('Period', { ctrlKey: true, shiftKey: true }), false)).toBe(true);
    expect(isCommandsShortcut(key('Period', { ctrlKey: true, shiftKey: true, altKey: true }), false)).toBe(false);
    expect(commandsShortcut(true)).toBe('⇧⌘.');
    expect(commandsShortcut(false)).toBe('Ctrl+Shift+.');
  });

  it('opens the active connection in the browser with Shift-Command-O', () => {
    expect(isOpenOrgShortcut(key('KeyO', { metaKey: true, shiftKey: true }), true)).toBe(true);
    expect(isOpenOrgShortcut(key('KeyO', { metaKey: true }), true)).toBe(false);
    expect(isOpenOrgShortcut(key('KeyO', { ctrlKey: true, shiftKey: true }), true)).toBe(false);
    expect(isOpenOrgShortcut(key('KeyO', { ctrlKey: true, shiftKey: true }), false)).toBe(true);
    expect(isOpenOrgShortcut(key('KeyO', { metaKey: true, shiftKey: true }), false)).toBe(false);
    expect(isOpenOrgShortcut(key('KeyO', { ctrlKey: true, shiftKey: true, altKey: true }), false)).toBe(false);
    expect(isOpenOrgShortcut(key('KeyP', { metaKey: true, shiftKey: true }), true)).toBe(false);
    expect(openOrgShortcut(true)).toBe('⇧⌘O');
    expect(openOrgShortcut(false)).toBe('Ctrl+Shift+O');
  });
});

describe('pushRecent', () => {
  it('puts the pick first, once, and keeps the newest', () => {
    expect(pushRecent(['a', 'b', 'c'], 'b')).toEqual(['b', 'a', 'c']);
    expect(pushRecent(['a', 'b', 'c'], 'd', 3)).toEqual(['d', 'a', 'b']);
  });
});

describe('highlightParts', () => {
  it('splits the text at the hits', () => {
    expect(highlightParts('Org Limits', [0, 4])).toEqual([
      { text: 'O', hit: true },
      { text: 'rg ', hit: false },
      { text: 'L', hit: true },
      { text: 'imits', hit: false },
    ]);
    expect(highlightParts('Query', [])).toEqual([{ text: 'Query', hit: false }]);
  });
});
