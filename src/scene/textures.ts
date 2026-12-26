import type { PassContext } from '../core/pass';

/** Fixed-size texture arrays holding every material image, so any shader can read any material. */
export class TextureStore {
  static readonly SIZE = 1024;
  color: GPUTexture;
  data: GPUTexture;
  private used = { color: 0, data: 0 };
  /** Bumped when a texture object is replaced and bind groups must be rebuilt. */
  generation = 0;

  constructor(private readonly device: PassContext['device']) {
    this.color = this.make('color', 1);
    this.data = this.make('data', 1);
  }

  /** Copies an image in, resized to fit, and returns the layer to put in a material. */
  async add(image: ImageBitmapSource, kind: 'color' | 'data'): Promise<number> {
    const s = TextureStore.SIZE;
    const bitmap = await createImageBitmap(image, {
      resizeWidth: s,
      resizeHeight: s,
      resizeQuality: 'high',
      colorSpaceConversion: 'none',
      premultiplyAlpha: 'none',
    });
    const layer = this.used[kind]++;
    if (layer >= this[kind].depthOrArrayLayers || this[kind].width !== s) this.grow(kind, layer);
    const texture = this[kind];
    this.device.queue.copyExternalImageToTexture({ source: bitmap }, { texture, origin: [0, 0, layer] }, [s, s]);
    this.mips(texture, layer);
    bitmap.close();
    return layer;
  }

  private make(kind: 'color' | 'data', layers: number, size = 1): GPUTexture {
    return this.device.createTexture({
      label: `${kind} maps`,
      size: [size, size, layers],
      format: kind === 'color' ? 'rgba8unorm-srgb' : 'rgba8unorm',
      mipLevelCount: Math.floor(Math.log2(size)) + 1,
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.COPY_SRC |
        GPUTextureUsage.RENDER_ATTACHMENT,
    });
  }

  private grow(kind: 'color' | 'data', keep: number): void {
    const old = this[kind];
    const next = this.make(kind, Math.min(256, Math.max(4, keep * 2)), TextureStore.SIZE);
    if (keep > 0) {
      const enc = this.device.createCommandEncoder();
      for (let m = 0; m < old.mipLevelCount; m++) {
        const w = Math.max(1, old.width >> m);
        enc.copyTextureToTexture({ texture: old, mipLevel: m }, { texture: next, mipLevel: m }, [w, w, keep]);
      }
      this.device.queue.submit([enc.finish()]);
    }
    old.destroy();
    this[kind] = next;
    this.generation++;
  }

  private blits = new Map<GPUTextureFormat, GPURenderPipeline>();
  private mips(texture: GPUTexture, layer: number): void {
    const { device } = this;
    let pipeline = this.blits.get(texture.format);
    if (!pipeline) {
      const module = device.createShaderModule({
        code: `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var smp: sampler;
struct V { @builtin(position) p: vec4f, @location(0) uv: vec2f }
@vertex fn vs(@builtin(vertex_index) i: u32) -> V {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return V(vec4f(p * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0), p);
}
@fragment fn fs(v: V) -> @location(0) vec4f { return textureSample(src, smp, v.uv); }`,
      });
      pipeline = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module },
        fragment: { module, targets: [{ format: texture.format }] },
      });
      this.blits.set(texture.format, pipeline);
    }
    const smp = device.createSampler({ minFilter: 'linear', magFilter: 'linear' });
    const enc = device.createCommandEncoder();
    const view = (m: number) =>
      texture.createView({ dimension: '2d', baseArrayLayer: layer, arrayLayerCount: 1, baseMipLevel: m, mipLevelCount: 1 });
    for (let m = 1; m < texture.mipLevelCount; m++) {
      const pass = enc.beginRenderPass({ colorAttachments: [{ view: view(m), loadOp: 'clear', storeOp: 'store' }] });
      pass.setPipeline(pipeline);
      pass.setBindGroup(
        0,
        device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: view(m - 1) },
            { binding: 1, resource: smp },
          ],
        }),
      );
      pass.draw(3);
      pass.end();
    }
    device.queue.submit([enc.finish()]);
  }
}
