// Where wind has swept a lake down to its ice: long streaks of snow with bare ice between them. Known to the snow that is
// drawn and to the tracks that are pressed into it: ice does not give way.
fn streak(p: vec2f) -> vec2f { return vec2f(p.x * 0.8 + p.y * 0.6, (p.y * 0.8 - p.x * 0.6) * 0.32) / 38.0; }
/// 0 under snow, 1 on bare ice, from the snow's height in the streaks, in patches and in its own surface.
fn swept(lake: f32, wide: f32, patches: f32, small: f32) -> f32 {
  return lake * smoothstep(0.53, 0.42, wide + (patches - 0.5) * 0.26 + (small - 0.5) * 0.08);
}
