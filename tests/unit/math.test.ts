import { expect, it } from 'vitest';
import { mat4, quat } from '../../src/math/mat';
import type { Vec3 } from '../../src/math/vec';

it('reverse-Z projection maps near to 1 and far to 0', () => {
  const p = mat4.perspectiveReverseZ(1, 0.5, 0.1);
  expect(mat4.project(p, [0, 0, -0.1])[2]).toBeCloseTo(1, 5);
  expect(mat4.project(p, [0, 0, -1e6])[2]).toBeCloseTo(0, 5);
  expect(mat4.project(p, [2, 1, -2])[0]).toBeCloseTo(1, 5);
  expect(mat4.project(p, [2, 1, -2])[1]).toBeCloseTo(1, 5);
});

it('lens shift moves the picture by exactly the shift', () => {
  const p = mat4.perspectiveReverseZ(1, 1, 0.1, 0.4, -0.2);
  const q = mat4.project(p, [0, 0, -5]);
  expect(q[0]).toBeCloseTo(0.4, 5);
  expect(q[1]).toBeCloseTo(-0.2, 5);
});

it('invert undoes a general transform', () => {
  const m = mat4.mul(
    mat4.perspectiveReverseZ(0.7, 0.4, 0.05),
    mat4.mul(mat4.lookAt([3, 2, 5], [0, 1, 0]), mat4.compose([1, 2, 3], quat.axisAngle([1, 2, 3], 1.1), [1, 2, 0.5])),
  );
  const i = mat4.mul(m, mat4.invert(m));
  mat4.identity().forEach((v, k) => expect(i[k]).toBeCloseTo(v, 4));
});

it('lookAt puts the target on the view axis', () => {
  const eye: Vec3 = [3, 2, 5];
  const p = mat4.point(mat4.lookAt(eye, [0, 1, 0]), [0, 1, 0]);
  expect(p[0]).toBeCloseTo(0, 5);
  expect(p[1]).toBeCloseTo(0, 5);
  expect(p[2]).toBeCloseTo(-Math.hypot(3, 1, 5), 4);
});
