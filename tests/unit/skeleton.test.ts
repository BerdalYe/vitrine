import { describe, expect, it } from 'vitest';
import { mat4 } from '../../src/math/mat';
import { v3, type Vec3 } from '../../src/math/vec';
import { about } from '../../src/outdoor/cabin';
import { carry, Hands, limb, posed, twistOf, type Bones, type Doing } from '../../src/outdoor/skeleton';

const near = (a: Vec3, b: Vec3, digits = 5) => a.forEach((x, i) => expect(x).toBeCloseTo(b[i]!, digits));
const arm: [Vec3, Vec3, Vec3] = [[0.2, 1.4, 0], [0.26, 1.12, 0.05], [0.24, 0.98, -0.2]];

const points: Record<string, Vec3> = {
  hips: [0, 1, 0], belly: [0, 1.05, 0], chest: [0, 1.2, 0], neck: [0, 1.45, 0], head: [0, 1.55, 0],
  shoulder: [0.05, 1.4, 0], arm: arm[0], fore: arm[1], twist: [0.25, 1.05, -0.07], hand: arm[2], thigh: [0.1, 0.95, 0], shin: [0.11, 0.5, -0.02], foot: [0.12, 0.09, 0.03],
};
const names: [string, string | null][] = [['hips', null], ['belly', 'hips'], ['chest', 'belly'], ['neck', 'chest'], ['head', 'neck']];
for (const s of ['L', 'R']) names.push([`shoulder${s}`, 'chest'], [`arm${s}`, `shoulder${s}`], [`fore${s}`, `arm${s}`], [`twist${s}`, `fore${s}`], [`hand${s}`, `twist${s}`], [`thigh${s}`, 'hips'], [`shin${s}`, `thigh${s}`], [`foot${s}`, `shin${s}`]);
const model: Bones = {
  bones: names.map(([n, p]) => [n, names.findIndex(([q]) => q === p)]),
  pivots: Object.fromEntries(names.map(([n]) => {
    const p = points[n] ?? points[n.slice(0, -1)]!;
    const q: Vec3 = n.endsWith('L') ? [-p[0], p[1], p[2]] : p;
    return [n, [q, q]];
  })),
};
const still: Doing = { time: 3, look: [0, 0], lean: [0, 0], life: 0 };
const index = (n: string) => names.findIndex(([q]) => q === n);

describe('limbs of the driver', () => {
  it('carries a point, a direction and a side', () => {
    const m = carry([1, 2, 3], [1, 0, 0], [0, 1, 0], [4, 5, 6], [0, 0, 1], [0, 1, 0]);
    near(mat4.point(m, [1, 2, 3]), [4, 5, 6]);
    near(mat4.point(m, [2, 2, 3]), [4, 5, 7]);
    near(mat4.point(m, [1, 3, 3]), [4, 6, 6]);
  });

  it('leaves an arm alone that is where it should be', () => {
    for (const m of limb(arm, mat4.identity(), arm[2])) m.forEach((x, i) => expect(x).toBeCloseTo(i % 5 ? 0 : 1, 4));
  });

  it('reaches a place without changing the length of either half, and stays in one piece', () => {
    const goal: Vec3 = [0.05, 1.3, -0.35];
    const [upper, lower] = limb(arm, mat4.identity(), goal);
    near(mat4.point(lower, arm[2]), goal);
    near(mat4.point(upper, arm[0]), arm[0]);
    near(mat4.point(upper, arm[1]), mat4.point(lower, arm[1]));
    expect(v3.dist(mat4.point(upper, arm[1]), arm[0])).toBeCloseTo(v3.dist(arm[0], arm[1]), 5);
  });

  it('stretches towards what is out of reach', () => {
    const [, lower] = limb(arm, mat4.identity(), [0.2, 1.4, -5]);
    const wrist = mat4.point(lower, arm[2]);
    expect(wrist[2]).toBeLessThan(-0.5);
    expect(wrist.every(Number.isFinite)).toBe(true);
  });

  it('tells how far a hand has turned about the arm', () => {
    const along: Vec3 = [0.1, -0.2, -1];
    expect(twistOf(mat4.identity(), about([0, 0, 0], along, 0.7), along)).toBeCloseTo(0.7, 4);
  });
});

describe('the driver', () => {
  it('is as built when nothing moves', () => {
    for (const m of posed(model, 'standing', still)) m.forEach((x, i) => expect(x).toBeCloseTo(i % 5 ? 0 : 1, 4));
  });

  it('keeps both feet on the ground while the weight shifts', () => {
    for (const time of [1, 4.4, 9]) {
      const m = posed(model, 'standing', { ...still, time, life: 1 });
      for (const s of ['L', 'R']) {
        const p = model.pivots[`foot${s}`]![0];
        near(mat4.point(m[index(`foot${s}`)]!, p), p);
        near(mat4.point(m[index(`shin${s}`)]!, p), p, 4);
      }
      expect(Math.hypot(...[12, 13, 14].map((i) => m[index('hips')]![i]!))).toBeLessThan(0.03);
    }
  });

  it('looks to the right when told to', () => {
    const m = posed(model, 'sitting', { ...still, look: [0.6, 0] })[index('head')]!;
    // Ahead is -z; turned to the right it points to +x.
    expect(-m[8]!).toBeGreaterThan(0.4);
  });

  it('puts the hands where they are wanted', () => {
    const p = model.pivots['handR']![1];
    const goal = about([0, 1.1, -0.4], [0, 0.35, 0.94], 0.5);
    const m = posed(model, 'sitting', { ...still, hands: { R: goal } });
    near(mat4.point(m[index('handR')]!, p), mat4.point(goal, p), 4);
    near(mat4.point(m[index('foreR')]!, p), mat4.point(goal, p), 4);
  });
});

describe('hands on the wheel', () => {
  it('go round with it a little way', () => {
    const h = new Hands();
    for (let i = 1; i <= 20; i++) h.step(1 / 60, i * 0.03);
    expect(h.round.L).toBeCloseTo(0.6, 5);
    expect(h.round.R).toBeCloseTo(0.6, 5);
  });

  it('let go one after the other on a long turn, and never both', () => {
    const h = new Hands();
    let let_go = 0;
    for (let i = 1; i <= 240; i++) {
      h.step(1 / 60, i * 0.03);
      expect(h.off.L > 0 && h.off.R > 0).toBe(false);
      for (const s of ['L', 'R'] as const) expect(Math.abs(h.round[s])).toBeLessThanOrEqual(1.75);
      if (h.off.L > 0 || h.off.R > 0) let_go++;
    }
    expect(let_go).toBeGreaterThan(20);
  });

  it('come home once the wheel is straight again', () => {
    const h = new Hands();
    for (let i = 1; i <= 120; i++) h.step(1 / 60, i * 0.03);
    for (let i = 120; i >= 0; i--) h.step(1 / 60, i * 0.03);
    for (let i = 0; i < 120; i++) h.step(1 / 60, 0);
    expect(Math.abs(h.round.L)).toBeLessThan(0.21);
    expect(Math.abs(h.round.R)).toBeLessThan(0.21);
  });
});
