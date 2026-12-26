import { preprocess, reflect, type Binding, type Defines } from './shader';

export type Resource = GPUBuffer | GPUTexture | GPUTextureView | GPUSampler;
export type Resources = Record<string, Resource>;

/** What pipelines need from the engine: the device and the shared scene bind group (group 0). */
export interface PassContext {
  device: GPUDevice;
  sceneLayout: GPUBindGroupLayout;
  /** Group 0 as currently bound. Passes that write shadow or caustic maps use `sceneGroupBare`. */
  sceneGroup: GPUBindGroup;
  sceneGroupBare: GPUBindGroup;
  /** Pipelines still compiling; the engine waits for these before the first frame. */
  pending: Promise<unknown>[];
}

const ids = new WeakMap<object, number>();
let nextId = 1;
const idOf = (o: object): number => {
  let id = ids.get(o);
  if (id === undefined) ids.set(o, (id = nextId++));
  return id;
};
const views = new WeakMap<GPUTexture, Map<string, GPUTextureView>>();
const viewOf = (t: GPUTexture, dimension: GPUTextureViewDimension): GPUTextureView => {
  let m = views.get(t);
  if (!m) views.set(t, (m = new Map()));
  let v = m.get(dimension);
  if (!v) m.set(dimension, (v = t.createView({ dimension })));
  return v;
};

let emptyLayouts = new WeakMap<GPUDevice, { layout: GPUBindGroupLayout; group: GPUBindGroup }>();
function empty(device: GPUDevice) {
  let e = emptyLayouts.get(device);
  if (!e) {
    const layout = device.createBindGroupLayout({ entries: [] });
    e = { layout, group: device.createBindGroup({ layout, entries: [] }) };
    emptyLayouts.set(device, e);
  }
  return e;
}

/** Shared plumbing: compiles a shader, reflects group 1, and builds bind groups from named resources. */
abstract class Program {
  protected readonly module: GPUShaderModule;
  protected readonly layout: GPUPipelineLayout;
  private readonly bindings: Binding[];
  private readonly groupLayout: GPUBindGroupLayout;
  private readonly cache = new Map<string, GPUBindGroup>();
  protected readonly usesScene: boolean;

  constructor(
    protected readonly ctx: PassContext,
    protected readonly label: string,
    source: string,
    defines: Defines,
    stages: number,
  ) {
    const code = preprocess(source, defines);
    const { device } = ctx;
    this.module = device.createShaderModule({ label, code });
    void this.module.getCompilationInfo().then((info) => {
      for (const m of info.messages)
        if (m.type === 'error')
          console.error(`[vitrine] ${label}:${m.lineNum} ${m.message}\n${code.split('\n')[m.lineNum - 1] ?? ''}`);
    });
    this.usesScene = /@group\(0\)/.test(code);
    this.bindings = reflect(code, 1);
    this.groupLayout = device.createBindGroupLayout({
      label,
      entries: this.bindings.map(({ binding, kind }) => {
        const writes =
          (kind.type === 'buffer' && kind.access === 'storage') || kind.type === 'storageTexture';
        const visibility = writes ? stages & ~GPUShaderStage.VERTEX : stages;
        switch (kind.type) {
          case 'buffer':
            return { binding, visibility, buffer: { type: kind.access } };
          case 'sampler':
            return { binding, visibility, sampler: { type: kind.sampler } };
          case 'texture':
            return { binding, visibility, texture: { sampleType: kind.sample, viewDimension: kind.dim } };
          case 'storageTexture':
            return {
              binding,
              visibility,
              storageTexture: { format: kind.format, access: kind.access, viewDimension: kind.dim },
            };
        }
      }),
    });
    this.layout = device.createPipelineLayout({
      label,
      bindGroupLayouts: [this.usesScene ? ctx.sceneLayout : empty(device).layout, this.groupLayout],
    });
  }

  protected bind(
    pass: GPUComputePassEncoder | GPURenderPassEncoder,
    resources: Resources,
    bare: boolean,
  ): void {
    const { device } = this.ctx;
    pass.setBindGroup(
      0,
      this.usesScene ? (bare ? this.ctx.sceneGroupBare : this.ctx.sceneGroup) : empty(device).group,
    );
    let key = '';
    const list = this.bindings.map((b) => {
      const r = resources[b.name];
      if (!r) throw new Error(`Pass "${this.label}" is missing resource "${b.name}"`);
      key += idOf(r) + ',';
      return r;
    });
    let group = this.cache.get(key);
    if (!group) {
      if (this.cache.size > 250) this.cache.clear();
      group = device.createBindGroup({
        label: this.label,
        layout: this.groupLayout,
        entries: this.bindings.map((b, i) => ({ binding: b.binding, resource: toBinding(list[i]!, b) })),
      });
      this.cache.set(key, group);
    }
    pass.setBindGroup(1, group);
  }
}

function toBinding(r: Resource, b: Binding): GPUBindingResource {
  if (r instanceof GPUBuffer) return { buffer: r };
  if (r instanceof GPUTexture) {
    const dim = b.kind.type === 'texture' || b.kind.type === 'storageTexture' ? b.kind.dim : '2d';
    return viewOf(r, dim);
  }
  return r;
}

export class Compute extends Program {
  private pipeline: GPUComputePipeline | null = null;

