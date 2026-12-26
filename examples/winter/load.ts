import type { Level } from '../../src';
import { Land, landscape, type OutdoorAssets } from '../../src/outdoor';
import { roadside } from '../../src/three/roadside';
import { SHORE } from './land';

const FILES = import.meta.glob('../../assets/{ground,trees}/*.{webp,json}', { query: '?url', import: 'default', eager: true }) as Record<string, string>;

async function file(name: string): Promise<Response> {
  const r = await fetch(FILES[`../../assets/${name}`]!);
  if (!r.ok) throw new Error(`Could not load ${name}: ${r.status}`);
  return r;
}
const image = async (name: string) => createImageBitmap(await (await file(name)).blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
const pair = (name: string) => Promise.all([image(`trees/${name}-colour.webp`), image(`trees/${name}-shape.webp`)]);

/** Everything for a winter landscape: pictures of snow and trees from `assets`, a land, lamp posts and snow poles. */
export async function world(level: Level): Promise<OutdoorAssets> {
  const large = level === 'high' || level === 'ultra' ? '-large' : '';
  const [shapes, forest, branch, stand, bark, wood, snow] = await Promise.all([
    file('trees/trees.json').then((r) => r.json()), pair('forest'), pair('branch'), pair('stand'), pair('bark'), pair('wood'),
    Promise.all(['soft', 'packed', 'lumps', 'grit'].map((n) => image(`ground/${n}${large}.webp`))),
  ]);
  return landscape({ land: new Land(SHORE), shapes, forest, branch, stand, bark, wood, snow, roadside: roadside() });
}
