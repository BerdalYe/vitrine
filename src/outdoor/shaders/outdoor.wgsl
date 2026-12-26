#include "bsdf"
// What every outdoor shader shares: the view, sky, sun, haze, lamps. Metres, y up.
struct Frame {
  viewProj: mat4x4f,             // with sub-pixel jitter
  viewProjClean: mat4x4f,
  prevViewProj: mat4x4f,
  cascades: array<mat4x4f, 3>,   // world to sun shadow maps
  carInverse: mat4x4f,           // world to car
  camPos: vec3f, time: f32,
  camRight: vec3f, tanX: f32,
  camUp: vec3f, tanY: f32,
  camFwd: vec3f, near: f32,
  res: vec4f,                    // render width, height, 1/width, 1/height
  jitter: vec2f, shift: vec2f,   // NDC
  frame: u32, kind: u32, nearTrees: f32, pixel: f32,   // kind: 0 screen, 1 shadow, 2 reflection; pixel: angle
  sunDir: vec3f, sunSize: f32,   // towards the sun; radius in radians
  sunLight: vec3f, snowing: f32,
  sky: vec4f,                    // northern lights, stars, how full the moon is while it stands in for the sun
  haze: vec4f,                   // density at base height, falloff per metre, base height, forward scattering
  hazeSun: vec4f,                // sun's share in the haze (rgb), 1 when shafts are drawn separately
  sh: array<vec4f, 9>,           // light from the sky by direction
  bounce: vec3f, lampsOn: f32,   // light thrown back up by the snow
  lampA: vec4f, lampB: vec4f,    // two lamp positions
  lampDir: vec4f, lampUp: vec4f,
  lampColor: vec4f,              // low beam strength in w
  cascadeInfo: array<vec4f, 3>,  // metres across, metres deep, metres high, on
  car: vec4f,                    // position, speed
  forest: vec4f,                 // where single trees give way to strips of forest: start, end; 1 when the lens is in the car; 1 when the lake has a mirrored picture
  street: vec4f,                 // colour of the street lamps, how many stand near
  heads: array<vec4f, 8>,        // the nearest of them: place, strength
  night: vec4f,                  // how much light the air scatters, 1 when the car's lamps throw shadows, 1 when clouds stay thick close to the lens, how much snow creeps over the ground
  pool: vec4f,                   // street light on the ground at the car
  beams: array<mat4x4f, 2>,      // world to what each of the car's lamps sees
  wind: vec4f,                   // x, z, speed; how far it has carried the air, metres
}

@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var sClamp: sampler;
@group(0) @binding(2) var sWrap: sampler;
@group(0) @binding(3) var sShadow: sampler_comparison;
@group(0) @binding(4) var skySmooth: texture_2d<f32>;
@group(0) @binding(5) var skyDetail: texture_2d<f32>;
@group(0) @binding(6) var shadowMap: texture_depth_2d_array;
@group(0) @binding(7) var landTex: texture_2d<f32>;    // slopes, road distance, open sky (+1 on the lake)
@group(0) @binding(8) var sunTex: texture_2d<f32>;     // height of the edge of shade, distance to what throws it
@group(0) @binding(9) var heightTex: texture_2d<f32>;
@group(0) @binding(10) var envCube: texture_cube<f32>;
@group(0) @binding(11) var snowTex: texture_2d_array<f32>;  // slopes, height, hollows: soft, packed, lumps, grit

// As in land.ts: samples along one side, and metres from one to the next.
const GRID = 1280.0;
const STEP = 2.5;
const LAND = GRID * STEP;
const SNOW_SOFT = 0;
const SNOW_PACKED = 1;
const SNOW_LUMPS = 2;
const SNOW_GRIT = 3;

