import { describe, expect, it } from 'vitest';
import { coverOf, trackArt } from './art';

describe('trackArt', () => {
  it('is the same for a track every time and differs between tracks', () => {
    expect(trackArt(7)).toBe(trackArt(7));
    expect(trackArt(7)).not.toBe(trackArt(8));
  });

  it('draws only finite numbers', () => {
    for (const id of [0, 1, 290, 2 ** 31]) {
      const svg = decodeURIComponent(trackArt(id));
      expect(svg).toMatch(/^data:image\/svg\+xml,<svg .*<\/svg>$/);
      expect(svg).not.toMatch(/NaN|Infinity|undefined/);
    }
  });
});

describe('coverOf', () => {
  it("prefers the track's own cover", () => {
    expect(coverOf({ id: 3, cover: 'a.jpg' })).toBe('/api/tracks/3/cover?v=a.jpg');
    expect(coverOf({ id: 3, cover: null })).toBe(trackArt(3));
  });
});
