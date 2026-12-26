import { Fullscreen, Raster, Uniform, type PassContext } from '../core/pass';
import { smooth, v3, type Vec3 } from '../math/vec';
import { Air, DOME } from './air';
import { GRID, type Land } from './land';
import cloudsWgsl from './shaders/clouds.wgsl?raw';
import meltWgsl from './shaders/melt.wgsl?raw';
import smallerWgsl from './shaders/smaller.wgsl?raw';
import { halves } from './textures';
import { covered, moodOf, paintSky, type Weather } from './weather';

const STRIPS = 10;
/** Seconds in which a new sky takes the place of the last. */
const MELT = 0.28;

/** Work that goes on a little in every frame. Yields a second value when the graphics chip got something to do. */
type Work = Generator<GPUCommandEncoder | undefined, void, GPUCommandEncoder>;
interface Picture {
  sharp: GPUTexture;
  dull: GPUTexture;
}

/**
 * Paints sky, clouds and far shadows for any weather, a little in every frame. What is finished melts into what is in
 * sight, so that nothing ever jumps, however fast the weather turns.
 */
export class Heavens {
  readonly air = new Air();
  /** In sight: the sky in full, the sky without detail, and where hills and forest keep the sun from the ground. */
  seen: Picture & { shade: GPUTexture };
  /** Light that this sky casts, nine colours. */
  cast: number[][] = [];
  /** Width to paint in. Another one shows with the next sky. */
  wide: number;

  private readonly pair: [Picture, Picture];
  /** Which of the pair holds the newest finished sky. */
  private front = 0;
  private aim: number[][] = [];
  private readonly shade: GPUTexture;
  /** Seconds that sky and far shadows still have to melt. */
  private left = 0;
  private shadeLeft = 0;
  private painting: Work | null = null;
  private shading: Work | null = null;
  private turn = 0;
  private painted: Weather | null = null;
  /** Towards the sun when the far shadows were last worked out. */
  private shadedBy: Vec3 = [0, 0, 0];

  private readonly dome: GPUTexture;
  private readonly sampler: GPUSampler;
  private readonly clouds: Fullscreen;
  private readonly smaller: Fullscreen;
  private readonly melt: Raster;
  private readonly meltShade: Raster;
  private readonly params: Uniform;

  constructor(private readonly ctx: PassContext, private land: Land, wide: number) {
    this.wide = wide;
    this.settle(land);
    const { device } = ctx;
    this.dome = this.texture('clear sky', 'rgba16float', DOME, GPUTextureUsage.COPY_DST);
    this.sampler = device.createSampler({ addressModeU: 'repeat', magFilter: 'linear', minFilter: 'linear' });
    this.clouds = new Fullscreen(ctx, 'clouds', cloudsWgsl, 'rgba16float');
    this.smaller = new Fullscreen(ctx, 'sky, smaller', smallerWgsl, 'rgba16float');
    const over: GPUBlendComponent = { srcFactor: 'constant', dstFactor: 'one-minus-constant' };
    this.melt = new Raster(ctx, 'melting sky', meltWgsl, { targets: [{ format: 'rgba16float', blend: { color: over, alpha: over } }] });
    this.meltShade = new Raster(ctx, 'melting shadows', meltWgsl, { targets: [{ format: 'rg16float', blend: { color: over, alpha: over } }] });
    this.params = new Uniform(device, 'clouds', 20);
    this.pair = [this.picture(), this.picture()];
    this.shade = this.texture('far shadows, next', 'rg16float', [GRID, GRID], GPUTextureUsage.COPY_DST);
    this.seen = { ...this.picture(), shade: this.texture('far shadows', 'rg16float', [GRID, GRID], GPUTextureUsage.RENDER_ATTACHMENT) };
  }
  /** The sky stands over another land from now on: its hills throw other shadows. */
  settle(land: Land): void {
    this.land = land;
    // Worked out while everything loads, so that no sunrise has to wait for it.
    land.tops(true);
    land.tops(false);
    this.shading = null;
    this.shadedBy = [0, 0, 0];
    this.shadeLeft = 0;
    this.strange = true;
  }
  /** The far shadows in sight are those of another land. */
  private strange = false;

  private texture(label: string, format: GPUTextureFormat, size: [number, number], usage: number): GPUTexture {
    return this.ctx.device.createTexture({ label, format, size, usage: usage | GPUTextureUsage.TEXTURE_BINDING });
  }
  private picture(): Picture {
    const at = GPUTextureUsage.RENDER_ATTACHMENT;
    return { sharp: this.texture('sky', 'rgba16float', [this.wide, this.wide / 4], at), dull: this.texture('sky, dull', 'rgba16float', [256, 64], at) };
  }

  /**
   * Goes on for about `ms` milliseconds if the weather is no longer that of the sky in sight. `turning` says that it is
   * still changing: then small differences can wait. With `ms` endless everything is done at once. True when `seen`
   * holds other textures than before.
   */
  step(encoder: GPUCommandEncoder, weather: Weather, dt: number, ms: number, turning = false): boolean {
    const whole = ms === Infinity;
    if (whole) this.left = this.shadeLeft = 0;
    const end = performance.now() + ms;
    // Strips of cloud keep the graphics chip busy, not this one: a few for each frame.
    let strips = 0;
    do {
      const fits = this.pair[this.front]!.sharp.width === this.wide;
      if (!this.painting && this.left <= 0 && (!this.painted || !fits || differs(this.painted, weather, turning ? 7 : 1))) this.painting = this.paint((this.painted = { ...weather }));
      if (!this.shading && this.shadeLeft <= 0) {
        const { light, toward } = moodOf(weather, this.air);
        if (light[0] > 0 && v3.dist(toward, this.shadedBy) > (turning ? 6e-3 : 1e-4)) this.shading = this.shades([...toward]);
      }
      // Sky and shadows take turns.
      const sky = this.painting && (!this.shading || this.turn++ % 2 === 0);
      const work = sky ? this.painting : this.shading;
      if (!work) break;
      const r = work.next(encoder);
      if (r.value) strips++;
      if (!r.done) continue;
      if (sky) {
        this.painting = null;
        this.front = 1 - this.front;
        this.left = MELT;
      } else {
        this.shading = null;
        this.shadeLeft = MELT;
      }
    } while (whole || (performance.now() < end && strips < 2));
    return this.fade(encoder, whole ? Infinity : dt);
  }

