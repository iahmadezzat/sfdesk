// Code Analyzer's dialogs: choosing single rules (add, turn off, change severity,
// selectors by hand) and each engine's options.

import { ExternalLink, Plus, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  DEFAULT_EXTENSIONS,
  DEFAULT_OPTIONS,
  ENGINES,
  LANGUAGE_LABEL,
  NEW_REGEX_RULE,
  SEVERITIES,
  customSelectors,
  engineInfo,
  engineLabel,
  optionsProblem,
  selectedRules,
  severityTone,
  tagLabel,
  validSelector,
  type EngineKey,
  type EngineOptions,
  type RegexRuleForm,
  type RuleInfo,
  type RuleOverride,
  type Selection,
  type Severity,
} from '../lib/analyzer';
import { errorText } from '../lib/types';
import { useStore } from '../state/store';
import { useUi } from '../theme/theme';
import { Footer, Modal, Note } from './Dialogs';
import { ErrorAlert } from './Page';
import { SearchField, Select } from './Panels';
import { CloseButton, IconButton, PrimaryButton, SecondaryButton, Spinner, Switch, fieldStyle } from './ui';

const SHOW_RULES = 250;

function DialogHead({ id, title, sub, onClose }: { id: string; title: string; sub?: ReactNode; onClose: () => void }) {
  const { t } = useUi();
  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, padding: '18px 24px 12px' }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <h2 id={id} style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>
          {title}
        </h2>
        {sub && <div style={{ marginTop: 4, fontSize: 12.5, lineHeight: 1.45, color: t.text2 }}>{sub}</div>}
      </div>
      <CloseButton onClick={onClose} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

type Show = 'all' | 'on' | 'off' | 'changed';

