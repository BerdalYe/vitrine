import {
  BufferGeometry, CatmullRomCurve3, CircleGeometry, Color, CylinderGeometry, Float32BufferAttribute, Group, LatheGeometry, Mesh, MeshStandardMaterial, RingGeometry, SphereGeometry,
  TorusGeometry, TubeGeometry, Vector2, Vector3, type Material,
} from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { noise2 } from '../outdoor/noise';
import { buildThing, type Thing } from '../outdoor/things';
import { fromThree } from './convert';

/**
 * What stands beside the road, built with three.js and lit by the engine. Metres; the foot of a thing is at the origin,
 * a lamp's arm points along x. Names of materials say what they are made of (see `MADE_OF`).
 */

export const stuff = (name: string, color: number | [number, number, number], roughness: number, metalness = 0): MeshStandardMaterial =>
  new MeshStandardMaterial({ name, color: Array.isArray(color) ? new Color(...color) : new Color(color), roughness, metalness });

const WOOD = stuff('wood', [1, 1, 1], 0.88);
const ZINC = stuff('zinc', [0.46, 0.47, 0.48], 0.5, 0.75);
const HOUSING = stuff('plain housing', [0.36, 0.37, 0.375], 0.46, 0.25);
const RUBBER = stuff('plain rubber', [0.014, 0.014, 0.015], 0.62);
const BOX = stuff('plain box', [0.27, 0.28, 0.275], 0.52);
const GLASS = stuff('lamp', [0.55, 0.56, 0.55], 0.22);
const SNOW = stuff('snow', [0.86, 0.88, 0.92], 0.95);
const ORANGE = stuff('plastic', [0.78, 0.155, 0.012], 0.42);
const FOIL = stuff('foil', [0.80, 0.80, 0.79], 0.3);

/** Fine for those close by, coarse for those farther off. */
type Detail = 'fine' | 'coarse';

/** Lets pictures lie on a shape in metres. */
function metres<T extends BufferGeometry>(g: T, across: number, along: number): T {
  const uv = g.getAttribute('uv');
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * across, uv.getY(i) * along);
  return g;
}
export function mesh(g: BufferGeometry, m: Material, at: [number, number, number] = [0, 0, 0], thin?: number): Mesh {
  const o = new Mesh(g, m);
  o.position.set(...at);
  if (thin !== undefined) o.userData['thin'] = thin;
  return o;
}
const path = (points: [number, number, number][], closed = false) => new CatmullRomCurve3(points.map((p) => new Vector3(...p)), closed, 'centripetal');
export function tube(points: [number, number, number][], radius: number, m: Material, steps: number, sides: number, closed = false): Mesh {
  const curve = path(points, closed);
  return mesh(metres(new TubeGeometry(curve, steps, radius, sides, closed), curve.getLength(), radius * Math.PI * 2), m, [0, 0, 0], radius);
}

/** A skin over ribs that stand along x. Each has a half width, and how far it reaches above and below a height. */
function loft(ribs: { x: number; y: number; wide: number; up: number; down: number }[], around: number): BufferGeometry {
  const at: number[] = [];
  const uv: number[] = [];
  const index: number[] = [];
  const round = (v: number, k: number) => Math.sign(v) * Math.abs(v) ** k;
  ribs.forEach((r, j) => {
    for (let i = 0; i <= around; i++) {
      // The seam lies underneath, where nobody looks.
      const a = (i / around) * Math.PI * 2 - Math.PI / 2;
      const s = Math.sin(a);
      at.push(r.x, r.y + (s > 0 ? r.up * round(s, 0.85) : r.down * round(s, 0.6)), -r.wide * round(Math.cos(a), 0.85));
      uv.push(r.x, i / around);
      if (j && i) {
        const p = j * (around + 1) + i;
        const q = p - around - 1;
        index.push(q - 1, p - 1, p, q - 1, p, q);
      }
    }
  });
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(at, 3));
  g.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

