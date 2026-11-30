// The one place the UI talks to the Rust core. Each call maps to a named
// command in src-tauri/src/commands.rs; there is no way to run arbitrary sf
// commands from here. Outside Tauri (a plain browser, for UI work and
// screenshots) the same calls go to an in-memory mock.

import type { AppUpdate, CliInfo, Ran, Settings, WindowButtons } from './types';
import type { Cell } from './soql';
import type { Exported, OpenedFile, TransferConnection } from './transfer';

export type SaveKind = 'csv' | 'json' | 'log';

export interface Backend {
  native: boolean;
  appVersion(): Promise<string>;
  appCheckUpdate(): Promise<AppUpdate | null>;
  appRestart(): Promise<void>;
  setWindowTheme(theme: 'light' | 'dark' | null): Promise<void>;
  openUrl(url: string): Promise<void>;

  cliInfo(): Promise<CliInfo>;
  cliRescan(): Promise<CliInfo>;
  cliLocate(path: string): Promise<CliInfo>;
  cliLatest(): Promise<string>;
  cliUpdate(): Promise<Ran>;
  cliInstall(onStep: (step: number) => void): Promise<CliInfo>;

  orgList(checkStatus: boolean): Promise<Ran>;
  orgDisplay(target: string): Promise<Ran>;
  orgOpen(target: string, page: 'home' | 'setup', privateWindow: boolean): Promise<Ran>;
  orgLoginWeb(instanceUrl: string, alias: string | null, setDefault: boolean): Promise<Ran>;
  orgLoginCancel(): Promise<void>;
  orgLogout(target: string): Promise<Ran>;
  orgCreateScratch(hub: string, alias: string | null, days: number, definition: Record<string, unknown>, setDefault: boolean): Promise<Ran>;
  orgCreateScratchCancel(): Promise<void>;
  aliasSet(alias: string, username: string, oldAlias: string | null): Promise<Ran>;
  configDefault(kind: 'org' | 'devhub', target: string | null): Promise<Ran>;

  dataQuery(target: string, query: string, tooling: boolean, allRows: boolean): Promise<Ran>;
  dataQueryCancel(): Promise<void>;
  sobjectList(target: string): Promise<Ran>;
  sobjectDescribe(target: string, name: string, tooling: boolean): Promise<Ran>;
  graphqlQuery(target: string, query: string): Promise<Ran>;
  graphqlCancel(): Promise<void>;
  /** On a production org it runs only when `confirmed` names that org; otherwise it fails with kind 'production'. */
  apexRun(target: string, code: string, confirmed: string | null): Promise<Ran>;
  apexCancel(): Promise<void>;
  /** Saves a CSV, JSON or log file in the Downloads folder and returns its file name. */
  saveFile(name: string, ext: SaveKind, content: string): Promise<string>;
  /** Saves a table as an Excel workbook (.xlsx) in the Downloads folder and returns its file name. */
  saveXlsx(name: string, sheet: string, columns: string[], rows: Cell[][]): Promise<string>;
  /** Shows the last saved file in Finder or File Explorer. */
  revealSaved(): Promise<void>;
  /** Where the macOS window buttons are. Null on Windows and in full screen. */
  windowButtons(): Promise<WindowButtons | null>;

  /** Saves connections to a file in Downloads: a plain list, or with sign-ins locked by `password`. */
  connectionsExport(name: string, connections: TransferConnection[], password: string | null): Promise<Exported>;
  /** Reads a connections file. A locked file without its password only reports that it is locked. */
  connectionsOpen(content: string, password: string | null): Promise<OpenedFile>;
  /** Adds one connection from the opened file with its sign-in. */
  connectionsImport(username: string, alias: string | null): Promise<Ran>;
  /** Forgets the opened file and its sign-ins. */
  connectionsClose(): Promise<void>;

  settingsGet(): Promise<Settings>;
  settingsSet(settings: Settings): Promise<Settings>;
}

export const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

