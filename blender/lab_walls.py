"""Circular laboratory wall enclosing the whole arena.

Run (from the scene folder):
  blender --background --factory-startup --python blender/lab_walls.py -- assets/models/lab_walls.glb [preview_dir]

Built in tiers like a real containment facility, standing right at the portal's outer edge:
  4-22.4m  plain dark industrial wall with hazard skirting along the bottom
  22.4-99m off-white composite panels (bevelled edges, corner bolts, grime) in three equal
           sections split by ring beams at ~48m and ~73.5m; 4 blast doors stand at its base (22.4-32m)
  99-117.4m the gallery block: continuous dark industrial wall with hazard skirting and
           colour-coded pipes, then the recessed observation gallery. Above the starting lab's
           door it is broken by the extraction doorway, from the top ring (108.27m) up 8.8m
  117.4-119.4m steel crown
Steel columns carrying lamp housings stand around the room. Panel detail comes from small
procedural textures (albedo + normal map) generated here, so the file stays small.
Faces point inward (players are always inside). Origin = arena centre on the ground.
"""
import bpy
import bmesh
import math
import os
import sys

import numpy as np
from mathutils import Vector

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT = os.path.abspath(argv[0] if argv else "lab_walls.glb")

R = 63.1            # panel face radius, at the portal's edge (recess stays inside the 64m plot edge)
BACK = R + 0.05     # dark backing that shows through the seams
SEGMENTS = 128      # panel columns (~3.1m wide)
WALK = 4.0          # walkway surface height
WHITE0, PANEL_TOP = 22.4, 99.0    # the white wall, above the dark bottom wall
B = PANEL_TOP                 # base of the gallery block (dark wall + observation windows), on top
G0, G1 = B + 10.6, B + 17.6   # observation gallery glass within the block
TOP = B + 20.4                # header beam + crown (119.4m; height cap for 8x8 plots is ~120.4m)
GAP = 0.05
COLUMNS = 32
DOOR_ANGLES = (0, 90, 180, 270)
DOOR_SEGS = 4       # door width in panel columns (~12.4m)
# The extraction doorway at the top of the wall, straight above the +X blast door (angle 180 here:
# the scene shows this model turned half a turn). Its sill is the top ring's deck (level 17,
# src/modules.ts levelY) and it is as tall as the doors below. blender/colliders.py leaves the same
# gap in the wall's collision; src/extraction.ts puts the room and its door leaves behind it.
TOP_DOOR_ANGLE = 180
TD0 = 4.0 + 17 * (22.4 - 4.0) / 3   # 108.27m
TD1 = TD0 + 8.8

bpy.ops.wm.read_factory_settings(use_empty=True)
col = bpy.context.scene.collection
rng = np.random.default_rng(11)
TAU = math.tau
TEXTURED = set()   # material names that need UVs

# ================================================================== textures
def smooth(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0, 1)
    return t * t * (3 - 2 * t)


def noise(h, w, octaves, tile_u=True):
    """Smooth value noise (sum of waves; integer U frequencies so it tiles horizontally)."""
    u = np.linspace(0, 1, w, endpoint=False)[None, :]
    v = np.linspace(0, 1, h, endpoint=False)[:, None]
    n = np.zeros((h, w))
    for f in octaves:
        for _ in range(4):
            fu = int(rng.integers(1, f + 1)) if tile_u else rng.uniform(0.5, f)
            fv = int(rng.integers(0, f + 1))
            n += np.sin(TAU * (fu * u + fv * v) + rng.uniform(0, TAU)) / f
    return (n - n.min()) / (n.max() - n.min() + 1e-9)


def save(name, rgb, non_color=False):
    h, w = rgb.shape[:2]
    rgba = np.concatenate([np.clip(rgb, 0, 1), np.ones((h, w, 1))], -1).astype(np.float32)
    img = bpy.data.images.new(name, w, h, alpha=False)
    img.pixels.foreach_set(rgba.ravel())
    img.filepath_raw = os.path.join(bpy.app.tempdir, name + ".png")
    img.file_format = "PNG"
    img.save()
    if non_color:
        img.colorspace_settings.name = "Non-Color"
    return img


