import { describe, expect, it } from 'vitest';
import { Cling, LEFT, NOSE, RIGHT, TAIL, WHEELS } from '../../src/outdoor/cling';

const dice = () => { let s = 5; return () => (s = (s * 16807) % 2147483647) / 2147483647; };
const calm = { speed: 0, knock: 0, snowing: 0, heat: 0, stirred: 0 };
const night = () => { const c = new Cling(dice()); c.cover(); return c; };
const run = (c: Cling, seconds: number, w: Partial<typeof calm>) => {
  let pieces = 0;
  for (let i = 0; i < seconds * 60; i++) { c.step(1 / 60, { ...calm, ...w }); pieces += c.pieces.length; }
  return pieces;
};

describe('snow that clings to the sides of the car', () => {
  it('is all round it after a night, most on the side the wind came from, and stays while the car stands', () => {
    const c = night();
    for (const x of c.on) expect(x).toBeGreaterThan(0.6);
    expect(c.on[LEFT]).toBeGreaterThan(c.on[RIGHT]);
    const before = [...c.on];
    expect(run(c, 60, {})).toBe(0);
    expect([...c.on]).toEqual(before);
  });
  it('is blown off at speed, from the nose first and from the tail last', () => {
    const c = night();
    const before = [...c.on];
    run(c, 60, { speed: 8 });
    expect(c.on[NOSE]).toBeCloseTo(before[NOSE]!, 1);
    expect(run(c, 60, { speed: 25 })).toBeGreaterThan(3);
    const left = c.on.map((x, i) => x / before[i]!);
    expect(left[NOSE]).toBeLessThan(0.5);
    expect(left[NOSE]).toBeLessThan(left[RIGHT]!);
    expect(left[RIGHT]).toBeLessThan(left[TAIL]!);
  });
  it('falls out of the wheels within their first turns, and off everywhere when the car runs into something', () => {
    const c = night();
    run(c, 3, { speed: 4 });
    expect(c.on[WHEELS]).toBeLessThan(0.1);
    const before = c.on[TAIL]!;
    c.step(1 / 60, { ...calm, knock: 5 });
    expect(c.on[TAIL]).toBeLessThan(before * 0.6);
    expect(c.pieces.length).toBeGreaterThan(3);
    for (const p of c.pieces) expect(p.size.every((x) => x > 0 && x < 0.3)).toBe(true);
  });
  it('melts off the nose and the front wings when the motor is warm, not off the tail', () => {
    const c = night();
    const tail = c.on[TAIL];
    run(c, 240, { heat: 0.8 });
    expect(c.on[NOSE]).toBeLessThan(0.15);
    expect(c.thaw).toBeGreaterThan(0.7);
    expect(c.on[TAIL]).toBeCloseTo(tail!, 2);
  });
  it('grows while the car drives: on the tail out of its own cloud, on the nose out of falling snow', () => {
    const dry = new Cling(dice());
    run(dry, 120, { speed: 18, stirred: 0.3 });
    expect(dry.on[TAIL]).toBeGreaterThan(0.3);
    expect(dry.on[TAIL]).toBeGreaterThan(dry.on[LEFT] * 1.8);
    expect(dry.on[NOSE]).toBeLessThan(0.05);
    const wild = new Cling(dice());
    run(wild, 120, { speed: 18, stirred: 1, snowing: 1 });
    expect(wild.on[TAIL]).toBeGreaterThan(0.7);
    expect(wild.on[NOSE]).toBeGreaterThan(0.2);
    for (const x of wild.on) expect(x).toBeLessThanOrEqual(1);
  });
  it('grows slowly while it snows, and a broom takes it all', () => {
    const c = new Cling(dice());
    expect([...c.on]).toEqual([0, 0, 0, 0, 0]);
    run(c, 120, { snowing: 1 });
    expect(c.on[LEFT]).toBeGreaterThan(0.05);
    expect(c.on[LEFT]).toBeLessThan(0.6);
    c.clear();
    expect([...c.on]).toEqual([0, 0, 0, 0, 0]);
  });
});
