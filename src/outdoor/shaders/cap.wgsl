diagnostic(off, derivative_uniformity);
#include "scene"
// The snow that lies on the car: a skin over a grid of heights, with a thickness of its own.
struct Car {
  lo: vec4f, size: vec4f,
  now: array<mat4x4f, $PARTS>,
  prev: array<mat4x4f, $PARTS>,
  paint: vec4f,
  state: vec4f,
}
@group(1) @binding(0) var<uniform> car: Car;
@group(1) @binding(1) var<storage, read> squares: array<vec4f>;   // height of the snow's surface, its thickness, how wet it is

struct Out {
  @builtin(position) pos: vec4f,
  @location(0) world: vec3f,
  @location(1) prev: vec4f,
  @location(2) local: vec3f,
  @location(3) slope: vec2f,
  @location(4) deep: vec3f,        // thickness here and around, how wet
}
fn square(i: i32, j: i32) -> vec4f { return squares[u32(clamp(j, 0, $ALONG - 1) * $ACROSS + clamp(i, 0, $ACROSS - 1))]; }

@vertex fn vs(@builtin(vertex_index) id: u32) -> Out {
  let i = i32(id) % $ACROSS;
  let j = i32(id) / $ACROSS;
  let s = square(i, j);
  let r = square(i + 1, j);
  let l = square(i - 1, j);
  let b = square(i, j + 1);
  let f = square(i, j - 1);
  // The outermost corners move in onto the car's own outline, so that no squares show along it.
  let inward = vec2f(r.w - l.w, b.w - f.w) * 0.5;
  let steep = max(length(inward), 1e-3);
  let shift = select(vec2f(0.0), inward / steep * min((0.5 - s.w) / steep, 0.95), s.w < 0.5 && s.w > 0.02);
  let p = vec3f((f32(i) + 0.5 + shift.x) * $SQUARE - $HALF, s.x, (f32(j) + 0.5 + shift.y) * $SQUARE + $FRONT);
  let w = car.now[0] * vec4f(p, 1.0);
  var o: Out;
  o.pos = frame.viewProj * w;
  o.world = w.xyz;
  o.prev = frame.prevViewProj * (car.prev[0] * vec4f(p, 1.0));
  o.local = p;
  // Where the car itself steps up or down, as at the windscreen, the snow does not lean with it.
  o.slope = clamp(vec2f(r.x - l.x, b.x - f.x) / (2.0 * $SQUARE), vec2f(-1.3), vec2f(1.3));
  o.deep = vec3f(s.y, (s.y * 2.0 + r.y + l.y + b.y + f.y) / 6.0, (s.z * 2.0 + r.z + l.z + b.z + f.z) / 6.0);
  return o;
}

fn lean(t: vec4f) -> vec2f { return (t.xy * 2.0 - 1.0) * vec2f(1.0, -1.0); }

