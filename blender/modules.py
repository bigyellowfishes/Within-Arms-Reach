"""Climbing kit, version 2: the curved modular structures that hug the lab wall.
Walkways, platforms, stairs, ladders, lifts and the fixed ring catwalk.

Run from the scene folder (Blender 4.2 or newer):
  blender --background --factory-startup --python blender/modules.py -- assets/models/kit

Nearly everything is textured from ONE shared atlas (assets/models/kit/textures/bossfight_atlas_*.jpg).
The layout file next to the atlas says where each material sits.

The walking surfaces are the exception: they use the bar grating from the first version of the
kit, which this script draws itself (textures/grate_basecolor.jpg and grate_normal.jpg). It is a
small tiling texture on its own material, mapped round the wall so the bars always point at the
arena centre and line up from one module to the next.

THE GRID (keep in sync with src/modules.ts)
  The wall is split into BAYS bays. Levels are LEVEL_H apart starting at LEVEL0 = 4m; level 3 is
  the catwalk at the gate sill (22.4m). There is ONE band, against the wall: R_DECK..R_WALL.
  Nothing is built in front of it.
    walkway  a deck, one bay long. The ring catwalks are rows of these.
    stairs   a tower one bay long: a deck at the foot, the flight, a deck at the head with a stairwell
    ladder   the same with a ladder and a hatch
    lift     the same over 1 to 3 levels, with the shaft through every deck

MODULE FILES (origin = the arena centre at the module's floor level; each module is modelled in
its true place on the curve for the bay centred on angle 0. The scene puts it in another bay by
rotating it about the arena centre):
  mod_walkway, mod_stairs_a, mod_stairs_b (mirror), mod_ladder_a, mod_ladder_b (mirror),
  mod_lift_frame_1/2/3, mod_lift_car

COLLISION: the visible meshes are for looking at only. Every piece carries simple invisible
meshes named *_collider, and the scene collides with those alone, so players never snag on detail.
"""
import bpy
import bmesh
import json
import math
import os
import sys

import numpy as np

from mathutils import Vector

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT_DIR = os.path.abspath(argv[0] if argv else "assets/models/kit")
TEX_DIR = os.path.abspath(argv[1]) if len(argv) > 1 else os.path.join(OUT_DIR, "textures")   # other generators (blender/lab_room.py) import this file and point it at the kit's textures

BAYS = 40                             # ~9m per bay at the deck
BAY = math.tau / BAYS                 # 5.625 degrees
HB = BAY / 2
LEVEL0 = 4.0
LEVEL_H = (22.4 - LEVEL0) / 3         # 6.133m: level 3 lands on the gate sill
R_BACK = 62.1                         # back edge beam of a deck, just in front of the wall columns
R_WALL = 63.1                         # the wall face itself (blender/lab_walls.py)
R_DECK = 57.1                         # front edge of the deck band
R_FRONT = 53.1                        # front edge of the connector band (over the portal)
DECK_T = 0.45                         # collider thickness of a deck
RING_LEVEL = 3

bpy.ops.wm.read_factory_settings(use_empty=True)
col = bpy.context.scene.collection

# ================================================================== atlas + materials
LAYOUT = json.load(open(os.path.join(TEX_DIR, "bossfight_atlas_layout.json")))
CELL = {k: (v["uv_blender"]["u0"], v["uv_blender"]["v0"], v["uv_blender"]["u1"], v["uv_blender"]["v1"])
        for k, v in LAYOUT["materials"].items()}
TILE = 1.5   # metres of surface that one atlas cell covers on small parts


def image(name, non_color=False):
    img = bpy.data.images.load(os.path.join(TEX_DIR, name))
    if non_color:
        img.colorspace_settings.name = "Non-Color"
    return img


def atlas_material():
    m = bpy.data.materials.new("KitAtlas")
    m.use_nodes = True
    nt = m.node_tree
    p = nt.nodes["Principled BSDF"]
    base = nt.nodes.new("ShaderNodeTexImage"); base.image = image("bossfight_atlas_basecolor.jpg")
    nt.links.new(base.outputs["Color"], p.inputs["Base Color"])
    nrm = nt.nodes.new("ShaderNodeTexImage"); nrm.image = image("bossfight_atlas_normal.jpg", True)
    nmap = nt.nodes.new("ShaderNodeNormalMap")
    nt.links.new(nrm.outputs["Color"], nmap.inputs["Color"])
    nt.links.new(nmap.outputs["Normal"], p.inputs["Normal"])
    orm = nt.nodes.new("ShaderNodeTexImage"); orm.image = image("bossfight_atlas_orm.jpg", True)
    sep = nt.nodes.new("ShaderNodeSeparateColor")
    nt.links.new(orm.outputs["Color"], sep.inputs["Color"])
    nt.links.new(sep.outputs["Green"], p.inputs["Roughness"])
    nt.links.new(sep.outputs["Blue"], p.inputs["Metallic"])
    m.use_backface_culling = True   # single sided: every surface here is built facing outwards
    return m


def lamp_material(name, color, strength):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    p = m.node_tree.nodes["Principled BSDF"]
    p.inputs["Base Color"].default_value = (*color, 1)
    p.inputs["Roughness"].default_value = 0.3
    p.inputs["Emission Color"].default_value = (*color, 1)
    p.inputs["Emission Strength"].default_value = strength
    return m


# ---- bar grating: the walking surface from the first kit, drawn here rather than loaded
GRATE_PX = 512
GRATE_TILE = 2.0                 # metres of deck that one copy of the texture covers
GRATE_BARS = 8                   # load bars per copy, so one every 0.25m
GRATE_PER_BAY = 4.5              # copies along one bay: 36 bars, so neighbours always line up


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0, 1)
    return t * t * (3 - 2 * t)


def save_image(name, rgb, non_color=False):
    h, w = rgb.shape[:2]
    rgba = np.concatenate([np.clip(rgb, 0, 1), np.ones((h, w, 1))], -1).astype(np.float32)
    img = bpy.data.images.new(name, w, h, alpha=False)
    img.pixels.foreach_set(rgba.ravel())
    img.filepath_raw = os.path.join(TEX_DIR, name + ".jpg")
    img.file_format = "JPEG"
    bpy.context.scene.render.image_settings.quality = 92
    img.save()
    img = bpy.data.images.load(os.path.join(TEX_DIR, name + ".jpg"))
    if non_color:
        img.colorspace_settings.name = "Non-Color"
    return img


