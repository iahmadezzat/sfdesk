import { describe, expect, it } from 'vitest';
import {
  ageText,
  alertText,
  normalizeWallet,
  units,
  usageModelLabel,
  categoryCounts,
  categoryPeaks,
  closest,
  compact,
  daysUntil,
  dueText,
  editionShort,
  expiry,
  filterLicenses,
  filterLimits,
  filterPackages,
  formatMb,
  leftText,
  licenseAlerts,
  licenseShare,
  limitCategory,
  limitLabel,
  limitWindow,
  normalizeLicenses,
  normalizeLimits,
  normalizeOverview,
  normalizePackages,
  orgType,
  parseSfTime,
  pctText,
  place,
  releaseName,
  sortLicenses,
  sortLimits,
  toLimit,
  topProfiles,
  usageLevel,
  usageTone,
  type License,
} from './orginfo';

const NOW = Date.parse('2026-12-01T12:00:00Z');

describe('org details', () => {
  it('reads the overview and fills in the release name', () => {
    const o = normalizeOverview({
      org: { id: '00D5j00000A1cmEEAR', name: 'Acme Inc', edition: 'Enterprise Edition', instance: 'NA224', sandbox: false, trialExpires: null, fiscalYearStart: 2, currency: 'USD' },
      release: { version: '68.0', label: null },
    });
    expect(o?.org.name).toBe('Acme Inc');
    expect(o?.org.fiscalYearStart).toBe(2);
    expect(o?.org.language).toBeNull();
    expect(o?.release).toEqual({ version: '68.0', label: "Winter '27" });
    expect(normalizeOverview({ org: { id: 'x', fiscalYearStart: 13 }, release: null })?.org.fiscalYearStart).toBeNull();
    expect(normalizeOverview({})).toBeNull();
    expect(normalizeOverview(null)).toBeNull();
  });

  it('names releases from API versions', () => {
    expect(releaseName('62.0')).toBe("Winter '25");
    expect(releaseName('63.0')).toBe("Spring '25");
    expect(releaseName('65.0')).toBe("Winter '26");
    expect(releaseName('68.0')).toBe("Winter '27");
    expect(releaseName('60.0')).toBe("Spring '24");
    expect(releaseName('31.0')).toBe("Summer '14");
    expect(releaseName('nope')).toBeNull();
  });

  it('reads Salesforce times, which Safari cannot without help', () => {
    expect(parseSfTime('2014-03-03T10:00:00.000+0000')).toBe(Date.parse('2014-03-03T10:00:00.000Z'));
    expect(parseSfTime('2014-03-03T10:00:00.000-0530')).toBe(Date.parse('2014-03-03T15:30:00.000Z'));
    expect(parseSfTime('2026-12-06')).toBe(Date.parse('2026-12-06T00:00:00Z'));
    expect(parseSfTime('')).toBeNull();
    expect(parseSfTime('soon')).toBeNull();
    expect(daysUntil('2026-12-06', NOW)).toBe(5);
    expect(daysUntil('2026-11-20', NOW)).toBe(-11);
  });

  it('describes the org', () => {
    expect(editionShort('Enterprise Edition')).toBe('Enterprise');
    expect(editionShort('Base Edition')).toBe('Base');
    expect(editionShort('Team Edition')).toBe('Team');
    expect(editionShort('')).toBe('Unknown');
    expect(orgType({ sandbox: true, trialExpires: null, edition: 'Enterprise Edition' })).toBe('sandbox');
    expect(orgType({ sandbox: false, trialExpires: '2026-12-06', edition: 'Developer Edition' })).toBe('trial');
    expect(orgType({ sandbox: false, trialExpires: null, edition: 'Developer Edition' })).toBe('developer');
    expect(orgType({ sandbox: false, trialExpires: null, edition: 'Unlimited Edition' })).toBe('production');
    expect(place({ city: 'San Francisco', state: 'CA', country: 'US' })).toBe('San Francisco, CA, US');
    expect(place({ city: null, state: ' ', country: null })).toBeNull();
    expect(dueText(5)).toBe('in 5 days');
    expect(dueText(1)).toBe('tomorrow');
    expect(dueText(-3)).toBe('3 days ago');
    expect(ageText(NOW - 12.2 * 365.25 * 86_400_000, NOW)).toBe('12 years');
    expect(ageText(NOW - 75 * 86_400_000, NOW)).toBe('2 months');
    expect(ageText(NOW - 86_400_000, NOW)).toBe('1 day');
  });
});

