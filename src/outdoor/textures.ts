import type { PassContext } from '../core/pass';
import { Fullscreen } from '../core/pass';

const HALVE = /* wgsl */ `
@group(1) @binding(0) var src: texture_2d<f32>;
@group(1) @binding(1) var smp: sampler;
@fragment fn fs(v: FsIn) -> @location(0) vec4f {
  return textureSampleLevel(src, smp, v.uv, 0.0);
}`;
/** A wider blur, so that dull surfaces do not show the grain of small cube maps. */
const SOFTEN = /* wgsl */ `
@group(1) @binding(0) var src: texture_2d<f32>;
@group(1) @binding(1) var smp: sampler;
@fragment fn fs(v: FsIn) -> @location(0) vec4f {
  let t = 1.0 / vec2f(textureDimensions(src));
  var c = vec4f(0.0);
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      c += textureSampleLevel(src, smp, v.uv + vec2f(f32(x), f32(y)) * t * 1.2, 0.0) * f32((2 - abs(x)) * (2 - abs(y))) / 16.0;
    }
  }
  return c;
}`;

/** Copies pictures to the graphics chip and makes their smaller versions. */
export class Pictures {
  private readonly halve = new Map<GPUTextureFormat, Fullscreen>();
  private readonly sampler: GPUSampler;
  /** Some pictures are shrunk many times a second. What that takes is made once. */
  private readonly steps = new WeakMap<GPUTexture, GPUTextureView[][]>();

  constructor(private readonly ctx: PassContext) {
    this.sampler = ctx.device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    for (const f of ['rgba8unorm', 'rgba16float'] as const)
      this.halve.set(f, new Fullscreen(ctx, `halve ${f}`, f === 'rgba16float' ? SOFTEN : HALVE, f));
  }

  static mips(w: number, h: number): number {
    return Math.floor(Math.log2(Math.max(w, h))) + 1;
  }

  /**
   * One picture, or several of the same size as layers. `mips` limits how many smaller versions there are.
   * The pictures are closed afterwards, which matters on phones: unpacked, they take ten times the room of the files.
   */
  upload(label: string, images: ImageBitmap[], o: { layers?: boolean; mips?: number } = {}): GPUTexture {
    const { device } = this.ctx;
    const { width, height } = images[0]!;
    const t = device.createTexture({
      label, size: [width, height, images.length], format: 'rgba8unorm',
      mipLevelCount: Math.min(o.mips ?? 99, Pictures.mips(width, height)),
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    images.forEach((source, z) => {
      device.queue.copyExternalImageToTexture({ source }, { texture: t, origin: [0, 0, z], premultipliedAlpha: false }, [width, height]);
      source.close();
    });
    return t;
  }

  /** Fills in the smaller versions. Needs the pipelines to have compiled. */
  shrink(encoder: GPUCommandEncoder, t: GPUTexture, layer = 0): void {
    const pass = this.halve.get(t.format);
    if (!pass) throw new Error(`Cannot shrink ${t.format} pictures`);
    let layers = this.steps.get(t);
    if (!layers) this.steps.set(t, (layers = []));
    const views = (layers[layer] ??= Array.from({ length: t.mipLevelCount }, (_, m) =>
      t.createView({ dimension: '2d', baseArrayLayer: layer, arrayLayerCount: 1, baseMipLevel: m, mipLevelCount: 1 })));
    for (let m = 1; m < views.length; m++) pass.draw(encoder, views[m]!, { src: views[m - 1]!, smp: this.sampler });
  }

  data(label: string, format: GPUTextureFormat, size: [number, number], bytes: ArrayBufferView<ArrayBuffer>, bytesPerTexel: number, mips = 1): GPUTexture {
    const t = this.ctx.device.createTexture({
      label, size, format, mipLevelCount: mips,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | (mips > 1 ? GPUTextureUsage.RENDER_ATTACHMENT : 0),
    });
    this.ctx.device.queue.writeTexture({ texture: t }, bytes, { bytesPerRow: size[0] * bytesPerTexel }, size);
    return t;
  }
}

const F = new Float32Array(1);
const U = new Uint32Array(F.buffer);
/** 32-bit to 16-bit floats. */
export function halves(a: ArrayLike<number>): Uint16Array<ArrayBuffer> {
  const out = new Uint16Array(a.length);
  for (let i = 0; i < a.length; i++) {
    F[0] = a[i]!;
    const x = U[0]!;
    const e = ((x >>> 23) & 255) - 112;
    const s = (x >>> 16) & 0x8000;
    out[i] = e >= 31 ? s | 0x7bff : e <= 0 ? (e < -10 ? s : s | ((((x & 0x7fffff) | 0x800000) >> (14 - e)))) : s | (e << 10) | ((x >>> 13) & 1023);
  }
  return out;
}
