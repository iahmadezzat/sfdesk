import { Check, TriangleAlert } from 'lucide-react';
import { useStore } from '../state/store';
import { useUi } from '../theme/theme';
import { AppIcon, ErrorDetails, PrimaryButton, SecondaryButton, Spinner, fieldStyle } from './ui';

const OTHER_WAYS = 'https://developer.salesforce.com/tools/salesforcecli';

/** Shown when sfDesk can't find the Salesforce CLI: offers to install it, or to point at it. */
export function FirstRun() {
  const { s, act } = useStore();
  const { t, mac, tone } = useUi();
  const fr = s.firstRun;
  const device = mac ? 'Mac' : 'PC';
  const installer = s.cli?.installer ?? (mac ? 'sf-arm64.pkg' : 'sf-x64.exe');
  const steps = [
    `Download ${installer} from Salesforce`,
    'Check that it is signed by Salesforce',
    mac ? 'Install it (macOS asks for your password)' : 'Install it (Windows asks for permission)',
    'Make sure sf runs',
  ];
  const pct = Math.min(100, s.installStep * 25 + (s.installStep < 4 ? 8 : 0));

  return (
    <div data-tauri-drag-region style={{ flex: '1 1 auto', position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '56px 20px', background: t.contentBg, color: t.text, overflow: 'auto' }}>
      <div style={{ width: 480, maxWidth: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 20, textAlign: 'center', animation: 'od-in 0.25s ease-out' }}>
        <AppIcon size={72} style={{ borderRadius: 16, boxShadow: '0 12px 28px rgba(0,0,0,0.2)' }} />
        <div>
          <h1 style={{ margin: 0, fontSize: 26, lineHeight: 1.2, fontWeight: 700, letterSpacing: '-0.01em' }}>Welcome to sfDesk</h1>
          <p style={{ margin: '8px 0 0', fontSize: 14, lineHeight: 1.45, color: t.text2 }}>
            Work with your Salesforce orgs, data, Apex, logs and packages using buttons instead of commands. Everything runs through the official Salesforce CLI on this {device}.
          </p>
        </div>

        <div style={{ width: '100%', boxSizing: 'border-box', display: 'flex', flexDirection: 'column', gap: 14, padding: 18, borderRadius: t.cardRadius, background: t.codeBg, border: `1px solid ${t.divider}`, textAlign: 'left' }}>
          {fr === 'checking' && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13.5 }}>
              <Spinner size={14} color={t.accent} />
              <span>Looking for the Salesforce CLI on this {device}…</span>
            </div>
          )}

          {(fr === 'missing' || fr === 'locate') && (
            <>
              <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
                <span aria-hidden style={{ flex: '0 0 auto', display: 'inline-flex', marginTop: 1, color: t.bannerIcon }}>
                  <TriangleAlert size={20} strokeWidth={2} />
                </span>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <strong style={{ fontSize: 14 }}>The Salesforce CLI isn't installed yet</strong>
                  <span style={{ fontSize: 13, lineHeight: 1.45, color: t.text2 }}>sfDesk uses it to sign in to orgs and to run every action. It's free from Salesforce and takes about two minutes to install.</span>
                </div>
              </div>
              {s.installError && <span style={{ fontSize: 12.5, color: t.danger, overflowWrap: 'anywhere' }}>{s.installError}</span>}
              {s.installError && s.installDetail && <ErrorDetails>{s.installDetail}</ErrorDetails>}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                <PrimaryButton onClick={() => act.installCli()}>Install Salesforce CLI</PrimaryButton>
                <SecondaryButton onClick={() => act.set({ firstRun: fr === 'locate' ? 'missing' : 'locate', locateError: null })}>It's installed, find it…</SecondaryButton>
              </div>
              {fr === 'locate' && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    act.locateCli();
                  }}
                  style={{ display: 'flex', flexDirection: 'column', gap: 6 }}
                >
                  <label htmlFor="od-sf-path" style={{ fontSize: 12.5, fontWeight: 600 }}>
                    Where is sf?
                  </label>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      id="od-sf-path"
                      type="text"
                      autoFocus
                      spellCheck={false}
                      value={s.locatePath}
                      onChange={(e) => act.set({ locatePath: e.target.value, locateError: null })}
                      placeholder={mac ? '/usr/local/bin/sf' : 'C:\\Program Files\\sf\\bin\\sf.cmd'}
                      style={{ ...fieldStyle(t), flex: 1, fontFamily: t.mono, fontSize: 12.5 }}
                    />
                    <SecondaryButton type="submit">Use this</SecondaryButton>
                  </div>
                  <span style={{ fontSize: 12, color: s.locateError ? t.danger : t.text2, overflowWrap: 'anywhere' }}>
                    {s.locateError ?? (mac ? 'In Terminal, run: which sf  and paste what it prints.' : 'In PowerShell, run: (Get-Command sf).Source  and paste what it prints.')}
                  </span>
                  <button type="button" onClick={() => act.rescanCli()} style={{ alignSelf: 'flex-start', border: 0, padding: 0, background: 'transparent', color: t.accentText, fontSize: 12.5, fontWeight: 600 }}>
                    Look again automatically
                  </button>
                </form>
              )}
              <span style={{ fontSize: 12, color: t.text2 }}>
                Downloads {installer} from Salesforce.{' '}
                <a
                  href={OTHER_WAYS}
                  onClick={(e) => {
                    e.preventDefault();
                    act.openUrl(OTHER_WAYS);
                  }}
                  style={{ color: t.accentText }}
                >
                  Other ways to install
                </a>
              </span>
            </>
          )}

          {fr === 'installing' && (
            <>
              <strong style={{ fontSize: 14 }}>Installing the Salesforce CLI</strong>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {steps.map((label, i) => {
                  const done = i < s.installStep;
                  const now = i === s.installStep;
                  return (
                    <div key={label} style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13, color: done || now ? t.text : t.text2 }}>
                      <span aria-hidden style={{ flex: '0 0 auto', width: 16, height: 16, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
                        {done && <Check size={16} strokeWidth={2.6} color={t.okColor} />}
                        {now && <Spinner size={12} color={t.accent} />}
                        {!done && !now && <span style={{ width: 10, height: 10, boxSizing: 'border-box', borderRadius: '50%', border: '1.5px solid currentColor' }} />}
                      </span>
                      <span>{label}</span>
                    </div>
                  );
                })}
              </div>
              <div style={{ height: 6, borderRadius: 999, overflow: 'hidden', background: t.divider }}>
                <div style={{ width: `${pct}%`, height: '100%', borderRadius: 999, background: t.accent, transition: 'width 0.6s ease' }} />
              </div>
            </>
          )}

          {fr === 'browser' && (
            <>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <strong style={{ fontSize: 14 }}>Finish the install from your browser</strong>
                <span style={{ fontSize: 13, lineHeight: 1.45, color: t.text2 }}>
                  sfDesk couldn't download {installer} itself, so your browser is downloading it from Salesforce instead. When it's done, open it and follow the steps.
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13 }}>
                <Spinner size={12} color={t.accent} />
                <span>sfDesk carries on by itself once the Salesforce CLI is installed.</span>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                <SecondaryButton onClick={() => act.installInBrowser()}>Download it again</SecondaryButton>
                <SecondaryButton onClick={() => act.set({ firstRun: 'locate', locateError: null })}>It's installed, find it…</SecondaryButton>
              </div>
              {s.installError && <span style={{ fontSize: 12, color: t.text2, overflowWrap: 'anywhere' }}>Why: {s.installError}</span>}
              {s.installError && s.installDetail && <ErrorDetails>{s.installDetail}</ErrorDetails>}
            </>
          )}

          {(fr === 'done' || fr === 'found') && (
            <>
              <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
                <span aria-hidden style={{ flex: '0 0 auto', width: 28, height: 28, borderRadius: '50%', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: tone('green')[0], color: t.okColor }}>
                  <Check size={16} strokeWidth={2.6} />
                </span>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
                  <strong style={{ fontSize: 14 }}>{fr === 'found' ? `Found Salesforce CLI ${s.cli?.version ?? ''}` : `Salesforce CLI ${s.cli?.version ?? ''} is ready`}</strong>
                  <span style={{ fontSize: 13, lineHeight: 1.45, color: t.text2, overflowWrap: 'anywhere' }}>
                    {fr === 'found' ? `At ${s.cli?.path ?? 'the path you gave'}. You can update it any time from Check for updates.` : 'Installed from Salesforce. Next, add your first connection.'}
                  </span>
                </div>
              </div>
              <PrimaryButton onClick={() => act.finishFirstRun()} style={{ alignSelf: 'flex-start', padding: '0 18px' }}>
                Continue
              </PrimaryButton>
            </>
          )}
        </div>
        <span style={{ fontSize: 11.5, color: t.text2 }}>sfDesk is free and open source. It is not made by or affiliated with Salesforce.</span>
      </div>
    </div>
  );
}
