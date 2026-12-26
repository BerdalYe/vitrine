import { Uniform, type Raster, type Resources } from '../core/pass';
import { mat4, type Mat4 } from '../math/mat';
import { v3, type Vec3 } from '../math/vec';
import cabinWgsl from './shaders/cabin.wgsl?raw';
import { Versions, type Version } from './lighter';
import type { Pictures } from './textures';
import { lieAt, WIDEST } from './wipers';

/** The packed inside of a car, with the light that reaches each corner already worked out. */
export interface CabinModel {
  lo: Vec3;
  size: Vec3;
  /** Names of the moving pieces; the first one stays with the body. */
  parts: string[];
  /** Where a piece turns and about which way. */
  pivots: Record<string, [Vec3, Vec3]>;
  /** Number of indices: what can be seen from outside, and small things that only count from the seats. */
  groups: [number, number];
  vertices: Uint32Array<ArrayBuffer>;
  indices: Uint32Array<ArrayBuffer>;
  /** How both wiper blades lie on the glass at every angle, see wipers.ts. */
  lies?: [Float32Array, Float32Array];
}

export interface CabinAssets {
  model: CabinModel;
  /** Dials and labels; what glows at night in the alpha channel. */
  print: ImageBitmap;
  /** Relief of grain, suede, carbon, webbing. */
  stuff: ImageBitmap[];
}

/** What the cabin shows, for one frame. */
export interface CabinState {
  /** Radians each moving piece has turned, by name. */
  turns: Record<string, number>;
  /** The steering column pulled up or pushed down, metres. */
  column: number;
  /** Without a steering wheel, for those who hold one of their own. */
  bare: boolean;
  /** Somebody sits in the driver's seat and wears its belts. */
  belted: boolean;
  /** Light behind the dials, 0..1. */
  dials: number;
  /** The reading lamp in the roof, 0..1. */
  reading: number;
  /** The lamp that asks for the next gear, 0..1. */
  shift: number;
  /** The figure in the foot of the rev counter: 1 for first gear and so on, -1 for reverse, 0 while none is in; `null` with the key off. */
  gear: number | null;
  /** Four small lamps: driving lights, handbrake, fuel, high beam. */
  lamps: [number, number, number, number];
  /** Metres since the start, and km/h. */
  trip: number;
  speed: number;
  wipers: Wipe;
  /** Snow that holds on to them, 0..1. */
  crust?: number;
  /** Light of the small screen on the dashboard, 0 while it is off, and whether it is there at all. */
  finder: number;
  finds: boolean;
}

export interface Wipe {
  /** Seconds since this wipe began, between one and the next, and for one stroke. */
  now: number;
  every: number;
  stroke: number;
  /** How dry the glass is, 0..1. */
  dry?: number;
}

/** Dots of the small screen on the dashboard. */
export const SCREEN: [number, number] = [384, 216];

export { WIDEST };

/** Which of the shader's figures stands for a gear: the tenth is an r, the eleventh an n, and 0 leaves it dark. */
export const gearSign = (gear: number | null): number => (gear === null ? 0 : gear < 0 ? 10 : gear === 0 ? 11 : gear);

/** Radians above rest. */
export function wiperAngle(w: Wipe): number {
  const t = w.now / w.stroke;
  return t > 0 && t < 2 ? (WIDEST * (1 - Math.cos(Math.PI * t))) / 2 : 0;
}
/**
 * Both of them: the passenger's hangs at the end of a longer rod and comes a moment later. On glass that is nearly dry the rubber
 * sticks and lets go, many times a second.
 */
export function wiperPair(w: Wipe): [number, number] {
  const t = w.now / w.stroke;
  const moving = t > 0 && t < 2 ? Math.sin(Math.PI * (t % 1)) : 0;
  const judder = (w.dry ?? 0) * 0.006 * moving * Math.sin(w.now * 2 * Math.PI * 21);
  return [wiperAngle(w) + judder, wiperAngle({ ...w, now: w.now - 0.03 * w.stroke }) + judder * 0.8].map((a) => Math.max(a, 0)) as [number, number];
}
/** Which way the lip is dragged over: -1 behind a blade that goes up, 1 on its way back, and over in a moment where it turns. */
export function dragged(w: Wipe): number {
  const t = w.now / w.stroke;
  return t <= 0 || t >= 2 ? 1 : Math.max(-1, Math.min(1, -9 * Math.sin(Math.PI * t)));
}

