import type { LandPlan } from '../../src/outdoor';

/** A road along the shore of a frozen lake, with forest behind it and a few street lamps where people live close by. */
export const SHORE: LandPlan = {
  id: 'shore', name: 'By the lake', seed: 12,
  lakes: [{ x: 0, z: 330, long: 1.7, wide: 0.95, turn: 0.06, bays: 0.8 }],
  islands: [{ x: 120, z: 330, r: 30 }],
  fells: [{ x: 250, z: 1250, wide: 900, deep: 520, high: 170, crown: 90 }],
  hills: { high: 22, rise: 26, wide: 330 },
  woods: { dense: 0.16 },
  roads: [{
    name: 'shore road',
    points: [[-980, 60], [-840, 20], [-700, 52], [-560, 14], [-420, -8], [-280, 18], [-150, 34], [-20, 12], [110, 26], [240, 8], [380, -16], [520, 22], [660, 40], [800, 6], [940, 28]],
  }],
  lamps: [{ road: 'shore road', from: [-330, 10], to: [140, 24], side: 1, apart: 42 }],
  rails: ['shore road'],
  big: ['shore road'],
  names: [{ text: 'Shore road', x: 0, z: 0 }],
  stages: [],
};
