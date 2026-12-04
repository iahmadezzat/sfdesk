// Made-up Code Analyzer output for the browser preview: a sample project, its
// rules and the results of a run, shaped like `sf code-analyzer` writes them.

import type { Project, Severity } from './analyzer';

export const MOCK_HOME = '/Users/alex';
export const MOCK_PROJECT = '/Users/alex/Projects/dreamhouse';

export function mockProject(path: string): Project {
  const name = path.split(/[\\/]/).filter(Boolean).pop() ?? path;
  const known = path === MOCK_PROJECT;
  return {
    path,
    name,
    sfdx: {
      namespace: '',
      sourceApiVersion: '62.0',
      packageDirectories: known
        ? [
            { path: 'force-app', package: 'DreamHouse', versionName: 'Spring', versionNumber: '2.4.0.NEXT', default: true, definitionFile: 'config/project-scratch-def.json' },
            { path: 'utils', package: 'DreamHouse Utils', versionNumber: '1.1.0.NEXT', default: false },
          ]
        : [{ path: 'force-app', default: true }],
      packageAliases: (known ? { DreamHouse: '0Ho5j000000CaRgCAK', 'DreamHouse@2.3.0-1': '04t5j000000N1kQAAS', 'DreamHouse Utils': '0Ho5j000000CaRlCAK' } : {}) as Record<string, string>,
    },
    configFile: null,
    eslintConfig: known ? 'eslint.config.js' : null,
    counts: known ? { apex: 64, triggers: 4, lwc: 23, aura: 2, visualforce: 3, flows: 9, javascript: 141, files: 1288 } : { apex: 12, triggers: 1, lwc: 4, aura: 0, visualforce: 0, flows: 2, javascript: 18, files: 210 },
    partial: false,
  };
}

type R = [name: string, engine: string, sev: Severity, tags: string[], description: string, url?: string];

