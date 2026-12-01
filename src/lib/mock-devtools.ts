// Made-up debug logs, trace flags, test runs and coverage for the browser
// preview. Nothing here ships in the app's behaviour.

const MIN = 60_000;

export interface MockUser {
  id: string;
  name: string;
  username: string;
  profile: string;
  lastLogin: string;
}

const id = (prefix: string, n: number) => `${prefix}5j00000${String(n).padStart(5, '0')}AA`.slice(0, 18).padEnd(18, 'A');

export function mockUsers(me: string): MockUser[] {
  const at = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
  return [
    { id: id('005', 1), name: 'Alex Morgan', username: me, profile: 'System Administrator', lastLogin: at(0.2) },
    { id: id('005', 2), name: 'Maya Chen', username: 'maya.chen@acme.example', profile: 'Sales User', lastLogin: at(1.5) },
    { id: id('005', 3), name: 'Omar Haddad', username: 'omar.haddad@acme.example', profile: 'Service Agent', lastLogin: at(3) },
    { id: id('005', 4), name: 'Priya Nair', username: 'priya.nair@acme.example', profile: 'Sales Manager', lastLogin: at(20) },
    { id: id('005', 5), name: 'Integration User', username: 'integration@acme.example', profile: 'Integration', lastLogin: at(0.05) },
    { id: id('005', 6), name: 'Lucas Martin', username: 'lucas.martin@acme.example', profile: 'Marketing User', lastLogin: at(50) },
    { id: id('005', 7), name: 'Sara Ali', username: 'sara.ali@acme.example', profile: 'Service Agent', lastLogin: at(5) },
    { id: id('005', 8), name: 'Automated Process', username: 'autoproc@00d5j00000a1cmeear', profile: '', lastLogin: '' },
  ];
}

/** The org's Automated Process and Platform Integration users. */
export function mockSpecialUsers(me: string) {
  const u = mockUsers(me);
  return [
    { id: u[7].id, kind: 'automatedProcess' as const, name: u[7].name, username: u[7].username },
    { id: id('005', 9), kind: 'platformIntegration' as const, name: 'Platform Integration User', username: 'cloudintegration@00d5j00000a1cmeear' },
  ];
}

interface Shape {
  operation: string;
  request: string;
  application: string;
  location: string;
  status?: string;
  user: number;
  ms: [number, number];
  size: [number, number];
}

const SHAPES: Shape[] = [
  { operation: '/aura', request: 'Application', application: 'Browser', location: 'Monitoring', user: 2, ms: [120, 900], size: [18_000, 160_000] },
  { operation: '/aura', request: 'Application', application: 'Browser', location: 'Monitoring', user: 3, ms: [80, 600], size: [9_000, 90_000] },
  { operation: '/services/data/v62.0/sobjects/Opportunity', request: 'Api', application: 'Unknown', location: 'Monitoring', user: 5, ms: [60, 400], size: [6_000, 60_000] },
  { operation: '/services/data/v62.0/composite/sobjects', request: 'Api', application: 'Unknown', location: 'Monitoring', user: 5, ms: [200, 2400], size: [40_000, 900_000] },
  { operation: '/services/data/v62.0/tooling/executeAnonymous/', request: 'Api', application: 'SfdxCli', location: 'Monitoring', user: 1, ms: [30, 300], size: [3_000, 30_000] },
  { operation: 'BatchApexHandler', request: 'Api', application: 'Unknown', location: 'SystemLog', user: 1, ms: [3_000, 28_000], size: [600_000, 4_800_000] },
  { operation: 'QueueableHandler', request: 'Api', application: 'Unknown', location: 'SystemLog', user: 2, ms: [400, 4_200], size: [20_000, 300_000] },
  { operation: 'FutureHandler', request: 'Api', application: 'Unknown', location: 'SystemLog', user: 3, ms: [200, 1_400], size: [8_000, 80_000] },
  { operation: 'ApexTestHandler', request: 'Api', application: 'Unknown', location: 'SystemLog', user: 1, ms: [900, 9_000], size: [90_000, 1_400_000] },
  { operation: '/apex/QuoteBuilder', request: 'Application', application: 'Browser', location: 'Monitoring', user: 4, ms: [300, 1_800], size: [30_000, 200_000] },
  { operation: 'FlowInterview', request: 'Application', application: 'Browser', location: 'Monitoring', user: 7, ms: [150, 1_100], size: [12_000, 110_000] },
];

