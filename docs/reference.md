# Vitrine reference

Everything the engine draws and does, how to use it, and how it is tested. The short version with pictures is the
[README](../README.md).

Vitrine is a WebGPU engine for web pages that need to look real, written from scratch in TypeScript and WGSL with no runtime
dependencies. You describe a room, its materials and its light; the engine works out where the light goes. Give things
a weight and it also works out how they fall, stack, roll and swing.

It is meant for scroll stories, product pages and other pages with one carefully lit scene. A second renderer draws open
country in winter, with roads, weather and cars. It is not a general game engine: there is no editor, no level streaming
and no WebGL version. Where WebGPU is missing, a page shows still pictures instead.

## Try it

```sh
npm install
npm run dev          # then open /examples/winter/, /examples/watch/ or /examples/studio/
```

- `examples/winter`: a snowy road along a frozen lake, with a lever for each of the eight numbers that make the weather. Drag to look
  around, arrow keys or the mouse wheel to walk.
- `examples/watch`: a mechanical watch that shows the visitor's time. Drag to turn it, scroll to take it apart.
- `examples/studio`: materials side by side: gold, wax, glass, lacquer, chrome and marble. Drag to look around.

## A first scene

```ts
import { createGPU, Engine, roundedBox, Scene, sphere } from 'vitrine';

const scene = new Scene();
const floor = scene.material({ baseColor: [0.4, 0.4, 0.38], roughness: 0.6, program: 'concrete' });
const gold = scene.material({ baseColor: [1, 0.71, 0.29], metallic: 1, roughness: 0.2 });
scene.add({ geometry: roundedBox([8, 0.2, 8], 0.01), material: floor, position: [0, -0.1, 0] });
scene.add({ geometry: sphere(0.4, 96), material: gold, position: [0, 0.4, 0] });
scene.sun = { direction: [0.4, 1, 0.3], irradiance: [26, 22, 17], angularRadius: 0.5 };

const canvas = document.querySelector('canvas')!;
canvas.width = canvas.clientWidth;
canvas.height = canvas.clientHeight;
const engine = await Engine.create(await createGPU(canvas), scene, 'medium');
engine.camera.position = [0, 1, 3];
engine.camera.target = [0, 0.4, 0];

let last = performance.now();
requestAnimationFrame(function draw(now) {
  engine.render((now - last) / 1000);
  last = now;
  requestAnimationFrame(draw);
});
```

A lamp with `offCamera: true` lights the scene and shows in reflections but not in the shot itself.

Units are metres, Y is up and colours are linear. Set `scene.bounds` to the part of the scene that needs shadows and
`scene.probeBounds` to the inside of the room, both as tight as you can; detail is spread over those boxes.

## Objects from three.js

three.js is good at making shapes and at opening files; this engine is good at light. `vitrine/three` joins the two. It is an
entry of its own: the engine needs no three.js, and who uses this brings their own copy.

```ts
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { addThree, followCamera } from 'vitrine/three';

const { scene: robot, animations } = await new GLTFLoader().loadAsync('robot.glb');
const link = await addThree(engine, robot);          // link.left names what could not be brought across
const mixer = new AnimationMixer(robot);
mixer.clipAction(animations[0]).play();

// every frame, before engine.render(dt)
mixer.update(dt);
link.update();                                       // places, visibility and lights follow
followCamera(engine.camera, threeCamera);            // if three.js moves the camera, too
```

Meshes (also `InstancedMesh`) come across with standard and physical materials, pictures, glass and lacquer; directional and
rectangular lights as the sun and as lamps. Not brought across: shapes that bend while they move (a skinned figure keeps
the pose it had), lines, points, sprites, own shaders, and see-through surfaces that are not glass. `fromThree(object)` does only the
translation. The lamp posts and snow poles of the winter road are built this way (`src/three/roadside.ts`), and `src/outdoor/things.ts`
draws them: any model, in many places, with simpler versions for far away.

## On a page

`Experience` does what the loop above leaves out. It times the device and picks a quality level, sizes the canvas,
trades resolution for a steady frame rate, honours reduced motion, comes back if the browser resets the graphics chip,
and calls `onFallback` when WebGPU is missing or fails twice.

