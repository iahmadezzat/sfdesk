// Org Info's Compare tab: the active connection next to a second org, with its
// details, Apex coverage, limits, licenses and installed packages matched up so
// the differences stand out. It only reads, from both orgs.

import { ArrowLeftRight } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { KINDS, type ToneKey } from '../lib/orgs';
import { amount, pctText, usageTone, type InstalledPackage, type License, type Licenses, type OrgLimit, type Overview } from '../lib/orginfo';
import {
  belowTarget,
  compareCoverage,
  compareLicenses,
  compareLimits,
  comparePackages,
  deltaText,
  differences,
  overviewRows,
  ratioText,
  type CoveragePair,
  type LicensePair,
  type LimitPair,
  type PackagePair,
  type PairState,
} from '../lib/orgcompare';
import { coverageTone, DEPLOY_MIN, type CoverageList, type CoverageRow } from '../lib/tests';
import type { Org } from '../lib/types';
import { useUi } from '../theme/theme';
import { Placeholder, RunError } from './Page';
import { Badge, Meter, Select, StatCard } from './Panels';
import { Card, Loading, Muted, Toggle, type Loaded } from './OrgInfoParts';
import { KindAvatar } from './ui';

export interface Side {
  overview: Loaded<Overview | null>;
  limits: Loaded<OrgLimit[]>;
  licenses: Loaded<Licenses>;
  packages: Loaded<InstalledPackage[]>;
  coverage: Loaded<CoverageList>;
}

/** How many rows a section shows before "Show all". */
const FIRST = 12;