def grating_material():
    S = GRATE_PX
    k = S / 256                                       # the first kit drew this at 256px
    yy, xx = np.mgrid[0:S, 0:S].astype(float)
    fx = xx / S * GRATE_BARS % 1
    bars = (np.abs(fx - 0.5) < 0.32).astype(float)                         # load bars
    cross = (np.abs(((yy / S * 2) % 1) - 0.5) < 0.06).astype(float)        # cross bars
    height = np.maximum(bars * smoothstep(0, 3 * k, np.minimum(fx * S / GRATE_BARS, (1 - fx) * S / GRATE_BARS)), cross * 0.8)
    noise = np.random.default_rng(7).random((S, S)) * 0.04
    dy, dx = np.gradient(height)
    n = np.stack([-dx * 3 * k, -dy * 3 * k, np.ones_like(height)], -1)
    n /= np.linalg.norm(n, axis=-1, keepdims=True)
    g = 0.05 + 0.3 * height + noise
    albedo = save_image("grate_basecolor", np.stack([g, g * 1.02, g * 1.06], -1))
    normal = save_image("grate_normal", n * 0.5 + 0.5, non_color=True)

    m = bpy.data.materials.new("KitGrating")
    m.use_nodes = True
    nt = m.node_tree
    p = nt.nodes["Principled BSDF"]
    p.inputs["Metallic"].default_value = 0.85
    p.inputs["Roughness"].default_value = 0.5
    base = nt.nodes.new("ShaderNodeTexImage"); base.image = albedo
    nt.links.new(base.outputs["Color"], p.inputs["Base Color"])
    nrm = nt.nodes.new("ShaderNodeTexImage"); nrm.image = normal
    nmap = nt.nodes.new("ShaderNodeNormalMap")
    nt.links.new(nrm.outputs["Color"], nmap.inputs["Color"])
    nt.links.new(nmap.outputs["Normal"], p.inputs["Normal"])
    m.use_backface_culling = True
    return m


M_ATLAS = atlas_material()
M_GRATE = grating_material()
M_LAMP = lamp_material("KitLamp", (1.0, 0.78, 0.45), 5.0)        # warm work lights
M_BEACON = lamp_material("KitBeacon", (1.0, 0.45, 0.05), 6.0)    # amber lift beacon


# ================================================================== profiles (closed 2D outlines)
def rect(w, h, ch=0.0):
    """Rectangle w x h centred on the origin, with chamfered corners when ch > 0."""
    x, y = w / 2, h / 2
    if ch <= 0:
        return [(-x, -y), (x, -y), (x, y), (-x, y)]
    return [(-x + ch, -y), (x - ch, -y), (x, -y + ch), (x, y - ch), (x - ch, y), (-x + ch, y), (-x, y - ch), (-x, -y + ch)]


def ngon(rad, n):
    return [(rad * math.cos(math.tau * k / n), rad * math.sin(math.tau * k / n)) for k in range(n)]


def channel(w, h, t, flip=False):
    """C-channel, open side towards +x (or -x when flipped). Top edge on y=0, hanging down by h."""
    pts = [(0, -h), (w, -h), (w, -h + t), (t, -h + t), (t, -t), (w, -t), (w, 0), (0, 0)]
    return [(w - x, y) for x, y in reversed(pts)] if flip else pts


