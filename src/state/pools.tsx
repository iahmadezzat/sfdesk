// Scratch org pools and expiry reminders: their state and actions, shared by the
// Connections page, the Pools dialog, the sidebar and Settings. Filling runs here,
// so it carries on when the dialog closes or another page opens.

import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { getBackend, type Backend } from '../lib/backend';
import { nameList, noticeName, removableAlias } from '../lib/orgs';
import { poolsToForget, type Pool, type PoolInput } from '../lib/pools';
import { dayKey, dismissAll, expiryReminders, type Reminder } from '../lib/reminders';
import { shellArg } from '../lib/shell';
import { errorText, isSfError, type Org, type Ran } from '../lib/types';
import { cmd, useStore } from './store';

/** The commands shown when "Show sf commands" is on. They match what pools.rs runs. */
export const poolCmd = {
  create: (p: Pool, alias: string) => `${cmd.scratch(p.hub, alias, p.days, false, p.fileName)} --json`,
  delete: (username: string) => `sf org delete scratch --target-org ${shellArg(username)} --no-prompt --json`,
  alias: (alias: string, username: string) => `sf alias set ${alias}=${username} --json`,
  limits: (hub: string) => cmd.orgLimits(hub),
};

/** A fill in progress: one org at a time, in the order of `aliases`. */
export interface Fill {
  poolId: string;
  aliases: string[];
  done: number;
  /** The org being created, or deleted once its replacement is ready. */
  current: string | null;
  /** Stop once the org being created is ready. */
  stopping: boolean;
  /** A pool org about to expire, deleted once the new one is ready. */
  replacing: string | null;
  phase: 'creating' | 'deleting';
}

export interface PoolActions {
  openDialog(): void;
  closeDialog(): void;
  /** Saves a pool. Returns why it couldn't, or null. */
  save(input: PoolInput): Promise<string | null>;
  /** Creates the missing orgs, one at a time, with the aliases the person saw. */
  fill(poolId: string, aliases: string[]): void;
  /** Creates a new org for the pool, then deletes `username`, which is about to expire. */
  replace(poolId: string, alias: string, username: string): void;
  /** Stops once the org being created is ready. */
  stop(): void;
  /** Stops waiting for the org being created right away. */
  stopNow(): void;
  clearError(poolId: string): void;
  /** Hands out an org: it leaves the pool, gets the new alias if one is given, and becomes the active connection. */
  take(poolId: string, username: string, alias: string | null): Promise<boolean>;
  /** Deletes a pool, and its orgs too when `withOrgs` is set. */
  remove(poolId: string, withOrgs: boolean): Promise<boolean>;
  /** Filters Connections to the scratch orgs the reminder names. */
  showExpiring(): void;
  showAll(): void;
  dismissReminders(): void;
}

export interface PoolsValue {
  pools: Pool[];
  loaded: boolean;
  fill: Fill | null;
  /** A pool being deleted, with what is happening now. */
  busy: { poolId: string; label: string } | null;
  /** The last problem with each pool, shown on its card. */
  errors: Record<string, string>;
  open: boolean;
  /** Usernames of the orgs in pools, which nobody took yet. */
  members: Set<string>;
  /** Scratch orgs you use that expire soon, not dismissed. */
  reminders: Reminder[];
  /** Connections is filtered to these orgs, from the reminder's Show. */
  only: string[] | null;
  act: PoolActions;
}

const PoolsContext = createContext<PoolsValue | null>(null);

export function usePools(): PoolsValue {
  const v = useContext(PoolsContext);
  if (!v) throw new Error('usePools outside PoolsProvider');
  return v;
}

