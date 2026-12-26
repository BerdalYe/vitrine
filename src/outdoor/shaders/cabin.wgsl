diagnostic(off, derivative_uniformity);
#include "scene"
#include "windows"
// The inside of the car: dashboard, wheel, seats, cage. Lit through the windows.
const PARTS = 17;
struct Cabin {
  lo: vec4f, size: vec4f,        // w of the first: snow on the wipers, 0..1
  now: array<mat4x4f, PARTS>,    // each moving piece
  prev: array<mat4x4f, PARTS>,
  toCar: mat4x4f,                // world to body
  around: vec4f,                 // light from all sides, averaged; how much the lens sits inside (0..1)
  // 1 while somebody wears the belts of the driver's seat; how bright the reading lamp is
  fromX: vec4f, fromY: vec4f, fromZ: vec4f,   // how that light leans to the right, up and back of the car
  state: vec4f,                  // dial light, shift lamp, 1 while drawing the picture in the mirror, how far the eye adapts to the dark inside
  lamps: vec4f,                  // the four warning lamps
  digits: vec4f,                 // trip in hundredths of a kilometre, speed, light of the small screen
  wipers: array<vec4f, 2>,       // how each blade lies on the glass: height, slope and bend where the arm holds it; how far its lip is dragged over
}
@group(1) @binding(0) var<uniform> cabin: Cabin;
@group(1) @binding(1) var<storage, read> verts: array<u32>;
@group(1) @binding(2) var printTex: texture_2d<f32>;    // colour, glow
@group(1) @binding(3) var stuffTex: texture_2d_array<f32>;  // lean, height: grain, suede, carbon, webbing
@group(1) @binding(4) var rearTex: texture_2d<f32>;
@group(1) @binding(5) var finderTex: texture_2d<f32>;    // the map on the small screen

const FLOCK = 0u; const PLASTIC = 1u; const SUEDE = 2u; const FABRIC = 3u; const ALU = 4u; const CAGE = 5u; const CARBON = 6u; const RUBBER = 7u;
const RED = 8u; const PRINT = 9u; const NEEDLE = 10u; const MIRROR = 11u; const CHROME = 12u; const WEBBING = 13u; const SCREEN = 14u; const LAMP = 15u;
const FLOOR = 16u; const LEATHER = 17u; const FINDER = 18u;
// Colour and roughness, then: metal, lacquer, relief tile, its size in metres.
const LOOK_A = array<vec4f, 19>(
  vec4f(0.026, 0.026, 0.027, 0.95), vec4f(0.028, 0.028, 0.030, 0.52), vec4f(0.062, 0.062, 0.067, 0.92), vec4f(0.036, 0.037, 0.043, 0.9),
  vec4f(0.62, 0.62, 0.63, 0.34), vec4f(0.50, 0.51, 0.53, 0.42), vec4f(0.012, 0.012, 0.014, 0.42), vec4f(0.014, 0.014, 0.014, 0.72),
  vec4f(0.42, 0.012, 0.008, 0.36), vec4f(0.02, 0.02, 0.02, 0.5), vec4f(0.80, 0.10, 0.015, 0.5), vec4f(0.8, 0.8, 0.8, 0.05),
  vec4f(0.74, 0.74, 0.75, 0.14), vec4f(0.26, 0.010, 0.012, 0.8), vec4f(0.05, 0.05, 0.05, 0.2), vec4f(0.02, 0.02, 0.02, 0.2),
  vec4f(0.10, 0.105, 0.112, 0.6), vec4f(0.020, 0.019, 0.018, 0.55), vec4f(0.012, 0.012, 0.014, 0.3));
const LOOK_B = array<vec4f, 19>(
  vec4f(0, 0, 1, 0.12), vec4f(0, 0, 0, 0.11), vec4f(0, 0, 1, 0.13), vec4f(0, 0, 3, 0.05),
  vec4f(1, 0, 0, 0.0), vec4f(0, 0.8, 0, 0.0), vec4f(0, 1, 2, 0.055), vec4f(0, 0, 1, 0.10),
  vec4f(0, 0.5, 0, 0.0), vec4f(0, 0, 0, 0.0), vec4f(0, 0, 0, 0.0), vec4f(1, 0, 0, 0.0),
  vec4f(1, 0, 0, 0.0), vec4f(0, 0, 3, 0.05), vec4f(0, 1, 0, 0.0), vec4f(0, 1, 0, 0.0),
  vec4f(0, 0, 1, 0.20), vec4f(0, 0, 0, 0.17), vec4f(0, 0.8, 0, 0.0));

