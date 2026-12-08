// Pretend objects, fields and query results for the Query page in the browser
// preview. The real app gets all of this from sf.

import { idSuffix } from './record-view';
import { isApiName, parseSelect, TOOLING_OBJECTS, type ChildRelationship, type FieldInfo, type ObjectInfo, type RecordTypeInfo } from './soql';

type F = [name: string, type: string, ref?: string, rel?: string];

const AUDIT: F[] = [
  ['CreatedDate', 'datetime'],
  ['CreatedById', 'reference', 'User', 'CreatedBy'],
  ['LastModifiedDate', 'datetime'],
  ['LastModifiedById', 'reference', 'User', 'LastModifiedBy'],
  ['SystemModstamp', 'datetime'],
];
const OWNED: F[] = [['OwnerId', 'reference', 'User', 'Owner'], ['IsDeleted', 'boolean'], ...AUDIT];

const DATA_FIELDS: Record<string, F[]> = {
  Account: [
    ['Name', 'string'], ['AccountNumber', 'string'], ['AnnualRevenue', 'currency'], ['BillingStreet', 'textarea'], ['BillingCity', 'string'], ['BillingState', 'string'],
    ['BillingPostalCode', 'string'], ['BillingCountry', 'string'], ['BillingAddress', 'address'], ['Description', 'textarea'], ['Industry', 'picklist'], ['NumberOfEmployees', 'int'],
    ['ParentId', 'reference', 'Account', 'Parent'], ['Phone', 'phone'], ['Rating', 'picklist'], ['Type', 'picklist'], ['Website', 'url'],
    ['Active__c', 'picklist'], ['CustomerPriority__c', 'picklist'], ['SLA__c', 'picklist'], ['ERP_Id__c', 'string'], ['Region__c', 'picklist'], ['Sub_Region__c', 'picklist'],
    ['Days_Since_Created__c', 'double'], ['Notes__c', 'textarea'], ['Key_Account__c', 'boolean'], ...OWNED,
  ],
  Contact: [
    ['Name', 'string'], ['FirstName', 'string'], ['LastName', 'string'], ['AccountId', 'reference', 'Account', 'Account'], ['Email', 'email'], ['Phone', 'phone'],
    ['Title', 'string'], ['Department', 'string'], ['MailingCity', 'string'], ['MailingCountry', 'string'], ['LeadSource', 'picklist'], ['Birthdate', 'date'],
    ['ReportsToId', 'reference', 'Contact', 'ReportsTo'], ...OWNED,
  ],
  Opportunity: [
    ['Name', 'string'], ['AccountId', 'reference', 'Account', 'Account'], ['Amount', 'currency'], ['CloseDate', 'date'], ['StageName', 'picklist'], ['Probability', 'percent'],
    ['Type', 'picklist'], ['LeadSource', 'picklist'], ['IsClosed', 'boolean'], ['IsWon', 'boolean'], ['ForecastCategoryName', 'picklist'], ['NextStep', 'string'],
    ['Weighted_Amount__c', 'currency'], ['Region_Code__c', 'string'], ['ContactId', 'reference', 'Contact', 'Contact'], ...OWNED,
  ],
  Case: [
    ['CaseNumber', 'string'], ['Subject', 'string'], ['Status', 'picklist'], ['Priority', 'picklist'], ['Origin', 'picklist'], ['AccountId', 'reference', 'Account', 'Account'],
    ['ContactId', 'reference', 'Contact', 'Contact'], ['IsClosed', 'boolean'], ['ClosedDate', 'datetime'], ['Description', 'textarea'], ['ParentId', 'reference', 'Case', 'Parent'], ...OWNED,
  ],
  Lead: [
    ['Name', 'string'], ['FirstName', 'string'], ['LastName', 'string'], ['Company', 'string'], ['Email', 'email'], ['Status', 'picklist'], ['LeadSource', 'picklist'],
    ['Industry', 'picklist'], ['Rating', 'picklist'], ['Country', 'string'], ['IsConverted', 'boolean'], ...OWNED,
  ],
  User: [
    ['Name', 'string'], ['Username', 'string'], ['FirstName', 'string'], ['LastName', 'string'], ['Email', 'email'], ['Alias', 'string'], ['IsActive', 'boolean'],
    ['ProfileId', 'reference', 'Profile', 'Profile'], ['UserRoleId', 'reference', 'UserRole', 'UserRole'], ['ManagerId', 'reference', 'User', 'Manager'],
    ['Title', 'string'], ['Department', 'string'], ['Phone', 'phone'], ['FederationIdentifier', 'string'],
    ['TimeZoneSidKey', 'picklist'], ['LocaleSidKey', 'picklist'], ['LanguageLocaleKey', 'picklist'], ['LastLoginDate', 'datetime'], ...AUDIT,
  ],
  Task: [
    ['Subject', 'string'], ['Status', 'picklist'], ['Priority', 'picklist'], ['ActivityDate', 'date'], ['WhoId', 'reference', 'Contact', 'Who'], ['WhatId', 'reference', 'Account', 'What'],
    ['IsClosed', 'boolean'], ...OWNED,
  ],
  Invoice__c: [
    ['Name', 'string'], ['Account__c', 'reference', 'Account', 'Account__r'], ['Status__c', 'picklist'], ['Due_Date__c', 'date'], ['Total__c', 'currency'], ['Line_Count__c', 'double'],
    ['Paid__c', 'boolean'], ...OWNED,
  ],
  Invoice_Line__c: [
    ['Name', 'string'], ['Invoice__c', 'reference', 'Invoice__c', 'Invoice__r'], ['Product__c', 'reference', 'Product2', 'Product__r'], ['Quantity__c', 'double'], ['Unit_Price__c', 'currency'],
    ['Line_Total__c', 'currency'], ['IsDeleted', 'boolean'], ...AUDIT,
  ],
  Product2: [['Name', 'string'], ['ProductCode', 'string'], ['Family', 'picklist'], ['IsActive', 'boolean'], ['Description', 'textarea'], ['IsDeleted', 'boolean'], ...AUDIT],
  OpportunityLineItem: [
    ['Name', 'string'], ['OpportunityId', 'reference', 'Opportunity', 'Opportunity'], ['Product2Id', 'reference', 'Product2', 'Product2'], ['Quantity', 'double'], ['UnitPrice', 'currency'],
    ['TotalPrice', 'currency'], ['ServiceDate', 'date'], ['IsDeleted', 'boolean'], ...AUDIT,
  ],
  Project__c: [
    ['Name', 'string'], ['Account__c', 'reference', 'Account', 'Account__r'], ['Opportunity__c', 'reference', 'Opportunity', 'Opportunity__r'], ['Status__c', 'picklist'], ['Start_Date__c', 'date'],
    ['Budget__c', 'currency'], ...OWNED,
  ],
  Shipment__c: [
    ['Name', 'string'], ['Account__c', 'reference', 'Account', 'Account__r'], ['Invoice__c', 'reference', 'Invoice__c', 'Invoice__r'], ['Carrier__c', 'picklist'], ['Shipped_Date__c', 'date'],
    ['Tracking_Number__c', 'string'], ...OWNED,
  ],
  Region_Setting__mdt: [['DeveloperName', 'string'], ['MasterLabel', 'string'], ['Label', 'string'], ['QualifiedApiName', 'string'], ['Region__c', 'picklist'], ['Discount__c', 'percent']],
  Order_Event__e: [['ReplayId', 'string'], ['Order_Number__c', 'string'], ['Status__c', 'picklist'], ['CreatedDate', 'datetime'], ['CreatedById', 'reference', 'User', 'CreatedBy']],
};

