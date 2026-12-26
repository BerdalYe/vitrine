"""Packs a scan of pine bark: colour (square root) with height in alpha, and slopes with hollowness.

  python -I barkpack.py <dir with diff, nor_gl, disp, ao .jpg> <out dir>

Source: "Pine Bark" by Dimitrios Savva, Poly Haven, CC0. Two metres across; one metre is kept, which wraps three
quarters of the way round a large trunk before it repeats.
"""
import sys

import numpy as np
from PIL import Image

SRC, OUT = sys.argv[1:3]
N = 1024


def read(name, mode):
    return np.asarray(Image.open(f'{SRC}/{name}.jpg').convert(mode).resize((N * 2, N * 2), Image.LANCZOS), np.float32) / 255


def crop(img):
    """One metre of two, with its edges blended so that it repeats."""
    a, w = img[:N + 128, :N + 128].copy(), 128
    k = np.linspace(0, 1, w, dtype=np.float32)
    k = k * k * (3 - 2 * k)
    shape = (1, w) + (1,) * (img.ndim - 2)
    a[:, :w] = a[:, :w] * k.reshape(shape) + a[:, N:N + w] * (1 - k.reshape(shape))
    shape = (w, 1) + (1,) * (img.ndim - 2)
    a[:w] = a[:w] * k.reshape(shape) + a[N:N + w] * (1 - k.reshape(shape))
    return a[:N, :N]


colour = np.where(read('diff', 'RGB') <= 0.04045, read('diff', 'RGB') / 12.92, ((read('diff', 'RGB') + 0.055) / 1.055) ** 2.4)
height = read('disp', 'L')
height = np.clip((height - np.percentile(height, 1)) / np.ptp(np.percentile(height, [1, 99])), 0, 1)
normal, hollow = read('nor_gl', 'RGB'), read('ao', 'L')
c = np.dstack([np.sqrt(crop(colour)), crop(height)])
s = np.dstack([crop(normal)[..., :2], crop(hollow)])
print('mean colour', crop(colour).mean((0, 1)).round(3), 'hollow', hollow.mean().round(2))
Image.fromarray(np.round(np.clip(c, 0, 1) * 255).astype(np.uint8), 'RGBA').save(f'{OUT}/bark-colour.webp', quality=84, alpha_quality=80, exact=True, method=6)
Image.fromarray(np.round(np.clip(s, 0, 1) * 255).astype(np.uint8), 'RGB').save(f'{OUT}/bark-shape.webp', quality=84, method=6)
