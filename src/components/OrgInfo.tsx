// The Org Info page: what the org is, how healthy and secure it is, how close it
// is to its limits, who uses its licenses, which packages are installed, and its
// Digital Wallet consumption. Everything here only reads.

import { ArrowDown, ArrowUp, BellRing, ChevronDown, Copy, ExternalLink, Gauge, PackageOpen, RefreshCw, TriangleAlert, UserX, Wallet as WalletIcon } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { Backend } from '../lib/backend';
import { healthFindings, normalizeHealth } from '../lib/orghealth';
import {
  alertText,
  normalizeWallet,
  units,
  usageModelLabel,
  type Wallet,
  type WalletCard,
  LIMIT_CATEGORIES,
  ORG_TYPE_LABEL,
  WINDOW_LABEL,
  activeUsers,
  ageText,
  amount,
  available,
  categoryCounts,
  categoryLabel,
  categoryPeaks,
  closest,
  compact,
  currencyName,
  daysUntil,
  dueText,
  editionShort,
  expiry,
  filterLicenses,
  filterLimits,
  filterPackages,
  findLimit,
  formatMb,
  inUse,
  languageName,
  leftText,
  licenseAlerts,
  licenseShare,
  monthName,
  normalizeLicenses,
  normalizeLimits,
  normalizeOverview,
  normalizePackages,
  orgType,
  parseSfTime,
  pctText,
  place,
  sortLicenses,
  sortLimits,
  topProfiles,
  trustUrl,
  usageLevel,
  usageTone,
  zoneOffset,
  type InstalledPackage,
  type License,
  type LicenseSort,
  type LimitCategory,
  type LimitSort,
  type LimitSortKey,
  type Licenses,
  type OrgLimit,
  type Overview,
  type ProfileCount,
} from '../lib/orginfo';
import { normalizeCoverage } from '../lib/tests';
import type { Org, Ran } from '../lib/types';
import { refreshProps } from '../lib/refresh';
import { cmd, useRequest, useStore } from '../state/store';
import { useUi } from '../theme/theme';
import { useTick } from './Overlays';
import { NoConnection, PageShell, Placeholder, RunError, useCopy, useRemembered } from './Page';
import { Badge, Meter, SearchField, Select, StatCard, Tabs, ago } from './Panels';
import { HealthTab } from './OrgHealth';
import { CompareTab } from './OrgCompare';
import { Card, LinkButton, Loading, Muted, Toggle, solid, type Loaded } from './OrgInfoParts';
import { IconButton, Spinner } from './ui';

type Tab = 'overview' | 'health' | 'limits' | 'licenses' | 'packages' | 'wallet' | 'compare';

interface Prefs {
  tab: Tab;
  category: LimitCategory | 'all';
  showUnavailable: boolean;
  sort: LimitSort;
  licenseSort: LicenseSort;
  allLicenses: boolean;
  /** The org the Compare tab sets next to the active connection. */
  compareWith: string | null;
  compareSame: boolean;
}

const SORT_KEYS: LimitSortKey[] = ['label', 'category', 'used', 'max', 'remaining', 'share'];

function loadPrefs(v: unknown): Prefs {
  const r = (v ?? {}) as Partial<Prefs>;
  const sort = r.sort && SORT_KEYS.includes(r.sort.key) && (r.sort.dir === 'asc' || r.sort.dir === 'desc') ? r.sort : { key: 'share' as const, dir: 'desc' as const };
  return {
    tab: (['overview', 'health', 'limits', 'licenses', 'packages', 'wallet', 'compare'] as Tab[]).includes(r.tab as Tab) ? (r.tab as Tab) : 'overview',
    category: LIMIT_CATEGORIES.some((c) => c.key === r.category) ? (r.category as LimitCategory) : 'all',
    showUnavailable: r.showUnavailable === true,
    sort,
    licenseSort: r.licenseSort === 'name' || r.licenseSort === 'total' ? r.licenseSort : 'share',
    allLicenses: r.allLicenses === true,
    compareWith: typeof r.compareWith === 'string' && r.compareWith ? r.compareWith : null,
    compareSame: r.compareSame === true,
  };
}

