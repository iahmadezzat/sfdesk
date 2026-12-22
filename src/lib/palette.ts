// The command palette's search: fuzzy matching, ranking and grouping. The
// palette itself (components/Palette.tsx) builds the entries from the app's
// pages, connections, actions and saved items.

export interface FuzzyMatch {
  score: number;
  /** Positions of the matched letters, for highlighting. */
  hits: number[];
}

/** One thing the palette can do. */
export interface PaletteEntry {
  /** Stable across openings, so recent picks can be remembered. */
  id: string;
  group: string;
  title: string;
  subtitle?: string;
  /** More words it should be found by, like "theme" for Appearance. */
  keywords?: string;
  /** Added to the score of a typed match, so the likelier of two close matches comes first. */
  boost?: number;
  /** Typing exactly one of these puts the entry first. In small letters. */
  exact?: string[];
}

export interface Ranked<T extends PaletteEntry> {
  entry: T;
  score: number;
  hits: number[];
}

export interface Group<T extends PaletteEntry> {
  group: string;
  items: Ranked<T>[];
}

const SEP = /[\s\-_./@:,()·]/;

/** Whether a word starts at `i`: after a space or punctuation, or a capital after a small letter (camelCase). */
export function wordStart(text: string, i: number): boolean {
  if (i <= 0) return true;
  const prev = text[i - 1];
  return SEP.test(prev) || (/[a-z0-9]/.test(prev) && /[A-Z]/.test(text[i]));
}

function inOrder(q: string, text: string, lower: string, preferStarts: boolean): FuzzyMatch | null {
  const hits: number[] = [];
  let pos = 0;
  let prev = -2;
  let score = 0;
  for (const ch of q) {
    let i = lower.indexOf(ch, pos);
    if (i < 0) return null;
    // A word start a little further on beats a letter inside a word.
    if (preferStarts && i !== prev + 1 && !wordStart(text, i)) {
      for (let j = lower.indexOf(ch, i + 1); j >= 0; j = lower.indexOf(ch, j + 1)) {
        if (wordStart(text, j)) {
          i = j;
          break;
        }
      }
    }
    score += 1 + (wordStart(text, i) ? 6 : 0) + (i === prev + 1 ? 4 : 0);
    hits.push(i);
    prev = i;
    pos = i + 1;
  }
  // Letters close together beat letters spread across the text.
  score -= (hits[hits.length - 1] - hits[0] - (hits.length - 1)) * 0.15;
  return { score: Math.max(0.5, score), hits };
}

/**
 * How well `query` (one word) matches `text`, or null when it doesn't. The word as
 * is scores best, most at the start or at a word start; otherwise its letters in
 * order, with word starts and runs scoring more ("ol" finds "Org Limits").
 */
export function fuzzy(query: string, text: string): FuzzyMatch | null {
  const q = query.toLowerCase();
  if (!q) return { score: 0, hits: [] };
  const lower = text.toLowerCase();
  let at = lower.indexOf(q);
  if (at >= 0) {
    for (let i = at; i >= 0; i = lower.indexOf(q, i + 1)) {
      if (wordStart(text, i)) {
        at = i;
        break;
      }
    }
    const hits = Array.from({ length: q.length }, (_, k) => at + k);
    const bonus = at === 0 ? 40 : wordStart(text, at) ? 25 : 0;
    return { score: 100 + bonus + q.length * 2 - at * 0.5 - (text.length - q.length) * 0.05, hits };
  }
  return inOrder(q, text, lower, true) ?? inOrder(q, text, lower, false);
}

/**
 * A title match worth showing: the word as is, or letters in order that start at a
 * word start and mostly fall on word starts or in runs ("rat" finds "Run all tests",
 * "uat" doesn't).
 */
function titleMatch(word: string, title: string): FuzzyMatch | null {
  const m = fuzzy(word, title);
  if (!m || m.score >= 100) return m;
  return wordStart(title, m.hits[0]) && m.score >= word.length * 2.5 ? m : null;
}

/**
 * The word inside the subtitle or keywords, as is: at a word start, or anywhere
 * for three letters or more. Letters scattered through them would match nearly
 * everything.
 */
function extraMatch(word: string, extra: string): number | null {
  const q = word.toLowerCase();
  const lower = extra.toLowerCase();
  let inside = false;
  for (let i = lower.indexOf(q); i >= 0; i = lower.indexOf(q, i + 1)) {
    if (wordStart(extra, i)) return 60 + q.length * 2;
    inside = true;
  }
  return inside && q.length >= 3 ? 40 + q.length * 2 : null;
}

/**
 * How well an entry matches what was typed. Every word has to match, in the title
 * or, for less, in the subtitle and keywords. Only title matches are highlighted.
 */
