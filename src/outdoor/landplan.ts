import type { Dresser } from './props';
import type { Real } from './real';
import type { RoadPlan, Yard } from './roads';
import type { StagePlan } from './stage';
import type { HouseKind } from './town';

/** What makes one land, on the drawing board. Metres: x to the east, z to the south, the middle at 0, 0. */

/** A frozen lake: its middle, how far it is drawn out along x and z, and how it is turned. `bays` turns its shoreline, so that no two look alike. Radians. */
export interface Lake { x: number; z: number; long: number; wide: number; turn: number; bays?: number }
/** A mountain: middle, half widths, the height of its shoulders, and how much higher its crown is. `flat` is the share of it that is a wide open top. */
export interface Fell { x: number; z: number; wide: number; deep: number; high: number; crown: number; flat?: number }
/** A row of houses along a road: around which place, how far, and with which gaps and front gardens. */
export interface Street { road: string; near: [number, number]; reach: number; mix: HouseKind[]; gap: [number, number]; back: [number, number]; share: number }
/** Lamps along a road, between the places nearest to two points, on which side (1 is its right), and how far apart. */
export interface LampRow { road: string; from: [number, number]; to: [number, number]; side: number; apart?: number }
/** A house with a place of its own: kind, middle, and the point it faces. */
export type Fixed = readonly [HouseKind, number, number, number, number];

export interface LandPlan {
  id: string;
  name: string;
  /** What it is like to drive, in a sentence. */
  about?: string;
  /** Picks everything that is left to chance. */
  seed: number;

  // ---- What nature gave it
  /** A place that is really there: its heights, shores and clearings. Then nothing of `lakes`, `fells`, `hills` and `fields` is asked for. */
  real?: Real;
  lakes: Lake[];
  islands?: { x: number; z: number; r: number }[];
  fells?: Fell[];
  /** The hills between: how high they stand on average, how much they go up and down, and over how many metres. */
  hills?: { high: number; rise: number; wide: number };
  /** Round places without trees. */
  fields?: { x: number; z: number; r: number }[];
  woods?: {
    /** How much of the glades is grown over, 0 to about 0.4. */
    dense?: number;
    /** Between these heights the last trees stand; above them there are none. */
    line?: [number, number];
  };

  // ---- What people have built
  /** Built in this order: a road may end only on one named before it. The first one is the main road. */
  roads: RoadPlan[];
  yards?: Yard[];
  /** Where the main road runs beside a lake, the plough has left a way down to the ice. */
  landings?: boolean;
  /** A town on a shelf of level ground. */
  town?: { x: number; z: number; reach: number; high: number };
  home?: { x: number; z: number; r: number; house: readonly [number, number, number]; garage: readonly [number, number, number]; dice: number };
  houses?: readonly Fixed[];
  /** Houses of a real place: x, z, square metres, and its dice if one knows what it looks like. Each faces the nearest road, and is left out where it would stand in the way. */
  homes?: readonly (readonly [number, number, number, number?])[];
  streets?: Street[];
  lamps?: readonly LampRow[];
  /** Roads with guard rails where they need them, and roads with signs before bends and boards in them. */
  rails?: string[];
  signs?: string[];
  /** Puts up everything else that stands beside the roads. */
  dress?(b: Dresser): void;

  // ---- For maps
  /** The roads that everyone takes. */
  big: string[];
  names: { text: string; x: number; z: number; water?: boolean }[];

  /** What is raced here. */
  stages: StagePlan[];
}