const PMD = 'https://pmd.github.io/pmd/pmd_rules_apex_';
const RULES: R[] = [
  ['ApexCRUDViolation', 'pmd', 2, ['Recommended', 'Security', 'Apex'], 'Checks that SOQL and DML respect the user’s object and field permissions.', `${PMD}security.html#apexcrudviolation`],
  ['ApexSharingViolations', 'pmd', 2, ['Recommended', 'Security', 'Apex'], 'Detects classes that run DML or SOQL without declaring their sharing.', `${PMD}security.html#apexsharingviolations`],
  ['ApexSOQLInjection', 'pmd', 1, ['Recommended', 'Security', 'Apex'], 'Finds dynamic SOQL built from values that aren’t escaped.', `${PMD}security.html#apexsoqlinjection`],
  ['ApexOpenRedirect', 'pmd', 2, ['Recommended', 'Security', 'Apex'], 'Finds redirects to addresses taken from user input.', `${PMD}security.html#apexopenredirect`],
  ['ApexXSSFromURLParam', 'pmd', 2, ['Recommended', 'Security', 'Apex'], 'Finds URL parameters used without escaping.', `${PMD}security.html#apexxssfromurlparam`],
  ['OperationWithLimitsInLoop', 'pmd', 2, ['Recommended', 'Performance', 'Apex'], 'Finds SOQL, DML and other limited operations inside loops.', `${PMD}performance.html#operationwithlimitsinloop`],
  ['AvoidDebugStatements', 'pmd', 4, ['Recommended', 'Performance', 'Apex'], 'System.debug statements use CPU time even when no one reads the log.', `${PMD}performance.html#avoiddebugstatements`],
  ['ApexUnitTestClassShouldHaveAsserts', 'pmd', 3, ['Recommended', 'BestPractices', 'Apex'], 'Tests should check results with asserts.', `${PMD}bestpractices.html#apexunittestclassshouldhaveasserts`],
  ['ApexUnitTestShouldNotUseSeeAllDataTrue', 'pmd', 3, ['Recommended', 'BestPractices', 'Apex'], 'Tests shouldn’t depend on the org’s data.', `${PMD}bestpractices.html#apexunittestshouldnotuseseealldatatrue`],
  ['AvoidGlobalModifier', 'pmd', 4, ['Recommended', 'BestPractices', 'Apex'], 'Global classes can’t be changed once a managed package is released.', `${PMD}bestpractices.html#avoidglobalmodifier`],
  ['AvoidLogicInTrigger', 'pmd', 3, ['Recommended', 'BestPractices', 'Apex'], 'Keep logic in a handler class, not in the trigger.', `${PMD}bestpractices.html#avoidlogicintrigger`],
  ['EmptyCatchBlock', 'pmd', 3, ['Recommended', 'ErrorProne', 'Apex'], 'Empty catch blocks hide errors.', `${PMD}errorprone.html#emptycatchblock`],
  ['AvoidHardcodingId', 'pmd', 3, ['Recommended', 'ErrorProne', 'Apex'], 'Record ids differ between orgs.', `${PMD}errorprone.html#avoidhardcodingid`],
  ['CognitiveComplexity', 'pmd', 3, ['Recommended', 'Design', 'Apex'], 'Methods that are hard to follow.', `${PMD}design.html#cognitivecomplexity`],
  ['ExcessiveParameterList', 'pmd', 4, ['Recommended', 'Design', 'Apex'], 'Methods with too many parameters.', `${PMD}design.html#excessiveparameterlist`],
  ['ClassNamingConventions', 'pmd', 4, ['Recommended', 'CodeStyle', 'Apex'], 'Class names in PascalCase.', `${PMD}codestyle.html#classnamingconventions`],
  ['ApexDoc', 'pmd', 5, ['Documentation', 'Apex'], 'Public classes and methods should have ApexDoc comments.', `${PMD}documentation.html#apexdoc`],
  ['AvoidUnescapedHtmlInAura', 'pmd', 2, ['AppExchange', 'Security', 'HTML'], 'Aura markup that writes unescaped HTML.'],
  ['VfUnescapeEl', 'pmd', 2, ['Recommended', 'Security', 'Visualforce'], 'Visualforce expressions that aren’t escaped.'],
  ['DetectCopyPasteForApex', 'cpd', 4, ['Recommended', 'Design', 'Apex'], 'Repeated blocks of Apex.'],
  ['DetectCopyPasteForJavascript', 'cpd', 4, ['Recommended', 'Design', 'JavaScript'], 'Repeated blocks of JavaScript.'],
  ['no-eval', 'eslint', 2, ['Recommended', 'Security', 'JavaScript'], 'Disallow eval().', 'https://eslint.org/docs/latest/rules/no-eval'],
  ['no-unused-vars', 'eslint', 4, ['Recommended', 'BestPractices', 'JavaScript'], 'Disallow unused variables.', 'https://eslint.org/docs/latest/rules/no-unused-vars'],
  ['eqeqeq', 'eslint', 3, ['ErrorProne', 'JavaScript'], 'Require === and !==.', 'https://eslint.org/docs/latest/rules/eqeqeq'],
  ['@lwc/lwc/no-inner-html', 'eslint', 2, ['Recommended', 'Security', 'JavaScript'], 'Disallow innerHTML in Lightning web components.', 'https://github.com/salesforce/eslint-plugin-lwc'],
  ['@lwc/lwc/no-api-reassignments', 'eslint', 3, ['Recommended', 'ErrorProne', 'JavaScript'], 'Don’t reassign @api properties.', 'https://github.com/salesforce/eslint-plugin-lwc'],
  ['@lwc/lwc/no-async-operation', 'eslint', 3, ['Recommended', 'BestPractices', 'JavaScript'], 'Avoid setTimeout and similar.', 'https://github.com/salesforce/eslint-plugin-lwc'],
  ['@salesforce/lightning/valid-apex-method-invocation', 'eslint', 2, ['Recommended', 'ErrorProne', 'JavaScript'], 'Apex methods called from components must exist.'],
  ['LibraryWithKnownHighSeverityVulnerability', 'retire-js', 1, ['Recommended', 'Security', 'JavaScript'], 'A JavaScript library with a known high-severity vulnerability.', 'https://retirejs.github.io/retire.js/'],
  ['LibraryWithKnownMediumSeverityVulnerability', 'retire-js', 2, ['Recommended', 'Security', 'JavaScript'], 'A JavaScript library with a known medium-severity vulnerability.', 'https://retirejs.github.io/retire.js/'],
  ['NoTrailingWhitespace', 'regex', 5, ['Recommended', 'CodeStyle', 'Apex'], 'Lines that end in spaces.'],
  ['AvoidOldSalesforceApiVersions', 'regex', 3, ['Recommended', 'Security', 'XML'], 'Metadata on an API version three years old or more.'],
  ['AvoidTermsWithImplicitBias', 'regex', 5, ['Recommended', 'BestPractices'], 'Words like whitelist and master.'],
  ['DbInSystemModeTaintedFlow', 'flow', 1, ['Recommended', 'Security', 'XML'], 'User input reaches a database operation that runs in system mode.'],
  ['PreventPassingUserDataIntoElementWithoutSharing', 'flow', 2, ['Recommended', 'Security', 'XML'], 'User data reaches an element that runs without sharing.'],
  ['DmlStatementInLoop', 'flow', 2, ['Recommended', 'Performance', 'XML'], 'Create, update or delete elements inside a loop.'],
  ['MissingFaultPath', 'flow', 3, ['Recommended', 'BestPractices', 'XML'], 'Elements that can fail without a fault path.'],
  ['ApexFlsViolationRule', 'sfge', 2, ['Security', 'Apex'], 'Paths from entry points to DML or SOQL without field-level checks.'],
  ['ApexNullPointerExceptionRule', 'sfge', 3, ['ErrorProne', 'Apex'], 'Paths that use a value that may be null.'],
  ['UnusedMethodRule', 'sfge', 4, ['Performance', 'Apex'], 'Methods nothing calls.'],
  ['SoqlInALoop', 'apexguru', 2, ['ApexGuru', 'Performance', 'Apex'], 'SOQL that runs in a loop in your org’s real traffic.'],
  ['missing-sourcemap', 'uibundle', 2, ['UIBundle'], 'A bundle without its source map.'],
];