export function RulesDialog({
  rules,
  onLoad,
  selection,
  overrides,
  useYml,
  configFile,
  onPicked,
  onOverrides,
  onCustom,
  onReset,
  onClose,
}: {
  rules: RuleInfo[] | null;
  onLoad: () => Promise<void>;
  selection: Selection;
  overrides: Record<string, Record<string, RuleOverride>>;
  useYml: boolean;
  configFile: string | null;
  onPicked: (picked: string[]) => void;
  onOverrides: (o: Record<string, Record<string, RuleOverride>>) => void;
  onCustom: (custom: string) => void;
  onReset: () => void;
  onClose: () => void;
}) {
  const { t } = useUi();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [search, setSearch] = useState('');
  const [engine, setEngine] = useState('');
  const [show, setShow] = useState<Show>('all');
  const [limit, setLimit] = useState(SHOW_RULES);
  const [custom, setCustom] = useState(selection.custom);
  const ov = useYml ? {} : overrides;

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      await onLoad();
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    if (!rules) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => setLimit(SHOW_RULES), [search, engine, show]);

  const on = useMemo(() => new Set((rules ? selectedRules(rules, selection, ov) : []).map((r) => `${r.engine}:${r.name}`)), [rules, selection, ov]);
  const changed = (r: RuleInfo) => selection.picked.includes(`${r.engine}:${r.name}`) || !!ov[r.engine]?.[r.name];
  const engines = useMemo(() => ENGINES.filter((e) => rules?.some((r) => r.engine === e.key)), [rules]);
  const shown = useMemo(() => {
    if (!rules) return [];
    const terms = search.toLowerCase().split(/\s+/).filter(Boolean);
    return rules.filter((r) => {
      if (engine && r.engine !== engine) return false;
      const key = `${r.engine}:${r.name}`;
      if (show === 'on' && !on.has(key)) return false;
      if (show === 'off' && on.has(key)) return false;
      if (show === 'changed' && !changed(r)) return false;
      if (!terms.length) return true;
      const hay = `${r.name} ${engineLabel(r.engine)} ${r.description} ${r.tags.join(' ')}`.toLowerCase();
      return terms.every((x) => hay.includes(x));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rules, search, engine, show, on, selection.picked, ov]);

  const setOverride = (r: RuleInfo, patch: Partial<RuleOverride>) => {
    const cur = { ...(overrides[r.engine]?.[r.name] ?? {}), ...patch };
    const clean: RuleOverride = {};
    if (cur.severity && cur.severity !== r.severity) clean.severity = cur.severity;
    if (cur.disabled) clean.disabled = true;
    const next = { ...overrides, [r.engine]: { ...(overrides[r.engine] ?? {}) } };
    if (clean.severity || clean.disabled) next[r.engine][r.name] = clean;
    else delete next[r.engine][r.name];
    if (!Object.keys(next[r.engine]).length) delete next[r.engine];
    onOverrides(next);
  };

  const toggle = (r: RuleInfo) => {
    const key = `${r.engine}:${r.name}`;
    if (on.has(key)) {
      const picked = selection.picked.filter((p) => p !== key);
      if (picked.length !== selection.picked.length) onPicked(picked);
      const still = selectedRules([r], { ...selection, picked }, ov).length > 0;
      if (still && !useYml) setOverride(r, { disabled: true });
    } else {
      const wasOff = !!overrides[r.engine]?.[r.name]?.disabled;
      const nextOv = wasOff ? { ...overrides, [r.engine]: { ...overrides[r.engine], [r.name]: { ...overrides[r.engine][r.name], disabled: undefined } } } : overrides;
      if (wasOff) setOverride(r, { disabled: undefined });
      const runs = selectedRules([r], selection, useYml ? {} : nextOv).length > 0;
      if (!runs) onPicked([...selection.picked, key]);
    }
  };

  const badCustom = customSelectors(custom).find((x) => !validSelector(x));
  const total = rules?.length ?? 0;
  const nChanged = rules ? rules.filter(changed).length : 0;

  return (
    <Modal onClose={onClose} labelledBy="od-rules-title" width={880}>
      <DialogHead
        id="od-rules-title"
        title="Rules"
        onClose={onClose}
        sub={rules ? `${on.size.toLocaleString()} of ${total.toLocaleString()} rules will run. Tick a rule to add it, untick it to turn it off, or give it another severity.` : 'Every rule Code Analyzer has for this project.'}
      />
      {useYml && (
        <div style={{ padding: '0 24px 10px' }}>
          <Note>Turning rules off and changing severity aren’t used while the project’s {configFile} is in use. Rules you add still run.</Note>
        </div>
      )}
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '0 24px 10px' }}>
        <SearchField value={search} onChange={setSearch} placeholder="Search rules" width={240} disabled={!rules} />
        <Select label="Engine" value={engine} onChange={setEngine} options={[{ value: '', label: 'All engines' }, ...engines.map((e) => ({ value: e.key, label: e.label }))]} />
        <Select
          label="Show"
          value={show}
          onChange={setShow}
          options={[
            { value: 'all', label: 'All rules' },
            { value: 'on', label: 'Will run' },
            { value: 'off', label: 'Won’t run' },
            { value: 'changed', label: `Changed${nChanged ? ` (${nChanged})` : ''}` },
          ]}
        />
        <span style={{ flex: 1 }} />
        {rules && <span style={{ fontSize: 12, color: t.text2 }}>{shown.length.toLocaleString()} shown</span>}
      </div>
      <div style={{ margin: '0 24px', height: 'min(52vh, 460px)', overflow: 'auto', borderRadius: t.cardRadius, border: `1px solid ${t.divider}` }}>
        {!rules ? (
          <div style={{ height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 10, padding: 20, textAlign: 'center', fontSize: 13, color: t.text2 }}>
            {error ? (
              <div style={{ width: '100%', maxWidth: 520, textAlign: 'left' }}>
                <ErrorAlert
                  action={
                    <SecondaryButton onClick={load} style={{ flex: '0 0 auto', height: 28, margin: '-4px -4px -4px 0', fontSize: 12.5 }}>
                      Try again
                    </SecondaryButton>
                  }
                >
                  Couldn’t read the rules: {errorText(error)}
                </ErrorAlert>
              </div>
            ) : (
              <>
                <Spinner size={18} />
                {loading ? 'Reading the rules of every engine… this takes a few seconds.' : ''}
              </>
            )}
          </div>
        ) : !shown.length ? (
          <div style={{ padding: '32px 16px', textAlign: 'center', fontSize: 13, color: t.text2 }}>No rules match.</div>
        ) : (
          <>
            {shown.slice(0, limit).map((r) => {
              const key = `${r.engine}:${r.name}`;
              const runs = on.has(key);
              const lockedOn = runs && useYml && !selection.picked.includes(key);
              return <RuleRow key={key} r={r} runs={runs} locked={lockedOn} lockedWhy={configFile ? `Turn it off in ${configFile}` : ''} changed={changed(r)} severity={ov[r.engine]?.[r.name]?.severity ?? r.severity} canRate={!useYml} onToggle={() => toggle(r)} onSeverity={(n) => setOverride(r, { severity: n })} />;
            })}
            {shown.length > limit && (
              <div style={{ padding: 10, textAlign: 'center' }}>
                <SecondaryButton onClick={() => setLimit((n) => n + SHOW_RULES)} style={{ height: 28, fontSize: 12.5 }}>
                  Show {Math.min(SHOW_RULES, shown.length - limit).toLocaleString()} more
                </SecondaryButton>
              </div>
            )}
          </>
        )}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '14px 24px 0' }}>
        <label htmlFor="od-rules-custom" style={{ fontSize: 12.5, fontWeight: 600 }}>
          Rule selectors
        </label>
        <input
          id="od-rules-custom"
          value={custom}
          onChange={(e) => {
            setCustom(e.target.value);
            onCustom(e.target.value);
          }}
          placeholder="pmd:ApexDoc eslint:(Security,Performance):1"
          spellCheck={false}
          autoComplete="off"
          style={{ ...fieldStyle(t), fontFamily: t.mono, fontSize: 12.5 }}
        />
        <span style={{ fontSize: 12, color: badCustom ? undefined : t.text2 }}>
          {badCustom ? `“${badCustom}” isn’t a rule selector: use letters, numbers and : ( ) , . - _ @ /` : 'Code Analyzer’s own syntax: engine, rule, category or severity, joined with colons. Separate several with spaces.'}
        </span>
      </div>
      <Footer>
        <SecondaryButton
          onClick={() => {
            setCustom('');
            onReset();
          }}
          disabled={!selection.picked.length && !Object.keys(overrides).length && !selection.custom.trim()}
          style={{ marginRight: 'auto' }}
        >
          Reset changes
        </SecondaryButton>
        <PrimaryButton onClick={onClose}>Done</PrimaryButton>
      </Footer>
    </Modal>
  );
}

