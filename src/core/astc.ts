/** Tables for packing ASTC blocks whose colours have 192 steps (a trit and six bits) or 48 (a trit and four bits). */

/** What a step, `trit * 64 + bits`, means out of 255. */
export function unquantize192(step: number): number {
  const [trit, bits] = [step >> 6, step & 63];
  const a = bits & 1 ? 0x1ff : 0;
  // Bits f e d c b of "fedcba" land at the top, f once more at the bottom.
  const b = ((bits >> 1) << 4) | (bits >> 5);
  const t = (trit * 5 + b) ^ a;
  return (a & 0x80) | (t >> 2);
}

/** The same for 48 steps, `trit * 16 + bits`. */
export function unquantize48(step: number): number {
  const [trit, bits] = [step >> 4, step & 15];
  const a = bits & 1 ? 0x1ff : 0;
  const b = ((bits >> 1) << 6) | (bits >> 1);
  const t = (trit * 22 + b) ^ a;
  return (a & 0x80) | (t >> 2);
}

/** The five trits that a byte stands for. */
export function trits(T: number): [number, number, number, number, number] {
  const bit = (x: number, i: number) => (x >> i) & 1;
  let c: number;
  let [t4, t3] = [0, 0];
  if (((T >> 2) & 7) === 7) {
    c = (((T >> 5) & 7) << 2) | (T & 3);
    t4 = t3 = 2;
  } else {
    c = T & 31;
    if (((T >> 5) & 3) === 3) [t4, t3] = [2, bit(T, 7)];
    else [t4, t3] = [bit(T, 7), (T >> 5) & 3];
  }
  let [t2, t1, t0] = [0, 0, 0];
  if ((c & 3) === 3) [t2, t1, t0] = [2, bit(c, 4), (bit(c, 3) << 1) | (bit(c, 2) & (1 - bit(c, 3)))];
  else if (((c >> 2) & 3) === 3) [t2, t1, t0] = [2, 2, c & 3];
  else [t2, t1, t0] = [bit(c, 4), (c >> 2) & 3, (bit(c, 1) << 1) | (bit(c, 0) & (1 - bit(c, 1)))];
  return [t0, t1, t2, t3, t4];
}

/** 0: nearest step for each of 0..255; 256: what each step means; 448: the byte for five trits, t0 + 3 t1 + 9 t2 + 27 t3 + 81 t4;
 * 691: nearest of 48 steps for each of 0..255; 947: what each of those means. */
export function astcTables(): Uint32Array<ArrayBuffer> {
  const out = new Uint32Array(256 + 192 + 243 + 256 + 48);
  const steps = (count: number, means: (step: number) => number, near: number, at: number) => {
    const value = Array.from({ length: count }, (_, i) => means(i));
    for (let v = 0; v < 256; v++) {
      let best = 0;
      for (let i = 1; i < count; i++) if (Math.abs(value[i]! - v) < Math.abs(value[best]! - v)) best = i;
      out[near + v] = best;
    }
    out.set(value, at);
  };
  steps(192, unquantize192, 0, 256);
  steps(48, unquantize48, 691, 947);
  // Going down leaves the smallest byte for each set, whose upper bits are zero when the last trits are: short groups rely on it.
  for (let T = 255; T >= 0; T--) {
    const t = trits(T);
    out[448 + t[0] + 3 * t[1] + 9 * t[2] + 27 * t[3] + 81 * t[4]] = T;
  }
  return out;
}
