import { describe, expect, it } from 'vitest';
import { quat } from '../../src/math/mat';
import { rng } from '../../src/math/rng';
import { v3, type Vec3 } from '../../src/math/vec';
import { block, cylinder, hull, World, type Shape } from '../../src/physics';
import type { Collider } from '../../src/physics/body';
import { collide, Touch, type Hint } from '../../src/physics/collide';

const r = rng(5);
const u = () => r() * 2 - 1;
const SHAPES: Shape[] = [
  block([0.4, 0.8, 0.3]), block([1.2, 0.2, 0.4]), cylinder(0.144, 0.8), cylinder(0.28, 0.2, 28),
  hull([-0.4, -0.2, -0.2, 0.4, -0.2, -0.2, 0, 0.2, -0.2, -0.4, -0.2, 0.2, 0.4, -0.2, 0.2, 0, 0.2, 0.2]),
  hull(Array.from({ length: 60 }, () => u() * 0.3)),
];
/** Two of the shapes, a little apart or a little inside each other. Every third pair stands square, as stacked things do. */
function pair(w: World, n: number): [Collider, Collider] {
  const make = (shape: Shape, at: Vec3) =>
    w.add({ shape, position: at, rotation: n % 3 ? quat.axisAngle(v3.norm([u(), u(), u() + 1e-3]), u() * 3) : quat.axisAngle([0, 1, 0], u() * 3) }).colliders[0]!;
  const k = n % SHAPES.length ** 2;
  return [make(SHAPES[Math.floor(k / SHAPES.length)]!, [0, 0, 0]), make(SHAPES[k % SHAPES.length]!, [u() * 0.6, u() * 0.6, u() * 0.6])];
}
/** Widest gap between two solids along any face or any pair of edges, tried one by one. Negative when they overlap. */
function widest(a: Collider, b: Collider): number {
  const corners = (c: Collider) => Array.from({ length: c.wv.length / 3 }, (_, i): Vec3 => [c.wv[i * 3]!, c.wv[i * 3 + 1]!, c.wv[i * 3 + 2]!]);
  const faces = (c: Collider) => Array.from({ length: c.wd.length }, (_, i): Vec3 => [c.wn[i * 3]!, c.wn[i * 3 + 1]!, c.wn[i * 3 + 2]!]);
  const [A, B] = [corners(a), corners(b)];
  const edges = (c: Collider, p: Vec3[]) => {
    const e = (c.shape as { hull: { edges: Int32Array } }).hull.edges;
    return Array.from({ length: e.length / 4 }, (_, i) => v3.sub(p[e[i * 4 + 1]!]!, p[e[i * 4]!]!));
  };
  let best = -Infinity;
  const along = (n: Vec3) => {
    let [aLow, aHigh, bLow, bHigh] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const p of A) { const d = v3.dot(p, n); aLow = Math.min(aLow, d); aHigh = Math.max(aHigh, d); }
    for (const p of B) { const d = v3.dot(p, n); bLow = Math.min(bLow, d); bHigh = Math.max(bHigh, d); }
    best = Math.max(best, bLow - aHigh, aLow - bHigh);
  };
  for (const n of [...faces(a), ...faces(b)]) along(n);
  for (const e of edges(a, A)) for (const f of edges(b, B)) {
    const n = v3.cross(e, f);
    if (v3.len(n) > 0.01 * v3.len(e) * v3.len(f)) along(v3.norm(n));
  }
  return best;
}

describe('the way two solids touch', () => {
  it('is the way they overlap least, found without trying every edge', () => {
    const t = new Touch();
    t.slack = 1e-5;
    const margin = 0.01;
    let touching = 0;
    for (let n = 0; n < 1500; n++) {
      const [a, b] = pair(new World({ scale: 0.4 }), n);
      const truth = widest(a, b);
      collide(a, b, margin, { kind: 0, i: 0, j: 0 } as Hint, t);
      if (truth > margin + 1e-9) expect(t.count).toBe(0);
      if (!t.count) continue;
      touching++;
      const deepest = Math.min(...t.gap.subarray(0, t.count));
      expect(Math.abs(deepest - truth)).toBeLessThan(1e-4);
    }
    expect(touching).toBeGreaterThan(400);
  }, 30_000);
});