export function mockRules() {
  return { rules: RULES.map(([name, engine, severity, tags, description, url]) => ({ name, engine, severity, tags, description, resources: url ? [url] : [] })) };
}

type V = [rule: string, file: string, line: number, message: string, endLine?: number];

const C = 'force-app/main/default/classes/';
const L = 'force-app/main/default/lwc/';
const F = 'force-app/main/default/flows/';
const VIOLATIONS: V[] = [
  ['ApexSOQLInjection', `${C}PropertyController.cls`, 41, 'Dynamic SOQL built from searchKey isn’t escaped. Use a bind variable or String.escapeSingleQuotes().', 43],
  ['ApexCRUDViolation', `${C}PropertyController.cls`, 22, 'Validate CRUD permission before SOQL/DML operation or enforce user mode'],
  ['ApexCRUDViolation', `${C}PropertyController.cls`, 58, 'Validate CRUD permission before SOQL/DML operation or enforce user mode'],
  ['ApexSharingViolations', `${C}PropertyController.cls`, 1, 'Apex classes should declare a sharing model if DML or SOQL is used'],
  ['OperationWithLimitsInLoop', `${C}PropertyController.cls`, 77, 'Avoid operations in loops that may hit governor limits', 79],
  ['AvoidDebugStatements', `${C}PropertyController.cls`, 30, 'Avoid debug statements since they impact performance'],
  ['ApexCRUDViolation', `${C}BrokerController.cls`, 9, 'Validate CRUD permission before SOQL/DML operation or enforce user mode'],
  ['ApexSharingViolations', `${C}BrokerController.cls`, 1, 'Apex classes should declare a sharing model if DML or SOQL is used'],
  ['EmptyCatchBlock', `${C}BrokerController.cls`, 25, 'Avoid empty catch blocks', 26],
  ['AvoidHardcodingId', `${C}SampleDataController.cls`, 18, 'Hardcoding Ids is bound to break when changing environments.'],
  ['OperationWithLimitsInLoop', `${C}SampleDataController.cls`, 44, 'Avoid operations in loops that may hit governor limits'],
  ['CognitiveComplexity', `${C}SampleDataController.cls`, 33, "The method 'importSampleData()' has a cognitive complexity of 22, current threshold is 15"],
  ['ApexUnitTestClassShouldHaveAsserts', `${C}TestPropertyController.cls`, 12, "Apex unit test classes should have at least one System.assert() or assertEquals() or AssertNotEquals() call"],
  ['ApexUnitTestShouldNotUseSeeAllDataTrue', `${C}TestSampleDataController.cls`, 3, '@isTest(seeAllData=true) should not be used in Apex unit tests because it opens up the existing database data for unexpected modification by tests'],
  ['AvoidGlobalModifier', `${C}PagedResult.cls`, 1, "Avoid using global modifier"],
  ['ExcessiveParameterList', `${C}PropertyController.cls`, 15, 'Avoid long parameter lists.'],
  ['AvoidLogicInTrigger', 'force-app/main/default/triggers/PropertyTrigger.trigger', 2, 'Avoid logic in triggers', 14],
  ['ClassNamingConventions', `${C}geoUtils.cls`, 1, "The utility class name 'geoUtils' doesn't match '[A-Z][a-zA-Z0-9_]*'"],
  ['VfUnescapeEl', 'force-app/main/default/pages/PropertyPrint.page', 14, 'Avoid unescaped user controlled content in EL'],
  ['@lwc/lwc/no-inner-html', `${L}propertyMap/propertyMap.js`, 48, 'Using innerHTML/outputHTML/insertAdjacentHTML is not allowed.'],
  ['no-eval', `${L}propertyFilter/propertyFilter.js`, 61, 'eval can be harmful.'],
  ['@lwc/lwc/no-async-operation', `${L}propertyFilter/propertyFilter.js`, 72, 'Restricted async operation "setTimeout"'],
  ['@lwc/lwc/no-api-reassignments', `${L}propertyTile/propertyTile.js`, 19, "Invalid reassignment of public property 'property'"],
  ['no-unused-vars', `${L}propertyTile/propertyTile.js`, 4, "'NavigationMixin' is defined but never used."],
  ['no-unused-vars', `${L}brokerCard/brokerCard.js`, 7, "'error' is assigned a value but never used."],
  ['LibraryWithKnownHighSeverityVulnerability', 'force-app/main/default/staticresources/leaflet/leaflet-src.js', 1, "'leaflet' 1.3.1 has known vulnerabilities: severity: high; summary: XSS in bindPopup; CVE: CVE-2021-23383"],
  ['LibraryWithKnownMediumSeverityVulnerability', 'force-app/main/default/staticresources/jquery.zip', 1, "'jquery' 3.4.1 has known vulnerabilities: severity: medium; summary: passing HTML from untrusted sources to jQuery's DOM manipulation methods may execute untrusted code; CVE: CVE-2020-11022"],
  ['DbInSystemModeTaintedFlow', `${F}Create_Property.flow-meta.xml`, 120, 'User input from screen field "Price" reaches an update that runs in system mode.', 134],
  ['DmlStatementInLoop', `${F}Update_Broker_Properties.flow-meta.xml`, 88, 'The Update_Property element runs inside the Each_Property loop.'],
  ['MissingFaultPath', `${F}Update_Broker_Properties.flow-meta.xml`, 61, 'Get_Properties can fail and has no fault path.'],
  ['AvoidOldSalesforceApiVersions', `${C}PagedResult.cls-meta.xml`, 3, 'Found API version 45.0, which is more than 3 years old. Use a newer version.'],
  ['AvoidTermsWithImplicitBias', `${C}SampleDataController.cls`, 52, "Found term 'master' that may be offensive to some people. Use a different word."],
  ['NoTrailingWhitespace', `${C}BrokerController.cls`, 14, 'Line has trailing whitespace.'],
  ['NoTrailingWhitespace', `${C}PropertyController.cls`, 66, 'Line has trailing whitespace.'],
  ['DetectCopyPasteForApex', `${C}BrokerController.cls`, 31, 'Duplicate code detected for language "apex". Found 2 code locations containing the same block of code consisting of 112 tokens across 18 lines.', 48],
];

