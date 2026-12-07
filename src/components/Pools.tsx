// Scratch org pools: the Pools button on Connections, the dialog that lists, fills,
// hands out and edits pools, and the expiry reminder (banner and sidebar badge).

import { ArrowLeft, BellRing, Check, Ellipsis, ExternalLink, Layers, Plus, RefreshCw, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { devHubs, useStore } from '../state/store';
import { poolCmd, usePools } from '../state/pools';
import { canonicalFeature, buildDefinition, featureProblem, parseScratchDef, toggledFeatures, withFeature, EDITIONS, type EditionKey } from '../lib/scratch';
import { definitionSummary, expiresText, fillCheck, MAX_POOL_SIZE, nextAliases, pickToTake, poolProblem, poolState, REPLACE_DAYS, suggestPrefix, type FillCheck, type Pool, type PoolOrg } from '../lib/pools';
import { monthDay, reminderText } from '../lib/reminders';
import { plural, slug, type ToneKey } from '../lib/orgs';
import { errorText, type Org } from '../lib/types';
import { useUi } from '../theme/theme';
import { DefinitionFields, Field, Footer, Modal, Note, NumberField, type DefinitionForm } from './Dialogs';
import { MenuButton } from './Page';
import { Badge, Meter, limitTone } from './Panels';
import { CmdLine, IconButton, KindAvatar, PrimaryButton, SecondaryButton, Spinner, fieldStyle, srOnly } from './ui';

// ---------------------------------------------------------------------------
// The toolbar button
// ---------------------------------------------------------------------------

/** "Pools" on the Connections toolbar. Its label drops to the icon when the toolbar is narrow. */
export function PoolsButton() {
  const { s } = useStore();
  const { pools, fill, act } = usePools();
  if (!s.settings.showPools || (!devHubs(s.orgs).length && !pools.length)) return null;
  const tip = fill ? 'Pools. Filling a pool' : 'Scratch org pools';
  return (
    <SecondaryButton className="od-tb-pools" onClick={() => act.openDialog()} aria-label={tip} title={tip} style={{ flex: '0 0 auto', padding: '0 12px 0 10px' }}>
      {fill ? <Spinner size={13} /> : <Layers size={15} strokeWidth={2} aria-hidden />}
      <span className="od-tb-text">Pools</span>
    </SecondaryButton>
  );
}

// ---------------------------------------------------------------------------
// The dialog
// ---------------------------------------------------------------------------

type View = { kind: 'list' } | { kind: 'edit'; id: string | null } | { kind: 'fill'; id: string; replacing: string | null } | { kind: 'take'; id: string } | { kind: 'taken'; id: string; username: string } | { kind: 'delete'; id: string };

export function PoolsDialog() {
  const { open, act } = usePools();
  const [view, setView] = useState<View>({ kind: 'list' });
  useEffect(() => {
    if (open) setView({ kind: 'list' });
  }, [open]);
  if (!open) return null;
  const close = () => act.closeDialog();
  const back = () => setView({ kind: 'list' });
  const wide = view.kind === 'edit' || view.kind === 'list';
  return (
    <Modal onClose={close} labelledBy="od-pools-title" width={wide ? 660 : 520}>
      {view.kind === 'list' && <PoolList onView={setView} onClose={close} />}
      {view.kind === 'edit' && <PoolEditor id={view.id} onBack={back} />}
      {view.kind === 'fill' && <FillView id={view.id} replacing={view.replacing} onBack={back} />}
      {view.kind === 'take' && <TakeView id={view.id} onBack={back} onTaken={(username) => setView({ kind: 'taken', id: view.id, username })} />}
      {view.kind === 'taken' && <TakenView id={view.id} username={view.username} onDone={back} onClose={close} />}
      {view.kind === 'delete' && <DeleteView id={view.id} onBack={back} />}
    </Modal>
  );
}

/** A dialog title, with a back arrow before it on the inner views. */
function Title({ children, sub, onBack, backLabel = 'Back to pools' }: { children: ReactNode; sub?: ReactNode; onBack?: () => void; backLabel?: string }) {
  const { t } = useUi();
  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
      {onBack && (
        <IconButton label={backLabel} onClick={onBack} style={{ width: 28, height: 28, margin: '-1px 0 0 -6px' }}>
          <ArrowLeft size={15} strokeWidth={2} />
        </IconButton>
      )}
      <div style={{ flex: 1, minWidth: 0 }}>
        <h2 id="od-pools-title" style={{ margin: 0, fontSize: 18, fontWeight: 700, overflowWrap: 'anywhere' }}>
          {children}
        </h2>
        {sub && <p style={{ margin: '4px 0 0', fontSize: 13, color: t.text2 }}>{sub}</p>}
      </div>
    </div>
  );
}