const ERRORS = ['Attempt to de-reference a null object', 'System.LimitException: Too many SOQL queries: 101', 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Close date can’t be in the past', 'Assertion Failed: Expected: 3, Actual: 2'];

export interface MockLog {
  id: string;
  userId: string;
  user: string;
  operation: string;
  request: string;
  application: string;
  status: string;
  durationMs: number;
  size: number;
  start: string;
  location: string;
}

/** A pseudo-random number from a seed, so the preview looks the same each time. */
const rand = (seed: number) => {
  const x = Math.sin(seed * 9301 + 49297) * 233280;
  return x - Math.floor(x);
};

export function mockLogs(me: string): MockLog[] {
  const users = mockUsers(me);
  const out: MockLog[] = [];
  let t = Date.now() - 2 * MIN;
  for (let i = 0; i < 64; i++) {
    const shape = SHAPES[Math.floor(rand(i + 1) * SHAPES.length)];
    const r = rand(i + 101);
    const u = users[shape.user - 1];
    const status = i % 9 === 4 ? ERRORS[i % ERRORS.length] : 'Success';
    out.push({
      id: id('07L', 9000 - i),
      userId: u.id,
      user: u.name,
      operation: shape.operation,
      request: shape.request,
      application: shape.application,
      status,
      durationMs: Math.round(shape.ms[0] + r * (shape.ms[1] - shape.ms[0])),
      size: Math.round(shape.size[0] + rand(i + 7) * (shape.size[1] - shape.size[0])),
      start: new Date(t).toISOString(),
      location: shape.location,
    });
    t -= Math.round((2 + rand(i + 33) * 40) * MIN);
  }
  return out;
}

/** A believable log for a row in the list. */
export function mockLogBody(l: MockLog): string {
  const lines: string[] = ['64.0 APEX_CODE,FINEST;APEX_PROFILING,INFO;CALLOUT,INFO;DB,FINEST;NBA,INFO;SYSTEM,DEBUG;VALIDATION,INFO;VISUALFORCE,INFO;WAVE,INFO;WORKFLOW,INFO'];
  let ns = 1_204_000;
  const d = new Date(l.start);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  const stamp = (event: string, rest = '', step = 120_000) => {
    ns += step;
    const at = new Date(d.getTime() + ns / 1e6);
    lines.push(`${p(at.getHours())}:${p(at.getMinutes())}:${p(at.getSeconds())}.${p(at.getMilliseconds() % 1000, 1)} (${ns})|${event}${rest ? `|${rest}` : ''}`);
  };
  const total = l.durationMs * 1e6;
  const isBatch = l.operation.includes('Batch');
  const isTest = l.operation.includes('Test');
  const trigger = l.operation.includes('composite') || l.operation.includes('sobjects') ? 'OpportunityTrigger on Opportunity trigger event BeforeUpdate' : null;
  stamp('USER_INFO', `[EXTERNAL]|${l.userId}|${l.user}|(GMT+02:00) Eastern European Standard Time (Africa/Cairo)|GMT+02:00`);
  stamp('EXECUTION_STARTED');
  stamp('CODE_UNIT_STARTED', `[EXTERNAL]|${isBatch ? '01p5j00000BatchAA|AccountRollupBatch' : isTest ? '01p5j00000TestsAA|OpportunityServiceTest.closesWonDeals' : 'apex://OpportunityController/ACTION$load'}`);
  stamp('USER_DEBUG', `[12]|DEBUG|Loading ${isBatch ? '200 accounts' : 'opportunity 0065j00000Qx8RtAAJ'}`);
  stamp('SOQL_EXECUTE_BEGIN', '[14]|Aggregations:0|SELECT Id, Name, StageName, Amount, AccountId FROM Opportunity WHERE Id = :tmpVar1');
  stamp('SOQL_EXECUTE_END', '[14]|Rows:1', 2_400_000);
  if (trigger) {
    stamp('CODE_UNIT_STARTED', `[EXTERNAL]|01q5j00000TrigAA|${trigger}`);
    stamp('USER_DEBUG', '[8]|INFO|Validating 1 opportunity');
  }
  const loops = isBatch ? 12 : l.status.includes('SOQL') ? 101 : 4;
  for (let i = 0; i < Math.min(loops, 101); i++) {
    if (l.status.includes('SOQL') && i === 100) break;
    stamp('SOQL_EXECUTE_BEGIN', '[37]|Aggregations:0|SELECT Id, Quantity, UnitPrice, Product2.Name FROM OpportunityLineItem WHERE OpportunityId = :tmpVar1', 300_000);
    stamp('SOQL_EXECUTE_END', `[37]|Rows:${3 + (i % 5)}`, 1_100_000 + (i % 3) * 400_000);
  }
  stamp('DML_BEGIN', '[52]|Op:Update|Type:Opportunity|Rows:1');
  stamp('DML_END', '[52]', 6_200_000);
  if (trigger) stamp('CODE_UNIT_FINISHED', trigger, 800_000);
  if (l.operation.includes('composite')) {
    stamp('CALLOUT_REQUEST', '[71]|System.HttpRequest[Endpoint=callout:Billing/invoices, Method=POST]');
    stamp('CALLOUT_RESPONSE', '[71]|System.HttpResponse[Status=Created, StatusCode=201]', 180_000_000);
  }
  stamp('DML_BEGIN', '[60]|Op:Insert|Type:Task|Rows:2');
  stamp('DML_END', '[60]', 3_100_000);
  stamp('USER_DEBUG', '[63]|DEBUG|{\n  "stage" : "Closed Won",\n  "amount" : 48000\n}');
  if (l.status !== 'Success') {
    const msg = l.status.includes('SOQL') ? 'System.LimitException: Too many SOQL queries: 101' : l.status.startsWith('Attempt') ? 'System.NullPointerException: Attempt to de-reference a null object' : l.status;
    stamp('EXCEPTION_THROWN', `[${l.status.includes('SOQL') ? 37 : 44}]|${msg}`);
    stamp('FATAL_ERROR', `${msg}\n\nClass.OpportunityService.applyDiscounts: line 44, column 1\nClass.OpportunityController.load: line 19, column 1`);
  } else {
    stamp('USER_DEBUG', '[66]|INFO|Done');
  }
  const soql = Math.min(loops, 100) + 1;
  ns = Math.max(ns, total - 2_000_000);
  stamp('CUMULATIVE_LIMIT_USAGE');
  stamp(
    'LIMIT_USAGE_FOR_NS',
    `(default)|\n  Number of SOQL queries: ${soql} out of 100\n  Number of query rows: ${soql * 4} out of 50000\n  Number of SOSL queries: 0 out of 20\n  Number of DML statements: 2 out of 150\n  Number of Publish Immediate DML: 0 out of 150\n  Number of DML rows: 3 out of 10000\n  Maximum CPU time: ${Math.round(l.durationMs * 0.46)} out of ${isBatch ? 60000 : 10000}\n  Maximum heap size: ${120_000 + (l.size % 900_000)} out of ${isBatch ? 12000000 : 6000000}\n  Number of callouts: ${l.operation.includes('composite') ? 1 : 0} out of 100\n  Number of Email Invocations: 0 out of 10\n  Number of future calls: 0 out of 50\n  Number of queueable jobs added to the queue: 0 out of 50\n  Number of Mobile Apex push calls: 0 out of 10`,
    0,
  );
  stamp('CUMULATIVE_LIMIT_USAGE_END');
  stamp('CODE_UNIT_FINISHED', isBatch ? 'AccountRollupBatch' : isTest ? 'OpportunityServiceTest.closesWonDeals' : 'apex://OpportunityController/ACTION$load', 300_000);
  stamp('EXECUTION_FINISHED');
  return `${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------------------
// Tests and coverage
// ---------------------------------------------------------------------------

export const TEST_CLASSES: { name: string; methods: string[] }[] = [
  { name: 'AccountRollupBatchTest', methods: ['rollsUpOpenOpportunities', 'skipsInactiveAccounts', 'handlesEmptyScope'] },
  { name: 'AccountServiceTest', methods: ['createsAccountWithDefaults', 'mergesDuplicates', 'rejectsMissingName', 'updatesBillingAddress'] },
  { name: 'BillingCalloutTest', methods: ['postsInvoice', 'retriesOnTimeout', 'logsFailedResponse'] },
  { name: 'CaseEscalationTest', methods: ['escalatesHighPriority', 'notifiesOwner', 'ignoresClosedCases'] },
  { name: 'ContactTriggerTest', methods: ['setsMailingCountry', 'blocksDuplicateEmail'] },
  { name: 'LeadConversionTest', methods: ['convertsQualifiedLead', 'keepsCampaignHistory', 'assignsOwnerByTerritory', 'skipsUnqualified'] },
  { name: 'OpportunityServiceTest', methods: ['closesWonDeals', 'appliesDiscounts', 'calculatesForecast', 'rejectsPastCloseDate', 'splitsRevenue'] },
  { name: 'OpportunityTriggerTest', methods: ['updatesStageHistory', 'createsFollowUpTask'] },
  { name: 'PricingEngineTest', methods: ['tieredPricing', 'volumeDiscount', 'currencyConversion', 'roundsToCents'] },
  { name: 'QuoteBuilderControllerTest', methods: ['loadsLineItems', 'savesQuote', 'clonesQuote'] },
  { name: 'TerritoryAssignmentTest', methods: ['assignsByPostalCode', 'fallsBackToQueue'] },
  { name: 'WebhookReceiverTest', methods: ['acceptsSignedPayload', 'rejectsBadSignature', 'upsertsOrder'] },
];

export const FAILURES: Record<string, { message: string; stack: string }> = {
  'OpportunityServiceTest.appliesDiscounts': { message: 'System.AssertException: Assertion Failed: Expected: 43200.00, Actual: 48000.00', stack: 'Class.OpportunityServiceTest.appliesDiscounts: line 58, column 1' },
  'BillingCalloutTest.retriesOnTimeout': { message: 'System.NullPointerException: Attempt to de-reference a null object', stack: 'Class.BillingCallout.send: line 72, column 1\nClass.BillingCalloutTest.retriesOnTimeout: line 31, column 1' },
};

export const COVERED: { name: string; trigger?: boolean; total: number; pct: number }[] = [
  { name: 'AccountRollupBatch', total: 84, pct: 92 },
  { name: 'AccountService', total: 212, pct: 88 },
  { name: 'BillingCallout', total: 146, pct: 61 },
  { name: 'CaseEscalation', total: 98, pct: 79 },
  { name: 'ContactTrigger', trigger: true, total: 22, pct: 100 },
  { name: 'ContactTriggerHandler', total: 64, pct: 84 },
  { name: 'LeadConversionService', total: 176, pct: 73 },
  { name: 'OpportunityController', total: 58, pct: 45 },
  { name: 'OpportunityService', total: 248, pct: 81 },
  { name: 'OpportunityTrigger', trigger: true, total: 18, pct: 94 },
  { name: 'PricingEngine', total: 190, pct: 96 },
  { name: 'QuoteBuilderController', total: 122, pct: 68 },
  { name: 'TerritoryAssignment', total: 74, pct: 89 },
  { name: 'WebhookReceiver', total: 133, pct: 77 },
];

export const ORG_ONLY: { name: string; trigger?: boolean; total: number; pct: number }[] = [
  { name: 'CampaignMemberTrigger', trigger: true, total: 16, pct: 0 },
  { name: 'LegacyImportUtil', total: 310, pct: 12 },
  { name: 'DataCleanupScheduler', total: 46, pct: 0 },
  { name: 'EmailTemplateRenderer', total: 88, pct: 52 },
  { name: 'InvoicePdfController', total: 104, pct: 70 },
];

export const classId = (name: string) => {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 99_999;
  return id('01p', h);
};
export const triggerId = (name: string) => classId(name).replace(/^01p/, '01q');

/** Apex classes or triggers for the trace flag search. */
export function mockCode(kind: 'class' | 'trigger', search: string) {
  const q = search.trim().toLowerCase();
  const all = [...COVERED, ...ORG_ONLY, ...TEST_CLASSES.map((c) => ({ name: c.name, trigger: false }))].filter((c) => !!c.trigger === (kind === 'trigger'));
  const rows = all.map((c) => ({ id: kind === 'trigger' ? triggerId(c.name) : classId(c.name), name: c.name, namespace: '', object: kind === 'trigger' ? c.name.replace(/Trigger$/, '') : '' }));
  if (kind === 'class') rows.push({ id: classId('dlrs.RollupService'), name: 'RollupService', namespace: 'dlrs', object: '' });
  return rows.filter((r) => !q || r.name.toLowerCase().includes(q)).sort((a, b) => (a.namespace || '').localeCompare(b.namespace || '') || a.name.localeCompare(b.name)).slice(0, 25);
}

/** A short Apex class or trigger for the coverage view. */
export function mockSource(name: string, trigger: boolean): string {
  if (trigger) {
    const object = name.replace(/Trigger$/, '');
    return `trigger ${name} on ${object} (before insert, before update, after insert, after update) {
    if (Trigger.isBefore) {
        ${object}TriggerHandler.beforeSave(Trigger.new, Trigger.oldMap);
    } else {
        ${object}TriggerHandler.afterSave(Trigger.new, Trigger.oldMap);
    }
}
`;
  }
  return `public with sharing class ${name} {
    public class ${name}Exception extends Exception {}

    private static final Decimal MAX_DISCOUNT = 0.25;

    public static List<Opportunity> openDeals(Set<Id> accountIds) {
        if (accountIds == null || accountIds.isEmpty()) {
            return new List<Opportunity>();
        }
        return [
            SELECT Id, Name, StageName, Amount, CloseDate
            FROM Opportunity
            WHERE AccountId IN :accountIds AND IsClosed = false
            ORDER BY CloseDate
        ];
    }

    public static Decimal discounted(Decimal amount, Decimal rate) {
        if (amount == null) {
            throw new ${name}Exception('Amount is required');
        }
        Decimal r = Math.min(rate == null ? 0 : rate, MAX_DISCOUNT);
        return (amount * (1 - r)).setScale(2);
    }

    public static void closeWon(List<Opportunity> deals) {
        List<Task> followUps = new List<Task>();
        for (Opportunity o : deals) {
            o.StageName = 'Closed Won';
            if (o.Amount > 100000) {
                followUps.add(new Task(WhatId = o.Id, Subject = 'Executive thank-you', ActivityDate = Date.today().addDays(2)));
            }
        }
        update deals;
        if (!followUps.isEmpty()) {
            insert followUps;
        }
    }

    public static Map<Id, Decimal> forecastByOwner(List<Opportunity> deals) {
        Map<Id, Decimal> out = new Map<Id, Decimal>();
        for (Opportunity o : deals) {
            Decimal sum = out.containsKey(o.OwnerId) ? out.get(o.OwnerId) : 0;
            out.put(o.OwnerId, sum + (o.Amount == null ? 0 : o.Amount * o.Probability / 100));
        }
        return out;
    }

    @TestVisible
    private static String describe(Opportunity o) {
        return o.Name + ' (' + o.StageName + ')';
    }
}
`;
}

/** Lines tests ran and missed in `mockSource`, at about `pct`. */
export function mockLines(source: string, pct: number): { covered: number[]; uncovered: number[] } {
  const covered: number[] = [];
  const uncovered: number[] = [];
  const exec = source.split('\n').map((l, i) => ({ n: i + 1, l: l.trim() })).filter(({ l }) => l && !/^[{}]+\)?;?$/.test(l) && !l.startsWith('//') && !l.startsWith('@') && !/^(public|private|global)( with sharing| without sharing)? class /.test(l) && !l.startsWith('FROM') && !l.startsWith('WHERE') && !l.startsWith('ORDER') && !l.startsWith('SELECT') && l !== '];');
  const miss = Math.round(exec.length * (1 - pct / 100));
  // Miss the error paths and the last helpers first, as real gaps often are.
  const order = [...exec].sort((a, b) => Number(/throw|isEmpty\(\)\) \{|followUps\.isEmpty|describe|return o\.Name|insert followUps/.test(b.l)) - Number(/throw|isEmpty\(\)\) \{|followUps\.isEmpty|describe|return o\.Name|insert followUps/.test(a.l)) || b.n - a.n);
  const missed = new Set(order.slice(0, miss).map((x) => x.n));
  for (const x of exec) (missed.has(x.n) ? uncovered : covered).push(x.n);
  return { covered, uncovered };
}
