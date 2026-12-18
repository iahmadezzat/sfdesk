// Pretend components, comparisons, deploys and retrieves for the Deploy &
// Retrieve page in the browser preview. The real app runs sf in the core
// (src-tauri/src/deploy.rs).

import type { Item } from './deploy';

type Members = Record<string, string[]>;

/** What the sample project holds. */
const PROJECT: Members = {
  ApexClass: ['FileUtilities', 'FileUtilitiesTest', 'GeocodingService', 'GeocodingServiceTest', 'PagedResult', 'PropertyController', 'PropertyControllerTest', 'SampleDataController', 'SampleDataControllerTest'],
  ApexTrigger: ['PropertyTrigger'],
  LightningComponentBundle: ['brokerCard', 'daysOnMarket', 'mapListView', 'paginator', 'propertyCarousel', 'propertyFilter', 'propertyListMap', 'propertySummary', 'propertyTileList', 'sampleDataImporter'],
  CustomObject: ['Broker__c', 'Property__c'],
  CustomField: ['Broker__c.Email__c', 'Broker__c.Mobile_Phone__c', 'Broker__c.Title__c', 'Property__c.Baths__c', 'Property__c.Beds__c', 'Property__c.Broker__c', 'Property__c.Date_Listed__c', 'Property__c.Days_On_Market__c', 'Property__c.Price__c', 'Property__c.Status__c'],
  Layout: ['Broker__c-Broker Layout', 'Property__c-Property Layout'],
  FlexiPage: ['Broker_Record_Page', 'Property_Explorer', 'Property_Record_Page'],
  PermissionSet: ['dreamhouse'],
  StaticResource: ['sample_data_brokers', 'sample_data_properties'],
  CustomTab: ['Broker__c', 'Property__c', 'Property_Explorer'],
  CustomApplication: ['Dreamhouse'],
  Flow: ['Create_Property'],
};

/** New in the project: the org doesn't have them yet. */
const NEW = new Set(['ApexClass:GeocodingService', 'ApexClass:GeocodingServiceTest', 'LightningComponentBundle:daysOnMarket', 'CustomField:Property__c.Days_On_Market__c']);

/** Only in the org. */
const ORG_ONLY: Members = {
  ApexClass: ['LegacyImportJob', 'LegacyImportJobTest'],
  LightningComponentBundle: ['oldPropertyTile'],
  CustomField: ['Property__c.Legacy_Id__c'],
  Profile: ['Admin', 'Custom%3A Marketing Profile', 'Standard User'],
  Report: ['Dreamhouse_Reports', 'Dreamhouse_Reports/Properties_by_Status', 'Dreamhouse_Reports/Listings_This_Month'],
  Dashboard: ['Dreamhouse_Dashboards', 'Dreamhouse_Dashboards/Sales_Overview'],
  EmailTemplate: ['unfiled$public', 'unfiled$public/New_Listing_Alert'],
  CustomLabels: ['CustomLabels'],
  RemoteSiteSetting: ['Google_Maps', 'Mapbox'],
  NamedCredential: ['Geocoding_API'],
};

/** Changed in the org since the project last had them. */
const CHANGED = new Set(['ApexClass:PropertyController', 'LightningComponentBundle:propertyFilter', 'CustomField:Property__c.Price__c', 'PermissionSet:dreamhouse']);

const FOLDERS: Record<string, [folder: string, suffix: string]> = {
  ApexClass: ['classes', 'cls'],
  ApexTrigger: ['triggers', 'trigger'],
  ApexPage: ['pages', 'page'],
  CustomObject: ['objects', 'object'],
  Layout: ['layouts', 'layout'],
  FlexiPage: ['flexipages', 'flexipage'],
  PermissionSet: ['permissionsets', 'permissionset'],
  Profile: ['profiles', 'profile'],
  StaticResource: ['staticresources', 'resource'],
  CustomTab: ['tabs', 'tab'],
  CustomApplication: ['applications', 'app'],
  Flow: ['flows', 'flow'],
  Report: ['reports', 'report'],
  Dashboard: ['dashboards', 'dashboard'],
  EmailTemplate: ['email', 'email'],
  CustomLabels: ['labels', 'labels'],
  RemoteSiteSetting: ['remoteSiteSettings', 'remoteSite'],
  NamedCredential: ['namedCredentials', 'namedCredential'],
};

const TYPES = [
  'ApexClass', 'ApexComponent', 'ApexEmailNotifications', 'ApexPage', 'ApexTestSuite', 'ApexTrigger', 'AppMenu', 'AuraDefinitionBundle', 'BrandingSet', 'CompactLayout', 'ContentAsset', 'CspTrustedSite',
  'CustomApplication', 'CustomField', 'CustomLabel', 'CustomLabels', 'CustomMetadata', 'CustomNotificationType', 'CustomObject', 'CustomObjectTranslation', 'CustomPermission', 'CustomSite', 'CustomTab',
  'Dashboard', 'Document', 'EmailTemplate', 'ExternalCredential', 'FieldSet', 'FlexiPage', 'Flow', 'FlowDefinition', 'GlobalValueSet', 'Group', 'Layout', 'LightningComponentBundle', 'LightningMessageChannel',
  'ListView', 'NamedCredential', 'PermissionSet', 'PermissionSetGroup', 'PlatformEventChannel', 'Profile', 'Queue', 'QuickAction', 'RecordType', 'RemoteSiteSetting', 'Report', 'ReportType', 'Role',
  'Settings', 'SharingRules', 'StaticResource', 'Translations', 'ValidationRule', 'WebLink', 'Workflow',
];
const CHILDREN: Record<string, string> = { CustomField: 'CustomObject', ValidationRule: 'CustomObject', RecordType: 'CustomObject', ListView: 'CustomObject', WebLink: 'CustomObject', FieldSet: 'CustomObject', CompactLayout: 'CustomObject', CustomLabel: 'CustomLabels' };
const IN_FOLDER = new Set(['Report', 'Dashboard', 'Document', 'EmailTemplate']);