struct Out {
  @builtin(position) pos: vec4f,
  @location(0) world: vec3f,
  @location(1) prev: vec4f,
  @location(2) normal: vec3f,
  @location(3) uv: vec2f,
  @location(4) light: vec3f,                        // all-round light at this corner, times white
  @location(5) way: vec3f,                          // where most of it comes from, in the car
  @location(6) at: vec3f,                           // place on its own piece
  @location(7) own: vec3f,                          // facing on its own piece
  @location(8) @interpolate(flat) kind: u32,
  @location(9) open: f32,
  @location(10) @interpolate(flat) crust: f32,      // snow that sticks to a wiper, 0..1
}
@vertex fn vs(@builtin(vertex_index) id: u32) -> Out {
  let a = verts[id * 5u];
  let b = verts[id * 5u + 1u];
  let part = b >> 24u;
  var p = cabin.lo.xyz + vec3f(f32(a & 0xffffu), f32(a >> 16u), f32(b & 0xffffu)) / 65535.0 * cabin.size.xyz;
  // Seen from outside the lining stays clear of the doors, which may have been pushed in.
  if (frame.forest.z < 0.5 && part == 0u) { p.x -= sign(p.x) * max(abs(p.x) - 0.56, 0.0) * 0.45; }
  let n = octDecode(unpack2x16snorm(verts[id * 5u + 2u]));
  if (part == 13u || part == 14u) {
    // The spring presses the blade onto the glass, which is curved: it goes up and down with it and bends. See wipers.ts.
    let own = unpack2x16float(verts[id * 5u + 3u]);
    let k = cabin.wipers[part - 13u];
    let r = abs(own.x) - 0.30;
    let high = select(k.x * sat((r + 0.248) / 0.248), k.x + (k.y + k.z * r) * r, own.x > 0.0);
    p += vec3f(0.0, 0.84885, -0.52864) * high + vec3f(0.0, 0.52864, 0.84885) * k.w * own.y;
  }
  let m = verts[id * 5u + 4u];
  let v = f32(m & 0xffu) / 255.0;
  // The belts lie so close to the seats that no light was found on them: they get as much as the seats do.
  let open = max(v * v, select(0.0, 0.11, ((b >> 16u) & 0xffu) == WEBBING));
  let way = unpack4x8snorm(m).yzw * 1.5 * open;
  let w = cabin.now[part] * vec4f(p, 1.0);
  var o: Out;
  o.pos = frame.viewProj * w;
  // The belts that lie on the empty seat are gone when they are worn.
  if (cabin.fromX.w > 0.5 && ((b >> 16u) & 0xffu) == WEBBING && p.x < 0.0) { o.pos = vec4f(0.0); }
  o.world = w.xyz;
  o.prev = frame.prevViewProj * (cabin.prev[part] * vec4f(p, 1.0));
  o.normal = (cabin.now[part] * vec4f(n, 0.0)).xyz;
  o.uv = unpack2x16float(verts[id * 5u + 3u]);
  o.light = max(cabin.around.rgb * open + cabin.fromX.rgb * way.x + cabin.fromY.rgb * way.y + cabin.fromZ.rgb * way.z, cabin.around.rgb * open * 0.08);
  o.way = way;
  o.at = p;
  o.own = n;
  o.kind = (b >> 16u) & 0xffu;
  o.open = open;
  o.crust = select(0.0, cabin.lo.w, part == 13u || part == 14u);
  return o;
}

