"""Groups of trees for the far side of the lake: eight strips of forest edge, 60 m long and 20 m tall.

  python -I stands.py <packed tree dir>   (reads forest-*.webp and trees.json, writes stand-*.webp)
"""
import json
import sys

import numpy as np
from PIL import Image

DIR = sys.argv[1]
colour = np.asarray(Image.open(f'{DIR}/forest-colour.webp').convert('RGBA'), np.float32) / 255
shape = np.asarray(Image.open(f'{DIR}/forest-shape.webp').convert('RGBA'), np.float32) / 255
trees = json.load(open(f'{DIR}/trees.json'))['trees']
rnd = np.random.default_rng(5)
W, H, M = 1024, 256, 60 / 1024          # each strip; two side by side and four rows; metres per pixel is set by the height
PX = H / 20.0
out = [np.zeros((H * 4, W * 2, 4), np.float32) for _ in range(2)]
for k in range(8):
    c = np.zeros((H, W, 4), np.float32)
    s = np.zeros((H, W, 4), np.float32)
    s[..., :3] = (0.5, 0.6, 0.35)
    s[..., 3] = 0.5
    c[..., :3] = 0.3
    n = 44
    order = np.sort(rnd.uniform(0, 1, n))                    # back to front
    for near in order:
        t = rnd.choice(4, p=[.36, .3, .26, .08])
        v = rnd.integers(8)
        size = rnd.uniform(0.72, 1.06)
        h = trees[t]['frame'] * size * PX
        ph, pw = int(round(h)), int(round(h / 2))
        flip = rnd.random() < 0.5
        cut = lambda a: np.asarray(Image.fromarray(np.round(a * 255).astype(np.uint8), 'RGBA').resize((pw, ph), Image.BOX), np.float32) / 255
        tc, ts = cut(colour[t * 512:t * 512 + 512, v * 256:v * 256 + 256]), cut(shape[t * 512:t * 512 + 512, v * 256:v * 256 + 256])
        if flip:
            tc, ts = tc[:, ::-1], ts[:, ::-1].copy()
            ts[..., 0] = 1 - ts[..., 0]
        x = int(rnd.uniform(0, W - pw))
        y = H - ph + int(trees[t]['lift'] * size * PX) + int((1 - near) * -1.5 * PX * 0.4)
        ts[..., 2] *= 0.45 + 0.55 * near                      # trees further in stand in the shade of the others
        for i in range(pw):
            X = (x + i) % W                                   # strips join up with themselves
            y0 = max(0, y)
            seg = tc[y0 - y:H - y, i]
            a = seg[:, 3:4]
            m = len(seg)
            c[y0:y0 + m, X, :3] = c[y0:y0 + m, X, :3] * (1 - a) + seg[:, :3] * a
            c[y0:y0 + m, X, 3:] = c[y0:y0 + m, X, 3:] * (1 - a) + a
            q = ts[y0 - y:H - y, i].copy()
            q[:, 3] = near
            s[y0:y0 + m, X] = s[y0:y0 + m, X] * (1 - a) + q * a
    r, q = k // 2 * H, k % 2 * W
    out[0][r:r + H, q:q + W], out[1][r:r + H, q:q + W] = c, s
for name, a in zip(('colour', 'shape'), out):
    Image.fromarray(np.round(np.clip(a, 0, 1) * 255).astype(np.uint8), 'RGBA').save(f'{DIR}/stand-{name}.webp', quality=80, alpha_quality=80, exact=True, method=6)
