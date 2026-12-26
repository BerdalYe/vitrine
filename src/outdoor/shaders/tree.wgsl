diagnostic(off, derivative_uniformity);
#include "scene"
// Spruces: up close as branches, farther off as pictures from eight sides, farthest as strips of forest.
struct Tree { p: vec3f, size: f32, turn: f32, kind: f32, tint: f32, rnd: f32 }
@group(1) @binding(0) var<storage, read> trees: array<Tree>;
@group(1) @binding(1) var colorTex: texture_2d<f32>;
@group(1) @binding(2) var shapeTex: texture_2d<f32>;
#if BRANCHES
struct Vert { x: f32, y: f32, z: f32, uv: u32, t: u32, b: u32 }
@group(1) @binding(3) var<storage, read> verts: array<Vert>;
@group(1) @binding(4) var<storage, read> near: array<u32>;
#endif
#if PINE
@group(1) @binding(5) var barkTex: texture_2d<f32>;       // colour, height
@group(1) @binding(6) var barkShape: texture_2d<f32>;     // slopes, hollowness
#endif

// Height of the picture, how far the roots are above its lower edge, half widths of the tree at the top and bottom.
const KIND = array<vec4f, 4>($KINDS);
const TREE_HEIGHT = array<f32, 4>(15.0, 17.5, 10.0, 5.2);

struct Out {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
  @location(1) world: vec3f,
  @location(2) prev: vec4f,
  @location(3) @interpolate(flat) right: vec3f,
  @location(4) @interpolate(flat) up: vec3f,
  @location(5) @interpolate(flat) info: vec4f,     // view (or fade), kind, tint, random
  @location(6) @interpolate(flat) foot: vec4f,     // height of the roots, tree height, size of the picture, fade
}

/// How far the wind bends a tree at height `h` of its `tall` metres: more the higher up, swinging back and forth.
fn bent(h: f32, tall: f32, rnd: f32) -> vec3f {
  let k = sat(h / tall);
  let swing = 0.6 + 0.5 * sin(frame.time * (1.9 - 0.045 * tall) + rnd * 30.0) + 0.25 * sin(frame.time * 3.3 + rnd * 71.0);
  return vec3f(frame.wind.x, 0.0, frame.wind.y) * (k * k * tall * 0.00011 * (1.0 + frame.wind.z * 0.22) * swing);
}
fn viewer() -> vec3f { return select(frame.camPos, frame.camPos + frame.sunDir * 4000.0, frame.kind == 1u); }

