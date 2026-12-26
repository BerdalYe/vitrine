import { LEVELS, type Level } from '../render/quality';
import { PINES_END } from './pine';

/** What each level spends outdoors. */
export interface OutdoorQuality {
  maxPixelRatio: number;
  maxPixels: number;
  scale: number;
  minScale: number;
  /** With time to spare, more than one dot is drawn for each on the screen, up to this. */
  maxScale?: number;
  shadowSize: number;
  shadowTaps: number;
  /** Trees nearer than this, metres, are drawn branch by branch. */
  nearTrees: number;
  /** Single trees reach this far; strips of forest take over beyond. */
  treeReach: number;
  /** Steps through the haze for sun shafts; 0 leaves them out. */
  shafts: number;
  /** Steps through the banks of mist; 0 leaves only even haze. */
  mist: number;
  /** Steps through the light of the car's own lamps in the air. */
  beams: number;
  /** Steps along each ray that ice mirrors; 0 leaves it to the blurry surroundings. */
  mirrorSteps: number;
  /** Samples for the shade in corners; 0 leaves it out. */
  cornerTaps: number;
  puffs: number;
  flakes: number;
  /** Single grains of snow that the wheels throw up, worked out on the graphics chip. */
  grains: number;
  /** Cells along each side of the block of air that carries snow dust around the car, and steps of a look through it. */
  cloud: number;
  rays: number;
  /** Width of the painted sky, all the way round. */
  sky: number;
  /** Steps up through the northern lights. */
  aurora: number;
  /** Side of the reflection cube. */
  cube: number;
  /** Width of the picture in the inside mirror. */
  rear: number;
  /** Width of the picture of what the ice of the lake mirrors; 0 leaves it to what is on screen anyway. */
  lake: number;
  blurTaps: number;
  /** Finest square of ground around the car: 0 = 25 cm, each step doubles it. */
  finest: number;
  trackSize: number;
  /** How many times a picture is looked at along the slope of what it lies on: keeps the road sharp far ahead. */
  slant: number;
  /** Steps along the ray through small dents in the snow, and again towards the sun; 0 leaves the snow flat between its corners. */
  relief: number;
  /** Size of the picture of the air, corners and mirrored ice, as a share of the rendered one. */
  air: number;
  /** Bare birches are drawn up to here, metres; 0 leaves them out. */
  birches: number;
  /** Those closer than this show every twig, metres. */
  twigs: number;
  /** Pines closer than this show every twig, metres; farther ones are simpler. */
  pines: number;
  /** Lumps of snow and tufts of dry grass: how many for each metre of road, and how far they are drawn. */
  lumps: number;
  lumpReach: number;
  grass: number;
  grassReach: number;
}

export const OUTDOOR: Record<Level, OutdoorQuality> = {
  low: {
    maxPixelRatio: 1.5, maxPixels: 1.1e6, scale: 0.67, minScale: 0.45, shadowSize: 768, shadowTaps: 4, nearTrees: 0, treeReach: 190,
    shafts: 0, mist: 0, beams: 6, mirrorSteps: 0, cornerTaps: 0, puffs: 170, flakes: 1200, grains: 1500, cloud: 64, rays: 12, sky: 1024, aurora: 12, cube: 64, rear: 256, lake: 0, blurTaps: 4, finest: 2, trackSize: 1024, slant: 2,
    relief: 0, air: 0.5, birches: 22, pines: 14, twigs: 0, lumps: 0, lumpReach: 0, grass: 0, grassReach: 0,
  },
  medium: {
    maxPixelRatio: 2, maxPixels: 2.4e6, scale: 0.67, minScale: 0.45, shadowSize: 1024, shadowTaps: 5, nearTrees: 15, treeReach: 240,
    shafts: 7, mist: 8, beams: 8, mirrorSteps: 12, cornerTaps: 5, puffs: 340, flakes: 2600, grains: 5000, cloud: 96, rays: 18, sky: 1536, aurora: 18, cube: 128, rear: 384, lake: 640, blurTaps: 6, finest: 1, trackSize: 2048, slant: 6,
    relief: 0, air: 0.5, birches: 50, pines: 32, twigs: 0, lumps: 6, lumpReach: 20, grass: 1.5, grassReach: 30,
  },
  high: {
    maxPixelRatio: 2, maxPixels: 4.2e6, scale: 0.8, minScale: 0.5, shadowSize: 2048, shadowTaps: 8, nearTrees: 40, treeReach: 320,
    shafts: 12, mist: 12, beams: 14, mirrorSteps: 18, cornerTaps: 8, puffs: 600, flakes: 5000, grains: 14000, cloud: 128, rays: 28, sky: 2048, aurora: 26, cube: 256, rear: 512, lake: 1024, blurTaps: 9, finest: 0, trackSize: 2048, slant: 8,
    relief: 6, air: 0.5, birches: 90, pines: 75, twigs: 28, lumps: 14, lumpReach: 40, grass: 3, grassReach: 50,
  },
  ultra: {
    maxPixelRatio: 2, maxPixels: 8.4e6, scale: 1, minScale: 0.6, maxScale: 1.4, shadowSize: 4096, shadowTaps: 14, nearTrees: 75, treeReach: 400,
    shafts: 20, mist: 20, beams: 20, mirrorSteps: 30, cornerTaps: 14, puffs: 900, flakes: 9000, grains: 36000, cloud: 160, rays: 44, sky: 3072, aurora: 40, cube: 512, rear: 1024, lake: 1600, blurTaps: 14, finest: 0, trackSize: 4096, slant: 16,
    relief: 11, air: 1, birches: 140, pines: 120, twigs: 60, lumps: 26, lumpReach: 55, grass: 5, grassReach: 75,
  },
};

