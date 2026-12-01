// The Health Check tab of Org Info: Salesforce's Security Health Check score and
// settings, and what sfDesk adds to it (who can change all data, idle users and
// seats, limits, Apex coverage, API versions, Process Builder, failed jobs).

import { ArrowDown, ArrowRight, ChevronDown, CircleAlert, CircleCheck, CircleSlash, ExternalLink, Info, TriangleAlert } from 'lucide-react';
import { useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { CATEGORY_TEXT, PART_TEXT, STATUS_TEXT, partError, riskCounts, scoreBand, settingGroups, type Finding, type FindingGo, type FindingLevel, type Health, type HealthError, type HealthPart, type HealthSetting, type SettingStatus } from '../lib/orghealth';
import type { Org } from '../lib/types';
import type { ToneKey } from '../theme/tokens';
import { useStore } from '../state/store';
import { useUi } from '../theme/theme';
import { Card, LinkButton, Loading, Muted, Toggle, solid, type Loaded } from './OrgInfoParts';
import { Placeholder, RunError } from './Page';
import { Badge, Meter, StatCard } from './Panels';

const LEVEL: Record<FindingLevel, { Icon: typeof Info; tone: ToneKey; label: string }> = {
  high: { Icon: TriangleAlert, tone: 'red', label: 'High' },
  medium: { Icon: CircleAlert, tone: 'amber', label: 'Medium' },
  low: { Icon: Info, tone: 'slate', label: 'Low' },
  ok: { Icon: CircleCheck, tone: 'green', label: 'Passed' },
};

const GO_TEXT: Record<FindingGo, string> = { limits: 'Limits', licenses: 'Licenses', tests: 'Apex Tests', settings: 'Settings' };
const GO_TITLE: Record<FindingGo, string> = { limits: 'Show the Limits tab', licenses: 'Show the Licenses tab', tests: 'Go to Apex Tests', settings: 'Show Salesforce’s settings below' };

const STATUS_TONE: Record<SettingStatus, ToneKey> = { HIGH_RISK: 'red', MEDIUM_RISK: 'amber', MEETS_STANDARD: 'green' };

export function HealthTab({ org, state, findings, goTo }: { org: Org; state: Loaded<Health>; findings: Finding[]; goTo: (tab: 'limits' | 'licenses') => void }) {
  const { act } = useStore();
  const [allSettings, setAllSettings] = useState(false);
  const [showPassed, setShowPassed] = useState(false);
  const settingsRef = useRef<HTMLDivElement>(null);
  const h = state.data;
  if (!h) {
    return state.error !== null ? <RunError error={state.error} org={org} /> : <Placeholder>{state.loading ? <Loading>Running the Health Check on {org.name}…</Loading> : 'The Health Check isn’t available.'}</Placeholder>;
  }

  const std = h.standard;
  const counts = std ? riskCounts(std.settings) : null;
  const band = std && std.score !== null ? scoreBand(std.score) : null;
  const open = findings.filter((f) => f.level !== 'ok');
  const passed = findings.filter((f) => f.level === 'ok');
  const high = open.filter((f) => f.level === 'high').length;
  const missing = Object.entries(h.errors) as [HealthPart, HealthError][];
  const go = (to: FindingGo) => {
    if (to === 'tests') act.showView('tests');
    else if (to === 'settings') settingsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    else goTo(to);
  };
  const stdNone = h.errors.standard ? 'Couldn’t read it' : 'Not reported';

  return (
    <>
      {state.error !== null && <RunError error={state.error} org={org} />}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))', gap: 10 }}>
        <StatCard
          label="Health Check score"
          value={std?.score != null ? `${std.score}%` : '–'}
          tone={band?.tone}
          sub={band ? (std?.customBaseline ? `${band.label} · custom baseline` : band.label) : stdNone}
          title="Salesforce’s Security Health Check score: how closely the org’s security settings match the baseline, weighted by risk"
        >
          {band && std?.score != null && (
            <span style={{ marginTop: 4 }}>
              <Meter value={std.score / 100} tone={band.tone} height={5} label={`Health Check score ${std.score}%`} />
            </span>
          )}
        </StatCard>
        <StatCard label="High risk" value={counts ? counts.high.toLocaleString() : '–'} tone={counts?.high ? 'red' : undefined} sub={counts ? (counts.high ? 'Below the baseline' : 'No settings') : stdNone} title="Security settings Salesforce rates a high risk" />
        <StatCard label="Medium risk" value={counts ? counts.medium.toLocaleString() : '–'} tone={counts?.medium ? 'amber' : undefined} sub={counts ? (counts.medium ? 'Below the baseline' : 'No settings') : stdNone} title="Security settings Salesforce rates a medium risk" />
        <StatCard
          label="To look at"
          value={open.length.toLocaleString()}
          tone={high ? 'red' : open.some((f) => f.level === 'medium') ? 'amber' : undefined}
          sub={(['high', 'medium', 'low'] as const).map((l) => [l, open.filter((f) => f.level === l).length] as const).filter(([, n]) => n).map(([l, n]) => `${n.toLocaleString()} ${l}`).join(' · ') || 'Nothing needs a look'}
          title="Everything below that needs a look, from Salesforce’s settings and sfDesk’s own checks"
        />
      </div>

      <Card title="What to look at" aside={open.length ? 'Worst first' : undefined}>
        {open.length ? (
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            {open.map((f, i) => (
              <FindingRow key={f.key} f={f} first={i === 0} onGo={go} />
            ))}
          </div>
        ) : (
          <Muted>Nothing needs a look{missing.length ? ' in what sfDesk could read' : ''}.</Muted>
        )}
        {passed.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <ExpandButton open={showPassed} onClick={() => setShowPassed(!showPassed)} controls="od-health-passed">
              {passed.length.toLocaleString()} {passed.length === 1 ? 'check' : 'checks'} passed
            </ExpandButton>
            {showPassed && (
              <div id="od-health-passed" style={{ display: 'flex', flexDirection: 'column' }}>
                {passed.map((f, i) => (
                  <FindingRow key={f.key} f={f} first={i === 0} onGo={go} />
                ))}
              </div>
            )}
          </div>
        )}
        {missing.length > 0 && <NotChecked missing={missing} />}
      </Card>

      <div ref={settingsRef} style={{ scrollMarginTop: 8 }}>
        <Card
          title="Salesforce’s Health Check"
          aside={std ? (std.customBaseline ? 'Measured against your custom baseline' : 'Measured against Salesforce’s baseline') : undefined}
          action={
            <LinkButton Icon={ExternalLink} onClick={() => act.openOrg(org, 'health')} title={`Open Health Check in Setup for ${org.name}`}>
              Open in Setup
            </LinkButton>
          }
        >
          {!std ? (
            <Muted>{h.errors.standard ? `Couldn’t read Salesforce’s Health Check. ${partError(h.errors.standard)}` : 'Salesforce didn’t return a Health Check for this org.'}</Muted>
          ) : !std.settings.length ? (
            <Muted>Salesforce didn’t list any settings for this org.</Muted>
          ) : (
            <SettingsTable settings={std.settings} all={allSettings} onAll={() => setAllSettings(!allSettings)} />
          )}
          <Muted>Salesforce weighs each setting by its risk to get the score. Change settings in Setup, under Health Check, where Fix Risks fixes several at once, then refresh here.</Muted>
        </Card>
      </div>
    </>
  );
}

