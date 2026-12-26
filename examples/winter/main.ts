import { createGPU, Experience, type GPU, type Level, type Vec3 } from '../../src';
import { Outdoor, withoutCar, type Weather } from '../../src/outdoor';
import { capturing, exposeCapture, query } from '../harness';
import { world } from './load';

/** The eight numbers that make the weather: their names, how far they go, and how they are read out. */
const NUMBERS: [keyof Weather, string, number, number, (x: number) => string][] = [
  ['hour', 'Hour', 24, 0.05, (h) => `${String(Math.floor(h) % 24).padStart(2, '0')}:${String(Math.floor((h % 1) * 60)).padStart(2, '0')}`],
  ['clouds', 'Clouds', 1, 0.01, (x) => x.toFixed(2)], ['snow', 'Snow', 1, 0.01, (x) => x.toFixed(2)], ['wind', 'Wind', 20, 0.5, (x) => `${x} m/s`],
  ['fog', 'Fog', 1, 0.01, (x) => x.toFixed(2)], ['aurora', 'Northern lights', 1, 0.01, (x) => x.toFixed(2)], ['moon', 'Moon', 1, 0.01, (x) => x.toFixed(2)],
  ['street', 'Street lamps', 1, 0.01, (x) => x.toFixed(2)],
];
const weather: Weather = { hour: 15.6, clouds: 0.35, snow: 0.15, wind: 3, fog: 0.12, aurora: 0, moon: 0, street: 1, ...(JSON.parse(query.get('weather') ?? '{}') as Partial<Weather>) };

const canvas = document.querySelector('canvas')!;
const form = document.querySelector('form')!;
const note = document.querySelector('#note')!;
let engine: Outdoor | null = null;
for (const [key, name, most, step, read] of NUMBERS) {
  const label = form.appendChild(document.createElement('label'));
  const input = Object.assign(document.createElement('input'), { type: 'range', min: '0', max: String(most), step: String(step), value: String(weather[key]) });
  const output = Object.assign(document.createElement('output'), { value: read(weather[key]) });
  label.append(name, input, output);
  input.addEventListener('input', () => {
    weather[key] = Number(input.value);
    output.value = read(weather[key]);
    engine?.setWeather(weather);
  });
}

/** Where along the road one stands, where one is on the way to, and where one looks: radians to the right of the road, and up. */
let [along, wish, yaw, pitch] = [Number(query.get('s') ?? 720), Number(query.get('s') ?? 720), Number(query.get('yaw') ?? 0.32), Number(query.get('pitch') ?? 0.02)];
canvas.addEventListener('pointerdown', (e) => canvas.setPointerCapture(e.pointerId));
canvas.addEventListener('pointermove', (e) => {
  if (!canvas.hasPointerCapture(e.pointerId)) return;
  const scale = 1.3 / canvas.clientHeight;
  yaw -= e.movementX * scale;
  pitch = Math.min(1.2, Math.max(-0.7, pitch + e.movementY * scale));
});
canvas.addEventListener('wheel', (e) => (wish -= e.deltaY * 0.03), { passive: true });
canvas.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowUp') wish += 4;
  if (e.key === 'ArrowDown') wish -= 4;
  if (e.key === 'ArrowLeft') yaw -= 0.08;
  if (e.key === 'ArrowRight') yaw += 0.08;
});

/** Walks at the side of the road, eyes 1.7 metres above the snow. */
function step(e: Outdoor, dt: number, strolls: boolean): void {
  if (strolls) wish += dt * 0.9;
  const { land } = e.assets;
  wish = Math.min(land.road.length - 40, Math.max(40, wish));
  along += (wish - along) * (1 - Math.exp(-dt * 3));
  const p = land.road.at(along);
  const [x, z] = [p.x - p.tz * 1.5, p.z + p.tx * 1.5];
  const eye: Vec3 = [x, land.ground(x, z) + 1.7, z];
  const heading = Math.atan2(p.tz, p.tx) + yaw;
  e.camera.position = eye;
  e.camera.target = [eye[0] + Math.cos(heading) * Math.cos(pitch), eye[1] + Math.sin(pitch), eye[2] + Math.sin(heading) * Math.cos(pitch)];
  e.camera.focalLength = 28;
  withoutCar(e);
}

async function create(gpu: GPU, level: Level): Promise<Outdoor> {
  return (engine = await Outdoor.create(gpu, await world(level), weather, level));
}

if (capturing) {
  // For the picture tools: one frame after the other, as they ask for them.
  [canvas.width, canvas.height] = [canvas.clientWidth, canvas.clientHeight];
  const e = await create(await createGPU(canvas), (query.get('level') as Level | null) ?? 'medium');
  form.hidden = !query.has('panel');
  note.textContent = '';
  exposeCapture(e, (dt) => (step(e, dt, false), e.render(dt)));
} else {
  new Experience<Outdoor>({
    canvas,
    level: (query.get('level') as Level | null) ?? 'auto',
    climb: { most: 'high', handheld: 'medium' },
    create: async (gpu, level) => {
      const e = await create(gpu, level);
      return { engine: e, update: (dt, view) => step(e, dt, !view.calm) };
    },
    onReady: () => (note.textContent = ''),
    onFallback: (why) => (note.textContent = `This page needs WebGPU: ${why}`),
  });
}