/** Heaped snow: a flattened ball, lumpy and heavier on one side. */
export function heap(wide: number, high: number, detail: Detail, seed: number, lop = 0.25): BufferGeometry {
  const g = detail === 'fine' ? new SphereGeometry(1, 20, 12) : new SphereGeometry(1, 8, 5);
  const p = g.getAttribute('position');
  for (let i = 0; i < p.count; i++) {
    const [x, y, z] = [p.getX(i), p.getY(i), p.getZ(i)];
    const k = 1 + 0.13 * noise2(x * 1.7 + seed, z * 1.7 + y, seed) + 0.05 * noise2(x * 5 + seed, z * 5 + y * 3, seed + 1);
    p.setXYZ(i, (x * k + lop * 0.4 * Math.max(y, 0)) * wide, (y > 0 ? y * high * k * (1 + lop * x) : y * high * 0.35), z * k * wide);
  }
  g.computeVertexNormals();
  return g;
}

/** A sheet-metal band clamped round the post. */
function band(radius: number, y: number, high: number, sides: number): Group {
  const g = new Group();
  const r = radius + 0.004;
  g.add(mesh(metres(new CylinderGeometry(r, r, high, sides, 1, true), r * Math.PI * 2, high), ZINC));
  for (const s of [1, -1]) {
    const rim = new RingGeometry(radius - 0.004, r, sides);
    rim.rotateX((-s * Math.PI) / 2);
    g.add(mesh(rim, ZINC, [0, (s * high) / 2, 0]));
  }
  g.position.y = y;
  return g;
}
/** A bolt with its nut, along z. */
function bolt(x: number, y: number, long: number): Group {
  const g = new Group();
  const shank = mesh(new CylinderGeometry(0.0055, 0.0055, long, 8), ZINC);
  shank.rotation.x = Math.PI / 2;
  g.add(shank);
  for (const s of [1, -1]) {
    const nut = new CylinderGeometry(0.012, 0.012, 0.01, 6).toNonIndexed();
    nut.computeVertexNormals();
    nut.rotateX(Math.PI / 2);
    g.add(mesh(nut, ZINC, [0, 0, s * (long / 2 - 0.012)]));
  }
  g.position.set(x, y, 0);
  return g;
}

const TOP = 8.1;
const DEEP = 0.6;
/** How thick the wooden post is at a height. */
const girth = (y: number) => 0.128 - (0.042 * (y + DEEP)) / (TOP + DEEP);
/** Where the cable from post to post hangs; as in street.wgsl. */
const HOOK: [number, number] = [-0.17, 7.86];

