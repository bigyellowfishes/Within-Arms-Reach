"""Makes the guns' texture set from a Cargo by KitBash material (numpy + Pillow, no Blender).

Run (from the scene folder):  python blender/gun_textures.py
Optional argument: the folder holding the KitBash "kits" library, if it is not in %APPDATA%.

Source: Mech Wars / MetalWornDarkGrayA (2k JPEGs in Cargo's library). Output, in
assets/models/weapons/textures/, all 1024 px and tiling:

  gun_wear_basecolor.jpg  a neutral dark grey wear map: scuffs darker, scratches bright. Each gun
                          finish multiplies it by its own colour, so one map serves black steel,
                          olive paint and bare metal alike.
  gun_wear_normal.jpg     the material's own surface, with the scratches cut into it
  gun_metal_orm.jpg       for bare and blacked steel: metal throughout, shinier in the scratches
  gun_paint_orm.jpg       for painted parts: paint that is not metal, bare metal in the scratches
  gun_poly_normal.jpg     moulded polymer: a fine stipple
  gun_poly_orm.jpg        polymer: not metal, matt, a little uneven

ORM = ambient occlusion in red (left white), roughness in green, metallic in blue: glTF's order.
Normal maps are OpenGL style (+Y up), as glTF expects.
"""
import os
import sys

import numpy as np
from PIL import Image, ImageFilter

KITS = sys.argv[1] if len(sys.argv) > 1 else os.path.expandvars(r"%APPDATA%\kitbash3d\kits")
SRC = os.path.join(KITS, "kb3d_mechwars", "6.0.0", "Textures", "jpg2k", "KB3D_MCW_MetalWornDarkGrayA_{}.jpg")
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "assets", "models", "weapons", "textures")
N = 1024
os.makedirs(OUT, exist_ok=True)


def load(channel, mode):
    return np.asarray(Image.open(SRC.format(channel)).convert(mode).resize((N, N), Image.LANCZOS), dtype=np.float32) / 255.0


def blur(a, radius):
    """Blur that wraps round the edges, so the result still tiles."""
    big = np.tile(a, (3, 3))
    out = np.asarray(Image.fromarray(np.uint8(np.clip(big, 0, 1) * 255)).filter(ImageFilter.GaussianBlur(radius)), dtype=np.float32) / 255.0
    return out[N:2 * N, N:2 * N]


def save(name, rgb, quality):
    path = os.path.join(OUT, name)
    Image.fromarray(np.uint8(np.clip(rgb, 0, 1) * 255 + 0.5)).save(path, "JPEG", quality=quality, optimize=True)
    print(f"{name}: {os.path.getsize(path) // 1024} KB")


def normal_from_height(h, strength):
    dx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * strength
    dy = (np.roll(h, -1, 0) - np.roll(h, 1, 0)) * strength
    n = np.dstack([-dx, dy, np.ones_like(h)])            # image rows run downwards, +Y is up
    return n / np.linalg.norm(n, axis=2, keepdims=True)


def tile_noise(seed, lo, hi):
    """Tiling noise with detail between two sizes (in cycles across the image)."""
    rng = np.random.default_rng(seed)
    f = np.fft.fft2(rng.standard_normal((N, N)))
    fy, fx = np.meshgrid(np.fft.fftfreq(N) * N, np.fft.fftfreq(N) * N, indexing="ij")
    r = np.hypot(fx, fy)
    out = np.real(np.fft.ifft2(f * ((r >= lo) & (r <= hi))))
    return (out - out.min()) / (out.max() - out.min())


# ---- the worn metal
rough = load("roughness", "L")
base = load("basecolor", "L")
src_n = load("normal", "RGB") * 2 - 1
# scratches and scuffs show in the roughness map as fine bright marks: what is left once the
# broad tones are taken away
fine = rough - blur(rough, 6)
scratch = np.clip((fine - 0.060) / 0.16, 0, 1)                    # 0..1 where the finish is cut through
scratch = np.clip(blur(scratch, 0.6) * 1.35, 0, 1)
grime = np.clip((blur(base, 3) - base.mean()) / 0.25, -1, 1)      # broad darker and lighter patches

wear = 0.36 + 0.10 * grime + 0.10 * (base - blur(base, 2)) / 0.05 * 0.2
wear = np.clip(wear, 0.20, 0.50)
wear = wear + (0.98 - wear) * scratch * 0.72                      # scratches go to bright metal
save("gun_wear_basecolor.jpg", np.dstack([wear] * 3), 88)

cut = normal_from_height(blur(1 - scratch, 0.8), 2.2)             # scratches sit a little below the surface
n = src_n / np.linalg.norm(src_n, axis=2, keepdims=True)
n = np.dstack([n[..., 0] + cut[..., 0], n[..., 1] + cut[..., 1], n[..., 2]])
n /= np.linalg.norm(n, axis=2, keepdims=True)
save("gun_wear_normal.jpg", n * 0.5 + 0.5, 92)

r_metal = np.clip(0.34 + 0.42 * (blur(rough, 1.2) - 0.25), 0.22, 0.62) * (1 - scratch * 0.45)
save("gun_metal_orm.jpg", np.dstack([np.ones_like(rough), r_metal, np.full_like(rough, 0.92)]), 86)
r_paint = np.clip(0.50 + 0.40 * (blur(rough, 1.2) - 0.25), 0.40, 0.78) * (1 - scratch * 0.55)
save("gun_paint_orm.jpg", np.dstack([np.ones_like(rough), r_paint, 0.10 + 0.88 * scratch]), 86)

# ---- moulded polymer: a fine stipple, slightly uneven sheen
grain = tile_noise(7, 70, 230)
soft = tile_noise(11, 2, 9)
pn = normal_from_height(grain, 1.6)
save("gun_poly_normal.jpg", pn * 0.5 + 0.5, 90)
save("gun_poly_orm.jpg", np.dstack([np.ones((N, N), np.float32), 0.66 + 0.12 * soft + 0.08 * (grain - 0.5), np.zeros((N, N), np.float32)]), 84)
