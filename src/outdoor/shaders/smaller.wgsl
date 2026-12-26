// The sky without its detail: every dot is the mean of the square it stands for.
@group(1) @binding(0) var src: texture_2d<f32>;
@group(1) @binding(1) var smp: sampler;
@fragment fn fs(v: FsIn) -> @location(0) vec4f {
  let cell = vec2f(1.0 / 256.0, 1.0 / 64.0);
  var c = vec4f(0.0);
  for (var y = 0; y < 4; y++) {
    for (var x = 0; x < 4; x++) { c += textureSampleLevel(src, smp, v.uv + (vec2f(f32(x), f32(y)) - 1.5) * 0.375 * cell, 0.0); }
  }
  return c / 16.0;
}