export function mockTypes() {
  return {
    types: TYPES.map((name) => ({ name, folder: FOLDERS[name]?.[0] ?? null, inFolder: IN_FOLDER.has(name), parent: CHILDREN[name] ?? null })),
    namespace: null,
  };
}

const key = (type: string, name: string) => `${type}:${name}`;
const inProjectBase = (type: string, name: string) => !!PROJECT[type]?.includes(name);

/** What's changed in this preview: components retrieved into the project, or deployed to an org. */
const retrieved = new Set<string>();
const synced = new Map<string, Set<string>>();
const syncedOf = (org: string) => {
  if (!synced.has(org)) synced.set(org, new Set());
  return synced.get(org) as Set<string>;
};
const inProject = (type: string, name: string) => inProjectBase(type, name) || retrieved.has(key(type, name));
const inOrg = (org: string, type: string, name: string) => (inProjectBase(type, name) && !NEW.has(key(type, name))) || !!ORG_ONLY[type]?.includes(name) || syncedOf(org).has(key(type, name));
const differs = (org: string, type: string, name: string) => CHANGED.has(key(type, name)) && !syncedOf(org).has(key(type, name)) && !retrieved.has(key(type, name));

export function mockInventory() {
  const items: Item[] = Object.entries(PROJECT).map(([type, members]) => ({ type, members: [...members, ...[...retrieved].filter((k) => k.startsWith(`${type}:`)).map((k) => k.slice(type.length + 1))].sort() }));
  items.sort((a, b) => (a.type < b.type ? -1 : 1));
  return { items, packageDirs: ['force-app', 'utils'] };
}

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const PEOPLE = ['Alex Morgan', 'Dana Whitfield', 'Sam Okafor', 'Priya Raman'];

export function mockMembers(org: string, type: string) {
  const names = new Set<string>();
  for (const n of PROJECT[type] ?? []) if (inOrg(org, type, n)) names.add(n);
  for (const n of ORG_ONLY[type] ?? []) names.add(n);
  for (const k of syncedOf(org)) if (k.startsWith(`${type}:`)) names.add(k.slice(type.length + 1));
  if (!names.size && !IN_FOLDER.has(type) && !['ApexTestSuite', 'Settings', 'Translations', 'CustomObjectTranslation'].includes(type)) {
    for (let i = 1; i <= 3; i++) names.add(`${type.replace(/([a-z])([A-Z])/g, '$1_$2')}_${i}`);
  }
  return [...names].sort().map((name, i) => ({
    name,
    modified: CHANGED.has(key(type, name)) ? ago(60 * 5 + i) : ago(60 * 24 * (6 + ((i * 7) % 40))),
    modifiedBy: PEOPLE[(i + type.length) % PEOPLE.length],
    namespace: null,
    managed: 'unmanaged',
  }));
}

const PROPERTY_CONTROLLER = `public with sharing class PropertyController {
    private static final Decimal DEFAULT_MAX_PRICE = 9999999;
    private static final Integer DEFAULT_PAGE_SIZE = 9;

    /**
     * Endpoint that retrieves a paged and filtered list of properties
     * @param searchKey String used for searching on property title, city and tags
     * @param maxPrice Maximum price
     * @param minBedrooms Minimum number of bedrooms
     * @param minBathrooms Minimum number of bathrooms
     * @param pageSize Number of properties per page
     * @param pageNumber Page number
     * @return PagedResult object holding the paged and filtered list of properties
     */
    @AuraEnabled(cacheable=true scope='global')
    public static PagedResult getPagedPropertyList(
        String searchKey,
        Decimal maxPrice,
        Integer minBedrooms,
        Integer minBathrooms,
        Integer pageSize,
        Integer pageNumber
    ) {
        // Normalize inputs
        Decimal safeMaxPrice = maxPrice ?? DEFAULT_MAX_PRICE;
        Integer safeMinBedrooms = minBedrooms ?? 0;
        Integer safeMinBathrooms = minBathrooms ?? 0;
        Integer safePageSize = pageSize ?? DEFAULT_PAGE_SIZE;
        Integer safePageNumber = pageNumber ?? 1;

        String searchPattern = '%' + searchKey + '%';
        Integer offset = (safePageNumber - 1) * safePageSize;

        PagedResult result = new PagedResult();
        result.pageSize = safePageSize;
        result.pageNumber = safePageNumber;
        result.totalItemCount = [
            SELECT COUNT()
            FROM Property__c
            WHERE
                (Name LIKE :searchPattern
                OR City__c LIKE :searchPattern
                OR Tags__c LIKE :searchPattern)
                AND Price__c <= :safeMaxPrice
                AND Beds__c >= :safeMinBedrooms
                AND Baths__c >= :safeMinBathrooms
        ];
        result.records = [
            SELECT
                Id,
                Address__c,
                City__c,
                State__c,
                Description__c,
                Price__c,
                Baths__c,
                Beds__c,
                Thumbnail__c,
                Location__Latitude__s,
                Location__Longitude__s
            FROM Property__c
            WHERE
                (Name LIKE :searchPattern
                OR City__c LIKE :searchPattern
                OR Tags__c LIKE :searchPattern)
                AND Price__c <= :safeMaxPrice
                AND Beds__c >= :safeMinBedrooms
                AND Baths__c >= :safeMinBathrooms
            WITH USER_MODE
            ORDER BY Price__c
            LIMIT :safePageSize
            OFFSET :offset
        ];
        return result;
    }

    /**
     * Endpoint that retrieves pictures associated with a property
     * @param propertyId Property Id
     * @return List of ContentVersion holding the pictures
     */
    @AuraEnabled(cacheable=true scope='global')
    public static List<ContentVersion> getPictures(Id propertyId) {
        List<ContentDocumentLink> links = [
            SELECT Id, LinkedEntityId, ContentDocumentId
            FROM ContentDocumentLink
            WHERE
                LinkedEntityId = :propertyId
                AND ContentDocument.FileType IN ('PNG', 'JPG', 'GIF')
            WITH USER_MODE
        ];

        if (links.isEmpty()) {
            return null;
        }

        Set<Id> contentIds = new Set<Id>();
        for (ContentDocumentLink link : links) {
            contentIds.add(link.ContentDocumentId);
        }

        return [
            SELECT Id, Title
            FROM ContentVersion
            WHERE ContentDocumentId IN :contentIds AND IsLatest = TRUE
            WITH USER_MODE
            ORDER BY CreatedDate
        ];
    }
}
`;