const Body = ({ children }: { children: ReactNode }) => <div style={{ padding: '22px 24px 4px', display: 'flex', flexDirection: 'column', gap: 16 }}>{children}</div>;

function usePool(id: string): Pool | null {
  return usePools().pools.find((p) => p.id === id) ?? null;
}

const expiryTone = (days: number | null): ToneKey => (days === null ? 'gray' : days <= REPLACE_DAYS ? 'red' : days <= 3 ? 'amber' : 'gray');

// --- List --------------------------------------------------------------------

function PoolList({ onView, onClose }: { onView: (v: View) => void; onClose: () => void }) {
  const { s } = useStore();
  const { pools, loaded } = usePools();
  const { t } = useUi();
  const hubs = devHubs(s.orgs);
  return (
    <>
      <Body>
        <Title sub="Keep a few scratch orgs ready, so one is there when you need it instead of minutes later.">Scratch org pools</Title>
        {!hubs.length && <Note>None of your connections is a Dev Hub. Add your Dev Hub org to make and fill pools.</Note>}
        {loaded && !pools.length && (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, padding: '18px 16px 8px', textAlign: 'center' }}>
            <span aria-hidden style={{ width: 52, height: 52, borderRadius: t.avatarRadiusLg, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: t.chipBg, color: t.accentText }}>
              <Layers size={26} strokeWidth={1.7} />
            </span>
            <strong style={{ fontSize: 15 }}>No pools yet</strong>
            <span style={{ maxWidth: 400, fontSize: 13, lineHeight: 1.45, color: t.text2 }}>
              Pick a Dev Hub, a definition and how many orgs to keep. sfDesk makes them only when you click Fill pool, since each one counts against your Dev Hub’s limits.
            </span>
          </div>
        )}
        {pools.map((p) => (
          <PoolCard key={p.id} pool={p} onView={onView} />
        ))}
      </Body>
      <Footer>
        <SecondaryButton onClick={onClose} style={{ flex: t.dlgBtnFlex }}>
          Close
        </SecondaryButton>
        <PrimaryButton onClick={() => onView({ kind: 'edit', id: null })} disabled={!hubs.length} style={{ flex: t.dlgBtnFlex, padding: '0 14px 0 10px' }}>
          <Plus size={15} strokeWidth={2.4} aria-hidden />
          New pool
        </PrimaryButton>
      </Footer>
    </>
  );
}