Frames arrive at an even beat. On a 120 or 144 Hz screen each picture stays for a whole number of refreshes, and a chip
that cannot reach 60 gets a steady 40 or 30 instead of a rate that comes and goes. A strong PC gets every refresh.
`experience.frames` counts the frames drawn and those that came late; the driving page shows both under More, On this
device. `tests/unit/smooth.test.ts` runs the whole thing against simulated phones and PCs
(`SHOW=1 npx vitest run tests/unit/smooth.test.ts --reporter=verbose` prints what each of them ends up with).

```ts
new Experience({
  canvas,
  create: async (gpu, level) => new MyStage(await Engine.create(gpu, scene, level)),
  onReady: () => document.documentElement.classList.add('live'),
  onFallback: (reason) => document.documentElement.classList.add('stills'),
});
```

| Piece | What it does |
| --- | --- |
| `progressAt`, `track`, `Follow` | Turn the scroll position into smooth values that drive the scene |
| `WallText` | Pins real page text to a wall in the scene. It stays selectable and readable by screen readers |
| `Pointer` | Mouse or finger as a moving point in the scene, without blocking scrolling |
| `Hand` | Picks up bodies under the mouse or a finger, carries them and throws them |
| `Knocks` | Turns knocks into sound: wood, steel, brass or glass, by size and force. No recordings |

## What it draws

| | |
| --- | --- |
| **Light** | Sun, also through a window with bars (`sun.window`), up to three glowing rectangles, sky or an HDR panorama. Soft shadows, light bounced between walls, reflections, haze with visible shafts, light focused by glass and water |
| **Materials** | Metal, stone, concrete, clear and tinted glass, thin panes (`thin: true`, nearly free), lacquer, wax and skin, water. Colour, normal, roughness and glow pictures. Your own surfaces in WGSL with `registerSurface` |
| **Camera** | Real lens lengths and apertures, depth of field, shift, exposure in stops, film colour response, bloom, grain |
| **Shapes** | Spheres, rounded boxes, lathed profiles, and `extrude` for flat outlines with holes and bevelled edges: gears, plates, letters |
| **Matter** | `Fluid` for moving air and `Grains` for up to a million particles it carries. `fractureSlab` breaks a block into pieces that fit back together |
| **Models** | `loadModel(engine, 'chair.glb')` for glTF 2.0, `loadHDR` for `.hdr` panoramas, `addThree(engine, object)` for anything made with or loaded by three.js |

When nothing has moved for a moment, the engine draws the same scene again by path tracing, a slower and more exact
method, and fades that picture in. Both methods read the same scene, so they agree.

glTF limits: no Draco or Meshopt compression, animation, skinning or see-through blending. A file that *requires*
something missing is refused with its name; anything optional falls back to the format's defaults.

## Things with weight

```ts
import { ball, block, Hinge, Link, World } from 'vitrine';

const world = new World({ scale: 0.05 });       // roughly the size of the smaller things, in metres
world.add({ shape: block([2, 0.1, 2]), position: [0, -0.05, 0], fixed: true });
const cube = scene.add({ geometry: roundedBox([0.05, 0.05, 0.05], 0.002), material: beech });
world.add({ shape: block([0.05, 0.05, 0.05]), substance: 'wood', position: [0, 0.3, 0], node: cube });

world.onKnock = ({ point, speed }) => {};       // for sound, dust or marks
world.update(dt);                               // then engine.render(dt)
```

| | |
| --- | --- |
| **Shapes** | `block`, `ball`, `cylinder`, `capsule`, `hull` for any shape without hollows, several of them joined into one body, and `surface` for ground and vessels of any form |
| **Substances** | Wood, steel, brass, stone, glass, ceramic, rubber, cork and ice, or your own: density, grip, bounce, stiffness and rolling loss. Weight and balance follow from the shape |
| **Joints** | `Pin`, `Hinge` with limits and a motor, `Weld`, `Link` as a rod, rope or spring, and `Grab` for a hand |

Fast things do not pass through thin ones. Whatever has come to rest costs nothing until it is touched. A world may use
any unit: a page of toy blocks may use ten centimetres, with `gravity` and `scale` to match.

