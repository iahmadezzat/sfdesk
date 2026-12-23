import { describe, expect, it } from 'vitest';
import {
  canCopyObject,
  copyChoiceList,
  copyCreatedText,
  copyNodes,
  copyNotes,
  copyProgress,
  copySummary,
  copyTone,
  copyTotals,
  defaultCopyChoices,
  defaultPair,
  familyOf,
  lostLookups,
  matchedText,
  relatedOf,
  togglePath,
  type CopyObject,
  type CopyStatus,
} from './orgcopy';
import type { ObjectInfo } from './soql';
import type { Org } from './types';

const org = (name: string, kind: Org['kind'], username: string, host: string, more: Partial<Org> = {}): Org =>
  ({ name, kind, detectedKind: kind, username, alias: name, target: name, orgId: `00D${name.padEnd(12, 'x').slice(0, 12)}`, instanceHost: host, instanceUrl: `https://${host}`, signedIn: true, devHubUsername: null, ...more }) as Org;

const prod = org('acme-prod', 'prod', 'admin@acme.example', 'acme.my.salesforce.com');
const uat = org('acme-uat', 'sandbox', 'admin@acme.example.uat', 'acme--uat.sandbox.my.salesforce.com');
const dev1 = org('acme-dev1', 'sandbox', 'admin@acme.example.dev1', 'acme--dev1.sandbox.my.salesforce.com', { signedIn: false });
const other = org('other', 'prod', 'me@other.example', 'other.my.salesforce.com');
const scratch = org('cart', 'scratch', 'test@example.com', 'ruby.scratch.my.salesforce.com', { devHubUsername: prod.username });
const all = [scratch, dev1, uat, other, prod];

const object = (o: Partial<CopyObject>): CopyObject => ({
  name: 'Account',
  label: 'Account',
  picked: true,
  state: 'ready',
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
  ...o,
});

const status = (s: Partial<CopyStatus>): CopyStatus => ({
  id: 1,
  from: prod.username,
  fromName: 'acme-prod',
  to: uat.username,
  toName: 'acme-uat',
  state: 'checked',
  phase: 'compare',
  started: '2026-12-23T20:00:00Z',
  finished: null,
  error: null,
  signIn: null,
  objects: [],
  read: 0,
  emailsOff: true,
  storage: null,
  linked: 0,
  log: null,
  ...s,
});

describe('from and to', () => {
  it('offers production and the sandboxes of one family', () => {
    expect(familyOf(uat, all, {}, {}).map((o) => o.name)).toEqual(['acme-prod', 'acme-dev1', 'acme-uat']);
    expect(familyOf(other, all, {}, {}).map((o) => o.name)).toEqual(['other']);
    expect(familyOf(scratch, all, {}, {})).toEqual([]);
  });

  it('starts into a sandbox, never into production', () => {
    const family = familyOf(prod, all, {}, {});
    expect(defaultPair(prod, family)).toEqual({ from: prod, to: uat });
    expect(defaultPair(uat, family)).toEqual({ from: prod, to: uat });
    expect(defaultPair(uat, [uat, dev1])).toEqual({ from: dev1, to: uat });
    expect(defaultPair(prod, [prod])).toBeNull();
    // Another user of the same org isn't another org.
    const again = { ...prod, username: 'bo@acme.example', name: 'acme-bo' };
    expect(defaultPair(prod, [prod, again])).toBeNull();
  });
});