  /** `sync` compiles at once, for one-off setup kernels that run before anything is on screen. */
  constructor(ctx: PassContext, label: string, source: string, defines: Defines = {}, opts: { sync?: boolean } = {}) {
    super(ctx, label, source, defines, GPUShaderStage.COMPUTE);
    const desc: GPUComputePipelineDescriptor = {
      label,
      layout: this.layout,
      compute: { module: this.module, entryPoint: 'main' },
    };
    if (opts.sync) this.pipeline = ctx.device.createComputePipeline(desc);
    else ctx.pending.push(ctx.device.createComputePipelineAsync(desc).then((p) => (this.pipeline = p)));
  }

  run(
    encoder: GPUCommandEncoder,
    resources: Resources,
    x: number,
    y = 1,
    z = 1,
    opts: { bare?: boolean } = {},
  ): void {
    const pass = encoder.beginComputePass({ label: this.label });
    this.dispatch(pass, resources, x, y, z, opts);
    pass.end();
  }

  /** Records into an open compute pass; use this when chaining many small kernels. */
  dispatch(
    pass: GPUComputePassEncoder,
    resources: Resources,
    x: number,
    y = 1,
    z = 1,
    opts: { bare?: boolean } = {},
  ): void {
    if (!this.pipeline) throw new Error(`Pass "${this.label}" used before it finished compiling`);
    pass.setPipeline(this.pipeline);
    this.bind(pass, resources, opts.bare ?? false);
    pass.dispatchWorkgroups(x, y, z);
  }
}

export interface RasterOptions {
  targets: GPUColorTargetState[];
  depth?: GPUDepthStencilState;
  cull?: GPUCullMode;
  defines?: Defines;
  fragment?: boolean;
}

export class Raster extends Program {
  private pipeline: GPURenderPipeline | null = null;

  constructor(ctx: PassContext, label: string, source: string, opts: RasterOptions) {
    super(ctx, label, source, opts.defines ?? {}, GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT);
    const desc: GPURenderPipelineDescriptor = {
      label,
      layout: this.layout,
      vertex: { module: this.module, entryPoint: 'vs' },
      ...(opts.fragment === false
        ? {}
        : { fragment: { module: this.module, entryPoint: 'fs', targets: opts.targets } }),
      primitive: { topology: 'triangle-list', cullMode: opts.cull ?? 'none', frontFace: 'ccw' },
      ...(opts.depth ? { depthStencil: opts.depth } : {}),
    };
    ctx.pending.push(ctx.device.createRenderPipelineAsync(desc).then((p) => (this.pipeline = p)));
  }

  begin(pass: GPURenderPassEncoder, resources: Resources = {}, opts: { bare?: boolean } = {}): void {
    if (!this.pipeline) throw new Error(`Pass "${this.label}" used before it finished compiling`);
    pass.setPipeline(this.pipeline);
    this.bind(pass, resources, opts.bare ?? false);
  }
}

/** Draws one screen-covering triangle. The shader provides only `fs`; `#include "fullscreen"` gives `vs`. */
export class Fullscreen extends Raster {
  constructor(ctx: PassContext, label: string, source: string, format: GPUTextureFormat, defines: Defines = {}) {
    super(ctx, label, `#include "fullscreen"\n${source}`, { targets: [{ format }], defines });
  }

  draw(encoder: GPUCommandEncoder, target: GPUTextureView, resources: Resources): void {
    const pass = encoder.beginRenderPass({
      label: this.label,
      colorAttachments: [{ view: target, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }],
    });
    this.begin(pass, resources);
    pass.draw(3);
    pass.end();
  }
}

/** A small uniform buffer written from an array of numbers. One per use per frame. */
export class Uniform {
  readonly buffer: GPUBuffer;
  private readonly data: Float32Array;
  private readonly ints: Uint32Array;
  /** What the graphics chip has. */
  private readonly sent: Uint32Array;
  private fresh = true;

  constructor(
    private readonly device: GPUDevice,
    label: string,
    floats: number,
  ) {
    this.data = new Float32Array(Math.ceil(floats / 4) * 4);
    this.ints = new Uint32Array(this.data.buffer);
    this.sent = new Uint32Array(this.ints.length);
    this.buffer = device.createBuffer({
      label,
      size: this.data.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
  }

  /** Writes floats from the start; `ints` maps float index to an unsigned integer value. */
  set(values: ArrayLike<number>, ints: Record<number, number> = {}): GPUBuffer {
    this.data.set(values);
    for (const [i, v] of Object.entries(ints)) this.ints[Number(i)] = v;
    if (this.fresh || differs(this.sent, this.ints, this.ints.length)) {
      this.device.queue.writeBuffer(this.buffer, 0, this.data as Float32Array<ArrayBuffer>);
      this.sent.set(this.ints);
      this.fresh = false;
    }
    return this.buffer;
  }
}

const lists = new WeakMap<GPUBuffer, Uint32Array>();

/** Sends the beginning of a list, unless the graphics chip has the same already. */
export function sendList(device: GPUDevice, buffer: GPUBuffer, list: Uint32Array, count: number): void {
  let had = lists.get(buffer);
  if (had && had.length >= count && !differs(had, list, count)) return;
  device.queue.writeBuffer(buffer, 0, list as Uint32Array<ArrayBuffer>, 0, count);
  if (!had || had.length < count) lists.set(buffer, (had = new Uint32Array(list.length)));
  for (let i = 0; i < count; i++) had[i] = list[i]!;
}

function differs(a: Uint32Array, b: Uint32Array, count: number): boolean {
  for (let i = 0; i < count; i++) if (a[i] !== b[i]) return true;
  return false;
}