function PoolCard({ pool, onView }: { pool: Pool; onView: (v: View) => void }) {
  const { s } = useStore();
  const { fill, busy, errors, act } = usePools();
  const { t } = useUi();
  const { ready, short } = poolState(pool, s.orgs, Date.now());
  const hub = s.orgs.find((o) => o.username === pool.hub) ?? null;
  const filling = fill?.poolId === pool.id;
  const deleting = busy?.poolId === pool.id;
  const working = !!fill || !!busy;
  const takeable = pickToTake(ready);
  const error = errors[pool.id];
  const n = ready.length;
  return (
    <section aria-label={`Pool ${pool.name}`} style={{ display: 'flex', flexDirection: 'column', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, background: t.fieldBg }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 12px 10px 14px' }}>
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <strong style={{ fontSize: 14, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{pool.name}</strong>
            <Badge tone={short ? 'amber' : 'green'}>
              {n} of {pool.size} ready
            </Badge>
          </span>
          <span title={`${hub?.name ?? pool.hub} · ${definitionSummary(pool)} · lasts ${plural(pool.days, 'day', 'days')} · ${pool.prefix}-1, ${pool.prefix}-2…`} style={{ fontSize: 12, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {hub?.name ?? pool.hub} · {definitionSummary(pool)} · lasts {plural(pool.days, 'day', 'days')}
          </span>
        </div>
        <SecondaryButton onClick={() => onView({ kind: 'fill', id: pool.id, replacing: null })} disabled={!short || working || !hub} title={!hub ? `${pool.hub} isn’t one of your connections` : short ? `Make ${plural(short, 'org', 'orgs')}` : 'The pool is full'} style={{ flex: '0 0 auto' }}>
          Fill pool
        </SecondaryButton>
        <SecondaryButton onClick={() => onView({ kind: 'take', id: pool.id })} disabled={!takeable || deleting} style={{ flex: '0 0 auto' }}>
          Take one
        </SecondaryButton>
        <MenuButton
          iconOnly
          Icon={Ellipsis}
          label={`More for ${pool.name}`}
          items={[
            { label: 'Edit pool…', onPick: () => onView({ kind: 'edit', id: pool.id }), disabled: filling || deleting },
            { label: 'Delete pool…', onPick: () => onView({ kind: 'delete', id: pool.id }), disabled: filling || deleting, danger: true },
          ]}
        />
      </div>

      <div style={{ borderTop: `1px solid ${t.divider}`, padding: '4px 0' }}>
        {ready.map((r) => (
          <PoolOrgRow key={r.username} r={r} action={r.daysLeft !== null && r.daysLeft <= REPLACE_DAYS && r.org && hub && !working ? { label: 'Replace…', run: () => onView({ kind: 'fill', id: pool.id, replacing: r.username }) } : null} />
        ))}
        {!ready.length && !filling && <div style={{ padding: '8px 14px', fontSize: 12.5, color: t.text2 }}>No orgs ready. Fill the pool to make {plural(pool.size, 'org', 'orgs')}.</div>}
        {filling && fill && <FillProgress />}
        {deleting && busy && (
          <div role="status" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 14px', fontSize: 12.5 }}>
            <Spinner size={12} color={t.accent} />
            {busy.label}
          </div>
        )}
      </div>
      {error && (
        <div role="alert" style={{ display: 'flex', alignItems: 'flex-start', gap: 8, margin: '0 10px 10px', padding: '7px 6px 7px 10px', borderRadius: t.bannerRadius, background: t.codeBg, color: t.danger, fontSize: 12.5, overflowWrap: 'anywhere' }}>
          <span style={{ flex: 1, minWidth: 0, userSelect: 'text' }}>{error}</span>
          <IconButton label="Dismiss" onClick={() => act.clearError(pool.id)} style={{ width: 22, height: 22 }}>
            <X size={12} strokeWidth={2.2} aria-hidden />
          </IconButton>
        </div>
      )}
    </section>
  );
}

function PoolOrgRow({ r, action }: { r: PoolOrg; action: { label: string; run: () => void } | null }) {
  const { t } = useUi();
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 36, padding: '2px 12px 2px 14px' }}>
      <KindAvatar kind="scratch" size={22} letter />
      <span style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'baseline', gap: 8 }}>
        <span style={{ fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap' }}>{r.name}</span>
        {r.org && r.org.name !== r.username && <span style={{ minWidth: 0, fontSize: 12, color: t.text2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.username}</span>}
      </span>
      {action && (
        <SecondaryButton onClick={action.run} style={{ flex: '0 0 auto', height: 26, padding: '0 10px', fontSize: 12 }}>
          <RefreshCw size={12} strokeWidth={2.2} aria-hidden />
          {action.label}
        </SecondaryButton>
      )}
      <Badge tone={expiryTone(r.daysLeft)} title={r.org?.expirationDate ? `Expires ${monthDay(r.org.expirationDate)}` : undefined}>
        {r.org ? expiresText(r.daysLeft) : 'Not listed yet'}
      </Badge>
    </div>
  );
}

function FillProgress() {
  const { fill, act } = usePools();
  const { t } = useUi();
  if (!fill) return null;
  const total = fill.aliases.length;
  const label =
    fill.phase === 'deleting'
      ? `Deleting ${fill.current}…`
      : fill.stopping
        ? `Finishing ${fill.current}, then stopping`
        : fill.replacing
          ? `Creating ${fill.current} to replace the old org`
          : `Creating ${fill.current} · ${fill.done + 1} of ${total}`;
  return (
    <div role="status" style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '8px 12px 8px 14px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5 }}>
        <Spinner size={12} color={t.accent} />
        <span style={{ flex: 1, minWidth: 0 }}>{label}</span>
        {fill.phase === 'creating' &&
          (fill.stopping ? (
            <SecondaryButton onClick={() => act.stopNow()} title="Stop waiting now. Salesforce may still finish this org in your Dev Hub." style={{ height: 26, padding: '0 10px', fontSize: 12 }}>
              Stop now
            </SecondaryButton>
          ) : (
            <SecondaryButton onClick={() => act.stop()} title="Stop after the org being made now" style={{ height: 26, padding: '0 10px', fontSize: 12 }}>
              Stop
            </SecondaryButton>
          ))}
      </div>
      {total > 1 && fill.phase === 'creating' && <Meter value={fill.done / total} tone="accent" height={4} label={`${fill.done} of ${total} made`} />}
      <span style={{ fontSize: 11.5, color: t.text2 }}>A scratch org takes a few minutes. You can close this and keep working.</span>
    </div>
  );
}

// --- Edit --------------------------------------------------------------------

function PoolEditor({ id, onBack }: { id: string | null; onBack: () => void }) {
  const { s } = useStore();
  const { pools, act } = usePools();
  const { t } = useUi();
  const pool = id ? (pools.find((p) => p.id === id) ?? null) : null;
  const hubs = devHubs(s.orgs);
  const [name, setName] = useState(pool?.name ?? '');
  const [hub, setHub] = useState(pool?.hub ?? (hubs.find((o) => o.isDevHubDefault) ?? hubs[0])?.username ?? '');
  const [size, setSize] = useState(pool?.size ?? 3);
  const [days, setDays] = useState(pool?.days ?? 7);
  const [prefix, setPrefix] = useState(pool?.prefix ?? '');
  const [prefixTouched, setPrefixTouched] = useState(!!pool);
  const [def, setDef] = useState<DefinitionForm>(() => initialDef(pool));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const shownPrefix = prefixTouched ? prefix : suggestPrefix(name);
  const patch = (p: Partial<DefinitionForm> & { error?: string | null }) => {
    const { error: e, ...rest } = p;
    if (e !== undefined) setError(e);
    setDef((d) => ({ ...d, ...rest }));
  };
  // A hub that isn't connected any more is still listed, so editing doesn't change it unseen.
  const hubOptions: { username: string; label: string }[] = hubs.map((o) => ({ username: o.username, label: o.name === o.username ? o.username : `${o.name} (${o.username})` }));
  if (hub && !hubOptions.some((h) => h.username === hub)) hubOptions.unshift({ username: hub, label: `${hub} (not connected)` });

  const save = async () => {
    const input = { id: pool?.id ?? null, name: name.trim(), hub, definition: buildDefinition(def.file, def.edition, def.features), fileName: def.file?.name ?? null, days, size, prefix: shownPrefix.trim() };
    const problem = poolProblem(input, pools);
    if (problem) {
      setError(problem);
      return;
    }
    setSaving(true);
    const failed = await act.save(input);
    setSaving(false);
    if (failed) setError(failed);
    else onBack();
  };

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!saving) save();
      }}
    >
      <Body>
        <Title onBack={onBack} sub={pool ? 'Changes apply to orgs made from now on. The orgs already in the pool stay as they are.' : 'Orgs are made only when you click Fill pool.'}>
          {pool ? `Edit ${pool.name}` : 'New pool'}
        </Title>
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.3fr)', gap: 12 }}>
          <Field id="od-pool-name" label="Name">
            <input id="od-pool-name" type="text" value={name} maxLength={40} spellCheck={false} onChange={(e) => (setName(e.target.value), setError(null))} placeholder="e.g. QA" style={fieldStyle(t)} />
          </Field>
          <Field id="od-pool-hub" label="Dev Hub">
            <select id="od-pool-hub" value={hub} onChange={(e) => (setHub(e.target.value), setError(null))} style={fieldStyle(t)}>
              {hubOptions.map((h) => (
                <option key={h.username} value={h.username}>
                  {h.label}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '130px 130px minmax(0, 1fr)', gap: 12 }}>
          <Field id="od-pool-size" label="Keep ready">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <NumberField id="od-pool-size" value={size} min={1} max={MAX_POOL_SIZE} width={64} onChange={setSize} />
              <span style={{ fontSize: 13, color: t.text2 }}>{size === 1 ? 'org' : 'orgs'}</span>
            </div>
          </Field>
          <Field id="od-pool-days" label="Each lasts">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <NumberField id="od-pool-days" value={days} min={1} max={30} width={64} onChange={setDays} />
              <span style={{ fontSize: 13, color: t.text2 }}>{days === 1 ? 'day' : 'days'}</span>
            </div>
          </Field>
          <Field id="od-pool-prefix" label="Name the orgs" hint={shownPrefix ? `${shownPrefix}-1, ${shownPrefix}-2 and so on` : 'Like pool-qa, for pool-qa-1, pool-qa-2…'}>
            <input
              id="od-pool-prefix"
              type="text"
              value={shownPrefix}
              maxLength={40}
              spellCheck={false}
              onChange={(e) => {
                setPrefixTouched(true);
                setPrefix(slug(e.target.value) || e.target.value.trim());
                setError(null);
              }}
              placeholder="pool-qa"
              style={fieldStyle(t)}
            />
          </Field>
        </div>
        <Field id="od-pool-edition" label="Edition">
          <select id="od-pool-edition" value={def.edition} onChange={(e) => patch({ edition: e.target.value as EditionKey })} style={{ ...fieldStyle(t), maxWidth: 260 }}>
            {EDITIONS.map((e) => (
              <option key={e.key} value={e.key}>
                {e.label}
              </option>
            ))}
          </select>
        </Field>
        <DefinitionFields
          id="od-pool"
          form={def}
          onPatch={patch}
          onToggle={(n) => patch({ features: toggledFeatures(def.features, n), error: null })}
          onNumber={(n, v) => Number.isInteger(v) && v >= 1 && patch({ features: withFeature(def.features, `${n}:${v}`) })}
          onAddCustom={() => {
            const f = canonicalFeature(def.custom);
            if (!f) return;
            const problem = featureProblem(f);
            if (problem) setError(problem);
            else patch({ custom: '', features: withFeature(def.features, f), error: null });
          }}
          onFile={(text, fileName) => {
            try {
              const r = parseScratchDef(text, fileName);
              patch({ file: r.file, edition: r.edition ?? def.edition, features: r.features, error: null });
            } catch (e) {
              setError(errorText(e));
            }
          }}
        />
        {error && <Note>{error}</Note>}
        {s.settings.showCommands && hub && <CmdLine label="Fill pool runs, once per org">{poolCmd.create({ hub, days, fileName: def.file?.name ?? null } as Pool, `${shownPrefix || 'pool'}-1`)}</CmdLine>}
      </Body>
      <Footer>
        <SecondaryButton onClick={onBack} style={{ flex: t.dlgBtnFlex }}>
          Cancel
        </SecondaryButton>
        <PrimaryButton type="submit" disabled={saving || !hubOptions.length} style={{ flex: t.dlgBtnFlex }}>
          {saving && <Spinner size={12} />}
          {pool ? 'Save' : 'Create pool'}
        </PrimaryButton>
      </Footer>
    </form>
  );
}

