"""Grows snow-laden spruces from scanned fir twigs and photographs them for the drive scene.

  python -I spruce.py <fir_tree_01_1k.blend> <out dir> [preview <hdr>]

Twigs: "Fir Tree 01" from Poly Haven (CC0). Everything else is made here: how branches sag, how snow
settles on them, how they sit on the trunk. Output, per kind of tree and per kind of branch, is one
multi-layer picture with colour, direction, hollowness and coverage, plus a JSON file with the shapes.
"""
import json
import math
import os
import sys

import bpy
import numpy as np
from mathutils import Euler, Matrix, Vector
from scipy import ndimage as nd

args = sys.argv[1:] if '--' not in sys.argv else sys.argv[sys.argv.index('--') + 1:]
BLEND, OUT = args[:2]
os.makedirs(OUT, exist_ok=True)
rng = np.random.default_rng(7)

bpy.ops.wm.open_mainfile(filepath=BLEND, load_ui=False)
old = bpy.context.scene


def evaluated(name):
    o = bpy.data.objects[name]
    if o.name not in old.collection.all_objects:
        old.collection.objects.link(o)
    o.hide_viewport = False
    dg = bpy.context.evaluated_depsgraph_get()
    return bpy.data.meshes.new_from_object(o.evaluated_get(dg), depsgraph=dg)


TWIGS = [evaluated(f'fir_tree_01_twig_main_{k}') for k in 'abc'] + [evaluated(f'fir_tree_01_twig_tip_{k}') for k in 'ab']
TWIG_LENGTH = [2.14, 1.51, 2.16, 0.52, 0.81]
sc = bpy.data.scenes.new('photo')
bpy.context.window.scene = sc


def mesh_arrays(me):
    v = np.empty(len(me.vertices) * 3, np.float32)
    me.vertices.foreach_get('co', v)
    return v.reshape(-1, 3)


def material(name, colour, rough=0.8):
    m = bpy.data.materials.new(name)
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*colour, 1)
    b.inputs['Roughness'].default_value = rough
    return m


SNOW = material('snow', (0.86, 0.88, 0.91), 0.7)
SNOW.node_tree.nodes['Principled BSDF'].inputs['Subsurface Weight'].default_value = 0.0


def join(parts, name):
    """Joins (mesh, matrix) pairs into one mesh."""
    objs = []
    for me, mat in parts:
        o = bpy.data.objects.new('p', me.copy())
        o.data.transform(mat)
        sc.collection.objects.link(o)
        objs.append(o)
    with bpy.context.temp_override(active_object=objs[0], selected_editable_objects=objs, object=objs[0], scene=sc):
        bpy.ops.object.join()
    me = objs[0].data
    me.name = name
    bpy.data.objects.remove(objs[0])
    return me


