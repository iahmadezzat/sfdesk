// A made-up Health Check for the browser preview, shaped like what
// src-tauri/src/health.rs sends. Each kind of org gets its own picture, so the
// preview shows a poor production org next to a tidy Dev Hub.

import { shapeOf, type MockOrgRef, type Shape } from './mock-orginfo';

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString().replace('Z', '+0000');

type Status = 'HIGH_RISK' | 'MEDIUM_RISK' | 'MEETS_STANDARD';
type Category = 'HIGH_RISK' | 'MEDIUM_RISK' | 'LOW_RISK' | 'INFORMATIONAL';

/** [setting, group, standard value, category, the org's value when it falls short]. */
const BASELINE: [string, string, string, Category, string][] = [
  ['Minimum password length', 'Password Policies', '8', 'HIGH_RISK', '6'],
  ['Password complexity requirement', 'Password Policies', 'Must include alpha and numeric characters', 'HIGH_RISK', 'No restriction'],
  ['User passwords expire in', 'Password Policies', '90 days', 'HIGH_RISK', 'Never expires'],
  ['Enforce password history', 'Password Policies', '3 passwords remembered', 'HIGH_RISK', 'No passwords remembered'],
  ['Maximum invalid login attempts', 'Password Policies', '5', 'HIGH_RISK', 'No limit'],
  ['Lockout effective period', 'Password Policies', '15 minutes', 'MEDIUM_RISK', '15 minutes'],
  ['Obscure secret answer for password resets', 'Password Policies', 'Enabled', 'MEDIUM_RISK', 'Disabled'],
  ['Timeout value', 'Session Settings', '2 hours', 'MEDIUM_RISK', '12 hours'],
  ['Force logout on session timeout', 'Session Settings', 'Enabled', 'MEDIUM_RISK', 'Disabled'],
  ['Require HttpOnly attribute', 'Session Settings', 'Enabled', 'HIGH_RISK', 'Disabled'],
  ['Enable clickjack protection for Setup pages', 'Session Settings', 'Enabled', 'HIGH_RISK', 'Disabled'],
  ['Enable clickjack protection for non-Setup Salesforce pages', 'Session Settings', 'Enabled', 'HIGH_RISK', 'Disabled'],
  ['Enable CSRF protection on GET requests on non-setup pages', 'Session Settings', 'Enabled', 'HIGH_RISK', 'Disabled'],
  ['Lock sessions to the IP address from which they originated', 'Session Settings', 'Enabled', 'LOW_RISK', 'Disabled'],
  ['Require identity verification for change of email address', 'Session Settings', 'Enabled', 'MEDIUM_RISK', 'Disabled'],
  ['Let users verify their identity by text (SMS)', 'Session Settings', 'Disabled', 'LOW_RISK', 'Enabled'],
  ['Administrators can log in as any user', 'Login Access Policies', 'Disabled', 'MEDIUM_RISK', 'Enabled'],
  ['Trusted IP range', 'Network Access', 'Limited ranges only', 'HIGH_RISK', '0.0.0.0 to 255.255.255.255'],
  ['Secure guest user record access', 'Sharing Settings', 'Enabled', 'HIGH_RISK', 'Disabled'],
  ['Remote sites using HTTP', 'Remote Site Settings', 'None', 'MEDIUM_RISK', '2 sites'],
  ['Expired certificate', 'Certificate and Key Management', 'None', 'HIGH_RISK', '1 certificate'],
  ['Key size of certificates', 'Certificate and Key Management', '2048 bits or more', 'LOW_RISK', '1024 bits'],
  ['Allow HTML documents and attachments to be uploaded', 'File Upload and Download Security', 'Disabled', 'MEDIUM_RISK', 'Enabled'],
  ['Enable Content Security Policy protection for email templates', 'Session Settings', 'Enabled', 'LOW_RISK', 'Disabled'],
  ['Delegated authentication', 'Single Sign-On Settings', 'Disabled', 'INFORMATIONAL', 'Enabled'],
  ['Lightning Login', 'Session Settings', 'Disabled', 'INFORMATIONAL', 'Enabled'],
];

