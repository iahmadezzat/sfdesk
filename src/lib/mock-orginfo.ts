// Made-up org details, limits, licenses and installed packages for the browser
// preview. Nothing here ships in the app's behaviour.

const DAY = 86_400_000;

/** What the preview knows about a connection. */
export interface MockOrgRef {
  username: string;
  alias?: string | null;
  orgId?: string;
  isSandbox?: boolean;
  isDevHub?: boolean;
  scratch?: boolean;
  expirationDate?: string;
}

export type Shape = 'enterprise' | 'devhub' | 'sandbox' | 'developer' | 'scratch';

export function shapeOf(o: MockOrgRef): Shape {
  if (o.scratch) return 'scratch';
  if (o.isSandbox) return 'sandbox';
  if (o.isDevHub) return 'devhub';
  if (/dev-ed|trailhead/.test(o.alias ?? '') || /dev-ed|playground/.test(o.username)) return 'developer';
  return 'enterprise';
}

const date = (offsetDays: number) => new Date(Date.now() + offsetDays * DAY).toISOString().slice(0, 10);
const sfTime = (iso: string) => iso.replace('Z', '+0000');

export function mockOverview(o: MockOrgRef) {
  const shape = shapeOf(o);
  const base = {
    id: o.orgId ?? '00D5j00000A1cmEEAR',
    name: 'Acme Inc',
    edition: 'Enterprise Edition',
    instance: 'NA224',
    sandbox: false,
    trialExpires: null as string | null,
    namespace: null as string | null,
    language: 'en_US',
    locale: 'en_US',
    timeZone: 'America/Los_Angeles',
    currency: 'USD',
    created: sfTime('2014-03-03T17:42:10.000Z'),
    city: 'San Francisco',
    state: 'CA',
    country: 'US',
    fiscalYearStart: 2,
  };
  const org =
    shape === 'sandbox'
      ? { ...base, instance: 'CS171', sandbox: true, created: sfTime(new Date(Date.now() - 41 * DAY).toISOString()) }
      : shape === 'devhub'
        ? { ...base, instance: 'NA211', name: 'Acme Inc (Dev Hub)', created: sfTime('2019-06-12T09:15:00.000Z') }
        : shape === 'scratch'
          ? { ...base, name: 'Acme Feature Org', edition: 'Developer Edition', instance: 'CS203', trialExpires: o.expirationDate ?? date(2), created: sfTime(new Date(Date.now() - 5 * DAY).toISOString()), city: null, state: null, timeZone: 'Europe/London', locale: 'en_GB', currency: 'GBP', fiscalYearStart: 1 }
          : shape === 'developer'
            ? { ...base, name: o.alias === 'trailhead-pg' ? 'Trailhead Playground' : 'Ahmad Dev Org', edition: 'Developer Edition', instance: 'USA694S', namespace: o.alias === 'my-dev-ed' ? 'sfdeskdemo' : null, created: sfTime('2022-09-21T11:02:00.000Z'), city: 'Cairo', state: null, country: 'EG', timeZone: 'Africa/Cairo', locale: 'en_US', currency: 'EGP', fiscalYearStart: 1 }
            : o.alias === 'partner-demo'
              ? { ...base, name: 'Partner Demo Co', instance: 'EU45', city: 'Dublin', state: null, country: 'IE', timeZone: 'Europe/Dublin', locale: 'en_IE', currency: 'EUR', language: 'en_US', fiscalYearStart: 1 }
              : base;
  // Sandboxes get the next release a few weeks early.
  return { org, release: shape === 'sandbox' ? { version: '69.0', label: "Spring '27" } : { version: '68.0', label: "Winter '27" } };
}

