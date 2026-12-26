import { Engine, mat4, merge, plane, quat, Scene, type Geometry, type GPU, type Level, type Mat4, type Node, type Quat, type Vec3 } from '../../src';
import { anglesAt, type Angles } from './movement';
import * as P from './parts';
import './surfaces';

/** What the scroll position asks of the watch. */
export interface State {
  /** 0 closed .. 1 every layer apart. */
  open: number;
  /** 0..1: rotor, bridges and back lifted out of the picture. */
  lift: number;
  /** 0..1: strap taken off. */
  bare: number;
}

/** How far each layer moves along the watch's axis when it opens, from the wearer's side to the back. */
const LAYERS = {
  crystal: 2.02, bezel: 1.6, second: 1.24, minute: 1.08, hour: 0.92, dial: 0.56, plate: 0.16, train: -0.16, cock: -0.46, bridges: -0.6, rotor: -1.02, case: -1.5, strapA: -1.5, strapB: -1.5, back: -2.1,
};
type Layer = keyof typeof LAYERS;
const LIFTED = new Set<Layer>(['bridges', 'rotor', 'back']);
const FLAT = quat.axisAngle([1, 0, 0], Math.PI / 2);

interface Part { node: Node; layer: Layer; turn?: () => number; at: Vec3 }

export class Watch {
  readonly scene: Scene;
  /** Pieces that a watchmaker would lay out on the bench. */
  readonly pieces: number;
  /** World matrix of the watch. */
  matrix: Mat4 = mat4.identity();

  static async create(gpu: GPU, level: Level): Promise<Watch> {
    const scene = new Scene();
    const angles = anglesAt(0);
    const { parts, pieces } = Watch.build(scene, angles);
    const engine = await Engine.create(gpu, scene, level);
    const w = new Watch(engine, parts, angles, pieces);
    await engine.ready();
    return w;
  }

  private constructor(readonly engine: Engine, private readonly parts: Part[], private readonly angles: Angles, pieces: number) {
    this.scene = engine.scene;
    this.pieces = pieces;
    engine.refine = false;
    Object.assign(engine.film, { bloom: 0.045, grain: 0.02, vignette: 1, fringe: 0.004, saturation: 1.12, contrast: 1.2 });
  }

