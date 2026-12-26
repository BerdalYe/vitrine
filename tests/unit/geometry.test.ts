import { describe, expect, it } from 'vitest';
import { buildMeshBvh } from '../../src/scene/bvh';
import { lathe, merge, plane, roundedBox, sphere, torus, transform, volume, type Geometry } from '../../src/scene/geometry';
import { mat4, quat } from '../../src/math/mat';
import { rng } from '../../src/math/rng';
import { openEdges } from './mesh';
import { v3, type Vec3 } from '../../src/math/vec';

function hit(g: Geometry, tri: number, idx: Uint32Array, o: Vec3, d: Vec3): number {
  const at = (i: number): Vec3 => [g.positions[i * 3]!, g.positions[i * 3 + 1]!, g.positions[i * 3 + 2]!];
  const a = at(idx[tri * 3]!);
  const e1 = v3.sub(at(idx[tri * 3 + 1]!), a);
  const e2 = v3.sub(at(idx[tri * 3 + 2]!), a);
  const p = v3.cross(d, e2);
  const det = v3.dot(e1, p);
  if (Math.abs(det) < 1e-12) return Infinity;
  const s = v3.sub(o, a);
  const u = v3.dot(s, p) / det;
  const q = v3.cross(s, e1);
  const v = v3.dot(d, q) / det;
  const t = v3.dot(e2, q) / det;
  return u >= 0 && v >= 0 && u + v <= 1 && t > 0 ? t : Infinity;
}

describe('generators', () => {
  it.each([
    ['roundedBox', roundedBox([2, 1, 0.5], 0.05), 2 * 1 * 0.5, 0.02],
    ['sphere', sphere(1, 96), (4 / 3) * Math.PI, 0.01],
    ['torus', torus(1, 0.3), 2 * Math.PI ** 2 * 0.09, 0.01],
    ['lathe cylinder', lathe([[0, 0], [1, 0], [1, 2], [0, 2]]), 2 * Math.PI, 0.01],
  ] as [string, Geometry, number, number][])('%s is closed, faces outward and has the right volume', (_n, g, vol, tol) => {
    expect(openEdges(g)).toBe(0);
    expect(Math.abs(volume(g) / vol - 1)).toBeLessThan(tol);
    for (let i = 0; i < g.normals.length; i += 3)
      expect(Math.hypot(g.normals[i]!, g.normals[i + 1]!, g.normals[i + 2]!)).toBeCloseTo(1, 4);
  });
  it('plane faces up', () => {
    const g = plane(1, 1);
    const at = (i: number): Vec3 => [g.positions[i * 3]!, g.positions[i * 3 + 1]!, g.positions[i * 3 + 2]!];
    const [a, b, c] = [at(g.indices[0]!), at(g.indices[1]!), at(g.indices[2]!)];
    expect(v3.cross(v3.sub(b, a), v3.sub(c, a))[1]).toBeGreaterThan(0);
  });
});

describe('BVH', () => {
  const soup = merge([
    sphere(1, 32),
    transform(roundedBox([1, 2, 1], 0.1), mat4.compose([2, 0.5, 0], quat.axisAngle([0, 1, 1], 0.7))),
    transform(plane(10, 10, 3), mat4.compose([0, -1, 0], quat.identity())),
  ]);
  const { tree, indices } = buildMeshBvh(soup);

  it('puts every triangle in exactly one leaf', () => {
    const seen = new Uint8Array(indices.length / 3);
    const stack = [0];
    while (stack.length) {
      const n = stack.pop()!;
      const [left, count] = [tree.links[n * 2]!, tree.links[n * 2 + 1]!];
      if (count) for (let i = 0; i < count; i++) seen[left + i]!++;
      else stack.push(left, left + 1);
    }
    expect(seen.every((s) => s === 1)).toBe(true);
    expect([...tree.order].sort((a, b) => a - b).every((v, i) => v === i)).toBe(true);
  });

  it('finds the same closest hit as testing every triangle', () => {
    const r = rng(7);
    let hits = 0;
    for (let k = 0; k < 500; k++) {
      const o: Vec3 = [r() * 8 - 4, r() * 5 - 1, r() * 8 - 4];
      const d = v3.norm([r() * 2 - 1, r() * 2 - 1, r() * 2 - 1]);
      let brute = Infinity;
      for (let t = 0; t < indices.length / 3; t++) brute = Math.min(brute, hit(soup, t, indices, o, d));
      let best = Infinity;
      const stack = [0];
      while (stack.length) {
        const n = stack.pop()!;
        let t0 = 0;
        let t1 = best;
        for (let a = 0; a < 3; a++) {
          const lo = (tree.bounds[n * 6 + a]! - o[a]!) / d[a]!;
          const hi = (tree.bounds[n * 6 + 3 + a]! - o[a]!) / d[a]!;
          t0 = Math.max(t0, Math.min(lo, hi) - 1e-5);
          t1 = Math.min(t1, Math.max(lo, hi) + 1e-5);
        }
        if (t0 > t1) continue;
        const [left, count] = [tree.links[n * 2]!, tree.links[n * 2 + 1]!];
        if (count) for (let i = 0; i < count; i++) best = Math.min(best, hit(soup, left + i, indices, o, d));
        else stack.push(left, left + 1);
      }
      if (brute < Infinity) hits++;
      expect(best).toBe(brute);
    }
    expect(hits).toBeGreaterThan(100);
  });
});