function ruleOf(name: string) {
  const r = RULES.find((x) => x[0] === name)!;
  return { engine: r[1], severity: r[2], tags: r[3], resources: r[5] ? [r[5]] : [] };
}

/** A run's results, for the engines and selectors asked for. */
export function mockRunResults(engines: Set<string>, includeFixes: boolean, includeSuggestions: boolean) {
  const violations = VIOLATIONS.filter(([rule]) => engines.has(ruleOf(rule).engine)).map(([rule, file, line, message, endLine]) => {
    const r = ruleOf(rule);
    const locations = [{ file: `/${file}`, startLine: line, startColumn: 5, endLine: endLine ?? line, endColumn: 40 }];
    if (rule === 'DetectCopyPasteForApex') locations.push({ file: `/${C}PropertyController.cls`, startLine: 84, startColumn: 5, endLine: 101, endColumn: 6 });
    return {
      rule,
      engine: r.engine,
      severity: r.severity,
      tags: r.tags,
      primaryLocationIndex: 0,
      locations,
      message,
      resources: r.resources,
      ...(includeFixes && rule === 'no-unused-vars' ? { fixes: [{ location: locations[0], fixedCode: '' }] } : {}),
      ...(includeSuggestions && rule === 'ApexCRUDViolation' ? { suggestions: [{ location: locations[0], message: 'Add WITH USER_MODE to the query.' }] } : {}),
    };
  });
  if (engines.has('sfge')) {
    violations.push({
      rule: 'UninstantiableEngineError',
      engine: 'sfge',
      severity: 1,
      tags: [],
      primaryLocationIndex: 0,
      locations: [{} as never],
      message: "The engine with name 'sfge' could not be instantiated. Error: Could not find Java version 11 or later. Install Java or set java_command in the sfge engine configuration.",
      resources: [],
    });
  }
  const count = (n: number) => violations.filter((v) => v.severity === n && !v.rule.endsWith('EngineError')).length;
  return {
    runDir: `${MOCK_PROJECT}/`,
    violationCounts: { total: violations.length, sev1: count(1), sev2: count(2), sev3: count(3), sev4: count(4), sev5: count(5) },
    versions: { 'code-analyzer': '0.53.0', pmd: '0.46.0', eslint: '0.47.0', 'retire-js': '0.39.0', regex: '0.40.0', flow: '0.41.0' },
    violations,
  };
}

