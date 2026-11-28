"""The starting lab and its blast door, modelled to the same standard as the climbing kit.

Run from the scene folder (Blender 4.2 or newer, or the bpy Python module):
  blender --background --factory-startup --python blender/lab_room.py -- .

Writes assets/models/start/lab_room.gltf, door_leaf_a.gltf and door_leaf_b.gltf. It borrows the
kit's builder, materials and atlas from blender/modules.py, so the room is made of the same
chamfered steel sections, round tube, bar grating and textures as the decks outside.
(blender/start_room.py is the companion that opens the doorway in the wall model.)

The room is a containment lab: six pods the test subjects were kept in (the two nearest the door
stand open), a control desk and monitor wall at the back, server cabinets, ducting and pipework
overhead, and the blast door the players leave by.

Room space, in metres from the arena centre: X towards the door wall and on into the room,
Z along the wall, Y up. A(X, Z, Y) turns that into the builder's space.
Collision is separate invisible *_collider meshes: plain blocks only.
"""
import math
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
_argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
ROOT = os.path.abspath(_argv[0] if _argv else ".")
sys.argv = [sys.argv[0], "--", os.path.join(ROOT, "assets/models/start"), os.path.join(ROOT, "assets/models/kit/textures")]
sys.path.insert(0, HERE)

import bpy                        # noqa: E402
import bmesh                      # noqa: E402
from mathutils import Vector      # noqa: E402

import modules as kit             # noqa: E402  (the climbing kit's generator, used as a library)

rect, ngon = kit.rect, kit.ngon

# ---- the doorway (blender/lab_walls.py) and the room behind it
DOOR_HALF = 5.92
FLOOR, DOOR_TOP = 22.4, 31.2
X0, X1 = 63.45, 79.45             # inner face of the door wall .. back wall (16 m)
HALF_W = 7.5
CEIL = 31.6
BAYS_X = 6                        # wall bays down the room
BAY = (X1 - X0) / BAYS_X
LEAF = (63.12, 63.28)             # the door leaves, just behind the arena's wall face
UP = Vector((0, 0, 1))


def A(X, Z, Y):
    """Room space -> builder space (the scene shows models turned half a turn about the centre)."""
    return Vector((-X, -Z, Y))


def D(dx=0.0, dz=0.0, dy=0.0):
    """A direction in room space."""
    return Vector((-dx, -dz, dy))


# ---- extra materials
def glass():
    m = bpy.data.materials.new("LabGlass")
    m.use_nodes = True
    p = m.node_tree.nodes["Principled BSDF"]
    p.inputs["Base Color"].default_value = (0.55, 0.9, 0.85, 1)
    p.inputs["Alpha"].default_value = 0.2
    p.inputs["Roughness"].default_value = 0.06
    p.inputs["Metallic"].default_value = 0.0
    m.blend_method = "BLEND"
    m.use_backface_culling = False
    return m


M_GLASS = glass()
M_LIGHT = kit.lamp_material("LabLight", (1.0, 0.95, 0.86), 4.0)      # ceiling fittings
M_GLOW = kit.lamp_material("LabGlow", (0.25, 1.0, 0.8), 3.0)         # the pods
M_SCREEN = kit.lamp_material("LabScreen", (0.3, 0.72, 1.0), 2.5)     # monitors and readouts
M_RED = kit.lamp_material("LabWarning", (1.0, 0.18, 0.08), 5.0)      # warning lights


# ================================================================== helpers on top of the kit's builder
def plane(b, o, u, v, cell, out, tile=2.0, mat=None):
    """A flat sheet from corner o along edges u and v, cut into tiles that each show the whole
    texture cell (an atlas cannot repeat, so large surfaces are tiled by geometry)."""
    nu, nv = max(1, round(u.length / tile)), max(1, round(v.length / tile))
    for i in range(nu):
        for j in range(nv):
            p = [o + u * (i / nu) + v * (j / nv), o + u * ((i + 1) / nu) + v * (j / nv),
                 o + u * ((i + 1) / nu) + v * ((j + 1) / nv), o + u * (i / nu) + v * ((j + 1) / nv)]
            b.face(p, cell, mat, uv=[(0, 0), (1, 0), (1, 1), (0, 1)], out=out)