/** [name, max, remaining] for an Enterprise Edition org with about 150 licenses. */
const ENTERPRISE: [string, number, number][] = [
  ['ActiveScratchOrgs', 0, 0],
  ['AnalyticsExternalDataSizeMB', 40_960, 40_960],
  ['ConcurrentAsyncGetReportInstances', 200, 200],
  ['ConcurrentEinsteinDataInsightsStoryCreation', 5, 5],
  ['ConcurrentEinsteinDiscoveryStoryCreation', 2, 2],
  ['ConcurrentSyncReportRuns', 20, 19],
  ['ContentDistViewLimit', 20_000, 19_212],
  ['ContentPublicationLimit', 200_000, 198_640],
  ['DailyAnalyticsDataflowJobExecutions', 60, 60],
  ['DailyAnalyticsUploadedFilesSizeMB', 51_200, 51_200],
  ['DailyApiRequests', 265_000, 103_112],
  ['DailyAsyncApexExecutions', 250_000, 211_870],
  ['DailyAsyncApexTests', 500, 461],
  ['DailyBulkApiBatches', 15_000, 13_212],
  ['DailyBulkV2QueryFileStorageMB', 976_562, 976_562],
  ['DailyBulkV2QueryJobs', 10_000, 9_982],
  ['DailyDeliveredPlatformEvents', 50_000, 6_250],
  ['DailyDurableGenericStreamingApiEvents', 1_000_000, 1_000_000],
  ['DailyDurableStreamingApiEvents', 1_000_000, 998_950],
  ['DailyEinsteinDataInsightsStoryCreation', 1_000, 1_000],
  ['DailyEinsteinDiscoveryPredictAPICalls', 50_000, 50_000],
  ['DailyEinsteinDiscoveryPredictionsByCDC', 500_000, 500_000],
  ['DailyEinsteinDiscoveryStoryCreation', 100, 100],
  ['DailyFunctionsApiCallLimit', 235_000, 235_000],
  ['DailyGenericStreamingApiEvents', 10_000, 10_000],
  ['DailyScratchOrgs', 0, 0],
  ['DailyStandardVolumePlatformEvents', 25_000, 24_980],
  ['DailyStreamingApiEvents', 1_000_000, 999_200],
  ['DailyWorkflowEmails', 165_000, 151_430],
  ['DataStorageMB', 13_240, 2_380],
  ['DurableStreamingApiConcurrentClients', 2_000, 1_991],
  ['FileStorageMB', 317_440, 223_900],
  ['HourlyAsyncReportRuns', 1_200, 1_188],
  ['HourlyDashboardRefreshes', 200, 194],
  ['HourlyDashboardResults', 5_000, 4_890],
  ['HourlyDashboardStatuses', 999_999_999, 999_999_999],
  ['HourlyLongTermIdMapping', 100_000, 100_000],
  ['HourlyManagedContentPublicRequests', 50_000, 50_000],
  ['HourlyODataCallout', 20_000, 19_640],
  ['HourlyPublishedPlatformEvents', 250_000, 241_900],
  ['HourlyPublishedStandardVolumePlatformEvents', 100_000, 100_000],
  ['HourlyShortTermIdMapping', 100_000, 100_000],
  ['HourlySyncReportRuns', 500, 471],
  ['HourlyTimeBasedWorkflow', 1_000, 1_000],
  ['MassEmail', 5_000, 5_000],
  ['MaxContentDocumentsLimit', 30_000_000, 29_812_400],
  ['MonthlyEinsteinDiscoveryStoryCreation', 500, 500],
  ['MonthlyPlatformEventsUsageEntitlement', 0, 0],
  ['Package2VersionCreates', 0, 0],
  ['Package2VersionCreatesWithoutValidation', 0, 0],
  ['PermissionTypes', 1_500, 1_233],
  ['PrivateConnectOutboundCalloutHourlyLimitMB', 0, 0],
  ['PublishCallbackUsageInApex', 5_000_000, 5_000_000],
  ['SingleEmail', 5_000, 412],
  ['StreamingApiConcurrentClients', 2_000, 1_984],
];

export function mockLimits(o: MockOrgRef) {
  const shape = shapeOf(o);
  return ENTERPRISE.map(([name, max, remaining]) => {
    const used = max - remaining;
    if (shape === 'devhub') {
      if (name === 'ActiveScratchOrgs') return { name, max: 100, remaining: 28 };
      if (name === 'DailyScratchOrgs') return { name, max: 200, remaining: 151 };
      if (name === 'Package2VersionCreates') return { name, max: 6, remaining: 2 };
      if (name === 'Package2VersionCreatesWithoutValidation') return { name, max: 500, remaining: 497 };
      if (name === 'DataStorageMB') return { name, max: 1_024, remaining: 812 };
      if (name === 'FileStorageMB') return { name, max: 11_264, remaining: 10_940 };
      return { name, max, remaining: max - Math.round(used * 0.1) };
    }
    if (shape === 'sandbox') {
      if (name === 'DataStorageMB') return { name, max: 5_120, remaining: 1_904 };
      if (name === 'FileStorageMB') return { name, max: 5_120, remaining: 3_390 };
      if (name === 'SingleEmail') return { name, max: 5_000, remaining: 4_980 };
      return { name, max, remaining: max - Math.round(used * 0.3) };
    }
    if (shape === 'developer' || shape === 'scratch') {
      const small: Record<string, [number, number]> = {
        DataStorageMB: [5, shape === 'scratch' ? 4 : 1],
        FileStorageMB: [20, 17],
        DailyApiRequests: [15_000, shape === 'scratch' ? 14_870 : 11_240],
        DailyAsyncApexExecutions: [250_000, 249_960],
        DailyWorkflowEmails: [15, 15],
        SingleEmail: [15, 11],
        MassEmail: [10, 10],
        DailyBulkApiBatches: [15_000, 14_998],
        PermissionTypes: [1_500, 1_441],
      };
      const s = small[name];
      if (s) return { name, max: s[0], remaining: s[1] };
      return { name, max, remaining: max - Math.round(used * 0.02) };
    }
    return { name, max, remaining };
  });
}

