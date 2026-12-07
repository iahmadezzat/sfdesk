import { describe, expect, it } from 'vitest';
import { dropSpot, menuOrigin, menuSpot } from './menu';

describe('menuSpot', () => {
  it('opens at the click when it fits', () => {
    expect(menuSpot(100, 120, 230, 200, 1100, 800)).toEqual({ left: 100, top: 120 });
  });

  it('moves left to stay inside the window', () => {
    expect(menuSpot(1000, 120, 230, 200, 1100, 800)).toEqual({ left: 862, top: 120 });
  });

  it('opens above the click when there is no room below', () => {
    expect(menuSpot(100, 700, 230, 200, 1100, 800)).toEqual({ left: 100, top: 500 });
  });

  it('keeps clear of the top edge in a short window', () => {
    expect(menuSpot(100, 150, 230, 200, 1100, 300)).toEqual({ left: 100, top: 8 });
    expect(menuSpot(4, 100, 230, 200, 1100, 180)).toEqual({ left: 8, top: 8 });
  });
});

describe('menuOrigin', () => {
  const card = { left: 20, top: 60, right: 220, bottom: 110 };

  it('uses the pointer when it is on the anchor', () => {
    expect(menuOrigin({ x: 90, y: 80 }, card)).toEqual({ x: 90, y: 80 });
  });

  it('opens under the anchor for the keyboard', () => {
    expect(menuOrigin({ x: 0, y: 0 }, card)).toEqual({ x: 28, y: 114 });
  });
});

describe('dropSpot', () => {
  const button = { left: 1000, top: 300, right: 1032, bottom: 332 };

  it('opens under the button, lined up with its right edge', () => {
    expect(dropSpot(button, 190, 180, 1300, 820)).toEqual({ left: 842, top: 336, up: false });
  });

  it('opens above a button near the bottom of the window', () => {
    const low = { left: 1000, top: 700, right: 1032, bottom: 732 };
    expect(dropSpot(low, 190, 180, 1300, 820)).toEqual({ left: 842, top: 516, up: true });
  });

  it('stays inside the window on the left', () => {
    expect(dropSpot({ left: 4, top: 100, right: 36, bottom: 132 }, 190, 100, 1300, 820).left).toBe(8);
  });

  it('picks the roomier side when it fits on neither', () => {
    expect(dropSpot({ left: 500, top: 140, right: 532, bottom: 172 }, 190, 300, 1300, 330)).toEqual({ left: 342, top: 22, up: false });
    expect(dropSpot({ left: 500, top: 200, right: 532, bottom: 232 }, 190, 300, 1300, 260)).toEqual({ left: 342, top: 8, up: true });
  });
});
