// Export and Import of connections, for sharing the list or moving to another computer.

import { Check, FileLock2, FileText } from 'lucide-react';
import { useRef, type ReactNode } from 'react';
import { KINDS, nameList, plural } from '../lib/orgs';
import { exportable, MIN_PASSWORD, type ImportRow } from '../lib/transfer';
import { cmd, useStore } from '../state/store';
import { useUi } from '../theme/theme';
import { Field, Footer, Modal, Note } from './Dialogs';
import { ShowSaved } from './Page';
import { Chip, CmdLine, KindAvatar, PrimaryButton, SecondaryButton, Spinner, fieldStyle, srOnly } from './ui';

/** A hidden file chooser for connections files, and a function that opens it. */
export function useImportPicker(): [ReactNode, () => void] {
  const { act } = useStore();
  const input = useRef<HTMLInputElement>(null);
  const el = (
    <input
      ref={input}
      type="file"
      accept=".json,application/json"
      aria-hidden
      tabIndex={-1}
      onChange={(e) => {
        const f = e.target.files?.[0];
        e.target.value = '';
        if (f) act.openImport(f);
      }}
      style={srOnly}
    />
  );
  return [el, () => input.current?.click()];
}

function Title({ children, sub }: { children: ReactNode; sub?: ReactNode }) {
  const { t } = useUi();
  return (
    <div>
      <h2 id="od-dlg-title" style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
        {children}
      </h2>
      {sub && <p style={{ margin: '4px 0 0', fontSize: 13, lineHeight: 1.45, color: t.text2, overflowWrap: 'anywhere' }}>{sub}</p>}
    </div>
  );
}

