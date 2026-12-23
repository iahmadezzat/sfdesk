import { ArrowUpRight, Bug, Download, FileJson, Lightbulb, Plus, TriangleAlert, X } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { formatDay, isLiveScratch, KINDS, plural, scratchDeleteBlock, slug } from '../lib/orgs';
import { buildDefinition, chosen, EDITIONS, FEATURES, settingsCount, type EditionKey, type ScratchFile } from '../lib/scratch';
import type { Org } from '../lib/types';
import { addInstanceUrl, cmd, devHubs, useStore, type AddEnv } from '../state/store';
import { useUi } from '../theme/theme';
import { AppIcon, CloseButton, CmdLine, IconButton, PrimaryButton, SecondaryButton, Spinner, fieldStyle, srOnly } from './ui';
import { GithubIcon } from './icons';

export function Modal({ children, onClose, labelledBy, width = 520 }: { children: ReactNode; onClose: () => void; labelledBy: string; width?: number }) {
  const { t } = useUi();
  const box = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeRef.current();
    };
    window.addEventListener('keydown', onKey);
    box.current?.querySelector<HTMLElement>('button[role="radio"][aria-checked="true"], input:not([tabindex="-1"]), select, button:not([disabled])')?.focus();
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div style={{ position: 'absolute', inset: 0, zIndex: 10, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, background: t.scrim }}>
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        style={{
          width,
          maxWidth: '100%',
          maxHeight: '100%',
          overflow: 'auto',
          boxSizing: 'border-box',
          display: 'flex',
          flexDirection: 'column',
          borderRadius: t.dlgRadius,
          background: t.dlgBg,
          border: t.dlgBorder,
          boxShadow: t.dlgShadow,
          backdropFilter: t.glassBlur,
          WebkitBackdropFilter: t.glassBlur,
          color: t.text,
          animation: 'od-in 0.2s ease-out',
        }}
      >
        {children}
      </div>
    </div>
  );
}

export function Footer({ children }: { children: ReactNode }) {
  const { t } = useUi();
  // Stays at the bottom of a tall dialog so its buttons are always in reach.
  return (
    <div style={{ position: 'sticky', bottom: 0, zIndex: 1, display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16, padding: '16px 24px', background: t.dlgFootSticky, borderTop: t.dlgFootBorder }}>
      {children}
    </div>
  );
}

export function Note({ children }: { children: ReactNode }) {
  const { t } = useUi();
  return (
    <div role="note" style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: '10px 12px', borderRadius: t.bannerRadius, background: t.bannerBg, border: t.bannerBorder, fontSize: 12.5 }}>
      <span aria-hidden style={{ display: 'inline-flex', color: t.bannerIcon, marginTop: 1 }}>
        <TriangleAlert size={15} strokeWidth={2} />
      </span>
      <span style={{ overflowWrap: 'anywhere' }}>{children}</span>
    </div>
  );
}

