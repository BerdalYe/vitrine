import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Compute } from '../../src/core/pass';
import type { Vec3 } from '../../src/math/vec';
import { mat4 } from '../../src/math/mat';
import { gust, veer } from '../../src/outdoor/gusts';
import { awakeTiles, Plume, plumeShape, TILE, type PlumeAir, type PlumePasses } from '../../src/outdoor/plume';

beforeAll(() => {
  vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 1, STORAGE_BINDING: 2 });
  vi.stubGlobal('GPUBufferUsage', { STORAGE: 1, COPY_DST: 2, UNIFORM: 4 });
});

/** A graphics chip that only remembers what it was sent. */
function chip() {
  const sent: { to: string; data: Float32Array }[] = [];
  const ran: string[] = [];
  const thing = (d: { label: string }) => ({ label: d.label, destroy: () => {} });
  const device = {
    createTexture: thing, createBuffer: thing,
    queue: { writeBuffer: (b: { label: string }, _at: number, data: Float32Array, from = 0, n = data.length) => sent.push({ to: b.label, data: data.slice(from, from + n) }) },
  } as unknown as GPUDevice;
  const kernel = (name: string) => ({ dispatch: (_p: unknown, _r: unknown, x: number, y: number, z: number) => ran.push(`${name} ${x} ${y} ${z}`) }) as unknown as Compute;
  const passes: PlumePasses = { rest: kernel('rest'), wake: kernel('wake'), roof: [kernel('roof'), kernel('spread')], move: kernel('move'), gather: kernel('gather'), settle: [kernel('even'), kernel('odd')], steer: kernel('steer'), light: kernel('light') };
  const encoder = { beginComputePass: () => ({ end: () => {} }) } as unknown as GPUCommandEncoder;
  return { sent, ran, device, passes, encoder };
}
const air = (at: Vec3, wind: Vec3 = [0, 0, 0]): PlumeAir => ({ wind, at, body: at, carV: [0, 0, 0], car: mat4.identity(), tail: [0, 0, 0, 0], time: 0, height: {} as GPUTexture, hull: {} as GPUTexture, ground: () => 5 });
const none = {} as never;

