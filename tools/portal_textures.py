"""The portal's textures (src/portal.ts): python3 tools/portal_textures.py

The see-through ones are black wherever they are clear: the engine adds a layer's glow
(its emissive texture) even where the layer is see-through, so glow there must be none.

  vortex.png   the abyss at the bottom: a spiral of violet light, turning (not tiled)
  caustic.png  the glowing web of light that drifts through the depths (tiles)
  ripple.png   the water's surface: soft rolling ripples, transparent between them (tiles)
  ring.png     a single ripple spreading out from where something touched the surface

Tiling textures are made from noise filtered in frequency space, so they repeat seamlessly.
"""
import os
import numpy as np
from PIL import Image

OUT = os.path.join(os.path.dirname(__file__), '..', 'assets', 'textures', 'portal')
os.makedirs(OUT, exist_ok=True)
rng = np.random.default_rng(7)


def periodic_noise(n, low, high, seed):
    """Seamless noise of size n x n with features between `low` and `high` cycles across."""
    r = np.random.default_rng(seed)
    f = np.fft.fftfreq(n) * n
    fx, fy = np.meshgrid(f, f)
    k = np.hypot(fx, fy)
    band = np.exp(-((k - (low + high) / 2) ** 2) / (2 * ((high - low) / 2) ** 2))
    band[0, 0] = 0
    spec = band * np.exp(2j * np.pi * r.random((n, n)))
    v = np.real(np.fft.ifft2(spec))
    v -= v.min()
    return v / v.max()


def save(name, rgba):
    Image.fromarray(np.clip(rgba * 255, 0, 255).astype(np.uint8), 'RGBA').save(os.path.join(OUT, name))
    print('wrote', name)


# ---- caustic: thin bright lines where two noises cross the middle (a "ridged" web)
n = 512
a = periodic_noise(n, 3, 7, 1)
b = periodic_noise(n, 4, 9, 2)
web = np.maximum(1 - np.abs(a - 0.5) * 6, 0) ** 2.2 + np.maximum(1 - np.abs(b - 0.5) * 6, 0) ** 2.2
web = np.clip(web, 0, 1)
col = np.stack([np.ones_like(web), np.ones_like(web), np.ones_like(web), np.clip(web * 0.95, 0, 1)], -1)
save('caustic.png', col)

# ---- ripple: rolling swells, shaded as if lit from one side, see-through in the troughs
h = periodic_noise(n, 2, 6, 3) * 0.7 + periodic_noise(n, 6, 14, 4) * 0.3
gy, gx = np.gradient(h)
shade = np.clip(0.5 + (gx * 0.7 + gy * 0.4) * 60, 0, 1)
crest = np.clip((h - 0.45) * 2.2, 0, 1)
alpha = np.clip(0.18 + 0.55 * crest + 0.35 * np.abs(shade - 0.5), 0, 0.85)
g = 0.55 + 0.45 * shade
col = np.stack([g, g, g, alpha], -1)
save('ripple.png', col)

# ---- vortex: the abyss, a spiral of light that darkens towards the outside (not tiled)
n = 1024
y, x = np.mgrid[0:n, 0:n] / (n - 1) * 2 - 1
r = np.hypot(x, y) + 1e-6
t = np.arctan2(y, x)
arms = 0.5 + 0.5 * np.sin(5 * t + 14 * np.log(r))
fine = 0.5 + 0.5 * np.sin(11 * t + 26 * np.log(r) + 1.3)
glow = (arms ** 2.5) * 0.8 + (fine ** 4) * 0.35
fade = np.clip(1.15 - r, 0, 1) ** 0.6  # dimmer near the wall
v = np.clip(glow * fade, 0, 1)
g = 0.04 + 0.96 * v
col = np.stack([g, g, g, np.ones_like(v)], -1)
save('vortex.png', col)

# ---- ring: one ripple, a soft bright band with a faint trailing wave inside it
n = 256
y, x = np.mgrid[0:n, 0:n] / (n - 1) * 2 - 1
r = np.hypot(x, y)
band = np.exp(-((r - 0.86) ** 2) / (2 * 0.035 ** 2)) + 0.35 * np.exp(-((r - 0.7) ** 2) / (2 * 0.03 ** 2))
band *= (r < 1)
b = np.clip(band, 0, 1)
col = np.stack([b, b, b, b * 0.8], -1)  # black where clear: no glow there
save('ring.png', col)


# ================================================================== the cartoon swirl
# Flat bands of solid greens, wound into a spiral round the middle, their edges wobbling, with
# streaks of lime and blobs of white: drawn, not real water. Colours are baked in here.
PALETTE = np.array([
    [0.02, 0.30, 0.04],  # deepest green
    [0.05, 0.45, 0.06],
    [0.10, 0.62, 0.08],
    [0.20, 0.78, 0.10],
    [0.45, 0.92, 0.14],
    [0.78, 1.00, 0.22],  # lime
])