/// Unnormalised view ray with unit depth along the camera axis, for a [0,1] screen position.
fn viewRay(uv: vec2f) -> vec3f {
  let ndc = vec2f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0) - frame.shift;
  return frame.camFwd + frame.camRight * (ndc.x * frame.tanX) + frame.camUp * (ndc.y * frame.tanY);
}
/// The dot of the full picture that belongs to a place on the screen. The middle of a dot in a picture half as wide lies right on the
/// border between two of them: without a nudge rounding takes now this one, now that one, and the ground gets stripes.
fn dotAt(uv: vec2f) -> vec2i { return vec2i(uv * frame.res.xy - 0.25); }
fn unjitter(uv: vec2f) -> vec2f { return uv - frame.jitter * vec2f(0.5, -0.5); }
fn linearDepth(z: f32) -> f32 { return frame.near / max(z, 1e-7); }
/// How far a point has moved on screen since the last frame, given its clip position then.
fn motion(pixel: vec2f, prev: vec4f) -> vec2f {
  let q = prev.xy / prev.w;
  return unjitter(pixel * frame.res.zw) - vec2f(q.x * 0.5 + 0.5, 0.5 - q.y * 0.5);
}

// ---- Sky -----------------------------------------------------------------------------------------
fn skyUv(d: vec3f) -> vec2f {
  return vec2f(atan2(d.z, d.x) / (2.0 * PI), pow(asin(sat(d.y)) / (0.5 * PI), 0.66667));
}
/// The sky without its fine detail. Good enough for haze and dull reflections.
fn skyDull(d: vec3f) -> vec3f {
  let uv = skyUv(d);
  return textureSampleLevel(skySmooth, sWrap, vec2f(uv.x, clamp(uv.y, 0.5 / 64.0, 63.5 / 64.0)), 0.0).rgb;
}
/// The sky with its clouds. Alpha: how much is seen of what lies behind them.
fn skySharp(d: vec3f) -> vec4f {
  let uv = skyUv(d);
  let edge = 0.5 / f32(textureDimensions(skyDetail).y);
  return textureSampleLevel(skyDetail, sWrap, vec2f(uv.x, clamp(uv.y, edge, 1.0 - edge)), 0.0);
}
/// Light arriving from the whole sky on a surface facing `n`, plus what the snow throws back up.
fn skyLight(n: vec3f) -> vec3f {
  let d = n;
  var e = frame.sh[0].rgb * 0.282095;
  e += 0.488603 * (frame.sh[1].rgb * d.y + frame.sh[2].rgb * d.z + frame.sh[3].rgb * d.x);
  e += 1.092548 * (frame.sh[4].rgb * d.x * d.y + frame.sh[5].rgb * d.y * d.z + frame.sh[7].rgb * d.x * d.z);
  e += frame.sh[6].rgb * 0.315392 * (3.0 * d.z * d.z - 1.0) + frame.sh[8].rgb * 0.546274 * (d.x * d.x - d.y * d.y);
  return max(e, vec3f(0.0));
}
fn groundLight(n: vec3f) -> vec3f { return frame.bounce * (0.5 - 0.5 * n.y); }

// ---- Haze ----------------------------------------------------------------------------------------
fn hazeDepth(origin: vec3f, d: vec3f, dist: f32) -> f32 {
  let k = d.y * frame.haze.y * dist;
  let along = select((1.0 - exp(-k)) / k, 1.0 - 0.5 * k, abs(k) < 1e-3);
  return frame.haze.x * exp(-frame.haze.y * (origin.y - frame.haze.z)) * dist * along;
}
/// Light from the haze itself towards the eye when looking along `d`, for an endless depth.
fn hazeColor(d: vec3f) -> vec3f {
  let low = normalize(vec3f(d.x, max(d.y, 0.0) * 0.6 + 0.09, d.z));
  return skyDull(low);
}
fn hazeGlow(d: vec3f) -> vec3f {
  let c = dot(d, frame.sunDir);
  return frame.hazeSun.rgb * (phaseHG(c, frame.haze.w) + 0.35 * phaseHG(c, 0.3));
}
/// Puts air between the eye and a surface.
fn throughAir(c: vec3f, p: vec3f) -> vec3f {
  let v = p - frame.camPos;
  let dist = length(v);
  let d = v / max(dist, 1e-3);
  let t = exp(-hazeDepth(frame.camPos, d, dist));
  if (t > 0.9985) { return c; }                    // close by there is nothing to see of it
  // Air close by is lit from all around, far air melts into the sky behind it.
  let around = (skyLight(vec3f(0.0, 1.0, 0.0)) + skyLight(d)) * 0.159;
  let air = mix(around, hazeColor(d), 1.0 - 0.75 * exp(-dist / 700.0));
  return c * t + (air + hazeGlow(d) * (1.0 - frame.hazeSun.w)) * (1.0 - t);
}

