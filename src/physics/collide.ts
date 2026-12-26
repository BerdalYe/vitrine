import type { Collider } from './body';
import type { Hull } from './hull';

/**
 * Where two shapes touch, or will within `margin` metres. The normal points from the first shape to the second.
 * A point lies halfway between the surfaces; its gap is below zero where they overlap. Its id names the corner or
 * edge that made it, so that the solver can carry forces over from one step to the next.
 */
export class Touch {
  nx = 0;
  ny = 1;
  nz = 0;
  count = 0;
  readonly px = new Float64Array(64);
  readonly py = new Float64Array(64);
  readonly pz = new Float64Array(64);
  readonly gap = new Float64Array(64);
  readonly id = new Int32Array(64);
  /** How much deeper another choice must be before it replaces last step's. */
  slack = 0;

  normal(x: number, y: number, z: number): void {
    this.nx = x;
    this.ny = y;
    this.nz = z;
  }
  add(x: number, y: number, z: number, gap: number, id: number): void {
    const i = this.count;
    if (i > 63) return;
    this.count++;
    this.px[i] = x;
    this.py[i] = y;
    this.pz[i] = z;
    this.gap[i] = gap;
    this.id[i] = id;
  }
  private copy(to: number, from: number): void {
    this.px[to] = this.px[from]!;
    this.py[to] = this.py[from]!;
    this.pz[to] = this.pz[from]!;
    this.gap[to] = this.gap[from]!;
    this.id[to] = this.id[from]!;
  }
  /** Keeps the four points that carry the most: the deepest, and those that span the widest area with it. */
  reduce(): void {
    const n = this.count;
    if (n <= 4) return;
    const { px, py, pz, gap } = this;
    const pick = [0, 0, 0, 0];
    for (let i = 1; i < n; i++) if (gap[i]! < gap[pick[0]!]! - 1e-9) pick[0] = i;
    const a = pick[0]!;
    let far = -1;
    for (let i = 0; i < n; i++) {
      const d = (px[i]! - px[a]!) ** 2 + (py[i]! - py[a]!) ** 2 + (pz[i]! - pz[a]!) ** 2;
      if (d > far) [far, pick[1]] = [d, i];
    }
    const b = pick[1]!;
    const area = (p: number, q: number, i: number) => {
      const [ex, ey, ez] = [px[q]! - px[p]!, py[q]! - py[p]!, pz[q]! - pz[p]!];
      const [fx, fy, fz] = [px[i]! - px[p]!, py[i]! - py[p]!, pz[i]! - pz[p]!];
      return (ey * fz - ez * fy) * this.nx + (ez * fx - ex * fz) * this.ny + (ex * fy - ey * fx) * this.nz;
    };
    let most = 0;
    let least = 0;
    pick[2] = pick[3] = -1;
    for (let i = 0; i < n; i++) {
      const s = area(a, b, i);
      if (s > most) [most, pick[2]] = [s, i];
      if (s < least) [least, pick[3]] = [s, i];
    }
    const keep = [...new Set(pick.filter((i) => i >= 0))].sort((i, j) => i - j);
    keep.forEach((from, to) => this.copy(to, from));
    this.count = keep.length;
  }
}

/** The world-space side of a convex solid that the tests below read. */
export interface Solid {
  x: number;
  y: number;
  z: number;
  wv: Float64Array;
  wn: Float64Array;
  wd: Float64Array;
}

/** One triangle of a surface, dressed up as a very flat solid. */
export class Triangle implements Solid {
  x = 0;
  y = 0;
  z = 0;
  readonly wv = new Float64Array(9);
  readonly wn = new Float64Array(6);
  readonly wd = new Float64Array(2);
  /** Per side: whether something can rest on that edge. */
  readonly sharp = [1, 1, 1];
  static readonly hull: Hull = {
    verts: new Float64Array(9),
    faces: [[0, 1, 2], [0, 2, 1]],
    normals: new Float64Array(6),
    offsets: new Float64Array(2),
    edges: Int32Array.from([0, 1, 0, 1, 1, 2, 0, 1, 2, 0, 0, 1]),
    ways: [0, 4, 8].map((e) => Int32Array.of(e)),
    rough: false, hollow: false,
  };
  /** Works out plane and middle once the corners are set. False when the triangle has no area. */
  settle(): boolean {
    const v = this.wv;
    const ex = v[3]! - v[0]!, ey = v[4]! - v[1]!, ez = v[5]! - v[2]!;
    const fx = v[6]! - v[0]!, fy = v[7]! - v[1]!, fz = v[8]! - v[2]!;
    const x = ey * fz - ez * fy, y = ez * fx - ex * fz, z = ex * fy - ey * fx;
    const l = Math.sqrt(x * x + y * y + z * z);
    if (l < 1e-14) return false;
    const n = this.wn;
    n[0] = x / l;
    n[1] = y / l;
    n[2] = z / l;
    n[3] = -n[0]!;
    n[4] = -n[1]!;
    n[5] = -n[2]!;
    this.wd[0] = n[0]! * v[0]! + n[1]! * v[1]! + n[2]! * v[2]!;
    this.wd[1] = -this.wd[0]!;
    this.x = (v[0]! + v[3]! + v[6]!) / 3;
    this.y = (v[1]! + v[4]! + v[7]!) / 3;
    this.z = (v[2]! + v[5]! + v[8]!) / 3;
    return true;
  }
}

/** What was closest last time. Trying it first settles most pairs at once, and keeps the choice from flickering. */
export interface Hint {
  /** 0 none, 1 face of the first solid, 2 face of the second, 3 an edge of each. */
  kind: number;
  i: number;
  j: number;
}

/** For two shapes found not to touch: a direction from the first to the second in which there is a gap, and its size. */
export const apart = { gap: Infinity, x: 0, y: 1, z: 0 };
const clearBy = (gap: number, x: number, y: number, z: number): void => {
  apart.gap = gap;
  apart.x = x;
  apart.y = y;
  apart.z = z;
};

const near = new Float64Array(3);
/** Closest point to p on the segment a-b, written to `near`. Returns the squared distance. */
function onSegment(px: number, py: number, pz: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number): number {
  const ex = bx - ax, ey = by - ay, ez = bz - az;
  const l = ex * ex + ey * ey + ez * ez;
  let t = l > 0 ? ((px - ax) * ex + (py - ay) * ey + (pz - az) * ez) / l : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  near[0] = ax + ex * t;
  near[1] = ay + ey * t;
  near[2] = az + ez * t;
  return (px - near[0]!) ** 2 + (py - near[1]!) ** 2 + (pz - near[2]!) ** 2;
}

