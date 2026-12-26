/** Open country in winter: snow, forest, sky, weather, roads, and whatever drives on them. */

export { Outdoor, type CarState, type OutdoorAssets, type OutdoorPictures } from './outdoor';
export { landscape, noPictures, withoutCar, type Landscape } from './bare';
export { moodOf, sunHeight, type Mood, type Weather } from './weather';
export { OUTDOOR, tuned, type OutdoorQuality, type Tuning } from './quality';
export { Land } from './land';
export type { Fell, Lake, LampRow, LandPlan, Street } from './landplan';
export type { RoadPlan, Yard } from './roads';
export { beyond, leave, mapped, pegs, trace, type Trace } from './trace';
export { Terrain } from './terrain';
export { buildThing, MADE_OF, type Thing, type ThingModel } from './things';
export { HOUSE_KINDS, type HouseKind } from './town';
export { PROPS, type PropKind } from './props';
export { unpackCar, type CarModel } from './vehicle';
export { unpackCabin, type CabinAssets, type CabinModel, type CabinState } from './cabin';
export { unpackPerson, type PersonModel } from './person';
