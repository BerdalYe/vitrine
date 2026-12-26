#include "scene"
// Solid things that stand in many places: lamp posts, snow poles, houses. What each is made of follows from its material's name.
struct Place { p: vec3f, turn: f32, lean: vec2f, power: f32, rnd: f32 }
struct Stuff { color: vec3f, rough: f32, glow: vec3f, metal: f32 }
struct Params { height: f32, follow: f32, b: f32, c: f32, stuff: array<Stuff, 16>, made: array<vec4f, 16> }
@group(1) @binding(0) var<storage, read> places: array<Place>;
@group(1) @binding(1) var<storage, read> verts: array<u32>;
@group(1) @binding(2) var<storage, read> near: array<u32>;
@group(1) @binding(3) var<uniform> params: Params;
#if !SHADOW
@group(1) @binding(4) var woodTex: texture_2d<f32>;       // colour (square root)
@group(1) @binding(5) var woodShape: texture_2d<f32>;     // slopes, hollowness
#endif
const PLAIN = 0u;
const WOOD = 1u;
const ZINC = 2u;
const PLASTIC = 3u;
const FOIL = 4u;
const SNOW = 5u;
const LAMP = 6u;
const PAINT = 7u;    // boards in the colour of the house
const BOARD = 8u;    // boards in a colour of their own
const TRIM = 9u;     // smooth painted wood
const GLASS = 10u;   // a window with a room behind it
const PANE = 11u;    // the same from farther away: its bars are painted on
const STONE = 12u;
const BRICK = 13u;
const TIN = 14u;
const DRIFT = 15u;   // deep snow
const ICE = 16u;
const BULB = 17u;    // a lamp somebody has left on
const LOG = 18u;     // bark
const END = 19u;     // sawn wood
const SIGNAL = 20u;  // a lamp with a number, lit while the thing's power has reached it
const STRAW = 21u;
struct Out {
  @builtin(position) pos: vec4f,
  @location(0) world: vec3f,
  @location(1) prev: vec4f,
  @location(2) n: vec3f,
  @location(3) uv: vec2f,
  @location(4) info: vec3f,                        // height above the foot, share of a pixel, strength of its lamp
  @location(5) @interpolate(flat) stuff: u32,
  @location(6) @interpolate(flat) rnd: f32,
  @location(7) @interpolate(flat) number: u32,
}
@vertex fn vs(@builtin(vertex_index) id: u32, @builtin(instance_index) inst: u32) -> Out {
  let q = places[near[inst]];
  let at = id * 6u;
  var p = vec3f(bitcast<f32>(verts[at]), bitcast<f32>(verts[at + 1u]), bitcast<f32>(verts[at + 2u]));
  var n = octDecode(unpack2x16snorm(verts[at + 3u]));
  let foot = p.y;
  var lean = q.lean;
  if (params.follow > 0.0) {
    // Rails and fences keep their posts upright and rise with the ground.
    p.y += dot(p.xz, lean);
    n = normalize(vec3f(n.x - lean.x * n.y, n.y, n.z - lean.y * n.y));
    lean = vec2f(0.0);
  }
  let tail = verts[at + 5u];
  let cs = cos(q.turn);
  let sn = sin(q.turn);
  var w = vec3f(p.x * cs + p.z * sn, p.y, p.z * cs - p.x * sn);
  var m = vec3f(n.x * cs + n.z * sn, n.y, n.z * cs - n.x * sn);
  // Leaning things bend a little as well.
  let h = max(p.y, 0.0);
  let slope = lean * (0.6 + 0.8 * h / params.height);
  w = vec3f(w.x + lean.x * h * (0.6 + 0.4 * h / params.height), w.y * (1.0 - 0.4 * dot(lean, lean)), w.z + lean.y * h * (0.6 + 0.4 * h / params.height));
  m = normalize(vec3f(m.x, m.y - dot(m.xz, slope), m.z));
  w += q.p;
  // Wires and rods never get thinner than a pixel; they turn see-through instead of breaking up.
  let thin = f32(tail >> 16u) / 65536.0 * 0.25;
  var share = 1.0;
  if (thin > 0.0) {
    var least = distance(w, frame.camPos) * frame.pixel * 0.6;
    // The sun's own picture is coarser: there they get at least a texel and a half, or their shadows break into dashes.
    if (frame.kind == 1u) { least = 1.5 / (frame.res.x * length(vec3f(frame.viewProj[0].x, frame.viewProj[1].x, frame.viewProj[2].x))); }
    w += m * max(least - thin, 0.0);
    share = min(thin / least, 1.0);
  }
  var o: Out;
  o.pos = frame.viewProj * vec4f(w, 1.0);
  o.world = w;
  o.prev = frame.prevViewProj * vec4f(w, 1.0);
  o.n = m;
  o.uv = unpack2x16float(verts[at + 4u]);
  o.info = vec3f(foot, share, q.power);
  o.stuff = tail & 0xffu;
  o.rnd = q.rnd;
  o.number = (tail >> 8u) & 0xffu;
  return o;
}

