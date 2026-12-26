import { describe, expect, it } from 'vitest';
import { Camera } from '../../src/scene/camera';
import { budgetFor, chooseLevel, Climber, Governor, Pacer } from '../../src/web/governor';
import { Follow, progressAt, track } from '../../src/web/timeline';
import { wallMatrix } from '../../src/web/wall';

describe('track', () => {
  const t = track<number>([[0, 1], [1, 3], [2, 2]]);
  it('hits every key and holds past the ends', () => expect([-1, 0, 1, 2, 9].map(t)).toEqual([1, 1, 3, 2, 2]));
  it('eases between keys', () => expect(t(0.5)).toBeCloseTo(2));
  it('blends lists', () => expect(track<number[]>([[0, [0, 10]], [1, [10, 0]]])(0.5)).toEqual([5, 5]));
  it('refuses keys out of order', () => expect(() => track([[1, 0], [0, 1]])).toThrow());
});

describe('progressAt', () => {
  const tops = [0, 1000, 2500];
  it('rests at a section, travels, and arrives at the next', () => {
    expect(progressAt(0, tops)).toBe(0);
    expect(progressAt(150, tops)).toBe(0);
    expect(progressAt(500, tops)).toBeCloseTo(0.5);
    expect(progressAt(1000, tops)).toBe(1);
    expect(progressAt(9999, tops)).toBe(2);
  });
  it('never jumps or runs backwards', () => {
    let last = -1;
    for (let y = -50; y < 2600; y += 5) {
      const p = progressAt(y, tops);
      expect(p).toBeGreaterThanOrEqual(last);
      if (last >= 0) expect(p - last).toBeLessThan(0.02);
      last = p;
    }
  });
  it('copes with a page that has no layout yet', () => expect(progressAt(0, [0, 0, 0])).toBeGreaterThanOrEqual(0));
});

it('Follow arrives exactly, at any frame rate, without overshoot', () => {
  for (const dt of [1 / 144, 1 / 60, 1 / 20]) {
    const f = new Follow(0, 0.3);
    let top = 0;
    for (let t = 0; t < 4; t += dt) top = Math.max(top, f.update(1, dt));
    expect(f.value).toBe(1);
    expect(top).toBeLessThanOrEqual(1.0001);
  }
});

describe('wall text', () => {
  it('sits exactly where CSS put it when the camera is at rest and faces the wall', () => {
    const c = new Camera();
    c.position = [0, 1.5, 6];
    c.target = [0, 1.5, 0];
    c.focalLength = 35;
    const [w, h] = [1200, 800];
    const [tx, ty] = c.tan(w / h);
    const depth = 9;
    const x = 100, y = 200;
    const origin: [number, number, number] = [((x / w) * 2 - 1) * tx * depth, 1.5 + (1 - (y / h) * 2) * ty * depth, -3];
    const wall = { point: origin, right: [1, 0, 0] as [number, number, number], down: [0, -1, 0] as [number, number, number] };
    const m = wallMatrix(c.viewProj(w / h), origin, wall, (depth * 2 * tx) / w, w, h)!;
    const at = (px: number, py: number) => {
      const q = m[3]! * px + m[7]! * py + m[15]!;
      return [(m[0]! * px + m[4]! * py + m[12]!) / q, (m[1]! * px + m[5]! * py + m[13]!) / q];
    };
    expect(at(0, 0)[0]).toBeCloseTo(x, 1);
    expect(at(0, 0)[1]).toBeCloseTo(y, 1);
    expect(at(300, 120)[0]).toBeCloseTo(x + 300, 1);
    expect(at(300, 120)[1]).toBeCloseTo(y + 120, 1);
  });
  it('disappears behind the camera', () => {
    const c = new Camera();
    c.position = [0, 0, 0];
    c.target = [0, 0, -1];
    const wall = { point: [0, 0, 3] as [number, number, number], right: [1, 0, 0] as [number, number, number], down: [0, -1, 0] as [number, number, number] };
    expect(wallMatrix(c.viewProj(1), [0, 0, 3], wall, 0.01, 100, 100)).toBeNull();
  });
});

