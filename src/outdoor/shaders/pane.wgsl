diagnostic(off, derivative_uniformity);
#include "scene"
#include "frost"
#include "cracked"
// The windows as seen from the seats: dust, frost at the edges, wiper marks, flakes that land and melt.
struct Pane {
  body: mat4x4f,
  lo: vec4f, size: vec4f,
  left: vec4f, right: vec4f,     // where the wipers turn, and how far they are up, radians
  swing: vec4f,                  // seconds into the current wipe, seconds between wipes, seconds for one stroke, widest angle
  weather: vec4f,                // falling snow 0..1, dirt 0..1, frost at the edges 0..1, speed
  ice: vec4f,                    // what is left of the night's ice 0..1, how often the wipers have been over it
  cracks: array<vec4f, 3>,       // see cracked.wgsl
}
@group(1) @binding(0) var<uniform> pane: Pane;
@group(1) @binding(1) var<storage, read> verts: array<u32>;
@group(1) @binding(2) var depthTex: texture_depth_2d;
struct Out {
  @builtin(position) pos: vec4f,
  @location(0) world: vec3f,
  @location(1) at: vec3f,
  @location(2) normal: vec3f,
}
@vertex fn vs(@builtin(vertex_index) id: u32) -> Out {
  let a = verts[id * 5u];
  let b = verts[id * 5u + 1u];
  let p = pane.lo.xyz + vec3f(f32(a & 0xffffu), f32(a >> 16u), f32(b & 0xffffu)) / 65535.0 * pane.size.xyz;
  let w = pane.body * vec4f(p, 1.0);
  var o: Out;
  o.pos = frame.viewProjClean * w;
  o.world = w.xyz;
  o.at = p;
  o.normal = octDecode(unpack2x16snorm(verts[id * 5u + 2u]));
  return o;
}

const REACH = 0.527;
/// Seconds since a wiper last passed over a point, or a very long time where none does; then how deep inside its arc the point lies.
fn wiped(rel: vec2f) -> vec2f {
  let r = length(rel);
  let a = atan2(rel.y, rel.x);
  let most = pane.swing.w;
  let edge = min(min(r - 0.045, REACH - r), min(a + 0.02, most + 0.02 - a) * r);
  if (edge <= 0.0 || a > most + 0.02) { return vec2f(1e4, edge); }
  // One stroke starts and ends slowly, like a crank.
  let stroke = pane.swing.z;
  let up = acos(clamp(1.0 - 2.0 * sat(a / most), -1.0, 1.0)) / PI * stroke;
  let down = 2.0 * stroke - up;
  let now = pane.swing.x;
  var since = now + pane.swing.y - down;
  if (now > up) { since = now - up; }
  if (now > down) { since = now - down; }
  return vec2f(since, edge);
}
/// Flakes that have landed: white at first, then a clear drop. Returns white, water.
fn landed(uv: vec2f, cell: f32, since: f32, much: f32) -> vec2f {
  var out = vec2f(0.0);
  let g = uv / cell;
  let c = floor(g);
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let k = c + vec2f(f32(x), f32(y));
      let h = pcg(u32(i32(k.x) + 4096) * 8191u + u32(i32(k.y) + 4096));
      let life = 2.6 + 5.0 * u2f(pcg(h + 5u));
      let t = frame.time + u2f(h) * life;
      let turn = u32(floor(t / life));
      let age = fract(t / life) * life;
      let s = pcg(h + turn * 977u);
      if (u2f(pcg(s + 3u)) > much || age > since) { continue; }
      let at = k + 0.2 + 0.6 * vec2f(u2f(pcg(s + 11u)), u2f(pcg(s + 19u)));
      let big = mix(0.11, 0.30, sq(u2f(pcg(s + 29u))));
      let d = g - at;
      let ragged = 1.0 + 0.28 * sin(atan2(d.y, d.x) * 5.0 + u2f(s) * 30.0) + 0.15 * sin(atan2(d.y, d.x) * 9.0 + u2f(s) * 70.0);
      let r = length(d) / big;
      let melt = smoothstep(0.7, 2.4, age);
      out.x = max(out.x, smoothstep(1.0, 0.45, r * mix(ragged, 1.0, melt)) * (1.0 - melt) * 0.85);
      out.y = max(out.y, smoothstep(0.8, 0.3, r) * melt * (1.0 - smoothstep(life - 0.8, life, age)));
    }
  }
  return out;
}

