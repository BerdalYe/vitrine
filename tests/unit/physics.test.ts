import { describe, expect, it } from 'vitest';
import { quat } from '../../src/math/mat';
import { rng } from '../../src/math/rng';
import { v3, type Vec3 } from '../../src/math/vec';
import { ball, block, capsule, cylinder, hull, surface, World, type Body, type Knock } from '../../src/physics';
import { convexHull } from '../../src/physics/hull';
import { bulk } from '../../src/physics/shape';
import { BoxTree } from '../../src/physics/tree';
import { plane, roundedBox } from '../../src/scene/geometry';

const G = 9.81;
const run = (w: World, seconds: number, each?: (t: number) => void) => {
  const n = Math.round(seconds / w.step);
  for (let i = 0; i < n; i++) {
    w.advance();
    each?.((i + 1) * w.step);
  }
};
const floor = (w: World, substance: Parameters<World['add']>[0]['substance'] = 'wood') =>
  w.add({ shape: block([40, 1, 40]), substance, position: [0, -0.5, 0], fixed: true });
const tilt = (b: Body) => Math.acos(Math.min(1, b.r11));
const speed = (b: Body) => v3.len(b.velocity);

describe('solids', () => {
  it('finds the box inside a rounded box, and its weight', () => {
    const h = convexHull(roundedBox([0.2, 0.1, 0.4], 0.0001).positions);
    const b = bulk({ kind: 'hull', hull: h });
    expect(b.volume).toBeCloseTo(0.008, 4);
    const exact = bulk(block([0.2, 0.1, 0.4]));
    b.second.forEach((v, i) => expect(v).toBeCloseTo(exact.second[i]!, 6));
  });
  it('merges flat faces and keeps every side closed', () => {
    const cube: number[] = [];
    for (let x = 0; x < 4; x++) for (let y = 0; y < 4; y++) for (let z = 0; z < 4; z++) cube.push(x, y, z);
    const h = convexHull(cube);
    expect([h.faces.length, h.verts.length / 3, h.edges.length / 4]).toEqual([6, 8, 12]);
  });
  it('holds random points inside their hull', () => {
    const r = rng(4);
    for (let k = 0; k < 20; k++) {
      const p = Array.from({ length: 90 }, () => r() - 0.5);
      const h = convexHull(p, 200);
      expect(h.verts.length / 3 - h.edges.length / 4 + h.faces.length).toBe(2);
      for (let i = 0; i < p.length; i += 3)
        for (let f = 0; f < h.offsets.length; f++)
          expect(h.normals[f * 3]! * p[i]! + h.normals[f * 3 + 1]! * p[i + 1]! + h.normals[f * 3 + 2]! * p[i + 2]!).toBeLessThan(h.offsets[f]! + 1e-3);
    }
  });
  it('weighs cylinders and capsules like the real ones', () => {
    const c = cylinder(0.3, 2, 200);
    const exact = bulk(c);
    const faceted = bulk({ kind: 'hull', hull: (c as { hull: ReturnType<typeof convexHull> }).hull });
    expect(faceted.volume / exact.volume).toBeCloseTo(1, 3);
    faceted.second.slice(0, 3).forEach((v, i) => expect(v / exact.second[i]!).toBeCloseTo(1, 2));
    expect(bulk(capsule(0.5, 0)).second[1]).toBeCloseTo(bulk(ball(0.5)).second[1], 10);
  });
  it('puts the centre of mass of two joined blocks where it belongs', () => {
    const w = new World();
    const b = w.add({ shape: [{ shape: block([1, 1, 1]), position: [2, 0, 0] }, { shape: block([1, 1, 1]), position: [4, 0, 0] }], position: [10, 0, 0] });
    expect(b.x).toBeCloseTo(13);
    expect(b.position[0]).toBeCloseTo(10);
    expect(b.toLocal(b.toWorld([1, 2, 3]))[2]).toBeCloseTo(3);
  });
});

