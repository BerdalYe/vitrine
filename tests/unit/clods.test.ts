import { beforeEach, describe, expect, it } from 'vitest';
import { Clods, type Anvil } from '../../src/outdoor/clods';
import type { Vec3 } from '../../src/math/vec';

const dice = () => {
  let s = 5;
  return () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646;
};
const CALM: Vec3 = [0, 0, 0];
const flat = () => 0;
let c: Clods;
const run = (seconds: number, car: Anvil | null = null, each: () => void = () => {}) => {
  for (let i = 0; i < seconds * 60; i++) {
    c.step(1 / 60, CALM, flat, car);
    each();
  }
};
const place = (i: number) => [...c.data.slice(i * 16, i * 16 + 3)] as Vec3;
beforeEach(() => {
  c = new Clods(40, dice());
});

describe('pieces of snow that came off the car', () => {
  it('a slab is stopped by the air: thrown off at 80 km/h it lands well behind the car, not under it', () => {
    c.add([0, 1.35, 0], [0, 0.5, -22], [0.3, 0.05, 0.3], 3);
    let t = 0;
    let far = 0;
    run(2, null, () => {
      if (c.flying && !c.crashes.length && !far) t += 1 / 60;
      else far ||= -place(0)[2];
    });
    expect(t).toBeGreaterThan(0.4);
    expect(t).toBeLessThan(1.2);
    expect(far).toBeGreaterThan(3);
    expect(far).toBeLessThan(22 * t * 0.8);
  });
  it('bursts into smaller pieces and powder where it lands, and those come to lie', () => {
    c.add([0, 1.3, 0], [0, 0, -14], [0.3, 0.06, 0.25], 3);
    let bursts = 0;
    let powder = 0;
    run(5, null, () => c.crashes.forEach((x) => { bursts++; powder += x.litres; }));
    expect(bursts).toBeGreaterThan(0);
    expect(powder).toBeGreaterThan(0.5);
    expect(powder).toBeLessThan(4.5);
    expect(c.count).toBeGreaterThan(1);
    expect(c.flying).toBe(0);
    for (let i = 0; i < c.count; i++) {
      expect(place(i)[1]).toBeGreaterThan(-0.05);
      expect(place(i)[1]).toBeLessThan(0.08);
    }
  });
  it('never holds more than it can, and in the end they are snowed under', () => {
    for (let i = 0; i < 90; i++) c.add([i * 0.3, 0.5, 0], [0, 0, 0], [0.06, 0.03, 0.05], 1);
    run(1);
    expect(c.count).toBeLessThanOrEqual(40);
    for (let i = 0; i < 95; i++) c.step(1, CALM, flat, null);
    expect(c.count).toBe(0);
  });
  it('one that lands on the bonnet does not fall through it, and becomes part of the snow there once it lies still', () => {
    let kept = 0;
    const car: Anvil = { toCar: (p) => p, toWorld: (p) => p, turn: (v) => v, velocity: [0, 0, 0], skin: (x, z) => (Math.abs(x) < 0.7 && Math.abs(z) < 1 ? 0.9 : null), keep: (_x, _z, l) => (kept += l) };
    c.add([0, 1.1, 0], [0.4, 0, 0], [0.1, 0.04, 0.1], 1);
    let low = 9;
    run(3, car, () => { if (c.count) low = Math.min(low, place(0)[1]); });
    expect(low).toBeGreaterThan(0.88);
    expect(kept).toBeCloseTo(0.4, 3);
    expect(c.count).toBe(0);
  });
  it('does nothing when time stands still', () => {
    c.add([0, 1, 0], [1, 0, 0], [0.1, 0.05, 0.1], 1);
    c.step(0, CALM, flat, null);
    expect(place(0)).toEqual([0, 1, 0]);
    expect([...c.data.slice(0, 16)].every(Number.isFinite)).toBe(true);
  });
});