/** Nearest point of a solid to p, in `near`; the way out in `way`. Returns the distance, below zero inside. */
const way = new Float64Array(3);
let part = 0;
function fromSolid(s: Solid, hull: Hull, px: number, py: number, pz: number, far: number): number {
  const { wv, wn, wd } = s;
  let best = -Infinity;
  let face = 0;
  for (let f = 0; f < wd.length; f++) {
    const d = wn[f * 3]! * px + wn[f * 3 + 1]! * py + wn[f * 3 + 2]! * pz - wd[f]!;
    if (d > best) [best, face] = [d, f];
    if (d > far) {
      way[0] = wn[f * 3]!;
      way[1] = wn[f * 3 + 1]!;
      way[2] = wn[f * 3 + 2]!;
      return d;
    }
  }
  const over = (f: number, d: number): boolean => {
    const loop = hull.faces[f]!;
    const nx = wn[f * 3]!, ny = wn[f * 3 + 1]!, nz = wn[f * 3 + 2]!;
    for (let k = 0; k < loop.length; k++) {
      const a = loop[k]! * 3, b = loop[(k + 1) % loop.length]! * 3;
      const ex = wv[b]! - wv[a]!, ey = wv[b + 1]! - wv[a + 1]!, ez = wv[b + 2]! - wv[a + 2]!;
      // Outside this side of the face?
      if ((px - wv[a]!) * (ey * nz - ez * ny) + (py - wv[a + 1]!) * (ez * nx - ex * nz) + (pz - wv[a + 2]!) * (ex * ny - ey * nx) > 0) return false;
    }
    near[0] = px - nx * d;
    near[1] = py - ny * d;
    near[2] = pz - nz * d;
    way[0] = nx;
    way[1] = ny;
    way[2] = nz;
    part = f;
    return true;
  };
  if (best <= 0) {
    near[0] = px - wn[face * 3]! * best;
    near[1] = py - wn[face * 3 + 1]! * best;
    near[2] = pz - wn[face * 3 + 2]! * best;
    way[0] = wn[face * 3]!;
    way[1] = wn[face * 3 + 1]!;
    way[2] = wn[face * 3 + 2]!;
    part = face;
    return best;
  }
  if (over(face, best)) return best;
  for (let f = 0; f < wd.length; f++) {
    const d = wn[f * 3]! * px + wn[f * 3 + 1]! * py + wn[f * 3 + 2]! * pz - wd[f]!;
    if (d > 0 && f !== face && over(f, d)) return d;
  }
  const { edges } = hull;
  let least = Infinity;
  let cx = 0, cy = 0, cz = 0;
  for (let e = 0; e < edges.length; e += 4) {
    const a = edges[e]! * 3, b = edges[e + 1]! * 3;
    const d = onSegment(px, py, pz, wv[a]!, wv[a + 1]!, wv[a + 2]!, wv[b]!, wv[b + 1]!, wv[b + 2]!);
    if (d < least) {
      least = d;
      cx = near[0]!;
      cy = near[1]!;
      cz = near[2]!;
      part = 1000 + e / 4;
    }
  }
  const d = Math.sqrt(least);
  near[0] = cx;
  near[1] = cy;
  near[2] = cz;
  if (d > 1e-12) {
    way[0] = (px - cx) / d;
    way[1] = (py - cy) / d;
    way[2] = (pz - cz) / d;
  }
  return d;
}

/** The same for a true cylinder, which has no corners round its side. */
function fromCylinder(c: Collider, radius: number, half: number, px: number, py: number, pz: number): number {
  const dx = px - c.x, dy = py - c.y, dz = pz - c.z;
  const h = dx * c.ax + dy * c.ay + dz * c.az;
  let ox = dx - c.ax * h, oy = dy - c.ay * h, oz = dz - c.az * h;
  const r = Math.sqrt(ox * ox + oy * oy + oz * oz);
  if (r > 1e-9) {
    ox /= r;
    oy /= r;
    oz /= r;
  }
  const side = r - radius;
  const cap = Math.abs(h) - half;
  const up = h < 0 ? -1 : 1;
  part = 0;
  if (side <= 0 || cap <= 0) {
    const flat = cap > side;
    const d = flat ? cap : side;
    way[0] = flat ? c.ax * up : ox;
    way[1] = flat ? c.ay * up : oy;
    way[2] = flat ? c.az * up : oz;
    near[0] = px - way[0]! * d;
    near[1] = py - way[1]! * d;
    near[2] = pz - way[2]! * d;
    return d;
  }
  const d = Math.sqrt(side * side + cap * cap);
  way[0] = (ox * side + c.ax * up * cap) / d;
  way[1] = (oy * side + c.ay * up * cap) / d;
  way[2] = (oz * side + c.az * up * cap) / d;
  near[0] = px - way[0]! * d;
  near[1] = py - way[1]! * d;
  near[2] = pz - way[2]! * d;
  return d;
}

/** Two round things: `a` and `b` are the closest points of their cores. */
function round(ax: number, ay: number, az: number, ra: number, bx: number, by: number, bz: number, rb: number, margin: number, id: number, t: Touch): void {
  let x = bx - ax, y = by - ay, z = bz - az;
  const d = Math.sqrt(x * x + y * y + z * z);
  const gap = d - ra - rb;
  if (d > 1e-12) {
    x /= d;
    y /= d;
    z /= d;
  } else [x, y, z] = [0, 1, 0];
  if (gap > margin) return clearBy(gap, x, y, z);
  const k = ra + gap / 2;
  if (t.count === 0) t.normal(x, y, z);
  t.add(ax + x * k, ay + y * k, az + z * k, gap, id);
}

function ballSolid(b: { x: number; y: number; z: number }, radius: number, c: Collider, margin: number, t: Touch): void {
  const s = c.shape;
  if (s.kind !== 'hull') return;
  const d = s.round ? fromCylinder(c, s.round.radius, s.round.half, b.x, b.y, b.z) : fromSolid(c, s.hull, b.x, b.y, b.z, radius + margin);
  const gap = d - radius;
  if (gap > margin) return clearBy(gap, -way[0]!, -way[1]!, -way[2]!);
  t.normal(-way[0]!, -way[1]!, -way[2]!);
  t.add(near[0]! + way[0]! * gap * 0.5, near[1]! + way[1]! * gap * 0.5, near[2]! + way[2]! * gap * 0.5, gap, 0);
}

