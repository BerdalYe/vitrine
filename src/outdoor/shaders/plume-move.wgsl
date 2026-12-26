#include "common"
#include "plume"
#if MOVE
#include "hull"
#endif
// Moves the air on by one frame. MOVE carries speed and dust along and adds what wheels and bumper throw up. Air can not be
// pressed together, so GATHER finds where it would pile up, SETTLE works out the pressure that keeps it from doing so, and
// STEER lets the air give way to that pressure. That is what makes a cloud roll up instead of just growing. The car is solid:
// air presses against it and goes round it, over it and under it, and takes the cloud along.
// Most of the block is empty. All this is done only where there is dust or something that throws some up: in tiles of eight by
// eight cells, each up to a height of its own. Everywhere else the wind blows, and nobody works out how.
@group(1) @binding(0) var<uniform> plume: Plume;
/// Those that may be awake, then those that no longer can be: which one along x and, sixteen bits up, along z.
@group(1) @binding(8) var<storage, read> tiles: array<u32>;
/// How many rows of cells of each tile are awake, from plume-roof.wgsl.
@group(1) @binding(9) var<storage, read> rows: array<i32>;
fn rowsOf(t: vec2i) -> i32 {
  let u = t + select(vec2i(0), vec2i(plume.tiles), t < vec2i(0)) - select(vec2i(0), vec2i(plume.tiles), t >= vec2i(plume.tiles));
  return rows[u.y * plume.tiles + u.x];
}
fn asleep(i: vec3i) -> bool { return i.y >= rowsOf(i.xz >> vec2u(3u)); }
/// The cell of a tile that a group of 4 x 4 x 4 looks after, two of them along each side.
fn cellOf(group: vec3u, own: vec3u, skip: u32) -> vec3i {
  let t = tiles[skip + (group.x >> 1u)];
  return vec3i(vec3u((t & 0xffffu) * 8u + (group.x & 1u) * 4u, group.y * 4u, (t >> 16u) * 8u + group.z * 4u) + own);
}
fn windAt(h: f32) -> vec3f { return plume.wind * (0.35 + 0.5 * smoothstep(0.0, 3.0, h)); }
#if MOVE
/// A push along a line: much is dust, as what it hides, for each cubic metre; grip is how far the air takes over its speed.
struct Blow { a: vec3f, r: f32, b: vec3f, much: f32, v: vec3f, grip: f32 }
@group(1) @binding(1) var<storage, read> blows: array<Blow>;
@group(1) @binding(2) var airTex: texture_3d<f32>;
@group(1) @binding(3) var smp: sampler;
@group(1) @binding(4) var noiseTex: texture_3d<f32>;
@group(1) @binding(5) var heightTex: texture_2d<f32>;
@group(1) @binding(6) var dst: texture_storage_3d<rgba16float, write>;
@group(1) @binding(7) var hullTex: texture_3d<f32>;

/// Which way is out of the car, as the world has it, and how far it is to its surface.
fn carNear(place: vec3f) -> vec4f {
  let h = hullAt((plume.car * vec4f(place, 1.0)).xyz);
  return vec4f(h.xyz * mat3x3f(plume.car[0].xyz, plume.car[1].xyz, plume.car[2].xyz), h.w);
}
/// Cells between this one and the nearest that sleeps to its side, or 4 if there are more.
fn rim(i: vec3i) -> f32 {
  let l = vec2f(i.xz & vec2i(7)) + 0.5;
  let t = i.xz >> vec2u(3u);
  let near = min(l, 8.0 - l);
  let by = select(vec2i(1), vec2i(-1), l < vec2f(4.0));
  return min(select(near.x, 4.0, i.y < rowsOf(t + vec2i(by.x, 0))), select(near.y, 4.0, i.y < rowsOf(t + vec2i(0, by.y))));
}
/// What was at a place one frame ago; x and z on the map, y above the ground.
fn was(p: vec3f) -> vec4f {
  let lo = vec3f(plume.lowBefore.x, 0.0, plume.lowBefore.y);
  let half = vec3f(plume.cell, plume.rise, plume.cell) * 0.5;
  return textureSampleLevel(airTex, smp, clamp(p, lo + half, lo + plume.size - half) / plume.size, 0.0);
}
fn eddies(p: vec3f) -> vec3f { return textureSampleLevel(noiseTex, smp, p, 0.0).xyz * 2.0 - 1.0; }