export function ExportDialog() {
  const { s, act } = useStore();
  const { t, choice, tone } = useUi();
  const f = s.xp;
  const close = () => act.closeDialog();
  const flex = t.dlgBtnFlex;
  const saving = f.phase === 'saving';
  const list = exportable(s.orgs, f.usernames, f.withSignIns);
  const scratchOut = f.withSignIns ? 0 : exportable(s.orgs, f.usernames, true).length - list.length;
  const nameOf = (u: string) => s.orgs.find((o) => o.username === u)?.name ?? u;

  if (f.phase === 'done' && f.result) {
    const r = f.result;
    const without = r.withoutSignIn.map(nameOf);
    const one = without.length === 1;
    return (
      <Modal onClose={close} labelledBy="od-dlg-title">
        <div style={{ padding: '22px 24px 4px', display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <span aria-hidden style={{ flex: '0 0 auto', width: 36, height: 36, borderRadius: '50%', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: tone('green')[0], color: tone('green')[1] }}>
              <Check size={19} strokeWidth={2.6} />
            </span>
            <Title>Connections saved</Title>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 8px', fontSize: 13 }}>
            <span style={{ overflowWrap: 'anywhere' }}>
              Saved “{r.file}” in your Downloads folder.
            </span>
            <ShowSaved />
          </div>
          {f.withSignIns && <p style={{ margin: 0, fontSize: 13, lineHeight: 1.45, color: t.text2 }}>On your other computer, choose Import connections in sfDesk and enter the password.</p>}
          {without.length > 0 && (
            <Note>
              {nameList(without)} {one ? 'was' : 'were'} saved without {one ? 'its' : 'their'} sign-in, because {one ? 'it uses' : 'they use'} a JWT key or an access token, or the sign-in has expired. You'll sign in to {one ? 'it' : 'them'} in the browser
              after importing.
            </Note>
          )}
          {r.leftOut.length > 0 && <Note>Left out {nameList(r.leftOut.map(nameOf))}: scratch orgs whose sign-in couldn't be read.</Note>}
        </div>
        <Footer>
          <PrimaryButton onClick={close} style={{ flex }}>
            Done
          </PrimaryButton>
        </Footer>
      </Modal>
    );
  }

  const modes = [
    { on: false, title: 'List only', desc: 'Names, usernames and sign-in addresses. Safe to share with your team: each person signs in with their own account.' },
    { on: true, title: 'List and sign-ins', desc: 'For your own other computer. The connections work there without signing in again. The file is locked with a password.' },
  ];
  const scope = f.usernames.length ? plural(list.length, 'selected connection', 'selected connections') : plural(list.length, 'connection', 'connections');

  return (
    <Modal onClose={close} labelledBy="od-dlg-title">
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (!saving) act.doExport();
        }}
      >
        <div style={{ padding: '22px 24px 4px', display: 'flex', flexDirection: 'column', gap: 16 }}>
          <Title sub="Save your connections to a file, to share the list or move to another computer.">Export connections</Title>

          <div role="radiogroup" aria-label="What to include" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <span style={{ fontSize: 12.5, fontWeight: 600 }}>What to include</span>
            {modes.map((m) => {
              const on = f.withSignIns === m.on;
              const c = choice(on);
              return (
                <button
                  key={m.title}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  disabled={saving}
                  onClick={() => act.setExport({ withSignIns: m.on, error: null })}
                  style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '11px 12px', borderRadius: t.cardRadius, border: c.border, background: c.background, color: t.text, textAlign: 'left' }}
                >
                  <span aria-hidden style={{ flex: '0 0 auto', width: 18, height: 18, boxSizing: 'border-box', borderRadius: '50%', border: c.radioBorder, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
                    <span style={{ width: 8, height: 8, borderRadius: '50%', background: c.radioDot }} />
                  </span>
                  <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                    <span style={{ fontSize: 13.5, fontWeight: 600 }}>{m.title}</span>
                    <span style={{ fontSize: 12, lineHeight: 1.4, color: t.text2 }}>{m.desc}</span>
                  </span>
                </button>
              );
            })}
          </div>

          <p style={{ margin: 0, fontSize: 13, lineHeight: 1.45, color: t.text2 }}>
            <strong style={{ color: t.text, fontWeight: 600 }}>{scope}</strong>
            {list.length > 0 && `: ${nameList(list.map((o) => o.name))}.`}
            {scratchOut > 0 && ` ${plural(scratchOut, 'scratch org is', 'scratch orgs are')} left out, since a list can't sign in to scratch orgs.`}
          </p>

          {f.withSignIns && (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
                <Field id="od-xp-pw" label="Password">
                  <input
                    id="od-xp-pw"
                    type="password"
                    autoComplete="new-password"
                    value={f.password}
                    disabled={saving}
                    onChange={(e) => act.setExport({ password: e.target.value, error: null })}
                    style={fieldStyle(t)}
                  />
                </Field>
                <Field id="od-xp-pw2" label="Type it again">
                  <input
                    id="od-xp-pw2"
                    type="password"
                    autoComplete="new-password"
                    value={f.confirm}
                    disabled={saving}
                    onChange={(e) => act.setExport({ confirm: e.target.value, error: null })}
                    style={fieldStyle(t)}
                  />
                </Field>
              </div>
              <span style={{ marginTop: -8, fontSize: 12, color: t.text2 }}>At least {MIN_PASSWORD} characters. A few unrelated words work well. sfDesk can't recover a forgotten password.</span>
              <Note>Anyone with this file and its password can use these orgs as you. Keep both to yourself, and delete the file once you've imported it.</Note>
            </>
          )}
          {f.error && <Note>{f.error}</Note>}
          {s.settings.showCommands && f.withSignIns && list.length > 0 && (
            <CmdLine>
              {cmd.signIn(list[0].target)}
              {list.length > 1 ? `   (+${list.length - 1} more, one per connection)` : ''}
            </CmdLine>
          )}
        </div>
        <Footer>
          <SecondaryButton onClick={close} disabled={saving} style={{ flex }}>
            Cancel
          </SecondaryButton>
          <PrimaryButton type="submit" disabled={saving || !list.length} style={{ flex }}>
            {saving && <Spinner size={12} />}
            {saving ? (f.withSignIns ? 'Reading sign-ins…' : 'Saving…') : 'Save to Downloads'}
          </PrimaryButton>
        </Footer>
      </form>
    </Modal>
  );
}

function ImportRowView({ r, last }: { r: ImportRow; last: boolean }) {
  const { s, act } = useStore();
  const { t, tone } = useUi();
  const im = s.im;
  const busy = im.phase === 'importing' || im.rows.some((x) => x.state === 'working');
  const local = r.here ? s.orgs.find((o) => o.username === r.username) : null;
  const name = local?.name ?? r.saveAs ?? r.alias ?? r.username;
  const renamed = !r.here && r.alias && r.saveAs && r.saveAs !== r.alias;
  const tick = r.hasSignIn && r.state !== 'added';
  const id = `od-im-${r.username}`;

  let side: ReactNode = null;
  if (r.state === 'working') {
    side = r.hasSignIn ? (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, color: t.text2 }}>
        <Spinner size={11} /> Adding…
      </span>
    ) : (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, color: t.text2 }}>
        <Spinner size={11} /> Waiting for your browser
      </span>
    );
  } else if (r.state === 'added') {
    side = (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12.5, fontWeight: 600, color: tone('green')[1] }}>
        <Check size={14} strokeWidth={2.6} aria-hidden /> Added
      </span>
    );
  } else if (r.here) {
    side = <Chip>Already here</Chip>;
  } else if (!r.hasSignIn || r.state === 'failed') {
    side = (
      <SecondaryButton onClick={() => act.importSignIn(r.username, r.stopWaiting)} disabled={busy} style={{ height: 28, padding: '0 12px', fontSize: 12.5 }}>
        {r.stopWaiting ? 'Stop it and sign in' : r.state === 'failed' && !r.hasSignIn ? 'Try again' : 'Sign in…'}
      </SecondaryButton>
    );
  }

  return (
    <div style={{ padding: '9px 0', borderBottom: last ? 0 : `1px solid ${t.divider}` }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <span style={{ flex: '0 0 auto', width: 16, display: 'flex' }}>
          {tick && (
            <input
              id={id}
              type="checkbox"
              checked={r.pick}
              disabled={busy}
              onChange={() => act.toggleImportRow(r.username)}
              aria-label={`Add ${name}`}
              style={{ width: 15, height: 15, margin: 0, accentColor: t.accent }}
            />
          )}
        </span>
        <KindAvatar kind={r.kind} size={28} />
        <label htmlFor={tick ? id : undefined} style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', cursor: tick && !busy ? 'pointer' : 'default' }}>
          <span style={{ fontSize: 13.5, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {name}
            {renamed && <span style={{ fontWeight: 400, color: t.text2 }} title={`${r.alias} is already used here`}>{`  ·  renamed from ${r.alias}`}</span>}
          </span>
          <span style={{ fontSize: 12, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {KINDS[r.kind].label} · {r.username}
          </span>
        </label>
        <span style={{ flex: '0 0 auto', display: 'flex', alignItems: 'center' }}>{side}</span>
      </div>
      {r.state === 'failed' && r.error && (
        <div role="alert" style={{ margin: '6px 0 0 54px', fontSize: 12, lineHeight: 1.4, color: t.danger, overflowWrap: 'anywhere' }}>
          {r.error}
        </div>
      )}
    </div>
  );
}

export function ImportDialog() {
  const { s, act } = useStore();
  const { t } = useUi();
  const im = s.im;
  const flex = t.dlgBtnFlex;
  const close = () => act.closeDialog();
  const file = `“${im.fileName}”`;

  if (im.phase === 'opening') {
    return (
      <Modal onClose={close} labelledBy="od-dlg-title">
        <div style={{ padding: '22px 24px 26px', display: 'flex', alignItems: 'center', gap: 12 }}>
          <Spinner size={16} color={t.accent} />
          <Title>Reading {file}…</Title>
        </div>
      </Modal>
    );
  }

  if (im.phase === 'unlock' || im.phase === 'unlocking') {
    const unlocking = im.phase === 'unlocking';
    return (
      <Modal onClose={close} labelledBy="od-dlg-title" width={460}>
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            act.unlockImport();
          }}
        >
          <div style={{ padding: '22px 24px 4px', display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
              <span aria-hidden style={{ flex: '0 0 auto', width: 36, height: 36, borderRadius: t.avatarRadius, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: t.chipBg, color: t.accentText }}>
                <FileLock2 size={19} strokeWidth={1.9} />
              </span>
              <Title sub={`${file} holds sign-ins, so it's locked. Enter the password it was saved with.`}>Import connections</Title>
            </div>
            <Field id="od-im-pw" label="Password">
              <input
                id="od-im-pw"
                type="password"
                autoComplete="current-password"
                value={im.password}
                disabled={unlocking}
                onChange={(e) => act.setImport({ password: e.target.value, error: null })}
                style={fieldStyle(t)}
              />
            </Field>
            {im.error && <Note>{im.error}</Note>}
          </div>
          <Footer>
            <SecondaryButton onClick={close} disabled={unlocking} style={{ flex }}>
              Cancel
            </SecondaryButton>
            <PrimaryButton type="submit" disabled={unlocking || !im.password} style={{ flex }}>
              {unlocking && <Spinner size={12} />}
              {unlocking ? 'Unlocking…' : 'Unlock'}
            </PrimaryButton>
          </Footer>
        </form>
      </Modal>
    );
  }

  const importing = im.phase === 'importing';
  const signing = im.rows.some((r) => r.state === 'working' && !r.hasSignIn);
  const picked = im.rows.filter((r) => r.pick && r.hasSignIn && r.state !== 'added').length;
  const canAdd = im.rows.some((r) => r.hasSignIn && r.state !== 'added');
  const anyAdded = im.rows.some((r) => r.state === 'added');
  const needBrowser = im.rows.filter((r) => !r.hasSignIn && !r.here && r.state !== 'added').length;
  const sub = !im.rows.length
    ? `${file} has no connections sfDesk can use.`
    : im.locked
      ? `${plural(im.rows.length, 'connection', 'connections')} in ${file}.${needBrowser ? ` ${needBrowser === 1 ? 'One has' : `${needBrowser} have`} no sign-in, so sign in to ${needBrowser === 1 ? 'it' : 'them'} in the browser.` : ''}`
      : `${plural(im.rows.length, 'connection', 'connections')} in ${file}. This list has no sign-ins, so sign in to the ones you need with your own account.`;

  return (
    <Modal onClose={close} labelledBy="od-dlg-title" width={600}>
      <div style={{ padding: '22px 24px 4px', display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
          <span aria-hidden style={{ flex: '0 0 auto', width: 36, height: 36, borderRadius: t.avatarRadius, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: t.chipBg, color: t.accentText }}>
            {im.locked ? <FileLock2 size={19} strokeWidth={1.9} /> : <FileText size={19} strokeWidth={1.9} />}
          </span>
          <Title sub={sub}>Import connections</Title>
        </div>
        {im.rows.length > 0 && (
          <div style={{ maxHeight: 360, overflow: 'auto', padding: '0 12px', borderRadius: t.cardRadius, background: t.fieldBg, border: t.fieldBorder }}>
            {im.rows.map((r, i) => (
              <ImportRowView key={r.username} r={r} last={i === im.rows.length - 1} />
            ))}
          </div>
        )}
        {signing && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: t.text2 }}>
            <span style={{ flex: 1 }}>We opened the sign-in page in your browser. Sign in, then choose Allow.</span>
            <SecondaryButton onClick={() => act.cancelImportSignIn()} style={{ height: 28, padding: '0 12px', fontSize: 12.5 }}>
              Stop waiting
            </SecondaryButton>
          </div>
        )}
        {s.settings.showCommands && canAdd && <CmdLine>{cmd.importOne(im.rows.find((r) => r.hasSignIn)?.saveAs ?? null)}</CmdLine>}
      </div>
      <Footer>
        <SecondaryButton onClick={close} disabled={importing} style={{ flex }}>
          {anyAdded ? 'Done' : 'Cancel'}
        </SecondaryButton>
        {canAdd && (
          <PrimaryButton onClick={() => act.doImport()} disabled={importing || signing || !picked} style={{ flex }}>
            {importing && <Spinner size={12} />}
            {importing ? 'Adding…' : picked ? `Add ${plural(picked, 'connection', 'connections')}` : 'Add connections'}
          </PrimaryButton>
        )}
      </Footer>
    </Modal>
  );
}
