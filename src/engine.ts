import type { GPU } from './core/gpu';
import { Compute, Fullscreen, Raster, Uniform, type Resources } from './core/pass';
import { registerChunk } from './core/shader';
import { Targets } from './core/targets';
import { halton } from './math/rng';
import { QUALITY, type Level, type Quality } from './render/quality';
import { Camera } from './scene/camera';
import { FLAG, GpuScene } from './scene/gpuscene';
import { assembleSurface } from './scene/material';
import type { Scene } from './scene/scene';

import aoWgsl from './render/ao.wgsl?raw';
import aoBlurWgsl from './render/ao-blur.wgsl?raw';
import bloomWgsl from './render/bloom.wgsl?raw';
import causticWgsl from './render/caustic.wgsl?raw';
import dofApplyWgsl from './render/dof-apply.wgsl?raw';
import dofGatherWgsl from './render/dof-gather.wgsl?raw';
import dofPrepareWgsl from './render/dof-prepare.wgsl?raw';
import filmWgsl from './render/film.wgsl?raw';
import fogWgsl from './render/fog.wgsl?raw';
import fogApplyWgsl from './render/fog-apply.wgsl?raw';
import fogIntegrateWgsl from './render/fog-integrate.wgsl?raw';
import gbufferWgsl from './render/gbuffer.wgsl?raw';
import lightingWgsl from './render/lighting.wgsl?raw';
import probeBlendWgsl from './render/probe-blend.wgsl?raw';
import probesWgsl from './render/probes.wgsl?raw';
import reflectWgsl from './render/reflect.wgsl?raw';
import reflectFilterWgsl from './render/reflect-filter.wgsl?raw';
import shadowWgsl from './render/shadow.wgsl?raw';
import taaWgsl from './render/taa.wgsl?raw';
import transmissionWgsl from './render/transmission.wgsl?raw';
import bsdf from './shaders/bsdf.wgsl?raw';
import common from './shaders/common.wgsl?raw';
import froxel from './shaders/froxel.wgsl?raw';
import fullscreen from './shaders/fullscreen.wgsl?raw';
import lights from './shaders/lights.wgsl?raw';
import radiance from './shaders/radiance.wgsl?raw';
import sceneChunk from './shaders/scene.wgsl?raw';
import surface from './shaders/surface.wgsl?raw';
import trace from './shaders/trace.wgsl?raw';
import pathWgsl from './trace/pathtracer.wgsl?raw';
import resolveWgsl from './trace/resolve.wgsl?raw';
import screenWgsl from './render/screen.wgsl?raw';

export interface Film {
  /** Share of light scattered by the lens. 0.03 is a clean modern lens. */
  bloom: number;
  grain: number;
  vignette: number;
  /** Colour fringing towards the corners. */
  fringe: number;
  sharpen: number;
  saturation: number;
  contrast: number;
  /** 0 takes bright light the soft way of AgX, 1 the strong way of ACES. */
  punch: number;
}

/** Everything a plug-in effect may draw into or read from, handed to its hooks each frame. */
export interface EffectContext {
  engine: Engine;
  encoder: GPUCommandEncoder;
  dt: number;
  time: number;
  frame: number;
}

/** An effect joins the frame by implementing any of these. */
export interface Effect {
  /** Runs before anything is drawn. */
  simulate?(ctx: EffectContext): void;
  /** Called inside each shadow pass. `light` is -1 for the sun, otherwise a rectangle light's index. */
  shadow?(pass: GPURenderPassEncoder, light: number): void;
  /** Called inside the opaque geometry pass; see `GBUFFER_TARGETS` for the attachments. */
  gbuffer?(pass: GPURenderPassEncoder): void;
  /** Runs on the finished linear picture. Return a different texture to replace it. */
  post?(ctx: EffectContext, picture: GPUTexture): GPUTexture;
  /** True while the effect is changing the picture, which holds off path-traced refinement. */
  readonly active?: boolean;
  /** True when its shadows changed. */
  readonly castsShadow?: boolean;
  /** Material drawn only on screen, not in the ray-traced scene. Glass and water then pick it up from the picture. */
  readonly screenMaterial?: number;
}

export const GBUFFER_TARGETS: GPUColorTargetState[] = [
  { format: 'rgba8unorm' },
  { format: 'rgba16float' },
  { format: 'rgba16float' },
  { format: 'rg16float' },
];
export const DEPTH_WRITE: GPUDepthStencilState = {
  format: 'depth32float',
  depthCompare: 'greater',
  depthWriteEnabled: true,
};
const PROBE_FRAMES = 160;
/** Frames without any change before time slows down for the refined picture. */
const SETTLE_FRAMES = 90;

type Passes = ReturnType<Engine['compile']>;

