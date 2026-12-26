import { registerSurface } from './material';

/**
 * Built-in procedural surfaces. They are solid textures evaluated in 3D, so they need no UVs, no
 * downloads, and continue through a cut or a break.
 */

/** Cast concrete. params: panel width, panel height (metres, 0 for none), wetness 0..1, brightness. */
registerSurface(
  'concrete',
  /* wgsl */ `
fn concreteJoints(q: vec2f, panel: vec2f, foot: f32) -> vec2f {
  // x: depth of joints and tie holes, y: darkening
  let c = abs(fract(q / panel) - 0.5) * panel;
  let edge = min(panel.x * 0.5 - c.x, panel.y * 0.5 - c.y);
  let soft = max(0.0025, foot);
  let joint = 1.0 - smoothstep(0.0025, 0.0025 + soft, edge);
  let t = abs(abs(fract(q / panel) - 0.5) - vec2f(0.29, 0.26)) * panel;
  let r = length(t);
  let hole = 1.0 - smoothstep(0.013, 0.013 + soft, r);
  return vec2f(joint * 0.5 + hole, max(joint * 0.55, hole * 0.8));
}
/// Returns height in metres and how much of a casting void is here. One lookup feeds both.
fn concreteHeight(p: vec3f, size: f32, foot: f32, lod: f32) -> vec2f {
  let n = noise(p * 0.9, lod);
  let pit = smoothstep(size, size + 0.09, n.y) * detailFade(0.02, foot);
  var h = n.z * 0.0005 - pit * 0.0032;
  if (foot < 0.0012) { h += noise(p * 3.7, 1.0).z * 0.0002; }
  return vec2f(h, pit);
}
fn surface_concrete(s: SurfaceIn, m: Material, o: ptr<function, Surface>) {
  let p = s.P;
  let broad = noise(p * 0.045 + 0.31, 0.0);
  let mid = noise(p * 0.17 + 0.7, 0.0);
  let streak = noise(p * vec3f(0.31, 0.022, 0.31) + 0.13, 0.0);
  var tone = 1.0 + broad.x * 0.34 + mid.x * 0.22;
  let wall = 1.0 - abs(s.Ng.y);
  tone *= 1.0 - wall * smoothstep(0.12, 0.75, streak.x) * 0.38;
  var pit = 0.0;
  if (s.footprint < 0.012) {
    // Relief from differences along the surface; skipped where it would be smaller than a pixel.
    let e = max(0.0016, s.footprint);
    let t = basis(s.Ng);
    let size = 0.80 + 0.12 * broad.z;
    let lod = max(log2(s.footprint * 128.0 * 0.9), 0.0);
    let h = concreteHeight(p, size, s.footprint, lod);
    let hx = concreteHeight(p + t[0] * e, size, s.footprint, lod).x - h.x;
    let hy = concreteHeight(p + t[1] * e, size, s.footprint, lod).x - h.x;
    (*o).N = bumpNormal(s.N, (t[0] * hx + t[1] * hy) / e);
    pit = h.y;
  }
  tone *= 1.0 - pit * 0.55;
  var occ = 1.0 - pit * 0.6;
  if (m.params.x > 0.0) {
    let a = abs(s.Ng);
    var q = p.xz;
    if (a.x > a.y && a.x > a.z) { q = p.zy; } else if (a.z > a.y) { q = p.xy; }
    let panel = m.params.xy;
    let j = concreteJoints(q, panel, s.footprint);
    let id = floor(q / panel);
    // Every pour cures a little differently.
    tone *= 0.93 + 0.14 * u2f(hash3(vec3u(vec3i(vec2i(id), i32(dot(a, vec3f(3.0, 5.0, 7.0)))) + 100)));
    tone *= 1.0 - j.y * 0.75;
    occ *= 1.0 - j.y * 0.8;
  }
  let warm = mix(vec3f(0.93, 0.98, 1.04), vec3f(1.06, 1.0, 0.92), sat(0.5 + broad.w * 0.9));
  let wet = m.params.z * smoothstep(-0.25, 0.35, mid.x + broad.x * 0.6 + m.params.z - 0.5);
  (*o).albedo = m.baseColor * tone * warm * mix(1.0, 0.45, wet) * (1.0 + m.params.w);
  (*o).roughness = mix(m.roughness + mid.z * 0.08 - broad.w * 0.05, 0.09, wet);
  (*o).N = normalize(mix((*o).N, s.N, wet * 0.9));
  (*o).occlusion = occ;
}`,
);

