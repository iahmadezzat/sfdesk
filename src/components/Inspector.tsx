import { Check, CircleDot, EyeOff, ExternalLink, FlaskConical, FolderOpen, Link, RefreshCw, Settings as Gear, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { folderName } from '../lib/analyzer';
import { getBackend } from '../lib/backend';
import { canHead, familyChoicesFor, familyKeys, linkHint, linkOf } from '../lib/families';
import { canSignInAgain, formatDay, isLiveScratch, KINDS, relTime, slug } from '../lib/orgs';
import { errorText, type Org } from '../lib/types';
import { cmd, liveStatus, useStore } from '../state/store';
import { useUi } from '../theme/theme';
import { tilde } from './Analyzer';
import { CloseButton, IconButton, KindAvatar, PrimaryButton, SecondaryButton, Spinner, StatusPill, Switch, fieldStyle } from './ui';

function Fact({ label, children, mono }: { label: string; children: ReactNode; mono?: boolean }) {
  const { t } = useUi();
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
      <span style={{ color: t.text2, flex: '0 0 auto' }}>{label}</span>
      <span style={{ textAlign: 'right', overflowWrap: 'anywhere', fontFamily: mono ? t.mono : undefined, fontSize: mono ? 12 : undefined, userSelect: 'text' }}>{children}</span>
    </div>
  );
}