export class Engine {
  readonly scene: Scene;
  readonly camera = new Camera();
  readonly gpu: GPU;
  readonly gpuScene: GpuScene;
  readonly targets: Targets;
  readonly film: Film = { bloom: 0.035, grain: 0.018, vignette: 0.8, fringe: 0.005, sharpen: 0.6, saturation: 1.14, contrast: 1.2, punch: 0 };
  readonly effects: Effect[] = [];
  quality: Quality;
  level: Level;
  /** Multiplies the quality level's internal resolution; the governor drives this. */
  dynamicScale = 1;
  /** Share of the path-traced picture on screen, 0..1. */
  refinement = 0;
  /** Turns path-traced refinement on or off for this moment in the experience. */
  refine = true;
  /** Dust from a fluid for the haze: density in x, temperature in y. */
  dust: { texture: GPUTexture; min: [number, number, number]; size: [number, number, number]; scale: number } | null = null;
  time = 0;
  /** Speed of water, haze and simulations. Eases to 0 before a still view is refined, so nothing smears. */
  timeScale = 1;
  frame = 0;

  private passes!: Passes;
  private uniforms = new Map<string, Uniform>();
  private readonly sampler: GPUSampler;
  private readonly emptyDust: GPUTexture;
  private fog: GPUTexture[] = [];
  private fogTotal: GPUTexture | null = null;
  private probeRays!: GPUBuffer;
  private probeOut: GPUTexture[] = [];
  private probeKey = '';
  private probeAge = 0;
  private causticBins: GPUBuffer | null = null;
  private causticOut: GPUTexture | null = null;
  private causticAge = 0;
  private causticKey = '';
  private accum: GPUBuffer | null = null;
  private sample = 0;
  private row = 0;
  private rowsPerFrame = 6;
  private still = 0;
  private viewKey = '';
  private wasActive = false;
  private historyReset = true;

  private constructor(gpu: GPU, scene: Scene, level: Level) {
    this.gpu = gpu;
    this.scene = scene;
    this.level = level;
    this.quality = { ...QUALITY[level] };
    for (const [name, code] of Object.entries({ common, scene: sceneChunk, bsdf, trace, lights, froxel, fullscreen, radiance }))
      registerChunk(name, code);
    registerChunk('surface', assembleSurface(surface));
    const { device } = gpu;
    this.gpuScene = new GpuScene(device, this.quality.shadowSize);
    this.targets = new Targets(device);
    this.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    this.emptyDust = device.createTexture({ size: [1, 1, 1], dimension: '3d', format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING });
    this.defineTargets();
  }

  /** Register surface programs before calling this; they are compiled into every pass. */
  static async create(gpu: GPU, scene: Scene, level: Level = 'high'): Promise<Engine> {
    const e = new Engine(gpu, scene, level);
    e.gpuScene.env.setSky(scene.sky);
    e.passes = e.compile();
    await e.ready();
    return e;
  }

  /** Resolves when every pipeline requested so far has compiled. */
  async ready(): Promise<void> {
    while (this.gpuScene.pending.length) await Promise.all(this.gpuScene.pending.splice(0));
  }

  async setLevel(level: Level): Promise<void> {
    if (level === this.level) return;
    const quality = { ...QUALITY[level] };
    const old = this.quality;
    this.quality = quality;
    let passes: Passes;
    try {
      passes = this.compile();
      await this.ready();
    } catch (e) {
      this.quality = old;
      throw e;
    }
    this.passes = passes;
    this.level = level;
    this.defineTargets();
    this.targets.destroy();
    this.probeKey = '';
    this.fog.forEach((t) => t.destroy());
    this.fog = [];
    this.historyReset = true;
  }

  get context() {
    return this.gpuScene;
  }
  /** Pictures that materials can use. `add` returns the number to put in `colorMap` and its siblings. */
  get textures() {
    return this.gpuScene.textures;
  }

  uniform(name: string, values: number[], ints: Record<number, number> = {}): GPUBuffer {
    let u = this.uniforms.get(name);
    if (!u) this.uniforms.set(name, (u = new Uniform(this.gpu.device, name, values.length)));
    return u.set(values, ints);
  }

