// Screenshots of a story page as a visitor sees it, words included.
//   node tools/page.mjs showpiece 0,1 390x844 [--px=0.6] [--budget=8] [--level=low] [--out=shots/page]
//   node tools/page.mjs blocks palace,bowl 390x844 [--query=t=3]
import { mkdirSync } from 'node:fs';
import { listen, open } from './browser.mjs';
const [example, list, size, ...rest] = process.argv.slice(2);
const opt = Object.fromEntries(rest.map((a) => a.replace(/^--/, '').split(/=(.*)/s)));
const [width, height] = size.split('x').map(Number);
const { base, browser, close } = await open();
const page = await browser.newPage({ viewport: { width, height }, hasTouch: width < 900, isMobile: width < 900 });
const problems = [];
listen(page, problems);
mkdirSync('shots', { recursive: true });
await page.goto(`${base}/examples/${example}/index.html?capture&level=${opt.level ?? 'low'}&px=${opt.px ?? 0.6}&p=${list.split(',')[0]}&set=${list.split(',')[0]}&${opt.query ?? ''}`);
const deadline = Date.now() + 60_000;
while (!problems.length && !(await page.evaluate(() => Boolean(window.vitrine)))) {
  if (Date.now() > deadline) problems.push('not ready within 60 s');
  await new Promise((r) => setTimeout(r, 100));
}
for (const [i, p] of list.split(',').entries()) {
  if (problems.length) break;
  await page.evaluate(async ([p, first, budget]) => {
    if (!first) window.vitrine.seek(p);
    const { png, frames } = await window.vitrine.capture({ frames: 200, budget });
    console.info(`${p}: ${frames} frames`);
    // Software rendering may not reach the compositor in time, so show the same picture as an image.
    let img = document.querySelector('#proof');
    if (!img) document.querySelector('#view').after((img = Object.assign(new Image(), { id: 'proof' })));
    img.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh';
    img.src = `data:image/png;base64,${png}`;
    await img.decode();
  }, [Number.isNaN(Number(p)) ? p : Number(p), i === 0, Number(opt.budget ?? 8)]);
  await page.screenshot({ path: `${opt.out ?? 'shots/page'}-${size}-${p}.png` });
}
problems.push(...(await page.evaluate(() => window.vitrine?.errors ?? []).catch(() => [])));
await close();
if (problems.length) { console.error([...new Set(problems)].slice(0, 8).join('\n---\n')); process.exit(1); }