interface MockLicense {
  id: string;
  name: string;
  apiName?: string | null;
  status: string;
  total: number;
  used: number;
  expires?: string | null;
}

const lic = (n: number) => `100${String(n).padStart(12, '0')}AAA`.slice(0, 18);
const psl = (n: number) => `0PL${String(n).padStart(12, '0')}AAA`.slice(0, 18);

export function mockLicenses(o: MockOrgRef) {
  const shape = shapeOf(o);
  if (shape === 'developer' || shape === 'scratch') {
    return {
      user: [
        { id: lic(1), name: 'Salesforce', status: 'Active', total: 2, used: 1 },
        { id: lic(2), name: 'Salesforce Platform', status: 'Active', total: 3, used: 0 },
        { id: lic(3), name: 'Customer Community Login', status: 'Active', total: 5, used: 0 },
        { id: lic(4), name: 'Identity', status: 'Active', total: 10, used: 0 },
        { id: lic(5), name: 'Chatter Free', status: 'Active', total: 5_000, used: 2 },
        { id: lic(6), name: 'Gold Partner', status: 'Disabled', total: 0, used: 0 },
      ],
      permissionSet: [
        { id: psl(1), name: 'Sales Console User', apiName: 'SalesConsoleUser', status: 'Active', total: 2, used: 1, expires: null },
        { id: psl(2), name: 'Lightning Scheduler', apiName: 'LightningScheduler', status: 'Active', total: 2, used: 0, expires: null },
        { id: psl(3), name: 'Identity Connect', apiName: 'IdentityConnect', status: 'Active', total: 0, used: 0, expires: null },
      ],
      profiles: [
        { name: 'System Administrator', users: 1 },
        { name: 'Chatter Free User', users: 2 },
      ],
      dormant: 0,
    };
  }
  const scale = shape === 'sandbox' ? 0.35 : shape === 'devhub' ? 0.08 : 1;
  const u = (n: number) => Math.max(0, Math.round(n * scale));
  const user: MockLicense[] = [
    { id: lic(1), name: 'Salesforce', status: 'Active', total: 150, used: u(142) },
    { id: lic(2), name: 'Salesforce Platform', status: 'Active', total: 60, used: u(38) },
    { id: lic(3), name: 'Customer Community Plus', status: 'Active', total: 2_000, used: u(1_206) },
    { id: lic(4), name: 'Customer Community Plus Login', status: 'Active', total: 500, used: u(26) },
    { id: lic(5), name: 'Partner Community', status: 'Active', total: 100, used: u(12) },
    { id: lic(6), name: 'Salesforce Integration', status: 'Active', total: 5, used: u(5) },
    { id: lic(7), name: 'Chatter Free', status: 'Active', total: 5_000, used: u(64) },
    { id: lic(8), name: 'Chatter External', status: 'Active', total: 500, used: 0 },
    { id: lic(9), name: 'Guest User License', status: 'Active', total: 25, used: 3 },
    { id: lic(10), name: 'Analytics Cloud Integration User', status: 'Active', total: 1, used: 1 },
    { id: lic(11), name: 'Identity', status: 'Active', total: 0, used: 0 },
    { id: lic(12), name: 'Company Communities', status: 'Active', total: 0, used: 0 },
    { id: lic(13), name: 'Work.com Only', status: 'Active', total: 0, used: 0 },
    { id: lic(14), name: 'Force.com - App Subscription', status: 'Disabled', total: 0, used: 0 },
    { id: lic(15), name: 'Gold Partner', status: 'Disabled', total: 0, used: 0 },
    { id: lic(16), name: 'Customer Portal Manager Custom', status: 'Disabled', total: 0, used: 0 },
  ];
  const permissionSet: MockLicense[] = [
    { id: psl(1), name: 'CRM User', apiName: 'CRMUserPsl', status: 'Active', total: 200, used: u(142), expires: null },
    { id: psl(2), name: 'Sales Console User', apiName: 'SalesConsoleUser', status: 'Active', total: 150, used: u(61), expires: null },
    { id: psl(3), name: 'Salesforce CPQ License', apiName: 'SalesforceCPQ_CPQStandardPerm', status: 'Active', total: 80, used: u(74), expires: date(21) },
    { id: psl(4), name: 'Einstein Activity Capture', apiName: 'EinsteinActivityCapturePsl', status: 'Active', total: 150, used: u(10), expires: date(412) },
    { id: psl(5), name: 'Lightning Scheduler', apiName: 'LightningScheduler', status: 'Active', total: 25, used: u(25), expires: null },
    { id: psl(6), name: 'Field Service Standard', apiName: 'FieldServiceStandardPsl', status: 'Active', total: 30, used: u(4), expires: null },
    { id: psl(7), name: 'Sales Cloud Einstein', apiName: 'SalesCloudEinsteinPsl', status: 'Active', total: 20, used: 0, expires: date(230) },
    { id: psl(8), name: 'Quip Collaboration', apiName: 'QuipCollabPsl', status: 'Active', total: 50, used: u(18), expires: date(-12) },
    { id: psl(9), name: 'Salesforce API Integration', apiName: 'SalesforceAPIIntegrationPsl', status: 'Active', total: 5, used: u(2), expires: null },
    { id: psl(10), name: 'Inbox', apiName: 'InboxPsl', status: 'Active', total: 150, used: u(37), expires: null },
    { id: psl(11), name: 'Identity Connect', apiName: 'IdentityConnect', status: 'Active', total: 0, used: 0, expires: null },
    { id: psl(12), name: 'Commerce Admin', apiName: 'CommerceAdminPsl', status: 'Active', total: 0, used: 0, expires: null },
    { id: psl(13), name: 'Account Plans', apiName: 'AccountPlansPsl', status: 'Active', total: 40, used: u(12), expires: date(29) },
    { id: psl(14), name: 'Sales Action Plans', apiName: 'SalesActionPlansPsl', status: 'Active', total: 40, used: u(9), expires: date(29) },
    { id: psl(15), name: 'Pipeline Inspection', apiName: 'PipelineInspectionPsl', status: 'Active', total: 100, used: u(48), expires: date(29) },
    { id: psl(16), name: 'OmniStudio', apiName: 'OmniStudioPsl', status: 'Active', total: 10, used: u(3), expires: date(29) },
  ];
  const profiles = [
    ['Customer Community Plus User', 1_180],
    ['Sales User', 64],
    ['Chatter Free User', 64],
    ['Service Agent', 41],
    ['Customer Community Plus Login User', 26],
    ['Partner Community User', 12],
    ['Sales Manager', 11],
    ['System Administrator', 7],
    ['Marketing User', 6],
    ['Salesforce API Only System Integrations', 5],
    ['Analytics Cloud Integration User', 1],
    ['Read Only', 3],
    ['Contract Manager', 2],
  ].map(([name, n]) => ({ name: name as string, users: u(n as number) }));
  return { user, permissionSet, profiles: profiles.filter((p) => p.users > 0), dormant: u(23) };
}