function ExpandButton({ open, onClick, controls, children }: { open: boolean; onClick: () => void; controls: string; children: ReactNode }) {
  const { t } = useUi();
  return (
    <button
      type="button"
      className="od-act"
      aria-expanded={open}
      aria-controls={controls}
      onClick={onClick}
      style={{ alignSelf: 'flex-start', display: 'inline-flex', alignItems: 'center', gap: 4, height: 24, margin: '0 -6px', padding: '0 6px', border: 0, borderRadius: 6, background: 'transparent', color: t.accentText, fontSize: 12.5, fontWeight: 600, whiteSpace: 'nowrap' }}
    >
      {children}
      <ChevronDown size={13} strokeWidth={2.2} aria-hidden style={{ transform: open ? 'rotate(180deg)' : undefined }} />
    </button>
  );
}

function FindingRow({ f, first, onGo }: { f: Finding; first: boolean; onGo: (to: FindingGo) => void }) {
  const { t, tone } = useUi();
  const [open, setOpen] = useState(false);
  const lv = LEVEL[f.level];
  const id = `od-finding-${f.key}`;
  const rows = f.table?.rows.length ?? 0;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: f.level === 'ok' ? '6px 0' : '10px 0', borderTop: first ? 0 : `1px solid ${t.divider}` }}>
      <div style={{ display: 'grid', gridTemplateColumns: '18px minmax(0, 1fr) auto', alignItems: 'start', gap: '0 10px' }}>
        <span role="img" aria-label={lv.label} title={lv.label} style={{ display: 'inline-flex', marginTop: 1, color: tone(lv.tone)[1] }}>
          <lv.Icon size={15} strokeWidth={2.2} />
        </span>
        <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
          <span style={{ fontSize: 13, fontWeight: f.level === 'ok' ? 500 : 600, lineHeight: 1.4 }}>{f.title}</span>
          {f.detail && <span style={{ fontSize: 12.5, lineHeight: 1.45, color: t.text2 }}>{f.detail}</span>}
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10, paddingTop: 1 }}>
          {rows > 0 && (
            <ExpandButton open={open} onClick={() => setOpen(!open)} controls={id}>
              {open ? 'Hide' : `Show ${rows.toLocaleString()}`}
            </ExpandButton>
          )}
          {f.go && (
            <LinkButton Icon={f.go === 'settings' ? ArrowDown : ArrowRight} onClick={() => onGo(f.go!)} title={GO_TITLE[f.go]}>
              {GO_TEXT[f.go]}
            </LinkButton>
          )}
        </span>
      </div>
      {open && f.table && (
        <div id={id} style={{ marginLeft: 28 }}>
          <SmallTable columns={f.table.columns} rows={f.table.rows} />
        </div>
      )}
    </div>
  );
}

