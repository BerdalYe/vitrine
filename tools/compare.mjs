// Renders one example with both renderers and prints how their brightness compares, block by block.
//   node tools/compare.mjs studio [--size=256x144] [--samples=24] [--query=...] [--out=shots/compare]
import { mkdirSync, writeFileSync } from 'node:fs';
import { listen, open } from './browser.mjs';
const [example, ...rest] = process.argv.slice(2);
const opt = Object.fromEntries(rest.map((a) => a.replace(/^--/, '').split(/=(.*)/s)));
const [width, height] = (opt.size ?? '256x144').split('x').map(Number);
const { base, browser, close } = await open();
const page = await browser.newPage({ viewport: { width, height } });
const problems = [];
listen(page, problems);
await page.goto(`${base}/examples/${example}/index.html?capture&${opt.query ?? ''}`);
const deadline = Date.now() + 60_000;
while (!problems.length && !(await page.evaluate(() => Boolean(window.vitrine)))) {
  if (Date.now() > deadline) problems.push('not ready within 60 s');
  await new Promise((r) => setTimeout(r, 100));
}
if (!problems.length) {
  const [live, still] = await page.evaluate(async (samples) => {
    const e = window.vitrine.engine;
    Object.assign(e.film, { grain: 0, fringe: 0, sharpen: 0 });
    return [await window.vitrine.capture({ frames: 30, budget: 18 }), await window.vitrine.capture({ frames: 0, refine: samples, budget: 25 })];
  }, Number(opt.samples ?? 24));
  const grid = await page.evaluate(async (pair) => {
    const read = async (b64) => {
      const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
      const c = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
      c.drawImage(bitmap, 0, 0);
      return c.getImageData(0, 0, bitmap.width, bitmap.height);
    };
    const imgs = await Promise.all(pair.map(read));
    const [cols, rows] = [12, 7];
    return imgs.map((d) => Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => {
      let s = 0, n = 0;
      for (let y = Math.floor(r * d.height / rows); y < Math.floor((r + 1) * d.height / rows); y++)
        for (let x = Math.floor(c * d.width / cols); x < Math.floor((c + 1) * d.width / cols); x++) {
          const i = (y * d.width + x) * 4;
          s += d.data[i] * 0.21 + d.data[i + 1] * 0.72 + d.data[i + 2] * 0.07; n++;
        }
      return Math.round(s / n);
    })));
  }, [live.png, still.png]);
  const out = opt.out ?? 'shots/compare';
  mkdirSync('shots', { recursive: true });
  writeFileSync(`${out}-live.png`, Buffer.from(live.png, 'base64'));
  writeFileSync(`${out}-still.png`, Buffer.from(still.png, 'base64'));
  const mean = (g) => g.flat().reduce((a, b) => a + b) / g.flat().length;
  console.log(`live frames ${live.frames}, still samples ${still.samples}; mean 0-255: live ${mean(grid[0]).toFixed(1)}, still ${mean(grid[1]).toFixed(1)}`);
  console.log('live - still per block:');
  for (let r = 0; r < grid[0].length; r++) console.log(grid[0][r].map((v, c) => String(v - grid[1][r][c]).padStart(4)).join('') + '     | still ' + grid[1][r].map((v) => String(v).padStart(4)).join(''));
}
await close();
if (problems.length) { console.error([...new Set(problems)].slice(0, 6).join('\n')); process.exit(1); }
