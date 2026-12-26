import { Compute, type PassContext } from './pass';
import packWgsl from './pack.wgsl?raw';
import { astcTables } from './astc';

/** Compressed forms this packs pictures into: PCs read the first, phones the second. */
export type PackedFormat = 'bc7-rgba-unorm' | 'astc-4x4-unorm';
const FEATURES: [PackedFormat, GPUFeatureName][] = [['bc7-rgba-unorm', 'texture-compression-bc'], ['astc-4x4-unorm', 'texture-compression-astc']];

/** What a device has to be asked for so that pictures can be packed on it. */
export const packFeatures = (has: ReadonlySet<string>): GPUFeatureName[] => FEATURES.map(([, f]) => f).filter((f) => has.has(f));

/** Bytes a picture takes with all its smaller versions; compressed ones come in blocks of 4 by 4 dots. */
export function pictureBytes(t: Pick<GPUTexture, 'width' | 'height' | 'depthOrArrayLayers' | 'mipLevelCount' | 'format'>): number {
  let sum = 0;
  for (let m = 0; m < t.mipLevelCount; m++) {
    const [w, h] = [Math.max(1, t.width >> m), Math.max(1, t.height >> m)];
    sum += FEATURES.some(([f]) => f === t.format) ? Math.ceil(w / 4) * Math.ceil(h / 4) * 16 : w * h * (t.format === 'rgba16float' ? 8 : 4);
  }
  return sum * t.depthOrArrayLayers;
}

/**
 * Compresses pictures on the graphics chip: files stay as small as WebP makes them, and in memory they take a quarter
 * of the room and are read four times as fast. Devices that know no such format keep the pictures as they are.
 */
export class Packer {
  readonly format: PackedFormat | null;
  /** Nothing waits for this to compile: pictures are packed whenever it is ready. */
  ready = false;
  private readonly kernel: Compute | null;
  private readonly tables: GPUBuffer | null = null;
  readonly compiled: Promise<void>;

  constructor(private readonly ctx: PassContext, wish?: PackedFormat | null) {
    const { device } = ctx;
    this.format = wish !== undefined ? wish : (FEATURES.find(([, f]) => device.features.has(f))?.[0] ?? null);
    const astc = this.format === 'astc-4x4-unorm';
    const pending: Promise<unknown>[] = [];
    this.kernel = this.format ? new Compute({ ...ctx, pending }, `pack ${this.format}`, packWgsl, { ASTC: astc, BC7: !astc }) : null;
    this.compiled = Promise.all(pending).then(() => void (this.ready = this.kernel !== null), (e) => console.warn('[vitrine] pictures stay unpacked:', e));
    if (astc) {
      const t = astcTables();
      this.tables = device.createBuffer({ label: 'steps and trits', size: t.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(this.tables, 0, t);
    }
  }

  /** Whole blocks only: other sizes stay as they are. */
  fits(t: GPUTexture): boolean {
    return this.kernel !== null && t.width % 4 === 0 && t.height % 4 === 0;
  }

  /** Starts on a picture with all its layers and smaller versions. */
  pack(from: GPUTexture): Packing {
    return new Packing(this.ctx.device, this.kernel!, this.format!, this.tables, from);
  }
}

/** Blocks packed in one go: a picture of 2048 by 2048 dots. Weak chips need some milliseconds for that, more would show as a hitch. */
const AT_ONCE = 512 * 512;

/** One picture on its way into its packed form, a share of it per frame. */
export class Packing {
  readonly texture: GPUTexture;
  private readonly jobs: { m: number; z: number; w: number; h: number }[] = [];
  private spent: GPUBuffer[] = [];

  constructor(
    private readonly device: GPUDevice, private readonly kernel: Compute, format: PackedFormat,
    private readonly tables: GPUBuffer | null, private readonly from: GPUTexture,
  ) {
    this.texture = device.createTexture({
      label: from.label, size: [from.width, from.height, from.depthOrArrayLayers], format, mipLevelCount: from.mipLevelCount,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    for (let m = 0; m < from.mipLevelCount; m++)
      for (let z = 0; z < from.depthOrArrayLayers; z++)
        this.jobs.push({ m, z, w: Math.ceil(Math.max(1, from.width >> m) / 4), h: Math.ceil(Math.max(1, from.height >> m) / 4) });
  }

  /** Does the next share. True once nothing is left, and the packed picture can take the place of the raw one. */
  step(encoder: GPUCommandEncoder): boolean {
    const { device, jobs, from } = this;
    const share: { m: number; z: number; w: number; h: number; start: number; across: number }[] = [];
    let words = 0;
    for (let blocks = 0; jobs.length && (!share.length || blocks + jobs[0]!.w * jobs[0]!.h <= AT_ONCE);) {
      const j = jobs.shift()!;
      blocks += j.w * j.h;
      // Rows of a copy start at every 256th byte.
      const across = Math.ceil(j.w / 16) * 16;
      share.push({ ...j, start: words, across });
      words += across * j.h * 4;
    }
    const out = device.createBuffer({ label: 'packed', size: words * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    this.spent.push(out);
    const pass = encoder.beginComputePass({ label: `pack ${from.label}` });
    for (const j of share) {
      const job = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(job, 0, new Uint32Array([j.start, j.across, j.h, 0]));
      this.spent.push(job);
      const src = from.createView({ dimension: '2d', baseArrayLayer: j.z, arrayLayerCount: 1, baseMipLevel: j.m, mipLevelCount: 1 });
      this.kernel.dispatch(pass, { src, out, job, ...(this.tables ? { tables: this.tables } : {}) }, Math.ceil(j.w / 8), Math.ceil(j.h / 8));
    }
    pass.end();
    for (const j of share)
      encoder.copyBufferToTexture({ buffer: out, offset: j.start * 4, bytesPerRow: j.across * 16 }, { texture: this.texture, mipLevel: j.m, origin: [0, 0, j.z] }, [j.w * 4, j.h * 4]);
    return !jobs.length;
  }

  /** To be called when what was recorded has been handed in. */
  sent(): void {
    for (const b of this.spent) b.destroy();
    this.spent = [];
    if (!this.jobs.length) this.from.destroy();
  }
  /** The raw picture went away before this was done. */
  drop(): void {
    this.texture.destroy();
  }
}
