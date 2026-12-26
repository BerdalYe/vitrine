import { Raster, type PassContext, type Resources } from '../core/pass';
import trackWgsl from './shaders/track.wgsl?raw';
import { DEEPEST, lay, MARK_FLOATS, Trail, type Mark } from './trail';

const SIZE = 64;
/** So many pieces are pressed in one frame, and so many drawn again when the picture moves on. */
const NEW = 256;
const AGAIN = 4096;
/** New snow falls into one of these bands of the picture after the other. */
const BANDS = 8;

/**
 * What wheels and the car have done to the snow, in a picture that travels with the car: how deep, how much is pushed
 * up, how hard it is packed. The trail behind it knows the rest of the country.
 */
export class Tracks {
  readonly texture: GPUTexture;
  private readonly flat: Raster;
  private readonly press: Raster;
  private readonly flatAgain: Raster;
  private readonly pressAgain: Raster;
  private readonly erase: Raster;
  private readonly snowIn: Raster;
  private readonly buffer: GPUBuffer;
  private readonly again: GPUBuffer;
  private readonly rects: GPUBuffer;
  private readonly data = new Float32Array(NEW * MARK_FLOATS);
  private readonly old = new Float32Array(AGAIN * MARK_FLOATS);
  private count = 0;
  private centre: [number, number] | null = null;
  private owed = 0;
  private band = 0;

  constructor(private readonly ctx: PassContext, private readonly size: number, readonly trail = new Trail()) {
    const { device } = ctx;
    const format = 'rgba8unorm';
    this.texture = device.createTexture({
      label: 'tyre tracks', size: [size, size], format,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    const max: GPUBlendComponent = { srcFactor: 'one', dstFactor: 'one', operation: 'max' };
    const less: GPUBlendComponent = { srcFactor: 'one', dstFactor: 'one', operation: 'reverse-subtract' };
    // What lay heaped up in the way is flattened first; then everything takes the deepest and highest of all that came by.
    const crush: GPUBlendComponent = { srcFactor: 'zero', dstFactor: 'one-minus-src-alpha', operation: 'add' };
    const down: GPUColorTargetState = { format, blend: { color: crush, alpha: crush }, writeMask: GPUColorWrite.GREEN };
    const deep: GPUColorTargetState = { format, blend: { color: max, alpha: max } };
    const make = (label: string, target: GPUColorTargetState, defines: Record<string, boolean>) => new Raster(ctx, label, trackWgsl, { targets: [target], defines });
    this.flat = make('tracks flatten', down, { FLAT: true });
    this.press = make('tracks', deep, {});
    this.flatAgain = make('tracks flatten again', down, { FLAT: true, CLIP: true });
    this.pressAgain = make('tracks again', deep, { CLIP: true });
    this.erase = make('tracks erase', { format }, { ERASE: true });
    this.snowIn = make('tracks snow in', { format, blend: { color: less, alpha: less } }, { SNOW: true });
    const store = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST;
    this.buffer = device.createBuffer({ label: 'track marks', size: this.data.byteLength, usage: store });
    this.again = device.createBuffer({ label: 'track marks again', size: this.old.byteLength, usage: store });
    this.rects = device.createBuffer({ label: 'track rects', size: 32, usage: store });
  }

  /** `source` tells wheels and body apart, see Trail. */
  mark(source: number, m: Mark): void {
    this.trail.add(source, m);
    if (this.count < NEW) lay(m, this.data, this.count++);
  }

  clear(): void {
    this.trail.clear();
    this.centre = null;
  }
  destroy(): void {
    for (const b of [this.texture, this.buffer, this.again, this.rects]) b.destroy();
  }

  /** `falling` metres of snow come down since the last time. `ground` is what it is all pressed into: landTex, snowTex, sClamp, sWrap. */
  update(encoder: GPUCommandEncoder, x: number, z: number, falling: number, ground: Resources): void {
    const { device } = this.ctx;
    const jump = !this.centre || Math.hypot(x - this.centre[0], z - this.centre[1]) > 30;
    const moved = jump || Math.hypot(x - this.centre![0], z - this.centre![1]) >= 0.25;
    this.trail.fallen += falling;
    this.owed = Math.min(this.owed + (falling / DEEPEST) * 255 * BANDS, BANDS);
    if (!moved && !this.count && this.owed < 1) return;
    const pass = encoder.beginRenderPass({
      label: 'tracks',
      colorAttachments: [{ view: this.texture.createView(), loadOp: jump ? 'clear' : 'load', storeOp: 'store', clearValue: [0, 0, 0, 0] }],
    });
    if (this.owed >= 1) {
      const high = this.size / BANDS;
      this.snowIn.begin(pass);
      for (; this.owed >= 1; this.owed--) {
        pass.setScissorRect(0, this.band * high, this.size, high);
        pass.draw(3);
        this.band = (this.band + 1) % BANDS;
      }
      pass.setScissorRect(0, 0, this.size, this.size);
    }
    if (moved) {
      // The ground that comes into the picture on one side takes the place of what leaves on the other.
      const h = SIZE / 2;
      const [px, pz] = this.centre ?? [x, z];
      const strips = jump ? [[x - h, z - h, x + h, z + h], [0, 0, 0, 0]] : [
        x > px ? [px + h, z - h, x + h, z + h] : [x - h, z - h, px - h, z + h],
        z > pz ? [x - h, pz + h, x + h, z + h] : [x - h, z - h, x + h, pz - h],
      ];
      device.queue.writeBuffer(this.rects, 0, new Float32Array(strips.flat()));
      if (!jump) {
        this.erase.begin(pass, { rects: this.rects });
        pass.draw(6, 8);
      }
      const n = this.trail.within(strips, this.old);
      if (n) {
        device.queue.writeBuffer(this.again, 0, this.old, 0, n * MARK_FLOATS);
        for (const r of [this.flatAgain, this.pressAgain]) {
          r.begin(pass, { marks: this.again, rects: this.rects, ...(r === this.pressAgain ? ground : {}) });
          pass.draw(6, n * 4);
        }
      }
      this.centre = [x, z];
    }
    if (this.count) {
      device.queue.writeBuffer(this.buffer, 0, this.data, 0, this.count * MARK_FLOATS);
      for (const r of [this.flat, this.press]) {
        r.begin(pass, { marks: this.buffer, ...(r === this.press ? ground : {}) });
        pass.draw(6, this.count * 4);
      }
      this.count = 0;
    }
    pass.end();
  }
}
