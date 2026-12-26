type Point = [number, number];

export interface Trace { points: Point[]; jumps: { at: Point; high: number }[]; end: Point; heading: number }

/** Metres between the points it leaves. */
const PACE = 9;

const DEGREES = 180 / Math.PI;
const compass = (h: number) => ((h * DEGREES) % 360 + 360) % 360;

/** Lays points along a road that goes straight on or round a bend. */
class Pen {
  readonly points: Point[];
  readonly jumps: Trace['jumps'] = [];

  constructor(public x: number, public z: number, public h: number) {
    this.points = [[x, z]];
  }

  /** So many metres on, turning by `angle` on the way. */
  go(long: number, angle = 0): void {
    if (long <= 0) return;
    const n = Math.max(1, Math.round(long / PACE));
    // Along the chord of each piece, which points half way between its two directions.
    const turn = angle / n;
    const chord = turn ? 2 * (long / Math.abs(angle)) * Math.sin(Math.abs(turn) / 2) : long / n;
    for (let i = 0; i < n; i++) {
      this.x += Math.sin(this.h + turn / 2) * chord;
      this.z -= Math.cos(this.h + turn / 2) * chord;
      this.h += turn;
      this.points.push([this.x, this.z]);
    }
  }
  jump(word: string): void {
    this.jumps.push({ at: [this.x, this.z], high: Number(word.slice(1)) });
  }
  get done(): Trace {
    return { points: this.points, jumps: this.jumps, end: [this.x, this.z], heading: compass(this.h) };
  }
}

/**
 * Draws a road as a co-driver would read it out. Words, one after the other: `120` goes straight on for so many metres, `R60/45`
 * turns right by 60 degrees on a radius of 45 metres, `L` the same to the left, and `^1.4` puts a jump whose lip stands that much
 * higher than the road. `heading` is that of a compass: 0 to the north, 90 to the east.
 */
export function trace(from: Point, heading: number, words: string): Trace {
  const pen = new Pen(...from, heading / DEGREES);
  for (const word of words.trim().split(/\s+/)) {
    const bend = /^([LR])([\d.]+)\/([\d.]+)$/.exec(word);
    if (word.startsWith('^')) pen.jump(word);
    else if (bend) {
      const angle = Number(bend[2]) / DEGREES;
      pen.go(angle * Number(bend[3]), bend[1] === 'R' ? angle : -angle);
    } else if (Number(word) > 0) pen.go(Number(word));
    else throw new Error(`Nobody can drive "${word}"`);
  }
  return pen.done;
}

/**
 * Pegs a road out on the land, as one does on a mountain, where it must lie just so: from place to place, `x,z/radius`, straight in
 * between, and round each peg on its radius. The road cuts the corner, so a hairpin's peg stands well outside of it. `^1.4` puts a
 * jump in the middle of the straight that follows.
 */
export function pegs(from: Point, words: string): Trace {
  const all: { x: number; z: number; r: number; jump?: string }[] = [{ x: from[0], z: from[1], r: 0 }];
  let jump: string | undefined;
  for (const word of words.trim().split(/\s+/)) {
    const peg = /^(-?[\d.]+),(-?[\d.]+)(?:\/([\d.]+))?$/.exec(word);
    if (word.startsWith('^')) jump = word;
    else if (peg) {
      all.push({ x: Number(peg[1]), z: Number(peg[2]), r: Number(peg[3] ?? 0), jump });
      jump = undefined;
    } else throw new Error(`Nobody can find "${word}"`);
  }
  const way = (i: number) => Math.atan2(all[i + 1]!.x - all[i]!.x, all[i]!.z - all[i + 1]!.z);
  const pen = new Pen(...from, way(0));
  let cut = 0;
  for (let i = 1; i < all.length; i++) {
    const p = all[i]!;
    const before = Math.hypot(p.x - all[i - 1]!.x, p.z - all[i - 1]!.z);
    const turn = i < all.length - 1 ? Math.atan2(Math.sin(way(i) - way(i - 1)), Math.cos(way(i) - way(i - 1))) : 0;
    const next = p.r * Math.tan(Math.abs(turn) / 2);
    const straight = before - cut - next;
    if (straight < 0) throw new Error(`There is no room for the bend at ${p.x},${p.z}: ${Math.round(-straight)} metres are missing`);
    pen.h = way(i - 1);
    pen.go(p.jump ? straight / 2 : straight);
    if (p.jump) {
      pen.jump(p.jump);
      pen.go(straight / 2);
    }
    pen.go(Math.abs(turn) * p.r, turn);
    cut = next;
  }
  return pen.done;
}

/** A road as a real map has it, x and z in turn. Its ends can be cut back by some metres, to leave room for the corner where it meets another. */
export function mapped(flat: readonly number[], cut: [number, number] = [0, 0]): Point[] {
  const all = Array.from({ length: flat.length / 2 }, (_, i): Point => [flat[i * 2]!, flat[i * 2 + 1]!]);
  const back = (list: Point[], by: number): Point[] => {
    let left = by;
    while (left > 0 && list.length > 2) {
      const [a, b] = [list[0]!, list[1]!];
      const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (long > left) return [[a[0] + ((b[0] - a[0]) * left) / long, a[1] + ((b[1] - a[1]) * left) / long], ...list.slice(1)];
      left -= long;
      list = list.slice(1);
    }
    return list;
  };
  return back(back(all, cut[0]).reverse(), cut[1]).reverse();
}

/** Where another road can leave one that has been drawn: `back` metres before its end, at right angles, to its right (1) or left (-1). */
export function leave(t: Trace, back: number, side: number): { at: Point; start: Point; heading: number } {
  let left = back;
  for (let i = t.points.length - 1; i > 0; i--) {
    const [a, b] = [t.points[i - 1]!, t.points[i]!];
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (left > long) {
      left -= long;
      continue;
    }
    const [tx, tz] = [(b[0] - a[0]) / long, (b[1] - a[1]) / long];
    const at: Point = [b[0] - tx * left, b[1] - tz * left];
    const [rx, rz] = [-tz * side, tx * side];
    return { at, start: [at[0] + rx * 40, at[1] + rz * 40], heading: (Math.atan2(rx, -rz) * 180) / Math.PI };
  }
  throw new Error('The road is not that long');
}

/** A place `on` metres beyond the end of a road and `right` metres to the right of it. */
export function beyond(t: Trace, on: number, right = 0): Point {
  const h = t.heading / DEGREES;
  return [t.end[0] + Math.sin(h) * on + Math.cos(h) * right, t.end[1] - Math.cos(h) * on + Math.sin(h) * right];
}