#if BRANCHES
@vertex fn vs(@builtin(vertex_index) id: u32, @builtin(instance_index) inst: u32) -> Out {
  let t = trees[near[inst]];
  let q = verts[id];
  let c = cos(t.turn);
  let s = sin(t.turn);
  let turn = mat3x3f(vec3f(c, 0.0, -s), vec3f(0.0, 1.0, 0.0), vec3f(s, 0.0, c));
  var w = t.p + turn * vec3f(q.x, q.y, q.z) * t.size;
#if PINE
  w += bent(w.y - t.p.y, 19.0 * t.size, t.rnd);
#else
  w += bent(w.y - t.p.y, TREE_HEIGHT[i32(t.kind)] * t.size, t.rnd);
#endif
  var o: Out;
  o.pos = frame.viewProj * vec4f(w, 1.0);
  o.world = w;
  o.prev = frame.prevViewProj * vec4f(w, 1.0);
  o.uv = unpack2x16unorm(q.uv);
  let right = unpack4x8snorm(q.t);
  o.right = turn * right.xyz;
  o.up = turn * unpack4x8snorm(q.b).xyz;
  let k = i32(t.kind);
  o.info = vec4f(0.0, t.kind, t.tint, t.rnd);
#if PINE
  // Needles 0, dead wood 0.5, bark 1. Bark is as large as life, whatever the size of the tree.
  o.info.x = right.w;
  if (right.w > 0.1) { o.uv = o.uv * vec2f(4.0, -32.0 * t.size) + vec2f(t.rnd, t.tint * 7.0); }
  // Close ones and their simpler doubles share the dots where they meet: what one leaves out, the other draws.
  let away = distance(t.p.xz, frame.camPos.xz);
  let seen = select(1.0 - smoothstep(f32($PINE) * 0.86, f32($PINE), away), 1.0, frame.kind == 1u || frame.kind == 3u);
  let double = max(select(0.0, seen, frame.kind == 0u), smoothstep(f32($REACH) * 0.9, f32($REACH), away));
  o.foot = vec4f(t.p.y, 19.0 * t.size, 0.0, select(seen, 2.0 + double, unpack4x8snorm(q.b).w > 0.5));
#else
  o.foot = vec4f(t.p.y, TREE_HEIGHT[k] * t.size, 0.0, 1.0 - smoothstep(frame.nearTrees - 4.0, frame.nearTrees, distance(t.p, frame.camPos)));
#endif
  return o;
}
#else
@vertex fn vs(@builtin(vertex_index) id: u32, @builtin(instance_index) inst: u32) -> Out {
  let t = trees[inst];
  let corner = array<vec2f, 6>(vec2f(-1.0, 0.0), vec2f(1.0, 0.0), vec2f(1.0, 1.0), vec2f(-1.0, 0.0), vec2f(1.0, 1.0), vec2f(-1.0, 1.0))[id];
  let to = viewer() - t.p;
  let flat = normalize(vec2f(to.x, to.z) + vec2f(1e-4, 0.0));
  let right = vec3f(flat.y, 0.0, -flat.x);
  var o: Out;
#if STAND
  // `size` is the half width, `turn` the height, `kind` the strip.
  let half = t.size;
  let w = t.p + right * corner.x * half + vec3f(0.0, corner.y * t.turn - 0.3, 0.0);
  // Eight strips of 80 m by 20 m; a card shows a piece of the left or right half of one.
  let strip = t.kind % 8.0;
  let share = half / 40.0;
  let start = floor(t.kind / 8.0) * 0.5 + fract(t.rnd * 5.7) * (0.5 - share);
  o.uv = vec2f((strip % 2.0 + start + (corner.x * 0.5 + 0.5) * share) * 0.5, (floor(strip * 0.5) + mix(0.996, 0.004, corner.y)) * 0.25);
  let gone = smoothstep(frame.forest.x - 18.0, frame.forest.y - 18.0, distance(t.p, frame.camPos));
  o.foot = vec4f(t.p.y, t.turn, corner.y, gone);
  o.info = vec4f(0.0, 0.0, t.tint, t.rnd);
#else
  let k = i32(t.kind);
  let shape = KIND[k];
  let wide = mix(shape.w, shape.z, corner.y);
  let size = shape.x * t.size;
  let w = t.p + right * (corner.x * wide * size) + vec3f(0.0, corner.y * size - shape.y * t.size, 0.0) + bent(corner.y * size, TREE_HEIGHT[k] * t.size, t.rnd);
  let around = fract((atan2(flat.x, flat.y) - t.turn) / (2.0 * PI) + 1.0) * 8.0;
  o.uv = vec2f(corner.x * wide * 2.0 + 0.5, 1.0 - corner.y);
  o.info = vec4f(around, t.kind, t.tint, t.rnd);
  var fade = 1.0;
  if (frame.kind != 1u) {
    let dist = distance(t.p, frame.camPos);
    fade = smoothstep(frame.nearTrees - 4.0, frame.nearTrees, dist) * (1.0 - smoothstep(frame.forest.x, frame.forest.y, dist));
  }
  o.foot = vec4f(t.p.y, TREE_HEIGHT[k] * t.size, size, fade);
#endif
  o.pos = frame.viewProj * vec4f(w, 1.0);
  o.world = w;
  o.prev = frame.prevViewProj * vec4f(w, 1.0);
  o.right = right;
  o.up = vec3f(0.0, 1.0, 0.0);
  if (o.foot.w <= 0.0) { o.pos = vec4f(2.0, 2.0, 0.0, 1.0); }
  return o;
}
#endif