  private defineTargets(): void {
    const { RENDER_ATTACHMENT, STORAGE_BINDING, COPY_SRC } = GPUTextureUsage;
    const t = this.targets;
    t.define('depth', { format: 'depth32float', usage: RENDER_ATTACHMENT });
    t.define('albedo', { format: 'rgba8unorm', usage: RENDER_ATTACHMENT });
    t.define('normal', { format: 'rgba16float', usage: RENDER_ATTACHMENT });
    t.define('emissive', { format: 'rgba16float', usage: RENDER_ATTACHMENT });
    t.define('velocity', { format: 'rg16float', usage: RENDER_ATTACHMENT });
    t.define('ao', { format: 'rgba16float', scale: 0.5 });
    t.define('aoBlur', { format: 'rgba16float', scale: 0.5 });
    t.define('reflect', { format: 'rgba16float', scale: this.quality.reflections || 0.1 });
    t.define('reflectHist', { format: 'rgba16float', scale: this.quality.reflections || 0.1, history: true });
    t.define('hdr', { format: 'rgba16float', usage: STORAGE_BINDING | RENDER_ATTACHMENT | COPY_SRC });
    t.define('behind', { format: 'rgba16float', usage: STORAGE_BINDING | RENDER_ATTACHMENT });
    t.define('grainDepth', { format: 'rgba16float', usage: STORAGE_BINDING });
    t.define('taa', { format: 'rgba16float', output: true, history: true });
    t.define('coc', { format: 'rgba16float', output: true, scale: 0.5 });
    t.define('bokeh', { format: 'rgba16float', output: true, scale: 0.5 });
    t.define('lens', { format: 'rgba16float', output: true });
    t.define('refined', { format: 'rgba16float', output: true });
    for (const p of ['live', 'still'])
      for (let i = 0; i < 6; i++) {
        t.define(`${p}Down${i}`, { format: 'rgba16float', output: true, scale: 0.5 ** (i + 1) });
        if (i < 5) t.define(`${p}Up${i}`, { format: 'rgba16float', output: true, scale: 0.5 ** (i + 1) });
      }
  }

  private compile() {
    const c = this.gpuScene;
    const q = this.quality;
    const shadowDepth: GPUDepthStencilState = { ...DEPTH_WRITE };
    const glass: GPUColorTargetState[] = [{ format: 'rgba16float' }, { format: 'rg16float' }];
    const glassDepth: GPUDepthStencilState = { ...DEPTH_WRITE };
    const over: GPUColorTargetState = {
      format: 'rgba16float',
      blend: {
        color: { srcFactor: 'one', dstFactor: 'src-alpha', operation: 'add' },
        alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
      },
    };
    const radius = 14;
    return {
      shadow: new Raster(c, 'shadow', shadowWgsl, { targets: [], depth: shadowDepth, fragment: false }),
      shadowCut: new Raster(c, 'shadow cutout', shadowWgsl, { targets: [], depth: shadowDepth, defines: { CUTOUT: true } }),
      gbuffer: new Raster(c, 'gbuffer', gbufferWgsl, { targets: GBUFFER_TARGETS, depth: DEPTH_WRITE }),
      gbufferCutout: new Raster(c, 'gbuffer cutout', gbufferWgsl, { targets: GBUFFER_TARGETS, depth: DEPTH_WRITE, defines: { CUTOUT: true } }),
      probes: new Compute(c, 'probe rays', probesWgsl),
      probeLight: new Compute(c, 'probe light', probeBlendWgsl, { TILE: 8 }),
      probeDistance: new Compute(c, 'probe distance', probeBlendWgsl, { TILE: 16, DISTANCE: true }),
      caustic: new Compute(c, 'caustic photons', causticWgsl),
      causticResolve: new Compute(c, 'caustic resolve', causticWgsl, { RESOLVE: true }),
      ao: new Compute(c, 'ao', aoWgsl, { STEPS: q.aoSteps }),
      aoBlur: new Compute(c, 'ao blur', aoBlurWgsl),
      reflect: new Compute(c, 'reflections', reflectWgsl),
      reflectFilter: new Compute(c, 'reflection filter', reflectFilterWgsl),
      lighting: new Compute(c, 'lighting', lightingWgsl, { SHADOW: q.shadowSamples }),
      glass: new Raster(c, 'glass', transmissionWgsl, { targets: glass, depth: glassDepth, defines: { BOUNCES: q.glassBounces } }),
      pane: new Raster(c, 'thin glass', transmissionWgsl, {
        // Leaves depth and motion to what lies behind, which is what the eye follows.
        targets: [over, { format: 'rg16float', writeMask: 0 }], depth: { ...DEPTH_WRITE, depthWriteEnabled: false }, cull: 'back',
        defines: { THIN: true, BOUNCES: 0 },
      }),
      screen: new Compute(c, 'screen copy', screenWgsl),
      glassGrains: new Raster(c, 'glass with grains', transmissionWgsl, { targets: glass, depth: glassDepth, defines: { BOUNCES: q.glassBounces, GRAINS: true } }),
      fog: new Compute(c, 'haze', fogWgsl),
      fogIntegrate: new Compute(c, 'haze total', fogIntegrateWgsl),
      fogApply: new Raster(c, 'haze apply', `#include "fullscreen"\n${fogApplyWgsl}`, { targets: [over] }),
      taa: new Compute(c, 'temporal', taaWgsl),
      dofPrepare: new Compute(c, 'focus', dofPrepareWgsl, { RADIUS: radius }),
      dofGather: new Compute(c, 'bokeh', dofGatherWgsl, { RADIUS: radius, TAPS: Math.max(q.bokeh, 1) }),
      dofApply: new Compute(c, 'bokeh apply', dofApplyWgsl),
      bloomFirst: new Compute(c, 'bloom first', bloomWgsl, { FIRST: true }),
      bloomDown: new Compute(c, 'bloom down', bloomWgsl),
      bloomUp: new Compute(c, 'bloom up', bloomWgsl, { UP: true }),
      film: new Fullscreen(c, 'film', filmWgsl, this.gpu.format),
      path: new Compute(c, 'path tracer', pathWgsl),
      resolve: new Compute(c, 'path resolve', resolveWgsl),
    };
  }

