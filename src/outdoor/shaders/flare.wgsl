#include "scene"
// The low sun straight into the lens: a veil of light and, the more it is a film camera's, a star from the blades of the
// aperture and ghosts from the glass elements, all as strong as the share of the sun that gets past the trees.
@group(1) @binding(0) var depthTex: texture_depth_2d;
@group(1) @binding(1) var<uniform> film: vec4f;
struct Out { @builtin(position) pos: vec4f, @location(0) uv: vec2f, @location(1) @interpolate(flat) tint: vec4f }

fn sunShare(at: vec2f) -> f32 {
  let size = vec2f(textureDimensions(depthTex));
  var sum = 0.0;
  for (var i = 0; i < 16; i++) {
    let o = vogel(f32(i), 16.0, 0.4) * 0.011 / vec2f(frame.tanX, frame.tanY);
    let uv = at + o * 0.5;
    if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0))) { sum += 0.5; continue; }
    sum += select(0.0, 1.0, textureLoad(depthTex, vec2i(uv * size), 0) <= 0.0);
  }
  return sum / 16.0;
}

// Along the line through the middle of the picture (1 is the sun itself), size, strength.
const GHOSTS = array<vec3f, 6>(vec3f(1.0, 0.95, 1.0), vec3f(0.55, 0.05, 0.5), vec3f(0.28, 0.11, 0.22), vec3f(-0.35, 0.07, 0.42), vec3f(-0.72, 0.19, 0.16), vec3f(-1.15, 0.10, 0.30));
const TINTS = array<vec3f, 6>(vec3f(1.0), vec3f(0.35, 0.8, 0.5), vec3f(0.9, 0.55, 0.3), vec3f(0.3, 0.55, 1.0), vec3f(0.75, 0.45, 0.8), vec3f(0.4, 0.9, 0.75));

@vertex fn vs(@builtin(vertex_index) id: u32, @builtin(instance_index) inst: u32) -> Out {
  var o: Out;
  o.pos = vec4f(2.0, 2.0, 0.0, 1.0);
  let s = frame.viewProjClean * vec4f(frame.sunDir, 0.0);
  if (s.w <= 0.05 || frame.sunLight.x <= 0.0) { return o; }
  let at = s.xy / s.w;
  let uv = vec2f(at.x, -at.y) * 0.5 + 0.5;
  let off = max(abs(at.x), abs(at.y));
  let share = sunShare(uv) * smoothstep(1.25, 0.95, off);
  if (share <= 0.0) { return o; }
  let g = GHOSTS[inst];
  let c = array<vec2f, 6>(vec2f(-1, -1), vec2f(1, -1), vec2f(1, 1), vec2f(-1, -1), vec2f(1, 1), vec2f(-1, 1))[id];
  let aspect = frame.tanX / frame.tanY;
  let unit = min(aspect, 1.0);
  o.pos = vec4f(at * g.x + c * g.y * vec2f(unit / aspect, unit), 0.0, 1.0);
  o.uv = c;
  o.tint = vec4f(frame.sunLight * TINTS[inst] * g.z * share, f32(inst));
  return o;
}
@fragment fn fs(v: Out) -> @location(0) vec4f {
  let r = length(v.uv);
  if (r >= 1.0) { discard; }
  var k = vec3f(0.0);
  if (v.tint.w < 0.5) {
    let a = atan2(v.uv.y, v.uv.x) + 0.22;
    // Seven blades give fourteen points, no two quite alike.
    let ray = pow(abs(cos(a * 7.0)), 90.0) * (0.65 + 0.35 * sin(a * 3.0 + 1.0)) * (0.6 + 0.4 * sin(a * 5.0));
    let fall = sq(1.0 - r);
    k = vec3f(1.0, 0.86, 0.66) * (ray * (0.15 + 0.85 * film.x) * fall * 0.030 / (0.03 + r) + fall * fall * 0.016 + 0.012 * fall / (0.02 + r * r * 12.0));
  } else {
    // Discs, a little brighter at the rim, red leaning out and blue leaning in.
    let e = vec3f(0.97, 0.93, 0.89);
    let disc = smoothstep(e, e - 0.10, vec3f(r));
    k = disc * (0.35 + 0.65 * pow(r, 5.0)) * 0.0065 * film.x;
  }
  return vec4f(v.tint.rgb * k, 0.0);
}