function SmallTable({ columns, rows }: { columns: string[]; rows: string[][] }) {
  const { t } = useUi();
  const th: CSSProperties = { position: 'sticky', top: 0, zIndex: 1, height: 30, padding: '0 10px', background: solid(t.dlgFootSticky), borderBottom: `1px solid ${t.divider}`, color: t.text2, fontSize: 12, fontWeight: 500, textAlign: 'left', whiteSpace: 'nowrap' };
  const td: CSSProperties = { padding: '6px 10px', borderBottom: `1px solid ${t.divider}`, whiteSpace: 'nowrap', verticalAlign: 'middle' };
  return (
    <div style={{ maxHeight: 264, overflow: 'auto', borderRadius: t.cardRadius, border: `1px solid ${t.divider}` }}>
      <table style={{ borderCollapse: 'separate', borderSpacing: 0, width: '100%', fontSize: 12.5 }}>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c} scope="col" style={th}>
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="od-row">
              {r.map((cell, j) => (
                <td key={j} style={{ ...td, whiteSpace: j === 0 || j === r.length - 1 ? 'nowrap' : 'normal', fontWeight: j === 0 ? 600 : undefined, color: j === 0 ? t.text : t.text2, userSelect: 'text', WebkitUserSelect: 'text' }}>
                  {cell || '–'}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function NotChecked({ missing }: { missing: [HealthPart, HealthError][] }) {
  const { t } = useUi();
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 10, borderTop: `1px solid ${t.divider}` }}>
      {missing.map(([part, e]) => (
        <span key={part} style={{ display: 'grid', gridTemplateColumns: '18px minmax(0, 1fr)', gap: '0 10px', fontSize: 12.5, lineHeight: 1.45, color: t.text2 }}>
          <span role="img" aria-label="Not checked" style={{ display: 'inline-flex', marginTop: 1 }}>
            <CircleSlash size={15} strokeWidth={2} />
          </span>
          <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
            <strong style={{ fontWeight: 600, color: t.text }}>Couldn’t check {PART_TEXT[part]}.</strong> {partError(e)}
          </span>
        </span>
      ))}
    </div>
  );
}

function SettingsTable({ settings, all, onAll }: { settings: HealthSetting[]; all: boolean; onAll: () => void }) {
  const { t } = useUi();
  const groups = settingGroups(settings, all);
  const meets = riskCounts(settings).meets;
  const th: CSSProperties = { position: 'sticky', top: 0, zIndex: 2, height: 30, padding: '0 12px', background: solid(t.dlgFootSticky), borderBottom: `1px solid ${t.divider}`, color: t.text2, fontSize: 12, fontWeight: 500, textAlign: 'left', whiteSpace: 'nowrap' };
  const td: CSSProperties = { padding: '8px 12px', borderBottom: `1px solid ${t.divider}`, verticalAlign: 'top' };
  return (
    <>
      {meets > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Toggle on={all} onClick={onAll}>
            Show {meets.toLocaleString()} that meet the standard
          </Toggle>
        </div>
      )}
      <div style={{ overflow: 'auto', borderRadius: t.cardRadius, border: `1px solid ${t.divider}` }}>
        <table style={{ borderCollapse: 'separate', borderSpacing: 0, width: '100%', minWidth: 640, fontSize: 12.5 }}>
          <thead>
            <tr>
              <th scope="col" style={th}>
                Setting
              </th>
              <th scope="col" style={{ ...th, width: '22%' }}>
                This org
              </th>
              <th scope="col" style={{ ...th, width: '22%' }}>
                Standard
              </th>
              <th scope="col" style={{ ...th, width: 120 }}>
                Status
              </th>
            </tr>
          </thead>
          {groups.map((g) => (
            <tbody key={g.category}>
              <tr>
                <th scope="colgroup" colSpan={4} style={{ ...td, padding: '7px 12px', background: t.fieldBg, textAlign: 'left', fontSize: 12.5, fontWeight: 700 }}>
                  {CATEGORY_TEXT[g.category]}
                  <span style={{ marginLeft: 8, fontWeight: 400, color: t.text2 }}>{g.short ? `${g.short.toLocaleString()} of ${g.total.toLocaleString()} fall short` : `All ${g.total.toLocaleString()} meet the standard`}</span>
                </th>
              </tr>
              {g.settings.map((s) => (
                <tr key={`${s.group}/${s.setting}`} className="od-row">
                  <td style={td}>
                    <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                      <span style={{ fontWeight: 600 }}>{s.setting}</span>
                      <span style={{ fontSize: 11.5, color: t.text2 }}>{s.group}</span>
                    </span>
                  </td>
                  <td style={{ ...td, fontWeight: s.status === 'MEETS_STANDARD' ? undefined : 600, overflowWrap: 'anywhere' }}>{s.orgValue || '–'}</td>
                  <td style={{ ...td, color: t.text2, overflowWrap: 'anywhere' }}>{s.standardValue || '–'}</td>
                  <td style={td}>
                    <Badge tone={STATUS_TONE[s.status]}>{STATUS_TEXT[s.status]}</Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </div>
    </>
  );
}
