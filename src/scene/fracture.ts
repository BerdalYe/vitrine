import { rng } from '../math/rng';
import { v3, type Vec3 } from '../math/vec';
import type { Geometry } from './geometry';
import { MeshBuilder } from './geometry';

export interface Shard {
  /** In the space of the whole slab, so solid textures run on through the cut. */
  geometry: Geometry;
  center: Vec3;
  site: Vec3;
}

type Face = { points: Vec3[]; interior: boolean };
interface Plane {
  n: Vec3;
  d: number;
  interior: boolean;
}

/** Keeps the part of a convex solid where n.p <= d and caps the cut. */
function clip(faces: Face[], { n, d, interior }: Plane): Face[] {
  const out: Face[] = [];
  const rim: Vec3[] = [];
  const eps = 1e-9;
  for (const f of faces) {
    const pts: Vec3[] = [];
    for (let i = 0; i < f.points.length; i++) {
      const a = f.points[i]!;
      const b = f.points[(i + 1) % f.points.length]!;
      const da = v3.dot(n, a) - d;
      const db = v3.dot(n, b) - d;
      if (da <= eps) pts.push(a);
      if ((da < -eps && db > eps) || (da > eps && db < -eps)) {
        const p = v3.lerp(a, b, da / (da - db));
        pts.push(p);
        rim.push(p);
      } else if (Math.abs(da) <= eps) rim.push(a);
    }
    if (pts.length >= 3) out.push({ points: pts, interior: f.interior });
  }
  const cap = rim.filter((p, i) => rim.findIndex((q) => v3.dist(p, q) < 1e-7) === i);
  if (cap.length >= 3 && out.length) {
    const c = v3.scale(cap.reduce((s, p) => v3.add(s, p)), 1 / cap.length);
    const u = v3.norm(v3.sub(cap[0]!, c));
    const w = v3.cross(n, u);
    cap.sort((p, q) => {
      const a = v3.sub(p, c);
      const b = v3.sub(q, c);
      return Math.atan2(v3.dot(a, w), v3.dot(a, u)) - Math.atan2(v3.dot(b, w), v3.dot(b, u));
    });
    out.push({ points: cap, interior });
  }
  return out;
}

export interface FractureOptions {
  size: Vec3;
  /** Edge rounding, matching the whole slab. */
  bevel: number;
  count: number;
  /** Where it was struck, in slab space. Pieces are smaller near it. */
  impact: Vec3;
  seed?: number;
  /** Size of triangles on broken faces, metres. */
  detail?: number;
  /** How far broken faces depart from flat, metres. */
  roughness?: number;
}

/** Splits a slab into closed pieces that fit back together exactly. */
export function fractureSlab(o: FractureOptions): Shard[] {
  const random = rng(o.seed ?? 1);
  const h: Vec3 = [o.size[0] / 2, o.size[1] / 2, o.size[2] / 2];
  const sites: Vec3[] = [];
  let guard = 0;
  while (sites.length < o.count && guard++ < o.count * 400) {
    const p: Vec3 = [(random() * 2 - 1) * h[0], (random() * 2 - 1) * h[1], (random() * 2 - 1) * h[2]];
    const far = v3.dist(p, o.impact) / v3.len(o.size);
    if (random() > 1 / (1 + 14 * far * far)) continue;
    sites.push(p);
  }

  const planes: Plane[] = [];
  const add = (n: Vec3, d: number) => planes.push({ n, d, interior: false });
  for (let a = 0; a < 3; a++)
    for (const s of [-1, 1]) {
      const n: Vec3 = [0, 0, 0];
      n[a] = s;
      add(n, h[a]!);
    }
  // Quarter-round edges as three flats each; shading normals below make them read as round.
  for (let a = 0; a < 3; a++)
    for (const s of [-1, 1])
      for (const t of [-1, 1])
        for (const ang of [22.5, 45, 67.5]) {
          const n: Vec3 = [0, 0, 0];
          const [i, j] = [(a + 1) % 3, (a + 2) % 3];
          n[i] = s * Math.cos((ang * Math.PI) / 180);
          n[j] = t * Math.sin((ang * Math.PI) / 180);
          add(n, Math.abs(n[i]!) * (h[i]! - o.bevel) + Math.abs(n[j]!) * (h[j]! - o.bevel) + o.bevel);
        }

  const start: Face[] = box([h[0] * 1.5, h[1] * 1.5, h[2] * 1.5]);
  return sites.map((site) => {
    let faces = planes.reduce(clip, start);
    for (const other of sites) {
      if (other === site || !faces.length) continue;
      const n = v3.norm(v3.sub(other, site));
      faces = clip(faces, { n, d: v3.dot(n, v3.scale(v3.add(site, other), 0.5)), interior: true });
    }
    const pts = faces.flatMap((f) => f.points);
    const center = v3.scale(pts.reduce((s, p) => v3.add(s, p), [0, 0, 0] as Vec3), 1 / Math.max(1, pts.length));
    return { geometry: mesh(faces, h, o), center, site };
  }).filter((s) => s.geometry.indices.length > 0);
}