It is for solid things only. There is no cloth, no liquid and nothing that bends or breaks while it moves. It runs on
one processor core: on a desktop machine a heap of 100 tumbling blocks takes about 2 ms a frame, 200 about 6 ms and 400
about 11 ms with peaks of 30. On the first phone it was tried on (Android, 42 toys mid-collapse) it took 6 ms, about
three times as long as on the desktop. Finding where two solids touch has since been made more than twice as fast with
the same results to the last digit, and round rods have fewer sides, which together bring that collapse down to a little
over half. The phone has not been measured again yet.

## Outdoors

`src/outdoor` draws landscape in one pass with its own light: a low sun, sky and haze, snow that lets light through and
glitters, ice, a forest, mountains, powder in the air, tyre tracks and falling snow. `Outdoor` takes the place of
`Engine` in an `Experience`; smoothing, bloom and film are shared with the indoor engine.

```ts
import { Land, landscape, Outdoor, withoutCar } from 'vitrine/outdoor';

const weather = { hour: 16.3, clouds: 0.4, snow: 0, wind: 3, fog: 0, aurora: 0, moon: 0, street: 1 };
const assets = landscape({ land: new Land(plan), ...pictures });       // examples/winter/load.ts fetches the pictures
const engine = await Outdoor.create(gpu, assets, weather, 'medium');
engine.camera.position = [x, y, z];
withoutCar(engine);                                                 // once a frame, where there is no car
engine.render(dt);

engine.setWeather({ snow: 0.8, clouds: 1, wind: 12 });   // turns into it over some seconds; a second argument `true` puts it up at once
engine.pace = 0.05;                                      // hours of the day that pass in a second
```

