// The Packages page: a Dev Hub's unlocked and managed packages, their versions
// with code coverage, building a new version from a project folder, versions
// being built (from sfDesk, the command line or CI) with the step each is at,
// releasing a version, creating a package, and installing a version in the
// active connection.

import { ArrowLeft, ChevronsUpDown, Copy, Download, Ellipsis, ExternalLink, FolderOpen, Hammer, Package, Plus, RefreshCw, Rocket, ShieldCheck, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { cleanFolder, folderName, rememberProject, type PackageDir, type Project } from '../lib/analyzer';
import { getBackend, type BuildInput, type CreateInput, type InstallInput } from '../lib/backend';
import {
  BUILD_STEPS,
  aboutMinutes,
  argProblem,
  buildDone,
  buildStatusText,
  buildStep,
  buildTone,
  buildValidating,
  coverageTone,
  freeFolders,
  installDone,
  installLink,
  mergeBuilds,
  nextVersionNumber,
  noCoverageReason,
  normalizeBuild,
  normalizeInstall,
  normalizePackages,
  normalizeVersions,
  packagingOff,
  projectPackage,
  promoteBlocker,
  sfTime,
  typicalBuildSeconds,
  validVersionNumber,
  type BuildInfo,
  type Followed,
  type InstallInfo,
  type PackageInfo,
  type VersionInfo,
} from '../lib/packages';
import { shellArg } from '../lib/shell';
import { errorText, isSfError, type Org, type ProductionOrg } from '../lib/types';
import { refreshProps } from '../lib/refresh';
import { devHubs, useLinkedProject, useStore } from '../state/store';
import { useUi } from '../theme/theme';
import { useWidth } from './AnalyzerResults';
import { tilde } from './Analyzer';
import { Footer, Modal, Note } from './Dialogs';
import { useTick } from './Overlays';
import { ErrorAlert, MenuButton, RunError, useCopy, useHeaderPad, useRemembered } from './Page';
import { Badge, SearchField, Tabs, ago } from './Panels';
import { CloseButton, CmdLine, IconButton, KindAvatar, PrimaryButton, SecondaryButton, Spinner, Switch, fieldStyle } from './ui';

/** How often running builds are checked, and how long a failed check waits at most. */
const POLL_MS = 10_000;
const RETRY_MAX_MS = 60_000;
/** How often the page looks for builds started elsewhere while it shows. */
const LOOK_MS = 60_000;

interface Prefs {
  hub: string | null;
  project: string | null;
  recent: string[];
  show: 'all' | 'released' | 'beta';
}

function loadPrefs(raw: unknown): Prefs {
  const r = (raw ?? {}) as Partial<Prefs>;
  const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  return {
    hub: typeof r.hub === 'string' ? r.hub : null,
    project: typeof r.project === 'string' ? r.project : null,
    recent: strs(r.recent).slice(0, 8),
    show: r.show === 'released' || r.show === 'beta' ? r.show : 'all',
  };
}

/** Another page's project, offered when this one has none yet. */
export function savedProject(key: string): string | null {
  try {
    const p = JSON.parse(localStorage.getItem(key) ?? 'null')?.project;
    return typeof p === 'string' ? p : null;
  } catch {
    return null;
  }
}

/** The Code Analyzer page's project, offered when Packages has none yet. */
const analyzerProject = () => savedProject('sfdesk.analyzer');

/** A version's day. sf lists versions with UTC times. */
const day = (text: string | null) => {
  const at = sfTime(text, 'utc');
  return at === null ? (text ?? '') : new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
};

export function PackagesView({ visible }: { visible: boolean }) {
  const { s, act } = useStore();
  const { t, mac } = useUi();
  const [prefs, savePrefs] = useRemembered<Prefs>('sfdesk.packages', loadPrefs);
  const hubs = devHubs(s.orgs);
  const active = s.orgs.find((o) => o.username === s.settings.activeUsername) ?? null;
  // The Dev Hub follows the active connection when that is one. Otherwise it's the one
  // picked last, then sf's default Dev Hub. A pick from the menu holds until the active
  // connection changes.
  // A Dev Hub without packaging turned on is passed over, unless it's picked from the menu.
  const activeName = active?.username ?? null;
  const [picking, setPicking] = useState<{ hub: string; active: string | null } | null>(null);
  if (picking && picking.active !== activeName) setPicking(null);
  const [noPackaging, setNoPackaging] = useState<string[]>([]);
  const byName = (u: string | null | undefined) => (u ? hubs.find((o) => o.username === u) : undefined);
  const chosen = picking?.active === activeName ? byName(picking.hub) : undefined;
  const resolveHub = (off: string[]) => {
    const ok = (o: Org | undefined) => (o && !off.includes(o.username) ? o : undefined);
    return chosen ?? ok(byName(activeName)) ?? ok(byName(prefs.hub)) ?? ok(hubs.find((o) => o.isDevHubDefault)) ?? hubs.find((o) => ok(o)) ?? byName(activeName) ?? byName(prefs.hub) ?? hubs[0] ?? null;
  };
  const hub = resolveHub(noPackaging);
  const pickHub = (u: string) => {
    savePrefs({ hub: u });
    setPicking({ hub: u, active: activeName });
  };
  const [packages, setPackages] = useState<{ hub: string; list: PackageInfo[] } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState<string | null>(null);
  const [versions, setVersions] = useState<Record<string, VersionInfo[]>>({});
  const [versionsError, setVersionsError] = useState<unknown>(null);
  const [loadingVersions, setLoadingVersions] = useState<string | null>(null);
  const [builds, setBuilds] = useState<Followed[]>([]);
  const [dialog, setDialog] = useState<{ kind: 'build'; pkg: PackageInfo } | { kind: 'promote'; pkg: PackageInfo; v: VersionInfo } | { kind: 'install'; pkg: PackageInfo | null; v: VersionInfo | null } | { kind: 'create' } | null>(null);
  const [detailOnly, setDetailOnly] = useState(false);
  const [pageRef, width] = useWidth();
  const pad = useHeaderPad(12);
  const hubName = hub?.username ?? null;
  const hubRef = useRef(hubName);
  hubRef.current = hubName;

  const load = useCallback(
    async (quiet = false) => {
      if (!hub) return;
      const who = hub.username;
      if (!quiet) setLoading(true);
      setError(null);
      try {
        const r = await act.tool(hub, `sf package list --target-dev-hub ${shellArg(hub.target)} --verbose --json`, (b, target) => b.packageList(target), quiet);
        if (hubRef.current !== who) return;
        const list = normalizePackages(r.result);
        setPackages({ hub: who, list });
        setNoPackaging((off) => (off.includes(who) ? off.filter((u) => u !== who) : off));
        setPicked((p) => (p && list.some((x) => x.id === p) ? p : (list[0]?.id ?? null)));
      } catch (e) {
        if (hubRef.current !== who) return;
        setError(e);
        if (packagingOff(errorText(e)) && !noPackaging.includes(who)) {
          const off = [...noPackaging, who];
          setNoPackaging(off);
          const next = resolveHub(off);
          if (next && next.username !== who) act.toast(`${hub.name} has Dev Hub on but not packaging, so Packages shows ${next.name}.`);
        }
      } finally {
        if (!quiet) setLoading(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hub?.username],
  );

  // Quiet reads (after a build ends) leave the spinner, the errors and the last-command
  // bar alone, and keep what's shown when they fail.
  const loadVersions = useCallback(
    async (id: string, quiet = false) => {
      if (!hub) return;
      if (!quiet) {
        setLoadingVersions(id);
        setVersionsError(null);
      }
      try {
        const r = await act.tool(hub, `sf package version list --target-dev-hub ${shellArg(hub.target)} --packages ${id} --verbose --json`, (b, target) => b.packageVersions(target, id), quiet);
        setVersions((p) => ({ ...p, [id]: normalizeVersions(r.result) }));
      } catch (e) {
        if (!quiet) setVersionsError(e);
      } finally {
        if (!quiet) setLoadingVersions((p) => (p === id ? null : p));
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hub?.username],
  );

  // Builds: the ones sfDesk follows and the ones it finds running in a Dev Hub.
  // `behind` holds the last failed read of a Dev Hub's builds, until one works.
  const [behind, setBehind] = useState<Record<string, unknown>>({});
  const buildsRef = useRef(builds);
  buildsRef.current = builds;
  const packagesRef = useRef(packages);
  packagesRef.current = packages;
  const loadVersionsRef = useRef(loadVersions);
  loadVersionsRef.current = loadVersions;
  const orgsRef = useRef(s.orgs);
  orgsRef.current = s.orgs;
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const pickedRef = useRef(picked);
  pickedRef.current = picked;
  const looked = useRef<Record<string, number>>({});
  const reading = useRef(new Set<string>());
  const retry = useRef<Record<string, { misses: number; at: number }>>({});

  /**
   * Reads a Dev Hub's builds of the last week: picks up running ones started
   * anywhere, and moves the ones the page shows along. A build that ends gets a
   * toast, its errors (only its report has them) and fresh versions.
   */
  const readBuilds = useCallback(
    async (org: Org) => {
      const who = org.username;
      if (reading.current.has(who)) return;
      reading.current.add(who);
      looked.current[who] = Date.now();
      let list: BuildInfo[];
      try {
        const r = await act.tool(org, `sf package version create list --target-dev-hub ${shellArg(org.target)} --created-last-days 7 --json`, (b, target) => b.packageBuilds(target), true);
        list = (Array.isArray(r.result) ? r.result : []).map(normalizeBuild);
      } catch (e) {
        // Often the connection dropping for a moment: keep what's shown, and try
        // again a little later each time.
        // A Dev Hub without packaging has no builds to find; look again much later.
        const misses = (retry.current[who]?.misses ?? 0) + 1;
        retry.current[who] = { misses, at: Date.now() + (packagingOff(errorText(e)) ? 10 * LOOK_MS : Math.min(POLL_MS * 2 ** misses, RETRY_MAX_MS)) };
        setBehind((p) => ({ ...p, [who]: e }));
        return;
      } finally {
        reading.current.delete(who);
      }
      delete retry.current[who];
      setBehind((p) => {
        if (!(who in p)) return p;
        const { [who]: _, ...rest } = p;
        return rest;
      });
      const { next, ended, validating } = mergeBuilds(buildsRef.current, list, who);
      setBuilds((p) => mergeBuilds(p, list, who).next);
      buildsRef.current = next;
      const nameOf = (b: Followed) => `${b.packageName || packagesRef.current?.list.find((x) => x.id === b.packageId)?.name || 'The package'}${b.version ? ` ${b.version}` : ''}`;
      // The open package reads its versions again; another one's are read when it's opened.
      const refresh = (b: Followed) => {
        const id = b.packageId;
        if (!id || hubRef.current !== who) return;
        if (pickedRef.current === id) loadVersionsRef.current(id, true);
        else
          setVersions((p) => {
            if (!(id in p)) return p;
            const { [id]: _, ...rest } = p;
            return rest;
          });
      };
      for (const b of validating) {
        act.toast(`${nameOf(b)} is built. Salesforce is still validating it; you can install it for testing now.`);
        refresh(b);
      }
      for (const b of ended) {
        if (b.status === 'Success') act.toast(b.afterValidation ? `${nameOf(b)} passed validation, so it can be released.` : `${nameOf(b)} is built`);
        else act.toast(`${nameOf(b)} ${b.afterValidation ? 'failed validation' : 'didn’t build'}. The errors are on its page in Packages.`, 'error');
        refresh(b);
      }
      const now = Date.now();
      for (const b of next) if (b.errorsPending && b.hub === who && (!b.errorsMissed || now >= (b.errorsNextAt ?? 0))) readErrors(org, b);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  /**
   * A failed build's errors: only its report has them. A read that fails is tried
   * again later (see the loop below) until it works or the card is dismissed.
   */
  const fetchingErrors = useRef(new Set<string>());
  const readErrors = useCallback(
    async (org: Org, b: Followed) => {
      if (fetchingErrors.current.has(b.id)) return;
      fetchingErrors.current.add(b.id);
      try {
        const r = await act.tool(org, `sf package version create report --package-create-request-id ${b.id} --target-dev-hub ${shellArg(org.target)} --json`, (be, target) => be.packageBuildReport(target, b.id), true);
        const errors = normalizeBuild(r.result).errors;
        setBuilds((p) => p.map((x) => (x.id === b.id ? { ...x, errors: errors.length ? errors : x.errors, errorsPending: false, errorsMissed: 0 } : x)));
      } catch {
        setBuilds((p) =>
          p.map((x) => {
            if (x.id !== b.id) return x;
            const missed = (x.errorsMissed ?? 0) + 1;
            return { ...x, errorsMissed: missed, errorsNextAt: Date.now() + Math.min(POLL_MS * 2 ** missed, RETRY_MAX_MS) };
          }),
        );
      } finally {
        fetchingErrors.current.delete(b.id);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // A different Dev Hub starts fresh, and picks up builds running there.
  useEffect(() => {
    setPackages(null);
    setVersions({});
    setPicked(null);
    setError(null);
  }, [hubName]);
  useEffect(() => {
    if (!visible || !hub || packages?.hub === hub.username) return;
    load();
    readBuilds(hub);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, hub?.username]);

  // Every 10 seconds while a build runs, on any page, so the "built" toast comes
  // when it's done. While the page shows, it also looks once a minute for builds
  // started elsewhere.
  useEffect(() => {
    const id = window.setInterval(() => {
      const now = Date.now();
      const want = new Set(buildsRef.current.filter((b) => !buildDone(b)).map((b) => b.hub));
      const current = hubRef.current;
      if (visibleRef.current && current && now - (looked.current[current] ?? 0) >= LOOK_MS) want.add(current);
      for (const who of want) {
        if (now < (retry.current[who]?.at ?? 0)) continue;
        const org = orgsRef.current.find((o) => o.username === who);
        if (org) readBuilds(org);
      }
      for (const b of buildsRef.current) {
        if (!b.errorsPending || !b.errorsMissed || now < (b.errorsNextAt ?? 0)) continue;
        const org = orgsRef.current.find((o) => o.username === b.hub);
        if (org) readErrors(org, b);
      }
    }, POLL_MS);
    return () => window.clearInterval(id);
  }, [readBuilds, readErrors]);

  useEffect(() => {
    if (visible && picked && !versions[picked] && loadingVersions !== picked) loadVersions(picked);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, picked]);

  const list = useMemo(() => {
    const all = packages && packages.hub === hubName ? packages.list : [];
    const q = search.trim().toLowerCase();
    return q ? all.filter((p) => `${p.name} ${p.namespace ?? ''} ${p.alias ?? ''} ${p.description ?? ''}`.toLowerCase().includes(q)) : all;
  }, [packages, hubName, search]);
  const pkg = (packages?.list ?? []).find((p) => p.id === picked) ?? null;
  const wide = width >= 900;

  const header = (
    <div data-tauri-drag-region style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, padding: pad }}>
      <div data-tauri-drag-region style={{ flex: '1 1 260px', minWidth: 0 }}>
        <h1 style={{ margin: 0, fontSize: t.h1, lineHeight: 1.2, fontWeight: Number(t.h1w), letterSpacing: '-0.01em' }}>Packages</h1>
        <p style={{ margin: '3px 0 0', display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, color: t.text2, minWidth: 0 }}>
          {hub ? (
            <>
              <span>Dev Hub</span>
              <KindAvatar kind={hub.kind} size={16} letter radius="4px" />
              {hubs.length > 1 ? (
                // The name shows as text with a chevron, so the menu is as wide as the name
                // and not the longest one; the native menu sits invisibly on top of it.
                <span className="od-hubpick" style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', gap: 3, minWidth: 0, maxWidth: 260, height: 22, padding: '0 5px', margin: '0 -5px', borderRadius: 6, color: t.text }}>
                  <strong style={{ fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{hub.name}</strong>
                  <ChevronsUpDown size={12} strokeWidth={2.2} aria-hidden style={{ flex: '0 0 auto', color: t.text2 }} />
                  <select aria-label="Dev Hub" value={hub.username} onChange={(e) => pickHub(e.target.value)} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', opacity: 0, cursor: 'pointer', fontSize: 12.5 }}>
                    {hubs.map((o) => (
                      <option key={o.username} value={o.username}>
                        {o.name}
                      </option>
                    ))}
                  </select>
                </span>
              ) : (
                <strong style={{ fontWeight: 600, color: t.text }}>{hub.name}</strong>
              )}
              {active && active.username !== hub.username && (
                <span title={`Install puts package versions in the active connection, ${active.name}`} style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  · Installs go to <strong style={{ fontWeight: 600, color: t.text }}>{active.name}</strong>
                </span>
              )}
            </>
          ) : (
            'Unlocked and managed packages, their versions and installs'
          )}
        </p>
      </div>
      {hub && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <IconButton
            label="Refresh"
            {...refreshProps(mac, 'Refresh', { what: 'Refresh the packages' })}
            onClick={() => {
              load();
              readBuilds(hub);
            }}
            disabled={loading} style={{ width: 32, height: 32, border: t.btnBorder, background: t.btnBg }}>
            {loading ? <Spinner size={14} /> : <RefreshCw size={15} strokeWidth={2} />}
          </IconButton>
          <SecondaryButton onClick={() => setDialog({ kind: 'install', pkg: null, v: null })} title="Install any package version by its ID (04t…)" style={{ height: 32 }}>
            <Download size={15} strokeWidth={2} aria-hidden />
            Install by ID
          </SecondaryButton>
          {!(error !== null && packagingOff(errorText(error))) && (
            <PrimaryButton onClick={() => setDialog({ kind: 'create' })} style={{ height: 32 }}>
              <Plus size={15} strokeWidth={2.4} aria-hidden />
              New package
            </PrimaryButton>
          )}
        </div>
      )}
    </div>
  );

  let body: ReactNode;
  if (!hub) {
    body = (
      <Empty Icon={Package} title={s.orgs.length ? 'Connect a Dev Hub to see its packages' : 'Add a Dev Hub to see its packages'}>
        Packages live in a Dev Hub: a production or Developer Edition org with Dev Hub turned on in Setup. Add it as a connection, and sfDesk lists its packages here.
        <div style={{ marginTop: 14 }}>
          <PrimaryButton
            onClick={() => {
              act.showView('connections');
              act.openAdd();
            }}
          >
            Add connection
          </PrimaryButton>
        </div>
      </Empty>
    );
  } else if (error !== null && packagingOff(errorText(error))) {
    body = (
      <Empty Icon={Package} title={`Packaging isn’t turned on in ${hub.name}`}>
        {hub.name} has Dev Hub on, but Salesforce doesn’t let it hold packages yet. In its Setup, open Dev Hub and turn on <strong>Unlocked Packages and Second-Generation Managed Packages</strong>. Your user also needs the <strong>Create and Update Second-Generation Packages</strong> permission.
        {hubs.length > 1 && ' Or pick another Dev Hub at the top.'}
        <div style={{ marginTop: 14, display: 'flex', justifyContent: 'center', gap: 8 }}>
          <SecondaryButton onClick={() => act.openOrg(hub, 'setup')}>
            <ExternalLink size={14} strokeWidth={2} aria-hidden />
            Open {hub.name} Setup
          </SecondaryButton>
          <PrimaryButton onClick={() => load()}>Check again</PrimaryButton>
        </div>
      </Empty>
    );
  } else {
    const listPane = (
      <div style={{ flex: wide ? '0 0 320px' : '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, overflow: 'hidden' }}>
        <div style={{ padding: 8, borderBottom: `1px solid ${t.divider}`, background: t.dlgFootSticky }}>
          <SearchField value={search} onChange={setSearch} placeholder="Search packages" width="100%" />
        </div>
        <div role="listbox" aria-label="Packages" style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto' }}>
          {error !== null ? (
            <div style={{ padding: 10 }}>
              <RunError error={error} org={hub} />
            </div>
          ) : !packages || packages.hub !== hubName ? (
            <span role="status" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: 14, fontSize: 12.5, color: t.text2 }}>
              <Spinner size={12} />
              Reading {hub.name}’s packages…
            </span>
          ) : !packages.list.length ? (
            <div style={{ padding: '28px 16px', textAlign: 'center', fontSize: 13, lineHeight: 1.5, color: t.text2 }}>
              No packages in {hub.name} yet.
              <br />
              Create one from a folder of your project.
            </div>
          ) : !list.length ? (
            <div style={{ padding: '28px 16px', textAlign: 'center', fontSize: 13, color: t.text2 }}>No packages match.</div>
          ) : (
            list.map((p) => (
              <PackageRow
                key={p.id}
                p={p}
                current={p.id === picked}
                building={builds.some((b) => b.packageId === p.id && b.hub === hubName && !buildDone(b))}
                onClick={() => {
                  setPicked(p.id);
                  if (!wide) setDetailOnly(true);
                }}
              />
            ))
          )}
        </div>
      </div>
    );
    const detail = pkg ? (
      <PackageDetail
        key={pkg.id}
        pkg={pkg}
        hub={hub}
        active={active}
        versions={versions[pkg.id] ?? null}
        loading={loadingVersions === pkg.id}
        error={versionsError}
        builds={builds.filter((b) => b.packageId === pkg.id && b.hub === hub.username)}
        behind={behind[hub.username] ?? null}
        show={prefs.show}
        onShow={(show) => savePrefs({ show })}
        onBack={wide ? null : () => setDetailOnly(false)}
        onRefresh={() => {
          loadVersions(pkg.id);
          readBuilds(hub);
        }}
        onBuild={() => setDialog({ kind: 'build', pkg })}
        onPromote={(v) => setDialog({ kind: 'promote', pkg, v })}
        onInstall={(v) => setDialog({ kind: 'install', pkg, v })}
        onDismissBuild={(id) => setBuilds((p) => p.filter((b) => b.id !== id))}
      />
    ) : (
      <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24, fontSize: 13, color: t.text2, borderRadius: t.cardRadius, border: `1px solid ${t.divider}` }}>{packages?.list.length ? 'Pick a package to see its versions.' : ''}</div>
    );
    body = (
      <div style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', gap: 12, padding: '0 18px 14px' }}>
        {(wide || !detailOnly || !pkg) && listPane}
        {(wide || (detailOnly && pkg)) && <div style={{ flex: '1 1 0', minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>{detail}</div>}
      </div>
    );
  }

  return (
    <div ref={pageRef} style={{ flex: '1 1 auto', minHeight: 0, display: visible ? 'flex' : 'none', flexDirection: 'column' }}>
      {header}
      {body}
      {dialog?.kind === 'build' && hub && (
        <BuildDialog
          hub={hub}
          pkg={dialog.pkg}
          prefs={prefs}
          savePrefs={savePrefs}
          onClose={() => setDialog(null)}
          onStarted={(b) => {
            setBuilds((p) => [{ ...b.build, hub: hub.username, packageName: dialog.pkg.name, packageId: b.build.packageId ?? dialog.pkg.id, requested: b.requested, versionName: b.name, skipped: b.skipped }, ...p.filter((x) => x.id !== b.build.id)]);
            setDialog(null);
          }}
        />
      )}
      {dialog?.kind === 'promote' && hub && (
        <PromoteDialog
          hub={hub}
          pkg={dialog.pkg}
          v={dialog.v}
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            loadVersions(dialog.pkg.id);
          }}
        />
      )}
      {dialog?.kind === 'install' && <InstallDialog org={active} pkg={dialog.pkg} v={dialog.v} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'create' && hub && (
        <CreateDialog
          hub={hub}
          prefs={prefs}
          savePrefs={savePrefs}
          onClose={() => setDialog(null)}
          onCreated={() => {
            setDialog(null);
            load();
          }}
        />
      )}
    </div>
  );
}

function Empty({ Icon, title, children }: { Icon: typeof Package; title: string; children: ReactNode }) {
  const { t } = useUi();
  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, padding: '48px 16px', textAlign: 'center', borderTop: `1px solid ${t.divider}` }}>
      <span aria-hidden style={{ width: 56, height: 56, borderRadius: t.avatarRadiusLg, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: t.chipBg, color: t.accentText }}>
        <Icon size={28} strokeWidth={1.7} />
      </span>
      <strong style={{ fontSize: 16 }}>{title}</strong>
      <div style={{ maxWidth: 440, fontSize: 13, lineHeight: 1.5, color: t.text2 }}>{children}</div>
    </div>
  );
}

function TypeBadge({ type }: { type: PackageInfo['type'] }) {
  if (!type) return null;
  return (
    <Badge tone={type === 'Managed' ? 'orange' : 'slate'} title={type === 'Managed' ? 'Managed: for AppExchange. Its code is hidden from subscribers.' : 'Unlocked: for your own orgs. Admins can see and change its metadata.'}>
      {type}
    </Badge>
  );
}

function PackageRow({ p, current, building, onClick }: { p: PackageInfo; current: boolean; building: boolean; onClick: () => void }) {
  const { t, selBg } = useUi();
  return (
    <button type="button" role="option" aria-selected={current} onClick={onClick} className="od-row" style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 10, padding: '9px 12px', border: 0, borderBottom: `1px solid ${t.divider}`, background: current ? selBg : 'transparent', boxShadow: current ? `inset 2px 0 0 ${t.accent}` : undefined, color: t.text, textAlign: 'left' }}>
      <span aria-hidden style={{ flex: '0 0 auto', width: 30, height: 30, borderRadius: 8, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: t.chipBg, color: t.accentText }}>
        <Package size={16} strokeWidth={1.8} />
      </span>
      <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <strong style={{ fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.name}</strong>
          {building && <Spinner size={11} />}
        </span>
        <span style={{ fontSize: 12, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.namespace ? `${p.namespace} namespace` : (p.description ?? (p.type === 'Unlocked' ? 'No namespace' : ''))}</span>
      </span>
      <TypeBadge type={p.type} />
    </button>
  );
}

// ---------------------------------------------------------------------------
// One package
// ---------------------------------------------------------------------------

function IdChip({ label, id }: { label: string; id: string | null }) {
  const { t } = useUi();
  const copy = useCopy();
  if (!id) return null;
  return (
    <button type="button" onClick={() => copy(id, `the ${label.toLowerCase()}`)} title={`Copy ${id}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, height: 24, padding: '0 8px', borderRadius: 6, border: `1px solid ${t.divider}`, background: t.fieldBg, color: t.text, fontSize: 12 }}>
      <span style={{ color: t.text2 }}>{label}</span>
      <span style={{ fontFamily: t.mono, fontSize: 11.5 }}>{id}</span>
      <Copy size={11} strokeWidth={2} aria-hidden style={{ color: t.text2 }} />
    </button>
  );
}

function PackageDetail({
  pkg,
  hub,
  active,
  versions,
  loading,
  error,
  builds,
  behind,
  show,
  onShow,
  onBack,
  onRefresh,
  onBuild,
  onPromote,
  onInstall,
  onDismissBuild,
}: {
  pkg: PackageInfo;
  hub: Org;
  active: Org | null;
  versions: VersionInfo[] | null;
  loading: boolean;
  error: unknown;
  builds: Followed[];
  behind: unknown;
  show: Prefs['show'];
  onShow: (s: Prefs['show']) => void;
  onBack: (() => void) | null;
  onRefresh: () => void;
  onBuild: () => void;
  onPromote: (v: VersionInfo) => void;
  onInstall: (v: VersionInfo) => void;
  onDismissBuild: (id: string) => void;
}) {
  const { t } = useUi();
  const copy = useCopy();
  const all = versions ?? [];
  const shown = all.filter((v) => (show === 'released' ? v.released : show === 'beta' ? !v.released : true));
  const latest = all.find((v) => v.released) ?? null;
  // The version ID gets its own column when there's room; it's always in each row's menu.
  const [boxRef, boxWidth] = useWidth(800);
  const showId = boxWidth >= 720;
  // Running builds lead the list until their version is in it. A version that's
  // built but still validating shows on its own row.
  const listed = new Set(all.map((v) => v.versionId));
  const running = builds
    .filter((b) => !buildDone(b) && !(b.versionId && listed.has(b.versionId)))
    .sort((a, b) => (sfTime(b.created, 'local') ?? 0) - (sfTime(a.created, 'local') ?? 0));
  const live = show === 'released' ? [] : running;
  const validating = new Set(builds.filter((b) => buildValidating(b) && b.versionId).map((b) => b.versionId as string));
  const failed = builds.filter((b) => b.status === 'Error');
  // Builds show while versions are still being read, or couldn't be.
  const table = (withVersions: boolean) =>
    !withVersions && !live.length ? null : (
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
        <thead>
          <tr style={{ position: 'sticky', top: 0, zIndex: 1, background: t.dlgFootSticky }}>
            {['Version', 'Status', 'Coverage', 'Built', ...(showId ? ['Version ID'] : []), ''].map((h, i) => (
              <th key={i} scope="col" style={{ padding: '7px 10px', borderBottom: `1px solid ${t.divider}`, textAlign: 'left', fontSize: 11.5, fontWeight: 600, color: t.text2, whiteSpace: 'nowrap', textTransform: 'uppercase', letterSpacing: '0.04em', paddingLeft: i === 0 ? 16 : 10 }}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {live.map((b) => (
            <BuildRow key={b.id} b={b} hub={hub} typical={typicalBuildSeconds(all, b.skipped)} showId={showId} behind={behind} />
          ))}
          {withVersions &&
            shown.map((v) => (
              <VersionRow key={v.versionId} v={v} active={active} showId={showId} orgDependent={pkg.orgDependent} validating={validating.has(v.versionId)} onPromote={() => onPromote(v)} onInstall={() => onInstall(v)} />
            ))}
        </tbody>
      </table>
    );
  return (
    <div ref={boxRef} style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, overflow: 'hidden' }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '14px 16px', borderBottom: `1px solid ${t.divider}` }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
          {onBack && (
            <IconButton label="Back to packages" onClick={onBack} style={{ flex: '0 0 auto', width: 28, height: 28, marginLeft: -6 }}>
              <ArrowLeft size={15} strokeWidth={2} />
            </IconButton>
          )}
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <h2 style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>{pkg.name}</h2>
              <TypeBadge type={pkg.type} />
              {pkg.namespace && <Badge tone="slate">{pkg.namespace}</Badge>}
              {pkg.orgDependent && (
                <Badge tone="amber" title="Validated against the org it's installed in, not on its own.">
                  Org-dependent
                </Badge>
              )}
            </div>
            {pkg.description && <p style={{ margin: '4px 0 0', fontSize: 13, lineHeight: 1.45, color: t.text2 }}>{pkg.description}</p>}
          </div>
          <PrimaryButton onClick={onBuild} style={{ flex: '0 0 auto', height: 30 }}>
            <Hammer size={14} strokeWidth={2.2} aria-hidden />
            New version
          </PrimaryButton>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          <IdChip label="Package ID" id={pkg.id} />
          <IdChip label="Subscriber ID" id={pkg.subscriberId} />
          {latest && (
            <button type="button" onClick={() => copy(installLink(latest.versionId), `the install link for ${latest.version}`)} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, height: 24, padding: '0 8px', borderRadius: 6, border: `1px solid ${t.divider}`, background: t.fieldBg, color: t.accentText, fontSize: 12 }}>
              <Copy size={11} strokeWidth={2} aria-hidden />
              Install link for {latest.version}
            </button>
          )}
        </div>
      </div>

      {failed.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '12px 16px', borderBottom: `1px solid ${t.divider}` }}>
          {failed.map((b) => (
            <BuildCard key={b.id} b={b} onDismiss={() => onDismissBuild(b.id)} />
          ))}
        </div>
      )}

      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 16px' }}>
        <h3 style={{ margin: 0, fontSize: 13, fontWeight: 700 }}>Versions</h3>
        <Tabs
          label="Show versions"
          value={show}
          onChange={onShow}
          items={[
            { key: 'all', label: 'All', count: all.length },
            { key: 'released', label: 'Released', count: all.filter((v) => v.released).length },
            { key: 'beta', label: 'Beta', count: all.filter((v) => !v.released).length },
          ]}
        />
        {running.length > 0 && show === 'released' && (
          <button type="button" onClick={() => onShow('beta')} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: 0, border: 0, background: 'transparent', color: t.accentText, fontSize: 12.5 }}>
            <Spinner size={11} />
            {running.length === 1 ? 'A version is building' : `${running.length} versions are building`}
          </button>
        )}
        <span style={{ flex: 1 }} />
        <IconButton label="Refresh versions" onClick={onRefresh} disabled={loading} style={{ width: 28, height: 28 }}>
          {loading ? <Spinner size={13} /> : <RefreshCw size={14} strokeWidth={2} />}
        </IconButton>
      </div>

      <div style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto', borderTop: `1px solid ${t.divider}` }}>
        {error !== null && !versions ? (
          <>
            {table(false)}
            <div style={{ padding: 12 }}>
              <RunError error={error} org={hub} />
            </div>
          </>
        ) : !versions ? (
          <>
            {table(false)}
            <span role="status" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: 14, fontSize: 12.5, color: t.text2 }}>
              <Spinner size={12} />
              Reading versions and their code coverage…
            </span>
          </>
        ) : !shown.length && !live.length ? (
          <div style={{ padding: '28px 16px', textAlign: 'center', fontSize: 13, color: t.text2 }}>{all.length ? 'No versions here.' : 'No versions yet. Build the first one from your project.'}</div>
        ) : (
          table(true)
        )}
      </div>
    </div>
  );
}

/** A build that failed, with Salesforce's errors, until it's dismissed. */
function BuildCard({ b, onDismiss }: { b: Followed; onDismiss: () => void }) {
  const { t, tone } = useUi();
  const [bg, fg] = tone(buildTone(b.status));
  const started = sfTime(b.created, 'local');
  return (
    <div role="status" style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '9px 12px', borderRadius: t.bannerRadius, background: bg, color: fg, fontSize: 13 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <TriangleAlert size={15} strokeWidth={2} aria-hidden />
        <span style={{ flex: 1, minWidth: 0 }}>
          <strong style={{ fontWeight: 600 }}>{b.afterValidation ? `${b.version ?? 'The new version'} failed validation` : b.requested ? `${b.requested} didn’t build` : 'A new version didn’t build'}</strong>
          <span style={{ opacity: 0.85 }}>
            {b.tag ? ` · tag ${b.tag}` : ''}
            {started !== null ? ` · started ${ago(new Date(started).toISOString())}` : ''}
          </span>
        </span>
        <CloseButton onClick={onDismiss} label="Dismiss" />
      </div>
      {b.errorsPending && !b.errors.length && (
        <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: t.text }}>
          <Spinner size={10} />
          {b.errorsMissed ? 'Couldn’t reach Salesforce for its errors just now. Trying again…' : 'Reading Salesforce’s errors…'}
        </span>
      )}
      {b.errors.length > 0 && (
        <ul style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 2, fontSize: 12, lineHeight: 1.45, color: t.text, userSelect: 'text', WebkitUserSelect: 'text' }}>
          {b.errors.slice(0, 12).map((e, i) => (
            <li key={i} style={{ overflowWrap: 'anywhere' }}>
              {e}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** "4 min", "1 h 5 min": how long something has run. */
function runFor(ms: number): string {
  const m = Math.floor(ms / 60_000);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
}

/**
 * A version being built, at the top of the versions list: where Salesforce is
 * with it, as steps on a bar (it reports steps, not a percentage), how long it
 * has taken so far, and how long recent builds of the package took.
 */
function BuildRow({ b, hub, typical, showId, behind }: { b: Followed; hub: Org; typical: number | null; showId: boolean; behind: unknown }) {
  const { t } = useUi();
  const copy = useCopy();
  useTick(15_000);
  const cell = { padding: '9px 10px', borderBottom: `1px solid ${t.divider}`, verticalAlign: 'top' as const };
  const queued = b.status === 'Queued';
  const checking = buildValidating(b);
  const step = buildStep(b.status);
  const started = sfTime(b.created, 'local');
  const so = started === null ? null : Math.max(0, Date.now() - started);
  const what = queued ? 'Waiting for the Dev Hub to start it' : checking ? 'Built. Salesforce is still validating it' : buildStatusText(b.status);
  const timing = [
    so === null ? null : so < 60_000 ? (queued ? 'Queued just now' : 'Started just now') : `${runFor(so)} ${queued ? 'in the queue' : 'so far'}`,
    typical !== null && !checking ? `recent builds took ${aboutMinutes(typical)}` : null,
    checking ? 'you can install it for testing now' : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const report = `sf package version create report --package-create-request-id ${b.id} --target-dev-hub ${shellArg(hub.target)}`;
  return (
    <tr>
      <td style={{ ...cell, paddingLeft: 16 }}>
        <div style={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{b.version ?? b.requested ?? 'New version'}</div>
        <div style={{ fontSize: 12, color: t.text2 }}>{[b.versionName, b.tag && `tag ${b.tag}`, b.branch && `branch ${b.branch}`].filter(Boolean).join(' · ')}</div>
      </td>
      <td colSpan={showId ? 4 : 3} style={cell}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxWidth: 560 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <Badge tone="slate" style={queued ? undefined : { background: t.chipBg, color: t.accentText }}>
              {!queued && <Spinner size={9} width={1.6} />}
              {queued ? 'Queued' : checking ? 'Validating' : 'Building'}
            </Badge>
            <span role="status" style={{ flex: 1, minWidth: 0, fontWeight: 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {what}
            </span>
            {!queued && !checking && b.status !== 'InProgress' && (
              <span style={{ flex: '0 0 auto', fontSize: 12, color: t.text2, fontVariantNumeric: 'tabular-nums' }}>
                Step {step} of {BUILD_STEPS.length}
              </span>
            )}
          </div>
          <StepBar step={step} label={what} />
          {timing && <span style={{ fontSize: 12, color: t.text2 }}>{timing.charAt(0).toUpperCase() + timing.slice(1)}</span>}
          {behind !== null && (
            <span title={errorText(behind)} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: t.text2 }}>
              <Spinner size={10} />
              Couldn’t reach Salesforce just now. Trying again…
            </span>
          )}
        </div>
      </td>
      <td style={{ ...cell, textAlign: 'right', paddingRight: 12 }}>
        <MenuButton
          iconOnly
          Icon={Ellipsis}
          label={`Actions for ${b.requested ?? 'the new version'}`}
          items={[
            { label: 'Copy build request ID', onPick: () => copy(b.id, 'the build request ID') },
            { label: 'Copy the command that shows its status', onPick: () => copy(report, 'the command') },
          ]}
        />
      </td>
    </tr>
  );
}

/** The build's steps as a bar: done ones filled, the one under way moving. */
function StepBar({ step, label }: { step: number; label: string }) {
  const { t } = useUi();
  const n = BUILD_STEPS.length;
  return (
    <span role="progressbar" aria-label="Build progress" aria-valuemin={0} aria-valuemax={n} aria-valuenow={Math.max(0, Math.min(n, step - 1))} aria-valuetext={label} style={{ display: 'flex', gap: 3 }}>
      {BUILD_STEPS.map((name, i) => {
        const done = i < step - 1;
        const now = i === step - 1;
        return (
          <span key={name} title={buildStatusText(name)} className={now ? 'od-step-now' : undefined} style={{ position: 'relative', flex: 1, height: 6, borderRadius: 3, overflow: 'hidden', background: done ? t.accent : t.codeBg, ['--od-sweep' as string]: t.accent }}>
            {now && <span aria-hidden style={{ position: 'absolute', inset: 0, background: t.accent, opacity: 0.4 }} />}
          </span>
        );
      })}
    </span>
  );
}

function VersionRow({ v, active, showId, orgDependent, validating, onPromote, onInstall }: { v: VersionInfo; active: Org | null; showId: boolean; orgDependent: boolean; validating: boolean; onPromote: () => void; onInstall: () => void }) {
  const { t } = useUi();
  const copy = useCopy();
  const cell = { padding: '8px 10px', borderBottom: `1px solid ${t.divider}`, verticalAlign: 'top' as const };
  const problem = validating ? 'still validating' : promoteBlocker(v, orgDependent);
  const none = v.coverage === null ? noCoverageReason(v, orgDependent) : null;
  return (
    <tr>
      <td style={{ ...cell, paddingLeft: 16 }}>
        <div style={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{v.version ?? '–'}</div>
        <div style={{ fontSize: 12, color: t.text2 }}>
          {[v.name, v.tag && `tag ${v.tag}`, v.branch && `branch ${v.branch}`].filter(Boolean).join(' · ')}
        </div>
        {v.description && (
          <div title={v.description} style={{ maxWidth: 360, fontSize: 12, color: t.text2, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
            {v.description}
          </div>
        )}
      </td>
      <td style={cell}>
        <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: 4 }}>
          <Badge tone={v.released ? 'green' : 'amber'}>{v.released ? 'Released' : 'Beta'}</Badge>
          {v.passwordProtected && (
            <Badge tone="gray" title="Needs an installation key">
              Key
            </Badge>
          )}
          {validating && (
            <Badge tone="slate" title="Built with async validation, and Salesforce is still validating it. You can install it for testing now, and release it once validation passes." style={{ background: t.chipBg, color: t.accentText }}>
              <Spinner size={9} width={1.6} />
              Validating
            </Badge>
          )}
        </span>
      </td>
      <td style={cell}>
        {v.coverage !== null ? (
          <Badge tone={coverageTone(v.coverage)} title={v.coverage < 75 ? 'Apex code coverage. Releasing needs at least 75%.' : 'Apex code coverage'}>
            {Math.round(v.coverage)}%
          </Badge>
        ) : (
          <span title={none?.why} style={{ color: t.text2, whiteSpace: 'nowrap', cursor: 'help' }}>
            {none?.text}
          </span>
        )}
      </td>
      <td style={{ ...cell, whiteSpace: 'nowrap' }}>
        <div>{day(v.created)}</div>
        {v.createdBy && <div style={{ fontSize: 12, color: t.text2 }}>{v.createdBy}</div>}
      </td>
      {showId && (
        <td style={cell}>
          <button type="button" onClick={() => copy(v.versionId, `${v.version ?? 'the version'}’s ID`)} title="Copy" style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: 0, border: 0, background: 'transparent', color: t.text, fontFamily: t.mono, fontSize: 11.5 }}>
            {v.versionId}
            <Copy size={11} strokeWidth={2} aria-hidden style={{ color: t.text2 }} />
          </button>
        </td>
      )}
      <td style={{ ...cell, textAlign: 'right', paddingRight: 12 }}>
        <MenuButton
          iconOnly
          Icon={Ellipsis}
          label={`Actions for ${v.version ?? 'this version'}`}
          items={[
            { label: active ? `Install in ${active.name}…` : 'Install… (choose a connection first)', onPick: onInstall, disabled: !active },
            { label: 'Copy version ID', onPick: () => copy(v.versionId, `${v.version ?? 'the version'}’s ID`) },
            { label: 'Copy install link', onPick: () => copy(installLink(v.versionId), 'the install link') },
            { label: 'Copy sandbox install link', onPick: () => copy(installLink(v.versionId, true), 'the sandbox install link') },
            { label: v.released ? 'Released' : problem ? `Can’t release: ${problem}` : 'Release this version…', onPick: onPromote, disabled: v.released || !!problem },
          ]}
        />
      </td>
    </tr>
  );
}

// ---------------------------------------------------------------------------
// The project a version or package comes from
// ---------------------------------------------------------------------------

interface ProjectPrefs {
  project: string | null;
  recent: string[];
}

/**
 * The project a page works on: opened from a folder, checked for sfdx-project.json,
 * remembered with recent ones. The active connection's own folder comes first, and
 * opens again whenever another connection with a folder becomes active.
 */
export function useProject<P extends ProjectPrefs>(prefs: P, savePrefs: (p: Partial<P> | ((prev: P) => Partial<P>)) => void, fallback: () => string | null = analyzerProject) {
  const [project, setProject] = useState<Project | null>(null);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const linked = useLinkedProject();
  // Only the folder asked for last counts: an earlier one that answers later is dropped.
  const asked = useRef(0);
  const open = useCallback(
    async (raw: string) => {
      const n = ++asked.current;
      const b = await getBackend();
      const home = await b.homeDir().catch(() => null);
      const path = cleanFolder(raw, home);
      if (!path || n !== asked.current) return;
      setOpening(true);
      setError(null);
      try {
        const p = await b.projectInspect(path);
        if (n !== asked.current) return;
        if (!p.sfdx) throw new Error('That folder has no sfdx-project.json. Choose the project’s root folder.');
        setProject(p);
        savePrefs((prev) => ({ project: p.path, recent: rememberProject(prev.recent, p.path) }) as Partial<P>);
      } catch (e) {
        if (n === asked.current) setError(e instanceof Error ? e.message : errorText(e));
      } finally {
        if (n === asked.current) setOpening(false);
      }
    },
    [savePrefs],
  );
  useEffect(() => {
    const start = linked ?? prefs.project ?? fallback();
    if (start) open(start);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Settings arrive after the first render, and the active connection can change.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (linked) open(linked);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linked]);
  return { project, opening, error, open };
}

function ProjectField({ project, opening, error, onOpen, recent }: { project: Project | null; opening: boolean; error: string | null; onOpen: (p: string) => void; recent: string[] }) {
  const { t } = useUi();
  const [home, setHome] = useState<string | null>(null);
  useEffect(() => {
    getBackend()
      .then((b) => b.homeDir())
      .then(setHome)
      .catch(() => {});
  }, []);
  const choose = async () => {
    const b = await getBackend();
    const p = await b.pickFolder('Choose the project folder', project?.path ?? home).catch(() => null);
    if (p) onOpen(p);
  };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <span style={{ fontSize: 12.5, fontWeight: 600 }}>Project</span>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px', borderRadius: t.fieldRadius, border: t.fieldBorder, background: t.fieldBg }}>
        {opening ? <Spinner size={14} /> : <FolderOpen size={16} strokeWidth={1.8} aria-hidden style={{ color: t.accentText, flex: '0 0 auto' }} />}
        <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
          <strong style={{ fontSize: 13, fontWeight: 600 }}>{project ? project.name : 'No project chosen'}</strong>
          <span style={{ fontSize: 12, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{project ? tilde(project.path, home) : 'The folder with your sfdx-project.json'}</span>
        </span>
        {recent.filter((r) => r !== project?.path).length > 0 && (
          <MenuButton iconOnly Icon={Ellipsis} label="Recent projects" items={recent.filter((r) => r !== project?.path).map((r) => ({ label: `${folderName(r)}  ·  ${tilde(r, home)}`, onPick: () => onOpen(r) }))} />
        )}
        <SecondaryButton onClick={choose} style={{ height: 28, padding: '0 10px', fontSize: 12.5 }}>
          Choose…
        </SecondaryButton>
      </div>
      {error && <span style={{ fontSize: 12, color: t.danger }}>{error}</span>}
    </div>
  );
}

function Labeled({ id, label, hint, children }: { id: string; label: string; hint?: ReactNode; children: ReactNode }) {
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

function DialogTitle({ id, title, sub, onClose }: { id: string; title: string; sub?: ReactNode; onClose: () => void }) {
  const { t } = useUi();
  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, padding: '18px 24px 14px' }}>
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
// Building a version
// ---------------------------------------------------------------------------

function BuildDialog({ hub, pkg, prefs, savePrefs, onClose, onStarted }: { hub: Org; pkg: PackageInfo; prefs: Prefs; savePrefs: (p: Partial<Prefs> | ((prev: Prefs) => Partial<Prefs>)) => void; onClose: () => void; onStarted: (b: { build: BuildInfo; requested: string | null; name: string | null; skipped: boolean }) => void }) {
  const { s, act } = useStore();
  const { t } = useUi();
  const { project, opening, error: projectError, open } = useProject(prefs, savePrefs);
  const found = project?.sfdx ? projectPackage(project.sfdx.packageDirectories, project.sfdx.packageAliases, pkg.id) : null;
  const [number, setNumber] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [useKey, setUseKey] = useState(pkg.type === 'Managed');
  const [key, setKey] = useState('');
  const [coverage, setCoverage] = useState(true);
  const [skip, setSkip] = useState(false);
  const [asyncValidation, setAsyncValidation] = useState(false);
  const [branch, setBranch] = useState('');
  const [tag, setTag] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const filledFor = useRef<string | null>(null);
  useEffect(() => {
    if (!found || filledFor.current === found.dir.path) return;
    filledFor.current = found.dir.path;
    setNumber(nextVersionNumber(found.dir));
    setName(found.dir.versionName ?? '');
    setDescription(found.dir.versionDescription ?? '');
  }, [found]);

  const problem = !project
    ? 'Choose the project to build from.'
    : !found
      ? `${project.name}’s sfdx-project.json has no folder for ${pkg.name}. Add the package to packageDirectories and packageAliases, or choose another project.`
      : number.trim() && !validVersionNumber(number)
        ? 'Write the version number like 1.2.0.NEXT.'
        : (argProblem(name, 'version name') ?? argProblem(description, 'description') ?? argProblem(branch, 'branch') ?? argProblem(tag, 'tag') ?? (useKey ? (!key.trim() ? 'Enter the installation key, or build without one.' : argProblem(key, 'key')) : null));

  const input: BuildInput | null = project && found
    ? {
        hub: hub.username,
        project: project.path,
        packageId: pkg.id,
        versionNumber: number.trim() || null,
        versionName: name.trim() || null,
        versionDescription: description.trim() || null,
        key: useKey ? key : null,
        codeCoverage: coverage && !skip,
        skipValidation: skip,
        asyncValidation: asyncValidation && !skip,
        branch: branch.trim() || null,
        tag: tag.trim() || null,
      }
    : null;
  const line = input
    ? `cd ${input.project} && sf package version create --package ${pkg.id} ${input.key ? '--installation-key <installation key>' : '--installation-key-bypass'}${input.versionNumber ? ` --version-number ${input.versionNumber}` : ''}${input.codeCoverage ? ' --code-coverage' : ''}${input.skipValidation ? ' --skip-validation' : ''}${input.asyncValidation ? ' --async-validation' : ''} --target-dev-hub ${shellArg(hub.target)} --wait 0 --json`
    : '';

  const start = async () => {
    if (!input || problem) return;
    setBusy(true);
    setError(null);
    try {
      const r = await act.tool(hub, line, (b) => b.packageBuild(input));
      const b = normalizeBuild(r.result);
      act.toast(`Building ${pkg.name}. sfDesk lets you know when it’s done.`);
      onStarted({ build: b, requested: input.versionNumber, name: input.versionName, skipped: input.skipValidation });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal onClose={onClose} labelledBy="od-build-title" width={600}>
      <DialogTitle id="od-build-title" title={`New version of ${pkg.name}`} sub={`Built by ${hub.name} from your project. It starts as a beta you can install in scratch orgs and sandboxes; release it to install it in production.`} onClose={onClose} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14, padding: '0 24px' }}>
        <ProjectField project={project} opening={opening} error={projectError} onOpen={open} recent={prefs.recent} />
        {project && found && (
          <span style={{ marginTop: -8, fontSize: 12, color: t.text2 }}>
            Builds the <strong style={{ color: t.text, fontFamily: t.mono, fontWeight: 600 }}>{found.dir.path}</strong> folder ({found.alias}).
          </span>
        )}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}>
          <Labeled id="od-b-num" label="Version number" hint="NEXT picks the next build number">
            <input id="od-b-num" value={number} onChange={(e) => setNumber(e.target.value)} placeholder="1.0.0.NEXT" spellCheck={false} style={{ ...fieldStyle(t), fontFamily: t.mono, fontSize: 12.5 }} />
          </Labeled>
          <Labeled id="od-b-name" label="Version name">
            <input id="od-b-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Spring" style={fieldStyle(t)} />
          </Labeled>
        </div>
        <Labeled id="od-b-desc" label="Description">
          <input id="od-b-desc" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What’s new in this version" style={fieldStyle(t)} />
        </Labeled>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <span style={{ fontSize: 12.5, fontWeight: 600 }}>Installation key</span>
          <Tabs
            label="Installation key"
            value={useKey ? 'key' : 'none'}
            onChange={(v) => setUseKey(v === 'key')}
            items={[
              { key: 'none', label: 'No key' },
              { key: 'key', label: 'Require a key' },
            ]}
            style={{ alignSelf: 'flex-start' }}
          />
          {useKey && <input type="password" aria-label="Installation key" value={key} onChange={(e) => setKey(e.target.value)} placeholder="People enter it to install this version" autoComplete="new-password" style={fieldStyle(t)} />}
          <span style={{ fontSize: 12, color: t.text2 }}>{useKey ? 'sfDesk doesn’t keep the key. Share it with the people who install.' : 'Anyone with the version’s ID can install it.'}</span>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column' }}>
          <Switch on={coverage && !skip} disabled={skip} onClick={() => setCoverage((c) => !c)} title="Code coverage" hint="Runs the Apex tests. A version needs 75% to be released." />
          <Switch on={skip} onClick={() => setSkip((x) => !x)} title="Skip validation" hint="Builds in minutes, but this version can never be released" />
          <Switch on={asyncValidation && !skip} disabled={skip} onClick={() => setAsyncValidation((x) => !x)} title="Validate afterwards" hint="The version is ready to install sooner; validation finishes in the background" />
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}>
          <Labeled id="od-b-branch" label="Branch" hint="Optional, for versions built from a branch">
            <input id="od-b-branch" value={branch} onChange={(e) => setBranch(e.target.value)} placeholder="feature-x" spellCheck={false} style={fieldStyle(t)} />
          </Labeled>
          <Labeled id="od-b-tag" label="Tag" hint="Optional, like a git tag or commit">
            <input id="od-b-tag" value={tag} onChange={(e) => setTag(e.target.value)} placeholder="v1.4.0" spellCheck={false} style={fieldStyle(t)} />
          </Labeled>
        </div>

        {s.settings.showCommands && input && <CmdLine>{line}</CmdLine>}
        {problem && project && !opening && <Note>{problem}</Note>}
        {error !== null && <ErrorAlert>{errorText(error)}</ErrorAlert>}
      </div>
      <Footer>
        <SecondaryButton onClick={onClose}>Cancel</SecondaryButton>
        <PrimaryButton onClick={start} disabled={busy || !!problem}>
          {busy && <Spinner size={13} color="#ffffff" />}
          {busy ? 'Starting…' : 'Build version'}
        </PrimaryButton>
      </Footer>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Releasing a version
// ---------------------------------------------------------------------------

function PromoteDialog({ hub, pkg, v, onClose, onDone }: { hub: Org; pkg: PackageInfo; v: VersionInfo; onClose: () => void; onDone: () => void }) {
  const { s, act } = useStore();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const line = `sf package version promote --package ${v.versionId} --target-dev-hub ${shellArg(hub.target)} --no-prompt --json`;
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      await act.tool(hub, line, (b, target) => b.packagePromote(target, v.versionId));
      act.toast(`${pkg.name} ${v.version ?? ''} is released`);
      onDone();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal onClose={onClose} labelledBy="od-promote-title" width={520}>
      <DialogTitle id="od-promote-title" title={`Release ${pkg.name} ${v.version ?? ''}?`} onClose={onClose} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '0 24px', fontSize: 13, lineHeight: 1.5 }}>
        <span>A released version can be installed in production orgs, and upgraded to from earlier releases.</span>
        <Note>
          This can’t be undone. A released version can’t be deleted{pkg.type === 'Managed' ? ', and the components in it can’t be removed from later versions' : ''}. Only one version of each major.minor.patch number can be released.
        </Note>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {v.coverage !== null && <Badge tone={coverageTone(v.coverage)}>{Math.round(v.coverage)}% code coverage</Badge>}
          <Badge tone="slate">{v.versionId}</Badge>
        </div>
        {s.settings.showCommands && <CmdLine>{line}</CmdLine>}
        {error !== null && <ErrorAlert>{errorText(error)}</ErrorAlert>}
      </div>
      <Footer>
        <SecondaryButton onClick={onClose}>Cancel</SecondaryButton>
        <PrimaryButton onClick={go} disabled={busy}>
          {busy ? <Spinner size={13} color="#ffffff" /> : <Rocket size={14} strokeWidth={2.2} aria-hidden />}
          {busy ? 'Releasing…' : 'Release version'}
        </PrimaryButton>
      </Footer>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Installing a version in the active connection
// ---------------------------------------------------------------------------

function InstallDialog({ org, pkg, v, onClose }: { org: Org | null; pkg: PackageInfo | null; v: VersionInfo | null; onClose: () => void }) {
  const { s, act } = useStore();
  const { t, tone } = useUi();
  const [id, setId] = useState(v?.versionId ?? '');
  const [key, setKey] = useState('');
  const [security, setSecurity] = useState<InstallInput['security']>('AdminsOnly');
  const [upgrade, setUpgrade] = useState<InstallInput['upgrade']>('Mixed');
  const [compile, setCompile] = useState<InstallInput['compile']>('all');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [askProd, setAskProd] = useState<ProductionOrg | null>(null);
  const [run, setRun] = useState<InstallInfo | null>(null);
  const [startedAt, setStartedAt] = useState(0);
  const [, setTick] = useState(0);
  const idOk = /^04t[A-Za-z0-9]{12}([A-Za-z0-9]{3})?$/.test(id.trim());
  const unlocked = !pkg || pkg.type !== 'Managed';
  const what = pkg && v ? `${pkg.name} ${v.version ?? ''}`.trim() : 'the package';
  const problem = !org ? 'Choose a connection to install in.' : !idOk ? 'Enter a package version ID: it starts with 04t.' : argProblem(key, 'key');
  const line = org ? `sf package install --package ${id.trim()} --target-org ${shellArg(org.target)}${key ? ' --installation-key <installation key>' : ''} --security-type ${security} --upgrade-type ${upgrade} --apex-compile ${compile} --wait 0 --no-prompt --json` : '';

  // Follow the install.
  useEffect(() => {
    if (!run || installDone(run) || !org) return;
    const timer = window.setInterval(() => {
      setTick((n) => n + 1);
    }, 1000);
    const poll = window.setInterval(() => {
      act
        .tool(org, `sf package install report --request-id ${run.id} --target-org ${shellArg(org.target)} --json`, (b, target) => b.packageInstallReport(target, run.id), true)
        .then((r) => {
          const next = normalizeInstall(r.result);
          setRun(next);
          if (next.status === 'SUCCESS') act.toast(`Installed ${what} in ${org.name}`);
        })
        .catch((e) => setError(e));
    }, 5000);
    return () => {
      window.clearInterval(timer);
      window.clearInterval(poll);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run?.id, run && installDone(run), org?.username]);

  const go = async (confirmed: string | null) => {
    if (!org || problem) return;
    setBusy(true);
    setError(null);
    setAskProd(null);
    try {
      const input: InstallInput = { target: org.username, version: id.trim(), key: key.trim() || null, security, upgrade, compile, confirmed };
      const r = await act.tool(org, line, (b) => b.packageInstall(input));
      setRun(normalizeInstall(r.result));
      setStartedAt(Date.now());
    } catch (e) {
      if (isSfError(e) && e.kind === 'production' && e.production) setAskProd(e.production);
      else setError(e);
    } finally {
      setBusy(false);
    }
  };

  const secs = startedAt ? Math.floor((Date.now() - startedAt) / 1000) : 0;
  const [warnBg, warnFg] = tone('amber');
  return (
    <Modal onClose={onClose} labelledBy="od-install-title" width={560}>
      <DialogTitle id="od-install-title" title={pkg && v ? `Install ${what}` : 'Install a package version'} sub={org ? <>In {org.name}, the active connection ({org.username}).</> : 'Choose a connection first: the package installs in the active connection.'} onClose={onClose} />
      {run ? (
        <div role="status" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, padding: '12px 24px 8px', textAlign: 'center' }}>
          {run.status === 'SUCCESS' ? <ShieldCheck size={34} strokeWidth={1.7} style={{ color: tone('green')[1] }} /> : run.status === 'ERROR' ? <TriangleAlert size={34} strokeWidth={1.7} style={{ color: tone('red')[1] }} /> : <Spinner size={28} width={3} />}
          <strong style={{ fontSize: 15 }}>{run.status === 'SUCCESS' ? `Installed in ${org?.name}` : run.status === 'ERROR' ? 'The install failed' : `Installing in ${org?.name}…`}</strong>
          {!installDone(run) && (
            <span style={{ fontSize: 12.5, color: t.text2 }}>
              {Math.floor(secs / 60)}:{String(secs % 60).padStart(2, '0')} · Salesforce installs it in the background; you can close this.
            </span>
          )}
          {run.errors.length > 0 && (
            <ul style={{ alignSelf: 'stretch', margin: 0, paddingLeft: 18, textAlign: 'left', fontSize: 12.5, lineHeight: 1.45, userSelect: 'text', WebkitUserSelect: 'text' }}>
              {run.errors.map((e, i) => (
                <li key={i}>{e}</li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14, padding: '0 24px' }}>
          {!v && (
            <Labeled id="od-i-id" label="Package version ID" hint="From the developer or the AppExchange listing: 15 or 18 characters, starting with 04t.">
              <input id="od-i-id" value={id} onChange={(e) => setId(e.target.value)} placeholder="04t…" spellCheck={false} autoComplete="off" style={{ ...fieldStyle(t), fontFamily: t.mono, fontSize: 12.5 }} />
            </Labeled>
          )}
          {(!v || v.passwordProtected) && (
            <Labeled id="od-i-key" label={v?.passwordProtected ? 'Installation key' : 'Installation key, if it has one'}>
              <input id="od-i-key" type="password" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" style={fieldStyle(t)} />
            </Labeled>
          )}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 12.5, fontWeight: 600 }}>Who gets access</span>
            <Tabs label="Who gets access" value={security} onChange={setSecurity} items={[{ key: 'AdminsOnly', label: 'Admins only' }, { key: 'AllUsers', label: 'All users' }]} style={{ alignSelf: 'flex-start' }} />
            <span style={{ fontSize: 12, color: t.text2 }}>{security === 'AdminsOnly' ? 'Only System Administrators can use it at first. Give others access with permission sets.' : 'Every profile gets access to the package’s components.'}</span>
          </div>
          {unlocked && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span style={{ fontSize: 12.5, fontWeight: 600 }}>When upgrading, components removed from the package</span>
              <Tabs
                label="Removed components"
                value={upgrade}
                onChange={setUpgrade}
                items={[
                  { key: 'Mixed', label: 'Delete what’s safe' },
                  { key: 'DeprecateOnly', label: 'Keep them' },
                  { key: 'Delete', label: 'Delete them' },
                ]}
                style={{ alignSelf: 'flex-start' }}
              />
              <span style={{ fontSize: 12, color: t.text2 }}>{upgrade === 'Mixed' ? 'Deletes components with no data, and keeps the rest as deprecated. Salesforce’s default.' : upgrade === 'DeprecateOnly' ? 'Keeps every removed component in the org, marked deprecated.' : 'Deletes every removed component, with its data, unless something else uses it.'}</span>
            </div>
          )}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 12.5, fontWeight: 600 }}>Compile Apex</span>
            <Tabs label="Compile Apex" value={compile} onChange={setCompile} items={[{ key: 'all', label: 'All Apex in the org' }, { key: 'package', label: 'Only the package’s' }]} style={{ alignSelf: 'flex-start' }} />
          </div>
          {s.settings.showCommands && org && idOk && <CmdLine>{line}</CmdLine>}
          {askProd && org && (
            <div role="alert" style={{ padding: '9px 12px', borderRadius: t.bannerRadius, background: warnBg, color: warnFg, fontSize: 13, lineHeight: 1.45 }}>
              <strong>{askProd.orgId ? `${org.name} is a production org.` : `sfDesk couldn’t check what kind of org ${org.name} is,`}</strong> {askProd.orgId ? `Salesforce reports it as ${askProd.orgName ?? 'this org'}${askProd.edition ? ` (${askProd.edition})` : ''}.` : 'so it treats it as production.'} Installing changes it for everyone who uses it.
            </div>
          )}
          {error !== null && <ErrorAlert>{errorText(error)}</ErrorAlert>}
        </div>
      )}
      <Footer>
        {run ? (
          <PrimaryButton onClick={onClose}>{installDone(run) ? 'Done' : 'Close'}</PrimaryButton>
        ) : (
          <>
            <SecondaryButton onClick={onClose}>Cancel</SecondaryButton>
            <PrimaryButton danger={!!askProd} onClick={() => go(askProd?.confirm ?? null)} disabled={busy || !!problem}>
              {busy ? <Spinner size={13} color="#ffffff" /> : <Download size={14} strokeWidth={2.2} aria-hidden />}
              {busy ? 'Starting…' : askProd ? 'Install on production' : 'Install'}
            </PrimaryButton>
          </>
        )}
      </Footer>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Creating a package
// ---------------------------------------------------------------------------

function CreateDialog({ hub, prefs, savePrefs, onClose, onCreated }: { hub: Org; prefs: Prefs; savePrefs: (p: Partial<Prefs> | ((prev: Prefs) => Partial<Prefs>)) => void; onClose: () => void; onCreated: () => void }) {
  const { s, act } = useStore();
  const { t } = useUi();
  const { project, opening, error: projectError, open } = useProject(prefs, savePrefs);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<CreateInput['kind']>('Unlocked');
  const [path, setPath] = useState('');
  const [description, setDescription] = useState('');
  const [noNamespace, setNoNamespace] = useState(false);
  const [orgDependent, setOrgDependent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const dirs: PackageDir[] = project?.sfdx?.packageDirectories ?? [];
  const free = project?.sfdx ? freeFolders(dirs, project.sfdx.packageAliases) : [];
  useEffect(() => {
    if (!path && free[0]) setPath(free[0].path);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project?.path]);
  const ns = project?.sfdx?.namespace;
  const problem = !project ? 'Choose the project the package comes from.' : !name.trim() ? 'Give the package a name.' : !path.trim() ? 'Choose the folder it packages.' : (argProblem(name, 'name') ?? argProblem(description, 'description') ?? argProblem(path, 'folder'));
  const managedOff = kind === 'Managed';
  const input: CreateInput | null = project ? { hub: hub.username, project: project.path, name: name.trim(), kind, path: path.trim(), description: description.trim() || null, noNamespace: !managedOff && noNamespace, orgDependent: !managedOff && orgDependent, errorUsername: null } : null;
  const line = input ? `cd ${input.project} && sf package create --name "${input.name}" --package-type ${kind} --path ${input.path}${input.noNamespace ? ' --no-namespace' : ''}${input.orgDependent ? ' --org-dependent' : ''} --target-dev-hub ${shellArg(hub.target)} --json` : '';
  const go = async () => {
    if (!input || problem) return;
    setBusy(true);
    setError(null);
    try {
      await act.tool(hub, line, (b) => b.packageCreate(input));
      act.toast(`Created ${input.name}. sf added it to sfdx-project.json.`);
      onCreated();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal onClose={onClose} labelledBy="od-create-title" width={580}>
      <DialogTitle id="od-create-title" title="New package" sub={`Created in ${hub.name} for a folder of your project. sf adds it to the project’s sfdx-project.json.`} onClose={onClose} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14, padding: '0 24px' }}>
        <ProjectField project={project} opening={opening} error={projectError} onOpen={open} recent={prefs.recent} />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={{ fontSize: 12.5, fontWeight: 600 }}>Type</span>
          <Tabs label="Package type" value={kind} onChange={setKind} items={[{ key: 'Unlocked', label: 'Unlocked' }, { key: 'Managed', label: 'Managed' }]} style={{ alignSelf: 'flex-start' }} />
          <span style={{ fontSize: 12, lineHeight: 1.45, color: t.text2 }}>{kind === 'Unlocked' ? 'For your own orgs: admins can see and change what it installs. Most teams start here.' : `For AppExchange partners: the code is hidden and upgrades are protected. Uses the project’s namespace${ns ? ` (${ns})` : ', so set one in sfdx-project.json first'}. This can’t be changed later.`}</span>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
          <Labeled id="od-c-name" label="Name">
            <input id="od-c-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Core" style={fieldStyle(t)} />
          </Labeled>
          <Labeled id="od-c-path" label="Folder" hint={free.length ? 'From the project’s package folders' : 'A folder inside the project'}>
            {free.length ? (
              <select id="od-c-path" value={path} onChange={(e) => setPath(e.target.value)} style={{ ...fieldStyle(t), fontFamily: t.mono, fontSize: 12.5 }}>
                {free.map((d) => (
                  <option key={d.path} value={d.path}>
                    {d.path}
                  </option>
                ))}
              </select>
            ) : (
              <input id="od-c-path" value={path} onChange={(e) => setPath(e.target.value)} placeholder="force-app" spellCheck={false} style={{ ...fieldStyle(t), fontFamily: t.mono, fontSize: 12.5 }} />
            )}
          </Labeled>
        </div>
        <Labeled id="od-c-desc" label="Description">
          <input id="od-c-desc" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What the package is for" style={fieldStyle(t)} />
        </Labeled>
        {kind === 'Unlocked' && (
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <Switch on={noNamespace} onClick={() => setNoNamespace((x) => !x)} title="No namespace" hint={ns ? `Leave out the project’s ${ns} namespace` : 'The project has no namespace, so this changes nothing'} />
            <Switch on={orgDependent} onClick={() => setOrgDependent((x) => !x)} title="Org-dependent" hint="Checked against the org it installs in, for code that needs that org’s other metadata" />
          </div>
        )}
        {s.settings.showCommands && input && <CmdLine>{line}</CmdLine>}
        {error !== null && <ErrorAlert>{errorText(error)}</ErrorAlert>}
      </div>
      <Footer>
        <SecondaryButton onClick={onClose}>Cancel</SecondaryButton>
        <PrimaryButton onClick={go} disabled={busy || !!problem}>
          {busy && <Spinner size={13} color="#ffffff" />}
          {busy ? 'Creating…' : 'Create package'}
        </PrimaryButton>
      </Footer>
    </Modal>
  );
}