export function CompareTab({ a, b, choices, onPick, showSame, onShowSame, sideA, sideB }: { a: Org; b: Org | null; choices: Org[]; onPick: (username: string) => void; showSame: boolean; onShowSame: (on: boolean) => void; sideA: Side; sideB: Side | null }) {
  const { t } = useUi();
  const picker = (
    <Select
      label="Org to compare with"
      value={b?.username ?? ''}
      onChange={(v) => v && onPick(v)}
      options={[...(b ? [] : [{ value: '', label: 'Choose an org…' }]), ...choices.map((o) => ({ value: o.username, label: `${o.name} · ${KINDS[o.kind].label}` }))]}
      width={260}
    />
  );

  if (!choices.length) {
    return <Placeholder>Add a second connection to compare {a.name} with it.</Placeholder>;
  }

  const head = (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
        <KindAvatar kind={a.kind} size={18} letter radius="5px" />
        <strong>{a.name}</strong>
      </span>
      <span style={{ fontSize: 13, color: t.text2 }}>compared with</span>
      {picker}
      <span style={{ flex: 1 }} />
      <Toggle on={showSame} onClick={() => onShowSame(!showSame)} title="Also list what is the same in both orgs">
        Show what’s the same
      </Toggle>
    </div>
  );

  if (!b || !sideB) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, flex: '1 1 auto', padding: '48px 24px', textAlign: 'center' }}>
        <ArrowLeftRight size={26} strokeWidth={1.6} color={t.text2} aria-hidden />
        <strong style={{ fontSize: 15 }}>Compare {a.name} with another org</strong>
        <span style={{ maxWidth: 460, fontSize: 13, lineHeight: 1.5, color: t.text2 }}>See what each org is, its Apex coverage, limits, licenses and installed packages side by side. Useful before a deploy, or to check that a sandbox still matches production. It only reads.</span>
        {picker}
      </div>
    );
  }

  // An org that couldn't be read at all, an expired sign-in say, gets one message instead of one per section.
  const down = (x: Side) => {
    const parts = Object.values(x) as Loaded<unknown>[];
    return parts.every((p) => p.data === null && !p.loading) ? (parts.find((p) => p.error !== null)?.error ?? null) : null;
  };
  const downA = down(sideA);
  const downB = down(sideB);
  if (downA !== null || downB !== null) {
    return (
      <>
        {head}
        {downA !== null && <Labeled label={`Couldn’t read ${a.name}`}><RunError error={downA} org={a} /></Labeled>}
        {downB !== null && <Labeled label={`Couldn’t read ${b.name}`}><RunError error={downB} org={b} /></Labeled>}
      </>
    );
  }

  const cov = compareCoverage(sideA.coverage.data, sideB.coverage.data);
  const limits = sideA.limits.data && sideB.limits.data ? compareLimits(sideA.limits.data, sideB.limits.data) : null;
  const licenses = compareLicenses(sideA.licenses.data, sideB.licenses.data);
  const packages = comparePackages(sideA.packages.data, sideB.packages.data);
  const facts = overviewRows(sideA.overview.data, sideB.overview.data);
  const factDiffs = facts.filter((f) => !f.same).length;

  return (
    <>
      {head}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
        <StatCard label="Org-wide coverage" value={<CoverageValue a={cov?.orgWide.a ?? null} b={cov?.orgWide.b ?? null} />} sub={coverageSub(sideA.coverage.data, sideB.coverage.data)} title={`Org-wide Apex coverage in ${a.name}, then ${b.name}. Production deploys need ${DEPLOY_MIN}%.`} />
        <StatCard label="Apex that differs" value={cov ? differences(cov.rows).toLocaleString() : dash(sideA.coverage, sideB.coverage)} sub={cov ? `of ${cov.rows.length.toLocaleString()} classes and triggers` : ' '} tone={cov && differences(cov.rows) ? 'amber' : undefined} />
        <StatCard label="Limits that differ" value={limits ? differences(limits).toLocaleString() : dash(sideA.limits, sideB.limits)} sub={limits ? `of ${limits.length.toLocaleString()} limits` : ' '} tone={limits && differences(limits) ? 'amber' : undefined} />
        <StatCard label="Licenses that differ" value={licenses ? differences(licenses).toLocaleString() : dash(sideA.licenses, sideB.licenses)} sub={licenses ? `of ${licenses.length.toLocaleString()} in use` : ' '} tone={licenses && differences(licenses) ? 'amber' : undefined} />
        <StatCard label="Packages that differ" value={packages ? differences(packages).toLocaleString() : dash(sideA.packages, sideB.packages)} sub={packages ? `of ${packages.length.toLocaleString()} installed` : ' '} tone={packages && differences(packages) ? 'amber' : undefined} />
      </div>

      <Card title="The orgs" aside={facts.length ? (factDiffs ? `${factDiffs} ${factDiffs === 1 ? 'difference' : 'differences'}` : 'The same') : undefined}>
        <SideErrors a={a} b={b} left={sideA.overview} right={sideB.overview} what="details" />
        {facts.length > 0 && !factDiffs && !showSame && <Muted>Same edition, type, release, instance, language, locale, time zone, currency and fiscal year.</Muted>}
        {facts.some((f) => showSame || !f.same) && (
          <Grid a={a} b={b} head="" note={false}>
            {facts.filter((f) => showSame || !f.same).map((f) => (
              <Row key={f.label} state={f.same ? 'same' : 'differs'} cells={[<Name key="n" name={f.label} differs={!f.same} />, <Value key="a" text={f.a} strong={!f.same} />, <Value key="b" text={f.b} strong={!f.same} />]} />
            ))}
          </Grid>
        )}
      </Card>

      <Section title="Apex coverage" a={a} b={b} left={sideA.coverage} right={sideB.coverage} what="Apex coverage" rows={cov?.rows ?? null} showSame={showSame} empty="Neither org has Apex with coverage." same="Every class and trigger has the same coverage in both orgs." head="Class or trigger" render={(p) => coverageRow(p, a, b)} />
      <Section title="Limits" a={a} b={b} left={sideA.limits} right={sideB.limits} what="limits" rows={limits} showSame={showSame} empty="Neither org reported its limits." same="Both orgs have the same maximum for every limit." head="Limit" render={(p) => limitRow(p, a, b)} aside="Usage always differs, so only different maximums count" />
      <Section title="Licenses" a={a} b={b} left={sideA.licenses} right={sideB.licenses} what="licenses" rows={licenses} showSame={showSame} empty="Neither org has licenses in use." same="Both orgs have the same licenses, with the same totals." head="License" render={(p) => licenseRow(p, a, b)} />
      <Section title="Installed packages" a={a} b={b} left={sideA.packages} right={sideB.packages} what="installed packages" rows={packages} showSame={showSame} empty="Neither org has installed packages." same="Both orgs have the same packages at the same versions." head="Package" render={(p) => packageRow(p, a, b)} />
    </>
  );
}

