// Checks how the live page behaves, one case per run so that cases can run side by side.
//   node tools/behave.mjs nogpu | lost | touch | jump | resize | calm | covered [showpiece | watch]
//   node tools/behave.mjs drag | clock watch
//   node tools/behave.mjs nogpu | lost | resize | grab | fingers | buttons | sound | calm blocks
import { listen, open } from './browser.mjs';
const name = process.argv[2];
const example = process.argv[3] ?? 'showpiece';
const watch = example === 'watch';
const blocks = example === 'blocks';
const { base, browser, close } = await open();
const phone = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
const context = await browser.newContext(name === 'touch' || name === 'drag' ? phone : name === 'fingers' ? { viewport: { width: 300, height: 400 }, hasTouch: true, isMobile: true } : blocks && ['buttons', 'nogpu', 'calm'].includes(name) ? { viewport: { width: 520, height: 400 }, reducedMotion: name === 'calm' ? 'reduce' : 'no-preference' } : { viewport: { width: 360, height: 240 }, reducedMotion: name === 'calm' ? 'reduce' : 'no-preference' });
const page = await context.newPage();
const problems = [];
listen(page, problems);
const checks = [];
const check = (what, ok, detail = '') => checks.push([ok, `${what}${detail === '' ? '' : ` (${detail})`}`]);
const until = async (f, ms = 25_000, arg) => page.waitForFunction(f, arg, { timeout: ms, polling: 100 }).then(() => true, () => false);
const has = (c) => document.documentElement.classList.contains(c);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const url = `${base}/examples/${example}/index.html?level=low${['grab', 'fingers', 'sound'].includes(name) ? '&bare' : ''}`;
const story = () => page.evaluate(() => {
  const s = window.vitrineExperience.stage;
  const h = s.hall;
  if (!h) return { p: s.progress.value, shown: s.shown };
  return { p: s.progress.value, slab: h.slab.visible, glass: h.glass.visible, shards: h.shards.filter((q) => q.node.visible).length, sand: h.grains.enabled };
});
const goTo = (id) => page.evaluate((id) => scrollTo(0, id ? document.querySelector(id).offsetTop : 0), id);

/** Where on the screen a body can be picked up. */
const spot = (which) => page.evaluate((which) => {
  const t = window.vitrineExperience.stage, w = innerWidth, h = innerHeight;
  const found = [];
  for (let y = 6; y < h - 6; y += 6) for (let x = 6; x < w - 6; x += 6) {
    const b = t.hand.over((x / w) * 2 - 1, 1 - (y / h) * 2, w / h);
    if (b && t.toys.bodies.indexOf(b) === which) found.push([x, y]);
  }
  return found[Math.floor(found.length / 2)] ?? null;
}, which);
/** Waits until this much time has passed on the table; this machine draws about one frame a second. */
const pass = async (seconds) => {
  await page.evaluate(() => { const t = window.vitrineExperience.stage; if (t.passed === undefined) { t.passed = 0; const u = t.update.bind(t); t.update = (dt, v) => { t.passed += dt; u(dt, v); }; } t.from = t.passed; });
  return until((s) => { const t = window.vitrineExperience.stage; return t.passed - t.from >= s; }, 40_000, seconds);
};
const body = (i) => page.evaluate((i) => { const b = window.vitrineExperience.stage.toys.bodies[i]; return [b.x, b.y, b.z].map((v) => Number(v.toFixed(3))); }, i);
const apart = (a, b) => Math.hypot(...a.map((v, k) => v - b[k]));

