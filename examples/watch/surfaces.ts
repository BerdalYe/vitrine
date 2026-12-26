import { registerSurface } from '../../src';

/*
 * Finishes of a fine watch. All positions are the watch's own: 1 is the radius of the case, y points at the wearer.
 */
registerSurface(
  'brushed',
  /* wgsl */ `
/// Tool marks. Each groove leans its own way, square to its length, so a finish flashes where some grooves
/// happen to face a light. That is where the bright wedges on a sunburst dial come from.
/// along: direction of the grooves, lean: how far each one leans, both in the part's own space.
fn grooves(s: SurfaceIn, N: vec3f, along: vec3f, lean: f32) -> vec3f {
  let t = normalize(normalToWorld(s.inst, along));
  let across = normalize(cross(N, t));
  return normalize(N + across * lean);
}
/// x: how far this groove leans, about -1..1. y: share of the detail that is finer than a pixel and has to be
/// shown as gloss instead. detail: texels of noise per pixel.
fn marks(a: vec3f, b: vec3f, detail: f32) -> vec2f {
  let lod = max(log2(max(detail, 1e-4)), 0.0);
  let n = noise(a, lod);
  let k = noise(b, lod + 1.8);
  return vec2f((n.x * 0.3 + n.z * 0.5) * 1.1 + k.x * 0.3 + k.z * 0.5, sat(0.35 * lod));
}
fn streak(x: f32, seed: f32, foot: f32) -> vec2f {
  return marks(vec3f(x, 0.31 + seed, 0.77), vec3f(x * 3.7, 0.11, 0.23 + seed), foot * 128.0);
}
fn streakRound(dir: vec2f, f: f32, seed: f32, foot: f32) -> vec2f {
  return marks(vec3f(dir * f, seed), vec3f(dir * f * 3.3, seed + 0.4), foot * f * 128.0);
}
/// Gloss once tool marks that lean by this much are too fine to see one by one.
fn dulled(rough: f32, lean: f32, hidden: f32) -> f32 { return sqrt(rough * rough + sq(lean * 0.55 * hidden)); }
/// 1 on faces square to the watch's axis, 0 on edges and cuts.
fn flat01(s: SurfaceIn) -> f32 {
  return smoothstep(0.93, 0.99, abs(dot(s.Ng, normalize(normalToWorld(s.inst, vec3f(0.0, 1.0, 0.0))))));
}
/// Turned metal: grooves run round the axis. params: groove lean, roughness of cut edges, share of faces only.
fn surface_brushed(s: SurfaceIn, m: Material, o: ptr<function, Surface>) {
  let p = s.O;
  let r = max(length(p.xz), 1e-4);
  let k = mix(1.0, flat01(s), m.params.z);
  let n = streak(r * 2.3 + p.y * 2.9, 0.0, s.footprint * 2.6);
  (*o).N = normalize(mix(s.N, grooves(s, s.N, vec3f(-p.z, 0.0, p.x) / r, n.x * m.params.x), k));
  (*o).roughness = mix(m.params.y, dulled(m.roughness, m.params.x, n.y), k);
}`,
);

registerSurface(
  'dial',
  /* wgsl */ `
fn surface_dial(s: SurfaceIn, m: Material, o: ptr<function, Surface>) {
  let p = s.O;
  let r = max(length(p.xz), 1e-4);
  let d = p.xz / r;
  let top = flat01(s) * step(0.0, dot(s.Ng, normalToWorld(s.inst, vec3f(0.0, 1.0, 0.0))));
  let n = streakRound(d, 4.0, 0.13, s.footprint / r);
  // A broad, soft sheen under the fine rays.
  let sheen = noise(vec3f(d * 0.35, 0.6), 0.0).x * 0.07;
  (*o).N = normalize(mix(s.N, grooves(s, s.N, vec3f(d.x, 0.0, d.y), n.x * 0.2 + sheen), top));
  (*o).albedo = mix(m.baseColor, m.baseColor * vec3f(0.2, 0.22, 0.3), smoothstep(0.3, 0.84, r));
  (*o).roughness = dulled(m.roughness, 0.2, n.y);
  // Printed minutes: 60 strokes and a fine ring, in white enamel that sits just proud of the lacquer.
  let turn = atan2(p.x, -p.z) / TAU_W * 60.0;
  let off = abs(turn - round(turn)) * TAU_W / 60.0 * r;
  let hour = step(abs(fract(round(turn) / 5.0 + 0.5) - 0.5), 0.01);
  let f = max(s.footprint, 0.0004);
  let w = mix(0.0016, 0.0032, hour);
  let inner = mix(0.79, 0.782, hour);
  let line = (1.0 - smoothstep(w - f * 0.5, w + f * 0.5, off)) * smoothstep(inner, inner + f, r) * (1.0 - smoothstep(0.812, 0.812 + f, r));
  let ink = line * top * smoothstep(0.255, 0.26, distance(p.xz, vec2f(0.0, 0.47)));
  (*o).albedo = mix((*o).albedo, vec3f(0.78, 0.77, 0.74), ink);
  (*o).metallic = mix(1.0, 0.0, ink);
  (*o).roughness = mix((*o).roughness, 0.4, ink);
}
const TAU_W = 6.2831853;`,
);

