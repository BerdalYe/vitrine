"""Packs the tree photographs into two sheets, each with colour and with shape.

  python -I treepack.py <photo dir> <fir_tree_01 texture dir> <out dir>

forest-*:   8 views (columns) of 4 trees (rows), 256 x 512 each.
branch-*:   8 branches from above (two rows of 512 x 512), the same from the side (512 x 256), and bark.
Colour is stored as its square root with coverage in alpha. Shape is: across, up (both as seen), hollowness, depth.
"""
import json
import math
import sys

import numpy as np
import OpenEXR
from PIL import Image
from scipy import ndimage as nd

SRC, BARK, OUT = sys.argv[1:4]
shapes = json.load(open(f'{SRC}/shapes.json'))


def layers(name):
    ch = {k.split('ViewLayer.')[-1]: v.pixels for q in OpenEXR.File(f'{SRC}/{name}.exr').parts for k, v in q.channels.items()}
    n = np.stack([ch['Normal.X'], ch['Normal.Y'], ch['Normal.Z']], -1).astype(np.float32)
    a = np.clip(ch['Combined'][..., 3].astype(np.float32), 0, 1)
    return a, ch['Diffuse Color'].astype(np.float32), n, ch['Ambient Occlusion'][..., 0].astype(np.float32), ch['Depth.Z']


def spread(a, *maps):
    """Carries values out into the empty part of the picture, so that smaller copies do not grow dark rims."""
    solid = a > 0.35
    i = nd.distance_transform_edt(~solid, return_distances=False, return_indices=True)
    return [m[i[0], i[1]] for m in maps]


def tile(a, colour, right, up, hollow, depth):
    k = np.maximum(a, 1e-3)
    colour, right, up, hollow = colour / k[..., None], right / k, up / k, hollow / k
    colour, right, up, hollow, depth = spread(a, colour, right, up, nd.gaussian_filter(hollow, 0.5), depth)
    c = np.dstack([np.sqrt(np.clip(colour, 0, 1)), a])
    s = np.dstack([right * 0.5 + 0.5, up * 0.5 + 0.5, hollow, depth])
    return np.round(np.clip(c, 0, 1) * 255).astype(np.uint8), np.round(np.clip(s, 0, 1) * 255).astype(np.uint8)


def save(name, colour, shape):
    Image.fromarray(colour, 'RGBA').save(f'{OUT}/{name}-colour.webp', quality=82, alpha_quality=85, exact=True, method=6)
    Image.fromarray(shape, 'RGBA').save(f'{OUT}/{name}-shape.webp', quality=80, alpha_quality=60, exact=True, method=6)


sheet = [np.zeros((2048, 2048, 4), np.uint8) for _ in range(2)]
for row, t in enumerate(shapes['trees']):
    for v in range(8):
        a, c, n, ao, z = layers(f'{t["name"]}-{v}')
        th = 2 * math.pi * v / 8
        right = n[..., 0] * math.cos(th) + n[..., 1] * math.sin(th)
        depth = np.where(np.isfinite(z) & (z < 1e4), (60 - z) / t['frame'] + 0.5, 0.5)   # 0.5 is the trunk
        for s, q in zip(sheet, tile(a, c, right, n[..., 2], ao, depth)):
            s[row * 512:row * 512 + 512, v * 256:v * 256 + 256] = q
save('forest', *sheet)

sheet = [np.zeros((2048, 2048, 4), np.uint8) for _ in range(2)]
for k in range(8):
    a, c, n, ao, z = layers(f'branch{k}-top')
    y = k // 4 * 512
    for s, q in zip(sheet, tile(a, c, n[..., 0], n[..., 1], ao, np.full(a.shape, 0.5, np.float32))):
        s[y:y + 512, k % 4 * 512:k % 4 * 512 + 512] = q
    a, c, n, ao, z = layers(f'branch{k}-side')
    y = 1024 + k // 4 * 256
    # Seen along -x: outward (+y) is to the right. The middle half holds all of it.
    for s, q in zip(sheet, tile(a, c, n[..., 1], n[..., 2], ao, np.full(a.shape, 0.5, np.float32))):
        s[y:y + 256, k % 4 * 512:k % 4 * 512 + 512] = q[128:384]
bark = np.asarray(Image.open(f'{BARK}/fir_tree_01_bark_diff_1k.png').convert('RGB').resize((512, 512)), np.float32) / 255
bump = np.asarray(Image.open(f'{BARK}/fir_tree_01_bark_nor_gl_1k.png').convert('RGB').resize((512, 512)), np.float32) / 255
for i in range(4):   # up the trunk is to the right
    c = np.rot90(np.sqrt(np.clip(bark ** 2.2, 0, 1)), -1)
    s = np.rot90(bump, -1)
    sheet[0][1536:, i * 512:i * 512 + 512] = np.round(np.dstack([c, np.ones((512, 512))]) * 255).astype(np.uint8)
    sheet[1][1536:, i * 512:i * 512 + 512] = np.round(np.dstack([s[..., 0], s[..., 1], np.full((512, 512), 0.9), np.full((512, 512), 0.5)]) * 255).astype(np.uint8)
save('branch', *sheet)

out = dict(droop=[k['droop'] for k in shapes['kinds']],
           trees=[dict(name=t['name'], height=t['height'], frame=round(t['frame'], 4), lift=round(t['lift'], 4), lean=t['lean'],
                       branches=[[b[0]] + b[1:] for b in t['branches']]) for t in shapes['trees']])
json.dump(out, open(f'{OUT}/trees.json', 'w'), separators=(',', ':'))
print([(t['name'], round(t['frame'], 2), len(t['branches'])) for t in shapes['trees']])