function box(h: Vec3): Face[] {
  const out: Face[] = [];
  for (let a = 0; a < 3; a++)
    for (const s of [-1, 1]) {
      const [u, v] = [(a + 1) % 3, (a + 2) % 3];
      const ring = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => {
        const p: Vec3 = [0, 0, 0];
        p[a] = s * h[a]!;
        p[u] = x! * h[u]!;
        p[v] = y! * h[v]!;
        return p;
      });
      out.push({ points: s > 0 ? ring : ring.reverse(), interior: false });
    }
  return out;
}

/** Outward normal of a rounded box at a point on its skin. */
function skinNormal(p: Vec3, h: Vec3, r: number): Vec3 {
  const q = p.map((x, k) => Math.sign(x) * Math.max(Math.abs(x) - (h[k]! - r), 0)) as Vec3;
  return v3.len(q) > 1e-6 ? v3.norm(q) : [0, 1, 0];
}

/** Smooth pseudo-random displacement. Depends only on position, so both sides of a break match. */
function crumple(p: Vec3, amount: number): Vec3 {
  const f = (x: number, y: number, z: number) =>
    Math.sin(x * 13.1 + Math.sin(y * 9.7 + 1.3) * 1.7) * 0.5 +
    Math.sin(y * 27.3 + Math.sin(z * 21.1) * 1.9 + 0.7) * 0.28 +
    Math.sin(z * 53.9 + Math.sin(x * 47.3) * 1.6 + 2.1) * 0.15;
  return [f(p[0], p[1], p[2]) * amount, f(p[1] + 3.1, p[2], p[0]) * amount, f(p[2] + 5.7, p[0], p[1]) * amount];
}

function mesh(faces: Face[], h: Vec3, o: FractureOptions): Geometry {
  const m = new MeshBuilder();
  const detail = o.detail ?? 0.03;
  const rough = o.roughness ?? 0.006;
  const move = (p: Vec3): Vec3 => {
    // Zero at the slab's skin, so the outline and the polish stay perfect.
    const inside = Math.min(h[0] - Math.abs(p[0]), h[1] - Math.abs(p[1]), h[2] - Math.abs(p[2]));
    const k = Math.min(1, Math.max(0, (inside - o.bevel * 0.3) / 0.05));
    return k > 0 ? v3.add(p, crumple(p, rough * k * k * (3 - 2 * k))) : p;
  };
  const level = (a: Vec3, b: Vec3) => Math.max(1, Math.min(24, Math.round(v3.dist(a, b) / detail)));
  for (const f of faces) {
    // Split every edge by its own length first: neighbours then share the same points.
    const ring: Vec3[] = [];
    f.points.forEach((a, i) => {
      const b = f.points[(i + 1) % f.points.length]!;
      const n = level(a, b);
      const flip = a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
      for (let k = 0; k < n; k++) ring.push(flip > 0 ? v3.lerp(b, a, 1 - k / n) : v3.lerp(a, b, k / n));
    });
    const c = v3.scale(ring.reduce((s, p) => v3.add(s, p)), 1 / ring.length);
    const flat = polygonNormal(f.points);
    const rings = f.interior ? Math.max(1, Math.round(Math.max(...ring.map((p) => v3.dist(p, c))) / detail)) : 1;
    const at = (r: number, k: number): Vec3 => {
      const p = v3.lerp(ring[k % ring.length]!, c, r / rings);
      return move(p);
    };
    const u = f.interior ? 1 : 0;
    const normal = (r: number, k: number, p: Vec3): Vec3 => {
      if (!f.interior) return skinNormal(p, h, o.bevel);
      if (r === rings) return flat;
      const du = v3.sub(at(r, k + 1), at(r, k + ring.length - 1));
      const dv = v3.sub(at(Math.min(rings, r + 1), k), at(Math.max(0, r - 1), k));
      const n = v3.norm(v3.cross(du, dv));
      return v3.dot(n, flat) > 0.35 ? n : flat;
    };
    const base = m.p.length / 3;
    for (let r = 0; r < rings; r++)
      for (let k = 0; k < ring.length; k++) {
        const p = at(r, k);
        m.vertex(p, normal(r, k, p), u, 0);
      }
    const tip = move(c);
    const last = m.vertex(tip, f.interior ? flat : skinNormal(tip, h, o.bevel), u, 0);
    const n = ring.length;
    for (let r = 0; r < rings - 1; r++)
      for (let k = 0; k < n; k++) {
        const a = base + r * n + k;
        const b = base + r * n + ((k + 1) % n);
        m.quad(a, b, b + n, a + n);
      }
    for (let k = 0; k < n; k++) m.tri(base + (rings - 1) * n + k, base + (rings - 1) * n + ((k + 1) % n), last);
  }
  return m.build();
}

function polygonNormal(p: Vec3[]): Vec3 {
  let n: Vec3 = [0, 0, 0];
  for (let i = 1; i < p.length - 1; i++) n = v3.add(n, v3.cross(v3.sub(p[i]!, p[0]!), v3.sub(p[i + 1]!, p[0]!)));
  return v3.norm(n);
}

/** Index of the shard a point of the slab belongs to. */
export function shardAt(shards: Shard[], p: Vec3): number {
  let best = 0;
  let d = Infinity;
  for (let i = 0; i < shards.length; i++) {
    const s = shards[i]!.site;
    const q = (p[0] - s[0]) ** 2 + (p[1] - s[1]) ** 2 + (p[2] - s[2]) ** 2;
    if (q < d) {
      d = q;
      best = i;
    }
  }
  return best;
}
