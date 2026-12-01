// Reminders before scratch orgs expire. A scratch org can't be extended, so sfDesk
// says ahead of time, once, and again on its last day. Pure functions only.

import { nameList, parseDay } from './orgs';
import { daysLeft } from './pools';
import type { Org, Settings } from './types';

export const REMINDER_CHOICES: { days: Settings['expiryReminderDays']; label: string }[] = [
  { days: 0, label: 'Off' },
  { days: 1, label: '1 day' },
  { days: 3, label: '3 days' },
  { days: 7, label: '7 days' },
];

/** Orgs with this many days left or fewer are on their last day: expiring tomorrow means today is the last full day. */
export const LAST_DAY = 1;

export interface Reminder {
  username: string;
  name: string;
  expirationDate: string;
  daysLeft: number;
  /** "soon" while there is time, "last" on its last day, so a dismissed reminder comes back once. */
  stage: 'soon' | 'last';
  /** What a dismissal remembers: the date and the stage. */
  key: string;
}

/**
 * The scratch orgs to remind about: ones that expire within `windowDays`, that the
 * person hasn't dismissed for this stage. `skip` holds pool orgs nobody took yet,
 * which the pool shows instead. Soonest first.
 */
export function expiryReminders(orgs: Org[], skip: Set<string>, windowDays: number, dismissed: Record<string, string>, nowMs: number): Reminder[] {
  if (!windowDays) return [];
  const out: Reminder[] = [];
  for (const o of orgs) {
    if (o.kind !== 'scratch' || o.status === 'expired' || !o.expirationDate || skip.has(o.username)) continue;
    const left = daysLeft(o.expirationDate, nowMs);
    if (left === null || left < 0 || left > windowDays) continue;
    const stage = left <= LAST_DAY ? 'last' : 'soon';
    const key = `${o.expirationDate}/${stage}`;
    if (dismissed[o.username] === key) continue;
    out.push({ username: o.username, name: o.name, expirationDate: o.expirationDate, daysLeft: left, stage, key });
  }
  return out.sort((a, b) => a.daysLeft - b.daysLeft || a.name.localeCompare(b.name, undefined, { numeric: true }));
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Dec 3" for "2026-12-03". */
export function monthDay(date: string): string {
  const d = parseDay(date);
  return d ? `${MONTHS[d.getMonth()]} ${d.getDate()}` : date;
}

/** "today", "tomorrow" or "in 3 days". */
export function whenText(days: number): string {
  return days <= 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`;
}

/** One line naming the orgs and when each expires. */
export function reminderText(list: Reminder[]): string {
  if (!list.length) return '';
  const one = (r: Reminder) => `${r.name} ${whenText(r.daysLeft)} (${monthDay(r.expirationDate)})`;
  if (list.length === 1) return `Scratch org ${list[0].name} expires ${whenText(list[0].daysLeft)} (${monthDay(list[0].expirationDate)}).`;
  return `${list.length} scratch orgs expire soon: ${nameList(list.map(one), 4)}.`;
}

/**
 * The dismissals to keep after dismissing `list`: theirs, plus earlier ones for orgs
 * that still exist. Orgs that are gone are forgotten, so the map stays small.
 */
export function dismissAll(dismissed: Record<string, string>, list: Reminder[], orgs: Org[]): Record<string, string> {
  const live = new Set(orgs.map((o) => o.username));
  const out: Record<string, string> = {};
  for (const [u, k] of Object.entries(dismissed)) if (live.has(u)) out[u] = k;
  for (const r of list) out[r.username] = r.key;
  return out;
}

/** The local calendar day, like "2026-12-01", to notice when a new day starts. */
export function dayKey(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
