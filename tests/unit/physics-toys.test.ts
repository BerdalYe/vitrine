import { describe, expect, it } from 'vitest';
import { quat } from '../../src/math/mat';
import { rng } from '../../src/math/rng';
import type { Vec3 } from '../../src/math/vec';
import { ball, block, cylinder, World, type Body } from '../../src/physics';

const run = (w: World, seconds: number, each?: (t: number) => void) => {
  const n = Math.round(seconds / w.step);
  for (let i = 0; i < n; i++) {
    w.advance();
    each?.((i + 1) * w.step);
  }
};
const table = (w: World) => w.add({ shape: block([4, 1, 4]), position: [0, -0.5, 0], fixed: true });
const tilt = (b: Body) => Math.acos(Math.min(1, b.r11));
const toys = () => {
  const w = new World({ scale: 0.04 });
  table(w);
  return w;
};

describe('toys', () => {
  it('keeps thirty flat blocks standing on each other', () => {
    const w = toys();
    const r = rng(2);
    const t = Array.from({ length: 30 }, (_, i) => w.add({ shape: block([0.06, 0.03, 0.06]), position: [(r() - 0.5) * 0.004, 0.03 * (i + 0.5) * 1.001, (r() - 0.5) * 0.004] }));
    run(w, 5);
    expect(t[29]!.y).toBeCloseTo(0.885, 2);
    expect(Math.max(...t.map(tilt))).toBeLessThan(0.01);
    expect(w.quiet).toBe(true);
  });

  it('swings a cradle: one ball in, one ball out', () => {
    const w = new World({ scale: 0.02 });
    const [R, L] = [0.011, 0.12];
    const balls = Array.from({ length: 5 }, (_, i) => {
      const x = (i - 2) * R * 2.002;
      const b = w.add({ shape: ball(R), substance: 'steel', position: [x, 0, 0], spinDrag: 0.5 });
      for (const z of [-0.05, 0.05]) w.link(null, b, [x, L, z], [x, 0, 0]);
      return b;
    });
    const a = 0.6;
    const len = L;
    const x0 = balls[0]!.x;
    balls[0]!.put([x0 - Math.sin(a) * len, len - Math.cos(a) * len, 0]);
    const far = balls.map(() => 0);
    const start = balls.map((b) => b.x);
    // Up to the first return: half a swing.
    run(w, 0.36, () => balls.forEach((b, i) => (far[i] = Math.max(far[i]!, b.x - start[i]!))));
    // Real steel gives a little back each time: the last ball gets most, the middle ones hardly move.
    expect(far[4]!).toBeGreaterThan(0.045);
    for (const i of [1, 2]) expect(far[i]!).toBeLessThan(0.006);
    run(w, 4);
    expect(balls.every((b) => Math.abs(b.z) < 0.002)).toBe(true);
  });

  it('runs a row of dominoes to the end', () => {
    const w = toys();
    const row = Array.from({ length: 40 }, (_, i) => w.add({ shape: block([0.008, 0.05, 0.025]), position: [i * 0.02 - 0.4, 0.025, 0] }));
    run(w, 0.5);
    expect(Math.max(...row.map(tilt))).toBeLessThan(0.01);
    row[0]!.push([0.002, 0, 0], [-0.404, 0.048, 0]);
    let done = 0;
    run(w, 3, (t) => {
      if (!done && tilt(row[39]!) > 0.5) done = t;
    });
    expect(row.every((b) => tilt(b) > 0.7)).toBe(true);
    // Real ones of this size run at roughly half a metre to a metre a second.
    expect(0.8 / done).toBeGreaterThan(0.35);
    expect(0.8 / done).toBeLessThan(1.4);
  });

  it('knocks a tower down with a ball on a cord', () => {
    const w = toys();
    const pieces: Body[] = [];
    for (let k = 0; k < 10; k++)
      for (let i = 0; i < 3; i++)
        pieces.push(w.add({
          shape: block([0.075, 0.015, 0.0245]),
          position: k % 2 ? [0, 0.0075 + k * 0.015, (i - 1) * 0.025] : [(i - 1) * 0.025, 0.0075 + k * 0.015, 0],
          rotation: k % 2 ? undefined : quat.axisAngle([0, 1, 0], Math.PI / 2),
        }));
    run(w, 1);
    expect(w.quiet).toBe(true);
    const start: Vec3 = [-0.4, 0.24, 0];
    const hook: Vec3 = [0, 0.5, 0];
    const b = w.add({ shape: ball(0.022), substance: 'steel', position: start });
    const cord = w.link(null, b, hook, start, { slack: true });
    let longest = 0;
    run(w, 3, () => (longest = Math.max(longest, Math.hypot(b.x - hook[0], b.y - hook[1], b.z - hook[2]))));
    expect(longest / cord.length).toBeLessThan(1.01);
    expect(pieces.filter((p) => p.y < 0.03).length).toBeGreaterThan(12);
    for (const p of pieces) expect(p.y).toBeGreaterThan(0.005);
  });

  it('lets a spun coin whirl down and lie flat', () => {
    const w = new World({ scale: 0.02 });
    table(w);
    const coin = w.add({ shape: cylinder(0.02, 0.003, 32), substance: 'brass', position: [0, 0.0205, 0], rotation: quat.axisAngle([1, 0, 0], Math.PI / 2 - 0.25), spin: [0, 40, 0] });
    let flat = 0;
    let high = 0;
    run(w, 20, (t) => {
      high = Math.max(high, coin.y);
      if (!flat && Math.abs(coin.r11) > 0.9995 && coin.y < 0.0017) flat = t;
    });
    expect(high).toBeLessThan(0.022);
    // Spins for a good while, then settles.
    expect(flat).toBeGreaterThan(1);
    expect(coin.asleep).toBe(true);
  });

  it('never throws anything into the air by itself', () => {
    const w = toys();
    const r = rng(3);
    const all = Array.from({ length: 40 }, (_, i) =>
      w.add({ shape: [block([0.05, 0.03, 0.06]), cylinder(0.02, 0.05), block([0.04, 0.04, 0.04]), ball(0.02)][i % 4]!, substance: (['wood', 'steel', 'glass', 'rubber'] as const)[(i >> 2) % 4], position: [(r() - 0.5) * 0.1, 0.05 + i * 0.03, (r() - 0.5) * 0.1] }));
    let last = Infinity;
    // Energy of movement and height together can only go down.
    run(w, 4, () => {
      const e = all.reduce((s, b) => s + b.energy + b.mass * 9.81 * b.y, 0);
      expect(e).toBeLessThan(last * 1.002 + 1e-4);
      last = Math.min(last, e);
    });
  });
});