function RuleRow({ r, runs, locked, lockedWhy, changed, severity, canRate, onToggle, onSeverity }: { r: RuleInfo; runs: boolean; locked: boolean; lockedWhy: string; changed: boolean; severity: Severity; canRate: boolean; onToggle: () => void; onSeverity: (n: Severity) => void }) {
  const { t, tone } = useUi();
  const { act } = useStore();
  const id = `od-rule-${r.engine}-${r.name}`.replace(/[^A-Za-z0-9_-]/g, '_');
  const [, , dot] = tone(severityTone(severity));
  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '9px 12px', borderBottom: `1px solid ${t.divider}`, opacity: runs ? 1 : 0.72 }}>
      <input id={id} type="checkbox" checked={runs} disabled={locked} title={locked ? lockedWhy : undefined} onChange={onToggle} style={{ flex: '0 0 auto', margin: '2px 0 0', width: 15, height: 15, accentColor: t.accent }} />
      <label htmlFor={id} style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
        <span style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
          <strong style={{ fontSize: 12.5, fontWeight: 600, overflowWrap: 'anywhere' }}>{r.name}</strong>
          <span style={{ display: 'inline-flex', alignItems: 'center', height: 18, padding: '0 6px', borderRadius: 5, background: t.chipBg, fontSize: 11, color: t.text2 }}>{engineInfo(r.engine)?.label ?? r.engine}</span>
          {changed && <span style={{ fontSize: 11, fontWeight: 600, color: t.accentText }}>Changed</span>}
        </span>
        {r.description && <span style={{ fontSize: 12, lineHeight: 1.4, color: t.text2, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{r.description}</span>}
        {r.tags.length > 0 && (
          <span style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {r.tags.slice(0, 6).map((x) => (
              <span key={x} style={{ fontSize: 11, color: t.text2 }}>
                #{tagLabel(x).replace(/\s/g, '')}
              </span>
            ))}
          </span>
        )}
      </label>
      {r.resources[0] && (
        <IconButton label={`About ${r.name}`} title="Documentation" onClick={() => act.openUrl(r.resources[0])} style={{ flex: '0 0 auto', width: 26, height: 26 }}>
          <ExternalLink size={13} strokeWidth={2} />
        </IconButton>
      )}
      <label style={{ position: 'relative', flex: '0 0 auto', display: 'inline-flex', alignItems: 'center' }}>
        <span style={{ position: 'absolute', left: 9, width: 7, height: 7, borderRadius: '50%', background: dot, pointerEvents: 'none' }} />
        <select
          aria-label={`Severity of ${r.name}`}
          value={severity}
          disabled={!canRate}
          onChange={(e) => onSeverity(Number(e.target.value) as Severity)}
          style={{ appearance: 'none', WebkitAppearance: 'none', width: 104, height: 26, padding: '0 8px 0 22px', borderRadius: t.btnRadius, border: t.fieldBorder, background: t.fieldBg, color: severity !== r.severity ? t.accentText : t.text, fontWeight: severity !== r.severity ? 600 : 400, fontSize: 12, fontFamily: 'inherit' }}
        >
          {SEVERITIES.map((x) => (
            <option key={x.n} value={x.n}>
              {x.label}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Engine options
// ---------------------------------------------------------------------------

function Field({ id, label, hint, children }: { id?: string; label: string; hint?: ReactNode; children: ReactNode }) {
  const { t } = useUi();
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}>
      <label htmlFor={id} style={{ fontSize: 12.5, fontWeight: 600 }}>
        {label}
      </label>
      {children}
      {hint && <span style={{ fontSize: 12, lineHeight: 1.4, color: t.text2 }}>{hint}</span>}
    </div>
  );
}

function Text({ id, value, onChange, placeholder, mono, width }: { id: string; value: string; onChange: (v: string) => void; placeholder?: string; mono?: boolean; width?: number }) {
  const { t } = useUi();
  return <input id={id} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} spellCheck={false} autoComplete="off" style={{ ...fieldStyle(t), width, fontFamily: mono ? t.mono : undefined, fontSize: mono ? 12.5 : 13 }} />;
}

function Lines({ id, value, onChange, placeholder }: { id: string; value: string[]; onChange: (v: string[]) => void; placeholder: string }) {
  const { t } = useUi();
  const [text, setText] = useState(value.join('\n'));
  return (
    <textarea
      id={id}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        onChange(e.target.value.split('\n'));
      }}
      placeholder={placeholder}
      spellCheck={false}
      rows={3}
      style={{ ...fieldStyle(t), height: 'auto', minHeight: 64, padding: '7px 10px', fontFamily: t.mono, fontSize: 12, lineHeight: 1.5, resize: 'vertical' }}
    />
  );
}

