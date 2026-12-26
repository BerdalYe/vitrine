"""Packs snow surface scans: slopes across and up, height, and hollows in one picture each.

  python -I snowpack.py <ambientCG dir> <Poly Haven dir> <out dir> [1 | 2]

The last number is the size in thousands of dots; 2 makes the <name>-large.webp that the upper levels load.
"""
import sys

import numpy as np
from PIL import Image

ACG, PH, OUT = sys.argv[1:4]
K = int(sys.argv[4]) if len(sys.argv) > 4 else 1


def load(p, mode='L'):
    im = Image.open(p)
    a = np.asarray(im, np.float32)
    if a.max() > 255:
        a = a / 65535 * 255
    if mode == 'L' and a.ndim == 3:
        a = a[..., 0]
    a = a[..., :3] if a.ndim == 3 else a
    h = Image.fromarray(np.clip(a, 0, 255).astype(np.uint8))
    return np.asarray(h.resize((1024 * K, 1024 * K), Image.LANCZOS), np.float32) / 255


def acg(n):
    d = f'{ACG}/{n}/{n}_{K}K-JPG_'
    return load(d + 'NormalGL.jpg', 'RGB'), load(d + 'Displacement.jpg'), load(d + 'AmbientOcclusion.jpg')


layers = {'soft': acg('Snow014'), 'packed': acg('Snow013'), 'lumps': acg('Snow008C'),
          'grit': (load(f'{PH}/snow_floor_nor_gl_2k.jpg', 'RGB'), load(f'{PH}/snow_floor_disp_2k.jpg'), load(f'{PH}/snow_floor_ao_2k.jpg'))}
for name, (n, h, ao) in layers.items():
    s = n[..., :2] * 2 - 1
    s -= s.mean((0, 1))                      # no overall tilt
    lo, hi = np.percentile(h, [0.5, 99.5])
    h = np.clip((h - lo) / (hi - lo), 0, 1)
    print(name, 'slope', s.std((0, 1)).round(3), 'hollows', ao.mean().round(3))
    k = 0.16 / s.std()                       # same strength for all; the ground decides how much of each
    s = np.clip(s * k * 0.5 + 0.5, 0, 1)
    out = np.dstack([s, h, ao])
    Image.fromarray(np.round(out * 255).astype(np.uint8), 'RGBA').save(f'{OUT}/{name}{"-large" if K > 1 else ""}.webp', quality=74 if K > 1 else 82, alpha_quality=60 if K > 1 else 70, exact=True, method=6)
