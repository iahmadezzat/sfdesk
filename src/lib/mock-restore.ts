// Restore in the browser preview: compares a backup on the pretend disk with the
// org (a few deleted records per object, some in the Recycle Bin, and changed
// Opportunities and Cases), then pretends to put them back, with a couple of
// records Salesforce refuses.
//
// URL switches (with ?view=backup):
//   &restore=compared   History opens on a compared restore of the newest full backup
//   &restore=done       ...and on one that finished

import type { Backend } from './backend';
import type { RestoreObject, RestoreStatus } from './restore';
import type { SfError } from './types';

interface Host {
  signedIn(target: string): { username: string; alias?: string | null; orgId?: string; isSandbox?: boolean; scratch?: boolean };
  productionCheck(o: unknown, confirmed: string | null, message: string): Promise<void>;
  fail(message: string, name?: string): never;
}

export type RestoreCalls = Pick<Backend, 'restoreSource' | 'restoreCompare' | 'restoreStatus' | 'restoreStop' | 'restoreClear' | 'restoreApply' | 'restoreReveal'>;

type Manifest = Record<string, unknown>;

const LABELS: Record<string, string> = {
  Account: 'Account',
  Contact: 'Contact',
  Opportunity: 'Opportunity',
  OpportunityLineItem: 'Opportunity Product',
  Case: 'Case',
  Attachment: 'Attachment',
  ContentVersion: 'Content Version',
  Invoice__c: 'Invoice',
  Invoice_Line__c: 'Invoice Line',
};

/** What the pretend org looks like against the backup, per object. */
const DIFFS: Record<string, { gone: number; bin: number; changed: number; added: number; fields?: [string, string, number][] }> = {
  Account: { gone: 4, bin: 31, changed: 12, added: 40, fields: [['Rating', 'Account Rating', 9], ['Phone', 'Account Phone', 4], ['OwnerId', 'Owner ID', 2]] },
  Contact: { gone: 18, bin: 85, changed: 41, added: 120, fields: [['Email', 'Email', 30], ['MailingCity', 'Mailing City', 14], ['Title', 'Title', 6]] },
  Opportunity: { gone: 0, bin: 7, changed: 23, added: 61, fields: [['StageName', 'Stage', 18], ['Amount', 'Amount', 9], ['CloseDate', 'Close Date', 4]] },
  Case: { gone: 2, bin: 0, changed: 64, added: 210, fields: [['Status', 'Status', 51], ['Priority', 'Priority', 22]] },
  Attachment: { gone: 6, bin: 0, changed: 0, added: 33 },
  Invoice__c: { gone: 0, bin: 0, changed: 0, added: 14 },
};

const hash = (s: string) => [...s].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7);
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