export async function unpackCabin(packed: ArrayBuffer): Promise<CabinModel> {
  const raw = await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer();
  const n = new DataView(raw).getUint32(0, true);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(raw, 4, n))) as Omit<CabinModel, 'vertices' | 'indices'> & { bytes: [number, number] };
  const at = 4 + n;
  const second = at + head.bytes[0] + (-head.bytes[0] & 3);
  const { lo, size, parts, pivots, groups } = head;
  return {
    lo, size, parts, pivots, groups,
    vertices: new Uint32Array(raw.slice(at, second)), indices: new Uint32Array(raw.slice(second, second + head.bytes[1])),
  };
}

/** A turn about a line through a point. */
export function about(p: Vec3, axis: Vec3, angle: number): Mat4 {
  const [x, y, z] = v3.norm(axis);
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  const t = 1 - c;
  const r = [t * x * x + c, t * x * y + s * z, t * x * z - s * y, t * x * y - s * z, t * y * y + c, t * y * z + s * x, t * x * z + s * y, t * y * z - s * x, t * z * z + c];
  const m = new Float32Array(16);
  for (let i = 0; i < 3; i++) m.set([r[i * 3]!, r[i * 3 + 1]!, r[i * 3 + 2]!, 0], i * 4);
  m.set([0, 1, 2].map((i) => p[i]! - (r[i]! * p[0] + r[3 + i]! * p[1] + r[6 + i]! * p[2])), 12);
  m[15] = 1;
  return m;
}

export class Cabin {
  state: CabinState = {
    turns: {}, column: 0, bare: false, belted: false, dials: 0, reading: 0, shift: 0, gear: null, lamps: [0, 0, 0, 0], trip: 0, speed: 0, wipers: { now: 9, every: 1e4, stroke: 0.62 }, finder: 0, finds: true,
  };
  /** What the small screen shows. */
  private readonly screen: GPUTexture;
  private broken = false;
  private readonly verts: GPUBuffer;
  private readonly shape: Versions;
  private print!: GPUTexture;
  private stuff!: GPUTexture;
  private readonly uniform: Uniform;
  private readonly mirrored: Uniform;
  private before: Mat4[] | null = null;
  private now: Mat4[] = [];

