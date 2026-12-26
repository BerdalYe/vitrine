import { describe, expect, it } from 'vitest';
import { ball, BLADES, FACES, squares, tuft } from '../../src/outdoor/corners';
import litter from '../../src/outdoor/shaders/litter.wgsl?raw';

const QUAD = [[-1, 0], [1, 0], [1, 1], [-1, 0], [1, 1], [-1, 1]] as const;

describe('corners shared between triangles', () => {
  it('draws the same squares with four corners each', () => {
    const list = squares(300);
    expect(list.length).toBe(1800);
    list.forEach((id, i) => {
      expect(Math.floor(id / 6)).toBe(Math.floor(i / 6));
      expect(QUAD[id % 6]).toEqual(QUAD[i % 6]);
    });
    expect(new Set(list).size).toBe(1200);
  });

  it('draws the same ball with 42 corners', () => {
    const T = 1.618034;
    const corner = [[-1, T, 0], [1, T, 0], [-1, -T, 0], [1, -T, 0], [0, -1, T], [0, 1, T], [0, -1, -T], [0, 1, -T], [T, 0, -1], [T, 0, 1], [-T, 0, -1], [-T, 0, 1]];
    const norm = (v: number[]) => v.map((x) => x / Math.hypot(...v));
    const half = (a: number[], b: number[]) => norm(a.map((x, i) => x + b[i]!));
    // As the shader has it.
    const place = (id: number) => {
      const [a, b, c] = FACES[Math.floor(id / 12)]!.map((k) => norm(corner[k]!)) as [number[], number[], number[]];
      const [ab, bc, ca] = [half(a, b), half(b, c), half(c, a)];
      return [a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca][id % 12]!;
    };
    const list = ball();
    expect(list.length).toBe(240);
    list.forEach((id, i) => expect(place(id)).toEqual(place(i)));
    expect(new Set(list).size).toBe(42);
    expect(litter).toContain('array<vec3u, 20>($FACES)');
  });

  it('draws the same blades of grass, each piece beginning where the last one ends', () => {
    const place = (id: number) => {
      const [side, up] = QUAD[id % 6]!;
      return [Math.floor(id / 18), side, (Math.floor((id % 18) / 6) + up) / 3];
    };
    const list = tuft();
    expect(list.length).toBe(BLADES * 18);
    list.forEach((id, i) => expect(place(id)).toEqual(place(i)));
    expect(new Set(list).size).toBe(BLADES * 8);
    expect(litter).toContain('id / 18u');
  });
});