def panel(b, o, u, v, n, cell, proud=0.05, bevel=0.045, tile=3.2):
    """A raised wall panel with bevelled edges: a flat face standing `proud` of the wall and four
    sloping edges back to it. o is a corner on the wall, u and v its edges, n the way it faces."""
    uh, vh = u.normalized() * bevel, v.normalized() * bevel
    lift = n.normalized() * proud
    inner = [o + uh + vh + lift, o + u - uh + vh + lift, o + u - uh + v - vh + lift, o + uh + v - vh + lift]
    outer = [o, o + u, o + u + v, o + v]
    plane(b, inner[0], inner[1] - inner[0], inner[3] - inner[0], cell, n, tile=tile)
    mid = (o + u * 0.5 + v * 0.5)
    for k in range(4):
        q = [outer[k], outer[(k + 1) % 4], inner[(k + 1) % 4], inner[k]]
        edge_out = ((q[0] + q[1]) / 2 - mid).normalized() + n.normalized()
        b.face(q, cell, size=((q[1] - q[0]).length, 0.08), out=edge_out)


def beam(b, p0, p1, w, h, cell, ch=0.02, mat=None):
    """A chamfered box section from p0 to p1 (w across, h up, for anything that is not vertical)."""
    b.prism(p0, p1, rect(w, h, ch), cell, mat)


def block(b, lo, hi, cell, tile=2.0, mat=None, skip=""):
    """A plain block between two room-space corners (X, Z, Y). skip = faces to leave off, from
    x X z Z y Y (lower case = the low side)."""
    (x0, z0, y0), (x1, z1, y1) = lo, hi
    mid = A((x0 + x1) / 2, (z0 + z1) / 2, (y0 + y1) / 2)
    sides = {
        "x": (A(x0, z0, y0), D(dz=z1 - z0), D(dy=y1 - y0)), "X": (A(x1, z0, y0), D(dz=z1 - z0), D(dy=y1 - y0)),
        "z": (A(x0, z0, y0), D(dx=x1 - x0), D(dy=y1 - y0)), "Z": (A(x0, z1, y0), D(dx=x1 - x0), D(dy=y1 - y0)),
        "y": (A(x0, z0, y0), D(dx=x1 - x0), D(dz=z1 - z0)), "Y": (A(x0, z0, y1), D(dx=x1 - x0), D(dz=z1 - z0)),
    }
    for k, (o, u, v) in sides.items():
        if k in skip:
            continue
        centre = o + u / 2 + v / 2
        plane(b, o, u, v, cell, centre - mid, tile=tile, mat=mat)


def grating(b, x0, x1, z0, z1, y):
    """Bar grating floor, bars running across the room."""
    g = b.bm(kit.M_GRATE)
    uvl = g.loops.layers.uv.active
    corners = [(x0, z0), (x1, z0), (x1, z1), (x0, z1)]
    f = g.faces.new([g.verts.new(A(x, z, y)) for x, z in corners])
    for loop, (x, z) in zip(f.loops, corners):
        loop[uvl].uv = (x / 2.0, z / 2.0)
    f.normal_update()
    if f.normal.z < 0:
        f.normal_flip()


def drum(b, x, z, y0, y1, rad, cell, n=20, mat=None):
    b.prism(A(x, z, y0), A(x, z, y1), ngon(rad, n), cell, mat, smooth=True)


def finish_collider(b, name, root):
    g = b.bms[kit.M_ATLAS]
    for layer in list(g.loops.layers.uv):
        g.loops.layers.uv.remove(layer)
    bmesh.ops.triangulate(g, faces=g.faces[:])
    me = bpy.data.meshes.new(name + "_collider")
    g.to_mesh(me)
    g.free()
    ob = bpy.data.objects.new(name + "_collider", me)
    kit.col.objects.link(ob)
    ob.parent = root


