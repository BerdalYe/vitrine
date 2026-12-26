#include "scene"
#include "swept"
// Snow: how it looks lying deep, packed by tyres, pushed into banks and blown over ice.
const HALF_WIDTH = 3.1;
const DEEP_SNOW = 0.3;

struct Look {
  albedo: vec3f,
  tilt: vec2f,       // how the surface normal leans, along world x and z
  rough: f32,
  hollow: f32,       // 1 open, 0 deep in a hollow
  ice: f32,
  loose: f32,        // untouched and fluffy: lets light through, sparkles
}

fn bump(x: f32, c: f32, w: f32) -> f32 { return exp(-sq((x - c) / w)); }
/// Same as roadProfile in road.ts.
fn roadProfile(d: f32, bank: f32) -> f32 {
  let u = abs(d);
  let deep = DEEP_SNOW * smoothstep(HALF_WIDTH - 0.1, HALF_WIDTH + 0.9, u);
  let ruts = -0.022 * (bump(u, 0.72, 0.26) + bump(u, 2.15, 0.3));
  let crown = 0.03 * (1.0 - u / HALF_WIDTH) * smoothstep(HALF_WIDTH, 0.0, u);
  let ridge = bank * 0.5 * smoothstep(HALF_WIDTH - 0.15, HALF_WIDTH + 0.75, u) * (1.0 - smoothstep(HALF_WIDTH + 0.85, HALF_WIDTH + 3.4, u));
  return deep + ruts + crown + ridge;
}
/// The same where the road runs over a frozen lake: wind leaves little snow on the ice beside it. As laneHeight in road.ts.
fn laneHeight(d: f32, bank: f32, lake: f32) -> f32 {
  return roadProfile(d, bank) - lake * (DEEP_SNOW - 0.05) * smoothstep(HALF_WIDTH - 0.1, HALF_WIDTH + 0.9, abs(d));
}
/// Where the plough has thrown its lumps, 0..1.
fn bankZone(d: f32, bank: f32) -> f32 {
  let u = abs(d);
  return sat(bank) * smoothstep(HALF_WIDTH - 0.25, HALF_WIDTH + 0.5, u) * (1.0 - smoothstep(HALF_WIDTH + 1.6, HALF_WIDTH + 4.2, u));
}
const LUMP_SIZE = 2.6;
const LUMP_HEIGHT = 0.4;
/// Distance from the middle measured along the slope, so that nothing on the bank looks stretched.
fn alongSlope(d: f32, bank: f32) -> f32 { return d + sign(d) * max(roadProfile(d, bank), 0.0) * 0.8; }

