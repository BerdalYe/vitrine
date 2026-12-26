#include "common"
#include "plume"
// Where there is anything to see or to work out. The first turn finds the highest cell with dust in it over each patch of four
// by four cells. SPREAD takes in how far the swirls may push the dust about, as in plume-view.wgsl, and puts it on the ground,
// so that a look through the cloud can pass over empty air without asking what is in it. WAKE says how many rows of cells of
// each tile of eight by eight there is anything to work out in, from where the dust was a frame ago.
@group(1) @binding(0) var<uniform> plume: Plume;
/// The highest cells, then the heights in the world, metres; far below everything where there is nothing.
@group(1) @binding(1) var<storage, read_write> roofs: array<f32>;
#if WAKE
@group(1) @binding(3) var<storage, read_write> rows: array<i32>;
@compute @workgroup_size(16) fn main(@builtin(global_invocation_id) id: vec3u) {
  let k = id.x;
  if (k >= u32(plume.tiles * plume.tiles)) { return; }
  let bit = 1u << (k & 31u);
  var high = 0;
  if ((plume.maybe[k >> 7u][(k >> 5u) & 3u] & bit) != 0u) {
    if ((plume.must[k >> 7u][(k >> 5u) & 3u] & bit) != 0u) { high = plume.asked; }
    if (plume.afresh == 0) {
      let m = plume.n / 4;
      let t = vec2i(i32(k) % plume.tiles, i32(k) / plume.tiles) * 2;
      // Within a frame it gets no farther than eight cells to a side and six up.
      for (var z = -2; z <= 3; z++) {
        for (var x = -2; x <= 3; x++) {
          let u = (t + vec2i(x, z) + m) % m;
          let top = roofs[u.y * m + u.x];
          if (top >= 0.0) { high = max(high, i32(top) + 7); }
        }
      }
    }
  }
  rows[k] = min((high + 3) / 4 * 4, plume.tall);
}
#else
#if SPREAD
@group(1) @binding(2) var heightTex: texture_2d<f32>;
@compute @workgroup_size(4, 4) fn main(@builtin(global_invocation_id) id: vec3u) {
  let m = plume.n / 4;
  let t = vec2i(id.xy);
  var top = -1.0;
  for (var z = -2; z <= 2; z++) {
    for (var x = -2; x <= 2; x++) {
      let u = (t + vec2i(x, z) + m) % m;
      top = max(top, roofs[u.y * m + u.x]);
    }
  }
  var high = -1e9;
  if (top >= 0.0) {
    for (var k = 0; k < 16; k++) { high = max(high, groundAt(cellPlace(t * 4 + vec2i(k & 3, k >> 2u)))); }
    high += (top + 1.5) * plume.rise + 0.45 * 4.5 * plume.cell + 0.25;
  }
  roofs[m * m + t.y * m + t.x] = high;
}
#else
@group(1) @binding(2) var airTex: texture_3d<f32>;
@group(1) @binding(3) var<storage, read> rows: array<i32>;
@compute @workgroup_size(4, 4) fn main(@builtin(global_invocation_id) id: vec3u) {
  let m = plume.n / 4;
  let t = vec2i(id.xy);
  var top = -1.0;
  for (var y = rows[(t.y >> 1u) * plume.tiles + (t.x >> 1u)] - 1; y >= 0 && top < 0.0; y--) {
    for (var k = 0; k < 16; k++) {
      if (textureLoad(airTex, vec3i(t.x * 4 + (k & 3), y, t.y * 4 + (k >> 2u)), 0).w >= 0.0039) { top = f32(y); }
    }
  }
  roofs[t.y * m + t.x] = top;
}
#endif
#endif
