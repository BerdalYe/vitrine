diagnostic(off, derivative_uniformity);
#include "snow"
// Small things beside the road, made up on the spot from their number: lumps that the plough has thrown, dry grass.
struct Params {
  first: f32, each: f32, reach: f32, middle: f32,   // first number, things per metre of road, how far they are drawn
  start: f32, count: f32, spare: vec2f,             // which points belong to this road
}
#if CLODS
// Pieces that have broken off the car: they tumble through the air and lie where they fell.
// `lies`: 1 once it lies still; what is not snow has its colour in there too, see clods.ts.
struct Clod { p: vec3f, seed: f32, half: vec3f, lies: f32, turn: vec4f, v: vec3f, dt: f32 }
@group(1) @binding(0) var<storage, read> clods: array<Clod>;
#else
struct RoadPoint { x: f32, z: f32, tx: f32, tz: f32, left: f32, right: f32, y: f32, met: f32 }
@group(1) @binding(0) var<uniform> params: Params;
@group(1) @binding(1) var<storage, read> road: array<RoadPoint>;
#endif
struct Out {
  @builtin(position) pos: vec4f,
  @location(0) world: vec3f,
  @location(1) prev: vec4f,
  @location(2) n: vec3f,
  @location(3) info: vec4f,
#if CLODS
  @location(4) @interpolate(flat) stuff: vec4f,   // colour of what is not snow, and whether it is
#endif
}
#if !CLODS
struct Place { p: vec3f, bank: f32, right: vec2f, ahead: vec2f, away: f32, met: f32 }   // met: where roads meet or end the plough leaves nothing

/// A place `s` metres along the road and `d` metres right of its middle, on top of the snow.
fn place(s: f32, d: f32) -> Place {
  let f = clamp(floor(s), 0.0, params.count - 2.0);
  let i = u32(params.start + f);
  let a = road[i];
  let b = road[i + 1u];
  let t = s - f;
  var o: Place;
  o.ahead = normalize(mix(vec2f(a.tx, a.tz), vec2f(b.tx, b.tz), t));
  o.right = vec2f(-o.ahead.y, o.ahead.x);
  let xz = mix(vec2f(a.x, a.z), vec2f(b.x, b.z), t) + o.right * d;
  o.bank = select(mix(a.left, b.left, t), mix(a.right, b.right, t), d > 0.0);
  let lump = textureSampleLevel(snowTex, sWrap, vec2f(alongSlope(d, o.bank), s) / LUMP_SIZE, SNOW_SOFT, 6.6).z;
  o.p = vec3f(xz.x, heightAt(xz) + roadProfile(d, o.bank) + (lump - 0.55) * LUMP_HEIGHT * bankZone(d, o.bank), xz.y);
  o.away = distance(o.p, frame.camPos);
  o.met = max(max(a.met, b.met), select(1.0, 0.0, s >= 0.0 && s < params.count - 1.0));
  return o;
}

#endif

