diagnostic(off, derivative_uniformity);
#include "scene"
#include "windows"
// The rally driver, standing by the car or sitting in it. Every corner is stored for both poses, with the light that reaches it there.
const BONES = 44;
struct Person {
  lo: array<vec4f, 2>, size: array<vec4f, 2>,   // the box around each pose
  now: array<mat4x4f, BONES>,      // each bone, from the pose as built into the world
  prev: array<mat4x4f, BONES>,
  toCar: mat4x4f,                  // world to body of the car
  around: vec4f,                   // light from all sides, averaged; 1 when the lens is in the car
  fromX: vec4f, fromY: vec4f, fromZ: vec4f,   // how that light leans to the figure's right, up and back; first how bright the reading lamp in the car is
  state: vec4f,                    // 1 while sitting, number of corners, how far the eye adapts to the dark inside, snow lying on it
  accent: vec4f,                   // colour of the piping and the stripe on the helmet
  held: array<vec4f, 4>,           // for each hand at a shoulder belt: where on it and how firmly, then how far that place has come with the hand
}
@group(1) @binding(0) var<uniform> person: Person;
@group(1) @binding(1) var<storage, read> verts: array<u32>;
#if !SHADOW
@group(1) @binding(2) var stuffTex: texture_2d_array<f32>;  // lean, height: grain, suede, carbon, webbing
#endif

const BODY = 0u; const ARM = 1u; const LEG = 2u; const COLLAR = 3u; const KNIT = 4u; const ZIP = 5u; const GLOVE = 6u; const GRIP = 7u;
const BOOT = 8u; const SOLE = 9u; const SHELL = 10u; const VISOR = 11u; const TRIM = 12u; const BRACE = 13u; const BELT = 14u; const LOCK = 15u;

struct Out {
  @builtin(position) pos: vec4f,
#if !SHADOW
  @location(0) world: vec3f,
  @location(1) prev: vec4f,
  @location(2) normal: vec3f,
  @location(3) uv: vec2f,
  @location(4) light: vec3f,
  @location(5) at: vec3f,                           // place on the standing figure, which cloth keeps in both poses
  @location(6) own: vec3f,                          // facing there
  @location(7) round: vec3f,                        // on the helmet: sine and cosine of the way round it, height
  @location(8) @interpolate(flat) kind: u32,
  @location(9) open: f32,
#endif
}
fn word(id: u32, k: u32) -> u32 { return verts[k * u32(person.state.y) + id]; }
fn place(id: u32, pose: u32) -> vec3f {
  let a = word(id, pose * 2u);
  let b = word(id, pose * 2u + 1u);
  return person.lo[pose].xyz + vec3f(f32(a & 0xffffu), f32(a >> 16u), f32(b & 0xffffu)) / 65535.0 * person.size[pose].xyz;
}
/// A belt that a hand has hold of: it runs straight to the fist and on from there, and folds up inside it.
fn pulled(at: vec3f) -> vec3f {
  var p = at;
  for (var i = 0u; i < 4u; i += 2u) {
    let on = person.held[i];
    if (on.w <= 0.0 || at.x * on.x < 0.0) { continue; }
    let off = abs(at.y - on.y);
    p.x = mix(p.x, on.x, 0.55 * on.w * smoothstep(0.075, 0.02, off));
    p += person.held[i + 1u].xyz * on.w * max(0.0, 1.0 - off / 0.17);
  }
  return p;
}
@vertex fn vs(@builtin(vertex_index) id: u32) -> Out {
  let pose = u32(person.state.x);
  var p = vec4f(place(id, pose), 1.0);
  if (((word(id, 1u) >> 16u) & 0xffu) == BELT) { p = vec4f(pulled(p.xyz), 1.0); }
  let bones = unpack4xU8(word(id, 9u));
  let share = unpack4x8unorm(word(id, 10u));
  var m = person.now[bones.x] * share.x;
  if (share.y > 0.0) { m += person.now[bones.y] * share.y; }
  if (share.z > 0.0) { m += person.now[bones.z] * share.z; }
  if (share.w > 0.0) { m += person.now[bones.w] * share.w; }
  let w = m * p;
  var o: Out;
  o.pos = frame.viewProj * w;
#if !SHADOW
  var before = person.prev[bones.x] * share.x;
  if (share.y > 0.0) { before += person.prev[bones.y] * share.y; }
  if (share.z > 0.0) { before += person.prev[bones.z] * share.z; }
  if (share.w > 0.0) { before += person.prev[bones.w] * share.w; }
  let n = octDecode(unpack2x16snorm(word(id, 4u + pose)));
  let l = word(id, 7u + pose);
  let v = f32(l & 0xffu) / 255.0;
  let open = v * v;
  let way = unpack4x8snorm(l).yzw * 1.5 * open;
  o.world = w.xyz;
  o.prev = frame.prevViewProj * (before * p);
  o.normal = (m * vec4f(n, 0.0)).xyz;
  o.uv = unpack2x16float(word(id, 6u));
  o.light = max(person.around.rgb * open + person.fromX.rgb * way.x + person.fromY.rgb * way.y + person.fromZ.rgb * way.z, person.around.rgb * open * 0.08);
  o.at = place(id, 0u);
  o.own = octDecode(unpack2x16snorm(word(id, 4u)));
  o.round = vec3f(sin(o.uv.x), cos(o.uv.x), o.uv.y);
  o.kind = (word(id, 1u) >> 16u) & 0xffu;
  o.open = open;
#endif
  return o;
}

