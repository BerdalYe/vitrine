import type { Object3D, PerspectiveCamera, RectAreaLight, DirectionalLight, Light } from 'three';
import type { Camera } from '../scene/camera';
import type { RectLight, Node } from '../scene/scene';
import type { Engine } from '../engine';
import { addModel } from '../loaders/gltf';
import type { Vec3 } from '../math/vec';
import { fromThree, type ThreeModel } from './convert';

export { fromThree, type ThreeModel, type ThreePart } from './convert';
export { lampPost, roadside, snowPole } from './roadside';

/** A three.js object that lives in a scene of this engine. */
export interface ThreeLink {
  nodes: Node[];
  /** What could not be brought across, in plain words. */
  left: string[];
  /** Call once a frame, after moving things in three.js: places, visibility and the lights follow. Shapes and materials stay as they were. */
  update(): void;
}

/**
 * Shows a three.js object with this engine's light. Meshes with their materials and pictures come across, and so do
 * directional lights (as the sun) and rectangular ones. Whatever moves them goes on working: animations, controls, physics.
 */
export async function addThree(engine: Engine, root: Object3D): Promise<ThreeLink> {
  const model: ThreeModel = fromThree(root);
  const nodes = await addModel(engine, model);
  const left = [...model.left];
  const { scene } = engine;
  const lights: { from: Light; to: RectLight }[] = [];
  let sun: DirectionalLight | null = null;
  root.traverse((o) => {
    const l = o as Light & { isRectAreaLight?: boolean; isDirectionalLight?: boolean };
    if (!l.isLight) return;
    if (l.isDirectionalLight && !sun) {
      sun = o as DirectionalLight;
      scene.sun ??= { direction: [0, 1, 0], irradiance: [0, 0, 0], angularRadius: 0.27 };
    } else if (l.isRectAreaLight && scene.lights.length < 3) {
      const to: RectLight = { position: [0, 0, 0], target: [0, 0, 1], width: 1, height: 1, radiance: [0, 0, 0], visible: false, shadow: true };
      scene.lights.push(to);
      lights.push({ from: l, to });
    } else left.push(`a light of the kind ${l.type}`);
  });

  const shown = (o: Object3D): boolean => {
    for (let p: Object3D | null = o; p; p = p.parent) if (!p.visible) return false;
    return true;
  };
  const place = (o: Object3D): Vec3 => [o.matrixWorld.elements[12]!, o.matrixWorld.elements[13]!, o.matrixWorld.elements[14]!];
  const glow = (l: Light): Vec3 => (shown(l) ? [l.color.r * l.intensity, l.color.g * l.intensity, l.color.b * l.intensity] : [0, 0, 0]);

  // three.js leaves shadows off until asked. Where nobody asked, everything throws one, as it would.
  const shadows = model.parts.some((p) => p.from.castShadow);
  const update = () => {
    root.updateWorldMatrix(true, true);
    model.parts.forEach(({ from, instance }, i) => {
      const node = nodes[i]!;
      node.visible = shown(from);
      node.castShadow = from.castShadow || !shadows;
      const e = worldOf(from, instance);
      // A new matrix means that something moved, so it is only made when that is true.
      if (e.some((x, k) => Math.fround(x) !== node.matrix[k])) node.matrix = Float32Array.from(e);
    });
    if (sun && scene.sun) {
      // What it shines at need not be part of the scene.
      sun.target.updateWorldMatrix(true, false);
      const [a, b] = [place(sun), place(sun.target)];
      Object.assign(scene.sun, { direction: [a[0] - b[0], a[1] - b[1], a[2] - b[2]], irradiance: glow(sun) });
    }
    for (const { from, to } of lights) {
      const e = from.matrixWorld.elements;
      const r = from as RectAreaLight;
      const p = place(from);
      Object.assign(to, { position: p, target: [p[0] - e[8]!, p[1] - e[9]!, p[2] - e[10]!], width: r.width, height: r.height, radiance: glow(from) });
    }
  };
  update();
  return { nodes, left, update };
}

function worldOf(o: ThreeModel['parts'][number]['from'], instance: number): number[] {
  const w = o.matrixWorld.elements;
  const many = o as typeof o & { isInstancedMesh?: boolean; instanceMatrix?: { array: ArrayLike<number> } };
  if (!many.isInstancedMesh) return w as unknown as number[];
  const m = many.instanceMatrix!.array;
  const out: number[] = [];
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) out.push([0, 1, 2, 3].reduce((sum, k) => sum + w[k * 4 + r]! * m[instance * 16 + c * 4 + k]!, 0));
  return out;
}

/** Lets this engine's camera look through one of three.js. Focus and aperture stay as they are set here. */
export function followCamera(camera: Camera, from: PerspectiveCamera): void {
  from.updateWorldMatrix(true, false);
  const e = from.matrixWorld.elements;
  camera.position = [e[12]!, e[13]!, e[14]!];
  camera.target = [e[12]! - e[8]!, e[13]! - e[9]!, e[14]! - e[10]!];
  camera.up = [e[4]!, e[5]!, e[6]!];
  camera.near = from.near;
  camera.focalLength = (18 * from.zoom) / (Math.tan((from.fov * Math.PI) / 360) * Math.max(from.aspect, camera.minAspect));
}