fn heightAt(p: vec2f) -> f32 {
  let q = clamp(p / STEP + GRID * 0.5, vec2f(0.0), vec2f(GRID - 1.01));
  let i = vec2i(q);
  let f = q - vec2f(i);
  let a = textureLoad(heightTex, i, 0).x;
  let b = textureLoad(heightTex, i + vec2i(1, 0), 0).x;
  let c = textureLoad(heightTex, i + vec2i(0, 1), 0).x;
  let d = textureLoad(heightTex, i + vec2i(1, 1), 0).x;
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

/// Slopes stored in a snow scan as the lean of its normal.
fn lean(t: vec4f) -> vec2f { return (t.xy * 2.0 - 1.0) * vec2f(1.0, -1.0); }

/// Soft snow that nobody has touched. `lake` thins it out over ice.
fn wildSnow(p: vec2f, lake: f32, dist: f32) -> Look {
  let a = textureSample(snowTex, sWrap, p / 2.7, SNOW_SOFT);
  let b = textureSample(snowTex, sWrap, vec2f(p.y - p.x * 0.3, -p.x - p.y * 0.3) / 0.83, SNOW_SOFT);
  let c = textureSample(snowTex, sWrap, p.yx / 13.0, SNOW_SOFT);
  let e = textureSample(snowTex, sWrap, p / 61.0, SNOW_LUMPS);
  var k: Look;
  k.tilt = lean(a) * 0.26 + lean(b).yx * vec2f(-1.0, 1.0) * 0.10 + lean(c).yx * 0.40 + lean(e) * 0.22;
  k.albedo = vec3f(0.885, 0.9, 0.925) * (0.97 + 0.05 * a.z);
  k.hollow = mix(1.0, a.w, 0.7);
  k.rough = 0.62;
  k.loose = 1.0;
  k.ice = 0.0;
  if (lake > 0.0) {
    let w = textureSample(snowTex, sWrap, streak(p), SNOW_SOFT).z;
    let v = textureSample(snowTex, sWrap, p / 7.3, SNOW_LUMPS).z;
    let bare = swept(lake, w, v, a.z);
    let g = textureSample(snowTex, sWrap, p / 1.9, SNOW_GRIT);
    var crack = smoothstep(0.045, 0.0, abs(textureSample(snowTex, sWrap, p / 23.0, SNOW_LUMPS).z - 0.5)) * 0.6
      + smoothstep(0.03, 0.0, abs(textureSample(snowTex, sWrap, p.yx / 9.0, SNOW_SOFT).z - 0.55)) * 0.35;
    // The ice is half a metre thick and clear: a crack goes down into it as a pale sheet, and slides under the eye.
    if (bare > 0.02 && dist < 40.0) {
      let d = normalize(vec3f(p.x, 0.0, p.y) - frame.camPos);
      let slip = d.xz / 1.31 / sqrt(max(1.0 - dot(d.xz, d.xz) / 1.72, 0.05));
      let lod = log2(max(dist * frame.pixel * 1024.0 / 9.0, 1.0));
      for (var i = 1; i <= 5; i++) {
        let deep = f32(i) * 0.055;
        let u = p + slip * deep;
        let w0 = smoothstep(0.05, 0.0, abs(textureSampleLevel(snowTex, sWrap, u / 23.0, SNOW_LUMPS, lod).z - 0.5)) * 0.6
          + smoothstep(0.035, 0.0, abs(textureSampleLevel(snowTex, sWrap, u.yx / 9.0, SNOW_SOFT, lod).z - 0.55)) * 0.35;
        crack = max(crack, w0 * (0.75 - 0.12 * f32(i)) * smoothstep(40.0, 25.0, dist));
      }
    }
    let ice = mix(vec3f(0.018, 0.05, 0.066), vec3f(0.42, 0.52, 0.56), sat(crack + g.z * 0.10));
    k.albedo = mix(k.albedo, ice, bare * 0.92);
    k.tilt = mix(k.tilt, lean(g) * 0.05, bare);
    k.rough = mix(k.rough, 0.13 + 0.2 * g.z, bare);
    k.ice = bare;
    k.loose = 1.0 - bare;
    k.hollow = mix(k.hollow, 1.0, bare);
  }
  return k;
}

fn blendLooks(a: Look, b: Look, t: f32) -> Look {
  return Look(mix(a.albedo, b.albedo, t), mix(a.tilt, b.tilt, t), mix(a.rough, b.rough, t), mix(a.hollow, b.hollow, t), mix(a.ice, b.ice, t), mix(a.loose, b.loose, t));
}

/// True in a yard. It has no across and along: `d` is nought all over it.
var<private> inYard: bool = false;
/// How much further across its road a place really lies than `d` says: where the corner between two roads is rounded off, `d`
/// tells how far the edge is, and stays nought over a wide patch.
var<private> aside: f32 = 0.0;
/// Which ways the pattern of packed snow runs over the ground.
var<private> grain: vec4f = vec4f(1.0, 0.0, 0.0, 1.0);
/// Where packed snow takes its pattern from: across and along a road, east and south in a yard.
fn packedAt(p: vec2f, s: f32, d: f32) -> vec2f { return select(vec2f(d + aside, s), p, inYard); }
/// The ploughed road. `right` and `ahead` are its directions on the ground; `s` metres along it, `d` across it.
fn roadSnow(p: vec2f, s: f32, d: f32, bank: f32, right: vec2f, ahead: vec2f) -> Look {
  let u = abs(d);
  let q = packedAt(p, s, d);
  // Wide and calm: far longer than wide on a road, the same both ways in a yard.
  let slow = textureSample(snowTex, sWrap, select(vec2f(q.x * 0.012, q.y / 47.0), q / 47.0, inYard) + vec2f(0.3, 0.0), SNOW_SOFT).z - 0.5;
  let mid = textureSample(snowTex, sWrap, select(vec2f(q.x / 9.0, q.y / 17.0), q / 13.0, inYard), SNOW_LUMPS);
  let e = alongSlope(d, bank);
  let lump = textureSample(snowTex, sWrap, vec2f(e, s) / LUMP_SIZE, SNOW_SOFT);
  let on = 1.0 - smoothstep(HALF_WIDTH - 0.4, HALF_WIDTH + 0.25, u + (lump.z - 0.5) * 0.7);
  // Road and roadside meet in a narrow strip only. Everywhere else one of them counts for nothing and is left out.
  var k: Look;
  var tilt = vec2f(0.0);
  var c = vec3f(0.0);
  var hollow = 0.0;
  var rough = 0.0;
  var ice = 0.0;
  var loose = 0.0;
  if (on > 0.0) {
    let pack = textureSample(snowTex, sWrap, q / 2.15, SNOW_PACKED);
    let pack2 = textureSample(snowTex, sWrap, vec2f(q.x * 1.1 + 0.37, q.y * 0.52) / 0.94, SNOW_PACKED);
    let grit = textureSample(snowTex, sWrap, q / 0.77, SNOW_GRIT);
    let chunk = textureSample(snowTex, sWrap, q.yx / 0.92, SNOW_LUMPS);
    // Wheels do not follow exact lines.
    let w = d + slow * 0.55 + (mid.z - 0.5) * 0.16;
    let v = abs(w);
    // Each pair of ruts comes and goes along the road.
    let some = textureSample(snowTex, sWrap, vec2f(d * 0.05 + 0.71, s / 83.0), SNOW_LUMPS).z;
    let other = textureSample(snowTex, sWrap, vec2f(d * 0.04 + 0.19, s / 61.0), SNOW_LUMPS).z;
    let track = sat(bump(v, 0.72, 0.36) * smoothstep(0.2, 0.62, some) + bump(v, 2.12, 0.42) * smoothstep(0.25, 0.7, other));
    let wear = sat(track * 1.05 + (mid.z - 0.5) * 1.1 - 0.05);
    ice = on * smoothstep(0.62, 1.05, wear + slow * 1.3 + (pack.z - 0.5) * 0.35);
    loose = on * (1.0 - smoothstep(0.1, 0.6, wear)) * smoothstep(0.35, 0.65, chunk.z + (mid.z - 0.5) * 0.5);

    // Packed snow: a little grey, with polished, darker wheel tracks and light crumbs between them.
    c = mix(vec3f(0.80, 0.82, 0.85), vec3f(0.60, 0.625, 0.66), wear);
    c *= 0.90 + 0.16 * pack.z + 0.05 * (grit.z - 0.5);
    c = mix(c, vec3f(0.33, 0.375, 0.41), ice * 0.8);
    let dirt = smoothstep(0.72, 0.95, grit.z) * wear * 0.35;
    c = mix(c, vec3f(0.30, 0.27, 0.24), dirt);
    c = mix(c, vec3f(0.88, 0.9, 0.93), loose * 0.85);
    // (across, along) to world
    var t = lean(pack) * mix(0.55, 0.2, ice) + lean(pack2) * mix(0.34, 0.12, ice) + lean(grit) * mix(0.24, 0.06, ice);
    t += lean(chunk).yx * vec2f(1.0, 1.0) * loose * 0.8;
    tilt = grain.xy * t.x + grain.zw * t.y;
    hollow = mix(pack.w * grit.w, 1.0, 0.25);
    rough = mix(0.5, 0.17 + 0.18 * grit.z, ice);
  }

  // The bank: lumps the plough has thrown up, then smooth deep snow.
  let off = 1.0 - on;
  let zone = bankZone(d, bank);
  var side: Look;
  if (off > 0.0) {
    let wild = wildSnow(p, 0.0, 0.0);
    let clod = textureSample(snowTex, sWrap, vec2f(s, -e) / 0.97 + 0.31, SNOW_SOFT);
    let crumb = textureSample(snowTex, sWrap, vec2f(e, s) / 0.61, SNOW_GRIT);
    let bt = lean(lump) * 0.75 + lean(clod).yx * vec2f(-1.0, 1.0) * 0.5 + lean(crumb) * 0.34;
    let bankTilt = right * bt.x + ahead * bt.y;
    let bankColor = vec3f(0.86, 0.88, 0.915) * (0.87 + 0.10 * lump.z + 0.07 * crumb.z);
    side.albedo = mix(wild.albedo, bankColor, zone);
    side.tilt = mix(wild.tilt, bankTilt, zone);
    side.hollow = mix(wild.hollow, lump.w * mix(clod.w, 1.0, 0.3), zone);
  }
  k.albedo = mix(c, side.albedo, off);
  k.tilt = mix(tilt, side.tilt, off);
  k.hollow = mix(hollow, side.hollow, off);
  k.rough = mix(rough, 0.62, off);
  k.ice = ice * on;
  k.loose = mix(loose * 0.6, mix(1.0, 0.75, zone), off);
  return k;
}

/// Tiny mirrors: crystals that happen to face halfway between the eye and the sun.
fn glints(p: vec2f, h: vec3f, foot: f32) -> f32 {
  let level = max(log2(foot / 0.006), 0.0);
  var sum = 0.0;
  for (var i = 0; i < 2; i++) {
    let l = floor(level) + f32(i);
    let size = 0.011 * exp2(l);
    let q = p / size;
    let id = vec2i(floor(q));
    let r = hash3(vec3u(bitcast<vec2u>(id), u32(l) + 11u));
    let r1 = u2f(r);
    let r2 = u2f(pcg(r));
    let r3 = u2f(pcg(r + 91u));
    let around = 6.28318 * r1;
    let flat = sqrt(1.0 - r2 * 0.92);
    let g = vec3f(cos(around) * sqrt(max(0.0, 1.0 - flat * flat)), flat, sin(around) * sqrt(max(0.0, 1.0 - flat * flat)));
    let o = fract(q) - 0.5 - (vec2f(r3, fract(r3 * 17.3)) - 0.5) * 0.5;
    let spot = smoothstep(0.30, 0.12, length(o));
    let on = smoothstep(0.9965, 0.9995, dot(g, h));
    let w = select(1.0 - fract(level), fract(level), i == 1);
    sum += spot * on * w;
  }
  return sum;
}

/// How strongly the last spot handed to `lightSnow` mirrors what stands around it.
var<private> gleam: f32 = 0.0;

/// Light coming back from snow or ice at `p` towards the eye.
fn lightSnow(k: Look, p: vec3f, n: vec3f, up: vec3f, open: f32, sun: f32, foot: f32) -> vec3f {
  let v = normalize(frame.camPos - p);
  let l = frame.sunDir;
  let nl = dot(n, l);
  let nv = max(dot(n, v), 0.04);
  let hollow = k.hollow * mix(k.hollow, 1.0, 0.4);
  // Light wanders inside loose snow, so its shaded side never goes hard; red travels farthest.
  let wrap = vec3f(0.30, 0.24, 0.19) * k.loose * 0.8 + 0.04;
  let soft = pow(sat3((nl + wrap) / (1.0 + wrap)), vec3f(1.25));
  // Snow throws light forward: brighter looking towards a low sun.
  let c = sat(-dot(v, l));
  let ahead = 1.0 + 0.55 * k.loose * c * c * c * c * (1.0 - nv);
  let e = frame.sunLight * sun;
  var out = k.albedo * e * soft * ahead * mix(1.0, hollow, 0.35);

  let contact = carShade(p);
  // Under trees only part of the sky is seen, and what arrives has bounced around under them.
  let sky = skyLight(n) * open * contact + groundLight(n);
  // Neighbouring slopes that face the sun fill the shade with warm light.
  let warm = frame.bounce * 0.10 * open * (1.0 - 0.4 * sun);
  out += k.albedo * (sky * hollow + warm * hollow * contact);
  var beam = vec3f(0.0);
  if (frame.lampsOn > 0.0) { beam = headLight(p, n); }
  var lamps = beam;
  if (frame.street.w > 0.0) { lamps += streetLight(p, n) * contact; }
  out += k.albedo * lamps * mix(1.0, hollow, 0.5);
  out /= PI;
  // Ice draws every lamp out into a long bright streak towards the eye.
  if (k.ice > 0.02) {
    let a2 = max(sq(k.rough), 0.004);
    for (var i = 0; i < i32(frame.street.w); i++) {
      let to = frame.heads[i].xyz - p;
      let r2 = dot(to, to);
      if (r2 > 3600.0) { continue; }
      let s = to / sqrt(r2);
      let ns = dot(n, s);
      if (ns <= 0.0) { continue; }
      let hs = normalize(v + s);
      let shine = min(ggxD(sat(dot(n, hs)), a2) * ggxV(ns, nv, a2), 40.0) * schlick(vec3f(0.03), sat(dot(v, hs))).x;
      out += frame.street.rgb * frame.heads[i].w * lampShape(s.y) * sq(1.0 - r2 / 3600.0) / r2 * ns * shine * k.ice * contact;
    }
  }
  // Crystals that face the car throw its light straight back: snow glitters in the beam.
  if (foot < 0.03 && k.loose > 0.0 && beam.x > 0.0) {
    out += beam * glints(p.xz, normalize(v + normalize(frame.lampA.xyz - p)), foot) * 1.6 * k.loose * smoothstep(0.03, 0.012, foot);
  }

  // Shine: faint on snow, strong on ice.
  let h = normalize(v + l);
  let a = k.rough * k.rough;
  let f0 = mix(0.018, 0.03, k.ice);
  let fres = f0 + (1.0 - f0) * pow(1.0 - nv, 5.0) * mix(0.18, 1.0, k.ice);
  if (nl > 0.0) {
    let spec = ggxD(sat(dot(n, h)), a) * ggxV(nl, nv, a) * nl * schlick(vec3f(f0), sat(dot(v, h))).x;
    out += e * min(spec, 24.0) * mix(0.6, 1.0, k.ice);
    if (foot < 0.03 && k.loose > 0.0) {
      out += e * glints(p.xz, h, foot) * 2.2 * k.loose * smoothstep(0.03, 0.012, foot) * sat(nl * 6.0);
    }
  }
  var r = reflect(-v, n);
  r.y = abs(r.y) + 0.01;
#if CUBE
  let mirror = skyDull(normalize(r)) * open;
#else
  let mirror = mix(skyDull(normalize(r)) * open, textureSampleLevel(envCube, sWrap, r, k.rough * 7.0).rgb, 0.8 * k.ice);
#endif
  out += mirror * fres * hollow * contact * mix(0.7, 1.0, k.ice);
  gleam = fres * hollow * contact * 0.8 * k.ice;
  return out;
}
