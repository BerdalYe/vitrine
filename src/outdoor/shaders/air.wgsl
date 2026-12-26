#include "scene"
// Half-size picture of everything that lies between things: sun shafts in the haze, what ice mirrors, and the
// shade in corners. Colour is added to the picture; alpha is how much of the picture stays.
struct FsIn { @builtin(position) pos: vec4f, @location(0) uv: vec2f }
@group(1) @binding(0) var depthTex: texture_depth_2d;
@group(1) @binding(1) var colorTex: texture_2d<f32>;   // alpha: 1 minus how strongly this spot mirrors
#if LAKE
@group(1) @binding(2) var lakeTex: texture_2d<f32>;    // the world as seen from below the ice
@group(1) @binding(3) var lakeDepth: texture_depth_2d;
#endif
#if MIST
struct Mist { drift: vec2f, much: f32, high: f32 }     // metres the wind has carried it; thickness at the ground, per metre; height
@group(1) @binding(4) var<uniform> mist: Mist;
@group(1) @binding(5) var eddies: texture_3d<f32>;
@group(1) @binding(6) var around: sampler;
#endif
@vertex fn vs(@builtin(vertex_index) i: u32) -> FsIn {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return FsIn(vec4f(p * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0), p);
}

/// Place of a pixel relative to the eye.
fn placeAt(q: vec2i) -> vec3f {
  let z = textureLoad(depthTex, clamp(q, vec2i(0), vec2i(frame.res.xy) - 1), 0);
  return viewRay(unjitter((vec2f(q) + 0.5) * frame.res.zw)) * min(linearDepth(z), 4000.0);
}
/// Facing of the surface, from the depth of its neighbours. On an edge the nearer neighbour counts.
fn facing(q: vec2i, p: vec3f) -> vec3f {
  let r = placeAt(q + vec2i(2, 0)) - p;
  let l = p - placeAt(q - vec2i(2, 0));
  let d = placeAt(q + vec2i(0, 2)) - p;
  let u = p - placeAt(q - vec2i(0, 2));
  let x = select(l, r, abs(dot(r, frame.camFwd)) < abs(dot(l, frame.camFwd)));
  let y = select(u, d, abs(dot(d, frame.camFwd)) < abs(dot(u, frame.camFwd)));
  let n = normalize(cross(y, x));
  return select(n, -n, dot(n, p) > 0.0);
}

#if CORNERS
/// How much of the sky a spot sees past everything close by. In a few planes through the line of sight it looks for the
/// horizon on both sides, and adds up the light that comes in between them.
fn corners(q: vec2i, p: vec3f, n: vec3f, depth: f32, noise: vec2f) -> f32 {
  let reach = 2.4;
  let radius = clamp(reach / (depth * frame.pixel), 4.0, frame.res.y * 0.22);
  let view = -normalize(p);
  var seen = 0.0;
  for (var s = 0; s < $CORNERS; s++) {
    let phi = (f32(s) + noise.x) * PI / f32($CORNERS);
    let o = vec2f(cos(phi), sin(phi));
    let dir = frame.camRight * o.x - frame.camUp * o.y;
    let flat = dir - view * dot(dir, view);
    let axis = normalize(cross(flat, view));
    let m = n - axis * dot(n, axis);
    let len = max(length(m), 1e-4);
    let up = sat(dot(m, view) / len);
    let g = sign(dot(flat, m)) * acos(up);
    let low = vec2f(cos(g + PI * 0.5), cos(g - PI * 0.5));
    var high = low;
    for (var i = 0; i < $PLANE; i++) {
      let t = (f32(i) + noise.y) / f32($PLANE);
      let off = o * (1.5 + t * t * radius);
      for (var side = 0; side < 2; side++) {
        let v = placeAt(q + vec2i(off * f32(1 - 2 * side))) - p;
        let d2 = max(dot(v, v), 1e-6);
        // What is farther off, or right behind a thin edge, counts less.
        let c = mix(low[side], dot(v, view) / sqrt(d2), sq(sat(1.0 - d2 / (reach * reach))));
        high[side] = max(high[side], c - 0.012);
      }
    }
    let h0 = -acos(clamp(high.y, -1.0, 1.0));
    let h1 = acos(clamp(high.x, -1.0, 1.0));
    seen += len * (2.0 * up + 2.0 * (h0 + h1) * sin(g) - cos(2.0 * h0 - g) - cos(2.0 * h1 - g)) * 0.25;
  }
  return sat(seen / f32($CORNERS));
}
/// Light also bounces about in a corner; between white walls of snow hardly any shade is left.
fn bounced(seen: f32, white: f32) -> f32 {
  let a = 2.0404 * white - 0.3324;
  let b = 0.6417 - 4.7951 * white;
  let c = 2.7552 * white + 0.6903;
  return max(seen, ((seen * a + b) * seen + c) * seen);
}
/// Whether something small right beside a spot keeps the sun from it: straws, crumbs, treads, all that is too fine for the
/// shadow maps.
fn touched(p: vec3f, n: vec3f, depth: f32, noise: f32) -> f32 {
  let reach = 0.10 + 0.022 * depth;
  let start = frame.camPos + p + n * (0.002 + 0.0012 * depth);
  for (var i = 0; i < $TOUCH; i++) {
    let t = (f32(i) + 0.3 + 0.7 * noise) / f32($TOUCH);
    let c = frame.viewProj * vec4f(start + frame.sunDir * reach * t, 1.0);
    let uv = vec2f(c.x, -c.y) / c.w * 0.5 + 0.5;
    if (any(uv < vec2f(0.0)) || any(uv >= vec2f(1.0))) { break; }
    let what = placeAt(vec2i(uv * frame.res.xy)) - p;
    let past = c.w - depth - dot(what, frame.camFwd);
    // The slope of the ground itself is not a thing that stands on it.
    if (past > 0.0015 * depth && past < 0.06 + 0.02 * depth && dot(what, n) > 0.004 + 0.3 * length(what)) { return 1.0 - sq(t); }
  }
  return 0.0;
}
#endif