/** A scan too big to list, as the core sends it: the 50,000 most severe
 * violations, with counts for all of them. */
export function mockManyResults(base: ReturnType<typeof mockRunResults>, total = 61_770, keep = 50_000) {
  const found = base.violations.filter((v) => !v.rule.endsWith('EngineError'));
  const all: typeof found = [];
  for (let i = 0; all.length < total && found.length; i++) {
    for (const v of found) {
      if (all.length >= total) break;
      // About 500 copies of each file, each with more violations further down.
      const n = i % 500;
      const shift = Math.floor(i / 500) * 9;
      const rename = (f: string) => (n ? f.replace(/(\/[^/]+?)(\.[^./]+(?:\.[^./]+)?)$/, `$1${n}$2`) : f);
      all.push({ ...v, locations: v.locations.map((l) => (l.file ? { ...l, file: rename(l.file), startLine: l.startLine + shift, endLine: l.endLine + shift } : l)) });
    }
  }
  const counts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } as Record<number, number>;
  for (const v of all) counts[v.severity]++;
  const files = new Set(all.map((v) => v.locations[0]?.file)).size;
  const listed = [...all].sort((a, b) => a.severity - b.severity).slice(0, keep);
  return { ...base, violations: [...base.violations.filter((v) => v.rule.endsWith('EngineError')), ...listed], total: all.length, counts, files, listed: listed.length };
}

/** Pretend source for a file, so the code view has something to show. */
export function mockSource(file: string, from: number, to: number) {
  const apex = /\.(cls|trigger)$/.test(file);
  const js = /\.js$/.test(file);
  const sample = apex
    ? [
        'public class PropertyController {',
        '    private static final Decimal DEFAULT_MAX_PRICE = 9999999;',
        '',
        '    @AuraEnabled(cacheable=true)',
        '    public static PagedResult getPagedPropertyList(String searchKey, Decimal maxPrice, Integer minBedrooms) {',
        "        String key = '%' + searchKey + '%';",
        "        String query = 'SELECT Id, Name, Price__c FROM Property__c WHERE Name LIKE \\'' + key + '\\'';",
        '        List<Property__c> records = Database.query(query);',
        '        for (Property__c p : records) {',
        '            update p;',
        '        }',
        '        System.debug(records.size());',
        '        return new PagedResult(records);',
        '    }',
      ]
    : js
      ? [
          "import { LightningElement, api, wire } from 'lwc';",
          "import getPagedPropertyList from '@salesforce/apex/PropertyController.getPagedPropertyList';",
          '',
          'export default class PropertyFilter extends LightningElement {',
          '    @api recordId;',
          '    searchKey = "";',
          '',
          '    handleSearchKeyChange(event) {',
          '        window.clearTimeout(this.delayTimeout);',
          '        const searchKey = event.target.value;',
          '        this.delayTimeout = setTimeout(() => {',
          '            this.searchKey = eval(searchKey);',
          '        }, 300);',
          '    }',
          '}',
        ]
      : ['<?xml version="1.0" encoding="UTF-8"?>', '<Flow xmlns="http://soap.sforce.com/2006/04/metadata">', '    <apiVersion>45.0</apiVersion>', '    <recordUpdates>', '        <name>Update_Property</name>', '        <inputReference>Property</inputReference>', '    </recordUpdates>', '</Flow>'];
  const total = Math.max(to + 30, 120);
  const first = Math.max(1, from - 4);
  const last = Math.min(total, to + 4);
  const lines: string[] = [];
  for (let n = first; n <= last; n++) lines.push(sample[(n - 1) % sample.length]);
  return { first, lines, total };
}
