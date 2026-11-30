import { TriangleAlert } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import { KINDS, slug } from '../lib/orgs';
import type { Org } from '../lib/types';
import { addInstanceUrl, cmd, useStore, type AddEnv } from '../state/store';
import { useUi } from '../theme/theme';
import { CmdLine, PrimaryButton, SecondaryButton, Spinner, fieldStyle } from './ui';

function Modal({ children, onClose, labelledBy }: { children: ReactNode; onClose: () => void; labelledBy: string }) {
  const { t } = useUi();
  const box = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeRef.current();
    };
    window.addEventListener('keydown', onKey);
    box.current?.querySelector<HTMLElement>('button[role="radio"][aria-checked="true"], input, button:not([disabled])')?.focus();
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
          width: 520,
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

function Footer({ children }: { children: ReactNode }) {
  const { t } = useUi();
  return <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16, padding: '16px 24px', background: t.dlgFoot, borderTop: t.dlgFootBorder }}>{children}</div>;
}

function Note({ children }: { children: ReactNode }) {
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
          if (s.addPhase === 'form') act.startLogin();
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
              Continue in browser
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
  const liveScratch = list.filter((o) => o.kind === 'scratch' && o.status !== 'expired');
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