function capsuleCapsule(a: Collider, ra: number, b: Collider, rb: number, margin: number, t: Touch): void {
  const p = a.wv, q = b.wv;
  const ux = p[3]! - p[0]!, uy = p[4]! - p[1]!, uz = p[5]! - p[2]!;
  const vx = q[3]! - q[0]!, vy = q[4]! - q[1]!, vz = q[5]! - q[2]!;
  const wx = p[0]! - q[0]!, wy = p[1]! - q[1]!, wz = p[2]! - q[2]!;
  const A = ux * ux + uy * uy + uz * uz, C = vx * vx + vy * vy + vz * vz, B = ux * vx + uy * vy + uz * vz;
  const D = ux * wx + uy * wy + uz * wz, E = vx * wx + vy * wy + vz * wz;
  const den = A * C - B * B;
  if (den < 1e-4 * A * C) {
    // Side by side: hold them at both ends of the stretch they share.
    let found = 0;
    for (const s of [0, 1]) {
      const [x, y, z] = [p[0]! + ux * s, p[1]! + uy * s, p[2]! + uz * s];
      onSegment(x, y, z, q[0]!, q[1]!, q[2]!, q[3]!, q[4]!, q[5]!);
      const [cx, cy, cz] = [near[0]!, near[1]!, near[2]!];
      onSegment(cx, cy, cz, p[0]!, p[1]!, p[2]!, p[3]!, p[4]!, p[5]!);
      round(near[0]!, near[1]!, near[2]!, ra, cx, cy, cz, rb, margin, found++, t);
    }
    return;
  }
  const lim = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
  let s = lim((B * E - C * D) / den);
  const u = lim((B * s + E) / C);
  s = lim((B * u - D) / A);
  round(p[0]! + ux * s, p[1]! + uy * s, p[2]! + uz * s, ra, q[0]! + vx * u, q[1]! + vy * u, q[2]! + vz * u, rb, margin, 0, t);
}

const cut = [new Float64Array(200), new Float64Array(200)];
const cutId = [new Int32Array(64), new Int32Array(64)];
/** Trims a polygon in cut[0] to the sides of a face. Returns how many corners are left, and in which buffer. */
let buffer = 0;
function trim(count: number, s: Solid, hull: Hull, face: number): number {
  const loop = hull.faces[face]!;
  const { wv, wn } = s;
  const nx = wn[face * 3]!, ny = wn[face * 3 + 1]!, nz = wn[face * 3 + 2]!;
  buffer = 0;
  for (let k = 0; k < loop.length && count > 0; k++) {
    const a = loop[k]! * 3, b = loop[(k + 1) % loop.length]! * 3;
    const ex = wv[b]! - wv[a]!, ey = wv[b + 1]! - wv[a + 1]!, ez = wv[b + 2]! - wv[a + 2]!;
    let sx = ey * nz - ez * ny, sy = ez * nx - ex * nz, sz = ex * ny - ey * nx;
    const l = 1 / Math.sqrt(sx * sx + sy * sy + sz * sz);
    sx *= l;
    sy *= l;
    sz *= l;
    const d = sx * wv[a]! + sy * wv[a + 1]! + sz * wv[a + 2]!;
    const from = cut[buffer]!, ids = cutId[buffer]!;
    const to = cut[1 - buffer]!, idTo = cutId[1 - buffer]!;
    let out = 0;
    let px = from[(count - 1) * 3]!, py = from[(count - 1) * 3 + 1]!, pz = from[(count - 1) * 3 + 2]!;
    let pid = ids[count - 1]!;
    let pd = sx * px + sy * py + sz * pz - d;
    for (let i = 0; i < count; i++) {
      const x = from[i * 3]!, y = from[i * 3 + 1]!, z = from[i * 3 + 2]!;
      const id = ids[i]!;
      const h = sx * x + sy * y + sz * z - d;
      if (pd * h < 0 && Math.abs(pd - h) > 1e-15) {
        const f = pd / (pd - h);
        to[out * 3] = px + (x - px) * f;
        to[out * 3 + 1] = py + (y - py) * f;
        to[out * 3 + 2] = pz + (z - pz) * f;
        // Named after the edge it lies on and the side that cut it.
        idTo[out++] = (Math.imul(pid + 1, 73856093) ^ Math.imul(id + 1, 19349663) ^ Math.imul(k + 1, 83492791)) & 0x3fffffff;
      }
      if (h <= 0) {
        to[out * 3] = x;
        to[out * 3 + 1] = y;
        to[out * 3 + 2] = z;
        idTo[out++] = id;
      }
      px = x;
      py = y;
      pz = z;
      pid = id;
      pd = h;
    }
    count = Math.min(out, 60);
    buffer = 1 - buffer;
  }
  return count;
}

/** Points where the face of `inc` that looks at face `f` of `ref` lies on it. `sign` is 1 when `ref` is the first solid. */
function faceTouch(ref: Solid, rh: Hull, f: number, inc: Solid, ih: Hull, sign: number, margin: number, t: Touch): void {
  const nx = ref.wn[f * 3]!, ny = ref.wn[f * 3 + 1]!, nz = ref.wn[f * 3 + 2]!;
  const d = ref.wd[f]!;
  let facing = 0;
  let least = Infinity;
  for (let k = 0; k < inc.wd.length; k++) {
    const c = inc.wn[k * 3]! * nx + inc.wn[k * 3 + 1]! * ny + inc.wn[k * 3 + 2]! * nz;
    if (c < least - 1e-6) [least, facing] = [c, k];
  }
  const loop = ih.faces[facing]!;
  loop.forEach((v, i) => {
    cut[0]![i * 3] = inc.wv[v * 3]!;
    cut[0]![i * 3 + 1] = inc.wv[v * 3 + 1]!;
    cut[0]![i * 3 + 2] = inc.wv[v * 3 + 2]!;
    cutId[0]![i] = v;
  });
  const count = trim(loop.length, ref, rh, f);
  const p = cut[buffer]!;
  t.normal(nx * sign, ny * sign, nz * sign);
  for (let i = 0; i < count; i++) {
    const x = p[i * 3]!, y = p[i * 3 + 1]!, z = p[i * 3 + 2]!;
    const gap = x * nx + y * ny + z * nz - d;
    if (gap <= margin) t.add(x - nx * gap * 0.5, y - ny * gap * 0.5, z - nz * gap * 0.5, gap, cutId[buffer]![i]! ^ (sign > 0 ? 0 : 0x20000000));
  }
  if (ih.rough) others(ref, rh, f, inc, loop, sign, margin, t);
  t.reduce();
}