/** The definition form for a pool: its saved definition read back like an imported file. */
function initialDef(pool: Pool | null): DefinitionForm {
  const blank: DefinitionForm = { edition: 'developer', features: [], file: null, query: '', custom: '' };
  if (!pool) return blank;
  try {
    const r = parseScratchDef(JSON.stringify(pool.definition), pool.fileName ?? 'definition.json');
    return { ...blank, edition: r.edition ?? 'developer', features: r.features, file: pool.fileName ? r.file : null };
  } catch {
    return blank;
  }
}

// --- Fill and replace ----------------------------------------------------------

function FillView({ id, replacing, onBack }: { id: string; replacing: string | null; onBack: () => void }) {
  const { s, act: store } = useStore();
  const { act } = usePools();
  const { t } = useUi();
  const pool = usePool(id);
  const hub = pool ? (s.orgs.find((o) => o.username === pool.hub) ?? null) : null;
  const [check, setCheck] = useState<FillCheck | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const state = pool ? poolState(pool, s.orgs, Date.now()) : null;
  const old = replacing ? (state?.ready.find((r) => r.username === replacing) ?? null) : null;
  const need = replacing ? 1 : (state?.short ?? 0);
  const aliases = pool ? nextAliases(pool.prefix, s.orgs.map((o) => o.alias), need) : [];

  useEffect(() => {
    if (!hub || !pool) return;
    let live = true;
    setCheck(null);
    setLoadError(null);
    store
      .tool(hub, poolCmd.limits(hub.target), (b, target) => b.orgLimits(target))
      .then((r) => live && setCheck(fillCheck(r.result, need, hub.name)))
      .catch((e) => live && setLoadError(errorText(e)));
    return () => {
      live = false;
    };
    // Checked once when the view opens, and again on Try again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tries, hub?.username]);

  if (!pool) return <Gone onBack={onBack} />;
  const start = () => {
    if (replacing) act.replace(pool.id, aliases[0], replacing);
    else act.fill(pool.id, aliases);
    onBack();
  };
  const hubName = hub?.name ?? pool.hub;
  const ok = !!check && !check.problem && aliases.length === need && need > 0;

  return (
    <>
      <Body>
        <Title onBack={onBack}>{replacing ? `Replace ${old?.name ?? replacing}` : `Fill ${pool.name}`}</Title>
        {replacing ? (
          <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5 }}>
            {old?.name ?? replacing} {old?.daysLeft === 0 ? 'expires today' : 'expires tomorrow'}, and scratch orgs can’t be extended. sfDesk makes <strong>{aliases[0]}</strong> for the pool first, then deletes{' '}
            <strong>{old?.name ?? replacing}</strong> from {hubName} for good. Anything in it is lost.
          </p>
        ) : (
          <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5 }}>
            Makes {plural(need, 'org', 'orgs')} from {hubName}, one at a time: <strong>{aliases.join(', ')}</strong>. Each takes a few minutes, and lasts {plural(pool.days, 'day', 'days')}.
          </p>
        )}
        {!hub && <Note>{pool.hub} isn’t one of your connections any more. Add it again, or edit the pool to use another Dev Hub.</Note>}
        {hub && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '12px 14px', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, background: t.fieldBg }}>
            <span style={{ fontSize: 12.5, fontWeight: 600 }}>{hubName}’s scratch org limits</span>
            {!check && !loadError && (
              <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: t.text2 }}>
                <Spinner size={12} color={t.accent} />
                Checking…
              </span>
            )}
            {loadError && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 12.5 }}>
                <span style={{ flex: 1, color: t.danger, overflowWrap: 'anywhere' }}>Couldn’t read the limits: {loadError}</span>
                <SecondaryButton onClick={() => setTries((n) => n + 1)} style={{ height: 28, fontSize: 12.5 }}>
                  Try again
                </SecondaryButton>
              </div>
            )}
            {check?.daily && <LimitRow label="Made today" limit={check.daily} need={need} />}
            {check?.active && <LimitRow label="Active now" limit={check.active} need={need} />}
          </div>
        )}
        {check?.problem && <Note>{check.problem}</Note>}
        {s.settings.showCommands && hub && (
          <>
            <CmdLine label="Checks limits with">{poolCmd.limits(hub.target)}</CmdLine>
            <CmdLine label={replacing ? 'Then runs' : `Then runs, once per org`}>{poolCmd.create(pool, aliases[0] ?? `${pool.prefix}-1`)}</CmdLine>
            {replacing && <CmdLine label="And, once it’s ready">{poolCmd.delete(replacing)}</CmdLine>}
          </>
        )}
      </Body>
      <Footer>
        <SecondaryButton onClick={onBack} style={{ flex: t.dlgBtnFlex }}>
          Cancel
        </SecondaryButton>
        <PrimaryButton onClick={start} disabled={!ok} danger={!!replacing} style={{ flex: t.dlgBtnFlex }}>
          {replacing ? 'Replace' : need === 1 ? 'Make 1 org' : `Make ${need} orgs`}
        </PrimaryButton>
      </Footer>
    </>
  );
}

