import { describe, expect, it } from 'vitest';
import { menuOrigin, menuSpot } from './menu';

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