def snow_on(points, cell, depth, reach, floor):
    """A pad of snow resting on a cloud of points seen from above: thick where the twigs are dense, rounded at the rim."""
    lo = points[:, :2].min(0) - 0.12
    n = np.ceil((points[:, :2].max(0) + 0.12 - lo) / cell).astype(int) + 1
    ij = ((points[:, :2] - lo) / cell).astype(int)
    count = np.zeros(n)
    np.add.at(count, (ij[:, 0], ij[:, 1]), 1)
    top = np.full(n, -9.0)
    np.maximum.at(top, (ij[:, 0], ij[:, 1]), points[:, 2])
    held = np.clip(nd.gaussian_filter((count > 0).astype(float), reach / cell), 0, 1)
    lumps = nd.gaussian_filter(rng.normal(size=n), 0.045 / cell)
    lumps /= lumps.std() + 1e-9
    clumps = nd.gaussian_filter(rng.normal(size=n), 0.11 / cell)
    clumps /= clumps.std() + 1e-9
    # Wind and warm hours have shaken whole clumps loose, so the pads break up along the shoots.
    wide = nd.gaussian_filter(rng.normal(size=n), 0.075 / cell)
    wide /= wide.std() + 1e-9
    mask = held * (1 + 0.12 * lumps + 0.62 * wide) > floor
    mask = nd.binary_opening(mask, iterations=max(1, int(0.010 / cell)))
    label, found = nd.label(mask)
    if found:
        size = nd.sum(mask, label, range(1, found + 1)) * cell * cell
        mask = np.isin(label, 1 + np.nonzero(size > 0.0012)[0])
    if not mask.any():
        return None
    # The bed the snow lies on: twig tops, smoothed over gaps.
    w = nd.gaussian_filter((top > -8).astype(float), 0.04 / cell)
    bed = nd.gaussian_filter(np.where(top > -8, top, 0), 0.04 / cell) / np.maximum(w, 1e-3)
    rim = nd.distance_transform_edt(mask) * cell
    # A quarter-circle rim, then a gentle dome that grows with the size of the pad.
    r = 0.028
    round_ = np.sqrt(np.clip(1 - np.square(1 - np.clip(rim / r, 0, 1)), 0, 1))
    body = depth * (0.45 + 0.55 * np.clip(rim / 0.14, 0, 1)) * (1 + 0.22 * lumps + 0.35 * clumps)
    high = bed + np.clip(body, 0.012, None) * round_
    low = bed - 0.02 * round_
    high = np.where(mask, nd.gaussian_filter(high, 0.6), high)
    idx = -np.ones(n, int)
    grown = nd.binary_dilation(mask)
    idx[grown] = np.arange(grown.sum())
    k = grown.sum()
    gx, gy = np.nonzero(grown)
    xy = np.stack([gx, gy], 1) * cell + lo
    up = np.column_stack([xy, np.where(mask, high, bed)[grown]])
    dn = np.column_stack([xy, np.where(mask, low, bed)[grown]])
    a, b, c, d = idx[:-1, :-1], idx[1:, :-1], idx[1:, 1:], idx[:-1, 1:]
    q = np.stack([a, b, c, d], -1).reshape(-1, 4)
    use = (q >= 0).all(1) & (mask[:-1, :-1] | mask[1:, :-1] | mask[1:, 1:] | mask[:-1, 1:]).ravel()
    q = q[use]
    me = bpy.data.meshes.new('snow')
    me.from_pydata(np.concatenate([up, dn]).tolist(), [], np.concatenate([q, q[:, ::-1] + k]).tolist())
    me.materials.append(SNOW)
    me.polygons.foreach_set('use_smooth', np.ones(len(me.polygons), bool))
    me.update()
    return me


def sag(s, droop):
    """Height of a branch along its length: out, down under the load, and up again at the living tip."""
    return -droop * s ** 1.7 + 0.06 * s ** 5