# ================================================================== the room
def wall_run(b, corner, along, n, length, bays, ends=True):
    """One wall, floor to ceiling: a dark backing sheet, steel ribs between the bays, and in each
    bay a kick plate, two rows of light panels and a dark top band, with rails between the rows."""
    H = CEIL - FLOOR
    a = along.normalized()
    plane(b, corner, a * length, UP * H, "steel_dark", n, tile=3.0)
    w = length / bays
    rows = [(0.16, 1.15, "armour_dark"), (1.27, 4.35, "panel_light"), (4.47, 7.45, "panel_light"), (7.57, H - 0.34, "panel_dark")]
    for k in range(bays + 1):          # ribs: chamfered steel sections standing proud of the panels
        if k in (0, bays) and not ends:  # (a wall that meets another leaves the corner rib to it)
            continue
        p = corner + a * (w * k) + n * 0.07
        # (an upright section's first size runs along the room's Z, its second along X)
        b.prism(p, p + UP * H, rect(0.14, 0.20, 0.03) if abs(a.x) > 0.5 else rect(0.20, 0.14, 0.03), "steel_rough")
    for k in range(bays):
        o = corner + a * (w * k + 0.13)
        for y0, y1, cell in rows:
            panel(b, o + UP * y0, a * (w - 0.26), UP * (y1 - y0), n, cell)
    for y in (0.08, 1.21, 4.41, 7.51, H - 0.17):   # skirting, rails between the rows, cornice
        tall = 0.16 if y in (0.08, H - 0.17) else 0.08
        deep = 0.12 if y in (0.08, H - 0.17) else 0.07
        for k in range(bays):
            p = corner + a * (w * k + 0.10) + n * (deep / 2) + UP * y
            beam(b, p, p + a * (w - 0.20), deep, tall, "steel_rough" if tall > 0.1 else "armour_dark", ch=0.015)


