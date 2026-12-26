import { afterEach, describe, expect, it, vi } from 'vitest';
import { OUTDOOR } from '../../src/outdoor/quality';
import type { Level } from '../../src/render/quality';
import { Experience, type Drawable } from '../../src/web/experience';

// Runs the real page controller against devices that exist only as numbers, by a clock that exists only here.
let speed = 0;
let queue: { onSubmittedWorkDone(): Promise<void> };
vi.mock('../../src/core/gpu', () => ({
  UnsupportedError: class extends Error {},
  createGPU: async () => ({ device: { queue: { onSubmittedWorkDone: () => queue.onSubmittedWorkDone() } }, lost: new Promise(() => {}) }),
}));
vi.mock('../../src/web/governor', async (original) => ({ ...(await original<typeof import('../../src/web/governor')>()), benchmark: async () => speed }));

interface Device {
  /** How often it could do the work of a mid-range Android phone in the same time. */
  power: number;
  hand: boolean;
  size: [number, number];
  ratio: number;
  refresh: number;
  /** Share of its speed that is left once it is warm, after 40 s. */
  warm?: number;
}
/**
 * Milliseconds that a frame of the night drive takes on that phone: a fixed part, one for each million dots on the screen, and
 * one for each million dots drawn, upright and wide (a wide picture shows more forest and less sky).
 * Measured with tools/profile.mjs on a slow machine; the blocks page, 14.5 ms on a real phone, gives the factor (212).
 */
const COST: Record<Level, [number, number, number, number]> = {
  low: [0.5, 3.0, 25, 35], medium: [2.6, 3.6, 17, 28], high: [6.7, 4.5, 30, 42.5], ultra: [31, 5, 42, 60],
};

afterEach(() => vi.unstubAllGlobals());

async function drive(d: Device, seconds: number) {
  let now = 1000;
  let free = 0;
  const jobs: { at: number; run: () => void }[] = [];
  const wait = (ms: number) => new Promise<void>((r) => jobs.push({ at: now + ms, run: r }));
  let ticks: ((t: number) => void)[] = [];
  const box = new Map<string, string>();
  vi.stubGlobal('performance', { now: () => now });
  vi.stubGlobal('requestAnimationFrame', (f: (t: number) => void) => ticks.push(f));
  vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('coarse') && d.hand }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('localStorage', { getItem: (k: string) => box.get(k) ?? null, setItem: (k: string, v: string) => box.set(k, v) });
  vi.stubGlobal('screen', { width: d.size[0], height: d.size[1] });
  vi.stubGlobal('devicePixelRatio', d.ratio);
  vi.stubGlobal('document', { hidden: false });
  const canvas = { clientWidth: d.size[0], clientHeight: d.size[1], width: 0, height: 0 } as HTMLCanvasElement;

  let level: Level = 'low';
  let hitch = 0;
  let finish = 0;
  const shown: number[] = [];
  const cost = (q: (typeof OUTDOOR)[Level], dynamic: number) => {
    const [fixed, screen, upright, wide] = COST[level];
    const million = (canvas.width * canvas.height) / 1e6;
    const room = Math.max(q.scale, Math.sqrt(q.maxPixels / (canvas.width * canvas.height)));
    const scale = Math.min(room, Math.max(q.scale * dynamic, q.minScale));
    const heat = now > 41_000 ? (d.warm ?? 1) : 1;
    return (fixed + screen * million + (d.hand ? upright : wide) * million * scale * scale) / d.power / heat * (0.96 + 0.08 * Math.random());
  };
  queue = { onSubmittedWorkDone: () => wait(finish - now) };
  const page = new Experience<Drawable>({
    canvas, onFallback: (why) => { throw new Error(why); }, climb: { most: 'ultra', handheld: 'medium' }, remember: 'x',
    create: async (gpu, first) => {
      level = first;
      const engine = {
        gpu, quality: OUTDOOR[first], dynamicScale: 1, refinement: 0, traceBudget: 1, setTraceBudget() {}, destroy() {},
        async setLevel(l: Level) { await wait(400); level = l; engine.quality = OUTDOOR[l]; hitch = 40; },
        render() {
          free = finish = Math.max(now, free) + cost(engine.quality, engine.dynamicScale) + hitch;
          hitch = 0;
          // It is seen from the next refresh on.
          shown.push(Math.ceil((finish - 1000) / d.refresh - 1e-6));
        },
      };
      stage = engine;
      return { engine, update() {} };
    },
  });
  let stage: { dynamicScale: number } | null = null;
  const settle = () => new Promise((r) => setImmediate(r));
  await settle();
  for (let i = 1; i * d.refresh < seconds * 1000; i++) {
    const at = 1000 + i * d.refresh;
    for (;;) {
      jobs.sort((a, b) => a.at - b.at);
      if (!jobs.length || jobs[0]!.at > at) break;
      now = Math.max(now, jobs[0]!.at);
      jobs.shift()!.run();
      await settle();
    }
    now = at;
    const due = ticks;
    ticks = [];
    for (const f of due) f(now);
    await settle();
  }
  const seen = [...new Set(shown)];
  /** Pictures per second and the share of them that came at the usual beat. */
  const look = (from: number, to: number) => {
    const part = seen.filter((s) => s * d.refresh >= from * 1000 && s * d.refresh < to * 1000);
    const gaps = part.slice(1).map((s, i) => s - part[i]!);
    const usual = [...gaps].sort((a, b) => a - b)[gaps.length >> 1]!;
    return { rate: (gaps.length * 1000) / (gaps.reduce((a, b) => a + b, 0) * d.refresh), even: gaps.filter((g) => g === usual).length / gaps.length };
  };
  const slow = seen.slice(1).map((s, i) => [s, s - seen[i]!] as const).filter(([, g]) => g * d.refresh > 26).map(([s]) => (s * d.refresh) / 1000).filter((t) => t < 40);
  page.destroy();
  return { level, scale: stage!.dynamicScale, look, lastSlow: slow.at(-1) ?? 0, slowOnes: slow.length };
}