#if GRASS
@vertex fn vs(@builtin(vertex_index) id: u32, @builtin(instance_index) inst: u32) -> Out {
  let number = params.first + f32(inst);
  var h = hash3(vec3u(u32(i32(number) + 1000000), 7u, 3u));
  let r1 = u2f(h); h = pcg(h); let r2 = u2f(h); h = pcg(h); let r3 = u2f(h); h = pcg(h); let r4 = u2f(h);
  let s = (number + r1) / params.each;
  let side = select(-1.0, 1.0, r2 > 0.5);
  let q = place(s, side * (4.0 + 8.5 * r3 * r3));
  var o: Out;
  o.pos = vec4f(2.0, 2.0, 0.0, 1.0);
  // Grows in patches, not on the lake, not in deep shade.
  let land = textureSampleLevel(landTex, sClamp, landUv(q.p.xz), 0.0);
  let patches = textureSampleLevel(snowTex, sWrap, q.p.xz / 47.0, SNOW_LUMPS, 3.0).z + 0.35 * (textureSampleLevel(snowTex, sWrap, q.p.xz / 9.0, SNOW_SOFT, 3.0).z - 0.5);
  if (patches + (r4 - 0.5) * 0.22 < 0.53 || land.w > 1.05 || abs(s - params.middle) > params.reach || q.met > 0.5 || beside(q.p, 2.6, 2.6)) { return o; }
  let blade = id / 18u;
  let part = (id % 18u) / 6u;
  let c = array<vec2f, 6>(vec2f(-1, 0), vec2f(1, 0), vec2f(1, 1), vec2f(-1, 0), vec2f(1, 1), vec2f(-1, 1))[id % 6u];
  var g = hash3(vec3u(u32(i32(number) + 1000000), blade, 19u));
  let b1 = u2f(g); g = pcg(g); let b2 = u2f(g); g = pcg(g); let b3 = u2f(g); g = pcg(g); let b4 = u2f(g);
  let long = (0.22 + 0.62 * b1 * b1 + 0.16 * r4) * mix(0.75, 1.25, r3);
  let around = b2 * 6.28318;
  let out = vec3f(cos(around), 0.0, sin(around));
  let lean = 0.12 + 0.75 * b3 * b3;
  let root = q.p + out * 0.10 * b4 + vec3f(0.0, -0.05, 0.0);
  let t = (f32(part) + c.y) / 3.0;
  let sway = (sin(frame.time * 2.1 + q.p.x * 0.7 + b1 * 4.0) + 0.6) * 0.045;
  let bend = out * (lean * (0.45 * t + 0.55 * t * t)) + vec3f(0.85, 0.0, 0.53) * sway * t * t;
  let spine = root + (vec3f(0.0, t * (1.0 - 0.32 * lean * t), 0.0) + bend) * long;
  let eye = normalize(frame.camPos - spine);
  let up = normalize(vec3f(0.0, 1.0, 0.0) + out * lean);
  let wide = normalize(cross(up, eye));
  // A seed head on some of them.
  let head = select(0.0, 1.0, b4 > 0.45) * smoothstep(0.62, 0.72, t) * smoothstep(1.02, 0.9, t);
  let real = mix(0.0017, 0.0007, t) + head * 0.0042;
  let r = max(real, q.away * frame.pixel * 0.6);
  let w = spine + wide * c.x * r;
  o.pos = frame.viewProj * vec4f(w, 1.0);
  o.world = w;
  o.prev = frame.prevViewProj * vec4f(w, 1.0);
  o.n = normalize(eye * 0.6 + wide * (b2 - 0.5) + vec3f(0.0, 0.35, 0.0));
  let fade = 1.0 - smoothstep(params.reach * 0.75, params.reach, q.away);
  o.info = vec4f(min(real / r, 1.0) * fade, t, b3, head);
  return o;
}
#else
// The corners and faces of a ball of twenty sides; each is cut into four.
const T = 1.618034;
const CORNER = array<vec3f, 12>(vec3f(-1, T, 0), vec3f(1, T, 0), vec3f(-1, -T, 0), vec3f(1, -T, 0), vec3f(0, -1, T), vec3f(0, 1, T),
  vec3f(0, -1, -T), vec3f(0, 1, -T), vec3f(T, 0, -1), vec3f(T, 0, 1), vec3f(-T, 0, -1), vec3f(-T, 0, 1));