#if SHADOW
@fragment fn fs() {}
#else
/// 1 within `half` of the middle of a line, with an edge as soft as a pixel is wide.
fn line(x: f32, half: f32, foot: f32) -> f32 { return smoothstep(half + foot, half - foot, abs(x)) * min(1.0, 2.0 * half / foot); }
/// Dashes of thread along a line: `x` across, `y` along, metres.
fn stitches(x: f32, y: f32, foot: f32) -> f32 {
  return line(x, 0.0005, foot) * mix(0.6, smoothstep(0.62, 0.5, abs(fract(y / 0.0036) - 0.5) * 2.0), smoothstep(0.002, 0.0006, foot));
}

/// Light of the dials half a metre before them.
const DIALS = vec3f(0.060, 0.046, 0.032);
struct Targets { @location(0) color: vec4f, @location(1) velocity: vec2f }
@fragment fn fs(v: Out, @builtin(front_facing) facing: bool) -> Targets {
  let kind = v.kind;
  let sits = person.state.x > 0.5;
  let inside = person.around.w;
  let toEye = frame.camPos - v.world;
  let away = length(toEye);
  let eye = toEye / away;
  var flat = normalize(v.normal);
  let back = dot(flat, eye) < -0.2 && (kind <= COLLAR || kind == KNIT || kind == GLOVE);
  if (dot(flat, eye) < 0.0) { flat = -flat; }
  // Metres that a pixel covers: patterns finer than that are left out.
  let foot = max(length(fwidth(v.at)), 1e-5) * 0.7;
  let night = 1.0 - smoothstep(0.5, 0.9, person.state.z);

  let accent = person.accent.rgb;
  let suit = vec3f(0.0135, 0.0138, 0.0150);
  let white = vec3f(0.66, 0.655, 0.63);
  var color = suit;
  var rough = 0.88;
  var metal = 0.0;
  var coat = 0.0;
  var fuzz = 0.0;
  var lean = vec2f(0.0);           // slope of patterns, across and along the cloth
  var hollow = 1.0;
  // Cloth is patterned along the figure as it stands: the pattern then moves with it.
  let own = abs(v.own);
  var uv = select(select(v.at.xy, v.at.zy, own.x > own.z), v.at.xz, own.y > max(own.x, own.z));
  let worn = textureSampleLevel(snowTex, sWrap, uv / 0.47, SNOW_SOFT, 1.0).z - 0.5;
  var layer = 3u;
  var tile = 0.034;
  var weave = 0.0;

  switch (kind) {
    case BODY, ARM, LEG, COLLAR: {
      weave = 0.55;
      fuzz = 1.0;
      // Height on the standing figure, measured from the ground.
      let y = v.uv.y;
      // The shoulders are of another colour, cut in a shallow V in front and straight across behind. Body and sleeves share them.
      let behind = smoothstep(-0.25, 0.25, v.own.z);
      let edge = v.at.y - mix(1.352 + abs(v.at.x) * 0.20, 1.385, behind);
      if (kind != LEG && kind != COLLAR) { color = mix(suit, white, smoothstep(-foot, foot, edge)); }
      if (kind == ARM || kind == LEG) {
        // A white stripe with piping either side runs down the outer side of arms and legs.
        let x = abs(v.uv.x);
        let runs = select(smoothstep(0.0, -0.004, edge), smoothstep(0.945, 0.935, v.at.y), kind == LEG);
        let stripe = smoothstep(0.0185 + foot, 0.0185 - foot, x) * runs;
        let piping = line(x - 0.0215, 0.0021, foot) * runs;
        color = mix(mix(color, white, stripe), accent, piping);
        lean.x += sign(v.uv.x) * (x - 0.0215) / 0.0025 * piping * 0.7;
        let thread = stitches(x - 0.0275, y, foot) * runs;
        color = mix(color, color * 2.2 + 0.02, thread * 0.5);
        // The seam on the inner side.
        let seam = line(x - select(0.166, 0.225, kind == LEG), 0.0011, foot);
        hollow *= 1.0 - 0.5 * seam;
      } else if (kind == BODY) {
        let x = v.uv.x;
        // Quilted below: the layers are held together by rows of stitches, a hand apart.
        let row = fract(x / 0.052 + 0.5) - 0.5;
        let quilt = smoothstep(0.0, -0.02, edge) * smoothstep(1.075, 1.095, v.at.y);
        lean.x += quilt * 0.16 * sin(row * 6.28318) * smoothstep(0.02, 0.004, foot);
        color = mix(color, color * 2.0 + 0.015, stitches(row * 0.052, y, foot) * 0.35 * quilt);
        hollow *= 1.0 - 0.30 * quilt * line(row * 0.052, 0.0016, foot);
        // The belt of the suit.
        let belt = v.at.y - 1.045;
        let on = smoothstep(0.019 + foot, 0.019 - foot, abs(belt));
        color = mix(color, suit * 1.5, on);
        hollow *= 1.0 - 0.55 * line(abs(belt) - 0.0195, 0.0013, foot);
        color = mix(color, color * 2.2 + 0.02, stitches(abs(belt) - 0.0155, x, foot) * 0.5);
      } else {
        color = mix(suit, accent, smoothstep(0.034, 0.036, v.uv.y));
      }
      if (kind <= ARM) {
        let piping = line(edge, 0.0024, foot);
        color = mix(color, accent, piping);
        lean.y += edge / 0.0026 * piping * 0.7;
      }
      color *= 1.0 + 0.30 * worn;
    }
    case KNIT: {
      color = white * 0.92;
      let rib = v.uv.x * 6.28318 / 0.0036;
      let seen = smoothstep(0.0022, 0.0008, foot);
      lean.x = sin(rib) * 0.5 * seen;
      hollow *= 1.0 - 0.25 * seen * (0.5 - 0.5 * cos(rib));
      rough = 0.95;
      fuzz = 1.0;
    }
    case ZIP: {
      // Teeth in the middle, tape either side.
      let teeth = smoothstep(0.0034, 0.0030, abs(v.uv.x));
      let tooth = smoothstep(0.25, 0.35, abs(fract(v.uv.y / 0.0026) - 0.5) * 2.0);
      color = mix(suit * 1.3, vec3f(0.42, 0.42, 0.43) * mix(0.55, mix(0.25, 1.0, tooth), smoothstep(0.0020, 0.0008, foot)), teeth);
      metal = teeth;
      rough = mix(0.85, 0.36, teeth);
    }
    case GLOVE: {
      let palm = v.uv.x;
      let cuff = palm < -1.5;
      let grip = smoothstep(0.30, 0.36, palm);
      color = mix(vec3f(0.017, 0.017, 0.018), vec3f(0.030, 0.030, 0.031), grip);
      layer = 1u;
      tile = 0.05;
      weave = 0.5;
      rough = mix(0.86, 0.7, grip);
      fuzz = 0.8 * (1.0 - grip);
      // Rows of rubber dots on the palm; a seam where the two stuffs meet, outside as racers have them.
      let g = fract(uv / 0.0052) - 0.5;
      let dots = grip * smoothstep(0.34, 0.24, length(g)) * smoothstep(0.0026, 0.0012, foot);
      color = mix(color, vec3f(0.05), dots);
      let seam = line((palm - 0.30) * 0.020, 0.0009, foot);
      color = mix(color, white * 0.7, seam * select(0.8, 0.0, cuff));
      if (cuff) {
        let e = v.uv.y;
        color = mix(color, white, line(e - 0.082, 0.0065, foot));
        color = mix(color, accent, line(e - 0.0925, 0.0018, foot));
      }
      color *= 1.0 + 0.4 * worn;
    }
    case BOOT: {
      color = vec3f(0.020, 0.020, 0.022);
      layer = 1u;
      tile = 0.07;
      weave = 0.55;
      rough = 0.86;
      fuzz = 0.6;
      // A panel over the toe and the heel, piped in the colour of the stripes.
      let piping = max(line(v.uv.y - 0.030 - 0.9 * max(v.uv.x - 0.07, 0.0), 0.0016, foot), line(v.uv.y - 0.112, 0.0022, foot));
      color = mix(color, accent, piping);
      color *= 1.0 + 0.5 * worn;
    }
    case SOLE: { color = vec3f(0.013); rough = 0.75; }
    case SHELL: {
      // White lacquer, a broad stripe with a fine one either side over the crown, dark below the ears.
      let h = v.round.z;
      let wide = 0.128 * sqrt(max(1.0 - sq(max(h + 0.03, 0.0) / 0.178), 0.0));
      let across = v.round.x * wide;
      let edge = max(foot, 0.0002);
      color = vec3f(0.74, 0.735, 0.72);
      let black = vec3f(0.012, 0.012, 0.014);
      // The stripe grows wider towards the back.
      let half = 0.024 + 0.012 * smoothstep(0.4, -1.0, v.round.y);
      let band = abs(across);
      let low = h + 0.066 + 0.020 * v.round.y;
      color = mix(color, black, smoothstep(edge, -edge, low));
      color = mix(color, accent, line(low - 0.0065, 0.0026, edge));
      color = mix(color, black, line(band - half - 0.0085, 0.0022, edge) * smoothstep(-edge, edge, low - 0.012));
      color = mix(color, accent, smoothstep(half + edge, half - edge, band) * smoothstep(-edge, edge, low - 0.012));
      rough = 0.42;
      coat = 1.0;
      // A season's dust and small stones have left their mark.
      let grit = textureSampleLevel(snowTex, sWrap, uv / 0.11, SNOW_GRIT, 1.0).z - 0.5;
      color *= 1.0 - 0.10 * sat(worn * 2.0 + grit);
    }
    case VISOR: {
      color = vec3f(0.004, 0.004, 0.005);
      rough = 0.10;
      coat = 1.0;
      // A strip against the sun along the top, and the posts of the tear-off film.
      let strip = smoothstep(0.60, 0.62, v.uv.y);
      color = mix(color, accent * 0.75, strip);
      let post = min(length((abs(v.uv) - vec2f(0.93, 0.02)) * vec2f(0.19, 0.055)), 1.0);
      color = mix(color, vec3f(0.35), smoothstep(0.0042, 0.0038, post));
    }
    case TRIM: { color = vec3f(0.013, 0.013, 0.014); rough = 0.58; layer = 0u; tile = 0.09; weave = 0.35; }
    case BRACE: {
      layer = 2u;
      tile = 0.045;
      uv = vec2f(v.uv.x * 0.02, v.uv.y * 0.30);
      let g = textureSample(stuffTex, sWrap, uv / tile, 2).z;
      color = vec3f(0.016, 0.016, 0.018) * (0.4 + 1.7 * g * g);
      rough = 0.42;
      coat = 1.0;
    }
    case BELT: {
      uv = v.uv;
      tile = 0.05;
      weave = 1.0;
      color = mix(vec3f(0.27, 0.010, 0.012), vec3f(0.27, 0.010, 0.012) * 0.6, line(abs(v.uv.x) - 0.021, 0.0010, foot));
      rough = 0.78;
      fuzz = 0.5;
    }
    case LOCK: { color = vec3f(0.60, 0.60, 0.61); metal = 1.0; rough = 0.34; }
    default: {}
  }
  // The inside of a sleeve or collar is dark lining.
  if (back) { color *= 0.35; hollow *= 0.4; }

  var n = flat;
  let near = smoothstep(2.6, 0.9, away);
  let t = normalize(cross(flat, select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(flat.y) > 0.9)));
  let b = cross(flat, t);
  if (weave > 0.0) {
    let grain = textureSample(stuffTex, sWrap, uv / tile, layer);
    let g = (grain.xy * 2.0 - 1.0) * near * weave;
    n = normalize(n + t * g.x + b * g.y);
    hollow *= mix(1.0, 0.65 + 0.45 * grain.z, near * min(weave * 1.6, 1.0));
  }
  // Creases too fine for the shape.
  if (kind <= COLLAR) {
    let c = textureSampleLevel(snowTex, sWrap, uv * vec2f(5.2, 2.6), SNOW_SOFT, max(0.0, log2(foot * 5.2 * f32(textureDimensions(snowTex).x))));
    n = normalize(n + (t * (c.x - 0.5) + b * (c.y - 0.5)) * 0.42);
    hollow *= 0.86 + 0.28 * c.z;
  }
  n = normalize(n - (t * lean.x - b * lean.y) * 0.8);

  // Snow that settles on whoever stands in it.
  if (person.state.w > 0.0) {
    let lumps = textureSampleLevel(snowTex, sWrap, uv / 0.16, SNOW_LUMPS, 1.0).z - 0.5;
    let lies = person.state.w * smoothstep(0.35, 0.75, flat.y + lumps * 0.7 + worn * 0.4) * (1.0 - 0.8 * f32(kind == VISOR));
    color = mix(color, vec3f(0.80, 0.83, 0.87), lies);
    rough = mix(rough, 0.9, lies);
    coat *= 1.0 - lies;
    metal *= 1.0 - lies;
  }

  let q = (person.toCar * vec4f(v.world, 1.0)).xyz;
  let nv = max(dot(n, eye), 0.02);
  let l = frame.sunDir;
  let nl = dot(n, l);
  let noise = ign(v.pos.xy, frame.frame);
  var sun = 0.0;
  // Cloth scatters light a little way round to its dark side.
  let wrap = 0.18 * fuzz;
  if (nl > -wrap && frame.sunLight.x > 0.0) { sun = sunSeen(v.world + flat * 0.012, flat, noise) * select(1.0, 0.8, sits); }

  // From a seat the eye adapts to the cabin, and even its darkest corners show something.
  // Whoever sits in the car is seen from outside too: glass and lens take more light from in there than a dark suit can spare.
  let adapt = mix(select(1.0, 1.9, sits), mix(9.0, 4.5, smoothstep(0.05, 0.4, color.g)) * person.state.z, inside);
  let shape = 0.72 + 0.28 * (dot(n, flat) + 0.6 * (n.y - flat.y));
  var ambient = (v.light + person.around.rgb * 0.018 * inside) * shape * hollow * adapt;
  let f0 = mix(vec3f(0.04 * (1.0 - coat)), color, metal);
  let diffuse = color * (1.0 - metal);
  var out = diffuse * ambient + diffuse * frame.sunLight * sun * sat((nl + wrap) / (1.0 + wrap)) * mix(1.0, hollow, 0.5) / PI;
  let a = max(rough * rough, 0.02);
  if (sits) {
    // Street lamps shine in through the windows.
    for (var i = 0; i < i32(frame.street.w); i++) {
      let to = frame.heads[i].xyz - v.world;
      let r2 = dot(to, to);
      let s = to / sqrt(r2);
      let ns = dot(n, s);
      if (r2 > 3600.0 || ns <= 0.0) { continue; }
      let through = windowAt(q, (person.toCar * vec4f(s, 0.0)).xyz, 0.02) * 0.8;
      if (through <= 0.0) { continue; }
      let e = frame.street.rgb * frame.heads[i].w * lampShape(s.y) * sq(1.0 - r2 / 3600.0) / (r2 + 0.6) * through;
      let hs = normalize(s + eye);
      out += e * ns * (diffuse / PI + min(ggxD(sat(dot(n, hs)), a) * ggxV(ns, nv, a), 30.0) * schlick(f0, sat(dot(eye, hs))) * hollow);
    }
    if (person.fromY.w > 0.0 && inside < 0.5) {
      // Seen from outside in the dark: the dials shine up at whoever sits behind them.
      let to = vec3f(-0.33, 0.86, -0.60) - q;
      let r2 = dot(to, to);
      let m = (person.toCar * vec4f(n, 0.0)).xyz;
      out += DIALS * person.fromY.w * sat((dot(m, to / sqrt(r2)) + 0.35) / 1.35) / (r2 + 0.05) * diffuse / PI * hollow;
    }
    if (person.fromX.w > 0.0) {
      let lamp = readingLamp(q, v.open);
      let m = (person.toCar * vec4f(n, 0.0)).xyz;
      let ns = sat((dot(m, lamp.xyz) + wrap) / (1.0 + wrap));
      let hs = normalize(lamp.xyz + (person.toCar * vec4f(eye, 0.0)).xyz);
      out += READING * person.fromX.w * lamp.w * ns * hollow * (diffuse / PI + min(ggxD(sat(dot(m, hs)), a) * ggxV(max(ns, 0.02), nv, a), 20.0) * schlick(f0, sat(dot(lamp.xyz, hs))));
    }
  } else {
    out += diffuse / PI * (lampLight(v.world, n) + fromLitSnow(v.world, n)) * mix(1.0, hollow, 0.6) * sqrt(v.open);
  }
  if (fuzz > 0.0) {
    let rim = pow(1.0 - nv, 3.0) * (0.03 + color * 0.6) * fuzz;
    out += rim * (ambient + frame.sunLight * sun * (0.3 + 0.7 * sat(nl)) / PI);
  }
  // Highlights: the world outside, or the windows seen from within.
  let h = normalize(l + eye);
  if (sun > 0.0 && nl > 0.0) { out += frame.sunLight * sun * nl * min(ggxD(sat(dot(n, h)), a) * ggxV(nl, nv, a), 40.0) * schlick(f0, sat(dot(eye, h))) * hollow; }
  let dark = v.light * 0.12 + person.around.rgb * 0.012 * select(0.0, 1.0, sits);
  let r = reflect(-eye, n);
  let env = f0 * max(1.0 - rough, 0.3) + (max(vec3f(1.0 - rough), f0) - f0) * pow(1.0 - nv, 5.0);
  let shown = smoothstep(0.0, 0.10, v.open + 0.02);
  let seen = select(sqrt(v.open), windowAt(q, (person.toCar * vec4f(r, 0.0)).xyz, rough), sits) * shown;
  out += mix(dark, textureSampleLevel(envCube, sWrap, r, rough * 7.5).rgb, seen) * env * mix(hollow, 1.0, 0.5);
  if (coat > 0.0) {
    let c0 = max(dot(flat, eye), 0.02);
    let fc = (0.04 + 0.96 * pow(1.0 - c0, 5.0)) * coat;
    let r2 = reflect(-eye, flat);
    let rough2 = select(0.06, 0.02, kind == VISOR);
    let s2 = select(sqrt(v.open), windowAt(q, (person.toCar * vec4f(r2, 0.0)).xyz, rough2), sits) * shown;
    // The film on the visor gives back a little blue and gold.
    let film = select(vec3f(1.0), 1.0 + 2.2 * mix(vec3f(0.35, 0.62, 1.25), vec3f(1.1, 0.75, 0.25), smoothstep(0.35, 0.9, c0)), kind == VISOR && v.uv.y < 0.6);
    out = out * (1.0 - fc) + mix(dark, textureSampleLevel(envCube, sWrap, r2, rough2 * 7.5).rgb, s2) * fc * film;
    let ac = 0.008;
    let fl = sat(dot(flat, l));
    if (sun > 0.0) { out += frame.sunLight * sun * fl * min(ggxD(sat(dot(flat, h)), ac) * ggxV(fl, c0, ac), 160.0) * 0.04 * coat; }
    if (!sits) {
      // The lamps along the road stand in it as small bright points.
      for (var i = 0; i < i32(frame.street.w); i++) {
        let to = frame.heads[i].xyz - v.world;
        let d2 = dot(to, to);
        let s = to / sqrt(d2);
        let ns = dot(flat, s);
        if (d2 > 3600.0 || ns <= 0.0) { continue; }
        out += frame.street.rgb * frame.heads[i].w * lampShape(s.y) / (d2 + 0.6) * ns * min(ggxD(sat(dot(flat, normalize(s + eye))), 0.01) * ggxV(ns, c0, 0.01), 120.0) * 0.04 * coat;
      }
    }
  }
  if (!sits) { out = throughAir(out, v.world); }
  return Targets(vec4f(out, 1.0), motion(v.pos.xy, v.prev));
}
#endif