const dash = (x: Loaded<unknown>, y: Loaded<unknown>) => (x.loading || y.loading ? '…' : '–');

function CoverageValue({ a, b }: { a: number | null; b: number | null }) {
  const { tone } = useUi();
  const one = (n: number | null) => (n === null ? '–' : <span style={{ color: tone(coverageTone(n))[1] }}>{n}%</span>);
  return (
    <span>
      {one(a)} <span style={{ fontWeight: 400, opacity: 0.6 }}>vs</span> {one(b)}
    </span>
  );
}

function coverageSub(x: CoverageList | null, y: CoverageList | null): string {
  const bx = belowTarget(x);
  const by = belowTarget(y);
  if (bx === null || by === null) return ' ';
  return `${bx.toLocaleString()} vs ${by.toLocaleString()} under ${DEPLOY_MIN}%`;
}

/** Why a side couldn't be read, for each org that failed. */
function SideErrors({ a, b, left, right, what }: { a: Org; b: Org; left: Loaded<unknown>; right: Loaded<unknown>; what: string }) {
  const loading = [left.loading && a.name, right.loading && b.name].filter(Boolean) as string[];
  return (
    <>
      {left.error !== null && <Labeled label={`${a.name}’s ${what}`}><RunError error={left.error} org={a} /></Labeled>}
      {right.error !== null && <Labeled label={`${b.name}’s ${what}`}><RunError error={right.error} org={b} /></Labeled>}
      {loading.length > 0 && <Loading>Reading {loading.join(' and ')}…</Loading>}
    </>
  );
}

function Labeled({ label, children }: { label: string; children: ReactNode }) {
  const { t } = useUi();
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <span style={{ fontSize: 12, fontWeight: 600, color: t.text2 }}>{label}</span>
      {children}
    </div>
  );
}

function Section<P extends { key: string; state: string }>({
  title,
  aside,
  a,
  b,
  left,
  right,
  what,
  rows,
  showSame,
  empty,
  same,
  head,
  render,
}: {
  title: string;
  aside?: string;
  a: Org;
  b: Org;
  left: Loaded<unknown>;
  right: Loaded<unknown>;
  what: string;
  rows: P[] | null;
  showSame: boolean;
  empty: string;
  same: string;
  head: string;
  render: (p: P) => ReactNode[];
}) {
  const [all, setAll] = useState(false);
  const { t } = useUi();
  const n = rows ? differences(rows) : 0;
  const shown = rows ? rows.filter((p) => showSame || p.state !== 'same') : [];
  const list = all ? shown : shown.slice(0, FIRST);
  const summary = rows ? (n ? `${n.toLocaleString()} ${n === 1 ? 'difference' : 'differences'}` : rows.length ? 'The same' : '') : '';
  return (
    <Card title={title} aside={[summary, aside].filter(Boolean).join(' · ') || undefined}>
      <SideErrors a={a} b={b} left={left} right={right} what={what} />
      {rows && !rows.length && <Muted>{empty}</Muted>}
      {rows && rows.length > 0 && !shown.length && <Muted>{same}</Muted>}
      {list.length > 0 && (
        <Grid a={a} b={b} head={head}>
          {list.map((p) => (
            <Row key={p.key} state={p.state as PairState} cells={render(p)} />
          ))}
        </Grid>
      )}
      {shown.length > FIRST && (
        <button type="button" onClick={() => setAll((v) => !v)} style={{ alignSelf: 'flex-start', height: 24, padding: '0 6px', margin: '-4px -6px', border: 0, borderRadius: 6, background: 'transparent', color: t.accentText, fontSize: 12.5, fontWeight: 600 }}>
          {all ? 'Show fewer' : `Show all ${shown.length.toLocaleString()}`}
        </button>
      )}
    </Card>
  );
}