describe('Governor', () => {
  const engine = () => ({ dynamicScale: 1, quality: { scale: 1, minScale: 0.5 } });
  /** A device that needs `full` ms at full resolution. */
  const run = (full: number, frames: number, tooSlow = () => {}) => {
    const e = engine();
    const g = new Governor(e, 15, tooSlow);
    for (let i = 0; i < frames; i++) g.sample(full * e.dynamicScale ** 2);
    return { e, ms: full * e.dynamicScale ** 2 };
  };
  it('leaves a fast device alone', () => expect(run(8, 600).e.dynamicScale).toBe(1));
  it('settles a slow device within its budget', () => {
    const { e, ms } = run(30, 900);
    expect(ms).toBeLessThan(17);
    expect(e.dynamicScale).toBeGreaterThan(0.6);
  });
  it('does not hunt up and down', () => {
    const e = engine();
    const g = new Governor(e, 15);
    const seen = new Set<number>();
    for (let i = 0; i < 3000; i++) {
      g.sample(26 * e.dynamicScale ** 2);
      if (i > 1000) seen.add(e.dynamicScale);
    }
    expect(seen.size).toBe(1);
  });
  it('asks for a lower level only when resolution is exhausted', () => {
    let calls = 0;
    run(200, 600, () => calls++);
    expect(calls).toBeGreaterThan(0);
    calls = 0;
    run(25, 2000, () => calls++);
    expect(calls).toBe(0);
  });
  it('gives way at once under heavy load', () => {
    const e = engine();
    const g = new Governor(e, 15);
    for (let i = 0; i < 25; i++) g.sample(40 * e.dynamicScale ** 2);
    expect(40 * e.dynamicScale ** 2).toBeLessThan(18);
  });
  it('gives up a level whose lowest resolution is only just too slow', () => {
    // 0.45 of 0.67 is no round number: the scale must still count as the lowest.
    const e = { dynamicScale: 1, quality: { scale: 0.67, minScale: 0.45 } };
    let calls = 0;
    const g = new Governor(e, 15, () => calls++);
    for (let i = 0; i < 900; i++) g.sample(36 * e.dynamicScale ** 2);
    expect(calls).toBeGreaterThan(0);
  });
  it('stays clear of pictures that take exactly one refresh of a fast screen', () => {
    const e = { dynamicScale: 1, quality: { scale: 1, minScale: 0.5, maxScale: 1.4 } };
    const g = new Governor(e, 12.5);
    g.refresh = 6.94;
    for (let i = 0; i < 1500; i++) g.sample(5.6 * e.dynamicScale ** 2);
    expect(5.6 * e.dynamicScale ** 2).toBeLessThan(6.94 * 0.94);
  });
  it('ignores a stall such as a hidden tab', () => {
    const e = engine();
    const g = new Governor(e, 15);
    for (let i = 0; i < 100; i++) g.sample(i % 10 ? 8 : 5000);
    expect(e.dynamicScale).toBe(1);
  });
});

it('picks levels in order of speed and spares phones the heat', () => {
  expect([100, 700, 3000, 9000].map((g) => chooseLevel(g, false))).toEqual(['low', 'medium', 'high', 'ultra']);
  expect(chooseLevel(9000, true)).toBe('medium');
  expect(chooseLevel(100, true)).toBe('low');
});

describe('climbing', () => {
  const levels = ['low', 'medium', 'high', 'ultra'] as const;
  it('is offered once the chip has been idle for a while, and only then', () => {
    const e = { dynamicScale: 1, quality: { scale: 1, minScale: 0.5 } };
    const shares: number[] = [];
    const g = new Governor(e, 15, () => {}, (s) => shares.push(s));
    for (let i = 0; i < 149; i++) g.sample(5);
    expect(shares).toEqual([]);
    g.sample(5);
    expect(shares).toHaveLength(1);
    expect(shares[0]).toBeCloseTo(1 / 3);
    for (let i = 0; i < 600; i++) g.sample(11);
    expect(shares).toHaveLength(1);
  });
  it('goes one step at a time and stops at the top', () => {
    const c = new Climber(levels);
    expect(c.up('medium', 0.3)).toBe('high');
    expect(c.up('high', 0.4)).toBeNull();
    expect(c.up('high', 0.3)).toBe('ultra');
    expect(c.up('ultra', 0.1)).toBeNull();
    expect(new Climber(levels.slice(0, 3)).up('high', 0.1)).toBeNull();
    expect(new Climber([]).up('low', 0.1)).toBeNull();
  });
  it('steps back when the new level is too much, and does not try it again', () => {
    const c = new Climber(levels);
    c.began('high', 0);
    expect(c.fails(0.7, 1000)).toBe(false);
    expect(c.fails(1, 3000)).toBe(false);
    expect(c.fails(0.7, 4000)).toBe(true);
    expect(c.up('medium', 0.1)).toBeNull();
  });
  it('trusts a level that has held for some time', () => {
    const c = new Climber(levels);
    c.began('high', 0);
    expect(c.fails(1, 13_000)).toBe(false);
    expect(c.fails(0.7, 14_000)).toBe(false);
  });
  it('spends what is left on more dots, and gives them back first', () => {
    const e = { dynamicScale: 1, quality: { scale: 1, minScale: 0.6, maxScale: 1.4 } };
    let full = 3;
    const g = new Governor(e, 15);
    const run = (n: number) => { for (let i = 0; i < n; i++) g.sample(full * e.dynamicScale ** 2); };
    run(1500);
    expect(e.dynamicScale).toBeCloseTo(1.4);
    full = 9;
    run(600);
    expect(e.dynamicScale).toBeLessThanOrEqual(1.15);
    expect(e.dynamicScale).toBeGreaterThanOrEqual(1);
  });
});

