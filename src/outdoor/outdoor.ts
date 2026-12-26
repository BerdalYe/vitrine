import type { GPU } from '../core/gpu';
import { Packer, pictureBytes, type Packing } from '../core/pack';
import { Compute, Fullscreen, Raster, sendList, Uniform, type PassContext, type RasterOptions, type Resources } from '../core/pass';
import { preprocess, registerChunk, type Defines } from '../core/shader';
import { Targets } from '../core/targets';
import type { Film } from '../engine';
import { mat4, type Mat4 } from '../math/mat';
import { halton, rng } from '../math/rng';
import { clamp, lerp, v3, type Vec3 } from '../math/vec';
import bloomWgsl from '../render/bloom.wgsl?raw';
import filmWgsl from '../render/film.wgsl?raw';
import type { Level } from '../render/quality';
import taaWgsl from '../render/taa.wgsl?raw';
import { Camera } from '../scene/camera';
import bsdf from '../shaders/bsdf.wgsl?raw';
import common from '../shaders/common.wgsl?raw';
import fullscreen from '../shaders/fullscreen.wgsl?raw';
import { buildBranches, type TreeShapes } from './branches';
import { ACROSS, ALONG, FRONT, SQUARE, type Blanket } from './blanket';
import { Person, type PersonModel } from './person';
import { FIRST_PANEL, PANELS, SOLID } from './pieces';
import { Cabin, lightAround, WIDEST, wiperPair, type CabinAssets } from './cabin';
import { ball, FACES, squares, tuft } from './corners';
import { Birches, growBirches } from './birch';
import type { Bodywork } from './damage';
import { Forest, type Run } from './forest';
import { growPines, Pines, PINES_END } from './pine';
import { GRID, mountains, STEP, type Land } from './land';
import { Boughs } from './boughs';
import { Clods } from './clods';
import { Grains, type Obstacle } from './grains';
import { blow, creep, diamonds, felt, gust, veer } from './gusts';
import { Hull, HULL, type Moving } from './hull';
import { fromBox, UNSEEN, Versions, type Lighter } from './lighter';
import { Plume, plumeShape } from './plume';
import { Fume, NUMBERS } from './fume';
import { Powder } from './powder';
import { OUTDOOR, shadeReach, shadowSide, tuned, UNTUNED, type OutdoorQuality, type Tuning } from './quality';
import { BLOCK, inSight, meshes, NET_STEPS, Pieces, weave, type Fineness, type Net } from './net';
import { HALF_WIDTH, roadProfile } from './road';
import birchWgsl from './shaders/birch.wgsl?raw';
import haloWgsl from './shaders/halo.wgsl?raw';
import streetWgsl from './shaders/street.wgsl?raw';
import thingWgsl from './shaders/thing.wgsl?raw';
import thrownWgsl from './shaders/thrown.wgsl?raw';
import litterWgsl from './shaders/litter.wgsl?raw';
import adaptWgsl from './shaders/adapt.wgsl?raw';
import airWgsl from './shaders/air.wgsl?raw';
import airJoinWgsl from './shaders/airjoin.wgsl?raw';
import blurWgsl from './shaders/blur.wgsl?raw';
import capWgsl from './shaders/cap.wgsl?raw';
import carWgsl from './shaders/car.wgsl?raw';
import opticsChunk from './shaders/optics.wgsl?raw';
import frostChunk from './shaders/frost.wgsl?raw';
import clingChunk from './shaders/cling.wgsl?raw';
import crackedChunk from './shaders/cracked.wgsl?raw';
import flakesWgsl from './shaders/flakes.wgsl?raw';
import grainsWgsl from './shaders/grains.wgsl?raw';
import hullChunk from './shaders/hull.wgsl?raw';
import flareWgsl from './shaders/flare.wgsl?raw';
import groundWgsl from './shaders/ground.wgsl?raw';
import mountainWgsl from './shaders/mountain.wgsl?raw';
import outdoorChunk from './shaders/outdoor.wgsl?raw';
import windowsChunk from './shaders/windows.wgsl?raw';
import paneWgsl from './shaders/pane.wgsl?raw';
import plumeChunk from './shaders/plume.wgsl?raw';
import plumeLightWgsl from './shaders/plume-light.wgsl?raw';
import plumeMoveWgsl from './shaders/plume-move.wgsl?raw';
import plumeNoiseWgsl from './shaders/plume-noise.wgsl?raw';
import plumeRoofWgsl from './shaders/plume-roof.wgsl?raw';
import plumeViewWgsl from './shaders/plume-view.wgsl?raw';
import fumeWgsl from './shaders/fume.wgsl?raw';
import skyWgsl from './shaders/sky.wgsl?raw';
import snowChunk from './shaders/snow.wgsl?raw';
import sweptChunk from './shaders/swept.wgsl?raw';
import sprayWgsl from './shaders/spray.wgsl?raw';
import treeWgsl from './shaders/tree.wgsl?raw';
import { HOUSE_KINDS } from './town';
import { CABLE_CORNERS, lampsNear, poolAt, POST_FLOATS, postPlaces, wallLamps } from './street';
import { halves, Pictures } from './textures';
import { placeOf, PROPS, propsOf, type PropKind, type Props } from './props';
import { Crowd, PLACE_FLOATS, type Thing } from './things';
import { Tracks } from './tracks';
import { Heavens } from './heavens';
import { falling, moodOf, sameWeather, towards, type Mood, type Weather } from './weather';
import type { CarModel } from './vehicle';
import { CUBE_FACES, lampView, perspective, sunBox, type Axes, type SunBox } from './view';

/** Everything painted. These may be swapped for sharper ones while the engine runs. */
export interface OutdoorPictures {
  forest: [ImageBitmap, ImageBitmap];
  branch: [ImageBitmap, ImageBitmap];
  stand: [ImageBitmap, ImageBitmap];
  bark: [ImageBitmap, ImageBitmap];
  /** Weathered timber: colour, and slopes with hollowness. */
  wood: [ImageBitmap, ImageBitmap];
  /** Soft, packed, lumps, grit. */
  snow: ImageBitmap[];
  /** Twelve pictures each: colour, and how it shines. */
  /** Colour, how it shines, and what wear leaves on it. */
  carPictures: [ImageBitmap[], ImageBitmap[], ImageBitmap[]];
  cabin: Omit<CabinAssets, 'model'>;
}

/** Up to where each kind of prop is drawn finely, and at all, metres. */
const FAR: Partial<Record<PropKind, [number, number]>> = {
  rail: [55, 480], fence: [40, 350], bale: [60, 600], 'boat-red': [50, 500], 'boat-white': [50, 500], 'boat-tar': [50, 500], cutter: [80, 900], logs: [60, 700], shelter: [50, 600], mailboxes: [35, 300], garland: [70, 900],
  straw: [28, 350], tape: [45, 350], tent: [40, 500],
};
/** How many of a kind a stage can have. */
const SPARE: Partial<Record<PropKind, number>> = { start: 2, warn: 2, finish: 2, stop: 2, 'arrow-left': 4, 'arrow-right': 4, straw: 40, tape: 64, light: 1, tent: 1 };

/** What the graphics chip knows of one land. */
const LAND_BUFFERS = [
  'road', 'net', 'birches', 'birchNear', 'birchShade', 'birchBeam', 'pineBeam', 'trees', 'stands', 'near', 'mountain',
  'mountainNormal', 'mountainIndex', 'posts', 'pines', 'pineNear', 'pineShade', 'pineRear', 'pineLake',
] as const;
type LandBuffer = (typeof LAND_BUFFERS)[number];

export interface OutdoorAssets extends OutdoorPictures {
  land: Land;
  shapes: TreeShapes;
  car: CarModel;
  cabin: CabinAssets;
  /** The driver, if there is to be one. */
  driver?: PersonModel;
  /** Fewer triangles for the shadow of the car, its cabin and the driver, where nobody could tell. */
  lighter?: Lighter;
  /** Lamp posts and snow poles, from close by and from afar. */
  roadside: { post: Thing; pole: Thing };
  /** One for every entry of `HOUSE_KINDS`, each with three levels. */
  houses: Thing[];
  /** One for every entry of `PROPS`, each with two levels. */
  props: Thing[];
}

/** Where the car is and what it is doing, for one frame. */
export interface CarState {
  /** Body, then wheels: front right, front left, rear right, rear left. */
  parts: Mat4[];
  position: Vec3;
  velocity: Vec3;
  speed: number;
  /** Snow stuck to the body, 0..1. */
  snow: number;
  /** Dirt of the road on nose, right side, left side and tail, 0..1, and on the windscreen where no wiper reaches. */
  dirt: readonly [number, number, number, number];
  murk: number;
  brake: number;
  lamps: number;
  paint: { color: Vec3; flake: number; rims: Vec3 };
  /** Snow caked on by what the car ran into: nose, right side, left side, 0..1. */
  caked: Vec3;
  /** Snow of a night outside that clings to nose, right side, left side, tail and wheels, 0..1, and how far the motor has thawed the front wings. */
  cling: readonly [number, number, number, number, number];
  thaw: number;
  /** Its sheet metal with all dents, and the snow lying on it. Without them it is whole and bare. */
  body: Bodywork | null;
  blanket: Blanket | null;
  /** Ice on its windows after a night outside, 0..1, and how often the wipers have been over the windscreen, up to 3. */
  frost: number;
  wiped: number;
}

const FRAME_FLOATS = 320;
/** Side of the box of air around the camera that is filled with flakes, metres. */
const FLAKES = 15;
/** The box behind it is so many times as large. */
const WIDER = 3;
/** The car's lamps, in the car's own metres, and how wide each one's picture of shadows is. */
const LAMPS: Vec3[] = [[-0.45, 0.66, -2.05], [0.45, 0.66, -2.05]];
/** Where they shine into a lens: two and two of its eight. */
const GLARE: Vec3[] = [[-0.53, 0.66, -2.05], [-0.2, 0.68, -2.1], [0.2, 0.68, -2.1], [0.53, 0.66, -2.05]];
const LAMP_LIGHT: Vec3 = [1050, 940, 770];
const LAMP_VIEW = { tan: [1.25, 0.72] as [number, number], near: 0.35 };
/** The mirrors: where each one looks from in the car and which way, its shape, and half its view. The inside one is turned so that the rear window fills it. */
const REAR = { at: [-0.02, 1.09, 0.45] as Vec3, look: [0, 0.004, 1] as Vec3, wide: 4.08, tan: 0.5 };
/** The glass of the left one on the door; the right one is the same the other way round. */
const DOOR = { at: [-0.732, 0.902, -0.58] as Vec3, look: [-0.13, -0.035, 1] as Vec3, wide: 1.02, tan: 0.34 };
/** How roads are drawn further off, for the picture and for what mirrors show. */
const AFAR: readonly Fineness[] = [{ until: 160, step: 2, across: 33, sink: 0.012 }, { until: 600, step: 8, across: 17, sink: 0.03 }, { until: 2600, step: 8, across: 9, sink: 0.05 }];
const COARSE: readonly Fineness[] = [{ until: 90, step: 4, across: 17, sink: 0 }, { until: 1500, step: 8, across: 9, sink: 0.02 }];
const TREE_WIDTHS = [[0.098, 0.162], [0.068, 0.101], [0.103, 0.229], [0.012, 0.245]] as const;
const COLOR: GPUTextureFormat = 'rgba16float';
const DEPTH: GPUTextureFormat = 'depth32float';
const NEARER: GPUDepthStencilState = { format: DEPTH, depthWriteEnabled: true, depthCompare: 'greater-equal' };
const LOOK: GPUDepthStencilState = { ...NEARER, depthWriteEnabled: false };
const SUN_DEPTH: GPUDepthStencilState = { format: 'depth16unorm', depthWriteEnabled: true, depthCompare: 'less', depthBias: 1, depthBiasSlopeScale: 1.5 };
const ADD: GPUBlendState = { color: { srcFactor: 'one', dstFactor: 'one' }, alpha: { srcFactor: 'zero', dstFactor: 'one' } };
const OVER: GPUBlendState = {
  color: { srcFactor: 'one', dstFactor: 'src-alpha', operation: 'add' },
  alpha: { srcFactor: 'zero', dstFactor: 'src-alpha', operation: 'add' },
};
/** For the car's own glass: alpha tells the air pass where ice mirrors, and glass is no ice. */
/** The same, as strong as the pass says. */
const GLOW: GPUBlendState = { color: { srcFactor: 'constant', dstFactor: 'one' }, alpha: ADD.alpha };
const PANES: GPUBlendState = { ...OVER, alpha: ADD.alpha };

type Passes = ReturnType<Outdoor['compile']>;

/** Draws open country: snow, forest, sky and one car. */
/** How the picture is developed unless somebody wants it otherwise. */
export const FILM: Readonly<Film> = { bloom: 0.05, grain: 0.02, vignette: 0.7, fringe: 0.0022, sharpen: 0.55, saturation: 1.14, contrast: 1.2, punch: 0.35 };

export class Outdoor {
  readonly camera = new Camera();
  readonly film: Film = { ...FILM };
  readonly targets: Targets;
  readonly powder: Powder;
  /** Pieces of snow that have come off the car. */
  readonly clods = new Clods();
  /** Snow dust as moving air: what the car stirs up. */
  plume!: Plume;
  /** The breath of its motor, or of the driver who waits beside it. */
  readonly fume = new Fume();
  /** Steam from under a bonnet that has been in a crash. */
  readonly steam = new Fume();
  private readonly eddies: GPUTexture;
  private readonly around: GPUSampler;
  /** The car as one solid thing for all that flies; until there is a car, nothing is in the way. */
  private hull: Hull | null = null;
  private readonly hullTex: GPUTexture;
  private carBefore: Vec3 | null = null;
  private idle = 0;
  grains!: Grains;
  private boughs!: Boughs;
  forest!: Forest;
  birches!: Birches;
  /** The ones that throw shadows, whether they are in the picture or not. */
  private birchShade!: Birches;
  private birchBeam!: Birches;
  private readonly birchRanges: [number, number][];
  pines!: Pines;
  private pineShade!: Pines;
  private pineBeam!: Pines;
  private pineRear!: Pines;
  private pineLake!: Pines;
  private readonly pineRanges: [number, number][];
  readonly cabin: Cabin;
  readonly driver: Person | null;
  /** What throws the car's shadow. */
  private readonly shade: Versions;
  /** How far the shapes in this picture may stray from the real ones without anybody seeing it, metres. */
  private allowed = { car: 0, driver: 0 };
  tracks!: Tracks;
  quality: OutdoorQuality;
  dynamicScale = 1;
  /** There is no still refinement outdoors; these satisfy whoever drives the engine. */
  readonly refinement = 0;
  readonly traceBudget = 0;
  readonly samples = 0;
  refine = false;
  time = 0;
  frame = 0;
  car: CarState;
  /** The weather as it is now, and the one it is on its way to. */
  weather!: Weather;
  aim!: Weather;
  /** Hours of the day that pass in a second. */
  pace = 0;
  /** What follows from the weather: light, haze, wind, how used to the dark the eye is. */
  mood!: Mood;
  /**
   * Light that spreads in the lens. 0 is a clean lens, 1 a soft glow as the eye sees it; above that the marks of a film camera
   * come in: rays round lamps and the sun, a level streak, spots of light.
   */
  glare = 1;
  /** Share of a frame the shutter stays open, 0 turns motion blur off. Never longer than 1/90 s: few frames each second must not smear the road. */
  shutter = 0.5;
  /** The camera stands right by the car on purpose, so clouds near it stay as thick as they are. */
  close = false;
  /** Wind at this moment, with its gusts. */
  readonly wind: Vec3 = [0, 0, 0];
  /** Milliseconds in each frame for painting the sky anew while the weather changes. */
  patience = 2.5;
  /** Extra stops on top of the mood's exposure. */
  exposure = 0;
  /** True when the picture is taken from a seat. */
  inside = false;
  /** Set when the lens is in the car without being the driver's eyes: then they are seen whole. */
  visiting = false;

