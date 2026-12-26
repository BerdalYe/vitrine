import { mat4, type Mat4 } from '../math/mat';
import { v3, type Vec3 } from '../math/vec';

export interface Geometry {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  indices: Uint32Array;
}

/** Growable mesh used by the generators below. */
export class MeshBuilder {
  readonly p: number[] = [];
  readonly n: number[] = [];
  readonly t: number[] = [];
  readonly i: number[] = [];

  vertex(p: Vec3, n: Vec3, u = 0, v = 0): number {
    this.p.push(p[0], p[1], p[2]);
    this.n.push(n[0], n[1], n[2]);
    this.t.push(u, v);
    return this.p.length / 3 - 1;
  }
  tri(a: number, b: number, c: number): void {
    this.i.push(a, b, c);
  }
  quad(a: number, b: number, c: number, d: number): void {
    this.i.push(a, b, c, a, c, d);
  }
  build(): Geometry {
    return {
      positions: new Float32Array(this.p),
      normals: new Float32Array(this.n),
      uvs: new Float32Array(this.t),
      indices: new Uint32Array(this.i),
    };
  }
}

export function sphere(radius = 1, segments = 64): Geometry {
  const m = new MeshBuilder();
  const rings = segments >> 1;
  for (let y = 0; y <= rings; y++)
    for (let x = 0; x <= segments; x++) {
      const th = (y / rings) * Math.PI;
      const ph = (x / segments) * Math.PI * 2;
      const n: Vec3 = [Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph)];
      m.vertex(v3.scale(n, radius), n, x / segments, y / rings);
    }
  const w = segments + 1;
  for (let y = 0; y < rings; y++)
    for (let x = 0; x < segments; x++) {
      const a = y * w + x;
      if (y > 0) m.tri(a, a + 1, a + w + 1);
      if (y < rings - 1) m.tri(a, a + w + 1, a + w);
    }
  return m.build();
}

/** Flat rectangle in the XZ plane facing up. */
export function plane(width = 1, depth = 1, segments = 1): Geometry {
  const m = new MeshBuilder();
  for (let z = 0; z <= segments; z++)
    for (let x = 0; x <= segments; x++) {
      const u = x / segments;
      const v = z / segments;
      m.vertex([(u - 0.5) * width, 0, (v - 0.5) * depth], [0, 1, 0], u, v);
    }
  const w = segments + 1;
  for (let z = 0; z < segments; z++)
    for (let x = 0; x < segments; x++) {
      const a = z * w + x;
      m.quad(a, a + w, a + w + 1, a + 1);
    }
  return m.build();
}

/** Box whose edges and corners are true quarter rounds, so they catch light the way real edges do. */
export function roundedBox(size: Vec3, radius = 0.01, arc = 3): Geometry {
  const m = new MeshBuilder();
  const r = Math.min(radius, size[0] / 2, size[1] / 2, size[2] / 2);
  const inner: Vec3 = [size[0] / 2 - r, size[1] / 2 - r, size[2] / 2 - r];
  const steps: { t: number; side: number }[] = [];
  for (let i = 0; i <= arc; i++) steps.push({ t: Math.tan((-Math.PI / 4) * (1 - i / arc)), side: -1 });
  for (let i = 0; i <= arc; i++) steps.push({ t: Math.tan((Math.PI / 4) * (i / arc)), side: 1 });
  const n = steps.length;
  for (let axis = 0; axis < 3; axis++)
    for (const sign of [1, -1]) {
      const u = (axis + 1) % 3;
      const v = (axis + 2) % 3;
      const base = m.p.length / 3;
      for (const sv of steps)
        for (const su of steps) {
          const d: Vec3 = [0, 0, 0];
          d[axis] = sign;
          d[u] = su.t;
          d[v] = sv.t;
          const nrm = v3.norm(d);
          const p: Vec3 = [nrm[0] * r, nrm[1] * r, nrm[2] * r];
          p[axis]! += sign * inner[axis]!;
          p[u]! += su.side * inner[u]!;
          p[v]! += sv.side * inner[v]!;
          m.vertex(p, nrm, p[u]! / size[u]! + 0.5, p[v]! / size[v]! + 0.5);
        }
      for (let j = 0; j < n - 1; j++)
        for (let i = 0; i < n - 1; i++) {
          const a = base + j * n + i;
          if (sign > 0) m.quad(a, a + 1, a + n + 1, a + n);
          else m.quad(a, a + n, a + n + 1, a + 1);
        }
    }
  return m.build();
}