  /** Draws one frame. `dt` is in seconds and is clamped, so a long pause never jolts a simulation. */
  render(dt: number): void {
    const { device, canvas, context } = this.gpu;
    dt = Math.min(Math.max(dt, 0), 1 / 20);
    const w = canvas.width;
    const h = canvas.height;
    if (w < 1 || h < 1) return;
    if (this.finished(w, h)) return;
    const scale = Math.max(this.quality.scale * this.dynamicScale, Math.min(this.quality.minScale, this.quality.scale));
    const rw = Math.max(1, Math.round(w * scale));
    const rh = Math.max(1, Math.round(h * scale));
    if (this.targets.resize([rw, rh], [w, h])) {
      this.historyReset = true;
      this.restartRefinement();
    }
    const settling = this.refine && this.quality.refine > 0 && this.still > SETTLE_FRAMES;
    this.timeScale = settling ? Math.max(0, this.timeScale - dt / 1.2) : Math.min(1, this.timeScale + dt / 0.5);
    dt *= this.timeScale;
    this.time += dt;
    if (this.historyReset) {
      this.frame = 0;
      this.historyReset = false;
    }

    const scene = this.scene;
    const gs = this.gpuScene;
    gs.setShadows(this.quality.shadowSize, 1 + scene.lights.length);
    if (!this.synced) gs.sync(scene);
    this.synced = false;
    this.syncProbes();

    const effectActive = this.effects.some((e) => e.active);
    const disturbed = gs.moved || effectActive || this.wasActive;
    this.wasActive = effectActive;
    if (gs.moved) {
      // Bounce light keeps what it knows but listens harder to what is new.
      this.probeAge = Math.min(this.probeAge, 6 * Math.max(1, Math.round(1 / this.quality.probeShare)));
    }
    this.trackStillness(disturbed);

    const upscale = w / rw;
    const phases = Math.ceil(8 * upscale * upscale);
    const k = (this.frame % phases) + 1;
    const jitter: [number, number] = [((halton(k, 2) - 0.5) * 2) / rw, ((halton(k, 3) - 0.5) * 2) / rh];
    const updateProbes = scene.probeBounds !== null && (this.probeAge < PROBE_FRAMES || effectActive);
    const stride = Math.max(1, Math.round(1 / this.quality.probeShare));
    const cycle = Math.floor(this.probeAge / stride);
    gs.writeFrame(scene, this.camera, {
      width: rw, height: rh, outWidth: w, outHeight: h, jitter, time: this.time, dt, frame: this.frame,
      probeBlend: Math.max(1 / (cycle + 1), 0.04),
      probeRays: this.quality.probeRays,
      probesReady: scene.probeBounds !== null && this.probeAge > 0,
      ...(this.dust ? { dust: this.dust } : {}),
    });

    const encoder = device.createCommandEncoder({ label: 'frame' });
    const ctx: EffectContext = { engine: this, encoder, dt, time: this.time, frame: this.frame };
    for (const e of this.effects) e.simulate?.(ctx);
    if (gs.moved || this.effects.some((e) => e.castsShadow)) this.drawShadows(encoder);
    if (updateProbes) this.updateProbes(encoder, stride);
    this.updateCaustic(encoder);

    // Once the refined picture has fully faded in, the live one need not be drawn at all.
    if (this.refinement < 1) this.drawLive(encoder, ctx);
    if (this.canRefine()) this.tracePaths(encoder);

    const t = this.targets;
    if (this.refinement > 0) this.bloom(encoder, t.get('refined'), 'still');
    const f = this.film;
    const [, tanY] = this.camera.tan(w / h);
    this.passes.film.draw(encoder, context.getCurrentTexture().createView(), {
      params: this.uniform('film', [
        2 ** this.camera.exposure, f.bloom, f.grain, f.vignette,
        this.frame % 1024, w / h, this.refinement, this.refinement > 0 ? f.sharpen * 0.5 : f.sharpen,
        f.saturation, f.contrast, f.fringe, tanY, f.punch, 0, 0, 0,
      ]),
      src: this.picture ?? t.get('taa'),
      bloomTex: t.get('liveUp0'),
      refined: t.get('refined'),
      refinedBloom: t.get('stillUp0'),
      smp: this.sampler,
    });
    device.queue.submit([encoder.finish()]);
    t.endFrame();
    this.frame++;
  }