def wobble(n, seed, size=6):
    """Smooth noise over an n x n square (not tiled), for bending the bands' edges."""
    r = np.random.default_rng(seed)
    small = r.random((size, size))
    return np.asarray(Image.fromarray((small * 255).astype(np.uint8)).resize((n, n), Image.BICUBIC)) / 255.0


def spiral(n, arms, twist, seed, bend):
    y, x = np.mgrid[0:n, 0:n] / (n - 1) * 2 - 1
    r = np.hypot(x, y) + 1e-6
    t = np.arctan2(y, x)
    w = wobble(n, seed, 7) * 2 - 1
    w2 = wobble(n, seed + 1, 15) * 2 - 1
    u = arms * t + twist * np.log(r) + bend * w + bend * 0.15 * w2  # a gentle wobble: broad, clean bands
    return (np.sin(u) * 0.5 + 0.5), r


n = 1024
v, r = spiral(n, 4, 10, 11, 0.5)
levels = np.clip((v * 5).astype(int), 0, 4)  # posterised: five flat bands, no gradients
rgb = PALETTE[[0, 1, 2, 4, 5]][levels]
# lime streaks along the crests, thin and broken
streak = (v > 0.965) & (wobble(n, 21, 12) > 0.5)
rgb[streak] = [0.82, 1.0, 0.3]
# white blobs, scattered
rng2 = np.random.default_rng(5)
yy, xx = np.mgrid[0:n, 0:n]
for _ in range(60):
    cx, cy = rng2.integers(0, n, 2)
    rx, ry = rng2.uniform(4, 12), rng2.uniform(2, 5)
    a = rng2.uniform(0, np.pi)
    dx, dy = xx - cx, yy - cy
    d = ((dx * np.cos(a) + dy * np.sin(a)) / rx) ** 2 + ((-dx * np.sin(a) + dy * np.cos(a)) / ry) ** 2
    rgb[d < 1] = [0.95, 1.0, 0.9]
save('toon_swirl.png', np.concatenate([rgb, np.ones((n, n, 1))], -1))

# the same kind of spiral, wound the other way round its crests, only its lightest bands shown:
# hung above the first, it turns over it and gives the pool its depth
v2, r = spiral(n, 5, 12, 31, 0.6)
show = v2 > 0.8  # thin bright crests only
lv = np.where(v2 > 0.93, 5, 4)
rgb2 = PALETTE[lv]
alpha = show.astype(float) * 0.92
rgb2[~show] = 0  # no glow where it is clear
save('toon_bands.png', np.concatenate([rgb2, alpha[..., None]], -1))

# white blobs and lime flecks on the surface, scattered over a square that tiles
n = 512
blob = np.zeros((n, n))
lime = np.zeros((n, n))
yy, xx = np.mgrid[0:n, 0:n]
rng3 = np.random.default_rng(9)
for k in range(46):
    cx, cy = rng3.integers(0, n, 2)
    rx, ry = rng3.uniform(4, 16), rng3.uniform(3, 9)
    a = rng3.uniform(0, np.pi)
    for ox in (-n, 0, n):
        for oy in (-n, 0, n):  # wrapped, so it tiles
            dx, dy = xx - cx - ox, yy - cy - oy
            d = ((dx * np.cos(a) + dy * np.sin(a)) / rx) ** 2 + ((-dx * np.sin(a) + dy * np.cos(a)) / ry) ** 2
            (lime if k % 3 == 0 else blob)[d < 1] = 1
col = np.zeros((n, n, 4))
col[blob > 0] = [0.96, 1.0, 0.92, 1]
col[lime > 0] = [0.75, 1.0, 0.25, 1]
save('specks.png', col)


# white blobs and lime flecks over the whole pool, one picture (not tiled, so its glow lines up
# with it), black where clear
n = 1024
yy, xx = np.mgrid[0:n, 0:n]
fy, fx = yy / (n - 1) * 2 - 1, xx / (n - 1) * 2 - 1
ring = (np.hypot(fx, fy) > 0.46)  # the pool only: the platform covers the middle
col = np.zeros((n, n, 4))
rng4 = np.random.default_rng(13)
for k in range(200):
    cx, cy = rng4.integers(0, n, 2)
    rx, ry = rng4.uniform(3, 9), rng4.uniform(2, 5)
    a = rng4.uniform(0, np.pi)
    dx, dy = xx - cx, yy - cy
    d = ((dx * np.cos(a) + dy * np.sin(a)) / rx) ** 2 + ((-dx * np.sin(a) + dy * np.cos(a)) / ry) ** 2
    col[(d < 1) & ring] = [0.75, 1.0, 0.25, 1] if k % 3 == 0 else [0.96, 1.0, 0.92, 1]
save('specks_full.png', col)
