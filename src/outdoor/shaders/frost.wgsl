// Ice that grew on the windows overnight: a thin crust with feathers in it, thickest away from the warm air of the dashboard.
const WIPERS = array<vec3f, 2>(vec3f(-0.47, 0.897, -0.881), vec3f(0.05, 0.897, -0.881));
const UP_GLASS = vec3f(0.0, 0.529, 0.849);

/// Place on a window in metres, and the height on it, 0..1. `q` and `n` in the car's own axes.
fn onGlass(q: vec3f, n: vec3f) -> vec3f {
  let low = sat((q.y - 0.88) / 0.34);
  if (q.z < -0.25 && abs(n.x) < 0.6) { return vec3f(q.x, dot(q - vec3f(0.0, 0.895, -0.862), UP_GLASS), low); }
  if (abs(n.x) < 0.6) { return vec3f(q.x, q.y * 1.3, low); }
  return vec3f(q.z, q.y, low);
}
/// One layer of feathers: each grows from a seed along a bent spine, with barbs to both sides. `rag` breaks up their edges.
fn feathers(p: vec2f, size: f32, rag: f32) -> f32 {
  let g = p / size;
  let c = floor(g);
  var best = 0.0;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let k = c + vec2f(f32(x), f32(y));
      let h = pcg(u32(i32(k.x) + 4096) * 7919u + u32(i32(k.y) + 4096));
      let r = vec3f(u2f(h), u2f(pcg(h + 3u)), u2f(pcg(h + 7u)));
      let a = r.x * 2.9 + 0.12 + 3.1 * step(0.8, r.y);
      let way = vec2f(cos(a), sin(a));
      let d = g - k - vec2f(r.y, r.z);
      let u = dot(d, way);
      let far = 0.8 + 0.7 * r.z;
      if (u < 0.0 || u > far) { continue; }
      let v = dot(d, vec2f(-way.y, way.x)) + (r.x - 0.5) * 1.5 * u * u + rag * 0.05;
      let wide = (0.24 + 0.16 * r.x) * (1.0 - u / far) * smoothstep(0.0, 0.3, u) * (1.0 + rag * 0.9) + 0.004;
      let inside = smoothstep(wide, wide * 0.2, abs(v));
      // Barbs lean forward, and get finer towards the tip.
      let along = (u - abs(v) * (1.1 + 0.6 * r.y)) * (52.0 + 30.0 * u) + r.y * 6.0 + rag * 3.0;
      let barbs = 0.5 + 0.5 * cos(along);
      best = max(best, inside * (0.35 + 0.65 * barbs * (0.6 + 0.8 * rag)) + smoothstep(0.012, 0.0, abs(v)) * inside * 0.35);
    }
  }
  return best;
}
/// How white the glass is, 0..1. `at` comes from onGlass, `much` is what is left of the night's ice.
fn iceOn(at: vec3f, much: f32) -> f32 {
  let p = at.xy;
  let a = textureSampleLevel(snowTex, sWrap, p / 0.9 + 0.37, SNOW_SOFT, 0.0).z - 0.5;
  let b = textureSampleLevel(snowTex, sWrap, p / 0.23, SNOW_LUMPS, 0.0).z - 0.5;
  let c = textureSampleLevel(snowTex, sWrap, p.yx / 0.055, SNOW_GRIT, 0.0).z - 0.5;
  let left = smoothstep(0.0, 0.35, much * 1.5 - (1.0 - at.z) * 0.45 - a * 0.7 - 0.1);
  if (left <= 0.0) { return 0.0; }
  let warp = p + vec2f(a, b) * 0.05;
  let f = max(feathers(warp, 0.105, c + b * 0.5), feathers(warp.yx + 5.3, 0.052, c) * 0.85);
  return sat(0.64 + 0.5 * a + 0.3 * b + 0.28 * c + 0.55 * (f - 0.35)) * left;
}
/// What the wipers have pushed off a place on the windscreen, 0..1. `sweeps` counts how often they have been over it.
fn swept(q: vec3f, sweeps: f32) -> f32 {
  var out = 0.0;
  for (var i = 0; i < 2; i++) {
    let w = WIPERS[i];
    let rel = vec2f(q.x - w.x, dot(q - w, UP_GLASS));
    let a = atan2(rel.y, rel.x);
    let edge = min(min(length(rel) - 0.045, 0.527 - length(rel)), min(a + 0.02, 1.78 * min(sweeps, 1.0) + 0.02 - a) * length(rel));
    out = max(out, smoothstep(0.0, 0.006, edge));
  }
  return out;
}
