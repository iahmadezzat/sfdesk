// Shapes shared by the UI and the backend wrappers.

import type { CodeThemeKey } from './code-themes';
import { DEFAULT_LOOK, type TerminalLook } from './terminal-styles';

export type Kind = 'prod' | 'dev' | 'sandbox' | 'scratch';

export type StatusKey =
  | 'connected'
  | 'unknown'
  | 'checking'
  | 'signing'
  | 'expiring'
  | 'relogin'
  | 'expired'
  | 'down'
  | 'stale';

/** One org connection, as the UI shows it. Built from `sf org list` by `normalizeOrgs`. */
export interface Org {
  /** sf's username is the stable key; aliases can change. */
  username: string;
  alias: string | null;
  /** What to call it: the alias, or the username when there is none. */
  name: string;
  /** What to pass to `--target-org`. */
  target: string;
  orgId: string;
  instanceUrl: string;
  instanceHost: string;
  kind: Kind;
  /** The kind before any category override, for prod and dev orgs. */
  detectedKind: Kind;
  sub: string;
  status: StatusKey;
  statusLabel: string;
  /** The last connection check said this org is signed in, even if it is shown as unused. */
  signedIn: boolean;
  lastUsedMs: number | null;
  isDefault: boolean;
  isDevHubDefault: boolean;
  isDevHub: boolean;
  auth: string;
  /** Scratch orgs only, as YYYY-MM-DD. */
  expirationDate: string | null;
  devHubUsername: string | null;
  /** The org keeps source tracking: sf says so, or it's a scratch org. */
  tracksSource: boolean;
}

/** What the backend returns for every sf command it runs. */
export interface Ran {
  command: string;
  ms: number;
  result: unknown;
}

/** How a failed command comes back from the backend. */
export interface SfError {
  kind: 'notFound' | 'invalid' | 'command' | 'network' | 'timeout' | 'cancelled' | 'io' | 'production' | 'portBusy';
  message: string;
  name: string | null;
  /** Set when kind is 'network': the technical text behind the message, for whoever helps out. */
  detail?: string;
  /** Set when kind is 'production': Apex was about to run on a production org, or one sfDesk couldn't check. */
  production?: ProductionOrg;
  /** Set when kind is 'portBusy': the port browser sign-ins wait on (1717) is taken. */
  portBusy?: PortBusy;
}

/** What holds the port a browser sign-in needs, when sfDesk could tell. */
export interface PortBusy {
  port: number;
  holder: { pid: number; app: string; signIn: boolean } | null;
}

/** The org a production confirmation is about, as the org itself reported it. */
export interface ProductionOrg {
  /** Passed back to run anyway. It names this exact org. */
  confirm: string;
  /** Null when sfDesk couldn't ask the org. */
  orgId: string | null;
  orgName: string | null;
  edition: string | null;
}

export interface CliInfo {
  found: boolean;
  path: string | null;
  version: string | null;
  node: string | null;
  npmInstall: boolean;
  installer: string | null;
}

/** Where the macOS window buttons are, in page coordinates. */
export interface WindowButtons {
  /** Left edge of the close button. */
  left: number;
  /** Right edge of the zoom button. */
  right: number;
  /** Their vertical center. */
  centerY: number;
}

/**
 * Where macOS 26 draws the window buttons for this window's settings, used until
 * the app measures them, and by the browser preview.
 */
export const DEFAULT_BUTTONS: WindowButtons = { left: 20, right: 80, centerY: 29 };

export type GroupBy = 'type' | 'org' | 'none';

export interface Settings {
  theme: 'system' | 'light' | 'dark' | 'colorful';
  accent: 'ocean' | 'grape' | 'sunset' | 'forest' | 'rose' | 'graphite';
  showCommands: boolean;
  autoUpdateCheck: boolean;
  activeUsername: string | null;
  categories: Record<string, 'prod' | 'dev'>;
  sfPath: string | null;
  lastUsed: Record<string, number>;
  /** Connections made active or opened in the browser, newest first, by username. The active connection picker starts with them. */
  recentConnections: string[];
  /** How Connections groups the list: by type, by org family (a production org with its sandboxes and scratch orgs), or not at all. */
  groupBy: GroupBy;
  /** Org families picked by hand, by username: the production or Developer Edition org it belongs with, or '' for on its own (see lib/families.ts). */
  orgFamilies: Record<string, string>;
  appIcon: 'orgs' | 'sf';
  sidebarCollapsed: boolean;
  /** Days before a scratch org expires to remind about it: 0 (off), 1, 3 or 7. */
  expiryReminderDays: 0 | 1 | 3 | 7;
  /** Dismissed expiry reminders by username, like "2026-12-03/soon" (see lib/reminders.ts). */
  expiryDismissed: Record<string, string>;
  /** Show the Packages page. People who don't build packages can hide it. */
  showPackages: boolean;
  /** Show scratch org pools on Connections. */
  showPools: boolean;
  /** The pages ⌘1 to ⌘9 and ⌘0 open, in that order, '' for none. Empty: the sidebar's order (see lib/page-keys.ts). */
  pageShortcuts: string[];
  /** Each connection's project folder, by username. Pages that work on a project open it for the active connection. */
  projects: Record<string, string>;
  /** The code editors' colors (lib/code-themes.ts). */
  codeTheme: CodeThemeKey;
  /** How the Terminal page looks, apart from the app (lib/terminal-styles.ts). */
  terminal: TerminalLook;
}

export const DEFAULT_SETTINGS: Settings = {
  theme: 'system',
  accent: 'ocean',
  showCommands: false,
  autoUpdateCheck: true,
  activeUsername: null,
  categories: {},
  sfPath: null,
  lastUsed: {},
  recentConnections: [],
  groupBy: 'type',
  orgFamilies: {},
  appIcon: 'orgs',
  sidebarCollapsed: false,
  expiryReminderDays: 3,
  expiryDismissed: {},
  showPackages: true,
  showPools: true,
  pageShortcuts: [],
  projects: {},
  codeTheme: 'sfdesk',
  terminal: DEFAULT_LOOK,
};

/** A downloadable new version of sfDesk itself. */
export interface AppUpdate {
  version: string;
  install(onProgress: (pct: number | null) => void): Promise<void>;
}

export function isSfError(e: unknown): e is SfError {
  return typeof e === 'object' && e !== null && 'message' in e && 'kind' in e;
}

/** The sign-in failed because an earlier sf sign-in still waits on the port, which sfDesk can stop. */
export function canStopSignIn(e: unknown): boolean {
  return isSfError(e) && e.kind === 'portBusy' && !!e.portBusy?.holder?.signIn;
}

export function errorText(e: unknown): string {
  if (isSfError(e)) return e.message;
  if (e instanceof Error) return e.message;
  if (typeof e === 'string') return e;
  return 'Something went wrong.';
}

/** The technical text behind a message, when the core kept it apart. */
export function errorDetail(e: unknown): string | undefined {
  return isSfError(e) ? e.detail || undefined : undefined;
}
