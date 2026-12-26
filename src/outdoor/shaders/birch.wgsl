#include "scene"
// Bare birches and scrub. Every piece of twig is a strip that turns towards the eye and is shaded as if it were round.
struct Plant { p: vec3f, size: f32, turn: f32, kind: f32, tint: f32, rnd: f32 }
struct Piece { a: vec3f, ra: f32, b: vec3f, rb: f32 }
struct Params { first: f32, pieces: f32, reach: f32, fuller: f32 }
@group(1) @binding(0) var<storage, read> plants: array<Plant>;
@group(1) @binding(1) var<storage, read> pieces: array<Piece>;
@group(1) @binding(2) var<storage, read> near: array<u32>;
@group(1) @binding(3) var<uniform> params: Params;
struct Out {
  @builtin(position) pos: vec4f,
  @location(0) world: vec3f,
  @location(1) prev: vec4f,
  @location(2) across: f32,
  @location(3) @interpolate(flat) side: vec3f,
  @location(4) @interpolate(flat) front: vec3f,
  @location(5) info: vec4f,                         // real thickness, share of a pixel, height above the root, along
  @location(6) @interpolate(flat) id: vec2f,
}
@vertex fn vs(@builtin(vertex_index) id: u32, @builtin(instance_index) inst: u32) -> Out {
  let q = plants[near[inst]];
  let s = pieces[u32(params.first) + id / 6u];
  let c = array<vec2f, 6>(vec2f(-1, 0), vec2f(1, 0), vec2f(1, 1), vec2f(-1, 0), vec2f(1, 1), vec2f(-1, 1))[id % 6u];
  let cs = cos(q.turn);
  let sn = sin(q.turn);
  let turn = mat3x3f(vec3f(cs, 0.0, -sn), vec3f(0.0, 1.0, 0.0), vec3f(sn, 0.0, cs));
  var a = turn * s.a * q.size;
  var b = turn * s.b * q.size;
  // A light wind: thin things swing farther.
  let give = vec2f(sat(1.0 - s.ra * 40.0), sat(1.0 - s.rb * 40.0));
  let gust = vec2f(sin(frame.time * 1.3 + q.rnd * 20.0 + a.y * 0.35), sin(frame.time * 1.3 + q.rnd * 20.0 + b.y * 0.35));
  let blow = vec3f(frame.wind.x, 0.0, frame.wind.y) * (0.0012 + 0.00022 * frame.wind.z);
  a += blow * (gust.x + 0.5) * a.y * give.x;
  b += blow * (gust.y + 0.5) * b.y * give.y;
  let mid = q.p + (a + b) * 0.5;
  var eye = frame.camPos - mid;
  if (frame.kind == 1u) { eye = frame.sunDir * 100.0; }
  let dist = max(length(eye), 0.1);
  let along = normalize(b - a + vec3f(0.0, 1e-5, 0.0));
  let side = normalize(cross(along, eye / dist) + vec3f(1e-5, 0.0, 0.0));
  let real = mix(s.ra, s.rb, c.y) * q.size;
  // Never thinner than a pixel: the finest twigs turn see-through instead of breaking up. Those kept far away stand in for all.
  let least = select(dist * frame.pixel * 0.62, 0.012, frame.kind == 1u);
  let r = max(real, least);
  let w = q.p + mix(a, b, c.y) + side * c.x * r;
  var o: Out;
  o.pos = frame.viewProj * vec4f(w, 1.0);
  o.world = w;
  o.prev = frame.prevViewProj * vec4f(w, 1.0);
  o.across = c.x;
  o.side = side;
  o.front = cross(side, along);
  let far = params.reach * select(1.0, 0.55, q.kind > 2.5);
  let fade = select(1.0 - smoothstep(far * 0.82, far, distance(q.p, frame.camPos)), 1.0, frame.kind == 1u);
  o.info = vec4f(real, sat(real / r * params.fuller) * fade, mix(a.y, b.y, c.y), f32(id / 6u) * 0.37 + c.y * 0.2);
  o.id = vec2f(q.tint, q.kind);
  if (fade <= 0.0) { o.pos = vec4f(2.0, 2.0, 0.0, 1.0); }
  return o;
}
struct Targets { @location(0) color: vec4f, @location(1) velocity: vec2f }
@fragment fn fs(v: Out) -> Targets {
  let noise = ign(v.pos.xy, frame.frame);
  if (v.info.y < fract(noise * 1.618 + 0.21)) { discard; }
  let eye = normalize(frame.camPos - v.world);
  let front = select(-v.front, v.front, dot(v.front, eye) > 0.0);
  let n = normalize(v.side * v.across + front * sqrt(max(1.0 - v.across * v.across, 0.02)));
  // White bark with dark marks on trunks and boughs, red-brown skin on the twigs.
  let r = v.info.x;
  let mark = textureSampleLevel(snowTex, sWrap, vec2f(v.across * 0.09 + v.id.x * 3.0, v.info.z * 1.9), SNOW_GRIT, 2.5).z;
  let scar = textureSampleLevel(snowTex, sWrap, vec2f(v.across * 0.05 + v.id.x * 5.0, v.info.z * 0.55), SNOW_LUMPS, 3.0).z;
  var bark = mix(vec3f(0.60, 0.575, 0.53), vec3f(0.055, 0.047, 0.042), smoothstep(0.54, 0.66, mark * 0.7 + scar * 0.38 + 0.16 * exp(-v.info.z * 1.4)));
  let twig = mix(vec3f(0.075, 0.040, 0.032), vec3f(0.12, 0.062, 0.036), v.id.x) * select(1.0, 1.5, v.id.y > 2.5);
  var c = mix(twig, bark, smoothstep(0.012, 0.030, r) * select(1.0, 0.0, v.id.y > 2.5));
  // Snow and rime lie on whatever slopes gently.
  let lies = 1.0 - abs(dot(normalize(cross(v.side, v.front)), vec3f(0.0, 1.0, 0.0)));
  let top = smoothstep(0.10, 0.55, n.y + (mark - 0.5) * 0.7) * smoothstep(0.15, 0.55, lies);
  let rime = 0.22 * smoothstep(0.008, 0.002, r);
  c = mix(c, vec3f(0.86, 0.88, 0.92), max(top, rime));
  let land = textureSampleLevel(landTex, sClamp, landUv(v.world.xz), 0.0);
  let open = mix(min(land.w * 1.2, 1.0), 1.0, sat(v.info.z / 8.0));
  let sun = sunSeen(v.world, frame.sunDir, noise);
  let nl = dot(n, frame.sunDir);
  // The thinnest twigs carry crystals that light up against the sun.
  let against = pow(sat(-dot(eye, frame.sunDir)), 6.0) * smoothstep(0.009, 0.002, r) * 0.9;
  var out = c * (frame.sunLight * sun * (sat(nl * 0.85 + 0.15) + against) + (skyLight(n) * open + groundLight(n)) * 0.85) / PI;
  out += c * lampLight(v.world, n) / PI;
  return Targets(vec4f(throughAir(out, v.world), 1.0), motion(v.pos.xy, v.prev));
}