# ================================================================== geometry builder
class Builder:
    """Collects geometry for one module. Points are arena polar (r, a, z), converted to the
    module's local frame, whose origin is the arena centre."""

    def __init__(self, turn=0.0, lift=0.0):
        self.turn, self.lift = turn, lift
        self.bms = {}
        self.seed = 1

    def P(self, r, a, z):
        return Vector((r * math.cos(a + self.turn), r * math.sin(a + self.turn), z + self.lift))

    def bm(self, m):
        if m not in self.bms:
            b = bmesh.new()
            b.loops.layers.uv.new("UVMap")
            self.bms[m] = b
        return self.bms[m]

    def _rand(self):
        self.seed = (self.seed * 1664525 + 1013904223) % 4294967296
        return self.seed / 4294967296

    # ---- faces
    def face(self, pts, cell, mat=None, uv=None, size=None, out=None, smooth=False):
        """One face. uv: explicit 0..1 coords per corner inside the cell. size=(lu, lv): metres
        along the first and second edge, used to pick how much of the cell to show."""
        b = self.bm(mat or M_ATLAS)
        f = b.faces.new([b.verts.new(p) for p in pts])
        f.smooth = smooth
        self._uv(b, f, cell, uv, size)
        if out is not None:
            f.normal_update()
            if f.normal.dot(out) < 0:
                f.normal_flip()
        return f

    def _uv(self, b, f, cell, uv, size):
        if cell is None:
            return
        cu0, cv0, cu1, cv1 = CELL[cell]
        uvl = b.loops.layers.uv.active
        n = len(f.loops)
        if uv is None:
            lu, lv = size or (TILE, TILE)
            du, dv = min(1.0, lu / TILE), min(1.0, lv / TILE)
            u0, v0 = self._rand() * (1 - du), self._rand() * (1 - dv)
            if n == 4:
                uv = [(u0, v0), (u0 + du, v0), (u0 + du, v0 + dv), (u0, v0 + dv)]
            else:  # caps and odd faces: a small flat patch
                c = (u0 + du / 2, v0 + dv / 2)
                uv = [(c[0] + 0.5 * du * math.cos(math.tau * k / n), c[1] + 0.5 * dv * math.sin(math.tau * k / n)) for k in range(n)]
        for loop, (u, v) in zip(f.loops, uv):
            loop[uvl].uv = (cu0 + u * (cu1 - cu0), cv0 + v * (cv1 - cv0))

    # ---- solids. Every face is wound the right way round by construction and then checked,
    # because the engine draws and collides with one side of a face only. (Blender's "recalculate
    # normals" cannot be trusted here: flat faces on their own vertices come out at random.)
    def _orient(self, faces, inside):
        """Turn each face of a convex solid so that it points away from a point inside it."""
        for f in faces:
            f.normal_update()
            if f.normal.dot(f.calc_center_median() - inside) < 0:
                f.normal_flip()

    def _shell(self, rings, cell, mat, smooth, lens=None, caps=True):
        """Closed tube through a list of rings (each a list of points, same count). caps=False is
        for a tube that closes on itself (the last ring sits on the first)."""
        b = self.bm(mat or M_ATLAS)
        n = len(rings[0])
        vr = [[b.verts.new(p) for p in ring] for ring in rings]
        faces = []
        for i in range(len(rings) - 1):
            lu = (rings[i + 1][0] - rings[i][0]).length if lens is None else lens
            for j in range(n):
                k = (j + 1) % n
                f = b.faces.new([vr[i][j], vr[i + 1][j], vr[i + 1][k], vr[i][k]])
                f.smooth = smooth
                self._uv(b, f, cell, None, (lu, (rings[i][k] - rings[i][j]).length))
                faces.append(f)
        if caps:   # on their own vertices so they stay flat; wound to match the sides
            for ring in (rings[0], list(reversed(rings[-1]))):
                f = b.faces.new([b.verts.new(p) for p in ring])
                self._uv(b, f, cell, None, (0.3, 0.3))
                faces.append(f)
        # the faces now all agree with each other: measure the volume they enclose, and if it
        # comes out negative they all point inwards, so turn the whole solid inside out
        o = rings[0][0]
        vol = 0.0
        for f in faces:
            pts = [v.co - o for v in f.verts]
            for q in range(1, len(pts) - 1):
                vol += pts[0].dot(pts[q].cross(pts[q + 1]))
        if vol < 0:
            for f in faces:
                f.normal_flip()

    def prism(self, p0, p1, profile, cell, mat=None, smooth=False):
        """Sweep a 2D profile in a straight line from p0 to p1."""
        p0, p1 = Vector(p0), Vector(p1)
        d = (p1 - p0).normalized()
        up = Vector((0, 0, 1)) if abs(d.z) < 0.95 else Vector((1, 0, 0))
        sx = d.cross(up).normalized()
        sy = sx.cross(d).normalized()
        self._shell([[p + sx * x + sy * y for x, y in profile] for p in (p0, p1)], cell, mat, smooth)

    def tube(self, p0, p1, rad, cell, n=6, mat=None):
        self.prism(p0, p1, ngon(rad, n), cell, mat, smooth=True)

    def pipe(self, pts, rad, cell, n=6, mat=None):
        """Round tube through a list of points (a bent handrail, a hoop)."""
        pts = [Vector(p) for p in pts]
        rings = []
        for i, p in enumerate(pts):
            d = ((pts[min(i + 1, len(pts) - 1)] - pts[max(i - 1, 0)])).normalized()
            up = Vector((0, 0, 1)) if abs(d.z) < 0.95 else Vector((1, 0, 0))
            sx = d.cross(up).normalized()
            sy = sx.cross(d).normalized()
            rings.append([p + sx * x + sy * y for x, y in ngon(rad, n)])
        self._shell(rings, cell, mat, True)

    def arc(self, profile, r, a0, a1, z0, cell, z1=None, segs=None, mat=None, smooth=False, caps=True):
        """Sweep a profile, given as (dr, dz) offsets, round the wall from angle a0 to a1.
        z1 lets it climb as it goes (stair stringers and rails)."""
        segs = segs or max(1, round(abs(a1 - a0) / math.radians(1.125)))
        z1 = z0 if z1 is None else z1
        rings = []
        for k in range(segs + 1):
            t = k / segs
            a, z = a0 + (a1 - a0) * t, z0 + (z1 - z0) * t
            rings.append([self.P(r + dr, a, z + dz) for dr, dz in profile])
        self._shell(rings, cell, mat, smooth, caps=caps)

    def box(self, r0, r1, a0, a1, z0, z1, cell, mat=None, top=None):
        """Curved block between two radii, two angles and two heights. `top` gives its top face
        a different atlas cell."""
        v = [self.P(r0, a0, z0), self.P(r1, a0, z0), self.P(r1, a1, z0), self.P(r0, a1, z0),
             self.P(r0, a0, z1), self.P(r1, a0, z1), self.P(r1, a1, z1), self.P(r0, a1, z1)]
        b = self.bm(mat or M_ATLAS)
        faces = []
        for k, idx in enumerate([(0, 1, 2, 3), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]):
            f = b.faces.new([b.verts.new(v[i]) for i in idx])
            e0, e1 = (v[idx[1]] - v[idx[0]]).length, (v[idx[2]] - v[idx[1]]).length
            self._uv(b, f, top if (top and k == 1) else cell, None, (e0, e1))
            faces.append(f)
        self._orient(faces, sum(v, Vector()) / 8)

    def grating(self, r0, r1, a0, a1, z, fine=1.0, z_end=None):
        """A walking surface in bar grating. The texture is mapped round the wall (u along the
        curve, v towards the wall), so the bars point at the arena centre on every module and
        meet their neighbours. fine > 1 packs the bars closer, for stair treads. z_end gives
        the height at a1 when the surface slopes."""
        b = self.bm(M_GRATE)
        uvl = b.loops.layers.uv.active
        n = max(1, round(abs(a1 - a0) / math.radians(1.125)))
        up = Vector((0, 0, 1))
        for i in range(n):
            t0, t1 = i / n, (i + 1) / n
            b0, b1 = a0 + (a1 - a0) * t0, a0 + (a1 - a0) * t1
            z0, z1 = (z, z) if z_end is None else (z + (z_end - z) * t0, z + (z_end - z) * t1)
            corners = [(r0, b0, z0), (r1, b0, z0), (r1, b1, z1), (r0, b1, z1)]
            f = b.faces.new([b.verts.new(self.P(*c)) for c in corners])
            for loop, (r, a, _) in zip(f.loops, corners):
                loop[uvl].uv = (a / BAY * GRATE_PER_BAY * fine, r / GRATE_TILE * fine)
            f.normal_update()
            if f.normal.dot(up) < 0:
                f.normal_flip()

    def finish(self, name, root):
        for m, b in self.bms.items():
            bmesh.ops.triangulate(b, faces=b.faces[:])   # the exporter needs triangles to work out tangents
            me = bpy.data.meshes.new(f"{name}_{m.name}")
            b.to_mesh(me)
            b.free()
            me.materials.append(m)
            ob = bpy.data.objects.new(f"{name}_{m.name}", me)
            col.objects.link(ob)
            ob.parent = root
        self.bms = {}


def collider(name, root, build, turn=0.0, lift=0.0):
    """Invisible collider mesh (name ends in _collider). Plain blocks only."""
    bld = Builder(turn, lift)
    build(bld)
    b = bld.bms[M_ATLAS]
    for layer in list(b.loops.layers.uv):
        b.loops.layers.uv.remove(layer)
    bmesh.ops.triangulate(b, faces=b.faces[:])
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


REPORT = []