def branch(kind, load):
    """One branch 1 m long, growing along +y, with its own snow."""
    droop = [0.30, 0.42, 0.24, 0.38, 0.33, 0.50][kind % 6]
    wide = [0.50, 0.42, 0.56, 0.36, 0.48, 0.44][kind % 6]
    parts = []

    def shoot(s, side, length, angle, dip, roll=0.0, tip=False):
        t = int(rng.integers(3)) if not tip else int(rng.integers(3))
        scale = length / TWIG_LENGTH[t]
        slope = math.atan2(sag(s + 0.02, droop) - sag(s, droop), 0.02)
        e = Euler((slope + dip, roll, -side * angle), 'XYZ')
        rot = Matrix.Rotation(-side * angle, 4, 'Z') @ Matrix.Rotation(slope * math.cos(angle) + dip, 4, 'X') @ Matrix.Rotation(roll, 4, 'Y')
        at = Matrix.Translation((side * 0.004 + rng.normal() * 0.01 * s, s, sag(s, droop)))
        parts.append((TWIGS[t], at @ rot @ Matrix.Scale(scale, 4)))
        del e

    # Side shoots, longest a third of the way out; Norway spruce hangs them like a curtain.
    s = 0.10
    side = 1
    while s < 0.97:
        reach = wide * min(1.0, 0.35 + 2.4 * s) * (1 - s) ** 0.62 + 0.07
        for sd in (side, -side):
            shoot(s + rng.uniform(-0.015, 0.015), sd, reach * rng.uniform(0.8, 1.15), rng.uniform(0.75, 1.1),
                  -rng.uniform(0.05, 0.42), rng.uniform(-0.3, 0.3))
        if rng.random() < 0.75:
            shoot(s, side, reach * 0.62, rng.uniform(0.35, 0.65), -rng.uniform(0.35, 0.8), rng.uniform(-0.6, 0.6))
        for sd in (-1, 1):   # hanging below, in the shade of the snow
            if rng.random() < 0.8:
                shoot(s + rng.uniform(-0.03, 0.03), sd, 0.10 + 0.55 * reach * rng.uniform(0.5, 1.0), rng.uniform(0.5, 1.3),
                      -rng.uniform(0.7, 1.35), rng.uniform(-0.5, 0.5))
        side = -side
        s += rng.uniform(0.05, 0.075)
    shoot(0.80, 1, 0.30, 0.0, 0.05)
    shoot(0.55, -1, 0.32, 0.04, 0.03)
    shoot(0.30, 1, 0.34, -0.05, 0.02)
    # The wood itself.
    ring = 6
    sts = np.linspace(-0.02, 0.97, 14)
    vs, fs = [], []
    for i, u in enumerate(sts):
        rad = 0.013 * (1 - u) + 0.0025
        for j in range(ring):
            a = 2 * math.pi * j / ring
            vs.append((math.cos(a) * rad, u, sag(max(u, 0), droop) + math.sin(a) * rad))
        if i:
            for j in range(ring):
                fs.append(((i - 1) * ring + j, (i - 1) * ring + (j + 1) % ring, i * ring + (j + 1) % ring, i * ring + j))
    wood = bpy.data.meshes.new('wood')
    wood.from_pydata(vs, [], fs)
    wood.uv_layers.new(name='UVMap')
    wood.materials.append(WOOD)
    parts.append((wood, Matrix()))
    green = join(parts, f'branch{kind}')
    pts = mesh_arrays(green)
    snow = snow_on(pts, 0.006, 0.050 * load, 0.013, 0.80 - 0.22 * load)
    return green, snow, droop


WOOD = material('wood', (0.09, 0.065, 0.048), 0.9)
BARK = bpy.data.materials['fir_tree_01_bark']

KINDS = 6
branches = [branch(k, [1.0, 1.25, 0.8, 1.1, 0.95, 1.3][k]) for k in range(KINDS)]
print('branch polys', [len(b[0].polygons) for b in branches], 'snow polys', [len(b[1].polygons) if b[1] else 0 for b in branches])

branches += [(b[0], None, b[2]) for b in branches]   # the same branches after the snow has slid off

TREES = [
    # height, widest branch, whorl gap, bare trunk below, snow, seed
    dict(name='tall', height=15.0, reach=2.15, gap=0.44, bare=1.1, seed=1),
    dict(name='spire', height=17.5, reach=1.55, gap=0.42, bare=1.6, seed=2),
    dict(name='broad', height=10.0, reach=2.3, gap=0.40, bare=0.35, seed=3),
    dict(name='young', height=5.2, reach=1.25, gap=0.30, bare=0.12, seed=4),
]


def grow(t):
    """Places branches on a trunk. Returns [kind, matrix] and the trunk's outline."""
    r = np.random.default_rng(t['seed'])
    H = t['height']
    lean = r.normal(size=2) * 0.012
    out = []
    # Lumps and gaps that run through the crown: some sides had light, others a neighbour or a storm.
    waves = [(r.uniform(0.5, 1.4), r.integers(1, 4), r.uniform(0, 6.28), r.uniform(0.09, 0.15)) for _ in range(5)]
    z = t['bare']
    turn = r.uniform(0, 6.28)
    # No neat rings: every branch sits a little higher than the last one and well round from it.
    while z < H - 0.3:
        free = (z - t['bare']) / (H - t['bare'])
        length = t['reach'] * min(1.0, 0.66 + free * 3.0) * (1 - free) ** 0.80 + 0.20
        turn += 2.39996 + r.normal() * 0.35
        full = 1 + sum(k * math.sin(z * f + n * turn + p) for f, n, p, k in waves)
        l = length * r.uniform(0.70, 1.14) * full
        if r.random() < 0.10:
            l *= r.uniform(0.35, 0.6)
        elif r.random() < 0.06:
            l *= 1.22   # one that sticks out
        # Snow bends the branches down, most of all the old ones low on the trunk; the youngest still reach up.
        pitch = -0.60 + 0.62 * free ** 2.4 + r.normal() * 0.12
        m = (Matrix.Translation((lean[0] * z, lean[1] * z, z + r.normal() * 0.05)) @ Matrix.Rotation(turn, 4, 'Z')
             @ Matrix.Rotation(pitch, 4, 'X') @ Matrix.Rotation(r.normal() * 0.20, 4, 'Y') @ Matrix.Scale(l, 4))
        shaken = r.random() < 0.20   # some branches have dropped their snow
        out.append((int(r.integers(KINDS)) + (KINDS if shaken else 0), m))
        z += t['gap'] / 7.4 * (1 - 0.45 * free) * r.uniform(0.6, 1.4)
    for i in range(5):   # the leader
        a = 2 * math.pi * i / 5
        out.append((int(r.integers(KINDS)), Matrix.Translation((lean[0] * H, lean[1] * H, H - 0.35 + 0.05 * i))
                    @ Matrix.Rotation(a, 4, 'Z') @ Matrix.Rotation(1.05 + 0.08 * i, 4, 'X') @ Matrix.Scale(0.36 - 0.04 * i, 4)))
    return out, lean


