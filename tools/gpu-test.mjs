// Runs tests/gpu, two at a time.   node tools/gpu-test.mjs [name ...]
import { listen, open } from './browser.mjs';
const { base, browser, close } = await open();
const url = `${base}/tests/gpu/index.html`;
const visit = async () => {
  const page = await browser.newPage();
  const problems = [];
  listen(page, problems);
  await page.goto(url);
  await page.waitForFunction(() => window.cases, null, { timeout: 30_000 });
  return { page, problems };
};
const first = await visit();
const all = await first.page.evaluate(() => Object.keys(window.cases));
await first.page.close();
const queue = process.argv.length > 2 ? process.argv.slice(2) : all;
for (const n of queue) if (!all.includes(n)) { console.error(`No test "${n}". There are: ${all.join(', ')}`); await close(); process.exit(1); }
let bad = 0;
const worker = async () => {
  for (let name; (name = queue.shift()); ) {
    const start = Date.now();
    const { page, problems } = await visit();
    let failed;
    try {
      failed = await Promise.race([page.evaluate((n) => window.cases[n](), name), new Promise((_, no) => setTimeout(() => no(new Error('took over 100 s')), 100_000))]);
    } catch (e) {
      failed = [e.message];
    }
    failed = [...new Set([...failed, ...problems])];
    bad += failed.length ? 1 : 0;
    console.log(`${failed.length ? 'FAIL' : 'ok  '} ${name} (${((Date.now() - start) / 1000).toFixed(0)} s)${failed.slice(0, 4).map((f) => `\n     ${f.slice(0, 500)}`).join('')}`);
    await page.close();
  }
};
await Promise.all([worker(), worker()]);
await close();
process.exit(bad ? 1 : 0);
