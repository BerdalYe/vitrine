diagnostic(off, derivative_uniformity);
#include "snow"
// The ground: squares that get coarser with distance, and the road as a strip of its own.
#if MEET
// Where two roads meet, or a road and a yard: a net of points that know how they lie to both.
struct Params {
  middle: vec2f, ahead: vec2f,                    // of the net, on the ground
  cell: f32, side: f32, every: f32, sink: f32,    // metres between points, points along a side, take every so many
  cutA: vec2f, cutB: vec2f,                       // from where to where each road is drawn by this net
  ends: vec2f, yard: f32, first: f32,             // where the roads end, 1 when the second one is a yard, first point
}
/// Along and across the first road, along and across the second, directions of both, height of the bank.
struct NetPoint { a: vec2f, b: vec2f, da: u32, db: u32, bank: f32, spare: f32 }
@group(1) @binding(0) var<uniform> params: Params;
@group(1) @binding(1) var<storage, read> net: array<NetPoint>;
#else
struct Params {
  // Squares: middle and size of one. Strip: middle (along, across) of the fine piece around the car; `spacing` is half its
  // length in the strip that leaves room for it, and 0 in that piece itself; `half` is half its width, 0 where there is none.
  origin: vec2f, spacing: f32, half: f32,
  start: f32, step: f32, across: f32, sink: f32,  // strip
  first: f32, count: f32, near: f32, spare: f32,  // which points belong to this road; 1 close to the eye
}
struct RoadPoint { x: f32, z: f32, tx: f32, tz: f32, left: f32, right: f32, y: f32, met: f32 }
@group(1) @binding(0) var<uniform> params: Params;
@group(1) @binding(1) var<storage, read> road: array<RoadPoint>;
#endif
@group(1) @binding(2) var trackTex: texture_2d<f32>;   // what the car has done to the snow, see track.wgsl

struct Out {
  @builtin(position) pos: vec4f,
  @location(0) world: vec3f,
  @location(1) prev: vec4f,
#if MEET
  @location(2) ab: vec4f,                           // along and across both roads
  @location(3) dirs: vec4f,                         // ahead on both
  @location(4) bank: f32,
#else
#if STRIP
  @location(2) lane: vec4f,                         // along, across, bank, share of deep snow
  @location(3) dirs: vec4f,                         // right, ahead
#endif
#endif
  @location(5) sunk: f32,                           // how far the mesh itself goes down with the tracks
}

const TRACK_SIZE = 64.0;
const TRACK_DEEP = 0.5;
const TRACK_HIGH = 0.25;
/// How far the snow is pressed down and pushed up here, metres, and how hard it is packed.
fn trackAt(p: vec2f) -> vec3f {
  let away = max(abs(p.x - frame.car.x), abs(p.y - frame.car.z));
  if (away > 31.0) { return vec3f(0.0); }
  return textureSampleLevel(trackTex, sWrap, p / TRACK_SIZE, 0.0).xyz * vec3f(TRACK_DEEP, TRACK_HIGH, 1.0) * smoothstep(31.0, 27.0, away);
}
/// How much lower than untouched snow it is here.
fn pressedAt(p: vec2f) -> f32 { let t = trackAt(p); return t.x - t.y; }
/// The same for a mesh whose corners are `gap` apart: what it cannot show is left to the shading.
fn pressedMesh(p: vec2f, gap: f32) -> f32 {
  if (gap < 0.1) { return pressedAt(p); }
  let e = min(gap, 0.5) * 0.35;
  return 0.25 * (pressedAt(p + vec2f(e, e)) + pressedAt(p + vec2f(-e, e)) + pressedAt(p + vec2f(e, -e)) + pressedAt(p + vec2f(-e, -e)));
}

#if STRIP
struct Spot { lane: vec4f, right: vec2f, ahead: vec2f, met: bool }   // lane as above; met is false where another piece of road is drawn
fn deepAt(d: f32) -> f32 { return smoothstep(HALF_WIDTH - 0.1, HALF_WIDTH + 0.7, abs(d)); }
fn lakeAt(p: vec2f) -> f32 { return sat((textureSampleLevel(landTex, sClamp, landUv(p), 0.0).w - 1.0) * 1.4); }
#endif

