#include "scene"
// Fells beyond the valley: forest at the foot, bare snow above.
@group(1) @binding(0) var<storage, read> points: array<vec4f>;
@group(1) @binding(1) var<storage, read> normals: array<vec4f>;
struct Out { @builtin(position) pos: vec4f, @location(0) world: vec3f, @location(1) prev: vec4f, @location(2) n: vec3f, @location(3) bare: f32 }
@vertex fn vs(@builtin(vertex_index) id: u32) -> Out {
  let p = points[id];
  var o: Out;
  o.pos = frame.viewProj * vec4f(p.xyz, 1.0);
  o.world = p.xyz;
  o.prev = frame.prevViewProj * vec4f(p.xyz, 1.0);
  o.n = normals[id].xyz;
  o.bare = p.w;
  return o;
}
struct Targets { @location(0) color: vec4f, @location(1) velocity: vec2f }
@fragment fn fs(v: Out) -> Targets {
  let p = v.world;
  let a = textureSample(snowTex, sWrap, p.xz / 390.0, SNOW_LUMPS);
  let b = textureSample(snowTex, sWrap, p.zx / 1700.0 + p.y / 3000.0, SNOW_SOFT);
  let c = textureSample(snowTex, sWrap, vec2f(p.x + p.z, p.y * 2.2) / 74.0, SNOW_GRIT);
  let bare = smoothstep(0.3, 0.7, v.bare + (a.z - 0.5) * 0.9 + (b.z - 0.5) * 0.6);
  var n = normalize(v.n + vec3f(a.x - 0.5, 0.0, a.y - 0.5) * 0.9 + vec3f(b.x - 0.5, 0.0, b.y - 0.5) * 1.2);
  let forest = mix(vec3f(0.05, 0.075, 0.085), vec3f(0.42, 0.45, 0.50), smoothstep(0.35, 0.8, c.z * 0.7 + a.z * 0.4));
  let color = mix(forest, vec3f(0.87, 0.89, 0.92), bare);
  let nl = sat((dot(n, frame.sunDir) + 0.12) / 1.12);
  var out = color * (frame.sunLight * nl + skyLight(n) + groundLight(n) * 0.5) / PI;
  return Targets(vec4f(throughAir(out, p), 1.0), motion(v.pos.xy, v.prev));
}