function LimitRow({ label, limit, need }: { label: string; limit: { max: number; remaining: number }; need: number }) {
  const { t } = useUi();
  const used = Math.max(0, limit.max - limit.remaining);
  const share = limit.max ? used / limit.max : 1;
  const enough = need <= limit.remaining;
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '92px minmax(0, 1fr) auto', alignItems: 'center', columnGap: 12 }}>
      <span style={{ fontSize: 12.5, color: t.text2 }}>{label}</span>
      <Meter value={share} tone={enough ? limitTone(share) : 'red'} label={`${label}: ${used} of ${limit.max}`} />
      <span style={{ fontSize: 12.5, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', color: enough ? t.text : t.danger, fontWeight: enough ? 400 : 600 }}>
        {limit.remaining.toLocaleString()} of {limit.max.toLocaleString()} left
      </span>
    </div>
  );
}

// --- Take one ------------------------------------------------------------------

function TakeView({ id, onBack, onTaken }: { id: string; onBack: () => void; onTaken: (username: string) => void }) {
  const { s } = useStore();
  const { act } = usePools();
  const { t } = useUi();
  const pool = usePool(id);
  const pick = pool ? pickToTake(poolState(pool, s.orgs, Date.now()).ready) : null;
  const [alias, setAlias] = useState(pick?.org?.alias ?? '');
  const [working, setWorking] = useState(false);
  if (!pool) return <Gone onBack={onBack} />;
  if (!pick?.org) {
    return (
      <>
        <Body>
          <Title onBack={onBack}>Take an org from {pool.name}</Title>
          <Note>No org in this pool is ready. Fill the pool first.</Note>
        </Body>
        <Footer>
          <SecondaryButton onClick={onBack}>Back</SecondaryButton>
        </Footer>
      </>
    );
  }
  const o = pick.org;
  const name = slug(alias);
  const renamed = !!name && name !== o.alias;
  const take = async () => {
    setWorking(true);
    const ok = await act.take(pool.id, o.username, renamed ? name : null);
    setWorking(false);
    if (ok) onTaken(o.username);
  };
  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!working) take();
      }}
    >
      <Body>
        <Title onBack={onBack}>Take an org from {pool.name}</Title>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 12px', borderRadius: t.cardRadius, border: `1px solid ${t.divider}`, background: t.fieldBg }}>
          <KindAvatar kind="scratch" size={32} letter />
          <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
            <span style={{ fontSize: 13.5, fontWeight: 600, overflowWrap: 'anywhere' }}>{o.name}</span>
            <span style={{ fontSize: 12, color: t.text2, overflowWrap: 'anywhere' }}>{o.username}</span>
          </span>
          <Badge tone={expiryTone(pick.daysLeft)}>{o.expirationDate ? `${expiresText(pick.daysLeft)} · ${monthDay(o.expirationDate)}` : expiresText(pick.daysLeft)}</Badge>
        </div>
        <Field id="od-take-alias" label="Name this connection" hint={alias && name !== alias.trim() ? `It will be saved as ${name || '(no name)'}.` : 'Optional. Rename it for what you’ll work on, like feature-checkout.'}>
          <input id="od-take-alias" type="text" value={alias} spellCheck={false} onChange={(e) => setAlias(e.target.value)} placeholder={o.alias ?? 'feature-checkout'} style={fieldStyle(t)} />
        </Field>
        <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: t.text2 }}>This is the org in {pool.name} that expires last. It leaves the pool and becomes your active connection, and {pool.name} is one short until you fill it again.</p>
        {s.settings.showCommands && renamed && <CmdLine>{poolCmd.alias(name, o.username)}</CmdLine>}
      </Body>
      <Footer>
        <SecondaryButton onClick={onBack} disabled={working} style={{ flex: t.dlgBtnFlex }}>
          Cancel
        </SecondaryButton>
        <PrimaryButton type="submit" disabled={working} style={{ flex: t.dlgBtnFlex }}>
          {working && <Spinner size={12} />}
          Take it
        </PrimaryButton>
      </Footer>
    </form>
  );
}