#if MEET
/// Up to where roads round off the corner between them, as in roads.ts.
const ROUND = 11.0;
/// How this place lies to what the plough has cleared, where two of its ways meet. As `shaped` in roads.ts.
fn meet(ab: vec4f, dirs: vec4f, bank: f32, noise: f32) -> Spot {
  let da = normalize(dirs.xy);
  let db = normalize(dirs.zw);
  // How far beyond the end of a road.
  let overA = min(ab.x, 0.0) + max(ab.x - params.ends.x, 0.0);
  let overB = (min(ab.z, 0.0) + max(ab.z - params.ends.y, 0.0)) * (1.0 - params.yard);
  let across = select(ab.w, max(ab.w, 0.0), params.yard > 0.5);
  let ua = length(vec2f(ab.y, overA));
  let ub = length(vec2f(across, overB));
  // The ways in which both distances grow.
  let ga = (vec2f(-da.y, da.x) * ab.y + da * overA) / max(ua, 1e-4);
  let gb = (vec2f(-db.y, db.x) * across + db * overB) / max(ub, 1e-4);
  let k = ROUND * sat(1.0 - dot(ga, gb));
  let h = max(k - abs(ua - ub), 0.0) / max(k, 1e-3);
  let u = max(min(ua, ub) - h * h * k * 0.25, 0.0);
  // Halfway between them the pattern of one road gives way to that of the other, dot by dot.
  let first = ua + (noise - 0.5) * 1.6 < ub;
  let share = select(1.0 - 0.5 * h, 0.5 * h, ua > ub);
  let grow = ga * share + gb * (1.0 - share);
  let side = select(select(-1.0, 1.0, ab.w >= 0.0 || params.yard > 0.5), select(-1.0, 1.0, ab.y >= 0.0), first);
  var o: Spot;
  o.lane = vec4f(select(ab.z, ab.x, first), side * u, bank, deepAt(u));
  inYard = params.yard > 0.5 && !first;
  aside = select(ab.w, ab.y, first) - o.lane.y;
  let along = select(db, da, first);
  grain = select(vec4f(-along.y, along.x, along), vec4f(1.0, 0.0, 0.0, 1.0), inYard);
  o.right = normalize(grow + vec2f(1e-5, 0.0)) * side;
  o.ahead = vec2f(o.right.y, -o.right.x);
  let nearer = ua < ub;
  let s = select(ab.z, ab.x, nearer);
  let cut = select(params.cutB, params.cutA, nearer);
  o.met = (select(params.yard > 0.5, false, nearer) || (s >= cut.x && s <= cut.y)) && min(ua, ub) < 14.0;
  return o;
}
@vertex fn vs(@builtin(vertex_index) id: u32) -> Out {
  let side = u32(params.side);
  let i = vec2u(id % side, id / side);
  let q = net[u32(params.first) + id];
  let g = (vec2f(i) - f32(side - 1u) * 0.5) * params.cell;
  let xz = params.middle + params.ahead * g.x + vec2f(-params.ahead.y, params.ahead.x) * g.y;
  let dirs = vec4f(unpack2x16snorm(q.da), unpack2x16snorm(q.db));
  let ab = vec4f(q.a, q.b);
  let m = meet(ab, dirs, q.bank, 0.5);
  let d = m.lane.y;
  let grid = params.cell * params.every;
  let lump = textureSampleLevel(snowTex, sWrap, vec2f(alongSlope(d, q.bank), m.lane.x) / LUMP_SIZE, SNOW_SOFT, log2(grid * 1024.0 / LUMP_SIZE)).z;
  var y = heightAt(xz) + laneHeight(d, q.bank, lakeAt(xz)) + (lump - 0.55) * LUMP_HEIGHT * bankZone(d, q.bank);
  var sunk = 0.0;
  if (params.every < 1.5) { sunk = pressedMesh(xz, grid); }
  y -= sunk;
  y -= params.sink + 0.05 * smoothstep(12.5, 14.0, abs(d));
  let w = vec3f(xz.x, y, xz.y);
  var o: Out;
  o.pos = frame.viewProj * vec4f(w, 1.0);
  o.world = w;
  o.prev = frame.prevViewProj * vec4f(w, 1.0);
  o.sunk = sunk;
  o.ab = ab;
  o.dirs = dirs;
  o.bank = q.bank;
  return o;
}
#else
#if STRIP
// Across the road, metres: close together where the banks are.
const ACROSS = array<f32, 17>(0.0, 0.7, 1.4, 2.1, 2.6, 2.95, 3.2, 3.45, 3.7, 4.0, 4.4, 5.0, 5.8, 7.0, 9.0, 11.5, 14.0);
/// A point of the strip: where it is, how far the car has pressed it down, height of the bank, ahead.
struct Point { w: vec3f, sunk: f32, bank: f32, ahead: vec2f }
/// `s` metres along the road and `d` right of its middle, with only as much detail as points `grid` apart can carry.
fn point(s: f32, d: f32, grid: f32, close: bool) -> Point {
  let f = floor(s);
  let i = u32(params.first + f);
  let a = road[i];
  let b = road[min(i + 1u, u32(params.first + params.count) - 1u)];
  let t = s - f;
  var o: Point;
  o.ahead = normalize(mix(vec2f(a.tx, a.tz), vec2f(b.tx, b.tz), t));
  let xz = mix(vec2f(a.x, a.z), vec2f(b.x, b.z), t) + vec2f(-o.ahead.y, o.ahead.x) * d;
  o.bank = select(mix(a.left, b.left, t), mix(a.right, b.right, t), d > 0.0);
  let lump = textureSampleLevel(snowTex, sWrap, vec2f(alongSlope(d, o.bank), s) / LUMP_SIZE, SNOW_SOFT, log2(grid * 1024.0 / LUMP_SIZE)).z;
  if (close) { o.sunk = pressedMesh(xz, grid); }
  o.w = vec3f(xz.x, heightAt(xz) + laneHeight(d, o.bank, lakeAt(xz)) + (lump - 0.55) * LUMP_HEIGHT * bankZone(d, o.bank) - o.sunk, xz.y);
  return o;
}
@vertex fn vs(@builtin(vertex_index) id: u32) -> Out {
  let n = u32(params.across);
  let row = id / n;
  let col = id % n;
  var d = 0.0;
  let tight = params.half > 0.0 && params.spacing == 0.0;
  if (tight) {
    d = params.origin.y + (f32(col) / f32(n - 1u) * 2.0 - 1.0) * params.half;
  } else if (n > 40u) {
    d = (f32(col) / f32(n - 1u) * 2.0 - 1.0) * 14.0;
  } else {
    let skip = 32u / (n - 1u);
    let c = i32(col * skip) - 16;
    d = ACROSS[abs(c)] * sign(f32(c));
  }
  // A road ends where it ends: rows beyond fall together.
  let s = clamp(params.start + f32(row) * params.step, 0.0, params.count - 1.0);
  let deep = deepAt(d);
  let q = point(s, d, select(max(params.step, 28.0 / f32(n)), params.step, tight), tight || n > 40u);
  var y = q.w.y;
  if (tight) {
    // Towards its rim it takes the shape of the coarser strip around it, four times as wide from point to point. What sticks out
    // of that, point by point, would stand there like teeth. The rim itself hangs down a little, so that no gap shows.
    let rows = u32(round((params.origin.x - params.start) * 2.0 / params.step));
    let inwards = min(min(row, max(rows, row) - row), min(col, n - 1u - col));
    if (inwards < 7u) {
      let wide = params.step * 4.0;
      let g = vec2f(s, d) / wide;
      let c = floor(g + 1e-3);
      let e = max(g - c, vec2f(0.0));
      // The same two triangles as in stripIndex.
      let low = e.x + e.y <= 1.0;
      let r = select(vec2f(1.0), vec2f(0.0), low);
      let ys = vec3f(point((c.x + r.x) * wide, (c.y + r.y) * wide, wide, true).w.y, point((c.x + 1.0) * wide, c.y * wide, wide, true).w.y, point(c.x * wide, (c.y + 1.0) * wide, wide, true).w.y);
      let shares = select(vec3f(e.x + e.y - 1.0, 1.0 - e.y, 1.0 - e.x), vec3f(1.0 - e.x - e.y, e.x, e.y), low);
      y = mix(dot(ys, shares), y, smoothstep(1.0, 7.0, f32(inwards)));
    }
    y += select(0.003, -0.10, inwards == 0u);
  } else if (params.half > 0.0 && abs(s - params.origin.x) < params.spacing - params.step * 1.5 && abs(d - params.origin.y) < params.half - 42.0 / f32(n)) {
    y -= 0.8;
  }
  y -= params.sink + 0.05 * smoothstep(12.5, 14.0, abs(d));
  let w = vec3f(q.w.x, y, q.w.z);
  var o: Out;
  o.pos = frame.viewProj * vec4f(w, 1.0);
  o.world = w;
  o.prev = frame.prevViewProj * vec4f(w, 1.0);
  o.sunk = q.sunk;
  o.lane = vec4f(s, d, q.bank, deep);
  o.dirs = vec4f(-q.ahead.y, q.ahead.x, q.ahead);
  return o;
}
#else
@vertex fn vs(@builtin(vertex_index) id: u32) -> Out {
  let side = 65u;
  var g = vec2f(f32(id % side), f32(id / side)) - 32.0;
  // Towards the outer edge every other point slides onto its neighbour, to meet the coarser square outside.
  let edge = sat((max(abs(g.x), abs(g.y)) - 24.0) / 7.0);
  g -= fract(g * 0.5) * 2.0 * edge;
  // Out there its heights are taken as coarsely as the square outside takes them. Otherwise the two would not meet, and where a
  // deep track crosses from one to the other a dark splinter would show.
  let gap = params.spacing * (1.0 + edge);
  let xz = clamp(params.origin + g * params.spacing, vec2f(1.0 - LAND * 0.5), vec2f(LAND * 0.5 - STEP - 1.0));
  let info = textureSampleLevel(landTex, sClamp, landUv(xz), 0.0);
  let lake = sat((info.w - 1.0) * 1.4);
  var y = heightAt(xz) + mix(DEEP_SNOW, 0.05, lake);
  let soft = textureSampleLevel(snowTex, sWrap, xz.yx / 13.0, SNOW_SOFT, log2(gap * 1024.0 / 13.0)).z;
  y += (soft - 0.5) * 0.24 * (1.0 - lake);
  var sunk = 0.0;
  if (params.spacing < 0.9) { sunk = pressedMesh(xz, gap) * select(1.0 - edge, 1.0, params.spacing < 0.45); }
  y -= sunk;
  // Sinks away below the road strip, which lies on top.
  y -= smoothstep(12.0 + gap * 0.8, 10.5, info.z) * (0.9 + gap * 0.2);
  let w = vec3f(xz.x, y, xz.y);
  var o: Out;
  o.pos = frame.viewProj * vec4f(w, 1.0);
  o.world = w;
  o.prev = frame.prevViewProj * vec4f(w, 1.0);
  o.sunk = sunk;
  return o;
}
#endif
#endif