/** A rough stone rests on corners of several sides at once: adds the ones that are not part of the facing side. */
function others(ref: Solid, rh: Hull, f: number, inc: Solid, loop: number[], sign: number, margin: number, t: Touch): void {
  const nx = ref.wn[f * 3]!, ny = ref.wn[f * 3 + 1]!, nz = ref.wn[f * 3 + 2]!;
  const d = ref.wd[f]!;
  const { wv } = ref;
  const side = rh.faces[f]!;
  for (let v = 0; v < inc.wv.length / 3; v++) {
    const x = inc.wv[v * 3]!, y = inc.wv[v * 3 + 1]!, z = inc.wv[v * 3 + 2]!;
    const gap = x * nx + y * ny + z * nz - d;
    if (gap > margin || loop.includes(v)) continue;
    let inside = true;
    for (let k = 0; inside && k < side.length; k++) {
      const a = side[k]! * 3, b = side[(k + 1) % side.length]! * 3;
      const ex = wv[b]! - wv[a]!, ey = wv[b + 1]! - wv[a + 1]!, ez = wv[b + 2]! - wv[a + 2]!;
      inside = (ey * nz - ez * ny) * (x - wv[a]!) + (ez * nx - ex * nz) * (y - wv[a + 1]!) + (ex * ny - ey * nx) * (z - wv[a + 2]!) <= 0;
    }
    if (inside) t.add(x - nx * gap * 0.5, y - ny * gap * 0.5, z - nz * gap * 0.5, gap, v ^ (sign > 0 ? 0 : 0x20000000));
  }
}

/** How far solid b stays clear of face f of solid a. */
function clear(a: Solid, f: number, b: Solid): number {
  const nx = a.wn[f * 3]!, ny = a.wn[f * 3 + 1]!, nz = a.wn[f * 3 + 2]!;
  const v = b.wv;
  let least = Infinity;
  for (let i = 0; i < v.length; i += 3) {
    const d = nx * v[i]! + ny * v[i + 1]! + nz * v[i + 2]!;
    if (d < least) least = d;
  }
  return least - a.wd[f]!;
}

const axis = new Float64Array(3);
/** Gap along the direction square to an edge of each solid, or -Infinity if those two edges cannot be what touches. */
function edgeGap(a: Solid, ah: Hull, i: number, b: Solid, bh: Hull, j: number): number {
  const A = a.wv, B = b.wv, N = a.wn, M = b.wn;
  const e = ah.edges, f = bh.edges;
  const a0 = e[i]! * 3, a1 = e[i + 1]! * 3, b0 = f[j]! * 3, b1 = f[j + 1]! * 3;
  const ux = A[a1]! - A[a0]!, uy = A[a1 + 1]! - A[a0 + 1]!, uz = A[a1 + 2]! - A[a0 + 2]!;
  const n0 = f[j + 2]! * 3, n1 = f[j + 3]! * 3;
  // The two edges can only meet if their arcs cross on the sphere of directions.
  const cba = -(M[n0]! * ux + M[n0 + 1]! * uy + M[n0 + 2]! * uz);
  const dba = -(M[n1]! * ux + M[n1 + 1]! * uy + M[n1 + 2]! * uz);
  if (cba * dba >= 0) return -Infinity;
  const vx = B[b1]! - B[b0]!, vy = B[b1 + 1]! - B[b0 + 1]!, vz = B[b1 + 2]! - B[b0 + 2]!;
  const m0 = e[i + 2]! * 3, m1 = e[i + 3]! * 3;
  const adc = N[m0]! * vx + N[m0 + 1]! * vy + N[m0 + 2]! * vz;
  const bdc = N[m1]! * vx + N[m1 + 1]! * vy + N[m1 + 2]! * vz;
  if (adc * bdc >= 0 || cba * bdc <= 0) return -Infinity;
  let x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
  const l2 = x * x + y * y + z * z;
  if (l2 < 2.5e-5 * (ux * ux + uy * uy + uz * uz) * (vx * vx + vy * vy + vz * vz)) return -Infinity;
  // Outwards lies between the two sides that meet in this edge. The shape's own centre would not do: it may be outside.
  let out = x * (N[m0]! + N[m1]!) + y * (N[m0 + 1]! + N[m1 + 1]!) + z * (N[m0 + 2]! + N[m1 + 2]!);
  // The front and back of a lone triangle cancel out.
  if (out === 0) out = x * (A[a0]! - a.x) + y * (A[a0 + 1]! - a.y) + z * (A[a0 + 2]! - a.z);
  const l = (out < 0 ? -1 : 1) / Math.sqrt(l2);
  x *= l;
  y *= l;
  z *= l;
  axis[0] = x;
  axis[1] = y;
  axis[2] = z;
  return x * (B[b0]! - A[a0]!) + y * (B[b0 + 1]! - A[a0 + 1]!) + z * (B[b0 + 2]! - A[a0 + 2]!);
}

const lit = new Float64Array(512);
const rim = new Int32Array(1024);
/** The way the edges of the last outline run. */
const along = new Float64Array(3);
/** Edges on the outline of `q`, seen along edge `e` of `p`: the only ones that can meet it. Fills `rim`. */
function outline(p: Solid, ph: Hull, e: number, q: Solid, qh: Hull): number {
  const v = p.wv, n = q.wn, F = qh.edges;
  const a = ph.edges[e]! * 3, b = ph.edges[e + 1]! * 3;
  let x = v[b]! - v[a]!, y = v[b + 1]! - v[a + 1]!, z = v[b + 2]! - v[a + 2]!;
  const l = 1 / Math.sqrt(x * x + y * y + z * z);
  x *= l;
  y *= l;
  z *= l;
  for (let f = 0, k = 0; k < n.length; f++, k += 3) lit[f] = n[k]! * x + n[k + 1]! * y + n[k + 2]! * z;
  along[0] = x;
  along[1] = y;
  along[2] = z;
  let count = 0;
  // A side seen exactly edge-on is no outline, whatever the last digit says.
  for (let j = 0; j < F.length; j += 4) if (lit[F[j + 2]!]! * lit[F[j + 3]!]! < -1e-9) rim[count++] = j;
  return count;
}