/// Light on spruce twigs and the snow they carry.
fn lightTree(c: vec3f, n: vec3f, p: vec3f, hollow: f32, open: f32, sun: f32) -> vec3f {
  let v = normalize(frame.camPos - p);
  let l = frame.sunDir;
  let snow = smoothstep(0.30, 0.58, min(c.r, min(c.g, c.b)));
  let nl = dot(n, l);
  let wrap = mix(0.45, 0.28, snow);
  let front = sat((nl + wrap) / (1.0 + wrap));
  // Needles and thin snow glow when the sun stands behind them.
  let c0 = sat(-dot(v, l));
  let through = pow(c0, 5.0) * mix(0.55, 0.30, snow);
  let e = frame.sunLight * sun;
  var out = c * e * (front * mix(0.8, 1.0, snow) + through);
  let sky = skyLight(n) * open + groundLight(n) * (0.35 + 0.65 * open);
  out += c * (sky + frame.bounce * 0.06 * open) * hollow;
  // A tree must not stand in its own shade, which is that of a flat picture.
  out += c * lampLight(p - frame.lampDir.xyz * 0.9, n) * mix(0.35, 1.0, hollow);
  return out / PI;
}

/// Needles turn a cold dark green in winter; every tree a little different.
fn treeColor(t: vec4f, tint: f32) -> vec3f {
  let c = t.rgb * t.rgb;
  let snow = smoothstep(0.30, 0.55, min(c.r, min(c.g, c.b)));
  // Dark gaps between the twigs, which small pictures average away.
  let gap = mix(0.32, 1.0, smoothstep(0.45, 0.98, t.a)) * (0.45 + 0.75 * smoothstep(0.03, 0.17, c.g));
  // Spruce in winter is a dull, bluish green: the pictures of the needles are far too fresh.
  let grey = dot(c, vec3f(0.30, 0.59, 0.11));
  let green = mix(vec3f(grey), c, 0.62) * mix(vec3f(0.130, 0.170, 0.245), vec3f(0.185, 0.195, 0.215), tint) * gap;
  return mix(green, min(c * 1.02, vec3f(0.9)), snow);
}

struct Sample { color: vec4f, shape: vec4f }
fn picture(v: Out, noise: f32) -> Sample {
  var s: Sample;
#if BRANCHES
  s.color = textureSample(colorTex, sClamp, v.uv);
#if !SHADOW
  s.shape = textureSample(shapeTex, sClamp, v.uv);
#endif
#else
#if STAND
  s.color = textureSample(colorTex, sClamp, v.uv);
#if !SHADOW
  s.shape = textureSample(shapeTex, sClamp, v.uv);
#endif
#else
  // Between two sides, a few dots of each.
  let f = fract(v.info.x);
  let side = (floor(v.info.x) + select(0.0, 1.0, smoothstep(0.3, 0.7, f) > noise)) % 8.0;
  let uv = vec2f((side + clamp(v.uv.x, 0.004, 0.996)) / 8.0, (v.info.y + clamp(v.uv.y, 0.002, 0.998)) / 4.0);
  let dx = dpdx(v.uv) * vec2f(0.125, 0.25);
  let dy = dpdy(v.uv) * vec2f(0.125, 0.25);
  s.color = textureSampleGrad(colorTex, sClamp, uv, dx, dy);
#if !SHADOW
  s.shape = textureSampleGrad(shapeTex, sClamp, uv, dx, dy);
#endif
#endif
#endif
  return s;
}