def pod(b, c, x, z, side, is_open):
    """A containment pod: stepped base, glass cylinder between chrome posts, cap, and the hoses
    that feed it. side = which wall it stands by (+1 or -1); an open pod has no glass on the
    aisle side and its light is out."""
    F = FLOOR
    drum(b, x, z, F, F + 0.10, 1.32, "armour_dark")                   # floor flange
    drum(b, x, z, F + 0.10, F + 0.48, 1.16, "damaged")                # base
    drum(b, x, z, F + 0.48, F + 0.56, 1.22, "chrome")                 # sealing ring
    if is_open:
        drum(b, x, z, F + 0.56, F + 0.60, 0.96, "rubber")             # an empty pod: its light is out
    else:
        drum(b, x, z, F + 0.56, F + 0.60, 0.96, None, mat=M_GLOW)
    for k in range(8):                                                # bolts round the flange
        t = math.tau * (k + 0.5) / 8
        drum(b, x + 1.24 * math.cos(t), z + 1.24 * math.sin(t), F + 0.10, F + 0.15, 0.045, "chrome", n=6)
    top = F + 3.30
    n = 20
    for k in range(n):                                                # glass, a ring of flat panes
        t0, t1 = math.tau * k / n, math.tau * (k + 1) / n
        tm = (t0 + t1) / 2
        facing_aisle = -side * math.sin(tm) > 0.35                    # the half that faces the middle of the room
        if is_open and facing_aisle:
            continue
        p0, p1 = (x + 1.0 * math.cos(t0), z + 1.0 * math.sin(t0)), (x + 1.0 * math.cos(t1), z + 1.0 * math.sin(t1))
        b.face([A(p0[0], p0[1], F + 0.60), A(p1[0], p1[1], F + 0.60), A(p1[0], p1[1], top), A(p0[0], p0[1], top)], None, mat=M_GLASS,
               out=D(math.cos(tm), math.sin(tm)), smooth=True)
    for k in range(4):                                                # posts
        t = math.tau * (k + 0.5) / 4
        px, pz = x + 1.09 * math.cos(t), z + 1.09 * math.sin(t)
        b.tube(A(px, pz, F + 0.56), A(px, pz, top + 0.02), 0.045, "chrome", n=8)
        for y in (F + 1.45, F + 2.4):                                 # clamps holding the glass
            b.prism(A(px, pz, y), A(px, pz, y + 0.07), ngon(0.075, 8), "armour_dark")
    drum(b, x, z, top, top + 0.07, 1.22, "chrome")
    drum(b, x, z, top + 0.07, top + 0.52, 1.16, "damaged")           # cap
    drum(b, x, z, top + 0.52, top + 0.62, 1.32, "armour_dark")
    drum(b, x, z, top + 0.62, top + 0.86, 0.62, "steel_rough", n=14)
    if not is_open:
        drum(b, x, z, top - 0.05, top, 0.94, None, mat=M_GLOW)      # light in the cap
    # hoses: up from the cap, over, and into the wall
    wall_z = side * (HALF_W - 0.05)                                   # the face of the wall panels
    for dx, rad, cell in ((-0.30, 0.085, "rubber"), (0.0, 0.11, "armour_light"), (0.30, 0.07, "paint_red")):
        b.pipe([A(x + dx, z, top + 0.80), A(x + dx, z, top + 1.75), A(x + dx, z + side * 0.5, top + 2.25),
                A(x + dx, wall_z - side * 0.25, top + 2.25), A(x + dx, wall_z - side * 0.03, top + 2.25)], rad, cell, n=8)
        drum(b, x + dx, z, top + 0.86, top + 0.93, rad + 0.035, "chrome", n=10)                # collar on the cap
        b.prism(A(x + dx, wall_z, top + 2.25), A(x + dx, wall_z - side * 0.06, top + 2.25), ngon(rad + 0.05, 10), "armour_dark")   # wall flange
    # readout pedestal on the aisle side
    px, pz = x + 1.05, z - side * 1.75
    b.prism(A(px, pz, F + 0.05), A(px, pz, F + 0.95), rect(0.16, 0.16, 0.03), "steel_rough")
    b.prism(A(px, pz, F), A(px, pz, F + 0.05), rect(0.36, 0.36, 0.04), "armour_dark")
    head = [A(px - 0.24, pz + side * 0.10, F + 0.92), A(px + 0.24, pz + side * 0.10, F + 0.92),
            A(px + 0.24, pz - side * 0.12, F + 1.24), A(px - 0.24, pz - side * 0.12, F + 1.24)]
    tilt = D(dz=-side * 0.82, dy=0.57)
    b.face(head, "panel_dark", size=(0.5, 0.4), out=-tilt)                                     # back of the readout
    b.face([p + tilt * 0.035 for p in head], None, mat=M_RED if is_open else M_SCREEN, out=tilt)   # its screen
    for i in range(4):
        q = [head[i], head[(i + 1) % 4], head[(i + 1) % 4] + tilt * 0.035, head[i] + tilt * 0.035]
        b.face(q, "armour_dark", size=(0.4, 0.05), out=((q[0] + q[1]) / 2 - sum(head, Vector()) / 4))
    # yellow keep-clear frame on the floor round the pod
    r = 1.62
    for (ax, az, bx, bz) in ((-r, -r, r, -r + 0.14), (-r, r - 0.14, r, r), (-r, -r + 0.14, -r + 0.14, r - 0.14), (r - 0.14, -r + 0.14, r, r - 0.14)):
        block(b, (x + ax, z + az, F), (x + bx, z + bz, F + 0.035), "paint_yellow", tile=1.6, skip="y")
    # collision: an eight-sided post the size of the pod
    c.prism(A(x, z, F), A(x, z, top + 0.86), ngon(1.3, 8), None)
    c.prism(A(px, pz, F), A(px, pz, F + 1.25), rect(0.5, 0.36), None)


