import { expect, it } from 'vitest';
import { fractureSlab, shardAt } from '../../src/scene/fracture';
import { roundedBox, volume } from '../../src/scene/geometry';
import { openEdges } from './mesh';

const size: [number, number, number] = [1.2, 2.1, 0.28];
const shards = fractureSlab({ size, bevel: 0.012, count: 40, impact: [0.1, 0.3, 0.14], seed: 3 });

it('keeps every piece', () => expect(shards.length).toBe(40));

it('pieces together weigh what the slab did', () => {
  const total = shards.reduce((s, x) => s + volume(x.geometry), 0);
  expect(Math.abs(total / volume(roundedBox(size, 0.012)) - 1)).toBeLessThan(0.01);
});

it('every piece is closed', () => {
  for (const s of shards) expect(openEdges(s.geometry)).toBe(0);
});

it('every piece has real volume and finds its own site', () => {
  shards.forEach((s, i) => {
    expect(volume(s.geometry)).toBeGreaterThan(0);
    expect(shardAt(shards, s.site)).toBe(i);
  });
});

it('stays small enough to download as code, not as a model', () => {
  const tris = shards.reduce((s, x) => s + x.geometry.indices.length / 3, 0);
  expect(tris).toBeLessThan(90_000);
});