export function Inspector({ o, overlay }: { o: Org; overlay: boolean }) {
  const { s, act } = useStore();
  const { t, mac } = useUi();
  const showCmds = s.settings.showCommands;
  const live = liveStatus(s, o);
  const busy = live.status === 'checking' || live.status === 'signing';
  const expired = o.status === 'expired';
  const isActive = s.settings.activeUsername === o.username;

  let primary = { label: 'Open in browser', open: true, cmd: cmd.open(o), run: () => act.openOrg(o), danger: false };
  if (live.status === 'signing') primary = { label: 'Signing in…', open: false, cmd: cmd.login(o.instanceUrl, o.alias), run: () => {}, danger: false };
  else if (o.status === 'relogin') primary = { label: 'Sign in again', open: false, cmd: cmd.login(o.instanceUrl, o.alias), run: () => act.relogin([o.username]), danger: false };
  else if (expired) primary = { label: 'Remove expired org', open: false, cmd: cmd.logout(o), run: () => act.askRemove([o.username]), danger: true };

  const actions = [
    { key: 'setup', label: 'Open Setup', icon: <Gear size={16} strokeWidth={1.8} />, cmd: cmd.open(o, 'setup'), disabled: expired || busy, run: () => act.openOrg(o, 'setup') },
    { key: 'private', label: 'Open in a private window', icon: <EyeOff size={16} strokeWidth={1.8} />, cmd: cmd.open(o, undefined, true), disabled: expired || busy, run: () => act.openOrg(o, undefined, true) },
    { key: 'link', label: 'Copy login link', icon: <Link size={16} strokeWidth={1.8} />, cmd: cmd.loginLink(o), disabled: expired || busy, run: () => act.copyLoginLink(o) },
    {
      key: 'active',
      label: isActive ? 'This is the active connection' : 'Make this the active connection',
      icon: <CircleDot size={16} strokeWidth={1.8} />,
      cmd: 'sfDesk setting, no sf command',
      disabled: isActive || expired,
      run: () => act.setActive(o.username),
    },
    { key: 'check', label: 'Check status now', icon: <RefreshCw size={16} strokeWidth={1.8} />, cmd: cmd.display(o), disabled: busy || expired, run: () => act.checkOne(o) },
    ...(o.isDevHub && o.kind !== 'scratch'
      ? [{ key: 'scratch', label: 'New scratch org from this Dev Hub', icon: <FlaskConical size={16} strokeWidth={1.8} />, cmd: cmd.scratch(o.target, null, 7, false, null), disabled: busy, run: () => act.openScratch(o.username) }]
      : []),
  ];

  const aliasValue = s.aliasDraft ?? o.alias ?? '';
  const aliasNew = slug(aliasValue);
  const aliasUnchanged = !aliasNew || aliasNew === o.alias;

  return (
    <aside
      aria-label="Connection details"
      style={{
        flex: '0 0 312px',
        width: 312,
        maxWidth: '100%',
        boxSizing: 'border-box',
        padding: t.insPad,
        display: 'flex',
        background: t.insOuterBg,
        borderLeft: t.insOuterBorder,
        minHeight: 0,
        ...(overlay
          ? { position: 'absolute', right: 0, top: 0, bottom: 0, zIndex: 4, background: mac ? 'transparent' : t.dlgBg, boxShadow: mac ? 'none' : '0 0 40px rgba(0,0,0,0.25)' }
          : {}),
      }}
    >
      <div
        style={{
          flex: 1,
          minWidth: 0,
          minHeight: 0,
          overflowY: 'auto',
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
          padding: 16,
          borderRadius: t.insRadius,
          background: overlay && mac ? t.dlgBg : t.insBg,
          border: t.insBorder,
          boxShadow: overlay && mac ? t.glassShadow : t.insShadow,
          backdropFilter: t.sideBlur,
          WebkitBackdropFilter: t.sideBlur,
          color: t.text,
          animation: 'od-in 0.18s ease-out',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
          <KindAvatar kind={o.kind} size={40} letter radius={t.avatarRadiusLg} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <h2 style={{ margin: 0, fontSize: 17, fontWeight: 700, overflowWrap: 'anywhere' }}>{o.name}</h2>
            <p style={{ margin: '2px 0 0', fontSize: 12.5, color: t.text2, overflowWrap: 'anywhere', userSelect: 'text' }}>{o.username}</p>
          </div>
          <CloseButton label="Close details" onClick={() => act.set({ inspect: null })} />
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          <StatusPill status={live.status} label={live.label} />
          {isActive && (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, height: 24, padding: '0 9px', borderRadius: t.pillRadius, background: t.accent, color: '#ffffff', fontSize: 12, fontWeight: 600 }}>
              <Check size={12} strokeWidth={3} aria-hidden />
              Active connection
            </span>
          )}
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <PrimaryButton onClick={primary.run} disabled={busy} danger={primary.danger} style={{ padding: '0 14px 0 12px' }}>
            {primary.open && <ExternalLink size={14} strokeWidth={2.2} aria-hidden />}
            <span>{primary.label}</span>
          </PrimaryButton>
          {canSignInAgain(o) && o.status !== 'relogin' && !busy && (
            <SecondaryButton onClick={() => act.relogin([o.username])}>Sign in again</SecondaryButton>
          )}
        </div>
        {showCmds && (
          <code style={{ marginTop: -6, padding: '5px 8px', borderRadius: 6, background: t.codeBg, fontFamily: t.mono, fontSize: 11.5, color: t.text2, overflowWrap: 'anywhere', userSelect: 'text' }}>{primary.cmd}</code>
        )}

        <div role="group" aria-label="More actions" style={{ display: 'flex', flexDirection: 'column', gap: 1, margin: '0 -8px' }}>
          {actions.map((x) => (
            <button
              key={x.key}
              type="button"
              className="od-act"
              onClick={x.run}
              disabled={x.disabled}
              style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '7px 8px', border: 0, borderRadius: t.fieldRadius, background: 'transparent', color: t.text, textAlign: 'left' }}
            >
              <span aria-hidden style={{ flex: '0 0 auto', display: 'inline-flex', marginTop: 1, color: t.accentText }}>
                {x.icon}
              </span>
              <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                <span style={{ fontSize: 13, fontWeight: 500 }}>{x.label}</span>
                {showCmds && <span style={{ fontFamily: t.mono, fontSize: 11, color: t.text2, overflowWrap: 'anywhere' }}>{x.cmd}</span>}
              </span>
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 7, fontSize: 12.5, borderTop: `1px solid ${t.divider}`, paddingTop: 12 }}>
          <Fact label="Type">
            {KINDS[o.kind].label}
            {o.sub && o.sub !== o.instanceHost ? ` · ${o.sub}` : ''}
          </Fact>
          <Fact label="Instance">{o.instanceHost || '—'}</Fact>
          <Fact label="Org ID" mono>
            {o.orgId || '—'}
          </Fact>
          <Fact label="Signed in with">{o.auth}</Fact>
          {o.expirationDate && <Fact label={expired ? 'Expired' : 'Expires'}>{formatDay(o.expirationDate)}</Fact>}
          <Fact label="Last used">{relTime(o.lastUsedMs, Date.now())}</Fact>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label htmlFor="od-alias" style={{ fontSize: 12, fontWeight: 600, color: t.text2 }}>
            Alias
          </label>
          <form
            style={{ display: 'flex', gap: 6 }}
            onSubmit={(e) => {
              e.preventDefault();
              act.saveAlias();
            }}
          >
            <input
              id="od-alias"
              type="text"
              value={aliasValue}
              placeholder="Give it a short name"
              spellCheck={false}
              onChange={(e) => act.set({ aliasDraft: e.target.value })}
              style={{ ...fieldStyle(t), flex: 1, height: 30 }}
            />
            <SecondaryButton type="submit" disabled={aliasUnchanged} style={{ height: 30, padding: '0 12px', fontSize: 12.5 }}>
              {o.alias ? 'Rename' : 'Save'}
            </SecondaryButton>
          </form>
          {showCmds && !aliasUnchanged && (
            <span style={{ fontFamily: t.mono, fontSize: 11, color: t.text2, overflowWrap: 'anywhere' }}>
              sf alias set {aliasNew}={o.username}
              {o.alias ? ` · sf alias unset ${o.alias}` : ''}
            </span>
          )}
        </div>

        <ProjectFolder o={o} />

        {(o.kind === 'prod' || o.kind === 'dev') && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label htmlFor="od-cat" style={{ fontSize: 12, fontWeight: 600, color: t.text2 }}>
              Category
            </label>
            <select id="od-cat" value={o.kind} onChange={(e) => act.setCategory(o, e.target.value as 'prod' | 'dev')} style={{ ...fieldStyle(t), height: 30, padding: '0 8px' }}>
              <option value="prod">Production</option>
              <option value="dev">Developer org</option>
            </select>
            <span style={{ fontSize: 11.5, color: t.text2 }}>Detected from the org's domain. Change it if the guess is wrong.</span>
          </div>
        )}

        {s.settings.groupBy === 'org' && <FamilyPicker o={o} />}

        <div style={{ display: 'flex', flexDirection: 'column', borderTop: `1px solid ${t.divider}`, paddingTop: 4 }}>
          <Switch
            on={o.isDefault}
            onClick={() => act.toggleDefault(o)}
            disabled={expired}
            title="Default for sf CLI"
            hint={showCmds ? cmd.setDefault(o.isDefault ? null : o) : "Used by sf in Terminal when a command doesn't name an org"}
          />
          {o.isDevHub && (
            <Switch
              on={o.isDevHubDefault}
              onClick={() => act.toggleHub(o)}
              title="Default Dev Hub"
              hint={showCmds ? cmd.setHub(o.isDevHubDefault ? null : o) : 'Used to create scratch orgs'}
            />
          )}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, borderTop: `1px solid ${t.divider}`, paddingTop: 12 }}>
          {isLiveScratch(o) && (
            <>
              <SecondaryButton danger onClick={() => act.askDeleteScratch([o.username])} style={{ alignSelf: 'flex-start', height: 30, padding: '0 12px' }}>
                Delete scratch org…
              </SecondaryButton>
              <span style={{ marginBottom: 8, fontSize: 11.5, color: t.text2 }}>Deletes the org itself, with everything in it.</span>
            </>
          )}
          <SecondaryButton danger onClick={() => act.askRemove([o.username])} style={{ alignSelf: 'flex-start', height: 30, padding: '0 12px' }}>
            Remove connection…
          </SecondaryButton>
          <span style={{ fontSize: 11.5, color: t.text2 }}>Signs you out on this computer only. The org itself is not deleted.</span>
        </div>
      </div>
    </aside>
  );
}

