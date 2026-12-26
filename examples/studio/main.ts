import { createGPU, Engine, roundedBox, Scene, sphere, type Level } from '../../src';
import { capturing, exposeCapture, query } from '../harness';

const canvas = document.querySelector('canvas')!;

function buildScene(): Scene {
  const s = new Scene();
  const concrete = s.material({ baseColor: [0.42, 0.41, 0.39], roughness: 0.82, program: 'concrete', params: [2.4, 1.2, 0, 0] });
  const floor = s.material({ baseColor: [0.3, 0.29, 0.28], roughness: 0.5, program: 'concrete', params: [0, 0, 0.62, 0] });
  const box = (w: number, h: number, d: number, x: number, y: number, z: number, m = concrete) =>
    s.add({ geometry: roundedBox([w, h, d], 0.012), material: m, position: [x, y, z] });
  box(8, 0.3, 7, 0, -0.15, 0, floor);
  box(8, 3.6, 0.3, 0, 1.8, -3.5);
  box(0.3, 3.6, 7, -4, 1.8, 0);
  box(0.3, 3.6, 7, 4, 1.8, 0);
  box(8, 3.6, 0.3, 0, 1.8, 3.6);
  // Roof with a slot the sun comes through.
  box(8, 0.3, 4.2, 0, 3.75, 1.4);
  box(8, 0.3, 1.5, 0, 3.75, -2.75);

  const ball = sphere(0.36, 96);
  const put = (x: number, z: number, m: Parameters<Scene['material']>[0]) =>
    s.add({ geometry: ball, material: s.material(m), position: [x, 0.36, z] });
  put(-1.9, -0.35, { baseColor: [1.0, 0.71, 0.29], metallic: 1, roughness: 0.22 });
  put(-0.95, 0.35, { baseColor: [0.78, 0.44, 0.31], roughness: 0.42, subsurface: 1, scatter: [0.05, 0.019, 0.01] });
  const glass = put(0.02, -0.3, { transmission: 1, ior: 1.5, roughness: 0.03, attenuation: [0.86, 0.96, 0.92], attenuationDistance: 0.5, dispersion: 0.012 });
  put(0.98, 0.35, { baseColor: [0.32, 0.01, 0.012], roughness: 0.5, clearcoat: 1, clearcoatRoughness: 0.04 });
  put(1.92, -0.35, { baseColor: [0.9, 0.9, 0.92], metallic: 1, roughness: 0.05 });
  s.add({
    geometry: roundedBox([1.5, 1.9, 0.22], 0.012),
    material: s.material({ baseColor: [0.013, 0.0135, 0.015], roughness: 0.05, program: 'marble' }),
    position: [0, 0.95, -1.7],
  });
  s.caustic = { node: glass, receiverY: 0 };

  s.sun = { direction: [0.42, 1, -0.28], irradiance: [26, 22.5, 17.5], angularRadius: 0.5 };
  s.sky = { zenith: [0.35, 0.62, 1.25], horizon: [0.95, 1.12, 1.35], ground: [0.12, 0.11, 0.1] };
  s.lights.push({ position: [0, 3.88, -1.35], target: [0, 0, -1.35], width: 8, height: 1.3, radiance: [1.1, 1.45, 2.1], visible: true, shadow: true });
  s.lights.push({ position: [-3.7, 2.0, 2.2], target: [0, 0.6, 0], width: 1.6, height: 2.2, radiance: [2.1, 1.75, 1.4], visible: false, shadow: true });
  s.fog = { density: 0.012, color: [1, 1, 1], anisotropy: 0.55, heightFalloff: 0.1, baseHeight: 0 };
  s.bounds = { min: [-4.1, -0.3, -3.6], max: [4.1, 3.9, 3.7] };
  s.probeBounds = { min: [-3.7, 0.1, -3.2], max: [3.7, 3.45, 3.3] };
  s.probeCount = [13, 6, 12];
  return s;
}

const gpu = await createGPU(canvas);
const engine = await Engine.create(gpu, buildScene(), (query.get('level') as Level | null) ?? 'high');
engine.camera.position = [0.25, 1.15, 3.35];
engine.camera.target = [0, 0.62, -0.4];
engine.camera.focalLength = 34;
engine.camera.fStop = 2;
engine.camera.focusDistance = 3.4;
engine.camera.exposure = Number(query.get('ev') ?? 0.3);

const size = () => {
  const r = capturing ? 1 : Math.min(devicePixelRatio, engine.quality.maxPixelRatio);
  canvas.width = Math.round(canvas.clientWidth * r);
  canvas.height = Math.round(canvas.clientHeight * r);
};
size();
addEventListener('resize', size);
exposeCapture(engine, (dt) => engine.render(dt));

if (!capturing) {
  let angle = 0.07;
  let height = 1.15;
  canvas.addEventListener('pointermove', (e) => {
    if (!e.buttons) return;
    angle -= e.movementX * 0.004;
    height = Math.min(2.8, Math.max(0.25, height + e.movementY * 0.006));
  });
  let last = performance.now();
  const loop = (now: number) => {
    engine.camera.position = [Math.sin(angle) * 3.35, height, Math.cos(angle) * 3.35];
    engine.render((now - last) / 1000);
    last = now;
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}