export interface LatheOptions {
  segments?: number;
  /** Radius multiplier by angle and height, for flutes, twists and hand-made wobble. */
  shape?: (angle: number, y: number, index: number) => number;
}

/** Spins a profile of [radius, y] points around Y. The profile runs so that outward is to its right. */
export function lathe(profile: [number, number][], opts: LatheOptions = {}): Geometry {
  const seg = opts.segments ?? 96;
  const shape = opts.shape ?? (() => 1);
  const m = new MeshBuilder();
  const at = (i: number, j: number): Vec3 => {
    const [r, y] = profile[Math.max(0, Math.min(profile.length - 1, i))]!;
    const a = (j / seg) * Math.PI * 2;
    const s = r * shape(a, y, i);
    return [Math.cos(a) * s, y, Math.sin(a) * s];
  };
  const rows = profile.length;
  for (let i = 0; i < rows; i++)
    for (let j = 0; j <= seg; j++) {
      const p = at(i, j);
      const dv = v3.sub(at(i + 1, j), at(i - 1, j));
      const du = v3.sub(at(i, j + 1), at(i, j - 1));
      let n = v3.norm(v3.cross(dv, du));
      if (profile[i]![0] < 1e-6 || v3.len(n) < 0.5) {
        const [r0] = profile[Math.max(0, i - 1)]!;
        n = [0, r0 < 1e-6 && i > 0 ? 1 : i === 0 ? -1 : 1, 0];
      }
      m.vertex(p, n, j / seg, i / (rows - 1));
    }
  const w = seg + 1;
  for (let i = 0; i < rows - 1; i++)
    for (let j = 0; j < seg; j++) {
      const a = i * w + j;
      if (profile[i]![0] > 1e-6) m.tri(a, a + w + 1, a + 1);
      if (profile[i + 1]![0] > 1e-6) m.tri(a, a + w, a + w + 1);
    }
  return m.build();
}

export function torus(radius = 1, tube = 0.3, segments = 96, sides = 48): Geometry {
  const m = new MeshBuilder();
  for (let i = 0; i <= segments; i++)
    for (let j = 0; j <= sides; j++) {
      const a = (i / segments) * Math.PI * 2;
      const b = (j / sides) * Math.PI * 2;
      const n: Vec3 = [Math.cos(a) * Math.cos(b), Math.sin(b), Math.sin(a) * Math.cos(b)];
      m.vertex(
        [Math.cos(a) * (radius + tube * Math.cos(b)), tube * Math.sin(b), Math.sin(a) * (radius + tube * Math.cos(b))],
        n,
        i / segments,
        j / sides,
      );
    }
  const w = sides + 1;
  for (let i = 0; i < segments; i++)
    for (let j = 0; j < sides; j++) {
      const a = i * w + j;
      m.quad(a, a + 1, a + w + 1, a + w);
    }
  return m.build();
}

export function transform(g: Geometry, matrix: Mat4): Geometry {
  const positions = new Float32Array(g.positions.length);
  const normals = new Float32Array(g.normals.length);
  const inv = mat4.invert(matrix);
  for (let i = 0; i < positions.length; i += 3) {
    const p = mat4.point(matrix, [g.positions[i]!, g.positions[i + 1]!, g.positions[i + 2]!]);
    const [x, y, z] = [g.normals[i]!, g.normals[i + 1]!, g.normals[i + 2]!];
    const n = v3.norm([
      inv[0]! * x + inv[1]! * y + inv[2]! * z,
      inv[4]! * x + inv[5]! * y + inv[6]! * z,
      inv[8]! * x + inv[9]! * y + inv[10]! * z,
    ]);
    positions.set(p, i);
    normals.set(n, i);
  }
  return { positions, normals, uvs: g.uvs, indices: g.indices };
}

