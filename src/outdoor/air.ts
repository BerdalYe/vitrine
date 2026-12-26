import { clamp, lerp, type Vec3 } from '../math/vec';

// Light in the air over a snowy country: what is left of sunlight at some height, and how bright and blue every part of a
// cloudless sky is. Kilometres. Air, dust and ozone as measured for Earth; light that bounces about many times after
// S. Hillaire, "A Scalable and Production Ready Sky and Atmosphere Rendering Technique" (2020).
const GROUND = 6360;
const TOP = 6460;
/**
 * Share of light that air throws aside in each kilometre at sea level, for red, green and blue as a screen shows them
 * (640, 550 and 450 nm). Cold air holds little dust. Ozone takes yellow and red out of long ways: hence the blue hour.
 */
const AIR: Vec3 = [0.0074, 0.013558, 0.0302];
const DUST = 0.0022;
const DUST_TAKES = 0.00026;
const OZONE: Vec3 = [0.0017, 0.00188, 0.00015];
/** What snow and forest together send back up. */
const SNOWY = 0.6;

const STEPS_H = 26;
const STEPS_MU = 52;
const MANY_H = 8;
const MANY_MU = 24;
/** Lowest sun of the table for light that has bounced often: its sine. */
const MU_LOW = -0.34;

const thin = (h: number): [number, number, number] => [Math.exp(-h / 8), Math.exp(-h / 1.2), Math.max(0, 1 - Math.abs(h - 25) / 15)];
const horizon = (h: number): number => -Math.sqrt(1 - (GROUND / (GROUND + h)) ** 2);
/** Way to the edge of a ball around the Earth's middle, from height `h` in a direction with sine `mu`. */
const wayTo = (h: number, mu: number, ball: number): number => {
  const r = GROUND + h;
  const d = r * r * (mu * mu - 1) + ball * ball;
  return d < 0 ? -1 : ball === GROUND ? -r * mu - Math.sqrt(d) : -r * mu + Math.sqrt(d);
};
const heightAt = (h: number, mu: number, t: number): number => Math.sqrt((GROUND + h) ** 2 + t * t + 2 * (GROUND + h) * mu * t) - GROUND;

export class Air {
  /** Light left after the way through the air, by height and direction. */
  private readonly left = new Float32Array(STEPS_H * STEPS_MU * 3);
  /** Light from all sides after many bounces, by height and sun. */
  private readonly many = new Float32Array(MANY_H * MANY_MU * 3);

  constructor() {
    const { left } = this;
    for (let i = 0; i < STEPS_H; i++) {
      const h = 100 * (i / (STEPS_H - 1)) ** 2;
      const low = horizon(h);
      for (let j = 0; j < STEPS_MU; j++) {
        const mu = low + (1 - low) * (j / (STEPS_MU - 1)) ** 2;
        const end = Math.max(0, wayTo(h, mu, TOP));
        const sum = [0, 0, 0];
        for (let k = 0; k < 32; k++) {
          // Short steps first: the air is thickest where the way begins or where it dips.
          const [a, b] = [(k / 32) ** 2 * end, ((k + 1) / 32) ** 2 * end];
          const [r, m, o] = thin(Math.max(0, heightAt(h, mu, (a + b) / 2)));
          for (let c = 0; c < 3; c++) sum[c]! += (AIR[c]! * r + (DUST + DUST_TAKES) * m + OZONE[c]! * o) * (b - a);
        }
        for (let c = 0; c < 3; c++) left[(i * STEPS_MU + j) * 3 + c] = Math.exp(-sum[c]!);
      }
    }
    for (let i = 0; i < MANY_H; i++) for (let j = 0; j < MANY_MU; j++) this.bounces(i, j);
  }

  /** Share of a light outside the air that arrives at height `h` from a direction with sine `mu`. The disc sinks below the horizon bit by bit. */
  through(h: number, mu: number): Vec3 {
    const low = horizon(h);
    const seen = clamp((mu - low) / 0.0093 + 0.5, 0, 1);
    if (seen <= 0) return [0, 0, 0];
    const y = Math.sqrt(clamp(h / 100, 0, 1)) * (STEPS_H - 1);
    const x = Math.sqrt(clamp((mu - low) / (1 - low), 0, 1)) * (STEPS_MU - 1);
    const [i, j] = [Math.min(STEPS_H - 2, Math.floor(y)), Math.min(STEPS_MU - 2, Math.floor(x))];
    const [f, g] = [y - i, x - j];
    const at = (a: number, b: number, c: number) => this.left[(a * STEPS_MU + b) * 3 + c]!;
    const of = (c: number) => seen * lerp(lerp(at(i, j, c), at(i, j + 1, c), g), lerp(at(i + 1, j, c), at(i + 1, j + 1, c), g), f);
    return [of(0), of(1), of(2)];
  }