describe('snow dust as moving air', () => {
  it('rests while there is nothing in it', () => {
    const c = chip();
    const p = new Plume(c.device, plumeShape(64));
    p.step(c.encoder, c.passes, none, none, 0.02, air([0, 5, 0]));
    expect(p.live).toBe(false);
    expect(c.ran).toEqual([]);
  });

  it('keeps the amount of dust, however long the line it is spread along', () => {
    const c = chip();
    const p = new Plume(c.device, plumeShape(128));
    p.step(c.encoder, c.passes, none, none, 0.02, air([0, 5, 0]));
    expect(p.blow({ from: [0, 5, 0], r: 0.5, v: [0, 0, 0], much: 2 })).toBe(true);
    p.blow({ from: [0, 5, 0], to: [3, 5, 0], r: 0.5, v: [0, 0, 0], much: 2 });
    p.step(c.encoder, c.passes, none, none, 0.02, air([0, 5, 0]));
    const d = c.sent.find((s) => s.to === 'blows')!.data;
    // What a round cloud with soft edges holds, and one drawn out along a line.
    expect(d[7]! * Math.PI ** 1.5 * 0.5 ** 3).toBeCloseTo(2, 4);
    expect(d[19]! * (Math.PI ** 1.5 * 0.5 ** 3 + Math.PI * 0.5 ** 2 * 3)).toBeCloseTo(2, 4);
  });

  it('looks for dust only where some can be, and forgets it in the end', () => {
    const c = chip();
    const p = new Plume(c.device, plumeShape(96));
    p.step(c.encoder, c.passes, none, none, 0.02, air([0, 5, 0]));
    p.blow({ from: [2, 5.3, 1], r: 0.4, v: [8, 2, 0], much: 1 });
    for (let i = 0; i < 50; i++) p.step(c.encoder, c.passes, none, none, 0.02, air([0, 5, 0], [0, 0, 3]));
    expect(p.live).toBe(true);
    // Thrown to the right, carried backwards by the wind.
    expect(p.hi[0]).toBeGreaterThan(6);
    expect(p.lo[0]).toBeGreaterThan(-2);
    expect(p.hi[2]).toBeGreaterThan(3);
    expect(p.lo[1]).toBeLessThan(5.1);
    expect(p.hi[1]).toBeLessThan(5 + 24 * 0.18 + 0.01);
    for (let i = 0; i < 500; i++) p.step(c.encoder, c.passes, none, none, 0.02, air([0, 5, 0]));
    expect(p.live).toBe(false);
  });

  it('goes along with the car in whole pairs of cells, and starts clean after a rest', () => {
    const c = chip();
    const shape = plumeShape(64);
    const p = new Plume(c.device, shape);
    const lows: number[][] = [];
    for (let i = 0; i < 40; i++) {
      p.blow({ from: [i * 0.37, 5, 0], r: 0.4, v: [0, 0, 0], much: 1 });
      p.step(c.encoder, c.passes, none, none, 0.02, air([i * 0.37, 5, 0]));
      lows.push([...c.sent.filter((s) => s.to === 'plume').at(-1)!.data.slice(0, 4)]);
    }
    for (const [x] of lows) expect(Math.abs(x! / (2 * shape.cell) - Math.round(x! / (2 * shape.cell)))).toBeLessThan(1e-4);
    // At first nothing stored counts; from then on each frame knows where the last one lay.
    expect(Math.abs(lows[0]![2]! - lows[0]![0]!)).toBeGreaterThan(1000);
    for (let i = 1; i < 40; i++) expect(lows[i]![2]).toBe(lows[i - 1]![0]);
  });

  it('comes in sizes that fit the groups it is worked out in', () => {
    for (const n of [64, 96, 128, 160]) for (const k of [plumeShape(n).n / 8, plumeShape(n).tall / 8]) expect(Number.isInteger(k)).toBe(true);
  });

  it('is worked out around everything that may be dusty, wherever the block lies, and nowhere else', () => {
    let seed = 5;
    const roll = (n: number) => (seed = (seed * 16807) % 2147483647) % n;
    for (const n of [48, 64, 96, 128, 160]) {
      const m = n / TILE;
      for (let turn = 0; turn < 40; turn++) {
        const cell = 0.3;
        const first: [number, number] = [2 * (roll(400) - 200), 2 * (roll(400) - 200)];
        const from = [first[0] + roll(n + 40) - 20, first[1] + roll(n + 40) - 20] as const;
        const size = [roll(20), roll(20)] as const;
        const box = { lo: [from[0] * cell, 0, from[1] * cell] as Vec3, hi: [(from[0] + size[0]) * cell, 1, (from[1] + size[1]) * cell] as Vec3 };
        const awake = awakeTiles([box], first, n, cell);
        let near = 0;
        for (let z = first[1]; z < first[1] + n; z++)
          for (let x = first[0]; x < first[0] + n; x++) {
            const away = Math.max(from[0] - x, x - from[0] - size[0], from[1] - z, z - from[1] - size[1]);
            const tile = awake[(Math.floor(z / TILE) % m + m) % m * m + (Math.floor(x / TILE) % m + m) % m];
            // The air has four cells to calm down in before it comes to one that sleeps.
            if (away <= 4) expect(tile).toBe(1);
            if (away <= 4) near++;
          }
        if (!near) continue;
        const most = (k: 0 | 1) => Math.ceil((size[k] + 12) / TILE) + 1;
        expect(awake.reduce((sum, v) => sum + v, 0)).toBeLessThanOrEqual(most(0) * most(1));
      }
    }
  });

  it('puts tiles to rest once, when nothing can be in them any more', () => {
    const c = chip();
    const p = new Plume(c.device, plumeShape(128));
    const step = () => {
      c.ran.length = 0;
      p.step(c.encoder, c.passes, none, none, 0.02, air([0, 5, 0]));
      const count = (name: string) => Number(c.ran.find((r) => r.startsWith(`${name} `))?.split(' ')[1] ?? 0) / 2;
      return { moved: count('move'), rested: count('rest'), steered: count('steer'), settled: count('even') * 2 };
    };
    p.blow({ from: [8, 5.3, 8], r: 0.4, v: [0, 0, 0], much: 1 });
    const one = step();
    // After a rest nothing that is stored counts: every tile that is not worked out is cleared.
    expect(one.moved + one.rested).toBe((128 / TILE) ** 2);
    expect(one.moved).toBeLessThan(40);
    expect(one.steered).toBe(one.moved);
    expect(one.settled).toBe(one.moved);
    expect(step().rested).toBe(0);
    // What must be awake may be.
    const sent = new Uint32Array(c.sent.filter((s) => s.to === 'plume').at(-1)!.data.buffer);
    for (let i = 0; i < 16; i++) expect(sent[76 + i]! & ~sent[60 + i]!).toBe(0);
    expect([...sent.slice(60, 76)].some((v) => v)).toBe(true);
  });

  it('never lets a gust throw about what is drawn into it, however long one has played', () => {
    const c = chip();
    const p = new Plume(c.device, plumeShape(64));
    const dt = 1 / 30;
    let before: number[] | null = null;
    let most = 0;
    for (let i = 0; i < 30 * 40; i++) {
      // Ten minutes in: where the wind has carried things must not depend on how it blows at this moment.
      const t = 600 + i * dt;
      const hard = 6 * gust(t);
      const wind: Vec3 = [hard * Math.cos(veer(t)), 0, hard * Math.sin(veer(t))];
      p.blow({ from: [0, 5, 0], r: 0.4, v: [0, 0, 0], much: 1 });
      p.step(c.encoder, c.passes, none, none, dt, { ...air([0, 5, 0], wind), time: t });
      const d = c.sent.filter((s) => s.to === 'plume').at(-1)!.data;
      const now = [...d.slice(48, 51)];
      // Metres since the last frame, against how fast the wind is.
      if (before) most = Math.max(most, Math.hypot(...now.map((v, k) => v - before![k]!)) / dt / (hard + 0.5));
      before = now;
      c.sent.length = 0;
    }
    expect(most).toBeGreaterThan(0.2);
    expect(most).toBeLessThan(1);
  });

  it('leaves to the puffs what has no room', () => {
    const c = chip();
    const p = new Plume(c.device, plumeShape(64));
    p.step(c.encoder, c.passes, none, none, 0.02, air([100, 5, 0]));
    expect(p.holds([100, 5, 0])).toBe(true);
    expect(p.holds([60, 5, 0])).toBe(false);
    for (let i = 0; i < 64; i++) expect(p.blow({ from: [100, 5, 0], r: 0.4, v: [0, 0, 0], much: 1 })).toBe(true);
    expect(p.blow({ from: [100, 5, 0], r: 0.4, v: [0, 0, 0], much: 1 })).toBe(false);
  });
});