describe('limits', () => {
  const raw = [
    { name: 'DailyApiRequests', max: 265_000, remaining: 103_112 },
    { name: 'DataStorageMB', max: 13_240, remaining: -120 },
    { name: 'FileStorageMB', max: 317_440, remaining: 259_000 },
    { name: 'SingleEmail', max: 5000, remaining: 412 },
    { name: 'DailyDeliveredPlatformEvents', max: 50_000, remaining: 6250 },
    { name: 'HourlyODataCallout', max: 20_000, remaining: 20_000 },
    { name: 'DailyScratchOrgs', max: 0, remaining: 0 },
    { name: 'DailyStandardVolumePlatformEvents', max: 10_000, remaining: 10_050 },
    { name: 'broken' },
  ];
  const limits = normalizeLimits(raw);

  it('works out what is used, and copes with odd numbers', () => {
    expect(limits).toHaveLength(8);
    const api = limits[0];
    expect(api.used).toBe(161_888);
    expect(api.share).toBeCloseTo(0.611, 3);
    const data = limits[1];
    expect(data.mb).toBe(true);
    expect(data.share).toBeGreaterThan(1);
    // More left than the maximum: nothing is used.
    expect(limits[7].used).toBe(0);
    expect(limits[6].share).toBe(0);
    expect(normalizeLimits('nope')).toEqual([]);
  });

  it('names limits people recognise, and makes up readable names for new ones', () => {
    expect(limitLabel('DailyApiRequests')).toBe('API requests');
    expect(limitLabel('DataStorageMB')).toBe('Data storage');
    expect(limitLabel('DailyFancyNewThingMB')).toBe('Fancy new thing');
    expect(limitLabel('HourlyXMLCalloutsV2')).toBe('XML callouts V2');
    expect(limitLabel('Widgets')).toBe('Widgets');
  });

  it('puts each limit in its area and period', () => {
    expect(limitCategory('DailyApiRequests')).toBe('api');
    expect(limitCategory('DailyBulkV2QueryFileStorageMB')).toBe('api');
    expect(limitCategory('FileStorageMB')).toBe('storage');
    expect(limitCategory('DailyAsyncApexExecutions')).toBe('async');
    expect(limitCategory('HourlyTimeBasedWorkflow')).toBe('async');
    expect(limitCategory('DailyWorkflowEmails')).toBe('email');
    expect(limitCategory('DurableStreamingApiConcurrentClients')).toBe('events');
    expect(limitCategory('HourlyPublishedPlatformEvents')).toBe('events');
    expect(limitCategory('ConcurrentAsyncGetReportInstances')).toBe('reports');
    expect(limitCategory('DailyEinsteinDiscoveryPredictAPICalls')).toBe('analytics');
    expect(limitCategory('DailyFunctionsApiCallLimit')).toBe('dev');
    expect(limitCategory('Package2VersionCreates')).toBe('dev');
    expect(limitCategory('MaxContentDocumentsLimit')).toBe('other');
    expect(limitWindow('DailyApiRequests')).toBe('day');
    expect(limitWindow('SingleEmail')).toBe('day');
    expect(limitWindow('HourlyODataCallout')).toBe('hour');
    expect(limitWindow('PrivateConnectOutboundCalloutHourlyLimitMB')).toBe('hour');
    expect(limitWindow('MonthlyPlatformEventsUsageEntitlement')).toBe('month');
    expect(limitWindow('StreamingApiConcurrentClients')).toBe('concurrent');
    expect(limitWindow('ActiveScratchOrgs')).toBe('concurrent');
    expect(limitWindow('DataStorageMB')).toBe('total');
  });

  it('rates how close a limit is', () => {
    expect(usageTone(0.2)).toBe('green');
    expect(usageTone(0.75)).toBe('amber');
    expect(usageTone(0.9)).toBe('red');
    expect(usageLevel(1.02)).toBe('over');
    expect(usageLevel(0.95)).toBe('critical');
    expect(usageLevel(0.8)).toBe('high');
    expect(usageLevel(0.1)).toBe('ok');
    expect(pctText(0)).toBe('0%');
    expect(pctText(0.004)).toBe('<1%');
    expect(pctText(0.996)).toBe('99%');
    expect(pctText(1.04)).toBe('104%');
  });

  it('formats storage and big numbers', () => {
    expect(formatMb(5)).toBe('5 MB');
    expect(formatMb(1024)).toBe('1 GB');
    expect(formatMb(13_240)).toBe('12.9 GB');
    expect(formatMb(317_440)).toBe('310 GB');
    expect(formatMb(-120)).toBe('−120 MB');
    expect(formatMb(2 * 1024 * 1024)).toBe('2 TB');
    expect(compact(1284)).toBe('1,284');
    expect(compact(12_900)).toBe('12.9K');
    expect(compact(265_000)).toBe('265K');
    expect(compact(1_234_000)).toBe('1.23M');
    expect(compact(48_200_000)).toBe('48.2M');
  });

  it('finds the limits closest to running out', () => {
    expect(closest(limits, 3).map((l) => l.name)).toEqual(['DataStorageMB', 'SingleEmail', 'DailyDeliveredPlatformEvents']);
    // Unused and unavailable limits never make the list.
    expect(closest(limits, 20).map((l) => l.name)).not.toContain('HourlyODataCallout');
    expect(closest(limits, 20).map((l) => l.name)).not.toContain('DailyScratchOrgs');
  });

  it('filters, sorts and counts', () => {
    const f = { search: '', category: 'all' as const, showUnavailable: false };
    expect(filterLimits(limits, f)).toHaveLength(7);
    expect(filterLimits(limits, { ...f, showUnavailable: true })).toHaveLength(8);
    expect(filterLimits(limits, { ...f, search: 'email' }).map((l) => l.name)).toEqual(['SingleEmail']);
    expect(filterLimits(limits, { ...f, search: 'odata' }).map((l) => l.name)).toEqual(['HourlyODataCallout']);
    expect(filterLimits(limits, { ...f, category: 'events' })).toHaveLength(2);
    expect(sortLimits(limits, { key: 'share', dir: 'desc' })[0].name).toBe('DataStorageMB');
    expect(sortLimits(limits, { key: 'label', dir: 'asc' })[0].label).toBe('API requests');
    expect(sortLimits(limits, { key: 'max', dir: 'desc' })[0].name).toBe('FileStorageMB');
    expect(sortLimits(limits, { key: 'category', dir: 'asc' })[0].category).toBe('api');
    const counts = categoryCounts(limits, false);
    expect(counts.api).toBe(2);
    expect(counts.dev).toBe(0);
    expect(categoryCounts(limits, true).dev).toBe(1);
    const peaks = categoryPeaks(limits);
    expect(peaks.find((p) => p.category === 'events')?.top.name).toBe('DailyDeliveredPlatformEvents');
    expect(peaks.find((p) => p.category === 'dev')).toBeUndefined();
  });

  it('builds a limit from parts', () => {
    expect(toLimit('MassEmail', 10, 4)).toMatchObject({ used: 6, share: 0.6, category: 'email', window: 'day', mb: false });
  });
});

