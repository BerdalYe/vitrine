import { v3, type Vec3 } from './vec';

/** Column-major 4x4 matrix. */
export type Mat4 = Float32Array;
export type Quat = [number, number, number, number];

export const mat4 = {
  identity(): Mat4 {
    return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  },

  mul(a: Mat4, b: Mat4): Mat4 {
    const o = new Float32Array(16);
    for (let c = 0; c < 4; c++)
      for (let r = 0; r < 4; r++) {
        let s = 0;
        for (let k = 0; k < 4; k++) s += a[k * 4 + r]! * b[c * 4 + k]!;
        o[c * 4 + r] = s;
      }
    return o;
  },

  /** Reverse-Z projection with an infinite far plane: near maps to 1, infinity to 0. */
  perspectiveReverseZ(tanHalfX: number, tanHalfY: number, near: number, shiftX = 0, shiftY = 0): Mat4 {
    const o = new Float32Array(16);
    o[0] = 1 / tanHalfX;
    o[5] = 1 / tanHalfY;
    o[8] = -shiftX;
    o[9] = -shiftY;
    o[11] = -1;
    o[14] = near;
    return o;
  },

  /** World-to-view for an eye looking at a target. */
  lookAt(eye: Vec3, target: Vec3, up: Vec3 = [0, 1, 0]): Mat4 {
    const f = v3.norm(v3.sub(target, eye));
    let r = v3.cross(f, up);
    if (v3.len(r) < 1e-6) r = v3.cross(f, [0, 0, 1]);
    r = v3.norm(r);
    const u = v3.cross(r, f);
    return new Float32Array([
      r[0], u[0], -f[0], 0,
      r[1], u[1], -f[1], 0,
      r[2], u[2], -f[2], 0,
      -v3.dot(r, eye), -v3.dot(u, eye), v3.dot(f, eye), 1,
    ]);
  },

  compose(t: Vec3, q: Quat, s: Vec3 | number = 1): Mat4 {
    const [x, y, z, w] = q;
    const [sx, sy, sz] = typeof s === 'number' ? [s, s, s] : s;
    return new Float32Array([
      (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
      2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
      2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
      t[0], t[1], t[2], 1,
    ]);
  },

  invert(m: Mat4): Mat4 {
    const a = Array.from({ length: 4 }, (_, r) => {
      const row = new Float64Array(8);
      for (let c = 0; c < 4; c++) row[c] = m[c * 4 + r]!;
      row[4 + r] = 1;
      return row;
    });
    for (let c = 0; c < 4; c++) {
      let p = c;
      for (let r = c + 1; r < 4; r++) if (Math.abs(a[r]![c]!) > Math.abs(a[p]![c]!)) p = r;
      if (Math.abs(a[p]![c]!) < 1e-20) throw new Error('mat4.invert: matrix is singular');
      [a[c], a[p]] = [a[p]!, a[c]!];
      const pivot = a[c]![c]!;
      for (let k = 0; k < 8; k++) a[c]![k]! /= pivot;
      for (let r = 0; r < 4; r++) {
        if (r === c) continue;
        const f = a[r]![c]!;
        if (f !== 0) for (let k = 0; k < 8; k++) a[r]![k]! -= f * a[c]![k]!;
      }
    }
    const o = new Float32Array(16);
    for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) o[c * 4 + r] = a[r]![4 + c]!;
    return o;
  },

  /** Transforms a point and divides by w. */
  project(m: Mat4, p: Vec3): [number, number, number, number] {
    const w = m[3]! * p[0] + m[7]! * p[1] + m[11]! * p[2] + m[15]!;
    const x = m[0]! * p[0] + m[4]! * p[1] + m[8]! * p[2] + m[12]!;
    const y = m[1]! * p[0] + m[5]! * p[1] + m[9]! * p[2] + m[13]!;
    const z = m[2]! * p[0] + m[6]! * p[1] + m[10]! * p[2] + m[14]!;
    return [x / w, y / w, z / w, w];
  },

  point(m: Mat4, p: Vec3): Vec3 {
    return [
      m[0]! * p[0] + m[4]! * p[1] + m[8]! * p[2] + m[12]!,
      m[1]! * p[0] + m[5]! * p[1] + m[9]! * p[2] + m[13]!,
      m[2]! * p[0] + m[6]! * p[1] + m[10]! * p[2] + m[14]!,
    ];
  },
};

export const quat = {
  identity: (): Quat => [0, 0, 0, 1],
  axisAngle(axis: Vec3, angle: number): Quat {
    const a = v3.norm(axis);
    const s = Math.sin(angle / 2);
    return [a[0] * s, a[1] * s, a[2] * s, Math.cos(angle / 2)];
  },
  mul(a: Quat, b: Quat): Quat {
    return [
      a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
      a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
      a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
      a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
    ];
  },
};
