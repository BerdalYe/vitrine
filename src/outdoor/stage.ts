import { clamp } from '../math/vec';
import type { Land } from './land';
import { Road } from './road';
import type { Meeting, Roads } from './roads';

type Point = [number, number];

/** One road of a stage. Left out, it begins or ends where it meets the one before or after it. */
export interface Leg { road: string; from?: number; to?: number }

export interface StagePlan {
  id: string;
  name: string;
  legs: Leg[];
  /** What a very good, a good and a careful driver need, seconds. */
  times: [number, number, number];
  /** When the good one of them comes past the splits. */
  marks: number[];
}

/** From the first point to the start line: room for the car, and for the boards before it. */
const START = 24;
/** From the line at full speed to the end of the stage. */
const RUNOUT = 115;
/** Radius of a turn from one road into the next. */
const TURN = 12;
const PACE = 5;

export interface Stage {
  plan: StagePlan;
  /** The whole of it as one road, driven from its start to its end, with the height of the land below it. */
  way: Road;
  /** Along the way: the start line, the places where time is taken, and the flying finish, metres. */
  start: number;
  splits: number[];
  finish: number;
  /** Where it turns from one road into another: along the way, and to which side (1 right). */
  corners: { at: number; side: number }[];
}

/** Where two roads meet. Those that meet twice, like the main road and the pass, are left where they were not joined. */
function meeting(roads: Roads, a: Road, b: Road, but: Meeting | null): { m: Meeting; sa: number; sb: number } {
  const m = roads.meetings.find((o) => o !== but && ((o.a === a && o.b === b) || (o.a === b && o.b === a)));
  if (!m) throw new Error(`${a.name} and ${b.name} do not meet`);
  return m.a === a ? { m, sa: m.sa, sb: m.sb } : { m, sa: m.sb, sb: m.sa };
}

/** Sets a stage up on the roads of the land. */
export function layStage(land: Land, plan: StagePlan): Stage {
  const { roads } = land;
  const legs = plan.legs.map((l) => ({ road: roads.named(l.road), from: l.from, to: l.to }));
  let last: Meeting | null = null;
  legs.forEach((l, i) => {
    const next = legs[i + 1];
    if (!next) return;
    const { m, sa, sb } = meeting(roads, l.road, next.road, last);
    last = m;
    l.to ??= sa;
    next.from ??= sb;
  });
  const points: Point[] = [];
  const turns: { from: Point; side: number }[] = [];
  let begin = legs[0]!.from ?? 0;
  legs.forEach((l, i) => {
    const end = l.to ?? l.road.length;
    const dir = Math.sign(end - begin) || 1;
    const next = legs[i + 1];
    let stop = end;
    if (next) {
      // Round the corner, as wide as the plough has made it.
      const out = Math.sign((next.to ?? next.road.length) - next.from!) || 1;
      const [p, q] = [l.road.at(end), next.road.at(next.from!)];
      const on = (p.tx * q.tx + p.tz * q.tz) * dir * out;
      const cut = Math.min(TURN * Math.tan(Math.acos(clamp(on, -0.999, 0.999)) / 2), 17);
      stop = end - dir * cut;
      run(l.road, begin, stop, points);
      const [a, b] = [l.road.at(stop), next.road.at(next.from! + out * cut)];
      turns.push({ from: [q.x, q.z], side: Math.sign((p.tx * q.tz - p.tz * q.tx) * dir * out) || 1 });
      for (const f of [0.25, 0.5, 0.75])
        points.push([(1 - f) ** 2 * a.x + 2 * f * (1 - f) * q.x + f * f * b.x, (1 - f) ** 2 * a.z + 2 * f * (1 - f) * q.z + f * f * b.z]);
      begin = next.from! + out * cut;
    } else run(l.road, begin, stop, points);
  });
  const way = new Road(points, false, plan.name);
  for (let k = 0; k < way.count; k++) way.y[k] = land.ground(way.x[k]!, way.z[k]!);
  const finish = way.length - RUNOUT;
  const parts = way.length > 6000 ? 4 : way.length > 2600 ? 3 : 2;
  return {
    plan, way, start: START, finish,
    splits: Array.from({ length: parts - 1 }, (_, i) => Math.round(START + ((finish - START) * (i + 1)) / parts)),
    corners: turns.map(({ from, side }) => ({ at: way.locate(...from).s, side })),
  };
}

function run(road: Road, from: number, to: number, out: Point[]): void {
  const n = Math.max(1, Math.round(Math.abs(to - from) / PACE));
  for (let i = 0; i <= n; i++) {
    const p = road.at(from + ((to - from) * i) / n);
    out.push([p.x, p.z]);
  }
}

/** Length of the part against the clock, metres. */
export const timed = (s: Stage): number => s.finish - s.start;
