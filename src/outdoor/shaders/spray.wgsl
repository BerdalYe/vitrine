#include "scene"
// Powder thrown up by the wheels: soft puffs lit by sun, sky and lamps.
struct Puff { p: vec3f, size: f32, v: vec3f, thick: f32, turn: f32, seed: f32, age: f32, warm: f32 }
@group(1) @binding(0) var<storage, read> puffs: array<Puff>;
@group(1) @binding(1) var depthTex: texture_depth_2d;
/// Anything smaller than this, metres, is a crumb and not a cloud.
const CLOD = 0.055;
struct Out {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
  @location(1) @interpolate(flat) light: vec3f,
  @location(2) @interpolate(flat) info: vec4f,
  @location(3) depth: f32,
  @location(4) @interpolate(flat) sun: vec4f,
}
@vertex fn vs(@builtin(vertex_index) id: u32, @builtin(instance_index) inst: u32) -> Out {
  let q = puffs[inst];
  var o: Out;
  let c = array<vec2f, 6>(vec2f(-1, -1), vec2f(1, -1), vec2f(1, 1), vec2f(-1, -1), vec2f(1, 1), vec2f(-1, 1))[id];
  // Stretched along the way it flies, as seen on screen.
  let vx = dot(q.v, frame.camRight);
  let vy = dot(q.v, frame.camUp);
  let speed = length(vec2f(vx, vy));
  let dir = select(vec2f(1.0, 0.0), vec2f(vx, vy) / max(speed, 1e-3), speed > 0.2);
  // What the wind strips off a crest is a veil: many times as long as it is high.
  let veil = q.seed >= 2.0;
  let long = select(1.0 + min(speed * 0.05, 0.8), 2.0 + min(speed * 0.45, 4.5), veil);
  let k = dir * c.x * long + vec2f(-dir.y, dir.x) * c.y * select(1.0, 0.55, veil);
  let w = q.p + (frame.camRight * k.x + frame.camUp * k.y) * q.size;
  o.pos = frame.viewProjClean * vec4f(w, 1.0);
  o.uv = c;
  o.depth = dot(w - frame.camPos, frame.camFwd);
  let eye = normalize(q.p - frame.camPos);
  let cs = dot(eye, frame.sunDir);
  let phase = phaseHG(cs, 0.62) * 0.8 + 0.2 / (4.0 * PI);
  let land = textureSampleLevel(landTex, sClamp, landUv(q.p.xz), 0.0);
  let open = min(land.w, 1.0);
  var lit = 0.0;
  if (frame.sunLight.x > 0.0) { lit = sunSeen(q.p + vec3f(0.0, 0.2, 0.0), vec3f(0.0), 0.5); }
  o.light = (skyLight(vec3f(0.0, 1.0, 0.0)) * open * 0.9 + frame.bounce * 1.1) / PI * 0.9 + lampLight(q.p, vec3f(0.0)) / PI * 0.7;
  o.light += vec3f(1.0, 0.05, 0.02) * q.warm * 0.35;
  // Fine drops send most of the light onwards: a cloud glows when the lamp stands behind it.
  for (var i = 0; i < i32(frame.street.w); i++) {
    let to = frame.heads[i].xyz - q.p;
    let r2 = dot(to, to);
    if (r2 > 3600.0) { continue; }
    let s = to / sqrt(r2);
    o.light += frame.street.rgb * frame.heads[i].w * lampShape(s.y) * sq(1.0 - r2 / 3600.0) / (r2 + 0.6) * min(phaseHG(dot(eye, s), 0.6), 0.5) * 1.5;
  }
  o.sun = vec4f(frame.sunLight * lit * select(phase * 1.6, 0.2, q.size < CLOD), 0.0);
  o.info = vec4f(q.thick, q.seed, q.turn, q.size);
  if (indoors(q.p)) { o.pos = vec4f(2.0, 2.0, 0.0, 1.0); }
  return o;
}
@fragment fn fs(v: Out) -> @location(0) vec4f {
  let r = length(v.uv);
  if (r > 1.0) { discard; }
  if (v.info.w < CLOD) {
    // A solid crumb of snow: lit from above and from the sun, shaded below.
    let size = vec2f(textureDimensions(depthTex));
    if (linearDepth(textureLoad(depthTex, vec2i(v.pos.xy * size / ceil(size * $AIR)), 0)) < v.depth) { discard; }
    let a = smoothstep(1.0, 0.55, r + 0.13 * sin(atan2(v.uv.y, v.uv.x) * 3.0 + v.info.y * 40.0)) * min(v.info.x, 1.0) * smoothstep(1.6, 3.2, v.depth);
    return vec4f((v.light * 0.95 + v.sun.rgb) * (0.72 + 0.4 * v.uv.y) * a, 1.0 - a);
  }
  let c = cos(v.info.z);
  let s = sin(v.info.z);
  let q = vec2f(v.uv.x * c - v.uv.y * s, v.uv.x * s + v.uv.y * c);
  let a = textureSampleLevel(snowTex, sWrap, q * 0.13 + v.info.y * 7.3, SNOW_SOFT, 2.0).z - 0.5;
  let b = textureSampleLevel(snowTex, sWrap, q.yx * 0.34 + v.info.y * 3.1, SNOW_SOFT, 1.5).z - 0.5;
  let g = textureSampleLevel(snowTex, sWrap, q * 0.21 + v.info.y * 5.7, SNOW_GRIT, 1.5).z - 0.5;
  // Ragged, with thin places inside: no two puffs share an outline.
  let e = r + a * 0.95 + b * 0.55 + g * 0.45;
  let puff = smoothstep(1.02, 0.12, e) * smoothstep(1.0, 0.62, r) * (0.8 + 0.7 * b + 0.8 * g);
  let size = vec2f(textureDimensions(depthTex));
  let z = linearDepth(textureLoad(depthTex, vec2i(v.pos.xy * size / ceil(size * $AIR)), 0));
  let soft = sat((z - v.depth) / (0.25 * v.info.w + 0.06)) * mix(0.12 + 0.88 * smoothstep(2.2, 5.6, v.depth), 1.0, frame.night.z) * sat((v.depth - 0.5) * 1.2);
  // Close to the lens it thins out, or the car could not be seen for its own cloud.
  let alpha = 1.0 - exp(-puff * v.info.x * soft * 2.2);
  // Thin edges let the sun through; the thick middle shades itself. And it is round: brighter on the side the light comes
  // from, darker below, with billows that catch it one by one.
  let bulge = vec2f(v.uv.x + a * 0.9 + g * 0.5, v.uv.y + b * 1.1 - g * 0.4);
  let n = normalize(frame.camRight * bulge.x + frame.camUp * bulge.y - frame.camFwd * sqrt(max(1.0 - r * r, 0.05)));
  let side = 0.5 + 0.5 * dot(n, frame.sunDir);
  let thick = sat(v.info.x * 1.4) * (1.0 - v.info.w * 0.25);
  let form = mix(1.0, 0.28 + 1.35 * side * side, 0.8 * thick);
  let above = mix(1.0, 0.70 + 0.42 * (0.5 + 0.5 * n.y), thick);
  let col = v.light * above + v.sun.rgb * mix(1.25, 0.6, alpha) * form;
  return vec4f(col * alpha, 1.0 - alpha);
}