/**
 * How far from the eye trees still throw shadows, metres. In low sun those of pines are a hundred metres long: if the trees at
 * their other end did not count, shadows at the car would come and go as the camera moves round it. Birches that are not drawn
 * themselves throw none.
 */
export const shadeReach = (q: Pick<OutdoorQuality, 'birches'>): { pines: number; birches: number } => ({ pines: PINES_END, birches: q.birches > 60 ? Math.max(q.birches, 160) : q.birches });

/** Dots along one side of each shadow picture on a screen of so many dots. A small screen has no dots to show the edges of the largest ones. */
export const shadowSide = (q: Pick<OutdoorQuality, 'shadowSize'>, dots: number): number => (dots < 1.75e6 ? Math.min(q.shadowSize, 2048) : q.shadowSize);

/** What can be set apart from the rest, each with the numbers that belong to it. */
export const PARTS = {
  textures: ['slant'],
  shadows: ['shadowSize', 'shadowTaps'],
  trees: ['nearTrees', 'treeReach', 'birches', 'pines', 'twigs'],
  snow: ['relief', 'finest', 'trackSize', 'lumps', 'lumpReach', 'grass', 'grassReach'],
  mirrors: ['mirrorSteps', 'cube', 'rear', 'lake'],
  air: ['shafts', 'mist', 'beams', 'air'],
  corners: ['cornerTaps'],
  flying: ['puffs', 'flakes', 'grains', 'cloud', 'rays'],
  sky: ['sky', 'aurora'],
} as const satisfies Record<string, readonly (keyof OutdoorQuality)[]>;
export type Part = keyof typeof PARTS;
export const PART_NAMES = Object.keys(PARTS) as Part[];

/** Wishes that go before the level: parts that are to be finer or coarser than the rest, and the resolution. */
export interface Tuning {
  parts: Partial<Record<Part, Level>>;
  /** Dots drawn for each dot of the screen along one side, 0.5 to 1.4. `null` lets the frame rate decide. */
  resolution: number | null;
}
export const UNTUNED: Tuning = { parts: {}, resolution: null };
export const RESOLUTIONS = [0.5, 1.4] as const;

/** The numbers of a level, with the wishes in it. */
export function tuned(level: Level, { parts, resolution }: Tuning): OutdoorQuality {
  const q = { ...OUTDOOR[level] };
  for (const part of PART_NAMES) {
    const from = parts[part];
    if (from) for (const k of PARTS[part]) q[k] = OUTDOOR[from][k];
  }
  if (resolution !== null) {
    const by = Math.min(RESOLUTIONS[1], Math.max(RESOLUTIONS[0], resolution));
    // The share is one of the screen's own dots, so the canvas has to have all of them.
    Object.assign(q, { scale: by, minScale: by, maxPixelRatio: 4, maxPixels: OUTDOOR.ultra.maxPixels });
    delete q.maxScale;
  }
  return q;
}

/** Makes wishes out of anything that was kept somewhere, and drops what makes no sense. */
export function readTuning(kept: unknown): Tuning {
  const from = (kept ?? {}) as { parts?: Record<string, unknown>; resolution?: unknown };
  const parts: Tuning['parts'] = {};
  for (const part of PART_NAMES) {
    const level = from.parts?.[part] as Level;
    if (LEVELS.includes(level)) parts[part] = level;
  }
  const r = from.resolution;
  return { parts, resolution: typeof r === 'number' && r >= RESOLUTIONS[0] && r <= RESOLUTIONS[1] ? r : null };
}
