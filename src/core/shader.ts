/** WGSL preprocessing: `#include "name"`, `#if FLAG / #else / #endif`, and binding reflection. */

export type Defines = Record<string, boolean | number>;

export type BindingKind =
  | { type: 'buffer'; access: GPUBufferBindingType }
  | { type: 'texture'; dim: GPUTextureViewDimension; sample: GPUTextureSampleType }
  | { type: 'storageTexture'; dim: GPUTextureViewDimension; format: GPUTextureFormat; access: GPUStorageTextureAccess }
  | { type: 'sampler'; sampler: GPUSamplerBindingType };

export interface Binding {
  name: string;
  binding: number;
  kind: BindingKind;
}

const chunks = new Map<string, string>();

export function registerChunk(name: string, wgsl: string): void {
  chunks.set(name, wgsl);
}

export function preprocess(source: string, defines: Defines = {}): string {
  const seen = new Set<string>();
  const expand = (src: string, from: string): string => {
    const out: string[] = [];
    const stack: { live: boolean; parent: boolean }[] = [];
    const live = () => stack.every((s) => s.live);
    for (const line of src.split('\n')) {
      const directive = /^\s*#(\w+)\s*(.*?)\s*$/.exec(line);
      if (!directive) {
        if (live()) out.push(line);
        continue;
      }
      const [, op, arg] = directive as unknown as [string, string, string];
      if (op === 'if') {
        const m = /^(!?)(\w+)$/.exec(arg);
        if (!m) throw new Error(`Shader ${from}: cannot parse "#if ${arg}"`);
        const value = Boolean(defines[m[2]!]);
        stack.push({ live: m[1] ? !value : value, parent: live() });
      } else if (op === 'else') {
        const top = stack.at(-1);
        if (!top) throw new Error(`Shader ${from}: #else without #if`);
        top.live = !top.live;
      } else if (op === 'endif') {
        if (!stack.pop()) throw new Error(`Shader ${from}: #endif without #if`);
      } else if (op === 'include') {
        if (!live()) continue;
        const name = arg.replace(/^"|"$/g, '');
        if (seen.has(name)) continue;
        seen.add(name);
        const chunk = chunks.get(name);
        if (chunk === undefined) throw new Error(`Shader ${from}: unknown include "${name}"`);
        out.push(expand(chunk, name));
      } else {
        throw new Error(`Shader ${from}: unknown directive #${op}`);
      }
    }
    if (stack.length) throw new Error(`Shader ${from}: unclosed #if`);
    return out.join('\n');
  };
  let code = expand(source, 'main');
  for (const [k, v] of Object.entries(defines))
    if (typeof v === 'number') code = code.replace(new RegExp(`\\$${k}\\b`, 'g'), String(v));
  return code;
}

const VIEW_DIM: Record<string, GPUTextureViewDimension> = {
  '2d': '2d',
  '2d_array': '2d-array',
  '3d': '3d',
  cube: 'cube',
  cube_array: 'cube-array',
};

/** Reads the `@group(group)` declarations of a shader, so bind groups can be made by name. */
export function reflect(code: string, group: number): Binding[] {
  const clean = code.replace(/\/\/.*$/gm, '');
  const re = /@group\((\d+)\)\s*@binding\((\d+)\)\s*var(?:<([^>]+)>)?\s+(\w+)\s*:\s*([^;]+);/g;
  const out: Binding[] = [];
  for (const m of clean.matchAll(re)) {
    if (Number(m[1]) !== group) continue;
    const name = m[4]!;
    out.push({ name, binding: Number(m[2]), kind: kindOf(clean, name, m[3], m[5]!.trim()) });
  }
  return out;
}

function kindOf(code: string, name: string, space: string | undefined, type: string): BindingKind {
  if (space) {
    const [cls, access] = space.split(',').map((s) => s.trim());
    if (cls === 'uniform') return { type: 'buffer', access: 'uniform' };
    return { type: 'buffer', access: access === 'read_write' ? 'storage' : 'read-only-storage' };
  }
  if (type === 'sampler') return { type: 'sampler', sampler: 'filtering' };
  if (type === 'sampler_comparison') return { type: 'sampler', sampler: 'comparison' };
  let m = /^texture_storage_(\w+)<\s*(\w+)\s*,\s*(\w+)\s*>$/.exec(type);
  if (m) {
    const access = { write: 'write-only', read: 'read-only', read_write: 'read-write' }[m[3]!];
    return {
      type: 'storageTexture',
      dim: VIEW_DIM[m[1]!]!,
      format: m[2] as GPUTextureFormat,
      access: access as GPUStorageTextureAccess,
    };
  }
  m = /^texture_depth_(\w+)$/.exec(type);
  if (m) return { type: 'texture', dim: VIEW_DIM[m[1]!]!, sample: 'depth' };
  m = /^texture_(\w+?)<\s*(\w+)\s*>$/.exec(type);
  if (m) {
    // A texture that is only ever loaded may be a 32-bit float format, which cannot be filtered.
    const sampled = new RegExp(`texture(Sample|Gather)\\w*\\([^;]*\\b${name}\\b`).test(code);
    const sample = m[2] === 'u32' ? 'uint' : m[2] === 'i32' ? 'sint' : sampled ? 'float' : 'unfilterable-float';
    return { type: 'texture', dim: VIEW_DIM[m[1]!]!, sample };
  }
  throw new Error(`Cannot reflect binding "${name}: ${type}"`);
}
