// Renders an example and writes PNGs. Usage:
//   node tools/shot.mjs studio out.png [--size=960x540] [--frames=24] [--refine=0] [--budget=45] [--query=level=low&p=0.5]
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { listen, open } from './browser.mjs';

const [example, out, ...rest] = process.argv.slice(2);
const opt = Object.fromEntries(rest.map((a) => a.replace(/^--/, '').split(/=(.*)/s)));
const [width, height] = (opt.size ?? '960x540').split('x').map(Number);
const { base, browser, close } = await open();
const page = await browser.newPage({ viewport: { width, height } });
const problems = [];
listen(page, problems);
const t0 = Date.now();
await page.goto(`${base}/examples/${example}/index.html?capture&${opt.query ?? ''}`);
// Stop at the first problem instead of waiting for a page that will never be ready.
const deadline = Date.now() + 90_000;
while (!problems.length && !(await page.evaluate(() => Boolean(window.vitrine)))) {
  if (Date.now() > deadline) problems.push('The example did not become ready within 90 s');
  await new Promise((r) => setTimeout(r, 100));
}
const t1 = Date.now();
if (!problems.length) {
  const { png, ...stats } = await page.evaluate((o) => window.vitrine.capture(o), {
    frames: Number(opt.frames ?? 24),
    refine: Number(opt.refine ?? 0),
    budget: Number(opt.budget ?? 45),
    ...(opt.dt ? { dt: Number(opt.dt) } : {}),
  });
  console.log(JSON.stringify(stats));
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, Buffer.from(png, 'base64'));
}
problems.push(...(await page.evaluate(() => window.vitrine?.errors ?? []).catch(() => [])));
await close();
console.log(`${example}: ready ${t1 - t0} ms, drawn in ${Date.now() - t1} ms`);
if (problems.length) {
  console.error([...new Set(problems)].slice(0, 12).join('\n---\n'));
  process.exit(1);
}