def export(root, filename):
    os.makedirs(OUT_DIR, exist_ok=True)
    path = os.path.join(OUT_DIR, filename)
    bpy.ops.object.select_all(action="DESELECT")
    for ob in [root] + list(root.children_recursive):
        ob.select_set(True)
    bpy.ops.export_scene.gltf(
        filepath=path, export_format="GLTF_SEPARATE", use_selection=True, export_yup=True,
        export_texcoords=True, export_normals=True, export_tangents=True, export_cameras=False, export_lights=False,
        export_animations=False, export_keep_originals=True, export_texture_dir="textures",
    )
    seen = sum(sum(len(p.vertices) - 2 for p in o.data.polygons) for o in root.children_recursive
               if o.type == "MESH" and not o.name.endswith("_collider"))
    hit = sum(sum(len(p.vertices) - 2 for p in o.data.polygons) for o in root.children_recursive
              if o.type == "MESH" and o.name.endswith("_collider"))
    REPORT.append((filename, seen, hit))
    print(f"MODULE {filename}: visible triangles={seen} collider triangles={hit}")
    # clear the piece away so the next one can reuse its names (a clashing name gets a .001
    # suffix, and a collider called "x_collider.001" would be drawn instead of hidden)
    for ob in [root] + list(root.children_recursive):
        data = ob.data
        bpy.data.objects.remove(ob)
        if data is not None and data.users == 0:
            bpy.data.meshes.remove(data)


# ================================================================== shared details
def lamp(bld, r, a, z, wide=0.9):
    """A work light: a small housing with a glowing face pointing down."""
    half = wide / 2 / r
    bld.box(r - 0.09, r + 0.09, a - half, a + half, z - 0.10, z, "panel_dark")
    bld.box(r - 0.06, r + 0.06, a - half * 0.86, a + half * 0.86, z - 0.125, z - 0.10, None, mat=M_LAMP)


def wall_bracket(bld, a, r_tip, drop, z=-0.40):
    """A straight cantilever beam under a deck, from the wall out towards its front edge, with a
    plate where it meets the wall. (`drop` is kept for callers; a straight beam has none.)"""
    bld.prism(bld.P(r_tip, a, z - 0.17), bld.P(R_WALL - 0.03, a, z - 0.17), rect(0.16, 0.32, 0.03), "steel_rough")
    bld.box(R_WALL - 0.12, R_WALL - 0.02, a - 0.26 / R_WALL, a + 0.26 / R_WALL, z - 0.52, z + 0.02, "armour_dark")   # wall plate


def _strips(r0, r1, a0, a1, hole):
    """Split a floor into rectangles (r0, r1, a0, a1) that leave an opening clear.
    hole = (r_lo, r_hi, a_lo, a_hi)."""
    if hole is None:
        return [(r0, r1, a0, a1)]
    r_lo, r_hi, h0, h1 = hole
    return [(r0, r_lo, a0, a1), (r_hi, r1, a0, a1), (r_lo, r_hi, a0, h0), (r_lo, r_hi, h1, a1)]


def deck(bld, r0, a0=-HB, a1=HB, deep=False, lamps=True, hole=None):
    """A walking deck from radius r0 back to the wall, top surface at z=0. `hole` leaves an
    opening in it (a stairwell, a ladder hatch, a lift shaft), framed in yellow."""
    over_hole = lambda a: hole is not None and hole[2] - 0.25 / R_DECK < a < hole[3] + 0.25 / R_DECK
    # walking surface, with a solid plate underneath so it reads from below
    # (the grating stops short of both ends, where the end trims take over: nothing overlaps
    # anything else at the same height, because surfaces that do flicker in the engine)
    trim = 0.15 / R_DECK
    for q0, q1, b0, b1 in _strips(r0 + 0.16, R_BACK - 0.16, a0 + trim, a1 - trim, hole):
        if abs(b1 - b0) < 1e-6 or q1 - q0 < 1e-6:
            continue
        bld.grating(q0, q1, b0, b1, 0.0)
        na = max(1, round((b1 - b0) / math.radians(1.125)))
        for i in range(na):
            c0, c1 = b0 + (b1 - b0) * i / na, b0 + (b1 - b0) * (i + 1) / na
            bld.face([bld.P(q0, c0, -0.07), bld.P(q1, c0, -0.07), bld.P(q1, c1, -0.07), bld.P(q0, c1, -0.07)],
                     "steel_dark", size=(q1 - q0, 1.1), out=Vector((0, 0, -1)))
    if hole:   # a yellow frame round the opening
        r_lo, r_hi, h0, h1 = hole
        w = 0.07
        wa = w / R_DECK
        bld.arc(rect(w, 0.17), r_lo - w / 2, h0 - wa, h1 + wa, -0.015, "paint_yellow")
        bld.arc(rect(w, 0.17), r_hi + w / 2, h0 - wa, h1 + wa, -0.015, "paint_yellow")
        bld.box(r_lo, r_hi, h0 - wa, h0, -0.10, 0.07, "paint_yellow")
        bld.box(r_lo, r_hi, h1, h1 + wa, -0.10, 0.07, "paint_yellow")
    # edge beams: steel channels, open side inwards
    bld.arc(channel(0.16, 0.40, 0.05), r0, a0, a1, 0.0, "steel_rough")
    bld.arc(channel(0.16, 0.40, 0.05, flip=True), R_BACK - 0.16, a0, a1, 0.0, "steel_rough")
    # end trims: a fascia beam closing off each end of the panel and a cap strip over the cut edge
    # of the grating, so a panel looks finished standing on its own. Both sit just inside the
    # bay edge, so two panels side by side meet flush with a neat seam between them.
    for a_edge, inward in ((a0, 1), (a1, -1)):
        a = a_edge + inward * 0.065 / R_DECK
        bld.prism(bld.P(r0 + 0.01, a, -0.24), bld.P(R_WALL - 0.04, a, -0.24), rect(0.12, 0.34, 0.02), "steel_rough")
        lo, hi = sorted((a_edge + inward * 0.005 / R_DECK, a_edge + inward * 0.15 / R_DECK))
        bld.box(r0 + 0.16, R_BACK - 0.16, lo, hi, -0.07, 0.0, "armour_dark")   # flush with the grating, in the gap left for it
        bld.box(r0, r0 + 0.16, lo, hi, 0.0, 0.11, "armour_dark")               # and a dark end cap where the kerb stops
    # cover plate from the back beam to the wall face. Without it there is a metre-wide slot
    # behind every deck (the wall columns stand in it) that players drop straight through.
    bld.arc([(0.0, -0.05), (R_WALL - 0.03 - R_BACK, -0.05), (R_WALL - 0.03 - R_BACK, 0.0), (0.0, 0.0)], R_BACK, a0, a1, 0.0, "steel_dark")
    # joists under the deck (cut back to the wall side where they would cross an opening)
    for f in (0.2, 0.4, 0.6, 0.8):
        a = a0 + (a1 - a0) * f
        bld.prism(bld.P(hole[1] + 0.12 if over_hole(a) else r0 + 0.14, a, -0.20), bld.P(R_BACK - 0.14, a, -0.20), rect(0.09, 0.26), "steel_dark")
    if deep:   # platforms get a middle beam where the two bands meet
        bld.arc(rect(0.14, 0.34, 0.03), R_DECK, a0, a1, -0.22, "steel_rough")
    # hazard kerb along the front edge
    bld.arc([(0.0, 0.0), (0.16, 0.0), (0.13, 0.11), (0.03, 0.11)], r0, a0 + trim, a1 - trim, 0.0, "paint_yellow")
    # brackets back to the wall (shorter ones where an opening is in the way)
    for f in (0.22, 0.78):
        a = a0 + (a1 - a0) * f
        tip = hole[1] + 0.35 if over_hole(a) else (r0 + 0.5 if not deep else R_DECK - 0.6)
        wall_bracket(bld, a, tip, 2.7 if not over_hole(a) else 1.9)
        if deep:   # long strut from the nose of a platform down to the wall
            bld.tube(bld.P(r0 + 0.5, a, -0.40), bld.P(R_BACK - 0.20, a, -5.3), 0.10, "steel_rough", n=8)
            bld.box(R_BACK - 0.07, R_BACK + 0.02, a - 0.22 / R_BACK, a + 0.22 / R_BACK, -5.75, -4.85, "armour_dark")
    # services under the deck, tight to the wall: a fire main and a cable conduit
    bld.arc(ngon(0.085, 7), R_BACK - 0.62, a0, a1, -0.62, "paint_red", smooth=True)
    bld.arc(ngon(0.05, 6), R_BACK - 0.88, a0, a1, -0.58, "armour_light", smooth=True)
    for f in (0.1, 0.5, 0.9):   # pipe hangers
        a = a0 + (a1 - a0) * f
        bld.prism(bld.P(R_BACK - 0.75, a, -0.40), bld.P(R_BACK - 0.75, a, -0.74), rect(0.42, 0.05), "steel_dark")
    if lamps:   # work light under the front beam
        lamp(bld, r0 + 0.30, (a0 + a1) / 2, -0.42)