| | |
| --- | --- |
| **Weather** | Eight numbers, each free of the others (`weather.ts`): time of day, clouds, snowfall, wind, fog, northern lights, a full moon, street lamps. Light, haze, shadows, how far the eye has got used to the dark, sound and the feel of the car all follow from them |
| **Sky** | Painted by the engine, without a photograph (`air.ts`, `heavens.ts`): sunlight on its way through the air, scattered many times and thinned by ozone, gives blue noons, red sunsets and the blue hour. Heaped clouds shade themselves, ice clouds are drawn out by the wind, both are lit by sun, moon, sky and snow. What the sky looks like also decides the light on everything. While the weather turns, new skies are painted a few milliseconds a frame and melt into the one in sight |
| **Night sky** | Stars, the band of the galaxy, a moon with its seas that throws real shadows, and northern lights as thin folded curtains between 96 and 300 km up, seen in the paint and the windows too |
| **Wind** | Comes in gusts, each its own length, and veers as it blows (`gusts.ts`); snowfall thickens and thins in showers. It bends trees, drives flakes, lets loose snow creep over the ground (that takes many seconds to get going and to lie down again, so it does not blink with every gust), strips thin veils off the banks, pushes the car sideways, takes the snow off it and howls |
| **Lands** | A land is made from a plan (`landplan.ts`): lakes, mountains, roads, houses, lamps and what stands beside the roads. The same plan always gives the same land, down to every single tree, and the engine goes from one to another while it runs (`Outdoor.settle`). The way of a road is drawn with pegs and radii (`trace.ts`), so that no bend is tighter than wanted. Real places can be made from map data and height surveys (`real.ts`) |
| **Ice in the air** | On cold, clear, still days fine crystals hang in the air and flash in sun and lamps. With them the sun has a ring, a sun dog on either side and a pillar of light |
| **Tracks** | Snow gives way for good (`trail.ts`, `tracks.ts`): wheels press ruts up to half a metre deep, with walls, heaps and tread, the bumper ploughs, and snowfall slowly fills it all again. Up to 40 000 pieces of track are remembered, so they are still there on the way back |
| **Flying snow** | Snow dust is air that moves (`plume.ts`): a block of up to a million cells goes along with the car, worked out on the graphics chip. Wheels, bumper and slipstream push that air, it rolls up, drifts with the wind and sinks, and light gets lost in it, so a cloud has a sunny side, a shaded one, and glows round lamps. The vapour from the exhaust is a stream (`fume.ts`, `fume.wgsl`): some forty knots a few hundredths of a second apart fly with the air they are made of, shoot out, take in cold air, slow down, bend with the wind and rise, and the billows between them travel along, grow, tear open and dissolve. There is as much of it as the motor burns, a calm plume at idle and a gust when the gas goes down. What stays behind the car as snow dust frays into wisps instead of ending at the wall of the block. Among it flies what the tyres throw (`grains.ts`, `thrown.wgsl`): up to 36 000 wisps and crumbs, worked out on the graphics chip. Snow leaves a tyre in strands, so they do too. A wisp starts as a dense, ragged bit of powder, is drawn out along its flight, spreads and fades into the cloud, whose light it shares; the crumbs between them are true to size, a millimetre or two across. They come as fans off sliding wheels, a wave over the bumper in deep snow, and loads that trees let go in a gust (`boughs.ts`). The car is solid to all of it (`hull.ts`): flakes, crumbs, veils, dust and exhaust go round its real shape, over it or under it, and never through. |
| **Things** | Lamp posts, snow poles, houses, signs and fences are models from any source, for instance three.js (`src/three/roadside.ts`). `props.ts` works out from the land where each belongs: rails on the outside of bends over a drop, arrows in tight ones, warnings before them. Behind the windows of houses is a room of its own, and after dark their light falls out on the snow |
| **Trees** | Spruces: near ones branch by branch, the rest as pictures taken from all sides, lit live. Pines (`pine.ts`) with scanned bark, dead stubs and high crowns, and birches (`birch.ts`), grown by code and drawn as solid wood |
| **Night** | Each street lamp and headlight is a real light, and the ribs in the lamp glass draw soft bands into its beam: it falls on snow, bark, paint and the cabin, throws shadows, mirrors in ice and lights the air it passes through. The small lamps by the front door and over the garage at home light the yard. The dials are lit from behind. The picture adapts to the dark as an eye does |
| **A car** | Bring a model of your own (`vehicle.ts` and `cabin.ts` say what it consists of); the engine drives it, dirties it and dents it. It comes without one |
| **How it drives** | 240 steps a second. Springs, weight that shifts, four driven wheels with limited slip, a turbo that lags, a throttle that lets through only so much air, so that every position of the pedal has a speed of its own, five gears that change early under a light foot, tyres that grip differently on packed snow, deep snow and ice. Help before bends eases off for whoever holds the throttle down, a light hand catches slides, and both can be switched off. Fast and sideways into a bank it goes over: it tumbles down the hillside, lands on its side or its roof, slides there on bare steel, throws up snow, gets its roof pressed in and loses the snow that lay on it, and stays where it comes to rest until the driver asks to be put back on the road |
| **Cabin** | Needles swing on springs, the wheel, lever and pedals follow the car, the mirror inside and the ones on the doors show live pictures of the road behind, the driver's hand closes round the handbrake and the gear knob, wipers clear flakes off the glass |
| **Snow on the car** | A grid of 3 cm squares over the bodywork, each with its own thickness (`blanket.ts`). After a night in the frost it is frozen on, over the windows too. What is too steep for it to lie on, and every ledge below, carries snow that clings (`cling.ts`, `cling.wgsl`): doors, side windows, nose, tail and wheels, until wind, knocks, the first turns of the wheels or the warm motor take it. The wind takes the loose powder off its top; the rest holds until what pulls at it (brakes, bends, wind, a knock) is stronger than what glues it down. Then a plate breaks loose, slides as a slab (`slab.ts`), and breaks up over the edge into pieces that tumble, are slowed by the air and burst on the road (`clods.ts`). Motor and heater warm the car from inside: snow on the bonnet melts from below, gets wet, slides off and leaves wet metal, first over the motor, on the roof much later. The wipers push it off the glass. Banks press a crust against nose and sides |
| **Road dirt** | Salt and grit build up while driving (`grime.ts`): wheels cover the side they are on and the tail, more of it when they slide, deep snow scrubs some off, and a wash takes it all. The shader draws it as a dried film with washed lanes and rings, and leaves clean arcs where the wipers go. Under it are lacquer with washing scratches, stone chips on the nose, studded tyres and lamps with ribbed glass over a mirror and a bulb (`optics.wgsl`). |
| **Dents** | The bodywork is sheet metal that keeps its shape after a blow (`damage.ts`): what it hits presses its own form into it, the metal around is drawn along and folds, paint is scraped down to primer and steel, a headlight breaks. Trees that are hit drop their snow. Only a dented car draws its finer triangles. Bumpers, bonnet, spoiler, mirrors and lamps are parts of their own (`panels.ts`): a hard knock loosens them so that they hang, swing and drag, a harder one takes them off, and they lie on the road where they fell. Behind the bumpers are a radiator, beams and pipes (`works.ts`). Side windows fall out in crumbs, the windscreen cracks and stays, a bent wheel leans, and a radiator that leaks steams off its water, dark with oil after a very hard crash |
| **Tyres** | Real tread (`tyre.ts`): some three hundred slanted blocks a wheel with grooves between them, shoulders that wrap over the edge, and steel studs that stand out by a millimetre and a half. Further away a picture of the same tread takes over |
| **Light in the air** | Sun shafts, a soft glow round lamps and the sun, and mist: low banks that lie on the ground, drift with the wind, have thin places between them and light up in sun and headlights. The marks of a film camera, rays, a level streak and spots, come in when lens effects are turned up |
| **Ice on the lake** | A true mirror: the land and the car are drawn once more from below the ice, sharp where things touch it and drawn out by its grain farther off. The ice itself is clear, with cracks that go down into it |
| **Corners and edges** | What each spot sees of the sky is measured along the horizon around it, so tyres, sills and lumps of snow sit on the ground instead of floating. Things too small for the shadow maps throw a short shadow of their own. Snow with the sun behind it glows at its edges, more blue the thicker it is |
| **Film** | Bright light rolls off softly by AgX. The Punch lever goes over to the harder curve of ACES |
| **Drifting snow** | A layer of air up to the ankles over all ground (`ground.wgsl`), looked through in a few steps, so it has depth: threads part, join and slide over the road, close up into a veil in the distance and glow against the light |

