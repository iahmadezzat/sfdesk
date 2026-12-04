// Code Analyzer: which engines and rules to run, the settings sfDesk passes as a
// configuration file, and reading the results. The Rust core (analyzer.rs)
// checks every value again before sf sees it.

import type { ToneKey } from '../theme/tokens';
import { shellArg } from './shell';

export type EngineKey = 'pmd' | 'cpd' | 'eslint' | 'retire-js' | 'regex' | 'flow' | 'sfge' | 'apexguru' | 'uibundle';
export type Severity = 1 | 2 | 3 | 4 | 5;
export type ReportKind = 'html' | 'sarif' | 'json' | 'csv' | 'xml';
export type Need = 'java' | 'python' | 'org';

export interface EngineInfo {
  key: EngineKey;
  label: string;
  /** One line under the name. */
  about: string;
  /** What it reads, for the tooltip. */
  reads: string;
  needs?: Need;
  /** On for a new setup. */
  starts: boolean;
  /** Has rules tagged Recommended. Without them, Recommended runs all of its rules. */
  recommended: boolean;
  /** Takes a long time on a big project. */
  slow?: boolean;
}

export const ENGINES: EngineInfo[] = [
  { key: 'pmd', label: 'PMD', about: 'Apex, Visualforce and metadata: security, performance and best practices.', reads: 'Apex, Visualforce, Aura, JavaScript, HTML and XML', needs: 'java', starts: true, recommended: true },
  { key: 'eslint', label: 'ESLint', about: 'Lightning web components, Aura, JavaScript and TypeScript.', reads: 'JavaScript, TypeScript, HTML and CSS', starts: true, recommended: true },
  { key: 'retire-js', label: 'RetireJS', about: 'JavaScript libraries with known vulnerabilities, also inside static resources.', reads: 'JavaScript files and zipped static resources', starts: true, recommended: true },
  { key: 'regex', label: 'Regex', about: 'Simple text patterns, like old API versions. Add your own rules.', reads: 'Any file you choose by extension', starts: true, recommended: true },
  { key: 'flow', label: 'Flow Scanner', about: 'Flows that run without sharing, unsafe inputs and other flow issues.', reads: 'Flow metadata (.flow-meta.xml)', needs: 'python', starts: true, recommended: true },
  { key: 'cpd', label: 'Copy/Paste Detector', about: 'Blocks of code repeated across files.', reads: 'Apex, Visualforce, JavaScript, TypeScript, HTML and XML', needs: 'java', starts: false, recommended: true },
  { key: 'sfge', label: 'Graph Engine', about: 'Follows every path through your Apex to find missing CRUD and FLS checks.', reads: 'Apex, across the whole project', needs: 'java', starts: false, recommended: false, slow: true },
  { key: 'apexguru', label: 'ApexGuru', about: 'Apex performance insights from Salesforce, based on how your org runs.', reads: 'Apex, analyzed in the active connection', needs: 'org', starts: false, recommended: false },
  { key: 'uibundle', label: 'UI Bundle', about: 'Built UI bundles: missing source maps and leaked file paths.', reads: 'Built JavaScript bundles and their source maps', starts: false, recommended: false },
];

export const ENGINE_KEYS = ENGINES.map((e) => e.key);
export const engineInfo = (k: string): EngineInfo | undefined => ENGINES.find((e) => e.key === k);
export const engineLabel = (k: string) => engineInfo(k)?.label ?? k;

export const SEVERITIES: { n: Severity; label: string; tone: ToneKey }[] = [
  { n: 1, label: 'Critical', tone: 'red' },
  { n: 2, label: 'High', tone: 'orange' },
  { n: 3, label: 'Moderate', tone: 'amber' },
  { n: 4, label: 'Low', tone: 'slate' },
  { n: 5, label: 'Info', tone: 'gray' },
];
export const severityLabel = (n: number) => SEVERITIES.find((s) => s.n === n)?.label ?? `Severity ${n}`;
export const severityTone = (n: number): ToneKey => SEVERITIES.find((s) => s.n === n)?.tone ?? 'gray';

/** The rule categories every engine shares, as Code Analyzer tags them. */
export const CATEGORIES: { tag: string; label: string; hint: string }[] = [
  { tag: 'Security', label: 'Security', hint: 'Injection, sharing, CRUD and FLS, unsafe redirects' },
  { tag: 'Performance', label: 'Performance', hint: 'SOQL and DML in loops, slow patterns' },
  { tag: 'BestPractices', label: 'Best practices', hint: 'Tests with asserts, clear code' },
  { tag: 'ErrorProne', label: 'Error prone', hint: 'Code likely to break' },
  { tag: 'Design', label: 'Design', hint: 'Complexity and structure' },
  { tag: 'CodeStyle', label: 'Code style', hint: 'Naming and formatting' },
  { tag: 'Documentation', label: 'Documentation', hint: 'ApexDoc and comments' },
  { tag: 'AppExchange', label: 'AppExchange', hint: 'Checks from the AppExchange security review' },
];

export const REPORTS: { kind: ReportKind; label: string; hint: string }[] = [
  { kind: 'html', label: 'HTML', hint: 'A page to read in your browser and share' },
  { kind: 'sarif', label: 'SARIF', hint: 'For GitHub code scanning and editors' },
  { kind: 'csv', label: 'CSV', hint: 'Opens in Excel' },
  { kind: 'json', label: 'JSON', hint: 'For scripts and other tools' },
  { kind: 'xml', label: 'XML', hint: 'For tools that read XML' },
];

