/** Smooth random hills: repeatable noise for shaping land. */

const COS = Float64Array.from({ length: 256 }, (_, i) => Math.cos((i / 256) * Math.PI * 2));
const SIN = Float64Array.from({ length: 256 }, (_, i) => Math.sin((i / 256) * Math.PI * 2));

const hash = (x: number, y: number, seed: number): number => {
  let h = Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1) ^ Math.imul(seed, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return h >>> 24;
};

/** Gradient noise, about -0.7..0.7, one hill per unit of distance. */
export function noise2(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  let g = hash(ix, iy, seed);
  const a = COS[g]! * fx + SIN[g]! * fy;
  g = hash(ix + 1, iy, seed);
  const b = COS[g]! * (fx - 1) + SIN[g]! * fy;
  g = hash(ix, iy + 1, seed);
  const c = COS[g]! * fx + SIN[g]! * (fy - 1);
  g = hash(ix + 1, iy + 1, seed);
  const d = COS[g]! * (fx - 1) + SIN[g]! * (fy - 1);
  const top = a + (b - a) * u;
  return top + (c + (d - c) * u - top) * v;
}

/** Several sizes of hills on top of each other. */
export function fbm(x: number, y: number, seed: number, octaves: number, gain = 0.5): number {
  let sum = 0;
  let amp = 1;
  for (let o = 0; o < octaves; o++) {
    sum += noise2(x, y, seed + o) * amp;
    // Turning each layer hides the grid the noise is made on.
    const nx = x * 1.62 + y * 1.18;
    y = y * 1.62 - x * 1.18;
    x = nx;
    amp *= gain;
  }
  return sum;
}

/** Sharp crests, for mountains; 0..1. */
export function ridges(x: number, y: number, seed: number, octaves: number): number {
  let sum = 0;
  let amp = 0.5;
  let carry = 1;
  for (let o = 0; o < octaves; o++) {
    const n = 1 - Math.min(1, Math.abs(noise2(x, y, seed + o)) * 1.9);
    sum += n * n * amp * carry;
    carry = Math.min(1, n * n * 1.6);
    const nx = x * 1.6 + y * 1.2;
    y = y * 1.6 - x * 1.2;
    x = nx;
    amp *= 0.5;
  }
  return sum;
}