  /** Forgets earlier frames after a cut: a jump in the story, a new camera position. */
  cut(): void {
    this.historyReset = true;
    this.probeAge = 0;
  }

  private synced = false;
  /** True when the refined picture is complete and nothing has changed since, so the frame can be skipped. */
  private finished(w: number, h: number): boolean {
    const [ow, oh] = this.targets.output;
    if (this.refinement < 1 || this.sample < this.quality.refine || !this.refine || w !== ow || h !== oh) return false;
    if (this.effects.some((e) => e.active) || this.stillKey() !== this.viewKey) return false;
    this.gpuScene.sync(this.scene);
    this.synced = true;
    return !this.gpuScene.moved;
  }

  /** Runs the simulations without drawing. Used to jump into the middle of a story. Needs one drawn frame first. */
  advance(dt: number): void {
    const encoder = this.gpu.device.createCommandEncoder({ label: 'advance' });
    this.gpuScene.sync(this.scene);
    this.gpuScene.writeUser();
    this.time += dt;
    for (const e of this.effects) e.simulate?.({ engine: this, encoder, dt, time: this.time, frame: this.frame });
    this.gpu.device.queue.submit([encoder.finish()]);
  }

  private picture: GPUTexture | null = null;

  private drawLive(encoder: GPUCommandEncoder, ctx: EffectContext): void {
    const p = this.passes;
    const t = this.targets;
    const gs = this.gpuScene;
    const groups = (name: string): [number, number] => {
      const [x, y] = t.size(name);
      return [Math.ceil(x / 8), Math.ceil(y / 8)];
    };

    const g = encoder.beginRenderPass({
      label: 'gbuffer',
      colorAttachments: ['albedo', 'normal', 'emissive', 'velocity'].map((n) => ({
        view: t.get(n).createView(),
        loadOp: 'clear' as const,
        storeOp: 'store' as const,
        clearValue: [0, 0, 0, 0],
      })),
      depthStencilAttachment: { view: t.get('depth').createView(), depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'store' },
    });
    p.gbuffer.begin(g);
    const order = gs.nearestFirst(this.camera.position);
    this.drawNodes(g, FLAG.opaque, FLAG.cutout, order);
    if (gs.flags.some((f) => f & FLAG.cutout)) {
      p.gbufferCutout.begin(g);
      this.drawNodes(g, FLAG.cutout, 0, order);
    }
    for (const e of this.effects) e.gbuffer?.(g);
    g.end();

    const surf: Resources = { depthTex: t.get('depth'), albedoTex: t.get('albedo'), normalTex: t.get('normal') };
    p.ao.run(encoder, { depthTex: t.get('depth'), normalTex: t.get('normal'), dst: t.get('ao') }, ...groups('ao'));
    p.aoBlur.run(encoder, { src: t.get('ao'), dst: t.get('aoBlur') }, ...groups('ao'));
    if (this.quality.reflections > 0) {
      p.reflect.run(encoder, { ...surf, dst: t.get('reflect') }, ...groups('reflect'));
      p.reflectFilter.run(
        encoder,
        {
          cur: t.get('reflect'), hist: t.prev('reflectHist'), depthTex: t.get('depth'), normalTex: t.get('normal'),
          velocityTex: t.get('velocity'), dst: t.get('reflectHist'),
        },
        ...groups('reflect'),
      );
    }
    p.lighting.run(
      encoder,
      { ...surf, emissiveTex: t.get('emissive'), aoTex: t.get('aoBlur'), reflTex: t.get('reflectHist'), dst: t.get('hdr') },
      ...groups('hdr'),
    );

    if (gs.flags.some((f) => f & (FLAG.glass | FLAG.water))) {
      const loose = this.effects.find((e) => e.active && e.screenMaterial !== undefined);
      if (loose) {
        p.screen.run(encoder, {
          params: this.uniform('screen', [0, 0, 0, 0], { 0: loose.screenMaterial! }),
          src: t.get('hdr'), depthTex: t.get('depth'), albedoTex: t.get('albedo'), colorOut: t.get('behind'), depthOut: t.get('grainDepth'),
        }, ...groups('hdr'));
      }
      const pass = encoder.beginRenderPass({
        label: 'glass',
        colorAttachments: [
          { view: t.get('hdr').createView(), loadOp: 'load', storeOp: 'store' },
          { view: t.get('velocity').createView(), loadOp: 'load', storeOp: 'store' },
        ],
        depthStencilAttachment: { view: t.get('depth').createView(), depthLoadOp: 'load', depthStoreOp: 'store' },
      });
      if (loose) p.glassGrains.begin(pass, { sceneTex: t.get('behind'), depthTex: t.get('grainDepth') });
      else p.glass.begin(pass);
      this.drawNodes(pass, FLAG.glass | FLAG.water, FLAG.thin);
      if (gs.flags.some((f) => f & FLAG.thin)) {
        p.pane.begin(pass);
        this.drawNodes(pass, FLAG.thin);
      }
      pass.end();
    }

    if (this.scene.fog.density > 0 || this.dust) this.drawFog(encoder);

    p.taa.run(
      encoder,
      { cur: t.get('hdr'), hist: t.prev('taa'), depthTex: t.get('depth'), velocityTex: t.get('velocity'), dst: t.get('taa') },
      ...groups('taa'),
    );
    let picture = t.get('taa');
    if (this.quality.bokeh > 0 && this.camera.fStop > 0) {
      const n = groups('coc');
      p.dofPrepare.run(encoder, { src: picture, depthTex: t.get('depth'), dst: t.get('coc') }, ...n);
      p.dofGather.run(encoder, { params: this.uniform('bokeh', [0, 0], { 0: this.frame }), src: t.get('coc'), smp: this.sampler, dst: t.get('bokeh') }, ...n);
      p.dofApply.run(encoder, { sharp: picture, blurred: t.get('bokeh'), smp: this.sampler, dst: t.get('lens') }, ...groups('lens'));
      picture = t.get('lens');
    }
    for (const e of this.effects) picture = e.post?.(ctx, picture) ?? picture;
    this.picture = picture;
    this.bloom(encoder, picture, 'live');
  }

