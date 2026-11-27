"""Make small, game-ready copies of the KitBash3D materials used in the scene (Pillow).

Run (from the scene folder):  python blender/kitbash_textures.py

Source: Cargo by KitBash's library (2k PNG sets). Output: 1k JPEGs in assets/textures/kb/,
small enough for Decentraland. Basecolor and roughness stay as they are; normal maps keep
their exact colours (high quality JPEG).
"""
import os
from PIL import Image

KITS = os.path.expandvars(r"%APPDATA%\kitbash3d\kits")
SOURCES = {
    "dirty_metal": os.path.join(KITS, r"kb3d_heavymetal\7.0.2\Textures\png2k\KB3D_HEM_MetalC_{}.png"),       # Metal Leaking Dirty
    "rough_steel": os.path.join(KITS, r"kb3d_warfare\7.0.2\Textures\png2k\KB3D_WAR_MetalSteelRough_{}.png"),  # Rough Steel
}
OUT = os.path.join(os.path.dirname(__file__), "..", "assets", "textures", "kb")
os.makedirs(OUT, exist_ok=True)

for name, pattern in SOURCES.items():
    for channel, quality in (("basecolor", 85), ("normal", 92), ("roughness", 80)):
        img = Image.open(pattern.format(channel)).convert("RGB").resize((1024, 1024), Image.LANCZOS)
        path = os.path.join(OUT, f"{name}_{channel}.jpg")
        img.save(path, "JPEG", quality=quality, optimize=True)
        print(f"{path}: {os.path.getsize(path) // 1024} KB")