struct Targets { @location(0) color: vec4f, @location(1) velocity: vec2f }

/// Shapes the snow where the car has been: walls and heaps, a packed floor, blue light down in a deep rut.
fn pressTracks(k: ptr<function, Look>, p: vec2f, lake: f32, foot: f32) {
  let t = trackAt(p);
  let fade = smoothstep(0.35, 0.1, foot);
  let e = TRACK_SIZE / f32(textureDimensions(trackTex).x) * max(1.0, foot * 24.0);
  let x = pressedAt(p + vec2f(e, 0.0)) - pressedAt(p - vec2f(e, 0.0));
  let y = pressedAt(p + vec2f(0.0, e)) - pressedAt(p - vec2f(0.0, e));
  if (t.x + t.y + abs(x) + abs(y) < 0.001) { return; }
  // How much lower it lies than what is around: down there less sky is seen.
  let r = 0.17;
  let around = 0.25 * (pressedAt(p + vec2f(r, r)) + pressedAt(p + vec2f(-r, r)) + pressedAt(p + vec2f(r, -r)) + pressedAt(p + vec2f(-r, -r)));
  let below = max(t.x - t.y - around, 0.0) + t.x * 0.25;
  let pack = t.z * smoothstep(0.0, 0.008, t.x) * fade;
  let heap = sat(t.y * 30.0) * fade;
  (*k).tilt = (*k).tilt * (1.0 - 0.75 * pack) + clamp(vec2f(x, y) * fade / (2.0 * e), vec2f(-1.6), vec2f(1.6));
  (*k).hollow *= 1.0 - fade * min(below * 3.2, 0.55);
  (*k).loose *= 1.0 - 0.85 * pack;
  // Pressed together it is darker and duller, and only the blue of the light comes far through it.
  (*k).albedo *= mix(vec3f(1.0), vec3f(0.80, 0.845, 0.90), pack * mix(0.55, 1.0, sat(t.x * 12.0)));
  (*k).rough = mix((*k).rough, 0.42, pack * 0.7);
  (*k).albedo = mix((*k).albedo, vec3f(0.89, 0.905, 0.93), heap * 0.8 * (1.0 - pack));
  (*k).ice *= 1.0 - heap;
  (*k).loose = mix((*k).loose, 1.0, heap * 0.7);
  // Out on the lake there is ice just below.
  if (lake > 0.0) {
    let bare = lake * pack * 0.8;
    (*k).albedo = mix((*k).albedo, vec3f(0.10, 0.155, 0.18), bare);
    (*k).rough = mix((*k).rough, 0.2, bare);
    (*k).ice = max((*k).ice, bare);
  }
}