def trunk(t, lean):
    H = t['height']
    ring, rows = 14, 26
    vs, fs, uv = [], [], []
    for i in range(rows):
        u = i / (rows - 1)
        z = u * (H - 0.1) - 0.2 * (1 - u)
        rad = 0.0098 * H * (1 - u) ** 0.9 + 0.008 + 0.05 * math.exp(-z * 2.6)
        for j in range(ring + 1):
            a = 2 * math.pi * j / ring
            vs.append((math.cos(a) * rad + lean[0] * z, math.sin(a) * rad + lean[1] * z, z))
            uv.append((j / ring, z / 1.2))
        if i:
            for j in range(ring):
                p = (i - 1) * (ring + 1) + j
                fs.append((p, p + 1, p + ring + 2, p + ring + 1))
    me = bpy.data.meshes.new('trunk')
    me.from_pydata(vs, [], fs)
    l = me.uv_layers.new(name='UVMap')
    for p in me.polygons:
        for k, vi in zip(p.loop_indices, p.vertices):
            l.data[k].uv = uv[vi]
    me.materials.append(BARK)
    me.polygons.foreach_set('use_smooth', np.ones(len(me.polygons), bool))
    return me


# --- Photography ---------------------------------------------------------------------------------
cam = bpy.data.cameras.new('cam')
co = bpy.data.objects.new('cam', cam)
sc.collection.objects.link(co)
sc.camera = co
cam.type = 'ORTHO'
cam.clip_end = 200
world = bpy.data.worlds.new('w')
sc.world = world
sc.render.engine = 'CYCLES'
sc.cycles.device = 'CPU'
sc.cycles.use_denoising = False
sc.cycles.transparent_max_bounces = 24
sc.cycles.max_bounces = 1
sc.cycles.pixel_filter_type = 'BOX'
sc.render.film_transparent = True
vl = sc.view_layers[0]
world.light_settings.distance = 1.6


def shoot_layers(path, w, h, samples):
    vl.use_pass_diffuse_color = True
    vl.use_pass_normal = True
    vl.use_pass_ambient_occlusion = True
    vl.use_pass_z = True
    sc.cycles.samples = samples
    sc.render.resolution_x, sc.render.resolution_y = w, h
    sc.render.image_settings.media_type = 'MULTI_LAYER_IMAGE'
    sc.render.image_settings.file_format = 'OPEN_EXR_MULTILAYER'
    sc.render.image_settings.color_depth = '16'
    sc.render.filepath = path
    bpy.ops.render.render(write_still=True)


def put(me, m=None):
    o = bpy.data.objects.new('i', me)
    if m is not None:
        o.matrix_world = m
    sc.collection.objects.link(o)
    return o


def clear():
    for o in list(sc.collection.objects):
        if o is not co:
            bpy.data.objects.remove(o)


mode = args[2] if len(args) > 2 else ''
ONLY = args[3].split(',') if mode == 'only' else []   # retake just these
shapes = dict(kinds=[], trees=[])

