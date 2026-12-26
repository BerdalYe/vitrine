// The air around the car as a block of cells: how fast it moves and how much snow dust hangs in it. The block lies on the
// ground and goes along with the car, but its cells stay where they are in the world: a cell that is left behind at one
// end comes back at the other as a new one.
struct Plume {
  low: vec2f, lowBefore: vec2f,      // lowest corner, now and one frame ago, metres
  wind: vec3f, dt: f32,
  carV: vec3f, time: f32,
  lo: vec3f, count: f32,             // nothing hangs in the air outside lo..hi
  hi: vec3f, sinks: f32,             // m/s
  car: mat4x4f,                      // world to car
  n: i32, tall: i32, cell: f32, rise: f32,   // cells along each side and upwards, their width and height
  size: vec3f, fades: f32,           // metres; share that is gone after a second
  tail: vec4f,                       // where the tail lamps are, how strongly they light the cloud
  swept: vec3f, torn: f32,           // how far the air has carried the large swirls; thinner than this it is torn
  first: vec2i, turned: vec2i,       // the lowest corner in cells, and which cell of the block that is
  tiles: i32, busy: i32, asked: i32, afresh: i32,   // tiles along each side; how many may be awake; how many rows the car and what is thrown up need; 1 after a rest
  maybe: array<vec4u, 4>,            // one bit for each tile: may be awake
  must: array<vec4u, 4>,             // and: has the car in it, or something that is thrown up
}

/// Middle of a cell on the map, metres.
fn cellPlace(i: vec2i) -> vec2f {
  let d = i - plume.turned;
  return (vec2f(plume.first + d + select(vec2i(0), vec2i(plume.n), d < vec2i(0))) + 0.5) * plume.cell;
}
#if !LEVELLED
/// Height of the ground. The same net of points as the ground itself.
fn groundAt(p: vec2f) -> f32 {
  let q = clamp(p / $STEP + f32($GRID) * 0.5, vec2f(0.0), vec2f(f32($GRID) - 1.01));
  let i = vec2i(q);
  let f = q - vec2f(i);
  let a = textureLoad(heightTex, i, 0).x;
  let b = textureLoad(heightTex, i + vec2i(1, 0), 0).x;
  let c = textureLoad(heightTex, i + vec2i(0, 1), 0).x;
  let d = textureLoad(heightTex, i + vec2i(1, 1), 0).x;
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
#endif