#if !SHADOW
/// Share of mirrored light from all around that comes back at a roughness (Karis 2014).
fn sheen(f0: vec3f, rough: f32, nv: f32) -> vec3f {
  let r = rough * vec4f(-1.0, -0.0275, -0.572, 0.022) + vec4f(1.0, 0.0425, 1.04, -0.04);
  let a = min(r.x * r.x, exp2(-9.28 * nv)) * r.x + r.y;
  let ab = vec2f(-1.04, 1.04) * a + r.zw;
  return f0 * ab.x + ab.y;
}
/// Bends a facing by slopes along a surface's own directions, taken from how its pictures lie on the screen.
fn relief(n: vec3f, px: vec3f, py: vec3f, ux: vec2f, uy: vec2f, slope: vec2f) -> vec3f {
  let a = cross(py, n);
  let b = cross(n, px);
  let t = a * ux.x + b * uy.x;
  let s = a * ux.y + b * uy.y;
  let k = inverseSqrt(max(max(dot(t, t), dot(s, s)), 1e-20));
  // `s` runs down the picture, slopes are given upwards.
  return normalize(n - (t * slope.x - s * slope.y) * k * sign(dot(cross(px, py), n)));
}
/// Crystals of zinc, a centimetre across: how bright the one here is, and how near its edge.
fn spangle(p: vec2f) -> vec2f {
  let c = floor(p);
  var best = 9.0;
  var next = 9.0;
  var tone = 0.0;
  for (var j = -1; j <= 1; j++) {
    for (var i = -1; i <= 1; i++) {
      let o = c + vec2f(f32(i), f32(j));
      let h = hash3(vec3u(bitcast<u32>(i32(o.x)), bitcast<u32>(i32(o.y)), 7u));
      let d = distance(p, o + vec2f(u2f(h), u2f(pcg(h))));
      if (d < best) { next = best; best = d; tone = u2f(pcg(h + 5u)); } else { next = min(next, d); }
    }
  }
  return vec2f(tone, next - best);
}
/// How brightly reflecting foil throws the car's lamps back to the eye. It returns light to where it came from,
/// so from the driver's seat it blazes, and from far to the side it is only a white band.
fn thrown(p: vec3f, n: vec3f, eye: vec3f) -> vec3f {
  if (frame.lampsOn <= 0.0) { return vec3f(0.0); }
  let lamp = (frame.lampA.xyz + frame.lampB.xyz) * 0.5;
  let v = lamp - p;
  let to = normalize(v);
  let off = acos(clamp(dot(to, eye), -1.0, 1.0));
  let gain = 42.0 * exp(-off * 45.0) + 4.5 / (1.0 + sq(off * 12.0));
  return headLight(p, to) * gain * sqrt(sat(dot(n, to))) * smoothstep(-0.05, 0.25, dot(n, to));
}

/// What people paint their houses with in the north, one colour for each number.
fn houseColour(r: f32) -> vec3f {
  if (r < 0.30) { return vec3f(0.215, 0.030, 0.017); }                  // iron red
  if (r < 0.47) { return vec3f(0.70, 0.685, 0.64); }                    // white
  if (r < 0.61) { return vec3f(0.56, 0.325, 0.085); }                   // ochre
  if (r < 0.70) { return vec3f(0.66, 0.54, 0.30); }                     // straw
  if (r < 0.80) { return vec3f(0.20, 0.265, 0.315); }                   // blue grey
  if (r < 0.88) { return vec3f(0.165, 0.215, 0.145); }                  // green
  if (r < 0.95) { return vec3f(0.085, 0.088, 0.092); }                  // slate
  return vec3f(0.12, 0.062, 0.03);                                      // brown
}
/// Lines across a surface every `pitch` metres: x is 1 in the line, y its slope. Fades to its share of the whole where it gets too fine.
fn ribs(x: f32, pitch: f32, wide: f32, edge: f32, foot: f32) -> vec2f {
  let k = (fract(x / pitch) - 0.5) * pitch;
  let e = max(edge, foot);
  let up = smoothstep(-wide * 0.5 - e, -wide * 0.5 + e, k) - smoothstep(wide * 0.5 - e, wide * 0.5 + e, k);
  let rise = exp(-sq((k + wide * 0.5) / e)) - exp(-sq((k - wide * 0.5) / e));
  let sharp = 1.0 - smoothstep(0.12, 0.5, foot / pitch);
  return vec2f(mix(wide / pitch, up, sharp), rise * sharp * min(edge / e, 1.0));
}
/// Bricks or stones in courses: x how deep in the joint, yz the slope at its edges, w a number for each one.
fn courses(p: vec2f, size: vec2f, joint: f32, foot: f32) -> vec4f {
  let row = floor(p.y / size.y);
  let q = vec2f(p.x / size.x + 0.5 * fract(row * 0.5) * 2.0, p.y / size.y);
  let c = floor(q);
  let h = u2f(hash3(vec3u(bitcast<u32>(i32(c.x)), bitcast<u32>(i32(c.y)), 11u)));
  let k = (fract(q) - 0.5) * size;
  let to = size * 0.5 - abs(k);                    // metres to the edge
  let e = max(joint, foot);
  let into = vec2f(1.0) - smoothstep(vec2f(0.0), vec2f(e), to);
  let sharp = 1.0 - smoothstep(0.2, 0.7, foot / size.y);
  return vec4f(max(into.x, into.y) * sharp, -sign(k) * into * sharp * min(joint / e, 1.0), h);
}

