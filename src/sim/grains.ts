import { Compute, Raster } from '../core/pass';
import { DEPTH_WRITE, GBUFFER_TARGETS, type Effect, type EffectContext, type Engine } from '../engine';
import type { Fluid } from './fluid';
import grainsWgsl from './grains.wgsl?raw';

export interface GrainsOptions {
  /** Eight values per grain: home xyz, tag (written as an integer), goal xyz, chance 0..1. */
  seeds: Float32Array;
  /** Tags, one per grain; stored as unsigned integers. */
  tags: Uint32Array;
  /** WGSL: `fn behave(g: ptr<function, Grain>, s: Seed, i: u32, dt: f32)`. */
  behavior: string;
  /** WGSL: `fn grainLook(g: Grain, s: Seed, i: u32) -> Look`. */
  look: string;
  fluid: Fluid;
  /** Material index used when lighting the grains. */
  material: number;
}

const GRAIN_BYTES = 32;

/** Up to a few million lit, shadowed specks that ride the air and obey a small WGSL behaviour. */
export class Grains implements Effect {
  readonly count: number;
  /** Share of the grains in use, 0..1. The rest grow a little so the cloud stays as dense. */
  share = 1;
  /** While false nothing is simulated or drawn. */
  enabled = true;
  private readonly state: GPUBuffer;
  private readonly seeds: GPUBuffer;
  private readonly simulateKernel: Compute;
  private readonly draw: Raster;
  private readonly shadowDraw: Raster;
  private dt = 1 / 60;
  private readonly shadowStride = 4;

  constructor(
    private readonly engine: Engine,
    private readonly o: GrainsOptions,
  ) {
    const ctx = engine.context;
    const { device } = ctx;
    this.count = o.tags.length;
    const data = new Float32Array(o.seeds);
    const ints = new Uint32Array(data.buffer);
    o.tags.forEach((t, i) => (ints[i * 8 + 3] = t));
    this.seeds = device.createBuffer({ label: 'grain seeds', size: data.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.seeds, 0, data);
    this.state = device.createBuffer({
      label: 'grains',
      size: this.count * GRAIN_BYTES,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    const src = grainsWgsl.replace('//BEHAVIOR', o.behavior).replace('//LOOK', o.look);
    this.simulateKernel = new Compute(ctx, 'grains', src, { SIMULATE: true });
    this.draw = new Raster(ctx, 'grains draw', src, { targets: GBUFFER_TARGETS, depth: DEPTH_WRITE });
    this.shadowDraw = new Raster(ctx, 'grains shadow', src, {
      targets: [], depth: DEPTH_WRITE, defines: { SHADOW: true, SIZE: engine.quality.shadowSize },
    });
  }

  get active(): boolean {
    return this.enabled;
  }
  get castsShadow(): boolean {
    return this.enabled;
  }
  get screenMaterial(): number {
    return this.o.material;
  }
  private get used(): number {
    return Math.max(1, Math.floor(this.count * Math.min(1, this.share)));
  }

  simulate({ encoder, engine, dt }: EffectContext): void {
    if (!this.enabled || dt <= 0) return;
    this.dt = dt;
    const f = this.o.fluid;
    const params = engine.uniform('grains', [...f.min, dt, ...f.size, this.used]);
    const groups = Math.ceil(this.used / 256);
    const x = Math.min(groups, 4096);
    this.simulateKernel.run(encoder, { params, grains: this.state, seeds: this.seeds, airTex: f.velocity }, x, Math.ceil(groups / x));
  }

  shadow(pass: GPURenderPassEncoder, light: number): void {
    if (!this.enabled) return;
    const params = this.engine.uniform(`grain shadow ${light}`, [0, 0, 0, this.dt, Math.sqrt(this.count / this.used), 0, 0, 0], { 0: this.o.material, 1: this.shadowStride, 2: light >>> 0 });
    this.shadowDraw.begin(pass, { params, grains: this.state, seeds: this.seeds }, { bare: true });
    pass.draw(Math.floor(this.used / this.shadowStride) * 3);
  }

  gbuffer(pass: GPURenderPassEncoder): void {
    if (!this.enabled) return;
    const params = this.engine.uniform('grain draw', [0, 0, 0, this.dt, Math.sqrt(this.count / this.used), 0, 0, 0], { 0: this.o.material, 1: 1, 2: 0 });
    this.draw.begin(pass, { params, grains: this.state, seeds: this.seeds });
    pass.draw(this.used * 3);
  }

  destroy(): void {
    this.state.destroy();
    this.seeds.destroy();
  }
}