export function lampPost(detail: Detail): Group {
  const fine = detail === 'fine';
  const g = new Group();
  const sides = fine ? 24 : 7;

  const post = metres(new CylinderGeometry(girth(TOP), girth(-DEEP), TOP + DEEP, sides, fine ? 14 : 1, true), 1, 7);
  post.translate(0, (TOP - DEEP) / 2, 0);
  if (fine) {
    // Trees are not turned on a lathe.
    const p = post.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      const [x, y, z] = [p.getX(i), p.getY(i), p.getZ(i)];
      const a = Math.atan2(z, x);
      const k = 1 + 0.018 * Math.sin(a * 3 + y * 0.9) + 0.012 * Math.sin(a * 5 - y * 1.7);
      p.setXYZ(i, x * k + 0.006 * Math.sin(y * 0.8), y, z * k + 0.006 * Math.sin(y * 0.63 + 1));
    }
  }
  g.add(mesh(post, WOOD, [0, 0, 0], 0.1));
  const cut = new CircleGeometry(girth(TOP), sides);
  cut.rotateX(-Math.PI / 2);
  g.add(mesh(cut, WOOD, [0, TOP, 0]), mesh(heap(0.098, 0.085, detail, 3), SNOW, [0, TOP + 0.005, 0]));

  // A steel arm that climbs along the post and bends out over the road.
  const reach = girth(6.4) + 0.028;
  g.add(tube([[reach, 5.98, 0], [reach, 6.5, 0], [reach + 0.02, 6.88, 0], [0.38, 7.24, 0], [0.86, 7.48, 0], [1.45, 7.60, 0], [2.0, 7.655, 0]], 0.024, ZINC, fine ? 44 : 10, fine ? 12 : 5));
  g.add(tube([[0.52, 7.325, 0], [0.86, 7.499, 0.002], [1.45, 7.622, -0.002], [1.84, 7.655, 0]], 0.0175, SNOW, fine ? 24 : 6, fine ? 8 : 4));
  g.add(tube([[girth(7.9), 7.93, 0], [0.75, 7.735, 0], [1.42, 7.62, 0]], 0.006, ZINC, fine ? 8 : 2, fine ? 6 : 3));

  // The lamp.
  const [cx, cy] = [2.36, 7.665];
  const shell = ([
    [1.90, 0.034, 0.034, 0.034], [1.985, 0.036, 0.036, 0.036], [2.0, 0.042, 0.042, 0.036], [2.07, 0.075, 0.056, 0.030], [2.16, 0.120, 0.075, 0.026], [2.28, 0.148, 0.088, 0.024], [2.42, 0.156, 0.091, 0.024],
    [2.55, 0.146, 0.084, 0.024], [2.645, 0.115, 0.066, 0.024], [2.70, 0.070, 0.044, 0.020], [2.722, 0.024, 0.018, 0.010], [2.725, 0, 0, 0],
  ] as const).filter((_, i) => fine || i % 2 === 0 || i === 11);
  g.add(mesh(loft(shell.map(([x, wide, up, down]) => ({ x, y: cy, wide, up, down })), fine ? 32 : 10), HOUSING, [0, 0, 0], 0.1));
  const load = shell.filter(([x]) => x > 1.99);
  g.add(mesh(loft(load.map(([x, wide, up], i) => {
    const k = Math.min(1, (i / (load.length - 1)) * 4, (1 - i / (load.length - 1)) * 4);
    return { x: x + 0.004 * k, y: cy + up * 0.62, wide: wide * 0.90, up: up * 0.38 + 0.062 * k + 0.008 * noise2(x * 9, 2.2, 8), down: up * 0.25 };
  }), fine ? 24 : 8), SNOW));
  const bowl = fine ? new SphereGeometry(1, 40, 10, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2) : new SphereGeometry(1, 10, 3, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2);
  bowl.scale(0.215, 0.082, 0.122);
  g.add(mesh(bowl, GLASS, [cx, cy - 0.024, 0]));
  if (!fine) return g;

  const ring = (rx: number, rz: number) => Array.from({ length: 24 }, (_, i): [number, number, number] => [cx + Math.cos((i / 24) * Math.PI * 2) * rx, cy - 0.025, Math.sin((i / 24) * Math.PI * 2) * rz]);
  g.add(tube(ring(0.218, 0.125), 0.008, RUBBER, 56, 6, true));
  // An eye on top that switches it on at dusk.
  g.add(mesh(new CylinderGeometry(0.031, 0.035, 0.075, 18), RUBBER, [2.13, cy + 0.10, 0]), mesh(heap(0.035, 0.028, detail, 11), SNOW, [2.13, cy + 0.138, 0]));

  // Two clamps hold the arm.
  for (const y of [6.14, 6.62]) {
    g.add(band(girth(y) + 0.001, y, 0.045, 28), bolt(reach - 0.006, y, 0.13));
    g.add(mesh(new RoundedBoxGeometry(0.052, 0.045, 0.078, 2, 0.006), ZINC, [reach - 0.004, y, 0]));
  }
  // Hook and clamp for the cable, and the lead from there down round the post into the arm.
  const pin = new CylinderGeometry(0.008, 0.008, 0.30, 8);
  pin.rotateZ(Math.PI / 2);
  g.add(mesh(pin, ZINC, [-0.04, 7.925, 0]));
  const hook = new TorusGeometry(0.026, 0.0075, 8, 18, Math.PI * 1.35);
  hook.rotateZ(-Math.PI * 0.85);
  g.add(mesh(hook, ZINC, [HOOK[0], 7.90, 0]), mesh(new RoundedBoxGeometry(0.034, 0.05, 0.12, 2, 0.01), RUBBER, [HOOK[0], HOOK[1], 0]));
  g.add(tube([[HOOK[0], 7.85, 0.07], [-0.15, 7.70, 0.06], [-0.085, 7.45, 0.072], [-0.02, 7.1, 0.105], [0.065, 6.7, 0.088], [0.105, 6.3, 0.055], [0.125, 5.98, 0.035], [0.13, 5.86, 0.012], [reach, 5.9, 0], [reach, 6.0, 0]], 0.0065, RUBBER, 60, 6));

  // A fuse box at the height of a chest, with a steel pipe that keeps the plough off the cable below it.
  const face = girth(1.9);
  g.add(mesh(new RoundedBoxGeometry(0.095, 0.27, 0.155, 3, 0.012), BOX, [face + 0.05, 1.95, 0]), mesh(new RoundedBoxGeometry(0.108, 0.014, 0.172, 2, 0.005), BOX, [face + 0.052, 2.09, 0]));
  g.add(mesh(heap(0.075, 0.05, detail, 21, 0.1), SNOW, [face + 0.052, 2.098, 0]));
  g.add(tube([[face + 0.03, -0.4, 0], [face + 0.024, 0.8, 0], [face + 0.022, 1.82, 0]], 0.017, ZINC, 6, 12));
  for (const y of [0.75, 1.45]) g.add(band(girth(y) + 0.001, y, 0.02, 24), mesh(new RoundedBoxGeometry(0.02, 0.02, 0.06, 1, 0.003), ZINC, [girth(y) + 0.045, y, 0]));
  return g;
}

