// Time each pass takes on the graphics chip.
//   node tools/profile.mjs watch "p=2&level=low" [--size=320x200] [--frames=3] [--top=14] [--scale=0.7] [--warm=2] [--split=outdoor,air]
// With `warm` so many small pictures go before, and textures stay unpacked, so that only what every frame does is timed.
// `split` times everything drawn in those passes by itself.
import { listen, open } from './browser.mjs';
const [example, query, ...rest] = process.argv.slice(2);
const opt = Object.fromEntries(rest.map((a) => a.replace(/^--/, '').split(/=(.*)/s)));
const [width, height] = (opt.size ?? '320x200').split('x').map(Number);
const { base, browser, close } = await open();
const page = await browser.newPage({ viewport: { width, height } });
const problems = [];
listen(page, problems);
await page.addInitScript((split) => {
  const request = GPUAdapter.prototype.requestDevice;
  GPUAdapter.prototype.requestDevice = async function (d = {}) {
    if (!this.features.has('timestamp-query')) throw new Error('This graphics chip has no timer');
    const device = await request.call(this, { ...d, requiredFeatures: [...(d.requiredFeatures ?? []), 'timestamp-query'] });
    const set = device.createQuerySet({ type: 'timestamp', count: 512 });
    const buf = device.createBuffer({ size: 4096, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
    const names = [];
    // A pass in pieces: a new one begins with every program, over what is there already, and gets everything set that was set before.
    const parts = (timed, o) => {
      let pass = null, name = '';
      const kept = new Map();
      const after = { ...o, colorAttachments: o.colorAttachments.map((a) => ({ ...a, loadOp: 'load' })), ...(o.depthStencilAttachment && { depthStencilAttachment: { ...o.depthStencilAttachment, ...(o.depthStencilAttachment.depthReadOnly ? {} : { depthLoadOp: 'load' }) } }) };
      const call = (k, a) => pass[k](...a);
      return new Proxy({}, {
        get: (_, k) => (...a) => {
          if (k === 'setPipeline' && a[0].label !== name) {
            name = a[0].label;
            pass?.end();
            pass = timed({ ...(pass ? after : o), label: `${o.label}: ${name}` });
            kept.forEach(([m, b]) => call(m, b));
          }
          if (/^set/.test(k) && k !== 'setPipeline') kept.set(`${k} ${/BindGroup|VertexBuffer/.test(k) ? a[0] : ''}`, [k, a]);
          return call(k, a);
        },
      });
    };
    for (const kind of ['beginComputePass', 'beginRenderPass']) {
      const begin = GPUCommandEncoder.prototype[kind];
      GPUCommandEncoder.prototype[kind] = function (o = {}) {
        const timed = (d) => {
          if (names.length > 254) return begin.call(this, d);
          const i = names.push(d.label || 'unnamed') - 1;
          return begin.call(this, { ...d, timestampWrites: { querySet: set, beginningOfPassWriteIndex: i * 2, endOfPassWriteIndex: i * 2 + 1 } });
        };
        if (!window.timing) return begin.call(this, o);
        return split.split(',').includes(o.label) ? parts(timed, o) : timed(o);
      };
    }
    window.readTimes = async () => {
      window.timing = false;
      const out = device.createBuffer({ size: 4096, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const e = device.createCommandEncoder();
      e.resolveQuerySet(set, 0, names.length * 2, buf, 0);
      e.copyBufferToBuffer(buf, 0, out, 0, 4096);
      device.queue.submit([e.finish()]);
      await out.mapAsync(GPUMapMode.READ);
      const t = new BigUint64Array(out.getMappedRange());
      const sum = {};
      names.forEach((n, i) => (sum[n] = (sum[n] ?? 0) + Number(t[i * 2 + 1] - t[i * 2]) / 1e6));
      names.length = 0;
      return sum;
    };
    return device;
  };
}, opt.split ?? '');
await page.goto(`${base}/examples/${example}/index.html?capture&${query}`);
const deadline = Date.now() + 60_000;
while (!problems.length && !(await page.evaluate(() => Boolean(window.vitrine)))) {
  if (Date.now() > deadline) problems.push('not ready within 60 s');
  await new Promise((r) => setTimeout(r, 100));
}
if (!problems.length) {
  const frames = Number(opt.frames ?? 3);
  const { sum, cpu } = await page.evaluate(async ([frames, scale, warm]) => {
    const v = window.vitrine, q = v.engine.quality;
    const { scale: usual, minScale } = q;
    if (warm > 2) { v.engine.toPack = []; Object.assign(q, { scale: 0.1, minScale: 0.1 }); }
    await v.capture({ frames: warm });
    Object.assign(q, { scale: usual, minScale });
    if (warm > 2) await v.capture({ frames: 2 });
    v.engine.quality.probeShare = 0.125;   // as on a page
    if (scale) v.engine.dynamicScale = scale;
    window.timing = true;
    const t = performance.now();
    await v.capture({ frames: frames - 1 });
    return { sum: await window.readTimes(), cpu: performance.now() - t };
  }, [frames, Number(opt.scale ?? 0), Number(opt.warm ?? 2)]);
  const list = Object.entries(sum).map(([k, t]) => [k, t / frames]).sort((a, b) => b[1] - a[1]);
  const total = list.reduce((s, x) => s + x[1], 0);
  console.log(`${example}: ${total.toFixed(0)} ms per frame in passes, ${(cpu / frames).toFixed(0)} ms in all`);
  for (const [k, t] of list.slice(0, Number(opt.top ?? 14))) console.log(`${t.toFixed(1).padStart(8)}  ${k}`);
}
await close();
if (problems.length) { console.error([...new Set(problems)].slice(0, 6).join('\n---\n')); process.exit(1); }
