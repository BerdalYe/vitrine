export interface TargetDesc {
  format: GPUTextureFormat;
  /** Fraction of the render size, or of the output size when `output` is set. */
  scale?: number;
  output?: boolean;
  mips?: number;
  /** Keep last frame's contents available through `prev(name)`. */
  history?: boolean;
  usage?: number;
}

/** Screen-sized textures by name, reallocated when the size changes. */
export class Targets {
  private readonly descs = new Map<string, TargetDesc>();
  private readonly textures = new Map<string, GPUTexture[]>();
  private parity = 0;
  render: [number, number] = [1, 1];
  output: [number, number] = [1, 1];
  /** Increments whenever contents were discarded, so temporal passes can reset. */
  generation = 0;

  constructor(private readonly device: GPUDevice) {}

  /** Defining a name anew as something else drops what it held. */
  define(name: string, desc: TargetDesc): void {
    const old = this.descs.get(name);
    if (old && (Object.keys({ ...old, ...desc }) as (keyof TargetDesc)[]).some((k) => old[k] !== desc[k])) {
      for (const t of this.textures.get(name) ?? []) t.destroy();
      this.textures.delete(name);
    }
    this.descs.set(name, desc);
  }

  /** Returns true when textures were reallocated. */
  resize(render: [number, number], output: [number, number]): boolean {
    const same = (a: [number, number], b: [number, number]) => a[0] === b[0] && a[1] === b[1];
    const outputSame = same(output, this.output);
    if (same(render, this.render) && outputSame) return false;
    this.render = render;
    this.output = output;
    for (const [name, list] of this.textures) {
      if (this.descs.get(name)!.output && outputSame) continue;
      for (const t of list) t.destroy();
      this.textures.delete(name);
    }
    this.generation++;
    return true;
  }

  size(name: string): [number, number] {
    const d = this.desc(name);
    const [w, h] = d.output ? this.output : this.render;
    const s = d.scale ?? 1;
    return [Math.max(1, Math.ceil(w * s)), Math.max(1, Math.ceil(h * s))];
  }

  get(name: string): GPUTexture {
    const list = this.list(name);
    return list[this.desc(name).history ? this.parity : 0]!;
  }

  prev(name: string): GPUTexture {
    if (!this.desc(name).history) throw new Error(`Target "${name}" keeps no history`);
    return this.list(name)[1 - this.parity]!;
  }

  endFrame(): void {
    this.parity = 1 - this.parity;
  }

  destroy(): void {
    for (const list of this.textures.values()) for (const t of list) t.destroy();
    this.textures.clear();
  }

  private desc(name: string): TargetDesc {
    const d = this.descs.get(name);
    if (!d) throw new Error(`Unknown target "${name}"`);
    return d;
  }

  private list(name: string): GPUTexture[] {
    let list = this.textures.get(name);
    if (!list) {
      const d = this.desc(name);
      const [width, height] = this.size(name);
      const mips = Math.min(d.mips ?? 1, Math.floor(Math.log2(Math.max(width, height))) + 1);
      const make = () =>
        this.device.createTexture({
          label: name,
          size: [width, height],
          format: d.format,
          mipLevelCount: mips,
          usage: GPUTextureUsage.TEXTURE_BINDING | (d.usage ?? GPUTextureUsage.STORAGE_BINDING),
        });
      list = d.history ? [make(), make()] : [make()];
      this.textures.set(name, list);
    }
    return list;
  }
}
