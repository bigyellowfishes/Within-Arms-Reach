"""Soft gradient textures for the boss's searchlight (plain Python + Pillow).

Run (from the scene folder):  python blender/searchlight_textures.py

  assets/textures/searchlight_pool.png  - the pool of light where the beam lands: bright centre,
                                          smooth falloff to nothing and a faint outer ring;
                                          a perfect circle
  assets/textures/searchlight_beam.png  - the visible beam: brightest at the lamp, fading with
                                          distance (texture V runs along the beam)
White, so the scene can tint them (white normally, red when a player is spotted).
"""
import math
import os
import random

from PIL import Image

OUT = os.path.join(os.path.dirname(__file__), "..", "assets", "textures")
os.makedirs(OUT, exist_ok=True)
random.seed(4)


def smooth(e0, e1, x):
    t = min(1.0, max(0.0, (x - e0) / (e1 - e0)))
    return t * t * (3 - 2 * t)


# ---- pool: 256x256 radial falloff
S = 256
pool = Image.new("RGBA", (S, S))
px = pool.load()
for y in range(S):
    for x in range(S):
        dx, dy = (x + 0.5) / S * 2 - 1, (y + 0.5) / S * 2 - 1
        r = math.hypot(dx, dy)
        core = 1 - smooth(0.0, 0.55, r)                                     # hot centre
        body = 1 - smooth(0.25, 0.98, r)                                    # soft main pool
        ring = math.exp(-((r - 0.82) / 0.05) ** 2) * 0.12                   # faint lens ring
        a = min(1.0, 0.25 * core + 0.75 * body * body + ring)
        px[x, y] = (255, 255, 255, int(255 * a))
pool.save(os.path.join(OUT, "searchlight_pool.png"))

# ---- beam: 8x256, V along the beam (0 = at the lamp)
W, H = 8, 256
beam = Image.new("RGBA", (W, H))
px = beam.load()
for y in range(H):
    v = 1 - (y + 0.5) / H          # image rows run top-down; V=0 is the bottom row
    a = 0.12 + 0.88 * math.exp(-v * 3.2)   # strong at the lens, thinning out with distance
    a *= 1 - smooth(0.9, 1.0, v) * 0.6     # and softening into the far end
    for x in range(W):
        px[x, y] = (255, 255, 255, int(255 * a))
beam.save(os.path.join(OUT, "searchlight_beam.png"))
print("textures written to", os.path.abspath(OUT))
