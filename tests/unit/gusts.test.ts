import { describe, expect, it } from 'vitest';
import { blow, creep, diamonds, felt, gust, shower, veer } from '../../src/outdoor/gusts';
import type { Weather } from '../../src/outdoor/weather';

const calm: Weather = { hour: 12, clouds: 0.2, snow: 0, wind: 1, fog: 0, aurora: 0, moon: 0, street: 1 };
const over = (f: (t: number) => number, seconds = 900, step = 0.05) => Array.from({ length: seconds / step }, (_, i) => f(i * step));
const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;

describe('wind and showers', () => {
  it('blow as hard on average as was asked for', () => {
    expect(mean(over(gust))).toBeGreaterThan(0.85);
    expect(mean(over(gust))).toBeLessThan(1.15);
    expect(mean(over(shower))).toBeGreaterThan(0.85);
    expect(mean(over(shower))).toBeLessThan(1.15);
  });
  it('have real lulls and real blows', () => {
    const g = over(gust);
    expect(Math.min(...g)).toBeLessThan(0.7);
    expect(Math.max(...g)).toBeGreaterThan(1.5);
    expect(Math.max(...over(shower)) / Math.min(...over(shower))).toBeGreaterThan(2.5);
    expect(Math.max(...over(veer).map(Math.abs))).toBeLessThan(0.4);
  });
  it('never jump', () => {
    for (const f of [gust, veer, shower, blow]) {
      const a = over(f, 300, 1 / 60);
      for (let i = 1; i < a.length; i++) expect(Math.abs(a[i]! - a[i - 1]!)).toBeLessThan(0.06);
    }
  });
  it('leave a clear, still day as it is', () => {
    expect(felt(calm, 40)).toBe(calm);
  });
  it('hide the road at times in a storm, but not in quiet snowfall', () => {
    const most = (w: Partial<Weather>) => Math.max(...over((t) => felt({ ...calm, ...w }, t).fog, 600, 0.5));
    expect(most({ snow: 1, wind: 18, fog: 0.2 })).toBeGreaterThan(0.4);
    expect(most({ snow: 0.85, wind: 3 })).toBe(0);
  });
});

describe('snow that creeps over the ground', () => {
  const along = (wind: number) => {
    let was = creep(0, wind, 0, 1e6);
    return over((t) => (was = creep(was, wind, t, 0.05)), 300);
  };
  it('does not come and go with every blow', () => {
    for (const wind of [5, 7, 10, 18]) {
      const a = along(wind);
      expect(Math.min(...a), `${wind} m/s`).toBeGreaterThan(Math.max(...a) * 0.6);
      // Whatever happens within a second is too little to be seen.
      for (let i = 20; i < a.length; i++) expect(Math.abs(a[i]! - a[i - 20]!)).toBeLessThan(0.03);
    }
  });
  it('lies still in a light wind, and there is more of it the harder it blows', () => {
    expect(Math.max(...along(4))).toBe(0);
    const [a, b, c] = [6, 10, 16].map((w) => mean(along(w)));
    expect(a).toBeGreaterThan(0.01);
    expect(b).toBeGreaterThan(a! * 2);
    expect(c).toBeGreaterThan(b! * 1.4);
    expect(c).toBeLessThanOrEqual(1.15);
  });
  it('gets going over several seconds when the wind gets up', () => {
    let v = 0;
    for (let t = 0; t < 2; t += 0.05) v = creep(v, 14, t, 0.05);
    expect(v).toBeLessThan(0.35);
    for (let t = 2; t < 25; t += 0.05) v = creep(v, 14, t, 0.05);
    expect(v).toBeGreaterThan(0.6);
  });
});

describe('ice crystals in the air', () => {
  it('are there on clear cold days and in ice fog, not when it snows or blows', () => {
    expect(diamonds(calm)).toBeGreaterThan(0.4);
    expect(diamonds({ ...calm, fog: 0.75, clouds: 0.15 })).toBeGreaterThan(0.9);
    expect(diamonds({ ...calm, snow: 0.5 })).toBe(0);
    expect(diamonds({ ...calm, wind: 12 })).toBe(0);
  });
});