const PROPERTY_CONTROLLER_ORG = PROPERTY_CONTROLLER.replace('DEFAULT_PAGE_SIZE = 9;', 'DEFAULT_PAGE_SIZE = 12;')
  .replace('            WITH USER_MODE\n            ORDER BY Price__c', '            WITH SECURITY_ENFORCED\n            ORDER BY Date_Listed__c DESC, Price__c')
  .replace("                AND ContentDocument.FileType IN ('PNG', 'JPG', 'GIF')\n", "                AND ContentDocument.FileType IN ('PNG', 'JPG')\n");

const PROPERTY_FILTER = `import { LightningElement, wire } from 'lwc';
import { publish, MessageContext } from 'lightning/messageService';
import FILTERSCHANGEMC from '@salesforce/messageChannel/FiltersChange__c';

const DELAY = 350;
const MAX_PRICE = 1200000;

export default class PropertyFilter extends LightningElement {
    searchKey = '';
    maxPrice = MAX_PRICE;
    minBedrooms = 0;
    minBathrooms = 0;

    @wire(MessageContext)
    messageContext;

    handleSearchKeyChange(event) {
        this.searchKey = event.detail.value;
        this.fireChangeEvent();
    }

    handleMaxPriceChange(event) {
        this.maxPrice = event.detail.value;
        this.fireChangeEvent();
    }

    handleMinBedroomsChange(event) {
        this.minBedrooms = event.detail.value;
        this.fireChangeEvent();
    }

    handleMinBathroomsChange(event) {
        this.minBathrooms = event.detail.value;
        this.fireChangeEvent();
    }

    handleReset() {
        this.searchKey = '';
        this.maxPrice = MAX_PRICE;
        this.minBedrooms = 0;
        this.minBathrooms = 0;
        this.fireChangeEvent();
    }

    fireChangeEvent() {
        // Debouncing this method: Do not actually fire the event as long as this function is
        // being called within a delay of DELAY. This is to avoid a very large number of Apex
        // method calls in components listening to this event.
        window.clearTimeout(this.delayTimeout);
        // eslint-disable-next-line @lwc/lwc/no-async-operation
        this.delayTimeout = setTimeout(() => {
            const filters = {
                searchKey: this.searchKey,
                maxPrice: this.maxPrice,
                minBedrooms: this.minBedrooms,
                minBathrooms: this.minBathrooms
            };
            publish(this.messageContext, FILTERSCHANGEMC, filters);
        }, DELAY);
    }
}
`;

const PROPERTY_FILTER_ORG = PROPERTY_FILTER.replace('const DELAY = 350;', 'const DELAY = 300;').replace('const MAX_PRICE = 1200000;', 'const MAX_PRICE = 1000000;').replace(
  `    handleReset() {
        this.searchKey = '';
        this.maxPrice = MAX_PRICE;
        this.minBedrooms = 0;
        this.minBathrooms = 0;
        this.fireChangeEvent();
    }

`,
  '',
);

const fieldXml = (name: string, label: string, body: string) => `<?xml version="1.0" encoding="UTF-8"?>
<CustomField xmlns="http://soap.sforce.com/2006/04/metadata">
    <fullName>${name}</fullName>
    <externalId>false</externalId>
    <label>${label}</label>
${body}    <required>false</required>
    <trackHistory>false</trackHistory>
    <trackTrending>false</trackTrending>
</CustomField>
`;

const PRICE = fieldXml('Price__c', 'Price', '    <precision>18</precision>\n    <scale>2</scale>\n    <type>Currency</type>\n');
const PRICE_ORG = fieldXml('Price__c', 'Asking Price', '    <precision>16</precision>\n    <scale>0</scale>\n    <type>Currency</type>\n    <inlineHelpText>The price the seller is asking for.</inlineHelpText>\n');