struct Targets { @location(0) color: vec4f, @location(1) velocity: vec2f }
@fragment fn fs(v: Out) -> Targets {
  let q = v.local;
  let a = textureSample(snowTex, sWrap, q.xz / 0.74, SNOW_LUMPS);
  let b = textureSample(snowTex, sWrap, vec2f(q.z, -q.x) / 0.31, SNOW_SOFT);
  let noise = ign(v.pos.xy, frame.frame);
  // A crust is torn into flecks where it runs out; what is thicker has a clear edge.
  let left = v.deep.x - (a.z - 0.35) * 0.006 - (b.z - 0.5) * 0.004;
  // Soaked, it goes to rags: the thin places are holes already.
  let wet = sat(v.deep.z);
  if (left < 0.0005 + 0.0045 * noise + wet * 0.007 * smoothstep(0.42, 0.68, b.z)) { discard; }
  let thick = smoothstep(0.004, 0.03, v.deep.x);
  let tilt = v.slope + (lean(a) * 0.42 + lean(b).yx * vec2f(-0.22, 0.22)) * mix(0.35, 1.0, thick);
  let base = normalize((car.now[0] * vec4f(-v.slope.x, 1.0, -v.slope.y, 0.0)).xyz);
  let n = normalize((car.now[0] * vec4f(-tilt.x, 1.0, -tilt.y, 0.0)).xyz);
  let eye = normalize(frame.camPos - v.world);
  let l = frame.sunDir;
  let nl = dot(n, l);
  let nv = max(dot(n, eye), 0.04);
  let hollow = mix(1.0, a.w, 0.55) * mix(1.0, b.w, 0.35);
  // Water between the grains lets the light through to the dark car.
  let soaked = wet * smoothstep(0.04, 0.006, v.deep.x - (a.z - 0.5) * 0.012);
  let albedo = mix(mix(vec3f(0.80, 0.825, 0.86), vec3f(0.885, 0.9, 0.925), thick), vec3f(0.30, 0.325, 0.35), soaked * 0.85);
  let open = mix(car.state.w, 1.0, 0.25);
  var sun = 0.0;
  if (frame.sunLight.x > 0.0) { sun = sunSeen(v.world + base * 0.04, base, noise); }
  // Light wanders through loose snow and comes out on its shaded side; thin edges glow.
  let wrap = vec3f(0.34, 0.28, 0.22) * (1.25 - 0.5 * thick);
  let soft = pow(sat3((nl + wrap) / (1.0 + wrap)), vec3f(1.25));
  let c = sat(-dot(eye, l));
  var out = albedo * frame.sunLight * sun * soft * (1.0 + 0.55 * c * c * c * c * (1.0 - nv)) * mix(1.0, hollow, 0.35);
  // Snow on a slope looks into the snow beside it.
  let round = 0.72 + 0.28 * sat(base.y * 1.15);
  out += albedo * (skyLight(n) * open + groundLight(n) * 0.7 + frame.bounce * 0.10 * open) * hollow * round;
  // Street lamps from above; the car's own shine ahead and never reach it.
  var lamps = frame.pool.rgb * (0.5 - 0.5 * n.y);
  for (var i = 0; i < i32(frame.street.w); i++) {
    let to = frame.heads[i].xyz - v.world;
    let r2 = dot(to, to);
    if (r2 > 3600.0) { continue; }
    let s = to / sqrt(r2);
    lamps += frame.street.rgb * frame.heads[i].w * lampShape(s.y) * sq(1.0 - r2 / 3600.0) / (r2 + 0.6) * sat((dot(n, s) + 0.12) / 1.12);
  }
  out += albedo * lamps * mix(1.0, hollow, 0.5);
  out /= PI;
  // From a seat one looks at it from below: what light there is has come through the snow, and blue came farthest.
  if (frame.forest.z > 0.5 && dot(base, eye) < 0.0) {
    let above = frame.sunLight * sun * sat(l.y) + skyLight(vec3f(0.0, 1.0, 0.0)) * open + lamps;
    out = above / PI * exp(-max(v.deep.y, 0.0) / vec3f(0.016, 0.019, 0.022)) * 0.5 * mix(0.85, 1.1, b.z);
    return Targets(vec4f(out, 1.0), motion(v.pos.xy, v.prev));
  }
  let h = normalize(l + eye);
  if (nl > 0.0 && sun > 0.0) {
    out += frame.sunLight * sun * nl * min(ggxD(sat(dot(n, h)), 0.36) * ggxV(nl, nv, 0.36), 8.0) * 0.02;
    // Crystals that happen to mirror the sun. They are fixed to the car, so they flash as it turns.
    let id = vec3u(vec3i(floor(q * 260.0)) + 4096);
    let r = hash3(id);
    let facet = normalize(vec3f(u2f(r), u2f(pcg(r)), u2f(pcg(r + 91u))) * 2.0 - 1.0 + base * 0.9);
    out += frame.sunLight * sun * smoothstep(0.988, 0.998, dot(facet, h)) * 1.4 * smoothstep(9.0, 3.0, distance(v.world, frame.camPos)) * thick;
  }
  if (soaked > 0.01) {
    // Its surface is water.
    let up = skyLight(reflect(-eye, n)) * open;
    out += up / PI * (0.02 + 0.98 * pow(1.0 - nv, 5.0)) * soaked;
    if (nl > 0.0) { out += frame.sunLight * sun * nl * min(ggxD(sat(dot(n, h)), 0.03) * ggxV(nl, nv, 0.03), 60.0) * 0.02 * soaked; }
  }
  out = throughAir(out, v.world);
  return Targets(vec4f(out, 1.0), motion(v.pos.xy, v.prev));
}