  constructor(private readonly device: GPUDevice, readonly model: CabinModel, assets: CabinAssets, pictures: Pictures, lighter?: Version[]) {
    const make = (label: string, data: Uint32Array<ArrayBuffer>, usage: number) => {
      const b = device.createBuffer({ label, size: data.byteLength, usage: usage | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(b, 0, data);
      return b;
    };
    this.verts = make('cabin', model.vertices, GPUBufferUsage.STORAGE);
    this.shape = new Versions(device, 'cabin', { index: make('cabin index', model.indices, GPUBufferUsage.INDEX), format: 'uint32', groups: model.groups }, lighter);
    this.wear(assets, pictures);
    this.screen = device.createTexture({
      label: 'finder', size: SCREEN, format: 'rgba8unorm-srgb', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    const floats = 8 + model.parts.length * 32 + 16 + 36;
    this.uniform = new Uniform(device, 'cabin', floats);
    this.mirrored = new Uniform(device, 'cabin, mirrored', floats);
  }

  /** Takes new pictures in place of the ones it has. */
  wear(assets: Omit<CabinAssets, 'model'>, pictures: Pictures): void {
    this.print?.destroy();
    this.stuff?.destroy();
    this.print = pictures.upload('dials', [assets.print]);
    this.stuff = pictures.upload('cabin stuff', assets.stuff);
  }
  get pictures(): GPUTexture[] {
    return [this.print, this.stuff];
  }
  /** Puts the same picture in another form in place of one it has. */
  replace(old: GPUTexture, now: GPUTexture): void {
    if (this.print === old) this.print = now;
    if (this.stuff === old) this.stuff = now;
  }

  /** Puts a new picture on the small screen: `SCREEN` dots. */
  tell(picture: HTMLCanvasElement): void {
    if (this.broken) return;
    try {
      this.device.queue.copyExternalImageToTexture({ source: picture }, { texture: this.screen }, SCREEN);
    } catch (e) {
      this.broken = true;
      console.info(`[vitrine] The screen in the car stays dark: ${(e as Error).message}`);
    }
  }

  static compile(make: (label: string, code: string) => Raster): Raster {
    return make('cabin', cabinWgsl);
  }

  /** Forgets where things were a frame ago. */
  cut(): void {
    this.before = null;
  }

  /**
   * `around`: light averaged over all directions, then how it leans to the car's right, up and back. `inside`: whether the lens sits in the car.
   */
  write(body: Mat4, bodyBefore: Mat4, around: [Vec3, Vec3, Vec3, Vec3], inside: number, adapted = 1): void {
    const { model, state } = this;
    const own = model.parts.map((name) => {
      const p = model.pivots[name];
      // Drawn as a single point it is gone.
      if (name === 'finder' && !state.finds) return new Float32Array(16);
      if (!p) return mat4.identity();
      const m = about(p[0], p[1], state.turns[name] ?? 0);
      if (name !== 'wheel') return m;
      if (state.bare) return m.fill(0, 0, 12);
      m[13]! += state.column;
      return m;
    });
    const before = this.before ?? own;
    this.now = own.map((m) => mat4.mul(body, m));
    const then = before.map((m) => mat4.mul(bodyBefore, m));
    this.before = own;
    const lean = 0.0021 * dragged(state.wipers);
    const pressed = (['wiperL', 'wiperR'] as const).flatMap((name, i) => [...(model.lies ? lieAt(model.lies[i]!, -(state.turns[name] ?? 0)) : [0, 0, 0]), lean]);
    const values = (mirror: number) => [
      ...model.lo, state.crust ?? 0, ...model.size, 0, ...this.now.flatMap((m) => [...m]), ...then.flatMap((m) => [...m]), ...mat4.invert(body),
      ...around[0], inside, ...around[1], state.belted ? 1 : 0, ...around[2], state.reading, ...around[3], 0,
      state.dials, state.shift, mirror, adapted, ...state.lamps, Math.floor(state.trip / 10) % 100000, Math.round(Math.abs(state.speed)), state.finder, gearSign(state.gear), ...pressed,
    ];
    this.uniform.set(values(0));
    this.mirrored.set(values(1));
  }

  draw(pass: GPURenderPassEncoder, how: Raster, rear: GPUTexture, o: { detail: boolean; mirror?: boolean; allowed?: number }): void {
    const res: Resources = {
      cabin: (o.mirror ? this.mirrored : this.uniform).buffer, verts: this.verts, printTex: this.print, stuffTex: this.stuff, rearTex: rear, finderTex: this.screen,
    };
    how.begin(pass, res);
    const { index, format, groups } = this.shape.within(o.detail ? 0 : (o.allowed ?? 0));
    pass.setIndexBuffer(index, format);
    pass.drawIndexed(groups[0]! + (o.detail ? groups[1]! : 0));
  }
}

/** The light around the car as four colours: its average, and how it leans along the car's own three directions. */
export function lightAround(sh: number[][], turn: number, sky: number, bounce: Vec3, body: Mat4): [Vec3, Vec3, Vec3, Vec3] {
  const out: [Vec3, Vec3, Vec3, Vec3] = [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  for (let k = 0; k < 3; k++) {
    // The sky's numbers say how much falls on a surface; divided by these they say how bright each direction is.
    const even = (sh[0]![k]! * 0.282095 * sky) / Math.PI;
    const lean = (0.488603 * sky * 3) / (2 * Math.PI);
    // Snow fills the lower half.
    const low = bounce[k]! / Math.PI;
    const world: Vec3 = [
      (sh[3]![k]! * c + sh[2]![k]! * s) * lean, sh[1]![k]! * lean - 0.75 * low, (sh[2]![k]! * c - sh[3]![k]! * s) * lean,
    ];
    out[0][k] = even + 0.5 * low;
    for (let a = 0; a < 3; a++) out[a + 1]![k] = v3.dot(world, [body[a * 4]!, body[a * 4 + 1]!, body[a * 4 + 2]!]);
  }
  return out;
}