describe('the box tree', () => {
  it('finds the same neighbours as looking at every pair', () => {
    const r = rng(9);
    const t = new BoxTree();
    const box = () => {
      const p = [r() * 10, r() * 10, r() * 10] as const;
      return [p[0], p[1], p[2], p[0] + r(), p[1] + r(), p[2] + r()] as const;
    };
    const boxes = Array.from({ length: 300 }, box);
    const ids = boxes.map((b, i) => t.add(i, ...b));
    for (let k = 0; k < 900; k++) {
      const i = Math.floor(r() * 300);
      boxes[i] = box();
      if (k % 3) t.move(ids[i]!, ...boxes[i]!);
      else {
        t.remove(ids[i]!);
        ids[i] = t.add(i, ...boxes[i]!);
      }
    }
    for (let i = 0; i < 300; i += 7) {
      const found: number[] = [];
      t.near(ids[i]!, (j) => found.push(j));
      const [a, b] = [boxes[i]!, boxes];
      const real = b.flatMap((c, j) => ([0, 1, 2].every((n) => a[n]! <= c[n + 3]! && c[n]! <= a[n + 3]!) ? [j] : []));
      expect(found.sort((x, y) => x - y)).toEqual(real);
    }
  });
});

describe('falling and flying', () => {
  it('falls as Galileo said', () => {
    const w = new World();
    const b = w.add({ shape: ball(0.1), position: [0, 100, 0], drag: 0, velocity: [3, 0, 0] });
    run(w, 2);
    expect(b.y).toBeCloseTo(100 - (G * 4) / 2, 1);
    expect(b.x).toBeCloseTo(6, 6);
  });
  it('tumbles like a racket in space, without losing energy or turning force', () => {
    const w = new World({ gravity: [0, 0, 0] });
    const b = w.add({ shape: block([0.4, 0.06, 1]), drag: 0, spinDrag: 0, spin: [6, 0.02, 0.01] });
    b.wx = 0.01;
    b.wz = 0.01;
    b.wy = 0.01;
    // The middle axis is the unstable one: here x.
    b.wx = 6;
    const e = b.energy;
    let low = 1;
    run(w, 10, () => (low = Math.min(low, b.r00)));
    expect(low).toBeLessThan(-0.9);
    expect(b.energy / e).toBeCloseTo(1, 3);
  });
});