  private bounces(i: number, j: number): void {
    const h = 0.2 + 60 * (i / (MANY_H - 1)) ** 2;
    const sun = MU_LOW + (1 - MU_LOW) * (j / (MANY_MU - 1));
    const flat = Math.sqrt(1 - sun * sun);
    const once = [0, 0, 0];
    const again = [0, 0, 0];
    const [POLAR, ROUND] = [8, 4];
    for (let a = 0; a < POLAR; a++) {
      const mu = ((a + 0.5) / POLAR) * 2 - 1;
      const s = Math.sqrt(1 - mu * mu);
      for (let b = 0; b < ROUND; b++) {
        const cs = mu * sun + s * flat * Math.cos(((b + 0.5) / ROUND) * Math.PI);
        const down = wayTo(h, mu, GROUND);
        const land = mu < 0 && down >= 0;
        const end = land ? down : wayTo(h, mu, TOP);
        const t = [1, 1, 1];
        for (let k = 0; k < 14; k++) {
          const [p, q] = [(k / 14) ** 2 * end, ((k + 1) / 14) ** 2 * end];
          const w = (p + q) / 2;
          const at = Math.max(0, heightAt(h, mu, w));
          const [r, m, o] = thin(at);
          const lit = this.through(at, clamp(((GROUND + h) * sun + w * cs) / (GROUND + at), -1, 1));
          for (let c = 0; c < 3; c++) {
            const throws = AIR[c]! * r + DUST * m;
            const takes = throws + DUST_TAKES * m + OZONE[c]! * o;
            const pass = Math.exp(-takes * (q - p));
            const share = (t[c]! * (throws * (1 - pass))) / Math.max(takes, 1e-9);
            once[c]! += (share * lit[c]!) / (4 * Math.PI);
            again[c]! += share;
            t[c]! *= pass;
          }
        }
        if (land) {
          const up = clamp(((GROUND + h) * sun + end * cs) / GROUND, -1, 1);
          const lit = this.through(0, up);
          for (let c = 0; c < 3; c++) once[c]! += (t[c]! * lit[c]! * Math.max(up, 0) * SNOWY) / Math.PI;
        }
      }
    }
    const n = POLAR * ROUND;
    for (let c = 0; c < 3; c++) this.many[(i * MANY_MU + j) * 3 + c] = once[c]! / n / (1 - Math.min(0.97, again[c]! / n));
  }
  private often(h: number, sun: number, c: number): number {
    const y = Math.sqrt(clamp((h - 0.2) / 60, 0, 1)) * (MANY_H - 1);
    const x = clamp((sun - MU_LOW) / (1 - MU_LOW), 0, 1) * (MANY_MU - 1);
    const [i, j] = [Math.min(MANY_H - 2, Math.floor(y)), Math.min(MANY_MU - 2, Math.floor(x))];
    const at = (a: number, b: number) => this.many[(a * MANY_MU + b) * 3 + c]!;
    return lerp(lerp(at(i, j), at(i, j + 1), x - j), lerp(at(i + 1, j), at(i + 1, j + 1), x - j), y - i);
  }

  /** How bright a cloudless sky is in one direction, for a light of strength 1 outside the air. `cs`: cosine between the two. */
  sky(mu: number, sun: number, cs: number, steps = 18): Vec3 {
    const h = 0.25;
    const end = wayTo(h, mu, TOP);
    const byAir = (3 / (16 * Math.PI)) * (1 + cs * cs);
    const g = 0.78;
    const byDust = ((3 / (8 * Math.PI)) * (1 - g * g) * (1 + cs * cs)) / ((2 + g * g) * (1 + g * g - 2 * g * cs) ** 1.5);
    const out: Vec3 = [0, 0, 0];
    const t = [1, 1, 1];
    for (let k = 0; k < steps; k++) {
      const [p, q] = [(k / steps) ** 2 * end, ((k + 1) / steps) ** 2 * end];
      const w = (p + q) / 2;
      const at = Math.max(0, heightAt(h, mu, w));
      const [r, m, o] = thin(at);
      const here = clamp(((GROUND + h) * sun + w * cs) / (GROUND + at), -1, 1);
      const lit = this.through(at, here);
      for (let c = 0; c < 3; c++) {
        const throws = AIR[c]! * r + DUST * m;
        const takes = throws + DUST_TAKES * m + OZONE[c]! * o;
        const pass = Math.exp(-takes * (q - p));
        const light = lit[c]! * (AIR[c]! * r * byAir + DUST * m * byDust) + this.often(at, here, c) * throws;
        out[c]! += (t[c]! * light * (1 - pass)) / Math.max(takes, 1e-9);
        t[c]! *= pass;
      }
    }
    return out;
  }
}

