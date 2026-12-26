import { addModel, createGPU, Engine, parseGLTF, plane, roundedBox, Scene, sphere, type Level, type MaterialParams, type Vec3 } from '../../src';

/** Each case returns a list of failed expectations. Pictures are compared as shown, 0 to 255. */
type Case = () => Promise<string[]>;
const canvas = document.querySelector('canvas')!;

async function start(scene: Scene, level: Level = 'low'): Promise<Engine> {
  const e = await Engine.create(await createGPU(canvas), scene, level);
  Object.assign(e.film, { bloom: 0, grain: 0, vignette: 0, fringe: 0, sharpen: 0 });
  e.quality = { ...e.quality, scale: 1, probeShare: 1, bokeh: 0 };
  e.camera.fStop = 0;
  return e;
}
async function live(e: Engine, frames = 24): Promise<void> {
  e.refine = false;
  for (let i = 0; i < frames; i++) {
    e.render(1 / 60);
    await e.gpu.device.queue.onSubmittedWorkDone();
  }
}
async function traced(e: Engine, samples: number): Promise<void> {
  e.setTraceBudget(1e6);
  e.render(0);
  // Ask for more than is used: a finished picture is not drawn again, and `look` needs a drawn frame.
  e.beginStill(samples * 4);
  while (e.samples < samples) {
    e.render(0);
    await e.gpu.device.queue.onSubmittedWorkDone();
  }
}
/** Mean colour of a box given in shares of the picture. Must follow a render in the same task. */
function look(e: Engine): (x: number, y: number, w: number, h: number) => Vec3 {
  e.render(0);
  const c = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d')!;
  c.drawImage(canvas, 0, 0);
  return (x, y, w, h) => {
    const W = canvas.width;
    const H = canvas.height;
    const d = c.getImageData(Math.round(x * W), Math.round(y * H), Math.max(1, Math.round(w * W)), Math.max(1, Math.round(h * H))).data;
    const sum: Vec3 = [0, 0, 0];
    for (let i = 0; i < d.length; i++) if (i % 4 < 3) sum[(i % 4) as 0 | 1 | 2] += d[i]!;
    return sum.map((v) => v / (d.length / 4)) as Vec3;
  };
}
const far = (a: Vec3, b: Vec3) => Math.max(...a.map((v, i) => Math.abs(v - b[i]!)));
const show = (v: Vec3) => v.map((x) => x.toFixed(0)).join(' ');
const finish = (e: Engine, failed: string[]) => {
  failed.push(...e.gpu.errors);
  e.destroy();
  return failed;
};

/** A white thing under an evenly bright sky must vanish: any light gained or lost shows up as an outline. */
const furnace = (name: string, m: MaterialParams, trace: boolean, limit: number): Case => async () => {
  const s = new Scene();
  s.sky = { zenith: [1, 1, 1], horizon: [1, 1, 1], ground: [1, 1, 1] };
  s.add({ geometry: sphere(0.8, 96), material: s.material(m) });
  s.bounds = { min: [-1, -1, -1], max: [1, 1, 1] };
  const e = await start(s);
  e.camera.position = [0, 0, 4];
  e.camera.target = [0, 0, 0];
  e.camera.exposure = -2;
  await live(e, trace ? 1 : 16);
  if (trace) await traced(e, 48);
  const at = look(e);
  const sky = at(0.02, 0.1, 0.08, 0.8);
  const ball = at(0.42, 0.4, 0.16, 0.2);
  if (Math.min(...sky) < 60 || Math.max(...sky) > 220) return finish(e, [`${name}: sky is ${show(sky)}, too dark or bright to compare anything`]);
  const failed = far(sky, ball) > limit ? [`${name}: ball ${show(ball)} against sky ${show(sky)}, more than ${limit} apart`] : [];
  return finish(e, failed);
};

const agree: Case = async () => {
  const s = new Scene();
  const wall = s.material({ baseColor: [0.6, 0.6, 0.6], roughness: 0.9 });
  const red = s.material({ baseColor: [0.6, 0.06, 0.05], roughness: 0.9 });
  const box = (size: Vec3, position: Vec3, material = wall) => s.add({ geometry: roundedBox(size, 0.005), material, position });
  box([4.4, 0.2, 4.4], [0, -0.1, 0]);
  box([4.4, 0.2, 4.4], [0, 3.1, 0]);
  box([4.4, 3.4, 0.2], [0, 1.5, -2.1]);
  box([4.4, 3.4, 0.2], [0, 1.5, 2.1]);
  box([0.2, 3.4, 4.4], [-2.1, 1.5, 0], red);
  box([0.2, 3.4, 4.4], [2.1, 1.5, 0]);
  box([0.8, 1.4, 0.8], [0.4, 0.7, -0.4]);
  s.lights.push({ position: [0, 2.95, 0], target: [0, 0, 0], width: 1.4, height: 1.4, radiance: [9, 9, 9], visible: true, shadow: true });
  s.sky = { zenith: [0, 0, 0], horizon: [0, 0, 0], ground: [0, 0, 0] };
  s.bounds = { min: [-2, 0, -2], max: [2, 3, 2] };
  s.probeBounds = { min: [-1.8, 0.2, -1.8], max: [1.8, 2.8, 1.8] };
  s.probeCount = [8, 6, 8];
  const e = await start(s);
  e.camera.position = [0, 1.5, 1.9];
  e.camera.target = [0, 1.3, 0];
  e.camera.focalLength = 20;
  await live(e, 40);
  const areas = [0, 0.25, 0.5, 0.75].flatMap((x) => [0, 1 / 3, 2 / 3].map((y) => [x, y, 0.25, 1 / 3] as const));
  const now = look(e);
  const a = areas.map((q) => now(...q));
  await traced(e, 40);
  const still = look(e);
  const b = areas.map((q) => still(...q));
  const mean = (l: Vec3[]) => l.flat().reduce((x, y) => x + y, 0) / l.length / 3;
  const failed: string[] = [];
  if (Math.abs(mean(a) - mean(b)) > 12) failed.push(`whole picture: live ${mean(a).toFixed(1)}, traced ${mean(b).toFixed(1)}`);
  a.forEach((v, i) => far(v, b[i]!) > 30 && failed.push(`area ${i}: live ${show(v)}, traced ${show(b[i]!)}`));
  if (!(b[0]![0] > b[0]![2] * 1.2)) failed.push(`red wall is not red: ${show(b[0]!)}`);
  return finish(e, failed);
};