  private readonly ctx: PassContext;
  private readonly pictures: Pictures;
  private readonly uniforms = new Map<string, Uniform>();
  private readonly sampler: GPUSampler;
  private passes!: Passes;
  /** Every program compiled so far, by what is in it. */
  private readonly made = new Map<string, Raster | Compute | Fullscreen>();
  private readonly views: { data: Float32Array<ArrayBuffer>; buffer: GPUBuffer; group: GPUBindGroup | null }[];
  private readonly samplers: [GPUSampler, GPUSampler, GPUSampler];
  private land!: { info: GPUTexture; height: GPUTexture };
  private readonly buffers: Record<'net' | 'netIndex' | 'squares' | 'ball' | 'tuft' | 'birches' | 'birchPieces' | 'birchNear' | 'birchShade' | 'birchBeam' | 'pineBeam' | 'road' | 'trees' | 'stands' | 'near' | 'branches' | 'branchIndex' | 'mountain' | 'mountainNormal' | 'mountainIndex'
    | 'clods' | 'cap' | 'knots' | 'steam' | 'capIndex' | 'carVerts' | 'carIndex' | 'carPlain' | 'wheelIndex' | 'shell' | 'shellIndex' | 'posts' | 'pines' | 'pineVerts' | 'pineIndex' | 'pineNear' | 'pineShade' | 'pineRear' | 'pineLake' | 'pineBeam' | 'puffs' | 'squareIndex', GPUBuffer>;
  private readonly strips = new Map<string, { buffer: GPUBuffer; perRow: number }>();
  private readonly squareRanges: [number, number][] = [];
  private readonly branchRanges: [number, number][];
  private pics!: Record<'forest' | 'forestShape' | 'branch' | 'branchShape' | 'stand' | 'standShape' | 'bark' | 'barkShape' | 'wood' | 'woodShape' | 'snow', GPUTexture>;
  private carPics!: [GPUTexture, GPUTexture, GPUTexture];
  private readonly heavens: Heavens;
  /** How far the wind has carried the air, metres: along itself, and by flakes. */
  private blown = 0;
  /** How much snow creeps over the ground, 0..1; below zero until it is worked out for the first time. */
  private creeps = -1;
  private smoking = 0;
  private changed = false;
  /** Ice crystals in the air, 0..1. */
  private dust = 0;
  private readonly gusty = rng(31);
  private readonly carried: Vec3 = [0, 0, 0];
  /** The same for the banks of mist, x and z, over the size of their pattern. */
  private readonly drift: [number, number] = [0, 0];
  private shadowMap!: GPUTexture;
  private cube!: GPUTexture;
  private cubeDepth!: GPUTexture;
  private cubeVelocity!: GPUTexture;
  /** What the inside mirror shows. */
  private rear!: { color: GPUTexture; velocity: GPUTexture; depth: GPUTexture };
  private rearOld = true;
  /** What the mirror on a door shows: only one of them can be seen at a time. */
  private door!: { color: GPUTexture; velocity: GPUTexture; depth: GPUTexture };
  private doorSide = -1;
  /** What the ice mirrors; null at a level without it. */
  private lake: { color: GPUTexture; velocity: GPUTexture; depth: GPUTexture } | null = null;
  private onLake = false;
  private cubeOld = true;
  private readonly noShadow: GPUTexture;
  private readonly noCube: GPUTexture;
  private readonly noPicture: GPUTexture;
  private boxes: (SunBox | null)[] = [null, null, null];
  /** What each of the car's lamps saw when its shadows were last drawn. */
  private beams: (Mat4 | null)[] = [null, null];
  /** Street lamps near the car: place and strength of each. */
  private lamps: number[] = [];
  private wallLamps: number[] = [];
  private postCount = 0;
  private readonly eyes: GPUBuffer;
  /** How much of any difference from the usual light the eye makes up for, and the most it may brighten and darken, in stops. */
  adapting: [number, number, number] = [0.42, 0.8, 0.7];
  private cubeFace = 0;
  private historyReset = true;
  private toShrink: [GPUTexture, number][] = [];
  private toPack: GPUTexture[] = [];
  private packing: { raw: GPUTexture; work: Packing } | null = null;
  private readonly packer: Packer;
  private prevViewProj: Mat4 = mat4.identity();
  private prevParts: Mat4[] | null = null;
  private mountainCount = 0;
  private poles!: Crowd;
  private posts!: Crowd;
  private houses: Crowd[] = [];
  /** Signs, rails, boats and the like; then room for what comes with a stage. */
  private readonly props = new Map<PropKind, Crowd>();
  private readonly stageProps = new Map<PropKind, Crowd>();
  /** What comes with a stage just now. */
  staged: Props | null = null;
  /** The nearest road, looked up once for each place. */
  private here: ReturnType<Land['roads']['nearest']> = null;
  private pieces!: Pieces;
  private nets: Net[] = [];
  private readonly netRanges: [number, number][];
  /** Where each road begins among the points of all. */
  private readonly roadStarts: number[] = [];
  /** What the graphics chip knows of the dents and the snow on the car. */
  private readonly drawn = { body: 0, blanket: 0, quads: 0 };
  private eyeBefore: Vec3 | null = null;

