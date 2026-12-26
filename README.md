# Vitrine

A WebGPU engine for web pages that look real. Written from scratch in TypeScript and WGSL, with no runtime dependencies.

![A rally car covered in snow in a small town street at dusk, lit windows and a garland of lights behind it](docs/shots/day-1645.webp)

The pictures here are frames from **Cold start**, a winter driving game made with Vitrine. The game is released on its own and is
not part of this repository: **[play it in the browser](https://claude.ai/artifact/7YH3mwgfRq2HXYXNSaQD4Z)** (needs WebGPU).

## What it draws

| | |
| --- | --- |
| ![The street at night, green northern lights above the houses](docs/shots/day-2300.webp) **The sky is worked out, not photographed.** Sun, clouds, stars, moon and northern lights light everything below them. | ![The same street in the evening, flakes in the light of the street lamps](docs/shots/day-2030.webp) **Every lamp is a real light.** It throws shadows, mirrors in ice and lights up the air. |
| ![The street in golden morning mist](docs/shots/day-0840.webp) **Air you can see.** Mist, exhaust and snow dust are volumes with a sunny and a shaded side, not flat pictures. | ![The street on a clear morning, sharp shadows on the snow](docs/shots/day-1030.webp) **One street, any hour.** Nothing is swapped between these pictures except the time and the weather. |

- **Snow gives way.** Ruts up to half a metre deep stay where you left them until falling snow fills them.
- **Snow dust is moving air.** A block of up to a million cells of air goes along with the car. It rolls up, drifts and sinks.
- **The driver's seat.** Live mirrors, swinging needles, wipers that sweep real snow.
- **Sheet metal bends.** What the car hits leaves its shape in it. Lamps break, bumpers hang and fall off.

The weather is eight numbers (hour, clouds, snow, wind, fog, northern lights, moon, street lamps), and light, haze, shadows and wind
follow from them. The same page runs on phones: the engine times the device, picks one of four levels and trades sharpness for a
steady frame rate.

There is a second renderer for one carefully lit object indoors, with light bounced between walls, glass, metal and lacquer, and
a physics engine for solid things that fall, stack, roll and swing.

It is not a general game engine: there is no editor, no level streaming and no WebGL version. Where WebGPU is missing, a page
shows still pictures instead.

## Try it

```sh
npm install
npm run dev
```

Then open one of the examples:

- `/examples/winter/`: a snowy road along a frozen lake, with a lever for each of the eight numbers
- `/examples/watch/`: a mechanical watch that shows your time and comes apart as you scroll
- `/examples/studio/`: gold, wax, glass, lacquer and marble side by side

Indoors, a scene takes a few lines:

```ts
import { createGPU, Engine, roundedBox, Scene, sphere } from 'vitrine';

const scene = new Scene();
const floor = scene.material({ baseColor: [0.4, 0.4, 0.38], roughness: 0.6 });
const gold = scene.material({ baseColor: [1, 0.71, 0.29], metallic: 1, roughness: 0.2 });
scene.add({ geometry: roundedBox([8, 0.2, 8], 0.01), material: floor, position: [0, -0.1, 0] });
scene.add({ geometry: sphere(0.4, 96), material: gold, position: [0, 0.4, 0] });
scene.sun = { direction: [0.4, 1, 0.3], irradiance: [26, 22, 17], angularRadius: 0.5 };

const engine = await Engine.create(await createGPU(canvas), scene, 'medium');
engine.render(dt);   // once for every frame
```

Outdoors, you hand over a land and its weather. The whole winter road is some 150 lines, see [`examples/winter`](examples/winter).

```ts
import { Land, landscape, Outdoor } from 'vitrine/outdoor';

const assets = landscape({ land: new Land(plan), ...pictures });
const engine = await Outdoor.create(gpu, assets, { hour: 16.3, clouds: 0.4, snow: 0.2, wind: 3, fog: 0.1, aurora: 0, moon: 0, street: 1 });
engine.setWeather({ snow: 0.8, wind: 12 });   // a storm comes up over some seconds
```

**[The reference](docs/reference.md)** has the rest: scenes and materials, the outdoor renderer, weather, cars, physics, three.js,
quality levels, tests and building.

## Where things are

| | |
| --- | --- |
| `src` | The engine. `src/outdoor` is the renderer for open country, with roads, weather and cars |
| `examples` | The winter road, the watch and a small studio |
| `assets` | Pictures of snow, bark and trees for the outdoor renderer |
| `docs` | The reference and pictures |
| `tools` | Scripts that prepare pictures, and checks of the example pages |
| `tests` | Unit tests and tests on the graphics chip |

## Licence

The code is under the [MIT licence](LICENSE). Pictures that come from others keep their own licences, listed below.

## Credits

- Snow: ambientCG Snow014, Snow013 and Snow008C, Poly Haven "snow_floor" (all CC0).
- Pine bark: Poly Haven "pine_bark" by Dimitrios Savva. Lamp posts: "rough_wood" by Rob Tuytel (both CC0).
- Twigs and bark of the spruces: Poly Haven "fir_tree_01" (CC0), grown into new trees by `tools/assets/spruce.py`.
- The car in the pictures above: "FREE Lancia Delta HF Integrale evo 2" by TARANTULA,
  https://sketchfab.com/3d-models/free-lancia-delta-hf-integrale-evo-2-85614131e0dc4613a948472aaa935fc7, licensed under
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), changed for the game. The model itself is not in this repository.
- [three.js](https://threejs.org) (MIT licence) shapes the lamp posts and snow poles; only `vitrine/three` needs it.
- The sky is made without pictures; its model of the air follows S. Hillaire, "A Scalable and Production Ready Sky and
  Atmosphere Rendering Technique" (2020).