def deck_collider(b, r0, a0=-HB, a1=HB, segs=4, caps=True, hole=None):
    """Solid slab under a deck, right back to the wall face, following the curve closely enough
    that its edges sit on the visible ones. With a hole it is built from four pieces that overlap
    a little, so there are no hairline gaps where their curves meet."""
    lap = 0.04
    for q0, q1, b0, b1 in _strips(r0, R_WALL, a0, a1, hole):
        if abs(b1 - b0) < 1e-6:
            continue
        if hole and (q0, q1) == (hole[0], hole[1]):
            q0, q1 = q0 - lap, q1 + lap
        d = q1 - q0
        b.arc([(0, -DECK_T), (d, -DECK_T), (d, 0.0), (0, 0.0)], q0, b0, b1, 0.0, None,
              segs=max(1, round(abs(b1 - b0) / (BAY / segs))), caps=caps)


def level(b, k):
    """The same builder, one or more levels up (it adds to the same meshes)."""
    up = Builder(b.turn, b.lift + k * LEVEL_H)
    up.bms, up.seed = b.bms, b.seed + 31 * k
    return up


def guard(bld, pts, radial=None):
    """A level guard rail at the edge of an opening. pts = [(r, a), ...] corner to corner."""
    P = [bld.P(r, a, 0.0) for r, a in pts]
    up = Vector((0, 0, 1))
    for p in P:
        bld.tube(p, p + up * 1.08, 0.035, "paint_yellow")
    bld.pipe([p + up * 1.08 for p in P], 0.045, "paint_yellow", n=6)
    bld.pipe([p + up * 0.56 for p in P], 0.028, "paint_yellow", n=5)


def rail_run(bld, r, pts, cell="paint_yellow", posts=True, kick=True, top_r=0.045):
    """Handrail through (angle, z) points at radius r: posts, top rail, mid rail, kick plate."""
    P = [bld.P(r, a, z) for a, z in pts]
    up = Vector((0, 0, 1))
    if posts:
        for p in P:
            bld.tube(p, p + up * 1.08, 0.035, cell)
    bld.pipe([p + up * 1.08 for p in P], top_r, cell, n=6)
    bld.pipe([p + up * 0.56 for p in P], 0.028, cell, n=5)
    if kick:
        for (a0, z0), (a1, z1) in zip(pts, pts[1:]):
            bld.face([bld.P(r, a0, z0 + 0.02), bld.P(r, a1, z1 + 0.02), bld.P(r, a1, z1 + 0.17), bld.P(r, a0, z0 + 0.17)],
                     "hazard_stripes", size=(1.5, 0.3), out=bld.P(r - 1, a0, 0) - bld.P(r, a0, 0))
            bld.face([bld.P(r, a0, z0 + 0.02), bld.P(r, a1, z1 + 0.02), bld.P(r, a1, z1 + 0.17), bld.P(r, a0, z0 + 0.17)],
                     "steel_dark", size=(1.5, 0.3), out=bld.P(r + 1, a0, 0) - bld.P(r, a0, 0))


# ================================================================== pieces
def build_walkway():
    root = new_root("Walkway")
    bld = Builder()
    deck(bld, R_DECK)
    bld.finish("Walkway", root)
    collider("Walkway", root, lambda b: deck_collider(b, R_DECK))
    export(root, "mod_walkway.gltf")


def build_platform():
    root = new_root("Platform")
    bld = Builder()
    deck(bld, R_FRONT, deep=True)
    # guard hoops on the two front corners: up, along the nose, and back down
    for s in (-1, 1):
        a_out, a_in = s * (HB - 0.10 / R_FRONT), s * (HB - 1.5 / R_FRONT)
        r = R_FRONT + 0.14
        hoop = [bld.P(r, a_out, 0.05), bld.P(r, a_out, 0.95), bld.P(r, a_out + (a_in - a_out) * 0.12, 1.08),
                bld.P(r, a_in - (a_in - a_out) * 0.12, 1.08), bld.P(r, a_in, 0.95), bld.P(r, a_in, 0.05)]
        bld.pipe(hoop, 0.045, "paint_yellow")
        bld.pipe([bld.P(r, a_out, 0.56), bld.P(r, a_in, 0.56)], 0.028, "paint_yellow", n=5)
        # and a short return along the side
        bld.pipe([bld.P(r, a_out, 0.95), bld.P(r + 0.15, a_out, 1.08), bld.P(r + 1.2, a_out, 1.08), bld.P(r + 1.35, a_out, 0.95), bld.P(r + 1.35, a_out, 0.05)], 0.045, "paint_yellow")
    # a second light under the nose
    lamp(bld, R_DECK + 0.4, 0.0, -0.42)
    bld.finish("Platform", root)
    collider("Platform", root, lambda b: deck_collider(b, R_FRONT))
    export(root, "mod_platform.gltf")