/** One part of the page's data for the active connection: loaded, loading or failed. */
function useOrgData<T>(org: Org | null, line: (target: string) => string, call: (b: Backend, target: string) => Promise<Ran>, normalize: (r: unknown) => T, quiet: boolean) {
  const { act } = useStore();
  const who = org?.username ?? null;
  const whoRef = useRef(who);
  whoRef.current = who;
  const [slot, setSlot] = useState<{ org: string; data: T; at: number } | null>(null);
  const [error, setError] = useState<{ org: string; error: unknown } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [tried, setTried] = useState<string | null>(null);
  const load = useCallback(async () => {
    if (!org) return;
    const me = org.username;
    setBusy(me);
    setTried(me);
    try {
      const r = await act.tool(org, line(org.target), call, quiet);
      if (whoRef.current !== me) return;
      setSlot({ org: me, data: normalize(r.result), at: Date.now() });
      setError(null);
    } catch (e) {
      if (whoRef.current === me) setError({ org: me, error: e });
    } finally {
      setBusy((b) => (b === me ? null : b));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [who]);
  return {
    data: slot && slot.org === who ? slot.data : null,
    at: slot && slot.org === who ? slot.at : null,
    error: error && error.org === who ? error.error : null,
    loading: busy !== null && busy === who,
    tried: tried !== null && tried === who,
    load,
  };
}

export function OrgInfoView({ visible }: { visible: boolean }) {
  const { s } = useStore();
  const { t, mac } = useUi();
  const active = s.orgs.find((o) => o.username === s.settings.activeUsername) ?? null;
  const [prefs, savePrefs] = useRemembered<Prefs>('sfdesk.orginfo', loadPrefs);
  const overview = useOrgData(active, cmd.orgOverview, (b, target) => b.orgOverview(target), normalizeOverview, false);
  const limits = useOrgData(active, cmd.orgLimits, (b, target) => b.orgLimits(target), normalizeLimits, true);
  const licenses = useOrgData(active, cmd.orgLicenses, (b, target) => b.orgLicenses(target), normalizeLicenses, true);
  const packages = useOrgData(active, cmd.orgPackages, (b, target) => b.orgPackages(target), normalizePackages, false);
  const wallet = useOrgData(active, cmd.orgWallet, (b, target) => b.orgWallet(target), normalizeWallet, false);
  const health = useOrgData(active, cmd.orgHealth, (b, target) => b.orgHealth(target), normalizeHealth, false);
  const coverage = useOrgData(active, cmd.coverage, (b, target) => b.coverageList(target), normalizeCoverage, true);
  // The Compare tab's second org, never the active connection itself.
  const choices = s.orgs.filter((o) => o.username !== active?.username);
  const other = choices.find((o) => o.username === prefs.compareWith) ?? null;
  const overviewB = useOrgData(other, cmd.orgOverview, (b, target) => b.orgOverview(target), normalizeOverview, true);
  const limitsB = useOrgData(other, cmd.orgLimits, (b, target) => b.orgLimits(target), normalizeLimits, true);
  const licensesB = useOrgData(other, cmd.orgLicenses, (b, target) => b.orgLicenses(target), normalizeLicenses, true);
  const packagesB = useOrgData(other, cmd.orgPackages, (b, target) => b.orgPackages(target), normalizePackages, true);
  const coverageB = useOrgData(other, cmd.coverage, (b, target) => b.coverageList(target), normalizeCoverage, true);
  const sideB = [overviewB, limitsB, licensesB, packagesB, coverageB];
  const org = active?.username ?? null;
  useTick(30_000);
  useRequest('org', (r) => {
    if (r.what === 'compareOrgs') savePrefs({ tab: 'compare' });
  });

  // The first visit loads the org's details, limits and licenses; the Health Check, packages and the wallet wait for their tabs.
  useEffect(() => {
    if (!visible || !org) return;
    if (!overview.tried) overview.load();
    if (!limits.tried) limits.load();
    if (!licenses.tried) licenses.load();
    if (prefs.tab === 'health' && !health.tried) health.load();
    if (prefs.tab === 'packages' && !packages.tried) packages.load();
    if (prefs.tab === 'wallet' && !wallet.tried) wallet.load();
    if (prefs.tab === 'compare' && other) {
      if (!packages.tried) packages.load();
      if (!coverage.tried) coverage.load();
      sideB.forEach((p) => !p.tried && p.load());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, org, prefs.tab, other?.username]);

  // Once a sign-in that had expired works again, read what failed.
  const status = active?.status;
  useEffect(() => {
    if (!visible || status !== 'connected') return;
    [overview, limits, licenses, health, packages, wallet, coverage].forEach((p) => p.error !== null && !p.loading && p.load());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);
  const otherStatus = other?.status;
  useEffect(() => {
    if (!visible || otherStatus !== 'connected' || prefs.tab !== 'compare') return;
    sideB.forEach((p) => p.error !== null && !p.loading && p.load());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [otherStatus]);

  if (!active) {
    return (
      <PageShell visible={visible} title="Org Info" org={null}>
        <NoConnection Icon={Gauge} what="see its limits and licenses" />
      </PageShell>
    );
  }

  const parts = [overview, limits, licenses, ...[health, packages, wallet, coverage].filter((p) => p.tried), ...(prefs.tab === 'compare' && other ? sideB.filter((p) => p.tried) : [])];
  const loading = parts.some((p) => p.loading);
  const updated = Math.min(...parts.map((p) => p.at ?? Infinity));
  const limitList = limits.data ?? [];
  const hot = limitList.filter((l) => available(l) && l.share >= 0.9).length;
  const lic = licenses.data;
  const alerts = lic ? licenseAlerts([...(lic.user ?? []), ...(lic.permissionSet ?? [])]).length : 0;
  const findings = health.data ? healthFindings(health.data, limits.data, licenses.data) : [];
  const risky = findings.filter((f) => f.level === 'high').length;

  const right = (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
      <Tabs
        label="Show"
        value={prefs.tab}
        onChange={(tab) => savePrefs({ tab })}
        items={[
          { key: 'overview', label: 'Overview' },
          { key: 'health', label: 'Health Check', count: risky || undefined, tone: 'red' },
          { key: 'limits', label: 'Limits', count: hot || undefined, tone: 'red' },
          { key: 'licenses', label: 'Licenses', count: alerts || undefined, tone: 'amber' },
          { key: 'packages', label: 'Packages' },
          { key: 'compare', label: 'Compare' },
          // Last: it only has something to show with Data 360.
          { key: 'wallet', label: 'Digital Wallet' },
        ]}
      />
      <IconButton
        label={Number.isFinite(updated) ? `Refresh (updated ${ago(new Date(updated).toISOString())})` : 'Refresh'}
        {...refreshProps(mac, 'Refresh', { what: 'Refresh the org info', note: Number.isFinite(updated) ? `Updated ${ago(new Date(updated).toISOString())}` : undefined })}
        onClick={() => parts.forEach((p) => p.load())}
        disabled={loading}
        style={{ width: 32, height: 32, border: t.btnBorder, background: t.btnBg }}
      >
        {loading ? <Spinner size={14} /> : <RefreshCw size={15} strokeWidth={2} />}
      </IconButton>
    </div>
  );

  const goTo = (tab: Tab) => savePrefs({ tab });

  return (
    <PageShell visible={visible} title="Org Info" org={active} right={right}>
      {/* The top padding keeps focus rings on the first row inside the scroll area. */}
      <div style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 14, padding: '4px 18px 18px', marginTop: -4 }}>
        {prefs.tab === 'overview' && <OverviewTab org={active} overview={overview} limits={limits} licenses={licenses} goTo={goTo} />}
        {prefs.tab === 'health' && <HealthTab org={active} state={health} findings={findings} goTo={goTo} />}
        {prefs.tab === 'limits' && <LimitsTab org={active} state={limits} prefs={prefs} savePrefs={savePrefs} />}
        {prefs.tab === 'licenses' && <LicensesTab org={active} state={licenses} prefs={prefs} savePrefs={savePrefs} />}
        {prefs.tab === 'packages' && <PackagesTab org={active} state={packages} />}
        {prefs.tab === 'wallet' && <WalletTab org={active} state={wallet} />}
        {prefs.tab === 'compare' && (
          <CompareTab
            a={active}
            b={other}
            choices={choices}
            onPick={(compareWith) => savePrefs({ compareWith })}
            showSame={prefs.compareSame}
            onShowSame={(compareSame) => savePrefs({ compareSame })}
            sideA={{ overview, limits, licenses, packages, coverage }}
            sideB={other ? { overview: overviewB, limits: limitsB, licenses: licensesB, packages: packagesB, coverage: coverageB } : null}
          />
        )}
      </div>
    </PageShell>
  );
}

/** Six number cards in one row when they fit, otherwise two even rows of three, or three of two. */
function useColumns(): [number, (el: HTMLDivElement | null) => void] {
  const [cols, setCols] = useState(6);
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: HTMLDivElement | null) => {
    observer.current?.disconnect();
    if (!el || typeof ResizeObserver === 'undefined') return;
    const fit = (w: number) => setCols(w >= 6 * 148 + 50 ? 6 : w >= 3 * 148 + 20 ? 3 : 2);
    observer.current = new ResizeObserver((entries) => fit(entries[0]?.contentRect.width ?? el.clientWidth));
    observer.current.observe(el);
    fit(el.clientWidth);
  }, []);
  return [cols, ref];
}

/** Room for "⚠ 104%", so bars in a list end at the same place. */
const PCT_W = 58;

/** The share of a limit or license, with a warning sign once it's high, so the state never rests on color alone. */
function Pct({ share, width = 46 }: { share: number; width?: number }) {
  const { tone } = useUi();
  const level = usageLevel(share);
  const fg = level === 'ok' ? undefined : tone(usageTone(share))[1];
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'flex-end', gap: 4, minWidth: width, fontSize: 12.5, fontWeight: 700, color: fg, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
      {(level === 'critical' || level === 'over') && <TriangleAlert size={12} strokeWidth={2.4} aria-label={level === 'over' ? 'Over the limit' : 'Nearly used up'} />}
      {pctText(share)}
    </span>
  );
}

