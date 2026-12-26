import { clamp } from '../math/vec';

/** Kilograms in a cubic metre of snow that has lain for a night. */
export const DENSE = 150;

/** What a slab finds under itself at one place on the car. */
export interface Bed {
  /** False beside the car, over a drop, and where it is too steep to carry anything. */
  there: boolean;
  /** How the car rises there to the right and to the back, metres for each metre. */
  x: number;
  z: number;
  /** How strongly it brakes what slides: about 0.05 on wet glass, 0.4 on other snow. */
  rub: number;
  /** How strongly the wind sucks there, as a share of its pressure. */
  suck: number;
  /** How much of the wind gets there, 0..1. */
  face: number;
}

/** What works on it: the pull of the earth less the car's own acceleration, as the car sees it, and the wind along the car. */
export interface Forces { pull: readonly [number, number, number]; wind: number }

/** A plate of snow that has come loose and slides over the car in one piece, until it lies still again or goes over an edge. */
export class Slab {
  vx = 0;
  vz = 0;
  spin = 0;
  turn = 0;
  /** Seconds since it lay still. */
  still = 0;
  /** The wind has got under it. */
  lifted = false;
  /** What goes over the edge, gathered until it is a piece: thickness times squares, and where. */
  over = { much: 0, x: 0, z: 0, deep: 0, next: 0 };

  /**
   * `deep` is its thickness square by square, `wide` of them across; at the rim they are empty. x and z: where the middle is.
   */
  constructor(public x: number, public z: number, readonly wide: number, readonly long: number, readonly deep: Float32Array, private readonly size: number) {}

  get much(): number {
    let sum = 0;
    for (const d of this.deep) sum += d;
    return sum;
  }

  /** Calls `each` with every square of it and where that now is. */
  squares(each: (n: number, x: number, z: number, ax: number, az: number) => void): void {
    const [c, s] = [Math.cos(this.turn), Math.sin(this.turn)];
    const { wide, long, deep, size } = this;
    for (let j = 0, n = 0; j < long; j++)
      for (let i = 0; i < wide; i++, n++) {
        if (deep[n]! <= 0) continue;
        const [a, b] = [(i - (wide - 1) / 2) * size, (j - (long - 1) / 2) * size];
        const [ax, az] = [a * c - b * s, a * s + b * c];
        each(n, this.x + ax, this.z + az, ax, az);
      }
  }

  /** Thickness at a place on the car. */
  at(x: number, z: number): number {
    const [dx, dz] = [x - this.x, z - this.z];
    const [c, s] = [Math.cos(this.turn), Math.sin(this.turn)];
    const u = (dx * c + dz * s) / this.size + (this.wide - 1) / 2;
    const v = (dz * c - dx * s) / this.size + (this.long - 1) / 2;
    const [i, j] = [Math.floor(u), Math.floor(v)];
    if (i < 0 || j < 0 || i >= this.wide - 1 || j >= this.long - 1) return 0;
    const [f, g] = [u - i, v - j];
    const n = j * this.wide + i;
    const d = this.deep;
    return (d[n]! * (1 - f) + d[n + 1]! * f) * (1 - g) + (d[n + this.wide]! * (1 - f) + d[n + this.wide + 1]! * f) * g;
  }
  /** Half of its longest side. */
  get reach(): number {
    return (Math.hypot(this.wide, this.long) / 2) * this.size;
  }

  /** Slides on for a moment. */
  move(dt: number, f: Forces, bed: (x: number, z: number) => Bed): void {
    let [mass, fx, fz, brake, turning, round, up] = [0, 0, 0, 0, 0, 1e-4, 0];
    const v = Math.hypot(this.vx, this.vz);
    const face = this.deep;
    const press = 0.6 * f.wind * f.wind;
    let [front, rub, open] = [0, 0, 0];
    this.squares((n, x, z, ax, az) => {
      const d = face[n]!;
      mass += d;
      const b = bed(x, z);
      round += d * (ax * ax + az * az);
      if (!b.there) return;
      const px = f.pull[0] + f.pull[1] * b.x;
      const pz = f.pull[2] + f.pull[1] * b.z;
      // On a car that lies on its roof it weighs away from the metal.
      const weighs = -f.pull[1] + f.pull[0] * b.x + f.pull[2] * b.z;
      const hold = Math.max(weighs, 0) - (press * b.suck) / (DENSE * Math.max(d, 0.01));
      up += Math.max(-hold, -weighs, 0) * d;
      const grip = b.rub * Math.max(hold, 0);
      fx += px * d;
      fz += pz * d;
      brake += grip * d;
      rub += b.rub * d;
      open += b.face * d;
      // Every square is braked against the way it goes itself.
      const [ux, uz] = [this.vx - this.spin * az, this.vz + this.spin * ax];
      const u = Math.hypot(ux, uz);
      if (u > 0.01) turning += ((ax * -uz + az * ux) / u) * grip * d + (ax * pz - az * px) * d * 0.25;
    });
    if (mass <= 0) return;
    // The wind pushes at the edge that stands against it.
    const upwind = f.wind > 0 ? -1 : 1;
    this.squares((n, _x, _z) => {
      const next = n + upwind * this.wide;
      const lower = face[next] ?? 0;
      front += Math.max(face[n]! - lower, 0) * this.size;
    });
    const gale = (Math.sign(f.wind) * press * 1.05 * front * (open / mass)) / (DENSE * mass * this.size * this.size);
    fx /= mass;
    fz = fz / mass + gale;
    brake /= mass;
    this.lifted = up / mass > 0.5;
    const pull = Math.hypot(fx, fz);
    // Lying still takes a little more to overcome than sliding on.
    if (v < 0.03 && pull < brake * 1.25) {
      this.vx = this.vz = this.spin = 0;
      this.still += dt;
      return;
    }
    this.still = 0;
    this.vx += fx * dt;
    this.vz += fz * dt;
    const now = Math.hypot(this.vx, this.vz);
    const slower = Math.max(now - brake * dt, 0) / Math.max(now, 1e-6);
    this.vx *= slower;
    this.vz *= slower;
    this.spin = clamp((this.spin + (turning / round) * dt) * Math.exp(-dt * (1.5 + 12 * (rub / mass))), -3, 3);
    this.x += this.vx * dt;
    this.z += this.vz * dt;
    this.turn += this.spin * dt;
  }
}