it('gives a frame a whole number of screen refreshes', () => {
  expect(budgetFor(16.67)).toBeCloseTo(15);
  expect(budgetFor(6.94)).toBeCloseTo(12.5, 1);
  expect(budgetFor(8.33)).toBeCloseTo(15, 1);
  expect(budgetFor(11.1)).toBeCloseTo(10, 1);
  expect(budgetFor(4.17)).toBeCloseTo(15, 1);
});

describe('pacing', () => {
  /** Refreshes of the screen at which a picture is drawn. */
  const run = (p: Pacer, refresh: number, count: number, cost = 0, best = false, from = 0) => {
    const drawn: number[] = [];
    for (let i = 0; i < count; i++) {
      if (!p.tick(from + i * refresh)) continue;
      drawn.push(i);
      if (cost) p.cost(cost, best);
    }
    return drawn;
  };
  const gaps = (a: number[]) => [...new Set(a.slice(1).map((x, i) => x - a[i]!))];

  it('draws at every refresh of an ordinary screen', () => expect(gaps(run(new Pacer(), 16.667, 300))).toEqual([1]));
  it('draws at every second refresh of a fast one, never now and then', () => {
    for (const refresh of [8.333, 6.944]) {
      const p = new Pacer();
      run(p, refresh, 100);
      expect(gaps(run(p, refresh, 400, 9, true, 100 * refresh))).toEqual([2]);
    }
  });
  it('gives a strong chip on a fast screen every refresh, unless told to stay steady', () => {
    const fast = new Pacer();
    run(fast, 6.944, 900, 3, true);
    expect(fast.stride).toBe(1);
    expect(fast.budget).toBeCloseTo(6.25, 1);
    const phone = new Pacer(true);
    run(phone, 8.333, 900, 3, true);
    expect(phone.stride).toBe(2);
  });
  it('goes back when that does not last, and then waits longer before trying again', () => {
    const p = new Pacer();
    run(p, 6.944, 900, 3, true);
    run(p, 6.944, 60, 6.5, true, 900 * 6.944);
    expect(p.stride).toBe(2);
    run(p, 6.944, 900, 3, true, 960 * 6.944);
    expect(p.stride).toBe(2);
  });
  it('keeps the beat when refreshes go missing', () => {
    const p = new Pacer();
    run(p, 8.333, 100);
    const at = 100 * 8.333;
    const first = p.tick(at);
    // Two refreshes later, whichever of them came through.
    expect(p.tick(at + 2 * 8.333)).toBe(first);
    expect(p.tick(at + 3 * 8.333)).toBe(!first);
  });
  it('offers a steady 40 or 30 where 60 is too much', () => {
    const p = new Pacer(true);
    run(p, 8.333, 100);
    expect([p.slower(), p.budget, p.slow]).toEqual([true, expect.closeTo(22.5, 1), true]);
    expect([p.slower(), p.budget]).toEqual([true, expect.closeTo(30, 1)]);
    expect([p.slower(), p.stride]).toEqual([false, 4]);
    p.usual();
    expect([p.stride, p.slow]).toEqual([2, false]);
  });
  it('follows a screen that changes its rate', () => {
    const p = new Pacer();
    run(p, 16.667, 100);
    expect(p.stride).toBe(1);
    run(p, 8.333, 200, 0, false, 100 * 16.667);
    expect(p.stride).toBe(2);
  });
});