/**
 * Which edge of `way`, all running along `along`, `p` reaches furthest with towards edge `e` of `q`: a place in `way`,
 * or -2 when the gap there is no wider than `least` and so does not matter.
 */
function outermost(p: Solid, ph: Hull, way: Int32Array, q: Solid, qh: Hull, e: number, least: number): number {
  const v = q.wv, n = q.wn, F = qh.edges, w = p.wv, E = ph.edges;
  const c = F[e]! * 3, d = F[e + 1]! * 3, f = F[e + 2]! * 3, g = F[e + 3]! * 3;
  const vx = v[d]! - v[c]!, vy = v[d + 1]! - v[c + 1]!, vz = v[d + 2]! - v[c + 2]!;
  const ux = along[0]!, uy = along[1]!, uz = along[2]!;
  let x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
  const l2 = x * x + y * y + z * z;
  if (l2 < 2.5e-5 * (vx * vx + vy * vy + vz * vz)) return -2;
  // From p towards q.
  const out = x * (n[f]! + n[g]!) + y * (n[f + 1]! + n[g + 1]!) + z * (n[f + 2]! + n[g + 2]!);
  const l = (out > 0 ? -1 : 1) / Math.sqrt(l2);
  x *= l;
  y *= l;
  z *= l;
  let most = -Infinity, best = 0;
  for (let k = 0; k < way.length; k++) {
    const o = E[way[k]!]! * 3;
    const h = x * w[o]! + y * w[o + 1]! + z * w[o + 2]!;
    if (h > most) {
      most = h;
      best = k;
    }
  }
  return x * v[c]! + y * v[c + 1]! + z * v[c + 2]! - most > least - 1e-12 ? best : -2;
}

/** One point halfway between two edges that cross, given as a corner and the way to the other corner. */
function crossing(ax: number, ay: number, az: number, ux: number, uy: number, uz: number, bx: number, by: number, bz: number, vx: number, vy: number, vz: number, nx: number, ny: number, nz: number, gap: number, id: number, t: Touch): void {
  const wx = ax - bx, wy = ay - by, wz = az - bz;
  const p = ux * ux + uy * uy + uz * uz, q = ux * vx + uy * vy + uz * vz, r = vx * vx + vy * vy + vz * vz;
  const d = ux * wx + uy * wy + uz * wz, e = vx * wx + vy * wy + vz * wz;
  const den = p * r - q * q;
  const s = Math.min(1, Math.max(0, (q * e - r * d) / den));
  const u = Math.min(1, Math.max(0, (p * e - q * d) / den));
  t.normal(nx, ny, nz);
  t.add((ax + ux * s + bx + vx * u) / 2, (ay + uy * s + by + vy * u) / 2, (az + uz * s + bz + vz * u) / 2, gap, id);
}

/** Two blocks: the same search with far fewer directions, because their sides come in pairs. */
function boxBox(a: Solid, ah: Hull, b: Solid, bh: Hull, margin: number, hint: Hint, t: Touch): void {
  const N = a.wn, M = b.wn, p = ah.box!, q = bh.box!;
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
  // Sides come as +x, -x, +y, -y, +z, -z.
  let ga = -Infinity, fa = 0, gb = -Infinity, fb = 0;
  for (let i = 0; i < 3; i++) {
    const n = i * 6;
    const x = N[n]!, y = N[n + 1]!, z = N[n + 2]!;
    const d = x * dx + y * dy + z * dz;
    const g = Math.abs(d) - p[i]! - Math.abs(x * M[0]! + y * M[1]! + z * M[2]!) * q[0] - Math.abs(x * M[6]! + y * M[7]! + z * M[8]!) * q[1] - Math.abs(x * M[12]! + y * M[13]! + z * M[14]!) * q[2];
    if (g > margin) return d > 0 ? clearBy(g, x, y, z) : clearBy(g, -x, -y, -z);
    const f = i * 2 + (d > 0 ? 0 : 1);
    // A side it already rests on stays the choice until another is clearly better.
    if (g + (hint.kind === 1 && hint.i === f ? t.slack : 0) > ga) {
      ga = g + (hint.kind === 1 && hint.i === f ? t.slack : 0);
      fa = f;
    }
  }
  for (let i = 0; i < 3; i++) {
    const n = i * 6;
    const x = M[n]!, y = M[n + 1]!, z = M[n + 2]!;
    const d = x * dx + y * dy + z * dz;
    const g = Math.abs(d) - q[i]! - Math.abs(x * N[0]! + y * N[1]! + z * N[2]!) * p[0] - Math.abs(x * N[6]! + y * N[7]! + z * N[8]!) * p[1] - Math.abs(x * N[12]! + y * N[13]! + z * N[14]!) * p[2];
    if (g > margin) return d > 0 ? clearBy(g, x, y, z) : clearBy(g, -x, -y, -z);
    const f = i * 2 + (d > 0 ? 1 : 0);
    if (g + (hint.kind === 2 && hint.i === f ? t.slack : 0) > gb) {
      gb = g + (hint.kind === 2 && hint.i === f ? t.slack : 0);
      fb = f;
    }
  }
  let ge = -Infinity, ei = 0, ej = 0, ex = 0, ey = 0, ez = 0;
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++) {
      const n = i * 6, m = j * 6;
      let x = N[n + 1]! * M[m + 2]! - N[n + 2]! * M[m + 1]!, y = N[n + 2]! * M[m]! - N[n]! * M[m + 2]!, z = N[n]! * M[m + 1]! - N[n + 1]! * M[m]!;
      const l2 = x * x + y * y + z * z;
      if (l2 < 1e-3) continue;
      const d = x * dx + y * dy + z * dz;
      const l = (d < 0 ? -1 : 1) / Math.sqrt(l2);
      x *= l;
      y *= l;
      z *= l;
      const g = d * l
        - Math.abs(x * N[0]! + y * N[1]! + z * N[2]!) * p[0] - Math.abs(x * N[6]! + y * N[7]! + z * N[8]!) * p[1] - Math.abs(x * N[12]! + y * N[13]! + z * N[14]!) * p[2]
        - Math.abs(x * M[0]! + y * M[1]! + z * M[2]!) * q[0] - Math.abs(x * M[6]! + y * M[7]! + z * M[8]!) * q[1] - Math.abs(x * M[12]! + y * M[13]! + z * M[14]!) * q[2];
      if (g > margin) return clearBy(g, x, y, z);
      if (g > ge) {
        ge = g;
        ei = i;
        ej = j;
        ex = x;
        ey = y;
        ez = z;
      }
    }
  if (ge > Math.max(ga, gb) + (hint.kind === 3 ? 0.5 : 2) * t.slack) {
    // The edge of each that reaches furthest towards the other.
    let ax = a.x, ay = a.y, az = a.z, bx = b.x, by = b.y, bz = b.z;
    let id = ei * 3 + ej;
    for (let k = 0; k < 3; k++) {
      const n = k * 6;
      const s = N[n]! * ex + N[n + 1]! * ey + N[n + 2]! * ez > 0 && k !== ei ? 1 : -1;
      const u = M[n]! * ex + M[n + 1]! * ey + M[n + 2]! * ez < 0 && k !== ej ? 1 : -1;
      ax += N[n]! * p[k]! * s;
      ay += N[n + 1]! * p[k]! * s;
      az += N[n + 2]! * p[k]! * s;
      bx += M[n]! * q[k]! * u;
      by += M[n + 1]! * q[k]! * u;
      bz += M[n + 2]! * q[k]! * u;
      id = id * 4 + (s > 0 ? 2 : 0) + (u > 0 ? 1 : 0);
    }
    const i = ei * 6, j = ej * 6, u = p[ei]! * 2, v = q[ej]! * 2;
    crossing(ax, ay, az, N[i]! * u, N[i + 1]! * u, N[i + 2]! * u, bx, by, bz, M[j]! * v, M[j + 1]! * v, M[j + 2]! * v, ex, ey, ez, ge, 131072 + id, t);
    hint.kind = 3;
  } else if (gb > ga + t.slack) {
    faceTouch(b, bh, fb, a, ah, -1, margin, t);
    hint.kind = 2;
    hint.i = fb;
  } else {
    faceTouch(a, ah, fa, b, bh, 1, margin, t);
    hint.kind = 1;
    hint.i = fa;
  }
}