#if BRANCHES
/// Snow does not cover a branch like icing: twigs poke through where it lies thin. The sheet has two branches without
/// snow; they show through wherever a fine pattern says so.
fn needles(v: Out, c: vec4f, noise: f32) -> vec4f {
  if (v.uv.y > 0.75) { return c; }                 // bark
  let rows = select(8.0, 4.0, v.uv.y < 0.5);
  let grid = vec2f(4.0, rows);
  let cell = floor(v.uv * grid);
  let at = v.uv * grid - cell;
  let bare = vec2f(2.0 + cell.x % 2.0, select(5.0, 1.0, v.uv.y < 0.5));
  let dx = dpdx(v.uv);
  let dy = dpdy(v.uv);
  let b = textureSampleGrad(colorTex, sClamp, (bare + at) / grid, dx, dy);
  let k = v.uv * vec2f(4.0, 4.0) + v.info.w * 7.0;
  let coarse = textureSampleGrad(snowTex, sWrap, k * 0.45, SNOW_LUMPS, dx * 1.8, dy * 1.8).z;
  let fine = textureSampleGrad(snowTex, sWrap, k * 1.9, SNOW_GRIT, dx * 7.6, dy * 7.6).z;
  // Thin towards the tip and the sides of a twig.
  let thin = smoothstep(0.50, 0.68, coarse * 0.62 + fine * 0.38 + 0.10 * sat(1.0 - at.y) + (noise - 0.5) * 0.04);
  return mix(c, vec4f(b.rgb, max(c.a * 0.75, b.a)), thin * smoothstep(0.35, 0.75, b.a));
}
#endif