function TakenView({ id, username, onDone, onClose }: { id: string; username: string; onDone: () => void; onClose: () => void }) {
  const { s, act } = useStore();
  const { t } = useUi();
  const pool = usePool(id);
  const o: Org | null = s.orgs.find((x) => x.username === username) ?? null;
  const left = pool ? poolState(pool, s.orgs, Date.now()) : null;
  return (
    <>
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, padding: '28px 24px 8px', textAlign: 'center' }}>
        <span aria-hidden style={{ width: 48, height: 48, borderRadius: '50%', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: t.chipBg, color: t.okColor }}>
          <Check size={26} strokeWidth={2.6} />
        </span>
        <h2 id="od-pools-title" style={{ margin: 0, fontSize: 18, fontWeight: 700, overflowWrap: 'anywhere' }}>
          {o?.name ?? username} is yours
        </h2>
        <span style={{ maxWidth: 400, fontSize: 13, lineHeight: 1.5, color: t.text2 }}>
          It’s your active connection now{o?.expirationDate ? `, until ${monthDay(o.expirationDate)}` : ''}.{' '}
          {pool && left ? `${pool.name} has ${left.ready.length} of ${pool.size} ready.` : ''}
        </span>
      </div>
      <Footer>
        <SecondaryButton onClick={onDone} style={{ flex: t.dlgBtnFlex }}>
          Back to pools
        </SecondaryButton>
        <PrimaryButton
          onClick={() => {
            if (o) act.openOrg(o);
            onClose();
          }}
          disabled={!o}
          style={{ flex: t.dlgBtnFlex, padding: '0 14px 0 12px' }}
        >
          <ExternalLink size={14} strokeWidth={2.2} aria-hidden />
          Open in browser
        </PrimaryButton>
      </Footer>
    </>
  );
}

