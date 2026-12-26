import type { Geometry } from './geometry';

/** Flat tree. Per node: min xyz, left, max xyz, count. `count` 0 means children at left and left+1. */
export interface Bvh {
  bounds: Float32Array;
  links: Uint32Array;
  count: number;
  order: Uint32Array;
}

const BINS = 12;

/** Binned surface-area-heuristic build over boxes given as min xyz, max xyz. */
export function buildTree(boxes: Float32Array, maxLeaf: number): Bvh {
  const n = boxes.length / 6;
  const cap = Math.max(1, 2 * n);
  const bounds = new Float32Array(cap * 6);
  const links = new Uint32Array(cap * 2);
  const order = new Uint32Array(n);
  for (let i = 0; i < n; i++) order[i] = i;
  let used = 1;

  const fit = (node: number, first: number, count: number) => {
    const b = node * 6;
    for (let k = 0; k < 3; k++) {
      let lo = Infinity;
      let hi = -Infinity;
      for (let i = first; i < first + count; i++) {
        const o = order[i]! * 6;
        lo = Math.min(lo, boxes[o + k]!);
        hi = Math.max(hi, boxes[o + 3 + k]!);
      }
      bounds[b + k] = lo;
      bounds[b + 3 + k] = hi;
    }
    links[node * 2] = first;
    links[node * 2 + 1] = count;
  };
  const centroid = (i: number, k: number) => boxes[i * 6 + k]! + boxes[i * 6 + 3 + k]!;

  const binLo = new Float32Array(BINS * 3);
  const binHi = new Float32Array(BINS * 3);
  const binN = new Uint32Array(BINS);
  const rightCost = new Float64Array(BINS);
  const stack = [0];
  fit(0, 0, n);
  while (stack.length) {
    const node = stack.pop()!;
    const first = links[node * 2]!;
    const count = links[node * 2 + 1]!;
    if (count <= 1) continue;

    let bestCost = Infinity;
    let bestAxis = -1;
    let bestSplit = 0;
    let bestLo = 0;
    let bestScale = 0;
    for (let axis = 0; axis < 3; axis++) {
      let lo = Infinity;
      let hi = -Infinity;
      for (let i = first; i < first + count; i++) {
        const c = centroid(order[i]!, axis);
        lo = Math.min(lo, c);
        hi = Math.max(hi, c);
      }
      if (!(hi - lo > 1e-9)) continue;
      const scale = BINS / (hi - lo);
      binLo.fill(Infinity);
      binHi.fill(-Infinity);
      binN.fill(0);
      for (let i = first; i < first + count; i++) {
        const id = order[i]!;
        const b = Math.min(BINS - 1, Math.floor((centroid(id, axis) - lo) * scale));
        binN[b]!++;
        for (let k = 0; k < 3; k++) {
          binLo[b * 3 + k] = Math.min(binLo[b * 3 + k]!, boxes[id * 6 + k]!);
          binHi[b * 3 + k] = Math.max(binHi[b * 3 + k]!, boxes[id * 6 + 3 + k]!);
        }
      }
      const sweep = (from: number, to: number, step: number, visit: (b: number, cost: number) => void) => {
        const l = [Infinity, Infinity, Infinity];
        const h = [-Infinity, -Infinity, -Infinity];
        let c = 0;
        for (let b = from; b !== to; b += step) {
          c += binN[b]!;
          for (let k = 0; k < 3; k++) {
            l[k] = Math.min(l[k]!, binLo[b * 3 + k]!);
            h[k] = Math.max(h[k]!, binHi[b * 3 + k]!);
          }
          const [x, y, z] = [h[0]! - l[0]!, h[1]! - l[1]!, h[2]! - l[2]!];
          visit(b, c ? c * (x * y + y * z + z * x) : 0);
        }
      };
      sweep(BINS - 1, 0, -1, (b, cost) => (rightCost[b] = cost));
      sweep(0, BINS - 1, 1, (b, cost) => {
        const total = cost + rightCost[b + 1]!;
        if (total < bestCost) {
          bestCost = total;
          bestAxis = axis;
          bestSplit = b + 1;
          bestLo = lo;
          bestScale = scale;
        }
      });
    }
    const b = node * 6;
    const [x, y, z] = [0, 1, 2].map((k) => bounds[b + 3 + k]! - bounds[b + k]!) as [number, number, number];
    const leafCost = count * (x * y + y * z + z * x);
    if (count <= maxLeaf && (bestAxis < 0 || bestCost >= leafCost)) continue;

    let mid = first;
    if (bestAxis >= 0) {
      let j = first + count - 1;
      while (mid <= j) {
        const bin = Math.min(BINS - 1, Math.floor((centroid(order[mid]!, bestAxis) - bestLo) * bestScale));
        if (bin < bestSplit) mid++;
        else {
          const t = order[mid]!;
          order[mid] = order[j]!;
          order[j--] = t;
        }
      }
    }
    // Identical centroids cannot be separated by a plane; cut the list in half instead.
    if (mid === first || mid === first + count) mid = first + (count >> 1);

    const left = used;
    used += 2;
    fit(left, first, mid - first);
    fit(left + 1, mid, first + count - mid);
    links[node * 2] = left;
    links[node * 2 + 1] = 0;
    stack.push(left, left + 1);
  }
  return { bounds, links, count: used, order };
}

/** Tree over a mesh's triangles. Leaves index into `indices`, which are reordered to match. */
export function buildMeshBvh(g: Geometry): { tree: Bvh; indices: Uint32Array } {
  const tris = g.indices.length / 3;
  const boxes = new Float32Array(tris * 6);
  for (let t = 0; t < tris; t++)
    for (let k = 0; k < 3; k++) {
      const a = g.positions[g.indices[t * 3]! * 3 + k]!;
      const b = g.positions[g.indices[t * 3 + 1]! * 3 + k]!;
      const c = g.positions[g.indices[t * 3 + 2]! * 3 + k]!;
      boxes[t * 6 + k] = Math.min(a, b, c);
      boxes[t * 6 + 3 + k] = Math.max(a, b, c);
    }
  const tree = buildTree(boxes, 4);
  const indices = new Uint32Array(g.indices.length);
  tree.order.forEach((t, i) => {
    for (let k = 0; k < 3; k++) indices[i * 3 + k] = g.indices[t * 3 + k]!;
  });
  return { tree, indices };
}