const permissionSet = (extra: string) => `<?xml version="1.0" encoding="UTF-8"?>
<PermissionSet xmlns="http://soap.sforce.com/2006/04/metadata">
    <applicationVisibilities>
        <application>Dreamhouse</application>
        <visible>true</visible>
    </applicationVisibilities>
    <classAccesses>
        <apexClass>PropertyController</apexClass>
        <enabled>true</enabled>
    </classAccesses>
    <classAccesses>
        <apexClass>SampleDataController</apexClass>
        <enabled>true</enabled>
    </classAccesses>
    <fieldPermissions>
        <editable>true</editable>
        <field>Property__c.Price__c</field>
        <readable>true</readable>
    </fieldPermissions>
${extra}    <hasActivationRequired>false</hasActivationRequired>
    <label>dreamhouse</label>
    <objectPermissions>
        <allowCreate>true</allowCreate>
        <allowDelete>true</allowDelete>
        <allowEdit>true</allowEdit>
        <allowRead>true</allowRead>
        <modifyAllRecords>false</modifyAllRecords>
        <object>Property__c</object>
        <viewAllRecords>false</viewAllRecords>
    </objectPermissions>
</PermissionSet>
`;
const PERMSET = permissionSet(`    <fieldPermissions>
        <editable>false</editable>
        <field>Property__c.Days_On_Market__c</field>
        <readable>true</readable>
    </fieldPermissions>
`);
const PERMSET_ORG = permissionSet(`    <fieldPermissions>
        <editable>true</editable>
        <field>Property__c.Legacy_Id__c</field>
        <readable>true</readable>
    </fieldPermissions>
`);

const apexMeta = `<?xml version="1.0" encoding="UTF-8"?>
<ApexClass xmlns="http://soap.sforce.com/2006/04/metadata">
    <apiVersion>62.0</apiVersion>
    <status>Active</status>
</ApexClass>
`;

const apexBody = (name: string) =>
  name.endsWith('Test')
    ? `@isTest\nprivate class ${name} {\n    @isTest\n    static void works() {\n        Test.startTest();\n        // Arrange, act and assert for ${name.replace(/Test$/, '')}.\n        Test.stopTest();\n        Assert.isTrue(true);\n    }\n}\n`
    : `public with sharing class ${name} {\n    public ${name}() {\n    }\n}\n`;

interface MockFile {
  path: string;
  type: string;
  name: string;
  project: string | null;
  org: string | null;
}

const BASE = 'force-app/main/default';
const dirOf = (type: string, name: string) => (type === 'ApexClass' && name.startsWith('FileUtilities') ? 'utils/main/default' : BASE);

/** The files of one component, with each side's text: null where that side doesn't have it. */
function componentFiles(org: string, type: string, name: string): MockFile[] {
  const here = inProject(type, name);
  const there = inOrg(org, type, name);
  const changed = differs(org, type, name);
  const dir = dirOf(type, name);
  const both = (path: string, text: string, orgText = text): MockFile => ({ path, type, name, project: here ? text : null, org: there ? (changed ? orgText : text) : null });
  const xml = (root: string, body = '') => `<?xml version="1.0" encoding="UTF-8"?>\n<${root} xmlns="http://soap.sforce.com/2006/04/metadata">\n${body}</${root}>\n`;
  switch (type) {
    case 'ApexClass': {
      const body = name === 'PropertyController' ? PROPERTY_CONTROLLER : apexBody(name);
      return [both(`${dir}/classes/${name}.cls`, body, PROPERTY_CONTROLLER_ORG), both(`${dir}/classes/${name}.cls-meta.xml`, apexMeta)];
    }
    case 'ApexTrigger':
      return [both(`${dir}/triggers/${name}.trigger`, `trigger ${name} on Property__c (before insert, before update) {\n    PropertyTriggerHandler.run(Trigger.new, Trigger.oldMap);\n}\n`), both(`${dir}/triggers/${name}.trigger-meta.xml`, xml('ApexTrigger', '    <apiVersion>62.0</apiVersion>\n    <status>Active</status>\n'))];
    case 'LightningComponentBundle': {
      const js = name === 'propertyFilter' ? PROPERTY_FILTER : `import { LightningElement, api } from 'lwc';\n\nexport default class ${name[0].toUpperCase()}${name.slice(1)} extends LightningElement {\n    @api recordId;\n}\n`;
      return [
        both(`${dir}/lwc/${name}/${name}.html`, `<template>\n    <lightning-card title="${name}">\n        <div class="slds-var-p-around_small"></div>\n    </lightning-card>\n</template>\n`),
        both(`${dir}/lwc/${name}/${name}.js`, js, PROPERTY_FILTER_ORG),
        both(`${dir}/lwc/${name}/${name}.js-meta.xml`, xml('LightningComponentBundle', '    <apiVersion>62.0</apiVersion>\n    <isExposed>true</isExposed>\n')),
      ];
    }
    case 'CustomObject':
      return [both(`${dir}/objects/${name}/${name}.object-meta.xml`, xml('CustomObject', `    <label>${name.replace(/__c$/, '')}</label>\n    <sharingModel>ReadWrite</sharingModel>\n`))];
    case 'CustomField': {
      const [obj, field] = name.split('.');
      const text = field === 'Price__c' ? PRICE : fieldXml(field, field.replace(/__c$/, '').replace(/_/g, ' '), '    <type>Text</type>\n    <length>80</length>\n');
      return [both(`${dir}/objects/${obj}/fields/${field}.field-meta.xml`, text, PRICE_ORG)];
    }
    case 'PermissionSet':
      return [both(`${dir}/permissionsets/${name}.permissionset-meta.xml`, PERMSET, PERMSET_ORG)];
    case 'StaticResource':
      return [both(`${dir}/staticresources/${name}.json`, `[\n    { "name": "${name}", "count": 12 }\n]\n`), both(`${dir}/staticresources/${name}.resource-meta.xml`, xml('StaticResource', '    <cacheControl>Public</cacheControl>\n    <contentType>application/json</contentType>\n'))];
    default: {
      const [folder, suffix] = FOLDERS[type] ?? [type.charAt(0).toLowerCase() + type.slice(1) + 's', type.charAt(0).toLowerCase() + type.slice(1)];
      const file = name.replace(/\$/g, '');
      return [both(`${dir}/${folder}/${file}.${suffix}-meta.xml`, xml(type, `    <fullName>${name}</fullName>\n`))];
    }
  }
}

