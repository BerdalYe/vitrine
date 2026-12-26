import { Compute, type PassContext } from '../core/pass';
import type { Effect, EffectContext } from '../engine';
import type { Vec3 } from '../math/vec';
import fluidWgsl from './fluid.wgsl?raw';

export interface FluidOptions {
  min: Vec3;
  max: Vec3;
  /** Cells along the shortest side; the others follow so cells stay cubes. */
  resolution: number;
  iterations?: number;
}

/** A box of moving air. Grains ride on it and the haze reads its dust. */
export class Fluid implements Effect {
  readonly min: Vec3;
  readonly size: Vec3;
  readonly dims: Vec3;
  /** Air velocity after the latest step. */
  velocity: GPUTexture;
  /** x: dust per metre, y: temperature in kelvin. */
  dust: GPUTexture;
  enabled = true;

  turbulence = 0.4;
  drag = 0.25;
  dustDecay = 0.35;
  heatDecay = 0.8;
  buoyancy = 1.2;
  swirl = 0;
  lift = 0;
  source: { center: Vec3; radius: number; dust: number; heat: number };

  private velocityBack: GPUTexture;
  private dustBack: GPUTexture;
  private pressure: [GPUTexture, GPUTexture];
  private readonly sampler: GPUSampler;
  private readonly kernels: Record<'step' | 'divergence' | 'jacobi' | 'project', Compute>;
  private readonly iterations: number;
  private stir: { a: Vec3; b: Vec3; v: Vec3; radius: number; force: number } | null = null;

  constructor(ctx: PassContext, o: FluidOptions) {
    this.min = o.min;
    this.size = [o.max[0] - o.min[0], o.max[1] - o.min[1], o.max[2] - o.min[2]];
    const cell = Math.min(...this.size) / o.resolution;
    this.dims = this.size.map((s) => Math.max(4, Math.round(s / cell / 4) * 4)) as Vec3;
    this.iterations = o.iterations ?? 14;
    this.source = { center: [0, 1, 0], radius: 1, dust: 0, heat: 0 };
    const make = (label: string, format: GPUTextureFormat) =>
      ctx.device.createTexture({
        label, size: this.dims, dimension: '3d', format,
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
      });
    this.velocity = make('air a', 'rgba16float');
    this.velocityBack = make('air b', 'rgba16float');
    this.dust = make('dust a', 'rgba16float');
    this.dustBack = make('dust b', 'rgba16float');
    this.pressure = [make('pressure a', 'rg32float'), make('pressure b', 'rg32float')];
    this.sampler = ctx.device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    const k = (label: string, define: string) => new Compute(ctx, label, fluidWgsl, { [define]: true });
    this.kernels = { step: k('air', 'STEP'), divergence: k('air divergence', 'DIVERGENCE'), jacobi: k('air pressure', 'JACOBI'), project: k('air project', 'PROJECT') };
  }

  /** Drags air along a segment, metres and metres per second. Lasts one frame. */
  push(a: Vec3, b: Vec3, velocity: Vec3, radius: number, force: number): void {
    this.stir = { a, b, v: velocity, radius, force };
  }

  simulate({ encoder, engine, dt, time }: EffectContext): void {
    if (!this.enabled || dt <= 0) return;
    const s = this.stir;
    const c = this.source;
    const params = engine.uniform('air', [
      ...this.size, dt, ...this.min, time,
      ...(s?.a ?? [0, -99, 0]), s?.radius ?? 1, ...(s?.b ?? [0, -99, 0]), s?.force ?? 0, ...(s?.v ?? [0, 0, 0]), this.turbulence,
      this.drag, this.dustDecay, this.heatDecay, this.buoyancy,
      ...c.center, c.radius, c.dust, c.heat, this.swirl, this.lift,
    ]);
    this.stir = null;
    const n = this.dims.map((d) => Math.ceil(d / 4)) as Vec3;
    const pass = encoder.beginComputePass({ label: 'air' });
    this.kernels.step.dispatch(pass, {
      params, velocity: this.velocity, dust: this.dust, smp: this.sampler, velocityOut: this.velocityBack, dustOut: this.dustBack,
    }, ...n);
    [this.dust, this.dustBack] = [this.dustBack, this.dust];
    let [cur, next] = this.pressure;
    this.kernels.divergence.dispatch(pass, { params, velocity: this.velocityBack, pressure: cur, pressureOut: next }, ...n);
    [cur, next] = [next, cur];
    for (let i = 0; i < this.iterations; i++) {
      this.kernels.jacobi.dispatch(pass, { params, pressure: cur, pressureOut: next }, ...n);
      [cur, next] = [next, cur];
    }
    this.kernels.project.dispatch(pass, { params, pressure: cur, velocity: this.velocityBack, velocityOut: this.velocity }, ...n);
    this.pressure = [cur, next];
    pass.end();
  }

  destroy(): void {
    for (const t of [this.velocity, this.velocityBack, this.dust, this.dustBack, ...this.pressure]) t.destroy();
  }
}
