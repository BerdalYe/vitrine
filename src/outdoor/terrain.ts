import type { Stuff } from './damage';
import { propsOf, stuffOf, type Bar, type Post, type Props } from './props';
import { BIRCH_FLOATS } from './birch';
import { clamp, lerp, smooth } from '../math/vec';
import { DEEP_SNOW, HALF_WIDTH, laneHeight, LAKE_SNOW, type Road } from './road';
import { CELL, CELLS, SIZE, TREE_FLOATS, type Land } from './land';
import { POST_FLOATS } from './street';
import { corners, type House } from './town';

/** What a wheel finds in one place. */
export interface Footing {
  /** Top of the snow. */
  surface: number;
  /** Where a loaded wheel comes to rest: a little below the top on the road, well below in deep snow. */
  support: number;
  /** Packed snow or ground, where even a bumper that is rammed into a bank comes to a stop. */
  base: number;
  /** 0 on the ploughed road, 1 in untouched snow. */
  deep: number;
  lake: number;
  /** Best grip: sideways or driving force as a share of the weight on the wheel. */
  grip: number;
  /** Metres to the right of the middle of the road; large when far from it. */
  d: number;
}

export interface Trunk {
  x: number;
  z: number;
  r: number;
  /** A post: nothing falls off it. */
  bare?: boolean;
  /** How hard it is, up to 1. What gives way takes that share of the car's speed and no more. */
  give?: number;
  /** Metal unless it says otherwise; a tree is wood. */
  of?: Stuff;
  /** What it is a part of. */
  part?: { set: Props; post: Post };
}

/** How far a wheel presses in, metres. The ground shader sinks its tyre tracks by the same amounts. */
const SINK = { road: 0.012, deep: 0.17, lake: 0.012 };

/** Loose snow that is rammed together keeps this share of its height. */
const PACKED = 0.3;

/** What studded rally tyres hold on: packed snow almost like gravel, loose snow and bare ice less. */
export const GRIP = { road: 0.82, deep: 0.62, lake: 0.5 };

/** The snow as the car feels it. */
export class Terrain {
  /** The road the car is on, or was on last. */
  road: Road;
  /** How far something has pressed the snow down here before, metres. */
  pressed: ((x: number, z: number) => number) | null = null;
  /** Signs, rails, fences and boats, and what has been set up for a stage. */
  props: Props;
  staged: Props | null = null;

  constructor(public land: Land) {
    this.road = land.road;
    this.props = propsOf(land);
  }
  /** From now on it is another land that the car drives on. */
  settle(land: Land): void {
    this.land = land;
    this.road = land.road;
    this.props = propsOf(land);
    this.staged = null;
  }

  /** The road at a place, how far along it, and how far to the right of its middle. Away from all roads: the last one. */
  follow(x: number, z: number): { road: Road; s: number; d: number } {
    const here = this.land.roads.nearest(x, z);
    if (!here) return { road: this.road, ...this.road.locate(x, z) };
    this.road = here.road;
    return here;
  }

  /** Where someone has been before, the snow holds a wheel back less. */
  at(x: number, z: number): Footing {
    const f = this.fresh(x, z);
    if (this.pressed && f.deep > 0) f.deep *= 1 - 0.65 * clamp(this.pressed(x, z) / SINK.deep, 0, 1);
    return f;
  }