/** Every member a picked item stands for: `*` is the members on the side the files come from. */
function expand(org: string, items: Item[], side: 'both' | 'org'): { type: string; name: string }[] {
  const out: { type: string; name: string }[] = [];
  for (const it of items) {
    const names = new Set<string>();
    for (const m of it.members) {
      if (m !== '*') names.add(m);
      else {
        for (const n of mockMembers(org, it.type).map((x) => x.name)) names.add(n);
        if (side === 'both') for (const n of PROJECT[it.type] ?? []) names.add(n);
      }
    }
    for (const name of names) out.push({ type: it.type, name });
  }
  return out;
}

interface Compared {
  id: number;
  files: MockFile[];
}
let compared: Compared | null = null;
let nextCompare = 0;

export function mockCompare(org: string, items: Item[], direction: 'deploy' | 'retrieve') {
  const files: (MockFile & { state: string })[] = [];
  const missing: { type: string; name: string }[] = [];
  for (const { type, name } of expand(org, items, direction === 'deploy' ? 'both' : 'org')) {
    if (!inOrg(org, type, name)) missing.push({ type, name });
    if (direction === 'retrieve' && !inOrg(org, type, name)) continue;
    if (direction === 'deploy' && !inProject(type, name) && !inOrg(org, type, name)) continue;
    for (const f of componentFiles(org, type, name)) {
      const state = f.project === null ? 'orgOnly' : f.org === null ? 'projectOnly' : f.project === f.org ? 'same' : 'changed';
      files.push({ ...f, state });
    }
  }
  const rank: Record<string, number> = { changed: 0, projectOnly: 1, orgOnly: 2, same: 3 };
  files.sort((a, b) => rank[a.state] - rank[b.state] || (a.path < b.path ? -1 : 1));
  nextCompare++;
  compared = { id: nextCompare, files };
  return {
    id: nextCompare,
    files: files.map((f) => ({ path: f.path, state: f.state, type: f.type, name: f.name, binary: false })),
    missing,
    conflicts: [],
    notes: [],
  };
}

export function mockCompareFile(id: number, index: number) {
  if (!compared || compared.id !== id) throw { kind: 'invalid', message: 'Compare again: this comparison is gone.', name: null };
  const f = compared.files[index];
  if (!f) throw { kind: 'invalid', message: 'That file isn’t in the comparison.', name: null };
  return { binary: false, tooLarge: false, project: f.project, org: f.org };
}

export function mockCompareClose() {
  compared = null;
}

export function mockManifestList() {
  return ['manifest/package.xml', 'manifest/release-2.4.xml'];
}

export function mockManifestRead(file: string) {
  if (file === 'manifest/release-2.4.xml') {
    return {
      items: [
        { type: 'ApexClass', members: ['GeocodingService', 'GeocodingServiceTest', 'PropertyController'] },
        { type: 'CustomField', members: ['Property__c.Days_On_Market__c'] },
        { type: 'LightningComponentBundle', members: ['daysOnMarket', 'propertyFilter'] },
        { type: 'PermissionSet', members: ['dreamhouse'] },
      ],
      version: '62.0',
    };
  }
  return { items: Object.entries(PROJECT).map(([type]) => ({ type, members: ['*'] })).sort((a, b) => (a.type < b.type ? -1 : 1)), version: '62.0' };
}

// ---------------------------------------------------------------------------
// Deploys
// ---------------------------------------------------------------------------

interface MockDeploy {
  id: string;
  org: string;
  /** When it was created, in ms. */
  at: number;
  checkOnly: boolean;
  testLevel: string | null;
  kind: string;
  changeSet: string | null;
  createdBy: string;
  components: { type: string; name: string }[];
  tests: number;
  /** A component that doesn't compile, or a test that fails. */
  fail: { type: string; name: string; problem: string; line: number } | null;
  testFail: { name: string; method: string; message: string } | null;
  canceled: number | null;
  /** Makes a pretend deploy take this many times longer. */
  slow?: number;
  /** The deploy it waits for: Salesforce runs one at a time in an org. */
  behind?: MockDeploy;
  /** Seeded rows are fixed in time. */
  fixed?: { status: string; started: number; completed: number | null; deployed: number; errors: number; testsDone: number; testErrors: number; error?: string };
}

const deploys: MockDeploy[] = [];
let deployCount = 0;
const newId = () => `0Af5j00000Dp${String(++deployCount).padStart(3, '0')}CAA`;

const testCount = (level: string | null, tests: string[]) => (level === 'RunLocalTests' ? 46 : level === 'RunRelevantTests' ? 9 : level === 'RunAllTestsInOrg' ? 212 : level === 'RunSpecifiedTests' ? tests.length * 4 : 0);

export function mockStartDeploy(org: string, user: string, items: Item[], checkOnly: boolean, testLevel: string | null, tests: string[]): { id: string; status: string } {
  const components = expand(org, items, 'both').filter((c) => inProject(c.type, c.name));
  if (!components.length) return { id: '', status: 'Nothing to deploy' };
  const broken = components.find((c) => c.type === 'ApexClass' && c.name === 'SampleDataController');
  const geo = components.some((c) => c.name === 'GeocodingService');
  const runs = testCount(testLevel, tests);
  const d: MockDeploy = {
    id: newId(),
    org,
    at: Date.now(),
    checkOnly,
    testLevel,
    kind: 'Api',
    changeSet: null,
    createdBy: user,
    components,
    tests: runs,
    fail: broken ? { type: 'ApexClass', name: 'SampleDataController', problem: 'Variable does not exist: brokerList', line: 23 } : null,
    testFail: !broken && geo && runs ? { name: 'GeocodingServiceTest', method: 'returnsErrorOnBadAddress', message: 'System.AssertException: Assertion Failed: Expected: 0, Actual: 1' } : null,
    canceled: null,
  };
  deploys.unshift(d);
  return { id: d.id, status: 'Queued' };
}