  private drawNodes(pass: GPURenderPassEncoder, mask: number, skip = 0, order?: number[]): void {
    const gs = this.gpuScene;
    gs.bindIndices(pass);
    const wanted = (i: number) => Boolean(gs.flags[i]! & mask) && !(gs.flags[i]! & skip);
    const draw = (i: number, count = 1) => {
      const r = gs.range(i);
      pass.drawIndexed(r.indexCount, count, r.firstIndex, 0, i);
    };
    if (order) return order.filter(wanted).forEach((i) => draw(i));
    // Neighbours in the list that share a shape go out together: a hundred dominoes are one draw.
    const n = gs.flags.length;
    for (let i = 0; i < n; ) {
      if (!wanted(i)) {
        i++;
        continue;
      }
      let end = i + 1;
      while (end < n && gs.range(end) === gs.range(i) && wanted(end)) end++;
      draw(i, end - i);
      i = end;
    }
  }

  private shadowViews = new WeakMap<GPUTexture, GPUTextureView[]>();
  private drawShadows(encoder: GPUCommandEncoder): void {
    const gs = this.gpuScene;
    let views = this.shadowViews.get(gs.shadowMaps);
    if (!views) {
      views = Array.from({ length: gs.shadowMaps.depthOrArrayLayers }, (_, i) =>
        gs.shadowMaps.createView({ dimension: '2d', baseArrayLayer: i, arrayLayerCount: 1 }),
      );
      this.shadowViews.set(gs.shadowMaps, views);
    }
    views.forEach((view, layer) => {
      const light = layer - 1;
      if (light < 0 ? !this.scene.sun : !this.scene.lights[light]?.shadow) return;
      const pass = encoder.beginRenderPass({
        label: 'shadow',
        colorAttachments: [],
        depthStencilAttachment: { view, depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'store' },
      });
      const params = this.uniform(`shadow${layer}`, [0], { 0: light >>> 0 });
      this.passes.shadow.begin(pass, { params }, { bare: true });
      this.drawNodes(pass, FLAG.opaque, FLAG.noShadow | FLAG.cutout);
      if (gs.flags.some((f) => f & FLAG.cutout && !(f & FLAG.noShadow))) {
        this.passes.shadowCut.begin(pass, { params }, { bare: true });
        this.drawNodes(pass, FLAG.cutout, FLAG.noShadow);
      }
      for (const e of this.effects) e.shadow?.(pass, light);
      pass.end();
    });
  }