describe('contact', () => {
  it('comes to rest on the floor and falls asleep', () => {
    for (const [shape, height] of [[ball(0.5), 0.5], [block([1, 1, 1]), 0.5], [cylinder(0.4, 1), 0.5], [capsule(0.2, 1), 0.7]] as const) {
      const w = new World();
      floor(w);
      const b = w.add({ shape, position: [0, height + 0.3, 0], });
      run(w, 3);
      if (shape.kind !== 'capsule') expect(b.y).toBeCloseTo(height, 2);
      expect(b.y).toBeGreaterThan(0.19);
      run(w, 25);
      expect(b.asleep).toBe(true);
    }
  });
  it('bounces back to the height its material allows', () => {
    for (const [substance, e] of [['steel', 0.93], ['rubber', 0.82], ['wood', 0.42]] as const) {
      const w = new World();
      floor(w, substance);
      const b = w.add({ shape: ball(0.05), substance, position: [0, 1.05, 0], drag: 0 });
      let hit = false;
      let top = 0;
      run(w, 1.2, () => {
        if (b.vy > 0) hit = true;
        if (hit) top = Math.max(top, b.y - 0.05);
      });
      expect(top, substance).toBeGreaterThan(e * e * 0.96);
      expect(top, substance).toBeLessThan(e * e * 1.04);
    }
  });
  it('lands flat when it falls flat', () => {
    const w = new World();
    floor(w);
    const b = w.add({ shape: block([1, 0.2, 1]), position: [0, 1, 0] });
    let most = 0;
    run(w, 2, () => (most = Math.max(most, tilt(b))));
    expect(most).toBeLessThan(0.002);
  });
  it('passes a knock on along a row of balls', () => {
    const w = new World({ gravity: [0, 0, 0] });
    const s = { density: 7850, friction: 0, bounce: 1, stiffness: 200, rolling: 0 };
    const row = Array.from({ length: 5 }, (_, i) => w.add({ shape: ball(0.02), substance: s, position: [i * 0.0401, 0, 0], drag: 0 }));
    row[0]!.x = -0.2;
    row[0]!.velocity = [1, 0, 0];
    run(w, 0.3);
    expect(row[4]!.vx).toBeCloseTo(1, 3);
    for (const b of row.slice(0, 4)) expect(Math.abs(b.vx)).toBeLessThan(1e-3);
  });
  it('stays on a gentle slope and slides down a steep one at the right pace', () => {
    for (const angle of [0.3, 0.6]) {
      const w = new World({ gravity: [G * Math.sin(angle), -G * Math.cos(angle), 0] });
      floor(w);
      const b = w.add({ shape: block([0.5, 0.2, 0.5]), position: [0, 0.1, 0], drag: 0 });
      run(w, 1);
      const a = Math.max(0, G * (Math.sin(angle) - 0.42 * Math.cos(angle)));
      expect(b.vx).toBeCloseTo(a, 1);
    }
  });
  it('rolls down a slope at the pace a ball and a cylinder should', () => {
    const angle = 0.15;
    for (const [shape, share, turn] of [[ball(0.1), 5 / 7, undefined], [cylinder(0.1, 0.3), 2 / 3, quat.axisAngle([1, 0, 0], Math.PI / 2)]] as const) {
      const w = new World({ gravity: [G * Math.sin(angle), -G * Math.cos(angle), 0] });
      const s = { density: 700, friction: 0.6, bounce: 0.3, stiffness: 10, rolling: 0 };
      floor(w, s);
      const b = w.add({ shape, substance: s, position: [0, 0.1, 0], rotation: turn, drag: 0, spinDrag: 0 });
      let high = 0;
      run(w, 2, () => (high = Math.max(high, Math.abs(b.y - 0.1))));
      expect(b.vx / (share * G * Math.sin(angle) * 2)).toBeCloseTo(1, 1);
      expect(Math.abs(b.wz) * 0.1).toBeCloseTo(b.vx, 1);
      expect(high).toBeLessThan(0.002);
    }
  });
  it('stops a fast ball at a thin wall', () => {
    for (const v of [20, 60, 150]) {
      const w = new World({ gravity: [0, 0, 0] });
      w.add({ shape: block([0.02, 4, 4]), fixed: true });
      const b = w.add({ shape: ball(0.05), position: [-3, 0.1, 0.1], velocity: [v, 0, 0] });
      const c = w.add({ shape: block([0.1, 0.1, 0.1]), position: [-3, 1.2, 1], velocity: [v, 0, 0], spin: [3, 9, 4] });
      run(w, 0.5);
      expect(b.x, `ball at ${v}`).toBeLessThan(0);
      expect(c.x, `block at ${v}`).toBeLessThan(0);
    }
  });
  it('reports a knock once, with its speed', () => {
    const w = new World();
    floor(w);
    w.add({ shape: ball(0.1), position: [0, 0.6, 0], drag: 0 });
    const knocks: Knock[] = [];
    w.onKnock = (k) => knocks.push(k);
    run(w, 0.4);
    expect(knocks.length).toBe(1);
    expect(knocks[0]!.speed).toBeCloseTo(Math.sqrt(2 * G * 0.5), 1);
    expect(knocks[0]!.point[1]).toBeCloseTo(0, 1);
  });
});