#if DRIFT
/// How much snow is in the air, and how far it shades the ground below.
const DENSE = 13.0;
const UNDER = 0.45;
/// Snow that creeps over the ground with the wind: a layer of air up to the ankles, full of streamers of powder that wind,
/// thicken and tear off. It has height, so they slide over the ground as one drives by, and seen flat from afar they close up into
/// a veil. `ray` points away from the eye. Returns how much it hides, and how thick it is right at the ground.
fn drifting(p: vec3f, ray: vec3f, up: vec3f, foot: f32, noise: f32) -> vec2f {
  // Not the wind of this moment: with that, all of it came and went with every blow.
  let force = frame.night.w;
  if (force <= 0.004) { return vec2f(0.0); }
  let way = vec2f(0.848, 0.530);
  let aside = vec2f(-way.y, way.x);
  let rise = max(-dot(ray, up), 0.02);
  // Metres to the side for each metre up along the line of sight.
  let slip = -(ray.xz + up.xz * rise) / rise;
  let gone = frame.wind.w;
  let blur = max(log2(f32(textureDimensions(snowTex).x) / 1024.0) + 2.4, 0.0);
  let far = log2(max(foot / 0.03, 1.0));
  let a0 = dot(p.xz, way);
  let b0 = dot(p.xz, aside);
  let gust = textureSampleLevel(snowTex, sWrap, vec2f((a0 - 0.85 * gone) / 120.0, b0 / 60.0 + 0.4), SNOW_LUMPS, blur + 2.1).z;
  // A gust is a front that comes over the field. Between two of them it gets thin, and never stops.
  let here = mix(0.22 + 0.4 * force, 1.0, smoothstep(0.32, 0.86, gust)) * smoothstep(0.0, 0.22, force);
  let tall = 0.03 + 0.10 * force;
  // The paths wind from side to side. Even waves, each a little out of step with its neighbour: noise in their place would fold
  // the streamers over into rings, as in a fingerprint.
  let u = a0 - 0.8 * gone;
  let phase = 3.5 * textureSampleLevel(snowTex, sWrap, vec2f(u / 90.0, b0 / 60.0 + 0.7), SNOW_LUMPS, blur + 3.6).z;
  let winds = 0.60 * sin(u * 0.21 + b0 * 0.13 + phase) + 0.17 * sin(u * 0.63 - b0 * 0.33 + 2.0 * phase) + 0.05 * sin(u * 1.9 + b0 * 0.9);
  // From afar they run together.
  let fine = 1.0 / (1.0 + far * 0.35);
  var sum = 0.0;
  var low = 0.0;
  for (var i = 0; i < $DRIFT; i++) {
    // Thinner with height: every step stands for the same share of the snow.
    let h = -tall * log(1.0 - 0.86 * (f32(i) + noise) / f32($DRIFT));
    let q = slip * h;
    let a = a0 + dot(q, way) - 6.0 * h;
    let b = b0 + dot(q, aside) + winds;
    // Two sheets, stretched along the wind, that drift at almost the same speed: where both are thick there is a streamer. It goes
    // with the wind for many metres and changes its shape as slowly as the sheets part.
    let one = textureSampleLevel(snowTex, sWrap, vec2f((a - gone) / 34.0, b / 6.4), SNOW_LUMPS, blur - 0.4 + far).z;
    let two = textureSampleLevel(snowTex, sWrap, vec2f((a - 0.88 * gone) / 14.0 + 0.37, b / 2.3 + 0.61), SNOW_SOFT, blur - 0.4 + far).z;
    let sheet = smoothstep(0.30, 1.0, one * 0.55 + two * 0.45);
    var wisp = 3.4 * smoothstep(0.42, 1.0, one) * smoothstep(0.25, 1.0, two);
    // Close up they are streaked themselves: grains that hop along one behind the other.
    if ($DRIFT > 2 && far < 3.0) {
      let streak = textureSampleLevel(snowTex, sWrap, vec2f((a - 1.08 * gone) / 7.5, b / 1.25 + 0.13), SNOW_LUMPS, blur - 1.4 + far).z;
      wisp *= mix(1.0, 0.35 + 1.3 * streak, 1.0 - far / 3.0);
    }
    let d = mix(0.24, wisp, fine) * (1.0 - 0.1 * force) + sheet * (0.12 + 0.42 * force * force);
    sum += d;
    if (i == 0) { low = d; }
  }
  let through = tall * min(1.0 / rise, 22.0);
  return vec2f(1.0 - exp(-here * sum / f32($DRIFT) * through * DENSE), low * here);
}
#endif

