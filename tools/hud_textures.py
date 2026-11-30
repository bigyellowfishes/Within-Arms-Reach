"""The HUD's images, drawn from nothing: the red edges when the arm is reaching for you, the hazard
stripe, the closing ring round the crosshair, the hit marker and the five guns' line icons.

Run from the scene folder (needs Python with Pillow and numpy):
  python3 tools/hud_textures.py

Writes assets/textures/hud/*.png. Everything but the red edges is drawn white, so src/ui.tsx can
tint it any colour (a gun's icon in that gun's colour). Drawn at four times size and scaled down,
so the lines are smooth.
"""
import math
import os
import sys

import numpy as np
from PIL import Image, ImageDraw

OUT = os.path.join(os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else "."), "assets", "textures", "hud")
SS = 4  # supersampling


def save(img, name, size=None):
    if size:
        img = img.resize(size, Image.LANCZOS)
    os.makedirs(OUT, exist_ok=True)
    img.save(os.path.join(OUT, name + ".png"), optimize=True)
    print("HUD", name, img.size)


def vignette():
    """Red that thickens towards the edges of the screen, clear in the middle."""
    w, h = 512, 288
    y, x = np.mgrid[0:h, 0:w]
    dx = np.minimum(x, w - 1 - x) / (w * 0.5)
    dy = np.minimum(y, h - 1 - y) / (h * 0.5)
    d = np.minimum(dx * 1.6, dy * 1.0)                    # 0 at the edge, larger inwards
    a = np.clip(1 - d / 0.42, 0, 1) ** 1.7
    rgba = np.zeros((h, w, 4), np.uint8)
    rgba[..., 0], rgba[..., 1], rgba[..., 2] = 255, 46, 24
    rgba[..., 3] = (a * 235).astype(np.uint8)
    save(Image.fromarray(rgba, "RGBA"), "vignette")


def hazard():
    """One tile of diagonal stripes: white stripes on clear, tinted yellow by the HUD."""
    n = 64 * SS
    img = Image.new("RGBA", (n, n), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    for k in range(-2, 3):
        o = k * n
        d.polygon([(o, n), (o + n // 2, n), (o + n + n // 2, 0), (o + n, 0)], fill=(255, 255, 255, 255))
    save(img, "hazard", (64, 64))


def rings(steps=16):
    """The ring round the crosshair as the hand closes: the full circle faint, the part left bright."""
    n = 200 * SS
    for k in range(steps + 1):
        img = Image.new("RGBA", (n, n), (0, 0, 0, 0))
        d = ImageDraw.Draw(img)
        box = [14 * SS, 14 * SS, n - 14 * SS, n - 14 * SS]
        d.ellipse(box, outline=(255, 255, 255, 60), width=8 * SS)
        if k:
            d.arc(box, -90, -90 + 360 * k / steps, fill=(255, 255, 255, 255), width=8 * SS)
        save(img, f"ring_{k:02d}", (200, 200))


def hit_marker():
    n = 64 * SS
    img = Image.new("RGBA", (n, n), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    w = 5 * SS
    for (a, b) in (((6, 6), (22, 22)), ((58, 6), (42, 22)), ((6, 58), (22, 42)), ((58, 58), (42, 42))):
        d.line([(a[0] * SS, a[1] * SS), (b[0] * SS, b[1] * SS)], fill=(255, 255, 255, 255), width=w)
    save(img, "hit", (64, 64))


# The guns as line drawings, on a 160 x 56 grid, muzzle to the right.
GUNS = {
    "pistol": [[(30, 16), (112, 16), (122, 21), (122, 30), (78, 30), (70, 35), (64, 50), (46, 50), (54, 30), (30, 30), (30, 16)], [(122, 21), (136, 21)]],
    "rifle": [[(6, 22), (92, 22), (98, 16), (128, 16), (128, 24), (148, 24), (148, 32), (128, 32), (124, 36), (98, 36), (92, 50), (78, 50), (82, 36), (42, 36), (36, 48), (24, 48), (28, 36), (6, 36), (6, 22)], [(52, 22), (52, 14), (74, 14), (74, 22)]],
    "scatter": [[(8, 24), (60, 20), (150, 20), (150, 30), (66, 30), (64, 36), (110, 36), (110, 42), (60, 42), (50, 52), (34, 52), (42, 36), (8, 38), (8, 24)]],
    "launcher": [[(10, 16), (150, 16), (150, 38), (10, 38), (10, 16)], [(60, 38), (56, 52), (72, 52), (76, 38)], [(96, 38), (92, 50), (106, 50), (110, 38)], [(150, 21), (156, 21), (156, 33), (150, 33)], [(26, 16), (26, 8), (44, 8), (44, 16)]],
    "beam": [[(8, 26), (40, 18), (120, 18), (130, 24), (130, 32), (120, 38), (64, 38), (58, 50), (42, 50), (46, 38), (8, 34), (8, 26)], [(130, 28), (154, 28)], [(70, 18), (70, 12), (100, 12), (100, 18)]],
}


def gun_icons():
    for name, lines in GUNS.items():
        img = Image.new("RGBA", (160 * SS, 56 * SS), (0, 0, 0, 0))
        d = ImageDraw.Draw(img)
        for pts in lines:
            d.line([(x * SS, y * SS) for x, y in pts], fill=(255, 255, 255, 255), width=int(2.6 * SS), joint="curve")
        save(img, "gun_" + name, (160, 56))


def corner():
    """A corner tick: two bars meeting at the top left (the HUD flips it for the other corners)."""
    n = 16
    img = Image.new("RGBA", (n, n), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, n - 1, 2], fill=(255, 255, 255, 255))
    d.rectangle([0, 0, 2, n - 1], fill=(255, 255, 255, 255))
    save(img, "corner")


if __name__ == "__main__":
    vignette()
    hazard()
    rings()
    hit_marker()
    gun_icons()
    corner()
    print("HUD TEXTURES DONE")
