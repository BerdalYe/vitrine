#include "scene"
#include "plume"
// Snow in the air because somebody threw it there: wisps of fine powder that tear apart, and the hard crumbs between them.
struct Params {
  wind: vec4f,      // and how long the shutter is open
  camVel: vec4f,
  box: vec4f,       // 1 while there is a cloud around the car, amount, size of a pixel as an angle, 1 / height of the picture
  carried: vec4f,
}
struct Grain { p: vec3f, size: f32, v: vec3f, left: f32, age: f32, wisp: f32, seed: f32, life: f32 }
/// Half the width of the widest wisp once it has spread out, metres. Nothing is drawn larger, whatever a chip makes of it: one
/// crumb of the wrong size hides the world, and a few hundred of them stop it.
const LARGEST = 0.7;
@group(1) @binding(0) var<uniform> params: Params;
@group(1) @binding(1) var depthTex: texture_depth_2d;
@group(1) @binding(2) var<storage, read> grains: array<Grain>;
@group(1) @binding(3) var<uniform> plume: Plume;
@group(1) @binding(4) var lightTex: texture_3d<f32>;
@group(1) @binding(5) var smp: sampler;
struct Out {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
  @location(1) depth: f32,
  @location(2) @interpolate(flat) light: vec4f,   // from all around, and how much of it is here
  @location(3) @interpolate(flat) sun: vec4f,     // and how long the shape is for its width
  @location(4) @interpolate(flat) info: vec4f,    // seed, wisp or crumb, metres across, size of a pixel in shares of it
  @location(5) @interpolate(flat) toSun: vec2f,   // where the sun stands, along the shape and across it
}
// Each corner works out for itself how the grain looks. A list that a program of its own fills first would do it only once for
// all four, but with one of those a phone drew crumbs as large as its screen.
@vertex fn vs(@builtin(vertex_index) id: u32, @builtin(instance_index) inst: u32) -> Out {
  var o: Out;
  let g = grains[inst];
  o.pos = vec4f(2.0, 2.0, 0.0, 1.0);
  if (g.left <= 0.0) { return o; }
  let wisp = g.wisp > 0.5;
  let rel = g.p - frame.camPos;
  let depth = dot(rel, frame.camFwd);
  if (depth < 0.35 || indoors(g.p)) { return o; }
  let pixel = depth * params.box.z;
  // A wisp spreads fast at first, then ever more slowly; the same snow covers more and more air, thinner and thinner.
  let wide = g.size * (1.0 + select(0.0, 7.0 * (1.0 - exp(-g.age * 4.2)), wisp));
  // Close to the lens a crumb is out of focus and swells to a soft disc. None gets smaller than a pixel: it turns see-through.
  let size = min(select(g.size + 0.0025 * sat(1.0 - depth / 3.2) + pixel * 0.55, wide, wisp), LARGEST);
  // Blurred by how it moves past the camera while the shutter is open; and what flies fast through the air is drawn out by it.
  let vel = g.v - params.camVel.xyz;
  let own = vec2f(dot(g.v, frame.camRight), dot(g.v, frame.camUp));
  let past = vec2f(dot(vel, frame.camRight), dot(vel, frame.camUp)) * params.wind.w * select(0.5, 0.8, wisp);
  let drawn = select(vec2f(0.0), own * wide * 0.34 * exp(-g.age * 1.8), wisp);
  // None is round: each is a shred, longer one way than the other, and it turns as it goes.
  let turn = g.seed * 37.0 + g.age * (g.seed - 0.5) * 5.0;
  let shred = select(vec2f(0.0), vec2f(cos(turn), sin(turn)) * wide * (0.5 + 1.5 * fract(g.seed * 5.3)), wisp);
  let trail = past + drawn + shred;
  let len = min(length(trail), wide * 5.0 + 0.10);
  let dir = select(vec2f(1.0, 0.0), trail / max(length(trail), 1e-5), length(trail) > 1e-4);
  let side = vec2f(-dir.y, dir.x);
  let long = len * 0.5 / size;
  // What is too thin to be seen, or beside the picture, needs no light.
  var much: f32;
  if (wisp) {
    let thin = pow(g.size / wide, 1.15);
    much = 0.95 * thin * smoothstep(0.0, 0.10, g.age) * smoothstep(0.0, 0.6, g.left / g.life);
    much *= mix(smoothstep(0.7, 3.0, depth), 1.0, frame.night.z * 0.5);
  } else {
    much = sat(sq(g.size / size) * 1.6) * smoothstep(0.35, 0.9, depth) * sat(g.left * 5.0);
  }
  if (much <= 0.002 || beside(g.p, len * 0.5 + size * 2.0, 0.0)) { return o; }
  let eye = rel / max(length(rel), 1e-3);
  var light: vec3f;
  var open = 0.0;     // share of the sun that gets here
  // In the cloud of the car it takes the light that was worked out for the cloud, lamps and all: it is part of it.
  let gap = max(max(plume.lo - g.p, g.p - plume.hi), vec3f(0.0));
  let inside = params.box.x * (1.0 - smoothstep(0.0, 0.8, max(gap.x, max(gap.y, gap.z))));
  if (inside < 1.0) {
    let land = textureSampleLevel(landTex, sClamp, landUv(g.p.xz), 0.0);
    light = (skyLight(vec3f(0.0, 1.0, 0.0)) * min(land.w, 1.0) + frame.bounce * 0.8) * 0.62 / PI + lampLight(g.p, vec3f(0.0)) * 1.1 / PI;
    if (frame.sunLight.x > 0.0) { open = sunSeen(g.p, vec3f(0.0), 0.5); }
  }
  if (inside > 0.0) {
    let h = max(g.p.y - groundAt(g.p.xz), plume.rise);
    // Light wanders about in a cloud: some of it has come from places close by that are lit better.
    let at = vec3f(g.p.x, h, g.p.z);
    let by = vec3f(frame.camRight.x, 0.0, frame.camRight.z) * 0.7;
    var cloud = textureSampleLevel(lightTex, smp, at / plume.size, 0.0) * 0.4;
    cloud += textureSampleLevel(lightTex, smp, (at + vec3f(0.0, 0.8, 0.0)) / plume.size, 0.0) * 0.2;
    cloud += textureSampleLevel(lightTex, smp, (at + by) / plume.size, 0.0) * 0.2;
    cloud += textureSampleLevel(lightTex, smp, (at - by) / plume.size, 0.0) * 0.2;
    light = mix(light, cloud.rgb, inside);
    open = mix(open, cloud.a, inside);
  }
  var sun = vec3f(0.0);
  if (frame.sunLight.x > 0.0) {
    let cs = dot(eye, frame.sunDir);
    sun = frame.sunLight * open * select(0.17, phaseHG(cs, 0.62) * 0.62 + phaseHG(cs, -0.15) * 0.45, wisp);
    // Now and then a face of a crumb sends the sun straight here. One moment, one point.
    if (!wisp) {
      let turn = sin(frame.time * (3.0 + 9.0 * fract(g.seed * 7.1)) + g.seed * 90.0);
      sun *= 1.0 + 5.0 * pow(abs(turn), 40.0);
    }
  }
  // It is thicker than the dust around it and throws more back, though less gets through while it is new.
  light *= select(1.35, 1.0 + 0.3 * smoothstep(0.0, 0.3, g.age), wisp);
  let c = array<vec2f, 6>(vec2f(-1, -1), vec2f(1, -1), vec2f(1, 1), vec2f(-1, -1), vec2f(1, 1), vec2f(-1, 1))[id];
  let k = (dir * c.x * (1.0 + long) + side * c.y) * size;
  let w = g.p + frame.camRight * k.x + frame.camUp * k.y;
  o.pos = frame.viewProjClean * vec4f(w, 1.0);
  o.uv = vec2f(c.x * (1.0 + long), c.y);
  o.depth = depth;
  o.light = vec4f(throughAir(light, g.p), much * params.box.y);
  o.sun = vec4f(throughAir(sun, g.p), long);
  o.info = vec4f(g.seed, g.wisp, size, pixel / size);
  let s = vec2f(dot(frame.sunDir, frame.camRight), dot(frame.sunDir, frame.camUp));
  o.toSun = vec2f(dot(s, dir), dot(s, side));
  return o;
}

