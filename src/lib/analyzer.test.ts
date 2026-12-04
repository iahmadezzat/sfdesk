import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ENGINES,
  DEFAULT_OPTIONS,
  cleanFolder,
  configInput,
  countsText,
  enginesOn,
  extensionList,
  filterViolations,
  groupViolations,
  missingNeed,
  listsSome,
  normalizeResults,
  normalizeRules,
  problemSummary,
  rememberProject,
  selectedRules,
  selectors,
  targetProblem,
  validSelector,
  where,
  ENGINES,
  ENGINE_KEYS,
  NEW_REGEX_RULE,
  optionsProblem,
  runLine,
  loadAnalyzerPrefs,
  DEFAULT_IGNORES,
  type EngineOptions,
  type Selection,
} from './analyzer';

const base: Selection = { engines: { ...DEFAULT_ENGINES }, ruleSet: 'recommended', categories: [], severities: [], picked: [], custom: '' };

describe('rule selectors', () => {
  it('runs the recommended rules of each engine that is on', () => {
    expect(selectors(base)).toEqual(['pmd:Recommended', 'eslint:Recommended', 'retire-js:Recommended', 'regex:Recommended', 'flow:Recommended']);
  });

  it('runs every rule of engines without recommended rules', () => {
    const s = selectors({ ...base, engines: { ...base.engines, sfge: true, pmd: false, eslint: false, 'retire-js': false, regex: false, flow: false } });
    expect(s).toEqual(['sfge']);
  });

  it('adds categories and severities as filters', () => {
    const s = selectors({ ...base, engines: { ...base.engines, eslint: false, 'retire-js': false, regex: false, flow: false }, categories: ['Security', 'Performance'], severities: [2, 1] });
    expect(s).toEqual(['pmd:Recommended:(Security,Performance):(1,2)']);
    const all = selectors({ ...base, ruleSet: 'all', engines: { ...base.engines, eslint: false, 'retire-js': false, regex: false, flow: false }, categories: ['Security'], severities: [1, 2, 3, 4, 5] });
    expect(all).toEqual(['pmd:Security']);
  });

  it('keeps picked rules and typed selectors, once each', () => {
    const s = selectors({ ...base, engines: { ...base.engines, eslint: false, 'retire-js': false, regex: false, flow: false }, picked: ['eslint:no-eval', 'pmd:Recommended'], custom: ' pmd:ApexDoc  eslint:no-eval ' });
    expect(s).toEqual(['pmd:Recommended', 'eslint:no-eval', 'pmd:ApexDoc']);
    expect(enginesOn({ ...base, engines: { ...base.engines, eslint: false, 'retire-js': false, regex: false, flow: false }, picked: ['eslint:no-eval'] })).toEqual(['pmd', 'eslint']);
  });

  it('checks selectors and targets the way the core does', () => {
    expect(validSelector('@lwc/lwc/no-inner-html')).toBe(true);
    expect(validSelector('pmd:(1,2)')).toBe(true);
    expect(validSelector('--json')).toBe(false);
    expect(validSelector('a b')).toBe(false);
    expect(targetProblem('force-app/main')).toBeNull();
    expect(targetProblem('../x')).not.toBeNull();
    expect(targetProblem('/abs')).not.toBeNull();
    expect(targetProblem('C:\\x')).not.toBeNull();
    expect(targetProblem('a,b')).not.toBeNull();
  });
});

describe('configuration', () => {
  it('sends only what differs from the defaults', () => {
    expect(configInput(DEFAULT_OPTIONS, [' ', ''], {})).toEqual({ engines: {}, ignores: [], rules: {} });
  });

  it('turns the form into engine settings', () => {
    const o: EngineOptions = structuredClone(DEFAULT_OPTIONS);
    o.pmd.customRulesets = ['rules/apex.xml', ''];
    o.pmd.fileExtensions = { apex: 'cls, .trigger' };
    o.cpd.minimumTokens = { apex: '75', html: '' };
    o.eslint.lwcBase = false;
    o.sfge.javaThreadTimeout = '45';
    o.apexguru.apiTimeout = '600';
    o.regex.customRules = [{ name: 'NoTodo', regex: '/TODO/gi', regexIgnore: '', fileExtensions: '.cls .trigger', description: 'No TODO', violationMessage: '', severity: 4 }];
    const c = configInput(o, ['**/staticresources/**'], { pmd: { ApexDoc: { disabled: true }, AvoidGlobalModifier: { severity: 2 }, Other: {} } });
    expect(c.engines.pmd).toEqual({ customRulesets: ['rules/apex.xml'], fileExtensions: { apex: ['.cls', '.trigger'] } });
    expect(c.engines.cpd).toEqual({ minimumTokens: { apex: 75 } });
    expect(c.engines.eslint).toEqual({ disableLwcBaseConfig: true });
    expect(c.engines.sfge).toEqual({ javaThreadTimeout: 45000 });
    expect(c.engines.apexguru).toEqual({ apiTimeoutMs: 600000 });
    expect(c.engines.regex).toEqual({ customRules: [{ name: 'NoTodo', regex: '/TODO/gi', fileExtensions: ['.cls', '.trigger'], description: 'No TODO', severity: 4 }] });
    expect(c.ignores).toEqual(['**/staticresources/**']);
    expect(c.rules).toEqual({ pmd: { ApexDoc: { disabled: true }, AvoidGlobalModifier: { severity: 2 } } });
  });

  it('reads file extensions however they are typed', () => {
    expect(extensionList('.CLS, trigger;  .page')).toEqual(['.cls', '.trigger', '.page']);
  });
});