/** A textured square written as glTF: left half green, right half blue. */
const model: Case = async () => {
  const picture = new OffscreenCanvas(64, 64);
  const c = picture.getContext('2d')!;
  c.fillStyle = '#10c020';
  c.fillRect(0, 0, 32, 64);
  c.fillStyle = '#1030d0';
  c.fillRect(32, 0, 32, 64);
  const png = new Uint8Array(await (await picture.convertToBlob()).arrayBuffer());
  const g = plane(2, 2, 1);
  const parts = [new Uint8Array(g.positions.buffer), new Uint8Array(g.normals.buffer), new Uint8Array(g.uvs.buffer), new Uint8Array(g.indices.buffer), png];
  let at = 0;
  const views = parts.map((p) => {
    const v = { buffer: 0, byteOffset: at, byteLength: p.length };
    at = (at + p.length + 3) & ~3;
    return v;
  });
  const bin = new Uint8Array(at);
  parts.forEach((p, i) => bin.set(p, views[i]!.byteOffset));
  const n = g.positions.length / 3;
  const doc = {
    asset: { version: '2.0' },
    nodes: [{ mesh: 0, rotation: [Math.SQRT1_2, 0, 0, Math.SQRT1_2] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { metallicFactor: 0, baseColorTexture: { index: 0 } } }],
    textures: [{ source: 0 }],
    images: [{ bufferView: 4, mimeType: 'image/png' }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: n, type: 'VEC3' }, { bufferView: 1, componentType: 5126, count: n, type: 'VEC3' },
      { bufferView: 2, componentType: 5126, count: n, type: 'VEC2' }, { bufferView: 3, componentType: 5125, count: g.indices.length, type: 'SCALAR' },
    ],
    bufferViews: views,
    buffers: [{ byteLength: at, uri: `data:application/octet-stream;base64,${btoa(String.fromCharCode(...bin))}` }],
  };
  const s = new Scene();
  s.sky = { zenith: [1, 1, 1], horizon: [1, 1, 1], ground: [1, 1, 1] };
  s.bounds = { min: [-1, -1, -1], max: [1, 1, 1] };
  const e = await start(s);
  await addModel(e, await parseGLTF(new TextEncoder().encode(JSON.stringify(doc))));
  e.camera.position = [0, 0, 3];
  e.camera.target = [0, 0, 0];
  e.camera.exposure = -1;
  await live(e, 8);
  const p = look(e);
  const left = p(0.36, 0.4, 0.08, 0.2);
  const right = p(0.56, 0.4, 0.08, 0.2);
  const failed: string[] = [];
  if (!(left[1] > left[0] * 1.3 && left[1] > left[2] * 1.3)) failed.push(`left half should be green, is ${show(left)}`);
  if (!(right[2] > right[0] * 1.3 && right[2] > right[1] * 1.3)) failed.push(`right half should be blue, is ${show(right)}`);
  return finish(e, failed);
};

/** Canvas sizes a page can pass through while it loads, rotates or hides. */
const sizes: Case = async () => {
  const s = new Scene();
  s.add({ geometry: sphere(0.5, 16), material: s.material({}) });
  const e = await start(s);
  for (const [w, h] of [[0, 0], [1, 1], [3, 200], [200, 3], [160, 120]] as const) {
    canvas.width = w;
    canvas.height = h;
    e.render(1 / 60);
    await e.gpu.device.queue.onSubmittedWorkDone();
  }
  return finish(e, []);
};

const white: MaterialParams = { baseColor: [1, 1, 1], roughness: 1 };
const chrome: MaterialParams = { baseColor: [1, 1, 1], metallic: 1, roughness: 0.4 };
const cases: Record<string, Case> = {
  'furnace-matt': furnace('matt white', white, false, 8),
  'furnace-metal': furnace('rough metal', chrome, false, 8),
  'furnace-matt-traced': furnace('matt white, traced', white, true, 5),
  'furnace-metal-traced': furnace('rough metal, traced', chrome, true, 5),
  agree,
  model,
  sizes,
};
Object.assign(window, { cases });
