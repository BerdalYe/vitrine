import { v3, type Vec3 } from '../math/vec';
import type { CabinAssets } from './cabin';
import type { Land } from './land';
import type { CarState, Outdoor, OutdoorAssets, OutdoorPictures } from './outdoor';
import { PROPS } from './props';
import type { Thing } from './things';
import { HOUSE_KINDS } from './town';
import type { CarModel } from './vehicle';

/** Stand-ins for whoever wants the land and its weather, and brings no car, no houses and nothing to put up beside the road. */

/** One triangle without any size, for each part that is asked for. */
const nothing = (parts: number) => ({ vertices: new Uint32Array(3 * 8), indices: new Uint32Array(3 * parts) });

function noCar(): CarModel {
  return {
    ...nothing(7), lo: [-0.8, 0.1, -2], size: [1.6, 1.3, 4], hubs: [[0.7, 0.3, -1.2], [-0.7, 0.3, -1.2], [0.7, 0.3, 1.2], [-0.7, 0.3, 1.2]], radius: 0.3,
    groups: Array.from({ length: 7 }, () => 3), shell: new Uint32Array(24), shellIndices: new Uint16Array(4),
  };
}
/** As many moving pieces as cabin.wgsl has room for. */
const PARTS = 17;
const noCabin = (): CabinAssets['model'] => ({
  ...nothing(2), lo: [0, 0, 0], size: [1, 1, 1], parts: Array.from({ length: PARTS }, (_, i) => `part ${i}`), groups: [3, 3], pivots: { wiperL: [[0, 0, 0], [0, 1, 0]], wiperR: [[0, 0, 0], [0, 1, 0]] },
});
const noThing = (levels: number): Thing => ({
  vertices: new Uint32Array(3 * 6), indices: new Uint32Array(3), ranges: Array.from({ length: levels }, () => [0, 3]), params: new Float32Array(132), middle: 0, reach: 0,
});

/** Blank paper in place of the pictures of a car. */
export function noPictures(): Pick<OutdoorPictures, 'carPictures' | 'cabin'> {
  const blank = (many: number) => Array.from({ length: many }, () => {
    const c = new OffscreenCanvas(4, 4);
    c.getContext('2d')!.fillRect(0, 0, 4, 4);
    return c.transferToImageBitmap();
  });
  return { carPictures: [blank(12), blank(12), blank(6)], cabin: { print: blank(1)[0]!, stuff: blank(4) } };
}

/** What a landscape needs: a land, pictures of snow and trees, and what the lamp posts and snow poles look like. */
export type Landscape = { land: Land } & Pick<OutdoorAssets, 'shapes' | 'roadside'> & Omit<OutdoorPictures, 'carPictures' | 'cabin'>;

/** Fills in everything that has to do with a car or with houses. */
export function landscape(of: Landscape): OutdoorAssets {
  const { carPictures, cabin } = noPictures();
  return { ...of, carPictures, car: noCar(), cabin: { ...cabin, model: noCabin() }, houses: HOUSE_KINDS.map(() => noThing(3)), props: PROPS.map(() => noThing(2)) };
}

/** So deep under the ground that no lamp of it, no shadow and no gust round it shows. */
const DEEP: Vec3 = [0, -4000, 0];

/** Call this once a frame where there is no car: the finest snow then lies round whoever looks. */
export function withoutCar(engine: Outdoor): void {
  const car: CarState = engine.car;
  const { position: eye } = engine.camera;
  car.position = [eye[0], engine.assets.land.ground(eye[0], eye[2]), eye[2]];
  car.velocity = [0, 0, 0];
  car.speed = car.lamps = car.brake = car.snow = 0;
  const deep = v3.add(car.position, DEEP);
  for (const part of car.parts) part.set(deep, 12);
}
