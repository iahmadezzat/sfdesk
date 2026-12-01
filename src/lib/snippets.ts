// Saved queries and scripts: SOQL, GraphQL and anonymous Apex kept under a
// name, to reuse on any org. The Rust core stores them (src-tauri/src/snippets.rs)
// and checks every value again; these helpers match its rules so problems show
// before anything is sent.

import { oneLine } from './soql';

export type SnippetKind = 'soql' | 'graphql' | 'apex';

export interface Snippet {
  id: string;
  kind: SnippetKind;
  name: string;
  text: string;
  /** SOQL only: runs with the Tooling API. */
  tooling: boolean;
  /** Milliseconds since 1970. */
  created: number;
  updated: number;
}

/** What to save. Without an id it is a new item. */
export interface SnippetDraft {
  id?: string | null;
  kind: SnippetKind;
  name: string;
  text: string;
  tooling: boolean;
}

export const MAX_NAME = 80;
export const MAX_TEXT = 100 * 1024;
export const MAX_SNIPPETS = 500;

/** Where each kind opens, and how to talk about it. */
export const SNIPPET_KINDS: Record<SnippetKind, { view: 'query' | 'graphql' | 'apex'; one: string; title: string; page: string }> = {
  soql: { view: 'query', one: 'query', title: 'Saved queries', page: 'Query' },
  graphql: { view: 'graphql', one: 'GraphQL query', title: 'Saved GraphQL queries', page: 'GraphQL' },
  apex: { view: 'apex', one: 'script', title: 'Saved scripts', page: 'Anonymous Apex' },
};

const norm = (s: string) => s.replace(/\r\n?/g, '\n').trim();

/** Same text, ignoring line endings and blank space at the start and end. */
export function sameText(a: string, b: string): boolean {
  return norm(a) === norm(b);
}

/** The saved item this editor text is, if any. SOQL also has to match the API it runs on. */
export function findSaved(list: readonly Snippet[], kind: SnippetKind, text: string, tooling = false): Snippet | null {
  if (!text.trim()) return null;
  const t = norm(text);
  return list.find((s) => s.kind === kind && (kind !== 'soql' || s.tooling === tooling) && norm(s.text) === t) ?? null;
}

/** A line to show under the name: the whole query on one line for SOQL, otherwise the first line with text. */
export function firstLine(s: Pick<Snippet, 'kind' | 'text'>): string {
  if (s.kind === 'soql') return oneLine(s.text);
  return (
    s.text
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((l) => l.trim())
      .find(Boolean) ?? ''
  );
}

const byteLength = (s: string) => new TextEncoder().encode(s).length;

export function textProblem(text: string): string | null {
  if (!text.trim()) return 'There is nothing to save yet.';
  if (byteLength(text) > MAX_TEXT) return 'This is too long to save. sfDesk saves up to 100 KB of text.';
  return null;
}

/** What's wrong with a name, matching the Rust core's check. `except` is the item being renamed or updated. */
export function nameProblem(name: string, kind: SnippetKind, list: readonly Snippet[], except?: string | null): string | null {
  const n = name.trim();
  if (!n) return 'Give it a name.';
  if ([...n].length > MAX_NAME) return 'Names can be up to 80 characters long.';
  if (/[\u0000-\u001f\u007f-\u009f]/.test(n)) return 'Names must be on one line.';
  const clash = sameName(list, kind, n);
  if (clash && clash.id !== except) return `You already have a saved ${SNIPPET_KINDS[kind].one} named “${clash.name}”.`;
  return null;
}

/** The saved item of this kind with this name, in any letter case. */
export function sameName(list: readonly Snippet[], kind: SnippetKind, name: string): Snippet | null {
  const n = name.trim().toLowerCase();
  return list.find((s) => s.kind === kind && s.name.toLowerCase() === n) ?? null;
}

/** A first name to offer when saving: the Apex tab's title, or what the query reads. Never one already in use. */
export function suggestName(kind: SnippetKind, text: string, list: readonly Snippet[], title?: string): string {
  let base = '';
  if (kind === 'apex') {
    base = title && !/^Script \d+$/i.test(title.trim()) ? title.trim() : '';
  } else if (kind === 'soql') {
    const from = /\bFROM\s+([A-Za-z_][A-Za-z0-9_]*)/i.exec(text)?.[1];
    base = from ? `${from} query` : '';
  } else {
    // The first object under uiapi { query { … } }.
    const obj = /\buiapi\s*\{\s*query\s*\{\s*([A-Za-z_][A-Za-z0-9_]*)/.exec(text)?.[1];
    base = obj ? `${obj} query` : '';
  }
  base = base.slice(0, MAX_NAME);
  if (!base || !sameName(list, kind, base)) return base;
  for (let n = 2; n < 1000; n++) {
    const next = `${base.slice(0, MAX_NAME - String(n).length - 1)} ${n}`;
    if (!sameName(list, kind, next)) return next;
  }
  return '';
}

/** One kind's items, A to Z, narrowed to those whose name or text holds every word typed. */
export function snippetsOf(list: readonly Snippet[], kind: SnippetKind, search = ''): Snippet[] {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  return list
    .filter((s) => s.kind === kind)
    .filter((s) => {
      if (!words.length) return true;
      const hay = `${s.name}\n${s.text}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    })
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
}

/** The list after a save: the item replaced where it was, or added at the end. */
export function withSnippet(list: readonly Snippet[], s: Snippet): Snippet[] {
  return list.some((x) => x.id === s.id) ? list.map((x) => (x.id === s.id ? s : x)) : [...list, s];
}
