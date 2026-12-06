// Moving connections to another computer: what goes in a connections file, and
// how its connections land on this one. The file itself is written and read by
// the Rust core (src-tauri/src/transfer.rs); sign-ins never reach the UI.

import type { Kind, Org } from './types';

/** Shortest password for a file with sign-ins, in characters. Matches the Rust check. */
export const MIN_PASSWORD = 12;
/** Largest file sfDesk reads. Matches the Rust check. */
export const MAX_FILE = 5 * 1024 * 1024;

/** One connection as a connections file lists it. */
export interface TransferConnection {
  username: string;
  alias?: string | null;
  instanceUrl: string;
  kind: Kind;
}

/** A connection in a file being imported. `hasSignIn` means it can be added without the browser. */
export interface ImportItem extends TransferConnection {
  hasSignIn: boolean;
}

export interface Exported {
  file: string;
  /** In the file, but whoever imports it signs in to them in the browser. */
  withoutSignIn: string[];
  /** Scratch orgs whose sign-in couldn't be read, so they are not in the file. */
  leftOut: string[];
}

export interface OpenedFile {
  /** Locked, and no password was given yet. */
  locked: boolean;
  connections: ImportItem[];
}

export interface ImportRow extends ImportItem {
  /** A connection with this username is already on this computer. */
  here: boolean;
  /** The alias it gets here. Null keeps it without one, or keeps the one it already has. */
  saveAs: string | null;
  pick: boolean;
  state: 'idle' | 'working' | 'added' | 'failed';
  error: string | null;
  /** It failed because an earlier sign-in still waits on the port, which the next try can stop. */
  stopWaiting?: boolean;
}

/**
 * The connections an export covers: the ones asked for (all when none are), never
 * expired scratch orgs, and no scratch orgs in a list without sign-ins, since there
 * is no way to sign in to one from a list.
 */
export function exportable(orgs: Org[], usernames: string[], withSignIns: boolean): Org[] {
  const wanted = usernames.length ? new Set(usernames) : null;
  return orgs.filter((o) => (!wanted || wanted.has(o.username)) && o.status !== 'expired' && (withSignIns || o.kind !== 'scratch'));
}

export function toTransfer(o: Org): TransferConnection {
  return { username: o.username, alias: o.alias, instanceUrl: o.instanceUrl, kind: o.kind };
}

/** "acme", or "acme-2", "acme-3"… when the name is taken. */
export function freeAlias(alias: string, taken: Set<string>): string {
  if (!taken.has(alias)) return alias;
  for (let n = 2; ; n++) {
    const next = `${alias}-${n}`;
    if (!taken.has(next)) return next;
  }
}

/**
 * The rows of the Import dialog. Connections already here start unticked and keep
 * their own name; new ones keep the file's name unless another connection here (or
 * earlier in the file) has it, in which case they get the next free one.
 */
export function importRows(items: ImportItem[], orgs: Org[]): ImportRow[] {
  const taken = new Set(orgs.map((o) => o.alias).filter((a): a is string => !!a));
  const here = new Set(orgs.map((o) => o.username));
  return items.map((it) => {
    const isHere = here.has(it.username);
    let saveAs: string | null = null;
    if (!isHere && it.alias) {
      saveAs = freeAlias(it.alias, taken);
      taken.add(saveAs);
    }
    return { ...it, here: isHere, saveAs, pick: it.hasSignIn && !isHere, state: 'idle', error: null };
  });
}

/** The file name, without extension: "sfDesk connections 2026-11-30". */
export function transferName(withSignIns: boolean, at: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `sfDesk connections${withSignIns ? ' with sign-ins' : ''} ${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())}`;
}

/** What the password fields say is wrong, or null when they're fine. */
export function passwordProblem(password: string, confirm: string): string | null {
  if ([...password].length < MIN_PASSWORD) return `Use a password of at least ${MIN_PASSWORD} characters.`;
  if (password !== confirm) return "The passwords don't match.";
  return null;
}