  /** The snow as it fell and as the plough left it. */
  private fresh(x: number, z: number): Footing {
    const { land } = this;
    const ground = land.ground(x, z);
    const lake = 1 - smooth(-3.2, -0.6, land.shore(x, z, 0));
    const lane = land.roads.lane(x, z);
    const d = lane ? Math.sign(lane.d || 1) * lane.u : 99;
    if (lane && lane.u < 13) {
      const surface = ground + laneHeight(lane.u, lane.bank, lake);
      const deep = smooth(HALF_WIDTH - 0.1, HALF_WIDTH + 0.7, lane.u);
      // Ploughed down to the ice here and there, with little snow beside the lane.
      const sink = SINK.road + (lerp(SINK.deep, SINK.lake, lake) - SINK.road) * deep;
      const icy = lake * lerp(0.6, 1, deep);
      const support = surface - sink;
      const base = lerp(support, Math.min(support, ground + PACKED * (surface - ground)), deep);
      return { surface, support, base, deep: deep * (1 - lake), lake: icy, grip: lerp(lerp(GRIP.road, GRIP.deep, deep), GRIP.lake, icy), d };
    }
    const surface = ground + lerp(DEEP_SNOW, LAKE_SNOW, lake);
    return { surface, support: surface - lerp(SINK.deep, SINK.lake, lake), base: ground + PACKED * (surface - ground), deep: 1 - lake, lake, grip: lerp(GRIP.deep, GRIP.lake, lake), d };
  }

  /** Houses whose walls the car could touch. */
  walls(x: number, z: number): readonly House[] {
    return this.land.housesNear(x, z);
  }

  /** Guard rails and heaps of timber with an end within `reach` metres. */
  rails(x: number, z: number, reach: number): Bar[] {
    return this.props.bars.filter((b) => Math.min(Math.abs(b.ax - x), Math.abs(b.bx - x)) < reach && Math.min(Math.abs(b.az - z), Math.abs(b.bz - z)) < reach);
  }

  /** Tree trunks, posts and the corners of houses within `reach` metres. */
  trunks(x: number, z: number, reach: number): Trunk[] {
    const { land } = this;
    const out: Trunk[] = [];
    const cell = (a: number) => clamp(Math.floor((a + SIZE / 2) / CELL), 0, CELLS - 1);
    for (let j = cell(z - reach); j <= cell(z + reach); j++)
      for (let i = cell(x - reach); i <= cell(x + reach); i++) {
        const c = j * CELLS + i;
        for (let t = land.treeCells[c]! * TREE_FLOATS; t < land.treeCells[c + 1]! * TREE_FLOATS; t += TREE_FLOATS) {
          const [tx, tz] = [land.trees[t]!, land.trees[t + 2]!];
          if (Math.abs(tx - x) < reach && Math.abs(tz - z) < reach) out.push({ x: tx, z: tz, r: 0.17 * land.trees[t + 3]! });
        }
      }
    const { birches } = land;
    for (let t = 0; t < birches.length; t += BIRCH_FLOATS) {
      const [tx, tz] = [birches[t]!, birches[t + 2]!];
      // Scrub gives way to a car.
      if (birches[t + 5]! < 3 && Math.abs(tx - x) < reach && Math.abs(tz - z) < reach) out.push({ x: tx, z: tz, r: 0.1 * birches[t + 3]! });
    }
    const { posts, pines } = land;
    for (let t = 0; t < pines.length; t += TREE_FLOATS)
      if (Math.abs(pines[t]! - x) < reach && Math.abs(pines[t + 2]! - z) < reach) out.push({ x: pines[t]!, z: pines[t + 2]!, r: 0.2 * pines[t + 3]! });
    for (let t = 0; t < posts.length; t += POST_FLOATS)
      if (Math.abs(posts[t]! - x) < reach && Math.abs(posts[t + 2]! - z) < reach) out.push({ x: posts[t]!, z: posts[t + 2]!, r: 0.13, bare: true });
    for (const set of [this.props, this.staged])
      for (const p of set?.posts ?? []) if (Math.abs(p.x - x) < reach && Math.abs(p.z - z) < reach) out.push({ x: p.x, z: p.z, r: p.r, bare: true, of: stuffOf(set!.list[p.of]!.kind), ...(p.give < 1 ? { give: p.give, part: { set: set!, post: p } } : {}) });
    for (const h of this.walls(x, z))
      for (const [cx, cz] of corners(h)) if (Math.abs(cx - x) < reach && Math.abs(cz - z) < reach) out.push({ x: cx, z: cz, r: 0.1, bare: true, of: 'wood' });
    return out;
  }
}
