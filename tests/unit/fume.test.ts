import { describe, expect, it } from 'vitest';
import { mat4, v3, type Vec3 } from '../../src';
import { Fume, KNOTS, LASTS, NUMBERS, type Around, type Breath } from '../../src/outdoor/fume';

const still: Around = { wind: [0, 0, 0], ground: () => 0 };
const pipe = (o: Partial<Breath> = {}): Breath => ({ from: [0, 0.3, 0], way: [0, 0, 1], v: 4, wide: 0.024, carries: [0, 0, 0], much: 0.9, ...o });
const run = (f: Fume, seconds: number, o: Around, feed: (t: number) => Breath | null, dt = 1 / 60) => {
  for (let i = 0; i < Math.round(seconds / dt); i++) {
    const b = feed(i * dt);
    if (b) f.feed(b);
    f.step(dt, o);
  }
};

/** What a car that drives leaves behind it, and how far each bit of it is behind the pipe. */
const drive = (speed: number, dt = 1 / 60, much = 2.4) => {
  const f = new Fume();
  let z = 0;
  const each = (see: (k: Fume['knots'][number], behind: number) => void) => f.knots.forEach((k) => see(k, k.p[2] - z - 1.83));
  for (let i = 0; i < 3 / dt; i++) {
    z -= speed * dt;
    const car = mat4.identity();
    car[14] = z;
    f.feed(pipe({ from: [-0.545, 0.307, z + 1.83], carries: [0, 0, -speed], much, v: 9 }));
    f.step(dt, { wind: [0, 0, 0], ground: () => 0, car, into: mat4.invert(car), carV: [0, 0, -speed] });
  }
  return { f, each };
};