export function mockQuickDeploy(org: string, user: string, id: string): { id: string; status: string } {
  const v = deploys.find((d) => d.id === id) ?? seeded(org).find((d) => d.id === id);
  if (!v || !v.checkOnly) throw { kind: 'command', message: 'The validation can’t be found or isn’t eligible for quick deploy.', name: 'INVALID_ID_FIELD' };
  const d: MockDeploy = { ...v, id: newId(), at: Date.now(), checkOnly: false, tests: 0, testLevel: v.testLevel, fail: null, testFail: null, canceled: null, createdBy: user, fixed: undefined };
  deploys.unshift(d);
  return { id: d.id, status: 'Queued' };
}

export function mockCancelDeploy(id: string) {
  const d = deploys.find((x) => x.id === id);
  if (d && !d.canceled) d.canceled = Date.now();
}

/** How long a pretend deploy's components and tests take. */
function timing(d: MockDeploy) {
  const compMs = Math.min(8000, Math.max(2500, d.components.length * 150)) * (d.slow ?? 1);
  const testMs = d.tests ? Math.min(9000, Math.max(3000, d.tests * 60)) * (d.slow ?? 1) : 0;
  return { compMs, testMs };
}

/** When a pretend deploy starts: a moment after it's sent, or when the one it waits for ends. */
function startOf(d: MockDeploy): number {
  const own = d.at + 1200;
  return d.behind ? Math.max(own, endOf(d.behind)) : own;
}

function endOf(d: MockDeploy): number {
  const start = startOf(d);
  if (d.canceled !== null && d.canceled < start) return d.canceled;
  const { compMs, testMs } = timing(d);
  const full = start + compMs + (d.fail ? 0 : testMs);
  return d.canceled !== null ? Math.min(full, d.canceled + 1500) : full;
}

/** Where a pretend deploy is now: queued, then components, then tests. */
function stateOf(d: MockDeploy, now = Date.now()) {
  if (d.fixed) {
    const f = d.fixed;
    return { status: f.status, started: f.started, completed: f.completed, deployed: f.deployed, errors: f.errors, testsDone: f.testsDone, testErrors: f.testErrors, detail: null as string | null, error: f.error ?? null };
  }
  const total = d.components.length;
  const { compMs, testMs } = timing(d);
  const end = d.canceled ?? now;
  const started = startOf(d);
  const t = end - started;
  if (t < 0) return { status: d.canceled ? 'Canceled' : 'Pending', started: null as number | null, completed: d.canceled, deployed: 0, errors: 0, testsDone: 0, testErrors: 0, detail: null, error: null };
  const compShare = Math.min(1, t / compMs);
  const failNow = d.fail && compShare >= 1;
  const deployed = Math.floor(compShare * total) - (failNow ? 1 : 0);
  const testShare = failNow || !d.tests ? 0 : Math.min(1, Math.max(0, (t - compMs) / testMs));
  const testsDone = Math.floor(testShare * d.tests);
  const testErrors = d.testFail && testShare >= 0.3 ? 1 : 0;
  const finished = failNow || (compShare >= 1 && (!d.tests || testShare >= 1));
  if (d.canceled) {
    const settled = now - d.canceled > 1500;
    return { status: finished ? statusDone(d) : settled ? 'Canceled' : 'Canceling', started, completed: settled || finished ? d.canceled : null, deployed: Math.max(0, deployed), errors: 0, testsDone, testErrors: 0, detail: null, error: null };
  }
  if (finished) return { status: statusDone(d), started, completed: started + compMs + (failNow ? 0 : testMs), deployed: Math.max(0, deployed), errors: failNow ? 1 : 0, testsDone, testErrors, detail: null, error: null };
  const doing = compShare < 1 ? d.components[Math.min(total - 1, Math.floor(compShare * total))] : null;
  return { status: 'InProgress', started, completed: null, deployed: Math.max(0, deployed), errors: 0, testsDone, testErrors, detail: doing ? `Processing Type: ${doing.type}` : `Running Test: ${testsDone < d.tests ? ['PropertyControllerTest', 'SampleDataControllerTest', 'FileUtilitiesTest', 'GeocodingServiceTest'][testsDone % 4] : ''}`, error: null };
}

const statusDone = (d: MockDeploy) => (d.fail || d.testFail ? 'Failed' : 'Succeeded');

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