export function matchEntry(e: PaletteEntry, query: string): FuzzyMatch | null {
  const words = query.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return { score: 0, hits: [] };
  if (e.exact?.includes(words.join(' ').toLowerCase())) return { score: 1000, hits: [] };
  const extra = [e.subtitle, e.keywords].filter(Boolean).join(' ');
  let score = 0;
  const hits = new Set<number>();
  for (const w of words) {
    const inTitle = titleMatch(w, e.title);
    const inExtra = extra ? extraMatch(w, extra) : null;
    if (inTitle && (inExtra === null || inTitle.score >= inExtra)) {
      score += inTitle.score;
      inTitle.hits.forEach((h) => hits.add(h));
    } else if (inExtra !== null) {
      score += inExtra;
    } else return null;
  }
  // The whole phrase in the title, as typed, beats the same words apart.
  if (words.length > 1 && e.title.toLowerCase().includes(query.trim().toLowerCase())) score += 30;
  return { score: score + (e.boost ?? 0), hits: [...hits].sort((a, b) => a - b) };
}

/** The entries that match, best first; equal ones keep their order. Without a query, all of them. */
export function rankEntries<T extends PaletteEntry>(entries: readonly T[], query: string): Ranked<T>[] {
  const out: (Ranked<T> & { i: number })[] = [];
  entries.forEach((entry, i) => {
    const m = matchEntry(entry, query);
    if (m) out.push({ entry, score: m.score, hits: m.hits, i });
  });
  if (query.trim()) out.sort((a, b) => b.score - a.score || a.i - b.i);
  return out.map(({ entry, score, hits }) => ({ entry, score, hits }));
}

/**
 * Ranked entries under their group headings. Without a query the groups keep
 * `order` and recent picks come first, under "Recent". With one, the group
 * holding the best match comes first.
 */
export function groupEntries<T extends PaletteEntry>(ranked: readonly Ranked<T>[], order: readonly string[], query: string, recent: readonly string[] = [], recentMax = 5): Group<T>[] {
  const groups = new Map<string, Ranked<T>[]>();
  const add = (g: string, r: Ranked<T>) => {
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g)!.push(r);
  };
  const typed = !!query.trim();
  const picked = new Set<string>();
  if (!typed && recent.length) {
    for (const id of recent) {
      if (picked.size >= recentMax) break;
      const r = ranked.find((x) => x.entry.id === id);
      if (r && !picked.has(id)) {
        add('Recent', r);
        picked.add(id);
      }
    }
  }
  for (const r of ranked) if (!picked.has(r.entry.id)) add(r.entry.group, r);
  const rank = (g: string) => (g === 'Recent' ? -1 : order.indexOf(g) < 0 ? order.length : order.indexOf(g));
  const list = [...groups.entries()].map(([group, items]) => ({ group, items }));
  if (typed) {
    // Ranked is best first, so each group's first item is its best.
    list.sort((a, b) => b.items[0].score - a.items[0].score || rank(a.group) - rank(b.group));
  } else list.sort((a, b) => rank(a.group) - rank(b.group));
  return list;
}

type Keys = Pick<KeyboardEvent, 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>;

/** Command-K on macOS, Ctrl+K on Windows: opens or closes the command palette. */
export function isPaletteShortcut(e: Keys, mac: boolean): boolean {
  if (e.altKey || e.shiftKey || e.code !== 'KeyK') return false;
  return mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}

/**
 * Shift-Command-period on macOS, Ctrl+Shift+period on Windows: shows or hides the sf
 * commands. It's the Finder's key for showing hidden files, and nothing else in
 * sfDesk, the code editor or either system's text fields uses it.
 */
export function isCommandsShortcut(e: Keys, mac: boolean): boolean {
  if (e.altKey || !e.shiftKey || e.code !== 'Period') return false;
  return mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}

/** Shift-Command-O on macOS, Ctrl+Shift+O on Windows: opens the active connection in the browser. */
export function isOpenOrgShortcut(e: Keys, mac: boolean): boolean {
  if (e.altKey || !e.shiftKey || e.code !== 'KeyO') return false;
  return mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}

export const paletteShortcut = (mac: boolean) => (mac ? '⌘K' : 'Ctrl+K');
export const commandsShortcut = (mac: boolean) => (mac ? '⇧⌘.' : 'Ctrl+Shift+.');
export const openOrgShortcut = (mac: boolean) => (mac ? '⇧⌘O' : 'Ctrl+Shift+O');
/** Opens the highlighted connection of the active connection picker in the browser. */
export const openPickedShortcut = (mac: boolean) => (mac ? '⌘↵' : 'Ctrl+↵');

/** Recent picks, newest first, each once. */
export function pushRecent(list: readonly string[], id: string, max = 8): string[] {
  return [id, ...list.filter((x) => x !== id)].slice(0, max);
}

/** Text split into plain and highlighted parts at the hit positions. */
export function highlightParts(text: string, hits: readonly number[]): { text: string; hit: boolean }[] {
  if (!hits.length) return [{ text, hit: false }];
  const on = new Set(hits);
  const out: { text: string; hit: boolean }[] = [];
  for (let i = 0; i < text.length; i++) {
    const hit = on.has(i);
    const last = out[out.length - 1];
    if (last && last.hit === hit) last.text += text[i];
    else out.push({ text: text[i], hit });
  }
  return out;
}