/** Describe details beyond the defaults, for the Schema page: formulas, help text, external IDs… */
const EXTRA: Record<string, Partial<FieldInfo>> = {
  // A user's name comes from their first and last names.
  'User.Name': { createable: false, updateable: false },
  'User.LastLoginDate': { createable: false, updateable: false },
  'Account.ERP_Id__c': { label: 'ERP ID', length: 40, externalId: true, unique: true, inlineHelpText: 'The customer number in the ERP. Integrations upsert accounts on it.' },
  'Account.CustomerPriority__c': { label: 'Customer Priority', inlineHelpText: 'How quickly support answers this customer. High means within an hour.' },
  'Account.SLA__c': { label: 'SLA', inlineHelpText: 'The support plan the customer pays for.', picklistDefault: 'Silver' },
  'Account.Region__c': { restrictedPicklist: true, picklistLabels: { EMEA: 'Europe, Middle East and Africa', APAC: 'Asia Pacific', AMER: 'Americas' } },
  'Account.Sub_Region__c': { label: 'Sub-Region', dependentPicklist: true, controllerName: 'Region__c' },
  'Account.Days_Since_Created__c': { label: 'Days Since Created', calculated: true, calculatedFormula: 'TODAY() - DATEVALUE(CreatedDate)', precision: 18, scale: 0, createable: false, updateable: false, nillable: true },
  'Account.Notes__c': { extraTypeInfo: 'richtextarea', length: 32768 },
  'Account.Key_Account__c': { label: 'Key Account', defaultValue: true },
  'Account.BillingAddress': { label: 'Billing Address', createable: false, updateable: false },
  'Opportunity.Region_Code__c': { label: 'Region Code', length: 5, inlineHelpText: 'Five digits, like 02134.' },
  'Contact.Name': { createable: false, updateable: false, nillable: true },
  'Lead.Name': { createable: false, updateable: false, nillable: true },
  'Opportunity.Weighted_Amount__c': { label: 'Weighted Amount', calculated: true, calculatedFormula: 'Amount * Probability / 100', createable: false, updateable: false, nillable: true },
  'Case.CaseNumber': { label: 'Case Number', autoNumber: true, length: 30, createable: false, updateable: false, nillable: false, defaultedOnCreate: true },
  'Invoice__c.Name': { label: 'Invoice Number', autoNumber: true, length: 80, createable: false, updateable: false, defaultedOnCreate: true },
  'Invoice__c.Account__c': { inlineHelpText: 'The account that pays this invoice.' },
  'Invoice__c.Status__c': { picklistDefault: 'Draft' },
  'Invoice__c.Due_Date__c': { label: 'Due Date', defaultValueFormula: 'TODAY() + 30' },
  'Invoice__c.Total__c': { calculated: true, createable: false, updateable: false, nillable: true },
  'Invoice__c.Line_Count__c': { label: 'Line Count', calculated: true, precision: 18, scale: 0, createable: false, updateable: false, nillable: true },
  'Invoice_Line__c.Name': { label: 'Line Number', autoNumber: true, createable: false, updateable: false, defaultedOnCreate: true },
  'Invoice_Line__c.Invoice__c': { cascadeDelete: true, relationshipOrder: 0, nillable: false, updateable: false },
  'Invoice_Line__c.Quantity__c': { precision: 10, scale: 2 },
  'Invoice_Line__c.Line_Total__c': { label: 'Line Total', calculated: true, calculatedFormula: 'Quantity__c * Unit_Price__c', createable: false, updateable: false, nillable: true },
  'OpportunityLineItem.OpportunityId': { cascadeDelete: true, nillable: false, updateable: false },
  'OpportunityLineItem.Name': { createable: false, updateable: false },
  'Task.WhoId': { referenceTo: ['Contact', 'Lead'] },
  'Task.WhatId': { referenceTo: ['Account', 'Asset', 'Campaign', 'Case', 'Contract', 'Opportunity', 'Order', 'Product2', 'Quote', 'Invoice__c'] },
};