# ---- stairs and ladders. Everything stays inside the band against the wall: each is a one-bay
# tower with its own deck at the foot and its own deck at the head, and it comes up through an
# opening in the head deck. Nothing hangs out in front of the decks.
STAIR_LANDING = 1.2   # metres of clear deck in front of the first step and beyond the last
STAIR_STEPS = 18      # risers; the head deck is the last step
STAIR_R = (R_DECK + 0.45, R_DECK + 2.95)     # the flight: 2.5 m wide, on the arena side of the band
STAIR_WELL_R = (R_DECK + 0.32, R_DECK + 3.10)


def build_stairs(sign, filename):
    """One bay: a full deck at the foot, a flight rising one level along the bay (sign picks which
    way) and a full deck at the head with a stairwell the flight comes up through. A strip three
    metres wide is left on the wall side of both decks to walk past the stairs."""
    root = new_root("Stairs")
    bld = Builder()
    steps = STAIR_STEPS
    r0, r1 = STAIR_R
    la = STAIR_LANDING / ((r0 + r1) / 2) * sign
    a_s, a_e = -HB * sign + la, HB * sign - la             # the flight runs between these
    rise = LEVEL_H / steps
    g = (a_e - a_s) / steps                                # one going, as an angle
    well_seen = (STAIR_WELL_R[0], STAIR_WELL_R[1], *sorted((a_s, a_e - 0.5 * g)))   # the head deck is the last step
    well = (STAIR_WELL_R[0], STAIR_WELL_R[1], *sorted((a_s, a_e)))                  # what is open to walk through

    deck(bld, R_DECK)
    deck(level(bld, 1), R_DECK, hole=well_seen)
    # treads: tread k is k risers up and straddles the walking line, so the ramp players actually
    # walk on (a straight line from deck to deck) passes through the middle of every tread
    for k in range(1, steps):
        b0, b1 = a_s + (k - 0.5) * g, a_s + (k + 0.5) * g
        z = rise * k
        lo, hi = (b0, b1) if b0 < b1 else (b1, b0)
        bld.box(r0, r1, lo, hi, z - 0.09, z - 0.03, "steel_dark")   # well clear of the grating above it, or the two flicker
        bld.grating(r0, r1, lo, hi, z, fine=2.0)
        nose = b0 - 0.012 / R_DECK * sign                             # the nosing stands just proud of the tread's front face
        bld.face([bld.P(r0, nose, z - 0.10), bld.P(r1, nose, z - 0.10), bld.P(r1, nose, z + 0.004), bld.P(r0, nose, z + 0.004)],
                 "paint_yellow", size=(1.5, 0.2), out=bld.P(R_DECK, b0 - sign, 0) - bld.P(R_DECK, b0, 0))   # nosing
    for r in (r0 - 0.07, r1 + 0.07):   # plate stringers, one each side
        bld.arc(rect(0.07, 0.46, 0.015), r, a_s, a_e, -0.16, "steel_rough", z1=LEVEL_H - 0.16, segs=10)
    n = 5
    flight = [(a_s + (a_e - a_s) * k / n, LEVEL_H * k / n) for k in range(n + 1)]
    rail_run(bld, r0 - 0.07, flight)                 # handrails either side of the flight
    rail_run(bld, r1 + 0.07, flight, kick=False)
    # guard rails round the stairwell on the head deck: both long sides and the low end
    top = level(bld, 1)
    q0, q1 = STAIR_WELL_R[0] - 0.09, STAIR_WELL_R[1] + 0.09
    low = a_s - 0.09 / R_DECK * sign
    guard(top, [(q1, a_e - 1.3 / R_DECK * sign), (q1, (a_s + a_e) / 2), (q1, low), ((q0 + q1) / 2, low), (q0, low), (q0, (a_s + a_e) / 2), (q0, a_e - 1.3 / R_DECK * sign)])
    bld.finish("Stairs", root)

    def solid(b):
        """What players walk on and bump into: both decks (the head one with its stairwell), a
        straight ramp between them (no hopping up each step, the same slope all the way), a wall
        behind each handrail and behind the stairwell's guard rails."""
        deck_collider(b, R_DECK)
        deck_collider(level(b, 1), R_DECK, hole=well)
        segs = 10
        ramp, inner, outer = [], [], []
        for k in range(segs + 1):
            t = k / segs
            a, z = a_s + (a_e - a_s) * t, LEVEL_H * t
            ramp.append([b.P(r0 - 0.05, a, z - 0.25), b.P(r1 + 0.05, a, z - 0.25), b.P(r1 + 0.05, a, z), b.P(r0 - 0.05, a, z)])
            inner.append([b.P(r0 - 0.14, a, z - 0.25), b.P(r0 - 0.02, a, z - 0.25), b.P(r0 - 0.02, a, z + 1.2), b.P(r0 - 0.14, a, z + 1.2)])
            outer.append([b.P(r1 + 0.02, a, z - 0.25), b.P(r1 + 0.14, a, z - 0.25), b.P(r1 + 0.14, a, z + 1.2), b.P(r1 + 0.02, a, z + 1.2)])
        b._shell(ramp, None, None, False)
        b._shell(inner, None, None, False)
        b._shell(outer, None, None, False)
        t = level(b, 1)
        stop = a_e - 1.3 / R_DECK * sign     # the guards stop short of the head, where the flight's own rails take over
        t.box(q0 - 0.06, q0 + 0.06, *sorted((low, stop)), 0.0, 1.2, None)
        t.box(q1 - 0.06, q1 + 0.06, *sorted((low, stop)), 0.0, 1.2, None)
        t.box(q0 - 0.06, q1 + 0.06, *sorted((low - 0.06 / R_DECK * sign, low + 0.06 / R_DECK * sign)), 0.0, 1.2, None)
    collider("StairsRamp", root, solid)
    export(root, filename)


# ---- ladders: straight up through a hatch in the head deck, side-on to the wall
LADDER_R = R_DECK + 1.7                    # the ladder's distance from the arena centre
LADDER_OFF = 0.60                          # metres along the wall from the bay centre to the rungs
LADDER_STAND = 0.40                        # the climber's body is this far in front of the rungs
HATCH_R = (LADDER_R - 0.62, LADDER_R + 0.62)


def ladder_hatch(s):
    """The hatch in the head deck, as angles: from behind the climber to just past the rungs."""
    return tuple(sorted((s * (LADDER_OFF - 1.25) / LADDER_R, s * (LADDER_OFF + 0.10) / LADDER_R)))