/** Two flat-sided solids, by looking for the direction in which they are furthest apart or overlap least. */
export function solidSolid(a: Solid, ah: Hull, b: Solid, bh: Hull, margin: number, hint: Hint, t: Touch, oneSided = false): void {
  if (ah.box && bh.box) return boxBox(a, ah, b, bh, margin, hint, t);
  // Whatever kept them apart last time probably still does.
  const by = (s: Solid, f: number, gap: number, sign: number) => clearBy(gap, s.wn[f * 3]! * sign, s.wn[f * 3 + 1]! * sign, s.wn[f * 3 + 2]! * sign);
  if (hint.kind === 1) {
    const g = clear(a, hint.i, b);
    if (g > margin) return by(a, hint.i, g, 1);
  } else if (hint.kind === 2) {
    const g = clear(b, hint.i, a);
    if (g > margin) return by(b, hint.i, g, -1);
  } else if (hint.kind === 3) {
    const g = edgeGap(a, ah, hint.i, b, bh, hint.j);
    if (g > margin) return clearBy(g, axis[0]!, axis[1]!, axis[2]!);
  }
  const { slack } = t;
  let ga = -Infinity, fa = 0;
  for (let f = 0; f < (oneSided ? 1 : a.wd.length); f++) {
    const g = clear(a, f, b);
    if (g > ga) [ga, fa] = [g, f];
    if (g > margin) {
      hint.kind = 1;
      hint.i = f;
      return by(a, f, g, 1);
    }
  }
  let gb = -Infinity, fb = 0;
  for (let f = 0; f < b.wd.length; f++) {
    const g = clear(b, f, a);
    if (g > gb) [gb, fb] = [g, f];
    if (g > margin) {
      hint.kind = 2;
      hint.i = f;
      return by(b, f, g, -1);
    }
  }
  // Faces make steadier contact than edges, and last step's choice steadier than a new one. Edges must beat this.
  const face = Math.max(ga, gb), beat = face + slack * (hint.kind === 3 ? 0.5 : 2);
  let ge = Math.min(beat, margin), ei = -1, ej = 0, nx = 0, ny = 0, nz = 0;
  // Edges that run side by side see the same outline of the other solid, so it is worked out once for all of them.
  // The solid with fewer ways goes first: three for a block, against fifteen for a column.
  const swap = bh.ways.length < ah.ways.length;
  const [p, ph, q, qh] = swap ? [b, bh, a, ah] : [a, ah, b, bh];
  for (const way of ph.ways) {
    const count = outline(p, ph, way[0]!, q, qh);
    for (let m = 0; m < count; m++) {
      // Of the edges that run this way only the outermost can touch. A lone triangle has no inside to tell which that is.
      const only = oneSided ? -1 : outermost(p, ph, way, q, qh, rim[m]!, ge);
      if (only === -2) continue;
      for (let k = only < 0 ? 0 : only; k < (only < 0 ? way.length : only + 1); k++) {
        const i = swap ? rim[m]! : way[k]!, j = swap ? way[k]! : rim[m]!;
        const g = edgeGap(a, ah, i, b, bh, j);
        if (g <= ge) continue;
        ge = g;
        ei = i;
        ej = j;
        nx = axis[0]!;
        ny = axis[1]!;
        nz = axis[2]!;
        if (g > margin) {
          hint.kind = 3;
          hint.i = i;
          hint.j = j;
          return clearBy(g, nx, ny, nz);
        }
      }
    }
  }
  if (oneSided && nx * a.wn[0]! + ny * a.wn[1]! + nz * a.wn[2]! < 0.05) ei = -1;
  if (ei >= 0 && ge > beat) {
    const A = a.wv, B = b.wv;
    const a0 = ah.edges[ei]! * 3, a1 = ah.edges[ei + 1]! * 3, b0 = bh.edges[ej]! * 3, b1 = bh.edges[ej + 1]! * 3;
    crossing(
      A[a0]!, A[a0 + 1]!, A[a0 + 2]!, A[a1]! - A[a0]!, A[a1 + 1]! - A[a0 + 1]!, A[a1 + 2]! - A[a0 + 2]!,
      B[b0]!, B[b0 + 1]!, B[b0 + 2]!, B[b1]! - B[b0]!, B[b1 + 1]! - B[b0 + 1]!, B[b1 + 2]! - B[b0 + 2]!,
      nx, ny, nz, ge, 131072 + ei * 256 + ej, t,
    );
    hint.kind = 3;
    hint.i = ei;
    hint.j = ej;
    return;
  }
  if (gb > ga + (hint.kind === 2 ? -slack : slack)) {
    faceTouch(b, bh, fb, a, ah, -1, margin, t);
    hint.kind = 2;
    hint.i = fb;
  } else {
    faceTouch(a, ah, fa, b, bh, 1, margin, t);
    hint.kind = 1;
    hint.i = fa;
  }
}