const FACE = array<vec3u, 20>($FACES);
fn rough(d: vec3f, r: vec3f) -> f32 {
  // Broken pieces: a few flat faces cut off a ball, with crumbs on them.
  var k = 1.0;
  for (var i = 0u; i < 7u; i++) {
    let a = r.x * 61.0 + f32(i) * 2.399;
    let y = 1.0 - (f32(i) + 0.5 + 0.4 * sin(r.y * 50.0 + f32(i) * 7.0)) / 3.5;
    let face = vec3f(cos(a) * sqrt(max(1.0 - y * y, 0.0)), y, sin(a) * sqrt(max(1.0 - y * y, 0.0)));
    let cut = 0.60 + 0.28 * fract(r.z * 13.0 + f32(i) * 0.618);
    // Edges of snow are never sharp.
    let far = cut / max(dot(d, face), 0.05);
    let m = sat(0.5 + (k - far) / 0.22);
    k = mix(k, far, m) - 0.11 * m * (1.0 - m);
  }
  return k + 0.07 * sin(d.x * 5.1 + d.y * 6.3 + r.x * 90.0) + 0.05 * sin(d.z * 9.3 - d.x * 7.7 + r.z * 40.0);
}
#if CLODS
/// A slab broken on all sides: flatter faces and fuller corners than a ball has.
fn broken(d: vec3f, r: vec3f) -> f32 {
  let box = min(1.0 / max(max(abs(d.x), abs(d.y)), abs(d.z)), 1.42);
  return rough(d, r) * mix(1.0, box, 0.75) * 1.12;
}
fn spun(q: vec4f, v: vec3f) -> vec3f { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
@vertex fn vs(@builtin(vertex_index) id: u32, @builtin(instance_index) inst: u32) -> Out {
  let c = clods[inst];
  var o: Out;
  let f = FACE[id / 12u];
  let a = normalize(CORNER[f.x]);
  let b = normalize(CORNER[f.y]);
  let e = normalize(CORNER[f.z]);
  let ab = normalize(a + b);
  let be = normalize(b + e);
  let ea = normalize(e + a);
  let d = array<vec3f, 12>(a, ab, ea, ab, b, be, ea, be, e, ab, be, ea)[id % 12u];
  let rnd = vec3f(c.seed, fract(c.seed * 17.31), fract(c.seed * 57.7));
  let l = d * broken(d, rnd) * c.half;
  let w = c.p + spun(c.turn, l);
  o.pos = frame.viewProj * vec4f(w, 1.0);
#if !SHADOW
  let e1 = normalize(cross(d, vec3f(0.31, 0.74, 0.6)));
  let e2 = cross(d, e1);
  // Its real slope, squeezed as the piece is: from two short steps along the surface.
  let p1 = normalize(d + e1 * 0.14);
  let p2 = normalize(d + e2 * 0.14);
  let n = normalize(cross(p1 * broken(p1, rnd) * c.half - l, p2 * broken(p2, rnd) * c.half - l));
  o.world = w;
  o.prev = frame.prevViewProj * vec4f(w - c.v * c.dt, 1.0);
  o.n = spun(c.turn, n * sign(dot(n, d)));
  o.info = vec4f(1.0, mix(0.4, d.y, c.lies % 2.0), c.seed, max(c.half.x, c.half.z));
  let tone = u32(c.lies * 0.5);
  o.stuff = vec4f(0.0);
  if (tone > 0u) {
    let t = vec3f(vec3u(tone - 1u, (tone - 1u) >> 6u, (tone - 1u) >> 12u) & vec3u(63u)) / 63.0;
    o.stuff = vec4f(t * t, 1.0);
  }
#endif
  return o;
}
#else
@vertex fn vs(@builtin(vertex_index) id: u32, @builtin(instance_index) inst: u32) -> Out {
  let number = params.first + f32(inst);
  var h = hash3(vec3u(u32(i32(number) + 1000000), 5u, 1u));
  let r1 = u2f(h); h = pcg(h); let r2 = u2f(h); h = pcg(h); let r3 = u2f(h); h = pcg(h); let r4 = u2f(h); h = pcg(h); let r5 = u2f(h); h = pcg(h);
  let r6 = u2f(h); h = pcg(h); let r7 = u2f(h);
  let s = (number + r1) / params.each;
  let side = select(-1.0, 1.0, r2 > 0.5);
  // Most gather at the foot of the bank; some lie on it, a few crumbs on the road.
  var u = 2.72 + (r3 + r4 - 1.0) * 0.55;
  var big = 1.0;
  if (r5 > 0.62) { u = 3.0 + 2.6 * r3 * r3; big = 1.25; }
  if (r5 > 0.90) { u = 2.4 * r3; big = 0.42; }
  let q = place(s, side * u);
  var o: Out;
  o.pos = vec4f(2.0, 2.0, 0.0, 1.0);
  // Thicker in some places than in others.
  let heap = smoothstep(0.30, 0.66, textureSampleLevel(snowTex, sWrap, vec2f(s / 19.0, side * 0.3 + 0.4), SNOW_LUMPS, 3.0).z);
  let size = (0.010 + 0.022 * r6 + 0.075 * pow(r6, 14.0)) * big * mix(0.55, 1.35, heap) * (0.35 + 0.65 * sat(q.bank * 1.4)) * smoothstep(params.reach, params.reach * 0.6, q.away);
  if (q.met > 0.5 || r7 > 0.25 + 0.75 * heap || size < q.away * frame.pixel * 0.7 || beside(q.p, size * 2.0 + q.away * frame.pixel * 2.0, size * 2.0)) { return o; }
  let f = FACE[id / 12u];
  let a = normalize(CORNER[f.x]);
  let b = normalize(CORNER[f.y]);
  let c = normalize(CORNER[f.z]);
  let ab = normalize(a + b);
  let bc = normalize(b + c);
  let ca = normalize(c + a);
  let d = array<vec3f, 12>(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca)[id % 12u];
  let rnd = vec3f(r3, r4, r7);
  let k = rough(d, rnd);
  // The slope of the lump's surface, felt out a little to either side.
  let e1 = normalize(cross(d, vec3f(0.31, 0.74, 0.6)));
  let e2 = cross(d, e1);
  let g1 = rough(normalize(d + e1 * 0.12), rnd) - rough(normalize(d - e1 * 0.12), rnd);
  let g2 = rough(normalize(d + e2 * 0.12), rnd) - rough(normalize(d - e2 * 0.12), rnd);
  let n = normalize(d - (e1 * g1 + e2 * g2) * 3.6);
  let cs = cos(r4 * 6.28);
  let sn = sin(r4 * 6.28);
  let shape = vec3f(1.0, 0.72, 0.8 + 0.5 * r1);
  let l = d * k * shape * size;
  let w = q.p + vec3f(l.x * cs - l.z * sn, l.y + size * 0.12, l.x * sn + l.z * cs);
  let m = normalize(n / shape);
  o.pos = frame.viewProj * vec4f(w, 1.0);
  o.world = w;
  o.prev = frame.prevViewProj * vec4f(w, 1.0);
  o.n = vec3f(m.x * cs - m.z * sn, m.y, m.x * sn + m.z * cs);
  o.info = vec4f(1.0, d.y, r2, size);
  return o;
}
#endif
#endif

#if !SHADOW
struct Targets { @location(0) color: vec4f, @location(1) velocity: vec2f }
@fragment fn fs(v: Out) -> Targets {
  let noise = ign(v.pos.xy, frame.frame);
  let land = textureSampleLevel(landTex, sClamp, landUv(v.world.xz), 0.0);
  let open = min(land.w, 1.0);
  let sun = sunSeen(v.world, vec3f(0.0, 1.0, 0.0), noise);
#if GRASS
  if (v.info.x < fract(noise * 1.618 + 0.4)) { discard; }
  let n = normalize(v.n);
  var c = mix(vec3f(0.36, 0.235, 0.095), vec3f(0.52, 0.40, 0.21), v.info.z);
  c = mix(c, vec3f(0.27, 0.155, 0.07), v.info.w) * mix(0.55, 1.1, v.info.y);
  let eye = normalize(frame.camPos - v.world);
  // Dry stalks let the sun through and glow against it.
  let through = 0.35 + 1.5 * pow(sat(-dot(eye, frame.sunDir)), 4.0);
  var out = c * (frame.sunLight * sun * (0.35 * abs(dot(n, frame.sunDir)) + 0.4 * through) + skyLight(vec3f(0.0, 1.0, 0.0)) * open * 0.55 + frame.bounce * 0.4) / PI;
  out += c * lampLight(v.world, vec3f(0.0)) / PI * 1.6;
#else
  var k: Look;
  let grit = textureSampleLevel(snowTex, sWrap, v.world.xz / 0.21 + v.world.yy * 3.0, SNOW_GRIT, 1.0);
  let g = lean(grit) * 0.35;
  // Snow spreads light inside itself: a small lump is lit nearly like the ground it lies on.
  let n = normalize(normalize(v.n) + vec3f(g.x, 0.75, g.y));
  k.albedo = vec3f(0.85, 0.87, 0.905) * (0.9 + 0.14 * grit.z);
  k.tilt = vec2f(0.0);
  k.rough = 0.6;
  // Darker underneath, where it lies in its own dent.
  k.hollow = mix(0.7, 1.0, smoothstep(-0.45, 0.25, v.info.y));
  k.ice = 0.0;
  k.loose = 1.0;
  var out = lightSnow(k, v.world, n, vec3f(0.0, 1.0, 0.0), open, sun, 1.0);
  // Light soaks through something this small and comes out all around.
  let soaked = sat(1.2 - v.info.w * 6.0) * k.albedo / PI;
  out += soaked * frame.sunLight * vec3f(1.0, 0.92, 0.86) * sun * 0.20;
  if (frame.night.x > 0.0) { out += soaked * lampLight(v.world + vec3f(0.0, 0.03, 0.0), vec3f(0.0)) * 0.75; }
#if CLODS
  if (v.stuff.w > 0.0) {
    // Broken glass, plastic, flakes of paint: hard edges, smooth faces, a glint of the sun now and then.
    let m = normalize(cross(dpdy(v.world), dpdx(v.world)));
    let eye = normalize(frame.camPos - v.world);
    let f = select(-m, m, dot(m, eye) > 0.0);
    let h = normalize(eye + frame.sunDir);
    let fr = 0.05 + 0.6 * pow(1.0 - sat(dot(f, eye)), 5.0);
    out = v.stuff.rgb * (frame.sunLight * sun * sat(dot(f, frame.sunDir)) + (skyLight(f) + groundLight(f)) * open + lampLight(v.world + vec3f(0.0, 0.03, 0.0), vec3f(0.0))) / PI;
    out += fr * skyLight(reflect(-eye, f)) * open / PI + frame.sunLight * sun * pow(sat(dot(f, h)), 180.0) * 1.6;
  }
#endif
#endif
  return Targets(vec4f(throughAir(out, v.world), 1.0), motion(v.pos.xy, v.prev));
}
#endif
