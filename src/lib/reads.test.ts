import { describe, expect, it } from 'vitest';
import { readOrder } from './reads';

describe('readOrder', () => {
  it('shows reads that come back in order, also when the next one has started', () => {
    const o = readOrder();
    const a = o.start(false);
    const b = o.start(false);
    expect(o.land(a)).toBe(true);
    expect(o.land(b)).toBe(true);
  });

  it('drops a read that comes back after a newer one', () => {
    const o = readOrder();
    const a = o.start(false);
    const b = o.start(false);
    expect(o.land(b)).toBe(true);
    expect(o.land(a)).toBe(false);
  });

  it('spins until the read it spins for is back', () => {
    const o = readOrder();
    const a = o.start(true);
    expect(o.spinning()).toBe(true);
    o.land(a);
    expect(o.spinning()).toBe(false);
  });

  it('doesn’t spin for a quiet read, and one that lands first leaves it spinning', () => {
    const o = readOrder();
    const quiet = o.start(false);
    expect(o.spinning()).toBe(false);
    o.start(true);
    o.land(quiet);
    o.end(quiet);
    expect(o.spinning()).toBe(true);
  });

  it('stops spinning when a newer read lands before a slow one', () => {
    const o = readOrder();
    o.start(true);
    o.land(o.start(false));
    expect(o.spinning()).toBe(false);
  });

  it('stops spinning when the read fails, and only for that one', () => {
    const o = readOrder();
    const a = o.start(true);
    const b = o.start(true);
    o.end(a);
    expect(o.spinning()).toBe(true);
    o.end(b);
    expect(o.spinning()).toBe(false);
  });

  it('knows the newest read, whose error shows', () => {
    const o = readOrder();
    const a = o.start(false);
    expect(o.newest(a)).toBe(true);
    const b = o.start(false);
    expect(o.newest(a)).toBe(false);
    expect(o.newest(b)).toBe(true);
  });
});