function capsuleSolid(c: Collider, radius: number, s: Solid, hull: Hull, margin: number, t: Touch, oneSided = false): void {
  const v = c.wv, { wn, wd, wv } = s;
  // Overlap along face directions, with both ends.
  let best = -Infinity, face = 0;
  for (let f = 0; f < (oneSided ? 1 : wd.length); f++) {
    const nx = wn[f * 3]!, ny = wn[f * 3 + 1]!, nz = wn[f * 3 + 2]!;
    const g = Math.min(nx * v[0]! + ny * v[1]! + nz * v[2]!, nx * v[3]! + ny * v[4]! + nz * v[5]!) - wd[f]!;
    if (g > best) [best, face] = [g, f];
    if (g - radius > margin) return clearBy(g - radius, -nx, -ny, -nz);
  }
  // Closest approach of the core to the edges, and of its ends to the solid.
  let least = Infinity;
  let sx = 0, sy = 0, sz = 0, ox = 0, oy = 0, oz = 0;
  const keep = (d: number, x: number, y: number, z: number, u: number, w: number, r: number) => {
    if (d >= least - 1e-12) return;
    least = d;
    [sx, sy, sz, ox, oy, oz] = [x, y, z, u, w, r];
  };
  if (best > 0) {
    for (const o of [0, 3]) {
      const d = fromSolid(s, hull, v[o]!, v[o + 1]!, v[o + 2]!, Infinity);
      keep(d, near[0]!, near[1]!, near[2]!, v[o]!, v[o + 1]!, v[o + 2]!);
    }
    const ux = v[3]! - v[0]!, uy = v[4]! - v[1]!, uz = v[5]! - v[2]!;
    const A = ux * ux + uy * uy + uz * uz;
    for (let k = 0; k < hull.edges.length; k += 4) {
      const p = hull.edges[k]! * 3, q = hull.edges[k + 1]! * 3;
      const ex = wv[q]! - wv[p]!, ey = wv[q + 1]! - wv[p + 1]!, ez = wv[q + 2]! - wv[p + 2]!;
      const wx = v[0]! - wv[p]!, wy = v[1]! - wv[p + 1]!, wz = v[2]! - wv[p + 2]!;
      const C = ex * ex + ey * ey + ez * ez, B = ux * ex + uy * ey + uz * ez;
      const D = ux * wx + uy * wy + uz * wz, E = ex * wx + ey * wy + ez * wz;
      const den = A * C - B * B;
      if (den < 1e-6 * A * C) continue;
      const m = (B * E - C * D) / den, n = (A * E - B * D) / den;
      if (m <= 0 || m >= 1 || n <= 0 || n >= 1) continue;
      const [x, y, z, a, b, c0] = [wv[p]! + ex * n, wv[p + 1]! + ey * n, wv[p + 2]! + ez * n, v[0]! + ux * m, v[1]! + uy * m, v[2]! + uz * m];
      keep(Math.hypot(a - x, b - y, c0 - z), x, y, z, a, b, c0);
    }
    if (least - radius > margin) return clearBy(least - radius, (sx - ox) / least, (sy - oy) / least, (sz - oz) / least);
  }
  let nx = wn[face * 3]!, ny = wn[face * 3 + 1]!, nz = wn[face * 3 + 2]!;
  if (best > 0 && least > 1e-9) {
    const [x, y, z] = [(ox - sx) / least, (oy - sy) / least, (oz - sz) / least];
    if (x * nx + y * ny + z * nz < 0.996) {
      t.normal(-x, -y, -z);
      const gap = least - radius;
      t.add(sx + x * gap * 0.5, sy + y * gap * 0.5, sz + z * gap * 0.5, gap, 0);
      return;
    }
  }
  // Lying on a face: hold it at both ends of the stretch above that face.
  const loop = hull.faces[face]!;
  let m0 = 0, m1 = 1;
  for (let k = 0; k < loop.length; k++) {
    const a = loop[k]! * 3, b = loop[(k + 1) % loop.length]! * 3;
    const ex = wv[b]! - wv[a]!, ey = wv[b + 1]! - wv[a + 1]!, ez = wv[b + 2]! - wv[a + 2]!;
    const [cx, cy, cz] = [ey * nz - ez * ny, ez * nx - ex * nz, ex * ny - ey * nx];
    const d0 = (v[0]! - wv[a]!) * cx + (v[1]! - wv[a + 1]!) * cy + (v[2]! - wv[a + 2]!) * cz;
    const d1 = (v[3]! - wv[a]!) * cx + (v[4]! - wv[a + 1]!) * cy + (v[5]! - wv[a + 2]!) * cz;
    if (d0 > 0 && d1 > 0) return;
    if (d0 > 0) m0 = Math.max(m0, d0 / (d0 - d1));
    if (d1 > 0) m1 = Math.min(m1, d0 / (d0 - d1));
  }
  if (m1 < m0) return;
  t.normal(-nx, -ny, -nz);
  for (const [id, m] of [[0, m0], [1, m1]] as const) {
    if (id && m1 - m0 < 1e-3) break;
    const x = v[0]! + (v[3]! - v[0]!) * m, y = v[1]! + (v[4]! - v[1]!) * m, z = v[2]! + (v[5]! - v[2]!) * m;
    const h = x * nx + y * ny + z * nz - wd[face]!;
    const gap = h - radius;
    const k = h - gap * 0.5;
    if (gap <= margin) t.add(x - nx * k, y - ny * k, z - nz * k, gap, id);
  }
}