export function mockPackages(o: MockOrgRef) {
  const shape = shapeOf(o);
  const all = [
    { id: '0A35j000000Pkg1AAA', packageId: '03330000000wDAbAAM', name: 'Salesforce CPQ', namespace: 'SBQQ', versionId: '04t4N000000Cpq1AAA', versionName: "Winter '27", version: '252.2.0' },
    { id: '0A35j000000Pkg2AAA', packageId: '0331U000000Ehd4QAC', name: 'Salesforce Connected Apps', namespace: 'sf_com_apps', versionId: '04t30000001DUvrAAG', versionName: "Winter '16", version: '1.7.0.1' },
    { id: '0A35j000000Pkg3AAA', packageId: '033i0000000OZJ5AAO', name: 'DocuSign Apps Launcher', namespace: 'dfsle', versionId: '04t1Y000001DsgnAAA', versionName: 'v7.12', version: '7.12.0.4' },
    { id: '0A35j000000Pkg4AAA', packageId: '03350000000RcMZAA0', name: 'Conga Composer', namespace: 'APXTConga4', versionId: '04t1Y000001CngaAAA', versionName: 'Conga Composer', version: '8.211.0.0' },
    { id: '0A35j000000Pkg5AAA', packageId: '033A0000000QrzcIAC', name: 'Field Service', namespace: 'FSL', versionId: '04t3k000001FslZAAS', versionName: "Winter '27", version: '260.4.0' },
    { id: '0A35j000000Pkg6AAA', packageId: '033A0000000Dw2tIAC', name: 'Account Engagement', namespace: 'pi', versionId: '04t1Y000001PardAAA', versionName: 'Pardot 5.12', version: '5.12.0.3' },
    { id: '0A35j000000Pkg7AAA', packageId: '0Ho5j000000Acm1CAC', name: 'Acme Common', namespace: 'acme_core', versionId: '04t5j000000Acm2AAA', versionName: 'Ver 1.12', version: '1.12.0.1' },
    { id: '0A35j000000Pkg8AAA', packageId: '0335j000000MasSAAS', name: 'Mass Action Scheduler', namespace: 'dca_mass_action', versionId: '04t5j000000MasAAAA', versionName: 'v2.7', version: '2.7.0.1' },
  ];
  if (shape === 'developer' || shape === 'scratch') return [];
  if (shape === 'devhub') return all.slice(1, 2);
  // A sandbox tries a newer CPQ and a tool that isn't in production yet, and was refreshed before Account Engagement was installed.
  if (shape === 'sandbox')
    return [
      ...all.filter((p) => p.namespace !== 'pi').map((p) => (p.namespace === 'SBQQ' ? { ...p, versionId: '04t4N000000Cpq2AAA', versionName: "Spring '27", version: '254.0.0' } : p.namespace === 'acme_core' ? { ...p, versionId: '04t5j000000Acm3AAA', versionName: 'Ver 1.13', version: '1.13.0.2' } : p)),
      { id: '0A35j000000Pkg9AAA', packageId: '0Ho5j000000Acm9CAC', name: 'Acme Release Tools', namespace: 'acme_rt', versionId: '04t5j000000Art1AAA', versionName: 'Ver 0.3 (Beta 2)', version: '0.3.0.2' },
    ];
  return all;
}

