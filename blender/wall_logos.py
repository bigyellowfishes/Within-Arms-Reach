"""The game's logo, all round the arena's wall (src/labWalls.ts places it with the wall itself).
Run (from the scene folder):
  blender --background --factory-startup --python blender/wall_logos.py -- assets/models/wall_logos.glb [preview.png]

Each logo is a strip curved to the wall (radius 62.95, just in front of the panels at 63.1),
10.5 m wide, in the clear bay between two of the wall's 32 columns (they stand at half steps of
11.25 degrees, so a bay is centred on a whole step). Cream on the dark bands, near black on the
white wall: sixteen to a row, in every other bay, the rows staggered so no two line up. Only the
bottom ring is built now; the others are kept in ROWS, commented out:
  13 m      the dark bottom wall          cream   bays at 11.25 + 22.5k degrees
  38 m      white wall, lowest section    dark    0 + 22.5k  (above the four blast doors' tops at 32 m)
  61 m      white wall, middle section    dark    11.25 + 22.5k
  86 m      white wall, top section       dark    0 + 22.5k
  104 m     the dark gallery block        cream   11.25 + 22.5k (below the extraction doorway's sill at 108.3 m)
The textures are assets/textures/logo/logo_light.png and logo_dark.png (the SVG drawn at 1024 x
512, transparent round it). Faces point inward; viewed from the middle the logo reads left to right.
"""
import bpy
import bmesh
import math
import os
import sys

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT = os.path.abspath(argv[0] if argv else "wall_logos.glb")
PREVIEW = argv[1] if len(argv) > 1 else None
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TEX = os.path.join(ROOT, "assets", "textures", "logo")

R = 62.95
WIDTH = 10.5
HEIGHT = WIDTH / 2          # the texture is 2:1
SEGS = 8                    # the strip's segments across (curved to the wall)
PER_ROW = 16
STEP = 360 / PER_ROW
ROWS = [
    (13.2, STEP / 2, "light"),
    # the rows higher up the wall, taken out (only the bottom ring is wanted):
    # (38.0, 0.0, "dark"), (60.7, STEP / 2, "dark"), (86.2, 0.0, "dark"), (104.3, STEP / 2, "light"),
]

bpy.ops.wm.read_factory_settings(use_empty=True)
col = bpy.context.scene.collection


def material(name, image_path):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    m.blend_method = "CLIP"            # glTF alphaMode MASK: a clean cut-out, no sorting trouble
    m.alpha_threshold = 0.5
    m.use_backface_culling = True
    nt = m.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    img = nt.nodes.new("ShaderNodeTexImage")
    img.image = bpy.data.images.load(image_path)
    img.image.alpha_mode = "STRAIGHT"
    nt.links.new(img.outputs["Color"], bsdf.inputs["Base Color"])
    nt.links.new(img.outputs["Alpha"], bsdf.inputs["Alpha"])
    nt.links.new(img.outputs["Color"], bsdf.inputs["Emission Color"])  # a little glow, so it reads in the dark
    bsdf.inputs["Emission Strength"].default_value = 0.35
    bsdf.inputs["Roughness"].default_value = 0.8
    bsdf.inputs["Metallic"].default_value = 0.0
    return m


USED = {kind for _, _, kind in ROWS}
MATS = {k: material(f"Logo_{k.title()}", os.path.join(TEX, f"logo_{k}.png")) for k in ("light", "dark") if k in USED}

meshes = {k: bmesh.new() for k in MATS}
for z, start, kind in ROWS:
    bm = meshes[kind]
    uv_layer = bm.loops.layers.uv.verify()
    half = (WIDTH / 2) / R                       # radians either side of the bay's centre
    for k in range(PER_ROW):
        a = math.radians(start + STEP * k)
        # left to right as seen from the middle looking out = the angle getting smaller
        cols = []
        for i in range(SEGS + 1):
            u = i / SEGS
            ang = a + half - 2 * half * u
            x, y = R * math.cos(ang), R * math.sin(ang)
            cols.append((bm.verts.new((x, y, z - HEIGHT / 2)), bm.verts.new((x, y, z + HEIGHT / 2)), u))
        for i in range(SEGS):
            (b0, t0, u0), (b1, t1, u1) = cols[i], cols[i + 1]
            f = bm.faces.new((b0, b1, t1, t0))       # this winding faces the middle
            for loop, uv in zip(f.loops, ((u0, 0), (u1, 0), (u1, 1), (u0, 1))):
                loop[uv_layer].uv = uv