export function merge(parts: Geometry[]): Geometry {
  const cat = (k: 'positions' | 'normals' | 'uvs') => {
    const out = new Float32Array(parts.reduce((s, g) => s + g[k].length, 0));
    let o = 0;
    for (const g of parts) {
      out.set(g[k], o);
      o += g[k].length;
    }
    return out;
  };
  const indices = new Uint32Array(parts.reduce((s, g) => s + g.indices.length, 0));
  let o = 0;
  let base = 0;
  for (const g of parts) {
    for (const i of g.indices) indices[o++] = i + base;
    base += g.positions.length / 3;
  }
  return { positions: cat('positions'), normals: cat('normals'), uvs: cat('uvs'), indices };
}

/** Area-weighted smooth normals for meshes that come without any. */
export function computeNormals(positions: Float32Array, indices: Uint32Array): Float32Array {
  const n = new Float32Array(positions.length);
  const at = (i: number): Vec3 => [positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!];
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [indices[i]!, indices[i + 1]!, indices[i + 2]!];
    const pa = at(a);
    const f = v3.cross(v3.sub(at(b), pa), v3.sub(at(c), pa));
    for (const k of [a, b, c]) for (let d = 0; d < 3; d++) n[k * 3 + d]! += f[d]!;
  }
  for (let i = 0; i < n.length; i += 3) n.set(v3.norm([n[i]!, n[i + 1]!, n[i + 2]!]), i);
  return n;
}

/** Random points spread evenly by area: returns xyz per point. */
export function sampleSurface(g: Geometry, count: number, random: () => number): Float32Array {
  const tris = g.indices.length / 3;
  const cdf = new Float64Array(tris);
  let total = 0;
  const at = (i: number): Vec3 => [g.positions[i * 3]!, g.positions[i * 3 + 1]!, g.positions[i * 3 + 2]!];
  for (let t = 0; t < tris; t++) {
    const a = at(g.indices[t * 3]!);
    total += v3.len(v3.cross(v3.sub(at(g.indices[t * 3 + 1]!), a), v3.sub(at(g.indices[t * 3 + 2]!), a)));
    cdf[t] = total;
  }
  const out = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const x = ((i + random()) / count) * total;
    let lo = 0;
    let hi = tris - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cdf[mid]! < x) lo = mid + 1;
      else hi = mid;
    }
    let u = random();
    let v = random();
    if (u + v > 1) [u, v] = [1 - u, 1 - v];
    const a = at(g.indices[lo * 3]!);
    const b = at(g.indices[lo * 3 + 1]!);
    const c = at(g.indices[lo * 3 + 2]!);
    for (let k = 0; k < 3; k++) out[i * 3 + k] = a[k]! * (1 - u - v) + b[k]! * u + c[k]! * v;
  }
  return out;
}

export function bounds(g: Geometry): { min: Vec3; max: Vec3 } {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < g.positions.length; i += 3)
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k]!, g.positions[i + k]!);
      max[k] = Math.max(max[k]!, g.positions[i + k]!);
    }
  return { min, max };
}

/** Signed volume of a closed mesh. */
export function volume(g: Geometry): number {
  let s = 0;
  const at = (i: number): Vec3 => [g.positions[i * 3]!, g.positions[i * 3 + 1]!, g.positions[i * 3 + 2]!];
  for (let i = 0; i < g.indices.length; i += 3)
    s += v3.dot(at(g.indices[i]!), v3.cross(at(g.indices[i + 1]!), at(g.indices[i + 2]!))) / 6;
  return s;
}