#if SHADOW
@fragment fn fs(v: Out) {
#if PINE
  if (v.info.x > 0.1) { return; }
#endif
  let s = picture(v, fract(v.info.w * 7.3));
  if (s.color.a < 0.42) { discard; }
}
#else
fn faded(seen: f32, noise: f32, rnd: f32) -> bool {
  let dot = fract(noise * 2.71 + rnd);
  return select(seen <= dot, seen - 2.0 > dot, seen > 1.5);
}
struct Targets { @location(0) color: vec4f, @location(1) velocity: vec2f }
#if PINE
/// Bark from a scan: grey plates low down, thin orange skin higher up, snow blown into it from one side.
fn trunk(v: Out, noise: f32) -> vec4f {
  let t = textureSample(barkTex, sWrap, v.uv);
  let s = textureSample(barkShape, sWrap, v.uv);
  let right = normalize(v.right);
  let up = normalize(v.up);
  let out = cross(right, up);
  let dead = v.info.x < 0.75;
  let high = (v.world.y - v.foot.x) / v.foot.y;
  var lean = (s.xy * 2.0 - 1.0) * mix(1.15, 0.5, smoothstep(0.35, 0.6, high));
  if (dead) { lean *= 0.3; }
  let n = normalize(right * lean.x + up * lean.y + out);
  var c = t.rgb * t.rgb * mix(0.72, 1.05, v.info.z);
  let grey = luminance(c);
  c = mix(c, mix(vec3f(grey), c, 0.7) * vec3f(1.0, 0.98, 0.96), smoothstep(0.35, 0.1, high));
  c = mix(c, grey * vec3f(3.1, 1.45, 0.62), smoothstep(0.32, 0.62, high) * 0.75);
  if (dead) { c = vec3f(0.105, 0.092, 0.080) * (0.6 + 6.0 * grey); }
  // Snow holds on in the cracks of the side the wind comes from, and round the foot; it lies on whatever is level.
  let soft = textureSampleLevel(snowTex, sWrap, v.world.xy * vec2f(0.7, 0.45) + v.world.zz * 0.7, SNOW_SOFT, 1.0).z - 0.5;
  let wind = dot(out.xz, vec2f(-0.85, -0.53));
  let stuck = smoothstep(0.60, 0.78, wind * 0.62 + soft * 0.9 + (0.55 - t.a) * 0.55 + 0.32 * exp(-(v.world.y - v.foot.x) * 2.5));
  let snow = max(stuck * select(1.0, 0.25, dead), smoothstep(0.45, 0.8, n.y) * smoothstep(0.02, 0.10, abs(right.y) + 1.0 - up.y));
  c = mix(c, vec3f(0.84, 0.86, 0.90), snow);
  let hollow = mix(s.z * s.z, 1.0, snow * 0.7);
  let land = textureSampleLevel(landTex, sClamp, landUv(v.world.xz), 0.0);
  let open = mix(min(land.w * 1.25, 1.0), 1.0, high * high) * 0.85;
  let m = normalize(mix(n, out, snow * 0.6));
  let sun = sunSeen(v.world + out * 0.04, out, noise);
  var col = c * frame.sunLight * sun * sat(dot(m, frame.sunDir) * 0.94 + 0.06);
  col += c * (skyLight(m) * open + groundLight(m) * (0.4 + 0.6 * open)) * hollow;
  lampShown = 1.0;
  col += c * lampLight(v.world + out * 0.05 - frame.lampDir.xyz * 0.5, m) * mix(hollow, 1.0, 0.35);
  return vec4f(col / PI, 1.0);
}
#endif
@fragment fn fs(v: Out, @builtin(front_facing) facing: bool) -> Targets {
  let noise = ign(v.pos.xy, frame.frame);
#if PINE
  // The same for a whole triangle, so slopes across dots hold inside the branch.
  if (v.info.x > 0.1) {
    if (faded(v.foot.w, noise, v.info.w)) { discard; return Targets(vec4f(0.0), vec2f(0.0)); }
    return Targets(vec4f(throughAir(trunk(v, noise).rgb, v.world), 1.0), motion(v.pos.xy, v.prev));
  }
#endif
  let s = picture(v, noise);
  // Keeps thin twigs alive in the distance and their edges soft.
  let w = max(fwidth(s.color.a), 0.04);
  let a = sat((s.color.a - 0.40) / w + 0.5);
  let dots = fract(noise * 1.618 + 0.37);
  // Leaving at once spares the chip from lighting what nobody sees: most of each picture of a tree is empty.
  if (a <= dots || faded(v.foot.w, noise, v.info.w)) { discard; return Targets(vec4f(0.0), vec2f(0.0)); }
#if BRANCHES
  let q = needles(v, s.color, noise);
  var c = treeColor(q, v.info.z);
#else
  var c = treeColor(s.color, v.info.z);
#endif
  let lx = s.shape.x * 2.0 - 1.0;
  let ly = s.shape.y * 2.0 - 1.0;
  var lz = sqrt(max(1.0 - lx * lx - ly * ly, 0.02));
  let out = cross(v.right, v.up);
  var hollow = s.shape.z;
#if BRANCHES
  if (!facing) {
    lz = -lz;
    if (abs(out.y) > 0.5) {
      // From below there are twigs, not snow.
      c = mix(vec3f(0.018, 0.024, 0.016), vec3f(0.05, 0.06, 0.035), v.info.z) * (0.6 + 0.8 * s.color.g);
      hollow *= 0.55;
    }
  }
  let p = v.world;
#else
#if STAND
  let p = v.world;
#else
  let p = v.world + out * ((s.shape.w - 0.5) * v.foot.z);
#endif
#endif
  let n = normalize(v.right * lx + v.up * ly + out * lz);
  let land = textureSampleLevel(landTex, sClamp, landUv(p.xz), 0.0);
#if STAND
  let high = sat((p.y - v.foot.x) / v.foot.y);
  let open = mix(0.3, 1.0, high);
  let sun = sunFar(p + vec3f(0.0, 2.0, 0.0));
#else
  let high = sat((p.y - v.foot.x) / v.foot.y);
  let open = mix(min(land.w * 1.25, 1.0), 1.0, high * high);
  let sun = sunSeen(p, n, noise);
#endif
  var col = lightTree(c, n, p, hollow, open, sun);
  col = throughAir(col, p);
  return Targets(vec4f(col, 1.0), motion(v.pos.xy, v.prev));
}
#endif