describe('licenses', () => {
  const result = {
    user: [
      { id: '1', name: 'Salesforce', status: 'Active', total: 150, used: 142 },
      { id: '2', name: 'Chatter Free', status: 'Active', total: 5000, used: 64 },
      { id: '3', name: 'Gold Partner', status: 'Disabled', total: 0, used: 0 },
      { id: '4', name: 'Work.com Only', status: 'Active', total: 0, used: 0 },
      { id: '5', name: 'Salesforce Platform', status: 'Active', total: 60, used: 63 },
    ],
    permissionSet: [
      { id: 'a', name: 'Salesforce CPQ License', apiName: 'SalesforceCPQ_CPQStandardPerm', status: 'Active', total: 80, used: 40, expires: '2026-12-20' },
      { id: 'b', name: 'Quip Collaboration', apiName: 'QuipCollab', status: 'Active', total: 50, used: 18, expires: '2026-11-19' },
      { id: 'c', name: 'Sales Console User', apiName: 'SalesConsoleUser', status: 'Active', total: 150, used: 61, expires: null },
    ],
    profiles: [
      { name: 'Sales User', users: 64 },
      { name: 'Customer Community Plus User', users: 1180 },
      { name: '', users: 2 },
      { name: 'Zero', users: 0 },
    ],
    dormant: 23,
  };
  const l = normalizeLicenses(result);

  it('reads licenses and profiles, keeping parts that failed as null', () => {
    expect(l.user).toHaveLength(5);
    expect(l.permissionSet?.[0].apiName).toBe('SalesforceCPQ_CPQStandardPerm');
    expect(l.profiles?.map((p) => p.name)).toEqual(['Customer Community Plus User', 'Sales User', 'No profile']);
    expect(l.dormant).toBe(23);
    const partial = normalizeLicenses({ user: null, permissionSet: [], profiles: null, dormant: null });
    expect(partial.user).toBeNull();
    expect(partial.permissionSet).toEqual([]);
    expect(partial.profiles).toBeNull();
  });

  it('works out shares and what is left', () => {
    const [sf, , , , platform] = l.user as License[];
    expect(licenseShare(sf)).toBeCloseTo(0.947, 3);
    expect(leftText(sf)).toBe('8 left');
    expect(leftText(platform)).toBe('3 over');
    expect(leftText({ total: 5, used: 5 })).toBe('Full');
    expect(licenseShare({ total: 0, used: 0 })).toBe(0);
    expect(licenseShare({ total: 0, used: 2 })).toBe(1);
  });

  it('hides license types the org has none of, unless asked', () => {
    expect(filterLicenses(l.user as License[], '', false).map((x) => x.name)).toEqual(['Salesforce', 'Chatter Free', 'Salesforce Platform']);
    expect(filterLicenses(l.user as License[], '', true)).toHaveLength(5);
    expect(filterLicenses(l.permissionSet as License[], 'cpqstandard', false)).toHaveLength(1);
  });

  it('sorts licenses', () => {
    const list = l.user as License[];
    expect(sortLicenses(list, 'share')[0].name).toBe('Salesforce Platform');
    expect(sortLicenses(list, 'total')[0].name).toBe('Chatter Free');
    expect(sortLicenses(list, 'name')[0].name).toBe('Chatter Free');
  });

  it('flags licenses that are full or expiring', () => {
    const sets = l.permissionSet as License[];
    expect(expiry(sets[0], NOW)).toEqual({ days: 19, tone: 'amber' });
    expect(expiry(sets[1], NOW)?.tone).toBe('red');
    expect(expiry(sets[2], NOW)).toBeNull();
    expect(licenseAlerts([...(l.user as License[]), ...sets], NOW).map((x) => x.name)).toEqual(['Salesforce', 'Salesforce Platform', 'Salesforce CPQ License', 'Quip Collaboration']);
  });

  it('folds small profiles into one row', () => {
    const list = Array.from({ length: 10 }, (_, i) => ({ name: `P${i}`, users: 100 - i }));
    const top = topProfiles(list, 6);
    expect(top.rows).toHaveLength(5);
    expect(top.rest).toEqual({ profiles: 5, users: 95 + 94 + 93 + 92 + 91 });
    expect(topProfiles(list.slice(0, 3), 6).rest).toBeNull();
  });
});

