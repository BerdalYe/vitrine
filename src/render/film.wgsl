#include "common"
struct Params {
  exposure: f32, bloom: f32, grain: f32, vignette: f32,
  frame: f32, aspect: f32, refine: f32, sharpen: f32,
  saturation: f32, contrast: f32, fringe: f32, tanY: f32,
  punch: f32, more0: f32, more1: f32, more2: f32,
}
@group(1) @binding(0) var<uniform> params: Params;
@group(1) @binding(1) var src: texture_2d<f32>;
@group(1) @binding(2) var bloomTex: texture_2d<f32>;
@group(1) @binding(3) var refined: texture_2d<f32>;
@group(1) @binding(4) var refinedBloom: texture_2d<f32>;
@group(1) @binding(5) var smp: sampler;
#if ADAPT
struct Eye { usual: f32, strength: f32, brighter: f32, darker: f32 }   // average light that needs no change, share made up for, most stops up and down
@group(1) @binding(6) var<storage, read> seen: array<f32>;
@group(1) @binding(7) var<uniform> eyes: Eye;
#endif

// AgX film response (Troy Sobotka), with the polynomial fit by Benjamin Wrensch. Bright colours
// lose saturation the way film does instead of clipping to neon.
fn agx(c: vec3f) -> vec3f {
  let m = mat3x3f(
    0.842479062253094, 0.0423282422610123, 0.0423756549057051,
    0.0784335999999992, 0.878468636469772, 0.0784336,
    0.0792237451477643, 0.0791661274605434, 0.879142973793104);
  let x = sat3((log2(max(m * c, vec3f(1e-10))) + 12.47393) / (4.026069 + 12.47393));
  let x2 = x * x;
  let x4 = x2 * x2;
  return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
}
fn agxOut(c: vec3f) -> vec3f {
  let m = mat3x3f(
    1.19687900512017, -0.0528968517574562, -0.0529716355144438,
    -0.0980208811401368, 1.15190312990417, -0.0980434501171241,
    -0.0990297440797205, -0.0989611768448433, 1.15107367264116);
  return m * c;
}
// The curve of the ACES reference, as fitted by Stephen Hill: harder than AgX, with deeper colours and bright lights that
// stay bright for longer. Already coded for the screen.
fn aces(c: vec3f) -> vec3f {
  let into = mat3x3f(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);
  let back = mat3x3f(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);
  let v = into * (c * 1.2);
  let x = sat3(back * ((v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.4329510) + 0.238081)));
  return select(1.055 * pow(x, vec3f(1.0 / 2.4)) - 0.055, x * 12.92, x <= vec3f(0.0031308));
}
/// The picture with bloom and nothing else: enough where only one colour of it is wanted, a little to the side.
fn plain(uv: vec2f) -> vec3f { return mix(textureSampleLevel(src, smp, uv, 0.0).rgb, textureSampleLevel(bloomTex, smp, uv, 0.0).rgb, params.bloom); }
fn picture(uv: vec2f) -> vec3f { return sharpened(uv, textureSampleLevel(src, smp, uv, 0.0).rgb, textureSampleLevel(bloomTex, smp, uv, 0.0).rgb); }
/// The same for a place where picture and bloom are known already.
fn sharpened(uv: vec2f, c: vec3f, glow: vec3f) -> vec3f {
  let t = 1.0 / vec2f(textureDimensions(src));
  // Contrast-adaptive sharpening restores the bite that temporal filtering takes away.
  let n = textureSampleLevel(src, smp, uv - vec2f(0.0, t.y), 0.0).rgb;
  let s = textureSampleLevel(src, smp, uv + vec2f(0.0, t.y), 0.0).rgb;
  let e = textureSampleLevel(src, smp, uv + vec2f(t.x, 0.0), 0.0).rgb;
  let w = textureSampleLevel(src, smp, uv - vec2f(t.x, 0.0), 0.0).rgb;
  let lo = min(c, min(min(n, s), min(e, w)));
  let hi = max(c, max(max(n, s), max(e, w)));
  let amount = params.sharpen * sat(1.0 - max3(hi - lo) / max(max3(hi), 1e-4));
  let sharp = clamp(c + (4.0 * c - n - s - e - w) * 0.25 * amount, lo, hi);
  let live = mix(sharp, glow, params.bloom);
  if (params.refine <= 0.0) { return live; }
  let still = mix(textureSampleLevel(refined, smp, uv, 0.0).rgb, textureSampleLevel(refinedBloom, smp, uv, 0.0).rgb, params.bloom);
  return mix(live, still, params.refine);
}
@fragment fn fs(v: FsIn) -> @location(0) vec4f {
  let q = (v.uv - 0.5) * vec2f(params.aspect, 1.0);
  let r2 = dot(q, q);
  let raw = textureSampleLevel(src, smp, v.uv, 0.0).rgb;
  let glow = textureSampleLevel(bloomTex, smp, v.uv, 0.0).rgb;
  var c = sharpened(v.uv, raw, glow);
  if (params.fringe > 0.0) {
    // Grows towards the corners by the same amount on every screen shape, however wide.
    let corner = 0.25 * (params.aspect * params.aspect + 1.0);
    let o = (v.uv - 0.5) * (r2 / corner) * params.fringe * min(1.0, 1.6 / params.aspect);
    if (params.refine > 0.0) {
      c = vec3f(picture(v.uv - o).r, c.g, picture(v.uv + o).b);
    } else if (dot(o, o) * sq(f32(textureDimensions(src).x)) > 0.02) {
      let sharp = c - mix(raw, glow, params.bloom);
      c = max(vec3f(plain(v.uv - o).r + sharp.r, c.g, plain(v.uv + o).b + sharp.b), vec3f(0.0));
    }
  }
  // Natural light falloff towards the corners of a real lens.
  let cos2 = 1.0 / (1.0 + r2 * 4.0 * params.tanY * params.tanY);
  c *= mix(1.0, cos2 * cos2, params.vignette);
  var exposure = params.exposure;
#if ADAPT
  let off = (eyes.usual - log2(params.exposure) - seen[0]) * eyes.strength;
  exposure *= exp2(clamp(off, -eyes.darker, eyes.brighter));
  // Light that has gone through the film once is thrown back at it from behind, and red gets farthest.
  c += glow * vec3f(0.020, 0.0062, 0.0016);
#endif
  var x = agx(max(c * exposure, vec3f(0.0)));
  let l = luminance(x);
  x = pow(max(x, vec3f(0.0)), vec3f(params.contrast));
  x = mix(vec3f(luminance(x)), x, params.saturation);
  x = agxOut(x);
  if (params.punch > 0.0) {
    var y = pow(aces(c * exposure), vec3f(params.contrast / 1.2));
    y = mix(vec3f(luminance(y)), y, params.saturation / 1.14);
    x = mix(x, y, params.punch);
  }
  // Film grain sits in the mid-tones; the final term is dither against banding.
  let h = pcg(u32(v.pos.x) + pcg(u32(v.pos.y) + pcg(u32(params.frame))));
  let g = u2f(h) + u2f(pcg(h)) - 1.0;
  x += g * params.grain * (0.25 + 1.5 * l * (1.0 - l));
  x += (u2f(pcg(h + 7u)) - 0.5) / 255.0;
  return vec4f(sat3(x), 1.0);
}
