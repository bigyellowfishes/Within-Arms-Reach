"""Curved modular structures that hug the lab wall: walkways, platforms, stairs, ladders, lifts,
plus the fixed ring catwalk at the blast gates.

Run (from the scene folder):
  blender --background --factory-startup --python blender/modules.py -- assets/models/modules [preview_dir]

THE GRID (keep in sync with src/modules.ts)
  The wall is split into BAYS bays of BAY_DEG degrees. Levels are LEVEL_H apart starting at the
  outer walkway (LEVEL0 = 4m); level 3 is the ring catwalk at the gate sill (22.4m).
  Two radial bands:
    deck band   R_DECK..R_BACK (against the wall)  -> walkways, ring catwalk
    front band  R_FRONT..R_DECK (in front of it)   -> stairs, ladders, lifts
    platform    spans both bands
  A connector in bay b at level L links the deck at (b, L) to the deck at (b, L+1).

MODULE FILES (origin = the arena centre at the module's floor level; each module is modelled in
its true place on the curve for the bay centred on angle 0, spanning -BAY/2..+BAY/2. The scene puts
it in another bay by rotating it about the arena centre, so it always stays concentric with the
wall whichever way the engine turns imported models):
  mod_walkway.glb, mod_platform.glb, mod_stairs_a.glb, mod_stairs_b.glb (mirror), mod_ladder.glb (walk-up),
  mod_lift_frame_1/2/3.glb (lift shafts spanning 1-3 levels), mod_lift_car.glb (moved in code)
  ring_catwalk.glb (origin = arena centre on the ground; static)
Meshes named *_collider are invisible colliders (used for the smooth stair ramps).
"""
import bpy
import bmesh
import math
import os
import sys

import numpy as np
from mathutils import Vector

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT_DIR = os.path.abspath(argv[0] if argv else "modules")
PREVIEW_DIR = os.path.abspath(argv[1]) if len(argv) > 1 else None

BAYS = 40                             # ~9m per bay at the deck
BAY = math.tau / BAYS                 # 5.625 degrees
LEVEL0 = 4.0
LEVEL_H = (22.4 - LEVEL0) / 3         # 6.133m: level 3 lands on the gate sill
R_BACK = 62.1                         # just in front of the wall columns (wall at 63.1)
R_DECK = 57.1                         # front edge of the deck band
R_FRONT = 53.1                        # front edge of the connector band (over the portal)
DECK_T = 0.45
RING_LEVEL = 3

bpy.ops.wm.read_factory_settings(use_empty=True)
col = bpy.context.scene.collection
rng = np.random.default_rng(5)


# ================================================================== textures & materials
def smooth(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0, 1)
    return t * t * (3 - 2 * t)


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


S = 256
yy, xx = np.mgrid[0:S, 0:S].astype(float)
bars = (np.abs(((xx / S * 8) % 1) - 0.5) < 0.32).astype(float)            # load bars
cross = (np.abs(((yy / S * 2) % 1) - 0.5) < 0.06).astype(float)           # cross bars
height = np.maximum(bars * smooth(0, 3, np.minimum((xx / S * 8 % 1) * S / 8, (1 - xx / S * 8 % 1) * S / 8)), cross * 0.8)
noise = rng.random((S, S)) * 0.04
dy, dx = np.gradient(height)
n = np.stack([-dx * 3, -dy * 3, np.ones_like(height)], -1)
n /= np.linalg.norm(n, axis=-1, keepdims=True)
GRATE_N = save("grate_normal", n * 0.5 + 0.5, non_color=True)
g = 0.05 + 0.3 * height + noise
GRATE_A = save("grate_albedo", np.stack([g, g * 1.02, g * 1.06], -1))