def normal_from_height(h, strength):
    dy, dx = np.gradient(h)
    n = np.stack([-dx * strength, -dy * strength, np.ones_like(h)], -1)
    n /= np.linalg.norm(n, axis=-1, keepdims=True)
    return n * 0.5 + 0.5


S = 512
yy, xx = np.mgrid[0:S, 0:S].astype(float)
edge = np.minimum(np.minimum(xx, S - 1 - xx), np.minimum(yy, S - 1 - yy))
bevel = smooth(0, 14, edge)                       # 0 at the panel edge -> 1 on the face
bolts = np.zeros((S, S))
for cx in (26, S - 27):
    for cy in (26, S - 27):
        d = np.hypot(xx - cx, yy - cy)
        bolts = np.maximum(bolts, smooth(9, 5, d))
fine = noise(S, S, [8, 24, 64])
broad = noise(S, S, [1, 2, 4])
vgrime = (noise(S, S, [2, 3]) * 0.6 + noise(S, S, [40, 90]) * 0.4)   # streaky
dirt_low = (1 - yy / S) ** 2                     # dirt gathers toward the bottom of each panel

height = 0.9 * bevel + 0.35 * bolts + 0.015 * fine
PANEL_N = save("lab_panel_normal", normal_from_height(height, 6.0), non_color=True)

white = 0.79 + 0.035 * (broad - 0.5) + 0.02 * (fine - 0.5)
white = white * (0.72 + 0.28 * bevel) - 0.09 * vgrime * dirt_low - 0.25 * bolts
PANEL_WHITE = save("lab_panel_white", np.stack([white * 0.99, white * 1.0, white * 1.02], -1))

dark = 0.24 + 0.03 * (broad - 0.5) + 0.03 * (fine - 0.5)
dark = dark + 0.07 * (1 - bevel) * (fine > 0.55) - 0.04 * vgrime * dirt_low + 0.1 * bolts
PANEL_DARK = save("lab_panel_dark", np.stack([dark, dark * 1.03, dark * 1.08], -1))

# Hazard stripes (tile horizontally), worn
HU, HV = 512, 128
hy, hx = np.mgrid[0:HV, 0:HU].astype(float)
stripe = ((hx + hy) / 64.0) % 1.0 < 0.5
wear = smooth(0.55, 0.8, noise(HV, HU, [6, 20, 50]))
yel = np.array([0.82, 0.6, 0.05])
blk = np.array([0.05, 0.05, 0.05])
haz = np.where(stripe[..., None], yel, blk)
haz = haz * (1 - 0.6 * wear[..., None]) + 0.12 * wear[..., None]
HAZARD_T = save("lab_hazard", haz)

# Control room seen through the glass: lit back wall, ceiling light strip, racks and consoles
IU, IV = 512, 256
iy, ix = np.mgrid[0:IV, 0:IU].astype(float)
room = np.stack([0.28 + 0 * ix, 0.36 + 0 * ix, 0.4 + 0 * ix], -1) * (0.55 + 0.45 * (iy / IV))[..., None]
room[iy > IV * 0.88] = [0.95, 1.0, 1.0]                                  # ceiling light
for k in range(int(rng.integers(3, 6))):                                  # racks / cabinets
    x0 = rng.integers(0, IU - 80)
    w = rng.integers(40, 90)
    top = rng.integers(int(IV * 0.35), int(IV * 0.75))
    room[:top, x0:x0 + w] = [0.05, 0.06, 0.07]
    for led in range(int(rng.integers(3, 9))):                            # status LEDs
        ly = rng.integers(10, max(11, top - 10))
        lx = x0 + rng.integers(5, max(6, w - 5))
        room[ly:ly + 3, lx:lx + 4] = [0.2, 1.0, 0.4] if rng.random() < 0.7 else [1.0, 0.2, 0.1]