  /** Moves what is in sight towards what is finished. */
  private fade(encoder: GPUCommandEncoder, dt: number): boolean {
    const { seen } = this;
    const from = this.pair[this.front]!;
    let other = false;
    if (this.shadeLeft > 0) {
      this.blend(encoder, this.meltShade, this.shade, seen.shade, this.strange ? 1 : Math.min(1, dt / this.shadeLeft));
      this.shadeLeft = this.strange ? 0 : this.shadeLeft - dt;
      this.strange = false;
    }
    if (this.left > 0) {
      let k = Math.min(1, dt / this.left);
      if (seen.sharp.width !== from.sharp.width) {
        seen.sharp.destroy();
        seen.sharp = this.texture('sky in sight', 'rgba16float', [from.sharp.width, from.sharp.height], GPUTextureUsage.RENDER_ATTACHMENT);
        other = true;
        k = 1;
      }
      this.blend(encoder, this.melt, from.sharp, seen.sharp, k);
      this.blend(encoder, this.melt, from.dull, seen.dull, k);
      this.cast = this.aim.map((c, i) => c.map((v, j) => (k === 1 ? v : this.cast[i]![j]! + (v - this.cast[i]![j]!) * k)));
      this.left = k === 1 ? 0 : this.left - dt;
    }
    return other;
  }
  private blend(encoder: GPUCommandEncoder, by: Raster, src: GPUTexture, target: GPUTexture, k: number): void {
    const pass = encoder.beginRenderPass({ label: 'melting', colorAttachments: [{ view: target.createView(), loadOp: k === 1 ? 'clear' : 'load', storeOp: 'store' }] });
    pass.setBlendConstant([k, k, k, k]);
    by.begin(pass, { src, smp: this.sampler });
    pass.draw(3);
    pass.end();
  }

  private *paint(w: Weather): Work {
    const { device } = this.ctx;
    const back = this.pair[1 - this.front]!;
    if (back.sharp.width !== this.wide) {
      back.sharp.destroy();
      back.sharp = this.picture().sharp;
    }
    const sky = yield* paintSky(w, this.air);
    const [across, down] = DOME;
    const four = new Float32Array(across * down * 4);
    for (let i = 0; i < across * down; i++) four.set(sky.dome.subarray(i * 3, i * 3 + 3), i * 4);
    device.queue.writeTexture({ texture: this.dome }, halves(four), { bytesPerRow: across * 8 }, DOME);
    const { clouds: c } = sky;
    const high = smooth(0.02, 0.4, w.clouds) * (1 - 0.5 * smooth(0.6, 0.9, w.clouds));
    this.params.set([...c.toward, covered(w.clouds), ...c.low, high, ...c.high, 0, ...c.above, 0, ...c.below, 0]);
    const tall = back.sharp.height;
    for (let i = 0; i < STRIPS; i++) {
      const encoder = yield undefined;
      const [a, b] = [Math.floor((i / STRIPS) * tall), Math.floor(((i + 1) / STRIPS) * tall)];
      const pass = encoder.beginRenderPass({
        label: 'clouds', colorAttachments: [{ view: back.sharp.createView(), loadOp: i ? 'load' : 'clear', storeOp: 'store' }],
      });
      pass.setScissorRect(0, a, back.sharp.width, b - a);
      this.clouds.begin(pass, { params: this.params.buffer, domeTex: this.dome, smp: this.sampler });
      pass.draw(3);
      pass.end();
      if (i === STRIPS - 1) this.smaller.draw(encoder, back.dull.createView(), { src: back.sharp, smp: this.sampler });
      yield encoder;
    }
    this.aim = sky.cast;
  }

  /** Where hills and forest keep the light of sun or moon from the ground. */
  private *shades(toward: Vec3): Work {
    const map = yield* this.land.shading(toward);
    const ROWS = 32;
    for (let y = 0; y < GRID; y += ROWS) {
      this.ctx.device.queue.writeTexture({ texture: this.shade, origin: [0, y] }, halves(map.subarray(y * GRID * 2, (y + ROWS) * GRID * 2)), { bytesPerRow: GRID * 4 }, [GRID, ROWS]);
      yield undefined;
    }
    this.shadedBy = toward;
  }

  destroy(): void {
    for (const t of [this.dome, this.shade, ...this.pair.flatMap((p) => [p.sharp, p.dull]), ...Object.values(this.seen)] as GPUTexture[]) t.destroy();
  }
}

/** Whether the sky itself looks different: snow, wind and fog lie in front of it. */
function differs(a: Weather, b: Weather, by: number): boolean {
  const day = Math.abs(a.hour - b.hour);
  return Math.min(day, 24 - day) > 0.004 * by || Math.abs(a.clouds - b.clouds) > 0.002 * by || Math.abs(a.moon - b.moon) > 0.01 * by || Math.abs(a.aurora - b.aurora) > 0.01 * by;
}
