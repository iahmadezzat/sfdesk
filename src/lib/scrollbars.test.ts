import { describe, expect, it } from 'vitest';
import { dragRatio, thumb } from './scrollbars';

describe('drawn scroll bars', () => {
  it('sizes the thumb to the visible share and moves it with the scroll', () => {
    expect(thumb(200, 200, 0, 196)).toBeNull();
    expect(thumb(200, 800, 0, 196)).toEqual({ start: 0, length: 49 });
    expect(thumb(200, 800, 600, 196)).toEqual({ start: 147, length: 49 });
    expect(thumb(200, 800, 300, 196)?.start).toBeCloseTo(73.5);
  });

  it('keeps a long list grabbable', () => {
    expect(thumb(200, 100000, 0, 196)?.length).toBe(28);
    expect(thumb(200, 100000, 99800, 196)?.start).toBe(168);
  });

  it('turns a drag into the same share of the scroll', () => {
    expect(dragRatio(200, 800, 196)).toBeCloseTo(600 / 147);
    expect(dragRatio(200, 200, 196)).toBe(0);
  });
});