// --- Delete --------------------------------------------------------------------

function DeleteView({ id, onBack }: { id: string; onBack: () => void }) {
  const { s } = useStore();
  const { busy, act } = usePools();
  const { t } = useUi();
  const pool = usePool(id);
  const [withOrgs, setWithOrgs] = useState(false);
  const [working, setWorking] = useState(false);
  if (!pool) return <Gone onBack={onBack} />;
  const list = pool.members.map((u) => {
    const o = s.orgs.find((x) => x.username === u);
    return { username: u, name: o?.name ?? u, expires: o?.expirationDate ?? null };
  });
  const n = list.length;
  const hubName = s.orgs.find((o) => o.username === pool.hub)?.name ?? pool.hub;
  const run = async () => {
    setWorking(true);
    const ok = await act.remove(pool.id, withOrgs && n > 0);
    setWorking(false);
    if (ok) onBack();
  };
  return (
    <>
      <Body>
        <Title onBack={working ? undefined : onBack}>Delete {pool.name}?</Title>
        <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5 }}>
          {n ? `The pool goes away. Its ${plural(n, 'org stays', 'orgs stay')} in Connections, ready to use, until ${n === 1 ? 'it expires' : 'they expire'}.` : 'The pool goes away. It has no orgs right now.'}
        </p>
        {n > 0 && (
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
            <input type="checkbox" checked={withOrgs} disabled={working} onChange={() => setWithOrgs(!withOrgs)} style={{ width: 15, height: 15, margin: 0, accentColor: t.accent }} />
            Delete its orgs too
          </label>
        )}
        {withOrgs && n > 0 && (
          <>
            <div style={{ maxHeight: 170, overflow: 'auto', padding: '2px 12px', borderRadius: t.cardRadius, background: t.fieldBg, border: t.fieldBorder }}>
              {list.map((o, i) => (
                <div key={o.username} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '8px 0', fontSize: 13, borderBottom: i < n - 1 ? `1px solid ${t.divider}` : 0 }}>
                  <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                    <span style={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{o.name}</span>
                    {o.name !== o.username && <span style={{ fontSize: 12, color: t.text2, overflowWrap: 'anywhere' }}>{o.username}</span>}
                  </span>
                  <span style={{ color: t.text2, flex: '0 0 auto' }}>{o.expires ? `Expires ${monthDay(o.expires)}` : ''}</span>
                </div>
              ))}
            </div>
            <Note>
              This deletes {n === 1 ? list[0].name : `these ${n} scratch orgs`} in {hubName} for good. Anything in {n === 1 ? 'it' : 'them'} is lost.
            </Note>
            {s.settings.showCommands && (
              <CmdLine>
                {poolCmd.delete(list[0].username)}
                {n > 1 ? `   (+${n - 1} more, one per org)` : ''}
              </CmdLine>
            )}
          </>
        )}
        {busy?.poolId === pool.id && (
          <span role="status" style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5 }}>
            <Spinner size={12} color={t.accent} />
            {busy.label}
          </span>
        )}
      </Body>
      <Footer>
        <SecondaryButton onClick={onBack} disabled={working} style={{ flex: t.dlgBtnFlex }}>
          Cancel
        </SecondaryButton>
        <PrimaryButton danger onClick={run} disabled={working} style={{ flex: t.dlgBtnFlex }}>
          {working && <Spinner size={12} />}
          {withOrgs && n ? `Delete pool and ${plural(n, 'org', 'orgs')}` : 'Delete pool'}
        </PrimaryButton>
      </Footer>
    </>
  );
}

