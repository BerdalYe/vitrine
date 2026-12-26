import { describe, expect, it } from 'vitest';
import { preprocess, reflect, registerChunk } from '../../src/core/shader';
import thrown from '../../src/outdoor/shaders/thrown.wgsl?raw';

for (const name of ['scene', 'plume']) registerChunk(name, '');

describe('the shader of thrown snow', () => {
  const code = preprocess(thrown, {});
  // A phone's chip read the size of a grain wrongly from a list that another program on it had filled: crumbs of a few
  // millimetres covered the whole picture, and drawing them took all its time.
  it('works out for itself how a grain looks and reads nothing but the grains', () => {
    const lists = reflect(code, 1).filter((b) => b.kind.type === 'buffer' && b.kind.access !== 'uniform').map((b) => b.name);
    expect(lists).toEqual(['grains']);
  });
  it('draws none larger than any of them can be', () => {
    const largest = Number(/const LARGEST = ([\d.]+);/.exec(code)?.[1]);
    // The heaviest wisp there is (see Burst.size, boughs.ts) once it has spread out, and hardly more.
    const wisp = 0.013 * (1.7 + 4.3) * 8;
    expect(largest).toBeGreaterThan(wisp);
    expect(largest).toBeLessThan(1);
    expect(code).toMatch(/let size = min\([^;]*, LARGEST\);/);
  });
});
