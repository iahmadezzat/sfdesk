// Copy between orgs in the browser preview: pretends to read both orgs, with a
// few records that are there already, some that differ and a lookup nothing can
// be pointed at, then to copy them, with one record Salesforce refuses.
//
// URL switches (with ?view=data, on the Copy tab):
//   &copy=checked   opens on a finished check of acme-prod and acme-uat
//   &copy=done      ...and on the finished copy

import type { Backend } from './backend';
import type { BlankLookup, CopyInput, CopyObject, CopyStatus } from './orgcopy';
import type { SfError } from './types';

interface Host {
  signedIn(target: string): { username: string; orgId?: string };
  productionCheck(o: unknown, confirmed: string | null, message: string): Promise<void>;
  fail(message: string, name?: string): never;
}

export type OrgCopyCalls = Pick<Backend, 'copyCheck' | 'copyStatus' | 'copyStop' | 'copyClear' | 'copyStart' | 'copyReveal'>;

interface Numbers {
  label: string;
  fresh: number;
  same: number;
  differs?: number;
  fields?: [string, string, number][];
  blank?: BlankLookup[];
  missing?: string[];
  /** How the ones there were found: by ID unless it says otherwise. */
  by?: 'copy' | 'field';
}

/** What the pretend orgs hold, per object. */
const RECORDS: Record<string, Numbers> = {
  Account: { label: 'Account', fresh: 38, same: 204, differs: 11, fields: [['Phone', 'Account Phone', 7], ['Industry', 'Industry', 3], ['BillingCity', 'Billing City', 2]], blank: [{ field: 'OwnerId', label: 'Owner', objects: ['User'], count: 3 }] },
  Contact: { label: 'Contact', fresh: 96, same: 512, differs: 24, fields: [['Title', 'Title', 15], ['MobilePhone', 'Mobile Phone', 9]] },
  Opportunity: { label: 'Opportunity', fresh: 57, same: 180, differs: 16, fields: [['StageName', 'Stage', 14], ['Amount', 'Amount', 6]] },
  OpportunityLineItem: { label: 'Opportunity Product', fresh: 143, same: 402 },
  Case: { label: 'Case', fresh: 71, same: 95 },
  Task: { label: 'Task', fresh: 210, same: 0 },
  Invoice__c: { label: 'Invoice', fresh: 64, same: 120, by: 'field', missing: ['Legacy Code'] },
  Invoice_Line__c: { label: 'Invoice Line', fresh: 188, same: 344, by: 'field' },
  Product2: { label: 'Product', fresh: 4, same: 0 },
  PricebookEntry: { label: 'Price Book Entry', fresh: 6, same: 0 },
};

/** Objects that come along with others. */
const BRINGS: Record<string, string[]> = { OpportunityLineItem: ['Product2', 'PricebookEntry'] };

const hash = (s: string) => [...s].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7);
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