export function AddDialog() {
  const { s, act } = useStore();
  const { t, choice } = useUi();
  const close = () => act.closeDialog();
  const flex = t.dlgBtnFlex;
  const url = addInstanceUrl(s.addEnv, s.addDomain);
  const alias = slug(s.addAlias) || null;
  const host = url.replace(/^https:\/\//, '') || 'your My Domain';
  // An earlier sign-in still holds the port: Continue stops it first.
  const stop = s.addStop && !!s.addError;
  const envs: { key: AddEnv; title: string; desc: string }[] = [
    { key: 'prod', title: 'Production or Developer Edition', desc: 'login.salesforce.com' },
    { key: 'sandbox', title: 'Sandbox', desc: 'test.salesforce.com' },
    { key: 'custom', title: 'My Domain URL', desc: 'For orgs that use their own sign-in address' },
  ];

  return (
    <Modal onClose={close} labelledBy="od-dlg-title">
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (s.addPhase === 'form') act.startLogin(stop);
        }}
      >
        <div style={{ padding: '22px 24px 4px', display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div>
            <h2 id="od-dlg-title" style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
              Add a connection
            </h2>
            <p style={{ margin: '4px 0 0', fontSize: 13, color: t.text2 }}>Your password goes only to Salesforce. sfDesk never sees or stores it.</p>
          </div>

          {s.addPhase === 'form' && (
            <>
              <div role="radiogroup" aria-label="Where do you sign in?" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <span style={{ fontSize: 12.5, fontWeight: 600 }}>Where do you sign in?</span>
                {envs.map((e) => {
                  const on = s.addEnv === e.key;
                  const c = choice(on);
                  return (
                    <button
                      key={e.key}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      onClick={() => act.set({ addEnv: e.key, addError: null })}
                      style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '11px 12px', borderRadius: t.cardRadius, border: c.border, background: c.background, color: t.text, textAlign: 'left' }}
                    >
                      <span aria-hidden style={{ flex: '0 0 auto', width: 18, height: 18, boxSizing: 'border-box', borderRadius: '50%', border: c.radioBorder, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
                        <span style={{ width: 8, height: 8, borderRadius: '50%', background: c.radioDot }} />
                      </span>
                      <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                        <span style={{ fontSize: 13.5, fontWeight: 600 }}>{e.title}</span>
                        <span style={{ fontSize: 12, color: t.text2, overflowWrap: 'anywhere' }}>{e.desc}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
              {s.addEnv === 'custom' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <label htmlFor="od-domain" style={{ fontSize: 12.5, fontWeight: 600 }}>
                    My Domain URL
                  </label>
                  <input
                    id="od-domain"
                    type="text"
                    inputMode="url"
                    autoCapitalize="off"
                    value={s.addDomain}
                    spellCheck={false}
                    onChange={(e) => act.set({ addDomain: e.target.value, addError: null })}
                    placeholder="https://yourcompany.my.salesforce.com"
                    style={fieldStyle(t)}
                  />
                </div>
              )}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label htmlFor="od-new-alias" style={{ fontSize: 12.5, fontWeight: 600 }}>
                  Name this connection
                </label>
                <input id="od-new-alias" type="text" value={s.addAlias} spellCheck={false} onChange={(e) => act.set({ addAlias: e.target.value })} placeholder="e.g. acme-uat" style={fieldStyle(t)} />
                <span style={{ fontSize: 12, color: t.text2 }}>
                  {s.addAlias && alias !== s.addAlias.trim() ? `It will be saved as ${alias ?? '(no name)'}. ` : ''}This becomes the alias you can use in sf commands.
                </span>
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                <input type="checkbox" checked={s.addDefault} onChange={() => act.set({ addDefault: !s.addDefault })} style={{ width: 15, height: 15, margin: 0, accentColor: t.accent }} />
                Also make it the default org for sf in Terminal
              </label>
              {s.addError && <Note>{s.addError}</Note>}
              {s.settings.showCommands && <CmdLine>{cmd.login(url || 'https://yourcompany.my.salesforce.com', alias ?? '<name>', s.addDefault)}</CmdLine>}
            </>
          )}

          {s.addPhase === 'waiting' && (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12, padding: '14px 0 6px', textAlign: 'center' }}>
              <Spinner size={28} width={3} color={t.accent} />
              <strong style={{ fontSize: 15 }}>Finish signing in in your browser</strong>
              <span style={{ maxWidth: 380, fontSize: 13, color: t.text2 }}>We opened {host}. Sign in, then choose Allow. This window updates on its own.</span>
              {s.settings.showCommands && <CmdLine label={null}>{cmd.login(url, alias, s.addDefault)}</CmdLine>}
            </div>
          )}
        </div>
        <Footer>
          <SecondaryButton onClick={close} style={{ flex }}>
            Cancel
          </SecondaryButton>
          {s.addPhase === 'form' && (
            <PrimaryButton type="submit" style={{ flex }}>
              {stop ? 'Stop it and continue' : 'Continue in browser'}
            </PrimaryButton>
          )}
        </Footer>
      </form>
    </Modal>
  );
}

export function RemoveDialog() {
  const { s, act } = useStore();
  const { t } = useUi();
  const list = s.removeTargets.map((u) => s.orgs.find((o) => o.username === u)).filter((o): o is Org => !!o);
  const close = () => !s.removing && act.set({ dialog: null });
  const liveScratch = list.filter(isLiveScratch);
  const flex = t.dlgBtnFlex;
  const one = list.length === 1;
  return (
    <Modal onClose={close} labelledBy="od-dlg-title">
      <div style={{ padding: '22px 24px 4px', display: 'flex', flexDirection: 'column', gap: 14 }}>
        <h2 id="od-dlg-title" style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
          {one ? `Remove ${list[0].name}?` : `Remove ${list.length} connections?`}
        </h2>
        <p style={{ margin: 0, fontSize: 13, color: t.text2 }}>This signs you out on this computer only. The orgs themselves are not deleted, and you can add them again any time.</p>
        <div style={{ maxHeight: 170, overflow: 'auto', padding: '2px 12px', borderRadius: t.cardRadius, background: t.fieldBg, border: t.fieldBorder }}>
          {list.map((o, i) => (
            <div key={o.username} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '8px 0', fontSize: 13, borderBottom: i < list.length - 1 ? `1px solid ${t.divider}` : 0 }}>
              <span style={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{o.name}</span>
              <span style={{ color: t.text2, flex: '0 0 auto' }}>{KINDS[o.kind].label}</span>
            </div>
          ))}
        </div>
        {liveScratch.length > 0 && (
          <Note>
            {liveScratch.length === 1 ? `${liveScratch[0].name} is a scratch org that is still active.` : `${liveScratch.length} of these are active scratch orgs.`} Unless you have set a password for it, you
            cannot sign back in after removing it.
            {liveScratch.length === list.length && (
              <>
                {' '}
                <button type="button" onClick={() => act.askDeleteScratch(s.removeTargets)} disabled={s.removing} style={{ padding: 0, border: 0, background: 'transparent', color: t.accentText, fontSize: 'inherit', fontWeight: 600 }}>
                  Delete the {one ? 'org' : 'orgs'} instead…
                </button>
              </>
            )}
          </Note>
        )}
        {s.settings.showCommands && list.length > 0 && (
          <CmdLine>
            {cmd.logout(list[0])}
            {list.length > 1 ? `   (+${list.length - 1} more, one per org)` : ''}
          </CmdLine>
        )}
      </div>
      <Footer>
        <SecondaryButton onClick={close} disabled={s.removing} style={{ flex }}>
          Cancel
        </SecondaryButton>
        <PrimaryButton danger onClick={() => act.doRemove()} disabled={s.removing || !list.length} style={{ flex }}>
          {s.removing && <Spinner size={12} />}
          {one ? 'Remove' : `Remove ${list.length}`}
        </PrimaryButton>
      </Footer>
    </Modal>
  );
}

/** Deletes scratch orgs themselves, not only their connections. */
export function DeleteScratchDialog() {
  const { s, act } = useStore();
  const { t } = useUi();
  /** The org being deleted now. */
  const [now, setNow] = useState<Org | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const list = s.removeTargets.map((u) => s.orgs.find((o) => o.username === u)).filter((o): o is Org => !!o && isLiveScratch(o));
  const rows = list.map((o) => ({ o, block: scratchDeleteBlock(o, s.orgs) }));
  const ready = rows.filter((r) => !r.block).map((r) => r.o);
  const one = list.length === 1;
  const close = () => !now && act.set({ dialog: null });
  const run = async () => {
    setErrors([]);
    setNow(ready[0]);
    const left = await act.deleteScratch(ready, setNow);
    setNow(null);
    // What couldn't be deleted stays here, with the reason.
    if (left.length) setErrors(left);
    else act.set({ dialog: null });
  };
  const flex = t.dlgBtnFlex;
  return (
    <Modal onClose={close} labelledBy="od-dlg-title">
      <div style={{ padding: '22px 24px 4px', display: 'flex', flexDirection: 'column', gap: 14 }}>
        <h2 id="od-dlg-title" style={{ margin: 0, fontSize: 18, fontWeight: 700, overflowWrap: 'anywhere' }}>
          {one ? `Delete ${list[0].name}?` : `Delete ${list.length} scratch orgs?`}
        </h2>
        <p style={{ margin: 0, fontSize: 13, color: t.text2 }}>
          Salesforce deletes {one ? 'this scratch org' : 'these scratch orgs'} and everything in {one ? 'it' : 'them'}, and {one ? 'its connection goes' : 'their connections go'} from this computer.
        </p>
        <div style={{ maxHeight: 200, overflow: 'auto', padding: '2px 12px', borderRadius: t.cardRadius, background: t.fieldBg, border: t.fieldBorder }}>
          {rows.map(({ o, block }, i) => (
            <div key={o.username} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '8px 0', fontSize: 13, borderBottom: i < rows.length - 1 ? `1px solid ${t.divider}` : 0 }}>
              <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                <span style={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{o.name}</span>
                {o.name !== o.username && <span style={{ fontSize: 12, color: t.text2, overflowWrap: 'anywhere' }}>{o.username}</span>}
                {block && <span style={{ fontSize: 12, color: t.danger, overflowWrap: 'anywhere' }}>Can’t be deleted here. {block}</span>}
              </span>
              <span style={{ color: t.text2, flex: '0 0 auto' }}>{o.expirationDate ? `Expires ${formatDay(o.expirationDate)}` : ''}</span>
            </div>
          ))}
        </div>
        {ready.length > 0 && <Note>This can’t be undone. Retrieve anything you want to keep first.</Note>}
        {s.settings.showCommands && ready.length > 0 && (
          <CmdLine>
            {cmd.deleteScratch(ready[0].username)}
            {ready.length > 1 ? `   (+${ready.length - 1} more, one per org)` : ''}
          </CmdLine>
        )}
        {errors.length > 0 && (
          <div role="alert" style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12.5, color: t.danger, overflowWrap: 'anywhere' }}>
            {errors.map((e) => (
              <span key={e}>Couldn’t delete {e}</span>
            ))}
          </div>
        )}
      </div>
      <Footer>
        <SecondaryButton onClick={close} disabled={!!now} style={{ flex }}>
          Cancel
        </SecondaryButton>
        <PrimaryButton danger onClick={run} disabled={!!now || !ready.length} style={{ flex }}>
          {now && <Spinner size={12} />}
          {now ? `Deleting ${now.name}…` : one || ready.length < 2 ? 'Delete scratch org' : `Delete ${ready.length} scratch orgs`}
        </PrimaryButton>
      </Footer>
    </Modal>
  );
}