#if LAKE
/// What the lake mirrors, out of its own picture. Things that touch the ice stand in it sharply; the farther they are from
/// it, the more its grain blurs them, up and down more than sideways.
fn fromBelow(p: vec3f, seen: vec2f, depth: f32, share: f32, noise: f32) -> vec3f {
  let uv = vec2f(seen.x, 1.0 - seen.y);            // its picture stands on its head
  let d = normalize(p);
  let before = textureSampleLevel(envCube, sWrap, normalize(vec3f(d.x, abs(d.y) + 0.012, d.z)), 1.4).rgb;
  let size = vec2f(textureDimensions(lakeDepth));
  let behind = linearDepth(textureLoad(lakeDepth, vec2i(clamp(uv, vec2f(0.0), vec2f(0.999)) * size), 0));
  let spread = 0.0008 + 0.055 * sat((behind - depth) / max(behind, 1e-3));
  var sum = vec3f(0.0);
  for (var i = 0; i < 4; i++) {
    let o = vogel(f32(i) + 0.5, 4.0, noise * 6.28318);
    let at = clamp(uv + o * spread * vec2f(0.28, 1.0), vec2f(0.001), vec2f(0.999));
    sum += min(textureSampleLevel(lakeTex, sClamp, at, 0.0).rgb, vec3f(9.0));
  }
  return (sum * 0.25 - before) * share;
}
#endif

#if MARCH
/// What ice at `p` mirrors, minus what the ground has already been given from the blurry surroundings.
fn mirrored(p: vec3f, n0: vec3f, share: f32, noise: f32) -> vec3f {
  let d = normalize(p);
  let n = normalize(mix(n0, vec3f(0.0, 1.0, 0.0), 0.35));
  let wobble = vec3f(noise - 0.5, fract(noise * 7.13) - 0.5, fract(noise * 13.7) - 0.5) * 0.045;
  var r = reflect(d, n) + wobble;
  r = normalize(vec3f(r.x, abs(r.y) + 0.012, r.z));
  let before = textureSampleLevel(envCube, sWrap, r, 1.4).rgb;
  let grow = 1.0 + 6.5 / f32($MARCH);
  var t = 0.25 * (1.0 + noise * (grow - 1.0));
  var last = 0.0;
  var sky = false;
  for (var i = 0; i < $MARCH; i++) {
    let c = frame.viewProj * vec4f(frame.camPos + p + r * t, 1.0);
    if (c.w < frame.near) { break; }
    let uv = vec2f(c.x, -c.y) / c.w * 0.5 + 0.5;
    if (any(uv < vec2f(0.0)) || any(uv >= vec2f(1.0))) { sky = false; break; }
    let z = textureLoad(depthTex, vec2i(uv * frame.res.xy), 0);
    sky = z <= 0.0;
    let past = c.w - linearDepth(z);
    if (!sky && past > 0.02 * t && past < 0.25 + (t - last) * 1.3) {
      // Step back to where the ray really goes in.
      var a = last;
      var b = t;
      var at = uv;
      for (var k = 0; k < 4; k++) {
        let m = 0.5 * (a + b);
        let e = frame.viewProj * vec4f(frame.camPos + p + r * m, 1.0);
        let u = vec2f(e.x, -e.y) / e.w * 0.5 + 0.5;
        if (e.w > linearDepth(textureLoad(depthTex, vec2i(u * frame.res.xy), 0))) { b = m; at = u; } else { a = m; }
      }
      let edge = min(min(at.x, 1.0 - at.x), min(at.y, 1.0 - at.y));
      let c0 = textureLoad(colorTex, vec2i(at * frame.res.xy), 0).rgb;
      return (min(c0, vec3f(9.0)) - before) * share * smoothstep(0.0, 0.06, edge);
    }
    last = t;
    t *= grow;
  }
  // What glows behind the clouds is only in the surroundings.
  if (sky && frame.sky.x <= 0.0) { return (skyDull(r) - before) * share; }
  return vec3f(0.0);
}
#endif