/** How a preview org's Apex coverage differs from production's: other percentages, and classes added or removed since. */
export function mockCoverageShift<T extends { name: string; trigger?: boolean; pct: number }>(o: MockOrgRef, items: T[], make: (name: string, pct: number) => T): { orgWide: number; items: T[] } {
  const shape = shapeOf(o);
  if (shape === 'sandbox') {
    const pct: Record<string, number> = { BillingCallout: 78, OpportunityController: 71, LeadConversionService: 66, QuoteBuilderController: 74, CampaignMemberTrigger: 75 };
    const gone = new Set(['LegacyImportUtil', 'DataCleanupScheduler']);
    return { orgWide: 82, items: [...items.filter((c) => !gone.has(c.name)).map((c) => (pct[c.name] !== undefined ? { ...c, pct: pct[c.name] } : c)), make('PaymentRetryJob', 58), make('RenewalForecastService', 83)] };
  }
  if (shape === 'developer' || shape === 'scratch') return { orgWide: 64, items: items.filter((c) => /^(Account|Contact|Opportunity)/.test(c.name)).map((c) => ({ ...c, pct: Math.max(0, c.pct - 18) })) };
  return { orgWide: 78, items };
}

/** Digital Wallet cards for orgs that would have them (Enterprise with Data 360). */
export function mockWallet(o: MockOrgRef) {
  const shape = shapeOf(o);
  if (shape !== 'enterprise') return { available: false, cards: [], message: 'The requested resource does not exist', status: 404 };
  const alert = (type: string, value: number, daysAgo: number) => ({ alertTriggerType: type, alertTriggerValue: value, isNotificationSent: true, createdDate: new Date(Date.now() - daysAgo * DAY).toISOString() });
  return {
    available: true,
    message: '',
    status: 200,
    cards: [
      { cardDefinitionDeveloperName: 'DataCloudCredits', businessEnvType: 'Production', usageModel: 'PreCommitted', unitsConsumed: 8_412_350, totalEntitlement: 10_000_000, consumptionAlerts: [alert('ThresholdPercent', 75, 9), alert('ThresholdPercent', 50, 41)] },
      { cardDefinitionDeveloperName: 'Agentforce_Flex_Credits', businessEnvType: 'Production', usageModel: 'PrePurchased', unitsConsumed: 182_400, totalEntitlement: 500_000, consumptionAlerts: [] },
      { cardDefinitionDeveloperName: 'DataCloudCredits', businessEnvType: 'Sandbox', usageModel: 'PrePurchased', unitsConsumed: 96_200, totalEntitlement: 100_000, consumptionAlerts: [alert('ThresholdUnits', 90_000, 3)] },
      { cardDefinitionDeveloperName: 'DataCloudStorageTB', businessEnvType: 'Production', usageModel: 'PayGo', unitsConsumed: 3.4, totalEntitlement: 0, consumptionAlerts: [] },
    ],
  };
}