@compute @workgroup_size(4, 4, 4) fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_id) own: vec3u) {
  let i = cellOf(group, own, 0u);
  let h = (f32(i.y) + 0.5) * plume.rise;
  if (asleep(i)) { textureStore(dst, i, vec4f(windAt(h), 0.0)); return; }
  let dt = plume.dt;
  let xz = cellPlace(i.xz);
  let p = vec3f(xz.x, h, xz.y);
  let wind = windAt(h);
  let place = vec3f(xz.x, groundAt(xz) + h, xz.y);
  let hull = carNear(place);
  // Inside the car there is no air. What is kept there is what hangs at its surface, so that the cloud reaches right up to it.
  let solid = hull.w < 0.0;
  let start = select(p, p - hull.xyz * (hull.w - plume.rise * 0.6), solid);
  var v = wind;
  var dust = 0.0;
  let old = xz - plume.lowBefore;
  if (all(old > vec2f(0.0)) && all(old < plume.size.xz)) {
    let v0 = textureLoad(airTex, i, 0).xyz;
    let v1 = was(p - v0 * dt * 0.5).xyz;
    v = was(p - v1 * dt).xyz;
    // Nothing has come out of the car: what would have, came along its side.
    let way = select((v1 - vec3f(0.0, plume.sinks, 0.0) - plume.carV) * dt, vec3f(0.0), solid);
    let there = carNear(place - way);
    dust = was(start - way - plume.carV * dt - there.xyz * min(there.w, 0.0) * select(1.0, 0.0, solid)).w;
  }
  // Left alone it slows down to the wind; as long as it moves otherwise it breaks up into eddies, large ones into small ones.
  v = mix(v, wind, 1.0 - exp(-dt * 0.55));
  let rough = min(length(v - wind), 9.0);
  let stir = eddies(vec3f(p.x, p.y - plume.time * 0.31, p.z) / (plume.cell * 16.0)) + 0.8 * eddies(vec3f(p.x + plume.time * 0.4, p.y, p.z) / (plume.cell * 6.5) + 0.37);
  v += stir * (rough * 3.4 + 0.25) * dt;
  for (var k = 0; k < i32(plume.count); k++) {
    let b = blows[k];
    let way = b.b - b.a;
    let t = clamp(dot(place - b.a, way) / max(dot(way, way), 1e-6), 0.0, 1.0);
    let off = place - b.a - way * t;
    let d2 = dot(off, off) / (b.r * b.r);
    if (d2 > 6.0) { continue; }
    let w = exp(-d2);
    // What wheels throw up against the car from below stays in its arches.
    dust += select(b.much * w, 0.0, solid);
    v = mix(v, b.v, 1.0 - exp(-w * b.grip));
  }
  // The air at its surface goes along it, never into it, and a little of it is dragged along.
  let touch = sat(1.0 - hull.w / (plume.cell * 0.9));
  v -= hull.xyz * min(dot(v - plume.carV, hull.xyz), 0.0) * touch;
  v = mix(v, plume.carV, select(touch * (1.0 - exp(-dt * 5.0)), 1.0, solid));
  // At the ground it drags and lies down; at the edges of the block it fades out.
  if (i.y == 0) {
    v = vec3f(v.x, max(v.y, 0.0), v.z) * vec3f(exp(-dt * 2.0), 1.0, exp(-dt * 2.0));
    dust *= exp(-dt * 0.8);
  }
  let edge = min(min(xz.x - plume.low.x, plume.low.x + plume.size.x - xz.x), min(xz.y - plume.low.y, plume.low.y + plume.size.z - xz.y));
  // What lies beyond the block is not known. There the air does what the wind does, or it would run wild.
  v = mix(v, wind, sat(1.0 - min(min(edge / plume.cell, rim(i)) / 4.0, f32(rowsOf(i.xz >> vec2u(3u)) - i.y) / 3.0)));
  dust *= exp(-dt * (plume.fades + 3.0 * smoothstep(5.0 * plume.cell, 0.0, edge) + 4.0 * smoothstep(plume.size.y - 3.0 * plume.rise, plume.size.y, h)));
  if (dust < 0.0004) { dust = 0.0; }
  // Less than nothing marks a cell of the car.
  textureStore(dst, i, vec4f(clamp(v, vec3f(-45.0), vec3f(45.0)), select(min(dust, 40.0), -1.0 - min(dust, 40.0), solid)));
}
#else
// x: pressure, y: how much air would pile up, or SOLID.
@group(1) @binding(1) var<storage, read_write> press: array<vec2f>;
fn spot(i: vec3i) -> u32 { return u32(i.x + plume.n * (i.y + plume.tall * i.z)); }
/// A cell that has gone past the end comes in at the other one.
fn wrapped(i: vec2i) -> vec2i { return i + select(vec2i(0), vec2i(plume.n), i < vec2i(0)) - select(vec2i(0), vec2i(plume.n), i >= vec2i(plume.n)); }
/// The neighbour of a cell, and whether there is one: x and z go round, but not across the edge of the block, and not to where
/// it sleeps.
fn beside(i: vec3i, o: vec3i) -> vec4i {
  let at = wrapped(i.xz - plume.turned) + o.xz;
  let y = i.y + o.y;
  let next = i.xz + o.xz;
  let there = all(at >= vec2i(0)) && all(at < vec2i(plume.n)) && y >= 0 && y < rowsOf(next >> vec2u(3u));
  let to = wrapped(next);
  return vec4i(to.x, clamp(y, 0, plume.tall - 1), to.y, select(0, 1, there));
}
const SOLID = 1e6;
const X = vec3i(1, 0, 0);
const Y = vec3i(0, 1, 0);
const Z = vec3i(0, 0, 1);
#if REST
@group(1) @binding(3) var dst: texture_storage_3d<rgba16float, write>;
@compute @workgroup_size(4, 4, 4) fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_id) own: vec3u) {
  let i = cellOf(group, own, u32(plume.busy));
  press[spot(i)] = vec2f(0.0);
  textureStore(dst, i, vec4f(windAt((f32(i.y) + 0.5) * plume.rise), 0.0));
}
#endif
#if GATHER
@group(1) @binding(2) var airTex: texture_3d<f32>;
fn speed(i: vec3i, o: vec3i, own: vec3f) -> vec3f {
  let n = beside(i, o);
  if (n.w == 1) { return textureLoad(airTex, n.xyz, 0).xyz; }
  // The ground lets nothing through.
  return select(own, vec3f(own.x, -own.y, own.z), i.y + o.y < 0);
}
@compute @workgroup_size(4, 4, 4) fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_id) own: vec3u) {
  let i = cellOf(group, own, 0u);
  if (asleep(i)) { press[spot(i)] = vec2f(0.0); return; }
  let air = textureLoad(airTex, i, 0);
  let v = air.xyz;
  if (air.w < 0.0) { press[spot(i)] = vec2f(0.0, SOLID); return; }
  let piled = (speed(i, X, v).x - speed(i, -X, v).x + speed(i, Z, v).z - speed(i, -Z, v).z) / (2.0 * plume.cell) + (speed(i, Y, v).y - speed(i, -Y, v).y) / (2.0 * plume.rise);
  // What held one frame ago is a good first guess, but not in a cell that has just come round.
  let old = cellPlace(i.xz) - plume.lowBefore;
  let known = all(old > vec2f(0.0)) && all(old < plume.size.xz);
  press[spot(i)] = vec2f(select(0.0, press[spot(i)].x * 0.9, known), piled);
}
#endif
#if SETTLE
// Cells take turns like the squares of a chessboard, so that each finds its neighbours up to date.
@compute @workgroup_size(4, 4, 4) fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_id) l: vec3u) {
  let t = tiles[group.x];
  let yz = vec2i(vec2u(group.y * 4u, (t >> 16u) * 8u + group.z * 4u) + l.yz);
  let i = vec3i(i32((t & 0xffffu) * 8u + l.x * 2u) + ((yz.x + yz.y + $TURN) & 1), yz);
  if (asleep(i)) { return; }
  let c = vec3f(1.0 / (plume.cell * plume.cell), 1.0 / (plume.rise * plume.rise), 1.0 / (plume.cell * plume.cell));
  let own = press[spot(i)];
  if (own.y >= SOLID) { return; }
  var sum = -own.y;
  var parts = c.x * 4.0 + c.y;
  for (var k = 0; k < 4; k++) {
    let n = beside(i, array<vec3i, 4>(X, -X, Z, -Z)[k]);
    if (n.w == 1) {
      // Against the car it can not give way.
      let by = press[spot(n.xyz)];
      if (by.y >= SOLID) { parts -= c.x; } else { sum += by.x * c.x; }
    }
  }
  if (i.y < plume.tall - 1 && !asleep(i + Y)) {
    let by = press[spot(i + Y)];
    if (by.y >= SOLID) { parts -= c.y; } else { sum += by.x * c.y; }
  }
  if (i.y > 0) {
    let by = press[spot(i - Y)];
    if (by.y < SOLID) { sum += by.x * c.y; parts += c.y; }
  }
  press[spot(i)].x = mix(own.x, sum / max(parts, 1e-3), 1.5);
}
#endif
#if STEER
@group(1) @binding(2) var airTex: texture_3d<f32>;
@group(1) @binding(3) var dst: texture_storage_3d<rgba16float, write>;
fn at(i: vec3i, o: vec3i, own: f32) -> f32 {
  let n = beside(i, o);
  let by = press[spot(n.xyz)];
  return select(select(0.0, own, i.y + o.y < 0), select(by.x, own, by.y >= SOLID), n.w == 1);
}
@compute @workgroup_size(4, 4, 4) fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_id) l: vec3u) {
  let i = cellOf(group, l, 0u);
  let a = textureLoad(airTex, i, 0);
  if (asleep(i)) { textureStore(dst, i, a); return; }
  if (a.w < 0.0) { textureStore(dst, i, vec4f(a.xyz, -1.0 - a.w)); return; }
  let own = press[spot(i)].x;
  let slope = vec3f((at(i, X, own) - at(i, -X, own)) / (2.0 * plume.cell), (at(i, Y, own) - at(i, -Y, own)) / (2.0 * plume.rise), (at(i, Z, own) - at(i, -Z, own)) / (2.0 * plume.cell));
  textureStore(dst, i, vec4f(clamp(a.xyz - slope, vec3f(-45.0), vec3f(45.0)), a.w));
}
#endif
#endif