// ---- Sun and shade -------------------------------------------------------------------------------
fn landUv(p: vec2f) -> vec2f { return p / LAND + 0.5 + 0.5 / GRID; }

/// Shade of far hills and forest, read from a map of the whole valley.
fn sunFar(p: vec3f) -> f32 {
  let s = textureSampleLevel(sunTex, sClamp, landUv(p.xz), 0.0).xy;
  let soft = 0.5 + s.y * 0.016;
  return smoothstep(-soft, soft, p.y - s.x);
}
fn inCascade(i: u32, p: vec3f) -> vec4f {
  let q = frame.cascades[i] * vec4f(p, 1.0);
  let uv = vec2f(q.x * 0.5 + 0.5, 0.5 - q.y * 0.5);
  let edge = max(abs(q.x), abs(q.y));
  return vec4f(uv, q.z, select(0.0, 1.0 - smoothstep(0.86, 0.97, edge), frame.cascadeInfo[i].w > 0.0 && q.z < 1.0));
}
fn shadeIn(i: u32, q: vec3f, noise: f32, softest: f32) -> f32 {
  let size = frame.cascadeInfo[i];
  let texel = 1.0 / f32(textureDimensions(shadowMap).x);
  let scale = vec2f(1.0 / size.x, 1.0 / size.z);
  let turn = noise * 6.28318;
  // How far off is whatever is in the way? The farther, the wider the blur.
  var away = 0.0;
  var hits = 0.0;
  let reach = min(softest, 1.1);
  let dim = vec2f(textureDimensions(shadowMap));
  for (var k = 0u; k < 4u; k++) {
    let o = vogel(f32(k), 4.0, turn) * reach * scale;
    let z = textureLoad(shadowMap, vec2i(clamp(q.xy + o, vec2f(0.0), vec2f(0.9999)) * dim), i, 0);
    if (z < q.z) { away += (q.z - z) * size.y; hits += 1.0; }
  }
  if (hits == 0.0) { return 1.0; }
  let blur = max(away / hits * frame.sunSize * 2.0, texel * size.x * 0.75);
  var lit = 0.0;
  for (var k = 0u; k < u32($TAPS); k++) {
    let o = vogel(f32(k), f32($TAPS), turn + 1.7) * min(blur, reach) * scale;
    lit += textureSampleCompareLevel(shadowMap, sShadow, q.xy + o, i, q.z);
  }
  return lit / f32($TAPS);
}
/// Share of the sun seen from a point; `n` is the surface facing, `noise` a random number per pixel.
fn sunSeen(p: vec3f, n: vec3f, noise: f32) -> f32 {
  let s = textureSampleLevel(sunTex, sClamp, landUv(p.xz), 0.0).xy;
  let soft = 0.5 + s.y * 0.016;
  let far = smoothstep(-soft, soft, p.y - s.x);
  // Hills stand outside the shadow maps, so they come from the far map even up close.
  let hill = mix(1.0, far, smoothstep(170.0, 230.0, s.y));
  if (hill <= 0.0 || frame.sunLight.x <= 0.0) { return 0.0; }
#if SHADOWS
  let cell = 1.0 / f32(textureDimensions(shadowMap).x);
  // The first map holds only the car; trees come from the two wider ones, then from the far map.
  var car = 1.0;
  let b0 = frame.cascadeInfo[0].x * cell;
  let q0 = inCascade(0u, p + n * b0 * 1.5 + frame.sunDir * (0.01 + b0));
  if (q0.w > 0.0) { car = mix(1.0, shadeIn(0u, q0.xyz, noise, 0.06), q0.w); }
  if (car <= 0.0) { return 0.0; }
  var trees = far;
  let b1 = frame.cascadeInfo[1].x * cell;
  let q1 = inCascade(1u, p + n * b1 * 1.5 + frame.sunDir * (0.05 + b1));
  if (q1.w < 1.0) {
    let b2 = frame.cascadeInfo[2].x * cell;
    let q2 = inCascade(2u, p + n * b2 * 1.5 + frame.sunDir * (0.1 + b2));
    if (q2.w > 0.0) { trees = mix(far, shadeIn(2u, q2.xyz, noise, 1.4), q2.w); }
  }
  if (q1.w > 0.0) { trees = mix(trees, shadeIn(1u, q1.xyz, noise, 0.9), q1.w); }
  return trees * car * hill;
#else
  return far * hill;
#endif
}