describe('what to copy', () => {
  const names = ['Account', 'AccountHistory', 'AccountShare', 'Contact', 'Case', 'Zebra', 'Invoice__c', 'Task'];
  const info = {
    name: 'Account',
    fields: [],
    childRelationships: [
      { relationshipName: 'Zebras', childSObject: 'Zebra', field: 'AccountId' },
      { relationshipName: 'Histories', childSObject: 'AccountHistory', field: 'AccountId', cascadeDelete: true },
      { relationshipName: 'Invoices__r', childSObject: 'Invoice__c', field: 'Account__c' },
      { relationshipName: 'Cases', childSObject: 'Case', field: 'AccountId' },
      { relationshipName: 'Contacts', childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
      { relationshipName: 'Attachments', childSObject: 'Attachment', field: 'ParentId' },
      { relationshipName: 'OpenActivities', childSObject: 'OpenActivity', field: 'AccountId' },
      { relationshipName: 'Hidden', childSObject: 'NotInThisOrg', field: 'AccountId' },
      { relationshipName: 'Cases2', childSObject: 'Case', field: 'AccountId' },
    ],
  } as unknown as ObjectInfo;

  it('lists related records people want first, without Salesforce’s own', () => {
    expect(relatedOf(info, names).map((r) => `${r.object}.${r.field}${r.common ? '' : ' (more)'}`)).toEqual(['Contact.AccountId', 'Case.AccountId', 'Invoice__c.Account__c', 'Zebra.AccountId (more)']);
  });

  it('knows which objects can’t be copied', () => {
    for (const n of ['User', 'ContentVersion', 'AccountHistory', 'Rate__mdt', 'Ping__e', 'OpenActivity']) expect(canCopyObject(n), n).toBe(false);
    for (const n of ['Account', 'Invoice__c', 'Product2', 'Task']) expect(canCopyObject(n), n).toBe(true);
  });

  it('picks parents with their children and drops children with their parents', () => {
    const lines = 'Opportunity.AccountId/OpportunityLineItem.OpportunityId';
    const picked = togglePath(new Set(['Contact.AccountId']), lines);
    expect([...picked].sort()).toEqual(['Contact.AccountId', 'Opportunity.AccountId', lines]);
    expect([...togglePath(picked, 'Opportunity.AccountId')]).toEqual(['Contact.AccountId']);
    expect(copyNodes('Account', picked)).toEqual([
      { object: 'Account' },
      { object: 'Contact', field: 'AccountId', parent: 0 },
      { object: 'Opportunity', field: 'AccountId', parent: 0 },
      { object: 'OpportunityLineItem', field: 'OpportunityId', parent: 2 },
    ]);
  });
});

describe('a check', () => {
  const s = status({
    objects: [
      object({ fresh: 5, blocked: 1, differs: 3, blockedWhy: 'It needs its Region.' }),
      object({ name: 'Contact', label: 'Contact', fresh: 2, keepsCreated: true }),
      object({ name: 'Order', label: 'Order', fresh: 4, canInsert: false }),
      object({ name: 'Visit__c', label: 'Visit__c', state: 'failed', message: 'Not there.' }),
    ],
  });

  it('copies what’s new and updates nothing until asked', () => {
    const choices = defaultCopyChoices(s);
    expect(copyChoiceList(s, choices)).toEqual([
      { object: 'Account', copy: true, update: false },
      { object: 'Contact', copy: true, update: false },
    ]);
    expect(copyTotals(s, choices)).toEqual({ insert: 6, update: 0, objects: 2, keepCreated: 2 });
    choices.Account = { copy: false, update: true };
    expect(copyTotals(s, choices)).toEqual({ insert: 2, update: 3, objects: 2, keepCreated: 2 });
  });

  it('says what to know about each object', () => {
    const o = object({
      fresh: 4,
      blocked: 1,
      blockedWhy: 'It needs its Region, and that record isn’t in the target.',
      missingFields: ['A', 'B', 'C', 'D'],
      blank: [
        { field: 'OwnerId', label: 'Owner', objects: ['User', 'Group'], count: 2 },
        { field: 'CreatedById', label: 'Created By', objects: ['User'], count: 3 },
        { field: 'ParentId', label: 'Parent Account', objects: ['Account'], count: 1 },
      ],
    });
    // Salesforce fills in people; only the parent is lost.
    expect(lostLookups(o)).toBe(1);
    expect(copyNotes(o, 'acme-uat').map((n) => n.text)).toEqual([
      '1 record can’t go in. It needs its Region, and that record isn’t in the target.',
      'You’ll own 2 records: their owners have no active user in acme-uat.',
      'Created By shows you on 3 records: acme-uat doesn’t have the user.',
      'Parent Account stays blank on 1 record: acme-uat doesn’t have the Account it points to.',
      'acme-uat can’t take 4 fields: A, B, C and 1 more.',
    ]);
    expect(copyNotes(s.objects[3], 'acme-uat')).toEqual([{ tone: 'red', text: 'Not there.' }]);
    expect(matchedText(object({ byId: 3, byCopy: 1 }))).toBe('Recognized 3 by record ID and 1 from an earlier copy');
    expect(copyCreatedText({ insert: 2, keepCreated: 2 })).toBe('They keep their Created By and Created Date.');
  });
});

describe('a copy', () => {
  const done = status({ state: 'done', phase: 'summary', objects: [object({ copy: true, update: true, fresh: 5, differs: 3, inserted: 4, updated: 3, failed: 1 }), object({ name: 'Case', state: 'left', fresh: 9 })] });

  it('sums up what it did', () => {
    expect(copyProgress(done)).toBe(1);
    expect(copySummary(done)).toBe('Copied to acme-uat: added 4 records and updated 3 in 1 object. 1 record failed.');
    expect(copyTone(done)).toBe('amber');
    const partly = status({ state: 'done', objects: [object({ copy: true, fresh: 2, inserted: 2, partly: 1, problems: [{ id: '003', message: 'No account.' }] })] });
    expect(copySummary(partly)).toBe('Copied to acme-uat: added 2 records in 1 object. 1 record is missing something.');
    expect(copyTone(partly)).toBe('amber');
    expect(copySummary(status({ state: 'stopped', objects: [object({ copy: true, fresh: 5 })] }))).toBe('Stopped: nothing was written.');
    expect(copyTone(status({ state: 'done' }))).toBe('green');
    expect(copyTone(status({ state: 'failed' }))).toBe('red');
  });
});
