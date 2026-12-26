import type { Geometry } from '../../src/scene/geometry';

/** Every edge, matched by position, must be used once in each direction. */
export function openEdges(g: Geometry): number {
  const key = (i: number) => [0, 1, 2].map((k) => Math.round(g.positions[i * 3 + k]! * 1e5)).join(',');
  const edges = new Map<string, number>();
  for (let t = 0; t < g.indices.length; t += 3) {
    const k = [0, 1, 2].map((c) => key(g.indices[t + c]!));
    if (new Set(k).size < 3) continue;
    for (let e = 0; e < 3; e++) {
      const [a, b] = [k[e]!, k[(e + 1) % 3]!];
      const [id, s] = a < b ? [`${a}|${b}`, 1] : [`${b}|${a}`, -1];
      edges.set(id, (edges.get(id) ?? 0) + s);
    }
  }
  return [...edges.values()].filter((v) => v !== 0).length;
}