export function Field({ id, label, children, hint }: { id: string; label: string; children: ReactNode; hint?: ReactNode }) {
  const { t } = useUi();
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
      <label htmlFor={id} style={{ fontSize: 12.5, fontWeight: 600 }}>
        {label}
      </label>
      {children}
      {hint && <span style={{ fontSize: 12, color: t.text2 }}>{hint}</span>}
    </div>
  );
}

/** A whole number that can be cleared and typed freely. It settles into range when you leave it. */
export function NumberField({ id, label, value, min, max, width = 70, height, onChange }: { id?: string; label?: string; value: number; min: number; max: number; width?: number; height?: number; onChange: (n: number) => void }) {
  const { t } = useUi();
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const valid = (n: number) => Number.isInteger(n) && n >= min && n <= max;
  return (
    <input
      id={id}
      aria-label={label}
      type="number"
      inputMode="numeric"
      min={min}
      max={max}
      step={1}
      value={draft}
      onChange={(e) => {
        const v = e.target.value;
        setDraft(v);
        if (v.trim() !== '' && valid(Number(v))) onChange(Number(v));
      }}
      onBlur={() => {
        const n = Math.round(Number(draft));
        const next = draft.trim() === '' || !Number.isFinite(n) ? value : Math.min(max, Math.max(min, n));
        setDraft(String(next));
        if (next !== value) onChange(next);
      }}
      style={{ ...fieldStyle(t), width, ...(height ? { height } : {}) }}
    />
  );
}