/** The settings each kind of org falls short on, by name: high-risk statuses first. */
const SHORT: Record<Shape, { high: string[]; medium: string[]; score: number }> = {
  enterprise: {
    score: 64,
    high: ['User passwords expire in', 'Trusted IP range', 'Expired certificate'],
    medium: ['Timeout value', 'Administrators can log in as any user', 'Remote sites using HTTP', 'Obscure secret answer for password resets'],
  },
  sandbox: {
    score: 52,
    high: ['User passwords expire in', 'Trusted IP range', 'Expired certificate', 'Maximum invalid login attempts'],
    medium: ['Timeout value', 'Administrators can log in as any user', 'Remote sites using HTTP', 'Force logout on session timeout', 'Allow HTML documents and attachments to be uploaded'],
  },
  devhub: { score: 91, high: [], medium: ['Timeout value'] },
  developer: { score: 74, high: ['User passwords expire in'], medium: ['Timeout value', 'Let users verify their identity by text (SMS)'] },
  scratch: { score: 78, high: [], medium: ['Timeout value', 'Force logout on session timeout', 'Let users verify their identity by text (SMS)'] },
};

function standard(shape: Shape) {
  const s = SHORT[shape];
  const settings = BASELINE.map(([setting, group, standardValue, category, worse]) => {
    const status: Status = s.high.includes(setting) ? 'HIGH_RISK' : s.medium.includes(setting) ? 'MEDIUM_RISK' : 'MEETS_STANDARD';
    return { setting, group, orgValue: status === 'MEETS_STANDARD' ? standardValue : worse, standardValue, status, category };
  });
  return { score: s.score, customBaseline: false, settings };
}

interface Person {
  name: string;
  user: string;
  login: number | null;
  profile: string;
  modifyAll?: boolean;
  viewAll?: boolean;
  manageUsers?: boolean;
  sets?: string[];
}

const PEOPLE: Record<Shape, Person[]> = {
  enterprise: [
    { name: 'Maya Chen', user: 'maya.chen', login: 0, profile: 'System Administrator', modifyAll: true, viewAll: true, manageUsers: true },
    { name: 'Omar Haddad', user: 'omar.haddad', login: 2, profile: 'System Administrator', modifyAll: true, viewAll: true, manageUsers: true },
    { name: 'Priya Nair', user: 'priya.nair', login: 6, profile: 'System Administrator', modifyAll: true, viewAll: true, manageUsers: true },
    { name: 'Lucas Martin', user: 'lucas.martin', login: 1, profile: 'Sales Manager', modifyAll: true, viewAll: true, sets: ['Data Migration Access'] },
    { name: 'Integration User', user: 'integration', login: 0, profile: 'Salesforce API Only System Integrations', modifyAll: true, viewAll: true },
    { name: 'Sofia Rossi', user: 'sofia.rossi', login: 141, profile: 'System Administrator', modifyAll: true, viewAll: true, manageUsers: true },
    { name: 'Old Admin (Contractor)', user: 'admin.contractor', login: null, profile: 'System Administrator', modifyAll: true, viewAll: true, manageUsers: true },
    { name: 'Daniel Okafor', user: 'daniel.okafor', login: 3, profile: 'Service Agent', viewAll: true, sets: ['Reporting: View All Data'] },
    { name: 'Hannah Weber', user: 'hannah.weber', login: 12, profile: 'Marketing User', viewAll: true, sets: ['Reporting: View All Data'] },
    { name: 'Kenji Sato', user: 'kenji.sato', login: 4, profile: 'Sales User', manageUsers: true, sets: ['Delegated User Admin'] },
  ],
  sandbox: [
    { name: 'Maya Chen', user: 'maya.chen', login: 1, profile: 'System Administrator', modifyAll: true, viewAll: true, manageUsers: true },
    { name: 'Omar Haddad', user: 'omar.haddad', login: 9, profile: 'System Administrator', modifyAll: true, viewAll: true, manageUsers: true },
    { name: 'QA Bot', user: 'qa.bot', login: 0, profile: 'System Administrator', modifyAll: true, viewAll: true, manageUsers: true },
    { name: 'Sofia Rossi', user: 'sofia.rossi', login: 120, profile: 'System Administrator', modifyAll: true, viewAll: true, manageUsers: true },
    { name: 'Lucas Martin', user: 'lucas.martin', login: 30, profile: 'Sales Manager', modifyAll: true, viewAll: true, sets: ['Data Migration Access'] },
  ],
  devhub: [
    { name: 'Maya Chen', user: 'maya.chen', login: 0, profile: 'System Administrator', modifyAll: true, viewAll: true, manageUsers: true },
    { name: 'Release Bot', user: 'release.bot', login: 1, profile: 'System Administrator', modifyAll: true, viewAll: true, manageUsers: true },
  ],
  developer: [{ name: 'Ahmad Ezzat', user: 'ahmad', login: 0, profile: 'System Administrator', modifyAll: true, viewAll: true, manageUsers: true }],
  scratch: [{ name: 'User User', user: 'test-user', login: 0, profile: 'System Administrator', modifyAll: true, viewAll: true, manageUsers: true }],
};

