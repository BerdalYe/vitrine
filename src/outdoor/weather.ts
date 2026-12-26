import { clamp, lerp, smooth, v3, type Vec3 } from '../math/vec';
import { castBy, DOME, domeAngle, paintDome, type Air, type Lantern } from './air';

/** The weather and time of day, each part free of the others. */
export interface Weather {
  /** Local time, 0..24. */
  hour: number;
  /** Share of the sky that is covered, 0..1. */
  clouds: number;
  /** Falling snow, 0..1. */
  snow: number;
  /** Metres a second. */
  wind: number;
  /** 0 clear air, 1 so thick that a street lamp vanishes after fifty metres. */
  fog: number;
  /** Northern lights, 0..1. */
  aurora: number;
  /** A full moon, 0..1. */
  moon: number;
  /** Street lamps, once it is dark enough for them, 0..1. */
  street: number;
}

/** What the engine draws by: worked out from the weather, cheaply enough for every frame. */
export interface Mood {
  /** Towards the sun, or at night the moon, and its light on the ground. */
  toward: Vec3;
  light: Vec3;
  /** Radius of its disc as shadows see it: thin cloud makes their edges soft. */
  size: number;
  moonlit: boolean;
  /** 0 by day, 1 when lamps are all there is. */
  dark: number;
  haze: { density: number; falloff: number; base: number; forward: number; glow: number };
  /** Banks of mist lying on the ground: how thick at the ground, per metre, and how high, metres. */
  mist: { much: number; high: number };
  snowing: number;
  wind: Vec3;
  aurora: number;
  /** 1 when it is dark enough for stars. */
  stars: number;
  /** Average light on the film in an ordinary picture, in stops: the eye is used to this much. */
  usual: number;
  exposure: number;
  street: Vec3;
  /** How much of a beam's light the air throws about, and how far the eye gets used to the dark in the car. */
  scatter: number;
  cabin: number;
}

/** What clouds are lit by, for the shader that paints them. */
export interface CloudLight {
  toward: Vec3;
  /** Straight from the sun or moon, at low and at high clouds. */
  low: Vec3;
  high: Vec3;
  /** Off the open sky above them, and back up from the snow. */
  above: Vec3;
  below: Vec3;
}

// A valley in the north, in February: the sun stays low all day, and the full moon, being opposite, climbs high.
const LATITUDE = (61 * Math.PI) / 180;
const SUN_TILT = (-13 * Math.PI) / 180;
/** Where south lies, degrees from +x towards +z. */
const SOUTH = 235;
/** Strength of sunlight outside the air: one unit is about 3900 lux. */
const SUN: Vec3 = [35, 34, 33];
/** Its path is turned a little, so that it stands well in the evening already. */
const MOON_LEAD = 1.6;
const MOON: Vec3 = [1.5, 1.85, 2.3];
/** Light of a night sky with nothing in it, on the ground. */
const NIGHT: Vec3 = [0.062, 0.09, 0.135];
const STREET: Vec3 = [360, 165, 42];
/** The wind blows from here. */
const WIND: Vec3 = v3.norm([0.8, 0, 0.5]);

function heaven(hour: number, tilt: number): Vec3 {
  const h = ((hour - 12) / 12) * Math.PI;
  const up = Math.sin(LATITUDE) * Math.sin(tilt) + Math.cos(LATITUDE) * Math.cos(tilt) * Math.cos(h);
  const south = Math.sin(LATITUDE) * Math.cos(tilt) * Math.cos(h) - Math.cos(LATITUDE) * Math.sin(tilt);
  const west = Math.cos(tilt) * Math.sin(h);
  const a = (SOUTH * Math.PI) / 180;
  // West lies a quarter turn on from south, the way the sun goes.
  return v3.norm([Math.cos(a) * south - Math.sin(a) * west, up, Math.sin(a) * south + Math.cos(a) * west]);
}
/** Towards the sun at an hour. */
export const sunAt = (hour: number): Vec3 => heaven(hour, SUN_TILT);
export const moonAt = (hour: number): Vec3 => heaven(hour + 12 + MOON_LEAD, -SUN_TILT);
/** Height of the sun above the horizon, degrees. */
export const sunHeight = (hour: number): number => (Math.asin(sunAt(hour)[1]) * 180) / Math.PI;

/** Straight lines between points `[x, y]`. */
function along(points: [number, number][], x: number): number {
  let i = 1;
  while (i < points.length - 1 && x > points[i]![0]) i++;
  const [[a, p], [b, q]] = [points[i - 1]!, points[i]!];
  return lerp(p, q, clamp((x - a) / (b - a), 0, 1));
}