export function ScratchDialog() {
  const { s, act } = useStore();
  const { t } = useUi();
  const f = s.sc;
  const hubs = devHubs(s.orgs);
  const hub = hubs.find((o) => o.username === f.hub) ?? null;
  const alias = slug(f.alias) || null;
  const creating = f.phase === 'creating';
  const close = () => act.closeDialog();
  const flex = t.dlgBtnFlex;
  const line = cmd.scratch(hub?.target ?? '<dev-hub>', alias, f.days, f.setDefault, f.file?.name ?? null);

  return (
    <Modal onClose={close} labelledBy="od-dlg-title" width={640}>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (!creating) act.createScratch();
        }}
      >
        <div style={{ padding: '22px 24px 4px', display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div>
            <h2 id="od-dlg-title" style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
              New scratch org
            </h2>
            <p style={{ margin: '4px 0 0', fontSize: 13, color: t.text2 }}>A fresh, temporary org made by your Dev Hub. Salesforce deletes it when it expires.</p>
          </div>

          {!creating && !hubs.length && <Note>None of your connections is a Dev Hub. Add your Dev Hub org first, or turn on Dev Hub in its Setup.</Note>}

          {!creating && hubs.length > 0 && (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 150px', gap: 12 }}>
                <Field id="od-sc-hub" label="Dev Hub" hint={hub && hub.status !== 'connected' && hub.status !== 'stale' ? `${hub.name} shows "${hub.statusLabel}". Creating may fail until it is signed in.` : undefined}>
                  <select id="od-sc-hub" value={f.hub} onChange={(e) => act.setScratch({ hub: e.target.value, error: null })} style={fieldStyle(t)}>
                    {hubs.map((o) => (
                      <option key={o.username} value={o.username}>
                        {o.name === o.username ? o.username : `${o.name} (${o.username})`}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field id="od-sc-days" label="Lasts">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <NumberField id="od-sc-days" value={f.days} min={1} max={30} onChange={(days) => act.setScratch({ days })} />
                    <span style={{ fontSize: 13, color: t.text2 }}>days</span>
                  </div>
                </Field>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 12 }}>
                <Field id="od-sc-alias" label="Name this connection" hint={f.alias && alias !== f.alias.trim() ? `It will be saved as ${alias ?? '(no name)'}.` : undefined}>
                  <input id="od-sc-alias" type="text" value={f.alias} spellCheck={false} onChange={(e) => act.setScratch({ alias: e.target.value })} placeholder="e.g. feature-checkout" style={fieldStyle(t)} />
                </Field>
                <Field id="od-sc-edition" label="Edition">
                  <select id="od-sc-edition" value={f.edition} onChange={(e) => act.setScratch({ edition: e.target.value as EditionKey })} style={fieldStyle(t)}>
                    {EDITIONS.map((e) => (
                      <option key={e.key} value={e.key}>
                        {e.label}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>

              <DefinitionFields
                id="od-sc"
                form={f}
                onPatch={(patch) => act.setScratch(patch)}
                onToggle={(name) => act.toggleFeature(name)}
                onNumber={(name, n) => act.setFeatureNumber(name, n)}
                onAddCustom={() => act.addCustomFeature()}
                onFile={(text, name) => act.importScratchFile(text, name)}
              />

              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                <input type="checkbox" checked={f.setDefault} onChange={() => act.setScratch({ setDefault: !f.setDefault })} style={{ width: 15, height: 15, margin: 0, accentColor: t.accent }} />
                Also make it the default org for sf in Terminal
              </label>
              {f.error && <Note>{f.error}</Note>}
              {s.settings.showCommands && (
                <>
                  <CmdLine>{line}</CmdLine>
                  <details style={{ fontSize: 12, color: t.text2 }}>
                    <summary style={{ cursor: 'pointer' }}>Definition file sfDesk will use</summary>
                    <pre style={{ margin: '6px 0 0', padding: '8px 10px', borderRadius: 6, background: t.codeBg, color: t.text, fontFamily: t.mono, fontSize: 11.5, whiteSpace: 'pre-wrap', userSelect: 'text' }}>
                      {JSON.stringify(buildDefinition(f.file, f.edition, f.features), null, 2)}
                    </pre>
                  </details>
                </>
              )}
            </>
          )}

          {creating && (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12, padding: '14px 0 6px', textAlign: 'center' }}>
              <Spinner size={28} width={3} color={t.accent} />
              <strong style={{ fontSize: 15 }}>Creating your scratch org</strong>
              <span style={{ maxWidth: 420, fontSize: 13, color: t.text2 }}>
                {hub?.name ?? 'Your Dev Hub'} is setting it up. This usually takes 2 to 5 minutes, and this window updates on its own.
              </span>
              {s.settings.showCommands && <CmdLine label={null}>{line}</CmdLine>}
            </div>
          )}
        </div>
        <Footer>
          <SecondaryButton onClick={close} style={{ flex }}>
            {creating ? 'Stop waiting' : 'Cancel'}
          </SecondaryButton>
          {!creating && (
            <PrimaryButton type="submit" disabled={!hub} style={{ flex }}>
              Create scratch org
            </PrimaryButton>
          )}
        </Footer>
      </form>
    </Modal>
  );
}

/** What a scratch org definition is made from: the edition, a definition file and features. */
export interface DefinitionForm {
  edition: EditionKey;
  features: string[];
  file: ScratchFile | null;
  /** The feature search. */
  query: string;
  /** A feature typed by name. */
  custom: string;
}

/**
 * The definition file and features of a scratch org form, shared by New scratch org
 * and the pool editor. `onPatch` also sets or clears the form's error.
 */
export function DefinitionFields({
  id,
  form: f,
  onPatch,
  onToggle,
  onNumber,
  onAddCustom,
  onFile,
}: {
  id: string;
  form: DefinitionForm;
  onPatch: (patch: Partial<DefinitionForm> & { error?: string | null }) => void;
  onToggle: (name: string) => void;
  onNumber: (name: string, n: number) => void;
  onAddCustom: () => void;
  onFile: (text: string, name: string) => void;
}) {
  const { t } = useUi();
  const fileInput = useRef<HTMLInputElement>(null);
  const q = f.query.trim().toLowerCase();
  const shown = FEATURES.filter((x) => !q || x.name.toLowerCase().includes(q) || x.desc.toLowerCase().includes(q));
  const sections = [
    { key: 'common', label: 'Most used', items: shown.filter((x) => x.common) },
    { key: 'all', label: 'All other features, A to Z', items: shown.filter((x) => !x.common) },
  ].filter((g) => g.items.length);
  const nSettings = settingsCount(f.file);

  const readFile = (file: File | undefined) => {
    if (!file) return;
    if (file.size > 64 * 1024) {
      onPatch({ error: `${file.name} is too large to be a scratch org definition.` });
      return;
    }
    file.text().then((text) => onFile(text, file.name)).catch(() => onPatch({ error: `Couldn't read ${file.name}.` }));
  };

  return (
    <>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <span style={{ fontSize: 12.5, fontWeight: 600 }}>Definition file</span>
        <input
          ref={fileInput}
          id={`${id}-file`}
          type="file"
          accept=".json,application/json"
          aria-label="Definition file"
          onChange={(e) => {
            readFile(e.target.files?.[0]);
            e.target.value = '';
          }}
          style={srOnly}
          tabIndex={-1}
        />
        {f.file ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 8px 8px 12px', borderRadius: t.cardRadius, background: t.fieldBg, border: t.fieldBorder }}>
            <FileJson size={18} strokeWidth={1.8} aria-hidden style={{ color: t.accentText, flex: '0 0 auto' }} />
            <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0, flex: 1 }}>
              <span style={{ fontSize: 13, fontWeight: 600, overflowWrap: 'anywhere' }}>{f.file.name}</span>
              <span style={{ fontSize: 12, color: t.text2 }}>
                Edition and features below come from the file. {nSettings ? `It also sets ${plural(nSettings, 'org setting', 'org settings')}.` : ''}
              </span>
            </span>
            <SecondaryButton onClick={() => fileInput.current?.click()} style={{ height: 28, fontSize: 12.5 }}>
              Replace
            </SecondaryButton>
            <IconButton label={`Stop using ${f.file.name}`} onClick={() => onPatch({ file: null, features: [], edition: 'developer' })} style={{ width: 28, height: 28 }}>
              <X size={13} strokeWidth={2.2} aria-hidden />
            </IconButton>
          </div>
        ) : (
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
            <SecondaryButton onClick={() => fileInput.current?.click()}>
              <FileJson size={15} strokeWidth={1.9} aria-hidden />
              Import a definition file…
            </SecondaryButton>
            <span style={{ fontSize: 12, color: t.text2 }}>Optional. For example config/project-scratch-def.json from your project.</span>
          </div>
        )}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ fontSize: 12.5, fontWeight: 600, flex: 1 }}>
            Features <span style={{ fontWeight: 500, color: t.text2 }}>{f.features.length ? `· ${f.features.length} chosen` : '· optional'}</span>
          </span>
          <label style={{ display: 'flex', alignItems: 'center', ...fieldStyle(t), width: 220, height: 28 }}>
            <span style={srOnly}>Search features</span>
            <input type="search" value={f.query} onChange={(e) => onPatch({ query: e.target.value })} placeholder={`Search ${FEATURES.length} features`} spellCheck={false} style={{ flex: 1, minWidth: 0, border: 0, padding: 0, background: 'transparent', color: t.text, fontSize: 12.5, outline: 'none' }} />
          </label>
        </div>
        {f.features.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {f.features.map((n) => (
              <span key={n} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, height: 26, padding: '0 4px 0 10px', borderRadius: 999, background: t.chipBg, color: t.accentText, fontSize: 12, fontWeight: 600 }}>
                {n}
                <button type="button" onClick={() => onToggle(n)} aria-label={`Remove ${n}`} style={{ width: 20, height: 20, padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: 0, borderRadius: 999, background: 'transparent', color: 'inherit' }}>
                  <X size={12} strokeWidth={2.4} aria-hidden />
                </button>
              </span>
            ))}
          </div>
        )}
        <div role="group" aria-label="Features" style={{ maxHeight: 260, overflowY: 'auto', padding: '2px 10px', borderRadius: t.cardRadius, background: t.fieldBg, border: t.fieldBorder }}>
          {sections.map((g) => (
            <div key={g.key}>
              <div style={{ padding: '10px 2px 4px', fontSize: 11.5, fontWeight: 600, color: t.text2 }}>{g.label}</div>
              {g.items.map((x) => {
                const entry = chosen(f.features, x.name);
                return (
                  <div key={x.name} style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 30, padding: '2px 2px' }}>
                    <label title={x.desc || undefined} style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 10, padding: '4px 0', fontSize: 13 }}>
                      <input type="checkbox" checked={!!entry} onChange={() => onToggle(x.name)} style={{ width: 15, height: 15, margin: 0, accentColor: t.accent, flex: '0 0 auto' }} />
                      <span style={{ flex: '0 1 auto', minWidth: 0, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {x.name}
                        {x.number && !entry && <span style={{ fontWeight: 400, color: t.text2 }}>:number</span>}
                      </span>
                      {x.desc && <span style={{ flex: '1 1 0', minWidth: 0, color: t.text2, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{x.desc}</span>}
                    </label>
                    {x.number && entry && (
                      <NumberField label={`${x.name} number`} value={Number(entry.split(':')[1]) || 1} min={1} max={999_999_999} width={86} height={28} onChange={(n) => onNumber(x.name, n)} />
                    )}
                  </div>
                );
              })}
            </div>
          ))}
          {!shown.length && <div style={{ padding: '14px 2px', fontSize: 12.5, color: t.text2 }}>No listed feature matches. You can add it by name below.</div>}
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <label htmlFor={`${id}-custom`} style={srOnly}>
            Add a feature by name
          </label>
          <input
            id={`${id}-custom`}
            type="text"
            value={f.custom}
            spellCheck={false}
            onChange={(e) => onPatch({ custom: e.target.value, error: null })}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                onAddCustom();
              }
            }}
            placeholder="Another feature by name, like MaxCustomLabels:5"
            style={{ ...fieldStyle(t), flex: 1 }}
          />
          <SecondaryButton onClick={onAddCustom} disabled={!f.custom.trim()}>
            <Plus size={14} strokeWidth={2.2} aria-hidden />
            Add
          </SecondaryButton>
        </div>
      </div>
    </>
  );
}