const raw = {
  runDir: '/p/',
  violationCounts: { total: 4 },
  versions: { 'code-analyzer': '0.53.0', pmd: '0.46.0' },
  violations: [
    { rule: 'ApexCRUDViolation', engine: 'pmd', severity: 2, tags: ['Recommended', 'Security'], primaryLocationIndex: 0, locations: [{ file: '/force-app/classes/A.cls', startLine: 12, startColumn: 5, endLine: 12, endColumn: 30 }], message: ' Validate CRUD. ', resources: ['https://pmd.github.io/x', 'javascript:alert(1)'] },
    { rule: 'no-eval', engine: 'eslint', severity: 1, tags: ['Security'], primaryLocationIndex: 0, locations: [{ file: 'force-app/lwc/b/b.js', startLine: 3 }], message: 'eval is evil', resources: [] },
    { rule: 'ApexDoc', engine: 'pmd', severity: 4, tags: ['Documentation'], primaryLocationIndex: 1, locations: [{ file: '/x.cls', startLine: 1 }, { file: '/force-app/classes/A.cls', startLine: 1 }], message: 'Missing ApexDoc', resources: [] },
    { rule: 'UninstantiableEngineError', engine: 'sfge', severity: 1, tags: [], primaryLocationIndex: 0, locations: [{}], message: "The engine with name 'sfge' could not be instantiated. Error: Could not find Java" },
  ],
};

describe('results', () => {
  it('reads violations and engine problems', () => {
    const r = normalizeResults(raw);
    expect(r.total).toBe(3);
    expect(r.counts).toEqual({ 1: 1, 2: 1, 3: 0, 4: 1, 5: 0 });
    expect(r.files).toBe(2);
    expect(r.problems).toEqual([{ engine: 'sfge', summary: 'Graph Engine needs Java 11 or later. Install Java, or point Graph Engine to it in its options.', detail: expect.stringContaining('Could not find Java') }]);
    expect(r.violations.map((v) => v.rule)).toEqual(['no-eval', 'ApexCRUDViolation', 'ApexDoc']);
    const crud = r.violations[1];
    expect(crud.primary.file).toBe('force-app/classes/A.cls');
    expect(crud.message).toBe('Validate CRUD.');
    expect(crud.resources).toEqual(['https://pmd.github.io/x']);
    expect(where(crud.primary)).toBe('force-app/classes/A.cls:12:5');
    expect(r.violations[2].primary.file).toBe('force-app/classes/A.cls');
    expect(normalizeResults(null).total).toBe(0);
    expect(listsSome(r)).toBe(false);
  });

  it('counts every violation when only the most severe are listed', () => {
    const big = { ...raw, total: 61770, counts: { 1: 1, 2: 12540, 3: 6150, 4: 43079, 5: 0 }, files: 6270, listed: 3 };
    const r = normalizeResults(big);
    expect(r.total).toBe(61770);
    expect(r.counts).toEqual({ 1: 1, 2: 12540, 3: 6150, 4: 43079, 5: 0 });
    expect(r.files).toBe(6270);
    expect(r.violations).toHaveLength(3);
    expect(r.problems).toHaveLength(1);
    expect(listsSome(r)).toBe(true);
    // Counts that don't add up to anything usable are left alone.
    expect(normalizeResults({ ...raw, total: 9, counts: { 1: 'x' } }).total).toBe(3);
    expect(normalizeResults({ ...raw, total: 2, counts: big.counts }).counts).toEqual({ 1: 1, 2: 1, 3: 0, 4: 1, 5: 0 });
  });

  it('filters and groups', () => {
    const r = normalizeResults(raw);
    expect(filterViolations(r.violations, { search: 'crud a.cls', severities: [], engine: '' })).toHaveLength(1);
    expect(filterViolations(r.violations, { search: '', severities: [1], engine: '' })).toHaveLength(1);
    expect(filterViolations(r.violations, { search: '', severities: [], engine: 'pmd' })).toHaveLength(2);
    const byFile = groupViolations(r.violations, 'file');
    expect(byFile.map((g) => [g.title, g.sub, g.items.length])).toEqual([
      ['b.js', 'force-app/lwc/b', 1],
      ['A.cls', 'force-app/classes', 2],
    ]);
    expect(groupViolations(r.violations, 'severity').map((g) => g.title)).toEqual(['Critical', 'High', 'Low']);
    expect(groupViolations(r.violations, 'engine').map((g) => g.title)).toEqual(['ESLint', 'PMD']);
  });

  it('explains engines that could not run', () => {
    expect(problemSummary('flow', 'python3: command not found')).toContain('Python 3.10');
    expect(problemSummary('apexguru', 'No target-org was provided')).toContain('connection');
    expect(problemSummary('pmd', 'boom')).toBe('PMD stopped with an error.');
  });
});