// ---- Lamps ---------------------------------------------------------------------------------------
/// Set by whoever knows of small things right at a spot that keep the car's lamps from it.
var<private> lampShown: f32 = 1.0;
/// In thin air nobody sees how soft a shadow's edge is.
var<private> roughly: bool = false;

/// Whether the car's lamp `i` reaches a point, from its own picture of what stands in front of it.
fn beamSeen(i: u32, p: vec3f) -> f32 {
#if SHADOWS
  let q = frame.beams[i] * vec4f(p, 1.0);
  if (q.w < 0.4) { return 1.0; }
  let uv = vec2f(q.x, -q.y) / q.w * 0.5 + 0.5;
  if (any(uv < vec2f(0.002)) || any(uv > vec2f(0.998))) { return 1.0; }
  // Depth is packed towards the lamp: allow for a hand's width where the point is.
  let z = q.z / q.w - (0.05 + q.w * 0.004) * 0.35 / (q.w * q.w);
  if (roughly) { return textureSampleCompareLevel(shadowMap, sShadow, uv, i + 3u, z); }
  let o = 0.9 / f32(textureDimensions(shadowMap).x) + 0.0002;
  return 0.25 * (textureSampleCompareLevel(shadowMap, sShadow, uv + vec2f(o, o * 0.5), i + 3u, z) + textureSampleCompareLevel(shadowMap, sShadow, uv + vec2f(-o * 0.5, o), i + 3u, z)
    + textureSampleCompareLevel(shadowMap, sShadow, uv - vec2f(o, o * 0.5), i + 3u, z) + textureSampleCompareLevel(shadowMap, sShadow, uv + vec2f(o * 0.5, -o), i + 3u, z));
#else
  return 1.0;
#endif
}
/// How strongly a street lamp shines at an angle: `down` is 1 straight below it, 0 level with it.
fn lampShape(down: f32) -> f32 { return smoothstep(0.03, 0.34, down) * (1.5 - 0.5 * sat((down - 0.34) / 0.5)); }