async function tauriBackend(): Promise<Backend> {
  const { invoke } = await import('@tauri-apps/api/core');
  const { listen } = await import('@tauri-apps/api/event');
  const { getVersion } = await import('@tauri-apps/api/app');
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  const { openUrl } = await import('@tauri-apps/plugin-opener');
  const { relaunch } = await import('@tauri-apps/plugin-process');
  const { check } = await import('@tauri-apps/plugin-updater');

  return {
    native: true,
    appVersion: () => getVersion(),
    async appCheckUpdate() {
      const u = await check();
      if (!u) return null;
      return {
        version: u.version,
        async install(onProgress) {
          let total = 0;
          let got = 0;
          await u.downloadAndInstall((e) => {
            if (e.event === 'Started') total = e.data.contentLength ?? 0;
            if (e.event === 'Progress') {
              got += e.data.chunkLength;
              onProgress(total ? Math.min(100, Math.round((got / total) * 100)) : null);
            }
            if (e.event === 'Finished') onProgress(100);
          });
        },
      };
    },
    appRestart: () => relaunch(),
    setWindowTheme: (theme) => getCurrentWindow().setTheme(theme),
    openUrl: (url) => openUrl(url),

    cliInfo: () => invoke('cli_info'),
    cliRescan: () => invoke('cli_rescan'),
    cliLocate: (path) => invoke('cli_locate', { path }),
    cliLatest: () => invoke('cli_latest'),
    cliUpdate: () => invoke('cli_update'),
    async cliInstall(onStep) {
      const stop = await listen<{ step: number }>('install-progress', (e) => onStep(e.payload.step));
      try {
        return await invoke<CliInfo>('cli_install');
      } finally {
        stop();
      }
    },

    orgList: (checkStatus) => invoke('org_list', { checkStatus }),
    orgDisplay: (target) => invoke('org_display', { target }),
    orgOpen: (target, page, privateWindow) => invoke('org_open', { target, page, private: privateWindow }),
    orgLoginWeb: (instanceUrl, alias, setDefault) => invoke('org_login_web', { instanceUrl, alias, setDefault }),
    orgLoginCancel: () => invoke('org_login_cancel'),
    orgLogout: (target) => invoke('org_logout', { target }),
    orgCreateScratch: (hub, alias, days, definition, setDefault) => invoke('org_create_scratch', { hub, alias, days, definition, setDefault }),
    orgCreateScratchCancel: () => invoke('org_create_scratch_cancel'),
    aliasSet: (alias, username, oldAlias) => invoke('alias_set', { alias, username, oldAlias }),
    configDefault: (kind, target) => invoke('config_default', { kind, target }),

    dataQuery: (target, query, tooling, allRows) => invoke('data_query', { target, query, tooling, allRows }),
    dataQueryCancel: () => invoke('data_query_cancel'),
    sobjectList: (target) => invoke('sobject_list', { target }),
    sobjectDescribe: (target, name, tooling) => invoke('sobject_describe', { target, name, tooling }),
    graphqlQuery: (target, query) => invoke('graphql_query', { target, query }),
    graphqlCancel: () => invoke('graphql_cancel'),
    apexRun: (target, code, confirmed) => invoke('apex_run', { target, code, confirmed }),
    apexCancel: () => invoke('apex_cancel'),
    saveFile: (name, ext, content) => invoke('save_file', { name, ext, content }),
    saveXlsx: (name, sheet, columns, rows) => invoke('save_xlsx', { name, sheet, columns, rows }),
    revealSaved: () => invoke('reveal_saved'),
    windowButtons: () => invoke('window_buttons'),
    connectionsExport: (name, connections, password) => invoke('connections_export', { name, connections, password }),
    connectionsOpen: (content, password) => invoke('connections_open', { content, password }),
    connectionsImport: (username, alias) => invoke('connections_import', { username, alias }),
    connectionsClose: () => invoke('connections_close'),

    settingsGet: () => invoke('settings_get'),
    settingsSet: (settings) => invoke('settings_set', { settings }),
  };
}

let cached: Promise<Backend> | null = null;

export function getBackend(): Promise<Backend> {
  if (!cached) cached = isTauri ? tauriBackend() : import('./mock').then((m) => m.mockBackend());
  return cached;
}