if mode == 'preview':
    e = world.node_tree.nodes.new('ShaderNodeTexEnvironment')
    e.image = bpy.data.images.load(args[3])
    world.node_tree.links.new(e.outputs[0], world.node_tree.nodes['Background'].inputs[0])
    x = 0
    for t in TREES:
        put_at = Matrix.Translation((x + t['reach'], 0, 0))
        items, lean = grow(t)
        for k, m in items:
            put(branches[k][0], put_at @ m)
            if branches[k][1]:
                put(branches[k][1], put_at @ m)
        put(trunk(t, lean), put_at)
        x += 2 * t['reach'] + 0.4
    sun = bpy.data.lights.new('sun', 'SUN')
    sun.energy = 3.0
    sun.color = (1, .82, .62)
    so = bpy.data.objects.new('sun', sun)
    so.rotation_euler = (1.35, 0, 0.9)
    sc.collection.objects.link(so)
    cam.ortho_scale = 18.5
    co.location = (x / 2, -60, 9)
    co.rotation_euler = (math.pi / 2, 0, 0)
    sc.cycles.samples = 32
    sc.cycles.max_bounces = 4
    sc.cycles.use_denoising = True
    sc.render.film_transparent = False
    sc.view_settings.view_transform = 'AgX'
    sc.render.resolution_x, sc.render.resolution_y = 1200, 1200
    sc.render.filepath = os.path.join(OUT, 'preview.png')
    bpy.ops.render.render(write_still=True)
    for o in list(sc.collection.objects):
        if o is not co and o is not so:
            bpy.data.objects.remove(o)
    for k in range(KINDS):
        for i in (0, 1):
            if branches[k][i]:
                put(branches[k][i], Matrix.Translation(((k % 3) * 1.15, (k // 3) * 1.25, 0)))
    cam.ortho_scale = 3.7
    co.location = (1.15, 1.1, 20)
    co.rotation_euler = (0, 0, 0)
    sc.render.resolution_y = 850
    sc.render.filepath = os.path.join(OUT, 'preview-branches.png')
    bpy.ops.render.render(write_still=True)
    sys.exit()

# Branches from above and from the side: 1.24 m squares, the stem at the bottom centre.
for k, (green, snow, droop) in enumerate(branches[:KINDS + 2]):
    shapes['kinds'].append(dict(droop=droop))
    if ONLY and 'branches' not in ONLY:
        continue
    clear()
    put(green)
    if snow:
        put(snow)
    cam.ortho_scale = 1.24
    co.location = (0, 0.56, 10)
    co.rotation_euler = (0, 0, 0)
    shoot_layers(os.path.join(OUT, f'branch{k}-top.exr'), 512, 512, 96)
    # From the side: outward is to the right.
    co.location = (10, 0.56, -0.10)
    co.rotation_euler = (math.pi / 2, 0, math.pi / 2)
    shoot_layers(os.path.join(OUT, f'branch{k}-side.exr'), 512, 512, 96)

VIEWS = 8
for t in TREES:
    clear()
    items, lean = grow(t)
    for k, m in items:
        put(branches[k][0], m)
        if branches[k][1]:
            put(branches[k][1], m)
    put(trunk(t, lean))
    H = t['height']
    # Twice as tall as wide, with room for the longest branch.
    reach = max(max((m @ Vector((x, 1.02, 0))).to_2d().length for x in (-0.3, 0.3)) for _, m in items)
    tall = max(H * 1.03, 4 * reach)
    cam.ortho_scale = tall
    for v in range(VIEWS):
        a = 2 * math.pi * v / VIEWS
        co.location = (math.sin(a) * 60, -math.cos(a) * 60, tall / 2 - tall * 0.012)
        co.rotation_euler = (math.pi / 2, 0, a)
        if not ONLY or t['name'] in ONLY:
            shoot_layers(os.path.join(OUT, f'{t["name"]}-{v}.exr'), 256, 512, 128)
    shapes['trees'].append(dict(
        name=t['name'], height=H, frame=tall, lift=tall * 0.012, lean=[float(x) for x in lean],
        branches=[[k] + [round(float(x), 4) for row in m for x in row][:12] for k, m in items]))
json.dump(shapes, open(os.path.join(OUT, 'shapes.json'), 'w'))
