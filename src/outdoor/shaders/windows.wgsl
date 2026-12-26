/// The reading lamp in the roof, between the seats: the way to it from a place in the car, and how much of its light gets there.
fn readingLamp(p: vec3f, open: f32) -> vec4f {
  let to = vec3f(0.02, 1.26, -0.30) - p;
  let r2 = dot(to, to);
  let s = to / sqrt(r2);
  // It shines downwards, and little of it reaches the corners that the windows light least.
  return vec4f(s, smoothstep(-0.05, 0.35, s.y) / (r2 + 0.05) * mix(0.35, 1.0, smoothstep(0.0, 0.05, open)));
}
const READING = vec3f(0.62, 0.50, 0.35);
/// How much of a window a ray from inside the car runs into, 0..1. Lines and widths in the car's own metres.
fn windowAt(p: vec3f, r: vec3f, rough: f32) -> f32 {
  let side = select(-0.66, 0.66, r.x > 0.0);
  let ts = (side - p.x) / select(r.x, 1e-4, abs(r.x) < 1e-4);
  // Windscreen: a leaning plane.
  let f = vec3f(0.0, 0.846, -0.533);
  let df = dot(f, r);
  let tf = select(1e3, (0.846 * 0.895 + 0.533 * 0.862 - dot(f, p)) / df, df > 1e-3);
  let tb = select(1e3, (1.45 - p.z) / r.z, r.z > 1e-3);
  let t = min(max(ts, 0.0), min(tf, tb));
  let q = p + r * t;
  let s = 0.012 + rough * 0.45 * min(t, 1.0);
  let seen = vec4f(smoothstep(0.86 - s, 0.86 + s, q.y), smoothstep(1.20 + s, 1.20 - s, q.y), 0.0, 0.0);
  if (tf <= t) { return seen.x * smoothstep(1.24 + s, 1.24 - s, q.y) * smoothstep(0.62 + s, 0.62 - s, abs(q.x)); }
  if (tb <= t) { return 0.7 * smoothstep(0.93 - s, 0.93 + s, q.y) * seen.y * smoothstep(0.52 + s, 0.52 - s, abs(q.x)); }
  let post = smoothstep(0.05 - s, 0.05 + s, abs(q.z - 0.36));
  return seen.x * seen.y * smoothstep(-0.66 - s, -0.66 + s, q.z) * smoothstep(1.02 + s, 1.02 - s, q.z) * post;
}