  private constructor(readonly gpu: GPU, public assets: OutdoorAssets, public level: Level, public tuning: Tuning) {
    const { device } = gpu;
    this.quality = tuned(level, this.tuning);
    for (const [name, code] of Object.entries({ common, bsdf, fullscreen, scene: outdoorChunk, snow: snowChunk, swept: sweptChunk, frost: frostChunk, cling: clingChunk, cracked: crackedChunk, optics: opticsChunk, plume: plumeChunk, hull: hullChunk, windows: windowsChunk })) registerChunk(name, code);
    const all = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT | GPUShaderStage.COMPUTE;
    const tex = (binding: number, sampleType: GPUTextureSampleType = 'float', viewDimension: GPUTextureViewDimension = '2d'): GPUBindGroupLayoutEntry =>
      ({ binding, visibility: all, texture: { sampleType, viewDimension } });
    const sceneLayout = device.createBindGroupLayout({
      label: 'outdoor',
      entries: [
        { binding: 0, visibility: all, buffer: { type: 'uniform' } },
        { binding: 1, visibility: all, sampler: { type: 'filtering' } },
        { binding: 2, visibility: all, sampler: { type: 'filtering' } },
        { binding: 3, visibility: all, sampler: { type: 'comparison' } },
        tex(4), tex(5), tex(6, 'depth', '2d-array'), tex(7), tex(8), tex(9, 'unfilterable-float'), tex(10, 'float', 'cube'), tex(11, 'float', '2d-array'),
      ],
    });
    this.ctx = { device, sceneLayout, pending: [] } as unknown as PassContext;
    this.targets = new Targets(device);
    this.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    this.samplers = [
      device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear' }),
      this.slanted(this.quality.slant),
      device.createSampler({ magFilter: 'linear', minFilter: 'linear', compare: 'less-equal' }),
    ];
    this.views = Array.from({ length: 14 }, (_, i) => ({
      data: new Float32Array(FRAME_FLOATS),
      buffer: device.createBuffer({ label: `view ${i}`, size: FRAME_FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
      group: null,
    }));
    this.pictures = new Pictures(this.ctx);
    this.packer = new Packer(this.ctx);
    this.heavens = new Heavens(this.ctx, assets.land, this.quality.sky);

    const { car } = assets;
    const twigs = growBirches();
    this.birchRanges = twigs.ranges;
    const pine = growPines(assets.shapes.droop);
    this.pineRanges = pine.ranges;
    this.powder = new Powder(OUTDOOR.ultra.puffs, rng(4));
    this.powder.cloud = (at, v, size, thick) => this.plume.holds(at) && this.plume.blow({ from: at, r: size, v, much: 9 * thick * size * size, grip: 0.7 });
    this.eddies = device.createTexture({
      label: 'eddies', size: [64, 64, 64], mipLevelCount: 4, dimension: '3d', format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING,
    });
    this.hullTex = device.createTexture({ label: 'solid car', size: [...HULL.cells], dimension: '3d', format: 'rgba8snorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    this.fillHull(new Int8Array(HULL.cells[0] * HULL.cells[1] * HULL.cells[2] * 4).fill(127));
    this.around = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat', addressModeW: 'repeat' });
    const buffer = this.store.bind(this);
    const net = meshes();
    this.netRanges = net.ranges;
    const mesh = buildBranches(assets.shapes);
    this.branchRanges = mesh.ranges;
    PROPS.forEach((kind, i) => {
      if (SPARE[kind]) this.stageProps.set(kind, new Crowd(device, `${kind} of a stage`, assets.props[i]!, new Float32Array(SPARE[kind] * PLACE_FLOATS).fill(-1e5), FAR[kind] ?? [32, 420]));
    });
    const index = GPUBufferUsage.INDEX;
    this.eyes = device.createBuffer({ label: 'eyes', size: 32, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    this.buffers = {
      squares: buffer('squares', squares(Math.max(...twigs.ranges.map((r) => r[1]))), index), ball: buffer('ball', ball(), index), tuft: buffer('tuft of grass', tuft(), index),
      netIndex: buffer('meetings, index', net.index, index), birchPieces: buffer('birch twigs', twigs.pieces),
      branches: buffer('branches', mesh.vertices),
      branchIndex: buffer('branch index', mesh.indices, index),
      clods: buffer('pieces of snow', this.clods.data), knots: buffer('vapour', this.fume.data), steam: buffer('steam', this.steam.data), cap: buffer('snow on the car', new Float32Array(ACROSS * ALONG * 4)), capIndex: buffer('snow on the car, index', new Uint32Array(ACROSS * ALONG * 6), index),
      carVerts: buffer('car', car.vertices),
      carIndex: buffer('car index', car.indices, index), wheelIndex: buffer('wheels, index', car.wheels?.indices ?? new Uint32Array(3), index), carPlain: buffer('whole car, index', (car.plain ?? car).indices, index),
      shell: buffer('car shell', car.shell),
      shellIndex: buffer('car shell index', car.shellIndices, index),
      pineVerts: buffer('pine', pine.vertices), pineIndex: buffer('pine index', pine.indices, index),
      puffs: buffer('puffs', this.powder.data),
      squareIndex: buffer('square index', this.squares(), index),
      ...this.lay(assets.land),
    };
    this.hang(assets);
    const { lighter } = assets;
    this.shade = new Versions(device, 'car shell', { index: this.buffers.shellIndex, format: 'uint16', groups: [car.shellIndices.length] }, lighter?.shell);
    this.cabin = new Cabin(device, assets.cabin.model, assets.cabin, this.pictures, lighter?.cabin);
    this.shrinkLater(this.cabin.pictures);
    this.driver = assets.driver ? new Person(device, assets.driver, lighter?.driver) : null;
    this.driver?.fit(assets.cabin.model.pivots);
    this.noShadow = device.createTexture({ size: [1, 1, 5], format: 'depth16unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT });
    this.noPicture = device.createTexture({ size: [1, 1], format: COLOR, usage: GPUTextureUsage.TEXTURE_BINDING });
    this.noCube = device.createTexture({ size: [1, 1, 6], format: COLOR, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    this.car = {
      parts: Array.from({ length: 5 }, () => mat4.identity()), position: [0, 0, 0], velocity: [0, 0, 0], speed: 0, snow: 0.5, dirt: [0.5, 0.6, 0.6, 0.7], murk: 0.6, brake: 0, lamps: 0,
      paint: { color: [0.27, 0.0045, 0.005], flake: 0.2, rims: [0.55, 0.5, 0.42] }, caked: [0, 0, 0], cling: [0, 0, 0, 0, 0], thaw: 0, body: null, blanket: null, frost: 0, wiped: 3,
    };
    this.makeTargets();
    this.makeMaps();
  }

  private store(label: string, data: ArrayBufferView<ArrayBuffer>, usage: number = GPUBufferUsage.STORAGE): GPUBuffer {
    const { device } = this.gpu;
    const b = device.createBuffer({ label, size: Math.max(32, Math.ceil(data.byteLength / 4) * 4), usage: usage | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(b, 0, data);
    return b;
  }

  /** Makes everything that belongs to one land and to no other. What it returns takes its place among the buffers. */
  private lay(land: Land): Record<LandBuffer, GPUBuffer> {
    const { assets } = this;
    const { device } = this.gpu;
    const buffer = this.store.bind(this);
    this.forest = new Forest(land);
    [this.birches, this.birchShade, this.birchBeam] = [new Birches(land.birches), new Birches(land.birches), new Birches(land.birches)];
    [this.pines, this.pineShade, this.pineBeam, this.pineRear, this.pineLake] = [new Pines(land.pines), new Pines(land.pines), new Pines(land.pines), new Pines(land.pines), new Pines(land.pines)];
    this.boughs = new Boughs(land, rng(11));
    const { roads } = land;
    this.pieces = new Pieces(roads);
    const points = new Float32Array(roads.list.reduce((n, road) => n + road.count, 0) * 8);
    let first = 0;
    this.roadStarts.length = 0;
    roads.list.forEach((road, k) => {
      this.roadStarts.push(first);
      for (let i = 0; i < road.count; i++)
        points.set([road.x[i]!, road.z[i]!, road.tx[i]!, road.tz[i]!, road.bankLeft[i]!, road.bankRight[i]!, road.y[i]!, +this.pieces.covered(k, i)], (first + i) * 8);
      first += road.count;
    });
    const woven = weave(roads, (x, z) => land.ground(x, z));
    this.nets = woven.nets;
    const ring = mountains(land);
    const ringIndex: number[] = [];
    const w = ring.around + 1;
    for (let j = 0; j < ring.out - 1; j++)
      for (let i = 0; i < ring.around; i++) ringIndex.push(j * w + i, j * w + i + 1, (j + 1) * w + i, j * w + i + 1, (j + 1) * w + i + 1, (j + 1) * w + i);
    this.mountainCount = ringIndex.length;
    this.poles = new Crowd(device, 'snow poles', assets.roadside.pole, this.plantPoles(), [32, 380]);
    this.posts = new Crowd(device, 'lamp posts', assets.roadside.post, postPlaces(land), [75, 900]);
    this.postCount = land.posts.length / POST_FLOATS;
    this.wallLamps = wallLamps(land.houses);
    const own = propsOf(land);
    PROPS.forEach((kind, i) => {
      const places = own.places(kind);
      if (places.length) this.props.set(kind, new Crowd(device, kind, assets.props[i]!, places, FAR[kind] ?? [32, 420]));
    });
    this.houses = HOUSE_KINDS.flatMap((kind, i) => {
      const places = land.houses.filter((h) => h.kind === kind).flatMap((h) => [h.x, h.y, h.z, h.turn, 0, 0, 1, h.dice]);
      return places.length ? [new Crowd(device, kind, assets.houses[i]!, new Float32Array(places), kind === 'church' ? [90, 400, 2600] : [60, 240, 1700])] : [];
    });
    const p = this.pictures;
    this.land = {
      info: p.data('land', 'rgba16float', [GRID, GRID], this.landInfo(), 8, 6),
      height: p.data('heights', 'r32float', [GRID, GRID], land.height as Float32Array<ArrayBuffer>, 4),
    };
    this.toShrink.push([this.land.info, 0]);
    return {
      road: buffer('roads', points), net: buffer('meetings of roads', woven.points), birches: buffer('birches', land.birches),
      birchNear: buffer('birches in sight', this.birches.near as Uint32Array<ArrayBuffer>), birchShade: buffer('birches with shadows', this.birchShade.near as Uint32Array<ArrayBuffer>),
      birchBeam: buffer('birches in the beams', this.birchBeam.near as Uint32Array<ArrayBuffer>), pineBeam: buffer('pines in the beams', this.pineBeam.near as Uint32Array<ArrayBuffer>),
      trees: buffer('trees', land.trees as Float32Array<ArrayBuffer>),
      stands: buffer('stands', land.stands as Float32Array<ArrayBuffer>),
      near: buffer('near trees', this.forest.near as Uint32Array<ArrayBuffer>),
      mountain: buffer('mountains', ring.points as Float32Array<ArrayBuffer>),
      mountainNormal: buffer('mountain normals', ringNormals(ring.points, ring.around, ring.out)),
      mountainIndex: buffer('mountain index', new Uint32Array(ringIndex), GPUBufferUsage.INDEX),
      posts: buffer('lamp posts', land.posts), pines: buffer('pines', land.pines),
      pineNear: buffer('pines in sight', this.pines.near as Uint32Array<ArrayBuffer>), pineShade: buffer('pines with shadows', this.pineShade.near as Uint32Array<ArrayBuffer>),
      pineRear: buffer('pines in the mirror', this.pineRear.near as Uint32Array<ArrayBuffer>), pineLake: buffer('pines in the ice', this.pineLake.near as Uint32Array<ArrayBuffer>),
    };
  }

  /** Moves everything to another land: ground, trees, roads and whatever people have built there. Pictures, programs and the car stay. */
  settle(land: Land): void {
    const old = [...Object.values(this.land), ...LAND_BUFFERS.map((k) => this.buffers[k])];
    const crowds = [this.poles, this.posts, ...this.houses, ...this.props.values()];
    this.toShrink = this.toShrink.filter(([t]) => t !== this.land.info);
    this.props.clear();
    this.staged = this.here = this.carBefore = null;
    this.assets = { ...this.assets, land };
    Object.assign(this.buffers, this.lay(land));
    for (const o of [...old, ...crowds]) o.destroy();
    this.heavens.settle(land);
    this.tracks.clear();
    this.eyeBefore = this.prevParts = null;
    this.boxes = [null, null, null];
    this.beams = [null, null];
    this.cubeOld = this.rearOld = true;
    for (const v of this.views) v.group = null;
    this.setWeather({}, true);
    this.cut();
  }

  static async create(gpu: GPU, assets: OutdoorAssets, weather: Weather, level: Level = 'medium', tuning: Tuning = UNTUNED): Promise<Outdoor> {
    const o = new Outdoor(gpu, assets, level, tuning);
    o.passes = o.compile(o.quality);
    o.tracks = new Tracks(o.ctx, o.quality.trackSize);
    o.grains = new Grains(gpu.device, o.quality.grains);
    o.airOf(o.quality);
    await o.ready();
    o.setWeather(weather, true);
    return o;
  }

  async ready(): Promise<void> {
    while (this.ctx.pending.length) await Promise.all(this.ctx.pending.splice(0));
  }

  setLevel(level: Level): Promise<void> {
    return this.adopt(() => [level, this.tuning]);
  }
  /** Makes single parts finer or coarser than the level would have them. Whatever is drawn already stays in sight until the change is ready. */
  tune(tuning: Tuning): Promise<void> {
    return this.adopt(() => [this.level, tuning]);
  }

  private turn: Promise<void> = Promise.resolve();
  /** One change after the other: each starts from what the last one has left. */
  private adopt(wish: () => [Level, Tuning]): Promise<void> {
    const next = this.turn.then(() => this.change(...wish()));
    this.turn = next.catch(() => {});
    return next;
  }
  private async change(level: Level, tuning: Tuning): Promise<void> {
    const [old, q] = [this.quality, tuned(level, tuning)];
    const other = (...keys: (keyof OutdoorQuality)[]) => keys.some((k) => q[k] !== old[k]);
    const passes = this.compile(q);
    await this.ready();
    let tracks: Tracks | null = null;
    if (other('trackSize')) {
      tracks = new Tracks(this.ctx, q.trackSize, this.tracks.trail);
      await this.ready();
    }
    this.passes = passes;
    this.level = level;
    this.tuning = tuning;
    this.quality = q;
    this.heavens.wide = q.sky;
    if (tracks) {
      this.tracks.destroy();
      this.tracks = tracks;
    }
    if (other('grains')) {
      this.grains.destroy();
      this.grains = new Grains(this.gpu.device, q.grains);
    }
    if (other('cloud')) this.airOf(q);
    if (other('slant')) this.samplers[1] = this.slanted(q.slant);
    this.makeTargets();
    this.makeMaps(other('shadowSize'), other('cube'), other('rear'), other('lake'));
  }
  /** Makes the blocks of air anew. */
  private airOf(q: OutdoorQuality): void {
    this.plume?.destroy();
    this.plume = new Plume(this.gpu.device, plumeShape(q.cloud));
  }
  /** Moves the air around the car on, and the dust in it. */
  private breeze(encoder: GPUCommandEncoder, dt: number): void {
    const { car, plume, passes: p } = this;
    const body = car.parts[0]!;
    const before = this.carBefore;
    if (dt <= 0) return;
    this.carBefore = [...car.position];
    const moved = before ? v3.sub(car.position, before) : ([0, 0, 0] as Vec3);
    // Put down elsewhere, the car has not driven there.
    const carV = v3.len(moved) < 4 ? v3.scale(moved, 1 / dt) : ([0, 0, 0] as Vec3);
    if (!this.stirred) {
      this.stirred = true;
      const at = (l: number) => this.eddies.createView({ dimension: '3d', baseMipLevel: l, mipLevelCount: 1 });
      p.eddies.run(encoder, { dst: at(0) }, 16, 16, 16);
      for (let l = 1; l < 4; l++) p.eddiesHalf.run(encoder, { src: at(l - 1), dst: at(l) }, 16 >> l, 16 >> l, 16 >> l);
    }
    const { land } = this.assets;
    const at = mat4.point(body, [0, 0, 0.21 * plume.across]);
    const passes = {
      rest: p.plumeRest, move: p.plumeMove, gather: p.plumeGather, settle: [p.plumeSettle0, p.plumeSettle1] as [Compute, Compute], steer: p.plumeSteer,
      wake: p.plumeWake, roof: [p.plumeRoof0, p.plumeRoof1] as [Compute, Compute], light: p.plumeLight,
    };
    const lamps = this.powder.lamps;
    const into = mat4.invert(body);
    const o = {
      wind: this.wind, at, carV, car: into, body: car.position, tail: [...lamps.at, lamps.glow] as [number, number, number, number], time: this.time,
      height: this.land.height, hull: this.hullTex, ground: (x: number, z: number) => land.ground(x, z),
    };
    plume.step(encoder, passes, this.eddies, this.around, dt, o);
    for (const f of [this.fume, this.steam]) f.step(dt, { wind: this.wind, ground: o.ground, into, car: body, carV });
  }
  private stirred = false;
  private slanted(maxAnisotropy: number): GPUSampler {
    return this.gpu.device.createSampler({
      magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat', maxAnisotropy,
    });
  }

  setTraceBudget(): void {}

  /** Takes sharper pictures than those it began with. */
  wear(pictures: OutdoorPictures): void {
    const old = [...Object.values(this.pics), ...this.carPics];
    old.push(...this.cabin.pictures);
    this.toShrink = this.toShrink.filter(([t]) => !old.includes(t));
    this.toPack = this.toPack.filter((t) => !old.includes(t));
    if (this.packing && old.includes(this.packing.raw)) {
      this.packing.work.drop();
      this.packing = null;
    }
    this.hang(pictures);
    this.cabin.wear(pictures.cabin, this.pictures);
    this.shrinkLater(this.cabin.pictures);
    for (const t of old) t.destroy();
    for (const v of this.views) v.group = null;
    this.cut();
  }

  private hang(o: OutdoorPictures): void {
    const p = this.pictures;
    this.pics = {
      forest: p.upload('forest', [o.forest[0]], { mips: 7 }), forestShape: p.upload('forest shape', [o.forest[1]], { mips: 7 }),
      branch: p.upload('branches', [o.branch[0]], { mips: 6 }), branchShape: p.upload('branch shape', [o.branch[1]], { mips: 6 }),
      stand: p.upload('stands', [o.stand[0]], { mips: 6 }), standShape: p.upload('stand shape', [o.stand[1]], { mips: 6 }),
      bark: p.upload('bark', [o.bark[0]]), barkShape: p.upload('bark shape', [o.bark[1]]),
      wood: p.upload('wood', [o.wood[0]]), woodShape: p.upload('wood shape', [o.wood[1]]),
      snow: p.upload('snow', o.snow),
    };
    this.carPics = [p.upload('car colour', o.carPictures[0]), p.upload('car shine', o.carPictures[1]), p.upload('wear', o.carPictures[2])];
    this.shrinkLater([...Object.values(this.pics), ...this.carPics]);
  }
  private shrinkLater(list: GPUTexture[]): void {
    for (const t of list) {
      for (let l = 0; l < t.depthOrArrayLayers; l++) this.toShrink.push([t, l]);
      if (this.packer.fits(t)) this.toPack.push(t);
    }
  }
  /** Packs the next share; a finished picture takes the place of the raw one. Returns what to do once the frame is handed in. */
  private packNext(encoder: GPUCommandEncoder): (() => void) | null {
    if (!this.packing) {
      const raw = this.packer.ready ? this.toPack.shift() : undefined;
      if (!raw) return null;
      this.packing = { raw, work: this.packer.pack(raw) };
    }
    const { raw, work } = this.packing;
    const sent = () => work.sent();
    if (!work.step(encoder)) return sent;
    this.packing = null;
    const { texture } = work;
    for (const [name, t] of Object.entries(this.pics)) if (t === raw) this.pics[name as keyof typeof this.pics] = texture;
    this.carPics = this.carPics.map((t) => (t === raw ? texture : t)) as typeof this.carPics;
    this.cabin.replace(raw, texture);
    for (const v of this.views) v.group = null;
    return sent;
  }
  /** Memory that pictures of things take on the graphics chip, in bytes, and whether they are all packed. */
  get pictureMemory(): { bytes: number; packed: boolean } {
    const all = [...Object.values(this.pics), ...this.carPics, ...this.cabin.pictures];
    return { bytes: all.reduce((sum, t) => sum + pictureBytes(t), 0), packed: this.packer.format !== null && !this.toPack.length && !this.packing };
  }

  /** Forgets earlier frames after a jump of the camera. */
  cut(): void {
    this.historyReset = true;
  }

  /** Lets the weather turn into another one, or with `now` puts it up at once. */
  setWeather(weather: Partial<Weather>, now = false): void {
    this.aim = { ...this.aim, ...weather };
    if (!now) return;
    this.weather = { ...this.aim };
    this.mood = moodOf(this.weather, this.heavens.air);
    const encoder = this.gpu.device.createCommandEncoder({ label: 'sky' });
    if (this.heavens.step(encoder, this.weather, 0, Infinity)) this.risen();
    this.gpu.device.queue.submit([encoder.finish()]);
    this.boxes = [null, null, null];
    this.cut();
  }
  /** The weather has got where it was going. */
  get settled(): boolean {
    return sameWeather(this.weather, this.aim);
  }
  /** Sun or moon throw light on the ground. */
  private get lit(): boolean {
    return this.mood.light[0] > 2e-3 && this.mood.toward[1] > 0;
  }
  /** Moves weather and wind on by `dt`. */
  private weatherOn(dt: number): void {
    if (this.pace) {
      for (const w of [this.aim, this.weather]) w.hour = (w.hour + this.pace * dt) % 24;
    }
    if (!this.settled || this.pace) {
      this.weather = towards(this.weather, this.aim, dt);
      this.changed = true;
    }
    // It comes in blows and showers, round about what was asked for.
    const t = this.time;
    const now = felt(this.weather, t);
    if (this.changed || now !== this.weather) this.mood = moodOf(now, this.heavens.air);
    this.changed = false;
    this.dust = diamonds(now);
    const [turn, hard] = [veer(t), gust(t)];
    const { wind } = this.mood;
    [wind[0] * Math.cos(turn) - wind[2] * Math.sin(turn), wind[1], wind[0] * Math.sin(turn) + wind[2] * Math.cos(turn)].forEach((v, i) => (this.wind[i] = v * hard));
    this.blown += v3.len(this.wind) * dt;
    this.creeps = this.creeps < 0 ? creep(0, v3.len(wind), t, 1e6) : creep(this.creeps, v3.len(wind), t, dt);
    this.wind.forEach((v, i) => (this.carried[i] = (this.carried[i]! + v * dt) % (FLAKES * WIDER)));
    // Even in still air mist creeps along; it never keeps up with the wind.
    this.drift[0] = (this.drift[0] + (this.wind[0] * 0.5 + 0.12) * dt) % 90;
    this.drift[1] = (this.drift[1] + (this.wind[2] * 0.5 + 0.05) * dt) % 90;
    this.smoke(dt);
    this.boughs.step(dt, { blow: blow(t), wind: v3.len(this.mood.wind), eye: this.camera.position, ahead: this.camera.basis().forward, powder: this.powder, grains: this.grains });
  }
  /** Wind takes snow off the crests of the banks and off the open ground, and trails it over the road. */
  private smoke(dt: number): void {
    if (this.creeps < 0.02 || !this.here) return;
    const { road, s: at } = this.here;
    const r = this.gusty;
    // Weaker devices get fewer and larger veils.
    const share = Math.min(1.4, this.quality.puffs / 340);
    this.smoking += Math.min(this.creeps * 20 * share * dt, 6);
    for (; this.smoking >= 1; this.smoking--) {
      const s = road.wrap(at + (r() * 2 - 1) * 45);
      const side = r() < 0.5 ? -1 : 1;
      const p = road.at(s);
      const d = side * (HALF_WIDTH + 0.6 + 1.6 * r() + (r() < 0.35 ? 9 * r() : 0));
      const [x, z] = [p.x - p.tz * d, p.z + p.tx * d];
      const y = this.assets.land.ground(x, z) + roadProfile(d, road.sample(side < 0 ? road.bankLeft : road.bankRight, s)) + 0.1;
      // A thin veil that lies down with the wind, not a cloud.
      const flow = v3.scale(this.wind, 0.55 + 0.3 * r());
      this.powder.veil([x, y, z], [flow[0], 0.15 + 0.5 * r(), flow[2]], (0.14 + 0.2 * r()) / Math.sqrt(share), 0.10 + 0.14 * r(), 2 + 2 * r());
    }
  }
  /** A new sky is up. */
  private risen(): void {
    for (const v of this.views) v.group = null;
  }

  get sun(): Vec3 {
    return this.mood.toward;
  }

  /** All kinds of props that there are just now. */
  private get standing(): Crowd[] {
    return [...this.props.values(), ...(this.staged ? this.stageProps.values() : [])];
  }
  /** Sets up what comes with a stage, or takes it away. */
  dress(set: Props | null): void {
    this.staged = set;
    if (!set) return;
    for (const [kind, crowd] of this.stageProps) {
      const places = set.places(kind);
      if (places.length > crowd.places.length) console.warn(`Only room for ${crowd.count} of ${kind}`);
      crowd.places.fill(-1e5);
      crowd.places.set(places.subarray(0, crowd.places.length));
      crowd.put(0, [...crowd.places.subarray(0, PLACE_FLOATS)]);
    }
  }
  /** Takes over what has fallen or been put up again. */
  private shift(): void {
    for (const [set, crowds] of [[propsOf(this.assets.land), this.props], [this.staged, this.stageProps]] as const) {
      if (!set?.moved.size) continue;
      for (const i of set.moved) {
        const { kind } = set.list[i]!;
        let n = 0;
        for (let k = 0; k < i; k++) if (set.list[k]!.kind === kind) n++;
        const crowd = crowds.get(kind);
        if (crowd && n < crowd.count) crowd.put(n, placeOf(set.list[i]!));
      }
      set.moved.clear();
    }
  }

  /** Poles near a place as [index, x, z]. */
  polesNear(x: number, z: number, reach: number): [number, number, number][] {
    return this.poles.near(x, z, reach);
  }
  /** Bends a pole that has been hit. */
  leanPole(i: number, x: number, z: number): void {
    this.poles.lean(i, x, z);
  }

  // ---- Making things ------------------------------------------------------------------------------

  private landInfo(): Uint16Array<ArrayBuffer> {
    const { land } = this.assets;
    const a = land.info.slice();
    // Open sky never exceeds 1, so the rest of the range can say "lake".
    for (let i = 0; i < GRID * GRID; i++) {
      const x = ((i % GRID) - GRID / 2) * STEP;
      const z = (Math.floor(i / GRID) - GRID / 2) * STEP;
      if (land.shore(x, z) < -2) a[i * 4 + 3] = 2;
    }
    return halves(a);
  }

  private plantPoles(): Float32Array<ArrayBuffer> {
    const { land } = this.assets;
    const rnd = rng(12);
    const out: number[] = [];
    land.roads.list.forEach((road, k) => {
      // Nobody needs them between houses.
      if (!(land.roads.planOf(road).poles ?? land.roads.bankShare(road) >= 1)) return;
      for (let s = 12; s < road.length - 10; s += 26)
        for (const side of [-1, 1]) {
          const at = s + rnd() * 1.5;
          const p = road.at(at);
          const d = side * (HALF_WIDTH + 0.95 + rnd() * 0.25);
          const x = p.x - p.tz * d;
          const z = p.z + p.tx * d;
          const bank = road.sample(side < 0 ? road.bankLeft : road.bankRight, s);
          const tilt = rnd() < 0.12 ? 0.35 : 0.07;
          const place = [x, land.ground(x, z) + roadProfile(d, bank) - 0.35, z, 0, (rnd() - 0.5) * tilt * 2, (rnd() - 0.5) * tilt * 2, 1, rnd()];
          place[3] = place[7]! * Math.PI * 2;
          if (!this.pieces.covered(k, Math.round(at / road.step))) out.push(...place);
        }
    });
    return new Float32Array(out);
  }

  /** Triangles for the squares of ground: a full one, then nine with a hole for the finer square inside. */
  private squares(): Uint32Array<ArrayBuffer> {
    const out: number[] = [];
    const add = (hole: [number, number] | null) => {
      const first = out.length;
      for (let j = 0; j < 64; j++)
        for (let i = 0; i < 64; i++) {
          if (hole && Math.abs(i + 0.5 - 32 - hole[0]) < 16 && Math.abs(j + 0.5 - 32 - hole[1]) < 16) continue;
          const a = j * 65 + i;
          if ((i + j) & 1) out.push(a, a + 65, a + 1, a + 1, a + 65, a + 66);
          else out.push(a, a + 65, a + 66, a, a + 66, a + 1);
        }
      this.squareRanges.push([first, out.length - first]);
    };
    add(null);
    for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) add([x, y]);
    return new Uint32Array(out);
  }

  private stripIndex(across: number, rows: number): { buffer: GPUBuffer; perRow: number } {
    const key = `${across} ${rows}`;
    const have = this.strips.get(key);
    const perRow = (across - 1) * 6;
    if (have) return have;
    const total = rows;
    const out = new Uint32Array((total - 1) * perRow);
    let n = 0;
    for (let j = 0; j < total - 1; j++)
      for (let i = 0; i < across - 1; i++) {
        const a = j * across + i;
        out.set([a, a + 1, a + across, a + 1, a + across + 1, a + across], n);
        n += 6;
      }
    const buffer = this.gpu.device.createBuffer({ label: `strip ${across}`, size: out.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    this.gpu.device.queue.writeBuffer(buffer, 0, out);
    const made = { buffer, perRow };
    this.strips.set(key, made);
    return made;
  }

  private makeTargets(): void {
    const { RENDER_ATTACHMENT } = GPUTextureUsage;
    const q = this.quality;
    const t = this.targets;
    t.define('depth', { format: DEPTH, usage: RENDER_ATTACHMENT });
    t.define('color', { format: COLOR, usage: RENDER_ATTACHMENT });
    t.define('velocity', { format: 'rg16float', usage: RENDER_ATTACHMENT });
    t.define('air', { format: COLOR, usage: RENDER_ATTACHMENT, scale: q.air });
    t.define('cloud', { format: COLOR, usage: RENDER_ATTACHMENT, scale: 0.5 });
    t.define('taa', { format: COLOR, output: true, history: true });
    t.define('blur', { format: COLOR, output: true, usage: RENDER_ATTACHMENT | GPUTextureUsage.STORAGE_BINDING });
    for (let i = 0; i < 6; i++) {
      t.define(`down${i}`, { format: COLOR, output: true, scale: 0.5 ** (i + 1) });
      if (i < 5) t.define(`up${i}`, { format: COLOR, output: true, scale: 0.5 ** (i + 1) });
    }
  }
  /** The maps that do not change with every size of the screen. Those that are new are drawn whole in the next frame. */
  private makeMaps(shadows = true, cube = true, rear = true, lake = true): void {
    const { device, canvas } = this.gpu;
    const { RENDER_ATTACHMENT } = GPUTextureUsage;
    const usage = RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
    const q = this.quality;
    if (shadows) {
      this.shadowMap?.destroy();
      const n = shadowSide(q, canvas.width * canvas.height);
      this.shadowMap = device.createTexture({ label: 'sun shadows', size: [n, n, 5], format: 'depth16unorm', usage });
      this.boxes = [null, null, null];
      this.beams = [null, null];
    }
    if (cube) {
      for (const old of [this.cube, this.cubeDepth, this.cubeVelocity]) old?.destroy();
      this.cube = device.createTexture({ label: 'surroundings', size: [q.cube, q.cube, 6], format: COLOR, usage, mipLevelCount: Math.log2(q.cube) + 1 });
      this.cubeDepth = device.createTexture({ size: [q.cube, q.cube], format: DEPTH, usage: RENDER_ATTACHMENT });
      this.cubeVelocity = device.createTexture({ size: [q.cube, q.cube], format: 'rg16float', usage: RENDER_ATTACHMENT });
      this.cubeOld = true;
    }
    if (lake) {
      for (const old of Object.values(this.lake ?? {})) old.destroy();
      const size: [number, number] = [q.lake, Math.round(q.lake * 0.5625)];
      const picture = (label: string, format: GPUTextureFormat) => device.createTexture({ label, size, format, usage });
      this.lake = q.lake ? { color: picture('lake', COLOR), velocity: picture('lake, movement', 'rg16float'), depth: picture('lake, depth', DEPTH) } : null;
    }
    if (rear) {
      for (const old of Object.values(this.rear ?? {})) old.destroy();
      for (const old of Object.values(this.door ?? {})) old.destroy();
      const picture = (label: string, wide: number, high: number) => {
        const size: [number, number] = [Math.round(wide), Math.round(high)];
        return {
          color: device.createTexture({ label, size, format: COLOR, usage }),
          velocity: device.createTexture({ size, format: 'rg16float', usage: RENDER_ATTACHMENT }),
          depth: device.createTexture({ size, format: DEPTH, usage: RENDER_ATTACHMENT }),
        };
      };
      this.rear = picture('mirror', q.rear, q.rear / REAR.wide);
      this.door = picture('mirror on the door', q.rear / 2, q.rear / 2 / DOOR.wide);
      this.rearOld = true;
    }
    for (const v of this.views) v.group = null;
  }

  private compile(q: OutdoorQuality) {
    const c = this.ctx;
    // A program that comes out the same as one from before is that one: changing one setting then takes a moment, not seconds.
    const once = <T extends Raster | Compute | Fullscreen>(label: string, code: string, defines: Defines, make: () => T): T => {
      const key = `${label}\n${preprocess(code, defines)}`;
      let made = this.made.get(key) as T | undefined;
      if (!made) this.made.set(key, (made = make()));
      return made;
    };
    const raster = (label: string, code: string, o: RasterOptions) => once(label, code, o.defines ?? {}, () => new Raster(c, label, code, o));
    const compute = (label: string, code: string, defines: Defines = {}) => once(label, code, defines, () => new Compute(c, label, code, defines));
    const { trees } = this.assets.shapes;
    const kinds = trees.map((t, i) => `vec4f(${t.frame.toFixed(4)}, ${t.lift.toFixed(4)}, ${TREE_WIDTHS[i]![0]}, ${TREE_WIDTHS[i]![1]})`).join(', ');
    const tree = treeWgsl.replace('$KINDS', kinds);
    const litter = litterWgsl.replace('$FACES', FACES.map((f) => `vec3u(${f.join(', ')})`).join(', '));
    const net = { GRID, STEP };
    const screen: GPUColorTargetState[] = [{ format: COLOR }, { format: 'rg16float' }];
    const base = { TAPS: q.shadowTaps, STEPS: Math.max(q.shafts, 1), SHADOWS: true };
    const air = { ...base, STEP, MIST: q.mist, MARCH: q.mirrorSteps, LAKE: q.lake, CORNERS: q.cornerTaps && Math.round(q.cornerTaps / 5), PLANE: 3 + Math.floor(q.cornerTaps / 7), TOUCH: 3 + Math.round(q.cornerTaps / 2), BEAMS: q.beams };
    const solid = (label: string, code: string, defines: RasterOptions['defines'] = {}, more: Partial<RasterOptions> = {}) =>
      raster(label, code, { targets: screen, depth: NEARER, defines: { ...base, ...defines }, ...more });
    const cube = { CUBE: true, SHADOWS: false };
    // Scratches and unevenness of a tenth of a millimetre: only for those who look closely.
    const fine = { FINE: q.slant > 2 };
    // Where on the car its snow lies.
    const lying = { ACROSS, ALONG, SQUARE, HALF: (ACROSS * SQUARE) / 2, FRONT, PARTS: FIRST_PANEL + PANELS.length };
    const shade = (label: string, code: string, defines: RasterOptions['defines'] = {}, more: Partial<RasterOptions> = {}) =>
      raster(label, code, { targets: [], depth: SUN_DEPTH, defines: { ...base, SHADOW: true, SHADOWS: false, ...defines }, ...more });
    const soft = q.rays <= 18;
    const join = (label: string, defines: Defines) => raster(label, airJoinWgsl, {
      targets: [{ format: COLOR, blend: OVER }], depth: { ...LOOK, depthCompare: 'always' }, defines: { ...base, SOFT: soft, ...defines },
    });
    // Steps through the snow that creeps over the ground in a wind.
    const drift = q.relief > 8 ? 4 : q.relief ? 3 : 2;
    return {
      strip: solid('road', groundWgsl, { STRIP: true, RELIEF: q.relief, DRIFT: drift }),
      meet: solid('meetings of roads', groundWgsl, { STRIP: true, MEET: true, RELIEF: q.relief, DRIFT: drift }),
      squares: solid('ground', groundWgsl, { RELIEF: q.relief, DRIFT: drift }),
      birches: solid('birches', birchWgsl),
      lumps: solid('lumps of snow', litter, {}, { cull: 'back' }),
      clods: solid('pieces of snow', litter, { CLODS: true }, { cull: 'back' }),
      grass: solid('dry grass', litter, { GRASS: true }),
      branches: solid('near trees', tree, { BRANCHES: true }),
      pines: solid('pines', tree, { BRANCHES: true, PINE: q.pines, REACH: PINES_END }),
      cubePines: solid('pines, mirrored', tree, { BRANCHES: true, PINE: 1, REACH: 130, ...cube }),
      trees: solid('trees', tree),
      stands: solid('forest', tree, { STAND: true }),
      mountains: solid('mountains', mountainWgsl),
      things: solid('roadside', thingWgsl),
      cubeThings: solid('roadside, mirrored', thingWgsl, cube),
      cables: solid('cables', streetWgsl),
      cubeCables: solid('cables, mirrored', streetWgsl, cube),
      sky: solid('sky', skyWgsl, { AURORA: q.aurora }, { depth: LOOK }),
      car: solid('car', carWgsl, { ...fine, ...lying }),
      cap: solid('snow on the car', capWgsl, lying),
      cabin: Cabin.compile((label, code) => solid(label, code)),
      driver: Person.compile((label, code) => solid(label, code)),
      shadeDriver: Person.compile((label, code) => shade(`${label}, shade`, code)),
      grille: solid('car grille', carWgsl, { CUTOUT: true, ...fine, ...lying }),
      glass: solid('car glass', carWgsl, { GLASSY: true, ...fine, ...lying }, { targets: [{ format: COLOR, blend: PANES }, { format: 'rg16float', writeMask: 0 }], depth: LOOK }),
      cubeStrip: solid('road, mirrored', groundWgsl, { STRIP: true, ...cube }),
      cubeMeet: solid('meetings of roads, mirrored', groundWgsl, { STRIP: true, MEET: true, ...cube }),
      cubeSquares: solid('ground, mirrored', groundWgsl, cube),
      cubeTrees: solid('trees, mirrored', tree, cube),
      cubeStands: solid('forest, mirrored', tree, { STAND: true, ...cube }),
      cubeMountains: solid('mountains, mirrored', mountainWgsl, cube),
      cubeSky: solid('sky, mirrored', skyWgsl, { ...cube, AURORA: 10 }, { depth: LOOK }),
      shadeCar: shade('car shadow', carWgsl.replace('$BLOCKS', PANELS.flatMap((p) => [SOLID[p].lo, SOLID[p].hi]).map((v) => `vec3f(${v.join(', ')})`).join(', ')), { ...lying, COUNT: PANELS.length * 2 }, { fragment: false }),
      shadeTrees: shade('tree shadows', tree),
      shadePines: shade('pine shadows', tree, { BRANCHES: true, PINE: q.pines, REACH: PINES_END }),
      shadeBirches: shade('birch shadows', birchWgsl, {}, { fragment: false }),
      shadeThings: shade('roadside shadows', thingWgsl, {}, { fragment: false }),
      shadeClods: shade('shadows of pieces', litter, { CLODS: true }, { fragment: false }),
      halo: raster('glow of lamps', haloWgsl, { targets: [{ format: COLOR, blend: ADD }], defines: base }),
      star: raster('lamps in the lens', haloWgsl, { targets: [{ format: COLOR, blend: GLOW }], defines: { ...base, STAR: true } }),
      air: raster('air', airWgsl, { targets: [{ format: COLOR }], defines: air }),
      spray: raster('powder', sprayWgsl, { targets: [{ format: COLOR, blend: OVER }], defines: { ...base, AIR: q.air } }),
      join: join('air join', {}),
      // Mirrors in ice and shade in corners go by the same way: with those there is something everywhere.
      joinClouds: soft && !q.mirrorSteps && !q.cornerTaps ? join('cloud join', { CLOUDS: true }) : null,
      joinWide: q.air === 1 ? raster('snow cloud join', airJoinWgsl, { targets: [{ format: COLOR, blend: OVER }], defines: { ...base, SOFT: soft, CLOUDS: true } }) : null,
      pane: raster('windows', paneWgsl, { targets: [{ format: COLOR, blend: OVER }], defines: base }),
      flare: raster('flare', flareWgsl, { targets: [{ format: COLOR, blend: GLOW }], defines: base }),
      flakes: raster('snowfall', flakesWgsl, { targets: [{ format: COLOR, blend: OVER }], defines: base }),
      farFlakes: raster('snowfall far off', flakesWgsl, { targets: [{ format: COLOR, blend: OVER }], defines: { ...base, FAR: true } }),
      dust: raster('ice crystals', flakesWgsl, { targets: [{ format: COLOR, blend: OVER }], defines: { ...base, DUST: true } }),
      grain: raster('thrown snow', thrownWgsl, { targets: [{ format: COLOR, blend: OVER }], defines: { ...base, ...net } }),
      grains: compute('grains fly', grainsWgsl),
      eddies: compute('eddies', plumeNoiseWgsl),
      eddiesHalf: compute('smaller eddies', plumeNoiseWgsl, { HALF: true }),
      plumeRest: compute('air comes to rest', plumeMoveWgsl, { LEVELLED: true, REST: true }),
      plumeMove: compute('snow in the air moves', plumeMoveWgsl, { ...net, MOVE: true }),
      plumeGather: compute('air piles up', plumeMoveWgsl, { LEVELLED: true, GATHER: true }),
      plumeSettle0: compute('air settles', plumeMoveWgsl, { LEVELLED: true, SETTLE: true, TURN: 0 }),
      plumeSettle1: compute('air settles, too', plumeMoveWgsl, { LEVELLED: true, SETTLE: true, TURN: 1 }),
      plumeSteer: compute('air gives way', plumeMoveWgsl, { LEVELLED: true, STEER: true }),
      plumeWake: compute('air wakes up', plumeRoofWgsl, { LEVELLED: true, WAKE: true }),
      plumeRoof0: compute('top of the snow cloud', plumeRoofWgsl, { LEVELLED: true }),
      plumeRoof1: compute('top of the snow cloud, spread', plumeRoofWgsl, { ...net, SPREAD: true }),
      plumeLight: compute('light in the snow cloud', plumeLightWgsl, { ...base, TAPS: 1, ...net }),
      plume: raster('snow cloud', plumeViewWgsl, { targets: [{ format: COLOR, blend: OVER }], defines: { ...base, ...net, RAYS: q.rays, FINE: q.rays > 12 } }),
      fume: raster('vapour', fumeWgsl, { targets: [{ format: COLOR, blend: OVER }], defines: { ...base, TAPS: 1, FINE: q.rays > 12, LOOKS: Math.round(8 + q.rays * 0.4) } }),
      taa: compute('temporal', taaWgsl, base),
      blur: compute('motion blur', blurWgsl, { ...base, TAPS: Math.max(q.blurTaps, 1) }),
      bloomFirst: compute('bloom first', bloomWgsl, { FIRST: true }),
      bloomDown: compute('bloom down', bloomWgsl),
      bloomUp: compute('bloom up', bloomWgsl, { UP: true }),
      adapt: compute('eyes', adaptWgsl),
      film: once('film', filmWgsl, { ADAPT: true }, () => new Fullscreen(c, 'film', filmWgsl, this.gpu.format, { ADAPT: true })),
    };
  }

  // ---- One frame ----------------------------------------------------------------------------------

  private uniform(name: string, values: ArrayLike<number>): GPUBuffer {
    let u = this.uniforms.get(name);
    if (!u) this.uniforms.set(name, (u = new Uniform(this.gpu.device, name, values.length)));
    return u.set(values);
  }

  /** Makes group 0 for a view. `bare` leaves out the maps that are being drawn into. */
  private use(view: number, bare: boolean): void {
    const v = this.views[view]!;
    v.group ??= this.gpu.device.createBindGroup({
      label: `view ${view}`, layout: this.ctx.sceneLayout,
      entries: [
        { buffer: v.buffer }, ...this.samplers, this.heavens.seen.dull.createView(), this.heavens.seen.sharp.createView(),
        (bare ? this.noShadow : this.shadowMap).createView({ dimension: '2d-array' }), this.land.info.createView(), this.heavens.seen.shade.createView(), this.land.height.createView(),
        (bare ? this.noCube : this.cube).createView({ dimension: 'cube' }), this.pics.snow.createView({ dimension: '2d-array' }),
      ].map((resource, binding) => ({ binding, resource })) as GPUBindGroupEntry[],
    });
    this.ctx.sceneGroup = this.ctx.sceneGroupBare = v.group;
  }

  private writeView(view: number, kind: number, eye: Vec3, a: Axes, tan: [number, number], viewProj: Mat4, clean: Mat4, prev: Mat4,
    res: [number, number], jitter: [number, number]): void {
    const d = this.views[view]!.data;
    const ints = new Uint32Array(d.buffer);
    const q = this.quality;
    const { mood, car } = this;
    d.set(viewProj, 0);
    d.set(clean, 16);
    d.set(prev, 32);
    this.boxes.forEach((b, i) => {
      if (b) d.set(b.matrix, 48 + i * 16);
      d.set(b ? [b.wide, b.deep, b.high, 1] : [1, 1, 1, 0], 220 + i * 4);
    });
    d.set(mat4.invert(car.parts[0]!), 96);
    d.set([...eye, this.time, ...a.right, tan[0], ...a.up, tan[1], ...a.forward, this.camera.near], 112);
    d.set([res[0], res[1], 1 / res[0], 1 / res[1], jitter[0], jitter[1], 0, 0], 128);
    ints[136] = this.frame;
    ints[137] = kind;
    d[138] = kind === 0 ? q.nearTrees : 0;
    d[139] = tan[1] / (res[1] / 2);
    const sunny: Vec3 = this.lit ? mood.light : [0, 0, 0];
    d.set([...mood.toward, mood.size, ...sunny, mood.snowing], 140);
    d.set([mood.aurora, mood.stars, mood.moonlit ? this.weather.moon : 0, this.dust], 148);
    const h = mood.haze;
    d.set([h.density, h.falloff, h.base + this.assets.land.low, h.forward], 152);
    d.set([...sunny.map((c) => c * h.glow), q.shafts > 0 && kind === 0 && sunny[0] > 0 ? 1 : 0], 156);
    this.heavens.cast.forEach((c, i) => d.set(c, 160 + i * 4));
    d.set(this.bounce(), 196);
    d[199] = car.lamps;
    const body = car.parts[0]!;
    const { dark } = mood;
    d.set([
      ...mat4.point(body, LAMPS[0]!), lampsLeft(car)[0], ...mat4.point(body, LAMPS[1]!), lampsLeft(car)[1], ...along(body, [0, -0.02, -1]), 0, ...along(body, [0, 1, -0.02]), 0,
      lerp(640, 1050, dark), lerp(490, 940, dark), lerp(330, 770, dark), dark,
    ], 200);
    this.beams.forEach((m, i) => {
      if (m) d.set(m, 284 + i * 16);
    });
    d.set([...car.position, car.speed], 232);
    d.set([q.treeReach - 34, q.treeReach, this.inside && kind === 0 ? 1 : 0, this.onLake && kind === 0 ? 1 : 0], 236);
    d.set([...mood.street, this.lamps.length / 4], 240);
    d.set(this.lamps, 244);
    d.set([mood.scatter, this.beams[0] && this.beams[1] ? 1 : 0, this.close ? 1 : 0, this.creeps, ...this.pool(), dark * (car.lamps + car.brake * 5)], 276);
    d.set([this.wind[0], this.wind[2], v3.len(this.wind), this.blown], 316);
    this.gpu.device.queue.writeBuffer(this.views[view]!.buffer, 0, d);
  }

  /** Light of the street lamps on the snow at the car. */
  private pool(): Vec3 {
    return this.lamps.length ? v3.scale(this.mood.street, poolAt(this.lamps, this.car.position)) : [0, 0, 0];
  }

  /** Snow sends most of what falls on it back up. */
  private bounce(): Vec3 {
    const { light, toward } = this.mood;
    const of = (c: 0 | 1 | 2) => 0.82 * (falling(this.heavens.cast, c) * (0.35 + 0.65 * this.openHere) + light[c] * Math.max(toward[1], 0) * (0.12 + 0.6 * this.litHere));
    return [of(0), of(1), of(2)];
  }

  /** Metres of snow that fall and blow into tracks in this time. A heavy fall hides a deep rut within some minutes. */
  private fillsUp(dt: number): number {
    const drifting = clamp((v3.len(this.wind) - 5) / 12, 0, 1);
    return dt * (0.0008 * this.mood.snowing + 0.00025 * drifting * (0.4 + this.mood.snowing));
  }

  /** Pieces of snow from the car, and the powder that goes up where they burst. */
  private falls(dt: number): void {
    const { clods, car } = this;
    const { land } = this.assets;
    if (dt <= 0 || (!clods.count && !clods.fresh)) return;
    const body = car.parts[0]!;
    const inverse = mat4.invert(body);
    const { blanket } = car;
    clods.step(dt, v3.scale(this.wind, 0.6), (x, z) => land.ground(x, z) + 0.01, {
      toCar: (p) => mat4.point(inverse, p), toWorld: (p) => mat4.point(body, p), turn: (v) => along(body, v), velocity: car.velocity,
      skin: (x, z) => {
        const y = blanket?.skinAt(x, z) ?? null;
        return y === null ? null : y + blanket!.at(x, z);
      },
      keep: (x, z, litres) => blanket?.add(x, z, litres),
    });
    for (const c of clods.crashes.slice(0, 12)) {
      this.plume.blow({ from: c.at, r: 0.1 + 0.05 * Math.sqrt(c.litres), v: c.v, much: Math.min(1.1 * c.litres, 1.5), grip: 0.4 });
      this.grains.add({ at: c.at, v: v3.add(c.v, [0, 0.7, 0]), count: 60 + 90 * c.litres, spread: [0.09, 0.03, 0.09], scatter: [1.1, 0.8, 1.1], size: 0.01, life: 1 });
    }
    if (clods.count) this.gpu.device.queue.writeBuffer(this.buffers.clods, 0, clods.data, 0, clods.count * 16);
  }

  private fillHull(data: Int8Array<ArrayBuffer>): void {
    const [x, y, z] = HULL.cells;
    this.gpu.device.queue.writeTexture({ texture: this.hullTex }, data, { bytesPerRow: x * 4, rowsPerImage: y }, [x, y, z]);
  }
  /** The car in the way of what flies: for the graphics chip, and for the processor. Dents are too small to matter to air. */
  private obstacle(): { chip: Obstacle; own?: Moving & { hull: Hull; at: Vec3 } } {
    const { car } = this;
    if (!this.hull && car.body) {
      this.hull = new Hull(car.body);
      this.fillHull(this.hull.data);
    }
    const body = car.parts[0]!;
    const inverse = mat4.invert(body);
    const { velocity } = car;
    return {
      chip: { hull: this.hullTex, smp: this.around, inverse, velocity },
      ...(this.hull ? { own: { hull: this.hull, at: car.position, velocity, toCar: (p: Vec3) => mat4.point(inverse, p), turn: (v: Vec3) => along(body, v) } } : {}),
    };
  }

  /** What tracks are pressed into. */
  private get underfoot(): Resources {
    return { landTex: this.land.info, snowTex: this.pics.snow, sClamp: this.around, sWrap: this.around };
  }

  /** Moves powder and tracks on without drawing, to look at a later moment. */
  simulate(dt: number): void {
    this.time += dt;
    this.weatherOn(dt);
    const { land } = this.assets;
    this.powder.step(dt, v3.scale(this.wind, 0.6), this.camera.position, (x, z) => land.ground(x, z) + 0.05, this.obstacle().own);
    this.falls(dt);
    const encoder = this.gpu.device.createCommandEncoder();
    this.tracks.update(encoder, this.car.position[0], this.car.position[2], this.fillsUp(dt), this.underfoot);
    this.grains.step(encoder, this.passes.grains, dt, this.wind, this.land.height, this.time, this.obstacle().chip);
    // Without anyone watching, the air may take larger steps.
    this.idle += dt;
    if (this.idle > 0.03) {
      this.breeze(encoder, this.idle);
      this.idle = 0;
    }
    this.gpu.device.queue.submit([encoder.finish()]);
  }

  /** Share of open sky and of sunlight at the car, eased over time. */
  openHere = 0.8;
  litHere = 0.5;

  render(dt: number): void {
    const { device, canvas, context } = this.gpu;
    dt = Math.min(Math.max(dt, 0), 1 / 20);
    const [w, h] = [canvas.width, canvas.height];
    if (w < 1 || h < 1) return;
    const q = this.quality;
    // On a very large screen there is no memory for more than one dot each.
    const room = Math.max(q.scale, Math.sqrt(q.maxPixels / (w * h)));
    const scale = Math.min(room, Math.max(q.scale * this.dynamicScale, Math.min(q.minScale, q.scale)));
    const [rw, rh] = [Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale))];
    // What is kept from frame to frame has the size of the screen, so drawing at another resolution may go on where it was.
    // Starting over would flicker and cost most just when a device is at its limit.
    const [ow, oh] = this.targets.output;
    this.targets.resize([rw, rh], [w, h]);
    if (ow !== w || oh !== h) this.historyReset = true;
    if (this.shadowMap.width !== shadowSide(q, w * h)) this.makeMaps(true, false, false, false);
    this.time += dt;
    this.weatherOn(dt);
    this.shift();
    if (this.historyReset) this.frame = 0;
    const cam = this.camera;
    const eye = cam.position;
    const axes = cam.basis();
    const aspect = w / h;
    const tan = cam.tan(aspect);
    const phases = Math.ceil(8 * (w / rw) ** 2);
    const k = (this.frame % phases) + 1;
    const jitter: [number, number] = [((halton(k, 2) - 0.5) * 2) / rw, ((halton(k, 3) - 0.5) * 2) / rh];
    const clean = perspective(eye, axes, tan[0], tan[1], cam.near);
    const viewProj = perspective(eye, axes, tan[0], tan[1], cam.near, jitter);
    if (this.historyReset) {
      this.prevViewProj = clean;
      this.prevParts = null;
      this.eyeBefore = null;
      this.rearOld = true;
      this.cabin.cut();
      this.driver?.cut();
      this.openHere = this.assets.land.openness(this.car.position[0], this.car.position[2]);
    }
    const fresh = this.historyReset;
    this.historyReset = false;
    const { car, mood } = this;
    this.openHere += (this.assets.land.openness(car.position[0], car.position[2]) - this.openHere) * Math.min(1, dt * 3);

    const encoder = device.createCommandEncoder({ label: 'outdoor' });
    if (this.heavens.step(encoder, this.weather, dt, this.patience, !this.settled || this.pace > 0)) this.risen();
    // Packing takes a while on slow chips, so each frame does a share of it, once they all have their smaller versions.
    const packed = this.toShrink.length ? null : this.packNext(encoder);
    if (this.toShrink.length) {
      for (const [t, l] of this.toShrink) this.pictures.shrink(encoder, t, l);
      this.toShrink = [];
    }
    this.falls(dt);
    this.tracks.update(encoder, car.position[0], car.position[2], this.fillsUp(dt), this.underfoot);
    this.grains.step(encoder, this.passes.grains, dt, this.wind, this.land.height, this.time, this.obstacle().chip);
    this.breeze(encoder, dt);
    this.lamps = mood.street[0] > 0 ? lampsNear(this.assets.land.posts, car.position, this.wallLamps) : [];
    this.writeCar();

    this.weigh(eye, tan, h);
    this.drawShadows(encoder, eye, axes, fresh);
    // In a seat the mirror matters more than the shine of the paint, so it takes every other turn.
    if (this.inside) this.drawRear(encoder, this.rearOld || this.frame % 2 === 0 ? 0 : axes.forward[0] * this.car.parts[0]![0]! + axes.forward[1] * this.car.parts[0]![1]! + axes.forward[2] * this.car.parts[0]![2]! > 0.35 ? 1 : -1);
    this.onLake = this.seesLake(eye, axes, tan[0]);
    if (this.onLake) this.drawLake(encoder, eye, axes, tan);
    if (fresh || this.cubeOld || !this.inside || this.frame % 2 === 1) this.drawSurroundings(encoder, fresh || this.cubeOld);

    this.writeView(0, 0, eye, axes, tan, viewProj, clean, this.prevViewProj, [rw, rh], jitter);
    this.use(0, false);
    this.drawMain(encoder, eye, axes, tan);
    if (this.plume.live) this.plume.shine(encoder, this.passes.plumeLight, this.around);
    this.drawAir(encoder, dt, eye);
    this.finish(encoder, context.getCurrentTexture().createView(), aspect, tan, fresh || dt <= 0 ? 0 : dt);
    device.queue.submit([encoder.finish()]);
    packed?.();
    this.targets.endFrame();
    this.prevViewProj = clean;
    this.prevParts = car.parts.map((m) => m.slice());
    this.eyeBefore = [...eye];
    this.frame++;
  }

  private writeCar(): void {
    const { car } = this;
    const { lo, size } = this.assets.car;
    const before = this.prevParts ?? car.parts;
    this.uniform('car', [
      ...lo, 0, ...size, this.doorSide, ...allParts(car.parts), ...allParts(before),
      ...car.paint.color, car.paint.flake, car.snow, car.brake, car.lamps, this.openHere, ...car.paint.rims, car.cling[4], ...car.caked, car.frost, ...lampsLeft(car), car.wiped, car.thaw, ...car.dirt, ...car.cling.slice(0, 4), ...cracksOf(car),
    ]);
    const { queue } = this.gpu.device;
    const { buffers: b, drawn } = this;
    if (car.body && drawn.body !== car.body.version) {
      drawn.body = car.body.version;
      queue.writeBuffer(b.carVerts, 0, car.body.vertices);
      queue.writeBuffer(b.shell, 0, car.body.shell);
    }
    if (car.blanket && drawn.quads !== car.blanket.quadsVersion) {
      drawn.quads = car.blanket.quadsVersion;
      queue.writeBuffer(b.capIndex, 0, car.blanket.quads);
    }
    if (car.blanket && drawn.blanket !== car.blanket.version) {
      drawn.blanket = car.blanket.version;
      queue.writeBuffer(b.cap, 0, car.blanket.data);
    }
    const { mood } = this;
    const body = car.parts[0]!;
    // At night most of what comes in is light that the snow ahead and around throws back.
    const low = v3.mad(this.bounce(), this.pool(), 0.8);
    const light = (m: Mat4) => lightAround(this.heavens.cast, 0, 0.25 + 0.75 * this.openHere, v3.mad(low, [0.10, 0.09, 0.075], mood.dark), m);
    const around = light(body);
    const { turns, wipers } = this.cabin.state;
    [turns['wiperL'], turns['wiperR']] = wiperPair(wipers).map((a) => -a);
    this.cabin.state.belted = this.driver?.pose === 'sitting';
    this.cabin.state.crust = clamp(Math.max(this.car.frost * 1.2, Math.min(1, (this.car.blanket?.litres ?? 0) / 40) * 0.8, mood.snowing * 0.9));
    // Whoever is filmed in the car has the lamp on, as anybody has who gets ready in the dark.
    this.cabin.state.reading = this.visiting ? 1 : 0;
    this.cabin.write(body, before[0]!, around, this.inside ? 1 : 0, mood.cabin);
    this.driver?.write(body, light, this.inside ? 1 : 0, mood.cabin, this.cabin.state.reading, this.cabin.state.dials * mood.dark);
  }

  private drawShadows(encoder: GPUCommandEncoder, eye: Vec3, axes: Axes, fresh: boolean): void {
    const { mood, car, quality: q } = this;
    if (mood.dark > 0 && car.lamps > 0) this.drawBeams(encoder, fresh);
    else this.beams = [null, null];
    if (!this.lit) {
      this.boxes = [null, null, null];
      return;
    }
    const sunDir = mood.toward;
    const n = this.shadowMap.width;
    const flat = v3.norm([axes.forward[0], 0, axes.forward[2]]);
    const ground = (p: Vec3): Vec3 => [p[0], this.assets.land.ground(p[0], p[2]), p[2]];
    const slope = Math.max(sunDir[1], 0.1);
    const which: number[] = [0];
    if (fresh || !this.boxes[2]) which.push(1, 2);
    else which.push(this.frame % 4 === 1 ? 2 : 1);
    for (const i of which) {
      // Just wide enough for the car from any side, for crisp edges on the dashboard.
      if (i === 0) this.boxes[0] = sunBox(sunDir, car.position, 5, 1.9 + 4.6 * slope, 0.2, 8, 20, n);
      if (i === 1) this.boxes[1] = sunBox(sunDir, ground(v3.mad(eye, flat, 20)), 66, 26 + 66 * slope, 6, 230, 290, n);
      if (i === 2) this.boxes[2] = sunBox(sunDir, ground(v3.mad(eye, flat, 78)), 230, 50 + 230 * slope, 8, 290, 450, n);
    }
    const reach = shadeReach(q);
    // Those that throw their shadow somewhere else stay out of it.
    const wide = which.slice(1).map((i) => this.boxes[i]!);
    if (q.birches) {
      const count = this.birchShade.gather(eye, null, 0, reach.birches, 0, wide);
      if (count) sendList(this.gpu.device, this.buffers.birchShade, this.birchShade.near, count);
    }
    // The simple pines throw nearly the same shadows, and in the widest picture nobody could tell.
    this.gatherPines(this.pineShade, 'pineShade', eye, null, 0, q.pines > 60 && which.includes(1) ? q.pines : 0, reach.pines, wide);
    this.poles.gather('the sun', eye, null, 0, 60);
    this.posts.gather('the sun', eye, null, 0, 260, true);
    for (const h of this.houses) h.gather('the sun', eye, null, 0, 420, true);
    for (const h of this.standing) h.gather('the sun', eye, null, 0, 150);
    for (const i of which) {
      const box = this.boxes[i]!;
      this.writeView(1 + i, 1, eye, axes, [1, 1], box.matrix, box.matrix, box.matrix, [n, n], [0, 0]);
      this.use(1 + i, true);
      const pass = encoder.beginRenderPass({
        label: `sun shadows ${i}`, colorAttachments: [],
        depthStencilAttachment: {
          view: this.shadowMap.createView({ dimension: '2d', baseArrayLayer: i, arrayLayerCount: 1 }), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store',
        },
      });
      if (i === 0) {
        this.passes.shadeCar.begin(pass, { car: this.uniforms.get('car')!.buffer, shell: this.buffers.shell });
        // Half a dot of the shadow's own picture.
        const allowed = (0.5 * box.wide) / n;
        const shell = this.shade.within(this.car.body?.whole === false ? 0 : allowed);
        pass.setIndexBuffer(shell.index, shell.format);
        pass.drawIndexed(shell.groups[0]!);
        pass.draw(12 * 14, 4, 0, 1);
        if (this.car.parts.length > FIRST_PANEL) pass.draw(36, PANELS.length, 0, FIRST_PANEL);
        this.driver?.draw(pass, this.passes.shadeDriver, null, true, allowed);
        if (this.clods.count) {
          this.passes.shadeClods.begin(pass, { clods: this.buffers.clods });
          pass.setIndexBuffer(this.buffers.ball, 'uint32');
          pass.drawIndexed(240, this.clods.count);
        }
      } else {
        this.passes.shadeTrees.begin(pass, { trees: this.buffers.trees, colorTex: this.pics.forest, shapeTex: this.pics.forestShape });
        for (const r of this.forest.casting(box)) this.small(pass, r.count, r.first);
        if (q.birches) this.drawBirches(pass, this.passes.shadeBirches, this.birchShade, 'birchShade');
        this.drawPines(pass, this.passes.shadePines, this.pineShade, 'pineShade');
        this.posts.draw(pass, this.passes.shadeThings, 'the sun');
        for (const h of [...this.houses, ...this.standing]) h.draw(pass, this.passes.shadeThings, 'the sun');
        if (i === 1) this.poles.draw(pass, this.passes.shadeThings, 'the sun');
      }
      pass.end();
    }
  }

  /** Shadows in the light of the car's own lamps: what each lamp sees, it lights. */
  private drawBeams(encoder: GPUCommandEncoder, fresh: boolean): void {
    const { quality: q, buffers: b, passes: p } = this;
    const body = this.car.parts[0]!;
    const n = this.shadowMap.width;
    const a: Axes = { forward: along(body, [0, 0, -1]), up: along(body, [0, 1, 0]), right: along(body, [1, 0, 0]) };
    const at = this.car.position;
    if (q.birches) {
      const count = this.birchBeam.gather(at, null, 0, Math.min(q.birches, 90), 0);
      if (count) sendList(this.gpu.device, b.birchBeam, this.birchBeam.near, count);
    }
    this.gatherPines(this.pineBeam, 'pineBeam', at, a, LAMP_VIEW.tan[0], q.pines > 60 ? q.pines : 0, Math.max(q.pines, 80));
    this.poles.gather('the beams', at, a, LAMP_VIEW.tan[0], 120);
    this.posts.gather('the beams', at, a, LAMP_VIEW.tan[0], 150);
    for (const h of this.houses) h.gather('the beams', at, a, LAMP_VIEW.tan[0], 150, true);
    for (const h of this.standing) h.gather('the beams', at, a, LAMP_VIEW.tan[0], 110);
    // Where time is short the two lamps take turns.
    const both = fresh || !this.beams[0] || !this.beams[1] || n >= 2048;
    for (const i of both ? [0, 1] : [this.frame % 2]) {
      const eye = mat4.point(body, LAMPS[i]!);
      const m = lampView(eye, a, ...LAMP_VIEW.tan, LAMP_VIEW.near);
      this.beams[i] = m;
      this.writeView(11 + i, 3, eye, a, LAMP_VIEW.tan, m, m, m, [n, n], [0, 0]);
      this.use(11 + i, true);
      const pass = encoder.beginRenderPass({
        label: `lamp shadows ${i}`, colorAttachments: [],
        depthStencilAttachment: {
          view: this.shadowMap.createView({ dimension: '2d', baseArrayLayer: i + 3, arrayLayerCount: 1 }), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store',
        },
      });
      p.shadeTrees.begin(pass, { trees: b.trees, colorTex: this.pics.forest, shapeTex: this.pics.forestShape });
      for (const r of this.forest.visible(eye, a, ...LAMP_VIEW.tan, 150).trees) this.small(pass, r.count, r.first);
      if (q.birches) this.drawBirches(pass, p.shadeBirches, this.birchBeam, 'birchBeam');
      this.drawPines(pass, p.shadePines, this.pineBeam, 'pineBeam');
      this.poles.draw(pass, p.shadeThings, 'the beams');
      this.posts.draw(pass, p.shadeThings, 'the beams');
      for (const h of [...this.houses, ...this.standing]) h.draw(pass, p.shadeThings, 'the beams');
      pass.end();
    }
  }

  /** Redraws one side of the cube that the car mirrors, or all six after a jump. */
  private drawSurroundings(encoder: GPUCommandEncoder, fresh: boolean): void {
    this.cubeOld = false;
    const n = this.quality.cube;
    const eye = v3.add(this.car.position, [0, 0.9, 0]);
    const p = this.passes;
    // The underside only ever shows snow; it can wait longer.
    const order = [0, 4, 1, 5, 2, 0, 4, 1, 5, 3];
    const faces = fresh ? [0, 1, 2, 3, 4, 5] : [order[this.cubeFace++ % order.length]!];
    for (const f of faces) {
      const a = CUBE_FACES[f]!;
      const m = perspective(eye, a, 1, 1, 0.4);
      this.writeView(4 + f, 2, eye, a, [1, 1], m, m, m, [n, n], [0, 0]);
      this.use(4 + f, true);
      const pass = encoder.beginRenderPass({
        label: 'surroundings',
        colorAttachments: [
          { view: this.cube.createView({ dimension: '2d', baseArrayLayer: f, arrayLayerCount: 1, mipLevelCount: 1 }), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] },
          { view: this.cubeVelocity.createView(), loadOp: 'clear', storeOp: 'discard', clearValue: [0, 0, 0, 0] },
        ],
        depthStencilAttachment: { view: this.cubeDepth.createView(), depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'discard' },
      });
      if (f !== 2) {
        this.drawGround(pass, [p.cubeStrip, p.cubeMeet, p.cubeSquares], eye, `cube${f}`, true, a, [1, 1]);
      for (const h of this.houses) {
        h.gather(`cube${f}`, eye, a, 1, 300, true);
        h.draw(pass, p.cubeThings, `cube${f}`, this.wood());
      }
        const seen = this.forest.visible(eye, a, 1, 1, 130);
        p.cubeTrees.begin(pass, { trees: this.buffers.trees, colorTex: this.pics.forest, shapeTex: this.pics.forestShape });
        for (const r of seen.trees) this.small(pass, r.count, r.first);
        if (f !== 3) {
          p.cubeMountains.begin(pass, { points: this.buffers.mountain, normals: this.buffers.mountainNormal });
          pass.setIndexBuffer(this.buffers.mountainIndex, 'uint32');
          pass.drawIndexed(this.mountainCount);
        }
      } else {
        const seen = this.forest.visible(eye, a, 1, 1, 60);
        p.cubeTrees.begin(pass, { trees: this.buffers.trees, colorTex: this.pics.forest, shapeTex: this.pics.forestShape });
        for (const r of seen.trees) this.small(pass, r.count, r.first);
      }
      p.cubeSky.begin(pass);
      pass.draw(3);
      pass.end();
      this.pictures.shrink(encoder, this.cube, f);
    }
  }

  /** What stands behind the car, the wrong way round as in a mirror: the one inside, or with `door` the left (-1) or right one (1) outside. */
  private drawRear(encoder: GPUCommandEncoder, door: number): void {
    const { passes: p } = this;
    const rear = door ? this.door : this.rear;
    const glass = door ? { ...DOOR, at: [-door * DOOR.at[0], DOOR.at[1], DOOR.at[2]] as Vec3, look: [-door * DOOR.look[0], DOOR.look[1], DOOR.look[2]] as Vec3 } : REAR;
    this.rearOld = false;
    if (door) this.doorSide = door;
    const body = this.car.parts[0]!;
    const turn = (v: Vec3): Vec3 => v3.norm([0, 1, 2].map((i) => body[i]! * v[0] + body[4 + i]! * v[1] + body[8 + i]! * v[2]) as Vec3);
    const eye = mat4.point(body, glass.at);
    const a: Axes = { forward: turn(glass.look), right: turn([1, 0, -glass.look[0]]), up: turn([0, 1, -glass.look[1]]) };
    const [tx, ty] = [glass.tan, glass.tan / glass.wide];
    const m = perspective(eye, a, tx, ty, this.camera.near);
    this.writeView(10, 2, eye, a, [tx, ty], m, m, m, [rear.color.width, rear.color.height], [0, 0]);
    this.use(10, false);
    const pass = encoder.beginRenderPass({
      label: door ? 'mirror on the door' : 'mirror',
      colorAttachments: [
        { view: rear.color.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] },
        { view: rear.velocity.createView(), loadOp: 'clear', storeOp: 'discard', clearValue: [0, 0, 0, 0] },
      ],
      depthStencilAttachment: { view: rear.depth.createView(), depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'discard' },
    });
    // It hangs in the middle of what it shows: that has to be the real thing.
    if (!door) {
      this.cabin.draw(pass, p.cabin, this.noPicture, { detail: false, mirror: true });
      this.driver?.draw(pass, p.driver, this.cabin.pictures[1]!, false, 0);
    }
    p.car.begin(pass, { ...this.carResources(), doorTex: this.noPicture });
    const shape = this.carShape();
    pass.setIndexBuffer(shape.index, 'uint32');
    pass.drawIndexed(shape.groups[0]!);
    this.drawAround(pass, eye, a, [tx, ty], 'rear', this.pineRear, 'pineRear');
    pass.end();
  }

  /** Land, trees, lamps and sky for a picture that only shows up in a mirror. */
  private drawAround(pass: GPURenderPassEncoder, eye: Vec3, a: Axes, [tx, ty]: [number, number], tag: string, pines: Pines, list: 'pineRear' | 'pineLake'): void {
    const { passes: p, buffers: b } = this;
    this.drawGround(pass, [p.cubeStrip, p.cubeMeet, p.cubeSquares], eye, tag, true, a, [tx, ty]);
    this.posts.gather(tag, eye, a, tx, 200, true);
    this.posts.draw(pass, p.cubeThings, tag, this.wood());
    for (const h of this.houses) {
      h.gather(tag, eye, a, tx, 400, true);
      h.draw(pass, p.cubeThings, tag, this.wood());
    }
    p.cubeCables.begin(pass, { posts: b.posts });
    pass.draw(CABLE_CORNERS, this.postCount);
    const seen = this.forest.visible(eye, a, tx, ty, 200);
    p.cubeTrees.begin(pass, { trees: b.trees, colorTex: this.pics.forest, shapeTex: this.pics.forestShape });
    for (const r of seen.trees) this.small(pass, r.count, r.first);
    p.cubeStands.begin(pass, { trees: b.stands, colorTex: this.pics.stand, shapeTex: this.pics.standShape });
    for (const r of seen.stands) this.small(pass, r.count, r.first);
    this.gatherPines(pines, list, eye, a, tx, 0, 130);
    this.drawPines(pass, p.cubePines, pines, list);
    p.cubeMountains.begin(pass, { points: b.mountain, normals: b.mountainNormal });
    pass.setIndexBuffer(b.mountainIndex, 'uint32');
    pass.drawIndexed(this.mountainCount);
    p.cubeSky.begin(pass);
    pass.draw(3);
  }

  /** Whether bare ice may be in the picture. */
  private seesLake(eye: Vec3, a: Axes, tan: number): boolean {
    const { land } = this.assets;
    if (!this.lake || eye[1] < 0.15 || land.shore(eye[0], eye[2]) > 160) return false;
    for (const far of [0, 6, 16, 40, 90, 170])
      for (const side of [-1, -0.5, 0, 0.5, 1])
        if (land.shore(eye[0] + (a.forward[0] + a.right[0] * side * tan) * far, eye[2] + (a.forward[2] + a.right[2] * side * tan) * far) < -4) return true;
    return false;
  }

  /** What the ice of the lake mirrors: everything once more, seen from as far below the ice as the lens is above it. */
  private drawLake(encoder: GPUCommandEncoder, eye: Vec3, axes: Axes, tan: [number, number]): void {
    const { lake } = this;
    const under = (v: Vec3): Vec3 => [v[0], -v[1], v[2]];
    const from = under(eye);
    // Upside down as well: mirrored only, every triangle would show its back.
    const a: Axes = { forward: under(axes.forward), right: under(axes.right), up: v3.scale(under(axes.up), -1) };
    const m = perspective(from, a, tan[0], tan[1], this.camera.near);
    this.writeView(13, 4, from, a, tan, m, m, m, [lake!.color.width, lake!.color.height], [0, 0]);
    this.use(13, false);
    const pass = encoder.beginRenderPass({
      label: 'lake',
      colorAttachments: [
        { view: lake!.color.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] },
        { view: lake!.velocity.createView(), loadOp: 'clear', storeOp: 'discard', clearValue: [0, 0, 0, 0] },
      ],
      depthStencilAttachment: { view: lake!.depth.createView(), depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'store' },
    });
    this.drawCar(pass, true);
    this.drawAround(pass, from, a, tan, 'lake', this.pineLake, 'pineLake');
    this.drawPanes(pass);
    pass.end();
  }

  /**
   * Only a car with dents needs all its triangles. There is no lighter version than that for far away: paint mirrors what is
   * around it, and shows every facing that is not quite the real one.
   */
  private carShape(): { index: GPUBuffer; groups: number[] } {
    const { car } = this.assets;
    const bent = this.car.body?.whole === false || !car.plain;
    return bent ? { index: this.buffers.carIndex, groups: car.groups } : { index: this.buffers.carPlain, groups: car.plain!.groups };
  }

  /** Tells for a picture of that many dots how light the shapes in it may be. */
  private weigh(eye: Vec3, tan: [number, number], high: number): void {
    const dot = (UNSEEN * 2 * tan[1]) / high / Math.hypot(1, ...tan);
    const { lo, size } = this.assets.car;
    const car = dot * fromBox(eye, this.car.parts[0]!, lo, size);
    // Whoever stands walks about and holds things out.
    const { driver } = this;
    this.allowed = { car, driver: driver?.pose === 'standing' ? dot * Math.max(0, v3.dist(eye, driver.spot) - 2.5) : car };
  }

  private carResources(): Resources {
    return { car: this.uniforms.get('car')!.buffer, squares: this.buffers.cap, verts: this.buffers.carVerts, colorTex: this.carPics[0], shineTex: this.carPics[1], wearTex: this.carPics[2], doorTex: this.door.color };
  }

  private drawGround(pass: GPURenderPassEncoder, [strip, meet, squares]: [Raster, Raster, Raster], eye: Vec3, tag: string, coarse: boolean, axes: Axes, tan: [number, number]): void {
    const { land } = this.assets;
    const q = this.quality;
    const { car } = this;
    const beside = Math.hypot(car.position[0] - eye[0], car.position[2] - eye[2]) < 16;
    const [cx, , cz] = beside ? car.position : eye;
    this.here = land.roads.nearest(cx, cz);
    const away = Math.abs(this.here?.d ?? 99);
    const trackTex = this.tracks.texture;
    const fine = q.finest === 0 ? 0.25 : q.finest === 1 ? 0.5 : 1;
    const looks = coarse ? COARSE : [{ until: 25, step: fine, across: fine === 0.25 ? 113 : 57, sink: 0 }, ...AFAR];
    const longest = Math.max(...land.roads.list.map((r) => r.count));
    // Around the car a finer piece takes the place of the strip, so that wheels leave ruts with real walls. Not where roads
    // meet: a net lies there instead.
    const here = this.here;
    const [long, wide] = [7, 3.5];
    let around: { road: number; middle: [number, number] } | null = null;
    if (!coarse && q.finest < 2 && beside && here && away < 12) {
      const road = land.roads.list.indexOf(here.road);
      const back = car.parts[0]!;
      const i = here.index;
      const s0 = here.s / here.road.step;
      // Most of it lies behind the car.
      const m = Math.round((s0 + 2 * Math.sign(back[8]! * here.road.tx[i]! + back[10]! * here.road.tz[i]!)) / fine) * fine;
      const free = (s: number) => s > 0 && s < here.road.count - 1 && !this.pieces.covered(road, s);
      if (free(m - long - 1) && free(m) && free(m + long + 1)) around = { road, middle: [m, clamp(Math.round(here.d / fine) * fine, wide - 14, 14 - wide)] };
    }
    let last = '';
    let closeOnes = 0;
    for (const { road, look, from, to } of this.pieces.gather([cx, cz], eye, axes, tan, looks)) {
      const { step, across, sink } = looks[look]!;
      // Close to the eye rows are too many to number them from the beginning of the road.
      const close = step < 2;
      const start = close ? from * BLOCK : 0;
      const name = `${tag} ${road} ${look}${close ? ` ${from}` : ''}`;
      if (name !== last) {
        const params = this.uniform(close ? `${tag} close ${closeOnes++}` : name, [...(around && look === 0 && road === around.road ? [...around.middle, long, wide] : [0, 0, 0, 0]), start, step, across, sink, this.roadStarts[road]!, land.roads.list[road]!.count, +close, 0]);
        strip.begin(pass, { road: this.buffers.road, trackTex, params });
        last = name;
      }
      const { buffer, perRow } = this.stripIndex(across, close ? 12 * (BLOCK / step) + 1 : Math.ceil(longest / (across > 17 ? 2 : across > 9 ? 4 : 8)) + BLOCK);
      pass.setIndexBuffer(buffer, 'uint32');
      pass.drawIndexed(((close ? Math.min(to - from, 12) : to - from) * BLOCK * perRow) / step, 1, close ? 0 : (from * BLOCK * perRow) / step);
    }
    if (around) {
      const { road, middle } = around;
      const thin = fine / 4;
      const [rows, across] = [(2 * long) / thin + 1, (2 * wide) / thin + 1];
      strip.begin(pass, { road: this.buffers.road, trackTex, params: this.uniform(`${tag} ruts`, [...middle, 0, wide, middle[0] - long, thin, across, 0, this.roadStarts[road]!, land.roads.list[road]!.count, 1, 0]) });
      const { buffer, perRow } = this.stripIndex(across, rows);
      pass.setIndexBuffer(buffer, 'uint32');
      pass.drawIndexed((rows - 1) * perRow);
    }
    this.nets.forEach((net, i) => {
      const v = v3.sub(net.at, eye);
      const far = Math.hypot(v[0], v[2]) - net.size * 0.5;
      if (far > 1500 || !inSight(v, axes, tan, net.size)) return;
      const detail = clamp((far < 30 ? 0 : far < 90 ? 1 : far < 260 ? 2 : 3) + (coarse ? 2 : q.finest > 1 ? 1 : 0), 0, 3);
      const params = net.params.slice();
      params[6] = NET_STEPS[detail]!;
      params[7] = detail * 0.01;
      meet.begin(pass, { net: this.buffers.net, trackTex, params: this.uniform(`${tag} net ${i}`, params) });
      pass.setIndexBuffer(this.buffers.netIndex, 'uint16');
      const [first, count] = this.netRanges[detail]!;
      pass.drawIndexed(count, 1, first);
    });
    const base = { road: this.buffers.road, trackTex };
    // Squares: each level twice as coarse as the one inside it. Those hidden under the road strip are skipped.
    let level = coarse ? 3 : q.finest < 2 && beside ? q.finest - 2 : q.finest;
    while (!coarse && level < 3 && away + 34 * 0.25 * 2 ** level < 10.5) level++;
    const first = level;
    let inner: [number, number] = [0, 0];
    for (; level < 9; level++) {
      const sp = 0.25 * 2 ** level;
      const at: [number, number] = [Math.round(cx / (2 * sp)) * 2 * sp, Math.round(cz / (2 * sp)) * 2 * sp];
      const range = level === first ? this.squareRanges[0]!
        : this.squareRanges[1 + (Math.round((inner[1] - at[1]) / sp) + 1) * 3 + Math.round((inner[0] - at[0]) / sp) + 1]!;
      squares.begin(pass, { ...base, params: this.uniform(`${tag} square ${level}`, [at[0], at[1], sp, 0, 0, 0, 0, 0, 0, 0, 0, 0]) });
      pass.setIndexBuffer(this.buffers.squareIndex, 'uint32');
      pass.drawIndexed(range[1], 1, range[0]);
      inner = at;
    }
  }

  private drawMain(encoder: GPUCommandEncoder, eye: Vec3, axes: Axes, tan: [number, number]): void {
    const { targets: t, passes: p, buffers: b, pics } = this;
    const { device } = this.gpu;
    const q = this.quality;
    const seen = this.forest.visible(eye, axes, tan[0], tan[1], q.treeReach);
    const near = this.forest.gather(eye, axes, tan[0], tan[1], q.nearTrees);
    if (near) sendList(device, b.near, this.forest.near, near);
    const pass = encoder.beginRenderPass({
      label: 'outdoor',
      colorAttachments: [
        { view: t.get('color').createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] },
        { view: t.get('velocity').createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] },
      ],
      depthStencilAttachment: { view: t.get('depth').createView(), depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'store' },
    });
    // From a seat the dashboard hides half of the picture: drawing it first saves the rest the work.
    if (this.inside) this.cabin.draw(pass, p.cabin, this.rear.color, { detail: true });
    if (!this.inside || (this.driver?.pose === 'sitting' && (this.visiting || !this.cabin.state.bare))) this.driver?.draw(pass, p.driver, this.cabin.pictures[1]!, !this.inside || this.visiting, this.allowed.driver);
    this.drawCar(pass, !this.inside);
    this.drawGround(pass, [p.strip, p.meet, p.squares], eye, 'main', false, axes, tan);
    if (near) {
      p.branches.begin(pass, { trees: b.trees, colorTex: pics.branch, shapeTex: pics.branchShape, verts: b.branches, near: b.near });
      pass.setIndexBuffer(b.branchIndex, 'uint32');
      this.forest.nearRuns.forEach((r, i) => {
        const [first, count] = this.branchRanges[i]!;
        if (r.count) pass.drawIndexed(count, r.count, first, 0, r.first);
      });
    }
    if (q.birches) {
      const count = this.birches.gather(eye, axes, tan[0], q.birches, q.twigs);
      if (count) sendList(device, b.birchNear, this.birches.near, count);
      this.drawBirches(pass, p.birches, this.birches, 'birchNear');
    }
    this.gatherPines(this.pines, 'pineNear', eye, axes, tan[0], q.pines, PINES_END);
    this.drawPines(pass, p.pines, this.pines, 'pineNear');
    this.drawLitter(pass, eye);
    if (this.clods.count) {
      p.clods.begin(pass, { clods: b.clods });
      pass.setIndexBuffer(b.ball, 'uint32');
      pass.drawIndexed(240, this.clods.count);
    }
    for (const things of [this.poles, this.posts, ...this.houses, ...this.standing]) {
      things.gather('the lens', eye, axes, tan[0]);
      things.draw(pass, p.things, 'the lens', this.wood());
    }
    p.cables.begin(pass, { posts: b.posts });
    pass.draw(CABLE_CORNERS, this.postCount);
    const runs = (r: Run[]) => r.forEach((x) => this.small(pass, x.count, x.first));
    p.trees.begin(pass, { trees: b.trees, colorTex: pics.forest, shapeTex: pics.forestShape });
    runs(seen.trees);
    p.stands.begin(pass, { trees: b.stands, colorTex: pics.stand, shapeTex: pics.standShape });
    runs(seen.stands);
    p.mountains.begin(pass, { points: b.mountain, normals: b.mountainNormal });
    pass.setIndexBuffer(b.mountainIndex, 'uint32');
    pass.drawIndexed(this.mountainCount);
    p.sky.begin(pass);
    pass.draw(3);
    if (!this.inside) this.drawPanes(pass);
    pass.end();
  }

  /** The car with the snow lying on it; `whole` adds what a lens in it would not see: wheels, grille and the cabin through the glass. */
  private drawCar(pass: GPURenderPassEncoder, whole: boolean): void {
    const { passes: p, buffers: b } = this;
    const car = this.carResources();
    const { index, groups: g } = this.carShape();
    const { blanket } = this.car;
    if (blanket && blanket.litres > 0) {
      // First, so that the paint below it need not be worked out.
      p.cap.begin(pass, { car: car['car']!, squares: b.cap });
      pass.setIndexBuffer(b.capIndex, 'uint32');
      pass.drawIndexed(blanket.quads.length);
    }
    p.car.begin(pass, car);
    pass.setIndexBuffer(index, 'uint32');
    pass.drawIndexed(g[0]!);
    if (!whole) return;
    // The grooves are not a centimetre deep: from further away the picture of them does as well.
    const near = this.quality.rays > 12 && 0.0087 * UNSEEN > 1.1 * this.allowed.car;
    if (near && this.assets.car.wheels) {
      pass.setIndexBuffer(b.wheelIndex, 'uint32');
      pass.drawIndexed(b.wheelIndex.size / 4, 2);
      pass.setIndexBuffer(index, 'uint32');
    } else pass.drawIndexed(g[3]! + g[4]!, 2, g[0]! + g[1]! + g[2]!);
    p.grille.begin(pass, car);
    pass.drawIndexed(g[5]!, 1, g[0]! + g[1]! + g[2]! + g[3]! + g[4]!);
    this.cabin.draw(pass, p.cabin, this.noPicture, { detail: false, allowed: this.allowed.car });
  }

  /** Windows and lamp glasses, over everything behind them. */
  private drawPanes(pass: GPURenderPassEncoder): void {
    const { index, groups: g } = this.carShape();
    this.passes.glass.begin(pass, this.carResources());
    pass.setIndexBuffer(index, 'uint32');
    pass.drawIndexed(g[6]!, 1, g.slice(0, 6).reduce((x, y) => x + y, 0));
  }

  private wood() {
    return { woodTex: this.pics.wood, woodShape: this.pics.woodShape };
  }

  private drawBirches(pass: GPURenderPassEncoder, raster: Raster, which: Birches, near: 'birchNear' | 'birchShade' | 'birchBeam'): void {
    const b = this.buffers;
    const reach = this.quality.birches;
    which.runs.forEach((r, i) => {
      if (!r.count) return;
      const kind = i >> 1;
      const [first, all] = this.birchRanges[kind]!;
      const pieces = i & 1 ? Math.ceil(all * 0.4) : all;
      raster.begin(pass, { plants: b.birches, pieces: b.birchPieces, near: b[near], params: this.uniform(`birch ${i}`, [first, pieces, reach, i & 1 ? 1.7 : 1.15]) });
      pass.setIndexBuffer(b.squares, 'uint32');
      pass.drawIndexed(pieces * 6, r.count, 0, 0, r.first);
    });
  }

  private gatherPines(which: Pines, name: 'pineNear' | 'pineShade' | 'pineRear' | 'pineLake' | 'pineBeam', eye: Vec3, axes: Axes | null, tanX: number, close: number, reach = close, boxes?: readonly SunBox[]): void {
    const count = which.gather(eye, axes, tanX, close, reach, boxes);
    if (count) sendList(this.gpu.device, this.buffers[name], which.near, count);
  }
  private drawPines(pass: GPURenderPassEncoder, raster: Raster, which: Pines, near: 'pineNear' | 'pineShade' | 'pineRear' | 'pineLake' | 'pineBeam'): void {
    const { buffers: b, pics } = this;
    if (!which.runs.some((r) => r.count)) return;
    raster.begin(pass, { trees: b.pines, colorTex: pics.branch, shapeTex: pics.branchShape, verts: b.pineVerts, near: b[near], barkTex: pics.bark, barkShape: pics.barkShape });
    pass.setIndexBuffer(b.pineIndex, 'uint32');
    which.runs.forEach((r, i) => {
      const [first, count] = this.pineRanges[i]!;
      if (r.count) pass.drawIndexed(count, r.count, first, 0, r.first);
    });
  }

  /** Lumps of snow and dry grass along the pieces of road around the eye. */
  private drawLitter(pass: GPURenderPassEncoder, eye: Vec3): void {
    const { quality: q, passes: p, buffers: b } = this;
    const { roads } = this.assets.land;
    for (const { road, s } of roads.around(eye[0], eye[2], 45)) this.scatter(pass, roads.list.indexOf(road), Math.round(s / road.step), p, q, b);
  }
  private scatter(pass: GPURenderPassEncoder, road: number, i: number, p: ReturnType<Outdoor['compile']>, q: OutdoorQuality, b: Outdoor['buffers']): void {
    const { count } = this.assets.land.roads.list[road]!;
    const things = (raster: Raster, name: string, each: number, reach: number, corners: 'ball' | 'tuft') => {
      if (!each) return;
      const first = Math.floor((i - reach) * each);
      raster.begin(pass, { params: this.uniform(`${name} ${road}`, [first, each, reach, i, this.roadStarts[road]!, count, 0, 0]), road: b.road });
      pass.setIndexBuffer(b[corners], 'uint32');
      pass.drawIndexed(b[corners].size / 4, Math.ceil(2 * reach * each));
    };
    things(p.lumps, 'lumps', q.lumps, q.lumpReach, 'ball');
    things(p.grass, 'grass', q.grass, q.grassReach, 'tuft');
  }

  /** Where on the screen the vapour is, and what else is to be known about it; null if none of it can be seen. */
  private fumeSheet(m: Mat4, name: 'fume' | 'steam'): GPUBuffer | null {
    const fume = this[name];
    if (!fume.live) return null;
    const sheet = [1, 1, -1, -1];
    for (let i = 0; i < 8; i++) {
      const [x, y, z] = [0, 1, 2].map((a) => ((i >> a) & 1 ? fume.hi : fume.lo)[a]!) as Vec3;
      const [px, py, , w] = [0, 1, 2, 3].map((r) => m[r]! * x + m[4 + r]! * y + m[8 + r]! * z + m[12 + r]!) as [number, number, number, number];
      // Partly behind the lens it may be anywhere.
      if (w < 0.1) {
        sheet.splice(0, 4, -1, -1, 1, 1);
        break;
      }
      sheet[0] = Math.max(Math.min(sheet[0]!, px / w), -1);
      sheet[1] = Math.max(Math.min(sheet[1]!, py / w), -1);
      sheet[2] = Math.min(Math.max(sheet[2]!, px / w), 1);
      sheet[3] = Math.min(Math.max(sheet[3]!, py / w), 1);
    }
    if (sheet[0]! >= sheet[2]! || sheet[1]! >= sheet[3]!) return null;
    const { lamps } = this.powder;
    this.gpu.device.queue.writeBuffer(this.buffers[name === 'fume' ? 'knots' : 'steam'], 0, fume.data, 0, fume.count * NUMBERS);
    return this.uniform(name, [...sheet, ...lamps.at, lamps.glow, fume.count, fume.soot, 0, 0, 0, 0, 0, 0]);
  }

  private drawAir(encoder: GPUCommandEncoder, dt: number, eye: Vec3): void {
    const { targets: t, passes: p, buffers: b, mood, quality: q } = this;
    const { device } = this.gpu;
    const beams = mood.scatter > 0 && this.car.lamps > 0;
    const { land } = this.assets;
    const floor = (x: number, z: number) => land.ground(x, z) + 0.05;
    this.powder.step(dt, v3.scale(this.wind, 0.6), eye, floor, this.obstacle().own);
    const air = q.mirrorSteps > 0 || q.cornerTaps > 0 || (q.shafts > 0 && this.lit) || beams || (q.mist > 0 && mood.mist.much > 0);
    const puffs = Math.min(this.powder.count, q.puffs);
    const depthTex = t.get('depth');
    const cloud = this.plume.live ? this.plume : null;
    const fume = this.fumeSheet(this.prevViewProj, 'fume');
    const steam = this.fumeSheet(this.prevViewProj, 'steam');
    // The finest billow of the snow cloud is a hand wide and more. Where everything else in the air is looked at for every dot,
    // the cloud still needs only every other one; the vapour, a thin stream at the pipe, does need them all.
    const wide = q.air === 1 ? cloud : null;
    const look = (pass: GPURenderPassEncoder, c: Plume) => {
      p.plume.begin(pass, { plume: c.params, airTex: c.now, smp: this.around, noiseTex: this.eddies, lightTex: c.light, depthTex, hullTex: this.hullTex, roofs: c.roofs });
      pass.draw(3);
    };
    if (wide) {
      const pass = encoder.beginRenderPass({
        label: 'snow cloud', colorAttachments: [{ view: t.get('cloud').createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }],
      });
      look(pass, wide);
      pass.end();
    }
    if (air || puffs || cloud || fume || steam || mood.street[0] > 0) {
      const pass = encoder.beginRenderPass({
        label: 'air', colorAttachments: [{ view: t.get('air').createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }],
      });
      if (air) {
        p.air.begin(pass, { depthTex, colorTex: t.get('color'), ...(this.lake ? { lakeTex: this.lake.color, lakeDepth: this.lake.depth } : {}),
          ...(q.mist ? { mist: this.uniform('mist', [...this.drift, mood.mist.much, mood.mist.high]), eddies: this.eddies, around: this.around } : {}) });
        pass.draw(3);
      }
      if (mood.street[0] > 0) {
        p.halo.begin(pass, { posts: b.posts, depthTex });
        this.small(pass, this.postCount);
      }
      if (puffs) {
        device.queue.writeBuffer(b.puffs, 0, this.powder.data, (this.powder.count - puffs) * 12, puffs * 12);
        p.spray.begin(pass, { puffs: b.puffs, depthTex });
        this.small(pass, puffs);
      }
      if (wide) {
        p.joinWide!.begin(pass, { depthTex, airTex: t.get('cloud') });
        pass.draw(3);
      } else if (cloud) look(pass, cloud);
      for (const [f, knots] of [[steam, b.steam], [fume, b.knots]] as const) {
        if (!f) continue;
        p.fume.begin(pass, { fume: f, knots, noiseTex: this.eddies, smp: this.around, depthTex });
        pass.draw(6);
      }
      pass.end();
    }
    if (!air && !puffs && !cloud && !fume && !steam && mood.street[0] <= 0) return;
    const pass = encoder.beginRenderPass({
      label: 'air join',
      colorAttachments: [{ view: t.get('color').createView(), loadOp: 'load', storeOp: 'store' }],
      depthStencilAttachment: { view: depthTex.createView(), depthReadOnly: true },
    });
    const how = (!air && mood.street[0] <= 0 && p.joinClouds) || p.join;
    how.begin(pass, { depthTex, airTex: t.get('air') });
    pass.draw(3);
    pass.end();
  }

  private finish(encoder: GPUCommandEncoder, screen: GPUTextureView, aspect: number, tan: [number, number], dt: number): void {
    const { targets: t, passes: p, film: f, quality: q } = this;
    const run = (pass: Compute, name: string, res: Resources) => {
      const [x, y] = t.size(name);
      pass.run(encoder, { ...res, dst: t.get(name) }, Math.ceil(x / 8), Math.ceil(y / 8));
    };
    run(p.taa, 'taa', { cur: t.get('color'), hist: t.prev('taa'), depthTex: t.get('depth'), velocityTex: t.get('velocity') });
    const shutter = q.blurTaps > 0 ? Math.min(this.shutter, 1 / 90 / dt) : 0;
    run(p.blur, 'blur', { src: t.get('taa'), velocityTex: t.get('velocity'), depthTex: t.get('depth'), params: this.uniform('blur', [shutter, 0.05, 0, 0]) });
    const picture = t.get('blur');
    if (this.mood.snowing > 0 || this.dust > 0.02 || this.grains.flying) this.drawFlakes(encoder, tan, dt);
    if (this.lit && !this.mood.moonlit && this.glare > 0) this.drawFlare(encoder);
    if (this.inside) this.drawWindows(encoder);
    if (this.glare > 0 && (this.mood.street[0] > 0 || (this.car.lamps > 0 && !this.inside))) this.drawStars(encoder);
    const smp = this.sampler;
    run(p.bloomFirst, 'down0', { src: picture, smp });
    for (let i = 1; i < 6; i++) run(p.bloomDown, `down${i}`, { src: t.get(`down${i - 1}`), smp });
    for (let i = 4; i >= 0; i--) run(p.bloomUp, `up${i}`, { src: t.get(i === 4 ? 'down5' : `up${i + 1}`), base: t.get(`down${i}`), smp });
    const bloomTex = t.get('up0');
    // Used to the dark within a second or two, to brightness sooner.
    const ease = dt > 0 ? 1 - Math.exp(-dt / 0.7) : this.frame === 0 ? 1 : 0;
    p.adapt.run(encoder, { params: this.uniform('adapt', [ease, 0, 0, 0]), src: t.get('down4'), seen: this.eyes }, 1, 1);
    p.film.draw(encoder, screen, {
      params: this.uniform('film', [
        2 ** (this.mood.exposure + this.exposure), f.bloom, f.grain * (1 + 0.7 * this.mood.dark), f.vignette, this.frame % 1024, aspect, 0, f.sharpen, f.saturation, f.contrast, f.fringe, tan[1], f.punch, 0, 0, 0,
      ]),
      src: picture, bloomTex, refined: picture, refinedBloom: bloomTex, smp, seen: this.eyes, eyes: this.uniform('eye', [this.mood.usual, ...this.adapting]),
    });
  }

  /** Two triangles for each of `count` small things. They share two corners, which then have to be worked out only once. */
  private small(pass: GPURenderPassEncoder, count: number, first = 0): void {
    pass.setIndexBuffer(this.buffers.squares, 'uint32');
    pass.drawIndexed(6, count, 0, 0, first);
  }

  /** Falling snow goes in last: smoothing over frames would take such small, quick things for noise. */
  private drawFlakes(encoder: GPUCommandEncoder, tan: [number, number], dt: number): void {
    const { targets: t, wind } = this;
    const eye = this.camera.position;
    const before = this.eyeBefore ?? eye;
    const v = [0, 1, 2].map((i) => (dt > 0 ? clamp((eye[i]! - before[i]!) / dt, -80, 80) : 0));
    const [, h] = t.size('blur');
    const depthTex = t.get('depth');
    const hull = { hullTex: this.hullTex, smp: this.around };
    const box = (name: string, side: number, much: number, slow = 1) =>
      this.uniform(name, [...v3.scale(wind, slow), 1 / 80, ...v, 0, side, much, tan[1] / (h / 2), 1 / h, ...v3.scale(this.carried, slow), 0]);
    const pass = encoder.beginRenderPass({
      label: 'snowfall', colorAttachments: [{ view: t.get('blur').createView(), loadOp: 'load', storeOp: 'store' }],
    });
    const { flakes, farFlakes, dust, grain } = this.passes;
    const { flakes: many } = this.quality;
    if (this.mood.snowing > 0) {
      farFlakes.begin(pass, { params: box('far flakes', FLAKES * WIDER, 1), depthTex, ...hull });
      this.small(pass, Math.round(many * 1.2 * this.mood.snowing));
      flakes.begin(pass, { params: box('flakes', FLAKES, 1), depthTex, ...hull });
      this.small(pass, Math.round(many * this.mood.snowing));
    }
    if (this.dust > 0.02) {
      dust.begin(pass, { params: box('ice crystals', FLAKES * 0.6, this.dust), depthTex, ...hull });
      this.small(pass, Math.round(many * 0.8));
    }
    if (this.grains.flying) {
      const { plume } = this;
      grain.begin(pass, { params: box('grains', plume.live ? 1 : 0, 1), depthTex, grains: this.grains.buffer, plume: plume.params, lightTex: plume.light, smp: this.around });
      for (const r of this.grains.alive) this.small(pass, r.count, r.first);
    }
    pass.end();
  }

  /** The sun shining into the lens. Skipped while the sun is behind the camera. */
  private drawFlare(encoder: GPUCommandEncoder): void {
    const { targets: t } = this;
    if (v3.dot(this.camera.basis().forward, this.mood.toward) < 0.2) return;
    const pass = encoder.beginRenderPass({
      label: 'flare', colorAttachments: [{ view: t.get('blur').createView(), loadOp: 'load', storeOp: 'store' }],
    });
    pass.setBlendConstant([this.glare, this.glare, this.glare, 1]);
    this.passes.flare.begin(pass, { depthTex: t.get('depth'), film: this.uniform('film camera', [this.filmic, 0, 0, 0]) });
    pass.draw(6, this.filmic > 0 ? 6 : 1);
    pass.end();
  }

  /** How strong rays, streak and spots are, 0..1. */
  private get filmic(): number {
    return Math.min(1, Math.max(0, this.glare - 1));
  }

  /** Street lamps and the car's own lamps shining into the lens and into the dirt on the windscreen. */
  private drawStars(encoder: GPUCommandEncoder): void {
    const { targets: t } = this;
    const pass = encoder.beginRenderPass({
      label: 'lamps in the lens', colorAttachments: [{ view: t.get('blur').createView(), loadOp: 'load', storeOp: 'store' }],
    });
    pass.setBlendConstant([this.glare, this.glare, this.glare, 1]);
    const { car, postCount: posts } = this;
    const own = car.lamps > 0 && !this.inside;
    this.passes.star.begin(pass, {
      posts: this.buffers.posts, depthTex: t.get('depth'),
      own: this.uniform('own lamps', [...GLARE.flatMap((p, i) => [...mat4.point(car.parts[0]!, p), lampsLeft(car)[i < 2 ? 0 : 1]]), ...LAMP_LIGHT.map((c) => c * car.lamps), posts, this.filmic, 0, 0, 0]),
    });
    const first = this.mood.street[0] > 0 ? 0 : posts;
    if (own || !first) pass.draw(6, posts - first + (own ? GLARE.length : 0), 0, first);
    pass.end();
  }

  /** Dirt, frost and flakes on the glass, seen from a seat. They keep still while the world smears past, so they go in after it. */
  private drawWindows(encoder: GPUCommandEncoder): void {
    const { targets: t, buffers: b, mood, car } = this;
    const { lo, size } = this.assets.car;
    const { index, groups: g } = this.carShape();
    const { model, state } = this.cabin;
    const pass = encoder.beginRenderPass({
      label: 'windows', colorAttachments: [{ view: t.get('blur').createView(), loadOp: 'load', storeOp: 'store' }],
    });
    const w = state.wipers;
    this.passes.pane.begin(pass, {
      pane: this.uniform('pane', [
        ...car.parts[0]!, ...lo, 0, ...size, 0, ...model.pivots['wiperL']![0], 0, ...model.pivots['wiperR']![0], 0,
        w.now, w.every, w.stroke, WIDEST, mood.snowing, 0.12 + 1.0 * car.murk, 0.6, car.speed, car.frost, car.wiped, 0, 0, ...cracksOf(car),
      ]),
      verts: b.carVerts, depthTex: t.get('depth'),
    });
    pass.setIndexBuffer(index, 'uint32');
    pass.drawIndexed(g[6]!, 1, g.slice(0, 6).reduce((x, y) => x + y, 0));
    pass.end();
  }

  destroy(): void {
    this.targets.destroy();
    this.gpu.device.destroy();
  }
}

/** Body and wheels, then the panels, which move with the body until something has come loose. */
const allParts = (parts: readonly Mat4[]): number[] => Array.from({ length: FIRST_PANEL + PANELS.length }, (_, i) => [...(parts[i] ?? parts[0]!)]).flat();
/** The web in the windscreen, in metres on the pane, as cracked.wgsl reads it. */
const cracksOf = (car: CarState): number[] =>
  [0, 1, 2].flatMap((i) => {
    const c = car.body?.cracks[i];
    return c ? [c.at[0], (c.at[1] - 0.895) * 0.529 + (c.at[2] + 0.862) * 0.849, c.far, i + 1 + Math.abs(c.at[0])] : [0, 0, 0, 0];
  });
/** What a crash has left of the light of its lamps, left and right. */
const lampsLeft = (car: CarState): [number, number] => car.body?.lamps ?? [1, 1];

/** A direction of the car as the world sees it. */
function along(body: Mat4, [x, y, z]: Vec3): Vec3 {
  return v3.norm([0, 1, 2].map((i) => body[i]! * x + body[4 + i]! * y + body[8 + i]! * z) as Vec3);
}

function ringNormals(p: Float32Array, around: number, out: number): Float32Array<ArrayBuffer> {
  const n = new Float32Array(p.length);
  const w = around + 1;
  const at = (i: number, j: number): Vec3 => {
    const o = (clamp(j, 0, out - 1) * w + ((i + around) % around)) * 4;
    return [p[o]!, p[o + 1]!, p[o + 2]!];
  };
  for (let j = 0; j < out; j++)
    for (let i = 0; i <= around; i++) {
      const a = v3.sub(at(i + 1, j), at(i - 1, j));
      const b = v3.sub(at(i, j + 1), at(i, j - 1));
      let c = v3.norm(v3.cross(a, b));
      if (c[1] < 0) c = v3.scale(c, -1);
      n.set(c, (j * w + i) * 4);
    }
  return n;
}
