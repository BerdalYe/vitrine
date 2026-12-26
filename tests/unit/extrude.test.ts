import { describe, expect, it } from 'vitest';
import { circle, extrude, type Point } from '../../src/scene/extrude';
import { volume } from '../../src/scene/geometry';
import { openEdges } from './mesh';

const square = (s: number, x = 0, z = 0): Point[] => [[x - s, z - s], [x + s, z - s], [x + s, z + s], [x - s, z + s]];
const outward = (g: ReturnType<typeof extrude>) => {
  // Every triangle must face the way its normals say.
  let bad = 0;
  for (let t = 0; t < g.indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => { const i = g.indices[t + k]! * 3; return [g.positions[i]!, g.positions[i + 1]!, g.positions[i + 2]!]; }) as [number[], number[], number[]];
    const [u, v] = [b.map((x, i) => x - a[i]!), c.map((x, i) => x - a[i]!)];
    const n = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
    const i = g.indices[t]! * 3;
    if (n[0]! * g.normals[i]! + n[1]! * g.normals[i + 1]! + n[2]! * g.normals[i + 2]! < -1e-9) bad++;
  }
  return bad;
};
describe('extrude', () => {
  it('fills a square, whichever way its outline runs', () => {
    for (const l of [square(1), [...square(1)].reverse()]) {
      const g = extrude(l, { depth: 0.5 });
      expect(volume(g)).toBeCloseTo(2, 5);
      expect([openEdges(g), outward(g)]).toEqual([0, 0]);
    }
  });
  it('leaves holes open', () => {
    const g = extrude(square(2), { depth: 1, holes: [square(0.5, -1, 0.2), square(0.5, 1, -0.3), square(0.2, 0, 1.4)] });
    expect(volume(g)).toBeCloseTo(16 - 2 - 0.16, 5);
    expect([openEdges(g), outward(g)]).toEqual([0, 0]);
  });
  it('closes a toothed wheel with cut edges and five windows', () => {
    const teeth = 72;
    const rim = Array.from({ length: teeth * 4 }, (_, i): Point => { const a = ((i + 0.5) / (teeth * 4)) * Math.PI * 2; const r = i % 4 < 2 ? 1.04 : 0.97; return [r * Math.cos(a), r * Math.sin(a)]; });
    const holes = [0, 1, 2, 3, 4].map((k) => circle(0.22, 24, 0.55 * Math.cos(k * 1.2566), 0.55 * Math.sin(k * 1.2566)));
    const g = extrude(rim, { depth: 0.08, bevel: 0.006, holes });
    expect(volume(g)).toBeGreaterThan(0.17);
    expect(volume(g)).toBeLessThan(0.215);
    expect([openEdges(g), outward(g)]).toEqual([0, 0]);
  });
});
