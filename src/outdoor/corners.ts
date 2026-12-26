/**
 * Small things are made up corner by corner in their shaders, three for every triangle, and most corners belong to several
 * triangles. These lists send each corner through the shader once and let all its triangles share it.
 */

/** The faces of a ball of twenty sides, by its twelve corners. `litter.wgsl` cuts each into four. */
export const FACES: readonly (readonly [number, number, number])[] = [
  [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
  [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
];

/** Tufts of grass: blades in each, and pieces along a blade. */
export const BLADES = 13;
const PIECES = 3;

/** For each of `count` corners the first one that `name` calls the same. */
function shared(count: number, name: (id: number) => string): Uint32Array<ArrayBuffer> {
  const first = new Map<string, number>();
  return Uint32Array.from({ length: count }, (_, id) => {
    const key = name(id);
    if (!first.has(key)) first.set(key, id);
    return first.get(key)!;
  });
}

/** `n` squares of two triangles, in the order the shaders name their corners. */
export function squares(n: number): Uint32Array<ArrayBuffer> {
  return Uint32Array.from({ length: n * 6 }, (_, i) => Math.floor(i / 6) * 6 + [0, 1, 2, 0, 2, 5][i % 6]!);
}

/** The ball: 80 triangles on 42 corners. */
export function ball(): Uint32Array<ArrayBuffer> {
  return shared(FACES.length * 12, (id) => {
    const [a, b, c] = FACES[Math.floor(id / 12)]!;
    const middle = (x: number, y: number) => `${Math.min(x, y)} ${Math.max(x, y)}`;
    return [`${a}`, middle(a, b), middle(c, a), middle(a, b), `${b}`, middle(b, c), middle(c, a), middle(b, c), `${c}`, middle(a, b), middle(b, c), middle(c, a)][id % 12]!;
  });
}

/** A tuft of grass: where one piece of a blade ends the next begins. */
export function tuft(): Uint32Array<ArrayBuffer> {
  return shared(BLADES * PIECES * 6, (id) => {
    const [side, up] = [[-1, 0], [1, 0], [1, 1], [-1, 0], [1, 1], [-1, 1]][id % 6]!;
    return `${Math.floor(id / (PIECES * 6))} ${Math.floor((id % (PIECES * 6)) / 6) + up!} ${side}`;
  });
}