/** Black marble with white calcite veins. params.x: polish wear 0..1. params.y = 1 for pieces from
 *  `fractureSlab`, whose broken faces have uv.x = 1. */
registerSurface(
  'marble',
  /* wgsl */ `
/// Veins are cracks that healed: long sheets through the stone, roughly parallel, some missing, some wide.
/// n is the direction across them, gap the usual distance between two, in metres.
fn marbleSheets(p: vec3f, n: vec3f, gap: f32, width: f32, foot: f32, seed: f32) -> vec2f {
  let slow = noise(p * 0.11 + seed, 0.0);
  let fast = noise(p * 0.47 + seed, 0.0);
  let t = (dot(p, n) + slow.x * 0.38 + fast.x * 0.05 + noise(p * 2.3 + seed, 0.0).x * 0.007) / gap;
  let k = round(t);
  let r = pcg(u32(i32(k) + 512) + u32(seed * 64.0) * 97u);
  let h = u2f(r);
  let d = abs(t - k - 0.62 * (u2f(pcg(r)) - 0.5)) * gap;
  // Each sheet has its own width, and swells and pinches along its length until it closes up.
  let along = noise(p * 0.7 + seed + 0.37, 0.0);
  let w = width * (0.12 + 3.0 * h * h * h) * smoothstep(-0.3, 0.4, along.x + 0.6 * along.z + 0.9 * (h - 0.55));
  let soft = w + foot * 0.7 + 1e-5;
  return vec2f(exp(-d * d / (soft * soft)) * w / soft, exp(-d / (6.0 * width + foot)) * smoothstep(0.35, 1.0, h));
}
fn surface_marble(s: SurfaceIn, m: Material, o: ptr<function, Surface>) {
  let p = s.O + vec3f(3.1, 1.7, 0.4);
  let cloud = noise(p * 0.33, 0.0);
  let main = marbleSheets(p, normalize(vec3f(0.62, -0.74, 0.28)), 0.21, 0.0036, s.footprint, 0.0);
  let cross = marbleSheets(p, normalize(vec3f(0.9, 0.3, -0.3)), 0.37, 0.0013, s.footprint, 3.0);
  let hair = marbleSheets(p, normalize(vec3f(0.4, -0.9, 0.2)), 0.075, 0.0005, s.footprint, 7.0);
  let smoke = max(main.y, cross.y * 0.5);
  let v = max(main.x, max(cross.x * 0.85, hair.x * 0.55));
  let grey = m.baseColor * (1.0 + cloud.x * 0.7 + cloud.z * 0.2 + 0.2 * smoke) + vec3f(0.002) * smoothstep(0.1, 0.6, cloud.w);
  let calcite = vec3f(0.74, 0.72, 0.68);
  let broken = sat(s.uv.x) * m.params.y;
  (*o).albedo = mix(grey, calcite, sat(v) * 0.92);
  let smudge = noise(p * 0.75 + 0.11, 0.0).x * 0.5 + noise(p * 2.4, 0.0).z * 0.5;
  (*o).roughness = m.roughness + (0.008 + 0.05 * m.params.x) * smoothstep(-0.1, 0.55, smudge) + v * 0.03;
  if (broken > 0.01) {
    let e = max(0.0012, s.footprint);
    let q = p * 1.6;
    let c = noise(q, 0.0).yz;
    let g = vec3f(
      dot(noise(q + vec3f(e * 1.6, 0.0, 0.0), 0.0).yz - c, vec2f(0.0035, 0.0016)),
      dot(noise(q + vec3f(0.0, e * 1.6, 0.0), 0.0).yz - c, vec2f(0.0035, 0.0016)),
      dot(noise(q + vec3f(0.0, 0.0, e * 1.6), 0.0).yz - c, vec2f(0.0035, 0.0016))) / e;
    (*o).N = normalize(mix(s.N, bumpNormal(s.N, g * detailFade(0.01, s.footprint)), broken));
    // Fresh breaks scatter light at crystal faces, so they look dusty and paler than the polish.
    (*o).albedo = mix((*o).albedo, (*o).albedo * 1.6 + vec3f(0.045, 0.046, 0.05) * (1.0 + 0.5 * c.y), broken);
    (*o).roughness = mix((*o).roughness, 0.55 + 0.2 * c.y, broken);
    (*o).occlusion = 1.0 - broken * 0.35 * smoothstep(0.3, -0.5, c.x);
  }
}`,
);

/** Tag for water: the renderers give it waves, reflection, refraction and caustics themselves. */
registerSurface('water', `fn surface_water(s: SurfaceIn, m: Material, o: ptr<function, Surface>) { (*o).roughness = 0.03; }`);