const TOOLING_FIELDS: Record<string, F[]> = {
  ApexClass: [
    ['Name', 'string'], ['NamespacePrefix', 'string'], ['ApiVersion', 'double'], ['Status', 'picklist'], ['IsValid', 'boolean'], ['LengthWithoutComments', 'int'],
    ['BodyCrc', 'double'], ['Body', 'textarea'], ['ManageableState', 'picklist'], ...AUDIT,
  ],
  ApexTrigger: [
    ['Name', 'string'], ['TableEnumOrId', 'picklist'], ['ApiVersion', 'double'], ['Status', 'picklist'], ['IsValid', 'boolean'], ['UsageBeforeInsert', 'boolean'],
    ['UsageAfterInsert', 'boolean'], ['UsageBeforeUpdate', 'boolean'], ['Body', 'textarea'], ...AUDIT,
  ],
  ApexLog: [
    ['LogUserId', 'reference', 'User', 'LogUser'], ['LogLength', 'int'], ['Operation', 'string'], ['Request', 'string'], ['Status', 'string'], ['DurationMilliseconds', 'int'],
    ['StartTime', 'datetime'], ['Location', 'picklist'], ['Application', 'string'], ...AUDIT,
  ],
  ApexCodeCoverageAggregate: [['ApexClassOrTriggerId', 'reference', 'ApexClass', 'ApexClassOrTrigger'], ['NumLinesCovered', 'int'], ['NumLinesUncovered', 'int'], ['Coverage', 'complexvalue'], ...AUDIT],
  CustomField: [
    ['DeveloperName', 'string'], ['TableEnumOrId', 'string'], ['NamespacePrefix', 'string'], ['Description', 'textarea'], ['Length', 'int'], ['FullName', 'string'], ['Metadata', 'complexvalue'], ...AUDIT,
  ],
  FlowDefinition: [['DeveloperName', 'string'], ['MasterLabel', 'string'], ['ActiveVersionId', 'reference', 'Flow', 'ActiveVersion'], ['LatestVersionId', 'reference', 'Flow', 'LatestVersion'], ['Description', 'textarea'], ['NamespacePrefix', 'string'], ...AUDIT],
  ValidationRule: [['ValidationName', 'string'], ['EntityDefinitionId', 'string'], ['Active', 'boolean'], ['Description', 'textarea'], ['ErrorMessage', 'string'], ['ErrorDisplayField', 'string'], ...AUDIT],
  EntityDefinition: [['QualifiedApiName', 'string'], ['Label', 'string'], ['DeveloperName', 'string'], ['KeyPrefix', 'string'], ['PluralLabel', 'string'], ['IsCustomizable', 'boolean'], ['NamespacePrefix', 'string']],
};

const DATA_OBJECTS = [
  'Account', 'AccountContactRelation', 'AccountFeed', 'AccountHistory', 'AccountShare', 'Asset', 'AsyncApexJob', 'Attachment', 'Campaign', 'CampaignMember',
  'Case', 'CaseComment', 'CaseHistory', 'Contact', 'ContactHistory', 'ContentDocument', 'ContentDocumentLink', 'ContentVersion', 'Contract', 'CronTrigger',
  'Dashboard', 'Document', 'EmailMessage', 'EmailTemplate', 'Event', 'Group', 'GroupMember', 'Lead', 'LeadHistory', 'LoginHistory',
  'Note', 'Opportunity', 'OpportunityContactRole', 'OpportunityHistory', 'OpportunityLineItem', 'Order', 'OrderItem', 'Organization', 'PermissionSet', 'PermissionSetAssignment',
  'Pricebook2', 'PricebookEntry', 'Product2', 'Profile', 'Quote', 'QuoteLineItem', 'RecordType', 'Report', 'Task', 'User', 'UserRole',
  'Invoice__c', 'Invoice_Line__c', 'Project__c', 'Shipment__c', 'acme__Subscription__c',
  'AccountChangeEvent', 'CaseFeed', 'CaseShare', 'ContactShare', 'LeadShare', 'OpportunityShare', 'UserFeed', 'NewsFeed',
  'Invoice__History', 'Invoice__Share', 'Invoice__ChangeEvent', 'Region_Setting__mdt', 'Order_Event__e', 'Integration_Settings__c',
];

