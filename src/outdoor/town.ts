import { rng } from '../math/rng';
import type { Land } from './land';
import type { Road } from './road';

/** Where houses stand: along streets, at farms, by a lake and at a sawmill, as the plan of the land says. */

/** Metres along the front and from front to back. The models are built to these sizes. */
export const HOUSES = {
  cottage: [8.4, 6.6], house: [10.4, 7.8], tall: [9.2, 8.6], long: [17, 8.4], shop: [19, 11], school: [33, 12],
  church: [11, 24], boathouse: [5.2, 8.4], barn: [21, 11.5], shed: [4.4, 5.8], cabin: [6.8, 5.4], hall: [36, 15], logs: [14, 5.2],
  home: [11.4, 8.2], garage: [6.8, 6.8],
} as const;
export type HouseKind = keyof typeof HOUSES;
export const HOUSE_KINDS = Object.keys(HOUSES) as HouseKind[];

export interface House {
  kind: HouseKind;
  x: number;
  z: number;
  /** Height of the ground it stands on. */
  y: number;
  /** Angle about the vertical axis: 0 looks towards +z. */
  turn: number;
  /** 0..1, picks its paint, its curtains and which windows are lit. */
  dice: number;
}

/** Nothing may stand closer to the middle of a road than this, metres. */
const CLEAR = 7.2;

/** The corners and the middle of the ground a house covers, `more` metres wider on every side. */
export function corners(h: { kind: HouseKind; x: number; z: number; turn: number }, more = 0): [number, number][] {
  const [w, d] = HOUSES[h.kind];
  const [c, s] = [Math.cos(h.turn), Math.sin(h.turn)];
  return [[1, 1], [1, -1], [-1, -1], [-1, 1], [0, 0], [0, 1], [0, -1], [1, 0], [-1, 0]].map(([a, b]): [number, number] => {
    const [u, v] = [a! * (w / 2 + more), b! * (d / 2 + more)];
    return [h.x + u * c + v * s, h.z - u * s + v * c];
  });
}

/** How far a place lies outside the walls of a house; negative inside. */
export function outside(h: { kind: HouseKind; x: number; z: number; turn: number }, x: number, z: number): number {
  const [w, d] = HOUSES[h.kind];
  const [c, s] = [Math.cos(h.turn), Math.sin(h.turn)];
  const [rx, rz] = [x - h.x, z - h.z];
  const [u, v] = [Math.abs(rx * c - rz * s) - w / 2, Math.abs(rx * s + rz * c) - d / 2];
  return Math.hypot(Math.max(u, 0), Math.max(v, 0)) + Math.min(Math.max(u, v), 0);
}

/** What a house of so many square metres is likely to be. */
function likely(size: number, dice: number): HouseKind {
  const from = (...k: HouseKind[]) => k[Math.floor(dice * k.length)]!;
  if (size < 32) return 'shed';
  if (size < 60) return from('cabin', 'cabin', 'cottage');
  if (size < 110) return from('cottage', 'house', 'house');
  if (size < 170) return from('house', 'tall', 'long');
  return size < 260 ? from('long', 'barn', 'shop') : from('barn', 'shop');
}

export function settle(land: Land): House[] {
  const rnd = rng(land.seed + 200);
  const out: House[] = [];
  const fits = (h: Omit<House, 'y' | 'dice'>, free: number): boolean => {
    for (const [x, z] of corners(h, 0.5)) {
      if (land.shore(x, z) < 6) return false;
      const lane = land.roads.lane(x, z);
      if (lane && lane.u < CLEAR - 1) return false;
    }
    const mine = corners(h, free / 2);
    return out.every((o) => {
      if (Math.hypot(o.x - h.x, o.z - h.z) > 42) return true;
      return mine.every(([x, z]) => outside(o, x, z) > free / 2) && corners(o, free / 2).every(([x, z]) => outside(h, x, z) > free / 2);
    });
  };
  const add = (h: Omit<House, 'y' | 'dice'>, dice = rnd()) => {
    land.terrace(h);
    out.push({ ...h, y: 0, dice });
  };
  const { home, houses = [], homes = [], streets = [] } = land.plan;
  if (home) for (const kind of ['house', 'garage'] as const) {
    const [x, z, turn] = home[kind];
    add({ kind: kind === 'house' ? 'home' : kind, x, z, turn }, home.dice);
  }
  for (const [kind, x, z, tx, tz] of houses) add({ kind, x, z, turn: Math.atan2(tx - x, tz - z) });
  for (const [x, z, size, dice] of homes) {
    let [best, turn] = [Infinity, 0];
    for (const road of land.roads.list) for (let k = 0; k < road.count; k += 5) {
      const q = Math.hypot(road.x[k]! - x, road.z[k]! - z);
      if (q < best) [best, turn] = [q, Math.atan2(road.x[k]! - x, road.z[k]! - z)];
    }
    const h = { kind: likely(size, rnd()), x, z, turn };
    if (best < 320 && fits(h, 2)) add(h, dice);
  }
  for (const st of streets) {
    const road: Road = land.roads.named(st.road);
    for (const side of [-1, 1]) {
      let s = 8 + rnd() * 10;
      while (s < road.length - 8) {
        const p = road.at(s);
        if (Math.hypot(p.x - st.near[0], p.z - st.near[1]) > st.reach) {
          s += 6;
          continue;
        }
        const kind = st.mix[Math.floor(rnd() * st.mix.length)]!;
        const [w, d] = HOUSES[kind];
        const m = road.at(s + w / 2);
        const back = 3.1 + st.back[0] + rnd() * (st.back[1] - st.back[0]) + d / 2;
        const right: [number, number] = [-m.tz * side, m.tx * side];
        const h = { kind, x: m.x + right[0] * back, z: m.z + right[1] * back, turn: Math.atan2(-right[0], -right[1]) + (rnd() - 0.5) * 0.05 };
        if (rnd() < st.share && fits(h, 3.4)) {
          add(h);
          // A shed or a garage beside many of them.
          if (kind !== 'shed' && rnd() < 0.5) {
            const by = w / 2 + 4.2;
            const g = { kind: 'shed' as const, x: h.x + m.tx * by + right[0] * 1.5, z: h.z + m.tz * by + right[1] * 1.5, turn: h.turn };
            if (fits(g, 1.4)) {
              add(g);
              s += 6;
            }
          }
          s += w + st.gap[0] + rnd() * (st.gap[1] - st.gap[0]);
        } else s += 7;
      }
    }
  }
  return out;
}
