import { describe, expect, it } from 'vitest';
import { preprocess, reflect, registerChunk } from '../../src/core/shader';

registerChunk('a', '#include "b"\nconst A = 1;');
registerChunk('b', 'const B = 2;');

describe('preprocess', () => {
  it('includes each chunk once, even when reached twice', () => {
    const out = preprocess('#include "a"\n#include "b"\nfn main() {}');
    expect(out.match(/const B = 2;/g)).toHaveLength(1);
    expect(out.indexOf('const B')).toBeLessThan(out.indexOf('const A'));
  });
  it('names the missing include', () => {
    expect(() => preprocess('#include "nope"')).toThrow('nope');
  });
  it('nests conditionals', () => {
    const src = '#if X\nx\n#if Y\nxy\n#else\nx-only\n#endif\n#else\nnone\n#endif\n#if !Y\nnoty\n#endif';
    expect(preprocess(src, { X: true, Y: true }).split('\n')).toEqual(['x', 'xy']);
    expect(preprocess(src, { X: true }).split('\n')).toEqual(['x', 'x-only', 'noty']);
    expect(preprocess(src, {}).split('\n')).toEqual(['none', 'noty']);
  });
  it('rejects an unclosed conditional', () => {
    expect(() => preprocess('#if X\nx')).toThrow('unclosed');
  });
  it('substitutes numeric defines', () => {
    expect(preprocess('array<f32, $N>', { N: 12 })).toBe('array<f32, 12>');
  });
});

describe('reflect', () => {
  const code = `
@group(0) @binding(0) var<uniform> other: Frame;
@group(1) @binding(0) var<uniform> params: Params;
@group(1) @binding(1) var<storage, read> a: array<f32>;
@group(1) @binding(2) var<storage, read_write> b: array<f32>;
@group(1) @binding(3) var src: texture_2d<f32>;
@group(1) @binding(4) var loaded: texture_2d<f32>;
@group(1) @binding(5) var dst: texture_storage_3d<rgba16float, write>;
@group(1) @binding(6) var smp: sampler;
@group(1) @binding(7) var depth: texture_depth_2d_array;
// @group(1) @binding(8) var commented: sampler;
fn main() { let x = textureSampleLevel(src, smp, uv, 0.0); let y = textureLoad(loaded, p, 0); }`;
  it('finds every live binding of the group with its kind', () => {
    const r = Object.fromEntries(reflect(code, 1).map((b) => [b.name, b.kind]));
    expect(Object.keys(r)).toEqual(['params', 'a', 'b', 'src', 'loaded', 'dst', 'smp', 'depth']);
    expect(r['params']).toEqual({ type: 'buffer', access: 'uniform' });
    expect(r['a']).toEqual({ type: 'buffer', access: 'read-only-storage' });
    expect(r['b']).toEqual({ type: 'buffer', access: 'storage' });
    expect(r['src']).toEqual({ type: 'texture', dim: '2d', sample: 'float' });
    expect(r['loaded']).toEqual({ type: 'texture', dim: '2d', sample: 'unfilterable-float' });
    expect(r['dst']).toEqual({ type: 'storageTexture', dim: '3d', format: 'rgba16float', access: 'write-only' });
    expect(r['smp']).toEqual({ type: 'sampler', sampler: 'filtering' });
    expect(r['depth']).toEqual({ type: 'texture', dim: '2d-array', sample: 'depth' });
  });
});
