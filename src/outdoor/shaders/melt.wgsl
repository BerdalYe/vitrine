#include "fullscreen"
// Lets a finished sky show through on top of the one in sight; how much is set by the blending.
@group(1) @binding(0) var src: texture_2d<f32>;
@group(1) @binding(1) var smp: sampler;
@fragment fn fs(v: FsIn) -> @location(0) vec4f { return textureSampleLevel(src, smp, v.uv, 0.0); }