@fragment fn fs(v: Out) -> @location(0) vec4f {
  let size = vec2f(textureDimensions(depthTex));
  let screen = frame.viewProjClean * vec4f(v.world, 1.0);
  let uv = vec2f(screen.x / screen.w * 0.5 + 0.5, 0.5 - screen.y / screen.w * 0.5);
  let z = linearDepth(textureLoad(depthTex, vec2i(uv * size), 0));
  let own = dot(v.world - frame.camPos, frame.camFwd);
  if (z < own - 0.004) { discard; }
  let q = v.at;
  let front = q.z < -0.25 && abs(q.x) < 0.66 && abs(v.normal.x) < 0.6;
  let snow = pane.weather.x;
  // Place on the pane, metres.
  let up = vec3f(0.0, 0.529, 0.849);
  let p = select(vec2f(q.z, q.y), vec2f(q.x, dot(q - vec3f(0.0, 0.895, -0.862), up)), front);
  let soft = textureSampleLevel(snowTex, sWrap, p / 0.41, SNOW_SOFT, 0.0).z - 0.5;
  let grit = textureSampleLevel(snowTex, sWrap, p.yx / 0.10, SNOW_GRIT, 0.0).z - 0.5;
  let lump = textureSampleLevel(snowTex, sWrap, p / 0.16, SNOW_LUMPS, 0.0).z - 0.5;
  let ice = select(0.0, iceOn(onGlass(q, v.normal), pane.ice.x), pane.ice.x > 0.0);
  var frozen = ice;
  var film = 0.008;                     // thin even haze
  var white = 0.0;                      // snow and frost that hide what is behind
  var water = 0.0;
  if (front) {
    let a = wiped(vec2f(q.x - pane.left.x, dot(q - pane.left.xyz, up)));
    let b = wiped(vec2f(q.x - pane.right.x, dot(q - pane.right.xyz, up)));
    let deep = max(a.y, b.y);
    let since = min(a.x, b.x);
    let clean = smoothstep(0.0, 0.006, deep);
    // Dirt outside the arcs, with a sharp rim where the blades stop pushing it.
    let rim = exp(-abs(deep + 0.004) * 170.0);
    film += (1.0 - clean) * pane.weather.y * (0.035 + 0.085 * sat(0.5 + soft * 1.6 + grit)) + rim * 0.06 * pane.weather.y * sat(0.7 + grit * 2.0);
    // Hair-thin circles left by the rubber.
    let r = select(length(vec2f(q.x - pane.right.x, dot(q - pane.right.xyz, up))), length(vec2f(q.x - pane.left.x, dot(q - pane.left.xyz, up))), a.y > b.y);
    let line = textureSampleLevel(snowTex, sWrap, vec2f(r / 0.09, 0.37), SNOW_GRIT, 0.0).z;
    film += clean * smoothstep(0.62, 0.85, line) * 0.014 * pane.weather.y;
    if (ice > 0.0 && pane.ice.y > 0.0) {
      // The blades push the loose ice off; what sticks stays in streaks along their way until the next sweep.
      let gone = clean * select(step(since, 5.0), 1.0, pane.ice.y >= 1.0);
      let streak = smoothstep(0.42, 0.72, textureSampleLevel(snowTex, sWrap, vec2f(r / 0.045, a.y * 0.4), SNOW_GRIT, 0.0).z + soft * 0.4);
      frozen = max(ice * (1.0 - gone), gone * ice * streak * 0.5 * sat(1.5 - pane.ice.y * 0.5));
      frozen = max(frozen, gone * rim * 0.9 * sat(pane.ice.x * 2.0));
    }
    // Snow lying along the lower edge and pushed up beside the arcs.
    let ledge = smoothstep(0.050 + 0.035 * soft, 0.012, p.y + lump * 0.03) + (1.0 - clean) * rim * snow * smoothstep(-0.1, 0.25, lump + soft);
    let corner = smoothstep(0.10, 0.0, min(0.62 - 0.16 * p.y - abs(q.x), 0.64 - p.y) + (soft + lump * 0.8) * 0.07);
    white = max(ledge * (0.45 + 0.5 * snow), corner * (0.35 + 0.55 * max(snow, pane.weather.z)));
    if (snow > 0.0) {
      let f1 = landed(p, 0.026, since, 0.55 * snow);
      let f2 = landed(p + 3.7, 0.013, since, 0.5 * snow);
      white = max(white, max(f1.x, f2.x * 0.8));
      water = max(f1.y, f2.y * 0.7);
      // The rubber leaves a skin of water in fine streaks that is gone in a moment.
      let skin = clean * exp(-since / 0.45) * smoothstep(0.30, 0.75, textureSampleLevel(snowTex, sWrap, vec2f(r / 0.055, a.y * 0.9 + b.y * 0.7), SNOW_GRIT, 0.0).z + soft * 0.3);
      water = max(water, skin * 0.42 * sat(snow * 3.0));
      film += skin * 0.05 * sat(snow * 3.0);
      // What nobody wipes grows shut.
      white = max(white, (1.0 - clean) * snow * snow * smoothstep(-0.12, 0.22, soft + lump * 0.7) * 0.7);
    }
    if (pane.cracks[0].z > 0.0) {
      // From the seat a crack is a bright thread against the dark and a dark one against the snow.
      // The pane lies slanted, so one dot of the picture is higher than wide on it.
      let one = max(length(dpdx(p)), length(dpdy(p))) * 0.8;
      for (var i = 0; i < 3; i++) {
        let c = crackedBy(p, pane.cracks[i], one);
        white = max(white, max(c.line * 0.75, c.crushed * 0.85));
        film += dot(c.tilt, c.tilt) * 0.10;
      }
    }
  } else {
    // Side and rear windows: frost creeping in from the frame.
    let low = p.y - 0.865;
    let edge = min(low, 1.225 - p.y);
    film += pane.weather.y * (0.10 + 0.14 * sat(0.5 + soft * 1.8 + grit * 0.8)) * smoothstep(0.30, 0.0, low);
    white = smoothstep(0.075 * (0.3 + pane.weather.z), 0.0, edge + (soft * 0.09 + lump * 0.05)) * (0.3 + 0.5 * pane.weather.z);
    if (snow > 0.0) { let f = landed(p, 0.022, 1e4, 0.35 * snow); white = max(white, f.x * 0.8); water = f.y * 0.8; }
  }
  let wire = select(0.0, wires(q, own * 0.0011), q.z > 1.1 && abs(v.normal.x) < 0.6);
  white = max(sat(white) * (0.78 + 0.5 * grit), frozen * 0.96);
  let n = normalize((pane.body * vec4f(v.normal, 0.0)).xyz);
  let d = normalize(v.world - frame.camPos);
  // Light on the outside of the glass, seen from behind: thin things glow against the light.
  var sky = (skyLight(n) + groundLight(n)) / PI * 0.62;
  var beam = vec3f(0.0);
  if (frame.sunLight.x > 0.0) {
    // Nothing evens this out over time, so the noise must stand still too: none at all.
    let lit = sunSeen(v.world + n * 0.03, n, 0.5);
    let c = dot(d, frame.sunDir);
    beam = frame.sunLight * lit * (min(phaseHG(c, 0.72), 0.9) * 0.34 + phaseHG(c, 0.35) * 0.25);
  }
  // Lamps light the dirt up when they stand behind the glass.
  for (var i = 0; i < i32(frame.street.w); i++) {
    let to = frame.heads[i].xyz - v.world;
    let r2 = dot(to, to);
    if (r2 > 3600.0) { continue; }
    let s = to / sqrt(r2);
    let c = dot(d, s);
    beam += frame.street.rgb * frame.heads[i].w * lampShape(s.y) * sq(1.0 - r2 / 3600.0) / (r2 + 0.6) * (min(phaseHG(c, 0.8), 1.6) * 0.9 + phaseHG(c, 0.35) * 0.3) * 0.9;
  }
  // The car's own lamps come back from the snow in front of it.
  if (frozen > 0.0) { sky += frame.pool.rgb * (0.5 - 0.5 * n.y) / PI; }
  let cover = 1.0 - (1.0 - sat(film)) * (1.0 - sat(white));
  var out = (sky + beam) * sat(film) * (1.0 - white) + (sky * 0.95 + beam * 0.8) * white;
  // Drops bend the bright sky into their lower half and dark ground into the upper.
  if (water > 0.0) { out += sky * water * 0.16; }
  // The pane itself: a trace of the lit dashboard, more at a flat angle.
  let c = abs(dot(d, n));
  let fr = 0.05 + 0.6 * pow(1.0 - c, 5.0);
  // Thin wires, brown against the light.
  out = mix(out, sky * vec3f(0.30, 0.17, 0.09), wire * 0.55);
  let keep = (1.0 - 0.55 * wire) * (1.0 - cover) * (1.0 - fr * 0.6) * (1.0 - water * 0.22) * 0.96;
  return vec4f(out, keep);
}