const PREFIX: Record<string, string> = {
  Account: '001', Contact: '003', Opportunity: '006', Case: '500', Lead: '00Q', User: '005', Task: '00T', Profile: '00e', UserRole: '00E',
  ApexClass: '01p', ApexTrigger: '01q', ApexLog: '07L', CustomField: '00N', FlowDefinition: '300', Flow: '301', ValidationRule: '03d', EntityDefinition: '000',
  ApexCodeCoverageAggregate: '715', Invoice__c: 'a01', Invoice_Line__c: 'a02', Project__c: 'a03', Shipment__c: 'a04', acme__Subscription__c: 'a05',
  Region_Setting__mdt: 'm00', Integration_Settings__c: 'a06',
};

/** Record types, other than Master. */
const RECORD_TYPES: Record<string, RecordTypeInfo[]> = {
  Account: [
    { name: 'Customer', developerName: 'Customer', recordTypeId: '0125j000000KxAbAAK', active: true, defaultRecordTypeMapping: true },
    { name: 'Partner', developerName: 'Partner', recordTypeId: '0125j000000KxAcAAK', active: true },
    { name: 'Reseller (old)', developerName: 'Reseller', recordTypeId: '0125j000000KxAdAAK' },
  ],
  Opportunity: [
    { name: 'New Business', developerName: 'New_Business', recordTypeId: '0125j000000KxAeAAK', active: true, defaultRecordTypeMapping: true },
    { name: 'Renewal', developerName: 'Renewal', recordTypeId: '0125j000000KxAfAAK', active: true },
  ],
};

/** How many rows each object has when a query sets no LIMIT. */
export const SIZE: Record<string, number> = { Account: 1240, Contact: 3480, Opportunity: 860, Case: 412, Lead: 2210, User: 48, Task: 5120, ApexClass: 214, ApexTrigger: 31, ApexLog: 57 };

export const COMPANIES = ['Acme Corp', 'Globex', 'Initech', 'Umbrella Health', 'Stark Industries', 'Wayne Enterprises', 'Hooli', 'Vandelay Imports', 'Soylent Foods', 'Tyrell Systems', 'Cyberdyne', 'Wonka Candy', 'Gringotts Bank', 'Oceanic Air', 'Massive Dynamic', 'Pied Piper'];
const FIRST = ['Ana', 'Ben', 'Chloé', 'Dmitri', 'Esra', 'Farah', 'Gus', 'Hiro', 'Ines', 'Jamal', 'Kai', 'Lena', 'Mateo', 'Nora', 'Omar', 'Priya'];
const LAST = ['Okafor', 'Lindqvist', 'Nakamura', 'García', 'Haddad', 'Novak', 'Silva', 'Chen', 'Müller', 'Rossi', 'Kowalski', 'Dubois', 'Shah', 'Ivanova', "O'Brien", 'Park'];
const CLASSES = ['AccountService', 'AccountServiceTest', 'CaseRouter', 'CaseRouterTest', 'InvoiceBatch', 'InvoiceBatchTest', 'LeadScoring', 'OpportunityTriggerHandler', 'PaymentGateway', 'ShipmentCallout', 'TestDataFactory', 'UserProvisioning'];
const PICK: Record<string, string[]> = {
  Industry: ['Technology', 'Healthcare', 'Energy', 'Finance', 'Retail', 'Manufacturing', 'Media'],
  Rating: ['Hot', 'Warm', 'Cold'],
  Type: ['Customer - Direct', 'Customer - Channel', 'Prospect', 'Partner'],
  StageName: ['Prospecting', 'Qualification', 'Needs Analysis', 'Proposal/Price Quote', 'Negotiation/Review', 'Closed Won', 'Closed Lost'],
  Status: ['New', 'Working', 'Escalated', 'Closed'],
  Priority: ['High', 'Medium', 'Low'],
  Origin: ['Email', 'Phone', 'Web'],
  LeadSource: ['Web', 'Phone Inquiry', 'Partner Referral', 'Trade Show', 'Other'],
  ForecastCategoryName: ['Pipeline', 'Best Case', 'Commit', 'Closed'],
  Active__c: ['Yes', 'No'],
  CustomerPriority__c: ['High', 'Medium', 'Low'],
  SLA__c: ['Gold', 'Silver', 'Bronze', 'Platinum'],
  Region__c: ['EMEA', 'APAC', 'AMER'],
  Sub_Region__c: ['Western Europe', 'Middle East', 'Africa', 'East Asia', 'Oceania', 'North America', 'Latin America'],
  Status__c: ['Draft', 'Sent', 'Paid', 'Overdue'],
  TimeZoneSidKey: ['Africa/Cairo', 'Africa/Casablanca', 'America/Los_Angeles', 'America/Sao_Paulo', 'Asia/Tokyo', 'Europe/Berlin', 'Europe/Paris'],
  LocaleSidKey: ['de_DE', 'en_GB', 'en_US', 'fr_FR', 'ja_JP'],
  LanguageLocaleKey: ['de', 'en_US', 'fr', 'ja'],
  ManageableState: ['unmanaged', 'installed'],
  Location: ['Monitoring', 'SystemLog'],
  TableEnumOrId: ['Account', 'Opportunity', 'Case', 'Lead'],
  Family: ['Hardware', 'Software', 'Services'],
  Carrier__c: ['DHL', 'FedEx', 'UPS'],
};