describe('packages', () => {
  it('reads and searches installed packages', () => {
    const list = normalizePackages([
      { id: '0A3', packageId: '033', name: 'Salesforce CPQ', namespace: 'SBQQ', versionId: '04t', versionName: "Winter '26", version: '246.4.1' },
      { id: '0A4', packageId: '034', name: 'Acme Common', namespace: null, versionId: '04u', versionName: 'v1.12', version: '1.12.0.1' },
      'junk',
    ]);
    expect(list.map((p) => p.name)).toEqual(['Acme Common', 'Salesforce CPQ']);
    expect(filterPackages(list, 'sbqq').map((p) => p.name)).toEqual(['Salesforce CPQ']);
    expect(filterPackages(list, '1.12')).toHaveLength(1);
    expect(filterPackages(list, '')).toHaveLength(2);
  });
});

describe('Digital Wallet', () => {
  it('reads cards in any spelling and sorts production first, fullest first', () => {
    const w = normalizeWallet({
      available: true,
      cards: [
        { cardDefinitionDeveloperName: 'DataCloudCredits', businessEnvType: 'Sandbox', usageModel: 'PrePurchased', unitsConsumed: 90, totalEntitlement: 100, consumptionAlerts: [] },
        { CardDefinitionDeveloperName: 'Agentforce_Flex_Credits', BusinessEnvType: 'Production', UsageModel: 'PrePurchased', UnitsConsumed: '20', TotalEntitlement: 100 },
        { cardDefinitionDeveloperName: 'DataCloudStorageTB', businessEnvType: 'Production', usageModel: 'PayGo', unitsConsumed: 3.4, totalEntitlement: 0, consumptionAlerts: [{ alertTriggerType: 'ThresholdUnits', alertTriggerValue: 5, isNotificationSent: true, createdDate: '2026-11-01T00:00:00Z' }] },
      ],
    });
    expect(w.available).toBe(true);
    expect(w.cards.map((c) => [c.name, c.env, c.share])).toEqual([
      ['Agentforce Flex Credits', 'Production', 0.2],
      ['Data Cloud Storage TB', 'Production', null],
      ['Data Cloud Credits', 'Sandbox', 0.9],
    ]);
    expect(w.cards[1].alerts).toEqual([{ type: 'ThresholdUnits', value: 5, at: '2026-11-01T00:00:00Z', notified: true }]);
    expect(alertText(w.cards[1].alerts[0])).toBe('5 units');
  });
  it('says when the org has no Digital Wallet', () => {
    expect(normalizeWallet({ available: false, cards: [], message: 'The requested resource does not exist' })).toEqual({ available: false, message: 'The requested resource does not exist', cards: [] });
  });
  it('writes names, models and unit counts', () => {
    expect(usageModelLabel('PayGo')).toBe('Pay as you go');
    expect(units(8_412_350)).toBe('8.4M');
    expect(units(182_400)).toBe('182K');
    expect(units(3.4)).toBe('3.4');
    expect(units(950)).toBe('950');
  });
});
