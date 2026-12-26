import { rng } from '../math/rng';
import { clamp } from '../math/vec';
import { Road } from './road';
import type { Meeting, Roads, Yard } from './roads';

type Point = [number, number];

/** Metres between the points of a way. */
const PACE = 5;
/** Radius of a turn from one road into another. */
const TURN = 12;
/** A way is always known this far ahead. */
const KNOWN = 420;
/** How often a wanderer leaves the road it is on where nothing forces it to. */
const CURIOUS = 0.45;

/**
 * A way through the land that never ends: along a road, round a corner where it meets another, once around the yard where
 * it ends. Made up while it is being driven.
 */
export class Route {
  /** The way as a road of its own: from a little behind the car to far ahead of it. */
  way: Road | null = null;
  private index = 0;
  private points: Point[] = [];
  /** Where the known way ends: on which road, how far along it, and in which direction it goes on. */
  private road: Road;
  private s = 0;
  private dir = 1;
  /** The last places where it had a choice. */
  private passed: Meeting[] = [];
  private readonly random = rng(5);

  constructor(private readonly roads: Roads) {
    this.road = roads.list[0]!;
  }

  /** Starts on the nearest road, in the direction one faces. */
  begin(road: Road, s: number, x: number, z: number, hx: number, hz: number): void {
    const p = road.at(s);
    this.road = road;
    this.dir = p.tx * hx + p.tz * hz >= 0 ? 1 : -1;
    this.s = road.wrap(s);
    this.passed = [];
    // The first points lie behind, so that the way runs through the place itself.
    this.points = [[x - hx * 8, z - hz * 8]];
    const ahead = road.at(this.s + this.dir * 14);
    if (Math.hypot(ahead.x - x, ahead.z - z) > 4) this.points.push([x, z]);
    this.s += this.dir * 14;
    if (!road.closed && (this.s < 0 || this.s > road.length)) this.s = road.wrap(this.s);
    this.points.push([ahead.x, ahead.z]);
    this.index = 0;
    this.way = null;
    this.extend();
  }

  /** The place on the way that is nearest to where one is now. */
  follow(x: number, z: number): { way: Road; s: number; d: number } {
    if (this.way!.length - this.index * this.way!.step < KNOWN * 0.6) this.extend();
    const way = this.way!;
    const here = way.locate(x, z, this.index, 30);
    this.index = here.index;
    return { way, s: here.s, d: here.d };
  }

  private extend(): void {
    // What lies well behind is forgotten.
    const behind = this.way ? Math.max(0, Math.floor((this.index * this.way.step - 40) / (this.way.length / (this.points.length - 1)))) : 0;
    const place = this.way?.at(this.index * this.way.step);
    this.points.splice(0, behind);
    let long = 0;
    for (let i = 1; i < this.points.length; i++) long += apart(this.points[i]!, this.points[i - 1]!);
    const { points } = this;
    while (long < KNOWN * 1.5) {
      const from = points.length;
      this.go();
      for (let i = Math.max(from, 1); i < points.length; i++) long += apart(points[i]!, points[i - 1]!);
    }
    this.way = new Road(points, false, 'way');
    this.index = place ? this.way.locate(place.x, place.z, Math.min(40, this.way.count - 1), 60).index : 0;
  }

  /** On to the next place where roads meet, and past it. */
  private go(): void {
    const { road, dir } = this;
    const next = this.next();
    const stop = next ? next.at : dir > 0 ? road.length : 0;
    const ways = next ? this.choices(next.m, road, stop) : [];
    // Straight on is one of the choices, unless the road ends here.
    const ends = !road.closed && (dir > 0 ? road.length - stop : stop) < 14;
    const yard = next?.m.b instanceof Road ? null : (next?.m.b as Yard | undefined);
    if (yard) {
      if (ends) this.round(yard, stop);
      else this.along(stop + dir * 2);
      return;
    }
    if (next) this.passed = [next.m, ...this.passed].slice(0, 2);
    if (!ways.length || (!ends && this.random() > CURIOUS)) {
      this.along(clamp(stop + dir * 2, 0, road.length));
      // A road that ends nowhere in particular: turn on the spot.
      if (ends) this.dir = -dir;
      return;
    }
    const w = ways[Math.floor(this.random() * ways.length)]!;
    const sharp = Math.acos(clamp(w.on, -0.999, 0.999)) / 2;
    const t = Math.min(TURN * Math.tan(sharp), 17);
    this.along(stop - dir * t);
    const a = this.points.at(-1)!;
    const q = w.road.at(w.s + w.dir * t);
    const m = w.road.at(w.s);
    for (const f of [0.25, 0.5, 0.75])
      this.points.push([(1 - f) ** 2 * a[0] + 2 * f * (1 - f) * m.x + f * f * q.x, (1 - f) ** 2 * a[1] + 2 * f * (1 - f) * m.z + f * f * q.z]);
    this.points.push([q.x, q.z]);
    this.road = w.road;
    this.dir = w.dir;
    this.s = w.s + w.dir * t;
  }

  /** Points along the road up to here. */
  private along(to: number): void {
    const { road, dir } = this;
    const n = Math.floor(((to - this.s) * dir) / PACE);
    for (let i = 1; i <= n; i++) {
      const p = road.at(this.s + ((to - this.s) * i) / n);
      this.points.push([p.x, p.z]);
    }
    if (n > 0) this.s = to;
  }

  /** The next meeting on this road, and where on the road it is. */
  private next(): { m: Meeting; at: number } | null {
    let best: { m: Meeting; at: number } | null = null;
    for (const m of this.roads.meetings) {
      const at = m.a === this.road ? m.sa : m.b === this.road ? m.sb : null;
      if (at === null || (at - this.s) * this.dir < 3) continue;
      if (!best || (at - best.at) * this.dir < 0) best = { m, at };
    }
    return best;
  }

  /** Other ways out of a meeting, and how far each goes in the direction one comes from: 1 straight on, -1 back. */
  private choices(m: Meeting, from: Road, at: number): { road: Road; s: number; dir: number; on: number }[] {
    const other = m.a === from ? m.b : m.a;
    if (!(other instanceof Road) || this.passed.includes(m)) return [];
    const s = m.a === from ? m.sb : m.sa;
    const [p, q] = [from.at(at), other.at(s)];
    return [1, -1].flatMap((dir) => {
      if (!other.closed && (dir > 0 ? other.length - s : s) < 40) return [];
      const on = (p.tx * q.tx + p.tz * q.tz) * dir * this.dir;
      return on < -0.75 ? [] : [{ road: other, s, dir, on }];
    });
  }

  /** Once around a yard and back the way one came. */
  private round(y: Yard, stop: number): void {
    const { road, dir } = this;
    const r = clamp(y.r - 6, 6.5, 13);
    // Up to where the circle begins.
    let s = stop - dir * 60;
    while ((stop - s) * dir > 0 && Math.hypot(road.at(s).x - y.x, road.at(s).z - y.z) > r + 7) s += dir;
    if ((s - this.s) * dir > 0) this.along(s);
    const p = road.at(s);
    const a = Math.atan2(p.z - y.z, p.x - y.x);
    for (let k = 0; k <= 8; k++) {
      const b = a + 0.75 + (k / 8) * (Math.PI * 2 - 1.5);
      this.points.push([y.x + Math.cos(b) * r, y.z + Math.sin(b) * r]);
    }
    this.dir = -dir;
    this.s = s - dir * 6;
    const q = road.at(this.s);
    this.points.push([q.x, q.z]);
    this.passed = [];
  }
}

const apart = (a: Point, b: Point): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
