// The order of a list's reads. They can overlap: a slow one, a click on Refresh
// while the page follows the org, or a read on coming back to it.

/** Follows a list's reads, so an older one can't put older rows back over newer ones. */
export function readOrder() {
  let last = 0;
  let landed = 0;
  // The read the Refresh button spins for.
  let shown = 0;
  return {
    /** Starts a read. The Refresh button spins for one that `shows`. */
    start(shows: boolean): number {
      last += 1;
      if (shows) shown = last;
      return last;
    },
    /** Read `n` is back: whether to show it. Not when one started after it already landed. */
    land(n: number): boolean {
      if (n <= landed) return false;
      landed = n;
      // Newer rows are in, so nobody waits for the older read any more.
      if (shown <= n) shown = 0;
      return true;
    },
    /** Read `n` is over, whether it worked or not. */
    end(n: number): void {
      if (shown === n) shown = 0;
    },
    /** Whether to show why read `n` failed: not when a newer one has landed, but also while a newer one is still out. */
    failed: (n: number): boolean => n > landed,
    /** Whether the Refresh button spins. */
    spinning: (): boolean => shown !== 0,
  };
}