function Group({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  const { t } = useUi();
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingTop: 14, borderTop: `1px solid ${t.divider}` }}>
      <div>
        <h3 style={{ margin: 0, fontSize: 13, fontWeight: 700 }}>{title}</h3>
        {hint && <span style={{ fontSize: 12, color: t.text2 }}>{hint}</span>}
      </div>
      {children}
    </section>
  );
}

/** File extensions per language, with Code Analyzer's own as placeholders. */
function Extensions({ engine, value, onChange }: { engine: 'pmd' | 'cpd' | 'eslint'; value: Record<string, string>; onChange: (v: Record<string, string>) => void }) {
  const { t } = useUi();
  const defaults = DEFAULT_EXTENSIONS[engine];
  return (
    <Group title="File extensions" hint="Leave a language empty to keep Code Analyzer’s own.">
      <div style={{ display: 'grid', gridTemplateColumns: 'max-content minmax(0, 1fr)', alignItems: 'center', gap: '6px 12px' }}>
        {Object.keys(defaults).map((lang) => (
          <div key={lang} style={{ display: 'contents' }}>
            <label htmlFor={`od-ext-${engine}-${lang}`} style={{ fontSize: 12.5, color: t.text }}>
              {LANGUAGE_LABEL[lang] ?? lang}
            </label>
            <Text id={`od-ext-${engine}-${lang}`} value={value[lang] ?? ''} onChange={(v) => onChange({ ...value, [lang]: v })} placeholder={defaults[lang] || 'None'} mono />
          </div>
        ))}
      </div>
    </Group>
  );
}

const ENGINE_DOCS = 'https://developer.salesforce.com/docs/platform/salesforce-code-analyzer/guide/engines.html';