def build_ladder(s, filename):
    """One bay: a full deck at the foot, a full deck at the head, and a ladder between them that
    comes up through a hatch. The rungs run in and out from the wall, so you climb it side-on:
    facing along the wall one way (s = 1) or the other (s = -1)."""
    root = new_root("Ladder")
    bld = Builder()
    h0, h1 = ladder_hatch(s)
    hole = (HATCH_R[0], HATCH_R[1], h0, h1)
    deck(bld, R_DECK)
    deck(level(bld, 1), R_DECK, hole=hole)
    a = s * LADDER_OFF / LADDER_R                      # the plane of the rungs
    top = LEVEL_H + 1.1
    over = s / LADDER_R                                # one metre along the wall, away from the climber
    for r in (LADDER_R - 0.30, LADDER_R + 0.30):       # side rails, bent over at the top as grab hoops
        bld.pipe([bld.P(r, a, 0.02), bld.P(r, a, top - 0.18), bld.P(r, a + 0.14 * over, top), bld.P(r, a + 0.70 * over, top),
                  bld.P(r, a + 0.86 * over, top - 0.18), bld.P(r, a + 0.86 * over, LEVEL_H + 0.03)], 0.04, "paint_yellow")
        bld.box(r - 0.10, r + 0.10, *sorted((a - 0.12 * over, a + 0.12 * over)), 0.0, 0.03, "steel_dark")          # foot plate
        for z in (LEVEL_H * 0.33, LEVEL_H * 0.66):     # stays back to a post behind the ladder
            bld.tube(bld.P(r, a, z), bld.P(r, a + 0.22 * over, z), 0.022, "steel_dark", n=5)
        bld.tube(bld.P(r, a + 0.22 * over, 0.02), bld.P(r, a + 0.22 * over, LEVEL_H - 0.05), 0.035, "steel_rough")  # the post, deck to deck
    z = 0.30
    while z < top - 0.25:                              # rungs
        bld.tube(bld.P(LADDER_R - 0.30, a, z), bld.P(LADDER_R + 0.30, a, z), 0.02, "chrome", n=6)
        z += 0.30
    bld.finish("Ladder", root)

    def solid(b):
        deck_collider(b, R_DECK)
        deck_collider(level(b, 1), R_DECK, hole=hole)
        # a thin slab just behind the rungs: it stops people walking through the ladder, and it
        # is far enough back that a climber's hands still reach the rails
        b.box(LADDER_R - 0.36, LADDER_R + 0.36, *sorted((a + 0.05 * over, a + 0.15 * over)), 0.0, top, None)
    collider("Ladder", root, solid)
    export(root, filename)


LIFT_HALF = 1.75 / R_DECK   # angular half-width of the lift shaft (~3.5m wide)
LIFT_R0, LIFT_R1 = R_DECK + 0.4, R_DECK + 3.2   # the shaft, on the arena side of the band
LIFT_SPANS = (1, 2, 3)      # a lift links its level to the level 1, 2 or 3 above (stops only at the ends)


def lift_shaft():
    """The opening every deck of a lift tower has, just bigger than the car's floor."""
    m = LIFT_HALF * 0.9
    return (LIFT_R0 + 0.15, LIFT_R1, -m - 0.02 / R_DECK, m + 0.02 / R_DECK)


def build_lift_frame(span):
    """One bay: a deck at every level the lift serves, each with the shaft cut through it, and
    the frame the car runs in. The car's floor fills the shaft opening wherever it stops."""
    root = new_root(f"LiftFrame{span}")
    bld = Builder()
    for k in range(span + 1):
        deck(level(bld, k), R_DECK, hole=lift_shaft())
    top = span * LEVEL_H + 2.6
    corners = [(r, a) for r in (LIFT_R0, LIFT_R1) for a in (-LIFT_HALF, LIFT_HALF)]
    for r, a in corners:   # four columns, chamfered box section, on foot plates
        bld.prism(bld.P(r, a, -0.3), bld.P(r, a, top), rect(0.22, 0.22, 0.045), "armour_light")
        bld.box(r - 0.2, r + 0.2, a - 0.2 / R_DECK, a + 0.2 / R_DECK, -0.36, -0.28, "armour_dark")
    # ring frames at the top and at each level between
    for z in [top - 0.14] + [LEVEL_H * k for k in range(1, span)]:
        for r in (LIFT_R0, LIFT_R1):
            bld.prism(bld.P(r, -LIFT_HALF, z), bld.P(r, LIFT_HALF, z), rect(0.16, 0.22, 0.03), "armour_light")
        for a in (-LIFT_HALF, LIFT_HALF):
            bld.prism(bld.P(LIFT_R0, a, z), bld.P(LIFT_R1, a, z), rect(0.16, 0.22, 0.03), "armour_light")
    # X bracing in round tube, with a round node plate where each pair crosses
    for k in range(span):
        z0 = k * LEVEL_H + 0.25
        z1 = (k + 1) * LEVEL_H - 0.25 if k < span - 1 else top - 0.4
        zm = (z0 + z1) / 2
        for a in (-LIFT_HALF, LIFT_HALF):
            bld.tube(bld.P(LIFT_R0, a, z0), bld.P(LIFT_R1, a, z1), 0.04, "steel_rough", n=5)
            bld.tube(bld.P(LIFT_R1, a, z0), bld.P(LIFT_R0, a, z1), 0.04, "steel_rough", n=5)
            s = 1 if a > 0 else -1
            rm = (LIFT_R0 + LIFT_R1) / 2
            bld.tube(bld.P(rm, a - s * 0.03 / R_DECK, zm), bld.P(rm, a + s * 0.03 / R_DECK, zm), 0.17, "armour_dark", n=8)
        bld.tube(bld.P(LIFT_R0, -LIFT_HALF, z0), bld.P(LIFT_R0, LIFT_HALF, z1), 0.04, "steel_rough", n=5)
        bld.tube(bld.P(LIFT_R0, LIFT_HALF, z0), bld.P(LIFT_R0, -LIFT_HALF, z1), 0.04, "steel_rough", n=5)
        bld.tube(bld.P(LIFT_R0 - 0.03, 0, zm), bld.P(LIFT_R0 + 0.03, 0, zm), 0.17, "armour_dark", n=8)
    # guide rails the car runs on, up both sides
    rm = (LIFT_R0 + LIFT_R1) / 2
    for a in (-LIFT_HALF, LIFT_HALF):
        s = 1 if a > 0 else -1
        bld.prism(bld.P(rm, a - s * 0.10 / R_DECK, -0.2), bld.P(rm, a - s * 0.10 / R_DECK, top - 0.2), rect(0.10, 0.06), "chrome")
    # head gear: bed plate, winch drum, motor, control cabinet and a beacon
    bld.box(LIFT_R0 + 0.3, LIFT_R1 - 0.3, -LIFT_HALF * 0.75, LIFT_HALF * 0.75, top - 0.02, top + 0.10, "panel_dark")
    bld.tube(bld.P(rm, -0.55 / R_DECK, top + 0.50), bld.P(rm, 0.55 / R_DECK, top + 0.50), 0.36, "damaged", n=12)          # drum
    for s in (-1, 1):
        bld.tube(bld.P(rm, s * 0.55 / R_DECK, top + 0.50), bld.P(rm, s * 0.62 / R_DECK, top + 0.50), 0.48, "armour_dark", n=12)  # drum cheeks
    bld.tube(bld.P(rm, 0.70 / R_DECK, top + 0.42), bld.P(rm, 1.25 / R_DECK, top + 0.42), 0.26, "paint_yellow", n=10)       # motor
    bld.box(rm - 0.30, rm + 0.30, -1.20 / R_DECK, -0.72 / R_DECK, top + 0.10, top + 0.72, "panel_dark")                     # control cabinet
    bld.tube(bld.P(LIFT_R0 + 0.5, 0, top + 0.10), bld.P(LIFT_R0 + 0.5, 0, top + 0.50), 0.035, "steel_dark", n=5)           # beacon mast
    bld.prism(bld.P(LIFT_R0 + 0.5, 0, top + 0.50), bld.P(LIFT_R0 + 0.5, 0, top + 0.78), ngon(0.13, 8), None, mat=M_BEACON)
    bld.tube(bld.P(LIFT_R0 + 0.5, 0, top + 0.78), bld.P(LIFT_R0 + 0.5, 0, top + 0.83), 0.15, "armour_dark", n=8)
    bld.finish(f"LiftFrame{span}", root)

    def posts(b):   # the decks, and the four columns; the rest of the frame is open
        for k in range(span + 1):
            deck_collider(level(b, k), R_DECK, hole=lift_shaft())
        for r, a in corners:
            b.box(r - 0.09, r + 0.09, a - 0.12 / R_DECK, a + 0.12 / R_DECK, -0.3, top, None)
    collider(f"LiftFrame{span}", root, posts)
    export(root, f"mod_lift_frame_{span}.gltf")