/// How much of the sun gets to a spot in the air.
fn sunIn(q: vec3f) -> f32 {
  var lit = sunFar(q);
#if SHADOWS
  let q1 = inCascade(1u, q);
  if (q1.w > 0.0) {
    lit = mix(lit, textureSampleCompareLevel(shadowMap, sShadow, q1.xy, 1u, q1.z), q1.w);
  } else {
    let q2 = inCascade(2u, q);
    if (q2.w > 0.0) { lit = mix(lit, textureSampleCompareLevel(shadowMap, sShadow, q2.xy, 2u, q2.z), q2.w); }
  }
#endif
  return lit;
}
#if MIST
fn landAt(p: vec2f) -> f32 {
  let side = vec2f(textureDimensions(heightTex));
  let q = clamp(p / $STEP + side * 0.5, vec2f(0.0), side - 1.01);
  let i = vec2i(q);
  let f = q - vec2f(i);
  let near = mix(textureLoad(heightTex, i, 0).x, textureLoad(heightTex, i + vec2i(1, 0), 0).x, f.x);
  let far = mix(textureLoad(heightTex, i + vec2i(0, 1), 0).x, textureLoad(heightTex, i + vec2i(1, 1), 0).x, f.x);
  return mix(near, far, f.y);
}
/// How thick the mist is at a spot. It lies on the ground in banks with frayed tops, and thin places in between.
fn misty(q: vec3f) -> f32 {
  let h = max(q.y - landAt(q.xz), 0.0);
  if (h > mist.high * 5.0) { return 0.0; }
  let u = vec3f(q.x - mist.drift.x, q.y * 1.6, q.z - mist.drift.y);
  let w = textureSampleLevel(eddies, around, u / 90.0, 0.0).w * 0.62 + textureSampleLevel(eddies, around, u / 22.5 + 0.37, 0.0).w * 0.38;
  return mist.much * smoothstep(0.25, 0.58, w) * exp(-h / (mist.high * (0.2 + 1.7 * w)));
}
/// Banks of mist between the eye and a spot: their light, and how much gets through.
fn banks(p: vec3f, len: f32, noise: f32) -> vec4f {
  let d = p / len;
  let end = min(len, 280.0);
  // The sky from above, the snow from below. Sunlight that has gone round in it for a while comes from everywhere.
  let sky = (skyLight(vec3f(0.0, 1.0, 0.0)) + skyLight(d)) * 0.159 + frame.bounce * 0.10;
  let sun = hazeGlow(d) + frame.sunLight * 0.045;
  let lamps = frame.lampsOn > 0.0 || frame.street.w > 0.0;
  var sum = vec3f(0.0);
  var through = 1.0;
  var last = 0.0;
  roughly = true;
  for (var i = 0; i < $MIST; i++) {
    let next = end * sq((f32(i) + 1.0) / f32($MIST));
    let q = frame.camPos + d * end * sq((f32(i) + noise) / f32($MIST));
    let much = misty(q);
    if (much > 1e-5 && !indoors(q)) {
      let stays = exp(-much * (next - last));
      var light = sky + sun * select(0.0, sunIn(q), frame.hazeSun.x > 0.0);
      if (lamps) { light += lampLight(q, vec3f(0.0)) * 0.2; }
      sum += light * through * (1.0 - stays);
      through *= stays;
    }
    last = next;
  }
  roughly = false;
  return vec4f(sum, through);
}
#endif

fn shafts(p: vec3f, len: f32, noise: f32) -> vec3f {
  let d = p / len;
  let end = min(len, 700.0);
  var sum = 0.0;
  var last = 0.0;
  for (var i = 0u; i < u32($STEPS); i++) {
    // Shorter steps near the eye, where the shafts are seen best.
    let f = (f32(i) + noise) / f32($STEPS);
    let t = end * f * f;
    let next = end * sq((f32(i) + 1.0) / f32($STEPS));
    let q = frame.camPos + d * t;
    let lit = sunIn(q);
    let a = exp(-hazeDepth(frame.camPos, d, last));
    let b = exp(-hazeDepth(frame.camPos, d, next));
    sum += (a - b) * lit;
    last = next;
  }
  return hazeGlow(d) * sum;
}