describe('rules', () => {
  const rules = normalizeRules({
    rules: [
      { name: 'ApexCRUDViolation', engine: 'pmd', severity: 2, tags: ['Recommended', 'Security'], description: 'CRUD', resources: [] },
      { name: 'ApexDoc', engine: 'pmd', severity: 4, tags: ['Documentation'], description: 'Doc', resources: [] },
      { name: 'no-eval', engine: 'eslint', severity: 2, tags: ['Recommended', 'Security'], description: 'eval', resources: [] },
      { name: 'ApexFlsViolationRule', engine: 'sfge', severity: 2, tags: ['Security'], description: 'FLS', resources: [] },
      { name: '', engine: 'pmd' },
    ],
  });

  it('counts the rules a selection runs', () => {
    expect(rules).toHaveLength(4);
    const sel = { ...base, engines: { ...base.engines, sfge: true } };
    expect(selectedRules(rules, sel, {}).map((r) => r.name)).toEqual(['ApexCRUDViolation', 'no-eval', 'ApexFlsViolationRule']);
    expect(selectedRules(rules, { ...sel, picked: ['pmd:ApexDoc'] }, {}).map((r) => r.name)).toContain('ApexDoc');
    expect(selectedRules(rules, sel, { pmd: { ApexCRUDViolation: { disabled: true } } }).map((r) => r.name)).not.toContain('ApexCRUDViolation');
    expect(selectedRules(rules, { ...sel, severities: [1] }, { eslint: { 'no-eval': { severity: 1 } } }).map((r) => r.name)).toEqual(['no-eval']);
  });
});

describe('the project', () => {
  it('describes what is in it', () => {
    expect(countsText({ apex: 1, triggers: 2, lwc: 0, aura: 0, visualforce: 0, flows: 3, javascript: 0, files: 9 })).toBe('1 Apex class · 2 triggers · 3 flows');
    expect(countsText({ apex: 0, triggers: 0, lwc: 0, aura: 0, visualforce: 0, flows: 0, javascript: 0, files: 4 })).toBe('4 files, no Salesforce code found');
  });

  it('cleans pasted folder paths', () => {
    expect(cleanFolder(" '/Users/me/My Project/' ", null)).toBe('/Users/me/My Project');
    expect(cleanFolder('file:///Users/me/My%20Project', null)).toBe('/Users/me/My Project');
    expect(cleanFolder('file:///C:/dev/app', null)).toBe('C:/dev/app');
    expect(cleanFolder('~/dev/app', '/Users/me')).toBe('/Users/me/dev/app');
    expect(cleanFolder('C:\\dev\\app\\', null)).toBe('C:\\dev\\app');
  });

  it('remembers recent projects', () => {
    expect(rememberProject(['/a', '/b'], '/b')).toEqual(['/b', '/a']);
    expect(rememberProject(['1', '2', '3', '4', '5', '6', '7', '8'], '9')).toHaveLength(8);
  });

  it('says what an engine still needs', () => {
    const pmd = ENGINES.find((e) => e.key === 'pmd')!;
    const flow = ENGINES.find((e) => e.key === 'flow')!;
    const guru = ENGINES.find((e) => e.key === 'apexguru')!;
    expect(missingNeed(pmd, { java: '21.0.2', python: null }, false)).toBeNull();
    expect(missingNeed(pmd, { java: '8.0', python: null }, false)).toContain('found 8.0');
    expect(missingNeed(pmd, { java: null, python: null }, false)).toContain('isn’t installed');
    expect(missingNeed(flow, { java: null, python: '3.9.6' }, false)).toContain('3.10');
    expect(missingNeed(flow, { java: null, python: '3.12.1' }, false)).toBeNull();
    expect(missingNeed(guru, null, false)).toBe('Needs an active connection');
    expect(missingNeed(guru, null, true)).toBeNull();
  });
});