/**
 * Which org family the connection is listed under when Connections groups by org:
 * the one sfDesk found, another production or Developer Edition org, or none.
 */
function FamilyPicker({ o }: { o: Org }) {
  const { s, act } = useStore();
  const { t } = useUi();
  const { orgFamilies: choices } = s.settings;
  const chosen = choices[o.username];
  const options = familyChoicesFor(o, s.orgs, choices, s.sandboxLinks);
  // What automatic would pick, leaving this connection's own choice out.
  const rest = Object.fromEntries(Object.entries(choices).filter(([u]) => u !== o.username));
  const autoKey = familyKeys(s.orgs, rest, s.sandboxLinks).get(o.username) ?? o.username;
  const autoName = autoKey === o.username ? (canHead(o) ? 'its own family' : 'none found') : (s.orgs.find((x) => x.username === autoKey)?.name ?? autoKey.replace(/^(domain|hub):/, ''));
  const value = chosen === '' ? 'none' : chosen && options.some((x) => x.username === chosen) ? `u:${chosen}` : 'auto';
  const link = linkOf(o, s.orgs, choices, s.sandboxLinks);
  const parent = link.parent ? (s.orgs.find((x) => x.username === link.parent) ?? null) : null;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <label htmlFor="od-family" style={{ fontSize: 12, fontWeight: 600, color: t.text2 }}>
        Org family
      </label>
      <select
        id="od-family"
        value={value}
        onChange={(e) => {
          const v = e.target.value;
          act.setFamily(o, v === 'auto' ? undefined : v === 'none' ? null : v.slice(2));
        }}
        style={{ ...fieldStyle(t), height: 30, padding: '0 8px' }}
      >
        <option value="auto">Automatic: {autoName}</option>
        {options.map((x) => (
          <option key={x.username} value={`u:${x.username}`}>
            {x.name}
          </option>
        ))}
        {(!canHead(o) || chosen === '') && <option value="none">On its own</option>}
      </select>
      <span style={{ fontSize: 11.5, color: t.text2 }}>{linkHint(o, link, parent)}</span>
    </div>
  );
}