def mat(name, color, metallic, roughness, albedo=None, normal=None, emit=None, strength=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    p = nt.nodes["Principled BSDF"]
    p.inputs["Base Color"].default_value = (*color, 1)
    p.inputs["Metallic"].default_value = metallic
    p.inputs["Roughness"].default_value = roughness
    if albedo:
        t = nt.nodes.new("ShaderNodeTexImage")
        t.image = albedo
        nt.links.new(t.outputs["Color"], p.inputs["Base Color"])
    if normal:
        tn = nt.nodes.new("ShaderNodeTexImage")
        tn.image = normal
        nm = nt.nodes.new("ShaderNodeNormalMap")
        nt.links.new(tn.outputs["Color"], nm.inputs["Color"])
        nt.links.new(nm.outputs["Normal"], p.inputs["Normal"])
    if emit:
        p.inputs["Emission Color"].default_value = (*emit, 1)
        p.inputs["Emission Strength"].default_value = strength
    return m


M_GRATE = mat("Grating", (1, 1, 1), 0.85, 0.5, albedo=GRATE_A, normal=GRATE_N)
M_STEEL = mat("Steel", (0.2, 0.21, 0.23), 0.85, 0.4)
M_LIGHT_STEEL = mat("LightSteel", (0.5, 0.52, 0.55), 0.85, 0.35)
M_HAZARD = mat("HazardYellow", (0.85, 0.62, 0.05), 0.2, 0.55)
M_RAIL = mat("Rail", (0.75, 0.55, 0.06), 0.4, 0.45)
M_LAMP = mat("LiftLamp", (1.0, 0.6, 0.1), 0.0, 0.3, emit=(1.0, 0.55, 0.05), strength=6.0)
TEXTURED = {"Grating"}


# ================================================================== geometry builder
class Builder:
    """Collects closed shapes per material; points are given in arena polar coords (r, a, z)
    and converted to the module's local frame (origin at radius `origin_r`, angle 0)."""

    def __init__(self, origin_r):
        self.origin_r = origin_r
        self.bms = {}

    def P(self, r, a, z):
        return (r * math.cos(a) - self.origin_r, r * math.sin(a), z)

    def bm(self, m):
        if m not in self.bms:
            b = bmesh.new()
            if m.name in TEXTURED:
                b.loops.layers.uv.new("UVMap")
            self.bms[m] = b
        return self.bms[m]

    def box8(self, m, v, uvs_top=None):
        """Closed box from 8 corner points: v[0..3] bottom ring, v[4..7] top ring (same order)."""
        b = self.bm(m)
        vs = [b.verts.new(p) for p in v]
        faces = [(0, 1, 2, 3), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
        uvl = b.loops.layers.uv.active
        for k, f in enumerate(faces):
            face = b.faces.new([vs[i] for i in f])
            if uvl is not None:
                for loop in face.loops:
                    co = loop.vert.co
                    loop[uvl].uv = (co.y * 0.5, co.x * 0.5) if k < 2 else (co.y * 0.5 + co.x * 0.5, co.z * 0.5)

    def arc_slab(self, m, r0, r1, a0, a1, z0, z1, segs=None, z_end=None):
        """Curved slab between radii and angles; z_end=(z0b, z1b) tilts it along the arc."""
        segs = segs or max(1, int(abs(a1 - a0) / math.radians(1.0)))
        for i in range(segs):
            t0, t1 = i / segs, (i + 1) / segs
            b0, b1 = a0 + (a1 - a0) * t0, a0 + (a1 - a0) * t1
            if z_end:
                zl0 = z0 + (z_end[0] - z0) * t0, z1 + (z_end[1] - z1) * t0
                zl1 = z0 + (z_end[0] - z0) * t1, z1 + (z_end[1] - z1) * t1
            else:
                zl0 = zl1 = (z0, z1)
            v = [self.P(r0, b0, zl0[0]), self.P(r1, b0, zl0[0]), self.P(r1, b1, zl1[0]), self.P(r0, b1, zl1[0]),
                 self.P(r0, b0, zl0[1]), self.P(r1, b0, zl0[1]), self.P(r1, b1, zl1[1]), self.P(r0, b1, zl1[1])]
            self.box8(m, v)

    def bar(self, m, p0, p1, t):
        """Square bar of thickness t between two local points."""
        p0, p1 = Vector(p0), Vector(p1)
        d = (p1 - p0).normalized()
        up = Vector((0, 0, 1)) if abs(d.z) < 0.95 else Vector((1, 0, 0))
        s1 = d.cross(up).normalized() * (t / 2)
        s2 = d.cross(s1).normalized() * (t / 2)
        ring = [s1 + s2, s1 - s2, -s1 - s2, -s1 + s2]
        self.box8(m, [tuple(p0 + o) for o in ring] + [tuple(p1 + o) for o in ring])

    def post(self, m, r, a, z0, z1, t=0.08):
        self.bar(m, self.P(r, a, z0), self.P(r, a, z1), t)

    def finish(self, name, root):
        for m, b in self.bms.items():
            bmesh.ops.recalc_face_normals(b, faces=b.faces)
            me = bpy.data.meshes.new(f"{name}_{m.name}")
            b.to_mesh(me)
            b.free()
            me.materials.append(m)
            ob = bpy.data.objects.new(f"{name}_{m.name}", me)
            col.objects.link(ob)
            ob.parent = root
        self.bms = {}


def collider(name, root, build):
    """Invisible collider mesh (name ends in _collider)."""
    bld = Builder(0.0)
    tmp = bpy.data.materials.new("ColliderTmp")
    build(bld, tmp)
    b = bld.bms[tmp]
    bmesh.ops.recalc_face_normals(b, faces=b.faces)
    me = bpy.data.meshes.new(name + "_collider")
    b.to_mesh(me)
    b.free()
    ob = bpy.data.objects.new(name + "_collider", me)
    col.objects.link(ob)
    ob.parent = root


def new_root(name):
    root = bpy.data.objects.new(name, None)
    col.objects.link(root)
    return root


def export(root, filename):
    os.makedirs(OUT_DIR, exist_ok=True)
    path = os.path.join(OUT_DIR, filename)
    bpy.ops.object.select_all(action="DESELECT")
    for ob in [root] + list(root.children_recursive):
        ob.select_set(True)
    bpy.ops.export_scene.gltf(
        filepath=path, export_format="GLB", use_selection=True, export_yup=True,
        export_texcoords=True, export_tangents=True, export_cameras=False, export_lights=False,
        export_animations=False, export_image_format="JPEG",
    )
    tris = sum(sum(len(p.vertices) - 2 for p in o.data.polygons) for o in root.children_recursive if o.type == "MESH")
    print(f"MODULE {filename}: triangles={tris} bytes={os.path.getsize(path)}")


# ================================================================== pieces
HB = BAY / 2


def deck(bld, r0, r1, a0=-HB, a1=HB, kerb=True, brackets=True):
    """Grated deck slab (top at z=0) with a hazard kerb on its front edge and wall brackets."""
    bld.arc_slab(M_GRATE, r0, r1, a0, a1, -DECK_T, 0.0)
    bld.arc_slab(M_STEEL, r0, r0 + 0.12, a0, a1, -DECK_T - 0.1, -DECK_T)            # front edge beam
    if kerb:
        bld.arc_slab(M_HAZARD, r0, r0 + 0.14, a0, a1, 0.0, 0.12)
    if brackets:
        span = a1 - a0
        for f in (0.22, 0.78):
            a = a0 + span * f
            bld.bar(M_STEEL, bld.P(r0 + 0.4, a, -DECK_T), bld.P(R_BACK - 0.05, a, -DECK_T - 3.2), 0.16)
            bld.bar(M_STEEL, bld.P(R_BACK - 0.3, a, -DECK_T), bld.P(R_BACK - 0.3, a, -DECK_T - 3.4), 0.18)
            bld.arc_slab(M_LIGHT_STEEL, R_BACK - 0.12, R_BACK, a - 0.004, a + 0.004, -DECK_T - 3.8, -DECK_T - 2.9, segs=1)


def build_walkway():
    root = new_root("Walkway")
    bld = Builder(0.0)
    deck(bld, R_DECK, R_BACK)
    bld.finish("Walkway", root)
    export(root, "mod_walkway.glb")


def build_platform():
    root = new_root("Platform")
    bld = Builder(0.0)
    deck(bld, R_FRONT, R_BACK)
    for f in (0.2, 0.8):  # extra long struts for the deep platform
        a = -HB + BAY * f
        bld.bar(M_STEEL, bld.P(R_FRONT + 0.4, a, -DECK_T), bld.P(R_BACK - 0.05, a, -DECK_T - 5.5), 0.2)
    # corner guard posts on the front corners
    for a in (-HB + 0.003, HB - 0.003):
        bld.post(M_RAIL, R_FRONT + 0.15, a, 0.0, 1.1, 0.1)
    bld.finish("Platform", root)
    export(root, "mod_platform.glb")


def build_stairs(sign, filename):
    """Stair flight in the front band, rising one level across the bay (sign picks the direction)."""
    root = new_root("Stairs")
    bld = Builder(0.0)
    steps = 18
    r0, r1 = R_FRONT + 0.4, R_DECK - 0.2
    a_start, a_end = -HB * sign, HB * sign
    rise = LEVEL_H / steps
    for i in range(steps):
        b0 = a_start + (a_end - a_start) * i / steps
        b1 = a_start + (a_end - a_start) * (i + 1) / steps
        z = rise * (i + 1)
        lo, hi = (b0, b1) if b0 < b1 else (b1, b0)
        bld.arc_slab(M_GRATE, r0, r1, lo, hi, z - 0.1, z, segs=1)
    # stringers following the curve
    for r in (r0 - 0.05, r1 + 0.05):
        pts = [(a_start + (a_end - a_start) * k / 6, LEVEL_H * k / 6) for k in range(7)]
        for (aa, za), (ab, zb) in zip(pts, pts[1:]):
            bld.bar(M_STEEL, bld.P(r, aa, za - 0.35), bld.P(r, ab, zb - 0.35), 0.22)
    # handrail on the open (inner) side
    rail_pts = [(a_start + (a_end - a_start) * k / 6, LEVEL_H * k / 6) for k in range(7)]
    for aa, za in rail_pts:
        bld.post(M_RAIL, r0 - 0.05, aa, za, za + 1.05, 0.07)
    for (aa, za), (ab, zb) in zip(rail_pts, rail_pts[1:]):
        bld.bar(M_RAIL, bld.P(r0 - 0.05, aa, za + 1.05), bld.P(r0 - 0.05, ab, zb + 1.05), 0.07)
        bld.bar(M_RAIL, bld.P(r0 - 0.05, aa, za + 0.55), bld.P(r0 - 0.05, ab, zb + 0.55), 0.05)
    # landing feet at the bottom and a small top lip
    bld.arc_slab(M_HAZARD, r0, r1, min(a_start, a_start + 0.002 * sign), max(a_start, a_start + 0.002 * sign), 0.0, 0.05, segs=1)
    bld.finish("Stairs", root)

    def ramp(b, m):  # smooth invisible ramp so players walk up instead of hopping each step
        lo, hi = (a_start, a_end) if a_start < a_end else (a_end, a_start)
        z_lo = (0.0, 0.12) if a_start < a_end else (LEVEL_H, LEVEL_H + 0.12)
        z_hi = (LEVEL_H, LEVEL_H + 0.12) if a_start < a_end else (0.0, 0.12)
        b.arc_slab(m, r0, r1, lo, hi, z_lo[0] - 0.1, z_lo[1], segs=12, z_end=(z_hi[0] - 0.1, z_hi[1]))
    collider("StairsRamp", root, ramp)
    export(root, filename)


def build_ladder():
    root = new_root("Ladder")
    bld = Builder(0.0)
    r = R_DECK - 0.35
    top = LEVEL_H + 1.1
    w = 0.42 / R_DECK   # half width as an angle
    for a in (-w, w):
        bld.post(M_RAIL, r, a, 0.0, top, 0.07)
    z = 0.3
    while z < top - 0.2:
        bld.bar(M_RAIL, bld.P(r, -w, z), bld.P(r, w, z), 0.045)
        z += 0.3
    # no safety cage: players walk straight up the rungs
    # wall brackets tying the ladder back to the deck edge
    for zz in (1.0, LEVEL_H - 1.0):
        for a in (-w, w):
            bld.bar(M_STEEL, bld.P(r, a, zz), bld.P(R_DECK + 0.1, a, zz), 0.06)
    bld.finish("Ladder", root)
    export(root, "mod_ladder.glb")


LIFT_HALF = 1.75 / R_DECK * 1.0   # angular half-width of the lift shaft (~3.5m wide)
LIFT_R0, LIFT_R1 = R_FRONT + 0.2, R_DECK - 0.3


LIFT_SPANS = (1, 2, 3)   # a lift links its level to the level 1, 2 or 3 above (stops only at the ends)


def build_lift():
    for span in LIFT_SPANS:
        build_lift_frame(span)
    build_lift_car()


def build_lift_frame(span):
    root = new_root(f"LiftFrame{span}")
    bld = Builder(0.0)
    top = span * LEVEL_H + 2.6
    for r in (LIFT_R0, LIFT_R1):
        for a in (-LIFT_HALF, LIFT_HALF):
            bld.post(M_LIGHT_STEEL, r, a, -0.3, top, 0.22)
    # ring frames at the top and between each level
    for z in [top - 0.15] + [LEVEL_H * k for k in range(1, span)]:
        bld.bar(M_LIGHT_STEEL, bld.P(LIFT_R0, -LIFT_HALF, z), bld.P(LIFT_R0, LIFT_HALF, z), 0.2)
        bld.bar(M_LIGHT_STEEL, bld.P(LIFT_R1, -LIFT_HALF, z), bld.P(LIFT_R1, LIFT_HALF, z), 0.2)
        bld.bar(M_LIGHT_STEEL, bld.P(LIFT_R0, -LIFT_HALF, z), bld.P(LIFT_R1, -LIFT_HALF, z), 0.2)
        bld.bar(M_LIGHT_STEEL, bld.P(LIFT_R0, LIFT_HALF, z), bld.P(LIFT_R1, LIFT_HALF, z), 0.2)
    # X bracing on the two sides and the inner face, one bay per level
    for k in range(span):
        z0 = k * LEVEL_H + 0.2
        z1 = (k + 1) * LEVEL_H - 0.2 if k < span - 1 else top - 0.4
        for a in (-LIFT_HALF, LIFT_HALF):
            bld.bar(M_STEEL, bld.P(LIFT_R0, a, z0), bld.P(LIFT_R1, a, z1), 0.08)
            bld.bar(M_STEEL, bld.P(LIFT_R1, a, z0), bld.P(LIFT_R0, a, z1), 0.08)
        bld.bar(M_STEEL, bld.P(LIFT_R0, -LIFT_HALF, z0), bld.P(LIFT_R0, LIFT_HALF, z1), 0.08)
        bld.bar(M_STEEL, bld.P(LIFT_R0, LIFT_HALF, z0), bld.P(LIFT_R0, -LIFT_HALF, z1), 0.08)
    # winch housing and warning lamp on top
    bld.arc_slab(M_STEEL, LIFT_R0 + 0.4, LIFT_R1 - 0.4, -LIFT_HALF * 0.5, LIFT_HALF * 0.5, top, top + 0.7, segs=1)
    bld.arc_slab(M_LAMP, LIFT_R0 + 0.9, LIFT_R0 + 1.3, -0.003, 0.003, top + 0.7, top + 1.0, segs=1)
    bld.finish(f"LiftFrame{span}", root)
    export(root, f"mod_lift_frame_{span}.glb")


def build_lift_car():
    root = new_root("LiftCar")
    bld = Builder(0.0)
    m = LIFT_HALF * 0.9
    r0, r1 = LIFT_R0 + 0.15, LIFT_R1 - 0.05
    bld.arc_slab(M_GRATE, r0, r1, -m, m, -0.25, 0.0, segs=2)
    bld.arc_slab(M_HAZARD, r0, r1, -m, -m + 0.004, 0.0, 0.06, segs=1)
    bld.arc_slab(M_HAZARD, r0, r1, m - 0.004, m, 0.0, 0.06, segs=1)
    # guard rails on the inner side and both ends; the wall side stays open to the decks
    for a in (-m, m):
        bld.post(M_RAIL, r0, a, 0.0, 1.1, 0.07)
        bld.post(M_RAIL, r1, a, 0.0, 1.1, 0.07)
        bld.bar(M_RAIL, bld.P(r0, a, 1.1), bld.P(r1, a, 1.1), 0.06)
        bld.bar(M_RAIL, bld.P(r0, a, 0.55), bld.P(r1, a, 0.55), 0.05)
    bld.bar(M_RAIL, bld.P(r0, -m, 1.1), bld.P(r0, m, 1.1), 0.06)
    bld.bar(M_RAIL, bld.P(r0, -m, 0.55), bld.P(r0, m, 0.55), 0.05)
    bld.finish("LiftCar", root)
    export(root, "mod_lift_car.glb")


def build_ring():
    """The one fixed piece: a continuous deck ring at the gate sill (level 3), all the way round."""
    root = new_root("RingCatwalk")
    bld = Builder(0.0)
    z = LEVEL0 + RING_LEVEL * LEVEL_H
    for b in range(BAYS):
        a0 = b * BAY
        sub = Builder(0.0)
        sub.bms = bld.bms
        # reuse the deck piece, shifted up to the ring height
        def Pz(r, a, zz, _a0=a0 + HB):
            return (r * math.cos(a + _a0), r * math.sin(a + _a0), zz + z)
        sub.P = Pz
        deck(sub, R_DECK, R_BACK)
    bld.finish("RingCatwalk", root)
    export(root, "ring_catwalk.glb")


build_walkway()
build_platform()
build_stairs(1, "mod_stairs_a.glb")
build_stairs(-1, "mod_stairs_b.glb")
build_ladder()
build_lift()
build_ring()

# ================================================================== preview: a sample cluster of modules
if PREVIEW_DIR:
    os.makedirs(PREVIEW_DIR, exist_ok=True)
    for ob in list(bpy.data.objects):
        bpy.data.objects.remove(ob)

    def place(fname, bay, level):
        before = set(bpy.data.objects)
        bpy.ops.import_scene.gltf(filepath=os.path.join(OUT_DIR, fname))
        th = (bay + 0.5) * BAY
        for o in set(bpy.data.objects) - before:
            if o.parent is None:
                o.location = (0, 0, LEVEL0 + level * LEVEL_H)   # rotate about the arena centre
                o.rotation_euler = (0, 0, th)
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=os.path.join(OUT_DIR, "ring_catwalk.glb"))
    for fname, bay, level in [("mod_stairs_a.glb", 0, 3), ("mod_walkway.glb", 0, 4), ("mod_walkway.glb", 1, 4),
                              ("mod_ladder.glb", 1, 4), ("mod_walkway.glb", 1, 5), ("mod_lift_frame_2.glb", 2, 3),
                              ("mod_lift_car.glb", 2, 1), ("mod_walkway.glb", 2, 4), ("mod_stairs_b.glb", 3, 3),
                              ("mod_platform.glb", 3, 4), ("mod_walkway.glb", 2, 2), ("mod_ladder.glb", 2, 4),
                              ("mod_walkway.glb", 2, 5)]:
        place(fname, bay, level)
    # wall + floor stand-ins
    bpy.ops.mesh.primitive_cylinder_add(vertices=192, radius=63.6, depth=80, location=(0, 0, 40))
    wall = bpy.context.active_object
    wm = bpy.data.materials.new("Wall"); wm.use_nodes = True
    wm.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.75, 0.77, 0.8, 1)
    wall.data.materials.append(wm)
    bpy.ops.mesh.primitive_cylinder_add(vertices=192, radius=31.8, depth=4, location=(0, 0, 2))
    fl = bpy.context.active_object
    fm = bpy.data.materials.new("Floor"); fm.use_nodes = True
    fm.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.12, 0.13, 0.14, 1)
    fl.data.materials.append(fm)
    sc = bpy.context.scene
    sun = bpy.data.objects.new("Sun", bpy.data.lights.new("Sun", "SUN")); sun.data.energy = 3
    col.objects.link(sun); sun.rotation_euler = (math.radians(55), 0, math.radians(200))
    w = bpy.data.worlds.new("W"); w.use_nodes = True
    w.node_tree.nodes["Background"].inputs["Color"].default_value = (0.25, 0.27, 0.3, 1); sc.world = w
    sc.render.engine = "BLENDER_EEVEE"
    sc.render.resolution_x, sc.render.resolution_y = 1400, 900
    cam = bpy.data.objects.new("C", bpy.data.cameras.new("C")); cam.data.lens = 24
    col.objects.link(cam); sc.camera = cam
    th = 2.0 * BAY
    for name, (rr, aa, zz), (tr, ta, tz) in (("cluster", (30, th - 0.25, 34), (60, th, 26)),
                                             ("closeup", (45, th - 0.04, 24), (60, th + 0.03, 24))):
        cam.location = (rr * math.cos(aa), rr * math.sin(aa), zz)
        tgt = Vector((tr * math.cos(ta), tr * math.sin(ta), tz))
        cam.rotation_euler = (tgt - cam.location).to_track_quat("-Z", "Y").to_euler()
        sc.render.filepath = os.path.join(PREVIEW_DIR, f"modules_{name}.png")
        bpy.ops.render.render(write_still=True)