/// Share of a ray from `p` towards a lamp that misses the car: two boxes, body and roof, with soft edges.
/// `a` is that spot as the car sees it.
fn pastCar(a: vec3f, lamp: vec3f) -> f32 {
  let d = (frame.carInverse * vec4f(lamp, 1.0)).xyz - a;
  var open = 1.0;
  for (var i = 0; i < 2; i++) {
    let lo = select(vec3f(-0.84, 0.16, -1.95), vec3f(-0.62, 0.80, -0.75), i == 1);
    let hi = select(vec3f(0.84, 0.86, 1.90), vec3f(0.62, 1.34, 1.62), i == 1);
    let t0 = (lo - a) / d;
    let t1 = (hi - a) / d;
    let near = max(max(min(t0.x, t1.x), min(t0.y, t1.y)), max(min(t0.z, t1.z), 0.0));
    let far = min(min(max(t0.x, t1.x), max(t0.y, t1.y)), max(t0.z, t1.z));
    // Longer ways through the box count as deeper shade, which softens the outline with distance.
    let deep = (far - near) * length(d);
    open *= 1.0 - smoothstep(0.0, 0.10 + 0.22 * near * length(d), deep);
  }
  return open;
}
/// Light from the street lamps near by.
fn streetLight(p: vec3f, n: vec3f) -> vec3f {
  let count = i32(frame.street.w);
  let round = dot(n, n) < 0.5;
  let a = (frame.carInverse * vec4f(p, 1.0)).xyz;
  let byCar = dot(a, a) <= 150.0;
  var e = 0.0;
  for (var i = 0; i < count; i++) {
    let v = p - frame.heads[i].xyz;
    let r2 = dot(v, v);
    if (r2 > 3600.0) { continue; }
    let d = v / sqrt(r2);
    let nl = select(sat(-dot(n, d) * 0.92 + 0.08), 0.32, round);
    let k = lampShape(-d.y) * nl;
    if (k <= 0.0) { continue; }
    var got = k * frame.heads[i].w * sq(1.0 - r2 / 3600.0) / (r2 + 0.6);
    if (byCar) { got *= pastCar(a, frame.heads[i].xyz); }
    e += got;
  }
  return frame.street.rgb * e;
}
/// Light from all lamps on a surface at `p`, before its own colour. `n` zero means: in all directions (spray).
fn lampLight(p: vec3f, n: vec3f) -> vec3f {
  var e = vec3f(0.0);
  if (frame.lampsOn > 0.0) { e = headLight(p, n); }
  if (frame.street.w > 0.0) { e += streetLight(p, n); }
  if (frame.pool.w > 0.0) { e += tailLight(p, n); }
  return e;
}
/// The pool of light on the snow under a lamp shines back up. Without it the lamp's own arm, which the lamp does not reach, is
/// as bright as the air behind it and cannot be seen.
fn fromLitSnow(p: vec3f, n: vec3f) -> vec3f {
  var e = 0.0;
  for (var i = 0; i < i32(frame.street.w); i++) {
    let v = p - frame.heads[i].xyz;
    let far = dot(v.xz, v.xz);
    if (far < 400.0 && abs(v.y) < 12.0) { e += frame.heads[i].w * exp(-far / 90.0); }
  }
  // Nine tenths of what falls on it, about half as much as right under the lamp, from two thirds of the lower half of the world.
  return frame.street.rgb * e * 0.005 * (0.5 - 0.5 * n.y);
}
/// The red that tail and brake lamps throw behind the car.
fn tailLight(p: vec3f, n: vec3f) -> vec3f {
  let v = (frame.carInverse * vec4f(p, 1.0)).xyz - vec3f(0.0, 0.66, 1.98);
  let r2 = dot(v, v);
  if (v.z <= 0.0 || r2 > 144.0) { return vec3f(0.0); }
  // Two lamps far apart make one wide source.
  let d = v / sqrt(r2);
  let nl = select(sat(-dot((frame.carInverse * vec4f(n, 0.0)).xyz, d) * 0.9 + 0.1), 0.32, dot(n, n) < 0.5);
  return vec3f(1.0, 0.055, 0.018) * frame.pool.w * nl * smoothstep(0.0, 0.5, d.z) * sq(1.0 - r2 / 144.0) / (r2 + 0.9);
}
/// Light from the car's own lamps.
fn headLight(p: vec3f, n: vec3f) -> vec3f {
  let right = cross(frame.lampDir.xyz, frame.lampUp.xyz);
  var e = 0.0;
  for (var i = 0; i < 2; i++) {
    let v = p - select(frame.lampA.xyz, frame.lampB.xyz, i == 1);
    let r2 = dot(v, v) + 0.05;
    let d = v / sqrt(r2);
    let f = dot(d, frame.lampDir.xyz);
    if (f <= 0.05) { continue; }
    let x = dot(d, right) / f;
    let y = dot(d, frame.lampUp.xyz) / f;
    // Dipped beam: wide, with a soft upper edge. Driving lamps: a narrow bright core.
    let wide = (exp(-sq(x / 0.42)) + 0.16 * exp(-sq(x / 0.95))) * smoothstep(0.035, -0.06, y) * exp(-sq(min(y + 0.05, 0.0) / 0.24));
    let core = exp(-(sq(x / 0.17) + sq((y + 0.012) / 0.075)));
    // High beam, and the little that strays everywhere and shows the trees.
    let high = frame.lampColor.w * (exp(-(sq(x / 0.30) + sq((y - 0.03) / 0.15))) * 1.7 + 0.05 * exp(-(sq(x / 1.2) + sq((y - 0.1) / 0.6))));
    let nl = select(sat(-dot(n, d)), 0.35, dot(n, n) < 0.5);
    // Ribs in the glass of the lamp gather the light into soft bands and streaks, each lamp its own.
    var web = 1.0;
    if (!roughly) {
      let g = f32(i) * 2.4;
      let bent = x + 0.035 * sin(y * 52.0 + g);
      web += 0.30 * sin(bent * 27.0 + g + 1.6 * sin(y * 19.0 + 1.0)) * sin(bent * 11.0 + 0.7 - g) + 0.18 * sin(y * 74.0 + 2.2 * sin(bent * 9.0 + g));
    }
    let k = (wide * 0.5 * web + core * 2.4 * (0.6 + 0.4 * web) + high) * nl / r2 * select(frame.lampA.w, frame.lampB.w, i == 1);
    if (k < 1e-6) { continue; }
    e += k * select(1.0, beamSeen(u32(i), p), frame.night.y > 0.0);
  }
  return frame.lampColor.rgb * e * frame.lampsOn * lampShown;
}