const RANK = { ball: 0, capsule: 1, hull: 2, mesh: 3 } as const;
/** Fills `t` for two shapes, neither of them a surface. */
export function collide(a: Collider, b: Collider, margin: number, hint: Hint, t: Touch): void {
  t.count = 0;
  const [s, u] = [a.shape, b.shape];
  if (RANK[s.kind] > RANK[u.kind]) {
    collide(b, a, margin, hint, t);
    t.normal(-t.nx, -t.ny, -t.nz);
    clearBy(apart.gap, -apart.x, -apart.y, -apart.z);
    return;
  }
  if (s.kind === 'ball') {
    if (u.kind === 'ball') round(a.x, a.y, a.z, s.radius, b.x, b.y, b.z, u.radius, margin, 0, t);
    else if (u.kind === 'capsule') {
      const v = b.wv;
      onSegment(a.x, a.y, a.z, v[0]!, v[1]!, v[2]!, v[3]!, v[4]!, v[5]!);
      round(a.x, a.y, a.z, s.radius, near[0]!, near[1]!, near[2]!, u.radius, margin, 0, t);
    } else ballSolid(a, s.radius, b, margin, t);
  } else if (s.kind === 'capsule') {
    if (u.kind === 'capsule') capsuleCapsule(a, s.radius, b, u.radius, margin, t);
    else if (u.kind === 'hull') capsuleSolid(a, s.radius, b, u.hull, margin, t);
  } else if (s.kind === 'hull' && u.kind === 'hull') solidSolid(a, s.hull, b, u.hull, margin, hint, t);
}

/**
 * One triangle of a surface against a moving shape; the normal points from the surface to the shape. Things behind
 * the triangle are let go. Where triangles meet in a flat or hollow seam, the triangle's own normal is used, so
 * that nothing trips over a seam that is not there.
 */
export function collideTriangle(tri: Triangle, c: Collider, margin: number, hint: Hint, t: Touch): void {
  t.count = 0;
  const s = c.shape;
  const [nx, ny, nz] = [tri.wn[0]!, tri.wn[1]!, tri.wn[2]!];
  let above = nx * c.x + ny * c.y + nz * c.z - tri.wd[0]!;
  if (s.kind === 'hull' && s.hull.hollow) {
    above = 0;
    for (let i = 0; i < c.wv.length; i += 3) above += nx * c.wv[i]! + ny * c.wv[i + 1]! + nz * c.wv[i + 2]! - tri.wd[0]!;
  }
  if (above < 0) return;
  if (s.kind === 'ball') {
    const d = fromSolid(tri, Triangle.hull, c.x, c.y, c.z, s.radius + margin);
    const gap = d - s.radius;
    if (gap > margin) return;
    if (part >= 1000 && !tri.sharp[part - 1000] && way[0]! * nx + way[1]! * ny + way[2]! * nz < 0.9999) {
      // The neighbour across this seam has the ball on its own face.
      return;
    }
    t.normal(way[0]!, way[1]!, way[2]!);
    t.add(near[0]! + way[0]! * gap * 0.5, near[1]! + way[1]! * gap * 0.5, near[2]! + way[2]! * gap * 0.5, gap, 0);
    return;
  }
  if (s.kind === 'capsule') {
    capsuleSolid(c, s.radius, tri, Triangle.hull, margin, t, true);
    t.normal(-t.nx, -t.ny, -t.nz);
  } else if (s.kind === 'hull') solidSolid(tri, Triangle.hull, c, s.hull, margin, hint, t, true);
  if (!t.count) return;
  const lean = t.nx * nx + t.ny * ny + t.nz * nz;
  if (lean < 0.999 && !tri.sharp.every(Boolean)) {
    if (lean < 0.5) {
      t.count = 0;
      return;
    }
    t.normal(nx, ny, nz);
  }
}

const ways = { x: 0, y: 1, z: 0 };
/** Distance along a ray to a shape, or Infinity. The surface direction there is left in `hitNormal`. */
export const hitNormal: { x: number; y: number; z: number } = ways;
export function rayShape(c: Collider, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, far: number): number {
  const s = c.shape;
  const ballAt = (x: number, y: number, z: number, r: number): number => {
    const [ex, ey, ez] = [ox - x, oy - y, oz - z];
    const b = ex * dx + ey * dy + ez * dz;
    const disc = b * b - (ex * ex + ey * ey + ez * ez - r * r);
    const t = -b - Math.sqrt(disc);
    if (!(disc >= 0) || t < 0 || t > far) return Infinity;
    ways.x = (ex + dx * t) / r;
    ways.y = (ey + dy * t) / r;
    ways.z = (ez + dz * t) / r;
    return t;
  };
  if (s.kind === 'ball') return ballAt(c.x, c.y, c.z, s.radius);
  if (s.kind === 'capsule') {
    const { ax, ay, az } = c;
    const [ex, ey, ez] = [ox - c.x, oy - c.y, oz - c.z];
    const [da, ea] = [dx * ax + dy * ay + dz * az, ex * ax + ey * ay + ez * az];
    const [px, py, pz] = [dx - ax * da, dy - ay * da, dz - az * da];
    const [qx, qy, qz] = [ex - ax * ea, ey - ay * ea, ez - az * ea];
    const A = px * px + py * py + pz * pz, B = px * qx + py * qy + pz * qz, C = qx * qx + qy * qy + qz * qz - s.radius ** 2;
    const t = (-B - Math.sqrt(B * B - A * C)) / A;
    if (t >= 0 && t <= far && Math.abs(ea + da * t) <= s.half) {
      ways.x = (qx + px * t) / s.radius;
      ways.y = (qy + py * t) / s.radius;
      ways.z = (qz + pz * t) / s.radius;
      return t;
    }
    const v = c.wv;
    const first = ballAt(v[0]!, v[1]!, v[2]!, s.radius);
    const n = { ...ways };
    const second = ballAt(v[3]!, v[4]!, v[5]!, s.radius);
    if (first < second) Object.assign(ways, n);
    return Math.min(first, second);
  }
  if (s.kind === 'mesh') return Infinity;
  let enter = -Infinity, leave = far, face = -1;
  for (let f = 0; f < c.wd.length; f++) {
    const nx = c.wn[f * 3]!, ny = c.wn[f * 3 + 1]!, nz = c.wn[f * 3 + 2]!;
    const d = nx * dx + ny * dy + nz * dz;
    const h = c.wd[f]! - (nx * ox + ny * oy + nz * oz);
    if (Math.abs(d) < 1e-12) {
      if (h < 0) return Infinity;
      continue;
    }
    const t = h / d;
    if (d < 0 && t > enter) [enter, face] = [t, f];
    if (d > 0 && t < leave) leave = t;
    if (enter > leave) return Infinity;
  }
  if (face < 0 || enter < 0) return Infinity;
  ways.x = c.wn[face * 3]!;
  ways.y = c.wn[face * 3 + 1]!;
  ways.z = c.wn[face * 3 + 2]!;
  return enter;
}
