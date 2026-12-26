// Snow that clings where none can lie: on doors, windows, nose and tail, on every ledge, and in the wheels.
struct Clung {
  crust: f32,      // snow with an edge and a thickness, 0..1
  veil: f32,       // powder and hoarfrost between, 0..1
  high: f32,       // thickness above the edge, about 0..1
  tilt: vec3f,     // how its surface leans, in the car's own axes
  shade: f32,
}
/// `q` and `face` in the axes of the car or the wheel, `much` 0..1.2 is how much of it is left there, `ledge` 1 where it can lie.
fn clung(q: vec3f, face: vec3f, much: f32, ledge: f32) -> Clung {
  var c: Clung;
  let a = abs(face);
  // Laid on from the side that it is seen from.
  var on = vec2f(q.z, q.y);
  var u = vec3f(0.0, 0.0, 1.0);
  var w = vec3f(0.0, 1.0, 0.0);
  if (a.y > max(a.x, a.z)) { on = q.xz; u = vec3f(1.0, 0.0, 0.0); w = vec3f(0.0, 0.0, 1.0); }
  else if (a.z > a.x) { on = q.xy; u = vec3f(1.0, 0.0, 0.0); }
  // Wind has drawn it out a little along the car, and it has slipped down in tongues.
  let e = textureSampleLevel(snowTex, sWrap, on * mix(vec2f(0.42, 0.75), vec2f(0.9, 1.1), ledge) + 0.31, SNOW_SOFT, 1.0);
  let f = textureSample(snowTex, sWrap, on.yx / 0.41 + 0.17, SNOW_LUMPS);
  let g = textureSample(snowTex, sWrap, on / 0.085, SNOW_GRIT);
  let h = textureSample(snowTex, sWrap, on.yx / 0.031, SNOW_GRIT);
  c.high = much - 0.5 + (e.z - 0.5) * 1.1 + (f.z - 0.5) * mix(0.17, 0.6, ledge) + (g.z - 0.5) * mix(0.22, 0.16, ledge);
  // Where it lies it ends in an edge. On what is steep it thins out grain by grain.
  let thin = smoothstep(-0.12, 0.36, c.high + (h.z - 0.5) * 0.34);
  c.crust = mix(thin, smoothstep(0.0, 0.055, c.high), ledge);
  c.veil = smoothstep(-0.6, 0.1, c.high) * mix(0.30, 0.6, ledge) * smoothstep(0.25, 0.7, h.z + much * 0.35);
  // Steep at its edge, soft and rounded farther in.
  let k = mix(mix(0.8, 1.7, ledge), 0.5, smoothstep(0.0, 0.35, c.high));
  let lean = ((e.xy - 0.5) * 0.9 + (f.yx - 0.5) * vec2f(1.0, -1.0) * 0.8) * k + (g.xy - 0.5) * 0.22;
  c.tilt = (u * lean.x - w * lean.y) * mix(1.0, 0.7, ledge);
  c.shade = mix(mix(0.86, 0.62, ledge), 1.0, smoothstep(0.0, 0.16, c.high)) * mix(0.72, 1.0, e.w) * mix(0.8, 1.0, f.w);
  return c;
}