/** A stable pseudo-random number for a row and field, so the same query shows the same data. */
function hash(...parts: (string | number)[]): number {
  let h = 2166136261;
  for (const ch of parts.join('|')) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const pick = <T,>(list: readonly T[], n: number): T => list[n % list.length];

/** Letters without accents, for made-up email addresses. */
const plain = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9.@]/g, '');

export function sfId(object: string, n: number): string {
  const prefix = PREFIX[object] ?? (object.endsWith('__c') ? 'a0X' : '0Xx');
  const chars = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  let s = '';
  let v = n + 1;
  for (let i = 0; i < 5; i++) {
    s = chars[v % 62] + s;
    v = Math.floor(v / 62);
  }
  // The last three letters follow from the first fifteen, as in a real id.
  const id15 = `${prefix}5j00000${s}`.slice(0, 15);
  return id15 + idSuffix(id15);
}

/** Which pretend record an id names: the row number sfId made it from, or null. */
export function mockIndex(id: string): number | null {
  const chars = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  if (!/^[A-Za-z0-9]{3}5j00000[A-Za-z0-9]{5}/.test(id)) return null;
  let v = 0;
  for (const c of id.slice(10, 15)) v = v * 62 + chars.indexOf(c);
  return v >= 1 ? v - 1 : null;
}

/** Key prefix → object, as the org's global describe lists them. Custom objects share one in the preview, so the first wins. */
export function mockPrefixes(tooling: boolean): Record<string, string> {
  const names = tooling ? TOOLING_OBJECTS : DATA_OBJECTS;
  const out: Record<string, string> = {};
  for (const n of names) {
    const p = PREFIX[n] ?? (!tooling && n.endsWith('__c') ? 'a0X' : null);
    if (p && p !== '000' && !(p in out)) out[p] = n;
  }
  return out;
}

export function fieldsFor(object: string, tooling: boolean): FieldInfo[] {
  const table = tooling ? TOOLING_FIELDS : DATA_FIELDS;
  const custom = object.endsWith('__c');
  const list: F[] = table[object] ?? (tooling ? [['DeveloperName', 'string'], ['MasterLabel', 'string'], ...AUDIT] : [['Name', 'string'], ...(custom ? [['Amount__c', 'currency'], ['Status__c', 'picklist'], ['Account__c', 'reference', 'Account', 'Account__r']] as F[] : []), ...OWNED]);
  return [['Id', 'id'] as F, ...list].map(([name, type, ref, rel]) => {
    const f: FieldInfo = {
      name,
      label: name.replace(/__c$/, '').replace(/Id$/, (m) => (type === 'reference' ? '' : m)).replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim() || name,
      type,
      relationshipName: rel ?? null,
      referenceTo: ref ? [ref] : [],
      custom: name.endsWith('__c'),
      ...(type === 'picklist' && PICK[name] ? { picklistValues: PICK[name] } : {}),
      ...mockFlags(name, type),
      ...(tooling ? {} : EXTRA[`${object}.${name}`]),
    };
    // The core drops false flags, so the mock does too.
    for (const k of Object.keys(f) as (keyof FieldInfo)[]) if (f[k] === false) delete f[k];
    return f;
  });
}

/** Describe flags much as Salesforce sets them: system fields read-only, Name required. */
function mockFlags(name: string, type: string): Partial<FieldInfo> {
  const system = type === 'id' || ['CreatedDate', 'CreatedById', 'LastModifiedDate', 'LastModifiedById', 'SystemModstamp', 'IsDeleted', 'LastActivityDate', 'LastViewedDate', 'LastReferencedDate'].includes(name);
  const calculated = /^(Is|Has)[A-Z]/.test(name) && type === 'boolean' && name !== 'IsActive';
  const required = ['Name', 'LastName', 'StageName', 'CloseDate', 'Subject', 'Status', 'Company'].includes(name);
  const length = type === 'string' || type === 'email' || type === 'url' || type === 'phone' ? (name === 'Name' ? 255 : 80) : type === 'textarea' ? 32_000 : type === 'id' || type === 'reference' ? 18 : undefined;
  return {
    ...(length !== undefined ? { length } : {}),
    ...(type === 'currency' ? { precision: 18, scale: 2 } : type === 'percent' || type === 'double' ? { precision: 18, scale: 0 } : {}),
    ...(system || calculated ? {} : { createable: true, updateable: true }),
    ...(required || system || type === 'boolean' ? {} : { nillable: true }),
    ...(name === 'Name' || name === 'Subject' || name === 'CaseNumber' ? { nameField: true } : {}),
    ...(calculated ? { calculated: true } : {}),
    // A checkbox always starts with a value.
    ...(name === 'OwnerId' || (type === 'boolean' && !system && !calculated) ? { defaultedOnCreate: true } : {}),
  };
}

