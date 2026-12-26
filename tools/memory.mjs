// Adds up the graphics memory a story page asks for, largest first.
//   node tools/memory.mjs showpiece 390x844 [--dpr=3] [--level=low]
import { listen, open } from './browser.mjs';
const [example, size, ...rest] = process.argv.slice(2);
const opt = Object.fromEntries(rest.map((a) => a.replace(/^--/, '').split(/=(.*)/s)));
const [width, height] = size.split('x').map(Number);
const { base, browser, close } = await open();
const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: Number(opt.dpr ?? 2) });
const problems = [];
listen(page, problems);
await page.addInitScript(() => {
  const live = (window.__gpuMemory = new Map());
  const per = { r8unorm: 1, rgba8unorm: 4, 'rgba8unorm-srgb': 4, bgra8unorm: 4, rg8unorm: 2, r16float: 2, rg16float: 4, rgba16float: 8, r32float: 4, rg32float: 8, rgba32float: 16, r32uint: 4, depth32float: 4, depth24plus: 4, rg11b10ufloat: 4, rgb10a2unorm: 4, rgb9e5ufloat: 4, r16uint: 2, rg16uint: 4, depth16unorm: 2, rgba32uint: 16, r8uint: 1 };
  const watch = (o, label, bytes) => {
    live.set(o, { label, bytes });
    const destroy = o.destroy.bind(o);
    o.destroy = () => { live.delete(o); destroy(); };
    return o;
  };
  const D = GPUDevice.prototype;
  const { createTexture, createBuffer } = D;
  D.createTexture = function (d) {
    const s = d.size;
    const [w, h = 1, z = 1] = s.width ? [s.width, s.height, s.depthOrArrayLayers] : [...s];
    const packed = /^(bc7|astc-4x4)/.test(d.format);
    if (!packed && !(d.format in per)) console.error(`unknown format ${d.format}`);
    let bytes = 0;
    for (let m = 0; m < (d.mipLevelCount ?? 1); m++) bytes += (packed ? Math.ceil(Math.max(1, w >> m) / 4) * Math.ceil(Math.max(1, h >> m) / 4) * 16 / per.rgba8unorm : Math.max(1, w >> m) * Math.max(1, h >> m)) * (d.dimension === '3d' ? Math.max(1, z >> m) : z) * (packed ? per.rgba8unorm : per[d.format]);
    return watch(createTexture.call(this, d), `${d.label ?? '?'} ${w}x${h}x${z} ${d.format}`, bytes);
  };
  D.createBuffer = function (d) { return watch(createBuffer.call(this, d), `${d.label ?? '?'} (buffer)`, d.size); };
});
await page.goto(`${base}/examples/${example}/index.html?level=${opt.level ?? 'low'}`);
const t = Date.now();
while (!problems.length && Date.now() - t < 45_000 && !(await page.evaluate(() => document.documentElement.classList.contains('live')))) await new Promise((r) => setTimeout(r, 200));
// The drive packs its pictures one by one while it already draws.
if (example === 'drive') await page.waitForFunction(() => window.vitrineExperience?.stage?.engine.pictureMemory.packed, null, { timeout: 270_000 }).catch(() => console.log('not all pictures were packed'));
const list = await page.evaluate(() => [...window.__gpuMemory.values()]);
await close();
if (problems.length) { console.error(problems.slice(0, 5).join('\n')); process.exit(1); }
const mb = (b) => (b / 1e6).toFixed(1).padStart(7);
console.log(`${mb(list.reduce((a, l) => a + l.bytes, 0))} MB in ${list.length} objects`);
for (const l of list.sort((a, b) => b.bytes - a.bytes).slice(0, Number(opt.top ?? 24))) console.log(`${mb(l.bytes)}  ${l.label}`);
