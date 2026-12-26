diagnostic(off, derivative_uniformity);
#include "scene"
#include "frost"
#if !SHADOW
#include "cling"
#include "cracked"
#endif
struct Car {
  lo: vec4f, size: vec4f,        // with the size: on which side the mirror is that shows a picture, -1 or 1
  now: array<mat4x4f, $PARTS>,   // body, its wheels, then the panels that can come off: see pieces.ts
  prev: array<mat4x4f, $PARTS>,
  paint: vec4f,                  // colour, metal flake
  state: vec4f,                  // snow on the body, brake, lamps, open sky
  tint: vec4f,                   // of the rims; snow in the wheels
  caked: vec4f,                  // snow thrown against nose, right and left side; ice on the windows
  lamps: vec4f,                  // what is left of the left and right headlamp; how often the wipers have been over the ice; how far the wings beside the motor have thawed
  grime: vec4f,                  // dirt of the road on nose, right side, left side, tail
  cling: vec4f,                  // snow of the night that clings to nose, right side, left side, tail
  cracks: array<vec4f, 3>,       // where the windscreen was hit, metres right and up on it, how far the cracks run, a number of its own
}
@group(1) @binding(0) var<uniform> car: Car;
#if SHADOW
@group(1) @binding(1) var<storage, read> shell: array<vec2u>;
#else
@group(1) @binding(1) var<storage, read> verts: array<u32>;
@group(1) @binding(2) var colorTex: texture_2d_array<f32>;
@group(1) @binding(3) var shineTex: texture_2d_array<f32>;
@group(1) @binding(4) var wearTex: texture_2d_array<f32>;   // scratches, chips, dirt and tread
@group(1) @binding(5) var<storage, read> squares: array<vec4f>;   // the snow on it: height, thickness, how wet
@group(1) @binding(6) var doorTex: texture_2d<f32>;                // what the mirror on that side shows
#endif

const BLACK = 0u; const PAINT = 1u; const DETAIL = 2u; const CHROME = 3u; const PLATE = 4u; const RIM2 = 5u; const RIM = 6u;
const TYRE = 7u; const GRILLE = 8u; const GLASS = 9u; const LIGHT = 10u; const LENS = 11u; const LIGHT_REAR = 12u; const LENS_REAR = 13u;
const WORKS = 14u;   // what is behind the bumpers: see works.ts
const KNOB = 15u; const STUD = 16u;   // of a tyre with a real tread: see tyre.ts
const FILM = 0; const SKIN = 1; const RUBBER = 2; const BEADS = 3; const SIDE = 4; const TREAD = 5;
const PICTURE = array<u32, 15>(0u, 0u, 1u, 2u, 3u, 4u, 5u, 6u, 7u, 8u, 9u, 10u, 9u, 11u, 0u);

#if SHADOW
@vertex fn vs(@builtin(vertex_index) id: u32, @builtin(instance_index) inst: u32) -> @builtin(position) vec4f {
  if (inst == 0u) {
    let q = shell[id];
    let p = car.lo.xyz + vec3f(f32(q.x & 0xffffu), f32(q.x >> 16u), f32(q.y & 0xffffu)) / 65535.0 * car.size.xyz;
    return frame.viewProj * (car.now[0] * vec4f(p, 1.0));
  }
  if (inst > 4u) {
    // A panel that has come loose: a plain block. While it sits where it belongs the shell has it already.
    let at = car.now[inst];
    if (all(abs(at[3].xyz - car.now[0][3].xyz) < vec3f(1e-4))) { return vec4f(0.0, 0.0, 2.0, 1.0); }
    let blocks = array<vec3f, $COUNT>($BLOCKS);
    let i = (inst - 5u) * 2u;
    let k = array<u32, 6>(0u, 1u, 3u, 0u, 3u, 2u)[id % 6u];
    let face = id / 6u;
    let side = f32(face & 1u);
    let u = vec2f(f32(k & 1u), f32(k >> 1u));
    let c = select(select(vec3f(u, side), vec3f(u.y, side, u.x), face / 2u == 1u), vec3f(side, u), face / 2u == 0u);
    return frame.viewProj * (at * vec4f(mix(blocks[i], blocks[i + 1u], c), 1.0));
  }
  // Wheels: plain drums.
  let side = (id / 12u) % 14u;
  let c = array<vec3f, 12>(vec3f(0, 0, -1), vec3f(1, 0, -1), vec3f(1, 1, -1), vec3f(0, 0, 1), vec3f(1, 1, 1), vec3f(1, 0, 1),
    vec3f(1, 0, -1), vec3f(1, 0, 1), vec3f(1, 1, 1), vec3f(1, 0, -1), vec3f(1, 1, 1), vec3f(1, 1, -1))[id % 12u];
  let a = (f32(side) + c.y) / 14.0 * 2.0 * PI;
  let p = vec3f(c.z * 0.105, cos(a) * c.x * 0.29, sin(a) * c.x * 0.29);
  return frame.viewProj * (car.now[inst] * vec4f(p, 1.0));
}
#else
struct Out {
  @builtin(position) pos: vec4f,
  @location(0) world: vec3f,
  @location(1) prev: vec4f,
  @location(2) normal: vec3f,
  @location(3) uv: vec2f,
  @location(4) local: vec4f,                        // place on the car, baked shade
  @location(5) @interpolate(flat) id: vec2u,        // material, part
  @location(6) hurt: vec2f,                         // scraped, bent, 0..1
  @location(7) @interpolate(flat) frame_: u32,      // what it moves with: the body, a wheel, a panel
}
// Drawn twice for the wheels: at the rear, then two places forward in the list.
@vertex fn vs(@builtin(vertex_index) id: u32, @builtin(instance_index) inst: u32) -> Out {
  let a = verts[id * 5u];
  let b = verts[id * 5u + 1u];
  let m = verts[id * 5u + 4u];
  let part = ((m >> 8u) & 0xffu) - inst * 2u;
  let p = car.lo.xyz + vec3f(f32(a & 0xffffu), f32(a >> 16u), f32(b & 0xffffu)) / 65535.0 * car.size.xyz;
  let n = octDecode(unpack2x16snorm(verts[id * 5u + 2u]));
  let w = car.now[part] * vec4f(p, 1.0);
  var o: Out;
  o.pos = frame.viewProj * w;
  o.world = w.xyz;
  o.prev = frame.prevViewProj * (car.prev[part] * vec4f(p, 1.0));
  o.normal = (car.now[part] * vec4f(n, 0.0)).xyz;
  o.uv = unpack2x16float(verts[id * 5u + 3u]);
  o.local = vec4f(p, f32(b >> 16u) / 65535.0);
  // A panel is a piece of the body wherever it hangs.
  o.id = vec2u(m & 0xffu, select(part, 0u, part > 4u));
  o.frame_ = part;
  o.hurt = vec2f(f32((m >> 16u) & 0xffu), f32(m >> 24u)) / 255.0;
  return o;
}