  private static build(s: Scene, a: Angles): { parts: Part[]; pieces: number } {
    const steel: Vec3 = [0.6, 0.585, 0.565];
    const polished = s.material({ baseColor: steel, metallic: 1, roughness: 0.07 });
    const brushed = s.material({ baseColor: steel, metallic: 1, roughness: 0.24, program: 'brushed', params: [0.16, 0.24, 0, 0] });
    const cut = s.material({ baseColor: steel, metallic: 1, roughness: 0.2, program: 'brushed', params: [0.14, 0.06, 1, 0] });
    const gilt = s.material({ baseColor: [0.86, 0.6, 0.31], metallic: 1, roughness: 0.2, program: 'brushed', params: [0.16, 0.08, 1, 0] });
    const gold = s.material({ baseColor: [0.9, 0.62, 0.32], metallic: 1, roughness: 0.1 });
    const blued = s.material({ baseColor: [0.028, 0.075, 0.36], metallic: 1, roughness: 0.13 });
    const rhodium = s.material({ baseColor: [0.6, 0.575, 0.54], metallic: 1, roughness: 0.22, program: 'stripes', params: [0.17, 0, 0, 0] });
    const spotted = s.material({ baseColor: [0.56, 0.54, 0.51], metallic: 1, roughness: 0.24, program: 'perlage', params: [0.24, 0, 0, 0] });
    const blue = s.material({ baseColor: [0.035, 0.12, 0.38], metallic: 1, roughness: 0.3, program: 'dial' });
    const ruby = s.material({ baseColor: [0.42, 0.004, 0.03], roughness: 0.2, clearcoat: 1, clearcoatRoughness: 0.03 });
    const sapphire = s.material({ transmission: 1, thin: true, ior: 1.19, roughness: 0.03 });
    const leather = s.material({ baseColor: [0.105, 0.043, 0.02], roughness: 0.46, program: 'leather' });
    const suede = s.material({ baseColor: [0.062, 0.036, 0.024], roughness: 0.95 });

    const parts: Part[] = [];
    let pieces = 0;
    const put = (layer: Layer, geometry: Geometry, material: number, o: { at?: Vec3; turn?: () => number; shadow?: boolean; count?: number } = {}) => {
      parts.push({ node: s.add({ geometry, material, castShadow: o.shadow ?? true }), layer, at: o.at ?? [0, 0, 0], ...(o.turn && { turn: o.turn }) });
      pieces += o.count ?? 1;
    };
    put('crystal', P.crystal(), sapphire, { shadow: false });
    put('bezel', P.bezel(), polished);
    put('bezel', P.flange(), brushed);
    put('second', P.secondHand(), blued, { turn: () => a.second });
    put('minute', P.minuteHand(), polished, { turn: () => a.minute });
    put('hour', P.hourHand(), polished, { turn: () => a.hour });
    put('dial', P.dial(), blue);
    put('dial', P.indices(), polished, { count: 13 });
    put('dial', P.heart(), polished);

    const { barrel, center, third, fourth, escape } = P.TRAIN;
    const front = (list: P.Pivot[], y: number) => ({
      jewels: merge(list.map((q) => P.at(P.jewel(q.r), [q.x, y, q.z]))),
      settings: merge(list.map((q) => P.at(P.setting(q.r), [q.x, y, q.z]))),
    });
    const backs = (list: P.Pivot[], y: number) => ({
      jewels: merge(list.map((q) => P.at(P.jewel(q.r), [q.x, y, q.z], Math.PI, [1, 0, 0]))),
      settings: merge(list.map((q) => P.at(P.setting(q.r), [q.x, y, q.z], Math.PI, [1, 0, 0]))),
    });
    const pivot = (q: readonly [number, number], r: number): P.Pivot => ({ x: q[0], z: q[1], r });
    const train = [pivot(third.at, 0.026), pivot(fourth.at, 0.024), pivot(escape.at, 0.021)];
    const screws = (list: [number, number, number][], r: number, y: number) =>
      merge(list.map(([x, z, turn]) => P.at(P.at(P.screw(r), [0, 0, 0], turn), [x, y, z], Math.PI, [1, 0, 0])));

    put('plate', P.plate(), spotted);
    const held = front([...train], 0.05);
    put('plate', held.jewels, ruby, { count: 3 });
    put('plate', held.settings, gold, { count: 3 });
    put('plate', P.heartBridge(), polished);
    const heart = front([pivot(P.BALANCE, 0.02)], 0.038);
    put('plate', heart.jewels, ruby);
    put('plate', heart.settings, gold);

    const wheel = (t: { teeth: number; r: number; at: readonly number[] }, y: number, turn: () => number, spokes = 5) =>
      put('train', P.at(P.wheel(t.teeth, t.r, spokes), [0, y, 0]), gilt, { at: [t.at[0]!, 0, t.at[1]!], turn });
    const axle = (t: { at: readonly number[]; pinion: number }, r: number, y: number, turn: () => number) =>
      put('train', P.axle(t.pinion, r, -0.165, 0.045, y), polished, { at: [t.at[0]!, 0, t.at[1]!], turn });
    put('train', P.barrel(), cut, { at: [barrel.at[0], 0, barrel.at[1]], turn: () => a.barrel, count: 3 });
    wheel(center, -0.075, () => a.center);
    axle(center, barrel.r / 8, -0.03, () => a.center);
    wheel(third, -0.03, () => a.third);
    axle(third, center.r / 8, -0.075, () => a.third);
    wheel(fourth, -0.1, () => a.fourth);
    axle(fourth, third.r / 7.5, -0.03, () => a.fourth);
    put('train', P.at(P.escapeWheel(), [0, -0.015, 0]), polished, { at: [escape.at[0], 0, escape.at[1]], turn: () => a.escape });
    axle(escape, fourth.r / 9, -0.1, () => a.escape);
    put('train', P.at(P.fork(), [0, -0.022, 0]), polished, { at: [P.FORK[0], 0, P.FORK[1]], turn: () => a.fork });
    put('train', P.at(P.pallets(), [0, -0.022, 0]), ruby, { at: [P.FORK[0], 0, P.FORK[1]], turn: () => a.fork, count: 2 });
    put('train', P.at(P.balance(), [0, -0.045, 0]), gilt, { at: [P.BALANCE[0], 0, P.BALANCE[1]], turn: () => a.balance, count: 14 });
    put('train', P.at(P.hairspring(), [0, -0.077, 0]), blued, { at: [P.BALANCE[0], 0, P.BALANCE[1]] });

    put('cock', P.cock(), rhodium);
    const top = backs([pivot(P.BALANCE, 0.026)], -0.168);
    put('cock', top.jewels, ruby);
    put('cock', top.settings, gold);
    put('cock', screws([[-0.5, 0.46, 0.7]], 0.038, -0.158), blued);

    put('bridges', P.bridges(), rhodium, { count: 2 });
    const set = backs([...train, pivot(center.at, 0.032), pivot(barrel.at, 0.036)], -0.168);
    put('bridges', set.jewels, ruby, { count: 5 });
    put('bridges', set.settings, gold, { count: 5 });
    const ringAt = (r: number, list: number[]) => list.map((q, i): [number, number, number] => [r * Math.cos(q), r * Math.sin(q), i * 1.9 + 0.4]);
    put('bridges', screws(ringAt(0.68, [-0.62, 0.42, 2.85, 3.95, 4.95]), 0.04, -0.158), blued, { count: 5 });
    put('rotor', P.rotor(), rhodium, { turn: () => a.minute * 0.25 + 0.5, count: 3 });

    put('case', P.caseBody(), brushed);
    put('case', P.crown(), polished);
    put('case', P.bars(), polished, { count: 2 });
    put('strapA', P.strap(1), leather);
    put('strapB', P.strap(-1), leather);
    put('back', P.back(), brushed);
    put('back', P.backCrystal(), sapphire, { shadow: false });
    put('back', screws(ringAt(0.868, [0.3, 1.35, 2.4, 3.44, 4.49, 5.54]), 0.03, -0.246), polished, { count: 6 });

    s.add({ geometry: plane(26, 18), material: suede, position: [0, 0, -4.6], rotation: quat.axisAngle([1, 0, 0], Math.PI / 2), castShadow: false });
    // A photographer's set: a large softbox above, a tall strip to one side, a warm one behind for the edges.
    s.lights.push({ position: [-2.7, 3.7, 3.4], target: [0, 0, 0], width: 3.4, height: 2, radiance: [15, 14.8, 14.6], visible: true, offCamera: true, shadow: true });
    s.lights.push({ position: [4.2, 0.2, 1.6], target: [0, 0, 0], width: 0.7, height: 4.6, radiance: [10, 11, 13], visible: true, offCamera: true, shadow: true });
    s.lights.push({ position: [1.4, 3.6, -3.2], target: [-0.4, -0.6, -0.4], width: 4.4, height: 0.9, radiance: [26, 17, 10.5], visible: true, offCamera: true, shadow: true });
    s.sky = { zenith: [0.5, 0.5, 0.54], horizon: [0.22, 0.2, 0.19], ground: [0.035, 0.026, 0.02] };
    s.probeBounds = { min: [-3.2, -2.6, -4.2], max: [3.2, 3, 2.8] };
    s.probeCount = [9, 8, 9];
    return { parts, pieces };
  }

