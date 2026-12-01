import { describe, expect, it } from 'vitest';
import { RAIL_BUTTON, RAIL_ICON, RAIL_MIN, railChoice, railIcon, railSize } from './rail';

describe('rail', () => {
  it('shrinks the buttons to fit, within limits', () => {
    expect(railSize(1000, 14)).toBe(RAIL_BUTTON);
    expect(railSize(14 * 40 + 5, 14)).toBe(40);
    expect(railSize(100, 14)).toBe(RAIL_MIN);
    expect(railSize(500, 0)).toBe(RAIL_BUTTON);
    expect(railSize(Number.NaN, 14)).toBe(RAIL_BUTTON);
  });

  it('leaves out the name only when the smallest buttons would not fit', () => {
    expect(railChoice(14 * 40 + 30, 14, 30)).toEqual({ size: 40, bare: false });
    expect(railChoice(14 * RAIL_MIN + 30, 14, 30)).toEqual({ size: RAIL_MIN, bare: false });
    expect(railChoice(14 * RAIL_MIN + 29, 14, 30)).toEqual({ size: RAIL_MIN + 2, bare: true });
    // No name to leave out.
    expect(railChoice(100, 14, 0)).toEqual({ size: RAIL_MIN, bare: false });
  });

  it('shrinks the icons less than the buttons', () => {
    expect(railIcon(RAIL_BUTTON)).toBe(RAIL_ICON);
    expect(railIcon(40)).toBe(20);
    expect(railIcon(RAIL_MIN)).toBe(18);
    for (let s = RAIL_MIN; s < RAIL_BUTTON; s++) expect(railIcon(s)).toBeLessThanOrEqual(railIcon(s + 1));
  });
});