@fragment fn fs(v: Out) -> @location(0) vec4f {
  let z = linearDepth(textureLoad(depthTex, vec2i(v.pos.xy * params.box.w * vec2f(textureDimensions(depthTex)).y), 0));
  if (z < v.depth) { discard; }
  let long = v.sun.w;
  let seed = v.info.x;
  let along = max(abs(v.uv.x) - long, 0.0);
  if (v.info.y < 0.5) {
    // For which share of the exposure the crumb was here. None is quite round.
    let lumpy = v.uv.y * (1.0 + 0.35 * sin(v.uv.x * 5.0 + seed * 40.0));
    let half = sqrt(max(1.0 - lumpy * lumpy, 0.0));
    let way = max(long, 0.05);
    let here = sat((min(v.uv.x + half, way) - max(v.uv.x - half, -way)) / (2.0 * way)) * smoothstep(0.0, 0.6, half);
    let a = v.light.w * here;
    return vec4f((v.light.rgb + v.sun.rgb) * a, 1.0 - a);
  }
  // A wisp: grains by the thousand, too fine to be told apart, in strands and lumps with holes between them.
  let r = length(vec2f(along, v.uv.y));
  if (r > 1.0) { discard; }
  // The pattern lies in the snow and is as large as it is there. Along its way it is drawn out, by the air and by the exposure.
  let q = vec2f(v.uv.x / (1.0 + 1.6 * long), v.uv.y) * v.info.z;
  let at = vec2f(fract(seed * 13.7), fract(seed * 29.3));
  let lod = log2(max(v.info.z * v.info.w * 1024.0 / 0.9, 1.0));
  let a = textureSampleLevel(snowTex, sWrap, q / 1.3 + at, SNOW_SOFT, lod).z - 0.5;
  let b = textureSampleLevel(snowTex, sWrap, q.yx / 0.62 + at.yx, SNOW_LUMPS, lod + 2.0).z - 0.5;
  let g = textureSampleLevel(snowTex, sWrap, q / 0.23 + at * 3.0, SNOW_GRIT, lod + 2.2).z - 0.5;
  // Thick in the middle and thinner all the way out: it has no edge, only places where there is less and less of it.
  // Its outline is torn, however small it is.
  let own = vec2f(v.uv.x / (1.0 + 0.8 * long), v.uv.y) * 0.16 + at * 5.0;
  let torn = textureSampleLevel(snowTex, sWrap, own, SNOW_LUMPS, log2(max(v.info.w * 164.0, 1.0))).z - 0.5;
  let shape = 0.95 - r + a * 0.75 + b * 0.5 + torn * 1.5;
  let full = sq(smoothstep(-0.05, 1.25, shape)) * smoothstep(1.0, 0.25, r) * max(1.0 + 1.3 * g + 0.9 * b, 0.0);
  let soft = sat((z - v.depth) / (0.5 * v.info.z + 0.03));
  let alpha = 1.0 - exp(-full * v.light.w * soft * 1.7);
  if (alpha < 0.003) { discard; }
  // Lumps have a bright side and a shaded one, and thick parts keep the light from what lies below them.
  let ahead = vec2f(v.toSun.x * 0.55, v.toSun.y) * 0.02;
  let there = textureSampleLevel(snowTex, sWrap, (q + ahead).yx / 0.62 + at.yx, SNOW_LUMPS, lod + 2.0).z - 0.5;
  let form = clamp(1.0 + (b - there) * 1.3 - (alpha - 0.35) * 0.35, 0.45, 1.6);
  return vec4f((v.light.rgb * (0.9 + 0.35 * g) + v.sun.rgb * form) * alpha, 1.0 - alpha);
}