  private syncProbes(): void {
    const { scene, quality } = this;
    if (!scene.probeBounds) return;
    const key = JSON.stringify([scene.probeBounds, scene.probeCount, quality.probeRays]);
    if (key === this.probeKey) return;
    this.probeKey = key;
    this.probeAge = 0;
    const [x, y, z] = scene.probeCount;
    this.gpuScene.setProbeGrid(scene.probeCount);
    this.probeRays?.destroy();
    this.probeRays = this.gpu.device.createBuffer({ label: 'probe rays', size: x * y * z * quality.probeRays * 16, usage: GPUBufferUsage.STORAGE });
    this.probeOut.forEach((t) => t.destroy());
    this.probeOut = [8, 16].map((tile) =>
      this.gpu.device.createTexture({
        label: 'probe out',
        size: [x * y * tile, z * tile],
        format: 'rgba16float',
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC,
      }),
    );
  }

  private updateProbes(encoder: GPUCommandEncoder, stride: number): void {
    const gs = this.gpuScene;
    const [x, y, z] = this.scene.probeCount;
    const total = x * y * z;
    const a = this.probeAge * 2.399963;
    const b = Math.acos(1 - 2 * halton(this.probeAge + 1, 2));
    const axis = [Math.sin(b) * Math.cos(a), Math.cos(b), Math.sin(b) * Math.sin(a)];
    const half = halton(this.probeAge + 1, 3) * Math.PI;
    const params = this.uniform(
      'probes',
      [axis[0]! * Math.sin(half), axis[1]! * Math.sin(half), axis[2]! * Math.sin(half), Math.cos(half), 0, 0, 0, 0],
      { 4: this.probeAge % stride, 5: stride },
    );
    this.passes.probes.run(encoder, { params, rays: this.probeRays }, Math.ceil(this.quality.probeRays / 32), Math.ceil(total / stride));
    const blend = (pass: Compute, tile: number, out: GPUTexture, into: GPUTexture) => {
      pass.run(encoder, { params, rays: this.probeRays, dst: out }, Math.ceil((x * y * tile) / 8), Math.ceil((z * tile) / 8));
      encoder.copyTextureToTexture({ texture: out }, { texture: into }, [out.width, out.height]);
    };
    blend(this.passes.probeLight, 8, this.probeOut[0]!, gs.probeIrr);
    blend(this.passes.probeDistance, 16, this.probeOut[1]!, gs.probeVis);
    this.probeAge++;
  }

  private updateCaustic(encoder: GPUCommandEncoder): void {
    const c = this.scene.caustic;
    if (!c || !c.node.visible || !this.scene.sun) return;
    const { direction, angularRadius } = this.scene.sun;
    const key = [...direction, angularRadius, ...c.node.matrix, c.receiverY, this.scene.version].join();
    if (key !== this.causticKey) {
      this.causticKey = key;
      this.causticAge = 0;
    }
    if (this.causticAge >= 480 / this.quality.photonRows) return;
    const { device } = this.gpu;
    this.causticBins ??= device.createBuffer({ label: 'photons', size: 512 * 512 * 3 * 4, usage: GPUBufferUsage.STORAGE });
    this.causticOut ??= device.createTexture({
      label: 'caustic out',
      size: [512, 512],
      format: 'rgba16float',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC,
    });
    const groups = 512; // times 64 photons, times 8 rows
    if (this.causticAge === 0) {
      const params = this.uniform('causticClear', [0, 0, 0, 0], { 2: 0 });
      this.passes.caustic.run(encoder, { params, bins: this.causticBins }, 1024, 12);
    }
    const rows = this.quality.photonRows;
    const perFrame = groups * 64 * rows;
    this.causticAge++;
    const params = this.uniform('caustic', [0, perFrame * this.causticAge, 0, 0], { 0: this.causticAge, 2: 1 });
    this.passes.caustic.run(encoder, { params, bins: this.causticBins }, groups, rows);
    this.passes.causticResolve.run(encoder, { params, bins: this.causticBins, dst: this.causticOut }, 64, 64);
    encoder.copyTextureToTexture({ texture: this.causticOut }, { texture: this.gpuScene.caustic }, [512, 512]);
  }

  private drawFog(encoder: GPUCommandEncoder): void {
    const n = this.quality.fog;
    const size: [number, number, number] = [n, Math.round((n * 9) / 16 / 4) * 4, Math.round((n * 0.4) / 4) * 4];
    if (!this.fog.length) {
      const make = (label: string) =>
        this.gpu.device.createTexture({
          label, size, dimension: '3d', format: 'rgba16float',
          usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
        });
      this.fogTotal?.destroy();
      this.fog = [make('haze a'), make('haze b')];
      this.fogTotal = make('haze total');
    }
    const cur = this.fog[this.frame & 1]!;
    const prev = this.fog[1 - (this.frame & 1)]!;
    this.passes.fog.run(encoder, { histTex: prev, dustTex: this.dust?.texture ?? this.emptyDust, dst: cur }, size[0] / 4, size[1] / 4, size[2] / 4);
    this.passes.fogIntegrate.run(encoder, { src: cur, dst: this.fogTotal! }, Math.ceil(size[0] / 8), Math.ceil(size[1] / 8));
    const pass = encoder.beginRenderPass({
      label: 'haze apply',
      colorAttachments: [{ view: this.targets.get('hdr').createView(), loadOp: 'load', storeOp: 'store' }],
    });
    this.passes.fogApply.begin(pass, { fogTex: this.fogTotal!, depthTex: this.targets.get('depth') });
    pass.draw(3);
    pass.end();
  }

