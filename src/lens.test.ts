import { describe, expect, it } from 'vitest';
import { lensShift, veilFor } from './lens';

describe('lensShift', () => {
  it('leaves the flat middle alone and pulls inwards at each edge', () => {
    const at = (x: number, y: number) => lensShift(x, y, 400, 200, 40, 20);
    expect(at(200, 100)).toEqual([0, 0]);
    expect(at(1, 100)[0]).toBeGreaterThan(0.5);
    expect(at(399, 100)[0]).toBeLessThan(-0.5);
    expect(at(200, 1)[1]).toBeGreaterThan(0.5);
    expect(at(200, 199)[1]).toBeLessThan(-0.5);
  });

  it('bends towards the middle on both axes in a corner, and fades out at the inside of the rim', () => {
    const [x, y] = lensShift(13, 13, 400, 200, 40, 20);
    expect(x).toBeGreaterThan(0);
    expect(y).toBeCloseTo(x);
    expect(lensShift(21, 100, 400, 200, 40, 20)).toEqual([0, 0]);
  });
});

describe('veilFor', () => {
  it('tints most over a picture that fights the text and least over one that suits it', () => {
    const black = veilFor(Array(100).fill(0));
    const white = veilFor(Array(100).fill(255));
    expect(black.light).toBeGreaterThan(white.light);
    expect(white.dark).toBeGreaterThan(black.dark);
  });

  it('is decided by the parts text could disappear into, not by the average', () => {
    const mostlyBright = [...Array(80).fill(240), ...Array(20).fill(10)];
    expect(veilFor(mostlyBright).light).toBeGreaterThan(0.6);
  });

  it('survives an empty picture', () => {
    expect(veilFor([])).toEqual({ light: 0.5, dark: 0.5 });
  });
});