/** Rows of name, the first org, the second org and what differs, with the org names as headings. */
function Grid({ a, b, head, note = true, children }: { a: Org; b: Org; head: string; note?: boolean; children: ReactNode }) {
  const { t } = useUi();
  const cols = note ? 'minmax(0, 1.3fr) minmax(0, 1fr) minmax(0, 1fr) minmax(96px, 0.75fr)' : 'minmax(0, 0.8fr) minmax(0, 1fr) minmax(0, 1fr)';
  const th = { fontSize: 11.5, fontWeight: 600, color: t.text2, textTransform: 'uppercase' as const, letterSpacing: '0.04em', whiteSpace: 'nowrap' as const, overflow: 'hidden', textOverflow: 'ellipsis', display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, height: 20, padding: '0 14px 6px 0' };
  const org = (o: Org) => (
    <span role="columnheader" style={{ ...th, paddingRight: note ? 14 : 16 }} title={`${o.name} · ${KINDS[o.kind].label}`}>
      <KindAvatar kind={o.kind} size={14} letter radius="4px" />
      <span style={{ textTransform: 'none', letterSpacing: 0, fontSize: 12, color: t.text, overflow: 'hidden', textOverflow: 'ellipsis' }}>{o.name}</span>
    </span>
  );
  return (
    <div role="table" style={{ display: 'grid', gridTemplateColumns: cols, margin: '0 -16px' }}>
      <div role="row" style={{ display: 'contents' }}>
        <span role="columnheader" style={{ ...th, paddingLeft: 16 }}>
          {head}
        </span>
        {org(a)}
        {org(b)}
        {note && <span role="columnheader" style={{ ...th, paddingRight: 16 }}>Difference</span>}
      </div>
      {children}
    </div>
  );
}

function Row({ state, cells }: { state: PairState | 'same' | 'differs'; cells: ReactNode[] }) {
  const { t } = useUi();
  const cell = (i: number) => ({ padding: `7px ${i === cells.length - 1 ? 16 : 14}px 7px ${i === 0 ? 16 : 0}px`, borderTop: `1px solid ${t.divider}`, minWidth: 0, display: 'flex', alignItems: 'center' });
  return (
    <div role="row" data-state={state} style={{ display: 'contents' }}>
      {cells.map((c, i) => (
        <span key={i} role={i === 0 ? 'rowheader' : 'cell'} style={cell(i)}>
          {c}
        </span>
      ))}
    </div>
  );
}

function Name({ name, note, differs }: { name: ReactNode; note?: ReactNode; differs?: boolean }) {
  const { t, tone } = useUi();
  return (
    <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
      <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, fontSize: 13, fontWeight: 600 }}>
        <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={typeof name === 'string' ? name : undefined}>
          {name}
        </span>
        {differs && <span role="img" aria-label="Differs" title="Differs" style={{ flex: '0 0 auto', width: 7, height: 7, borderRadius: 7, background: tone('amber')[2] }} />}
      </span>
      {note && <span style={{ fontSize: 11.5, color: t.text2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{note}</span>}
    </span>
  );
}

function Value({ text, strong, sub }: { text: ReactNode; strong?: boolean; sub?: ReactNode }) {
  const { t } = useUi();
  return (
    <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1, overflowWrap: 'anywhere' }}>
      <span style={{ fontSize: 13, fontWeight: strong ? 600 : 400, color: text === '' || text === null ? t.text2 : t.text, fontVariantNumeric: 'tabular-nums' }}>{text === '' || text === null ? '–' : text}</span>
      {sub && <span style={{ fontSize: 11.5, color: t.text2, fontVariantNumeric: 'tabular-nums' }}>{sub}</span>}
    </span>
  );
}

const Missing = () => <Value text="" sub="Not in this org" />;

function Note({ tone, children }: { tone?: ToneKey; children: ReactNode }) {
  const { t } = useUi();
  if (tone)
    return (
      <Badge tone={tone} style={{ height: 'auto', minHeight: 20, padding: '2px 7px', whiteSpace: 'normal', lineHeight: 1.3, maxWidth: '100%' }}>
        {children}
      </Badge>
    );
  return <span style={{ fontSize: 12, color: t.text2 }}>{children}</span>;
}

const only = (state: PairState, a: Org, b: Org) => (state === 'onlyA' ? <Note tone="slate">Only in {a.name}</Note> : state === 'onlyB' ? <Note tone="slate">Only in {b.name}</Note> : null);

// ---------------------------------------------------------------------------

