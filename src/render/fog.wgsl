#include "lights"
// Haze in a camera-shaped grid: how much light each cell scatters towards the eye.
@group(1) @binding(0) var histTex: texture_3d<f32>;
@group(1) @binding(1) var dustTex: texture_3d<f32>;
@group(1) @binding(2) var dst: texture_storage_3d<rgba16float, write>;
#include "froxel"

@compute @workgroup_size(4, 4, 4) fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(dst);
  if (any(id >= size)) { return; }
  let j = fract(vec3f(ign(vec2f(id.xy), 0u) + f32(id.z) * 0.618, ign(vec2f(id.yx) + 13.0, 0u), ign(vec2f(id.xy) + 29.0, 0u))
    + f32(frame.frame % 32u) * vec3f(0.8191725, 0.6710436, 0.5497005));
  let uv = (vec2f(id.xy) + j.xy) / vec2f(size.xy);
  let ray = viewRay(uv);
  let P = frame.camPos + ray * froxelDepth((f32(id.z) + j.z) / f32(size.z));
  let V = -normalize(ray);
  var density = frame.fogDensity * exp(-max(P.y - frame.fog.z, 0.0) * frame.fog.y);
  // Haze is never even; slow drifts make shafts look like air rather than like a gradient.
  let drift = noise(P * 0.11 + vec3f(0.013, 0.004, 0.009) * frame.time, 0.0).x;
  density *= sat(1.0 + drift * 1.1);
  var glow = vec3f(0.0);
  if (frame.fog.w > 0.0) {
    let q = (P - frame.dustMin) / frame.dustSize;
    if (all(q > vec3f(0.0)) && all(q < vec3f(1.0))) {
      let dust = textureSampleLevel(dustTex, sClamp, q, 0.0);
      density += max(dust.x, 0.0) * frame.fog.w;
      glow = blackbody(dust.y) * max(dust.x, 0.0) * frame.fog.w * 0.6;
    }
  }
  if (submergedCell(P)) { density = 0.0; }
  var L = vec3f(0.0);
  let g = frame.fog.x;
  if (frame.sun.extent.w > 0.5) {
    // Two lobes: a forward flare plus an even part, as real dust has.
    let c = dot(-frame.sun.dir, V);
    let phase = mix(phaseHG(c, g), 1.0 / (4.0 * PI), 0.35);
    L += frame.sun.irradiance * phase * sunShadow(P, frame.sun.dir, 1, 0.0);
  }
  for (var i = 0u; i < frame.lightCount; i++) {
    let to = frame.lights[i].center - P;
    let d2 = dot(to, to);
    let dir = to / sqrt(d2);
    let facing = sat(-dot(dir, frame.lights[i].n));
    let area = 4.0 * frame.lights[i].halfU * frame.lights[i].halfV;
    let solid = area * facing / (d2 + area * 0.25);
    if (solid > 0.0) {
      L += frame.lights[i].radiance * solid * phaseHG(dot(-dir, V), g) * rectShadow(i, P, dir, 1, vec2f(0.5));
    }
  }
  L += probeLightFast(P, select(V, vec3f(0.0, 1.0, 0.0), j.x > 0.5), j.yzx);
  var now = vec4f(L * frame.fogAlbedo * density + glow, density);

  let center = frame.camPos + viewRay((vec2f(id.xy) + 0.5) / vec2f(size.xy)) * froxelDepth((f32(id.z) + 0.5) / f32(size.z));
  let clip = frame.prevViewProj * vec4f(center, 1.0);
  let prev = vec3f(clip.x / clip.w * 0.5 + 0.5, 0.5 - clip.y / clip.w * 0.5, froxelSlice(clip.w));
  if (frame.frame > 1u && clip.w > 0.0 && all(prev > vec3f(0.0)) && all(prev < vec3f(1.0))) {
    now = mix(textureSampleLevel(histTex, sClamp, prev, 0.0), now, 0.1);
  }
  textureStore(dst, id, now);
}
fn submergedCell(P: vec3f) -> bool { return frame.water.y > 0.5 && P.y < frame.water.x; }