// ---------------------------------------------------------------------------
// Engine options: what goes in the configuration file
// ---------------------------------------------------------------------------

export interface RegexRuleForm {
  name: string;
  regex: string;
  regexIgnore: string;
  fileExtensions: string;
  description: string;
  violationMessage: string;
  severity: Severity;
}

/** Every engine option, as the form keeps it. Empty means Code Analyzer's default. */
export interface EngineOptions {
  pmd: { javaCommand: string; customRulesets: string[]; javaClasspathEntries: string[]; fileExtensions: Record<string, string> };
  cpd: { javaCommand: string; minimumTokens: Record<string, string>; skipDuplicateFiles: boolean; fileExtensions: Record<string, string> };
  eslint: {
    eslintConfigFile: string;
    eslintIgnoreFile: string;
    autoDiscoverEslintConfig: boolean;
    javascriptBase: boolean;
    lwcBase: boolean;
    sldsBase: boolean;
    typescriptBase: boolean;
    reactBase: boolean;
    fileExtensions: Record<string, string>;
  };
  flow: { pythonCommand: string };
  sfge: { javaCommand: string; javaMaxHeapSize: string; javaThreadCount: string; javaThreadTimeout: string; limitReached: boolean };
  apexguru: { apiTimeout: string };
  regex: { customRules: RegexRuleForm[] };
}

export const DEFAULT_OPTIONS: EngineOptions = {
  pmd: { javaCommand: '', customRulesets: [], javaClasspathEntries: [], fileExtensions: {} },
  cpd: { javaCommand: '', minimumTokens: {}, skipDuplicateFiles: false, fileExtensions: {} },
  eslint: { eslintConfigFile: '', eslintIgnoreFile: '', autoDiscoverEslintConfig: false, javascriptBase: true, lwcBase: true, sldsBase: true, typescriptBase: true, reactBase: true, fileExtensions: {} },
  flow: { pythonCommand: '' },
  sfge: { javaCommand: '', javaMaxHeapSize: '', javaThreadCount: '', javaThreadTimeout: '', limitReached: true },
  apexguru: { apiTimeout: '' },
  regex: { customRules: [] },
};

/** Code Analyzer's own file extensions, shown as placeholders. */
export const DEFAULT_EXTENSIONS: Record<'pmd' | 'cpd' | 'eslint', Record<string, string>> = {
  pmd: { apex: '.cls, .trigger', visualforce: '.page, .component', html: '.html, .htm, .xhtml, .xht, .shtml, .cmp', javascript: '.js, .cjs, .mjs', xml: '.xml' },
  cpd: { apex: '.cls, .trigger', visualforce: '.page, .component', html: '.html, .htm, .xhtml, .xht, .shtml, .cmp', javascript: '.js, .cjs, .mjs', typescript: '.ts', xml: '.xml' },
  eslint: { javascript: '.js, .cjs, .mjs, .jsx', typescript: '.ts, .tsx', html: '.html, .htm, .cmp', css: '.css, .scss', other: '' },
};

export const LANGUAGE_LABEL: Record<string, string> = {
  apex: 'Apex',
  visualforce: 'Visualforce',
  html: 'HTML',
  javascript: 'JavaScript',
  typescript: 'TypeScript',
  xml: 'XML',
  css: 'CSS',
  other: 'Other',
};

/** Splits ".cls, .trigger cls" into [".cls", ".trigger", ".cls"]. */
export function extensionList(text: string): string[] {
  return text
    .split(/[\s,;]+/)
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean)
    .map((x) => (x.startsWith('.') ? x : `.${x}`));
}

const lines = (list: string[]) => list.map((x) => x.trim()).filter(Boolean);
const num = (v: string): number | undefined => {
  const n = Number(v.trim());
  return v.trim() && Number.isFinite(n) ? Math.round(n) : undefined;
};

function extensionsMap(form: Record<string, string>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [lang, text] of Object.entries(form)) {
    if (text.trim()) out[lang] = extensionList(text);
  }
  return out;
}

/** The configuration the core writes for sf, from the form. Only what differs from the defaults. */
export interface ConfigInput {
  engines: Record<string, Record<string, unknown>>;
  ignores: string[];
  rules: Record<string, Record<string, RuleOverride>>;
}

export interface RuleOverride {
  severity?: Severity;
  disabled?: boolean;
}