/** Child relationships: name, child object, its field, and what deleting the parent does to them. */
const CHILDREN: Record<string, [string, string, string, ('cascade' | 'restrict')?][]> = {
  Account: [
    ['Contacts', 'Contact', 'AccountId', 'cascade'], ['Opportunities', 'Opportunity', 'AccountId', 'cascade'], ['Cases', 'Case', 'AccountId'], ['Tasks', 'Task', 'WhatId', 'cascade'],
    ['ChildAccounts', 'Account', 'ParentId'], ['Invoices__r', 'Invoice__c', 'Account__c', 'restrict'], ['Projects__r', 'Project__c', 'Account__c'], ['Shipments__r', 'Shipment__c', 'Account__c'],
    ['Histories', 'AccountHistory', 'AccountId', 'cascade'], ['Shares', 'AccountShare', 'AccountId', 'cascade'], ['Feeds', 'AccountFeed', 'ParentId', 'cascade'],
  ],
  Contact: [['Cases', 'Case', 'ContactId'], ['Opportunities', 'Opportunity', 'ContactId'], ['ReportingContacts', 'Contact', 'ReportsToId'], ['Tasks', 'Task', 'WhoId', 'cascade'], ['Histories', 'ContactHistory', 'ContactId', 'cascade'], ['Shares', 'ContactShare', 'ContactId', 'cascade']],
  Opportunity: [['Tasks', 'Task', 'WhatId', 'cascade'], ['OpportunityLineItems', 'OpportunityLineItem', 'OpportunityId', 'cascade'], ['Projects__r', 'Project__c', 'Opportunity__c'], ['Histories', 'OpportunityHistory', 'OpportunityId', 'cascade']],
  Case: [['Tasks', 'Task', 'WhatId', 'cascade'], ['CaseComments', 'CaseComment', 'ParentId', 'cascade'], ['Cases', 'Case', 'ParentId'], ['Feeds', 'CaseFeed', 'ParentId', 'cascade']],
  User: [['ManagedUsers', 'User', 'ManagerId']],
  Invoice__c: [['Invoice_Lines__r', 'Invoice_Line__c', 'Invoice__c', 'cascade'], ['Shipments__r', 'Shipment__c', 'Invoice__c'], ['Tasks', 'Task', 'WhatId', 'cascade'], ['Histories', 'Invoice__History', 'ParentId', 'cascade']],
  Product2: [['Invoice_Lines__r', 'Invoice_Line__c', 'Product__c'], ['OpportunityLineItems', 'OpportunityLineItem', 'Product2Id']],
};

/** "Opportunities" for Opportunity, "Invoice Lines" for Invoice Line. */
const pluralLabel = (label: string) => (/[^aeiou]y$/.test(label) ? `${label.slice(0, -1)}ies` : /(s|x|ch|sh)$/.test(label) ? `${label}es` : `${label}s`);

export function mockObjects(): string[] {
  return DATA_OBJECTS;
}

export function mockDescribe(object: string, tooling: boolean): ObjectInfo {
  const known = tooling ? TOOLING_OBJECTS.some((o) => o.toLowerCase() === object.toLowerCase()) : DATA_OBJECTS.some((o) => o.toLowerCase() === object.toLowerCase());
  if (!known || !isApiName(object)) {
    throw { kind: 'command', message: `The requested resource does not exist`, name: 'NOT_FOUND' };
  }
  const name = (tooling ? TOOLING_OBJECTS : DATA_OBJECTS).find((o) => o.toLowerCase() === object.toLowerCase()) ?? object;
  const childRelationships: ChildRelationship[] = tooling
    ? []
    : (CHILDREN[name] ?? []).map(([relationshipName, childSObject, field, del]) => ({ relationshipName, childSObject, field, ...(del === 'cascade' ? { cascadeDelete: true } : del === 'restrict' ? { restrictedDelete: true } : {}) }));
  const prefix = PREFIX[name];
  const label = name.replace(/__(c|mdt|e)$/, '').replace(/^acme__/, '').replace(/__/g, ' ').replace(/_/g, ' ');
  // Feeds, history and change events can't be created or changed.
  const readOnly = tooling || /(Feed|History|ChangeEvent)$/.test(name) || name.endsWith('__mdt');
  return {
    name,
    label,
    labelPlural: pluralLabel(label),
    queryable: true,
    custom: name.includes('__'),
    ...(prefix ? { keyPrefix: prefix } : {}),
    createable: !readOnly,
    updateable: !readOnly,
    deletable: !readOnly && !name.endsWith('__e'),
    ...(name === 'Integration_Settings__c' ? { customSetting: true } : {}),
    fields: fieldsFor(name, tooling),
    childRelationships,
    ...(!tooling && RECORD_TYPES[name] ? { recordTypeInfos: RECORD_TYPES[name] } : {}),
  };
}

