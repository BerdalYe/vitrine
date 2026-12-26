"""Packs a scan of cracked, weathered timber for the lamp posts: colour (square root), and slopes with hollowness.

  python -I woodpack.py <dir with rough_wood_diff, _nor_gl, _ao .jpg> <out dir>

Source: "Rough Wood", Poly Haven, CC0. Half a metre across, repeats as it is.
"""
import sys

import numpy as np
from PIL import Image

SRC, OUT = sys.argv[1:3]
N = 1024


def read(name, mode):
    return np.asarray(Image.open(f'{SRC}/rough_wood_{name}.jpg').convert(mode).resize((N, N), Image.LANCZOS), np.float32) / 255


d = read('diff', 'RGB')
colour = np.where(d <= 0.04045, d / 12.92, ((d + 0.055) / 1.055) ** 2.4)
shape = np.dstack([read('nor_gl', 'RGB')[..., :2], read('ao', 'L')])
print('mean colour', colour.mean((0, 1)).round(3), 'hollow', shape[..., 2].mean().round(2))
Image.fromarray(np.round(np.sqrt(colour) * 255).astype(np.uint8), 'RGB').save(f'{OUT}/wood-colour.webp', quality=80, method=6)
Image.fromarray(np.round(shape * 255).astype(np.uint8), 'RGB').save(f'{OUT}/wood-shape.webp', quality=78, method=6)