describe('optionsProblem', () => {
  const opts = () => structuredClone(DEFAULT_OPTIONS);
  it('accepts the defaults', () => {
    for (const e of ENGINE_KEYS) expect(optionsProblem(e, opts())).toBeNull();
  });
  it('checks numbers and sizes', () => {
    const o = opts();
    o.sfge.javaMaxHeapSize = '4 GB';
    expect(optionsProblem('sfge', o)).toMatch(/heap/);
    o.sfge.javaMaxHeapSize = '4g';
    o.sfge.javaThreadCount = '100';
    expect(optionsProblem('sfge', o)).toMatch(/threads/);
    o.cpd.minimumTokens = { apex: '5' };
    expect(optionsProblem('cpd', o)).toMatch(/10 to 10,000/);
    o.apexguru.apiTimeout = '5';
    expect(optionsProblem('apexguru', o)).toMatch(/10 to 3,600/);
  });
  it('checks file extensions', () => {
    const o = opts();
    o.pmd.fileExtensions = { apex: '.cls, .tr!gger' };
    expect(optionsProblem('pmd', o)).toMatch(/tr!gger/);
  });
  it('checks custom regex rules', () => {
    const o = opts();
    o.regex.customRules = [{ ...NEW_REGEX_RULE, name: 'No Todo', regex: '/TODO/gi', description: 'x' }];
    expect(optionsProblem('regex', o)).toMatch(/letters/);
    o.regex.customRules[0].name = 'NoTodo';
    o.regex.customRules[0].regex = 'TODO';
    expect(optionsProblem('regex', o)).toMatch(/like \/TODO\/gi/);
    o.regex.customRules[0].regex = '/TODO/gi';
    expect(optionsProblem('regex', o)).toBeNull();
    o.regex.customRules.push({ ...o.regex.customRules[0] });
    expect(optionsProblem('regex', o)).toMatch(/Two rules/);
  });
});

describe('runLine', () => {
  it('quotes selectors with parentheses and paths with spaces', () => {
    const line = runLine({ workspace: '/Users/a/My Project', selectors: ['pmd:Recommended:(Security,Performance)'], targets: ['force-app/**/*.cls'], targetOrg: null, includeFixes: true, includeSuggestions: false, noSuppressions: false, reports: ['html'], config: null });
    expect(line).toBe('cd "/Users/a/My Project" && sf code-analyzer run --workspace . --target "force-app/**/*.cls" --rule-selector "pmd:Recommended:(Security,Performance)" --include-fixes --output-file results.json --output-file code-analyzer-report.html');
  });
});

describe('remembered choices', () => {
  it('starts from the defaults', () => {
    const p = loadAnalyzerPrefs(undefined);
    expect(p).toMatchObject({ project: null, recent: [], engines: DEFAULT_ENGINES, ruleSet: 'recommended', reports: ['html'], fixes: true, suggestions: true, noSuppressions: false, ignores: DEFAULT_IGNORES, group: 'file' });
  });

  it('keeps what it knows and drops what it doesn’t', () => {
    const p = loadAnalyzerPrefs({
      project: '/p',
      recent: ['/p', 3, '/q'],
      engines: { pmd: false, nope: true },
      ruleSet: 'all',
      categories: ['Security', 'Made up'],
      severities: [1, 1, 9, 'x'],
      overrides: { pmd: { ApexDoc: { severity: 2 }, Empty: {}, Off: { disabled: true } } },
      reports: ['sarif', 'pdf'],
      fixes: false,
      group: 'nonsense',
    });
    expect(p.project).toBe('/p');
    expect(p.recent).toEqual(['/p', '/q']);
    expect(p.engines.pmd).toBe(false);
    expect('nope' in p.engines).toBe(false);
    expect(p.ruleSet).toBe('all');
    expect(p.categories).toEqual(['Security']);
    expect(p.severities).toEqual([1]);
    expect(p.overrides).toEqual({ pmd: { ApexDoc: { severity: 2 }, Off: { disabled: true } } });
    expect(p.reports).toEqual(['sarif']);
    expect(p.fixes).toBe(false);
    expect(p.group).toBe('file');
  });
});