/// Lamps are as bright by day as by night, but next to snow in daylight hardly anything is left of them.
fn lampsNow() -> f32 {
  return 1.0 / (1.0 + 4.0 * luminance(skyLight(vec3f(0.0, 1.0, 0.0)) + frame.sunLight * 0.3));
}
/// Light of a window: the room behind the glass, its curtains, and what stands on the sill at this time of the year.
/// `p` runs in metres from the lower left corner, `d` looks in: right, up, into the house.
fn room(p: vec2f, size: vec2f, d: vec3f, number: u32, rnd: f32, foot: f32) -> vec3f {
  let house = u32(rnd * 65535.0);
  var h = hash3(vec3u(house, number, 3u));
  let r1 = u2f(h); h = pcg(h); let r2 = u2f(h); h = pcg(h); let r3 = u2f(h); h = pcg(h); let r4 = u2f(h); h = pcg(h); let r5 = u2f(h);
  let empty = u2f(hash3(vec3u(house, 991u, 5u)));
  let shop = number >= 200u && number < 220u;
  let church = number >= 220u && number < 240u;
  var chance = select(0.68, 0.0, empty < 0.14);
  if (number >= 120u && number < 150u) { chance = 0.07; }
  if (number >= 150u && number < 200u) { chance = 0.16; }
  if (shop || church) { chance = 2.0; }
  let now = lampsNow();
  let on = r1 < chance * mix(0.45, 1.0, smoothstep(0.05, 0.5, now));
  var out = vec3f(0.012, 0.011, 0.010);
  // Warm bulbs mostly, some cooler ones.
  var bulb = mix(vec3f(13.0, 7.0, 2.6), vec3f(11.0, 8.2, 5.0), sq(r2)) * mix(0.55, 1.35, r3);
  if (number >= 150u && number < 220u) { bulb = vec3f(11.0, 10.2, 8.6); }
  bulb *= now;
  if (church) { return now * vec3f(6.4, 3.5, 1.15) * (0.55 + 0.45 * smoothstep(0.0, size.y, p.y)) * mix(0.8, 1.1, r3); }
  if (on) {
    // A box with a lamp under the ceiling. The ray meets one of its walls.
    let lo = vec3f(-1.2 - r4, -0.95, 0.0);
    let hi = vec3f(size.x + 1.2 + r3, size.y + 0.7, select(3.2 + r2, 9.0, shop));
    let o = vec3f(p, 0.0);
    let to = (select(lo, hi, d > vec3f(0.0)) - o) / select(d, vec3f(1e-4), abs(d) < vec3f(1e-4));
    let t = min(to.x, min(to.y, to.z));
    let q = o + d * t;
    let lamp = vec3f(size.x * (0.2 + 0.6 * r5), hi.y - 0.42, hi.z * 0.5);
    var wall = mix(vec3f(0.62, 0.55, 0.42), vec3f(0.42, 0.50, 0.47), r5);
    var n = vec3f(0.0, 0.0, -1.0);
    if (to.x <= t) { n = vec3f(-sign(d.x), 0.0, 0.0); }
    if (to.y <= t) { n = vec3f(0.0, -sign(d.y), 0.0); wall = select(vec3f(0.30, 0.19, 0.11), vec3f(0.70, 0.68, 0.63), d.y > 0.0); }
    // Pictures, a cupboard, shelves full of goods: something dark or coloured on the far wall.
    if (to.z <= t) {
      let a = abs(q.xy - vec2f(size.x * r2, 1.05 + 0.3 * r4)) - vec2f(0.2 + 0.25 * r3, 0.24);
      if (max(a.x, a.y) < 0.0) { wall *= mix(vec3f(0.25, 0.3, 0.35), vec3f(0.6, 0.35, 0.25), r4); }
      if (q.x > lo.x + 0.1 && q.x < lo.x + 1.0 && q.y < 0.95) { wall *= vec3f(0.32, 0.24, 0.17); }
    }
    if (shop && q.y < 1.6 && n.y == 0.0) {
      let c = floor(vec2f(select(q.x, q.z, to.x <= t) / 0.23, q.y / 0.4));
      let g = hash3(vec3u(bitcast<u32>(i32(c.x)), bitcast<u32>(i32(c.y)), number));
      // Packets and tins: paper and card for the most part, with one strong colour here and there.
      let print = vec3f(u2f(g), u2f(pcg(g)), u2f(pcg(g + 7u)));
      wall = mix(vec3f(0.16 + 0.42 * print.x) * vec3f(1.0, 0.93, 0.82), 0.05 + 0.5 * print * print, 0.22 + 0.5 * step(0.86, print.z));
      wall *= 0.75 + 0.25 * step(0.08, abs(fract(select(q.x, q.z, to.x <= t) / 0.23) - 0.5));
      wall *= smoothstep(0.03, 0.06, abs(fract(q.y / 0.4) - 0.02) * 0.4);
    }
    let v = lamp - q;
    let r = dot(v, v);
    out = wall * bulb * (0.30 + 1.5 * sat(dot(n, v) * inverseSqrt(r)) / (0.55 + r));
    if (shop) { out = wall * bulb * 0.85; }
    // The lamp itself, in its shade.
    let near = lamp - o;
    let s = dot(near, d) / dot(d, d);
    let miss = length(near - d * s);
    if (s < t && !shop) { out += bulb * (2.2 * smoothstep(0.17 + foot, 0.15 - foot * 0.5, miss) + 0.25 * exp(-miss * 5.0)); }
  }
  if (shop) { return out; }
  // Curtains drawn to the sides, a short one above; some keep a blind all the way down.
  let fold = 0.78 + 0.22 * sin(p.x * 58.0 + 3.0 * sin(p.x * 17.0 + r2 * 9.0)) * (1.0 - smoothstep(0.01, 0.05, foot));
  let cloth = mix(vec3f(0.80, 0.74, 0.62), mix(vec3f(0.62, 0.22, 0.15), vec3f(0.40, 0.50, 0.55), step(0.5, r5)), step(0.72, r4));
  let side = size.x * mix(0.10, 0.24, r3) + 0.03 * sin(p.y * 4.0 + r1 * 20.0);
  let top = size.y * select(1.0, 0.84, r4 < 0.6) + 0.015 * sin(p.x * 21.0);
  let drawn = r2 > 0.84;
  if (drawn || min(p.x, size.x - p.x) < side || p.y > top) { out = select(vec3f(0.012), bulb * 0.30, on) * cloth * fold; }
  if (number < 120u && empty >= 0.14 && !drawn) {
    // Seven candles on an arch, or a paper star.
    let mid = vec2f(size.x * 0.5, 0.0);
    if (r5 < 0.42) {
      let sharp = max(0.011, foot * 0.8);
      let arch = abs(length((p - mid - vec2f(0.0, -0.03)) * vec2f(0.80, 1.0)) - 0.235);
      if (p.y > 0.055 && arch < 0.013 + foot * 0.4) { out = vec3f(0.10, 0.045, 0.018) + bulb * 0.02; }
      for (var i = -3; i <= 3; i++) {
        let a = p - mid - vec2f(f32(i) * 0.093, 0.335 - 0.052 * f32(abs(i)));
        out += now * vec3f(95.0, 58.0, 24.0) * sq(0.011 / sharp) * exp(-dot(a, a) / sq(sharp)) + now * vec3f(1.5, 0.85, 0.32) * exp(-dot(a, a) / 0.0021);
        if (abs(a.x) < 0.008 + foot * 0.3 && a.y < -0.012 && a.y > -0.085) { out = max(out, vec3f(0.9, 0.75, 0.5) * 0.8 * max(now, 0.3)); }
      }
    } else if (r5 < 0.58) {
      let a = p - vec2f(size.x * 0.5, size.y * 0.60);
      let l = length(a);
      let turn = abs(fract(atan2(a.x, a.y) / (2.0 * PI) * 7.0 + 0.5) - 0.5) * 2.0;
      let reach = 0.225 * mix(1.0, 0.44, turn);
      let k = smoothstep(reach + foot, reach - foot, l);
      out = mix(out, now * mix(vec3f(17.0, 4.2, 0.7), vec3f(16.0, 9.5, 3.6), step(0.5, r3)) * (1.25 - 3.4 * l) * mix(1.0, 0.72, step(0.5, fract(atan2(a.x, a.y) / (2.0 * PI) * 7.0 + 0.5))), k);
      out += now * vec3f(1.1, 0.4, 0.1) * exp(-l * 7.0);
    }
  }
  return out;
}