export function configInput(o: EngineOptions, ignores: string[], overrides: Record<string, Record<string, RuleOverride>>): ConfigInput {
  const engines: Record<string, Record<string, unknown>> = {};
  const put = (engine: string, key: string, v: unknown) => {
    if (v === undefined || v === '' || (Array.isArray(v) && !v.length) || (typeof v === 'object' && v && !Array.isArray(v) && !Object.keys(v).length)) return;
    (engines[engine] ??= {})[key] = v;
  };
  put('pmd', 'javaCommand', o.pmd.javaCommand.trim());
  put('pmd', 'customRulesets', lines(o.pmd.customRulesets));
  put('pmd', 'javaClasspathEntries', lines(o.pmd.javaClasspathEntries));
  put('pmd', 'fileExtensions', extensionsMap(o.pmd.fileExtensions));
  put('cpd', 'javaCommand', o.cpd.javaCommand.trim());
  const tokens: Record<string, number> = {};
  for (const [lang, v] of Object.entries(o.cpd.minimumTokens)) {
    const n = num(v);
    if (n !== undefined) tokens[lang] = n;
  }
  put('cpd', 'minimumTokens', tokens);
  if (o.cpd.skipDuplicateFiles) put('cpd', 'skipDuplicateFiles', true);
  put('cpd', 'fileExtensions', extensionsMap(o.cpd.fileExtensions));
  const es = o.eslint;
  put('eslint', 'eslintConfigFile', es.eslintConfigFile.trim());
  put('eslint', 'eslintIgnoreFile', es.eslintIgnoreFile.trim());
  if (es.autoDiscoverEslintConfig) put('eslint', 'autoDiscoverEslintConfig', true);
  if (!es.javascriptBase) put('eslint', 'disableJavascriptBaseConfig', true);
  if (!es.lwcBase) put('eslint', 'disableLwcBaseConfig', true);
  if (!es.sldsBase) put('eslint', 'disableSldsBaseConfig', true);
  if (!es.typescriptBase) put('eslint', 'disableTypescriptBaseConfig', true);
  if (!es.reactBase) put('eslint', 'disableReactBaseConfig', true);
  put('eslint', 'fileExtensions', extensionsMap(es.fileExtensions));
  put('flow', 'pythonCommand', o.flow.pythonCommand.trim());
  put('sfge', 'javaCommand', o.sfge.javaCommand.trim());
  put('sfge', 'javaMaxHeapSize', o.sfge.javaMaxHeapSize.trim());
  put('sfge', 'javaThreadCount', num(o.sfge.javaThreadCount));
  const timeout = num(o.sfge.javaThreadTimeout);
  put('sfge', 'javaThreadTimeout', timeout === undefined ? undefined : timeout * 1000);
  if (!o.sfge.limitReached) put('sfge', 'disableLimitReachedViolations', true);
  const guru = num(o.apexguru.apiTimeout);
  put('apexguru', 'apiTimeoutMs', guru === undefined ? undefined : guru * 1000);
  const custom = o.regex.customRules
    .filter((r) => r.name.trim() || r.regex.trim())
    .map((r) => ({
      name: r.name.trim(),
      regex: r.regex.trim(),
      ...(r.regexIgnore.trim() ? { regexIgnore: r.regexIgnore.trim() } : {}),
      fileExtensions: extensionList(r.fileExtensions),
      description: r.description.trim(),
      ...(r.violationMessage.trim() ? { violationMessage: r.violationMessage.trim() } : {}),
      severity: r.severity,
    }));
  put('regex', 'customRules', custom);
  const rules: Record<string, Record<string, RuleOverride>> = {};
  for (const [engine, list] of Object.entries(overrides)) {
    for (const [rule, ov] of Object.entries(list)) {
      if (ov.severity === undefined && !ov.disabled) continue;
      (rules[engine] ??= {})[rule] = { ...(ov.severity !== undefined ? { severity: ov.severity } : {}), ...(ov.disabled ? { disabled: true } : {}) };
    }
  }
  return { engines, ignores: lines(ignores), rules };
}

const EXT = /^\.[a-z0-9_-]{1,20}$/;
const badExtension = (text: string) => extensionList(text).find((e) => !EXT.test(e)) ?? null;

/** The first thing the core would refuse in one engine's options, said plainly. Null when they're fine. */
export function optionsProblem(engine: EngineKey, o: EngineOptions): string | null {
  const exts = (form: Record<string, string>) => {
    for (const text of Object.values(form)) {
      const b = badExtension(text);
      if (b) return `“${b}” isn’t a file extension, like .cls.`;
    }
    return null;
  };
  const whole = (v: string, lo: number, hi: number, msg: string) => {
    if (!v.trim()) return null;
    const n = Number(v.trim());
    return Number.isInteger(n) && n >= lo && n <= hi ? null : msg;
  };
  switch (engine) {
    case 'pmd':
      return exts(o.pmd.fileExtensions);
    case 'cpd':
      for (const v of Object.values(o.cpd.minimumTokens)) {
        const p = whole(v, 10, 10_000, 'Minimum tokens go from 10 to 10,000.');
        if (p) return p;
      }
      return exts(o.cpd.fileExtensions);
    case 'eslint':
      return exts(o.eslint.fileExtensions);
    case 'sfge': {
      const h = o.sfge.javaMaxHeapSize.trim();
      if (h && !/^\d{1,6}[kmg]?$/i.test(h)) return 'Write the heap size like 4g or 2048m.';
      return whole(o.sfge.javaThreadCount, 1, 64, 'Use 1 to 64 threads.') ?? whole(o.sfge.javaThreadTimeout, 1, 3600, 'A path timeout goes from 1 to 3,600 seconds.');
    }
    case 'apexguru':
      return whole(o.apexguru.apiTimeout, 10, 3600, 'The timeout goes from 10 to 3,600 seconds.');
    case 'regex': {
      const seen = new Set<string>();
      for (const r of o.regex.customRules) {
        if (!r.name.trim() && !r.regex.trim()) continue;
        const name = r.name.trim();
        if (!/^[A-Za-z0-9_-]{1,80}$/.test(name)) return 'Name each rule with letters, numbers, - and _.';
        if (seen.has(name)) return `Two rules are called ${name}.`;
        seen.add(name);
        if (!/^\/.+\/[a-z]*$/s.test(r.regex.trim())) return `Write ${name}’s pattern like /TODO/gi.`;
        if (r.regexIgnore.trim() && !/^\/.+\/[a-z]*$/s.test(r.regexIgnore.trim())) return `Write ${name}’s ignore pattern like /safe/gi.`;
        if (!extensionList(r.fileExtensions).length) return `Give ${name} the file extensions it checks, like .cls.`;
        const b = badExtension(r.fileExtensions);
        if (b) return `“${b}” isn’t a file extension, like .cls.`;
        if (!r.description.trim()) return `Describe what ${name} looks for.`;
      }
      return o.regex.customRules.length > 100 ? 'Use at most 100 custom rules.' : null;
    }
    default:
      return null;
  }
}