  /** Sets every wheel for a moment, given as seconds since midnight. */
  setTime(seconds: number): void {
    Object.assign(this.angles, anglesAt(seconds));
  }

  /** Puts every part in its place. `turn` is how the watch is held, `at` where. */
  apply(s: State, turn: Quat, at: Vec3 = [0, 0, 0]): void {
    this.matrix = mat4.compose(at, quat.mul(turn, FLAT), 1);
    let [near, far] = [0.3, 0.3];
    for (const p of this.parts) {
      const lift = LIFTED.has(p.layer) ? s.lift : 0;
      const strap = p.layer === 'strapA' ? 1 : p.layer === 'strapB' ? -1 : 0;
      p.node.visible = lift < 0.999 && (!strap || s.bare < 0.999);
      const along = LAYERS[p.layer] * Math.max(s.open, lift * 0.8);
      const local = mat4.compose([p.at[0], along, p.at[2] + strap * 4 * s.bare], quat.axisAngle([0, 1, 0], -(p.turn?.() ?? 0)), 1);
      const m = mat4.mul(this.matrix, local);
      m[13] = m[13]! + lift * lift * 5;
      p.node.matrix = m;
      near = Math.max(near, along);
      far = Math.max(far, -along);
    }
    // Keep the shadow detail on the watch itself.
    const [a, b] = [this.toWorld([0, near, 0]), this.toWorld([0, -far, 0])];
    const pad = 1.35;
    this.scene.bounds = { min: [0, 1, 2].map((i) => Math.min(a[i]!, b[i]!) - pad) as Vec3, max: [0, 1, 2].map((i) => Math.max(a[i]!, b[i]!) + pad) as Vec3 };
  }

  toWorld(p: Vec3): Vec3 {
    const m = this.matrix;
    return [0, 1, 2].map((i) => m[i]! * p[0] + m[4 + i]! * p[1] + m[8 + i]! * p[2] + m[12 + i]!) as Vec3;
  }
}
