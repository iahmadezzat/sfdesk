// A pretend shell for the Terminal page in a plain browser. It knows a few commands,
// enough to try the page and take pictures of it. `?terminal=fail` can't start one.

import type { Backend } from './backend';
import type { TerminalEvents } from './terminal';

const dim = (s: string) => `\x1b[2m${s}\x1b[0m`;
const bold = (s: string) => `\x1b[1m${s}\x1b[0m`;
const green = (s: string) => `\x1b[32m${s}\x1b[0m`;
const blue = (s: string) => `\x1b[34m${s}\x1b[0m`;

const ORGS = [
  ['DevHub', 'devhub', 'devhub@acme.example', 'Connected'],
  ['', 'acme-prod', 'admin@acme.example', 'Connected'],
  ['Sandbox', 'acme-uat', 'admin@acme.example.uat', 'Connected'],
  ['Sandbox', 'acme-full', 'release@acme.example.full', 'Connected'],
  ['Scratch', 'feature-cart', 'test-x7ak2lqm@example.com', 'Active'],
];

function table(head: string[], rows: string[][]): string[] {
  const w = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const line = (l: string, m: string, r: string) => dim(l + w.map((n) => '─'.repeat(n + 2)).join(m) + r);
  const row = (cells: string[], look = (s: string) => s) => dim('│') + cells.map((c, i) => ` ${look(c.padEnd(w[i]))} `).join(dim('│')) + dim('│');
  return [line('┌', '┬', '┐'), row(head, (s) => bold(blue(s))), line('├', '┼', '┤'), ...rows.map((r) => row(r, (s) => (/^(Connected|Active) *$/.test(s) ? green(s) : s))), line('└', '┴', '┘')];
}

interface Shell {
  on: TerminalEvents;
  folder: string;
  line: string;
  /** Stops the command that is running. */
  stop: (() => void) | null;
  ended: boolean;
}