export function EngineOptionsDialog({ engine, options, useYml, configFile, onSave, onClose }: { engine: EngineKey; options: EngineOptions; useYml: boolean; configFile: string | null; onSave: (o: EngineOptions) => void; onClose: () => void }) {
  const { t } = useUi();
  const { act } = useStore();
  const [draft, setDraft] = useState<EngineOptions>(() => structuredClone(options));
  const info = engineInfo(engine);
  const problem = optionsProblem(engine, draft);
  const set = <K extends keyof EngineOptions>(k: K, patch: Partial<EngineOptions[K]>) => setDraft((d) => ({ ...d, [k]: { ...d[k], ...patch } }));
  const id = (x: string) => `od-opt-${engine}-${x}`;
  const isDefault = JSON.stringify((draft as unknown as Record<string, unknown>)[engine]) === JSON.stringify((DEFAULT_OPTIONS as unknown as Record<string, unknown>)[engine]);

  let body: ReactNode = null;
  if (engine === 'pmd' || engine === 'cpd' || engine === 'sfge') {
    const java = engine === 'pmd' ? draft.pmd.javaCommand : engine === 'cpd' ? draft.cpd.javaCommand : draft.sfge.javaCommand;
    body = (
      <>
        <Field id={id('java')} label="Java" hint="The java command or its full path. Empty uses Java from your PATH or JAVA_HOME.">
          <Text id={id('java')} value={java} onChange={(v) => set(engine, { javaCommand: v })} placeholder="java" mono />
        </Field>
        {engine === 'pmd' && (
          <>
            <Field id={id('rulesets')} label="Custom rulesets" hint="PMD ruleset XML files, one per line. Paths start at the project folder.">
              <Lines id={id('rulesets')} value={draft.pmd.customRulesets} onChange={(v) => set('pmd', { customRulesets: v })} placeholder="config/pmd/my-rules.xml" />
            </Field>
            <Field id={id('classpath')} label="Java classpath" hint="Jar files or folders with the Java classes your custom rules need, one per line.">
              <Lines id={id('classpath')} value={draft.pmd.javaClasspathEntries} onChange={(v) => set('pmd', { javaClasspathEntries: v })} placeholder="config/pmd/rules.jar" />
            </Field>
            <Extensions engine="pmd" value={draft.pmd.fileExtensions} onChange={(v) => set('pmd', { fileExtensions: v })} />
          </>
        )}
        {engine === 'cpd' && (
          <>
            <Group title="Minimum tokens" hint="How long a repeated block must be before it counts. Code Analyzer uses 100.">
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 8 }}>
                {Object.keys(DEFAULT_EXTENSIONS.cpd).map((lang) => (
                  <Field key={lang} id={id(`tok-${lang}`)} label={LANGUAGE_LABEL[lang] ?? lang}>
                    <input id={id(`tok-${lang}`)} inputMode="numeric" value={draft.cpd.minimumTokens[lang] ?? ''} onChange={(e) => set('cpd', { minimumTokens: { ...draft.cpd.minimumTokens, [lang]: e.target.value.replace(/[^\d]/g, '') } })} placeholder="100" style={{ ...fieldStyle(t), width: '100%' }} />
                  </Field>
                ))}
              </div>
            </Group>
            <Switch on={draft.cpd.skipDuplicateFiles} onClick={() => set('cpd', { skipDuplicateFiles: !draft.cpd.skipDuplicateFiles })} title="Skip duplicate files" hint="Ignore files with the same name and size, like copies of a library" />
            <Extensions engine="cpd" value={draft.cpd.fileExtensions} onChange={(v) => set('cpd', { fileExtensions: v })} />
          </>
        )}
        {engine === 'sfge' && (
          <>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))', gap: 12 }}>
              <Field id={id('heap')} label="Memory" hint="Like 4g or 2048m">
                <Text id={id('heap')} value={draft.sfge.javaMaxHeapSize} onChange={(v) => set('sfge', { javaMaxHeapSize: v })} placeholder="Java’s default" />
              </Field>
              <Field id={id('threads')} label="Threads" hint="Paths followed at once">
                <input id={id('threads')} inputMode="numeric" value={draft.sfge.javaThreadCount} onChange={(e) => set('sfge', { javaThreadCount: e.target.value.replace(/[^\d]/g, '') })} placeholder="4" style={fieldStyle(t)} />
              </Field>
              <Field id={id('timeout')} label="Path timeout (seconds)" hint="Per path">
                <input id={id('timeout')} inputMode="numeric" value={draft.sfge.javaThreadTimeout} onChange={(e) => set('sfge', { javaThreadTimeout: e.target.value.replace(/[^\d]/g, '') })} placeholder="900" style={fieldStyle(t)} />
              </Field>
            </div>
            <Switch on={draft.sfge.limitReached} onClick={() => set('sfge', { limitReached: !draft.sfge.limitReached })} title="Report paths it couldn’t finish" hint="A violation for each path too complex to follow to the end" />
          </>
        )}
      </>
    );
  } else if (engine === 'eslint') {
    const es = draft.eslint;
    body = (
      <>
        <Field id={id('config')} label="ESLint config file" hint="Your own ESLint configuration, used with the base configurations below. The path starts at the project folder.">
          <Text id={id('config')} value={es.eslintConfigFile} onChange={(v) => set('eslint', { eslintConfigFile: v })} placeholder="eslint.config.js" mono />
        </Field>
        <Field id={id('ignore')} label="ESLint ignore file" hint="Only for a legacy .eslintrc setup.">
          <Text id={id('ignore')} value={es.eslintIgnoreFile} onChange={(v) => set('eslint', { eslintIgnoreFile: v })} placeholder=".eslintignore" mono />
        </Field>
        <Switch on={es.autoDiscoverEslintConfig} onClick={() => set('eslint', { autoDiscoverEslintConfig: !es.autoDiscoverEslintConfig })} title="Find the project’s ESLint config" hint="Use the eslint.config.js in the project folder, if there is one" />
        <Group title="Base configurations" hint="Salesforce’s rule sets that ESLint starts from.">
          <div style={{ display: 'flex', flexDirection: 'column', marginTop: -6 }}>
            <Switch on={es.javascriptBase} onClick={() => set('eslint', { javascriptBase: !es.javascriptBase })} title="JavaScript" hint="ESLint’s recommended rules" />
            <Switch on={es.lwcBase} onClick={() => set('eslint', { lwcBase: !es.lwcBase })} title="Lightning web components" hint="Rules for LWC, from @salesforce/eslint-config-lwc" />
            <Switch on={es.sldsBase} onClick={() => set('eslint', { sldsBase: !es.sldsBase })} title="SLDS" hint="Lightning Design System rules for HTML and CSS" />
            <Switch on={es.typescriptBase} onClick={() => set('eslint', { typescriptBase: !es.typescriptBase })} title="TypeScript" hint="typescript-eslint’s recommended rules" />
            <Switch on={es.reactBase} onClick={() => set('eslint', { reactBase: !es.reactBase })} title="React" hint="Rules for React components" />
          </div>
        </Group>
        <Extensions engine="eslint" value={es.fileExtensions} onChange={(v) => set('eslint', { fileExtensions: v })} />
      </>
    );
  } else if (engine === 'flow') {
    body = (
      <Field id={id('python')} label="Python" hint="The python command or its full path, for Python 3.10 or later. Empty uses Python from your PATH.">
        <Text id={id('python')} value={draft.flow.pythonCommand} onChange={(v) => set('flow', { pythonCommand: v })} placeholder="python3" mono />
      </Field>
    );
  } else if (engine === 'apexguru') {
    body = (
      <Field id={id('timeout')} label="Timeout (seconds)" hint="How long to wait for ApexGuru’s answer, from 10 to 3,600 seconds.">
        <input id={id('timeout')} inputMode="numeric" value={draft.apexguru.apiTimeout} onChange={(e) => set('apexguru', { apiTimeout: e.target.value.replace(/[^\d]/g, '') })} placeholder="Default" style={{ ...fieldStyle(t), width: 160 }} />
      </Field>
    );
  } else if (engine === 'regex') {
    body = <RegexRules rules={draft.regex.customRules} onChange={(customRules) => set('regex', { customRules })} />;
  }

  return (
    <Modal onClose={onClose} labelledBy="od-opt-title" width={engine === 'regex' ? 680 : 600}>
      <DialogHead
        id="od-opt-title"
        title={`${info?.label ?? engine} options`}
        onClose={onClose}
        sub={
          <>
            {info?.about}{' '}
            <button type="button" onClick={() => act.openUrl(ENGINE_DOCS)} style={{ padding: 0, border: 0, background: 'transparent', color: t.accentText, fontSize: 12.5 }}>
              Engine docs
            </button>
          </>
        }
      />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14, padding: '0 24px' }}>
        {useYml && <Note>sfDesk uses these only while the project’s {configFile} is off. Turn it off under Project to use them.</Note>}
        {body}
      </div>
      <Footer>
        <SecondaryButton onClick={() => setDraft((d) => ({ ...d, [engine]: structuredClone((DEFAULT_OPTIONS as unknown as Record<string, unknown>)[engine]) }))} disabled={isDefault} style={{ marginRight: 'auto' }}>
          Reset to defaults
        </SecondaryButton>
        {problem && (
          <span role="alert" style={{ alignSelf: 'center', maxWidth: 240, fontSize: 12, lineHeight: 1.35, color: t.danger }}>
            {problem}
          </span>
        )}
        <SecondaryButton onClick={onClose}>Cancel</SecondaryButton>
        <PrimaryButton onClick={() => onSave(draft)} disabled={!!problem}>
          Save
        </PrimaryButton>
      </Footer>
    </Modal>
  );
}