/// The beams of the car's lamps in the air ahead, with the shadows of trees in them.
fn beams(p: vec3f, len: f32, noise: f32) -> vec3f {
  let d = p / len;
  let end = min(len, 75.0);
  var sum = vec3f(0.0);
  roughly = true;
  for (var i = 0; i < $BEAMS; i++) {
    let f = (f32(i) + noise) / f32($BEAMS);
    let q = frame.camPos + d * end * f * f;
    if (indoors(q)) { continue; }
    sum += headLight(q, vec3f(0.0)) * f * exp(-hazeDepth(frame.camPos, d, end * f * f));
  }
  return sum * end * 2.0 / f32($BEAMS) * frame.night.x / (4.0 * PI) * 0.5;
}

@fragment fn fs(v: FsIn) -> @location(0) vec4f {
  let q = dotAt(v.uv);
  let uv = (vec2f(q) + 0.5) * frame.res.zw;
  let z = textureLoad(depthTex, q, 0);
  let noise = ign(v.pos.xy, frame.frame);
  let ray = viewRay(unjitter(uv));
  let depth = select(linearDepth(z), 700.0, z <= 0.0);
  let p = ray * depth;
  var out = vec4f(0.0, 0.0, 0.0, 1.0);
  if (z > 0.0 && depth < 90.0) {
    let ground = textureLoad(colorTex, q, 0);
    let share = 1.0 - ground.a;
    let n = facing(q, p);
#if CORNERS
    if (depth < 60.0) {
      let far = smoothstep(32.0, 60.0, depth);
      // Only light from all around gets lost in corners. The sun either reaches a spot or does not.
      let white = mix(0.25, 0.8, smoothstep(0.2, 0.7, n.y));
      // Looking flat across the ground, one dot covers so much of it that there is nothing to find between two of them.
      let covers = depth * frame.pixel / max(dot(n, -normalize(p)), 0.002);
      let near = smoothstep(1.1, 0.35, covers);
      let open = mix(1.0, bounced(corners(q, p, n, depth, vec2f(fract(noise * 1.618 + 0.21), fract(noise * 7.31 + 0.57))), white), near);
      let around = luminance(skyLight(n) + groundLight(n));
      var sun = 0.0;
      let facesSun = dot(n, frame.sunDir);
      if (facesSun > 0.0 && frame.sunLight.x > 0.0) { sun = luminance(frame.sunLight) * facesSun * sunSeen(frame.camPos + p, n, noise); }
      var hidden = 0.0;
      if (sun > 0.02 * around && covers < 0.12) { hidden = smoothstep(0.12, 0.05, covers) * touched(p, n, depth, fract(noise * 3.77 + 0.13)); }
      // Lamps stand in one place, too, but most small things throw no shadow of their own in their light.
      var lamps = 0.0;
      if (frame.lampsOn > 0.0 || frame.street.w > 0.0) {
        roughly = true;
        lamps = luminance(lampLight(frame.camPos + p, n));
        roughly = false;
      }
      let light = around * open + sun * (1.0 - hidden) + lamps * (0.45 + 0.55 * open);
      out.a = mix(light / max(around + sun + lamps, 1e-6), 1.0, far);
    }
#endif
#if MARCH
    if (share > 0.01) {
      var m: vec3f;
#if LAKE
      if (frame.forest.w > 0.5 && frame.camPos.y + p.y < 0.12) { m = fromBelow(p, unjitter(uv), depth, share, noise); } else { m = mirrored(p, n, share, noise); }
#else
      m = mirrored(p, n, share, noise);
#endif
      // Where something dark is mirrored light is taken away: of all colours alike, or the ice would be left with a stain.
      let less = -luminance(m);
      if (less > 0.0) { m = -ground.rgb * min(0.8, less / max(luminance(ground.rgb), 1e-5)); }
      out = vec4f(m, out.a);
    }
#endif
  }
  if (frame.night.x > 0.0 && frame.lampsOn > 0.0) { out = vec4f(out.rgb + beams(p, length(p), noise), out.a); }
  if (frame.hazeSun.w > 0.0) { out = vec4f(out.rgb + shafts(p, length(p), noise), out.a); }
#if MIST
  if (mist.much > 0.0) {
    let m = banks(p, length(p), noise);
    out = vec4f(out.rgb * m.a + m.rgb, out.a * m.a);
  }
#endif
  return out;
}