export function mockRestoreCalls(host: Host, disk: Map<string, Manifest>): RestoreCalls {
  let current: RestoreStatus | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let started = 0;
  let stopping = false;
  const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
  const end = () => {
    if (timer) clearInterval(timer);
    timer = null;
  };

  const objectsOf = (m: Manifest) => (m.objects as { name: string; state: string; records: number }[]) ?? [];
  const startedOf = (m: Manifest) => String(m.started ?? '');

  /** The full backup before a backup of changes, and the changes after it. */
  const chainOf = (path: string): [string, Manifest][] => {
    const me = disk.get(path);
    if (!me) host.fail('That backup isn’t there any more.');
    if (me.kind !== 'changes') return [[path, me]];
    const user = (me.org as { username: string }).username;
    const before = [...disk.entries()]
      .filter(([, m]) => (m.org as { username: string }).username === user && startedOf(m) < startedOf(me))
      .sort((a, b) => startedOf(a[1]).localeCompare(startedOf(b[1])));
    const base = before.map(([, m]) => m.kind === 'full' && m.state === 'done').lastIndexOf(true);
    if (base < 0) return [[path, me]];
    return [...before.slice(base).filter(([, m], i) => i === 0 || m.kind === 'changes'), [path, me]];
  };

  const blank = (name: string, records: number): RestoreObject => ({
    name,
    label: LABELS[name] ?? name,
    state: 'waiting',
    message: null,
    inBackup: records,
    gone: 0,
    bin: 0,
    changed: 0,
    same: 0,
    added: 0,
    fields: [],
    whole: true,
    canInsert: true,
    canUndelete: true,
    canUpdate: true,
    putBack: false,
    rollBack: false,
    undeleted: 0,
    inserted: 0,
    updated: 0,
    failed: 0,
    problems: [],
  });

  /** One object compared: the numbers above, or a few from its name. */
  const compareOne = (o: RestoreObject) => {
    const system = /History$|Feed$|Share$/.test(o.name) || ['LoginHistory', 'AsyncApexJob', 'CronTrigger'].includes(o.name);
    if (system) {
      o.canInsert = false;
      o.canUndelete = false;
      o.canUpdate = false;
    }
    const d = DIFFS[o.name] ?? (system ? { gone: 0, bin: 0, changed: 0, added: hash(o.name) % 900 } : { gone: hash(o.name) % 3, bin: hash(o.name) % 5, changed: hash(o.name) % 7, added: hash(o.name) % 40 });
    o.gone = Math.min(o.inBackup, d.gone);
    o.bin = Math.min(o.inBackup - o.gone, d.bin);
    o.changed = Math.min(o.inBackup - o.gone - o.bin, d.changed);
    o.same = Math.max(0, o.inBackup - o.gone - o.bin - o.changed);
    o.added = d.added;
    o.fields = (d.fields ?? (o.changed ? [['Description', 'Description', o.changed]] : [])).map(([name, label, count]) => ({ name, label, count: Math.min(count, o.changed) }));
    if (system && (o.gone || o.bin)) o.message = 'Salesforce doesn’t let records of this object be created, so deleted ones can’t be put back.';
    o.state = 'compared';
  };

  const compare = (input: { target: string; targetName: string; backup: string; objects: string[] }, quick = false): RestoreStatus => {
    const t = host.signedIn(input.target);
    const chain = chainOf(input.backup);
    const base = chain[0][1];
    const last = chain[chain.length - 1][1];
    const records = (name: string) => objectsOf(base).find((x) => x.name === name)?.records ?? 0;
    const backupOrg = (last.org as { orgId?: string }).orgId ?? null;
    const s: RestoreStatus = {
      id: ++started,
      target: t.username,
      targetName: input.targetName,
      backup: input.backup,
      backupName: input.backup.split('/').pop() ?? '',
      backupStarted: startedOf(last),
      chain: chain.map(([p]) => p.split('/').pop() ?? ''),
      whole: base.kind === 'full',
      otherOrg: backupOrg && t.orgId && backupOrg.slice(0, 15) !== t.orgId.slice(0, 15) ? backupOrg : null,
      state: 'comparing',
      phase: 'compare',
      started: iso(Date.now()),
      finished: null,
      error: null,
      signIn: false,
      objects: input.objects.map((n) => blank(n, records(n))),
      files: { total: 0, done: 0, failed: 0, bytes: 0 },
      linked: 0,
      log: null,
    };
    current = s;
    stopping = false;
    end();
    const tick = () => {
      if (stopping) {
        for (const o of s.objects) if (o.state === 'waiting' || o.state === 'comparing') {
          o.state = 'failed';
          o.message = 'The comparison ended first.';
        }
        s.state = 'stopped';
        s.finished = iso(Date.now());
        end();
        return;
      }
      const busy = s.objects.filter((o) => o.state === 'comparing');
      for (const o of busy) compareOne(o);
      const next = s.objects.filter((o) => o.state === 'waiting').slice(0, 2);
      for (const o of next) o.state = 'comparing';
      if (!busy.length && !next.length) {
        s.state = 'compared';
        s.finished = iso(Date.now());
        end();
      }
    };
    if (quick) while (s.state === 'comparing') tick();
    else timer = setInterval(tick, 700);
    return s;
  };

  const apply = (s: RestoreStatus, quick = false) => {
    const picked = s.objects.filter((o) => o.putBack || o.rollBack);
    const order: RestoreStatus['phase'][] = ['undelete', 'insert', 'links', 'update', 'summary'];
    let step = 0;
    const tick = () => {
      if (stopping) {
        for (const o of picked) if (o.state === 'queued' || o.state === 'applying') o.state = o.undeleted + o.inserted + o.updated ? 'restored' : 'skipped';
        s.state = 'stopped';
        s.finished = iso(Date.now());
        end();
        return;
      }
      s.phase = order[Math.min(step, order.length - 1)];
      for (const o of picked) {
        if (s.phase === 'undelete' && o.putBack && o.bin && o.canUndelete) {
          o.state = 'applying';
          o.undeleted = o.bin;
        }
        if (s.phase === 'insert' && o.putBack && o.gone) {
          o.state = 'applying';
          const fail = o.name === 'Contact' ? 2 : 0;
          o.inserted = o.gone - fail;
          o.failed += fail;
          if (fail) o.problems.push({ id: '003000000000101AAA', message: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: A contact needs an email address.' }, { id: '003000000000102AAA', message: 'Its AccountId record isn’t in the org any more. Put that object back too.' });
          if (o.name === 'Attachment') {
            s.files.total += o.gone;
            s.files.done += o.gone;
            s.files.bytes += o.gone * 412_000;
          }
        }
        if (s.phase === 'links' && o.name === 'Account') s.linked = 3;
        if (s.phase === 'update' && o.rollBack) {
          o.state = 'applying';
          o.updated = o.changed;
        }
      }
      if (s.phase === 'summary') {
        for (const o of picked) o.state = o.failed && !(o.undeleted + o.inserted + o.updated) ? 'failed' : 'restored';
        s.state = 'done';
        s.finished = iso(Date.now());
        end();
      }
      step++;
    };
    if (quick) while (s.state === 'applying') tick();
    else timer = setInterval(tick, 900);
  };

  // A preview that opens on a compared or finished restore.
  const mode = new URLSearchParams(window.location.search).get('restore');
  if (mode === 'compared' || mode === 'done') {
    const fulls = [...disk.entries()].filter(([, m]) => m.kind === 'full' && m.state === 'done').sort((a, b) => startedOf(b[1]).localeCompare(startedOf(a[1])));
    if (fulls[0]) {
      const s = compare({ target: 'admin@acme.example', targetName: 'acme-prod', backup: fulls[0][0], objects: ['Account', 'Contact', 'Opportunity', 'Case', 'Attachment', 'Invoice__c', 'AccountHistory'] }, true);
      if (mode === 'done') {
        for (const o of s.objects) {
          o.putBack = o.state === 'compared' && o.gone + o.bin > 0 && o.canInsert;
          o.rollBack = o.name === 'Opportunity';
          if (o.putBack || o.rollBack) o.state = 'queued';
          else if (o.state === 'compared') o.state = 'left';
        }
        s.state = 'applying';
        s.log = `${fulls[0][0].replace(/\/[^/]+$/, '')}/acme-prod restore ${new Date().toISOString().slice(0, 10)} 03.12`;
        apply(s, true);
      }
    }
  }

  return {
    async restoreSource(path) {
      await new Promise((r) => setTimeout(r, 250));
      const chain = chainOf(path);
      const base = chain[0][1];
      const seen = new Set<string>();
      const objects: { name: string; records: number | null }[] = [];
      chain.forEach(([, m], i) => {
        for (const o of objectsOf(m)) {
          const has = o.state === 'done' || (i === 0 && o.state === 'empty');
          if (!has || seen.has(o.name)) continue;
          seen.add(o.name);
          const b = objectsOf(base).find((x) => x.name === o.name);
          objects.push({ name: o.name, records: base.kind === 'full' && b && (b.state === 'done' || b.state === 'empty') ? b.records : null });
        }
      });
      objects.sort((a, b) => a.name.localeCompare(b.name));
      const last = chain[chain.length - 1][1];
      return copy({
        chain: chain.map(([p, m]) => ({ name: p.split('/').pop(), kind: m.kind, started: m.started })),
        whole: base.kind === 'full',
        objects,
        orgId: (last.org as { orgId?: string }).orgId ?? null,
        username: (last.org as { username?: string }).username ?? null,
      });
    },
    async restoreCompare(input) {
      if (current && (current.state === 'comparing' || current.state === 'applying')) host.fail('A restore is already running. Wait for it, or stop it.');
      if (!input.objects.length) host.fail('Pick at least one object to compare.');
      await new Promise((r) => setTimeout(r, 300));
      return copy(compare(input));
    },
    async restoreStatus() {
      return current ? copy(current) : null;
    },
    async restoreStop() {
      if (current && (current.state === 'comparing' || current.state === 'applying')) stopping = true;
    },
    async restoreClear() {
      if (current && (current.state === 'comparing' || current.state === 'applying')) host.fail('The restore is still running. Stop it first.');
      current = null;
    },
    async restoreApply(input) {
      const s = current;
      if (!s || s.id !== input.id) host.fail('Compare again: that comparison isn’t there any more.');
      if (s.state !== 'compared') host.fail('Compare again before restoring.');
      const o = host.signedIn(s.target);
      await host.productionCheck(o, input.confirmed, 'This is a production org. Restoring changes real data there.');
      const picked = input.choices.filter((c) => c.putBack || c.rollBack);
      if (!picked.length) {
        const e: SfError = { kind: 'invalid', message: 'Pick something to restore.', name: null };
        throw e;
      }
      for (const x of s.objects) {
        const c = picked.find((p) => p.object === x.name);
        if (c) {
          x.putBack = c.putBack;
          x.rollBack = c.rollBack;
          if (c.rollBack && c.fields) x.changed = Math.min(x.changed, Math.max(0, ...x.fields.filter((f) => c.fields?.includes(f.name)).map((f) => f.count)));
          x.state = 'queued';
        } else if (x.state === 'compared') x.state = 'left';
      }
      s.state = 'applying';
      s.phase = 'undelete';
      s.log = `${s.backup.replace(/\/[^/]+$/, '')}/${s.targetName || s.target} restore ${new Date().toISOString().slice(0, 10)} ${String(new Date().getHours()).padStart(2, '0')}.${String(new Date().getMinutes()).padStart(2, '0')}`;
      stopping = false;
      end();
      apply(s);
      return copy(s);
    },
    async restoreReveal() {
      await new Promise((r) => setTimeout(r, 100));
    },
  };
}