export function mockTerminalCalls(home: string, windows: boolean): Pick<Backend, 'terminalOpen' | 'terminalWrite' | 'terminalResize' | 'terminalSeen' | 'terminalBusy' | 'terminalClose'> {
  const open = new Map<number, Shell>();
  let last = 0;

  const print = (sh: Shell, text: string) => sh.on.output(new TextEncoder().encode(text));
  const where = (sh: Shell) => (sh.folder === home ? '~' : (sh.folder.split('/').pop() ?? ''));
  const prompt = (sh: Shell) => print(sh, windows ? `PS C:${sh.folder.replace(/\//g, '\\')}> ` : `${green('alex@mac')} ${blue(where(sh))} % `);
  const lines = (sh: Shell, all: string[]) => print(sh, all.map((l) => `${l}\r\n`).join(''));

  /** Prints one line after another, until it is stopped. */
  const slowly = (sh: Shell, all: string[], ms: number) => {
    let i = 0;
    const done = () => {
      clearInterval(timer);
      sh.stop = null;
      prompt(sh);
    };
    const timer = setInterval(() => {
      if (i < all.length) lines(sh, [all[i++]]);
      else done();
    }, ms);
    sh.stop = () => {
      print(sh, '^C\r\n');
      done();
    };
  };

  const run = (sh: Shell, line: string) => {
    const cmd = line.trim().replace(/\s+/g, ' ');
    if (cmd === 'exit') {
      sh.ended = true;
      return sh.on.exit(0);
    }
    if (cmd === 'clear' || cmd === 'cls') print(sh, '\x1b[H\x1b[2J');
    else if (cmd === 'pwd') lines(sh, [sh.folder]);
    else if (cmd === 'ls') lines(sh, [sh.folder === home ? `${blue('Desktop')}    ${blue('Documents')}  ${blue('Downloads')}  ${blue('Projects')}` : `README.md  ${blue('config')}  ${blue('force-app')}  package.json  ${blue('scripts')}  sfdx-project.json`]);
    else if (cmd === 'sf --version') lines(sh, ['@salesforce/cli/2.157.4 darwin-arm64 node-v22.23.5']);
    else if (cmd === 'sf org list') lines(sh, ['', ...table(['Type', 'Alias', 'Username', 'Status'], ORGS), '']);
    else if (/^sf (project deploy start|apex run test)/.test(cmd)) {
      const target = /(?:--target-org|-o) "?([\w.@-]+)/.exec(cmd)?.[1] ?? 'acme-prod';
      return slowly(sh, ['', bold(' ─────────────── Deploying Metadata ───────────────'), '', ` Deploying (dry-run: false) to ${target}`, '', ` ${green('✔')} Preparing 118ms`, ` ${green('✔')} Waiting for the org to respond 1.02s`, ` ${green('✔')} Deploying Metadata 6.31s`, `   ▸ Components: 42/42 (100%)`, ` ${green('✔')} Running Tests 11.8s`, `   ▸ Successful: 64`, `   ▸ Failed: 0`, ` ${green('✔')} Done 0ms`, '', ` Status: ${green('Succeeded')}`, ''], 260);
    } else if (cmd.startsWith('sleep ')) return slowly(sh, [], 1000 * (parseFloat(cmd.slice(6)) || 1));
    else if (cmd === 'colors') lines(sh, [0, 8].map((from) => Array.from({ length: 8 }, (_, i) => `\x1b[38;5;${from + i}m color${String(from + i).padEnd(2)}\x1b[0m`).join('')));
    else if (cmd === 'many') print(sh, Array.from({ length: 20000 }, (_, i) => `line ${i + 1}\r\n`).join(''));
    else if (cmd === 'link') lines(sh, ['https://developer.salesforce.com/tools/salesforcecli']);
    else if (cmd) lines(sh, [windows ? `\x1b[31m${cmd.split(' ')[0]}: this preview only knows a few commands.\x1b[0m` : `zsh: command not found: ${cmd.split(' ')[0]}`]);
    prompt(sh);
  };

  const key = (sh: Shell, c: string) => {
    if (sh.stop) {
      if (c === '\x03') sh.stop();
    } else if (c === '\r') {
      const line = sh.line;
      sh.line = '';
      print(sh, '\r\n');
      run(sh, line);
    } else if (c === '\x03') {
      sh.line = '';
      print(sh, '^C\r\n');
      prompt(sh);
    } else if (c === '\x7f') {
      if (sh.line) print(sh, '\b \b');
      sh.line = sh.line.slice(0, -1);
    } else if (c === '\x15') {
      print(sh, '\b \b'.repeat(sh.line.length));
      sh.line = '';
    } else if (c >= ' ') {
      sh.line += c;
      print(sh, c);
    }
  };

  return {
    async terminalOpen({ folder }, on) {
      await new Promise((r) => setTimeout(r, 150));
      if (new URLSearchParams(window.location.search).get('terminal') === 'fail') throw { kind: 'invalid', message: 'The terminal couldn’t start: too many open files', name: null };
      const id = ++last;
      const sh: Shell = { on, folder: folder ?? home, line: '', stop: null, ended: false };
      open.set(id, sh);
      prompt(sh);
      return { id, shell: windows ? 'PowerShell' : 'zsh', folder: sh.folder, missing: false, windowsBuild: windows ? 26100 : null };
    },
    async terminalWrite(id, data) {
      const sh = open.get(id);
      // Arrow keys and other codes do nothing here.
      for (const c of data.replace(/\x1b\[20[01]~/g, '').replace(/\x1b(\[[0-9;?]*[A-Za-z]|O.|.)/g, '')) if (sh && !sh.ended) key(sh, c);
    },
    terminalResize: async () => {},
    terminalSeen: async () => {},
    // The core can't see PowerShell's own commands, and here all of them are.
    terminalBusy: async (id) => !windows && !!open.get(id)?.stop,
    async terminalClose(id) {
      const sh = open.get(id);
      open.delete(id);
      if (sh) sh.on = { output() {}, exit() {} };
      sh?.stop?.();
    },
  };
}
