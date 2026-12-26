import { rng } from '../math/rng';
import { clamp, smooth, type Vec3 } from '../math/vec';
import type { Land } from './land';
import { PLACE_FLOATS } from './things';
import { HOUSES, type House, type HouseKind } from './town';

/** Lamps on wooden posts along a few stretches of the roads, with a cable from one to the next. */

/** Foot x, y, z, strength; head x, y, z, 1 when a cable runs on to the next post. */
export const POST_FLOATS = 8;
/** How many lamps light what stands around them at one time. The shader has a list this long. */
export const LAMPS_NEAR = 8;
/** Corners drawn for the cable from one post to the next, as in street.wgsl. */
export const CABLE_CORNERS = 14 * 6;
const HIGH = 7.6;
const ARM = 2.3;
/** Metres from one post to the next. */
const APART = 46;
export function lampPosts(land: Land): Float32Array<ArrayBuffer> {
  const rnd = rng(land.seed + 60);
  const out: number[] = [];
  for (const { road: name, from, to, side, apart = APART } of land.plan.lamps ?? []) {
    const road = land.roads.named(name);
    const row: number[][] = [];
    const [first, last] = [road.locate(...from).s, road.locate(...to).s];
    for (let s = first; s < last; s += apart) {
      const p = road.at(s + (rnd() - 0.5) * 3);
      const right: [number, number] = [-p.tz * side, p.tx * side];
      const d = 5.5;
      const x = p.x + right[0] * d;
      const z = p.z + right[1] * d;
      // Not where another road passes, nor in somebody's house.
      if ((land.roads.lane(x, z)?.u ?? 9) < 4.6 || !land.free(x, z, 0.6)) continue;
      const y = land.ground(x, z) + land.snow(x, z) - 0.3;
      // An old lamp here and there is weaker than the rest.
      const power = rnd() < 0.12 ? 0.45 : 0.9 + rnd() * 0.2;
      // No cable across a gap in the row.
      const before = row.at(-1);
      if (before && Math.hypot(before[0]! - x, before[2]! - z) > apart * 1.5) before[7] = 0;
      row.push([x, y, z, power, x - right[0] * ARM, y + HIGH, z - right[1] * ARM, 1]);
    }
    if (row.length) row.at(-1)![7] = 0;
    out.push(...row.flat());
  }
  return new Float32Array(out);
}

/** Where the posts stand, as `Crowd` wants it: their arms, built along x, point at the road. */
export function postPlaces(land: Land): Float32Array<ArrayBuffer> {
  const { posts } = land;
  const out = new Float32Array((posts.length / POST_FLOATS) * PLACE_FLOATS);
  for (let o = 0; o < posts.length; o += POST_FLOATS) {
    const [x, y, z, power, hx, , hz] = posts.subarray(o, o + 7) as unknown as [number, number, number, number, number, number, number];
    out.set([x, y, z, Math.atan2(z - hz, hx - x), 0, 0, power, (o * 0.0774) % 1], (o / POST_FLOATS) * PLACE_FLOATS);
  }
  return out;
}

/** Lamps on the walls of a house that light what stands around them, in its own metres: across, up from the ground, out from the front. Models have a bulb there. */
export const WALL_LAMPS: Partial<Record<HouseKind, readonly Vec3[]>> = { home: [[0, 2.68, 0.99]], garage: [[0, 2.78, 0.14]] };
/** How strong one is beside a street lamp, and how far away it still counts. */
const SMALL = { power: 0.085, reach: 60 };

/** Head and strength of every lamp on a wall. */
export function wallLamps(houses: readonly House[]): number[] {
  return houses.flatMap((h) => (WALL_LAMPS[h.kind] ?? []).flatMap(([x, y, z]) => {
    const [c, s, out] = [Math.cos(h.turn), Math.sin(h.turn), HOUSES[h.kind][1] / 2 + z];
    return [h.x + x * c + out * s, h.y + y, h.z - x * s + out * c, SMALL.power];
  }));
}

/** The lamps that matter at `at`, nearest first: head and strength, fading out before they drop off the list. Those on `walls` count only close by. */
export function lampsNear(posts: Float32Array, at: Vec3, walls: readonly number[] = []): number[] {
  const list: { d: number; lamp: [number, number, number, number] }[] = [];
  for (let o = 0; o < posts.length; o += POST_FLOATS) {
    const d = Math.hypot(posts[o + 4]! - at[0], posts[o + 6]! - at[2]);
    if (d < 150) list.push({ d, lamp: [posts[o + 4]!, posts[o + 5]!, posts[o + 6]!, posts[o + 3]!] });
  }
  for (let o = 0; o < walls.length; o += 4) {
    const d = Math.hypot(walls[o]! - at[0], walls[o + 2]! - at[2]);
    if (d < SMALL.reach) list.push({ d, lamp: [walls[o]!, walls[o + 1]!, walls[o + 2]!, walls[o + 3]! * clamp((SMALL.reach - d) / 20)] });
  }
  list.sort((a, b) => a.d - b.d);
  // In a street full of lamps the first one that finds no place on the list says how far their light reaches.
  const end = list[LAMPS_NEAR]?.d ?? 150;
  return list.slice(0, LAMPS_NEAR).flatMap(({ d, lamp: [x, y, z, power] }) => [x, y, z, power * clamp((end - d) / 25)]);
}

/** How much of a lamp's light goes towards a point below it: `down` is 1 straight down, 0 level. As in outdoor.wgsl. */
export function lampShape(down: number): number {
  return smooth(0.03, 0.34, down) * (1.5 - 0.5 * clamp((down - 0.34) / 0.5, 0, 1));
}

/** Light falling on level ground at `at`, for one unit of lamp strength. */
export function poolAt(lamps: number[], at: Vec3): number {
  let sum = 0;
  for (let i = 0; i < lamps.length; i += 4) {
    const v = [lamps[i]! - at[0], lamps[i + 1]! - at[1], lamps[i + 2]! - at[2]];
    const d = Math.hypot(v[0]!, v[1]!, v[2]!);
    const down = v[1]! / d;
    if (down > 0) sum += (lampShape(down) * down * lamps[i + 3]!) / (d * d);
  }
  return sum;
}
