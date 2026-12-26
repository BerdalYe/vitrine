import { describe, expect, it, vi } from 'vitest';
import { Grains } from '../../src/outdoor/grains';

vi.stubGlobal('GPUBufferUsage', { STORAGE: 1, COPY_DST: 2, UNIFORM: 4 });

describe('thrown snow', () => {
  it('draws every grain that may still fly, each once and in the order of the ring, and no more than it must', () => {
    const max = 3000;
    const sent: { head: number; fresh: number }[] = [];
    const device = {
      createBuffer: () => ({ destroy: () => {} }),
      queue: { writeBuffer: (_: unknown, __: number, data: ArrayBuffer | Float32Array) => {
        if (data instanceof ArrayBuffer) sent.push({ head: new Uint32Array(data)[1]!, fresh: new Uint32Array(data)[2]! });
      } },
    } as unknown as GPUDevice;
    const g = new Grains(device, max);
    const pass = { run: () => {} } as never;
    const car = { hull: null, smp: null, inverse: new Float32Array(16), velocity: [0, 0, 0] } as never;
    const left = new Float32Array(max);
    let [most, wraps, empty] = [0, 0, 0];
    for (let i = 0; i < 1500; i++) {
      const dt = 0.008 + 0.012 * ((i * 7) % 5) / 5;
      // Throws hard, then a little, then not at all; now and then something that lives long.
      const count = i % 500 < 120 ? 90 : i % 500 < 200 ? 12 : 0;
      const life = i % 500 === 150 ? 2.2 : 0.7;
      if (count) g.add({ at: [0, 0, 0], v: [0, 0, 0], count, spread: [0, 0, 0], scatter: [0, 0, 0], size: 0.01, life });
      const before = sent.length;
      g.step({} as never, pass, dt, [0, 0, 0], null as never, 0, car);
      if (sent.length > before) {
        const { head, fresh } = sent.at(-1)!;
        for (let k = 0; k < max; k++) if ((k + max - head) % max < fresh) left[k] = life; else left[k]! -= dt;
      }
      const seen = g.alive.flatMap((r) => Array.from({ length: r.count }, (_, k) => r.first + k));
      expect(seen.every((k, j) => k >= 0 && k < max && (j === 0 || k > seen[j - 1]!))).toBe(true);
      const drawn = new Set(seen);
      if (g.flying) left.forEach((l, k) => l > 0 && expect(drawn.has(k)).toBe(true));
      most = Math.max(most, seen.length);
      wraps += g.alive.length > 1 ? 1 : 0;
      empty += seen.length < max / 20 ? 1 : 0;
    }
    expect(most).toBeGreaterThan(max / 3);
    expect(wraps).toBeGreaterThan(5);
    expect(empty).toBeGreaterThan(20);
  });
});
