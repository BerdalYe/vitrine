// The car as one solid thing for everything that flies. As in hull.ts. Whoever asks brings `hullTex` and `smp` along.
const HULL_LOW = vec3f(-1.32, -0.06, -2.64);
const HULL_SIZE = vec3f(2.64, 1.92, 5.28);
const HULL_FAR = 0.7;
/// Which way is out of the car, and how many metres it is to its surface, less than nothing inside. `q` is in the car's own
/// metres: right, up, back.
fn hullAt(q: vec3f) -> vec4f {
  let u = (q - HULL_LOW) / HULL_SIZE;
  if (any(u < vec3f(0.0)) || any(u > vec3f(1.0))) { return vec4f(0.0, 1.0, 0.0, HULL_FAR); }
  let v = textureSampleLevel(hullTex, smp, u, 0.0);
  return vec4f(v.xyz / max(length(v.xyz), 1e-3), v.w * HULL_FAR);
}
