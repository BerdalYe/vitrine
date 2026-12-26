import { mat4, quat, type Mat4, type Quat } from '../math/mat';
import type { Vec3, Vec4 } from '../math/vec';
import type { Geometry } from './geometry';
import type { MaterialParams } from './material';
import type { SkyParams } from '../render/environment';

export interface NodeParams {
  geometry: Geometry;
  material: number;
  position?: Vec3;
  rotation?: Quat;
  scale?: Vec3 | number;
  castShadow?: boolean;
  /** Seen only by bounce light. Lets something the rays cannot see, such as glowing sand, light the room. */
  glowOnly?: boolean;
  /** Free values readable in surface programs as `instances[s.inst].params`. */
  params?: Vec4;
}

export class Node {
  readonly geometry: Geometry;
  material: number;
  matrix: Mat4;
  visible = true;
  castShadow: boolean;
  glowOnly: boolean;
  params: Vec4;

  constructor(p: NodeParams) {
    this.geometry = p.geometry;
    this.material = p.material;
    this.matrix = mat4.compose(p.position ?? [0, 0, 0], p.rotation ?? quat.identity(), p.scale ?? 1);
    this.castShadow = p.castShadow ?? true;
    this.glowOnly = p.glowOnly ?? false;
    this.params = p.params ?? [0, 0, 0, 0];
  }
}

/** A glowing rectangle: a softbox, a window onto the sky, a strip light. Shines from its front only. */
export interface RectLight {
  position: Vec3;
  /** Point the front faces. */
  target: Vec3;
  width: number;
  height: number;
  radiance: Vec3;
  /** Whether the camera, reflections and glass can see it. */
  visible: boolean;
  /** Shows in reflections, but the camera itself does not see it: a studio lamp that would be in the shot. */
  offCamera?: boolean;
  shadow: boolean;
}

export interface Sun {
  /** Points towards the sun. */
  direction: Vec3;
  /** Light arriving on a surface that faces the sun. */
  irradiance: Vec3;
  /** Half-angle in degrees. The real sun is 0.27; hazy skies look like more. */
  angularRadius: number;
  /** Lets the sun in only through this opening, with edges as soft as the distance makes them. */
  window?: {
    center: Vec3;
    /** Along its width and height. */
    right: Vec3;
    up: Vec3;
    width: number;
    height: number;
    /** Panes across and up, and the width of the bars between them. */
    panes?: [number, number];
    bar?: number;
  };
}

export interface Fog {
  /** Share of light scattered per metre at the base height. */
  density: number;
  color: Vec3;
  /** -1..1; positive scatters forward, which is what makes shafts flare towards the camera. */
  anisotropy: number;
  /** Density halves roughly every `0.7 / heightFalloff` metres above `baseHeight`. */
  heightFalloff: number;
  baseHeight: number;
}

export interface Water {
  level: number;
  /** Height of the longest wave, metres. */
  amplitude: number;
}

export interface Box {
  min: Vec3;
  max: Vec3;
}

export class Scene {
  readonly nodes: Node[] = [];
  readonly materials: MaterialParams[] = [];
  /** Up to three. */
  readonly lights: RectLight[] = [];
  sun: Sun | null = null;
  sky: SkyParams = { zenith: [0.3, 0.5, 0.9], horizon: [0.8, 0.9, 1], ground: [0.2, 0.18, 0.16] };
  skyIntensity = 1;
  fog: Fog = { density: 0, color: [1, 1, 1], anisotropy: 0.4, heightFalloff: 0, baseHeight: 0 };
  water: Water | null = null;
  /** Region that needs shadows. Shadow detail is spread over this box, so keep it tight. */
  bounds: Box = { min: [-5, -0.5, -5], max: [5, 5, 5] };
  /** Region that receives bounce light, normally the inside of the room. */
  probeBounds: Box | null = null;
  probeCount: Vec3 = [12, 6, 12];
  /** Glass node whose sun caustics fall on a horizontal surface at this height. */
  caustic: { node: Node; receiverY: number; /** 0..1, for fading in. */ strength?: number } | null = null;
  /** Bumped when geometry or materials change; the renderers rebuild and restart accumulation. */
  version = 0;

  add(p: NodeParams): Node {
    const node = new Node(p);
    this.nodes.push(node);
    this.version++;
    return node;
  }

  material(m: MaterialParams): number {
    if (this.materials.length >= 255) throw new Error('A scene holds at most 255 materials');
    this.materials.push(m);
    this.version++;
    return this.materials.length - 1;
  }
}