export function mockValue(object: string, f: FieldInfo, i: number): unknown {
  const h = hash(object, f.name, i);
  const company = pick(COMPANIES, hash(object, i) % 997);
  const first = pick(FIRST, hash('f', object, i));
  const last = pick(LAST, hash('l', object, i));
  const day = (offset: number) => new Date(Date.UTC(2026, 10, 30) - offset * 86_400_000);
  switch (f.type) {
    case 'id':
      return sfId(object, i);
    case 'reference':
      if (f.name === 'ParentId' && h % 3) return null;
      return sfId(f.referenceTo?.[0] ?? 'X', h % 400);
    case 'boolean':
      return h % 2 === 0;
    case 'currency':
      return Math.round((h % 900_000) / 10) * 10 + 1000;
    case 'percent':
      return (h % 10) * 10;
    case 'int':
      return h % 5000;
    case 'double':
      return f.name === 'ApiVersion' ? pick([58, 59, 60, 61, 62, 63, 64, 65], h) : (h % 100_000) / 10;
    case 'date':
      return day(h % 400).toISOString().slice(0, 10);
    case 'datetime':
      return day(h % 400).toISOString().replace('Z', '+0000');
    case 'email':
      return plain(`${first}.${last}@${company.split(' ')[0]}.example`);
    case 'phone':
      return `(415) 555-${String(1000 + (h % 9000))}`;
    case 'url':
      return `https://www.${company.split(' ')[0].toLowerCase()}.example`;
    case 'picklist':
      return PICK[f.name] ? pick(PICK[f.name], h) : 'Other';
    case 'address':
      return { street: `${h % 900} Market St`, city: pick(['Paris', 'Cairo', 'Tokyo', 'Austin'], h), postalCode: String(10000 + (h % 89999)), country: pick(['France', 'Egypt', 'Japan', 'United States'], h) };
    case 'complexvalue':
      return f.name === 'Coverage' ? { coveredLines: [3, 4, 7], uncoveredLines: [9] } : { type: 'Text', label: 'Region', length: 80, required: false };
    case 'textarea':
      if (f.name === 'Body') return `public with sharing class ${pick(CLASSES, i)} {\n  // ${h % 400} lines\n}`;
      if (f.name.startsWith('Billing')) return `${h % 900} Market St`;
      return h % 3 ? null : `Notes from the ${pick(['kickoff', 'renewal', 'QBR', 'support'], h)} call.`;
    default:
      break;
  }
  switch (f.name) {
    case 'Name':
      if (object === 'Account') return i < COMPANIES.length ? COMPANIES[i] : `${company} ${pick(['EMEA', 'APAC', 'West', 'East', 'Labs', 'Group'], h)}`;
      if (object === 'Opportunity') return `${company} - ${pick(['Platform', 'Renewal', 'Expansion', 'Pilot'], h)}`;
      if (['Contact', 'Lead', 'User'].includes(object)) return `${first} ${last}`;
      if (object === 'ApexClass' || object === 'ApexTrigger') return i < CLASSES.length ? CLASSES[i] : `${pick(CLASSES, h)}${i}`;
      return `${object.replace(/__c$/, '').replace(/_/g, ' ')} ${i + 1}`;
    case 'FirstName':
      return first;
    case 'LastName':
      return last;
    case 'Company':
      return company;
    case 'Username':
      return plain(`${first}.${last}@acme.example`);
    case 'Alias':
      return `${first[0]}${last.slice(0, 4)}`.toLowerCase();
    case 'CaseNumber':
      return String(1000 + i).padStart(8, '0');
    case 'AccountNumber':
      return `CD${String(h % 1_000_000).padStart(6, '0')}`;
    case 'Subject':
      return pick(['Cannot sign in', 'Invoice question', 'Shipment delayed', 'Feature request', 'Call back', 'Send proposal'], h);
    case 'BillingCity':
    case 'MailingCity':
      return pick(['Paris', 'Cairo', 'Tokyo', 'Austin', 'Berlin', 'Lagos', 'São Paulo'], h);
    case 'BillingCountry':
    case 'MailingCountry':
    case 'Country':
      return pick(['France', 'Egypt', 'Japan', 'United States', 'Germany', 'Nigeria', 'Brazil'], h);
    case 'Operation':
      return pick(['/apex/InvoicePage', 'Api', 'Batch Apex', 'Execute Anonymous'], h);
    case 'Status':
      return object === 'ApexLog' ? 'Success' : object === 'ApexClass' || object === 'ApexTrigger' ? 'Active' : pick(PICK.Status, h);
    default:
      return h % 4 ? `${f.name.replace(/__c$/, '')} ${h % 100}` : null;
  }
}