struct Targets { @location(0) color: vec4f, @location(1) velocity: vec2f }
@fragment fn fs(v: Out, @builtin(front_facing) facing: bool) -> Targets {
  let px = dpdx(v.world);
  let py = dpdy(v.world);
  let ux = dpdx(v.uv);
  let uy = dpdy(v.uv);
  let noise = ign(v.pos.xy, frame.frame);
  if (v.info.y < fract(noise * 1.618 + 0.13)) { discard; }
  let s = params.stuff[v.stuff];
  let made = u32(params.made[v.stuff].x + 0.5);
  let eye = normalize(frame.camPos - v.world);
  let away = distance(frame.camPos, v.world);
  var flat = normalize(v.n);
  if (!facing && dot(flat, eye) < 0.0) { flat = -flat; }
  var n = flat;
  var c = s.color;
  var rough = s.rough;
  var metal = s.metal;
  var hollow = 1.0;
  var glow = s.glow;
  // Metres that a pixel covers. Finer patterns than that would only sparkle.
  let foot = max(length(px), length(py));
  let soft = textureSampleLevel(snowTex, sWrap, v.world.xy * vec2f(0.7, 0.45) + v.world.zz * 0.7, SNOW_SOFT, max(1.0, log2(foot * 0.7 * f32(textureDimensions(snowTex).x)))).z - 0.5;
  let grit = textureSampleLevel(snowTex, sWrap, v.world.xz * 1.3 + v.world.yy * vec2f(0.9, 0.7), SNOW_GRIT, log2(max(away * 0.35, 1.0))).z - 0.5;
  // How far it is across and down one repeat of the pictures.
  let det = ux.x * uy.y - ux.y * uy.x;
  var through = vec3f(0.0);
  // Wind drives snow against one side of everything.
  let wind = dot(flat.xz, vec2f(-0.85, -0.53));
  var stuck = 0.0;
  var lies = smoothstep(0.42, 0.75, flat.y + soft * 0.6 + grit * 0.3);
  switch (made) {
    case WOOD: {
      let uv = v.uv + vec2f(v.rnd * 3.7, v.rnd * 11.3);
      let t = textureSampleGrad(woodTex, sWrap, uv, ux, uy);
      let r = textureSampleGrad(woodShape, sWrap, uv, ux, uy);
      let grey = luminance(t.rgb * t.rgb);
      c *= mix(vec3f(grey), t.rgb * t.rgb, 0.75) * mix(0.8, 1.2, v.rnd);
      // Tar has kept the foot dark, sun and frost have bleached the top.
      c *= mix(vec3f(0.55, 0.50, 0.46), vec3f(1.06, 1.05, 1.04), smoothstep(0.6, 3.4, v.info.x + soft * 1.2));
      n = relief(flat, px, py, ux, uy, (r.xy * 2.0 - 1.0) * 1.1);
      hollow = r.z * r.z;
      stuck = smoothstep(0.56, 0.74, wind * 0.60 + soft * 0.75 + grit * 0.35 + (0.8 - r.z) * 0.30 + 0.34 * exp(-max(v.info.x - 0.5, 0.0) * 1.6));
    }
    case ZINC: {
      if (away < 14.0) {
        let g = spangle(v.uv * 90.0);
        let k = 1.0 - smoothstep(7.0, 14.0, away);
        c *= mix(1.0, 0.86 + 0.28 * g.x, k);
        rough += (g.x - 0.5) * 0.16 * k;
      }
      // White rust and grime run down from above.
      c *= 0.84 + 0.4 * soft;
      stuck = 0.8 * smoothstep(0.80, 0.95, wind * 0.62 + soft * 0.9 + grit * 0.4);
    }
    case PLASTIC: {
      // Bleached by the sun and scuffed by the plough; salt and snow dust stick low down.
      let worn = smoothstep(0.05, 0.4, soft + grit * 0.8);
      c = mix(c, c * 0.72 + vec3f(0.10, 0.07, 0.05), worn * 0.55);
      rough = mix(rough, 0.75, worn);
      let low = exp(-max(v.info.x - 0.35, 0.0) * 2.2);
      stuck = smoothstep(0.62, 0.86, wind * 0.52 + soft * 0.8 + grit * 0.55 + 0.34 * low);
      lies = 0.0;
    }
    case FOIL: {
      stuck = 0.85 * smoothstep(0.80, 1.0, wind * 0.60 + soft * 0.8 + grit * 0.5);
      if (away < 9.0) {
        // Honeycomb under the clear film.
        let g = vec2f(1.0, 1.7320508);
        let q = v.uv * 150.0 / g;
        let d = (fract(q) - 0.5) * g;
        let e = (fract(q + 0.5) - 0.5) * g;
        let h = abs(select(d, e, dot(e, e) < dot(d, d)));
        c *= 1.0 - 0.32 * smoothstep(0.38, 0.5, max(dot(h, vec2f(0.5, 0.8660254)), h.x)) * (1.0 - smoothstep(4.0, 9.0, away));
      }
    }
    case SNOW: {
      n = normalize(flat + vec3f(soft, grit * 0.5, -soft) * 0.35 + (vec3f(grit) - vec3f(0.0, grit, 0.0)) * 0.5);
      lies = 0.0;
      stuck = 1.0;
    }
    case LAMP: {
      // Ribs cast into the glass bowl spread the light.
      let rib = sin(v.uv.x * 2.0 * PI * 36.0);
      n = normalize(flat + vec3f(rib * 0.16, 0.0, -rib * 0.16) * (1.0 - smoothstep(6.0, 16.0, away)));
      let down = sat(-flat.y);
      glow = frame.street.rgb * v.info.z * (0.55 + 1.9 * pow(down, 3.0)) * (1.0 + 0.18 * rib * (1.0 - smoothstep(6.0, 16.0, away)));
      if (frame.street.w <= 0.0) { glow = vec3f(0.0); }
      lies = 0.0;
      stuck = 0.6 * smoothstep(0.85, 1.05, wind * 0.6 + soft * 0.9 + grit * 0.4);
    }
    case PAINT, BOARD, TRIM: {
      if (made == PAINT) { c = houseColour(v.rnd); }
      // Boards stand upright on most houses and lie on the others.
      let lying = made == PAINT && fract(v.rnd * 7.31) < 0.4;
      let q = select(v.uv, vec2f(v.uv.y, v.uv.x), lying);
      let grain = textureSampleGrad(woodTex, sWrap, q * vec2f(1.3, 0.62), select(ux, ux.yx, lying) * vec2f(1.3, 0.62), select(uy, uy.yx, lying) * vec2f(1.3, 0.62)).rgb;
      c *= mix(1.0, luminance(grain * grain) / 0.131, select(0.30, 0.14, made == TRIM));
      if (made != TRIM) {
        let pitch = select(0.185, 0.145, lying);
        let e = ribs(q.x, pitch, select(0.055, 0.018, lying), 0.006, foot);
        let tone = u2f(hash3(vec3u(bitcast<u32>(i32(floor(q.x / pitch))), u32(v.rnd * 9999.0), 2u)));
        c *= mix(0.90, 1.08, mix(0.5, tone, 1.0 - smoothstep(0.05, 0.16, foot)));
        // Upright ones have a narrow board over every joint, lying ones overlap: a shadow runs along each.
        if (lying) { hollow *= 1.0 - 0.55 * e.x; c *= 1.0 - 0.45 * e.x; } else { hollow *= 1.0 - 0.35 * abs(e.y); }
        n = relief(flat, px, py, ux, uy, select(vec2f(-e.y, 0.0), vec2f(0.0, 0.5 * e.y), lying));
      }
      // Rain has splashed the foot, sun has bleached the rest a little.
      c *= mix(vec3f(0.72, 0.70, 0.68), vec3f(1.0), smoothstep(0.35, 1.5, v.info.x + soft)) * (1.0 + 0.16 * soft);
      stuck = max(0.75 * smoothstep(0.78, 1.0, wind * 0.62 + soft * 0.85 + grit * 0.4), smoothstep(0.62, 1.1, 0.75 * exp(-max(v.info.x - 0.45, 0.0) * 3.0) + soft * 0.8 + grit * 0.5));
    }
    case GLASS, PANE: {
      let across = (px * uy.y - py * ux.y) / det;
      let up = -(py * ux.x - px * uy.x) / det;
      let size = vec2f(length(across), length(up));
      let at = vec2f(v.uv.x, 1.0 - v.uv.y);
      let p = at * size;
      var bar = 0.0;
      if (made == PANE) {
        let many = select(vec2f(2.0, 3.0), vec2f(3.0, 2.0), size.x > 1.2);
        let g = abs(fract(at * many + 0.5) - 0.5) / many * size;
        let rim = min(at, 1.0 - at) * size;
        bar = 1.0 - smoothstep(-foot, foot, min(min(g.x, g.y) - 0.021, min(rim.x, rim.y) - 0.055)) * 1.0;
        bar *= mix(1.0, 0.75, smoothstep(0.02, 0.2, foot));
      }
      c = mix(vec3f(0.008), vec3f(0.70, 0.69, 0.66), bar);
      rough = mix(0.1, 0.6, bar);
      through = room(p, size, vec3f(dot(-eye, across / size.x), dot(-eye, up / size.y), max(dot(eye, flat), 0.05)), v.number, v.rnd, foot) * (1.0 - bar);
      // Frost grows in from the corners, snow collects below.
      let rim = min(min(p.x, size.x - p.x), min(p.y, (size.y - p.y) * 1.6));
      stuck = 0.62 * smoothstep(0.17, 0.0, rim + 0.16 * soft + 0.12 * grit) * step(fract(v.rnd * 31.7), 0.75);
      lies = 0.0;
      n = normalize(flat + vec3f(soft, grit * 0.4, -soft) * 0.012);
    }
    case STONE: {
      let k = courses(v.uv + vec2f(0.0, 0.1), vec2f(0.62, 0.34), 0.022, foot);
      c *= mix(0.72, 1.25, k.w) * (1.0 + 0.8 * grit) * (1.0 - 0.45 * k.x);
      n = relief(flat, px, py, ux, uy, k.yz * 0.7 + vec2f(grit, soft) * 0.5);
      hollow = 1.0 - 0.5 * k.x;
      stuck = smoothstep(0.55, 0.9, wind * 0.5 + soft * 0.8 + grit * 0.5 + 0.35 * k.x + 0.35 * exp(-max(v.info.x - 0.3, 0.0) * 4.0));
    }
    case BRICK: {
      let k = courses(v.uv, vec2f(0.25, 0.077), 0.009, foot);
      c = mix(c * mix(0.6, 1.35, k.w), vec3f(0.36, 0.34, 0.31), k.x * 0.8) * (1.0 + 0.5 * grit);
      n = relief(flat, px, py, ux, uy, k.yz * 0.55 + vec2f(grit) * 0.2);
      hollow = 1.0 - 0.35 * k.x;
      stuck = smoothstep(0.66, 0.95, wind * 0.6 + soft * 0.9 + grit * 0.4 + 0.2 * k.x);
    }
    case TIN: {
      c *= 1.0 + 0.5 * soft;
      stuck = 0.8 * smoothstep(0.7, 0.95, wind * 0.6 + soft * 0.9 + grit * 0.4);
    }
    case DRIFT: {
      // Seen from above; on steep places the picture is stretched, which looks like snow that has slid.
      let q = v.world.xz + v.world.yy * vec2f(0.45, 0.31);
      let qx = px.xz + px.yy * vec2f(0.45, 0.31);
      let qy = py.xz + py.yy * vec2f(0.45, 0.31);
      let a = textureSampleGrad(snowTex, sWrap, q / 2.7, SNOW_SOFT, qx / 2.7, qy / 2.7);
      let b = textureSampleGrad(snowTex, sWrap, q.yx / 0.83, SNOW_SOFT, qx.yx / 0.83, qy.yx / 0.83);
      let e = textureSampleGrad(snowTex, sWrap, q / 9.0, SNOW_SOFT, qx / 9.0, qy / 9.0);
      let t = (a.xy * 2.0 - 1.0) * 0.30 + (b.yx * 2.0 - 1.0) * 0.12 + (e.xy * 2.0 - 1.0) * 0.30;
      n = normalize(flat + vec3f(t.x, 0.0, -t.y));
      c = vec3f(0.885, 0.9, 0.925) * (0.96 + 0.06 * a.z);
      hollow = mix(1.0, a.w, 0.7);
      lies = 0.0;
      stuck = 1.0;
    }
    case ICE: {
      through = skyLight(-eye) * 0.10 + skyLight(flat) * 0.05;
      lies = 0.0;
    }
    case BULB: {
      glow = lampsNow() * vec3f(46.0, 27.0, 10.5) * step(0.14, u2f(hash3(vec3u(u32(v.rnd * 65535.0), 991u, 5u)))) * (0.6 + 0.4 * abs(dot(flat, eye)));
      lies = 0.0;
    }
    case SIGNAL: {
      // Rings of light in a dark glass; next to snow in full sun it is only just to be seen.
      let go = v.info.z > 8.5;
      let on = f32(select(!go && f32(v.number) <= v.info.z, go, v.number == 9u));
      let l = length(v.uv - 0.5) * 2.0;
      glow = c * on * mix(9.0, 42.0, lampsNow()) * (0.65 + 0.35 * cos(l * 9.0)) * (1.0 - 0.5 * l * l);
      c *= 0.10;
      lies = 0.0;
    }
    case STRAW: {
      // Along its sides the halms lie side by side; at its ends one looks at where they were cut.
      let cut = abs(v.uv.y) > 1.5;
      let a = textureSampleLevel(snowTex, sWrap, v.uv * select(vec2f(0.42, 7.5), vec2f(3.1, 3.4), cut) + v.rnd, SNOW_GRIT, log2(max(foot * 1100.0, 1.0)));
      let b = textureSampleLevel(snowTex, sWrap, v.uv * select(vec2f(1.3, 21.0), vec2f(9.0, 9.0), cut) + v.rnd * 3.0, SNOW_GRIT, log2(max(foot * 2600.0, 1.0)));
      // The baler pushed it in wad by wad, each a little darker or paler than the next, with a gap between them.
      let bend = textureSampleLevel(snowTex, sWrap, v.uv * vec2f(0.31, 0.47) + v.rnd * 5.0, SNOW_GRIT, 2.0);
      let wad = v.uv.x / 0.09 + 1.6 * (bend.z - 0.5) + 0.5 * bend.x;
      let gap = select(ribs(wad * 0.09, 0.09, 0.012, 0.010, foot).x, 0.0, cut) * (0.25 + 0.75 * bend.y);
      let tone = select(u2f(hash3(vec3u(bitcast<u32>(i32(floor(wad))), u32(v.rnd * 997.0), 5u))), 0.35, cut);
      c *= (0.14 + 1.05 * a.z + 0.70 * b.z) * mix(0.80, 1.08, tone) * (1.0 - 0.32 * gap);
      // Weathered halms have gone grey.
      c = mix(c, vec3f(dot(c, vec3f(0.35, 0.45, 0.20))), 0.15 + 0.45 * b.z * tone);
      n = relief(flat, px, py, ux, uy, (a.xy * 2.0 - 1.0) * 1.3);
      hollow = mix(0.45, 1.0, a.z) * (1.0 - 0.3 * gap);
      stuck = 0.8 * smoothstep(0.74, 1.02, wind * 0.5 + soft + grit * 0.6);
    }
    case LOG: {
      let a = textureSampleLevel(snowTex, sWrap, v.uv * vec2f(2.4, 0.5) + v.rnd, SNOW_GRIT, log2(max(foot * 700.0, 1.0)));
      c *= 0.45 + 1.1 * a.z;
      n = relief(flat, px, py, ux, uy, (a.xy * 2.0 - 1.0) * 0.8);
      stuck = 0.8 * smoothstep(0.72, 1.0, wind * 0.5 + soft + grit * 0.6);
    }
    case END: {
      let q = v.uv - 0.5;
      let l = length(q) + 0.02 * sin(atan2(q.y, q.x) * 3.0 + v.world.x * 7.0);
      let ring = 0.5 + 0.5 * sin(l * 150.0);
      c *= mix(0.93, mix(0.72, 1.08, ring), 1.0 - smoothstep(0.004, 0.014, foot)) * mix(1.0, 0.55, smoothstep(0.44, 0.49, l)) * mix(0.75, 1.0, smoothstep(0.0, 0.16, l));
      c *= 1.0 + 0.6 * soft;
      stuck = 0.7 * smoothstep(0.62, 0.95, wind * 0.4 + soft + grit * 0.7);
    }
    default: {}
  }
  let snow = max(stuck, lies);
  c = mix(c, vec3f(0.86, 0.88, 0.92), snow);
  rough = clamp(mix(rough, 0.95, snow), 0.12, 1.0);
  metal *= 1.0 - snow;
  hollow = mix(hollow, 1.0, snow * 0.7);
  n = normalize(mix(n, flat, snow * select(0.6, 0.0, made == SNOW || made == DRIFT)));

  let land = textureSampleLevel(landTex, sClamp, landUv(v.world.xz), 0.0);
  let open = mix(min(land.w * 1.25, 1.0), 1.0, sat(v.info.x / 9.0));
  // The houses that throw the shadows have no openings: ask for glass in front of the wall, not deep in it.
  let sun = sunSeen(v.world + flat * select(0.0, 0.14, made == GLASS), flat, noise);
  let nl = dot(n, frame.sunDir);
  let wrap = 0.14 * snow;                          // light goes some way into snow
  let dull = c * (1.0 - metal);
  var out = dull * frame.sunLight * sun * sat((nl + wrap) / (1.0 + wrap)) / PI;
  out += dull * (skyLight(n) * open + groundLight(n) * (0.45 + 0.55 * open)) * hollow / PI;
  out += dull * (lampLight(v.world, n) * mix(hollow, 1.0, 0.4) + fromLitSnow(v.world, n)) / PI;
  // What shines.
  let f0 = mix(vec3f(0.04), c, metal);
  let nv = max(abs(dot(n, eye)), 1e-3);
  let a = rough * rough;
  let r = reflect(-eye, n);
  let level = smoothstep(-0.25 - 0.5 * rough, 0.12 + 0.5 * rough, r.y);
  // Bare metal mirrors that pool of light rather than being lit by it.
  let around = mix((frame.bounce * 0.8 + fromLitSnow(v.world, vec3f(0.0, -1.0, 0.0))) / PI, skyDull(normalize(vec3f(r.x, max(r.y, 0.02), r.z))) * mix(open, 1.0, sat(r.y)), level);
  out += around * sheen(f0, rough, nv) * hollow;
  if (sun > 0.0 && nl > 0.0) {
    let h = normalize(frame.sunDir + eye);
    out += frame.sunLight * sun * nl * ggxD(sat(dot(n, h)), a) * ggxV(nl, nv, a) * schlick(f0, sat(dot(h, eye)));
  }
  if (frame.lampsOn > 0.0 && rough < 0.8) {
    let to = normalize((frame.lampA.xyz + frame.lampB.xyz) * 0.5 - v.world);
    let kl = dot(n, to);
    if (kl > 0.0) {
      let h = normalize(to + eye);
      out += headLight(v.world, to) * kl * ggxD(sat(dot(n, h)), a) * ggxV(kl, nv, a) * schlick(f0, sat(dot(h, eye)));
    }
  }
  if (made == FOIL) { out += thrown(v.world, n, eye) * (1.0 - snow) * c; }
  out += glow * (1.0 - snow * 0.7) + through * (1.0 - schlick(f0, nv)) * (1.0 - snow * 0.75);
  return Targets(vec4f(throughAir(out, v.world), 1.0), motion(v.pos.xy, v.prev));
}
#endif