// From noon to night the light outside falls to a millionth. No screen shows that, and no eye sees it so: it adapts.
// These are the stops by which the light of each hour is lifted, by the height of the sun in degrees.
const LIFT: [number, number][] = [[-12, 14.6], [-10, 12.4], [-8, 9.8], [-6, 7.5], [-4, 5.1], [-2, 3], [0, 1.6], [3, 0.8], [6, 0.45], [13, 0.3]];
const USUAL: [number, number][] = [[-12, -4.4], [-8, -4.0], [-5, -3.4], [-2, -2.7], [1, -2.2], [5, -1.85], [10, -1.75]];

/** Share of sun or moon that comes through a covered sky. A patchy one lets it through until it closes. */
const past = (clouds: number): number => 1 - smooth(0.42, 0.86, clouds);
/** How much of what falls on the clouds arrives below when they are closed. */
const thinned = (clouds: number): number => lerp(0.6, 0.31, clouds);
/** Share of the sky that clouds hide. */
export const covered = (clouds: number): number => smooth(0.08, 0.9, clouds);

const times = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] * b[0] * k, a[1] * b[1] * k, a[2] * b[2] * k];
const grey = (c: Vec3): number => 0.21 * c[0] + 0.72 * c[1] + 0.07 * c[2];

function lanterns(w: Weather): { sun: Lantern; moon: Lantern; height: number } {
  const sun = sunAt(w.hour);
  const height = (Math.asin(sun[1]) * 180) / Math.PI;
  const moon = moonAt(w.hour);
  return {
    height,
    sun: { toward: sun, light: v3.scale(SUN, 2 ** along(LIFT, height)) },
    moon: { toward: moon, light: v3.scale(MOON, w.moon * smooth(-4, -11, height)) },
  };
}

/** 0 by day, 1 when lamps are all there is. Under thick cloud or in fog it gets dark sooner. */
export const darkness = (w: Weather): number => smooth(2.5, -5, sunHeight(w.hour) - 2 * covered(w.clouds) - 2 * w.fog);

export function moodOf(w: Weather, air: Air): Mood {
  const { sun, moon, height } = lanterns(w);
  const open = past(w.clouds);
  const day = v3.scale(times(sun.light, air.through(0.2, sun.toward[1])), open);
  const moonlight = v3.scale(times(moon.light, air.through(0.2, moon.toward[1])), open);
  const moonlit = height < -1;
  const [toward, light] = moonlit ? [moon.toward, moonlight] : [sun.toward, day];
  const dark = darkness(w);
  const density = lerp(0.0007, 0.0024, dark) + 0.0042 * w.snow ** 1.3 * (1 + w.wind / 14) + 0.052 * w.fog ** 2.6 + 0.0011 * w.fog;
  // Fog lies in the valley, snow falls from high up.
  const falloff = lerp(lerp(0.018, 0.012, dark), 0.004, clamp(w.snow + covered(w.clouds) * 0.4, 0, 1)) + 0.02 * w.fog * (1 - clamp(w.wind / 8, 0, 1));
  const lit = clamp(grey(light) / 14, 0, 1);
  return {
    toward, light, moonlit, dark,
    size: 0.0075 + 0.05 * smooth(0.35, 0.8, w.clouds) + 0.02 * w.fog,
    haze: { density, falloff, base: 0, forward: lerp(0.74, 0.6, w.fog), glow: 0.16 * (1 + 2.2 * w.fog) },
    // Cold, still air lets it gather; wind stirs it into the rest.
    mist: { much: (1 - smooth(2, 9, w.wind)) * (0.02 * smooth(0, 0.3, w.fog) + 0.045 * w.fog ** 1.5), high: lerp(1.5, 8, w.fog) },
    snowing: w.snow,
    wind: v3.scale(WIND, w.wind),
    aurora: w.aurora * smooth(-5, -11, height) * (1 - covered(w.clouds)),
    stars: smooth(-6, -12, height),
    usual: along(USUAL, height) - 0.15 * covered(w.clouds) * (1 - dark) + 0.35 * w.moon * open * smooth(-6, -12, height),
    exposure: lerp(-0.35 - 0.85 * lit, -0.3, dark),
    street: v3.scale(STREET, w.street * smooth(-0.5, -3, height - 1.5 * covered(w.clouds))),
    scatter: dark * 0.012 * (density / 0.0035) ** 0.8,
    cabin: lerp(1, 0.12, dark),
  };
}

/** The sky at one moment: the picture of it without clouds, what the clouds are lit by, and the light it casts. */
export interface Sky {
  dome: Float32Array;
  clouds: CloudLight;
  cast: number[][];
}

/** A closed sky is three times as bright overhead as along the horizon. This is one, white, and the light it casts. */
let even: number[][] | null = null;
function overcast(): Float32Array {
  const [across, down] = DOME;
  const out = new Float32Array(across * down * 3);
  for (let y = 0; y < down; y++) out.fill((1 + 2 * Math.sin(domeAngle((y + 0.5) / down))) / 3, y * across * 3, (y + 1) * across * 3);
  return out;
}