function admins(o: MockOrgRef, shape: Shape) {
  const domain = o.username.split('@')[1] ?? 'acme.com';
  return PEOPLE[shape].map((p, i) => ({
    id: `005${String(i + 1).padStart(12, '0')}AAA`,
    name: p.name,
    username: shape === 'developer' || shape === 'scratch' ? o.username : `${p.user}@${domain}`,
    lastLogin: p.login === null ? null : ago(p.login + 0.3),
    userType: 'Standard',
    profile: p.profile,
    modifyAll: !!p.modifyAll,
    viewAll: !!p.viewAll,
    manageUsers: !!p.manageUsers,
    permissionSets: p.sets ?? [],
  }));
}

/** [kind, name, API version, lines covered, lines not covered] (coverage for Apex only). */
type Code = [string, string, number, number?, number?];

const ACME_CODE: Code[] = [
  ['class', 'AccountService', 64, 212, 18],
  ['class', 'AccountServiceTest', 64],
  ['class', 'OpportunityTriggerHandler', 62, 340, 41],
  ['class', 'OpportunityTriggerHandlerTest', 62],
  ['class', 'QuoteSync', 52, 96, 71],
  ['class', 'QuoteSyncTest', 52],
  ['class', 'LeadRouter', 45, 120, 88],
  ['class', 'LeadRouterTest', 45],
  ['class', 'CaseEscalationBatch', 58, 77, 9],
  ['class', 'CaseEscalationBatchTest', 58],
  ['class', 'InvoiceExportQueueable', 66, 64, 30],
  ['class', 'InvoiceExportQueueableTest', 66],
  ['class', 'ErpCallout', 41, 54, 61],
  ['class', 'ErpCalloutMock', 41],
  ['class', 'TerritoryUtils', 38, 18, 40],
  ['class', 'ContactDedupe', 60, 150, 12],
  ['class', 'ContactDedupeTest', 60],
  ['class', 'NightlyCleanupScheduler', 49, 22, 3],
  ['class', 'PdfQuoteController', 47, 60, 25],
  ['class', 'SiteLoginController', 39, 14, 2],
  ['class', 'SiteLoginControllerTest', 39],
  ['class', 'CommunitiesLandingController', 39, 4, 0],
  ['class', 'FeatureFlags', 67, 30, 0],
  ['class', 'Logger', 67, 88, 4],
  ['trigger', 'AccountTrigger', 64, 6, 0],
  ['trigger', 'OpportunityTrigger', 62, 6, 0],
  ['trigger', 'LeadTrigger', 45, 12, 9],
  ['trigger', 'CaseTrigger', 58, 5, 0],
  ['trigger', 'QuoteLineTrigger', 40, 18, 22],
  ['page', 'QuotePdf', 47],
  ['page', 'SiteLogin', 39],
  ['page', 'CommunitiesLanding', 39],
  ['page', 'AccountOverride', 55],
  ['aura', 'caseConsoleUtility', 50],
  ['aura', 'quickQuote', 44],
  ['lwc', 'accountHealth', 66],
  ['lwc', 'opportunityTimeline', 65],
  ['lwc', 'invoiceList', 66],
  ['lwc', 'quoteBuilder', 63],
  ['lwc', 'leadRouterPanel', 61],
  ['lwc', 'featureToggle', 67],
];