export const NEW_REGEX_RULE: RegexRuleForm = { name: '', regex: '', regexIgnore: '', fileExtensions: '.cls, .trigger', description: '', violationMessage: '', severity: 3 };

/** How many options differ from Code Analyzer's defaults, per engine. */
export function changedOptions(o: EngineOptions): Record<string, number> {
  const c = configInput(o, [], {}).engines;
  return Object.fromEntries(Object.entries(c).map(([k, v]) => [k, Object.keys(v).length]));
}

// ---------------------------------------------------------------------------
// Rule selection
// ---------------------------------------------------------------------------

export interface Selection {
  engines: Record<EngineKey, boolean>;
  ruleSet: 'recommended' | 'all';
  /** Category tags; none means every category. */
  categories: string[];
  /** Severities; none means every severity. */
  severities: Severity[];
  /** Rules picked one by one, as engine:rule. They run whatever the filters say. */
  picked: string[];
  /** Selectors typed by hand. */
  custom: string;
}

const group = (items: string[]) => (items.length === 1 ? items[0] : `(${items.join(',')})`);

/** The --rule-selector values for a selection. */
export function selectors(sel: Selection): string[] {
  const out: string[] = [];
  const filters: string[] = [];
  if (sel.categories.length) filters.push(group(sel.categories));
  if (sel.severities.length && sel.severities.length < SEVERITIES.length) filters.push(group([...sel.severities].sort().map(String)));
  for (const e of ENGINES) {
    if (!sel.engines[e.key]) continue;
    const parts: string[] = [e.key];
    if (sel.ruleSet === 'recommended' && e.recommended) parts.push('Recommended');
    out.push([...parts, ...filters].join(':'));
  }
  for (const p of sel.picked) if (!out.includes(p)) out.push(p);
  for (const c of customSelectors(sel.custom)) if (!out.includes(c)) out.push(c);
  return out;
}