describe('stacks', () => {
  const tower = (w: World, n: number, size: Vec3) => {
    const r = rng(2);
    return Array.from({ length: n }, (_, i) => w.add({ shape: block(size), position: [(r() - 0.5) * size[0] * 0.06, size[1] * (i + 0.5) * 1.002, (r() - 0.5) * size[2] * 0.06] }));
  };
  it('keeps a tower of twenty standing, and lets it sleep', () => {
    const w = new World();
    floor(w);
    const t = tower(w, 20, [1, 0.5, 1]);
    run(w, 6);
    expect(t[19]!.y).toBeCloseTo(9.75, 1);
    expect(Math.max(...t.map(tilt))).toBeLessThan(0.02);
    expect(w.quiet).toBe(true);
  });
  it('does the same for toys a few centimetres big', () => {
    const w = new World({ scale: 0.04 });
    floor(w);
    const t = tower(w, 12, [0.06, 0.03, 0.06]);
    run(w, 4);
    expect(t[11]!.y).toBeCloseTo(0.345, 2);
    expect(w.quiet).toBe(true);
  });
  it('carries a weight twenty times heavier than what is under it', () => {
    const w = new World();
    floor(w);
    const legs = [-0.4, 0.4].map((x) => w.add({ shape: block([0.2, 1, 0.6]), mass: 5, position: [x, 0.5, 0] }));
    const top = w.add({ shape: block([1.2, 0.3, 0.6]), mass: 100, position: [0, 1.15, 0] });
    run(w, 3);
    expect(top.y).toBeCloseTo(1.15, 2);
    for (const l of legs) expect(tilt(l)).toBeLessThan(0.01);
  });
  it('tips over a leaning block and leaves a straight one', () => {
    const w = new World();
    floor(w);
    const lean = (a: number, x: number) => {
      const q = quat.axisAngle([0, 0, 1], a);
      return w.add({ shape: block([0.2, 1, 0.5]), rotation: q, position: [x, 0.5 * Math.cos(a) + 0.1 * Math.sin(Math.abs(a)) + 0.001, 0] });
    };
    // Tips once its centre is past the edge: tan a = 0.2.
    const [stays, falls] = [lean(0.15, 0), lean(0.25, 5)];
    run(w, 4);
    expect(tilt(stays)).toBeLessThan(0.02);
    expect(tilt(falls)).toBeGreaterThan(1.4);
  });
  it('wakes a sleeping stack when something hits it', () => {
    const w = new World();
    floor(w);
    const t = tower(w, 4, [0.5, 0.5, 0.5]);
    run(w, 3);
    expect(w.quiet).toBe(true);
    w.add({ shape: ball(0.2), substance: 'steel', position: [-4, 1.2, 0], velocity: [12, 1, 0] });
    run(w, 1.5);
    expect(Math.max(...t.map((b) => Math.abs(b.x)))).toBeGreaterThan(0.5);
  });
});