const REPO = 'https://github.com/iahmadezzat/sfdesk';
const AUTHOR_SITE = 'https://ahmadezzat.me';

/** Who made sfDesk, where its code lives, and how to report a problem or ask for a feature. */
export function AboutDialog() {
  const { s, act } = useStore();
  const { t } = useUi();
  const close = () => act.closeDialog();
  const open = (url: string) => act.openUrl(url);
  const links = [
    { url: REPO, Icon: GithubIcon, label: 'Source code', detail: 'github.com/iahmadezzat/sfdesk' },
    { url: `${REPO}/issues/new?template=bug.yml`, Icon: Bug, label: 'Report a problem', detail: 'Tell us what went wrong' },
    { url: `${REPO}/issues/new?template=idea.yml`, Icon: Lightbulb, label: 'Request a feature', detail: 'Suggest something sfDesk should do' },
  ];
  const link = { border: 0, padding: 0, background: 'transparent', color: t.accentText, font: 'inherit', fontWeight: 600, cursor: 'pointer' } as const;
  return (
    <Modal onClose={close} labelledBy="about-title" width={400}>
      <div style={{ position: 'relative', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, padding: '28px 24px 18px', textAlign: 'center' }}>
        <span style={{ position: 'absolute', top: 12, right: 12 }}>
          <CloseButton onClick={close} />
        </span>
        <AppIcon size={72} style={{ borderRadius: 16, boxShadow: '0 10px 24px rgba(0,0,0,0.18)', marginBottom: 10 }} />
        <h2 id="about-title" style={{ margin: 0, fontSize: 20, fontWeight: 700, letterSpacing: '-0.01em' }}>
          sfDesk
        </h2>
        <span style={{ fontSize: 12.5, color: t.text2 }}>
          Version {s.appVersion || '…'}
          {s.cli?.version ? ` · Salesforce CLI ${s.cli.version}` : ''}
        </span>
        <span style={{ marginTop: 6, fontSize: 13, lineHeight: 1.45, color: t.text2 }}>A friendly desktop app for the Salesforce CLI.</span>
        <SecondaryButton
          onClick={() => {
            close();
            act.checkUpdates();
          }}
          style={{ marginTop: 10, height: 28, fontSize: 12.5 }}
        >
          <Download size={13} strokeWidth={2} aria-hidden />
          Check for updates
        </SecondaryButton>
        <span style={{ marginTop: 10, fontSize: 13 }}>
          Made by <strong style={{ fontWeight: 600 }}>Ahmad Ezzat</strong> ·{' '}
          <button type="button" onClick={() => open(AUTHOR_SITE)} style={link}>
            ahmadezzat.me
          </button>
        </span>
      </div>
      <div style={{ margin: '0 16px', display: 'flex', flexDirection: 'column', borderRadius: t.cardRadius, background: t.codeBg, overflow: 'hidden' }}>
        {links.map(({ url, Icon, label, detail }, i) => (
          <button
            key={url}
            type="button"
            className="od-act"
            onClick={() => open(url)}
            style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 12px', border: 0, borderTop: i ? `1px solid ${t.divider}` : 0, borderRadius: 0, background: 'transparent', color: t.text, textAlign: 'left' }}
          >
            <span aria-hidden style={{ flex: '0 0 auto', width: 28, height: 28, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', borderRadius: t.avatarRadius, background: t.chipBg, color: t.text }}>
              <Icon size={15} strokeWidth={2} />
            </span>
            <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
              <span style={{ fontSize: 13, fontWeight: 600 }}>{label}</span>
              <span style={{ fontSize: 11.5, color: t.text2 }}>{detail}</span>
            </span>
            <ArrowUpRight size={14} strokeWidth={2} aria-hidden style={{ color: t.text2 }} />
          </button>
        ))}
      </div>
      <p style={{ margin: 0, padding: '14px 24px 22px', fontSize: 11.5, lineHeight: 1.5, color: t.text2, textAlign: 'center' }}>
        Free and open source under the{' '}
        <button type="button" onClick={() => open(`${REPO}/blob/HEAD/LICENSE`)} style={{ ...link, fontWeight: 500 }}>
          Apache License 2.0
        </button>
        . Built with Tauri, React and the official Salesforce CLI. Icons by Lucide.
        <br />
        Not made by or affiliated with Salesforce. Salesforce and Salesforce CLI are trademarks of Salesforce, Inc.
      </p>
    </Modal>
  );
}