/// The surroundings as this car mirrors them. The brightest parts are held back a little, as a polarising filter would.
fn mirror(r: vec3f, rough: f32) -> vec3f {
  let c = textureSampleLevel(envCube, sWrap, r, rough * 7.5).rgb;
  return c / (1.0 + 0.16 * luminance(c));
}

/// Bends the normal by a relief picture, without stored tangents.
fn relief(n: vec3f, p: vec3f, uv: vec2f, slope: vec2f) -> vec3f {
  let px = dpdx(p);
  let py = dpdy(p);
  let ux = dpdx(uv);
  let uy = dpdy(uv);
  let a = cross(py, n);
  let b = cross(n, px);
  let t = a * ux.x + b * uy.x;
  let s = a * ux.y + b * uy.y;
  let k = inverseSqrt(max(max(dot(t, t), dot(s, s)), 1e-20));
  return normalize(n - (t * slope.x - s * slope.y) * k);
}

#include "optics"

struct Targets { @location(0) color: vec4f, @location(1) velocity: vec2f }
/// 0 where the thick cover could lie at this height and does not, 1 where it lies or never could.
fn bared(s: vec4f, y: f32) -> f32 {
  let under = smoothstep(0.05, 0.02, abs(y - s.x + s.y)) * smoothstep(0.72, 0.92, s.w);
  return mix(1.0, smoothstep(0.001, 0.008, s.y), under);
}
@fragment fn fs(v: Out, @builtin(front_facing) facing: bool) -> Targets {
  let made = v.id.x;
  let kind = select(made, TYRE, made > WORKS);
  let layer = PICTURE[kind];
  let tex = textureSample(colorTex, sWrap, v.uv, layer);
  let shine = textureSample(shineTex, sWrap, v.uv, layer);
#if CUTOUT
  if (tex.a < 0.5) { discard; }
#endif
  let eye = normalize(frame.camPos - v.world);
  var n = normalize(v.normal);
  if (dot(n, eye) < 0.0 && !facing) { n = -n; }
  let flat = n;
  var color = tex.rgb * tex.rgb;
  var rough = max(shine.x, 0.08);
  var metal = shine.y;
  var coat = 0.0;
  var shade = v.local.w;
  var glow = vec3f(0.0);
  var clear = 0.0;                      // see-through share
  let slope = shine.zw * 2.0 - 1.0;
  if (kind == DETAIL || kind == RIM2 || kind == LENS || kind == LENS_REAR) { n = relief(n, v.world, v.uv, slope * 0.9); }
  let noise = ign(v.pos.xy, frame.frame);
  let q = v.local.xyz;
  let rear = q.z > 0.0;
  let body = v.id.y == 0u;
  // The same in the car's own axes, and where a place lies on the pictures of wear, in metres: down is down on them.
  let held = select(0u, v.frame_, body);
  let turn = transpose(mat3x3f(car.now[held][0].xyz, car.now[held][1].xyz, car.now[held][2].xyz));
  let own = turn * flat;
  let into = turn * -eye;
  let at = select(vec2f(q.z + q.x * 0.7, -(q.y + q.x * 0.2)), q.xz, abs(own.y) > 0.72);
  var lacquer = flat;                   // the way the clear coat faces
  var worn = vec4f(0.5);
  var letter = 0.0;
  switch (kind) {
    case BLACK: { color = vec3f(0.018); rough = 0.55; metal = 0.0; }
    case PAINT: {
      let on = smoothstep(0.25, 0.75, tex.r);
      // Fine metal flakes under the lacquer.
      let f = u2f(hash3(vec3u(vec3i(floor(v.local.xyz * 2600.0))))) - 0.5;
      color = mix(vec3f(0.02), car.paint.rgb, on);
      n = normalize(n + (vec3f(f, fract(f * 91.7) - 0.5, fract(f * 37.1) - 0.5)) * 0.06 * car.paint.w * on);
      rough = mix(0.5, 0.36, on);
      metal = on * car.paint.w * 0.55;
      coat = on;
#if FINE
      worn = textureSample(wearTex, sWrap, at / 0.25, SKIN);
      lacquer = relief(flat, v.world, at, -(worn.xy * 2.0 - 1.0) * 0.022);
#endif
    }
    case RIM: { color = car.tint.rgb * (0.7 + 0.6 * color.r / 0.07 * 0.5); rough = 0.32; metal = 0.85; shade *= mix(tex.a, 1.0, 0.3); coat = 0.35; }
    case RIM2: { shade *= mix(tex.a, 1.0, 0.25); }
    case DETAIL: {
      shade *= mix(tex.a, 1.0, 0.25);
#if FINE
      let g = textureSample(wearTex, sWrap, at / 0.2, RUBBER);
      n = relief(n, v.world, at, -(g.xy * 2.0 - 1.0) * 0.35);
      shade *= mix(1.0, g.w, 0.5);
      rough = mix(rough, 0.62, g.z * 0.6);
      color += g.z * 0.035;
#endif
    }
    case TYRE: {
      // Rolled up around the wheel. Where the turn starts over, the other way of counting has no seam.
      let r = length(q.yz);
      let one = atan2(q.y, q.z) / (2.0 * PI);
      let two = fract(one);
      let round = select(one, two, fwidth(one) > fwidth(two) + 1e-4);
      let outer = select(-1.0, 1.0, q.x > 0.0);
      let onSide = vec2f(round * 2.0 * outer, (0.290 - r) / 0.079);
      let onTread = vec2f(round * 9.0, q.x / 0.2076 + 0.5);
      let ds = textureSample(wearTex, sWrap, onSide, SIDE);
      let dt = textureSample(wearTex, sWrap, onTread, TREAD);
      let g = textureSample(wearTex, sWrap, onSide * vec2f(3.0, 0.4), RUBBER);
      let tread = r > 0.2895;
      color = vec3f(0.021, 0.0205, 0.020) + g.z * 0.03;
      rough = 0.78;
      metal = 0.0;
      if (made == STUD) {
        // Hard metal, worn bright on top, in its cup of steel.
        color = vec3f(0.52, 0.50, 0.47);
        metal = 1.0;
        rough = 0.30;
        worn = vec4f(1.0, 0.0, 0.0, 0.0);
      } else if (made == KNOB) {
        // The top of a block is cut across again and again, finer than a groove: that is what holds on ice.
        let top = smoothstep(0.93, 0.99, v.local.w);
        let cut = v.uv.y / 0.62 + 0.20 * (abs(fract(v.uv.x / 0.55) * 2.0 - 1.0) - 0.5);
        let far = fwidth(cut);
        let sipe = smoothstep(0.075 + far, 0.03, abs(fract(cut) - 0.5)) * sat(1.4 - far * 2.2) * top;
        n = relief(flat, v.world, v.uv, (g.xy * 2.0 - 1.0) * 0.05);
        // Scrubbed by the road it is grey and dull on top; the sides have kept the black of the mould.
        color = mix(color * 0.75, color * 1.25 + 0.006, top) * (1.0 - 0.85 * sipe);
        rough = mix(0.6, 0.85, top);
        worn = vec4f(mix(v.local.w, 0.35, sipe), 0.0, 0.0, 1.0);
      } else if (r > 0.2785 && r < 0.2893 && abs(q.x) < 0.1085) {
        // The bottom of the grooves.
        color *= 0.8;
        worn = vec4f(0.0, 0.0, 0.0, 1.0);
      } else if (tread) {
        n = relief(flat, v.world, onTread, -(dt.xy * 2.0 - 1.0) * 0.9);
        shade *= mix(0.22, 1.0, dt.z);
        let steel = smoothstep(0.5, 0.9, dt.w);
        color = mix(color, vec3f(0.46, 0.45, 0.43), steel);
        metal = steel;
        rough = mix(rough, 0.36, steel);
        worn = vec4f(dt.z, 0.0, 0.0, 1.0);
      } else {
        n = relief(flat, v.world, onSide, -(ds.xy * 2.0 - 1.0) * 0.8);
        shade *= ds.w;
        letter = ds.z * (0.75 - 0.45 * g.z) * smoothstep(0.215, 0.23, r);
        color = mix(color, vec3f(0.42, 0.41, 0.385), letter);
        worn = vec4f(ds.w, 0.0, 0.0, 0.0);
      }
    }
    case WORKS: {
      let g = textureSample(wearTex, sWrap, at / 0.2, RUBBER);
      let grime = 0.55 + 0.45 * g.w;
      switch (u32(v.uv.x + 0.5)) {
        case 1u: {
          // Flat tubes a finger apart, and between them fins, finer than one can tell from a few steps away.
          let row = q.y / 0.0105;
          let far = fwidth(row);
          let tube = mix(smoothstep(0.32, 0.22, abs(fract(row) - 0.5)), 0.5, sat(far * 1.6));
          let fin = mix(0.45 + 0.55 * step(0.5, fract(q.x / 0.0026)), 0.72, sat(fwidth(q.x / 0.0026) * 1.6));
          color = mix(vec3f(0.050, 0.052, 0.055) * fin, vec3f(0.16, 0.165, 0.17), tube) * grime;
          rough = 0.55; metal = 0.55;
        }
        case 2u: { color = car.paint.rgb * 0.42 * grime + 0.004; rough = 0.62; metal = 0.0; }
        case 3u: { color = vec3f(0.016) * grime; rough = 0.7; metal = 0.0; }
        case 4u: { color = vec3f(0.42, 0.425, 0.43) * grime; rough = 0.42; metal = 0.85; }
        case 5u: {
          // The disc of a brake: rubbed bright in rings where the pads run, brown at its rims.
          let ring = textureSample(wearTex, sWrap, vec2f(v.uv.y / 0.9, 0.31), RUBBER).z;
          let run = smoothstep(0.82, 0.88, v.uv.y) * smoothstep(1.45, 1.40, v.uv.y);
          color = mix(vec3f(0.10, 0.052, 0.030), vec3f(0.36, 0.355, 0.35) * (0.75 + 0.5 * ring), run);
          rough = mix(0.8, 0.34, run); metal = mix(0.2, 0.95, run);
        }
        default: { color = mix(vec3f(0.20, 0.20, 0.205), vec3f(0.13, 0.070, 0.040), smoothstep(0.55, 0.85, g.z)) * grime; rough = 0.55; metal = 0.5; }
      }
    }
    case GRILLE: { color = vec3f(0.012); rough = 0.8; metal = 0.0; }
    case LIGHT, LIGHT_REAR: { rough = 0.18; }
    case GLASS: { color = color * 0.05; rough = 0.02; metal = 0.0; clear = 0.78 * tex.a; }
    case LENS, LENS_REAR: {
      rough = 0.05;
      metal = 0.0;
      if (kind == LENS && rear) { clear = 0.35 * tex.a; } else {
        // All of the lamp is worked out behind its glass; nothing has to be drawn there.
        let tint = color;
        color = vec3f(0.0);
        n = flat;
        if (kind == LENS) { glow = lampSeen(q, into, car.state.z * select(car.lamps.x, car.lamps.y, q.x > 0.0)); }
        else {
          let red = smoothstep(0.30, 0.05, tex.g / max(tex.r, 0.01)) * step(0.0, q.z);
          glow = pillows(q, own, into, tint, red * (car.state.z * 3.4 + car.state.y * 15.0));
        }
      }
    }
    default: {}
  }

  if (body && v.hurt.x + v.hurt.y > 0.004) {
    let scraped = v.hurt.x;
    let bent = v.hurt.y;
    let w = v.local.xyz;
    // Along the flanks things rub past; what the nose runs into only grinds.
    let ends = abs(own.z) > 0.7;
    let along = select(vec2f(w.z + w.x * 0.8, w.y), vec2f(w.y, w.x), ends);
    let s1 = textureSample(snowTex, sWrap, along * select(vec2f(0.55, 9.0), vec2f(1.6, 7.0), ends), SNOW_GRIT);
    let s2 = textureSample(snowTex, sWrap, along * vec2f(3.1, 4.3), SNOW_LUMPS);
    let s3 = textureSample(snowTex, sWrap, at * 1.7, SNOW_LUMPS);
    if (kind == PAINT || kind == DETAIL || kind == PLATE || kind == CHROME || kind == BLACK || kind == WORKS) {
      let painted = f32(kind == PAINT);
      // Bent sheet metal is never smooth again: small dents all over, and the lacquer over them has gone dull along the folds.
      let dented = (s3.xy * 2.0 - 1.0) * 0.55 * bent + (s2.xy * 2.0 - 1.0) * 0.18 * bent * bent;
      n = relief(n, v.world, at, dented);
      lacquer = relief(lacquer, v.world, at, dented * 0.8);
      coat *= 1.0 - 0.35 * smoothstep(0.5, 1.0, bent);
      // Where it was folded sharply the paint has cracked and small flakes are gone.
      let flake = smoothstep(0.90, 0.95, bent * 0.62 + (s2.z - 0.5) * 1.1 + (s1.z - 0.5) * 0.35) * painted;
      // Rubbed: first the lacquer goes blind, then the paint is gone in streaks, down to primer and in places to the metal.
      let hurt = scraped * 1.15 + (s1.z - 0.5) * 0.50 + (s2.z - 0.5) * 0.42;
      let blind = smoothstep(0.10, 0.45, hurt) * step(0.02, scraped);
      let primer = max(smoothstep(0.56, 0.64, hurt) * step(0.10, scraped), flake);
      let steel = smoothstep(0.80, 0.90, hurt);
      let bark = smoothstep(0.55, 0.32, s2.w) * smoothstep(0.30, 0.7, scraped) * 0.5;
      color = mix(color, color * 0.72 + 0.05, blind * 0.6);
      color = mix(color, vec3f(0.17, 0.166, 0.16), primer * mix(0.35, 1.0, painted));
      color = mix(color, vec3f(0.36, 0.355, 0.35), steel);
      color = mix(color, vec3f(0.055, 0.036, 0.024), bark);
      metal = mix(mix(metal, 0.0, primer), 0.8, steel) * (1.0 - bark);
      rough = mix(mix(mix(rough, 0.55, blind), 0.68, primer), 0.45, steel);
      coat *= (1.0 - primer) * (1.0 - bark) * (1.0 - 0.75 * blind);
      let k = primer * 0.22 + blind * 0.10;
      n = normalize(n + (car.now[held] * vec4f(0.0, (s1.y - 0.5) * k, (s1.x - 0.5) * k, 0.0)).xyz);
    } else if (kind == LENS || kind == LENS_REAR || kind == LIGHT || kind == LIGHT_REAR || (kind == GLASS && abs(own.x) > 0.6)) {
      // Cracks run across a lens that has held.
      let web = smoothstep(0.05, 0.0, abs(s2.z - 0.5)) + smoothstep(0.04, 0.0, abs(s1.z - 0.52)) * 0.6;
      let c = sat(web * smoothstep(0.15, 0.5, max(scraped, bent)));
      color = mix(color, vec3f(0.55, 0.58, 0.6), c * 0.6);
      rough = mix(rough, 0.5, c);
      clear *= 1.0 - c * 0.7;
      glow *= 1.0 - c * 0.6;
    }
  }
  if (kind == GLASS && rear && abs(own.x) < 0.6) {
    let w = wires(q, max(length(fwidth(q.yz)), fwidth(q.x)));
    color = mix(color, vec3f(0.16, 0.085, 0.045), w * 0.8);
    rough = mix(rough, 0.5, w);
    clear *= 1.0 - 0.75 * w;
  }
  if (kind == GLASS && !rear && abs(own.x) < 0.6 && car.cracks[0].z > 0.0) {
    let p = onScreen(q);
    let one = max(length(vec2f(dpdx(p.x), dpdy(p.x))), length(vec2f(dpdx(p.y), dpdy(p.y))));
    for (var i = 0; i < 3; i++) {
      let c = crackedBy(p, car.cracks[i], one);
      let white = max(c.line * 0.8, c.crushed * 0.9);
      color = mix(color, vec3f(0.62, 0.65, 0.66), white);
      rough = mix(rough, 0.45, white);
      clear *= 1.0 - white * 0.85;
      n = normalize(n + (car.now[0] * vec4f(c.tilt.x * 0.05, c.tilt.y * 0.03, c.tilt.y * 0.05, 0.0)).xyz);
    }
  }

  // The road itself: salt and grit that dried on, most of it low down, behind the wheels and on the tail.
  let low = smoothstep(0.62, 0.12, q.y);
  let arches = exp(-sq((q.z + 0.75) / 0.3) - sq((q.y - 0.3) / 0.24)) + exp(-sq((q.z - 1.62) / 0.3) - sq((q.y - 0.32) / 0.3));
  let tail = smoothstep(1.55, 1.9, q.z) * smoothstep(1.25, 0.35, q.y);
  // Each part of the car has its own share of it; wheels get what their side gets.
  var dirt = mix(car.grime.z, car.grime.y, smoothstep(-0.35, 0.35, q.x));
  dirt = mix(mix(dirt, car.grime.x, smoothstep(-1.2, -1.8, q.z)), car.grime.w, smoothstep(1.35, 1.85, q.z));
  if (v.id.y > 0u) { dirt = select(car.grime.z, car.grime.y, car.now[v.id.y][3].x * car.now[0][0].x + car.now[v.id.y][3].y * car.now[0][0].y + car.now[v.id.y][3].z * car.now[0][0].z > dot(car.now[0][3].xyz, car.now[0][0].xyz)); }
  var film = 0.0;
  if (body) {
    let f = textureSample(wearTex, sWrap, at / 0.8, FILM);
    let much = dirt * (0.80 + 0.45 * dirt) * (0.18 + 1.02 * smoothstep(1.10, 0.15, q.y) + 0.70 * arches + 0.85 * tail);
    film = smoothstep(0.30, 1.35, much + (f.x - 0.5) * 0.9 + (f.w - 0.5) * 0.12);
    // Meltwater washes lanes into it and leaves an edge; spray dries in rings.
    film = sat(film * (1.0 + (f.y - 0.5) * 1.7 * step(abs(own.y), 0.72)));
    film = max(film, f.z * smoothstep(0.12, 0.75, much) * 0.62);
    if (kind == GLASS) {
      let g = textureSample(wearTex, sWrap, at / 0.3, BEADS);
      var haze = sat(film * 0.85 + dirt * (0.10 + 0.55 * smoothstep(0.45, 0.85, g.z) * (0.25 + tail)));
      // Clean arcs where the wipers go, a dirty screen around them.
      if (q.z < -0.25 && abs(own.x) < 0.6) { haze = sat(haze + dirt * 0.30) * (1.0 - 0.93 * swept(q, 1.0)); }
      n = relief(n, v.world, at, -(g.xy * 2.0 - 1.0) * 0.5 * smoothstep(1.12, 0.86, q.y));
      color = mix(color, vec3f(0.36, 0.355, 0.34), haze * 0.7);
      rough = mix(rough, 0.35, haze);
      clear *= 1.0 - 0.62 * haze;
      film = 0.0;
    } else {
      if (kind == PAINT) {
        // Stones have been at the nose.
        let c = textureSample(wearTex, sWrap, at / 0.3, BEADS).w * smoothstep(-1.45, -1.95, q.z - q.y * 0.15) * step(own.z, -0.1);
        // Down to the primer, with a dark lip where the lacquer broke off.
        color = mix(color * (1.0 - 0.6 * smoothstep(0.05, 0.4, c)), vec3f(0.24, 0.235, 0.23), smoothstep(0.42, 0.75, c));
        coat *= 1.0 - smoothstep(0.05, 0.5, c);
      }
      // Where layer dries on layer it is a crust: brown with grit, dull, and thick enough to hide the paint.
      let thick = smoothstep(0.95, 1.55, much + (f.x - 0.5) * 0.7 + (f.z - 0.4) * 0.35);
      color = mix(color, vec3f(0.36, 0.35, 0.33) * (0.75 + 0.5 * f.w), film * 0.80);
      color = mix(color, vec3f(0.175, 0.155, 0.130) * (0.70 + 0.6 * f.w), thick * 0.88);
      film = max(film, thick);
      shade *= 1.0 - 0.18 * thick * (1.0 - f.w);
      rough = mix(rough, 0.82, film);
      metal *= 1.0 - film * 0.9;
      coat *= 1.0 - film * 0.93;
      glow *= 1.0 - film * 0.35;
    }
  } else if (kind == RIM || kind == RIM2) {
    // Dust of the brakes, and salt over it.
    let f = textureSample(wearTex, sWrap, q.zy / 0.5, FILM);
    let r = length(q.yz);
    let brake = dirt * smoothstep(0.7, 0.2, shade + (f.x - 0.5) * 0.5) * 0.8;
    color = mix(color, vec3f(0.030, 0.026, 0.023), brake);
    film = dirt * sat(0.35 + (f.x - 0.5) * 1.4 + f.z * 0.5 + smoothstep(0.13, 0.2, r) * 0.25);
    color = mix(color, vec3f(0.34, 0.33, 0.31), film * 0.55);
    rough = mix(rough, 0.75, max(brake, film));
    metal *= 1.0 - max(brake, film) * 0.85;
    coat *= 1.0 - max(brake, film);
  } else if (kind == TYRE) {
    // Old salt turns rubber grey.
    let f = textureSample(wearTex, sWrap, q.zy / 0.6, FILM);
    color = mix(color, vec3f(0.17, 0.165, 0.16), dirt * sat(0.30 + (f.x - 0.5) * 1.2 + f.z * 0.4) * (1.0 - metal));
  }

  // Snow dust: thrown up behind the wheels, over the sills and all over the tail.
  var dusty = 0.0;
  var crusted = vec3f(0.0);
  var pressed = 1.0;
  var caking = 0.0;
  if (kind == GLASS && car.caked.w > 0.0 && v.id.y == 0u) {
    // The night's ice, as white from outside as from inside.
    let side = turn * v.normal;
    let on = onGlass(q, side);
    dusty = iceOn(on, car.caked.w) * 0.94;
    if (q.z < -0.25 && abs(side.x) < 0.6) { dusty *= 1.0 - swept(q, car.lamps.z) * (1.0 - 0.2 * sat(1.5 - car.lamps.z * 0.5)); }
  }
  if (v.id.y == 0u && kind != GLASS) {
    let top = smoothstep(0.55, 0.8, abs(v.normal.y));
    var t1 = 0.0;
    var t2 = 0.0;
    var bumps = vec3f(0.0);
    if (top < 1.0) {
      let a = vec2f(q.z + q.x * 0.7, q.y + q.x * 0.2) / 0.62;
      let b = vec2f(q.x + q.z * 0.6, q.y * 1.3) / 0.23;
      let e = textureSample(snowTex, sWrap, a, SNOW_LUMPS);
      let f = textureSample(snowTex, sWrap, b, SNOW_GRIT);
      t1 = e.z * (1.0 - top);
      t2 = f.z * (1.0 - top);
      let tilt = (e.xy - 0.5) * 1.5 + (f.xy - 0.5) * 0.9;
      bumps = (car.now[held] * vec4f(0.0, -tilt.y, tilt.x, 0.0)).xyz * (1.0 - top);
    }
    if (top > 0.0) {
      t1 += textureSample(snowTex, sWrap, q.xz / 0.62, SNOW_LUMPS).z * top;
      t2 += textureSample(snowTex, sWrap, q.xz / 0.23, SNOW_GRIT).z * top;
    }
    let ledge = smoothstep(0.75, 0.97, v.local.w * v.normal.y) * 0.34;
    // Under the snow of the night little of what the road threw up shows.
    let m = (low * 0.75 + arches * 0.9 + tail * 1.15 + ledge) * car.state.x * (1.0 - 0.8 * sat(dot(car.cling, vec4f(0.3))));
    // A breath of powder, and specks that stick out: each has an edge, a lit and a dark side, and shades what is beside it.
    let much = m + (t1 - 0.5) * 0.75 + (t2 - 0.5) * 0.5;
    let speck = smoothstep(0.63, 0.70, much + (textureSample(snowTex, sWrap, at / 0.07, SNOW_GRIT).z - 0.5) * 0.12);
    dusty = max(speck, smoothstep(0.42, 0.95, much) * 0.30);
    crusted = bumps * speck;
    pressed = mix(0.80, 1.0, smoothstep(0.66, 0.80, much));
    caking = speck;
    shade *= 1.0 - 0.14 * smoothstep(0.54, 0.64, much) * (1.0 - speck);
    // Banks plaster what they hit: a thick crust with a clear edge and a surface of its own.
    let face = turn * v.normal;
    let nose = smoothstep(-1.25, -1.75, q.z) * sat(0.25 - face.z) * smoothstep(1.15, 0.5, q.y) * car.caked.x * 1.35;
    let flank = select(car.caked.z, car.caked.y, q.x > 0.0) * smoothstep(0.5, 0.8, abs(face.x)) * smoothstep(1.05, 0.35, q.y) * 1.25;
    let lay = max(nose, flank);
    if (lay > 0.05) {
      let on = vec2f(q.z + q.x * 0.7, q.y + q.x * 0.2);
      let e = textureSample(snowTex, sWrap, on / 0.94, SNOW_LUMPS);
      let f = textureSample(snowTex, sWrap, on.yx / 0.27, SNOW_LUMPS);
      // Large clods, small clods and a dusting between them.
      let high = lay + (e.z - 0.5) * 1.25 + (f.z - 0.5) * 0.55 + (t2 - 0.5) * 0.18 - 0.52;
      let crust = smoothstep(0.0, 0.05, high);
      let k = crust * mix(1.5, 0.75, smoothstep(0.0, 0.3, high));
      let tilt = (e.xy - 0.5) * k + (f.yx - 0.5) * vec2f(1.0, -1.0) * k * 0.8;
      crusted = mix(crusted, (car.now[held] * vec4f(0.0, tilt.y, tilt.x, 0.0)).xyz, crust);
      pressed = mix(pressed, 1.0, crust) * mix(1.0, 1.0 * mix(0.55, 1.0, e.w) * mix(0.7, 1.0, f.w) * mix(0.72, 1.0, smoothstep(0.0, 0.14, high)), crust);
      dusty = max(max(dusty, crust), smoothstep(-0.3, 0.0, high) * 0.45);
      caking = max(caking, crust);
    }
  } else if (kind == TYRE) {
    // Pressed into the grooves; on the side only specks.
    let t2 = textureSample(snowTex, sWrap, q.zy * 5.0 + q.x * 3.0, SNOW_LUMPS).z;
    let t3 = textureSample(snowTex, sWrap, q.zy * 17.0 + q.x * 9.0, SNOW_GRIT).z;
    let packed = worn.w * smoothstep(0.75, 0.25, worn.x) * smoothstep(0.15, 0.5, car.state.x + t2 * 0.5 - 0.15);
    var speck = smoothstep(0.62, 0.72, t2 * 0.65 + t3 * 0.45 - 0.22 + car.state.x * (0.35 + 0.25 * worn.w)) * 0.92;
    // The tops of the blocks are rubbed clean with every turn.
    if (made == KNOB) { speck *= 0.25 + 0.75 * smoothstep(0.96, 0.6, v.local.w); }
    dusty = max(packed * 0.9, speck) * (1.0 - metal);
    shade = mix(shade, max(shade, 0.6), dusty);
  } else if (kind == RIM || kind == RIM2) {
    let t2 = textureSample(snowTex, sWrap, q.yz * 3.0, SNOW_LUMPS).z;
    dusty = car.state.x * smoothstep(0.66, 0.95, t2 + smoothstep(0.12, 0.2, length(q.yz)) * 0.12) * 0.55;
  }
  // Snow of the night: it lies on every ledge that the thick cover does not reach, and is plastered on what is steep.
  let parked = select(dot(car.cling, vec4f(1.0)), car.tint.w, v.id.y > 0u);
  // None gets in to the seats, and the windscreen has the thick cover.
  let indoors = body && kind != GLASS && q.z > -0.8 && q.z < 1.1 && q.y < 1.18 && abs(q.x) < 0.68 - 0.5 * max(q.y - 0.86, 0.0);
  if (parked > 0.01 && !indoors && !(kind == GLASS && q.z < -0.25 && abs(own.x) < 0.6)) {
    let toward = normalize(turn * v.normal);
    let ledge = smoothstep(0.10, 0.48, toward.y);
    var much = 0.0;
    if (body) {
      let s = toward * toward;
      let sides = vec4f(s.z * step(toward.z, 0.0), s.x * step(0.0, toward.x), s.x * step(toward.x, 0.0), s.z * step(0.0, toward.z));
      let steep = dot(sides, car.cling) / max(s.x + s.z, 1e-3);
      let along = mix(mix(car.cling.z, car.cling.y, smoothstep(-0.5, 0.5, q.x)), mix(car.cling.x, car.cling.w, step(0.0, q.z)), smoothstep(1.3, 1.8, abs(q.z)));
      let here = mix(steep, along, ledge);
      // Corners and hollows fill first, and there is more of it low down.
      // Under the windows it has piled up on the shoulder of the doors, and the draught along the ground has drifted it on from below.
      let wall = 0.27 + 0.40 * smoothstep(0.62, 0.24, q.y) + 0.24 * smoothstep(0.74, 0.88, q.y) + 0.26 * (1.0 - v.local.w) + 0.12 * smoothstep(-0.02, 0.10, toward.y);
      much = here * mix(wall, 1.35, ledge) * smoothstep(-0.7, -0.2, toward.y);
      if (kind == GLASS) {
        // It holds on the ice and goes with it. It stands on the lower edge of each window.
        let low = 1.0 - sat((q.y - 0.88) / 0.34);
        much = here * (0.24 + 0.62 * low * low) * smoothstep(0.05, 0.5, car.caked.w);
      }
      if (kind == LENS && !rear) { much *= 0.75 * (1.0 - 0.9 * car.state.z); }
      // The motor warms the wings and the bonnet from inside.
      much *= 1.0 - car.lamps.w * exp(-sq((q.z + 1.35) / 0.55)) * smoothstep(0.35, 0.6, q.y);
      // Where the thick cover can lie it shows by itself whether there is snow.
      // It fades from the middle of one square to the next: cut off at their borders, its edge would be a row of teeth.
      let g = vec2f((q.x + $HALF) / $SQUARE, (q.z - $FRONT) / $SQUARE) - 0.5;
      let c = vec2i(floor(g));
      if (all(c >= vec2i(0)) && c.x < $ACROSS - 1 && c.y < $ALONG - 1) {
        let t = g - floor(g);
        let k = c.y * $ACROSS + c.x;
        much *= mix(mix(bared(squares[k], q.y), bared(squares[k + 1], q.y), t.x), mix(bared(squares[k + $ACROSS], q.y), bared(squares[k + $ACROSS + 1], q.y), t.x), t.y);
      }
    } else {
      // It lies in the lower half of the rim and on the spokes, and sticks to the tyre.
      let up = v.world.y - car.now[v.id.y][3].y;
      let lies = smoothstep(0.12, 0.6, v.normal.y);
      much = car.tint.w * (mix(select(0.40, 0.52, kind == TYRE), 1.25, lies) + 0.42 * smoothstep(0.05, -0.2, up)) * smoothstep(-0.5, 0.0, v.normal.y + 0.3);
    }
    if (much > 0.02) {
      let turned = car.now[v.frame_];
      let c = clung(q, transpose(mat3x3f(turned[0].xyz, turned[1].xyz, turned[2].xyz)) * v.normal, much, ledge);
      crusted = mix(crusted, (turned * vec4f(c.tilt, 0.0)).xyz, c.crust);
      pressed = mix(pressed, c.shade, c.crust);
      caking = max(caking, c.crust);
      dusty = max(max(dusty, c.crust), c.veil * smoothstep(0.0, 0.3, much));
      shade = mix(shade, max(shade, 0.62), c.crust);
      // Its edge stands out from the paint and shades it.
      shade *= 1.0 - 0.22 * ledge * smoothstep(-0.10, 0.0, c.high) * (1.0 - c.crust);
    }
  }
  // Where snow has melted away the metal is wet: dark, smooth, with drops standing on it.
  var damp = 0.0;
  if (v.id.y == 0u && abs(v.normal.y) > 0.45 && q.y > 0.6 && frame.forest.z < 0.5) {
    let g = vec2f((q.x + $HALF) / $SQUARE, (q.z - $FRONT) / $SQUARE) - 0.5;
    let c = vec2i(floor(g));
    let t = g - floor(g);
    if (all(c >= vec2i(0)) && c.x < $ACROSS - 1 && c.y < $ALONG - 1) {
      let k = c.y * $ACROSS + c.x;
      let s = mix(mix(squares[k], squares[k + 1], t.x), mix(squares[k + $ACROSS], squares[k + $ACROSS + 1], t.x), t.y);
      if (abs(q.y - s.x + s.y) < 0.05) { damp = sat(s.z * 1.4) * smoothstep(0.45, 0.7, abs(v.normal.y)); }
    }
    if (damp > 0.0) {
      let d = textureSampleLevel(wearTex, sWrap, at / 0.17, BEADS, 0.0);
      n = relief(n, v.world, at, -(d.xy * 2.0 - 1.0) * 1.3 * damp);
      dusty *= 1.0 - damp;
      color *= 1.0 - 0.3 * damp * (1.0 - metal);
      rough = mix(rough, 0.06, damp);
      coat = max(coat, 0.85 * damp * f32(kind != GLASS));
    }
  }
  // Whoever drives in the dark wipes the lamps first.
  if (kind == LENS || kind == LENS_REAR) { dusty *= mix(1.0, 0.45, car.state.z); }
  // From the seat the mirrors on the doors are real ones, wiped but for the corners.
  let glass = vec2f((q.x - 0.732 * car.size.w) / 0.106, (0.954 - q.y) / 0.104) + vec2f(0.5, 0.0);
  let mirrors = kind == CHROME && frame.forest.z > 0.5 && all(glass > vec2f(-0.05)) && all(glass < vec2f(1.05)) && q.z > -0.61 && q.z < -0.58;
  if (mirrors) { dusty *= 0.06 + 0.94 * smoothstep(0.85, 1.25, length(glass * 2.0 - 1.0)); }
  color = mix(color, mix(vec3f(0.84, 0.865, 0.90), vec3f(0.885, 0.9, 0.925), caking), dusty);
  rough = mix(rough, 0.7, dusty);
  metal *= 1.0 - dusty;
  coat *= 1.0 - dusty;
  n = normalize(mix(n, flat, dusty * 0.6) + crusted);
  shade *= mix(1.0, pressed, caking);

  // The shell as seen from a seat: bare metal under grey flock, lit by what comes in through the windows.
  let within = frame.forest.z > 0.5 && dot(v.normal, eye) < 0.0 && kind != GLASS;
  if (within) {
    let grain = textureSample(snowTex, sWrap, (q.xz + q.yy) / 0.09, SNOW_GRIT).z;
    color = vec3f(0.075, 0.075, 0.080) * (0.75 + 0.5 * grain);
    rough = 0.95;
    metal = 0.0;
    coat = 0.0;
    shade = 0.34 * (0.6 + 0.4 * sat(-q.z * 0.5 + 0.6));
  }
  let nv = max(dot(n, eye), 0.02);
#if FINE
  let hair = sat(length(worn.zw - 0.5) * 2.4) * step(0.01, coat) * f32(kind == PAINT);
  let scratched = relief(flat, v.world, at, -(worn.zw * 2.0 - 1.0) * 0.32);
#endif
  let l = frame.sunDir;
  let nl = dot(n, l);
  let sun = select(0.0, sunSeen(v.world + flat * 0.03, flat, noise), nl > 0.0 && frame.sunLight.x > 0.0);
  let open = car.state.w;
  // Under lacquer only the metal flakes shine; the lacquer itself is added further down.
  let f0 = mix(vec3f(0.04 * (1.0 - coat)), color, metal);
  let diffuse = color * (1.0 - metal);
  // Light from the sky above and from the snow below.
  let around = skyLight(n) * mix(open, 1.0, 0.25) + (groundLight(n) + frame.pool.rgb * (0.5 - 0.5 * n.y)) * (0.55 + 0.45 * sat(q.y));
  var out = diffuse * around * shade / PI;
  out += diffuse * frame.sunLight * sun * sat(nl) / PI;
  let h = normalize(l + eye);
  let nh = sat(dot(n, h));
  let vh = sat(dot(eye, h));
  let a = rough * rough;
  if (nl > 0.0) { out += frame.sunLight * sun * nl * min(ggxD(nh, a) * ggxV(nl, nv, a), 60.0) * schlick(f0, vh); }
  // Street lamps: on the paint, and as a small bright mark in the lacquer.
  for (var i = 0; i < i32(frame.street.w); i++) {
    let to = frame.heads[i].xyz - v.world;
    let r2 = dot(to, to);
    if (r2 > 3600.0 || within) { continue; }
    let s = to / sqrt(r2);
    let ns = dot(n, s);
    if (ns <= 0.0) { continue; }
    let e = frame.street.rgb * frame.heads[i].w * lampShape(s.y) * sq(1.0 - r2 / 3600.0) / (r2 + 0.6);
    let hs = normalize(s + eye);
    out += e * ns * (diffuse * shade / PI + min(ggxD(sat(dot(n, hs)), a) * ggxV(ns, nv, a), 60.0) * schlick(f0, sat(dot(eye, hs))) * shade);
    if (coat > 0.0) {
      let ls = sat(dot(lacquer, s));
      let lv = max(dot(lacquer, eye), 0.02);
      out += e * ls * min(ggxD(sat(dot(lacquer, hs)), 0.004) * ggxV(ls, lv, 0.004), 400.0) * 0.045 * coat * shade;
#if FINE
      // Scratches light up where they lie across the way to the lamp, so that they seem to run around it.
      out += e * ls * min(ggxD(sat(dot(scratched, hs)), 0.018) * ggxV(ls, lv, 0.018), 60.0) * 0.045 * coat * shade * hair;
#endif
    }
  }
  // Mirrored surroundings. Corners that see little of them mirror little.
  let r = reflect(-eye, n);
  let seen = sat(pow(nv + shade, 1.0 + 3.0 * rough) - 1.0 + shade);
  let under = mix(smoothstep(-0.7, 0.1, r.y + sat(q.y - 0.2)), 1.0, 0.3);
  let env = f0 * max(1.0 - rough, 0.3) + (max(vec3f(1.0 - rough), f0) - f0) * pow(1.0 - nv, 5.0);
  out += mirror(r, rough) * env * seen * under;
  if (coat > 0.0) {
    let c0 = max(dot(lacquer, eye), 0.02);
    let fc = (0.04 + 0.46 * pow(1.0 - c0, 5.0)) * coat;
    let rc = reflect(-eye, lacquer);
    out = out * (1.0 - fc) + mirror(rc, 0.03) * fc * sat(pow(c0 + shade, 1.2) - 1.0 + shade) * under;
    let ac = 0.0045;
    let nhc = sat(dot(lacquer, h));
    let nlc = sat(dot(lacquer, l));
    if (nl > 0.0) {
      out += frame.sunLight * sun * nlc * min(ggxD(nhc, ac) * ggxV(nlc, c0, ac), 260.0) * 0.045 * coat;
#if FINE
      out += frame.sunLight * sun * nlc * min(ggxD(sat(dot(scratched, h)), 0.018) * ggxV(nlc, c0, 0.018), 60.0) * 0.045 * coat * hair;
#endif
    }
  }
  // Lamps.
  if (kind == LIGHT) {
    if (!rear) {
      let amber = smoothstep(0.35, 0.1, tex.b / max(tex.r, 0.01));
      let beam = pow(sat(dot(eye, frame.lampDir.xyz)), 3.0);
      glow = mix(vec3f(1.0, 0.86, 0.66), vec3f(0.0), amber) * car.state.z * (1.2 + 26.0 * beam) * (0.35 + 0.65 * tex.g) * select(car.lamps.x, car.lamps.y, v.local.x > 0.0);
    }
  }
  if ((kind == LIGHT_REAR || kind == LIGHT || kind == LENS) && rear) {
    let red = smoothstep(0.30, 0.05, tex.g / max(tex.r, 0.01));
    glow = vec3f(1.0, 0.035, 0.012) * red * (car.state.z * 1.3 + car.state.y * 7.0) * (0.4 + tex.r);
  }
  out += glow * (1.0 - dusty * 0.7);
#if GLASSY
  let fr = 0.04 + 0.96 * pow(1.0 - nv, 5.0);
  let keep = clear * (1.0 - fr) * (1.0 - dusty);
  // Haze between here and the eye is thin enough to leave out behind glass.
  return Targets(vec4f(out, keep), vec2f(0.0));
#else
  out = throughAir(out, v.world);
  if (mirrors) { out = mix(textureSampleLevel(doorTex, sClamp, glass, 0.0).rgb * vec3f(0.80, 0.83, 0.86), out, dusty); }
  return Targets(vec4f(out, 1.0), motion(v.pos.xy, v.prev));
#endif
}
#endif