def build_room():
    root = kit.new_root("LabRoom")
    b, c = kit.Builder(), kit.Builder()
    F, H = FLOOR, CEIL - FLOOR
    into = D(dx=1)

    # ---- floor: a grating walkway down the middle between yellow kerbs, steel plate either side
    AISLE = 1.7
    grating(b, X0, X1 - 3.2, -AISLE, AISLE, F)
    for s in (-1, 1):
        z0, z1 = sorted((s * (AISLE + 0.12), s * HALF_W))
        plane(b, A(X0, z0, F), D(dx=X1 - X0), D(dz=z1 - z0), "steel_rough", UP, tile=1.9)
        z0, z1 = sorted((s * AISLE, s * (AISLE + 0.12)))
        block(b, (X0, z0, F - 0.05), (X1 - 3.2, z1, F + 0.035), "paint_yellow", tile=2.5, skip="y")
    plane(b, A(X1 - 3.2, -AISLE - 0.12, F), D(dx=3.2), D(dz=2 * AISLE + 0.24), "steel_rough", UP, tile=1.9)
    # the doorway: reveal through the wall, threshold plate and a hazard strip either side of the walkway
    for s in (-1, 1):
        plane(b, A(62.95, s * DOOR_HALF, F), D(dx=X0 - 62.95), D(dy=DOOR_TOP - F), "steel_dark", D(dz=-s), tile=2.2)
        z0, z1 = sorted((s * (AISLE + 0.12), s * DOOR_HALF))
        block(b, (X0 + 0.5, z0, F), (X0 + 1.1, z1, F + 0.035), "hazard_stripes", tile=2.0, skip="y")
    plane(b, A(62.95, -DOOR_HALF, DOOR_TOP), D(dx=X0 - 62.95), D(dz=2 * DOOR_HALF), "steel_dark", -UP, tile=2.2)
    plane(b, A(63.09, -DOOR_HALF, F), D(dx=X0 - 63.09), D(dz=2 * DOOR_HALF), "armour_dark", UP, tile=2.0)   # starts where the catwalk stops

    # ---- walls
    wall_run(b, A(X0, -HALF_W, F), D(dx=1), D(dz=1), X1 - X0, BAYS_X)          # the -Z side
    wall_run(b, A(X1, HALF_W, F), D(dx=-1), D(dz=-1), X1 - X0, BAYS_X)         # the +Z side
    wall_run(b, A(X1, -HALF_W, F), D(dz=1), D(dx=-1), 2 * HALF_W, 6, ends=False)   # back
    for s in (-1, 1):                                                          # door wall, either side of the doorway
        z0 = s * HALF_W if s < 0 else DOOR_HALF + 0.42
        wall_run(b, A(X0, z0, F), D(dz=1), into, HALF_W - DOOR_HALF - 0.42, 1, ends=False)
    # door surround: heavy chamfered jambs and header, hazard plates, warning light
    for s in (-1, 1):
        z = s * (DOOR_HALF + 0.21)
        b.prism(A(X0 + 0.16, z, F), A(X0 + 0.16, z, DOOR_TOP), rect(0.42, 0.42, 0.05), "armour_dark")
        panel(b, A(X0 + 0.37, z - 0.15, F + 0.4), D(dz=0.30), D(dy=2.6), into, "hazard_stripes", proud=0.03, bevel=0.02)
    beam(b, A(X0 + 0.16, -DOOR_HALF - 0.46, DOOR_TOP + 0.19), A(X0 + 0.16, DOOR_HALF + 0.46, DOOR_TOP + 0.19), 0.46, 0.36, "armour_dark", ch=0.05)
    plane(b, A(X0, -DOOR_HALF - 0.42, DOOR_TOP), D(dz=2 * DOOR_HALF + 0.84), D(dy=CEIL - DOOR_TOP), "steel_dark", into, tile=3.0)
    for z in (-2.4, 2.4):                                                      # warning lights over the door
        b.prism(A(X0 + 0.39, z, DOOR_TOP + 0.19), A(X0 + 0.47, z, DOOR_TOP + 0.19), ngon(0.15, 10), "armour_dark")
        b.prism(A(X0 + 0.47, z, DOOR_TOP + 0.19), A(X0 + 0.62, z, DOOR_TOP + 0.19), ngon(0.11, 10), None, mat=M_RED)
    # door control panel beside the door
    cz = -DOOR_HALF - 0.95
    b.prism(A(X0 + 0.10, cz, F + 1.05), A(X0 + 0.10, cz, F + 1.75), rect(0.5, 0.14, 0.025), "panel_dark")
    plane(b, A(X0 + 0.18, cz - 0.17, F + 1.32), D(dz=0.34), D(dy=0.30), None, into, mat=M_SCREEN)

    # ---- ceiling: dark deck, cross beams at every bay, two long beams, light fittings between
    plane(b, A(X0, -HALF_W, CEIL), D(dx=X1 - X0), D(dz=2 * HALF_W), "panel_dark", -UP, tile=2.7)
    for k in range(1, BAYS_X):
        x = X0 + BAY * k
        beam(b, A(x, -HALF_W + 0.15, CEIL - 0.18), A(x, HALF_W - 0.15, CEIL - 0.18), 0.22, 0.34, "armour_dark", ch=0.03)
    for z in (-3.75, 3.75):
        beam(b, A(X0 + 0.05, z, CEIL - 0.11), A(X1 - 0.05, z, CEIL - 0.11), 0.16, 0.22, "steel_rough", ch=0.025)
    for k in range(BAYS_X):
        xm = X0 + BAY * (k + 0.5)
        for z in (-1.9, 1.9):
            beam(b, A(xm - 0.95, z, CEIL - 0.07), A(xm + 0.95, z, CEIL - 0.07), 0.52, 0.14, "panel_dark", ch=0.03)
            beam(b, A(xm - 0.86, z, CEIL - 0.165), A(xm + 0.86, z, CEIL - 0.165), 0.36, 0.05, None, ch=0.0, mat=M_LIGHT)
    # ventilation duct down one side, with flanges, hangers and outlet grilles
    dz, dy = 6.25, CEIL - 0.95
    b.prism(A(X0 + 0.3, dz, dy), A(X1 - 0.3, dz, dy), ngon(0.46, 16), "armour_light", smooth=True)
    for k in range(BAYS_X + 1):
        x = min(max(X0 + BAY * k, X0 + 0.42), X1 - 0.42)
        b.prism(A(x - 0.04, dz, dy), A(x + 0.04, dz, dy), ngon(0.52, 16), "steel_rough", smooth=True)
        for s in (-1, 1):
            b.prism(A(x, dz + s * 0.36, dy + 0.30), A(x, dz + s * 0.36, CEIL), rect(0.05, 0.03), "steel_dark")
    for k in range(BAYS_X):
        xm = X0 + BAY * (k + 0.5)
        block(b, (xm - 0.42, dz - 0.36, dy - 0.56), (xm + 0.42, dz + 0.02, dy - 0.40), "armour_dark", tile=1.5, skip="y")
        plane(b, A(xm - 0.42, dz - 0.36, dy - 0.56), D(dx=0.84), D(dz=0.38), "vent_cover", -UP, tile=2.0)
    # pipework down the other side
    for off, rad, cell in ((0.0, 0.09, "paint_red"), (0.26, 0.065, "armour_light"), (0.46, 0.05, "paint_yellow")):
        b.prism(A(X0 + 0.2, -6.55 + off, CEIL - 0.55), A(X1 - 0.2, -6.55 + off, CEIL - 0.55), ngon(rad, 10), cell, smooth=True)
    for k in range(BAYS_X + 1):
        x = min(max(X0 + BAY * k, X0 + 0.3), X1 - 0.3)
        beam(b, A(x, -6.75, CEIL - 0.67), A(x, -5.93, CEIL - 0.67), 0.06, 0.05, "steel_dark", ch=0.0)
        for z in (-6.70, -5.98):
            b.prism(A(x, z, CEIL - 0.67), A(x, z, CEIL), rect(0.04, 0.04), "steel_dark")

    # ---- the pods: three down each side; the pair nearest the door stand open
    for s in (-1, 1):
        for k, x in enumerate((X0 + 3.4, X0 + 7.3, X0 + 11.2)):
            pod(b, c, x, s * 4.75, s, is_open=(k == 0))

    # ---- back of the room: control desk, monitor wall, server cabinets
    dx0, dx1 = X1 - 1.75, X1 - 0.75
    beam(b, A((dx0 + dx1) / 2, -3.1, F + 0.46), A((dx0 + dx1) / 2, 3.1, F + 0.46), dx1 - dx0, 0.80, "panel_dark", ch=0.04)
    beam(b, A((dx0 + dx1) / 2, -3.2, F + 0.03), A((dx0 + dx1) / 2, 3.2, F + 0.03), dx1 - dx0 + 0.12, 0.06, "armour_dark", ch=0.02)
    slope = [(dx0 + 0.04, F + 0.90), (dx1 - 0.22, F + 1.22)]                    # the sloping top of the desk
    sn = D(dx=-0.39, dy=0.92)
    cuts = [-3.0, -2.85, -1.15, -1.0, 1.0, 1.15, 2.85, 3.0]
    for i, (z0, z1) in enumerate(zip(cuts, cuts[1:])):
        q = [A(slope[0][0], z0, slope[0][1]), A(slope[0][0], z1, slope[0][1]), A(slope[1][0], z1, slope[1][1]), A(slope[1][0], z0, slope[1][1])]
        if i % 2:
            b.face(q, None, mat=M_SCREEN, out=sn)
        else:
            b.face(q, "armour_dark", size=(0.3, 0.6), out=sn)
    b.face([A(slope[0][0], -3.0, F + 0.86), A(slope[0][0], 3.0, F + 0.86), A(slope[0][0], 3.0, slope[0][1]), A(slope[0][0], -3.0, slope[0][1])], "armour_dark", size=(1.5, 0.1), out=D(dx=-1))
    block(b, (slope[1][0], -3.0, F + 0.86), (dx1, 3.0, slope[1][1]), "panel_dark", tile=2.0, skip="yx")
    for z in (-3.0, 3.0):
        b.face([A(slope[0][0], z, F + 0.86), A(slope[1][0], z, F + 0.86), A(slope[1][0], z, slope[1][1]), A(slope[0][0], z, slope[0][1])], "panel_dark", size=(0.7, 0.4), out=D(dz=z))
    for z in (-2.2, 0.0, 2.2):                                                  # three wall monitors, in frames
        y0, y1, w, bx = F + 2.0, F + 3.5, 1.0, X1 - 0.13
        for (p0, p1) in ((A(bx, z - w, y0), A(bx, z + w, y0)), (A(bx, z - w, y1), A(bx, z + w, y1))):
            beam(b, p0, p1, 0.14, 0.10, "armour_dark", ch=0.02)
        for zz in (z - w + 0.05, z + w - 0.05):
            b.prism(A(bx, zz, y0 + 0.05), A(bx, zz, y1 - 0.05), rect(0.10, 0.14, 0.02), "armour_dark")
        plane(b, A(bx - 0.02, z - w + 0.10, y0 + 0.05), D(dz=2 * w - 0.20), D(dy=y1 - y0 - 0.10), None, D(dx=-1), mat=M_SCREEN)
    for s in (-1, 1):                                                           # server cabinets in the back corners
        for k in range(2):
            z = s * (4.6 + k * 1.05)
            x = X1 - 0.75
            b.prism(A(x, z, F + 0.06), A(x, z, F + 2.45), rect(0.9, 0.92, 0.035), "armour_dark")
            b.prism(A(x, z, F), A(x, z, F + 0.06), rect(0.86, 0.84), "steel_dark")
            panel(b, A(x - 0.47, z - 0.36, F + 0.30), D(dz=0.72), D(dy=1.55), D(dx=-1), "vent_cover", proud=0.04, bevel=0.03, tile=1.2)
            plane(b, A(x - 0.50, z - 0.30, F + 2.02), D(dz=0.60), D(dy=0.07), None, D(dx=-1), mat=M_GLOW)
            b.prism(A(x - 0.49, z + 0.30, F + 1.1), A(x - 0.55, z + 0.30, F + 1.1), ngon(0.03, 6), "chrome")           # door handle
            c.prism(A(x, z, F), A(x, z, F + 2.45), rect(0.9, 0.92), None)
    b.finish("LabRoom", root)

    # ---- collision: floor (through the doorway), ceiling, walls, door surround, desk
    block(c, (62.95, -DOOR_HALF, F - 0.4), (X0 + 0.01, DOOR_HALF, F), None, tile=99)
    block(c, (X0, -HALF_W - 0.3, F - 0.4), (X1 + 0.3, HALF_W + 0.3, F), None, tile=99)
    block(c, (X0, -HALF_W - 0.3, CEIL), (X1 + 0.3, HALF_W + 0.3, CEIL + 0.3), None, tile=99)
    block(c, (X1 - 0.06, -HALF_W - 0.3, F), (X1 + 0.3, HALF_W + 0.3, CEIL), None, tile=99)
    for s in (-1, 1):
        z = sorted((s * (HALF_W - 0.06), s * (HALF_W + 0.3)))
        block(c, (X0 - 0.3, z[0], F), (X1, z[1], CEIL), None, tile=99)
        z = sorted((s * DOOR_HALF, s * HALF_W))
        block(c, (X0 - 0.3, z[0], F), (X0 + 0.37, z[1], CEIL), None, tile=99)
    block(c, (X0 - 0.3, -DOOR_HALF, DOOR_TOP), (X0 + 0.37, DOOR_HALF, CEIL), None, tile=99)
    block(c, (dx0, -3.2, F), (dx1, 3.2, F + 1.25), None, tile=99)
    finish_collider(c, "LabRoom", root)
    kit.export(root, "lab_room.gltf")


