const FOG_NEAR = 0.25;
const FOG_FAR = 26.0;
fn froxelDepth(s: f32) -> f32 { return FOG_NEAR * pow(FOG_FAR / FOG_NEAR, s); }
fn froxelSlice(depth: f32) -> f32 { return log(max(depth, FOG_NEAR) / FOG_NEAR) / log(FOG_FAR / FOG_NEAR); }