fn segment(p: vec2f, a: vec2f, b: vec2f) -> f32 {
  let d = b - a;
  return length(p - a - d * sat(dot(p - a, d) / dot(d, d)));
}
/// A seven-bar figure in a unit box twice as high as wide. After the nine come an r and an n.
fn figure(p: vec2f, n: u32) -> f32 {
  // One bit per bar: top, upper right, upper left, middle, lower right, lower left, bottom.
  let bars = array<u32, 12>(119u, 18u, 107u, 91u, 30u, 93u, 125u, 19u, 127u, 95u, 40u, 56u)[n];
  let ends = array<vec4f, 7>(vec4f(0.2, 0.0, 0.8, 0.0), vec4f(1.0, 0.2, 1.0, 0.8), vec4f(0.0, 0.2, 0.0, 0.8), vec4f(0.2, 1.0, 0.8, 1.0),
    vec4f(1.0, 1.2, 1.0, 1.8), vec4f(0.0, 1.2, 0.0, 1.8), vec4f(0.2, 2.0, 0.8, 2.0));
  var d = 1.0;
  for (var i = 0u; i < 7u; i++) {
    if (((bars >> i) & 1u) != 0u) { d = min(d, segment(p, ends[i].xy, ends[i].zw)); }
  }
  return smoothstep(0.15, 0.10, d);
}
fn number(p: vec2f, value: f32, count: i32, point: i32) -> f32 {
  let slot = floor(p.x / 1.6);
  let i = count - 1 - i32(slot);
  if (i < 0 || i >= count || p.y < -0.3 || p.y > 2.3) { return 0.0; }
  let power = pow(10.0, f32(i));
  let n = u32(floor(value / power + 1e-3)) % 10u;
  if (value < power && i > max(point, 0)) { return 0.0; }
  var ink = figure(vec2f(p.x - slot * 1.6 - 0.2, p.y), n);
  if (point > 0 && i == point) { ink = max(ink, smoothstep(0.17, 0.11, length(vec2f(p.x - slot * 1.6 - 1.45, p.y - 2.0)))); }
  return ink;
}