const HUB_CODE: Code[] = [
  ['class', 'PackageVersionInfo', 66, 44, 2],
  ['class', 'PackageVersionInfoTest', 66],
  ['class', 'ReleaseNotesController', 65, 70, 6],
  ['class', 'ReleaseNotesControllerTest', 65],
  ['lwc', 'releaseNotes', 66],
];

const DEV_CODE: Code[] = [
  ['class', 'HelloWorld', 68, 6, 0],
  ['class', 'HelloWorldTest', 68],
  ['class', 'WeatherCallout', 57, 22, 14],
  ['lwc', 'helloWorld', 68],
  ['lwc', 'weatherCard', 59],
];

const SCRATCH_CODE: Code[] = [
  ['class', 'FeatureService', 68, 52, 6],
  ['class', 'FeatureServiceTest', 68],
  ['lwc', 'featurePanel', 68],
];

const CODE: Record<Shape, Code[]> = { enterprise: ACME_CODE, sandbox: ACME_CODE, devhub: HUB_CODE, developer: DEV_CODE, scratch: SCRATCH_CODE };

function coverage(code: Code[], shape: Shape) {
  const apex = code.filter((c) => c[3] !== undefined);
  // The sandbox has had its tests run without the newer ones, so it's lower.
  const rows = apex.map(([, name, , covered = 0, uncovered = 0]) => (shape === 'sandbox' && /Handler|Service|Dedupe/.test(name) ? { name, covered: Math.round(covered * 0.6), uncovered: uncovered + Math.round(covered * 0.4) } : { name, covered, uncovered }));
  const covered = rows.reduce((n, r) => n + r.covered, 0);
  const all = rows.reduce((n, r) => n + r.covered + r.uncovered, 0);
  return { orgWide: all ? Math.round((covered / all) * 100) : null, classes: rows };
}

const PROCESSES = [
  { name: 'Opportunity_Stage_Updates', label: 'Opportunity Stage Updates', modified: ago(820) },
  { name: 'Case_Assignment_Notify', label: 'Case Assignment Notify', modified: ago(1_310) },
  { name: 'Lead_Score_Rollup', label: 'Lead Score Rollup', modified: ago(402) },
  { name: 'Contract_Renewal_Tasks', label: 'Contract Renewal Tasks', modified: ago(1_655) },
];

export function mockHealth(o: MockOrgRef) {
  const shape = shapeOf(o);
  const code = CODE[shape];
  const busy = shape === 'enterprise' || shape === 'sandbox';
  return {
    latest: '68.0',
    standard: standard(shape),
    admins: admins(o, shape),
    neverSignedIn: shape === 'enterprise' ? 9 : shape === 'sandbox' ? 3 : 0,
    coverage: coverage(code, shape),
    code: code.map(([kind, name, version]) => [kind, name, version]),
    processes: busy ? (shape === 'sandbox' ? PROCESSES : PROCESSES.slice(0, 3)) : [],
    failedJobs: shape === 'enterprise' ? [
      { name: 'InvoiceExportQueueable', type: 'Queueable', count: 14 },
      { name: 'CaseEscalationBatch', type: 'BatchApex', count: 2 },
    ] : shape === 'sandbox' ? [{ name: 'ErpCallout', type: 'Future', count: 37 }] : [],
    errors: {},
  };
}
