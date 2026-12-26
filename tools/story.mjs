// Renders several moments of a scroll story in one go.
//   node tools/story.mjs showpiece 0,1,2 [--size=640x360] [--budget=10] [--refine=0] [--level=low] [--out=shots/story]
// `budget` is seconds per picture.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { listen, open } from './browser.mjs';
const [example, list, ...rest] = process.argv.slice(2);
const opt = Object.fromEntries(rest.map((a) => a.replace(/^--/, '').split(/=(.*)/s)));
const [width, height] = (opt.size ?? '640x360').split('x').map(Number);
const { base, browser, close } = await open();
const page = await browser.newPage({ viewport: { width, height } });
const problems = [];
listen(page, problems);
await page.goto(`${base}/examples/${example}/index.html?capture&level=${opt.level ?? 'low'}&p=${list.split(',')[0]}`);
const deadline = Date.now() + 60_000;
while (!problems.length && !(await page.evaluate(() => Boolean(window.vitrine)))) {
  if (Date.now() > deadline) problems.push('not ready within 60 s');
  await new Promise((r) => setTimeout(r, 100));
}
const out = opt.out ?? 'shots/story';
mkdirSync(dirname(out), { recursive: true });
for (const [i, p] of list.split(',').entries()) {
  if (problems.length) break;
  const { png, ...stats } = await page.evaluate(([p, first, o]) => {
    if (!first) window.vitrine.seek(p);
    return window.vitrine.capture(o);
  }, [Number(p), i === 0, { frames: Number(opt.frames ?? 200), refine: Number(opt.refine ?? 0), budget: Number(opt.budget ?? 10) }]);
  writeFileSync(`${out}-${p}.png`, Buffer.from(png, 'base64'));
  console.log(p, JSON.stringify(stats));
}
problems.push(...(await page.evaluate(() => window.vitrine?.errors ?? []).catch(() => [])));
await close();
if (problems.length) { console.error([...new Set(problems)].slice(0, 8).join('\n---\n')); process.exit(1); }