function Gone({ onBack }: { onBack: () => void }) {
  return (
    <>
      <Body>
        <Title onBack={onBack}>This pool isn’t there any more</Title>
      </Body>
      <Footer>
        <SecondaryButton onClick={onBack}>Back to pools</SecondaryButton>
      </Footer>
    </>
  );
}

// ---------------------------------------------------------------------------
// Expiry reminders
// ---------------------------------------------------------------------------

/** On Connections: the scratch orgs you use that expire soon, with Show and a way to dismiss it. */
export function ReminderBanner() {
  const { reminders, only, act } = usePools();
  const { t } = useUi();
  if (!reminders.length) return null;
  const showing = !!only && reminders.every((r) => only.includes(r.username));
  return (
    <div role="status" style={{ margin: '0 18px 10px', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px 10px', padding: '8px 8px 8px 12px', borderRadius: t.bannerRadius, background: t.bannerBg, border: t.bannerBorder, fontSize: 13 }}>
      <span aria-hidden style={{ display: 'inline-flex', color: t.bannerIcon }}>
        <BellRing size={16} strokeWidth={2} />
      </span>
      <span style={{ flex: '1 1 260px' }}>{reminderText(reminders)} Scratch orgs can’t be extended.</span>
      {!showing && (
        <SecondaryButton onClick={() => act.showExpiring()} style={{ height: 28, padding: '0 12px', fontSize: 12.5, fontWeight: 600 }}>
          Show
        </SecondaryButton>
      )}
      <IconButton label="Dismiss" title="Dismiss. sfDesk reminds you again on the last day." onClick={() => act.dismissReminders()} style={{ width: 28, height: 28 }}>
        <X size={13} strokeWidth={2.2} aria-hidden />
      </IconButton>
    </div>
  );
}

/** What the sidebar says about a waiting reminder, or null. */
export function useReminderNote(): string | null {
  const { reminders } = usePools();
  if (!reminders.length) return null;
  return reminders.length === 1 ? `${reminders[0].name} expires soon` : `${reminders.length} scratch orgs expire soon`;
}

/**
 * A small dot on the Connections page in the sidebar while a reminder is waiting.
 * In the rail (`corner`) the button's label says it instead, and the dot sits
 * in the button's top right corner, that many pixels in (9 if true).
 */
export function ReminderDot({ corner }: { corner?: boolean | number }) {
  const what = useReminderNote();
  const { tone } = useUi();
  if (!what) return null;
  return (
    <>
      <span aria-hidden title={what} style={{ ...(corner ? { position: 'absolute', top: corner === true ? 9 : corner, right: corner === true ? 9 : corner } : { flex: '0 0 auto' }), width: 8, height: 8, borderRadius: '50%', background: tone('amber')[2] }} />
      {!corner && <span style={srOnly}>, {what}</span>}
    </>
  );
}