#if RELIEF
// Dents and lumps too small for the mesh. They hide each other when seen from low down, and throw shadows when the sun is low.
const DEEPEST = 0.10;
/// Set where a track is near: how far the mesh goes down with it already. The rest of its depth is found along the ray.
var<private> meshSunk: f32 = 0.0;
var<private> tracked: bool = false;
/// How far the surface lies below its highest places, metres.
fn dents(p: vec2f, s: f32, d: f32, bank: f32, lake: f32, lod: f32) -> f32 {
  let h = grown(p, s, d, bank, lake, lod);
  if (!tracked) { return h; }
  let t = trackAt(p);
  return max(h * (1.0 - 0.75 * t.z) + t.x - t.y - meshSunk, 0.0);
}
/// The same without anything that has driven there.
fn grown(p: vec2f, s: f32, d: f32, bank: f32, lake: f32, lod: f32) -> f32 {
#if STRIP
  let u = abs(d);
  let off = smoothstep(HALF_WIDTH - 0.4, HALF_WIDTH + 0.3, u);
  var h = 0.0;
  if (off < 1.0) {
    let q = packedAt(p, s, d);
    let a = textureSampleLevel(snowTex, sWrap, q / 2.15, SNOW_PACKED, lod - 1.1).z;
    let b = textureSampleLevel(snowTex, sWrap, q.yx / 0.92, SNOW_LUMPS, lod + 0.1).z;
    h += (0.030 * (1.0 - a) + 0.014 * (1.0 - b)) * (1.0 - off);
  }
  if (off > 0.0) {
    let zone = bankZone(d, bank);
    let at = vec2f(alongSlope(d, bank), s);
    // What the mesh already shows of the lumps is taken off again.
    let a = textureSampleLevel(snowTex, sWrap, at / LUMP_SIZE, SNOW_SOFT, lod - 1.4).z - textureSampleLevel(snowTex, sWrap, at / LUMP_SIZE, SNOW_SOFT, 6.6).z;
    let b = textureSampleLevel(snowTex, sWrap, vec2f(at.y, -at.x) / 0.97 + 0.31, SNOW_SOFT, lod).z;
    let c = textureSampleLevel(snowTex, sWrap, p / 2.7, SNOW_SOFT, lod - 1.4).z;
    // Some stretches of bank are freshly broken, others long since blown smooth.
    let fresh = 0.35 + 0.85 * smoothstep(0.36, 0.62, textureSampleLevel(snowTex, sWrap, vec2f(d * 0.11, s / 23.0), SNOW_LUMPS, 3.0).z);
    h += off * mix(0.055 * (1.0 - c), clamp(0.045 - (a * 0.19 + 0.022 * (b - 0.5)) * fresh, 0.0, DEEPEST), zone);
  }
  return h;
#else
  return 0.055 * (1.0 - textureSampleLevel(snowTex, sWrap, p / 2.7, SNOW_SOFT, lod - 1.4).z) * (1.0 - lake);
#endif
}
#endif

