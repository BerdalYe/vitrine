#include "common"

fn ggxD(nh: f32, a: f32) -> f32 {
  let a2 = a * a;
  let d = (nh * a2 - nh) * nh + 1.0;
  return a2 / (PI * d * d);
}
/// Height-correlated Smith visibility, including the 1/(4 nl nv).
fn ggxV(nl: f32, nv: f32, a: f32) -> f32 {
  let a2 = a * a;
  let gv = nl * sqrt(nv * nv * (1.0 - a2) + a2);
  let gl = nv * sqrt(nl * nl * (1.0 - a2) + a2);
  return 0.5 / max(gv + gl, 1e-6);
}
fn smithG1(nx: f32, a: f32) -> f32 {
  let a2 = a * a;
  return 2.0 * nx / (nx + sqrt(a2 + (1.0 - a2) * nx * nx));
}
fn schlick(f0: vec3f, c: f32) -> vec3f { return f0 + (1.0 - f0) * pow(1.0 - c, 5.0); }

/// Exact unpolarised dielectric reflectance. `eta` is n_transmitted / n_incident.
fn fresnelDielectric(c: f32, eta: f32) -> f32 {
  let g2 = eta * eta - 1.0 + c * c;
  if (g2 <= 0.0) { return 1.0; }
  let g = sqrt(g2);
  let a = (g - c) / (g + c);
  let b = (c * (g + c) - 1.0) / (c * (g - c) + 1.0);
  return 0.5 * a * a * (1.0 + b * b);
}

/// Visible-normal sampling of GGX by spherical caps (Dupuy & Benyoub 2023). Local frame, z up.
fn sampleVndf(wi: vec3f, a: f32, xi: vec2f) -> vec3f {
  let w = normalize(vec3f(wi.xy * a, wi.z));
  let phi = 2.0 * PI * xi.x;
  let z = (1.0 - xi.y) * (1.0 + w.z) - w.z;
  let s = sqrt(clamp(1.0 - z * z, 0.0, 1.0));
  let h = vec3f(s * cos(phi), s * sin(phi), z) + w;
  return normalize(vec3f(h.xy * a, max(h.z, 1e-6)));
}
fn cosineHemisphere(xi: vec2f) -> vec3f {
  let r = sqrt(xi.x);
  let p = 2.0 * PI * xi.y;
  return vec3f(r * cos(p), r * sin(p), sqrt(max(0.0, 1.0 - xi.x)));
}

/// Henyey-Greenstein phase function; `c` is the cosine between incoming and outgoing travel directions.
fn phaseHG(c: f32, g: f32) -> f32 {
  let d = 1.0 + g * g - 2.0 * g * c;
  return (1.0 - g * g) / (4.0 * PI * d * sqrt(max(d, 1e-6)));
}
fn samplePhaseHG(w: vec3f, g: f32, xi: vec2f) -> vec3f {
  var c = 1.0 - 2.0 * xi.x;
  if (abs(g) > 1e-3) {
    let s = (1.0 - g * g) / (1.0 - g + 2.0 * g * xi.x);
    c = (1.0 + g * g - s * s) / (2.0 * g);
  }
  let r = sqrt(max(0.0, 1.0 - c * c));
  let p = 2.0 * PI * xi.y;
  return basis(w) * vec3f(r * cos(p), r * sin(p), c);
}