if (name === 'nogpu' && blocks) {
  await page.addInitScript(() => Object.defineProperty(Navigator.prototype, 'gpu', { get: () => undefined }));
  await page.goto(url);
  check('falls back to stills', await until(has, 5000, 'stills'));
  for (const set of ['dominoes', 'cradle', 'bowl', 'palace']) {
    await page.click(`[data-set=${set}]`);
    check(`shows the ${set}`, await until((s) => { const i = document.querySelector('#still'); return i.src.includes(s) && i.complete && i.naturalWidth > 400; }, 5000, set));
  }
  check('says why', await page.isVisible('.stills-only'));
  check('no buttons that do nothing', !(await page.isVisible('#act')) && !(await page.isVisible('#slow')));
} else if (name === 'nogpu') {
  await page.addInitScript(() => Object.defineProperty(Navigator.prototype, 'gpu', { get: () => undefined }));
  await page.goto(url);
  check('falls back to stills', await until(has, 5000, 'stills'));
  const seen = await page.evaluate(() => [...document.querySelectorAll('.words')].map((w) => {
    const c = getComputedStyle(w), r = w.getBoundingClientRect();
    return c.opacity === '1' && c.position === 'static' && c.transform === 'none' && r.width > 200 && r.left >= 0 && r.right <= innerWidth;
  }));
  check('all five texts readable in the page', seen.length === 5 && seen.every(Boolean), seen.join());
  check('five stills load', await until(() => { document.querySelectorAll('.still').forEach((i) => (i.loading = 'eager')); return [...document.querySelectorAll('.still')].every((i) => i.naturalWidth > 0); }, 5000));
  check('no controls without a scene', await page.evaluate(() => getComputedStyle(document.querySelector('.controls')).display === 'none'));
  check('no sideways scrolling', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
} else {
  // A page cannot make the browser reset its GPU, so stand in for the promise that announces it.
  if (name === 'lost') await page.addInitScript(() => {
    const signals = new WeakMap();
    const signal = (d) => signals.get(d) ?? signals.set(d, Promise.withResolvers()).get(d);
    Object.defineProperty(GPUDevice.prototype, 'lost', { get() { return signal(this).promise; } });
    window.__lose = (d) => { signal(d).resolve({ reason: 'unknown', message: 'reset by the test' }); d.destroy(); };
  });
  await page.goto(url);
  check('goes live', await until(has, 45_000, 'live'));
}
if (name === 'lost') {
  const lose = () => page.evaluate(() => { window.__old = window.vitrineExperience.stage; window.__lose(window.__old.engine.gpu.device); });
  await lose();
  check('comes back after one reset', await until(() => { const s = window.vitrineExperience.stage; return s && s !== window.__old; }));
  await wait(1500);
  check('still live', await page.evaluate(has, 'live'));
  await lose();
  check('shows stills after the second', await until(has, 8000, 'stills'));
}
if (name === 'touch') {
  const cdp = await context.newCDPSession(page);
  const touch = (type, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: 195, y }] });
  await touch('touchStart', 650);
  for (let y = 630; y >= 150; y -= 60) await touch('touchMove', y);
  await touch('touchEnd');
  check('a swipe over the picture scrolls the page', await until(() => scrollY > 300, 20_000), `${Math.round(await page.evaluate(() => scrollY))} px`);
}
if (name === 'drag') {
  // A finger moving sideways turns the watch and leaves the page where it is.
  const cdp = await context.newCDPSession(page);
  const touch = (type, x) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: 600 }] });
  await touch('touchStart', 320);
  for (let x = 300; x >= 60; x -= 40) await touch('touchMove', x);
  check('a sideways swipe turns the watch', await until(() => Math.abs(window.vitrineExperience.stage.hold.smooth[0].value) > 0.6, 25_000), String(await page.evaluate(() => window.vitrineExperience.stage.hold.smooth[0].value.toFixed(2))));
  await touch('touchEnd');
  check('the page stays put', (await page.evaluate(() => scrollY)) < 5);
  check('the finger is off the watch', await until(() => window.vitrineExperience.stage.hold.at === null, 10_000));
  // Stepped in drawn time, because this machine draws about one frame a second.
  const back = await page.evaluate(() => {
    const h = window.vitrineExperience.stage.hold;
    h.idle = 0;
    const start = Math.abs(h.smooth[0].value);
    let rest = 0;
    for (let t = 0.05; t < 12; t += 0.05) {
      const v = Math.abs(h.update(0.05, false)[0]);
      if (t < 2.4) rest = v;
      if (v < 0.1) return { start, rest, t };
    }
    return { start, rest, t: null };
  });
  check('it stays where it was left for a moment', back.rest > 0.6, back.rest.toFixed(2));
  check('then finds its way back within 6 s of drawn time', back.t !== null && back.t < 6, `${back.t?.toFixed(2)} s`);
}
if (name === 'clock') {
  const read = () => page.evaluate(() => {
    const d = new Date();
    const a = window.vitrineExperience.stage.watch.angles;
    const s = d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds() + d.getMilliseconds() / 1000;
    return { off: s - (a.minute / (Math.PI * 2)) * 3600, text: document.querySelector('#time').textContent, now: d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }), pieces: document.querySelector('#pieces').textContent, counted: window.vitrineExperience.stage.watch.pieces };
  });
  const r = await read();
  check('hands show the time of this computer', r.off > -0.3 && r.off < 4, `${r.off.toFixed(2)} s behind, at about a frame a second`);
  check('the words agree', r.text === r.now, r.text);
  check('the page counts the pieces it draws', r.pieces === String(r.counted), r.pieces);
}
if (name === 'jump' && watch) {
  await goTo('#balance');
  check('reaches the balance', await until(() => window.vitrineExperience.stage.progress.value > 2.95, 60_000), JSON.stringify(await story()));
  check('the bridges are out of the way', await page.evaluate(() => window.vitrineExperience.stage.watch.parts.filter((q) => q.layer === 'bridges').every((q) => !q.node.visible)));
  await goTo(null);
  check('and it closes again', await until(() => { const w = window.vitrineExperience.stage; return w.progress.value < 0.05 && w.watch.parts.every((q) => q.node.visible); }, 60_000), JSON.stringify(await story()));
} else if (name === 'jump') {
  await goTo('#glass');
  check('reaches the glass', await until(() => { const s = window.vitrineExperience.stage; return s.progress.value > 3.95 && s.hall.glass.visible; }, 60_000), JSON.stringify(await story()));
  await goTo(null);
  // Counted in drawn time, because this machine draws about one frame a second.
  const t = await page.evaluate(async () => {
    const s = window.vitrineExperience.stage;
    const update = s.update.bind(s);
    let sum = 0;
    let done = null;
    s.update = (dt, view) => { update(dt, view); sum += dt; if (s.hall.slab.visible && !s.hall.glass.visible) done ??= sum; };
    const start = performance.now();
    while (done === null && performance.now() - start < 40_000) await new Promise((r) => setTimeout(r, 50));
    return done;
  });
  check('the slab is whole again within 2.5 s of drawn time', t !== null && t < 2.5, `${t?.toFixed(2)} s`);
}
if (name === 'covered') {
  const drawn = () => page.evaluate(() => window.vitrineExperience.stage.engine.frame);
  await goTo('#made');
  await wait(4000);
  const a = await drawn();
  await wait(4000);
  check('rests while the page covers it', (await drawn()) === a);
  if (watch) check('the buttons leave the text alone', await page.evaluate(() => getComputedStyle(document.querySelector('.controls')).visibility === 'hidden'));
  await goTo(null);
  check('draws again when it shows', await until((n) => window.vitrineExperience.stage.engine.frame !== n, 25_000, a));
  if (watch) check('the buttons come back', await until(() => getComputedStyle(document.querySelector('.controls')).visibility === 'visible', 5000));
}
if (name === 'resize') {
  for (const [w, h] of [[320, 480], [900, 300], [200, 200]]) { await page.setViewportSize({ width: w, height: h }); await wait(900); }
  await page.evaluate(() => { document.querySelector('#view').style.display = 'none'; });
  await wait(900);
  await page.evaluate(() => { document.querySelector('#view').style.display = ''; });
  await page.setViewportSize({ width: 480, height: 320 });
  await until(() => { const v = document.querySelector('#view'); return v.clientWidth === 480 && Math.abs(v.width / v.height - 1.5) < 0.02; }, 30_000);
  const c = await page.evaluate(() => { const v = document.querySelector('#view'); return [v.width, v.height, v.clientWidth, v.clientHeight]; });
  check('canvas follows the window after being hidden', Math.abs(c[0] / c[1] - 1.5) < 0.02, c.join());
  check('still live', await page.evaluate(has, 'live'));
}
if (name === 'grab') {
  const block = await page.evaluate(() => { const t = window.vitrineExperience.stage.toys; return t.bodies.reduce((k, b, i) => (b.y > t.bodies[k].y && i < t.bodies.length - 4 ? i : k), 0); });
  const at = await spot(block);
  const was = await body(block);
  check('the top block can be reached', at !== null, String(at));
  await page.mouse.move(...at);
  check('the pointer shows it', await until(() => document.querySelector('#view').classList.contains('over')));
  await page.mouse.down();
  await page.mouse.move(at[0] + 40, at[1] - 30, { steps: 4 });
  await pass(0.6);
  const up = await body(block);
  check('it follows the hand', up[0] > was[0] + 0.4 && up[1] > was[1] + 0.1, `${was} to ${up}`);
  await page.mouse.up();
  await pass(0.35);
  const down = await body(block);
  check('it falls when let go', down[1] < up[1] - 0.12, String(down));
  const touched = await page.evaluate(() => !document.querySelector('#again').disabled);
  check('it can be set up again', touched);
  await page.evaluate(() => document.querySelector('#again').click());
  check('time runs back', await until(() => window.vitrineExperience.stage.toys.rewinding, 5000));
  check('and stops at the start', await until(() => !window.vitrineExperience.stage.toys.rewinding, 45_000));
  check('the block is back', apart(await body(block), was) < 0.02, String(await body(block)));
}
if (name === 'fingers') {
  const cdp = await context.newCDPSession(page);
  const touch = (type, ...p) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p.map(([x, y], id) => ({ x, y, id })) });
  const eye = () => page.evaluate(() => { const c = window.vitrineExperience.stage.engine.camera; return [...c.position]; });
  const [x, y] = [280, 40];
  const a = await eye();
  await touch('touchStart', [x, y]);
  for (let k = 1; k <= 5; k++) await touch('touchMove', [x - 14 * k, y]);
  await touch('touchEnd');
  await pass(0.8);
  const b = await eye();
  check('a finger beside the toys walks round the table', b[0] > a[0] + 0.8, `${a[0].toFixed(2)} to ${b[0].toFixed(2)}`);
  await touch('touchStart', [110, 60], [190, 60]);
  for (let k = 1; k <= 5; k++) await touch('touchMove', [110 - 9 * k, 60], [190 + 9 * k, 60]);
  await touch('touchEnd');
  await pass(0.8);
  const c = await eye();
  const far = (p) => Math.hypot(p[0] + 0.7, p[1] - 1.6, p[2]);
  check('two fingers come nearer', far(c) < far(b) * 0.75, `${far(b).toFixed(2)} to ${far(c).toFixed(2)}`);
  const i = await page.evaluate(() => { const t = window.vitrineExperience.stage.toys; return t.bodies.reduce((k, b, i) => (b.y > t.bodies[k].y && i < t.bodies.length - 4 ? i : k), 0); });
  const at = await spot(i);
  const was = await body(i);
  // Just beside it: a fingertip is wide.
  await touch('touchStart', at);
  check('a finger picks up a block', await page.evaluate(() => window.vitrineExperience.stage.hand.body !== null));
  await touch('touchMove', [at[0] + 25, at[1] - 25]);
  await pass(0.5);
  check('and carries it', apart(await body(i), was) > 0.2, `${was} to ${await body(i)}`);
  await touch('touchEnd');
  check('and lets go', await page.evaluate(() => window.vitrineExperience.stage.hand.body === null));
  check('the page itself stays put', await page.evaluate(() => scrollX === 0 && scrollY === 0 && (visualViewport?.scale ?? 1) === 1));
}
if (name === 'buttons') {
  await page.click('#act');
  await pass(0.6);
  const ball = await page.evaluate(() => window.vitrineExperience.stage.toys.world.quiet);
  check('the ball is on its way', !ball);
  await page.click('#slow');
  check('slow motion is on', (await page.getAttribute('#slow', 'aria-pressed')) === 'true');
  check('time runs slower', await until(() => window.vitrineExperience.stage.rate < 0.3, 15_000));
  await page.click('#slow');
  for (const [set, title] of [['dominoes', 'Tip the first one'], ['cradle', 'Lift one and let go'], ['bowl', 'Roll them round']]) {
    await page.click(`[data-set=${set}]`);
    check(`${set} is on the table`, await until((s) => window.vitrineExperience.stage.toys.current === s, 5000, set));
    check('with its own words', (await page.textContent('#title')) === title);
    check('and the picture comes back', await until(() => getComputedStyle(document.querySelector('#view')).opacity === '1', 15_000));
    check('nothing to set up again yet', await until(() => document.querySelector('#again').disabled, 10_000));
  }
  await page.click('#about summary');
  check('the panel counts things', await until(() => /^\d+ of 26$/.test(document.querySelector('#things').textContent) && Number(document.querySelector('#touching').textContent) > 5, 30_000), await page.evaluate(() => document.querySelector('#about dl').innerText.replace(/\s+/g, ' ')));
  const box = await page.evaluate(() => { const r = document.querySelector('#about > div').getBoundingClientRect(); return [r.left, r.top, innerWidth - r.right].map(Math.round); });
  check('and fits on the screen', box.every((v) => v >= 0), box.join());
  await page.click('#act');
  check('it stays open while things are set going', await page.evaluate(() => document.querySelector('#about').open));
  check('and tells the dearest step', await until(() => /at most \d/.test(document.querySelector('#physics').textContent), 20_000), await page.textContent('#physics'));
  await page.click('#about summary');
  check('its button is free to close it', await page.evaluate(() => !document.querySelector('#about').open));
  await page.click('#about summary');
  await page.keyboard.press('Escape');
  check('Escape closes it', await page.evaluate(() => !document.querySelector('#about').open));
}
if (name === 'sound') {
  await page.mouse.click(5, 5);
  await page.evaluate(() => document.querySelector('#sound').click());
  check('sound is on', await until(() => window.vitrineExperience.stage.knocks.on, 8000));
  const heard = await page.evaluate(async () => {
    const t = window.vitrineExperience.stage;
    const list = [];
    const play = t.knocks.play.bind(t.knocks);
    t.knocks.play = (k, r) => { list.push([k.a.tag?.name, k.b.tag?.name, Math.abs(k.impulse)]); play(k, r); };
    t.toys.act();
    for (let i = 0; i < 240; i++) t.toys.update(1 / 60);
    return { n: list.length, kinds: [...new Set(list.flatMap((l) => l.slice(0, 2)))], loudest: Math.max(...list.map((l) => l[2])), middle: list.map((l) => l[2]).sort((a, b) => a - b)[list.length >> 1] };
  });
  check('the collapse is heard', heard.n > 20 && heard.kinds.includes('steel') && heard.kinds.includes('wood') && heard.kinds.includes('table'), JSON.stringify(heard));
  await page.evaluate(() => document.querySelector('#sound').click());
  check('and off again', await until(() => !window.vitrineExperience.stage.knocks.on, 5000));
}
if (name === 'calm' && blocks) {
  await page.click('[data-set=dominoes]');
  await until(() => window.vitrineExperience.stage.toys.current === 'dominoes', 5000);
  await page.click('#act');
  await pass(0.3);
  await until(() => !document.querySelector('#again').disabled, 5000);
  await page.click('#again');
  check('sets up at once, with no film running backwards', await until(() => { const t = window.vitrineExperience.stage.toys; return !t.rewinding && !t.touched; }, 5000));
} else if (name === 'calm') {
  check('button offers to play', (await page.textContent('#motion')) === 'Play motion');
  const last = watch ? '#closed' : '#glass';
  await goTo(last);
  check('cuts to the last scene', await until(() => { const s = window.vitrineExperience.stage; return s.shown === 4 && (!s.hall || s.hall.glass.visible); }), JSON.stringify(await story()));
  check('its words are shown', await until((q) => Number(getComputedStyle(document.querySelector(`${q} .words`)).opacity) > 0.95, 8000, last));
  await page.click('#motion');
  check('button now offers to pause', (await page.textContent('#motion')) === 'Pause motion');
}
problems.push(...(await page.evaluate(() => window.vitrineExperience?.stage?.engine.gpu.errors ?? []).catch(() => [])));
const allowed = name === 'lost' ? /destroyed|lost/i : /$^/;
const real = [...new Set(problems)].filter((p) => !allowed.test(p));
check('no errors', real.length === 0, real.slice(0, 3).join(' | ').slice(0, 600));
await close();
for (const [ok, what] of checks) console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${what}`);
process.exit(checks.every(([ok]) => ok) ? 0 : 1);