export function PoolsProvider({ children }: { children: ReactNode }) {
  const { s, act, native } = useStore();
  const [pools, setPools] = useState<Pool[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [fill, setFill] = useState<Fill | null>(null);
  const [busy, setBusy] = useState<PoolsValue['busy']>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [open, setOpen] = useState(false);
  const [only, setOnly] = useState<string[] | null>(null);
  const [today, setToday] = useState(() => dayKey(Date.now()));
  const st = useRef(s);
  st.current = s;
  const poolsRef = useRef(pools);
  poolsRef.current = pools;
  const stopAfter = useRef(false);

  const members = useMemo(() => new Set(pools.flatMap((p) => p.members)), [pools]);
  const reminders = useMemo(
    () => (s.loaded ? expiryReminders(s.orgs, members, s.settings.expiryReminderDays, s.settings.expiryDismissed, Date.now()) : []),
    // `today` makes the list follow the calendar while sfDesk stays open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [s.loaded, s.orgs, members, s.settings.expiryReminderDays, s.settings.expiryDismissed, today],
  );

  const reminderList = useRef(reminders);
  reminderList.current = reminders;
  const reminderUsers = useRef<string[]>([]);
  reminderUsers.current = reminders.map((r) => r.username);

  const pa = useMemo<PoolActions>(() => {
    const bk = () => getBackend();
    const find = (id: string) => poolsRef.current.find((p) => p.id === id) ?? null;
    const org = (username: string) => st.current.orgs.find((o) => o.username === username) ?? null;
    const hubOf = (p: Pool) => org(p.hub);
    const setError = (poolId: string, msg: string | null) =>
      setErrors((prev) => {
        const next = { ...prev };
        if (msg) next[poolId] = msg;
        else delete next[poolId];
        return next;
      });
    const reload = async () => {
      try {
        setPools(await (await bk()).poolsList());
      } catch (e) {
        act.toast(`Couldn’t read your pools: ${errorText(e)}`, 'error');
      }
    };
    /** Runs an sf call through the store, so it shows as the last command; without a connection to name, directly. */
    const runSf = async (o: Org | null, line: string, call: (b: Backend) => Promise<Ran>) => (o ? act.tool(o, line, (b) => call(b)) : call(await bk()));

    const run = async (pool: Pool, aliases: string[], replacing: string | null) => {
      const hub = hubOf(pool);
      if (!hub) {
        setError(pool.id, `${pool.hub} isn’t one of your connections any more. Add it again, or edit the pool to use another Dev Hub.`);
        return;
      }
      stopAfter.current = false;
      setError(pool.id, null);
      setFill({ poolId: pool.id, aliases, done: 0, current: aliases[0] ?? null, stopping: false, replacing, phase: 'creating' });
      const made: string[] = [];
      for (const alias of aliases) {
        if (stopAfter.current) break;
        setFill((f) => f && { ...f, current: alias });
        try {
          await runSf(hub, poolCmd.create(pool, alias), (b) => b.poolCreateOrg(pool.id, alias, replacing));
          made.push(alias);
          setFill((f) => f && { ...f, done: f.done + 1 });
          await act.reloadOrgs();
          await reload();
        } catch (e) {
          if (isSfError(e) && e.kind === 'cancelled') act.toast(`Stopped waiting for ${alias}. If Salesforce still finishes it, it will be listed in your Dev Hub.`);
          else setError(pool.id, `Couldn’t create ${alias}: ${errorText(e)}`);
          break;
        }
      }
      const old = replacing ? org(replacing) : null;
      if (replacing && made.length) {
        const oldName = old?.name ?? replacing;
        setFill((f) => f && { ...f, phase: 'deleting', current: oldName });
        try {
          await runSf(hub, poolCmd.delete(replacing), (b) => b.poolDeleteOrg(pool.id, replacing));
          act.toast(`Replaced ${oldName} with ${made[0]}`);
        } catch (e) {
          setError(pool.id, `Made ${made[0]}, but couldn’t delete ${oldName}: ${errorText(e)}`);
        }
        await act.reloadOrgs();
        await reload();
      } else if (made.length) {
        act.toast(made.length === aliases.length ? `${pool.name} is full. Made ${nameList(made)}.` : `Stopped. Made ${nameList(made)}.`);
      }
      setFill(null);
    };

    return {
      openDialog: () => {
        setOpen(true);
        act.set({ pop: null });
      },
      closeDialog: () => setOpen(false),

      async save(input) {
        try {
          setPools(await (await bk()).poolSave(input));
          return null;
        } catch (e) {
          return errorText(e);
        }
      },

      fill(poolId, aliases) {
        const pool = find(poolId);
        if (!pool || !aliases.length) return;
        run(pool, aliases, null);
      },

      replace(poolId, alias, username) {
        const pool = find(poolId);
        if (pool) run(pool, [alias], username);
      },

      stop() {
        stopAfter.current = true;
        setFill((f) => f && { ...f, stopping: true });
      },

      stopNow() {
        stopAfter.current = true;
        bk()
          .then((b) => b.poolFillStop())
          .catch(() => {});
      },

      clearError: (poolId) => setError(poolId, null),

      async take(poolId, username, alias) {
        const o = org(username);
        if (!o) return false;
        try {
          setPools(await (await bk()).poolTake(poolId, username));
        } catch (e) {
          act.toast(`Couldn’t take ${o.name}: ${errorText(e)}`, 'error');
          await reload();
          return false;
        }
        if (alias && alias !== o.alias) {
          try {
            await runSf(o, poolCmd.alias(alias, username), (b) => b.aliasSet(alias, username, removableAlias(o)));
          } catch (e) {
            act.toast(`Took ${o.name}, but couldn’t rename it: ${errorText(e)}`, 'error');
          }
        }
        await act.reloadOrgs();
        act.updateSettings({ activeUsername: username });
        return true;
      },

      async remove(poolId, withOrgs) {
        const pool = find(poolId);
        if (!pool) return false;
        setError(poolId, null);
        const failed: string[] = [];
        if (withOrgs) {
          const hub = hubOf(pool);
          for (const u of pool.members) {
            const o = org(u);
            const name = o?.name ?? u;
            setBusy({ poolId, label: `Deleting ${name}…` });
            try {
              await runSf(hub ?? o, poolCmd.delete(u), (b) => b.poolDeleteOrg(poolId, u));
            } catch (e) {
              failed.push(`${name}: ${errorText(e)}`);
            }
          }
          await act.reloadOrgs();
        }
        if (failed.length) {
          setBusy(null);
          await reload();
          setError(poolId, `Couldn’t delete ${failed.length === 1 ? failed[0] : `${failed.length} orgs. ${failed[0]}`}. The pool is still here, so you can try again.`);
          return false;
        }
        setBusy({ poolId, label: 'Deleting the pool…' });
        try {
          setPools(await (await bk()).poolDelete(poolId));
          act.toast(withOrgs && pool.members.length ? `Deleted ${pool.name} and its orgs` : `Deleted ${pool.name}. Its orgs are still in Connections.`);
          return true;
        } catch (e) {
          setError(poolId, `Couldn’t delete the pool: ${errorText(e)}`);
          return false;
        } finally {
          setBusy(null);
        }
      },

      showExpiring() {
        setOnly(reminderUsers.current);
        act.showView('connections');
        act.set({ filter: 'all', query: '' });
      },
      showAll: () => setOnly(null),

      dismissReminders() {
        const cur = st.current;
        act.updateSettings({ expiryDismissed: dismissAll(cur.settings.expiryDismissed, reminderList.current, cur.orgs) });
      },
    };
  }, [act]);

  // The pools, once at start.
  useEffect(() => {
    getBackend()
      .then((b) => b.poolsList())
      .then((list) => setPools(list))
      .catch(() => {})
      .finally(() => setLoaded(true));
  }, []);

  // Orgs that expired, or were deleted or removed outside sfDesk, drop out of their pool
  // when the org list comes back. Only orgs the window already knew as members are
  // dropped, so one created a moment ago is never mistaken for a missing one.
  useEffect(() => {
    if (!loaded || !s.loaded || s.listError) return;
    const gone = poolsToForget(poolsRef.current, s.orgs);
    if (!gone.length) return;
    getBackend()
      .then((b) => b.poolForget(gone))
      .then(setPools)
      .catch(() => {});
  }, [loaded, s.loaded, s.listError, s.orgs]);

  // A new day while sfDesk stays open brings that day's reminders.
  useEffect(() => {
    const id = setInterval(() => setToday(dayKey(Date.now())), 5 * 60_000);
    return () => clearInterval(id);
  }, []);

  // Once a day, a system notification too, when sfDesk is in the background. In front,
  // the banner and the badge on Connections are enough.
  const notified = useRef<string | null>(null);
  useEffect(() => {
    if (!native || !reminders.length || notified.current === today) return;
    notified.current = today;
    if (document.hasFocus()) return;
    getBackend()
      .then((b) => b.expiryNotify(reminders.map((r) => ({ name: noticeName(r.name, r.username), daysLeft: r.daysLeft }))))
      .catch(() => {});
  }, [native, reminders, today]);

  const value = useMemo<PoolsValue>(
    () => ({ pools, loaded, fill, busy, errors, open, members, reminders, only, act: pa }),
    [pools, loaded, fill, busy, errors, open, members, reminders, only, pa],
  );
  return <PoolsContext.Provider value={value}>{children}</PoolsContext.Provider>;
}