room[: int(IV * 0.22), :] *= 0.4                                          # console desks along the front
INTERIOR_T = save("lab_interior", room)

# ================================================================== materials
def mat_tex(name, albedo, normal=None, metallic=0.0, roughness=0.5, emissive=None, strength=1.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    p = nt.nodes["Principled BSDF"]
    t = nt.nodes.new("ShaderNodeTexImage")
    t.image = albedo
    nt.links.new(t.outputs["Color"], p.inputs["Base Color"])
    if emissive:
        nt.links.new(t.outputs["Color"], p.inputs["Emission Color"])
        p.inputs["Emission Strength"].default_value = strength
    if normal:
        tn = nt.nodes.new("ShaderNodeTexImage")
        tn.image = normal
        nm = nt.nodes.new("ShaderNodeNormalMap")
        nt.links.new(tn.outputs["Color"], nm.inputs["Color"])
        nt.links.new(nm.outputs["Normal"], p.inputs["Normal"])
    p.inputs["Metallic"].default_value = metallic
    p.inputs["Roughness"].default_value = roughness
    return m


def mat(name, color, metallic, roughness, emit=None, strength=0.0, alpha=1.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    p = m.node_tree.nodes["Principled BSDF"]
    p.inputs["Base Color"].default_value = (*color, 1)
    p.inputs["Metallic"].default_value = metallic
    p.inputs["Roughness"].default_value = roughness
    if emit:
        p.inputs["Emission Color"].default_value = (*emit, 1)
        p.inputs["Emission Strength"].default_value = strength
    if alpha < 1:
        p.inputs["Alpha"].default_value = alpha
        if hasattr(m, "surface_render_method"):
            m.surface_render_method = "BLENDED"
        else:
            m.blend_method = "BLEND"
    return m


M_WHITE = mat_tex("PanelWhite", PANEL_WHITE, PANEL_N, 0.05, 0.42)
# KitBash3D textures (1k copies made by blender/kitbash_textures.py): Metal Leaking Dirty on the
# dark panels and dark beams, Rough Steel on the columns and steel beams.
KB_DIR = os.path.join(os.path.dirname(OUT), "..", "textures", "kb")


def kb_img(name, channel):
    im = bpy.data.images.load(os.path.join(KB_DIR, f"{name}_{channel}.jpg"), check_existing=True)
    if channel != "basecolor":
        im.colorspace_settings.name = "Non-Color"
    return im


def kb_mat(mname, kb, metallic, normal=None):
    """KitBash basecolor + roughness, with its own normal map unless one is given."""
    m = mat_tex(mname, kb_img(kb, "basecolor"), normal or kb_img(kb, "normal"), metallic, 0.5)
    nt = m.node_tree
    r = nt.nodes.new("ShaderNodeTexImage")
    r.image = kb_img(kb, "roughness")
    nt.links.new(r.outputs["Color"], nt.nodes["Principled BSDF"].inputs["Roughness"])
    return m


# dark panels keep their bevelled-seam normal map, with the dirty metal as their surface
M_DARK = kb_mat("PanelDark", "dirty_metal", 0.6, normal=PANEL_N)
M_HAZARD = mat_tex("Hazard", HAZARD_T, None, 0.1, 0.6)
M_INTERIOR = mat_tex("ControlRoom", INTERIOR_T, None, 0.0, 0.9, emissive=True, strength=1.6)
TEXTURED.update({"PanelWhite", "PanelDark", "Hazard", "ControlRoom"})
M_SEAM = mat("Seam", (0.06, 0.065, 0.07), 0.3, 0.7)
M_STEEL = kb_mat("StructuralSteel", "rough_steel", 0.85)
M_GUN = kb_mat("DarkSteel", "dirty_metal", 0.8)
TEXTURED.update({"StructuralSteel", "DarkSteel"})
WORLD_UV = {"StructuralSteel", "DarkSteel"}  # mapped by position (they had no texture coordinates)
UV_TILE = 4.0  # metres per texture repeat
M_GLASS = mat("TintedGlass", (0.25, 0.4, 0.45), 0.6, 0.04, alpha=0.38)
M_LAMP = mat("LampLens", (0.95, 0.97, 1.0), 0.0, 0.2, emit=(0.95, 0.97, 1.0), strength=9.0)
M_RED = mat("WarningLight", (1.0, 0.1, 0.05), 0.0, 0.3, emit=(1.0, 0.08, 0.03), strength=10.0)
PIPE_MATS = [mat("PipeGas", (0.75, 0.55, 0.06), 0.4, 0.45),
             mat("PipeCoolant", (0.08, 0.25, 0.55), 0.4, 0.45),
             mat("PipeUtility", (0.5, 0.52, 0.54), 0.8, 0.35)]

# ================================================================== geometry helpers
root = bpy.data.objects.new("LabWalls", None)
col.objects.link(root)
STEP = TAU / SEGMENTS
BUILDERS = {}   # material -> bmesh


def bm_for(m):
    if m not in BUILDERS:
        bm = bmesh.new()
        if m.name in TEXTURED:
            bm.loops.layers.uv.new("UVMap")
        BUILDERS[m] = bm
    return BUILDERS[m]


def P(r, a, z):
    return (r * math.cos(a), r * math.sin(a), z)


def world_uvs(pts):
    """Box-project a face's texture coordinates from its position, so steel tiles evenly."""
    a, b, c = (Vector(p) for p in pts[:3])
    n = (b - a).cross(c - a)
    if n.length < 1e-9:
        return [(0, 0)] * len(pts)
    n.normalize()
    if abs(n.z) > 0.7:  # tops and undersides
        return [(p[0] / UV_TILE, p[1] / UV_TILE) for p in pts]
    t = Vector((-n.y, n.x, 0)).normalized()  # along the face, horizontally
    return [((p[0] * t.x + p[1] * t.y) / UV_TILE, p[2] / UV_TILE) for p in pts]


def face(m, pts, uvs=None):
    bm = bm_for(m)
    f = bm.faces.new([bm.verts.new(p) for p in pts])
    uvl = bm.loops.layers.uv.active
    if uvl is not None and m.name in WORLD_UV:
        uvs = world_uvs(pts)
    if uvl is not None:
        for loop, uv in zip(f.loops, uvs or [(0, 0), (0, 1), (1, 1), (1, 0)]):
            loop[uvl].uv = uv
    return f


def wall_quad(m, r, a0, a1, z0, z1, uv=(0, 0, 1, 1)):
    """Quad on the cylinder facing the centre."""
    u0, v0, u1, v1 = uv
    face(m, [P(r, a0, z0), P(r, a0, z1), P(r, a1, z1), P(r, a1, z0)], [(u0, v0), (u0, v1), (u1, v1), (u1, v0)])


def flat_ring(m, r0, r1, a0, a1, z, up=True):
    pts = [P(r0, a0, z), P(r1, a0, z), P(r1, a1, z), P(r0, a1, z)]
    face(m, pts if up else pts[::-1])


def radial_box(m, a, half_w, r_out, r_in, z0, z1):
    """Box standing against the wall at angle a: from r_out (wall side) in to r_in."""
    c, s = math.cos(a), math.sin(a)
    tx, ty = -s * half_w, c * half_w
    def q(r, side, z):
        return (c * r + side * tx, s * r + side * ty, z)
    v = {}
    for r in (r_out, r_in):
        for side in (-1, 1):
            for z in (z0, z1):
                v[(r, side, z)] = q(r, side, z)
    # front (facing centre), two sides, top, bottom
    face(m, [v[(r_in, -1, z0)], v[(r_in, 1, z0)], v[(r_in, 1, z1)], v[(r_in, -1, z1)]][::-1])
    face(m, [v[(r_out, -1, z0)], v[(r_in, -1, z0)], v[(r_in, -1, z1)], v[(r_out, -1, z1)]][::-1])
    face(m, [v[(r_in, 1, z0)], v[(r_out, 1, z0)], v[(r_out, 1, z1)], v[(r_in, 1, z1)]][::-1])
    face(m, [v[(r_out, -1, z1)], v[(r_in, -1, z1)], v[(r_in, 1, z1)], v[(r_out, 1, z1)]][::-1])
    face(m, [v[(r_out, -1, z0)], v[(r_out, 1, z0)], v[(r_in, 1, z0)], v[(r_in, -1, z0)]][::-1])


def ring_beam(m, depth, z0, z1, segs=SEGMENTS, skip=lambda i: False):
    """Beam running round the wall, protruding `depth` toward the centre."""
    st = TAU / segs
    for i in range(segs):
        if skip(i):
            continue
        a0, a1 = i * st, (i + 1) * st
        wall_quad(m, R - depth, a0, a1, z0, z1)
        flat_ring(m, R - depth, R, a0, a1, z1, up=True)
        flat_ring(m, R - depth, R, a0, a1, z0, up=False)


def pipe(m, standoff, z, radius, sides=6, segs=96, skip=lambda a: False):
    st = TAU / segs
    rc = R - standoff
    for i in range(segs):
        a0, a1 = i * st, (i + 1) * st
        if skip((a0 + a1) / 2):
            continue
        for k in range(sides):
            b0, b1 = TAU * k / sides, TAU * (k + 1) / sides
            pts = []
            for a, b in ((a0, b0), (a1, b0), (a1, b1), (a0, b1)):
                rr = rc + radius * math.cos(b)
                pts.append(P(rr, a, z + radius * math.sin(b)))
            face(m, pts)


def in_door(a):
    for d in DOOR_ANGLES:
        diff = (math.degrees(a) - d + 180) % 360 - 180
        if abs(diff) < DOOR_SEGS * 360 / SEGMENTS / 2:
            return True
    return False


def seg_in_door(i):
    return in_door((i + 0.5) * STEP)


def seg_in_top_door(i):
    diff = (math.degrees((i + 0.5) * STEP) - TOP_DOOR_ANGLE + 180) % 360 - 180
    return abs(diff) < DOOR_SEGS * 360 / SEGMENTS / 2


# ================================================================== build the wall
# The gallery block (dark wall + observation gallery) originally stood on the walkway (4-22.4m).
# It now sits unchanged on top of the white wall, starting at B; a plain dark wall fills 4-22.4m.
# Dark backing shows through the seams; it's left out of the recessed windows.
for i in range(SEGMENTS):
    if seg_in_top_door(i):   # the extraction doorway is open: backing below its sill and above its head only
        wall_quad(M_SEAM, BACK, i * STEP, (i + 1) * STEP, WALK, TD0)
        wall_quad(M_SEAM, BACK, i * STEP, (i + 1) * STEP, TD1, TOP)
        continue
    wall_quad(M_SEAM, BACK, i * STEP, (i + 1) * STEP, WALK, G0)
    wall_quad(M_SEAM, BACK, i * STEP, (i + 1) * STEP, G1, TOP)

ga = GAP / 2 / R
# --- gallery block, part 1: hazard skirting + dark industrial panels
for i in range(SEGMENTS):
    a0, a1 = i * STEP, (i + 1) * STEP
    wall_quad(M_HAZARD, R - 0.01, a0, a1, B, B + 0.7, uv=(i % 8 / 8, 0, (i % 8 + 1) / 8, 1))
    if i % 2 == 0:  # two panels per face; the texture draws the seam
        for z0, z1 in ((B + 0.7, B + 5.3), (B + 5.3, B + 9.6)):
            if seg_in_top_door(i) and z1 > TD0:   # stops at the extraction doorway's sill
                v1 = (TD0 - z0) / (z1 - z0)
                wall_quad(M_DARK, R, a0 + ga, a1 + STEP - ga, z0 + GAP / 2, TD0, uv=(0, 0, 2, v1))
                continue
            wall_quad(M_DARK, R, a0 + ga, a1 + STEP - ga, z0 + GAP / 2, z1 - GAP / 2, uv=(0, 0, 2, 1))

# blast doors: recessed slab, hazard band, steel frame, warning light.
# They stand on the beam just above the bottom dark wall, at the base of the white wall.
D = WHITE0
DOOR_TOP = D + 9.6
for d in DOOR_ANGLES:
    c = math.radians(d)
    hw = DOOR_SEGS * STEP / 2
    a0, a1 = c - hw, c + hw
    wall_quad(M_DARK, R + 0.03, a0, a1, D, D + 8.8)                       # door slab
    wall_quad(M_HAZARD, R + 0.02, a0, a1, D + 3.6, D + 4.6, uv=(0, 0, 4, 1))   # hazard band across it
    wall_quad(M_SEAM, R + 0.015, c - 0.0006, c + 0.0006, D, D + 8.8)      # centre split between the leaves
    for side in (-1, 1):
        radial_box(M_STEEL, c + side * (hw + 0.004), 0.45, R, R - 0.7, D, DOOR_TOP)
    radial_box(M_STEEL, c, hw * R + 0.9, R, R - 0.7, D + 8.8, DOOR_TOP)   # header
    radial_box(M_RED, c, 0.6, R - 0.7, R - 0.95, D + 8.95, D + 9.45)      # warning light

# the extraction doorway: the same steel frame as the doors below, with no slab (its leaves are
# separate models that slide open), and a sill plate across the gap down to the top ring's deck
c = math.radians(TOP_DOOR_ANGLE)
hw = DOOR_SEGS * STEP / 2
for side in (-1, 1):
    radial_box(M_STEEL, c + side * (hw + 0.004), 0.45, R, R - 0.7, TD0, TD1 + 0.8)
radial_box(M_STEEL, c, hw * R + 0.9, R, R - 0.7, TD1, TD1 + 0.8)            # header
radial_box(M_GUN, c, hw * R, R + 0.35, R - 0.3, TD0 - 0.12, TD0)          # sill plate

# service pipes in the top dark wall, colour coded
for (z, rad, standoff), m in zip(((B + 3.0, 0.24, 0.45), (B + 3.65, 0.17, 0.4), (B + 4.15, 0.15, 0.38)), PIPE_MATS):
    pipe(m, standoff, z, rad)

# --- gallery block, part 2: recessed control rooms behind tinted glass
for i in range(SEGMENTS):
    if seg_in_top_door(i):
        continue   # the extraction doorway
    a0, a1 = i * STEP, (i + 1) * STEP
    wall_quad(M_INTERIOR, R + 0.8, a0, a1, G0, G1, uv=((i % 6) / 6, 0, (i % 6 + 1) / 6, 1))
    wall_quad(M_GLASS, R + 0.35, a0, a1, G0, G1)
    flat_ring(M_GUN, R, R + 0.8, a0, a1, G0, up=True)                     # sill
    flat_ring(M_GUN, R, R + 0.8, a0, a1, G1, up=False)                    # head
    radial_box(M_GUN, a0, 0.09, R + 0.8, R - 0.05, G0, G1)                 # mullion

# --- lower dark wall (4-21.6m): hazard skirting + four courses of dark industrial panels
LOW_ROWS = [WALK + 0.7 + (WHITE0 - 0.8 - WALK - 0.7) * k / 4 for k in range(5)]
for i in range(0, SEGMENTS, 2):
    a0, a1 = i * STEP, (i + 2) * STEP
    for k in (0, 1):
        j = i + k
        wall_quad(M_HAZARD, R - 0.01, j * STEP, (j + 1) * STEP, WALK, WALK + 0.7,
                  uv=(j % 8 / 8, 0, (j % 8 + 1) / 8, 1))
    for z0, z1 in zip(LOW_ROWS, LOW_ROWS[1:]):
        wall_quad(M_DARK, R, a0 + ga, a1 - ga, z0 + GAP / 2, z1 - GAP / 2, uv=(0, 0, 2, 1))

# --- white wall: off-white composite panels between the lower dark wall and the gallery block
z = WHITE0
row = 0
while z < PANEL_TOP:
    h = 4.0 if row % 3 else 2.6           # a slimmer row every third course breaks up the grid
    z1 = min(z + h, PANEL_TOP)
    for i in range(0, SEGMENTS, 2):      # two panels per face; the texture draws the middle seam
        a0, a1 = i * STEP, (i + 2) * STEP
        zb = z
        if seg_in_door(i) and z < DOOR_TOP:   # keep the door openings clear
            if z1 <= DOOR_TOP:
                continue
            zb = DOOR_TOP
        v0 = (zb - z) / (z1 - z)
        wall_quad(M_WHITE, R, a0 + ga, a1 - ga, zb + GAP / 2, z1 - GAP / 2, uv=(0, v0, 2, 1))
    z, row = z1, row + 1

# --- structure: ring beams, columns with lamp housings, crown
ring_beam(M_GUN, 0.6, WHITE0 - 0.8, WHITE0)   # beam between the lower dark wall and the white wall
WHITE_BEAMS = [WHITE0 + (PANEL_TOP - WHITE0) * k / 3 for k in (1, 2)]   # ~48m and ~73.5m
for zb in WHITE_BEAMS:  # ring beams splitting the white wall into three equal sections
    ring_beam(M_STEEL, 0.45, zb - 0.4, zb + 0.4, segs=96)
ring_beam(M_GUN, 0.7, B - 0.8, B)             # ledge the gallery block stands on
ring_beam(M_GUN, 0.7, B + 9.6, G0, skip=seg_in_top_door)            # dark wall cap / gallery sill
ring_beam(M_GUN, 0.6, G1, G1 + 0.8, skip=seg_in_top_door)           # gallery header
ring_beam(M_GUN, 1.0, G1 + 0.8, TOP, segs=96) # crown
for k in range(COLUMNS):
    a = (k + 0.5) * TAU / COLUMNS
    radial_box(M_STEEL, a, 0.55, R, R - 0.85, WALK, G1 + 0.8)              # column
    radial_box(M_GUN, a, 0.75, R, R - 1.0, WALK, WALK + 1.2)               # base plinth
    for zl in [WHITE0 + (PANEL_TOP - WHITE0) * (k + 0.5) / 3 - 0.55 for k in range(3)]:  # mid-section
        radial_box(M_GUN, a, 0.45, R - 0.85, R - 1.4, zl, zl + 1.1)        # lamp housing
        radial_box(M_LAMP, a, 0.32, R - 1.4, R - 1.45, zl + 0.15, zl + 0.95)  # lens

# ================================================================== objects
for m, bm in BUILDERS.items():
    me = bpy.data.meshes.new(f"Wall_{m.name}")
    bm.to_mesh(me)
    bm.free()
    me.materials.append(m)
    ob = bpy.data.objects.new(f"Wall_{m.name}", me)
    col.objects.link(ob)
    ob.parent = root

os.makedirs(os.path.dirname(OUT), exist_ok=True)
bpy.ops.object.select_all(action="DESELECT")
for ob in col.all_objects:
    ob.select_set(True)
bpy.ops.export_scene.gltf(
    filepath=OUT, export_format="GLB", use_selection=True, export_yup=True,
    export_texcoords=True, export_tangents=True, export_cameras=False, export_lights=False,
    export_animations=False, export_image_format="JPEG",
)
tris = sum(sum(len(p.vertices) - 2 for p in o.data.polygons) for o in col.all_objects if o.type == "MESH")
print(f"WALLS_STATS triangles={tris} bytes={os.path.getsize(OUT)} meshes={len(BUILDERS)}")