/**
 * The connection's project folder. Deploy & Retrieve, Code Analyzer and Packages
 * open it whenever this connection is the active one.
 */
function ProjectFolder({ o }: { o: Org }) {
  const { s, act } = useStore();
  const { t } = useUi();
  const [home, setHome] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const path = s.settings.projects[o.username] ?? null;
  useEffect(() => {
    getBackend()
      .then((b) => b.homeDir())
      .then(setHome)
      .catch(() => {});
  }, []);
  useEffect(() => setError(null), [o.username]);
  const choose = async () => {
    const b = await getBackend();
    const picked = await b.pickFolder(`Choose ${o.name}’s project folder`, path ?? home).catch(() => null);
    if (!picked) return;
    setBusy(true);
    setError(null);
    try {
      const p = await b.projectInspect(picked);
      if (!p.sfdx) setError('That folder has no sfdx-project.json. Choose the project’s root folder.');
      else {
        act.setProjectFolder(o, p.path);
        act.toast(`${o.name} now opens ${p.name}`);
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <span id="od-folder" style={{ fontSize: 12, fontWeight: 600, color: t.text2 }}>
        Project folder
      </span>
      <div role="group" aria-labelledby="od-folder" style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 30 }}>
        {busy ? <Spinner size={14} /> : <FolderOpen size={15} strokeWidth={1.8} aria-hidden style={{ flex: '0 0 auto', color: path ? t.accentText : t.text2 }} />}
        <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }} title={path ?? undefined}>
          <span style={{ fontSize: 13, fontWeight: path ? 600 : 400, color: path ? t.text : t.text2 }}>{path ? folderName(path) : 'None'}</span>
          {path && <span style={{ fontSize: 11.5, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{tilde(path, home)}</span>}
        </span>
        {path && (
          <IconButton label="Forget this folder" onClick={() => act.setProjectFolder(o, null)} style={{ width: 26, height: 26 }}>
            <X size={14} strokeWidth={2} />
          </IconButton>
        )}
        <SecondaryButton onClick={choose} disabled={busy} style={{ height: 30, padding: '0 12px', fontSize: 12.5 }}>
          {path ? 'Change…' : 'Choose…'}
        </SecondaryButton>
      </div>
      {error ? (
        <span style={{ fontSize: 11.5, color: t.danger }}>{error}</span>
      ) : (
        <span style={{ fontSize: 11.5, color: t.text2 }}>Deploy & Retrieve, Code Analyzer and Packages open it while this is the active connection.</span>
      )}
    </div>
  );
}
