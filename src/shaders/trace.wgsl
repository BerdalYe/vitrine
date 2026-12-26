#include "scene"

struct Hit { t: f32, u: f32, v: f32, inst: u32, tri: u32 }

fn slab(lo: vec3f, hi: vec3f, o: vec3f, inv: vec3f, tmax: f32) -> f32 {
  let a = (lo - o) * inv;
  let b = (hi - o) * inv;
  let n = min(a, b);
  let f = max(a, b);
  let t0 = max(max(n.x, n.y), max(n.z, 0.0));
  let t1 = min(min(f.x, f.y), min(f.z, tmax));
  return select(INF, t0, t0 <= t1);
}
fn safeInv(d: vec3f) -> vec3f {
  return 1.0 / select(d, vec3f(1e-12), abs(d) < vec3f(1e-12));
}

/// Two-level traversal: instance tree at node 0, one tree per mesh. Directions keep their length when
/// moved to object space, so `t` means the same thing in both.
/// `only` >= 0 restricts the test to that instance.
fn traceImpl(o: vec3f, d: vec3f, tmax: f32, mask: u32, anyHit: bool, only: i32) -> Hit {
  var hit = Hit(tmax, 0.0, 0.0, 0xffffffffu, 0u);
  var stack: array<u32, 40>;
  var sp = 0u;
  var node = 0u;
  var inBlas = false;
  var blasBase = 0u;
  var inst = 0u;
  var ro = o;
  var rd = d;
  var inv = safeInv(d);
  let worldInv = inv;

  if (only >= 0) {
    inst = u32(only);
    ro = toObject(inst, o);
    rd = dirToObject(inst, d);
    inv = safeInv(rd);
    node = instances[inst].bvhRoot;
    inBlas = true;
  } else if (frame.instanceCount == 0u) { return hit; }

  for (var guard = 0u; guard < 2048u; guard++) {
    let left = bvh[node].left;
    let count = bvh[node].count;
    var popped = false;
    if (count == 0u) {
      var a = left;
      var b = left + 1u;
      var ta = slab(bvh[a].lo, bvh[a].hi, ro, inv, hit.t);
      var tb = slab(bvh[b].lo, bvh[b].hi, ro, inv, hit.t);
      if (tb < ta) { let t = ta; ta = tb; tb = t; let n = a; a = b; b = n; }
      if (ta < INF) {
        node = a;
        if (tb < INF) { stack[sp] = b; sp++; }
      } else { popped = true; }
    } else if (inBlas) {
      for (var i = 0u; i < count; i++) {
        let k = left + i * 3u;
        let p0 = vertices[indices[k] * 2u].xyz;
        let e1 = vertices[indices[k + 1u] * 2u].xyz - p0;
        let e2 = vertices[indices[k + 2u] * 2u].xyz - p0;
        let pv = cross(rd, e2);
        let det = dot(e1, pv);
        if (abs(det) < 1e-14) { continue; }
        let f = 1.0 / det;
        let s = ro - p0;
        let u = f * dot(s, pv);
        if (u < 0.0 || u > 1.0) { continue; }
        let q = cross(s, e1);
        let v = f * dot(rd, q);
        if (v < 0.0 || u + v > 1.0) { continue; }
        let t = f * dot(e2, q);
        if (t > 0.0 && t < hit.t) {
          hit = Hit(t, u, v, inst, k);
          if (anyHit) { return hit; }
        }
      }
      popped = true;
    } else {
      let id = left;
      let f = instances[id].flags;
      // What casts no shadow in the live picture casts none here either.
      if ((f & mask) != 0u && !(anyHit && (f & FLAG_NO_SHADOW) != 0u)) {
        inst = id;
        ro = toObject(id, o);
        rd = dirToObject(id, d);
        inv = safeInv(rd);
        inBlas = true;
        blasBase = sp;
        node = instances[id].bvhRoot;
      } else { popped = true; }
    }
    if (popped) {
      if (inBlas && sp == blasBase) {
        if (only >= 0) { return hit; }
        inBlas = false;
        ro = o; rd = d; inv = worldInv;
      }
      if (sp == 0u) { return hit; }
      sp--;
      node = stack[sp];
    }
  }
  return hit;
}

fn traceRay(o: vec3f, d: vec3f, tmax: f32, mask: u32) -> Hit { return traceImpl(o, d, tmax, mask, false, -1); }
fn occluded(o: vec3f, d: vec3f, tmax: f32, mask: u32) -> bool {
  return traceImpl(o, d, tmax, mask, true, -1).inst != 0xffffffffu;
}

struct HitGeo { P: vec3f, O: vec3f, Ng: vec3f, N: vec3f, T: vec3f, B: vec3f, uv: vec2f, uvDensity: f32 }

fn hitGeometry(h: Hit) -> HitGeo {
  let a = indices[h.tri] * 2u;
  let b = indices[h.tri + 1u] * 2u;
  let c = indices[h.tri + 2u] * 2u;
  let w = 1.0 - h.u - h.v;
  let pa = vertices[a]; let pb = vertices[b]; let pc = vertices[c];
  let na = vertices[a + 1u]; let nb = vertices[b + 1u]; let nc = vertices[c + 1u];
  var g: HitGeo;
  g.O = pa.xyz * w + pb.xyz * h.u + pc.xyz * h.v;
  g.P = toWorld(h.inst, g.O);
  let cr = cross(pb.xyz - pa.xyz, pc.xyz - pa.xyz);
  g.Ng = normalToWorld(h.inst, normalize(cr));
  g.N = normalToWorld(h.inst, normalize(na.xyz * w + nb.xyz * h.u + nc.xyz * h.v));
  g.uv = vec2f(pa.w, na.w) * w + vec2f(pb.w, nb.w) * h.u + vec2f(pc.w, nc.w) * h.v;
  let e1 = vec2f(pb.w - pa.w, nb.w - na.w);
  let e2 = vec2f(pc.w - pa.w, nc.w - na.w);
  let det = e1.x * e2.y - e1.y * e2.x;
  g.uvDensity = sqrt(abs(det) / max(length(cr), 1e-12));
  let p1 = toWorld(h.inst, pb.xyz) - toWorld(h.inst, pa.xyz);
  let p2 = toWorld(h.inst, pc.xyz) - toWorld(h.inst, pa.xyz);
  let k = select(-1.0, 1.0, det >= 0.0);
  g.T = (p1 * e2.y - p2 * e1.y) * k;
  g.B = (p2 * e1.x - p1 * e2.x) * k;
  return g;
}
/// Pushes a ray origin off the surface to the side of `n`.
fn offsetRay(p: vec3f, n: vec3f) -> vec3f {
  return p + n * max(2e-4, 2e-5 * max3(abs(p)));
}
