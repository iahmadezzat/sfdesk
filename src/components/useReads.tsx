// A page's list of what an org holds (deployments, jobs, debug logs): read when
// the page opens, and again on coming back to it from another page or app.

import { useCallback, useEffect, useRef, useState } from 'react';
import { readOrder } from '../lib/reads';
import { onWindowReturn } from '../lib/refresh';
import { errorText } from '../lib/types';
import { useUi } from '../theme/theme';

/** Coming back to the window reads the list again when it's older than this. */
export const FRESH_MS = 5000;

/**
 * How the list is read: 'asked' when it's opened or refreshed (its command and
 * its error show), 'back' when someone returns to it (the Refresh button spins
 * over the list from before, and a click still starts over), 'quiet' while the
 * page follows the org.
 */
export type ReadHow = 'asked' | 'back' | 'quiet';

export interface Reads<T> {
  /** The list, or null until this connection's first read is back. */
  data: T | null;
  /** When it was read, or 0. */
  at: number;
  /** The read the Refresh button spins for. */
  loading: 'asked' | 'back' | null;
  /** Why opening or refreshing failed. */
  error: unknown;
  /** Why the last read nobody asked for failed. What's shown is from before it. */
  missed: unknown;
  load(how: ReadHow): Promise<T | null>;
  /** Changes the list in place, for what's known without reading it again. */
  update(change: (data: T) => T): void;
}

/**
 * Reads the list of connection `who` with `read` while the page is `visible`:
 * when it opens, on coming back to it, and when `again` changes. The list from
 * before stays until the new one is in.
 */
export function useReads<T>(who: string | null, visible: boolean, read: (quiet: boolean) => Promise<T>, again = 0): Reads<T> {
  const [got, setGot] = useState<{ who: string; data: T; at: number } | null>(null);
  const [loading, setLoading] = useState<'asked' | 'back' | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [missed, setMissed] = useState<unknown>(null);
  const [order] = useState(readOrder);
  const whoRef = useRef(who);
  whoRef.current = who;
  const readRef = useRef(read);
  readRef.current = read;

  const load = useCallback(
    async (how: ReadHow): Promise<T | null> => {
      // A timer set before the connection changed: its list isn't here any more.
      if (who === null || whoRef.current !== who) return null;
      const n = order.start(how !== 'quiet');
      if (how !== 'quiet') setLoading(how);
      try {
        const data = await readRef.current(how !== 'asked');
        if (whoRef.current === who && order.land(n)) {
          setGot({ who, data, at: Date.now() });
          setError(null);
          setMissed(null);
        }
        return data;
      } catch (e) {
        if (whoRef.current === who && order.newest(n)) {
          if (how === 'asked') setError(e);
          setMissed(how === 'asked' ? null : e);
        }
        return null;
      } finally {
        order.end(n);
        if (!order.spinning()) setLoading(null);
      }
    },
    [who, order],
  );

  // A different connection starts fresh.
  useEffect(() => {
    setGot(null);
    setError(null);
    setMissed(null);
  }, [who]);

  const mine = got && got.who === who ? got : null;
  const at = mine ? mine.at : 0;
  useEffect(() => {
    if (visible) load(mine ? 'back' : 'asked');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, who, again]);

  // Coming back from another app: while the window is hidden, the page follows
  // the org less, or not at all.
  const atRef = useRef(at);
  atRef.current = at;
  useEffect(() => {
    if (!visible) return;
    return onWindowReturn(() => {
      if (!order.spinning() && Date.now() - atRef.current >= FRESH_MS) load('back');
    });
  }, [visible, load, order]);

  const update = useCallback((change: (data: T) => T) => setGot((p) => (p && p.who === who ? { ...p, data: change(p.data) } : p)), [who]);
  return { data: mine ? mine.data : null, at, loading, error, missed, load, update };
}

type Noted = Pick<Reads<unknown>, 'loading' | 'error' | 'missed'>;

/** That the page is checking for new ones on return, or couldn't. Also for the Refresh button's tooltip. */
export function readNote(reads: Noted, what: string): string | undefined {
  if (reads.loading === 'back') return `Checking for new ${what}`;
  if (!reads.loading && reads.missed !== null && reads.error === null) return 'Couldn’t refresh just now';
  return undefined;
}

/** The note beside Refresh. A narrow window has no room for it, so there it's only in the tooltip. */
export function ReadNote({ reads, what }: { reads: Noted; what: string }) {
  const { t } = useUi();
  const note = readNote(reads, what);
  if (!note) return null;
  return (
    <span role="status" className="od-readnote" title={reads.loading ? undefined : errorText(reads.missed)} style={{ fontSize: 12, color: t.text2, whiteSpace: 'nowrap' }}>
      {note}
      {reads.loading ? '…' : ''}
    </span>
  );
}
