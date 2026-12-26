// Draws variations of one view in a single session, which saves the slow start.
//   node tools/try.mjs watch "p=1&level=low" shots/try [--size=640x400] [--budget=6] name="js run before the picture" ...
// The snippet sees `v` (window.vitrine), `e` (the engine) and `s` (the scene).
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { listen, open } from './browser.mjs';
const [example, query, out, ...rest] = process.argv.slice(2);
const opt = Object.fromEntries(rest.filter((a) => a.startsWith('--')).map((a) => a.slice(2).split(/=(.*)/s)));
const list = rest.filter((a) => !a.startsWith('--')).map((a) => a.split(/=(.*)/s));
const [width, height] = (opt.size ?? '640x400').split('x').map(Number);
const { base, browser, close } = await open();
const page = await browser.newPage({ viewport: { width, height } });
const problems = [];
listen(page, problems);
await page.goto(`${base}/examples/${example}/index.html?capture&${query}`);
const deadline = Date.now() + 60_000;
while (!problems.length && !(await page.evaluate(() => Boolean(window.vitrine)))) {
  if (Date.now() > deadline) problems.push('not ready within 60 s');
  await new Promise((r) => setTimeout(r, 100));
}
mkdirSync(dirname(out), { recursive: true });
for (const [name, code] of list) {
  if (problems.length) break;
  const { png, ...stats } = await page.evaluate(([code, budget]) => {
    const v = window.vitrine;
    new Function('v', 'e', 's', code)(v, v.engine, v.engine.scene);
    v.engine.cut();
    return v.capture({ frames: 300, budget });
  }, [code ?? '', Number(opt.budget ?? 6)]);
  writeFileSync(`${out}-${name}.png`, Buffer.from(png, 'base64'));
  console.log(name, JSON.stringify(stats));
}
problems.push(...(await page.evaluate(() => window.vitrine?.errors ?? []).catch(() => [])));
await close();
if (problems.length) { console.error([...new Set(problems)].slice(0, 6).join('\n---\n')); process.exit(1); }