@fragment fn fs(v: Out) -> Targets {
#if RELIEF
  var p = v.world;
#else
  let p = v.world;
#endif
#if CUBE
  // Seen from below, the ice itself must not stand in the way.
  if (frame.kind == 4u && p.y < 0.06) { discard; }
#endif
  let info = textureSample(landTex, sClamp, landUv(p.xz));
  let foot = length(fwidth(p.xz)) * 0.6;
  let dist = distance(p, frame.camPos);
  var open = min(info.w, 1.0);
  var grad = info.xy;
  let noise = ign(v.pos.xy, frame.frame);
#if STRIP
#if MEET
  let spot = meet(v.ab, v.dirs, v.bank, noise);
  if (!spot.met) { discard; }
#else
  let spot = Spot(v.lane, normalize(v.dirs.xy), normalize(v.dirs.zw), true);
  grain = vec4f(spot.right, spot.ahead);
#endif
  let onLake = sat((info.w - 1.0) * 1.4);
#endif
#if RELIEF
  // Look along the ray for the place where it really meets the snow.
  let close = smoothstep(46.0, 20.0, dist);
  let lod = log2(max(dist * frame.pixel * 1.6 * 1024.0, 1.0));
#if STRIP
  let bank0 = spot.lane.z;
  let lake0 = onLake;
  let dirR = spot.right;
  let dirA = spot.ahead;
  let slope0 = dirR * ((laneHeight(spot.lane.y + 0.05, bank0, onLake) - laneHeight(spot.lane.y - 0.05, bank0, onLake)) * 10.0) + info.xy;
#else
  let bank0 = 0.0;
  let lake0 = sat((info.w - 1.0) * 1.4);
  let dirR = vec2f(1.0, 0.0);
  let dirA = vec2f(0.0, 1.0);
  let slope0 = info.xy;
#endif
  var lane = vec2f(0.0);
#if STRIP
  lane = spot.lane.xy;
#endif
  var sunk = 0.0;
  var deepest = DEEPEST;
  if (close > 0.0) {
    // A rut nearby lets the ray go deeper than the small dents do.
    let look = normalize(p.xz - frame.camPos.xz + vec2f(1e-4, 0.0));
    var rut = 0.0;
    for (var i = 0; i < 4; i++) {
      let q = p.xz + look * (f32(i) * 0.16);
      let t = trackAt(q);
      rut = max(rut, max(t.x, t.y));
    }
    tracked = rut > 0.004;
    meshSunk = v.sunk;
    if (tracked) { deepest += clamp(rut - v.sunk, 0.0, 0.3); }
    let up = normalize(vec3f(-slope0.x, 1.0, -slope0.y));
    let eye = (frame.camPos - p) / dist;
    let steep = max(dot(eye, up), 0.14);
    let slide = -(eye.xz - up.xz * dot(eye, up)) / steep;     // metres sideways for each metre down
    var before = 0.0;
    var gap = 1.0;
    for (var i = 0; i < $RELIEF; i++) {
      let z = deepest * (f32(i) + noise) / f32($RELIEF);
      let o = slide * z;
      let h = dents(p.xz + o, lane.x + dot(o, dirA), lane.y + dot(o, dirR), bank0, lake0, lod);
      if (h <= z) { sunk = mix(before, z, gap / max(gap + z - h, 1e-4)); break; }
      gap = h - z;
      before = z;
      sunk = z;
    }
    let o = slide * sunk * close;
    p += vec3f(o.x, -sunk * close, o.y);
    lane += vec2f(dot(o, dirA), dot(o, dirR));
  }
#endif
#if STRIP
#if RELIEF
  let s = lane.x;
  let d = lane.y;
#else
  let s = spot.lane.x;
  let d = spot.lane.y;
#endif
  let bank = spot.lane.z;
  var k = roadSnow(p.xz, s, d, bank, spot.right, spot.ahead);
  // A road over the ice: ploughed down to it in places.
  if (onLake > 0.0) { k = blendLooks(k, wildSnow(p.xz, onLake, dist), onLake * mix(0.72, 1.0, spot.lane.w)); }
  let fall = (laneHeight(d + 0.05, bank, onLake) - laneHeight(d - 0.05, bank, onLake)) * 10.0;
  grad += spot.right * fall;
  let deep = spot.lane.w * (1.0 - 0.75 * onLake);
  pressTracks(&k, p.xz, onLake, foot);
#else
  let lake = sat((info.w - 1.0) * 1.4);
  var k = wildSnow(p.xz, lake, dist);
  pressTracks(&k, p.xz, lake, foot);
#endif
  let n = normalize(vec3f(k.tilt.x - grad.x, 1.0, k.tilt.y - grad.y));
  let base = normalize(vec3f(-grad.x, 1.0, -grad.y));
#if RELIEF
  var sun = sunSeen(v.world, base, noise);
  if (close > 0.0 && sun > 0.0) {
    // How high the sun stands over this slope, and what small things stand in its way.
    let flat = max(length(frame.sunDir.xz), 1e-3);
    let way = frame.sunDir.xz / flat;
    let rise = frame.sunDir.y / flat - dot(slope0, way);
    // Where the sun only grazes a slope, the shadows of all dents run into one another, and the light that gets through the
    // snow evens out what is left: no single crest stands out any more. Beyond that the slope lies in its own shade.
    let even = smoothstep(0.34, 0.08, rise);
    var hidden = 0.0;
    if (rise > 0.0 && even < 1.0) {
      let h0 = dents(p.xz, lane.x, lane.y, bank0, lake0, lod);
      let reach = min(deepest / max(rise, 0.08), 0.9);
      for (var i = 0; i < $RELIEF; i++) {
        let f = (f32(i) + 0.3 + 0.7 * noise) / f32($RELIEF);
        let t = reach * f * sqrt(f);
        let o = way * t;
        let h = dents(p.xz + o, lane.x + dot(o, dirA), lane.y + dot(o, dirR), bank0, lake0, lod);
        hidden = max(hidden, (h0 - rise * t - h) / (0.005 + 0.10 * t));
      }
    }
    sun *= 1.0 - 0.86 * close * mix(sat(hidden), 0.6 + 0.4 * smoothstep(0.08, -0.12, rise), even) * (1.0 - k.ice);
  }
  // The same for the car's own lamps, which stand so low that every crumb throws a shadow.
  if (close > 0.0 && frame.lampsOn > 0.0) {
    let to = (frame.lampA.xyz + frame.lampB.xyz) * 0.5 - p;
    let flat = max(length(to.xz), 0.1);
    let way = to.xz / flat;
    let rise = to.y / flat - dot(slope0, way);
    let h0 = dents(p.xz, lane.x, lane.y, bank0, lake0, lod);
    let reach = min(deepest / max(rise, 0.10), 0.8);
    var hidden = 0.0;
    for (var i = 0; i < $RELIEF; i++) {
      let f = (f32(i) + 0.3 + 0.7 * noise) / f32($RELIEF);
      let t = reach * f * sqrt(f);
      let o = way * t;
      let h = dents(p.xz + o, lane.x + dot(o, dirA), lane.y + dot(o, dirR), bank0, lake0, lod);
      hidden = max(hidden, (h0 - max(rise, 0.02) * t - h) / (0.006 + 0.10 * t));
    }
    lampShown = 1.0 - 0.8 * close * sat(hidden) * (1.0 - k.ice);
  }
#else
  let sun = sunSeen(p, base, noise);
#endif
  var c = lightSnow(k, p, n, base, open, sun, foot);
#if RELIEF
  // A crest or a crumb with the sun behind it lights up from inside: light gets a hand's breadth through loose snow, the red
  // of it less far than the blue.
  let lit = sun * smoothstep(0.0, 0.2, dot(n, frame.sunDir));
  if (close > 0.0 && frame.sunLight.x > 0.0 && lit < 0.7 && k.ice < 0.5) {
    let flat = max(length(frame.sunDir.xz), 0.2);
    let way = frame.sunDir.xz / flat;
    let rise = frame.sunDir.y / flat - dot(info.xy, way);
    let h0 = dents(p.xz, lane.x, lane.y, bank0, lake0, lod);
#if STRIP
    let p0 = roadProfile(lane.y, bank0);
#endif
    // All the snow on the way out counts, also what comes after a gap: a lump on the shaded side of a bank has the bank behind it.
    var deep = 0.0;
    var last = 0.0;
    var out = false;
    for (var i = 0; i < 8 && deep < 0.32; i++) {
      let t = 1.1 * sq((f32(i) + 0.25 + 0.75 * noise) / 8.0);
      let o = way * t;
      let across = lane.y + dot(o, dirR);
      var above = h0 - dents(p.xz + o, lane.x + dot(o, dirA), across, bank0, lake0, lod) - rise * t;
#if STRIP
      above += roadProfile(across, bank0) - p0;
#endif
      out = above <= 0.0;
      if (!out) { deep += t - last; }
      last = t;
    }
    if (out && deep > 0.0) {
      let there = sunSeen(v.world + frame.sunDir * (deep / max(flat, 0.3) + 0.12), base, noise);
      let left = exp(-deep / flat / vec3f(0.050, 0.066, 0.082)) * smoothstep(0.0, 0.025, deep);
      c += k.albedo * frame.sunLight * left * there * (1.0 - lit) * (1.0 - k.ice) * close * 0.42 / PI;
    }
  }
#endif
#if DRIFT
  // Loose snow that the wind drives along the ground. In the lee of the car there is none.
  let ray = normalize(p - frame.camPos);
  let drift = drifting(p, ray, base, foot, noise);
  let blown = drift.x * smoothstep(0.1, 0.45, open) * smoothstep(0.55, 0.95, carShade(p));
  if (blown > 0.003) {
    // It glows against the light and is hardly brighter than the ground with the sun behind one.
    let glow = (phaseHG(dot(ray, frame.sunDir), 0.6) * 0.9 + 0.03) * 1.9;
    let air = (skyLight(vec3f(0.0, 1.0, 0.0)) * open + frame.bounce * 0.3) * 0.8 / PI + lampLight(p, vec3f(0.0)) * 0.7 / PI + frame.sunLight * sun * glow;
    // What flies takes light from what lies below.
    c *= 1.0 - UNDER * sat(drift.y) * smoothstep(30.0, 8.0, dist);
    c = mix(c, air, blown);
    gleam *= 1.0 - blown;
  }
#endif
  c = throughAir(c, p);
  return Targets(vec4f(c, 1.0 - gleam), motion(v.pos.xy, v.prev));
}