struct Targets { @location(0) color: vec4f, @location(1) velocity: vec2f }
@fragment fn fs(v: Out) -> Targets {
  let kind = v.kind;
  let toEye = frame.camPos - v.world;
  let eye = normalize(toEye);
  var flat = normalize(v.normal);
  let back = dot(flat, eye) < 0.0;
  if (back) { flat = -flat; }
  var n = flat;
  var color = LOOK_A[kind].rgb;
  var rough = LOOK_A[kind].a;
  let more = LOOK_B[kind];
  var metal = more.x;
  var coat = more.y;
  var glow = vec3f(0.0);
  var hollow = 1.0;
  let inside = cabin.around.w;
  let night = 1.0 - smoothstep(0.5, 0.9, cabin.state.w);
  let q = (cabin.toCar * vec4f(v.world, 1.0)).xyz;

  // Relief, laid on from the side a face looks to. It fades before it could flicker.
  let own = abs(v.own);
  var uv = select(select(v.at.xy, v.at.zy, own.x > own.z), v.at.xz, own.y > max(own.x, own.z));
  if (kind == WEBBING) { uv = vec2f(v.uv.y * 0.05, v.uv.x * 0.4); }
  if (kind == SUEDE && v.uv.x + v.uv.y > 0.0) { uv = v.uv * vec2f(1.02, 0.10); }
  let grain = textureSample(stuffTex, sWrap, uv / max(more.w, 0.02), u32(more.z));
  let near = smoothstep(2.2, 0.9, length(toEye)) * step(0.001, more.w);
  if (near > 0.0) {
    let lean = (grain.xy * 2.0 - 1.0) * near;
    let t = normalize(cross(flat, select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(flat.y) > 0.9)));
    n = normalize(flat + (t * lean.x + cross(flat, t) * lean.y) * select(0.8, 0.45, kind == CARBON));
    hollow = mix(1.0, 0.55 + 0.6 * grain.z, near);
  }
  // Wear and dust: broad patches that keep large faces from looking like paper.
  let worn = textureSampleLevel(snowTex, sWrap, uv / 0.55, SNOW_SOFT, 1.0).z - 0.5;
  let fine = textureSampleLevel(snowTex, sWrap, uv.yx / 0.13, SNOW_GRIT, 1.0).z - 0.5;
  let dust = sat(0.35 + worn * 1.3 + fine * 0.7) * sat(flat.y * 1.2);
  if (v.crust > 0.0 && kind != RUBBER) {
    // Snow and ice that hold on to arm and bow, most of all on top of them.
    let lumps = textureSampleLevel(snowTex, sWrap, v.at.xz / vec2f(0.16, 0.05), SNOW_LUMPS, 1.0).z - 0.5;
    let snow = smoothstep(0.35, 0.75, v.crust * 0.8 + 0.42 * sat(flat.y) + lumps * 0.8 - 0.12);
    color = mix(color, vec3f(0.80, 0.83, 0.87), snow);
    rough = mix(rough, 0.92, snow);
    n = normalize(mix(n, flat, snow));
    hollow = mix(hollow, 1.0, snow);
  }
  switch (kind) {
    case SUEDE: {
      if (v.uv.x + v.uv.y > 0.0) {
        // The mark at twelve o'clock, and a line of stitches on the side towards the hub.
        let top = abs(v.uv.x - 0.25);
        color = mix(color, vec3f(0.72, 0.40, 0.03), smoothstep(0.0125, 0.0115, top));
        let along = abs(fract(v.uv.x * 190.0) - 0.5);
        let across = abs(v.uv.y - 0.5) + abs(along - 0.25) * 0.02;
        color = mix(color, vec3f(0.10, 0.10, 0.11), smoothstep(0.024, 0.016, across) * smoothstep(0.44, 0.38, along));
        // Hands have polished it at ten and two.
        let held = exp(-sq((v.uv.x - 0.06) / 0.05)) + exp(-sq((v.uv.x - 0.44) / 0.05));
        rough -= 0.22 * held;
      }
    }
    case ALU: { rough = mix(rough, 0.52, sat(0.4 + worn + fine * 0.5)); color *= 0.86 + 0.25 * worn; }
    case CAGE: { color *= 0.92 + 0.18 * worn; }
    case CARBON: { color *= 0.4 + 1.7 * grain.z * grain.z; rough = 0.42; }
    case FLOOR: {
      // Snow carried in on boots.
      let crumbs = textureSampleLevel(snowTex, sWrap, uv / 0.21, SNOW_LUMPS, 0.0).z - 0.5;
      let slush = smoothstep(0.80, 1.02, 0.42 + worn * 0.8 + crumbs * 1.1 + fine * 0.5) * sat(flat.y) * smoothstep(-0.05, -0.35, v.at.z);
      color = mix(color * (0.8 + 0.5 * worn), vec3f(0.50, 0.53, 0.56), slush);
      rough = mix(0.55, 0.85, slush);
    }
    case PRINT: {
      let t = textureSample(printTex, sClamp, v.uv);
      color = t.rgb * t.rgb;
      glow = color * t.a * cabin.state.x * 0.9;
      // After dark the figures are lit from behind in orange, as cars of its time did.
      glow = mix(glow, vec3f(1.0, 0.27, 0.045) * (smoothstep(0.004, 0.25, luminance(color)) * t.a * 5.5 + 0.012) * cabin.state.x, night);
      coat = 0.4;                       // dial glass is made not to mirror
      color *= 1.6;
      // In the foot of the rev counter: which gear is in.
      let foot = (v.uv * vec2f(2048.0, 1024.0) - vec2f(236.0, 388.0)) / 42.0;
      if (cabin.digits.w > 0.5 && all(foot > vec2f(-0.4)) && all(foot < vec2f(1.4, 2.4))) {
        let lit = figure(foot, u32(cabin.digits.w + 0.5));
        color = mix(color, vec3f(0.02), lit);
        glow = mix(glow, mix(vec3f(1.0, 0.42, 0.06) * 1.5, vec3f(1.0, 0.27, 0.045) * 3.2, night) * cabin.state.x, lit);
      }
    }
    case NEEDLE: { glow = mix(color * (0.06 + cabin.state.x * 1.2), vec3f(1.0, 0.10, 0.015) * 2.4, night); }
    case LAMP: {
      let i = u32(v.uv.x * 8.0);
      let c = array<vec3f, 5>(vec3f(0.05, 0.9, 0.12), vec3f(1.0, 0.03, 0.01), vec3f(1.0, 0.38, 0.01), vec3f(0.02, 0.16, 1.0), vec3f(1.0, 0.02, 0.01))[min(i, 4u)];
      let on = select(cabin.lamps[min(i, 3u)], cabin.state.y, i >= 4u);
      color = c * 0.10;
      glow = c * on * select(1.4, 5.0, i >= 4u);
    }
    case SCREEN: {
      // Grey glass with dark figures.
      let p = v.uv * vec2f(110.0, 42.0);
      let ink = max(number((p - vec2f(7.0, 6.0)) / 7.2, cabin.digits.x, 5, 2), number((p - vec2f(72.0, 21.5)) / 6.0, cabin.digits.y, 3, -1) );
      color = mix(vec3f(0.17, 0.19, 0.14), vec3f(0.012, 0.015, 0.012), ink * 0.94);
      glow = color * vec3f(1.0, 0.72, 0.25) * cabin.state.x * 1.1;
    }
    case FINDER: {
      // Four looks, spread over what one dot of the picture covers: the screen is often drawn smaller than it is.
      let a = dpdx(v.uv) * 0.25;
      let b = dpdy(v.uv) * 0.25;
      let t = textureSampleLevel(finderTex, sClamp, v.uv + a + b, 0.0) + textureSampleLevel(finderTex, sClamp, v.uv + a - b, 0.0)
            + textureSampleLevel(finderTex, sClamp, v.uv - a + b, 0.0) + textureSampleLevel(finderTex, sClamp, v.uv - a - b, 0.0);
      // Turned away from it a screen of this kind gets darker.
      if (v.uv.x < 1.5) { glow = t.rgb * 0.25 * cabin.digits.z * mix(0.45, 1.0, sat(dot(flat, eye))); }
    }
    default: {}
  }
  if (kind == FLOCK || kind == PLASTIC || kind == LEATHER || kind == CARBON) { color = mix(color, vec3f(0.17, 0.165, 0.16), dust * 0.10); }

  if (kind == MIRROR) {
    // Its corners count upwards, pictures downwards.
    let r = textureSampleLevel(rearTex, sClamp, vec2f(v.uv.x, 1.0 - v.uv.y), 0.0).rgb;
    // A tinted mirror, slightly dimmer than the view itself.
    let c = r * vec3f(0.70, 0.74, 0.78);
    return Targets(vec4f(c, 1.0), motion(v.pos.xy, v.prev));
  }

  let nv = max(dot(n, eye), 0.02);
  let l = frame.sunDir;
  let nl = dot(n, l);
  let noise = ign(v.pos.xy, frame.frame);
  var sun = 0.0;
  if (nl > 0.0 && dot(flat, l) > 0.0 && frame.sunLight.x > 0.0) { sun = sunSeen(v.world + flat * 0.004, flat, noise) * 0.8; }

  // All-round light, turned a little by the relief.
  let m = (cabin.toCar * vec4f(n, 0.0)).xyz;
  let mf = (cabin.toCar * vec4f(flat, 0.0)).xyz;
  let way = v.way / max(length(v.way), 1e-4);
  let bend = (0.45 + 0.55 * sat(dot(m, way) * 0.5 + 0.5)) / (0.45 + 0.55 * sat(dot(mf, way) * 0.5 + 0.5));
  // From a seat the eye adapts to the cabin, and even its darkest corners show something.
  let ambient = (v.light + cabin.around.rgb * 0.018 * inside) * bend * hollow * mix(1.0, mix(9.0, 4.5, smoothstep(0.05, 0.4, color.g)) * cabin.state.w, inside);
  let f0 = mix(vec3f(0.04 * (1.0 - coat)), color, metal);
  let diffuse = color * (1.0 - metal);
  var out = diffuse * ambient + diffuse * frame.sunLight * sun * sat(nl) / PI;
  // Street lamps shine in through the windows, and their light wanders over everything as the car passes.
  for (var i = 0; i < i32(frame.street.w); i++) {
    let to = frame.heads[i].xyz - v.world;
    let r2 = dot(to, to);
    let s = to / sqrt(r2);
    let ns = dot(n, s);
    if (r2 > 3600.0 || ns <= 0.0) { continue; }
    let through = windowAt(q, (cabin.toCar * vec4f(s, 0.0)).xyz, 0.02) * 0.8;
    if (through <= 0.0) { continue; }
    let e = frame.street.rgb * frame.heads[i].w * lampShape(s.y) * sq(1.0 - r2 / 3600.0) / (r2 + 0.6) * through;
    let hs = normalize(s + eye);
    let as2 = max(rough * rough, 0.02);
    out += e * ns * (diffuse / PI + min(ggxD(sat(dot(n, hs)), as2) * ggxV(ns, nv, as2), 30.0) * schlick(f0, sat(dot(eye, hs))) * hollow);
  }
  if (cabin.fromY.w > 0.0) {
    let lamp = readingLamp(q, v.open);
    let ns = dot(m, lamp.xyz);
    if (ns > 0.0) {
      let hs = normalize(lamp.xyz + (cabin.toCar * vec4f(eye, 0.0)).xyz);
      let as2 = max(rough * rough, 0.02);
      out += READING * cabin.fromY.w * lamp.w * ns * hollow * (diffuse / PI + min(ggxD(sat(dot(m, hs)), as2) * ggxV(ns, nv, as2), 20.0) * schlick(f0, sat(dot(lamp.xyz, hs))));
    }
  }
  // Cloth and flock catch light along their edges.
  if (kind == FLOCK || kind == SUEDE || kind == FABRIC || kind == WEBBING) {
    let fuzz = pow(1.0 - nv, 3.0) * (0.03 + color * 0.6);
    out += fuzz * (ambient + frame.sunLight * sun * (0.3 + 0.7 * sat(nl)) / PI);
  }
  // Highlights: the windows mirrored in whatever shines, dark cabin elsewhere.
  let h = normalize(l + eye);
  let a = rough * rough;
  if (sun > 0.0) { out += frame.sunLight * sun * nl * min(ggxD(sat(dot(n, h)), a) * ggxV(nl, nv, a), 40.0) * schlick(f0, sat(dot(eye, h))) * hollow; }
  let dark = v.light * 0.12 + cabin.around.rgb * 0.012;
  let r = reflect(-eye, n);
  let rc = (cabin.toCar * vec4f(r, 0.0)).xyz;
  let env = f0 * max(1.0 - rough, 0.3) + (max(vec3f(1.0 - rough), f0) - f0) * pow(1.0 - nv, 5.0);
  let seen = windowAt(q, rc, rough) * smoothstep(0.0, 0.10, v.open + 0.02);
  out += mix(dark, textureSampleLevel(envCube, sWrap, r, rough * 7.5).rgb, seen) * env * mix(hollow, 1.0, 0.5);
  if (coat > 0.0) {
    let c0 = max(dot(flat, eye), 0.02);
    let fc = (0.04 + 0.6 * pow(1.0 - c0, 5.0)) * coat;
    let r2 = reflect(-eye, flat);
    let rough2 = select(0.10, 0.03, kind == PRINT || kind == SCREEN || kind == LAMP || kind == FINDER);
    let s2 = windowAt(q, (cabin.toCar * vec4f(r2, 0.0)).xyz, rough2);
    out = out * (1.0 - fc) + mix(dark, textureSampleLevel(envCube, sWrap, r2, rough2 * 7.5).rgb, s2) * fc;
    let ac = 0.012;
    if (sun > 0.0) { out += frame.sunLight * sun * sat(dot(flat, l)) * min(ggxD(sat(dot(flat, h)), ac) * ggxV(sat(dot(flat, l)), c0, ac), 120.0) * 0.04 * coat; }
  }
  out += glow * (1.0 - 0.3 * cabin.state.z);
  return Targets(vec4f(out, 1.0), motion(v.pos.xy, v.prev));
}