/** Size of a picture of the whole sky, all around and from the horizon up. */
export const DOME: [number, number] = [64, 32];
/** Height above the horizon for a row of it, as an angle. Rows lie closest where most happens. */
export const domeAngle = (v: number): number => v ** 1.5 * (Math.PI / 2);

/** A light in the sky: where it stands, and its colour and strength outside the air. */
export interface Lantern {
  toward: Vec3;
  light: Vec3;
}

/** Paints the cloudless sky under some lights, a few rows at a time. */
export function* paintDome(air: Air, lights: Lantern[]): Generator<undefined, Float32Array, unknown> {
  const [w, h] = DOME;
  const out = new Float32Array(w * h * 3);
  // The same to the left and right of each light, so half a turn is enough.
  const HALF = 18;
  const ring = new Float32Array((HALF + 1) * 3);
  for (let y = 0; y < h; y++) {
    const el = domeAngle((y + 0.5) / h);
    const [mu, flat] = [Math.sin(el), Math.cos(el)];
    for (const { toward: d, light } of lights) {
      const side = Math.hypot(d[0], d[2]);
      for (let k = 0; k <= HALF; k++) {
        // Finest near the light itself.
        const c = air.sky(mu, d[1], clamp(mu * d[1] + flat * side * Math.cos((k / HALF) ** 1.5 * Math.PI), -1, 1));
        for (let i = 0; i < 3; i++) ring[k * 3 + i] = c[i]! * light[i]!;
      }
      const from = Math.atan2(d[2], d[0]);
      for (let x = 0; x < w; x++) {
        let a = Math.abs(((x + 0.5) / w) * 2 * Math.PI - from) % (2 * Math.PI);
        if (a > Math.PI) a = 2 * Math.PI - a;
        const at = Math.min(HALF - 1e-6, (a / Math.PI) ** (2 / 3) * HALF);
        const k = Math.floor(at);
        for (let i = 0; i < 3; i++) out[(y * w + x) * 3 + i]! += lerp(ring[k * 3 + i]!, ring[k * 3 + 3 + i]!, at - k);
      }
    }
    yield;
  }
  return out;
}

/** For every dot of a sky, how much it adds to each of the nine colours of the light it casts. */
let shares: Float32Array | null = null;
function castShares(): Float32Array {
  const [w, h] = DOME;
  const out = new Float32Array(w * h * 9);
  for (let y = 0; y < h; y++) {
    const el = domeAngle((y + 0.5) / h);
    const high = domeAngle((y + 1) / h) - domeAngle(y / h);
    const [s, f] = [Math.sin(el), Math.cos(el)];
    const share = (f * high * 2 * Math.PI) / w;
    for (let x = 0; x < w; x++) {
      const a = ((x + 0.5) / w) * 2 * Math.PI;
      const d: Vec3 = [f * Math.cos(a), s, f * Math.sin(a)];
      const k = [
        0.282095 * Math.PI, ...[d[1], d[2], d[0]].map((v) => (0.488603 * v * 2 * Math.PI) / 3),
        ...[1.092548 * d[0] * d[1], 1.092548 * d[1] * d[2], 0.315392 * (3 * d[2] * d[2] - 1), 1.092548 * d[0] * d[2], 0.546274 * (d[0] * d[0] - d[1] * d[1])].map((v) => (v * Math.PI) / 4),
      ];
      out.set(k.map((v) => v * share), (y * w + x) * 9);
    }
  }
  return out;
}

/** Light that a sky casts on surfaces facing any way, as nine colours in the order the shaders use. */
export function castBy(dome: Float32Array): number[][] {
  shares ??= castShares();
  const sum = new Float64Array(27);
  for (let n = 0; n < DOME[0] * DOME[1]; n++) {
    const [r, g, b] = [dome[n * 3]!, dome[n * 3 + 1]!, dome[n * 3 + 2]!];
    for (let i = 0; i < 9; i++) {
      const k = shares[n * 9 + i]!;
      sum[i * 3]! += k * r;
      sum[i * 3 + 1]! += k * g;
      sum[i * 3 + 2]! += k * b;
    }
  }
  return Array.from({ length: 9 }, (_, i) => [sum[i * 3]!, sum[i * 3 + 1]!, sum[i * 3 + 2]!]);
}