/** One record with the fields the query asked for, related records nested like Salesforce returns them. */
function record(fields: string[], info: ObjectInfo, tooling: boolean, i: number): Record<string, unknown> {
  const rec: Record<string, unknown> = { attributes: { type: info.name, url: `/services/data/v65.0/${tooling ? 'tooling/' : ''}sobjects/${info.name}/${sfId(info.name, i)}` } };
  for (const path of fields) {
    const parts = path.split('.');
    if (parts.length === 1) {
      const f = info.fields.find((x) => x.name.toLowerCase() === path.toLowerCase());
      if (f) rec[f.name] = mockValue(info.name, f, i);
      continue;
    }
    const relField = info.fields.find((x) => x.relationshipName?.toLowerCase() === parts[0].toLowerCase());
    if (!relField) continue;
    const target = relField.referenceTo?.[0] ?? 'User';
    if (relField.name === 'ParentId' && hash(info.name, relField.name, i) % 3) {
      rec[relField.relationshipName!] = null;
      continue;
    }
    const n = hash(info.name, relField.name, i) % 400;
    const relInfo: ObjectInfo = { name: target, fields: fieldsFor(target, false) };
    const child = (rec[relField.relationshipName!] as Record<string, unknown> | undefined) ?? { attributes: { type: target } };
    Object.assign(child, record([parts.slice(1).join('.')], relInfo, false, n));
    child.attributes = { type: target };
    rec[relField.relationshipName!] = child;
  }
  return rec;
}

function fail(message: string, name: string): never {
  throw { kind: 'command', message, name };
}

/** Runs a query against the pretend org. Understands the SELECT list, LIMIT, COUNT() and a simple GROUP BY. */
export function mockQuery(query: string, tooling: boolean): { records: Record<string, unknown>[]; totalSize: number; done: boolean } {
  const p = parseSelect(query);
  if (!p) fail(`unexpected token: '${query.trim().split(/\s+/).slice(0, 3).join(' ')}'`, 'MALFORMED_QUERY');
  let info: ObjectInfo;
  try {
    info = mockDescribe(p.object, tooling);
  } catch {
    fail(
      tooling
        ? `sObject type '${p.object}' is not supported by the Tooling API. Turn off Tooling API to query regular objects.`
        : `sObject type '${p.object}' is not supported. If you are attempting to use a custom object, be sure to append the '__c' after the entity name.`,
      'INVALID_TYPE',
    );
  }
  const limitMatch = /\blimit\s+(\d+)/i.exec(p.rest);
  const size = SIZE[info.name] ?? 37;
  const total = limitMatch ? Math.min(size, Number(limitMatch[1])) : size;

  const fields = p.fields.map((f) => f.trim());
  const aggregates = fields.filter((f) => /\(/.test(f) && !/^\(/.test(f));
  if (fields.length === 1 && /^count\(\s*\)$/i.test(fields[0])) return { records: [], totalSize: total, done: true };

  for (const f of fields) {
    if (/\(/.test(f)) continue;
    const head = f.split('.')[0];
    const ok = f.includes('.') ? info.fields.some((x) => x.relationshipName?.toLowerCase() === head.toLowerCase()) : info.fields.some((x) => x.name.toLowerCase() === f.toLowerCase());
    if (!ok) fail(`No such column '${f}' on entity '${info.name}'. If you are attempting to use a custom field, be sure to append the '__c' after the custom field name.`, 'INVALID_FIELD');
  }

  const groupBy = /\bgroup\s+by\s+([A-Za-z0-9_.]+)/i.exec(p.rest)?.[1];
  if (aggregates.length) {
    const plain = fields.filter((f) => !aggregates.includes(f));
    const agg = (n: number) => Object.fromEntries(aggregates.map((a, j) => [/\s(\w+)$/.exec(a)?.[1] ?? `expr${j}`, /^count/i.test(a) ? n : Math.round(n * 1234.5)]));
    if (!groupBy) {
      if (plain.length) fail(`Field must be grouped or aggregated: ${plain[0]}`, 'MALFORMED_QUERY');
      return { records: [{ attributes: { type: 'AggregateResult' }, ...agg(size) }], totalSize: 1, done: true };
    }
    const f = info.fields.find((x) => x.name.toLowerCase() === groupBy.toLowerCase());
    const counts = new Map<unknown, number>();
    for (let i = 0; i < size; i++) {
      const v = f ? mockValue(info.name, f, i) : null;
      counts.set(v, (counts.get(v) ?? 0) + 1);
    }
    const records = [...counts].map(([v, n]) => ({ attributes: { type: 'AggregateResult' }, [f?.name ?? groupBy]: v, ...agg(n) }));
    return { records, totalSize: records.length, done: true };
  }

  // Subqueries in the SELECT list return a few child records each.
  const records = Array.from({ length: total }, (_, i) => {
    const rec = record(fields.filter((f) => !f.startsWith('(')), info, tooling, i);
    for (const sub of fields.filter((f) => f.startsWith('('))) {
      const rel = /\bfrom\s+(\w+)/i.exec(sub)?.[1] ?? 'Children';
      const n = hash(info.name, rel, i) % 4;
      rec[rel] = n ? { totalSize: n, done: true, records: Array.from({ length: n }, () => ({ attributes: { type: rel } })) } : null;
    }
    return rec;
  });
  return { records, totalSize: total, done: true };
}