const PHONE = { hand: true, size: [401, 775] as [number, number], ratio: 2.7 };
const PC = { hand: false, size: [1920, 1080] as [number, number], ratio: 1 };
const DEVICES: Record<string, Device> = {
  'very weak phone': { ...PHONE, power: 0.27, refresh: 16.667 },
  'very weak phone, 120 Hz': { ...PHONE, power: 0.27, refresh: 8.333 },
  'weak phone': { ...PHONE, power: 0.5, refresh: 16.667 },
  'mid-range phone': { ...PHONE, power: 1, refresh: 16.667, warm: 0.65 },
  'mid-range phone, 120 Hz': { ...PHONE, power: 1, refresh: 8.333, warm: 0.65 },
  'good phone, 120 Hz': { ...PHONE, power: 2.5, refresh: 8.333, warm: 0.65 },
  'office laptop': { ...PC, power: 2.5, refresh: 16.667 },
  'gaming laptop, 144 Hz': { ...PC, power: 12, refresh: 6.944 },
  'gaming PC, 144 Hz': { ...PC, power: 30, refresh: 6.944 },
  'gaming PC, 1440p': { hand: false, size: [2560, 1440], ratio: 1, power: 30, refresh: 16.667 },
  'top PC, 4K, 144 Hz': { hand: false, size: [2560, 1440], ratio: 1.5, power: 60, refresh: 6.944 },
  'top PC, 165 Hz': { ...PC, power: 60, refresh: 6.06 },
};

describe('left to itself the drive runs smoothly on', () => {
  for (const [name, d] of Object.entries(DEVICES)) {
    it(name, async () => {
      speed = 700 * d.power;
      const r = await drive(d, 80);
      const [cold, warm] = [r.look(12, 40), r.look(50, 80)];
      if (process.env.SHOW) console.info(`${name.padEnd(26)} ${r.level.padEnd(7)} x${r.scale.toFixed(2)}  ${cold.rate.toFixed(0)} fps ${(cold.even * 100).toFixed(1)}% even, warm ${warm.rate.toFixed(0)} fps ${(warm.even * 100).toFixed(1)}%  slow frames ${r.slowOnes}, last at ${r.lastSlow.toFixed(1)} s`);
      for (const part of [cold, warm]) {
        // What cannot do 60 runs at a steady 30 or 40.
        expect(part.rate).toBeGreaterThan(d.power < 0.3 ? 29 : 57);
        expect(part.even).toBeGreaterThan(0.97);
      }
    }, 60_000);
  }
});