  private bloom(encoder: GPUCommandEncoder, src: GPUTexture, prefix: 'live' | 'still'): void {
    const t = this.targets;
    const p = this.passes;
    const run = (pass: Compute, name: string, res: Resources) => {
      const [x, y] = t.size(name);
      pass.run(encoder, { ...res, smp: this.sampler, dst: t.get(name) }, Math.ceil(x / 8), Math.ceil(y / 8));
    };
    run(p.bloomFirst, `${prefix}Down0`, { src });
    for (let i = 1; i < 6; i++) run(p.bloomDown, `${prefix}Down${i}`, { src: t.get(`${prefix}Down${i - 1}`) });
    for (let i = 4; i >= 0; i--)
      run(p.bloomUp, `${prefix}Up${i}`, { src: t.get(i === 4 ? `${prefix}Down5` : `${prefix}Up${i + 1}`), base: t.get(`${prefix}Down${i}`) });
  }

  // --- Path-traced refinement -------------------------------------------------------------------

  /** Samples per pixel gathered so far for the still picture. */
  get samples(): number {
    return this.sample;
  }

  /** Shows the path-traced picture at once instead of waiting for the view to settle. For stills. */
  beginStill(samples: number): void {
    this.quality.refine = samples;
    this.refine = true;
    this.still = 1000;
    this.timeScale = 0;
    this.refinement = 1;
  }

  private restartRefinement(): void {
    this.sample = 0;
    this.row = 0;
    this.still = 0;
  }

  private trackStillness(disturbed: boolean): void {
    const first = this.viewKey === '';
    const key = this.stillKey();
    if (key !== this.viewKey || disturbed || !this.refine || first) {
      this.viewKey = key;
      this.restartRefinement();
      this.refinement = Math.max(0, this.refinement - 0.25);
      return;
    }
    this.still++;
    if (this.sample >= Math.min(24, this.quality.refine)) this.refinement = Math.min(1, this.refinement + 0.03);
  }

  private stillKey(): string {
    const c = this.camera;
    const f = this.film;
    return [...c.position, ...c.target, ...c.shift, c.focalLength, c.fStop, c.focus(), c.exposure, f.bloom, f.contrast, f.saturation, f.punch, ...this.gpuScene.user]
      .map((v) => Math.round(v * 2e4) / 2e4)
      .join();
  }

  private canRefine(): boolean {
    return this.refine && this.quality.refine > 0 && this.timeScale === 0 && this.sample < this.quality.refine;
  }

  /** Path-traces a few rows of tiles, sized so that each frame stays within budget. */
  private tracePaths(encoder: GPUCommandEncoder): void {
    const { device, canvas } = this.gpu;
    const size = canvas.width * canvas.height * 16;
    if (size > device.limits.maxStorageBufferBindingSize) return;
    if (this.accum?.size !== size) {
      this.accum?.destroy();
      this.accum = device.createBuffer({ label: 'path samples', size, usage: GPUBufferUsage.STORAGE });
    }
    const rows = Math.ceil(canvas.height / 8);
    const count = Math.min(this.rowsPerFrame, rows - this.row);
    this.passes.path.run(
      encoder,
      { params: this.uniform('path', [0, 0, 0, 0], { 0: this.sample, 1: this.row, 2: 3 }), accum: this.accum, fogTex: this.fogTotal ?? this.emptyDust },
      Math.ceil(canvas.width / 8),
      count,
    );
    this.row += count;
    if (this.row < rows) return;
    this.row = 0;
    this.sample++;
    this.passes.resolve.run(
      encoder,
      {
        params: this.uniform('resolve', [0, 0, this.sample, 0], { 0: canvas.width, 1: canvas.height }),
        accum: this.accum,
        dst: this.targets.get('refined'),
      },
      Math.ceil(canvas.width / 8),
      rows,
    );
  }

  /** The governor calls this: more rows per frame on fast devices, fewer on slow ones. */
  setTraceBudget(rows: number): void {
    this.rowsPerFrame = Math.max(1, Math.round(rows));
  }
  get traceBudget(): number {
    return this.rowsPerFrame;
  }

  destroy(): void {
    this.targets.destroy();
    this.gpu.device.destroy();
  }
}