export function snowPole(detail: Detail): Group {
  const fine = detail === 'fine';
  const g = new Group();
  const [r, high, sides] = [0.0165, 1.75, fine ? 16 : 6];
  const rows = fine ? 9 : 4;
  const edge = [...Array.from({ length: rows }, (_, i) => new Vector2(r, (i / (rows - 1)) * (high - 0.02))), new Vector2(r * 0.82, high - 0.006), new Vector2(r * 0.42, high), new Vector2(0, high)];
  g.add(mesh(metres(new LatheGeometry(edge, sides), r * Math.PI * 2, high), ORANGE, [0, 0, 0], r));
  // Reflecting foil, wound once round and glued over itself.
  const foil = (y: number, tall: number) => {
    const c = new CylinderGeometry(r + 0.0007, r + 0.0007, tall, sides, 2, true);
    if (fine) {
      const p = c.getAttribute('position');
      for (let i = 0; i < p.count; i++) {
        const a = Math.atan2(p.getZ(i), p.getX(i));
        const k = a > 2.5 ? 1.05 : 1;
        p.setX(i, p.getX(i) * k);
        p.setZ(i, p.getZ(i) * k);
      }
    }
    return mesh(metres(c, r * Math.PI * 2, tall), FOIL, [0, y, 0], r);
  };
  g.add(foil(1.42, 0.17), foil(1.17, 0.05));
  g.add(mesh(heap(0.0235, 0.03, detail, 31), SNOW, [0, high - 0.004, 0], 0.0235));
  return g;
}

/** Everything beside the road, ready to be handed to the renderer. */
export function roadside(): { post: Thing; pole: Thing } {
  const levels = (make: (d: Detail) => Group) => buildThing([fromThree(make('fine')), fromThree(make('coarse'))]);
  return { post: levels(lampPost), pole: levels(snowPole) };
}