The pictures of snow, bark and trees in `assets` are prepared from free scans by the Python scripts in `tools/assets`.

## Adding an effect

Push an object onto `engine.effects`. It can run simulations, cast shadows, draw geometry or change the finished
picture, and needs no change to the engine. `src/sim/fluid.ts` and `src/sim/grains.ts` are built this way.

```ts
engine.effects.push({
  post: ({ encoder }, picture) => myPass(encoder, picture),   // returns the texture to show
});
```

## Quality levels

| | Low | Medium | High | Ultra |
| --- | --- | --- | --- | --- |
| Most output pixels | 1.1 M | 2.1 M | 4.2 M | 8.4 M |
| Particles | 130 k | 260 k | 600 k | 1 M |
| Refined samples per pixel | 48 | 128 | 256 | 512 |

Phones and tablets start at medium or below but may pick any level, and a computer that keeps up climbs to ultra by
itself. A winter landscape with a car asks for
102 MB of graphics memory at low on a phone-sized screen, 225 MB at medium and 276 MB at high. All settings are in
`src/render/quality.ts` and `src/outdoor/quality.ts`.

Outdoors each part of a level can be set by itself: `Outdoor.create(..., { parts: { shadows: 'ultra' }, resolution: null })`,
or `engine.tune(...)` while it runs.

Pictures are stored as WebP and packed on the graphics chip itself after loading (`src/core/pack.ts`): BC7 where the
chip reads it, as on PCs, ASTC on phones, a quarter of the memory each. It is spread over the first frames, so that it never holds one up.

The speeds at which `chooseLevel` changes level are estimates. They have not been checked against real graphics chips.

## Checks

```sh
npm run check                                  # types
npm test                                       # unit tests
npm run test:gpu                               # light adds up, both renderers agree, a glTF model draws
node tools/behave.mjs touch watch              # also: nogpu, lost, jump, resize, calm, covered, and for the watch drag, clock
node tools/profile.mjs watch "p=2&level=low"   # time each pass takes on the graphics chip
node tools/compare.mjs studio                  # real-time against path-traced, block by block
node tools/page.mjs watch 0,2 390x844          # screenshots with the words
node tools/memory.mjs watch 390x844            # graphics memory by texture and buffer
```

The tools need Playwright installed on the machine. They use a software graphics chip, so they check pictures and
behaviour, never speed.

## Building

`npm run build` makes the library in `dist`. `npm run build:winter` and `npm run build:watch` make the example pages in `dist-winter`
and `dist-watch`.

The watch's typeface is under the SIL Open Font License (see its `fonts` folder).

Whose work is in the pictures, models and sounds is listed in the [README](../README.md#credits).