# ================================================================== the blast door
def build_leaf(side, filename):
    """One leaf of the blast door: a thick slab with a framed, ribbed face on both sides, the
    hazard band the other doors carry, and locking bolts down the edge where the two leaves meet."""
    root = kit.new_root("DoorLeaf")
    b, c = kit.Builder(), kit.Builder()
    x0, x1 = LEAF
    z0, z1 = (0.0, DOOR_HALF + 0.06) if side > 0 else (-DOOR_HALF - 0.06, 0.0)
    y0, y1 = FLOOR, DOOR_TOP + 0.12
    block(b, (x0, z0, y0), (x1, z1, y1), "panel_dark", tile=2.4)
    meet = 0.0
    for X, n in ((x0, D(dx=-1)), (x1, D(dx=1))):                 # both faces: arena side and lab side
        f = X + n.dot(D(dx=1)) * 0.03                            # centre plane of the raised work
        zl, zh = z0 + 0.09, z1 - 0.09
        for y in (y0 + 0.09, y1 - 0.09):                         # frame: top and bottom
            beam(b, A(f, zl - 0.09, y), A(f, zh + 0.09, y), 0.06, 0.18, "armour_dark", ch=0.02)
        for z in (zl, zh):                                       # frame: both edges
            b.prism(A(f, z, y0 + 0.18), A(f, z, y1 - 0.18), rect(0.18, 0.06, 0.02), "armour_dark")
        for y in (y0 + 2.0, y0 + 6.6):                           # stiffening ribs
            beam(b, A(f, zl + 0.09, y), A(f, zh - 0.09, y), 0.06, 0.14, "steel_rough", ch=0.02)
        panel(b, A(X, zl + 0.09, 26.0) if n.dot(D(dx=1)) > 0 else A(X, zh - 0.09, 26.0),
              D(dz=(zh - zl - 0.18) * (1 if n.dot(D(dx=1)) > 0 else -1)), D(dy=1.0), n, "hazard_stripes", proud=0.04, bevel=0.03, tile=3.0)
        for k in range(6):                                       # bolt heads down both edges of the frame
            y = y0 + 0.7 + k * (y1 - y0 - 1.4) / 5
            for z in (zl, zh):
                b.prism(A(f + n.dot(D(dx=1)) * 0.03, z, y), A(f + n.dot(D(dx=1)) * 0.055, z, y), ngon(0.045, 6), "chrome")
    for k in range(4):                                           # locking bolts where the leaves meet
        y = y0 + 1.1 + k * 2.2
        zc = meet + side * 0.22
        b.prism(A((x0 + x1) / 2 + 0.12, zc - side * 0.20, y), A((x0 + x1) / 2 + 0.12, zc + side * 0.20, y), ngon(0.06, 8), "chrome", smooth=True)
        block(b, ((x0 + x1) / 2 + 0.08, min(zc - 0.12, zc + 0.12), y - 0.11), ((x0 + x1) / 2 + 0.17, max(zc - 0.12, zc + 0.12), y + 0.11), "armour_dark", tile=1.0, skip="x")
    b.finish("DoorLeaf", root)
    block(c, (x0 - 0.06, z0, y0), (x1 + 0.10, z1, y1), None, tile=99)
    finish_collider(c, "DoorLeaf", root)
    kit.export(root, filename)


if __name__ == "__main__":
    build_room()
    build_leaf(1, "door_leaf_a.gltf")
    build_leaf(-1, "door_leaf_b.gltf")
    print("LAB DONE")