describe('joints', () => {
  it('swings a pendulum in the time its length asks for', () => {
    const w = new World();
    const b = w.add({ shape: ball(0.02), substance: 'steel', position: [Math.sin(0.1), -Math.cos(0.1), 0], drag: 0, spinDrag: 0 });
    w.link(null, b, [0, 0, 0], b.position);
    const crossings: number[] = [];
    let last = b.x;
    run(w, 10, (t) => {
      if (last > 0 && b.x <= 0) crossings.push(t);
      last = b.x;
    });
    const period = (crossings[4]! - crossings[0]!) / 4;
    expect(period).toBeCloseTo(2 * Math.PI * Math.sqrt(1 / G) * (1 + 0.01 / 16), 2);
    expect(Math.hypot(b.x, b.y)).toBeCloseTo(1, 3);
  });
  it('hangs a heavy ball from a chain of light links', () => {
    const w = new World({ scale: 0.05 });
    let last: Body | null = null;
    for (let i = 0; i < 12; i++) {
      const b = w.add({ shape: capsule(0.004, 0.03), position: [0, -0.015 - i * 0.03, 0], mass: 0.004 });
      w.pin(last, b, [0, -i * 0.03, 0]);
      last = b;
    }
    const weight = w.add({ shape: ball(0.03), mass: 0.4, position: [0, -0.39, 0] });
    w.pin(last, weight, [0, -0.36, 0]);
    w.link(null, weight, [0, 0, 0], [0, -0.36, 0], { slack: true });
    weight.velocity = [1, 0, 0];
    let far = 0;
    run(w, 4, () => (far = Math.max(far, Math.hypot(weight.x, weight.y, weight.z))));
    expect(far).toBeLessThan(0.393);
    expect(far).toBeGreaterThan(0.387);
  });
  it('turns a door about its hinge and stops it at its limit', () => {
    const w = new World();
    const door = w.add({ shape: block([1, 2, 0.05]), position: [0.5, 0, 0], drag: 0, spinDrag: 0 });
    const h = w.hinge(null, door, [0, 0, 0], [0, 1, 0], { limits: [-0.5, 1.2] });
    door.push([0, 0, -60], [1, 0, 0]);
    let most = 0;
    run(w, 3, () => (most = Math.max(most, h.angle)));
    expect(most).toBeGreaterThan(1.1);
    expect(most).toBeLessThan(1.25);
    expect(Math.abs(door.y)).toBeLessThan(0.002);
    expect(tilt(door)).toBeLessThan(0.005);
  });
  it('drives a wheel at its motor speed', () => {
    const w = new World();
    const wheel = w.add({ shape: cylinder(0.3, 0.1), rotation: quat.axisAngle([1, 0, 0], Math.PI / 2) });
    w.hinge(null, wheel, [0, 0, 0], [0, 0, 1], { motor: { speed: 5, torque: 100 } });
    run(w, 1);
    expect(wheel.wz).toBeCloseTo(5, 1);
  });
  it('holds two halves together with a weld', () => {
    const w = new World();
    const a = w.add({ shape: block([0.5, 0.5, 0.5]), fixed: true });
    const b = w.add({ shape: block([1, 0.2, 0.2]), position: [0.75, 0, 0] });
    w.weld(a, b, [0.25, 0, 0]);
    run(w, 2);
    expect(b.position[0]).toBeCloseTo(0.75, 2);
    expect(b.position[1]).toBeCloseTo(0, 1);
  });
  it('holds a thing where the fingers are, however heavy it is', () => {
    // In a world of ten centimetres to the unit, as the blocks use it, any sag of the grip shows ten times over.
    const w = new World({ gravity: [0, -98.1, 0], scale: 0.4 });
    for (const [x, substance] of [[0, 'wood'], [5, 'steel']] as const) {
      const b = w.add({ shape: block([0.4, 0.4, 0.4]), position: [x, 2, 0], substance });
      const g = w.grab(b, [x + 0.1, 2.2, 0]);
      g.target = [x + 0.3, 3, 0];
      run(w, 2.5);
      expect(v3.len(v3.sub(g.at, g.target))).toBeLessThan(0.01);
      w.release(g);
    }
  });

  it('carries what the hand holds, and lets it fly when let go', () => {
    const w = new World({ scale: 0.05 });
    floor(w);
    const b = w.add({ shape: block([0.05, 0.05, 0.05]), position: [0, 0.025, 0] });
    const g = w.grab(b, [0, 0.05, 0]);
    run(w, 1, (t) => (g.target = [t * 0.5, 0.05 + t * 0.5, 0]));
    expect(v3.dist(g.at, g.target)).toBeLessThan(0.04);
    w.release(g);
    expect(speed(b)).toBeGreaterThan(0.5);
    run(w, 3);
    expect(b.y).toBeCloseTo(0.025, 2);
  });
});

describe('surfaces', () => {
  it('rolls over seams between triangles without a bump', () => {
    const w = new World({ scale: 0.1 });
    w.add({ shape: surface(plane(4, 4, 23)), fixed: true });
    const b = w.add({ shape: ball(0.05), substance: 'steel', position: [-1.5, 0.05, 0.31], velocity: [1.5, 0, 0.02], drag: 0 });
    let high = 0;
    let slow = 9;
    run(w, 1.5, (t) => {
      high = Math.max(high, Math.abs(b.y - 0.05));
      if (t < 1.4) slow = Math.min(slow, b.vx);
    });
    expect(high).toBeLessThan(0.001);
    // 5/7 of the speed is left once it rolls, less a little for the softness of the wood.
    expect(slow).toBeGreaterThan(0.93);
  });
  it('slides a block over the same seams', () => {
    const w = new World({ scale: 0.1 });
    w.add({ shape: surface(plane(4, 4, 23)), substance: 'ice', fixed: true });
    const b = w.add({ shape: block([0.2, 0.1, 0.2]), substance: 'ice', position: [-1.5, 0.05, 0.31], velocity: [1.5, 0, 0], drag: 0 });
    let most = 0;
    run(w, 1.5, () => (most = Math.max(most, tilt(b))));
    expect(most).toBeLessThan(0.01);
    expect(b.x).toBeGreaterThan(0.2);
    expect(b.y).toBeCloseTo(0.05, 2);
  });
});

