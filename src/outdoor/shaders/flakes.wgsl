#include "scene"
#include "hull"
// Falling snow: one endless box of flakes around the camera, each drawn as the streak it leaves in one exposure.
// FAR: a second, larger box behind it. DUST: ice crystals that hang in cold clear air.
struct Params {
  wind: vec4f,      // and how long the shutter is open
  camVel: vec4f,
  box: vec4f,       // side of the box, amount, size of a pixel as an angle, 1 / height of the picture
  carried: vec4f,   // how far the wind has taken them all
}
@group(1) @binding(0) var<uniform> params: Params;
@group(1) @binding(1) var depthTex: texture_depth_2d;
@group(1) @binding(2) var hullTex: texture_3d<f32>;
@group(1) @binding(3) var smp: sampler;
/// Air goes round the car and takes the flakes along. What would fly through its outer layer flies past it, and what would go
/// deeper has hit it. Returns how far a flake is moved aside, and how much of it is still there.
const SKIN = 0.2;
fn roundCar(p: vec3f) -> vec4f {
  let q = (frame.carInverse * vec4f(p, 1.0)).xyz;
  let h = hullAt(q);
  if (h.w >= 0.55) { return vec4f(0.0, 0.0, 0.0, 1.0); }
  // None falls under the car.
  let under = q.y < 0.24 && abs(q.x) < 0.8 && abs(q.z) < 1.95;
  let out = h.xyz * mat3x3f(frame.carInverse[0].xyz, frame.carInverse[1].xyz, frame.carInverse[2].xyz);
  return vec4f(out * (0.55 * (h.w + SKIN) / (0.55 + SKIN) - h.w), select(smoothstep(-SKIN, 0.03 - SKIN, h.w), 0.0, under));
}
struct Out { @builtin(position) pos: vec4f, @location(0) uv: vec2f, @location(1) @interpolate(flat) c: vec4f, @location(2) depth: f32, @location(3) @interpolate(flat) long: f32 }
@vertex fn vs(@builtin(vertex_index) id: u32, @builtin(instance_index) inst: u32) -> Out {
  var o: Out;
  let h = pcg(inst * 7919u + 13u);
  let r = vec3f(u2f(h), u2f(pcg(h)), u2f(pcg(h + 77u)));
  let big = u2f(pcg(h + 191u));
  let side = params.box.x;
#if DUST
  let fall = vec3f(params.wind.x, -0.16 - 0.12 * big, params.wind.z);
#else
  let fall = vec3f(params.wind.x, -0.9 - 0.7 * big, params.wind.z);
#endif
  let sway = vec3f(sin(frame.time * 1.3 + r.x * 40.0), 0.0, cos(frame.time * 1.1 + r.y * 40.0)) * 0.25;
  let q = r * side + params.carried.xyz + vec3f(0.0, fall.y * frame.time, 0.0) + sway;
  // The box floats in front of the eye, so that few flakes fall where nobody looks.
  let middle = frame.camPos + frame.camFwd * side * 0.46;
  let off = fract((q - middle) / side) * side - side * 0.5;
  let aside = roundCar(middle + off);
  let p = middle + off + aside.xyz;
  let rel = p - frame.camPos;
  let vel = fall - params.camVel.xyz;
  let depth = dot(rel, frame.camFwd);
#if DUST
  let real = mix(0.0007, 0.0017, big);
#else
  // Most are single stars; where it is thick, whole clumps of them come down in between.
  let real = mix(0.0032, 0.0085, big * big) + 0.008 * smoothstep(0.93, 1.0, big);
#endif
  // Close to the lens a flake is out of focus and swells to a soft disc.
  let soft = 0.011 * sat(1.0 - depth / 3.2);
  let size = real + soft + max(depth, 0.0) * params.box.z * 0.6;
  // Every flat face that happens to point the right way sends a flash of the sun or of a lamp.
  let turn = sin(frame.time * (2.0 + 9.0 * r.x) + r.y * 90.0) * sin(frame.time * (1.3 + 5.0 * r.z) + r.x * 70.0);
  let flash = pow(abs(turn), 24.0);
  // Falling flakes leave a trail as long as the shutter is open. A grain that flashes does so only for a moment of that time,
  // which makes it a point; and what the car throws up is caught with a short exposure, or it would look like rain.
#if DUST
  let trail = vel * params.wind.w * 0.15;
#else
  let trail = vel * params.wind.w;
#endif
  let a = frame.viewProjClean * vec4f(p, 1.0);
  let c = array<vec2f, 6>(vec2f(-1, 0), vec2f(1, 0), vec2f(1, 1), vec2f(-1, 0), vec2f(1, 1), vec2f(-1, 1))[id];
  let flat = vec2f(dot(trail, frame.camRight), dot(trail, frame.camUp));
  let len = length(flat);
  let dir = select(vec2f(0.0, 1.0), flat / max(len, 1e-5), len > 1e-5);
  let k = dir * ((c.y - 0.5) * (len + size * 2.0)) + vec2f(-dir.y, dir.x) * c.x * size;
  var w = p + frame.camRight * k.x + frame.camUp * k.y + frame.camFwd * dot(trail, frame.camFwd) * (c.y - 0.5);
  o.pos = frame.viewProjClean * vec4f(w, 1.0);
  var near = aside.w * smoothstep(0.3, 0.6, depth) * smoothstep(side * 0.5, side * 0.38, max(max(abs(off.x), abs(off.y)), abs(off.z)));
#if FAR
  near *= smoothstep(0.22, 0.32, depth / side);
#endif
  if (near <= 0.0 || a.w < 0.3 || indoors(p) || beside(p, len * 0.5 + size * 2.0, abs(dot(trail, frame.camFwd)))) {
    o.pos = vec4f(2.0, 2.0, 0.0, 1.0);
    return o;
  }
  let share = size * 2.0 / (len + size * 2.0) * (real / size);
  let land = textureSampleLevel(landTex, sClamp, landUv(p.xz), 0.0);
  let lamps = lampLight(p, vec3f(0.0)) * 1.2;
  let light = (skyLight(vec3f(0.0, 1.0, 0.0)) * min(land.w * 1.3, 1.0) + frame.bounce * 0.5 + lamps) * 1.5 / PI;
  let eye = rel / max(length(rel), 1e-3);
#if DUST
  // Only these flashes are seen. They crowd around the light, and beside the sun where the crystals bend it.
  let cs = dot(eye, frame.sunDir);
  let ring = exp(-sq((acos(clamp(cs, -1.0, 1.0)) - 0.384) / 0.035));
  var shine = headLight(p, vec3f(0.0)) * 0.5;
  if (frame.street.w > 0.0) { shine += streetLight(p, vec3f(0.0)) * 0.6; }
  if (frame.sunLight.x > 0.0 && flash > 0.02) { shine += frame.sunLight * sunSeen(p, vec3f(0.0), 0.5) * (phaseHG(cs, 0.75) * 2.4 + 0.10 + 0.5 * ring); }
  o.c = vec4f(shine * flash * 14.0 * sat(share * 1.6 + 0.1) * near * params.box.y, 0.0);
#else
  o.c = vec4f(throughAir(light, p), sat(share * 1.9 + 0.06) * near * params.box.y);
#endif
  o.uv = vec2f(c.x, c.y * 2.0 - 1.0);
  o.long = len * 0.5 / size;
  o.depth = depth;
  return o;
}
@fragment fn fs(v: Out) -> @location(0) vec4f {
  let z = textureLoad(depthTex, vec2i(v.pos.xy * params.box.w * vec2f(textureDimensions(depthTex)).y), 0);
  if (linearDepth(z) < v.depth) { discard; }
  // A disc drawn out along its way: round at both ends.
  let end = max(abs(v.uv.y) * (v.long + 1.0) - v.long, 0.0);
  // Out of focus there is no edge at all.
  let r = length(vec2f(v.uv.x, end));
#if DUST
  return vec4f(v.c.rgb * smoothstep(1.0, 0.2, r), 1.0);
#else
  let a = v.c.a * mix(smoothstep(1.0, 0.0, r) * 1.3, smoothstep(1.0, 0.35, r), smoothstep(0.8, 3.2, v.depth));
  return vec4f(v.c.rgb * a, 1.0 - a);
#endif
}
