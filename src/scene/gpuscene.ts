import type { PassContext } from '../core/pass';
import { Compute } from '../core/pass';
import { mat4, type Mat4 } from '../math/mat';
import { v3, type Vec3 } from '../math/vec';
import { Environment } from '../render/environment';
import { LTC_BASE64, LTC_SIZE } from '../render/ltc-data';
import mip3dWgsl from '../render/mip3d.wgsl?raw';
import noiseWgsl from '../render/noise.wgsl?raw';
import { buildMeshBvh, buildTree } from './bvh';
import type { Camera } from './camera';
import type { Geometry } from './geometry';
import { MATERIAL_FLOATS, packMaterial } from './material';
import type { Node, Scene } from './scene';
import { TextureStore } from './textures';

export const FLAG = { opaque: 1, glass: 2, noShadow: 4, water: 8, cutout: 16, glow: 32, thin: 64 } as const;
const INSTANCE_FLOATS = 44;
const FRAME_FLOATS = 1024;
const MAX_LIGHTS = 3;
const TILE_IRR = 8;
const TILE_VIS = 16;

interface MeshRange {
  firstIndex: number;
  indexCount: number;
  bvhRoot: number;
  min: Vec3;
  max: Vec3;
}

export interface FrameState {
  width: number;
  height: number;
  outWidth: number;
  outHeight: number;
  jitter: [number, number];
  time: number;
  dt: number;
  frame: number;
  probeBlend: number;
  probeRays: number;
  probesReady: boolean;
  dust?: { min: Vec3; size: Vec3; scale: number };
}

/** Everything the shaders see in bind group 0, kept in step with a `Scene`. */
export class GpuScene implements PassContext {
  readonly sceneLayout: GPUBindGroupLayout;
  sceneGroup!: GPUBindGroup;
  sceneGroupBare!: GPUBindGroup;
  readonly env: Environment;
  readonly textures: TextureStore;
  readonly pending: Promise<unknown>[] = [];
  shadowMaps: GPUTexture;
  readonly caustic: GPUTexture;
  probeIrr: GPUTexture;
  probeVis: GPUTexture;
  ranges: MeshRange[] = [];
  flags: number[] = [];
  /** Set when any node, light or material changed since the last frame. */
  moved = true;
  /** Values readable in surface programs as `frame.user[i]`. */
  readonly user = new Float32Array(16);

  private readonly frameData = new Float32Array(FRAME_FLOATS);
  private readonly frameInts = new Uint32Array(this.frameData.buffer);
  private readonly frameBuffer: GPUBuffer;
  private vertices: GPUBuffer;
  private indices: GPUBuffer;
  private bvh: GPUBuffer;
  private instances: GPUBuffer;
  private materials: GPUBuffer;
  private readonly noise: GPUTexture;
  private readonly ltc: GPUTexture;
  private readonly noShadows: GPUTexture;
  private readonly samplers: { clamp: GPUSampler; repeat: GPUSampler; shadow: GPUSampler };
  private instanceData = new Float32Array(0);
  private previous: Mat4[] = [];
  private lastState = '';
  private version = -1;
  private textureGeneration = 0;
  private prevViewProj: Mat4 | null = null;
  private instanceCount = 0;