function RegexRules({ rules, onChange }: { rules: RegexRuleForm[]; onChange: (r: RegexRuleForm[]) => void }) {
  const { t, tone } = useUi();
  const set = (i: number, patch: Partial<RegexRuleForm>) => onChange(rules.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <span style={{ fontSize: 12.5, lineHeight: 1.45, color: t.text2 }}>Your own rules: a pattern to look for in files with the extensions you give. Regex’s built-in rules keep running too.</span>
      {rules.map((r, i) => {
        const fid = (x: string) => `od-rx-${i}-${x}`;
        return (
          <div key={i} style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 12, borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, background: t.fieldBg }}>
            <div style={{ display: 'flex', alignItems: 'flex-end', gap: 10 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <Field id={fid('name')} label="Name">
                  <Text id={fid('name')} value={r.name} onChange={(v) => set(i, { name: v })} placeholder="NoHardcodedIds" mono />
                </Field>
              </div>
              <Field id={fid('sev')} label="Severity">
                <select id={fid('sev')} value={r.severity} onChange={(e) => set(i, { severity: Number(e.target.value) as Severity })} style={{ ...fieldStyle(t), width: 130, color: tone(severityTone(r.severity))[1], fontWeight: 600 }}>
                  {SEVERITIES.map((x) => (
                    <option key={x.n} value={x.n}>
                      {x.label}
                    </option>
                  ))}
                </select>
              </Field>
              <IconButton label={`Remove ${r.name || 'this rule'}`} onClick={() => onChange(rules.filter((_, j) => j !== i))} style={{ flex: '0 0 auto', width: 32, height: 32 }}>
                <Trash2 size={14} strokeWidth={2} />
              </IconButton>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 }}>
              <Field id={fid('rx')} label="Pattern" hint="A JavaScript regular expression, like /TODO/gi">
                <Text id={fid('rx')} value={r.regex} onChange={(v) => set(i, { regex: v })} placeholder="/[a-zA-Z0-9]{5}0[a-zA-Z0-9]{9}/g" mono />
              </Field>
              <Field id={fid('ig')} label="Unless it matches" hint="Optional, like /Test/">
                <Text id={fid('ig')} value={r.regexIgnore} onChange={(v) => set(i, { regexIgnore: v })} placeholder="/@IsTest/" mono />
              </Field>
            </div>
            <Field id={fid('ext')} label="File extensions">
              <Text id={fid('ext')} value={r.fileExtensions} onChange={(v) => set(i, { fileExtensions: v })} placeholder=".cls, .trigger" mono />
            </Field>
            <Field id={fid('desc')} label="What it looks for">
              <Text id={fid('desc')} value={r.description} onChange={(v) => set(i, { description: v })} placeholder="Record IDs written into the code" />
            </Field>
            <Field id={fid('msg')} label="Message" hint="What a violation says. Empty uses the description.">
              <Text id={fid('msg')} value={r.violationMessage} onChange={(v) => set(i, { violationMessage: v })} placeholder="Query the record instead of using its ID" />
            </Field>
          </div>
        );
      })}
      <SecondaryButton onClick={() => onChange([...rules, { ...NEW_REGEX_RULE }])} style={{ alignSelf: 'flex-start' }}>
        <Plus size={14} strokeWidth={2.2} aria-hidden />
        Add rule
      </SecondaryButton>
    </div>
  );
}