describe('the breath of a motor', () => {
  it('leaves the pipe as one stream that widens and slows down', () => {
    const f = new Fume();
    run(f, 2, still, () => pipe());
    expect(f.knots.length).toBeGreaterThan(20);
    const by = (age: number) => f.knots.reduce((a, b) => (Math.abs(b.age - age) < Math.abs(a.age - age) ? b : a));
    const [young, old] = [by(0.1), by(1)];
    expect(young.p[2]).toBeGreaterThan(0.12);
    expect(old.p[2]).toBeGreaterThan(young.p[2]);
    expect(old.r).toBeGreaterThan(young.r * 2);
    expect(v3.len(old.v)).toBeLessThan(v3.len(young.v) / 2);
    // Warm as it is, it does not sink to the ground.
    expect(old.p[1]).toBeGreaterThan(0.25);
  });
  it('goes with the wind', () => {
    const f = new Fume();
    run(f, 2.5, { ...still, wind: [3, 0, 0] }, () => pipe());
    const old = f.knots.at(-1)!;
    expect(old.p[0]).toBeGreaterThan(2);
    // And bends that way bit by bit: every knot is further along than the one before it.
    const x = f.knots.filter((k) => k.age > 0.2).map((k) => k.p[0]);
    expect(x.filter((v, i) => i && v < x[i - 1]!).length).toBeLessThan(3);
  });
  it('dissolves, and is gone soon after the motor stops', () => {
    const f = new Fume();
    run(f, 4, still, () => pipe());
    expect(f.knots.length).toBeLessThan(KNOTS);
    const dense = (k: number) => f.data[k * NUMBERS + 4]!;
    expect(dense(f.count - 2)).toBeLessThan(dense(4) / 8);
    run(f, 0.4, still, () => null);
    expect(f.live).toBe(true);
    // What is out flies on, away from the pipe.
    expect(f.knots[0]!.p[2]).toBeGreaterThan(0.25);
    run(f, LASTS, still, () => null);
    expect(f.live).toBe(false);
  });
  it('can be seen through everywhere, however much comes out', () => {
    const f = new Fume();
    run(f, 3, still, () => pipe({ much: 6 }));
    for (let i = 0; i < f.count; i++) expect(f.data[i * NUMBERS + 4]! * f.data[i * NUMBERS + 3]!).toBeLessThan(2.1);
  });
  it('starts clear and turns white a finger away from the pipe', () => {
    const f = new Fume();
    run(f, 1, still, () => pipe());
    expect(f.data[4]).toBeLessThan(0.5);
    expect(f.data[2 * NUMBERS + 4]).toBeGreaterThan(2);
  });
  it('is drawn out behind a car that drives, and never hangs in the car', () => {
    const f = new Fume();
    let z = 0;
    const dt = 1 / 60;
    const speed = 12;
    for (let i = 0; i < 180; i++) {
      z -= speed * dt;
      const car = mat4.identity();
      car[14] = z;
      f.feed(pipe({ from: [-0.545, 0.307, z + 1.83], carries: [0, 0, -speed] }));
      f.step(dt, { wind: [0, 0, -4], ground: () => 0, car, into: mat4.invert(car), carV: [0, 0, -speed] });
      for (const k of f.knots) {
        const q: Vec3 = [k.p[0], k.p[1], k.p[2] - z];
        if (k.age > 0.1) expect(Math.abs(q[0]) < 0.8 && q[1] < 1.1 && q[2] < 1.9 && q[2] > -1.9).toBe(false);
      }
    }
    expect(f.knots.at(-1)!.p[2] - z).toBeGreaterThan(3.5);
  });
  for (const speed of [8, 15, 28]) for (const dt of [1 / 60, 1 / 25])
    it(`is a ragged cloud and never a stick behind a car at ${speed} m/s, ${Math.round(1 / dt)} pictures a second`, () => {
      const { f, each } = drive(speed, dt);
      const near: { r: number; x: number; y: number }[] = [];
      let far = 0, gaps = 0;
      each((k, behind) => {
        if (behind > 1.2 && behind < 2.4) near.push({ r: k.r, x: k.p[0], y: k.p[1] });
        // As the shader draws it: how much its middle hides, and that it fades over the last half of its time.
        const i = f.count - f.knots.length + f.knots.indexOf(k);
        const fades = Math.min(Math.max((k.gone - 0.55) / 0.45, 0), 1);
        if (f.data[i * NUMBERS + 4]! * k.r * (1 - fades * fades * (3 - 2 * fades)) > 0.06) far = Math.max(far, behind);
      });
      // The air a car drags along is full of eddies: after two metres the stream is as wide as a tyre is high.
      expect(near.length).toBeGreaterThan(1);
      expect(Math.min(...near.map((k) => k.r))).toBeGreaterThan(0.2);
      expect(Math.max(...near.map((k) => k.r))).toBeLessThan(0.75);
      // So much cold air has got into it a few metres on that nothing is left to see, at any speed about as far away.
      expect(far).toBeGreaterThan(2.4);
      expect(far).toBeLessThan(8);
      // It never comes apart into beads.
      f.knots.forEach((k, i) => { if (i) gaps = Math.max(gaps, v3.dist(k.p, f.knots[i - 1]!.p) / Math.max(k.r, 0.1)); });
      expect(gaps).toBeLessThan(4);
      // And it is not straight: away from a line drawn through it by a hand's width and more.
      const some = f.knots.filter((k) => k.gone < 1);
      const [a, b] = [some[0]!.p, some.at(-1)!.p];
      const off = some.map((k) => { const s = (k.p[2] - a[2]) / (b[2] - a[2]); return Math.hypot(k.p[0] - a[0] - s * (b[0] - a[0]), k.p[1] - a[1] - s * (b[1] - a[1])); });
      expect(Math.max(...off)).toBeGreaterThan(0.09);
    });
  it('is a small puff at the chin when it is a breath, soon gone', () => {
    const f = new Fume();
    run(f, 0.9, { ...still, wind: [1.5, 0, 0] }, () => pipe({ from: [0, 1.6, 0], v: 0.8, wide: 0.04, much: 0.03, lasts: 1 }));
    for (const k of f.knots) expect(v3.dist(k.p, [0, 1.6, 0])).toBeLessThan(1);
    run(f, 1.05, { ...still, wind: [1.5, 0, 0] }, () => null);
    expect(f.live).toBe(false);
  });
  it('stays above the ground and in sight of its own box, at any frame rate', () => {
    for (const dt of [1 / 144, 1 / 60, 1 / 12]) {
      const f = new Fume();
      run(f, 3, { wind: [2, 0, 1], ground: () => 0.1 }, () => pipe({ v: 20, much: 4 }), dt);
      for (const k of f.knots) {
        expect(k.p[1]).toBeGreaterThan(0.1);
        for (let a = 0; a < 3; a++) {
          expect(k.p[a]).toBeGreaterThan(f.lo[a]!);
          expect(k.p[a]).toBeLessThan(f.hi[a]!);
        }
      }
      expect([...f.data.slice(0, f.count * NUMBERS)].every(Number.isFinite)).toBe(true);
      expect(f.knots.length).toBeGreaterThan(30);
    }
  });
  it('does not notice when its clock starts anew', () => {
    // The clock begins anew after a minute. No bit of the stream may bend further then than at any other time.
    const bend = (f: Fume) => Math.max(...f.knots.slice(1).map((k, i) => v3.dist(k.p, f.knots[i]!.p) / k.r));
    const f = new Fume();
    let usual = 0;
    let anew = 0;
    run(f, 56, still, () => { if (f.live) usual = Math.max(usual, bend(f)); return pipe(); }, 1 / 30);
    run(f, 10, still, () => { anew = Math.max(anew, bend(f)); return pipe(); }, 1 / 30);
    expect(anew).toBeLessThan(usual * 1.1);
  });
  it('is torn where a car is put down elsewhere, and between two strokes', () => {
    const f = new Fume();
    run(f, 1, still, () => pipe());
    run(f, 0.5, still, () => pipe({ from: [40, 0.3, 0] }));
    expect(f.knots.some((k) => k.torn)).toBe(true);
    for (let i = 0; i + 1 < f.count; i++) if (f.data[i * NUMBERS + 6]! >= 0) expect(Math.abs(f.data[i * NUMBERS]! - f.data[(i + 1) * NUMBERS]!)).toBeLessThan(5);
  });
});
