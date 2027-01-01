{
  const $ = (id) => document.getElementById(id);

  /** One day in the street: the picture, the clock, what the sky does, and the colours the page takes from it. */
  const DAY = [
    ['0840', '08:40', 'Morning mist in the first sun', '#d8cec4', '#241f2a', '#ebe4dc', '#fff3d6'],
    ['1030', '10:30', 'Clear and cold', '#c6d6e7', '#14253a', '#e2ecf5', '#ffe48f'],
    ['1300', '13:00', 'Snowfall under a low sky', '#cdd0d5', '#22282f', '#e2e4e7', '#ffffff'],
    ['1500', '15:00', 'Low sun', '#dbdadb', '#23262e', '#edecec', '#ffd98c'],
    ['1605', '16:05', 'The last sun', '#ead8c4', '#33241f', '#f5e8d8', '#ff9d5c'],
    ['1645', '16:45', 'The sun is down, the lamps come on', '#3a2a3c', '#fbeee9', '#2c1f2f', '#ff8f7a'],
    ['1730', '17:30', 'The blue hour', '#2b2f52', '#eceefb', '#20233f', '#9fb0ff'],
    ['2030', '20:30', 'Snow in the street lamps', '#17202c', '#f6ece0', '#0f161f', '#ffb65c'],
    ['2300', '23:00', 'Northern lights, street lamps off', '#0f3329', '#e2f6ec', '#0a241d', '#7ff0b4'],
  ];
  const street = $('street');
  const time = $('time');
  const pictures = new Map([['1645', street.querySelector('img')]]);
  const fetchHour = (name) => {
    if (!pictures.has(name)) {
      const img = new Image(1920, 1080);
      img.alt = '';
      img.src = `shots/day-${name}.webp`;
      pictures.set(name, img);
      street.append(img);
    }
    return pictures.get(name);
  };
  const show = async (i) => {
    const [name, clock, sky, ground, ink, deep, sun] = DAY[i];
    $('clock').value = clock;
    $('sky').textContent = sky;
    time.setAttribute('aria-valuetext', `${clock}. ${sky}`);
    const img = fetchHour(name);
    await img.decode().catch(() => {});
    if (Number(time.value) !== i) return;
    // The new one comes up over the old one, which goes only afterwards: in between nothing shines through.
    for (const p of pictures.values()) p.style.zIndex = p === img ? 1 : 0;
    img.classList.add('on');
    setTimeout(() => {
      if (Number(time.value) === i) for (const p of pictures.values()) if (p !== img) p.classList.remove('on');
    }, 900);
    const root = document.documentElement;
    for (const [k, v] of Object.entries({ ground, ink, deep, sun })) root.style.setProperty(`--${k}`, v);
    root.classList.toggle('day', i < 5);
  };
  time.addEventListener('input', () => { stop(); show(Number(time.value)); });
  // The rest of the day is fetched once the page itself is there.
  addEventListener('load', () => DAY.forEach(([name]) => fetchHour(name)));

  let passing = 0;
  const stop = () => { clearInterval(passing); passing = 0; $('pass').textContent = 'Let the day pass'; };
  $('pass').addEventListener('click', () => {
    if (passing) return stop();
    const on = () => { time.value = (Number(time.value) + 1) % DAY.length; show(Number(time.value)); };
    on();
    passing = setInterval(on, 2200);
    $('pass').textContent = 'Stop here';
  });

  /** One picture, taken apart. */
  const STEPS = [
    ['The evening sky', 'Houses, trees and snow, each with its own surface. So far only the sky lights them, and the lamps behind the windows.'],
    ['Street lamps', 'Each one is a light with a cone of its own. It falls on snow, bark and walls, and they throw shadows.'],
    ['Headlights', 'The lamps have ribbed glass over a mirror and a bulb. The ribs draw soft bands into the light on the snow ahead.'],
    ['Corners and mirrors', 'What sits close together gets darker, so the car stands on the ground. Ice mirrors the lamps above it.'],
    ['Air', 'Mist and fine crystals catch the light on its way. Now the beams can be seen from the side.'],
    ['Falling snow and exhaust', 'Flakes and vapour drift in the same wind, and light up where a lamp reaches them.'],
    ['Lens and film', 'Bright light spreads a little and rolls off softly, colours deepen, and a trace of grain ties it all together.'],
  ];
  const stack = $('stack');
  STEPS.forEach((_, i) => {
    const img = new Image(1920, 1080);
    img.alt = '';
    img.loading = 'lazy';
    img.src = `shots/layer-${i + 1}.webp`;
    stack.append(img);
  });
  $('steps').innerHTML = STEPS.map(([name, text], i) => `<li><button type="button" data-step="${i}"><b>${name}</b><span>${text}</span></button></li>`).join('');
  const keys = [...$('steps').querySelectorAll('button')];
  const build = (n) => {
    keys.forEach((k, i) => k.setAttribute('aria-pressed', i === n));
    [...stack.children].forEach((img, i) => img.classList.toggle('on', i <= n));
  };
  keys.forEach((k, i) => {
    k.addEventListener('click', () => build(i));
    k.addEventListener('keydown', (e) => {
      const to = { ArrowDown: i + 1, ArrowRight: i + 1, ArrowUp: i - 1, ArrowLeft: i - 1 }[e.key];
      if (to === undefined || !keys[to]) return;
      e.preventDefault();
      keys[to].focus();
      build(to);
    });
  });
  build(STEPS.length - 1);

  /** Weathers with the numbers that make them. */
  const WEATHERS = [
    ['storm', 'Snowstorm', { hour: 14.5, clouds: 1, snow: 1, wind: 18, fog: 0.22 }, 'The car in a snowstorm, flakes flying past sideways'],
    ['fog', 'Morning fog', { hour: 9.2, clouds: 0.15, snow: 0, wind: 0.5, fog: 0.75 }, 'The car in a village in morning fog, low sun on its side'],
    ['moon', 'Full moon', { hour: 23.5, clouds: 0.25, wind: 3, moon: 1, street: 0 }, 'The car on a road lit by the moon'],
    ['snowfall', 'Quiet snowfall', { hour: 21, clouds: 1, snow: 0.75, wind: 2, street: 1 }, 'The car in the village at night, a few flakes in the light of a street lamp'],
  ];
  $('weathers').innerHTML = WEATHERS.map(([file, name, numbers, alt]) => `<figure><img src="shots/${file}.webp" width="1280" height="800" loading="lazy" alt="${alt}"><figcaption><h3>${name}</h3><p>${Object.entries(numbers).map(([k, v]) => `${k} ${v}`).join(', ')}</p></figcaption></figure>`).join('');

  /** The game's film runs while it is in sight, unless someone stopped it or wants no movement. */
  const film = $('film');
  const roll = $('roll');
  let wanted = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  let seen = false;
  const run = () => { if (wanted && seen) film.play().catch(() => {}); else film.pause(); };
  for (const [event, says] of [['play', 'Stop the film'], ['pause', 'Play the film']]) film.addEventListener(event, () => (roll.textContent = says));
  roll.addEventListener('click', () => { wanted = film.paused; seen = true; run(); });
  new IntersectionObserver(([e]) => { seen = e.isIntersecting; run(); }, { threshold: 0.25 }).observe(film);

  const LEVELS = [
    ['Pixels, at most', '1.1 M', '2.4 M', '4.2 M', '8.4 M'],
    ['Trees reach', '190 m', '240 m', '320 m', '400 m'],
    ['Crumbs of snow', '1,500', '5,000', '14,000', '36,000'],
    ['Shadow picture', '768²', '1024²', '2048²', '4096²'],
    ['Steps through haze', 'none', '7', '12', '20'],
  ];
  $('levels').innerHTML = LEVELS.map(([name, ...v]) => `<tr><th scope="row">${name}</th>${v.map((x) => `<td>${x}</td>`).join('')}</tr>`).join('');

  for (const b of document.querySelectorAll('[data-copy]')) {
    b.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText($(b.dataset.copy).textContent);
        b.textContent = 'Copied';
      } catch {
        getSelection().selectAllChildren($(b.dataset.copy));
        b.textContent = 'Selected, now copy';
      }
      setTimeout(() => (b.textContent = 'Copy'), 2000);
    });
  }
}
