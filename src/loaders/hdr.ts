import type { HdrImage } from '../render/environment';

const fail = (why: string): never => {
  throw new Error(`HDR: ${why}`);
};

const float = new Float32Array(1);
const bits = new Uint32Array(float.buffer);
/** Nearest half float, clamped to the largest finite one. */
export function toHalf(x: number): number {
  float[0] = Math.min(Math.max(x, -65504), 65504);
  const b = bits[0]!;
  const sign = (b >>> 16) & 0x8000;
  const e = ((b >>> 23) & 0xff) - 112;
  const m = b & 0x7fffff;
  if (e <= 0) return e < -10 ? sign : sign | (((m | 0x800000) >> (1 - e)) + 0x1000 >> 13);
  return sign | (((e << 23) | m) + 0x1000 >> 13);
}

/** Reads a Radiance .hdr panorama, the usual format for photographed light. */
export function parseHDR(file: ArrayBuffer | Uint8Array): HdrImage {
  const b = file instanceof Uint8Array ? file : new Uint8Array(file);
  let at = 0;
  const line = (): string => {
    let s = '';
    while (at < b.length && b[at] !== 10) s += String.fromCharCode(b[at++]!);
    if (at++ >= b.length) fail('the header is cut off');
    return s.trim();
  };
  if (!line().startsWith('#?')) fail('this is not a Radiance picture');
  for (let s = line(); s !== ''; s = line())
    if (s.startsWith('FORMAT=') && s !== 'FORMAT=32-bit_rle_rgbe') fail(`${s.slice(7)} is not supported`);
  const size = /^-Y (\d+) \+X (\d+)$/.exec(line()) ?? fail('only pictures stored top to bottom, left to right are supported');
  const [height, width] = [Number(size[1]), Number(size[2])];
  if (!width || !height || width * height > 1 << 27) fail(`cannot use a size of ${width} by ${height}`);

  const data = new Uint16Array(width * height * 4);
  const row = new Uint8Array(width * 4);
  const next = (): number => (at < b.length ? b[at++]! : fail('the picture is cut off'));
  const one = toHalf(1);
  for (let y = 0; y < height; y++) {
    if (width >= 8 && width < 32768 && b[at] === 2 && b[at + 1] === 2 && (b[at + 2]! << 8 | b[at + 3]!) === width) {
      at += 4;
      for (let c = 0; c < 4; c++)
        for (let x = 0; x < width; ) {
          let n = next();
          const run = n > 128;
          if (run) n -= 128;
          if (n === 0 || x + n > width) fail('a row is damaged');
          if (run) for (const v = next(); n > 0; n--) row[x++ * 4 + c] = v;
          else for (; n > 0; n--) row[x++ * 4 + c] = next();
        }
    } else {
      // Plain pixels, or the older scheme where (1, 1, 1, n) repeats the pixel before it.
      for (let x = 0, shift = 0; x < width; ) {
        const p = [next(), next(), next(), next()];
        if (p[0] === 1 && p[1] === 1 && p[2] === 1 && x > 0) {
          const n = p[3]! << shift;
          if (x + n > width) fail('a row is damaged');
          for (let i = 0; i < n; i++, x++) row.copyWithin(x * 4, x * 4 - 4, x * 4);
          shift += 8;
        } else {
          row.set(p, x++ * 4);
          shift = 0;
        }
      }
    }
    for (let x = 0; x < width; x++) {
      const e = row[x * 4 + 3]!;
      const scale = e ? 2 ** (e - 136) : 0;
      const o = (y * width + x) * 4;
      for (let c = 0; c < 3; c++) data[o + c] = toHalf(row[x * 4 + c]! * scale);
      data[o + 3] = one;
    }
  }
  return { width, height, data };
}

export async function loadHDR(url: string): Promise<HdrImage> {
  const r = await fetch(url);
  return r.ok ? parseHDR(await r.arrayBuffer()) : fail(`${url} answered ${r.status}`);
}