function info(d: MockDeploy, details: boolean) {
  const s = stateOf(d);
  const done = ['Succeeded', 'Failed', 'Canceled', 'SucceededPartial'].includes(s.status);
  const runTests = !!d.tests || (d.testLevel !== null && d.testLevel !== 'NoTestRun');
  return {
    id: d.id,
    status: s.status,
    done,
    success: s.status === 'Succeeded',
    checkOnly: d.checkOnly,
    stateDetail: s.detail,
    errorMessage: s.error,
    created: iso(d.at),
    started: iso(s.started),
    completed: iso(s.completed),
    createdBy: d.createdBy,
    runTests,
    components: { total: d.components.length, deployed: s.deployed, errors: s.errors },
    // Salesforce counts passed tests apart from failed ones.
    tests: { total: d.tests, completed: Math.max(0, s.testsDone - s.testErrors), errors: s.testErrors },
    failures:
      details && d.fail && s.errors
        ? [{ type: d.fail.type, name: d.fail.name, file: `classes/${d.fail.name}.cls`, problem: d.fail.problem, problemType: 'Error', line: d.fail.line, column: 17 }]
        : [],
    successes: details && done ? d.components.filter((c) => !(d.fail && c.name === d.fail.name)).slice(0, s.deployed).map((c) => ({ type: c.type, name: c.name, file: componentFiles(d.org, c.type, c.name)[0]?.path.replace(/^.*?main\/default\//, '') ?? '', created: NEW.has(key(c.type, c.name)), changed: !NEW.has(key(c.type, c.name)), deleted: false })) : [],
    // Salesforce lists failed tests only once the deploy is over, even with details.
    testFailures: details && done && d.testFail && s.testErrors ? [{ name: d.testFail.name, method: d.testFail.method, message: d.testFail.message, stack: `Class.${d.testFail.name}.${d.testFail.method}: line 31, column 1`, ms: 412 }] : [],
    coverageWarnings: details && d.testFail && s.testErrors ? [{ name: 'GeocodingService', message: 'Test coverage of selected Apex Class is 61%, at least 75% test coverage is required' }] : [],
    validatedId: null,
  };
}

/** Deploys a real org would show from the last few weeks, from people and tools. */
const seededCache = new Map<string, MockDeploy[]>();
function seeded(org: string): MockDeploy[] {
  const hit = seededCache.get(org);
  if (hit) return hit;
  const now = Date.now();
  const min = 60_000;
  const c = (names: string[], type = 'ApexClass') => names.map((name) => ({ type, name }));
  const row = (id: string, minutesAgo: number, durMin: number, o: Partial<MockDeploy> & { status: string; errors?: number; testErrors?: number; error?: string }): MockDeploy => {
    const at = now - minutesAgo * min;
    const components = o.components ?? c(['PropertyController']);
    const tests = o.tests ?? 0;
    const done = o.status !== 'InProgress';
    return {
      id,
      org,
      at,
      checkOnly: o.checkOnly ?? false,
      testLevel: o.testLevel ?? null,
      kind: o.kind ?? 'Api',
      changeSet: o.changeSet ?? null,
      createdBy: o.createdBy ?? 'Alex Morgan',
      components,
      tests,
      fail: o.fail ?? null,
      testFail: o.testFail ?? null,
      canceled: null,
      fixed: {
        status: o.status,
        started: at + 20_000,
        completed: done ? at + durMin * min : null,
        deployed: o.status === 'Canceled' ? Math.floor(components.length / 2) : components.length - (o.errors ?? 0),
        errors: o.errors ?? 0,
        testsDone: o.status === 'Canceled' ? 0 : tests,
        testErrors: o.testErrors ?? 0,
        error: o.error,
      },
    };
  };
  const app = [...c(['PropertyController', 'PropertyControllerTest', 'PagedResult']), ...c(['propertyFilter', 'propertyTileList', 'paginator'], 'LightningComponentBundle'), ...c(['dreamhouse'], 'PermissionSet')];
  const list = [
    row('0Af5j00000Hst01CAA', 26 * 60, 7, { status: 'Succeeded', checkOnly: true, testLevel: 'RunLocalTests', tests: 46, components: app, createdBy: 'Dana Whitfield' }),
    row('0Af5j00000Hst02CAA', 2 * 24 * 60, 4, { status: 'Failed', components: [...app, ...c(['SampleDataController'])], errors: 1, fail: { type: 'ApexClass', name: 'SampleDataController', problem: 'Variable does not exist: brokerList', line: 23 } }),
    row('0Af5j00000Hst03CAA', 2 * 24 * 60 + 40, 3, { status: 'Succeeded', components: c(['Property__c.Status__c', 'Property__c.Date_Listed__c'], 'CustomField') }),
    row('0Af5j00000Hst04CAA', 4 * 24 * 60, 12, { status: 'SucceededPartial', kind: 'Changeset', changeSet: 'Brokers page', createdBy: 'Sam Okafor', components: [...c(['Broker_Record_Page'], 'FlexiPage'), ...c(['Broker__c-Broker Layout'], 'Layout'), ...c(['brokerCard'], 'LightningComponentBundle')], errors: 1 }),
    row('0Af5j00000Hst05CAA', 5 * 24 * 60, 9, { status: 'Failed', checkOnly: true, testLevel: 'RunLocalTests', tests: 44, components: app, testErrors: 2, testFail: { name: 'PropertyControllerTest', method: 'getPagedPropertyList', message: 'System.QueryException: List has no rows for assignment to SObject' } }),
    row('0Af5j00000Hst06CAA', 8 * 24 * 60, 1, { status: 'Canceled', components: app, createdBy: 'Priya Raman' }),
    row('0Af5j00000Hst07CAA', 11 * 24 * 60, 6, { status: 'Succeeded', testLevel: 'RunSpecifiedTests', tests: 8, components: c(['FileUtilities', 'FileUtilitiesTest']) }),
    row('0Af5j00000Hst08CAA', 15 * 24 * 60, 2, { status: 'Succeeded', kind: 'Changeset', changeSet: 'Sample data importer', createdBy: 'Sam Okafor', components: c(['sampleDataImporter'], 'LightningComponentBundle') }),
    row('0Af5j00000Hst09CAA', 21 * 24 * 60, 18, { status: 'Succeeded', testLevel: 'RunLocalTests', tests: 41, components: [...app, ...c(['Property__c', 'Broker__c'], 'CustomObject')], createdBy: 'Dana Whitfield' }),
  ];
  // Someone else's change set, running its tests when the page opens (one of
  // them fails), and two more deployments waiting their turn behind it.
  const running: MockDeploy = {
    id: '0Af5j00000Hst00CAA',
    org,
    at: now - 210_000,
    checkOnly: false,
    testLevel: 'RunLocalTests',
    kind: 'Changeset',
    changeSet: 'Q4 release',
    createdBy: 'Dana Whitfield',
    components: [...app, ...c(['Property_Explorer', 'Property_Record_Page'], 'FlexiPage'), ...c(['Property__c-Property Layout'], 'Layout')],
    tests: 46,
    fail: null,
    testFail: { name: 'PropertyControllerTest', method: 'getPagedPropertyList', message: 'System.QueryException: List has no rows for assignment to SObject' },
    canceled: null,
    slow: 60,
  };
  const queued = (id: string, secondsAgo: number, behind: MockDeploy, o: Pick<MockDeploy, 'checkOnly' | 'testLevel' | 'createdBy' | 'components' | 'tests'>): MockDeploy => ({ id, org, at: now - secondsAgo * 1000, kind: 'Api', changeSet: null, fail: null, testFail: null, canceled: null, behind, ...o });
  const next = queued('0Af5j00000Hst10CAA', 95, running, { checkOnly: true, testLevel: 'RunLocalTests', createdBy: 'Priya Raman', components: app, tests: 46 });
  const last = queued('0Af5j00000Hst11CAA', 25, next, { checkOnly: false, testLevel: null, createdBy: 'Sam Okafor', components: c(['Property__c.Days_On_Market__c'], 'CustomField'), tests: 0 });
  const all = [last, next, running, ...list];
  seededCache.set(org, all);
  return all;
}

export function mockDeployStatus(org: string, id: string, details: boolean) {
  const d = deploys.find((x) => x.id === id) ?? seeded(org).find((x) => x.id === id);
  if (!d) throw { kind: 'command', message: `No deploy with the ID ${id} in this org.`, name: 'NOT_FOUND' };
  const r = info(d, details);
  // A finished deploy changes the org: later comparisons show it.
  if (r.status === 'Succeeded' && !d.checkOnly && !d.fixed) for (const c of d.components) syncedOf(org).add(key(c.type, c.name));
  return r;
}

/** Failed tests written to ApexTestResult by deploys that started at `since` or later. */
export function mockTestFailuresSince(org: string, since: string) {
  const from = Date.parse(since);
  const out: { name: string; method: string; message: string; stack: string; ms: number }[] = [];
  for (const d of [...deploys.filter((x) => x.org === org), ...seeded(org)]) {
    const s = stateOf(d);
    if (!d.testFail || !s.testErrors || s.started === null || !(s.started >= from - 1000)) continue;
    out.push({ name: d.testFail.name, method: d.testFail.method, message: d.testFail.message, stack: `Class.${d.testFail.name}.${d.testFail.method}: line 31, column 1`, ms: 412 });
  }
  return out;
}

export function mockCancelSeeded(org: string, id: string) {
  const d = seeded(org).find((x) => x.id === id);
  if (d && !d.fixed && !d.canceled) d.canceled = Date.now();
}

export function mockHistory(org: string) {
  const mine = deploys.filter((d) => d.org === org);
  return [...mine, ...seeded(org)].map((d) => {
    const s = info(d, false);
    return {
      id: d.id,
      status: s.status,
      kind: d.kind,
      changeSet: d.changeSet,
      checkOnly: d.checkOnly,
      testLevel: d.testLevel,
      runTests: s.runTests,
      created: s.created,
      started: s.started,
      completed: s.completed,
      createdBy: d.createdBy,
      canceledBy: s.status === 'Canceled' ? d.createdBy : null,
      components: s.components,
      tests: s.tests,
      errorMessage: s.status === 'Failed' && d.fixed?.error ? d.fixed.error : null,
      stateDetail: s.stateDetail,
    };
  });
}

// ---------------------------------------------------------------------------
// Retrieves
// ---------------------------------------------------------------------------

export function mockRetrieve(org: string, items: Item[]) {
  const files: { type: string; name: string; state: string; path: string; problem: string | null }[] = [];
  const missing: { type: string; name: string }[] = [];
  for (const { type, name } of expand(org, items, 'org')) {
    if (!inOrg(org, type, name)) {
      missing.push({ type, name });
      continue;
    }
    for (const f of componentFiles(org, type, name)) {
      const state = f.project === null ? 'Created' : f.project === f.org ? 'Unchanged' : 'Changed';
      files.push({ type, name, state, path: f.path, problem: null });
    }
    retrieved.add(key(type, name));
  }
  return { status: 'Succeeded', success: true, files, missing, notes: [] };
}

// ---------------------------------------------------------------------------
// Editing Apex in the project
// ---------------------------------------------------------------------------

/** Project files as last saved here, by path, and as they were before. */
const saved = new Map<string, string>();
const original = new Map<string, string>();

/** An Apex class or trigger's file in the project, or null when the project has none. */
export function mockSourceRead(type: string, name: string): { path: string; text: string } | null {
  if (type !== 'ApexClass' && type !== 'ApexTrigger') return null;
  const actual = (PROJECT[type] ?? []).find((n) => n.toLowerCase() === name.toLowerCase());
  if (!actual) return null;
  const f = componentFiles('', type, actual)[0];
  if (f.project === null) return null;
  if (!original.has(f.path)) original.set(f.path, f.project);
  return { path: f.path, text: saved.get(f.path) ?? f.project };
}

export function mockSourceSave(path: string, text: string, base: string): { saved: boolean; changed: boolean; text: string } | null {
  const before = original.get(path);
  if (before === undefined) return null;
  const now = saved.get(path) ?? before;
  if (now !== base) return { saved: false, changed: true, text: now };
  saved.set(path, text);
  return { saved: true, changed: false, text };
}