for kind, bm in meshes.items():
    bm.normal_update()
    me = bpy.data.meshes.new(f"Logos_{kind}")
    bm.to_mesh(me)
    bm.free()
    me.materials.append(MATS[kind])
    ob = bpy.data.objects.new(f"Logos_{kind}", me)
    col.objects.link(ob)

# every face must point at the middle
for ob in col.objects:
    for p in ob.data.polygons:
        c = p.center
        assert p.normal.x * c.x + p.normal.y * c.y < 0, "a logo faces the wall"

if PREVIEW:
    # from the middle, looking out at the dark-band logo at 22.5 degrees and the white-wall one above it at 0
    scene = bpy.context.scene
    world = bpy.data.worlds.new("w")
    world.color = (0.35, 0.36, 0.38)
    scene.world = world
    wall = bpy.data.meshes.new("wall")
    bmw = bmesh.new()
    for i in range(64):
        a0, a1 = math.radians(-60 + i * 2), math.radians(-60 + (i + 1) * 2)
        for z0, z1, shade in ((4, 22.4, 0.08), (22.4, 99, 0.8)):
            vs = [bmw.verts.new((63.1 * math.cos(a), 63.1 * math.sin(a), z)) for a, z in ((a0, z0), (a1, z0), (a1, z1), (a0, z1))]
            bmw.faces.new(vs)
    bmw.to_mesh(wall)
    wob = bpy.data.objects.new("wall", wall)
    col.objects.link(wob)
    wm = bpy.data.materials.new("wallm")
    wm.diffuse_color = (0.5, 0.5, 0.5, 1)
    wall.materials.append(wm)
    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    col.objects.link(cam)
    cam.location = (0, 0, 24)
    cam.rotation_euler = (math.radians(88), 0, math.radians(-90 + 11))
    cam.data.lens = 20
    sun = bpy.data.objects.new("sun", bpy.data.lights.new("sun", "SUN"))
    sun.data.energy = 3
    col.objects.link(sun)
    scene.camera = cam
    scene.render.engine = "BLENDER_EEVEE_NEXT" if "BLENDER_EEVEE_NEXT" in [e.identifier for e in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items] else "BLENDER_EEVEE"
    scene.render.resolution_x, scene.render.resolution_y = 1200, 800
    scene.render.filepath = os.path.abspath(PREVIEW)
    bpy.ops.render.render(write_still=True)
    for o in (wob, cam, sun):
        bpy.data.objects.remove(o)

os.makedirs(os.path.dirname(OUT), exist_ok=True)
bpy.ops.object.select_all(action="DESELECT")
for ob in col.objects:
    ob.select_set(True)
bpy.ops.export_scene.gltf(
    filepath=OUT, export_format="GLB", use_selection=True, export_yup=True,
    export_texcoords=True, export_normals=True, export_cameras=False, export_lights=False,
    export_animations=False, export_image_format="AUTO",
)
def as_cutout(path):
    """This Blender writes the materials as alpha BLEND; make them MASK (a clean cut-out at 0.5,
    which never sorts wrongly against the wall behind)."""
    import json
    import struct
    data = open(path, "rb").read()
    n = struct.unpack("<I", data[12:16])[0]
    j = json.loads(data[20:20 + n])
    for m in j["materials"]:
        m["alphaMode"] = "MASK"
        m["alphaCutoff"] = 0.5
    text = json.dumps(j, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    rest = data[20 + n:]
    out = struct.pack("<III", 0x46546C67, 2, 12 + 8 + len(text) + len(rest)) + struct.pack("<II", len(text), 0x4E4F534A) + text + rest
    open(path, "wb").write(out)


as_cutout(OUT)

print(f"LOGOS faces={sum(len(o.data.polygons) for o in col.objects)} bytes={os.path.getsize(OUT)}")