export function customSelectors(text: string): string[] {
  return text
    .split(/\s+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

/** A selector Code Analyzer understands, with the characters the core allows. */
export const validSelector = (s: string) => /^[A-Za-z0-9_\-:(),.@/]{1,300}$/.test(s) && !s.startsWith('-');

/** The engines a selection runs, as needed for the requirements check. */
export function enginesOn(sel: Selection): EngineKey[] {
  const on = new Set<EngineKey>(ENGINE_KEYS.filter((k) => sel.engines[k]));
  for (const p of [...sel.picked, ...customSelectors(sel.custom)]) {
    const first = p.split(':')[0] as EngineKey;
    if (ENGINE_KEYS.includes(first)) on.add(first);
  }
  return ENGINE_KEYS.filter((k) => on.has(k));
}

export const DEFAULT_ENGINES = Object.fromEntries(ENGINES.map((e) => [e.key, e.starts])) as Record<EngineKey, boolean>;

/** A file, folder or glob inside the project, the way the core accepts it. */
export function targetProblem(t: string): string | null {
  const v = t.trim().replace(/\\/g, '/');
  if (!v) return null;
  if (v.startsWith('/') || /^[A-Za-z]:/.test(v)) return 'Use a path inside the project, like force-app/main/default/classes.';
  if (v.split('/').includes('..')) return 'Stay inside the project folder.';
  if (v.includes(',')) return 'Put each path on its own line.';
  if (v.startsWith('-')) return 'A path can’t start with a dash.';
  return null;
}


/** What a run looks like typed in Terminal, as the core shows it once it ran. */
export function runLine(input: { workspace: string; selectors: string[]; targets: string[]; targetOrg: string | null; includeFixes: boolean; includeSuggestions: boolean; noSuppressions: boolean; reports: ReportKind[]; config: unknown }): string {
  const a = ['code-analyzer', 'run', '--workspace', '.'];
  for (const t of input.targets) a.push('--target', t);
  for (const x of input.selectors) a.push('--rule-selector', x);
  if (input.config) a.push('--config-file', 'code-analyzer.json');
  if (input.targetOrg) a.push('--target-org', input.targetOrg);
  if (input.includeFixes) a.push('--include-fixes');
  if (input.includeSuggestions) a.push('--include-suggestions');
  if (input.noSuppressions) a.push('--no-suppressions');
  a.push('--output-file', 'results.json');
  for (const r of input.reports) a.push('--output-file', `code-analyzer-report.${r}`);
  return `cd ${shellArg(input.workspace)} && sf ${a.map(shellArg).join(' ')}`;
}

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

export interface Location {
  file: string | null;
  startLine: number | null;
  startColumn: number | null;
  endLine: number | null;
  endColumn: number | null;
  comment: string | null;
}

export interface Fix {
  location: Location;
  fixedCode: string;
}

export interface Suggestion {
  location: Location;
  message: string;
}

export interface Violation {
  id: number;
  rule: string;
  engine: string;
  severity: Severity;
  tags: string[];
  message: string;
  primary: Location;
  locations: Location[];
  resources: string[];
  fixes: Fix[];
  suggestions: Suggestion[];
}

export interface EngineProblem {
  engine: string;
  /** Why, in a sentence people can act on. */
  summary: string;
  detail: string;
}

export interface Results {
  /** Every violation the scan found, listed or not. */
  total: number;
  counts: Record<Severity, number>;
  versions: Record<string, string>;
  /** The violations on the page: all of them, or the most severe when there are too many. */
  violations: Violation[];
  problems: EngineProblem[];
  /** Files with at least one violation. */
  files: number;
}

/** True when the page lists only some of the violations. */
export const listsSome = (r: Results) => r.violations.length < r.total;

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const int = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** sf writes paths relative to the project, starting with a separator. */
export function cleanPath(f: string | null): string | null {
  if (!f) return null;
  return f.replace(/\\/g, '/').replace(/^\.?\/+/, '');
}

function location(raw: unknown): Location {
  const r = (raw ?? {}) as Record<string, unknown>;
  return {
    file: cleanPath(str(r.file)),
    startLine: int(r.startLine),
    startColumn: int(r.startColumn),
    endLine: int(r.endLine),
    endColumn: int(r.endColumn),
    comment: str(r.comment),
  };
}

const ENGINE_ERRORS = new Set(['UnexpectedEngineError', 'UninstantiableEngineError']);

/** A plain reason for an engine that couldn't run. */
export function problemSummary(engine: string, message: string): string {
  const m = message.toLowerCase();
  const label = engineLabel(engine);
  if (/java/.test(m) && /(not found|could not find|enoent|version|unable to locate|no java)/.test(m)) return `${label} needs Java 11 or later. Install Java, or point ${label} to it in its options.`;
  if (/python/.test(m) && /(not found|could not find|enoent|version|no python)/.test(m)) return `${label} needs Python 3.10 or later. Install Python, or point ${label} to it in its options.`;
  if (/target.?org|no org|authenticat|not authorized|expired access|invalid_session|apexguru is not enabled|not enabled/.test(m)) return `${label} couldn't use the connection. Check that it's signed in and has ApexGuru turned on.`;
  if (/eslint/.test(m) && /config/.test(m)) return `${label} couldn't read the ESLint configuration. Check its options.`;
  if (/out ?of ?memory|heap/.test(m)) return `${label} ran out of memory. Give it more in its options.`;
  return `${label} stopped with an error.`;
}

export function normalizeResults(raw: unknown): Results {
  const r = (raw ?? {}) as Record<string, unknown>;
  const list = Array.isArray(r.violations) ? r.violations : [];
  const violations: Violation[] = [];
  const problems: EngineProblem[] = [];
  list.forEach((item, i) => {
    const v = (item ?? {}) as Record<string, unknown>;
    const rule = str(v.rule) ?? 'Unknown rule';
    const engine = str(v.engine) ?? 'unknown';
    const message = str(v.message) ?? '';
    if (ENGINE_ERRORS.has(rule)) {
      problems.push({ engine, summary: problemSummary(engine, message), detail: message });
      return;
    }
    const locations = Array.isArray(v.locations) ? v.locations.map(location) : [];
    const pi = int(v.primaryLocationIndex) ?? 0;
    const sev = int(v.severity);
    violations.push({
      id: i,
      rule,
      engine,
      severity: (sev && sev >= 1 && sev <= 5 ? sev : 3) as Severity,
      tags: Array.isArray(v.tags) ? v.tags.filter((t): t is string => typeof t === 'string') : [],
      message: message.trim(),
      primary: locations[pi] ?? locations[0] ?? location(null),
      locations,
      resources: Array.isArray(v.resources) ? v.resources.filter((u): u is string => typeof u === 'string' && /^https:\/\//.test(u)) : [],
      fixes: Array.isArray(v.fixes) ? v.fixes.map((f) => ({ location: location((f as Record<string, unknown>)?.location), fixedCode: str((f as Record<string, unknown>)?.fixedCode) ?? '' })) : [],
      suggestions: Array.isArray(v.suggestions)
        ? v.suggestions.map((s) => ({ location: location((s as Record<string, unknown>)?.location), message: str((s as Record<string, unknown>)?.message) ?? '' }))
        : [],
    });
  });
  const counts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } as Record<Severity, number>;
  for (const v of violations) counts[v.severity]++;
  const versions: Record<string, string> = {};
  if (r.versions && typeof r.versions === 'object') {
    for (const [k, v] of Object.entries(r.versions as Record<string, unknown>)) if (typeof v === 'string') versions[k] = v;
  }
  let total = violations.length;
  let files = new Set(violations.map((v) => v.primary.file).filter(Boolean)).size;
  // When there are too many to list, the core lists the most severe and counts them all.
  const all = (r.counts ?? null) as Record<string, unknown> | null;
  const full = int(r.total);
  if (full !== null && full > total && all && SEVERITIES.every((x) => int(all[x.n]) !== null)) {
    total = full;
    for (const x of SEVERITIES) counts[x.n] = int(all[x.n]) ?? 0;
    files = Math.max(files, int(r.files) ?? 0);
  }
  return { total, counts, versions, violations: sortViolations(violations), problems, files };
}

export function sortViolations(list: Violation[]): Violation[] {
  return [...list].sort(
    (a, b) =>
      a.severity - b.severity ||
      (a.primary.file ?? '').localeCompare(b.primary.file ?? '') ||
      (a.primary.startLine ?? 0) - (b.primary.startLine ?? 0) ||
      a.rule.localeCompare(b.rule),
  );
}

export type GroupBy = 'file' | 'rule' | 'severity' | 'engine';

export interface Filter {
  search: string;
  severities: Severity[];
  engine: string;
}

export function filterViolations(list: Violation[], f: Filter): Violation[] {
  const terms = f.search.toLowerCase().split(/\s+/).filter(Boolean);
  return list.filter((v) => {
    if (f.severities.length && !f.severities.includes(v.severity)) return false;
    if (f.engine && v.engine !== f.engine) return false;
    if (!terms.length) return true;
    const hay = `${v.rule} ${engineLabel(v.engine)} ${v.message} ${v.primary.file ?? ''} ${v.tags.join(' ')}`.toLowerCase();
    return terms.every((t) => hay.includes(t));
  });
}

export interface Group {
  key: string;
  title: string;
  sub: string;
  worst: Severity;
  items: Violation[];
}

export function groupViolations(list: Violation[], by: GroupBy): Group[] {
  const map = new Map<string, Violation[]>();
  const keyOf = (v: Violation) =>
    by === 'file' ? (v.primary.file ?? '(no file)') : by === 'rule' ? `${v.engine}:${v.rule}` : by === 'engine' ? v.engine : String(v.severity);
  for (const v of list) {
    const k = keyOf(v);
    const arr = map.get(k);
    if (arr) arr.push(v);
    else map.set(k, [v]);
  }
  const groups: Group[] = [...map.entries()].map(([key, items]) => {
    const worst = Math.min(...items.map((v) => v.severity)) as Severity;
    const first = items[0];
    const title = by === 'file' ? key.split('/').pop() || key : by === 'rule' ? first.rule : by === 'engine' ? engineLabel(key) : severityLabel(Number(key));
    const sub =
      by === 'file'
        ? key.includes('/')
          ? key.slice(0, key.lastIndexOf('/'))
          : ''
        : by === 'rule'
          ? engineLabel(first.engine)
          : by === 'engine'
            ? `${new Set(items.map((v) => v.rule)).size} rules`
            : `${new Set(items.map((v) => v.primary.file)).size} files`;
    return { key, title, sub, worst, items };
  });
  if (by === 'severity') return groups.sort((a, b) => Number(a.key) - Number(b.key));
  return groups.sort((a, b) => a.worst - b.worst || b.items.length - a.items.length || a.title.localeCompare(b.title));
}

export function where(l: Location): string {
  if (!l.file) return 'No file';
  if (!l.startLine) return l.file;
  return `${l.file}:${l.startLine}${l.startColumn ? `:${l.startColumn}` : ''}`;
}

export function lineText(l: Location): string {
  if (!l.startLine) return '';
  if (l.endLine && l.endLine !== l.startLine) return `Lines ${l.startLine}–${l.endLine}`;
  return `Line ${l.startLine}`;
}

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

export interface RuleInfo {
  name: string;
  engine: string;
  description: string;
  severity: Severity;
  tags: string[];
  resources: string[];
}

export function normalizeRules(raw: unknown): RuleInfo[] {
  const r = (raw ?? {}) as Record<string, unknown>;
  const list = Array.isArray(r.rules) ? r.rules : [];
  return list
    .map((x) => {
      const v = (x ?? {}) as Record<string, unknown>;
      const sev = int(v.severity);
      return {
        name: str(v.name) ?? '',
        engine: str(v.engine) ?? '',
        description: (str(v.description) ?? '').trim(),
        severity: (sev && sev >= 1 && sev <= 5 ? sev : 3) as Severity,
        tags: Array.isArray(v.tags) ? v.tags.filter((t): t is string => typeof t === 'string') : [],
        resources: Array.isArray(v.resources) ? v.resources.filter((u): u is string => typeof u === 'string' && /^https:\/\//.test(u)) : [],
      };
    })
    .filter((x) => x.name && x.engine && !ENGINE_ERRORS.has(x.name));
}

/** Readable tag names: BestPractices → Best practices. */
export function tagLabel(tag: string): string {
  const known = CATEGORIES.find((c) => c.tag === tag);
  if (known) return known.label;
  return tag.replace(/([a-z])([A-Z])/g, '$1 $2');
}

/** Rules that a selection would run, for the count next to Run. */
export function selectedRules(rules: RuleInfo[], sel: Selection, overrides: Record<string, Record<string, RuleOverride>>): RuleInfo[] {
  const picked = new Set(sel.picked);
  return rules.filter((r) => {
    if (overrides[r.engine]?.[r.name]?.disabled) return false;
    if (picked.has(`${r.engine}:${r.name}`)) return true;
    const e = engineInfo(r.engine);
    if (!e || !sel.engines[e.key]) return false;
    if (sel.ruleSet === 'recommended' && e.recommended && !r.tags.includes('Recommended')) return false;
    if (sel.categories.length && !sel.categories.some((c) => r.tags.includes(c))) return false;
    const sev = overrides[r.engine]?.[r.name]?.severity ?? r.severity;
    if (sel.severities.length && !sel.severities.includes(sev)) return false;
    return true;
  });
}

// ---------------------------------------------------------------------------
// The project
// ---------------------------------------------------------------------------

export interface ProjectCounts {
  apex: number;
  triggers: number;
  lwc: number;
  aura: number;
  visualforce: number;
  flows: number;
  javascript: number;
  files: number;
}

export interface PackageDir {
  path: string;
  package?: string;
  versionName?: string;
  versionNumber?: string;
  versionDescription?: string;
  default?: boolean;
  definitionFile?: string;
}

export interface Project {
  path: string;
  name: string;
  sfdx: { namespace: string; sourceApiVersion: string | null; packageDirectories: PackageDir[]; packageAliases: Record<string, string> } | null;
  configFile: string | null;
  eslintConfig: string | null;
  counts: ProjectCounts;
  partial: boolean;
}

const plural = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

export function countsText(c: ProjectCounts): string {
  const parts = [
    c.apex && plural(c.apex, 'Apex class', 'Apex classes'),
    c.triggers && plural(c.triggers, 'trigger', 'triggers'),
    c.lwc && plural(c.lwc, 'web component', 'web components'),
    c.aura && plural(c.aura, 'Aura component', 'Aura components'),
    c.visualforce && plural(c.visualforce, 'Visualforce page', 'Visualforce pages'),
    c.flows && plural(c.flows, 'flow', 'flows'),
  ].filter(Boolean) as string[];
  if (!parts.length) return c.files ? `${plural(c.files, 'file', 'files')}, no Salesforce code found` : 'An empty folder';
  return parts.join(' · ');
}

/** Paths people paste: quotes from Finder's Copy as Pathname, file:// links, ~ for home. */
export function cleanFolder(text: string, home: string | null): string {
  let v = text.trim().replace(/^["']|["']$/g, '');
  if (v.startsWith('file://')) {
    try {
      v = decodeURIComponent(new URL(v).pathname);
      if (/^\/[A-Za-z]:\//.test(v)) v = v.slice(1);
    } catch {
      /* keep as typed */
    }
  }
  if (home && (v === '~' || v.startsWith('~/'))) v = home + v.slice(1);
  return v.length > 1 ? v.replace(/[\\/]+$/, '') : v;
}

export function folderName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/** Up to eight recent projects, newest first. */
export function rememberProject(list: string[], path: string): string[] {
  return [path, ...list.filter((p) => p !== path)].slice(0, 8);
}

/** Requirements an engine has that this computer doesn't meet. */
export function missingNeed(e: EngineInfo, tools: { java: string | null; python: string | null } | null, hasOrg: boolean): string | null {
  if (!e.needs) return null;
  if (e.needs === 'org') return hasOrg ? null : 'Needs an active connection';
  if (!tools) return null;
  if (e.needs === 'java') {
    const major = tools.java ? parseInt(tools.java, 10) : 0;
    if (!tools.java) return 'Java 11 or later isn’t installed';
    if (major && major < 11) return `Needs Java 11 or later (found ${tools.java})`;
    return null;
  }
  const py = tools.python ? tools.python.split('.').map((x) => parseInt(x, 10)) : null;
  if (!py) return 'Python 3.10 or later isn’t installed';
  if (py[0] === 3 && (py[1] ?? 0) < 10) return `Needs Python 3.10 or later (found ${tools.python})`;
  return null;
}

export const needLabel = (n: Need) => (n === 'java' ? 'Java 11+' : n === 'python' ? 'Python 3.10+' : 'Connection');

// ---------------------------------------------------------------------------
// What the page remembers
// ---------------------------------------------------------------------------

export interface FilesChoice {
  /** Only `targets`, instead of the whole project. */
  only: boolean;
  /** Files, folders or patterns, one per line. */
  targets: string;
}

export interface AnalyzerPrefs {
  project: string | null;
  recent: string[];
  engines: Record<EngineKey, boolean>;
  ruleSet: 'recommended' | 'all';
  categories: string[];
  severities: Severity[];
  picked: string[];
  custom: string;
  overrides: Record<string, Record<string, RuleOverride>>;
  options: EngineOptions;
  /** Patterns to skip, one per line. */
  ignores: string;
  /** Per project folder. */
  files: Record<string, FilesChoice>;
  reports: ReportKind[];
  fixes: boolean;
  suggestions: boolean;
  noSuppressions: boolean;
  /** Project folders whose code-analyzer.yml the person set aside. */
  skipYml: string[];
  group: GroupBy;
}

export const DEFAULT_IGNORES = '**/node_modules/**\n**/.sfdx/**\n**/.sf/**';

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const textMap = (v: unknown): Record<string, string> => (isObj(v) ? Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === 'string')) as Record<string, string> : {});
const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
const text = (v: unknown, d = '') => (typeof v === 'string' ? v : d);
const sev = (v: unknown): Severity | undefined => (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 5 ? (v as Severity) : undefined);

function loadOptions(raw: unknown): EngineOptions {
  const r = isObj(raw) ? raw : {};
  const d = DEFAULT_OPTIONS;
  const pick = (k: string) => (isObj(r[k]) ? (r[k] as Record<string, unknown>) : {});
  const pmd = pick('pmd');
  const cpd = pick('cpd');
  const es = pick('eslint');
  const sfge = pick('sfge');
  const rules = Array.isArray(pick('regex').customRules) ? (pick('regex').customRules as unknown[]) : [];
  return {
    pmd: { javaCommand: text(pmd.javaCommand), customRulesets: strs(pmd.customRulesets), javaClasspathEntries: strs(pmd.javaClasspathEntries), fileExtensions: textMap(pmd.fileExtensions) },
    cpd: { javaCommand: text(cpd.javaCommand), minimumTokens: textMap(cpd.minimumTokens), skipDuplicateFiles: bool(cpd.skipDuplicateFiles, false), fileExtensions: textMap(cpd.fileExtensions) },
    eslint: {
      eslintConfigFile: text(es.eslintConfigFile),
      eslintIgnoreFile: text(es.eslintIgnoreFile),
      autoDiscoverEslintConfig: bool(es.autoDiscoverEslintConfig, d.eslint.autoDiscoverEslintConfig),
      javascriptBase: bool(es.javascriptBase, true),
      lwcBase: bool(es.lwcBase, true),
      sldsBase: bool(es.sldsBase, true),
      typescriptBase: bool(es.typescriptBase, true),
      reactBase: bool(es.reactBase, true),
      fileExtensions: textMap(es.fileExtensions),
    },
    flow: { pythonCommand: text(pick('flow').pythonCommand) },
    sfge: { javaCommand: text(sfge.javaCommand), javaMaxHeapSize: text(sfge.javaMaxHeapSize), javaThreadCount: text(sfge.javaThreadCount), javaThreadTimeout: text(sfge.javaThreadTimeout), limitReached: bool(sfge.limitReached, true) },
    apexguru: { apiTimeout: text(pick('apexguru').apiTimeout) },
    regex: {
      customRules: rules.filter(isObj).map((x) => ({
        name: text(x.name),
        regex: text(x.regex),
        regexIgnore: text(x.regexIgnore),
        fileExtensions: text(x.fileExtensions),
        description: text(x.description),
        violationMessage: text(x.violationMessage),
        severity: sev(x.severity) ?? 3,
      })),
    },
  };
}

/** Reads what the page saved, keeping only values it understands. */
export function loadAnalyzerPrefs(raw: unknown): AnalyzerPrefs {
  const r = isObj(raw) ? raw : {};
  const engines = { ...DEFAULT_ENGINES };
  if (isObj(r.engines)) for (const k of ENGINE_KEYS) if (typeof r.engines[k] === 'boolean') engines[k] = r.engines[k] as boolean;
  const overrides: Record<string, Record<string, RuleOverride>> = {};
  if (isObj(r.overrides)) {
    for (const [engine, list] of Object.entries(r.overrides)) {
      if (!isObj(list)) continue;
      for (const [rule, ov] of Object.entries(list)) {
        if (!isObj(ov)) continue;
        const o: RuleOverride = {};
        if (sev(ov.severity)) o.severity = sev(ov.severity);
        if (ov.disabled === true) o.disabled = true;
        if (o.severity || o.disabled) (overrides[engine] ??= {})[rule] = o;
      }
    }
  }
  const files: Record<string, FilesChoice> = {};
  if (isObj(r.files)) for (const [k, v] of Object.entries(r.files)) if (isObj(v)) files[k] = { only: bool(v.only, false), targets: text(v.targets) };
  const kinds = REPORTS.map((x) => x.kind);
  const groups: GroupBy[] = ['file', 'rule', 'severity', 'engine'];
  return {
    project: typeof r.project === 'string' && r.project ? r.project : null,
    recent: strs(r.recent).slice(0, 8),
    engines,
    ruleSet: r.ruleSet === 'all' ? 'all' : 'recommended',
    categories: strs(r.categories).filter((c) => CATEGORIES.some((x) => x.tag === c)),
    severities: (Array.isArray(r.severities) ? r.severities.map(sev).filter((x): x is Severity => !!x) : []).filter((x, i, a) => a.indexOf(x) === i),
    picked: strs(r.picked).filter(validSelector),
    custom: text(r.custom),
    overrides,
    options: loadOptions(r.options),
    ignores: text(r.ignores, DEFAULT_IGNORES),
    files,
    reports: Array.isArray(r.reports) ? strs(r.reports).filter((k): k is ReportKind => kinds.includes(k as ReportKind)) : ['html'],
    fixes: bool(r.fixes, true),
    suggestions: bool(r.suggestions, true),
    noSuppressions: bool(r.noSuppressions, false),
    skipYml: strs(r.skipYml),
    group: groups.includes(r.group as GroupBy) ? (r.group as GroupBy) : 'file',
  };
}

/** Rule changes made in sfDesk: rules added one by one, turned off, or with another severity. */
export function ruleChanges(p: Pick<AnalyzerPrefs, 'picked' | 'overrides' | 'custom'>): { added: number; off: number; severity: number; custom: number } {
  let off = 0;
  let severity = 0;
  for (const list of Object.values(p.overrides)) {
    for (const o of Object.values(list)) {
      if (o.disabled) off++;
      else if (o.severity) severity++;
    }
  }
  return { added: p.picked.length, off, severity, custom: customSelectors(p.custom).length };
}