def build_lift_car():
    root = new_root("LiftCar")
    bld = Builder()
    m = LIFT_HALF * 0.9
    r0, r1 = LIFT_R0 + 0.15, LIFT_R1 - 0.05
    bld.grating(r0 + 0.08, r1 - 0.08, -m, m, 0.0)
    bld.box(r0, r1, -m, m, -0.22, -0.02, "steel_dark")                                  # floor pan
    bld.arc(rect(0.10, 0.26, 0.02), r0 + 0.05, -m, m, -0.12, "steel_rough")             # edge beams
    bld.arc(rect(0.10, 0.26, 0.02), r1 - 0.05, -m, m, -0.12, "steel_rough")
    for a in (-m, m):
        bld.prism(bld.P(r0, a, -0.12), bld.P(r1, a, -0.12), rect(0.10, 0.26, 0.02), "steel_rough")
        bld.box(r0, r1, a - 0.05 / R_DECK, a + 0.05 / R_DECK, 0.0, 0.07, "paint_yellow")   # kerbs at the two ends
    # guard rails on the arena side and both ends; the wall side stays open, to step off on to the deck
    rail_run(bld, r0 + 0.04, [(-m, 0.0), (0.0, 0.0), (m, 0.0)])
    up = Vector((0, 0, 1))
    for a in (-m, m):
        for h, rad in ((1.08, 0.045), (0.56, 0.028)):
            bld.pipe([bld.P(r0 + 0.04, a, h), bld.P(r1 - 0.04, a, h)], rad, "paint_yellow", n=5)
        bld.tube(bld.P(r1 - 0.04, a, 0.0), bld.P(r1 - 0.04, a, 1.08), 0.035, "paint_yellow")
    # corner masts and a roof frame, so the car reads as a cage from across the lab
    for a in (-m, m):
        for r in (r0 + 0.04, r1 - 0.04):
            bld.tube(bld.P(r, a, 1.08), bld.P(r, a, 2.45), 0.03, "steel_rough", n=5)
    roof = [bld.P(r0 + 0.04, -m, 2.45), bld.P(r0 + 0.04, m, 2.45), bld.P(r1 - 0.04, m, 2.45), bld.P(r1 - 0.04, -m, 2.45), bld.P(r0 + 0.04, -m, 2.45)]
    for p, q in zip(roof, roof[1:]):
        bld.prism(p, q, rect(0.07, 0.07, 0.015), "steel_rough")
    bld.prism(bld.P((r0 + r1) / 2, -m, 2.45), bld.P((r0 + r1) / 2, m, 2.45), rect(0.07, 0.07, 0.015), "steel_rough")
    lamp(bld, (r0 + r1) / 2, 0.0, 2.41, wide=1.2)
    bld.finish("LiftCar", root)

    def walls(b):
        b.box(r0 - 0.04, LIFT_R1 + 0.06, -m, m, -0.25, 0.0, None)    # floor: it fills the shaft opening in the deck, with a little overlap
        b.box(r0, r0 + 0.08, -m, m, 0.0, 1.15, None)                 # inner side
        for a in (-m, m):                                            # the two ends
            lo, hi = sorted((a, a - math.copysign(0.08 / R_DECK, a)))
            b.box(r0, r1, lo, hi, 0.0, 1.15, None)
    collider("LiftCar", root, walls)
    export(root, "mod_lift_car.gltf")


def build_ring():
    """A continuous deck ring all the way round, built at the gate sill height (level 3).
    The scene lifts copies of it to the other ring levels."""
    root = new_root("RingCatwalk")
    z = LEVEL0 + RING_LEVEL * LEVEL_H
    bld = Builder()
    for b in range(BAYS):
        sub = Builder(turn=b * BAY + HB, lift=z)
        sub.bms, sub.seed = bld.bms, 17 + b
        deck(sub, R_DECK)
    bld.finish("RingCatwalk", root)

    def ring(b):
        d = R_WALL - R_DECK   # one unbroken ring of slab, with no walls inside it, right back to the wall
        b.arc([(0, -DECK_T), (d, -DECK_T), (d, 0.0), (0, 0.0)], R_DECK, 0.0, math.tau, z, None, segs=160, caps=False)
    collider("RingCatwalk", root, ring)
    export(root, "ring_catwalk.gltf")


if __name__ == "__main__":
    build_walkway()
    build_stairs(1, "mod_stairs_a.gltf")
    build_stairs(-1, "mod_stairs_b.gltf")
    build_ladder(1, "mod_ladder_a.gltf")
    build_ladder(-1, "mod_ladder_b.gltf")
    for span in LIFT_SPANS:
        build_lift_frame(span)
    build_lift_car()
    print("KIT DONE")