registerSurface(
  'stripes',
  /* wgsl */ `
/// Geneva stripes: broad shallow scallops cut by a wheel that crosses the metal in arcs.
fn surface_stripes(s: SurfaceIn, m: Material, o: ptr<function, Surface>) {
  let p = s.O.xz;
  let across = normalize(vec2f(0.86, 0.51));
  let width = 0.088;
  let x = dot(p, across) / width;
  let u = fract(x) - 0.5;
  let v = dot(p, vec2f(-across.y, across.x));
  let k = flat01(s);
  // Inside one band the wheel's marks are arcs, so they turn as they cross it.
  let g = across + vec2f(-across.y, across.x) * (u * 1.5);
  let mark = streak((v + u * u * 0.06) * 2.1 + floor(x) * 0.37, 0.2, s.footprint * 2.1);
  let up = sign(dot(s.Ng, normalToWorld(s.inst, vec3f(0.0, 1.0, 0.0))));
  let ax = normalToWorld(s.inst, vec3f(across.x, 0.0, across.y));
  // Each band dips and comes back up over a short slope. A sudden jump would break into dots at a distance.
  let tilt = mix(u / 0.4, (0.5 - abs(u)) / 0.1 * sign(u), step(0.4, abs(u)));
  let scallop = normalize(s.N - ax * (tilt * 0.13 * detailFade(width * 0.4, s.footprint)));
  let N = grooves(s, scallop, vec3f(g.x, 0.0, g.y), mark.x * m.params.x * up);
  let seam = (1.0 - smoothstep(0.0, 0.05 + s.footprint / width, 0.5 - abs(u))) * detailFade(width * 0.3, s.footprint);
  (*o).N = normalize(mix(s.N, N, k));
  (*o).roughness = mix(0.09, dulled(m.roughness, m.params.x, mark.y), k);
  (*o).albedo = m.baseColor * (1.0 - 0.3 * seam * k);
}`,
);

registerSurface(
  'perlage',
  /* wgsl */ `
/// Overlapping spots ground with a small rotating peg, each laid over the one before.
fn surface_perlage(s: SurfaceIn, m: Material, o: ptr<function, Surface>) {
  let gap = 0.062;
  let q = s.O.xz / gap;
  let c = floor(q);
  var best = vec2f(0.0);
  var order = -1.0;
  for (var j = -1; j <= 1; j++) {
    for (var i = -1; i <= 1; i++) {
      let id = c + vec2f(f32(i), f32(j));
      let mid = id + 0.5 + 0.06 * (vec2f(u2f(hash3(vec3u(vec3i(vec2i(id), 3) + 200))), u2f(hash3(vec3u(vec3i(vec2i(id), 9) + 200)))) - 0.5);
      let e = q - mid;
      let rank = id.x + id.y * 64.0 + 4096.0;
      if (dot(e, e) < 0.62 && rank > order) { order = rank; best = e; }
    }
  }
  let r = max(length(best), 0.02);
  let k = flat01(s);
  let n = streak(r * 0.23 + order * 0.173, 0.5, s.footprint * 0.23 / gap);
  let up = sign(dot(s.Ng, normalToWorld(s.inst, vec3f(0.0, 1.0, 0.0))));
  let N = grooves(s, s.N, vec3f(-best.y, 0.0, best.x) / r, (n.x * m.params.x + 0.1 * (r - 0.4)) * up);
  (*o).N = normalize(mix(s.N, N, k * detailFade(gap, s.footprint)));
  (*o).roughness = mix(0.12, dulled(m.roughness, m.params.x, max(n.y, 1.0 - detailFade(gap, s.footprint))), k);
  (*o).albedo = m.baseColor * (1.0 - 0.22 * k * smoothstep(0.7, 0.785, r));
}`,
);

registerSurface(
  'leather',
  /* wgsl */ `
fn hide(p: vec3f) -> f32 {
  let a = noise(p * 1.7, 0.0);
  let b = noise(p * 5.1, 0.0);
  return a.y * 0.0042 + a.z * 0.0022 + b.y * 0.0012;
}
/// uv: -1..1 across the strap, distance along it.
fn surface_leather(s: SurfaceIn, m: Material, o: ptr<function, Surface>) {
  let p = s.O;
  let t = basis(s.Ng);
  let e = max(0.0025, s.footprint);
  let h = hide(p);
  let to = mat3x3f(dirToObject(s.inst, t[0]), dirToObject(s.inst, t[1]), dirToObject(s.inst, t[2]));
  var grad = (t[0] * (hide(p + to[0] * e) - h) + t[1] * (hide(p + to[1] * e) - h)) / e;
  let x = abs(s.uv.x);
  // A line of slanted stitches near each edge, pulled down into the leather.
  let v = fract(s.uv.y / 0.062) - 0.5;
  let d = length(vec2f((x - 0.86) * 0.45 + v * 0.008, max(abs(v) - 0.27, 0.0) * 0.062));
  let f = max(s.footprint, 0.0006);
  let thread = 1.0 - smoothstep(0.0065 - f, 0.0065 + f, d);
  let dent = exp(-sq((x - 0.86) * 0.45 / 0.016));
  (*o).N = bumpNormal(s.N, grad * detailFade(0.03, s.footprint) * (1.0 - thread));
  let worn = noise(p * 0.6, 0.0).x;
  (*o).albedo = mix(m.baseColor * (1.0 + 0.35 * worn + h * 40.0) * (1.0 - 0.45 * dent), vec3f(0.34, 0.27, 0.19), thread);
  (*o).roughness = mix(m.roughness + 0.1 * worn - h * 12.0, 0.7, thread);
  (*o).occlusion = 1.0 - 0.4 * dent * (1.0 - thread);
}`,
);