describe('the world', () => {
  it('sees what a ray hits first', () => {
    const w = new World();
    floor(w);
    const b = w.add({ shape: ball(0.5), position: [0, 0.5, 0] });
    w.add({ shape: cylinder(0.5, 1), position: [0, 0.5, -3] });
    const h = w.ray([0, 0.5, 5], [0, 0, -1])!;
    expect(h.body).toBe(b);
    expect(h.distance).toBeCloseTo(4.5, 6);
    expect(h.normal[2]).toBeCloseTo(1, 6);
    expect(w.ray([0, 3, 5], [0, 0, -1])).toBeNull();
    expect(w.ray([4, 3, 0], [0, -1, 0])!.point[1]).toBeCloseTo(0, 6);
  });
  it('does exactly the same thing twice', () => {
    const go = () => {
      const w = new World({ scale: 0.1 });
      floor(w);
      const r = rng(5);
      const all = Array.from({ length: 40 }, (_, i) =>
        w.add({ shape: [ball(0.05), block([0.1, 0.06, 0.12]), cylinder(0.05, 0.1), capsule(0.03, 0.08)][i % 4]!, position: [(r() - 0.5) * 0.3, 0.2 + i * 0.09, (r() - 0.5) * 0.3], spin: [r() * 9, r() * 9, r() * 9] }));
      run(w, 3);
      return all.map((b) => [b.x, b.y, b.z, b.qx]);
    };
    const a = go();
    expect(go()).toEqual(a);
    for (const [x, y, z] of a) {
      expect(y).toBeGreaterThan(0.02);
      expect(Math.hypot(x!, z!)).toBeLessThan(20);
    }
  });
  it('settles a heap of everything and goes quiet', () => {
    const w = new World({ scale: 0.1 });
    floor(w);
    const r = rng(8);
    for (let i = 0; i < 60; i++)
      w.add({ shape: [hull(Array.from({ length: 36 }, () => (r() - 0.5) * 0.12)), block([0.1, 0.06, 0.12]), cylinder(0.05, 0.1), block([0.08, 0.08, 0.08])][i % 4]!, position: [(r() - 0.5) * 0.4, 0.2 + i * 0.05, (r() - 0.5) * 0.4] });
    run(w, 30);
    expect(w.bodies.filter((b) => !b.asleep && !b.fixed).length).toBe(0);
  });
  it('forgets what is removed', () => {
    const w = new World();
    const f = floor(w);
    const b = w.add({ shape: block([1, 1, 1]), position: [0, 0.5, 0] });
    run(w, 2);
    w.remove(f);
    run(w, 1);
    expect(b.y).toBeLessThan(-3);
    w.clear();
    expect(w.bodies.length).toBe(0);
  });

  it('carries a roof on a vault of wedges whose own centres lie outside them', () => {
    const w = new World({ scale: 0.04 });
    w.add({ shape: block([1, 1, 1]), position: [0, -0.5, 0], fixed: true });
    // Six wedges fanned out from a point on the table, cut off level at the top.
    const n = 6;
    const [half, high] = [0.04, 0.04];
    const at = (k: number, r: number): [number, number] => { const a = Math.PI - (k / n) * Math.PI; return [r * Math.cos(a), r * Math.sin(a)]; };
    const out = (k: number): [number, number] => { const [x, y] = at(k, 1); const s = Math.min(half / Math.max(Math.abs(x), 1e-9), high / Math.max(y, 1e-9)); return [x * s, y * s]; };
    const wedge = (p: [number, number][]) => hull(p.flatMap(([x, y]) => [x, y, -0.02, x, y, 0.02]));
    const vault = w.add({ shape: Array.from({ length: n }, (_, k) => ({ shape: wedge([at(k, 0.02), at(k + 1, 0.02), out(k + 1), out(k)]) })), position: [0, 0, 0] });
    const roof = w.add({ shape: wedge([[-0.03, 0], [0.03, 0], [0, 0.03]]), position: [0.002, high, 0] });
    run(w, 3);
    expect(roof.r11).toBeGreaterThan(0.9999);
    expect(roof.toWorld([0, 0, 0])[1]).toBeCloseTo(high, 3);
    expect(vault.r11).toBeGreaterThan(0.9999);
    expect(w.quiet).toBe(true);
  });
});