function CoverageCell({ c }: { c: CoverageRow | null }) {
  const { tone } = useUi();
  if (!c) return <Missing />;
  return (
    <span style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
      <span style={{ fontSize: 13, fontWeight: 700, color: tone(coverageTone(c.pct))[1], fontVariantNumeric: 'tabular-nums' }}>{c.pct}%</span>
      <span style={{ fontSize: 11.5, opacity: 0.7, fontVariantNumeric: 'tabular-nums' }}>
        {c.covered.toLocaleString()} of {c.total.toLocaleString()} lines
      </span>
    </span>
  );
}

function coverageRow(p: CoveragePair, a: Org, b: Org): ReactNode[] {
  const note =
    only(p.state, a, b) ??
    (p.delta !== null && p.delta !== 0 ? (
      <span style={{ display: 'flex', flexDirection: 'column', gap: 2, alignItems: 'flex-start' }}>
        <Note tone={p.delta > 0 ? 'green' : 'red'}>{deltaText(p.delta)}</Note>
        {p.codeDiffers && <Note>Code differs</Note>}
      </span>
    ) : p.codeDiffers ? (
      <Note>Code differs</Note>
    ) : (
      <Note>Same</Note>
    ));
  return [<Name key="n" name={p.name} note={p.trigger ? 'Trigger' : undefined} />, <CoverageCell key="a" c={p.a} />, <CoverageCell key="b" c={p.b} />, note];
}

function LimitCell({ l }: { l: OrgLimit | null }) {
  if (!l) return <Missing />;
  return (
    <span style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
      <span style={{ fontSize: 12.5, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
        <strong style={{ fontWeight: 600 }}>{amount(l, l.max)}</strong> <span style={{ opacity: 0.7 }}>· {pctText(l.share)} used</span>
      </span>
      <Meter value={l.share} tone={usageTone(l.share)} height={4} />
    </span>
  );
}

function limitRow(p: LimitPair, a: Org, b: Org): ReactNode[] {
  const ratio = p.a && p.b ? ratioText(p.a.max, p.b.max) : '';
  const note = only(p.state, a, b) ?? (p.state === 'differs' ? <Note tone="amber">{ratio ? `${ratio} in ${b.name}` : 'Different'}</Note> : <Note>Same maximum</Note>);
  return [<Name key="n" name={p.label} note={(p.a ?? p.b)?.name} />, <LimitCell key="a" l={p.a} />, <LimitCell key="b" l={p.b} />, note];
}

function LicenseCell({ l }: { l: License | null }) {
  if (!l) return <Missing />;
  return <Value text={`${l.used.toLocaleString()} of ${l.total.toLocaleString()}`} sub={l.total > 0 ? `${l.total - l.used >= 0 ? (l.total - l.used).toLocaleString() : 0} left` : undefined} />;
}

function licenseRow(p: LicensePair, a: Org, b: Org): ReactNode[] {
  let note = only(p.state, a, b);
  if (!note && p.a && p.b) {
    const d = p.b.total - p.a.total;
    note = d ? <Note tone="amber">{`${Math.abs(d).toLocaleString()} ${d > 0 ? 'more' : 'fewer'} in ${b.name}`}</Note> : <Note>Same total</Note>;
  }
  return [<Name key="n" name={p.name} note={p.kind === 'permissionSet' ? 'Permission set license' : 'User license'} />, <LicenseCell key="a" l={p.a} />, <LicenseCell key="b" l={p.b} />, note];
}

function PackageCell({ p }: { p: InstalledPackage | null }) {
  if (!p) return <Missing />;
  return <Value text={p.version || '–'} sub={p.versionName && p.versionName !== p.version ? p.versionName : undefined} />;
}

function packageRow(p: PackagePair, a: Org, b: Org): ReactNode[] {
  const note = only(p.state as PairState, a, b) ?? (p.state === 'newerA' ? <Note tone="amber">Newer in {a.name}</Note> : p.state === 'newerB' ? <Note tone="amber">Newer in {b.name}</Note> : <Note>Same version</Note>);
  return [<Name key="n" name={p.name} note={p.namespace ?? undefined} />, <PackageCell key="a" p={p.a} />, <PackageCell key="b" p={p.b} />, note];
}