  constructor(readonly device: GPUDevice, shadowSize = 1024) {
    const V = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT | GPUShaderStage.COMPUTE;
    const buffer = (binding: number, type: GPUBufferBindingType) => ({ binding, visibility: V, buffer: { type } });
    const texture = (binding: number, viewDimension: GPUTextureViewDimension, sampleType: GPUTextureSampleType = 'float') => ({
      binding,
      visibility: V,
      texture: { viewDimension, sampleType },
    });
    this.sceneLayout = device.createBindGroupLayout({
      label: 'scene',
      entries: [
        buffer(0, 'uniform'),
        ...[1, 2, 3, 4, 5].map((b) => buffer(b, 'read-only-storage')),
        texture(6, '3d'),
        texture(7, 'cube'),
        texture(8, 'cube'),
        texture(9, '2d-array'),
        texture(10, '2d-array'),
        texture(11, '2d-array'),
        texture(12, '2d-array', 'depth'),
        texture(13, '2d'),
        texture(14, '2d'),
        texture(15, '2d'),
        { binding: 16, visibility: V, sampler: { type: 'filtering' as const } },
        { binding: 17, visibility: V, sampler: { type: 'filtering' as const } },
        { binding: 18, visibility: V, sampler: { type: 'comparison' as const } },
      ],
    });
    this.frameBuffer = device.createBuffer({
      label: 'frame',
      size: this.frameData.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const linear = { magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear' } as const;
    this.samplers = {
      clamp: device.createSampler({ ...linear }),
      repeat: device.createSampler({ ...linear, addressModeU: 'repeat', addressModeV: 'repeat', addressModeW: 'repeat' }),
      shadow: device.createSampler({ ...linear, mipmapFilter: 'nearest', compare: 'greater-equal' }),
    };
    this.vertices = this.indices = this.bvh = this.instances = this.materials = this.storage('empty', new Float32Array(64));

    const { TEXTURE_BINDING, COPY_DST } = GPUTextureUsage;
    this.shadowMaps = this.depth(shadowSize, 1);
    this.noShadows = this.depth(1, 1);
    this.caustic = device.createTexture({ label: 'caustic', size: [512, 512], format: 'rgba16float', usage: TEXTURE_BINDING | COPY_DST });
    this.probeIrr = this.probeTexture('probe light', 1, 1);
    this.probeVis = this.probeTexture('probe distance', 1, 1);
    this.textures = new TextureStore(device);

    const bytes = Uint8Array.from(atob(LTC_BASE64), (c) => c.charCodeAt(0));
    this.ltc = device.createTexture({
      label: 'ltc',
      size: [LTC_SIZE, LTC_SIZE, 2],
      format: 'rgba16float',
      usage: TEXTURE_BINDING | COPY_DST,
    });
    device.queue.writeTexture({ texture: this.ltc }, bytes, { bytesPerRow: LTC_SIZE * 8, rowsPerImage: LTC_SIZE }, [LTC_SIZE, LTC_SIZE, 2]);

    this.env = new Environment(this);
    this.noise = this.makeNoise();
  }

  /** Uploads what changed. Call once per frame before recording passes. */
  sync(scene: Scene): void {
    let rebind = false;
    this.moved = false;
    if (this.version !== scene.version) {
      this.version = scene.version;
      this.rebuild(scene);
      rebind = true;
      this.moved = true;
    }
    if (this.textureGeneration !== this.textures.generation) {
      this.textureGeneration = this.textures.generation;
      rebind = true;
    }
    this.syncInstances(scene);
    const state = JSON.stringify([scene.lights, scene.sun, scene.fog, scene.water, scene.skyIntensity, scene.caustic?.receiverY]);
    if (state !== this.lastState) {
      this.lastState = state;
      this.moved = true;
    }
    if (rebind || !this.sceneGroup) this.rebind();
  }

  /** Shadow memory is one layer per light that casts, at the size the quality level allows. */
  setShadows(size: number, layers: number): void {
    if (this.shadowMaps.width === size && this.shadowMaps.depthOrArrayLayers === layers) return;
    this.shadowMaps.destroy();
    this.shadowMaps = this.depth(size, layers);
    this.moved = true;
    if (this.sceneGroup) this.rebind();
  }

  setProbeGrid(count: Vec3): void {
    this.probeIrr.destroy();
    this.probeVis.destroy();
    this.probeIrr = this.probeTexture('probe light', count[0] * count[1] * TILE_IRR, count[2] * TILE_IRR);
    this.probeVis = this.probeTexture('probe distance', count[0] * count[1] * TILE_VIS, count[2] * TILE_VIS);
    this.rebind();
  }

  writeFrame(scene: Scene, camera: Camera, s: FrameState): void {
    const d = this.frameData;
    const u = this.frameInts;
    let o = 0;
    const f = (...v: number[]) => {
      for (const x of v) d[o++] = x;
    };
    const i = (...v: number[]) => {
      for (const x of v) u[o++] = x;
    };
    const m = (x: Mat4) => {
      d.set(x, o);
      o += 16;
    };
    const aspect = s.outWidth / s.outHeight;
    const [tx, ty] = camera.tan(aspect);
    const clean = camera.viewProj(aspect);
    const { right, up, forward } = camera.basis();
    const pixel = (2 * ty) / s.height;
    m(camera.viewProj(aspect, s.jitter));
    m(clean);
    m(this.prevViewProj ?? clean);
    this.prevViewProj = clean;
    f(...camera.position, s.time, ...right, tx, ...up, ty, ...forward, camera.near);
    f(s.width, s.height, 1 / s.width, 1 / s.height, s.outWidth, s.outHeight, 1 / s.outWidth, 1 / s.outHeight);
    f(...s.jitter, ...camera.shift);
    i(s.frame, scene.lights.length, this.instanceCount, s.probesReady ? 1 : 0);
    const fog = scene.fog;
    f(...fog.color, fog.density, fog.anisotropy, fog.heightFalloff, fog.baseHeight, s.dust?.scale ?? 0);
    f(camera.apertureRadius(), camera.focus(), pixel, 2 ** camera.exposure);
    f(scene.skyIntensity, this.env.mips, 1, s.dt);
    const pb = scene.probeBounds;
    const pc = scene.probeCount;
    const spacing: Vec3 = pb
      ? [0, 1, 2].map((k) => (pb.max[k]! - pb.min[k]!) / Math.max(1, pc[k]! - 1)) as Vec3
      : [1, 1, 1];
    f(...(pb?.min ?? [0, 0, 0]), s.probeBlend, ...spacing, 0.35 * Math.min(...spacing));
    i(...pc, s.probeRays);
    f(scene.water?.level ?? -1e9, scene.water ? 1 : 0, scene.water?.amplitude ?? 0, 0);
    const c = scene.caustic;
    const ci = c ? scene.nodes.indexOf(c.node) : -1;
    if (c && ci >= 0 && scene.sun) {
      const patch = causticPatch(c.node, this.ranges[ci]!, scene.sun.direction, c.receiverY);
      f(patch.x, patch.z, patch.half, c.receiverY, c.node.visible ? (c.strength ?? 1) : 0, ci, patch.radius, patch.cy);
    } else f(0, 0, 1, 0, 0, 0, 0, 0);
    f(...(s.dust?.min ?? [0, 0, 0]), 0, ...(s.dust?.size ?? [1, 1, 1]), 0);
    this.userAt = o;
    f(...this.user);

    const sun = scene.sun;
    if (sun) {
      const dir = v3.norm(sun.direction);
      const fit = fitSun(dir, scene.bounds);
      f(...dir, Math.tan((sun.angularRadius * Math.PI) / 180), ...sun.irradiance, 0);
      m(fit.matrix);
      f(fit.width, fit.range, fit.width / this.shadowMaps.width, 1);
      const w = sun.window;
      if (w) {
        f(...w.center, 1, ...v3.norm(w.right), w.width / 2, ...v3.norm(w.up), w.height / 2);
        f(w.panes?.[0] ?? 1, w.panes?.[1] ?? 1, (w.bar ?? 0) / 2, 0);
      } else for (let k = 0; k < 16; k++) f(0);
    } else {
      f(0, 1, 0, 0, 0, 0, 0, 0);
      m(mat4.identity());
      f(1, 1, 1, 0);
      for (let k = 0; k < 16; k++) f(0);
    }
    const mid = v3.scale(v3.add(scene.bounds.min, scene.bounds.max), 0.5);
    const rad = v3.dist(scene.bounds.min, scene.bounds.max) / 2;
    scene.lights.slice(0, MAX_LIGHTS).forEach((l, k) => {
      const n = v3.norm(v3.sub(l.target, l.position));
      let ax = v3.cross([0, 1, 0], n);
      if (v3.len(ax) < 1e-4) ax = [1, 0, 0];
      ax = v3.norm(ax);
      const ay = v3.cross(n, ax);
      const toMid = v3.sub(mid, l.position);
      const dist = v3.len(toMid);
      // A light outside the scene aims at it. One inside looks straight ahead, so that the wall it is
      // mounted on stays behind the view and never counts as a blocker.
      const aim = dist > rad * 1.05 && v3.dot(v3.norm(toMid), n) > 0.5 ? toMid : n;
      const tan = Math.min(dist > rad * 1.05 ? rad / Math.sqrt(dist * dist - rad * rad) : 2.2, 2.2);
      const near = 0.05;
      const view = mat4.lookAt(l.position, v3.add(l.position, aim));
      const sm = mat4.mul(mat4.perspectiveReverseZ(tan, tan, near), view);
      f(...l.position, l.width / 2, ...ax, l.height / 2, ...ay, l.visible ? (l.offCamera ? 1 : 2) : 0, ...n, l.shadow ? k + 1 : -1);
      f(...l.radiance, near);
      m(sm);
      f(view[0]!, view[4]!, view[8]!, 1 / (2 * tan), view[1]!, view[5]!, view[9]!, Math.max(dist - rad, 0.2));
    });
    this.device.queue.writeBuffer(this.frameBuffer, 0, d);
  }

  private userAt = 0;
  /** Uploads only the values set from script, for running simulations between drawn frames. */
  writeUser(): void {
    this.frameData.set(this.user, this.userAt);
    this.device.queue.writeBuffer(this.frameBuffer, this.userAt * 4, this.user);
  }

  range(i: number): MeshRange {
    return this.ranges[i]!;
  }
  bindIndices(pass: GPURenderPassEncoder): void {
    pass.setIndexBuffer(this.indices, 'uint32');
  }

  private rebuild(scene: Scene): void {
    const meshes = new Map<Geometry, MeshRange & { vertexBase: number }>();
    const treeParts: { tree: ReturnType<typeof buildTree>; base: number; firstIndex: number }[] = [];
    let vertexCount = 0;
    let indexCount = 0;
    const tlasReserve = Math.max(2, scene.nodes.length * 2);
    let nodeCount = tlasReserve;
    const indexParts: { data: Uint32Array; at: number; base: number }[] = [];
    for (const { geometry: g } of scene.nodes) {
      if (meshes.has(g)) continue;
      const { tree, indices } = buildMeshBvh(g);
      meshes.set(g, {
        firstIndex: indexCount,
        indexCount: indices.length,
        bvhRoot: nodeCount,
        min: [tree.bounds[0]!, tree.bounds[1]!, tree.bounds[2]!],
        max: [tree.bounds[3]!, tree.bounds[4]!, tree.bounds[5]!],
        vertexBase: vertexCount,
      });
      treeParts.push({ tree, base: nodeCount, firstIndex: indexCount });
      indexParts.push({ data: indices, at: indexCount, base: vertexCount });
      vertexCount += g.positions.length / 3;
      indexCount += indices.length;
      nodeCount += tree.count;
    }
    const v = new Float32Array(Math.max(1, vertexCount) * 8);
    for (const [g, r] of meshes)
      for (let k = 0; k < g.positions.length / 3; k++) {
        const o = (r.vertexBase + k) * 8;
        v.set(g.positions.subarray(k * 3, k * 3 + 3), o);
        v[o + 3] = g.uvs[k * 2] ?? 0;
        v.set(g.normals.subarray(k * 3, k * 3 + 3), o + 4);
        v[o + 7] = g.uvs[k * 2 + 1] ?? 0;
      }
    const idx = new Uint32Array(Math.max(4, indexCount));
    for (const p of indexParts) for (let k = 0; k < p.data.length; k++) idx[p.at + k] = p.data[k]! + p.base;
    const nodes = new Float32Array(nodeCount * 8);
    const nodeInts = new Uint32Array(nodes.buffer);
    for (const { tree, base, firstIndex } of treeParts)
      for (let n = 0; n < tree.count; n++) {
        const count = tree.links[n * 2 + 1]!;
        const left = tree.links[n * 2]!;
        writeNode(nodes, nodeInts, base + n, tree.bounds, n, count ? firstIndex + left * 3 : base + left, count);
      }
    const mats = new Float32Array(Math.max(1, scene.materials.length) * MATERIAL_FLOATS);
    scene.materials.forEach((mat, k) => packMaterial(mat, mats, k * MATERIAL_FLOATS));

    for (const b of new Set([this.vertices, this.indices, this.bvh, this.instances, this.materials])) b.destroy();
    this.vertices = this.storage('vertices', v);
    this.indices = this.storage('indices', idx, GPUBufferUsage.INDEX);
    this.bvh = this.storage('bvh', nodes);
    this.materials = this.storage('materials', mats);
    this.instanceData = new Float32Array(Math.max(1, scene.nodes.length) * INSTANCE_FLOATS);
    this.instances = this.storage('instances', this.instanceData);
    this.ranges = scene.nodes.map((n) => meshes.get(n.geometry)!);
    this.previous = scene.nodes.map((n) => n.matrix);
    this.tlasKey = [];
  }

  private tlasKey: (Mat4 | null)[] = [];
  /** World box of every visible node, by node. */
  readonly boxes = new Map<number, { lo: Vec3; hi: Vec3 }>();

  /** Visible nodes, nearest first, so that what they hide is never shaded. */
  nearestFirst(from: Vec3): number[] {
    const far = new Map<number, number>();
    for (const [k, b] of this.boxes) far.set(k, Math.hypot(...[0, 1, 2].map((a) => Math.max(b.lo[a]! - from[a]!, from[a]! - b.hi[a]!, 0))) + v3.dist(b.lo, b.hi) * 0.02);
    return [...far.keys()].sort((a, b) => far.get(a)! - far.get(b)!);
  }

  private syncInstances(scene: Scene): void {
    const d = this.instanceData;
    const u = new Uint32Array(d.buffer);
    const boxes: number[] = [];
    const ids: number[] = [];
    let dirty = false;
    this.flags = scene.nodes.map((n) => {
      const mat = scene.materials[n.material]!;
      const water = mat.program === 'water';
      const base = (mat.transmission ?? 0) > 0.5 ? FLAG.glass : FLAG.opaque;
      if (n.visible && n.glowOnly) return FLAG.glow | FLAG.noShadow;
      return !n.visible ? 0 : base | (n.castShadow ? 0 : FLAG.noShadow) | (water ? FLAG.water : 0) | (mat.alphaCutoff ? FLAG.cutout : 0) | (mat.thin ? FLAG.thin : 0);
    });
    scene.nodes.forEach((n, k) => {
      const key = n.visible ? n.matrix : null;
      if (this.tlasKey[k] !== key) {
        this.tlasKey[k] = key;
        dirty = true;
      }
      const o = k * INSTANCE_FLOATS;
      const row = (at: number, m: Mat4) => {
        for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) d[o + at + r * 4 + c] = m[c * 4 + r]!;
      };
      const r = this.ranges[k]!;
      row(0, n.matrix);
      row(12, mat4.invert(n.matrix));
      row(24, this.previous[k]!);
      this.previous[k] = n.matrix;
      u[o + 36] = n.material;
      u[o + 37] = r.firstIndex;
      u[o + 38] = r.bvhRoot;
      u[o + 39] = this.flags[k]!;
      d.set(n.params, o + 40);
      if (!n.visible) return void this.boxes.delete(k);
      const lo: Vec3 = [Infinity, Infinity, Infinity];
      const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
      for (let c = 0; c < 8; c++) {
        const p = mat4.point(n.matrix, [c & 1 ? r.max[0] : r.min[0], c & 2 ? r.max[1] : r.min[1], c & 4 ? r.max[2] : r.min[2]]);
        for (let a = 0; a < 3; a++) {
          lo[a] = Math.min(lo[a]!, p[a]!);
          hi[a] = Math.max(hi[a]!, p[a]!);
        }
      }
      this.boxes.set(k, { lo, hi });
      boxes.push(lo[0] - 1e-4, lo[1] - 1e-4, lo[2] - 1e-4, hi[0] + 1e-4, hi[1] + 1e-4, hi[2] + 1e-4);
      ids.push(k);
    });
    this.instanceCount = ids.length;
    if (d.length) this.device.queue.writeBuffer(this.instances, 0, d as Float32Array<ArrayBuffer>);
    if (!dirty) return;
    this.moved = true;
    if (!ids.length) return;
    const tree = buildTree(new Float32Array(boxes), 1);
    const nodes = new Float32Array(tree.count * 8);
    const ints = new Uint32Array(nodes.buffer);
    for (let n = 0; n < tree.count; n++) {
      const count = tree.links[n * 2 + 1]!;
      const left = tree.links[n * 2]!;
      writeNode(nodes, ints, n, tree.bounds, n, count ? ids[tree.order[left]!]! : left, count);
    }
    this.device.queue.writeBuffer(this.bvh, 0, nodes);
  }

  private rebind(): void {
    const make = (shadows: GPUTexture) =>
      this.device.createBindGroup({
        label: 'scene',
        layout: this.sceneLayout,
        entries: [
          this.frameBuffer,
          this.vertices,
          this.indices,
          this.bvh,
          this.instances,
          this.materials,
          this.noise.createView(),
          this.env.specular.createView({ dimension: 'cube' }),
          this.env.irradiance.createView({ dimension: 'cube' }),
          this.ltc.createView({ dimension: '2d-array' }),
          this.textures.color.createView({ dimension: '2d-array' }),
          this.textures.data.createView({ dimension: '2d-array' }),
          shadows.createView({ dimension: '2d-array' }),
          this.probeIrr.createView(),
          this.probeVis.createView(),
          this.caustic.createView(),
          this.samplers.clamp,
          this.samplers.repeat,
          this.samplers.shadow,
        ].map((r, binding) => ({ binding, resource: r instanceof GPUBuffer ? { buffer: r } : r })),
      });
    this.sceneGroup = make(this.shadowMaps);
    this.sceneGroupBare = make(this.noShadows);
  }

  private depth(size: number, layers: number): GPUTexture {
    return this.device.createTexture({
      label: 'shadow maps',
      size: [size, size, layers],
      format: 'depth32float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
    });
  }

  private storage(label: string, data: Float32Array | Uint32Array, usage = 0): GPUBuffer {
    const b = this.device.createBuffer({
      label,
      size: Math.max(256, data.byteLength),
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | usage,
    });
    this.device.queue.writeBuffer(b, 0, data as Float32Array<ArrayBuffer>);
    return b;
  }

  private probeTexture(label: string, w: number, h: number): GPUTexture {
    return this.device.createTexture({
      label,
      size: [w, h],
      format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
  }

  private makeNoise(): GPUTexture {
    const size = 128;
    const texture = this.device.createTexture({
      label: 'noise',
      size: [size, size, size],
      dimension: '3d',
      format: 'rgba16float',
      mipLevelCount: 6,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING,
    });
    const level = (m: number) => texture.createView({ baseMipLevel: m, mipLevelCount: 1 });
    const enc = this.device.createCommandEncoder({ label: 'noise' });
    new Compute(this, 'noise', noiseWgsl, {}, { sync: true }).run(enc, { dst: level(0) }, size / 4, size / 4, size / 4);
    const down = new Compute(this, 'noise mips', mip3dWgsl, {}, { sync: true });
    for (let m = 1; m < 6; m++) {
      const n = Math.ceil((size >> m) / 4);
      down.run(enc, { src: level(m - 1), dst: level(m) }, n, n, n);
    }
    this.device.queue.submit([enc.finish()]);
    return texture;
  }
}

function writeNode(f: Float32Array, u: Uint32Array, at: number, b: Float32Array, n: number, left: number, count: number): void {
  const o = at * 8;
  f.set(b.subarray(n * 6, n * 6 + 3), o);
  u[o + 3] = left;
  f.set(b.subarray(n * 6 + 3, n * 6 + 6), o + 4);
  u[o + 7] = count;
}

/** Orthographic view along the sun that just covers the box. Depth 1 is nearest the sun. */
function fitSun(dir: Vec3, box: { min: Vec3; max: Vec3 }): { matrix: Mat4; width: number; range: number } {
  let r = v3.cross([0, 1, 0], dir);
  if (v3.len(r) < 1e-3) r = [1, 0, 0];
  r = v3.norm(r);
  const u = v3.cross(dir, r);
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let c = 0; c < 8; c++) {
    const p: Vec3 = [c & 1 ? box.max[0] : box.min[0], c & 2 ? box.max[1] : box.min[1], c & 4 ? box.max[2] : box.min[2]];
    [r, u, dir].forEach((a, k) => {
      const x = v3.dot(a, p);
      lo[k] = Math.min(lo[k]!, x);
      hi[k] = Math.max(hi[k]!, x);
    });
  }
  const width = Math.max(hi[0]! - lo[0]!, hi[1]! - lo[1]!) * 1.01;
  const range = hi[2]! - lo[2]! + 0.2;
  const cx = (lo[0]! + hi[0]!) / 2;
  const cy = (lo[1]! + hi[1]!) / 2;
  const k = 2 / width;
  return {
    width,
    range,
    matrix: new Float32Array([
      r[0] * k, u[0] * k, dir[0] / range, 0,
      r[1] * k, u[1] * k, dir[1] / range, 0,
      r[2] * k, u[2] * k, dir[2] / range, 0,
      -cx * k, -cy * k, -(lo[2]! - 0.1) / range, 1,
    ]),
  };
}

/** Ground area that light passing a glass object can reach. */
function causticPatch(node: Node, r: MeshRange, sunDir: Vec3, y: number) {
  const c = mat4.point(node.matrix, v3.scale(v3.add(r.min, r.max), 0.5));
  const s = Math.hypot(node.matrix[0]!, node.matrix[1]!, node.matrix[2]!);
  const radius = (v3.dist(r.min, r.max) / 2) * s;
  const d = v3.norm(sunDir);
  const t = (c[1] - y) / Math.max(d[1], 0.1);
  return { x: c[0] - d[0] * t, z: c[2] - d[2] * t, half: (radius / Math.max(d[1], 0.25)) * 1.5, radius, cy: c[1] };
}
