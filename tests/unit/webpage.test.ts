import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { OUTDOOR } from '../../src/outdoor/quality';
import { LEVELS } from '../../src/render/quality';

const ROOT = resolve(import.meta.dirname, '../..');
const read = (file: string) => readFileSync(resolve(ROOT, file), 'utf8');
const html = read('docs/index.html');
const js = read('docs/page.js');

/** Every picture the web page asks for, also those whose names its script puts together. */
function pictures(): string[] {
  const written = [...html.matchAll(/shots\/[\w-]+\.webp/g)].map(([f]) => f);
  const hours = [...js.matchAll(/^ {4}\['(\d{4})'/gm)].map(([, h]) => `shots/day-${h}.webp`);
  const steps = js.slice(js.indexOf('const STEPS'), js.indexOf('const stack')).match(/^ {4}\['/gm)!.map((_, i) => `shots/layer-${i + 1}.webp`);
  const weathers = [...js.slice(js.indexOf('const WEATHERS'), js.indexOf("$('weathers')")).matchAll(/^ {4}\['(\w+)'/gm)].map(([, w]) => `shots/${w}.webp`);
  expect([hours.length, steps.length, weathers.length]).toEqual([9, 7, 4]);
  return [...new Set([...written, ...hours, ...steps, ...weathers])];
}

describe('the web page in docs', () => {
  it('has every picture it shows, none of them heavy', () => {
    for (const p of pictures()) {
      const file = resolve(ROOT, 'docs', p);
      expect(existsSync(file), p).toBe(true);
      expect(statSync(file).size, p).toBeLessThan(700_000);
    }
  });

  it('has the film of the game, light enough to run by itself', () => {
    const [, film] = html.match(/<video[^>]* src="([^"]+)"/)!;
    expect(statSync(resolve(ROOT, 'docs', film!)).size).toBeLessThan(4_000_000);
  });

  it('says of each quality level what the engine really does', () => {
    const row = (name: string) => js.match(new RegExp(`\\['${name}', (.*)\\]`))![1]!.split(/, (?=')/).map((s) => s.replaceAll("'", ''));
    const of = <T>(f: (q: (typeof OUTDOOR)['low']) => T) => LEVELS.map((l) => f(OUTDOOR[l]));
    expect(row('Pixels, at most')).toEqual(of((q) => `${(q.maxPixels / 1e6).toFixed(1)} M`));
    expect(row('Trees reach')).toEqual(of((q) => `${q.treeReach} m`));
    expect(row('Crumbs of snow')).toEqual(of((q) => q.grains.toLocaleString('en')));
    expect(row('Shadow picture')).toEqual(of((q) => `${q.shadowSize}²`));
    expect(row('Steps through haze')).toEqual(of((q) => (q.shafts ? String(q.shafts) : 'none')));
  });
});

describe('the README', () => {
  it('leads only to files that are there', () => {
    const links = [...read('README.md').matchAll(/\]\((?!https?:|#)([^)#]+)/g)].map(([, f]) => f!);
    expect(links.length).toBeGreaterThan(5);
    for (const f of links) expect(existsSync(resolve(ROOT, f)), f).toBe(true);
  });
});