/// How open the sky is right next to the car, for things on the ground.
fn carShade(p: vec3f) -> f32 {
  let q = (frame.carInverse * vec4f(p, 1.0)).xyz;
  if (abs(q.x) > 3.0 || abs(q.z) > 4.5 || abs(q.y) > 2.0) { return 1.0; }
  let d = length(max(abs(q.xz) - vec2f(0.60, 1.62), vec2f(0.0)));
  let under = exp(-d * 2.6) * sat(1.15 - q.y);
  let w = abs(q.xz) - vec2f(0.72, 1.24);
  let tyre = exp(-dot(w, w) * 22.0) * sat(1.0 - q.y * 2.0);
  return (1.0 - 0.88 * under) * (1.0 - 0.6 * tyre);
}

/// Whether something flat, `reach` metres to every side of `p` and `deep` towards the eye, lies beside the picture, so that
/// nobody has to know how it is lit.
fn beside(p: vec3f, reach: f32, deep: f32) -> bool {
  let m = frame.viewProjClean;
  let a = m * vec4f(p, 1.0);
  let out = reach * vec2f(length(vec3f(m[0].x, m[1].x, m[2].x)), length(vec3f(m[0].y, m[1].y, m[2].y)));
  return any(abs(a.xy) - out > vec2f(a.w + deep));
}

/// Whether a point lies inside the closed cabin, while the lens does too.
fn indoors(p: vec3f) -> bool {
  if (frame.forest.z < 0.5) { return false; }
  let q = (frame.carInverse * vec4f(p, 1.0)).xyz;
  return abs(q.x) < 0.74 && q.y > 0.3 && q.y < 1.31 && q.z < 1.7 && dot(vec2f(0.846, -0.533), q.yz - vec2f(0.895, -0.862)) < 0.02;
}