export function mockOrgCopyCalls(host: Host): OrgCopyCalls {
  let current: CopyStatus | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let started = 0;
  let stopping = false;
  const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
  const end = () => {
    if (timer) clearInterval(timer);
    timer = null;
  };
  const busy = () => !!current && (current.state === 'checking' || current.state === 'copying');

  const object = (name: string, picked: boolean): CopyObject => ({
    name,
    label: RECORDS[name]?.label ?? name.replace(/__c$/, '').replace(/_/g, ' '),
    picked,
    state: 'reading',
    message: null,
    records: 0,
    fresh: 0,
    made: 0,
    same: 0,
    differs: 0,
    byId: 0,
    byCopy: 0,
    byField: 0,
    fields: [],
    missingFields: [],
    blank: [],
    blocked: 0,
    blockedWhy: null,
    canInsert: true,
    canUpdate: true,
    keepsCreated: false,
    copy: false,
    update: false,
    inserted: 0,
    updated: 0,
    failed: 0,
    partly: 0,
    problems: [],
  });

  const fill = (o: CopyObject, input: CopyInput) => {
    const n = RECORDS[o.name] ?? { label: o.label, fresh: hash(o.name) % 60, same: hash(o.name) % 90 };
    const cut = (v: number) => (input.condition.trim() || input.limit ? Math.ceil(v / 4) : v);
    o.fresh = cut(n.fresh);
    o.same = cut(n.same);
    o.differs = cut(n.differs ?? 0);
    o.fields = (n.fields ?? []).map(([name, label, count]) => ({ name, label, count: cut(count) }));
    o.records = o.fresh + o.same + o.differs;
    const there = o.same + o.differs;
    if (n.by === 'field') o.byField = there;
    else o.byId = there;
    o.blank = (n.blank ?? []).map((b) => ({ ...b, count: Math.min(b.count, o.fresh) }));
    o.missingFields = n.missing ?? [];
    if (!input.parents && o.name === 'Contact') o.blank.push({ field: 'ReportsToId', label: 'Reports To', objects: ['Contact'], count: 5 });
    o.state = 'ready';
  };

  const check = (input: CopyInput, quick = false): CopyStatus => {
    const names: string[] = [];
    for (const n of input.nodes) if (!names.includes(n.object)) names.push(n.object);
    const s: CopyStatus = {
      id: ++started,
      from: host.signedIn(input.from).username,
      fromName: input.fromName,
      to: host.signedIn(input.to).username,
      toName: input.toName,
      state: 'checking',
      phase: 'describe',
      started: iso(Date.now()),
      finished: null,
      error: null,
      signIn: null,
      objects: names.map((n) => object(n, true)),
      read: 0,
      emailsOff: input.emailsOff,
      storage: null,
      linked: 0,
      log: null,
    };
    current = s;
    stopping = false;
    end();
    const steps: CopyStatus['phase'][] = ['describe', 'read', 'read', 'parents', 'compare', 'compare'];
    let at = 0;
    const tick = () => {
      if (stopping) {
        s.state = 'stopped';
        s.finished = iso(Date.now());
        end();
        return;
      }
      s.phase = steps[Math.min(at, steps.length - 1)];
      if (at === 2) for (const o of s.objects) fill(o, input);
      if (at === 3) {
        for (const n of names.flatMap((n) => BRINGS[n] ?? [])) {
          if (s.objects.some((o) => o.name === n)) continue;
          const o = object(n, false);
          fill(o, input);
          s.objects.push(o);
        }
      }
      s.read = s.objects.reduce((n, o) => n + o.records, 0);
      if (++at > steps.length) {
        s.storage = { neededMb: Math.ceil((s.objects.reduce((n, o) => n + o.fresh, 0) * 2) / 1024), freeMb: 143 };
        s.state = 'checked';
        s.finished = iso(Date.now());
        end();
      }
    };
    if (quick) while (s.state === 'checking') tick();
    else timer = setInterval(tick, 700);
    return s;
  };

  const write = (s: CopyStatus, quick = false) => {
    const picked = s.objects.filter((o) => o.copy || o.update);
    const tick = () => {
      const now = picked.find((o) => o.state === 'queued' || o.state === 'copying');
      if (stopping || !now) {
        for (const o of picked) if (o.state === 'queued' || o.state === 'copying') o.state = o.inserted + o.updated ? 'done' : 'skipped';
        s.state = stopping ? 'stopped' : 'done';
        s.phase = 'summary';
        s.finished = iso(Date.now());
        end();
        return;
      }
      now.state = 'copying';
      s.phase = 'insert';
      const refused = now.name === 'Case' ? 1 : 0;
      if (now.copy && now.inserted + now.failed < now.fresh) {
        now.inserted = Math.min(now.fresh - refused, now.inserted + 60);
        if (now.inserted + refused === now.fresh && refused && !now.failed) {
          now.failed = refused;
          now.problems.push({ id: '5005j00000CaseRefuAAB', message: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Closed cases need a resolution.' });
        }
        return;
      }
      if (now.update && now.updated < now.differs) {
        s.phase = 'update';
        now.updated = now.differs;
        return;
      }
      if (now.name === 'Contact' && now.copy) s.linked = 12;
      now.state = 'done';
    };
    if (quick) while (s.state === 'copying') tick();
    else timer = setInterval(tick, 500);
  };

  const begin = (s: CopyStatus, choices: { object: string; copy: boolean; update: boolean }[]) => {
    for (const o of s.objects) {
      const c = choices.find((x) => x.object === o.name);
      if (c) Object.assign(o, { copy: c.copy, update: c.update, state: 'queued' });
      else if (o.state === 'ready') o.state = 'left';
    }
    const d = new Date();
    const two = (n: number) => String(n).padStart(2, '0');
    s.state = 'copying';
    s.phase = 'insert';
    s.started = iso(Date.now());
    s.finished = null;
    s.log = `~/Downloads/${s.fromName} to ${s.toName} copy ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}.${two(d.getMinutes())}`;
  };

  // A preview that opens on a finished check or copy.
  const mode = new URLSearchParams(window.location.search).get('copy');
  if (mode === 'checked' || mode === 'done') {
    const nodes = [
      { object: 'Account' },
      { object: 'Contact', field: 'AccountId', parent: 0 },
      { object: 'Opportunity', field: 'AccountId', parent: 0 },
      { object: 'Case', field: 'AccountId', parent: 0 },
      { object: 'Invoice__c', field: 'Account__c', parent: 0 },
      { object: 'OpportunityLineItem', field: 'OpportunityId', parent: 2 },
    ];
    const s = check({ from: 'admin@acme.example', fromName: 'acme-prod', to: 'admin@acme.example.uat', toName: 'acme-uat', nodes, condition: '', limit: null, parents: true, emailsOff: true }, true);
    if (mode === 'done') {
      begin(s, s.objects.map((o) => ({ object: o.name, copy: true, update: o.name === 'Opportunity' })));
      write(s, true);
      s.started = iso(Date.now() - 47_000);
    }
  }

  const invalid = (message: string): never => {
    const e: SfError = { kind: 'invalid', message, name: null };
    throw e;
  };

  return {
    async copyCheck(input) {
      if (busy()) invalid('A copy is already running. Wait for it, or stop it.');
      host.signedIn(input.from);
      host.signedIn(input.to);
      await new Promise((r) => setTimeout(r, 300));
      return copy(check(input));
    },
    async copyStatus() {
      return current ? copy(current) : null;
    },
    async copyStop() {
      if (busy()) stopping = true;
    },
    async copyClear() {
      if (busy()) invalid('The copy is still running. Stop it first.');
      current = null;
    },
    async copyStart(input) {
      const s = current;
      if (!s || s.id !== input.id) return invalid('Check again: that check isn’t there any more.');
      if (s.state !== 'checked') invalid('Check again before copying.');
      if (!input.choices.length) invalid('Pick something to copy.');
      await host.productionCheck(host.signedIn(s.to), input.confirmed, 'This is a production org. Copying changes real data there.');
      begin(s, input.choices);
      stopping = false;
      end();
      write(s);
      return copy(s);
    },
    async copyReveal() {
      await new Promise((r) => setTimeout(r, 100));
    },
  };
}
