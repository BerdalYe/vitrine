import { Compute, Uniform, type PassContext } from '../core/pass';
import type { Vec3 } from '../math/vec';
import envWgsl from './env.wgsl?raw';

export interface SkyParams {
  zenith: Vec3;
  horizon: Vec3;
  ground: Vec3;
}
export interface HdrImage {
  width: number;
  height: number;
  /** RGBA half floats, row 0 at the top. */
  data: Uint16Array;
}

const SIZE = 128;
const MIPS = 6;

/** Sky or HDR photograph as a cube map: mirror-sharp at mip 0, rougher down the chain, plus irradiance. */
export class Environment {
  readonly specular: GPUTexture;
  readonly irradiance: GPUTexture;
  readonly mips = MIPS;
  private readonly source: GPUTexture;
  private readonly kernel: Compute;
  private readonly sampler: GPUSampler;

  constructor(private readonly ctx: PassContext) {
    const { device } = ctx;
    const cube = (label: string, size: number, mips: number) =>
      device.createTexture({
        label,
        size: [size, size, 6],
        format: 'rgba16float',
        mipLevelCount: mips,
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING,
      });
    this.source = cube('env source', SIZE, 8);
    this.specular = cube('env specular', SIZE, MIPS);
    this.irradiance = cube('env irradiance', 16, 1);
    this.kernel = new Compute(ctx, 'environment', envWgsl, {}, { sync: true });
    this.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'repeat' });
  }

  setSky(sky: SkyParams): void {
    this.build(sky, null);
  }
  setHdr(image: HdrImage): void {
    this.build({ zenith: [0, 0, 0], horizon: [0, 0, 0], ground: [0, 0, 0] }, image);
  }

  private build(sky: SkyParams, image: HdrImage | null): void {
    const { device } = this.ctx;
    const equirect = device.createTexture({
      label: 'env equirect',
      size: image ? [image.width, image.height] : [1, 1],
      format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    if (image)
      device.queue.writeTexture(
        { texture: equirect },
        image.data as Uint16Array<ArrayBuffer>,
        { bytesPerRow: image.width * 8 },
        [image.width, image.height],
      );
    const encoder = device.createCommandEncoder({ label: 'environment' });
    const step = (mode: number, target: GPUTexture, mip: number, from: GPUTextureView, rough: number, srcMips: number) => {
      const u = new Uniform(device, 'env', 16);
      u.set([rough, mode, srcMips, 0, ...sky.zenith, 0, ...sky.horizon, 0, ...sky.ground, 0]);
      const dst = target.createView({ dimension: '2d-array', baseMipLevel: mip, mipLevelCount: 1 });
      const n = Math.ceil((target.width >> mip) / 8);
      this.kernel.run(encoder, { params: u.buffer, srcCube: from, equirect, smp: this.sampler, dst }, n, n, 6);
    };
    const mipView = (t: GPUTexture, base: number, count: number) =>
      t.createView({ dimension: 'cube', baseMipLevel: base, mipLevelCount: count });
    const unused = mipView(this.irradiance, 0, 1);
    step(image ? 1 : 0, this.source, 0, unused, 0, 0);
    // A light blur per level makes a clean mip chain for the importance-sampled passes below.
    for (let m = 1; m < 8; m++) step(2, this.source, m, mipView(this.source, m - 1, 1), 0.12, 0);
    const full = mipView(this.source, 0, 8);
    step(image ? 1 : 0, this.specular, 0, unused, 0, 0);
    for (let m = 1; m < MIPS; m++) step(2, this.specular, m, full, m / (MIPS - 1), 7);
    step(3, this.irradiance, 0, full, 1, 7);
    device.queue.submit([encoder.finish()]);
  }
}