/** One row of a meter list: a name with a note under it, a bar, and the share. */
function MeterRow({ name, note, share, label, title }: { name: ReactNode; note?: ReactNode; share: number; label: string; title?: string }) {
  const { t } = useUi();
  return (
    <div title={title} style={{ display: 'grid', gridTemplateColumns: `minmax(0, 1.25fr) minmax(70px, 1fr) ${PCT_W}px`, alignItems: 'center', gap: '0 12px', minWidth: 0 }}>
      <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
        <span style={{ fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{name}</span>
        {note && <span style={{ fontSize: 12, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', fontVariantNumeric: 'tabular-nums' }}>{note}</span>}
      </span>
      <Meter value={share} tone={usageTone(share)} height={6} label={label} />
      <Pct share={share} />
    </div>
  );
}

function Rows({ children, gap = 12 }: { children: ReactNode; gap?: number }) {
  return <div style={{ display: 'flex', flexDirection: 'column', gap }}>{children}</div>;
}

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------

function OverviewTab({ org, overview, limits, licenses, goTo }: { org: Org; overview: Loaded<Overview | null>; limits: Loaded<OrgLimit[]>; licenses: Loaded<Licenses>; goTo: (tab: Tab) => void }) {
  const ov = overview.data;
  const ls = limits.data;
  const lic = licenses.data;
  const api = ls ? findLimit(ls, 'DailyApiRequests') : null;
  const data = ls ? findLimit(ls, 'DataStorageMB') : null;
  const file = ls ? findLimit(ls, 'FileStorageMB') : null;
  const users = activeUsers(lic);
  const type = ov ? orgType(ov.org) : null;
  const trialDays = ov?.org.trialExpires ? daysUntil(ov.org.trialExpires) : null;
  const errors = [overview.error, limits.error, licenses.error].filter((e) => e !== null);
  const [cols, kpiRef] = useColumns();
  const none = (s: Loaded<unknown>) => (s.loading ? '…' : '–');
  const noneSub = (s: Loaded<unknown>) => (s.loading ? 'Loading…' : 'Not available');

  // Nothing could be read (an expired sign-in, say): the error is all there is to show.
  if (!ov && !ls && !lic && errors.length && !overview.loading && !limits.loading && !licenses.loading) {
    return <RunError error={errors[0]} org={org} />;
  }

  const storageCard = (label: string, l: OrgLimit | null, help: string) => (
    <StatCard
      label={label}
      value={l ? formatMb(l.used) : ls ? '–' : none(limits)}
      tone={l && usageLevel(l.share) !== 'ok' ? usageTone(l.share) : undefined}
      sub={l ? `${pctText(l.share)} of ${formatMb(l.max)}` : ls ? 'Not reported' : noneSub(limits)}
      title={help}
    >
      {l && (
        <span style={{ marginTop: 4 }}>
          <Meter value={l.share} tone={usageTone(l.share)} height={5} label={`${label} used`} />
        </span>
      )}
    </StatCard>
  );

  return (
    <>
      {errors.length > 0 && errors.slice(0, 1).map((e, i) => <RunError key={i} error={e} org={org} />)}

      <div ref={kpiRef} style={{ display: 'grid', gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gap: 10 }}>
        <StatCard
          label="Edition"
          value={ov ? editionShort(ov.org.edition) : none(overview)}
          tone={trialDays !== null && trialDays <= 3 ? 'amber' : undefined}
          sub={ov && type ? (trialDays !== null ? `${trialDays < 0 ? 'Expired' : 'Expires'} ${dueText(trialDays)}` : ORG_TYPE_LABEL[type]) : noneSub(overview)}
          title={ov?.org.edition}
        />
        <StatCard label="Instance" value={ov ? ov.org.instance || '–' : none(overview)} sub={ov ? (ov.release ? `${ov.release.label} · API ${ov.release.version}` : 'Release unknown') : noneSub(overview)} title="The Salesforce server this org runs on, and the release it's on" />
        <StatCard
          label="Active users"
          value={users !== null ? compact(users) : lic ? '–' : none(licenses)}
          sub={lic ? (lic.dormant ? `${lic.dormant.toLocaleString()} idle for 90+ days` : lic.dormant === 0 ? 'None idle for 90+ days' : `in ${lic.profiles?.length ?? 0} profiles`) : noneSub(licenses)}
          title="Active users, including community and integration users. Idle counts internal users who haven't signed in for 90 days."
        />
        <StatCard
          label="API requests"
          value={api ? compact(api.used) : ls ? '–' : none(limits)}
          tone={api && usageLevel(api.share) !== 'ok' ? usageTone(api.share) : undefined}
          sub={api ? `${pctText(api.share)} of ${compact(api.max)} · 24 h` : ls ? 'Not reported' : noneSub(limits)}
          title="API requests in the last 24 hours. Salesforce refuses more once the org reaches its daily allowance."
        >
          {api && (
            <span style={{ marginTop: 4 }}>
              <Meter value={api.share} tone={usageTone(api.share)} height={5} label="API requests used today" />
            </span>
          )}
        </StatCard>
        {storageCard('Data storage', data, 'Records take about 2 KB each. Past 100% people can no longer add records.')}
        {storageCard('File storage', file, 'Files, attachments and documents.')}
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, alignItems: 'flex-start' }}>
        <div style={{ flex: '1.25 1 400px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <Card title="Closest to the limit" aside={ls ? 'Most used first' : undefined} action={ls && <LinkButton onClick={() => goTo('limits')}>All limits</LinkButton>}>
            {!ls ? (
              limits.loading ? <Loading>Reading limits…</Loading> : <Muted>Limits aren’t available.</Muted>
            ) : (
              <ClosestList limits={ls} />
            )}
          </Card>
          <LicenseSummary state={licenses} goTo={goTo} />
        </div>
        <div style={{ flex: '1 1 340px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <Card title="About this org">{ov ? <OrgDetailsList org={org} overview={ov} /> : overview.loading ? <Loading>Reading {org.name}…</Loading> : <Muted>The org’s details aren’t available.</Muted>}</Card>
          <Card title="Active users by profile" aside={users !== null ? `${users.toLocaleString()} users` : undefined} action={lic?.profiles && lic.profiles.length > 7 ? <LinkButton onClick={() => goTo('licenses')}>All profiles</LinkButton> : undefined}>
            {!lic ? licenses.loading ? <Loading>Counting users…</Loading> : <Muted>User counts aren’t available.</Muted> : lic.profiles ? <ProfileBars profiles={lic.profiles} max={7} /> : <Muted>Salesforce didn’t return user counts for this org.</Muted>}
          </Card>
        </div>
      </div>
    </>
  );
}

function ClosestList({ limits }: { limits: OrgLimit[] }) {
  const list = closest(limits, 7);
  if (!list.length) return <Muted>Nothing is near a limit: the org uses less than 1% of every limit.</Muted>;
  return (
    <Rows>
      {list.map((l) => (
        <MeterRow
          key={l.name}
          name={l.label}
          note={`${WINDOW_LABEL[l.window]} · ${amount(l, l.used)} of ${amount(l, l.max)}`}
          share={l.share}
          label={`${l.label}: ${pctText(l.share)} used`}
          title={`${l.name} · ${categoryLabel(l.category)}`}
        />
      ))}
    </Rows>
  );
}

function LicenseSummary({ state, goTo }: { state: Loaded<Licenses>; goTo: (tab: Tab) => void }) {
  const lic = state.data;
  const users = lic?.user ? [...lic.user.filter(inUse)].sort((a, b) => b.used - a.used || b.total - a.total).slice(0, 5) : [];
  const flagged = lic ? licenseAlerts(lic.permissionSet ?? []) : [];
  return (
    <Card title="User licenses" aside={lic?.user ? 'Most assigned first' : undefined} action={lic && <LinkButton onClick={() => goTo('licenses')}>All licenses</LinkButton>}>
      {!lic ? (
        state.loading ? <Loading>Reading licenses…</Loading> : <Muted>Licenses aren’t available.</Muted>
      ) : (
        <>
          {lic.user ? (
            users.length ? (
              <Rows>
                {users.map((l) => (
                  <MeterRow key={l.id || l.name} name={l.name} note={`${l.used.toLocaleString()} of ${l.total.toLocaleString()} · ${leftText(l)}`} share={licenseShare(l)} label={`${l.name}: ${pctText(licenseShare(l))} used`} />
                ))}
              </Rows>
            ) : (
              <Muted>This org has no user licenses in use.</Muted>
            )
          ) : (
            <Muted>You can’t see this org’s user licenses. Viewing them needs the View Setup and Configuration permission.</Muted>
          )}
          {(flagged.length > 0 || !!lic.dormant) && <Insights flagged={flagged} dormant={lic.dormant} onOpen={() => goTo('licenses')} />}
        </>
      )}
    </Card>
  );
}

/** Things worth a look in the licenses: permission set licenses running out, and
 *  idle users. A long list of licenses folds into one line until you open it. */
function Insights({ flagged, dormant, onOpen }: { flagged: License[]; dormant: number | null; onOpen?: () => void }) {
  const { t, tone } = useUi();
  const [open, setOpen] = useState<Set<string>>(new Set());
  const expiring = flagged.filter((l) => expiry(l)?.tone).sort((a, b) => (expiry(a)?.days ?? 0) - (expiry(b)?.days ?? 0) || a.name.localeCompare(b.name));
  const full = flagged.filter((l) => !expiry(l)?.tone);
  const items: { key: string; tone: 'amber' | 'red' | 'slate'; Icon: typeof UserX; text: ReactNode; more?: ReactNode }[] = [];
  const strong = (text: string) => <strong style={{ fontWeight: 600 }}>{text}</strong>;
  if (dormant)
    items.push({
      key: 'idle',
      tone: 'slate',
      Icon: UserX,
      text: (
        <>
          {strong(`${dormant.toLocaleString()} active ${dormant === 1 ? 'user hasn’t' : 'users haven’t'} signed in for 90 days or more.`)} Deactivating them frees their licenses. Freezing only stops them signing in; they keep their licenses.
        </>
      ),
    });
  if (expiring.length) {
    const daysOf = (l: License) => expiry(l)?.days ?? 0;
    const lost = expiring.length === 1 ? 'Its users lose its features once it expires.' : 'Their users lose those features once they expire.';
    if (expiring.length <= 2) {
      items.push({
        key: 'exp',
        tone: expiring.some((l) => daysOf(l) < 0) ? 'red' : 'amber',
        Icon: TriangleAlert,
        text: (
          <>
            {strong(expiring.map((l) => `${l.name} ${daysOf(l) < 0 ? 'expired' : 'expires'} ${dueText(daysOf(l))}.`).join(' '))} {lost}
          </>
        ),
      });
    } else {
      const expired = expiring.filter((l) => daysOf(l) < 0).length;
      const soon = expiring.length - expired;
      const first = expiring.find((l) => daysOf(l) >= 0);
      const sameDay = expiring.every((l) => daysOf(l) === daysOf(expiring[0]));
      const headline = expired
        ? soon
          ? `${expired.toLocaleString()} permission set ${expired === 1 ? 'license has' : 'licenses have'} expired and ${soon.toLocaleString()} more expire within 30 days.`
          : `${expired.toLocaleString()} permission set licenses have expired.`
        : sameDay
          ? `${soon.toLocaleString()} permission set licenses expire ${dueText(daysOf(expiring[0]))}.`
          : `${soon.toLocaleString()} permission set licenses expire within 30 days, the first ${first ? dueText(daysOf(first)) : ''}.`;
      const groups = new Map<number, string[]>();
      expiring.forEach((l) => groups.set(daysOf(l), [...(groups.get(daysOf(l)) ?? []), l.name]));
      items.push({
        key: 'exp',
        tone: expired ? 'red' : 'amber',
        Icon: TriangleAlert,
        text: (
          <>
            {strong(headline)} {lost}
          </>
        ),
        more: (
          <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 6 }}>
            {[...groups.entries()].map(([days, names]) => {
              const when = dueText(days);
              return (
                <li key={days}>
                  <strong style={{ fontWeight: 600 }}>{days < 0 ? `Expired ${when}` : `Expires ${when}`}</strong>
                  <span style={{ color: t.text2 }}> · {names.length.toLocaleString()}</span>
                  <div>{names.join(', ')}</div>
                </li>
              );
            })}
          </ul>
        ),
      });
    }
  }
  if (full.length)
    items.push({
      key: 'full',
      tone: 'amber',
      Icon: TriangleAlert,
      text:
        full.length === 1 ? (
          <>
            {strong(`${full[0].name} is ${licenseShare(full[0]) >= 1 ? 'full' : 'almost full'}.`)} No one else can be given its features until seats are freed or added.
          </>
        ) : (
          <>
            {strong(`${full.length} permission set licenses are almost full.`)} {full.length <= 2 ? full.map((l) => l.name).join(' and ') : 'No one else can be given their features until seats are freed or added.'}
          </>
        ),
      more: full.length > 2 ? <div>{full.map((l) => l.name).join(', ')}</div> : undefined,
    });
  if (!items.length) return null;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 2 }}>
      {items.map((it) => {
        const [bg, fg] = tone(it.tone);
        return (
          <div key={it.key} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '8px 10px', borderRadius: t.bannerRadius, background: bg, fontSize: 12.5, lineHeight: 1.45 }}>
            <span aria-hidden style={{ display: 'inline-flex', marginTop: 1, color: fg }}>
              <it.Icon size={14} strokeWidth={2.2} />
            </span>
            <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 8, color: t.text }}>
              <span>{it.text}</span>
              {it.more && open.has(it.key) && <div id={`od-insight-${it.key}`}>{it.more}</div>}
            </span>
            {it.more && (
              <button
                type="button"
                className="od-act"
                aria-expanded={open.has(it.key)}
                aria-controls={`od-insight-${it.key}`}
                onClick={() =>
                  setOpen((p) => {
                    const n = new Set(p);
                    if (n.has(it.key)) n.delete(it.key);
                    else n.add(it.key);
                    return n;
                  })
                }
                style={{ flex: '0 0 auto', display: 'inline-flex', alignItems: 'center', gap: 3, height: 22, margin: '-2px -4px -2px 0', padding: '0 6px', border: 0, borderRadius: 6, background: 'transparent', color: t.accentText, fontSize: 12.5, fontWeight: 600 }}
              >
                {open.has(it.key) ? 'Hide' : 'Show all'}
                <ChevronDown size={13} strokeWidth={2.2} aria-hidden style={{ transform: open.has(it.key) ? 'rotate(180deg)' : undefined }} />
              </button>
            )}
            {onOpen && it.key !== 'idle' && (
              <button type="button" className="od-act" onClick={onOpen} style={{ flex: '0 0 auto', height: 22, margin: '-2px -4px -2px 0', padding: '0 6px', border: 0, borderRadius: 6, background: 'transparent', color: t.accentText, fontSize: 12.5, fontWeight: 600 }}>
                Review
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** A label and value with an optional copy button and extra. */
function DetailRow({ label, children, copy, extra, mono, title }: { label: string; children: ReactNode; copy?: string; extra?: ReactNode; mono?: boolean; title?: string }) {
  const { t } = useUi();
  const doCopy = useCopy();
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '112px minmax(0, 1fr) auto', alignItems: 'center', gap: 10, minHeight: 26 }}>
      <dt style={{ fontSize: 12.5, color: t.text2, whiteSpace: 'nowrap' }}>{label}</dt>
      <dd title={title ?? (typeof children === 'string' ? children : undefined)} style={{ margin: 0, minWidth: 0, fontSize: 12.5, fontWeight: 500, fontFamily: mono ? t.mono : undefined, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', userSelect: 'text', WebkitUserSelect: 'text' }}>
        {children}
      </dd>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2, minWidth: copy || extra ? 24 : 0 }}>
        {extra}
        {copy && (
          <IconButton label={`Copy ${label.toLowerCase()}`} onClick={() => doCopy(copy, label === 'Org ID' ? 'the org ID' : `the ${label.toLowerCase()}`)} style={{ width: 24, height: 24 }}>
            <Copy size={13} strokeWidth={2} />
          </IconButton>
        )}
      </span>
    </div>
  );
}

function OrgDetailsList({ org, overview }: { org: Org; overview: Overview }) {
  const { act } = useStore();
  const { t } = useUi();
  const o = overview.org;
  const created = parseSfTime(o.created);
  const offset = zoneOffset(o.timeZone);
  const cur = currencyName(o.currency);
  const lang = languageName(o.language);
  const locale = languageName(o.locale);
  const where = place(o);
  const fiscal = monthName(o.fiscalYearStart);
  const type = orgType(o);
  return (
    <dl style={{ margin: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
      <DetailRow label="Name">{o.name || '–'}</DetailRow>
      <DetailRow label="Org ID" copy={o.id} mono>
        {o.id}
      </DetailRow>
      <DetailRow label="My Domain" copy={org.instanceUrl} title={org.instanceUrl}>
        {org.instanceHost || org.instanceUrl}
      </DetailRow>
      <DetailRow label="Signed in as" copy={org.username}>
        {org.username}
      </DetailRow>
      <DetailRow label="Edition">{`${o.edition || 'Unknown'} · ${ORG_TYPE_LABEL[type]}`}</DetailRow>
      {o.trialExpires && <DetailRow label="Expires">{`${new Date(parseSfTime(o.trialExpires) ?? 0).toLocaleDateString(undefined, { dateStyle: 'medium' })} · ${dueText(daysUntil(o.trialExpires) ?? 0)}`}</DetailRow>}
      <DetailRow
        label="Instance"
        extra={
          o.instance ? (
            <IconButton label={`Open the Salesforce status page for ${o.instance}`} onClick={() => act.openUrl(trustUrl(o.instance))} style={{ width: 24, height: 24 }}>
              <ExternalLink size={13} strokeWidth={2} />
            </IconButton>
          ) : undefined
        }
      >
        {o.instance || '–'}
      </DetailRow>
      <DetailRow label="Release">{overview.release ? `${overview.release.label} · API ${overview.release.version}` : '–'}</DetailRow>
      <DetailRow label="Created" title={created ? new Date(created).toLocaleString() : undefined}>
        {created ? `${new Date(created).toLocaleDateString(undefined, { dateStyle: 'medium' })} · ${ageText(created)} ago` : '–'}
      </DetailRow>
      <DetailRow label="Namespace" mono={!!o.namespace}>
        {o.namespace ?? <span style={{ color: t.text2, fontWeight: 400 }}>None</span>}
      </DetailRow>
      {lang && <DetailRow label="Language">{lang}</DetailRow>}
      {locale && <DetailRow label="Locale">{locale}</DetailRow>}
      {o.timeZone && <DetailRow label="Time zone" title={o.timeZone}>{offset ? `${o.timeZone.replace(/_/g, ' ')} · ${offset}` : o.timeZone}</DetailRow>}
      {o.currency && <DetailRow label="Currency">{cur ? `${o.currency} · ${cur}` : o.currency}</DetailRow>}
      {fiscal && <DetailRow label="Fiscal year">{`Starts in ${fiscal}`}</DetailRow>}
      {where && <DetailRow label="Location">{where}</DetailRow>}
    </dl>
  );
}

/** Ranked bars of active users per profile, one hue, with the count at each bar's end. */
function ProfileBars({ profiles, max }: { profiles: ProfileCount[]; max?: number }) {
  const { t } = useUi();
  if (!profiles.length) return <Muted>No active users.</Muted>;
  const { rows, rest } = max ? topProfiles(profiles, max) : { rows: profiles, rest: null };
  const total = profiles.reduce((s, p) => s + p.users, 0);
  const top = Math.max(...rows.map((p) => p.users), rest?.users ?? 0);
  const all: { name: string; users: number; other?: boolean }[] = [...rows, ...(rest ? [{ name: `${rest.profiles} other profiles`, users: rest.users, other: true }] : [])];
  return (
    <div role="list" aria-label="Active users by profile" style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
      {all.map((p) => {
        const share = top ? p.users / top : 0;
        return (
          <div key={p.name} role="listitem" title={`${p.name}: ${p.users.toLocaleString()} ${p.users === 1 ? 'user' : 'users'} (${pctText(p.users / total)} of active users)`} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 0.9fr) minmax(0, 1fr)', alignItems: 'center', gap: 12 }}>
            <span style={{ fontSize: 12.5, color: p.other ? t.text2 : t.text, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.name}</span>
            <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
              <span aria-hidden style={{ flex: '0 0 auto', width: `calc((100% - 52px) * ${share})`, minWidth: 2, height: 10, borderRadius: '0 4px 4px 0', background: p.other ? t.text2 : t.accent, opacity: p.other ? 0.45 : 1 }} />
              <span style={{ fontSize: 12, fontWeight: 600, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>{p.users.toLocaleString()}</span>
            </span>
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------

function LimitsTab({ org, state, prefs, savePrefs }: { org: Org; state: Loaded<OrgLimit[]>; prefs: Prefs; savePrefs: (p: Partial<Prefs>) => void }) {
  const { t } = useUi();
  const [search, setSearch] = useState('');
  const all = useMemo(() => state.data ?? [], [state.data]);
  const shown = useMemo(() => sortLimits(filterLimits(all, { search, category: prefs.category, showUnavailable: prefs.showUnavailable }), prefs.sort), [all, search, prefs.category, prefs.showUnavailable, prefs.sort]);
  const counts = useMemo(() => categoryCounts(all, prefs.showUnavailable), [all, prefs.showUnavailable]);
  const peaks = useMemo(() => categoryPeaks(all), [all]);
  const unavailable = all.filter((l) => !available(l)).length;

  if (!state.data) {
    return state.error !== null ? <RunError error={state.error} org={org} /> : <Placeholder>{state.loading ? <Loading>Reading {org.name}’s limits…</Loading> : 'Limits aren’t available.'}</Placeholder>;
  }

  return (
    <>
      {state.error !== null && <RunError error={state.error} org={org} />}
      <div role="group" aria-label="Areas" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(168px, 1fr))', gap: 8 }}>
        {peaks.map((p) => (
          <AreaButton key={p.category} label={categoryLabel(p.category)} top={p.top} count={p.count} on={prefs.category === p.category} onClick={() => savePrefs({ category: prefs.category === p.category ? 'all' : p.category })} />
        ))}
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
        <SearchField value={search} onChange={setSearch} placeholder="Find a limit" width={220} />
        <Select
          label="Area"
          value={prefs.category}
          onChange={(v) => savePrefs({ category: v })}
          options={[{ value: 'all' as const, label: 'All areas' }, ...LIMIT_CATEGORIES.filter((c) => counts[c.key] > 0 || prefs.category === c.key).map((c) => ({ value: c.key, label: `${c.label} (${counts[c.key]})` }))]}
        />
        {unavailable > 0 && (
          <Toggle on={prefs.showUnavailable} onClick={() => savePrefs({ showUnavailable: !prefs.showUnavailable })} title="Salesforce lists features this org doesn't have with a maximum of 0">
            Show {unavailable.toLocaleString()} not in this org
          </Toggle>
        )}
        <span style={{ flex: 1 }} />
        <span style={{ fontSize: 12.5, color: t.text2 }}>
          {shown.length.toLocaleString()} {shown.length === 1 ? 'limit' : 'limits'}
        </span>
      </div>

      <div style={{ flex: '1 1 auto', minHeight: 280, overflow: 'auto', borderRadius: t.cardRadius, border: `1px solid ${t.divider}` }}>
        <LimitTable limits={shown} sort={prefs.sort} onSort={(sort) => savePrefs({ sort })} />
        {!shown.length && <Placeholder>{all.length ? 'No limits match.' : 'Salesforce didn’t list any limits for this org.'}</Placeholder>}
      </div>
    </>
  );
}

/** An area with the share of its most-used limit; picks the area for the table. */
function AreaButton({ label, top, count, on, onClick }: { label: string; top: OrgLimit; count: number; on: boolean; onClick: () => void }) {
  const { t, selBg, inspRing } = useUi();
  return (
    <button
      type="button"
      aria-pressed={on}
      className={on ? undefined : 'od-act'}
      onClick={onClick}
      title={`${count} ${count === 1 ? 'limit' : 'limits'}. Most used: ${top.label}, ${pctText(top.share)}`}
      style={{ display: 'flex', flexDirection: 'column', alignItems: 'stretch', gap: 3, minWidth: 0, padding: '8px 10px 9px', border: on ? 0 : `1px solid ${t.divider}`, borderRadius: t.cardRadius, background: on ? selBg : 'transparent', boxShadow: on ? inspRing : 'none', color: t.text, textAlign: 'left', fontFamily: 'inherit' }}
    >
      <span style={{ fontSize: 12.5, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{label}</span>
      <span style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', alignItems: 'center', gap: 8, height: 18 }}>
        <Meter value={top.share} tone={usageTone(top.share)} height={4} />
        <Pct share={top.share} width={0} />
      </span>
      <span style={{ fontSize: 11.5, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{top.label}</span>
    </button>
  );
}

const LIMIT_COLUMNS: { key: LimitSortKey | null; label: string; align: 'left' | 'right'; width?: number }[] = [
  { key: 'label', label: 'Limit', align: 'left' },
  { key: 'category', label: 'Area', align: 'left' },
  { key: null, label: 'Period', align: 'left' },
  { key: 'used', label: 'Used', align: 'right' },
  { key: 'max', label: 'Maximum', align: 'right' },
  { key: 'remaining', label: 'Left', align: 'right' },
  { key: 'share', label: 'Usage', align: 'left', width: 190 },
];

function LimitTable({ limits, sort, onSort }: { limits: OrgLimit[]; sort: LimitSort; onSort: (s: LimitSort) => void }) {
  const { t, tone } = useUi();
  if (!limits.length) return null;
  const th: CSSProperties = { position: 'sticky', top: 0, zIndex: 1, padding: 0, background: solid(t.dlgFootSticky), borderBottom: `1px solid ${t.divider}`, fontWeight: 500, whiteSpace: 'nowrap' };
  const td: CSSProperties = { padding: '7px 12px', borderBottom: `1px solid ${t.divider}`, whiteSpace: 'nowrap', verticalAlign: 'middle' };
  const num: CSSProperties = { ...td, textAlign: 'right', fontVariantNumeric: 'tabular-nums' };
  return (
    <table style={{ borderCollapse: 'separate', borderSpacing: 0, width: '100%', minWidth: 760, fontSize: 12.5 }}>
      <thead>
        <tr>
          {LIMIT_COLUMNS.map((c) => {
            const on = c.key !== null && sort.key === c.key;
            const Arrow = on && sort.dir === 'desc' ? ArrowDown : ArrowUp;
            return (
              <th key={c.label} scope="col" style={{ ...th, width: c.width, textAlign: c.align }} aria-sort={on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
                {c.key ? (
                  <button
                    type="button"
                    className="od-act od-sort"
                    data-on={on || undefined}
                    onClick={() => onSort(on ? { key: c.key as LimitSortKey, dir: sort.dir === 'asc' ? 'desc' : 'asc' } : { key: c.key as LimitSortKey, dir: c.key === 'label' || c.key === 'category' ? 'asc' : 'desc' })}
                    title={`Sort by ${c.label.toLowerCase()}`}
                    style={{ display: 'flex', alignItems: 'center', justifyContent: c.align === 'right' ? 'flex-end' : 'flex-start', gap: 4, width: '100%', height: 32, padding: '0 12px', border: 0, borderRadius: 0, background: 'transparent', color: on ? t.text : t.text2, fontSize: 12, fontWeight: on ? 600 : 500, whiteSpace: 'nowrap' }}
                  >
                    {c.align === 'right' && <Arrow className="od-sort-i" size={12} strokeWidth={2.4} aria-hidden />}
                    {c.label}
                    {c.align === 'left' && <Arrow className="od-sort-i" size={12} strokeWidth={2.4} aria-hidden />}
                  </button>
                ) : (
                  <span style={{ display: 'flex', alignItems: 'center', height: 32, padding: '0 12px', color: t.text2, fontSize: 12 }}>{c.label}</span>
                )}
              </th>
            );
          })}
        </tr>
      </thead>
      <tbody>
        {limits.map((l) => {
          const off = !available(l);
          const over = l.remaining < 0;
          return (
            <tr key={l.name} className="od-row" style={{ opacity: off ? 0.6 : 1 }}>
              <td style={{ ...td, maxWidth: 300, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                <span style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
                  <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis' }}>{l.label}</span>
                  <span style={{ fontFamily: t.mono, fontSize: 11, color: t.text2, overflow: 'hidden', textOverflow: 'ellipsis', userSelect: 'text', WebkitUserSelect: 'text' }}>{l.name}</span>
                </span>
              </td>
              <td style={{ ...td, color: t.text2 }}>{categoryLabel(l.category)}</td>
              <td style={{ ...td, color: t.text2 }}>{WINDOW_LABEL[l.window]}</td>
              <td style={num}>{off ? '–' : amount(l, l.used)}</td>
              <td style={num}>{off ? <span style={{ color: t.text2 }}>Not in this org</span> : amount(l, l.max)}</td>
              <td style={{ ...num, color: over ? tone('red')[1] : undefined, fontWeight: over ? 600 : undefined }}>{off ? '–' : amount(l, l.remaining)}</td>
              <td style={td}>
                {off ? (
                  <span style={{ color: t.text2 }}>–</span>
                ) : (
                  <span style={{ display: 'grid', gridTemplateColumns: `minmax(60px, 1fr) ${PCT_W}px`, alignItems: 'center', gap: 8 }}>
                    <Meter value={l.share} tone={usageTone(l.share)} height={6} label={`${l.label}: ${pctText(l.share)} used`} />
                    <Pct share={l.share} />
                  </span>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

// ---------------------------------------------------------------------------
// Licenses
// ---------------------------------------------------------------------------

function LicensesTab({ org, state, prefs, savePrefs }: { org: Org; state: Loaded<Licenses>; prefs: Prefs; savePrefs: (p: Partial<Prefs>) => void }) {
  const [search, setSearch] = useState('');
  const lic = state.data;
  if (!lic) {
    return state.error !== null ? <RunError error={state.error} org={org} /> : <Placeholder>{state.loading ? <Loading>Reading {org.name}’s licenses…</Loading> : 'Licenses aren’t available.'}</Placeholder>;
  }
  const user = lic.user ? sortLicenses(filterLicenses(lic.user, search, prefs.allLicenses), prefs.licenseSort) : null;
  const sets = lic.permissionSet ? sortLicenses(filterLicenses(lic.permissionSet, search, prefs.allLicenses), prefs.licenseSort) : null;
  const hiddenCount = [...(lic.user ?? []), ...(lic.permissionSet ?? [])].filter((l) => !inUse(l)).length;
  const flagged = licenseAlerts(lic.permissionSet ?? []);
  const users = activeUsers(lic);

  return (
    <>
      {state.error !== null && <RunError error={state.error} org={org} />}
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
        <SearchField value={search} onChange={setSearch} placeholder="Find a license" width={220} />
        <Select
          label="Sort"
          value={prefs.licenseSort}
          onChange={(v) => savePrefs({ licenseSort: v })}
          options={[
            { value: 'share' as const, label: 'Fullest first' },
            { value: 'total' as const, label: 'Most seats first' },
            { value: 'name' as const, label: 'By name' },
          ]}
        />
        {hiddenCount > 0 && (
          <Toggle on={prefs.allLicenses} onClick={() => savePrefs({ allLicenses: !prefs.allLicenses })} title="License types with no seats, or switched off">
            Show {hiddenCount.toLocaleString()} without seats
          </Toggle>
        )}
      </div>

      <Insights flagged={flagged} dormant={lic.dormant} />

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, alignItems: 'flex-start' }}>
        <div style={{ flex: '1.4 1 440px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <Card title="User licenses" aside={user ? `${user.length.toLocaleString()} ${user.length === 1 ? 'type' : 'types'} · each user has one` : undefined}>
            {user === null ? <Muted>You can’t see this org’s user licenses. Viewing them needs the View Setup and Configuration permission.</Muted> : <LicenseList list={user} empty={search ? 'No user licenses match.' : 'No user licenses in use.'} />}
          </Card>
          <Card title="Permission set licenses" aside={sets ? `${sets.length.toLocaleString()} ${sets.length === 1 ? 'type' : 'types'} · add features to users` : undefined}>
            {sets === null ? <Muted>You can’t see this org’s permission set licenses.</Muted> : <LicenseList list={sets} empty={search ? 'No permission set licenses match.' : 'No permission set licenses in use.'} />}
          </Card>
        </div>
        <div style={{ flex: '1 1 320px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <Card title="Active users by profile" aside={users !== null ? `${users.toLocaleString()} users · ${lic.profiles?.length ?? 0} profiles` : undefined}>
            {lic.profiles ? <ProfileBars profiles={lic.profiles} /> : <Muted>Salesforce didn’t return user counts for this org.</Muted>}
          </Card>
        </div>
      </div>
    </>
  );
}

function LicenseList({ list, empty }: { list: License[]; empty: string }) {
  const { t, tone } = useUi();
  if (!list.length) return <Muted>{empty}</Muted>;
  return (
    <div style={{ display: 'flex', flexDirection: 'column' }}>
      {list.map((l, i) => {
        const share = licenseShare(l);
        const exp = expiry(l);
        const off = !inUse(l);
        const left = l.total - l.used;
        return (
          <div key={l.id || l.name} style={{ display: 'grid', gridTemplateColumns: `minmax(0, 1.3fr) minmax(60px, 1fr) ${PCT_W}px 92px`, alignItems: 'center', gap: '0 12px', minHeight: 36, padding: '8px 0', borderTop: i ? `1px solid ${t.divider}` : 0, opacity: off ? 0.6 : 1 }}>
            <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 3 }}>
              <span title={l.apiName ? `${l.name} (${l.apiName})` : l.name} style={{ maxWidth: '100%', fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {l.name}
              </span>
              {/disabled/i.test(l.status) && <Badge tone="gray">Switched off</Badge>}
              {exp &&
                (exp.tone ? (
                  <Badge tone={exp.tone} title={new Date(parseSfTime(l.expires) ?? 0).toLocaleDateString(undefined, { dateStyle: 'long' })}>
                    {exp.days < 0 ? `Expired ${dueText(exp.days)}` : `Expires ${dueText(exp.days)}`}
                  </Badge>
                ) : (
                  <span style={{ fontSize: 12, color: t.text2 }}>Expires {new Date(parseSfTime(l.expires) ?? 0).toLocaleDateString(undefined, { dateStyle: 'medium' })}</span>
                ))}
            </span>
            {l.total > 0 ? <Meter value={share} tone={usageTone(share)} height={6} label={`${l.name}: ${pctText(share)} used`} /> : <span style={{ fontSize: 12, color: t.text2 }}>No seats</span>}
            {l.total > 0 ? <Pct share={share} /> : <span />}
            <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 1, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
              <span style={{ fontSize: 12.5, fontWeight: 600 }}>
                {l.used.toLocaleString()} <span style={{ color: t.text2, fontWeight: 400 }}>of {l.total.toLocaleString()}</span>
              </span>
              <span style={{ fontSize: 12, color: left < 0 ? tone('red')[1] : left === 0 && l.total > 0 ? tone('amber')[1] : t.text2, fontWeight: left <= 0 && l.total > 0 ? 600 : 400 }}>{l.total > 0 || l.used > 0 ? leftText(l) : '–'}</span>
            </span>
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Installed packages
// ---------------------------------------------------------------------------

function PackagesTab({ org, state }: { org: Org; state: Loaded<InstalledPackage[]> }) {
  const { t } = useUi();
  const doCopy = useCopy();
  const [search, setSearch] = useState('');
  const list = useMemo(() => state.data ?? [], [state.data]);
  const shown = useMemo(() => filterPackages(list, search), [list, search]);
  if (!state.data) {
    return state.error !== null ? <RunError error={state.error} org={org} /> : <Placeholder>{state.loading ? <Loading>Reading the packages installed in {org.name}…</Loading> : 'Installed packages aren’t available.'}</Placeholder>;
  }
  if (!list.length) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, padding: '48px 16px', textAlign: 'center', color: t.text2 }}>
        <PackageOpen size={30} strokeWidth={1.6} aria-hidden />
        <strong style={{ fontSize: 14, color: t.text }}>No packages are installed in this org</strong>
        <span style={{ maxWidth: 380, fontSize: 12.5, lineHeight: 1.5 }}>Managed and unlocked packages show here once they’re installed, with their namespace and version.</span>
      </div>
    );
  }
  const th: CSSProperties = { position: 'sticky', top: 0, zIndex: 1, height: 32, padding: '0 12px', background: solid(t.dlgFootSticky), borderBottom: `1px solid ${t.divider}`, color: t.text2, fontSize: 12, fontWeight: 500, textAlign: 'left', whiteSpace: 'nowrap' };
  const td: CSSProperties = { padding: '8px 12px', borderBottom: `1px solid ${t.divider}`, whiteSpace: 'nowrap', verticalAlign: 'middle' };
  return (
    <>
      {state.error !== null && <RunError error={state.error} org={org} />}
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
        <SearchField value={search} onChange={setSearch} placeholder="Find a package or namespace" width={260} />
        <span style={{ flex: 1 }} />
        <span style={{ fontSize: 12.5, color: t.text2 }}>
          {shown.length === list.length ? `${list.length.toLocaleString()} ${list.length === 1 ? 'package' : 'packages'}` : `${shown.length.toLocaleString()} of ${list.length.toLocaleString()}`}
        </span>
      </div>
      <div style={{ flex: '1 1 auto', minHeight: 200, overflow: 'auto', borderRadius: t.cardRadius, border: `1px solid ${t.divider}` }}>
        <table style={{ borderCollapse: 'separate', borderSpacing: 0, width: '100%', minWidth: 720, fontSize: 12.5 }}>
            <thead>
              <tr>
                <th scope="col" style={th}>Package</th>
                <th scope="col" style={th}>Namespace</th>
                <th scope="col" style={{ ...th, textAlign: 'right' }}>Version</th>
                <th scope="col" style={th}>Version name</th>
                <th scope="col" style={th}>Version ID</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((p) => (
                <tr key={p.id || p.versionId} className="od-row">
                  <td style={{ ...td, fontWeight: 600, maxWidth: 280, overflow: 'hidden', textOverflow: 'ellipsis' }} title={p.name}>
                    {p.name}
                  </td>
                  <td style={{ ...td, fontFamily: p.namespace ? t.mono : undefined, color: p.namespace ? t.text : t.text2 }}>{p.namespace ?? 'None'}</td>
                  <td style={{ ...td, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{p.version || '–'}</td>
                  <td style={{ ...td, color: t.text2, maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis' }} title={p.versionName}>
                    {p.versionName || '–'}
                  </td>
                  <td style={{ ...td, padding: '4px 8px 4px 12px' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <span style={{ fontFamily: t.mono, fontSize: 12, userSelect: 'text', WebkitUserSelect: 'text' }}>{p.versionId}</span>
                      {p.versionId && (
                        <IconButton label={`Copy the version ID of ${p.name}`} onClick={() => doCopy(p.versionId, 'the version ID')} style={{ width: 24, height: 24 }}>
                          <Copy size={13} strokeWidth={2} />
                        </IconButton>
                      )}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
        </table>
        {!shown.length && <Placeholder>No packages match.</Placeholder>}
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Digital Wallet
// ---------------------------------------------------------------------------

function WalletTab({ org, state }: { org: Org; state: Loaded<Wallet> }) {
  const { t } = useUi();
  if (!state.data) {
    return state.error !== null ? <RunError error={state.error} org={org} /> : <Placeholder>{state.loading ? <Loading>Reading Digital Wallet consumption in {org.name}…</Loading> : 'Digital Wallet isn’t available.'}</Placeholder>;
  }
  const w = state.data;
  if (!w.available || !w.cards.length) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, padding: '48px 16px', textAlign: 'center', color: t.text2 }}>
        <WalletIcon size={30} strokeWidth={1.6} aria-hidden />
        <strong style={{ fontSize: 14, color: t.text }}>{w.available ? 'No consumption cards yet' : 'Digital Wallet isn’t available in this org'}</strong>
        <span style={{ maxWidth: 460, fontSize: 12.5, lineHeight: 1.5 }}>
          Digital Wallet tracks usage-based products such as Data 360 and Agentforce credits. Salesforce offers it in Enterprise and Unlimited Edition orgs with Data 360 turned on, to admins and users with the View Consumption permission.
        </span>
        {!w.available && w.message && <span style={{ maxWidth: 460, fontSize: 12, fontFamily: t.mono, overflowWrap: 'anywhere' }}>Salesforce said: {w.message}</span>}
      </div>
    );
  }
  const alerts = w.cards.reduce((n, c) => n + c.alerts.length, 0);
  const tight = w.cards.filter((c) => c.share !== null && c.share >= 0.75).length;
  return (
    <>
      {state.error !== null && <RunError error={state.error} org={org} />}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))', gap: 10 }}>
        <StatCard label="Consumption cards" value={w.cards.length.toLocaleString()} sub={`${w.cards.filter((c) => c.env === 'Production').length} production · ${w.cards.filter((c) => c.env !== 'Production').length} sandbox`} />
        <StatCard label="75% used or more" value={tight.toLocaleString()} tone={tight ? 'amber' : undefined} sub={tight ? 'Close to running out' : 'Every card has room'} />
        <StatCard label="Alerts triggered" value={alerts.toLocaleString()} tone={alerts ? 'amber' : undefined} sub={alerts ? 'Thresholds already passed' : 'None so far'} />
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: 12 }}>
        {w.cards.map((c) => (
          <WalletCardView key={c.key} card={c} />
        ))}
      </div>
      <Muted>Usage is what Salesforce has counted so far, so it can differ a little from your statement. Set alerts and see usage by day in Setup, under Digital Wallet.</Muted>
    </>
  );
}

function WalletCardView({ card: c }: { card: WalletCard }) {
  const { t, tone } = useUi();
  const share = c.share;
  const fg = share !== null && usageLevel(share) !== 'ok' ? tone(usageTone(share))[1] : t.text;
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0, padding: '14px 16px 16px', borderRadius: t.cardRadius, border: `1px solid ${t.divider}` }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
        <h2 title={c.developerName} style={{ margin: 0, fontSize: 13.5, fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {c.name}
        </h2>
        <span style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {c.env && <Badge tone={c.env === 'Production' ? 'slate' : 'gray'}>{c.env}</Badge>}
          {c.model && <Badge tone="gray">{usageModelLabel(c.model)}</Badge>}
        </span>
      </div>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
        <span title={c.used.toLocaleString()} style={{ fontSize: 22, fontWeight: 700, color: fg, fontVariantNumeric: 'tabular-nums' }}>
          {units(c.used)}
        </span>
        <span style={{ fontSize: 12.5, color: t.text2 }}>{c.total > 0 ? `of ${units(c.total)} units used` : 'units used'}</span>
        <span style={{ flex: 1 }} />
        {share !== null && <Pct share={share} />}
      </div>
      {share !== null ? (
        <>
          <Meter value={share} tone={usageTone(share)} height={8} label={`${c.name} used`} />
          <span style={{ fontSize: 12, color: t.text2 }}>{c.total > c.used ? `${units(c.total - c.used)} units left` : 'Nothing left of the entitlement'}</span>
        </>
      ) : (
        <span style={{ fontSize: 12, color: t.text2 }}>{c.model === 'Unlimited' ? 'Unlimited: no fixed entitlement.' : 'Billed as used: no fixed entitlement.'}</span>
      )}
      {c.alerts.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, paddingTop: 8, borderTop: `1px solid ${t.divider}` }}>
          {c.alerts.map((a, i) => (
            <span key={i} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: t.text2 }}>
              <BellRing size={12} strokeWidth={2} aria-hidden style={{ color: tone('amber')[1] }} />
              <span style={{ flex: 1 }}>
                Alert at <strong style={{ color: t.text }}>{alertText(a)}</strong>
                {a.notified ? ' · notified' : ''}
              </span>
              {a.at && <span title={a.at}>{ago(a.at)}</span>}
            </span>
          ))}
        </div>
      )}
    </section>
  );
}