/** Works out the sky bit by bit, so that no frame has to wait for it. */
export function* paintSky(w: Weather, air: Air): Generator<undefined, Sky, unknown> {
  const { sun, moon, height } = lanterns(w);
  const lights = [sun, moon].filter(({ toward, light }) => light[1] > 1e-3 && toward[1] > -0.3);
  const dome = yield* paintDome(air, lights);
  const [across, down] = DOME;
  // Eyes see less colour the darker it gets.
  const pale = 0.34 * smooth(2, -3, height);
  const paler = (c: Vec3): Vec3 => v3.mad(v3.scale(c, 1 - pale), [1, 1, 1], grey(c) * pale);
  if (pale > 0) for (let o = 0; o < dome.length; o += 3) dome.set(paler([dome[o]!, dome[o + 1]!, dome[o + 2]!]), o);
  yield;
  for (let y = 0; y < down; y++) {
    // Air glows by itself a little, more so where one looks through a lot of it.
    const glow = (0.8 + 0.55 * Math.exp(-domeAngle((y + 0.5) / down) * 6)) / Math.PI;
    for (let x = 0; x < across; x++) for (let c = 0; c < 3; c++) dome[(y * across + x) * 3 + c]! += NIGHT[c]! * glow;
  }
  yield;
  const clear = castBy(dome);
  const onTop = [0, 1, 2].map((c) => falling(clear, c)) as Vec3;
  const main = height < -3 && moon.light[1] > 1e-3 ? moon : sun;
  const of = (h: number): Vec3 => paler(times(main.light, air.through(h, main.toward[1])));
  const [low, high] = [of(2.4), of(9)];
  const direct = Math.max(main.toward[1], 0);
  const all = v3.mad(onTop, low, direct);
  const share = covered(w.clouds);
  const through = thinned(w.clouds);
  // Snow and cloud throw the light back and forth between them.
  const beneath = v3.scale(all, lerp(1, through, share));
  const clouds: CloudLight = { toward: main.toward, low, high, above: v3.scale(onTop, 1 / Math.PI), below: v3.scale(beneath, 0.75 / Math.PI) };
  yield;
  const veil = v3.scale(all, (through * 9) / 7 / Math.PI);
  even ??= castBy(overcast());
  const cast = clear.map((colour, i) => colour.map((v, c) => v * (1 - share) + even![i]![c]! * veil[c]! * share));
  // Northern lights stand high in the north and make the snow green.
  const green = w.aurora * smooth(-5, -11, height) * (1 - share);
  [0.075, 0.22, 0.125].forEach((v, c) => {
    cast[0]![c]! += v * green;
    cast[1]![c]! += v * green * 0.5;
  });
  return { dome, clouds, cast };
}

/** Light on level ground from a sky given by its nine colours. */
export const falling = (cast: number[][], c: number): number =>
  cast[0]![c]! * 0.282095 + cast[1]![c]! * 0.488603 - cast[6]![c]! * 0.315392 - cast[8]![c]! * 0.546274;

/** One weather on its way to another: time takes the shorter way round the clock. */
export function towards(from: Weather, to: Weather, dt: number): Weather {
  const k = 1 - Math.exp(-dt * 2.2);
  const step = (a: number, b: number, least: number) => {
    const d = (b - a) * k;
    return Math.abs(b - a) <= least * dt ? b : a + (Math.abs(d) < least * dt ? Math.sign(d) * least * dt : d);
  };
  let far = to.hour - from.hour;
  far -= 24 * Math.round(far / 24);
  // The sun may not race across the sky, least of all while it rises and sets, which is what there is to see.
  const most = dt * lerp(1.8, 4, smooth(4, 10, Math.abs(sunHeight(from.hour) + 2)));
  const by = clamp(far * k, -most, most);
  const hour = Math.abs(far) < 0.05 * dt ? to.hour : from.hour + (Math.abs(by) < 0.05 * dt ? Math.sign(far) * 0.05 * dt : by);
  return {
    // Only wrapped where it has to be: the sums would round it, and it would never quite arrive.
    hour: hour < 0 ? hour + 24 : hour >= 24 ? hour - 24 : hour,
    clouds: step(from.clouds, to.clouds, 0.06), snow: step(from.snow, to.snow, 0.06), wind: step(from.wind, to.wind, 1), fog: step(from.fog, to.fog, 0.06),
    aurora: step(from.aurora, to.aurora, 0.06), moon: step(from.moon, to.moon, 0.06), street: step(from.street, to.street, 0.3),
  };
}
export const sameWeather = (a: Weather, b: Weather): boolean => (Object.keys(a) as (keyof Weather)[]).every((k) => a[k] === b[k]);
