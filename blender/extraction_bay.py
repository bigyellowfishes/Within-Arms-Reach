"""The extraction point at the top of the wall: an airlock, a rooftop landing pad and the dropship
that takes the escaped test subjects away. Modelled to the same standard as the starting lab, from
the same builder, atlas and helpers (blender/modules.py, blender/lab_room.py).

Run from the scene folder (Blender 4.2 or newer, or the bpy Python module):
  blender --background --factory-startup --python blender/extraction_bay.py -- .

Writes assets/models/extraction/bay.gltf and dropship.gltf. Both are built at the starting lab's
height, in the same room space as blender/lab_room.py (X from the arena centre towards the door
wall, Z along the wall, Y up), and src/extraction.ts raises them to the top ring. The extraction
door's leaves are the starting lab's own (assets/models/start/door_leaf_a.gltf and _b).

  the airlock   X 63.45 to 67.5: the extraction door opens into a short steel airlock with green
                beacons, which opens through a big hangar portal on to the pad
  the pad       X 67.5 to 79.6, Z -15.6 to 15.6, open to the night sky: steel deck plate with
                landing markings, edge lights, railings and four floodlight masts. Invisible walls
                round its open sides stop anyone falling out of the scene
  the dropship  a heavy VTOL transport across the pad, side-on to the airlock, its side ramp
                down towards the portal: 22.7 m long, two ducted fans on its back. Its cabin is
                the extraction point: src/extraction.ts inExtraction() is its inside.
                It is a separate model so that the scene can lift it off at the end of a round

Collision is separate invisible *_collider meshes: plain blocks only.
The tallest point (the dropship's tail fins, lifted off) stays under the scene's height limit.
"""
import math
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
_argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
ROOT = os.path.abspath(_argv[0] if _argv else ".")
sys.path.insert(0, HERE)
sys.argv = [sys.argv[0], "--", ROOT]

import bpy                        # noqa: E402
from mathutils import Vector      # noqa: E402

import lab_room as room           # noqa: E402  (the starting lab's generator, used as a library)
import modules as kit             # noqa: E402

kit.OUT_DIR = os.path.join(ROOT, "assets/models/extraction")
A, D, UP = room.A, room.D, room.UP
plane, panel, beam, block, drum = room.plane, room.panel, room.beam, room.block, room.drum
rect, ngon = kit.rect, kit.ngon

F = room.FLOOR                     # 22.4: the deck, level with the top ring once raised
DOOR_HALF, DOOR_TOP, CEIL = room.DOOR_HALF, room.DOOR_TOP, room.CEIL
X0 = room.X0                       # inner face of the door wall
XA = 67.5                          # end of the airlock, the facade, the start of the pad
XP = 79.6                          # outer edge of the pad (the parcel edge is at 80)
ZP = 15.6                          # the pad's half width (the scene's parcels end at 16)
HW = room.HALF_W                   # the airlock's half width, as the lab's
PORTAL_HALF, PORTAL_TOP = 5.4, F + 6.6     # the opening from the airlock on to the pad
FACADE_TOP = F + 11.0
INTO = D(dx=1)

# ---- materials of its own
M_GREEN = kit.lamp_material("ExtractGreen", (0.3, 1.0, 0.45), 6.0)     # the way out
M_RED = room.M_RED
M_LAMP = room.M_LIGHT
M_SCREEN = room.M_SCREEN
M_ENGINE = kit.lamp_material("EngineGlow", (0.35, 0.75, 1.0), 7.0)     # the dropship's fans
M_NAV_R = kit.lamp_material("NavRed", (1.0, 0.1, 0.05), 8.0)
M_NAV_G = kit.lamp_material("NavGreen", (0.1, 1.0, 0.2), 8.0)
M_WHITE = kit.lamp_material("NavWhite", (1.0, 1.0, 1.0), 8.0)


def canopy():
    m = bpy.data.materials.new("Canopy")
    m.use_nodes = True
    p = m.node_tree.nodes["Principled BSDF"]
    p.inputs["Base Color"].default_value = (0.02, 0.05, 0.07, 1)
    p.inputs["Roughness"].default_value = 0.05
    p.inputs["Metallic"].default_value = 0.6
    return m


M_CANOPY = canopy()


def P(X, Z, Y):
    return A(X, Z, Y)


def box(b, lo, hi, cell, tile=2.0, mat=None, skip=""):
    block(b, lo, hi, cell, tile=tile, mat=mat, skip=skip)


def cbox(c, lo, hi):
    block(c, lo, hi, None, tile=99)


# ================================================================== the airlock and the facade
def airlock(b, c):
    # floor: grating walkway between kerbs, as the lab's, and steel plate either side
    AISLE = 2.2
    room.grating(b, X0, XA, -AISLE, AISLE, F)
    for s in (-1, 1):
        z0, z1 = sorted((s * (AISLE + 0.12), s * HW))
        plane(b, A(X0, z0, F), D(dx=XA - X0), D(dz=z1 - z0), "steel_rough", UP, tile=1.9)
        z0, z1 = sorted((s * AISLE, s * (AISLE + 0.12)))
        box(b, (X0, z0, F - 0.05), (XA, z1, F + 0.035), "paint_green" if False else "paint_yellow", tile=2.5, skip="y")
    # the doorway reveal and threshold, as the lab's
    for s in (-1, 1):
        plane(b, A(62.95, s * DOOR_HALF, F), D(dx=X0 - 62.95), D(dy=DOOR_TOP - F), "steel_dark", D(dz=-s), tile=2.2)
    plane(b, A(62.95, -DOOR_HALF, DOOR_TOP), D(dx=X0 - 62.95), D(dz=2 * DOOR_HALF), "steel_dark", -UP, tile=2.2)
    plane(b, A(63.09, -DOOR_HALF, F), D(dx=X0 - 63.09), D(dz=2 * DOOR_HALF), "armour_dark", UP, tile=2.0)

    # side walls (lab panelling), the door wall either side of the doorway, and the portal wall
    room.wall_run(b, A(X0, -HW, F), D(dx=1), D(dz=1), XA - X0, 2)
    room.wall_run(b, A(XA, HW, F), D(dx=-1), D(dz=-1), XA - X0, 2)
    for s in (-1, 1):
        z0 = s * HW if s < 0 else DOOR_HALF + 0.42
        room.wall_run(b, A(X0, z0, F), D(dz=1), INTO, HW - DOOR_HALF - 0.42, 1, ends=False)
        # the pad end, either side of the portal (facing back into the airlock)
        z0 = s * PORTAL_HALF if s < 0 else HW
        za = -1 if s < 0 else -1
        plane(b, A(XA, -HW if s < 0 else PORTAL_HALF, F), D(dz=HW - PORTAL_HALF), D(dy=CEIL - F), "panel_dark", D(dx=-1), tile=2.6)
    plane(b, A(XA, -PORTAL_HALF, PORTAL_TOP), D(dz=2 * PORTAL_HALF), D(dy=CEIL - PORTAL_TOP), "panel_dark", D(dx=-1), tile=2.6)
    plane(b, A(X0, -DOOR_HALF - 0.42, DOOR_TOP), D(dz=2 * DOOR_HALF + 0.84), D(dy=CEIL - DOOR_TOP), "steel_dark", INTO, tile=3.0)
    # door surround on the inside, as the lab's
    for s in (-1, 1):
        z = s * (DOOR_HALF + 0.21)
        b.prism(A(X0 + 0.16, z, F), A(X0 + 0.16, z, DOOR_TOP), rect(0.42, 0.42, 0.05), "armour_dark")
    beam(b, A(X0 + 0.16, -DOOR_HALF - 0.46, DOOR_TOP + 0.19), A(X0 + 0.16, DOOR_HALF + 0.46, DOOR_TOP + 0.19), 0.46, 0.36, "armour_dark", ch=0.05)

    # ceiling: dark deck, two cross beams, and green rotating-beacon housings down the middle
    plane(b, A(X0, -HW, CEIL), D(dx=XA - X0), D(dz=2 * HW), "panel_dark", -UP, tile=2.7)
    for x in (X0 + 1.35, X0 + 2.7):
        beam(b, A(x, -HW + 0.15, CEIL - 0.18), A(x, HW - 0.15, CEIL - 0.18), 0.22, 0.34, "armour_dark", ch=0.03)
    for z in (-3.2, 0.0, 3.2):
        xm = (X0 + XA) / 2
        drum(b, xm, z, CEIL - 0.25, CEIL, 0.32, "armour_dark")
        drum(b, xm, z, CEIL - 0.55, CEIL - 0.25, 0.22, None, mat=M_GREEN)
        drum(b, xm, z, CEIL - 0.60, CEIL - 0.55, 0.25, "chrome")
    # decontamination nozzles along both walls: a manifold pipe with spray heads
    for s in (-1, 1):
        z = s * (HW - 0.35)
        b.prism(A(X0 + 0.3, z, F + 6.2), A(XA - 0.3, z, F + 6.2), ngon(0.08, 10), "chrome", smooth=True)
        for k in range(5):
            x = X0 + 0.6 + k * (XA - X0 - 1.2) / 4
            b.prism(A(x, z, F + 6.2), A(x, z - s * 0.28, F + 6.0), ngon(0.05, 8), "steel_rough")
            drum(b, x, z - s * 0.30, F + 5.88, F + 6.0, 0.08, "armour_dark", n=10)
    # green light strips on the walls pointing the way out
    for s in (-1, 1):
        z = s * (HW - 0.09)
        plane(b, A(X0 + 0.4, z, F + 1.0), D(dx=XA - X0 - 0.8), D(dy=0.10), None, D(dz=-s), mat=M_GREEN)

    # ---- collision: floor, ceiling, side walls, door wall, portal wall
    cbox(c, (62.95, -DOOR_HALF, F - 0.4), (X0 + 0.01, DOOR_HALF, F))
    cbox(c, (X0, -HW - 0.3, F - 0.4), (XA, HW + 0.3, F))
    cbox(c, (X0, -HW - 0.3, CEIL), (XA, HW + 0.3, CEIL + 0.3))
    for s in (-1, 1):
        z = sorted((s * (HW - 0.06), s * (HW + 0.3)))
        cbox(c, (X0 - 0.3, z[0], F), (XA, z[1], CEIL))
        z = sorted((s * DOOR_HALF, s * HW))
        cbox(c, (X0 - 0.3, z[0], F), (X0 + 0.37, z[1], CEIL))
        z = sorted((s * PORTAL_HALF, s * HW))
        cbox(c, (XA - 0.2, z[0], F), (XA + 0.6, z[1], CEIL))
    cbox(c, (X0 - 0.3, -DOOR_HALF, DOOR_TOP), (X0 + 0.37, DOOR_HALF, CEIL))
    cbox(c, (XA - 0.2, -PORTAL_HALF, PORTAL_TOP), (XA + 0.6, PORTAL_HALF, CEIL))


def facade(b, c):
    """The outside of the airlock block, facing the pad: a tall armoured wall the width of the
    pad with the portal in it, framed in hazard stripes, a green light bar and the beacons."""
    out = D(dx=1)
    XF = XA + 0.6                      # its outer face
    bays = [(-ZP, -PORTAL_HALF - 0.9), (PORTAL_HALF + 0.9, ZP)]
    # the wall either side of the portal, and above it: rows of armour panels between ribs
    for z0, z1 in bays:
        n = max(1, round((z1 - z0) / 3.4))
        w = (z1 - z0) / n
        plane(b, A(XF, z0, F), D(dz=z1 - z0), D(dy=FACADE_TOP - F), "steel_dark", out, tile=3.0)
        for k in range(n):
            za = z0 + w * k + 0.12
            for y0, y1, cell in ((0.15, 1.3, "armour_dark"), (1.42, 5.6, "armour_light"), (5.72, 9.6, "armour_light"), (9.72, 10.85, "panel_dark")):
                panel(b, A(XF, za, F + y0), D(dz=w - 0.24), D(dy=y1 - y0), out, cell, proud=0.06, bevel=0.05)
        for k in range(n + 1):
            z = z0 + w * k
            b.prism(A(XF + 0.07, z, F), A(XF + 0.07, z, FACADE_TOP), rect(0.22, 0.16, 0.03), "steel_rough")
    zl, zh = -PORTAL_HALF - 0.9, PORTAL_HALF + 0.9
    plane(b, A(XF, zl, PORTAL_TOP + 0.9), D(dz=zh - zl), D(dy=FACADE_TOP - PORTAL_TOP - 0.9), "steel_dark", out, tile=3.0)
    panel(b, A(XF, zl + 0.12, PORTAL_TOP + 1.9), D(dz=zh - zl - 0.24), D(dy=FACADE_TOP - PORTAL_TOP - 2.05), out, "armour_light", proud=0.06, bevel=0.05)
    # the portal: deep chamfered frame, hazard jambs, header with a green light bar
    for s in (-1, 1):
        z = s * (PORTAL_HALF + 0.45)
        b.prism(A(XF + 0.15, z, F), A(XF + 0.15, z, PORTAL_TOP + 0.9), rect(0.9, 0.5, 0.08), "armour_dark")
        panel(b, A(XF + 0.40, z - 0.3, F + 0.2), D(dz=0.6), D(dy=PORTAL_TOP - F - 0.4), out, "hazard_stripes", proud=0.03, bevel=0.02)
        plane(b, A(XA, s * PORTAL_HALF, F), D(dx=XF - XA + 0.4), D(dy=PORTAL_TOP - F), "steel_dark", D(dz=-s), tile=2.2)
    beam(b, A(XF + 0.15, zl - 0.1, PORTAL_TOP + 0.45), A(XF + 0.15, zh + 0.1, PORTAL_TOP + 0.45), 0.5, 0.9, "armour_dark", ch=0.08)
    plane(b, A(XA, -PORTAL_HALF, PORTAL_TOP), D(dx=XF - XA + 0.4), D(dz=2 * PORTAL_HALF), "steel_dark", -UP, tile=2.2)
    plane(b, A(XF + 0.41, -PORTAL_HALF + 0.3, PORTAL_TOP + 0.55), D(dz=2 * PORTAL_HALF - 0.6), D(dy=0.16), None, out, mat=M_GREEN)
    panel(b, A(XF + 0.41, -PORTAL_HALF + 0.2, PORTAL_TOP + 0.08), D(dz=2 * PORTAL_HALF - 0.4), D(dy=0.32), out, "hazard_stripes", proud=0.02, bevel=0.02)
    # a sill plate under the portal, flush with the pad
    plane(b, A(XA, -PORTAL_HALF, F + 0.005), D(dx=XF - XA + 0.4), D(dz=2 * PORTAL_HALF), "armour_dark", UP, tile=2.0)
    # beacons either side of the portal and a pair of work lights over it
    for s in (-1, 1):
        z = s * (PORTAL_HALF + 1.6)
        b.prism(A(XF, z, PORTAL_TOP + 1.1), A(XF + 0.25, z, PORTAL_TOP + 1.1), rect(0.5, 0.5, 0.05), "armour_dark")
        drum(b, XF + 0.25, z, PORTAL_TOP + 1.35, PORTAL_TOP + 1.8, 0.18, None, mat=M_GREEN)
        drum(b, XF + 0.25, z, PORTAL_TOP + 1.8, PORTAL_TOP + 1.88, 0.2, "chrome")
        b.prism(A(XF + 0.25, z, PORTAL_TOP + 1.1), A(XF + 0.25, z, PORTAL_TOP + 1.35), ngon(0.2, 12), "armour_dark")
    for z in (-2.6, 2.6):
        b.prism(A(XF, z, FACADE_TOP - 1.2), A(XF + 0.9, z, FACADE_TOP - 1.6), rect(0.16, 0.16), "steel_rough")
        b.prism(A(XF + 0.75, z, FACADE_TOP - 1.65), A(XF + 1.05, z, FACADE_TOP - 1.95), rect(0.9, 0.5, 0.06), "armour_dark")
        plane(b, A(XF + 0.93, z - 0.38, FACADE_TOP - 2.05), D(dz=0.76), D(dx=-0.3, dy=0.36), None, D(dx=0.4, dy=-0.9), mat=M_LAMP)
    # a coping along the top, and pipes and a ladder for character
    beam(b, A(XF + 0.25, -ZP, FACADE_TOP), A(XF + 0.25, ZP, FACADE_TOP), 0.9, 0.35, "armour_dark", ch=0.05)
    for off, rad, cell in ((0.0, 0.14, "paint_red"), (0.36, 0.10, "armour_light")):
        z = -ZP + 1.0 + off
        b.prism(A(XF + 0.3, z, F + 0.3), A(XF + 0.3, z, FACADE_TOP - 0.1), ngon(rad, 12), cell, smooth=True)
        for y in (F + 2.5, F + 6.0, F + 9.5):
            b.prism(A(XF, z, y), A(XF + 0.36, z, y), rect(0.08, 0.06), "steel_dark")
    # sides and back of the block, plain (seen only past the pad's corners)
    for s in (-1, 1):
        plane(b, A(X0, s * ZP, F), D(dx=XF - X0), D(dy=FACADE_TOP - F), "steel_dark", D(dz=s), tile=3.0)
    plane(b, A(X0, -ZP, FACADE_TOP + 0.175), D(dx=XF - X0), D(dz=2 * ZP), "steel_dark", UP, tile=3.0)

    cbox(c, (XA, -ZP, F), (XF + 0.3, -PORTAL_HALF, FACADE_TOP))
    cbox(c, (XA, PORTAL_HALF, F), (XF + 0.3, ZP, FACADE_TOP))
    cbox(c, (XA, -PORTAL_HALF, PORTAL_TOP), (XF + 0.3, PORTAL_HALF, FACADE_TOP))


# ================================================================== the pad
def pad(b, c):
    XF = XA + 0.6
    top = F
    # the deck: steel plate cut into large plates, with a thick fascia round the edge
    plane(b, A(XA, -ZP, top), D(dx=XP - XA), D(dz=2 * ZP), "steel_dark", UP, tile=2.4)
    # plate seams across the deck
    for k in range(1, 6):
        x = XA + k * (XP - XA) / 6
        box(b, (x - 0.03, -ZP + 0.6, top), (x + 0.03, ZP - 0.6, top + 0.008), "rubber", tile=1.0, skip="y")
    for z in (-10.4, -5.2, 5.2, 10.4):
        box(b, (XA + 0.6, z - 0.03, top), (XP - 0.6, z + 0.03, top + 0.008), "rubber", tile=1.0, skip="y")
    for (lo, hi, n) in (((XA, -ZP - 0.3, top - 0.7), (XP + 0.3, ZP + 0.3, top), None),):
        box(b, lo, (hi[0], hi[1], top - 0.005), "armour_dark", tile=2.6, skip="Yx")
    # hazard band round the open edges
    box(b, (XP - 0.6, -ZP, top), (XP, ZP, top + 0.02), "hazard_stripes", tile=1.2, skip="y")
    for s in (-1, 1):
        z = sorted((s * (ZP - 0.6), s * ZP))
        box(b, (XF, z[0], top), (XP - 0.6, z[1], top + 0.02), "hazard_stripes", tile=1.2, skip="y")
    # landing markings: a yellow ring and touchdown box round the dropship, and green chevrons
    # from the portal to its ramp
    cx, cz, r = 74.5, 0.0, 5.0
    n = 48
    for k in range(n):
        if k % 8 in (3, 4):
            continue      # broken ring
        t0, t1 = math.tau * k / n, math.tau * (k + 1) / n
        q = [A(cx + r * math.cos(t0), cz + r * math.sin(t0), top + 0.012), A(cx + r * math.cos(t1), cz + r * math.sin(t1), top + 0.012),
             A(cx + (r - 0.28) * math.cos(t1), cz + (r - 0.28) * math.sin(t1), top + 0.012), A(cx + (r - 0.28) * math.cos(t0), cz + (r - 0.28) * math.sin(t0), top + 0.012)]
        b.face(q, "paint_yellow", size=(0.8, 0.28), out=UP)
    for s in (-1, 1):
        z = sorted((s * 2.9, s * 3.1))
        box(b, (69.4, z[0], top), (79.0, z[1], top + 0.012), "paint_white", tile=1.5, skip="y")
    for k in range(3):
        x = XF + 0.5 + k * 0.75
        for s in (-1, 1):
            p = [A(x, s * 0.05, top + 0.014), A(x - 0.55, s * 1.2, top + 0.014), A(x - 0.25, s * 1.2, top + 0.014), A(x + 0.3, s * 0.05, top + 0.014)]
            b.face(p, None, mat=M_GREEN, out=UP)
    # edge lights along the open edges
    def light(x, z, mat):
        drum(b, x, z, top, top + 0.08, 0.16, "armour_dark", n=10)
        drum(b, x, z, top + 0.08, top + 0.2, 0.1, None, mat=mat, n=10)
    for k in range(9):
        z = -ZP + 0.9 + k * (2 * ZP - 1.8) / 8
        light(XP - 0.95, z, M_GREEN if k % 2 else M_WHITE)
    for s in (-1, 1):
        for k in range(4):
            light(XF + 1.4 + k * (XP - XF - 2.6) / 3, s * (ZP - 0.95), M_GREEN if k % 2 else M_WHITE)
    # railings: posts, a top rail and a mid rail, along the three open edges
    def rail(p0, p1):
        L = (Vector(p1) - Vector(p0)).length
        n = max(1, round(L / 2.0))
        for k in range(n + 1):
            p = Vector(p0).lerp(Vector(p1), k / n)
            b.prism(A(p.x, p.y, top), A(p.x, p.y, top + 1.1), rect(0.07, 0.07, 0.01), "paint_yellow")
        for h, rad in ((1.1, 0.045), (0.55, 0.03)):
            b.prism(A(p0[0], p0[1], top + h), A(p1[0], p1[1], top + h), ngon(rad, 8), "paint_yellow", smooth=True)
        b.prism(A(p0[0], p0[1], top + 0.05), A(p1[0], p1[1], top + 0.05), rect(0.02, 0.10), "armour_dark")
    rail((XP - 0.25, -ZP + 0.25), (XP - 0.25, ZP - 0.25))
    for s in (-1, 1):
        rail((XF + 0.2, s * (ZP - 0.25)), (XP - 0.25, s * (ZP - 0.25)))
    # floodlight masts in the four corners, heads turned on the dropship
    for mx, mz in ((XF + 0.9, -ZP + 0.9), (XF + 0.9, ZP - 0.9), (XP - 0.9, -ZP + 0.9), (XP - 0.9, ZP - 0.9)):
        drum(b, mx, mz, top, top + 0.15, 0.42, "armour_dark", n=12)
        b.prism(A(mx, mz, top + 0.15), A(mx, mz, top + 7.2), ngon(0.13, 12), "armour_light", smooth=True)
        for y in (top + 2.4, top + 4.8):
            drum(b, mx, mz, y, y + 0.08, 0.17, "steel_rough", n=12)
        d = Vector((cx - mx, cz - mz)).normalized()
        hx, hz, hy = mx + d.x * 0.4, mz + d.y * 0.4, top + 7.2
        b.prism(A(mx, mz, hy), A(hx, hz, hy), rect(0.12, 0.12), "steel_dark")
        head = [Vector((hx - d.y * 0.55, hz + d.x * 0.55)), Vector((hx + d.y * 0.55, hz - d.x * 0.55))]
        b.prism(A(head[0].x, head[0].y, hy), A(head[1].x, head[1].y, hy), rect(0.5, 0.42, 0.05), "armour_dark")
        fx, fz = hx + d.x * 0.26, hz + d.y * 0.26
        q = [A(fx - d.y * 0.5, fz + d.x * 0.5, hy - 0.17), A(fx + d.y * 0.5, fz - d.x * 0.5, hy - 0.17),
             A(fx + d.y * 0.5, fz - d.x * 0.5, hy + 0.17), A(fx - d.y * 0.5, fz + d.x * 0.5, hy + 0.17)]
        b.face(q, None, mat=M_LAMP, out=D(dx=d.x, dz=d.y))
        drum(b, mx, mz, hy + 0.3, hy + 0.5, 0.09, None, mat=M_RED, n=10)       # aircraft warning light
        c.prism(A(mx, mz, top), A(mx, mz, top + 7.4), rect(0.5, 0.5), None)
    # a fuel point and a crate stack by the facade, so the pad is not bare
    for s, (fz) in ((1, 10.5),):
        box(b, (XF + 0.2, fz - 0.6, top), (XF + 1.1, fz + 0.6, top + 1.6), "paint_red", tile=1.4)
        plane(b, A(XF + 1.11, fz - 0.4, top + 0.9), D(dz=0.8), D(dy=0.5), None, D(dx=1), mat=M_SCREEN)
        b.pipe([A(XF + 1.1, fz + 0.3, top + 0.7), A(XF + 1.6, fz + 0.4, top + 0.15), A(XF + 3.2, fz + 1.2, top + 0.09), A(XF + 4.0, fz + 2.4, top + 0.09)], 0.06, "rubber", n=8)
        cbox(c, (XF + 0.2, fz - 0.6, top), (XF + 1.1, fz + 0.6, top + 1.6))
    for (x, z, w, h) in ((XF + 0.8, -10.8, 1.2, 1.2), (XF + 0.8, -9.4, 1.2, 1.2), (XF + 0.8, -10.1, 1.1, 1.0)):
        y0 = top if h > 1.1 else top + 1.2
        box(b, (x - w / 2, z - w / 2, y0), (x + w / 2, z + w / 2, y0 + h), "armour_light", tile=1.3)
        for yy in (y0 + 0.15, y0 + h - 0.15):
            beam(b, A(x - w / 2 - 0.02, z - w / 2 - 0.02, yy), A(x - w / 2 - 0.02, z + w / 2 + 0.02, yy), 0.04, 0.08, "paint_yellow", ch=0.0)
    cbox(c, (XF + 0.2, -11.4, top), (XF + 1.4, -8.8, top + 2.2))

    # ---- collision: the deck, and tall invisible walls round its open edges
    cbox(c, (XA, -ZP - 0.3, top - 0.7), (XP + 0.3, ZP + 0.3, top))
    cbox(c, (XP - 0.25, -ZP - 0.3, top), (XP + 0.3, ZP + 0.3, top + 9.0))
    for s in (-1, 1):
        z = sorted((s * (ZP - 0.25), s * (ZP + 0.3)))
        cbox(c, (XA, z[0], top), (XP + 0.3, z[1], top + 9.0))


def build_bay():
    root = kit.new_root("ExtractionBay")
    b, c = kit.Builder(), kit.Builder()
    airlock(b, c)
    facade(b, c)
    pad(b, c)
    b.finish("ExtractionBay", root)
    room.finish_collider(c, "ExtractionBay", root)
    kit.export(root, "bay.gltf")
    own_textures("bay.gltf")


# ================================================================== the dropship
# A heavy VTOL transport, lying across the pad side-on to the airlock: its long axis runs along
# Z (nose to +Z, tail to -Z), and a wide side ramp comes down from a door in its flank straight
# towards the portal. Two big ducted fans on its back lift it; two engines in the tail drive it.
# Its cabin (CAB_*) is the extraction point: src/extraction.ts inExtraction() is its inside.
XC = 75.5                          # the hull's centre line (X)
HW_SHIP = 3.0                      # half its width at the middle: flanks at X 72.5 and 78.5
YB, YT = 1.0, 5.8                  # belly and roof above the deck, along the middle
CAB_X0, CAB_X1 = 73.1, 77.9        # the cabin inside: the door side wall .. the far wall
CAB_Z0, CAB_Z1 = -6.6, 6.0         # .. tail bulkhead .. cockpit bulkhead
CAB_FLOOR = F + 1.5
CAB_TOP = F + 5.0
DOOR_Z = 2.7                       # the side door: Z -2.7 to 2.7, from the floor to F + 4.6
DOOR_TOP = F + 4.6
RAMP_X0 = 68.6                     # the ramp's foot on the deck

# Hull stations along Z: (Z, half width, belly, roof) above the deck
STATIONS = [
    (-11.2, 1.05, 2.70, 4.30),
    (-10.3, 1.95, 1.95, 5.05),
    (-8.7, 2.70, 1.25, 5.60),
    (-7.0, 3.00, 1.00, 5.80),
    (-DOOR_Z, 3.00, 1.00, 5.80),
    (DOOR_Z, 3.00, 1.00, 5.80),
    (6.4, 3.00, 1.00, 5.80),
    (7.8, 2.85, 1.05, 5.45),
    (9.0, 2.35, 1.20, 4.75),
    (10.1, 1.65, 1.45, 3.95),
    (10.9, 0.95, 1.75, 3.25),
    (11.45, 0.30, 2.10, 2.70),
]
DOOR_RING = 4                      # the door runs from this station to the next
# where the door's bottom and top fall up the flank, as shares of its straight part (from the
# middle stations, so that every ring has the same points and the door's edges line up)
_c1 = min(0.35 * HW_SHIP, 0.45) * 0.9
_vt = 0.84 * (YT - YB)
DOOR_A0 = (CAB_FLOOR - F - YB - _c1) / (_vt - _c1)
DOOR_A1 = (DOOR_TOP - F - YB - _c1) / (_vt - _c1)


def section(w, yb, yt):
    """The hull's cross-section at one station, as (x offset, y) points round it: a flat belly,
    chamfered chines, straight flanks (the -X one split where the door is), broad shoulders and a
    flat roof. 10 points, the same at every station."""
    h = yt - yb
    c1 = min(0.35 * w, 0.45)
    c2 = min(0.30 * w, 0.9)
    lo, hi = yb + c1 * 0.9, yb + 0.84 * h
    return [(-w + c1, yb), (w - c1, yb), (w, lo), (w, hi), (w - c2, yt), (-w + c2, yt), (-w, hi),
            (-w, lo + (hi - lo) * DOOR_A1), (-w, lo + (hi - lo) * DOOR_A0), (-w, lo)]


def ring_at(Z, w, yb, yt, grow=0.0):
    return [(XC + x, Z, F + y) for x, y in section(w + grow, yb - grow, yt + grow)]


def skin(b, rings, cells, skip=lambda i, j: False):
    """Faces between rings of room-space points (X, Z, Y) round the long axis, pointing outwards."""
    n = len(rings[0])
    for i in range(len(rings) - 1):
        for j in range(n):
            if skip(i, j):
                continue
            k = (j + 1) % n
            q = [rings[i][j], rings[i + 1][j], rings[i + 1][k], rings[i][k]]
            cen = sum((Vector(p) for p in q), Vector()) / 4
            cell = cells(i, j, cen)
            mat = None
            if isinstance(cell, tuple):
                cell, mat = cell
            out = D(dx=cen.x - XC, dy=cen.z - (F + 3.4))
            b.face([A(*p) for p in q], cell, mat=mat, size=((Vector(q[1]) - Vector(q[0])).length, (Vector(q[3]) - Vector(q[0])).length), out=out)


def zbar(b, x, y, z0, z1, rad, cell, n=12, mat=None):
    """A round bar along Z."""
    b.prism(A(x, z0, y), A(x, z1, y), ngon(rad, n), cell, mat, smooth=True)


def dropship():
    root = kit.new_root("Dropship")
    b, c = kit.Builder(), kit.Builder()
    rings = [ring_at(*st) for st in STATIONS]

    # ---- the hull: light armour above, dark below, the canopy glazed round the nose
    def hull_cell(i, j, cen):
        X, Z, Y = cen
        if 7.8 < Z < 10.6 and (j in (3, 4, 5) or (j in (2, 6, 7) and Y > F + 3.0)):
            return (None, M_CANOPY)
        if j in (0,):
            return "armour_dark"
        if j in (1, 9):
            return "panel_dark"
        if j == 4:
            return "armour_dark"
        return "armour_light"
    skin(b, rings, hull_cell, skip=lambda i, j: i == DOOR_RING and j == 7)
    # the end caps: the tail and the tip of the nose
    b.face([A(*p) for p in rings[0]], "armour_dark", out=D(dz=-1))
    b.face([A(*p) for p in rings[-1]], "armour_dark", out=D(dz=1))
    # canopy frame: a centre post and two bows across the glazing
    beam(b, A(XC, 7.8, F + 5.47), A(XC, 10.1, F + 3.99), 0.12, 0.10, "steel_dark", ch=0.01)
    for Z, w, yt in ((8.4, 2.62, 5.12), (9.55, 2.0, 4.37)):
        beam(b, A(XC - w + 0.35, Z, F + yt + 0.02), A(XC + w - 0.35, Z, F + yt + 0.02), 0.08, 0.08, "steel_dark", ch=0.0)

    # panel lines: thin dark bands round the hull at the frames (clear of the door)
    for Z in (-8.0, -6.0, -4.4, 4.4, 6.0, 7.2):
        st = min(STATIONS, key=lambda s: abs(s[0] - Z))
        if abs(Z) < 7.0:
            w, yb, yt = HW_SHIP, YB, YT
        else:
            # between stations: interpolate
            for a, bq in zip(STATIONS, STATIONS[1:]):
                if a[0] <= Z <= bq[0]:
                    t = (Z - a[0]) / (bq[0] - a[0])
                    w, yb, yt = [a[k] + (bq[k] - a[k]) * t for k in (1, 2, 3)]
                    break
        skin(b, [ring_at(Z - 0.04, w, yb, yt, 0.012), ring_at(Z + 0.04, w, yb, yt, 0.012)], lambda i, j, cen: "armour_dark")

    # ---- the flank facing the airlock: the door, a red stripe, windows, hazard bands
    xf = XC - HW_SHIP                                     # the flank (72.5)
    plane(b, A(xf - 0.006, -8.2, F + 5.0), D(dz=8.2 - DOOR_Z - 0.35), D(dy=0.16), "paint_red", D(dx=-1), tile=1.6)
    plane(b, A(xf - 0.006, DOOR_Z + 0.35, F + 5.0), D(dz=6.0 - DOOR_Z - 0.35), D(dy=0.16), "paint_red", D(dx=-1), tile=1.6)
    for Z in (-6.4, -5.3, -4.2, 3.6, 4.7):
        plane(b, A(xf - 0.008, Z, F + 3.3), D(dz=0.6), D(dy=0.6), None, D(dx=-1), mat=M_CANOPY)
        for y in (F + 3.26, F + 3.94):
            beam(b, A(xf - 0.03, Z - 0.04, y), A(xf - 0.03, Z + 0.64, y), 0.06, 0.05, "armour_dark", ch=0.0)
    # chevrons and a hazard frame round the door
    for s in (-1, 1):
        z = sorted((s * DOOR_Z, s * (DOOR_Z + 0.32)))
        box(b, (xf - 0.05, z[0], CAB_FLOOR - 0.35), (xf + 0.01, z[1], DOOR_TOP + 0.3), "hazard_stripes", tile=1.0, skip="X")
    box(b, (xf - 0.05, -DOOR_Z - 0.32, DOOR_TOP), (xf + 0.01, DOOR_Z + 0.32, DOOR_TOP + 0.3), "hazard_stripes", tile=1.0, skip="X")
    plane(b, A(xf - 0.06, -1.2, DOOR_TOP + 0.45), D(dz=2.4), D(dy=0.28), None, D(dx=-1), mat=M_GREEN)     # EXIT light over the door
    # the door's jambs and lintel, through the wall from the hull to the cabin
    for s in (-1, 1):
        q = [A(xf, s * DOOR_Z, CAB_FLOOR), A(CAB_X0, s * DOOR_Z, CAB_FLOOR), A(CAB_X0, s * DOOR_Z, DOOR_TOP), A(xf, s * DOOR_Z, DOOR_TOP)]
        b.face(q, "steel_dark", size=(CAB_X0 - xf, DOOR_TOP - CAB_FLOOR), out=D(dz=-s))
    plane(b, A(xf, -DOOR_Z, DOOR_TOP), D(dx=CAB_X0 - xf), D(dz=2 * DOOR_Z), "steel_dark", -UP, tile=2.0)
    # sponsons low on the flanks either side of the door, housing the main gear
    for s in (-1, 1):
        for zz in ((-7.0, -3.3), (3.3, 6.2)):
            box(b, (xf - 0.55, zz[0], F + 0.9), (xf + 0.05, zz[1], F + 1.85), "armour_dark", tile=1.8, skip="X")
            plane(b, A(xf - 0.56, zz[0] + 0.5, F + 1.1), D(dz=1.2), D(dy=0.5), "vent_cover", D(dx=-1), tile=1.2)
        break
    # the far flank's sponson (out of sight from the pad, but seen from the air)
    box(b, (78.45, -7.0, F + 0.9), (79.0, 6.2, F + 1.85), "armour_dark", tile=1.8, skip="x")

    # ---- the cabin: lit green, benches down the far wall and both ends, the cockpit door forward
    xs, xe, zs, ze = CAB_X0, CAB_X1, CAB_Z0, CAB_Z1
    plane(b, A(xs, zs, CAB_FLOOR), D(dx=xe - xs), D(dz=ze - zs), "floor_perforated", UP, tile=2.0)
    plane(b, A(xf, -DOOR_Z, CAB_FLOOR), D(dx=xs - xf), D(dz=2 * DOOR_Z), "floor_perforated", UP, tile=2.0)   # the sill
    plane(b, A(xs, zs, CAB_TOP), D(dx=xe - xs), D(dz=ze - zs), "panel_dark", -UP, tile=2.4)
    plane(b, A(xe, zs, CAB_FLOOR), D(dz=ze - zs), D(dy=CAB_TOP - CAB_FLOOR), "panel_light", D(dx=-1), tile=2.4)
    plane(b, A(xs, zs, CAB_FLOOR), D(dx=xe - xs), D(dy=CAB_TOP - CAB_FLOOR), "armour_dark", D(dz=1), tile=2.4)
    plane(b, A(xs, ze, CAB_FLOOR), D(dx=xe - xs), D(dy=CAB_TOP - CAB_FLOOR), "armour_dark", D(dz=-1), tile=2.4)
    plane(b, A(xs, zs, CAB_FLOOR), D(dz=-DOOR_Z - zs), D(dy=CAB_TOP - CAB_FLOOR), "panel_light", D(dx=1), tile=2.4)
    plane(b, A(xs, DOOR_Z, CAB_FLOOR), D(dz=ze - DOOR_Z), D(dy=CAB_TOP - CAB_FLOOR), "panel_light", D(dx=1), tile=2.4)
    plane(b, A(xs, -DOOR_Z, DOOR_TOP), D(dz=2 * DOOR_Z), D(dy=CAB_TOP - DOOR_TOP), "panel_dark", D(dx=1), tile=2.4)
    # the cockpit doorway, glowing with screens, red lamps either side
    plane(b, A(XC - 0.55, ze - 0.01, CAB_FLOOR + 0.2), D(dx=1.1), D(dy=2.2), None, D(dz=-1), mat=M_SCREEN)
    for s in (-1, 1):
        drum(b, XC + s * 0.95, ze - 0.06, CAB_FLOOR + 2.3, CAB_FLOOR + 2.45, 0.08, None, mat=M_RED, n=10)
    # green light strips down the ceiling, and grab rails
    for x in (XC - 1.2, XC + 1.2):
        plane(b, A(x - 0.18, zs + 0.4, CAB_TOP - 0.02), D(dx=0.36), D(dz=ze - zs - 0.8), None, -UP, mat=M_GREEN)
        zbar(b, x, CAB_TOP - 0.3, zs + 0.3, ze - 0.3, 0.035, "chrome", n=8)
    # benches: along the far wall, and across both ends
    def bench(p0, p1, back_dir, seats):
        beam(b, p0, p1, 0.55, 0.07, "paint_red", ch=0.01)
        for k in range(seats):
            p = Vector(p0).lerp(Vector(p1), (k + 0.5) / seats)
            b.prism(Vector((p.x, p.y, CAB_FLOOR)), Vector((p.x, p.y, CAB_FLOOR + 0.48)), rect(0.05, 0.05), "chrome")
    zb = xe - 0.32
    bench(A(zb, zs + 0.6, CAB_FLOOR + 0.48), A(zb, ze - 0.6, CAB_FLOOR + 0.48), D(dx=1), 12)
    for k in range(12):
        z = zs + 0.6 + (k + 0.5) * (ze - zs - 1.2) / 12
        panel(b, A(xe - 0.02, z - 0.25, CAB_FLOOR + 0.62), D(dz=0.5), D(dy=0.75), D(dx=-1), "rubber", proud=0.06, bevel=0.03)
    for zw, d in ((zs + 0.32, 1), (ze - 0.32, -1)):
        bench(A(xs + 0.6, zw, CAB_FLOOR + 0.48), A(xe - 0.9, zw, CAB_FLOOR + 0.48), D(dz=-d), 5)
    # a cargo stack and a weapons locker by the tail bulkhead, a screen by the door
    for (x, z, w, h) in ((xs + 0.7, zs + 1.3, 1.0, 1.0), (xs + 0.7, zs + 2.35, 1.0, 0.9), (xs + 0.75, zs + 1.8, 0.9, 0.8)):
        y0 = CAB_FLOOR if h > 0.85 else CAB_FLOOR + 1.0
        box(b, (x - w / 2, z - w / 2, y0), (x + w / 2, z + w / 2, y0 + h), "armour_light", tile=1.3)
    plane(b, A(xs + 0.01, DOOR_Z + 0.5, CAB_FLOOR + 1.4), D(dz=1.2), D(dy=0.8), None, D(dx=1), mat=M_SCREEN)

    # ---- the ramp: down from the door sill to the deck, grating between hazard edges, with rams
    ry0, ry1, rx0, rx1, rh = F + 0.03, CAB_FLOOR, RAMP_X0, xf, DOOR_Z - 0.2
    dirv = Vector((rx1 - rx0, 0, ry1 - ry0))
    slope = dirv.normalized()
    nrm = Vector((-slope.z, 0, slope.x))
    def rp(x, z, h=0.0):
        t = (x - rx0) / (rx1 - rx0)
        return (x - nrm.x * h, z, ry0 + (ry1 - ry0) * t - nrm.z * h)
    surf = [rp(rx0, -rh), rp(rx1, -rh), rp(rx1, rh), rp(rx0, rh)]
    b.face([A(*p) for p in surf], "floor_perforated", size=(dirv.length, 2 * rh), out=UP)
    for s in (-1, 1):
        e = [rp(rx0, s * rh), rp(rx1, s * rh), rp(rx1, s * (rh - 0.35)), rp(rx0, s * (rh - 0.35))]
        b.face([A(p[0], p[1], p[2] + 0.01) for p in e], "hazard_stripes", size=(dirv.length, 0.35), out=UP)
        sw = [rp(rx0, s * rh), rp(rx1, s * rh), rp(rx1, s * rh, 0.22), rp(rx0, s * rh, 0.22)]
        b.face([A(*p) for p in sw], "armour_dark", size=(dirv.length, 0.22), out=D(dz=s))
        # the rams hang from the hull outside the door frame (never across the doorway) and meet
        # the ramp on brackets out past its edges
        top = A(xf - 0.12, s * (DOOR_Z + 0.55), F + 3.1)
        foot = A(*rp(70.4, s * (rh + 0.35), -0.05))
        b.prism(top, foot, ngon(0.06, 8), "chrome", smooth=True)
        b.prism(top, top.lerp(foot, 0.4), ngon(0.12, 10), "steel_dark", smooth=True)
        box(b, (xf - 0.14, s * (DOOR_Z + 0.55) - 0.16, F + 2.95), (xf + 0.01, s * (DOOR_Z + 0.55) + 0.16, F + 3.3), "steel_dark", tile=0.6)
        rf = rp(70.4, s * rh, -0.05)
        b.prism(A(rf[0], rf[1], rf[2]), A(rf[0], s * (rh + 0.42), rf[2]), rect(0.14, 0.14), "steel_dark")
    under = [rp(rx0, -rh, 0.22), rp(rx1, -rh, 0.22), rp(rx1, rh, 0.22), rp(rx0, rh, 0.22)]
    b.face([A(*p) for p in under], "armour_dark", size=(dirv.length, 2 * rh), out=-UP)
    # ribs across the ramp so it reads as heavy plate
    for k in range(1, 5):
        x = rx0 + k * (rx1 - rx0) / 5
        p0, p1 = rp(x, -rh + 0.35, -0.02), rp(x, rh - 0.35, -0.02)
        b.prism(A(*p0), A(*p1), rect(0.08, 0.05), "steel_dark")

    # ---- two big ducted fans on its back, fore and aft
    R8 = 2.25
    for fz in (-4.9, 4.2):
        yb0 = F + YT
        box(b, (XC - 1.1, fz - 1.4, yb0 - 0.05), (XC + 1.1, fz + 1.4, yb0 + 0.45), "armour_dark", tile=1.6)    # the pylon
        drum(b, XC, fz, yb0 + 0.40, yb0 + 0.55, R8 + 0.10, "steel_dark", n=16)
        drum(b, XC, fz, yb0 + 0.55, yb0 + 1.55, R8, "armour_dark", n=16)
        drum(b, XC, fz, yb0 + 1.55, yb0 + 1.72, R8 + 0.08, "panel_dark", n=16)
        drum(b, XC, fz, yb0 + 1.72, yb0 + 1.78, R8 - 0.15, "vent_cover", n=16)
        drum(b, XC, fz, yb0 + 1.78, yb0 + 1.80, R8 - 0.45, None, mat=M_ENGINE, n=24)     # the fan, glowing through the grille
        drum(b, XC, fz, yb0 + 1.80, yb0 + 1.95, 0.45, "steel_dark", n=12)                # the hub
        for k in range(8):                                                                 # vanes across the intake
            t = math.pi * k / 8
            b.prism(A(XC + (R8 - 0.15) * math.cos(t), fz + (R8 - 0.15) * math.sin(t), yb0 + 1.8),
                    A(XC - (R8 - 0.15) * math.cos(t), fz - (R8 - 0.15) * math.sin(t), yb0 + 1.8), rect(0.08, 0.10), "steel_dark")
        for k in range(12):                                                                # armour strakes round the duct
            if k % 2:
                continue
            t = math.tau * (k + 0.5) / 12
            b.prism(A(XC + (R8 + 0.02) * math.cos(t), fz + (R8 + 0.02) * math.sin(t), yb0 + 0.65),
                    A(XC + (R8 + 0.02) * math.cos(t), fz + (R8 + 0.02) * math.sin(t), yb0 + 1.45), rect(0.10, 0.40, 0.02), "steel_rough")
        cbox(c, (XC - R8, fz - R8, yb0), (XC + R8, fz + R8, yb0 + 1.8))
    # the spine between them: the gearbox and cross-shaft, with intake vents
    box(b, (XC - 0.7, -2.6, F + YT - 0.05), (XC + 0.7, 1.9, F + YT + 0.5), "armour_dark", tile=1.8, skip="y")
    for s in (-1, 1):
        plane(b, A(XC + s * 0.71, -1.8, F + YT + 0.1), D(dz=3.0), D(dy=0.3), "vent_cover", D(dx=s), tile=1.5)
    # lift thrusters under the belly, glowing down
    for (x, z) in ((XC - 1.9, -7.4), (XC + 1.9, -7.4), (XC - 1.9, 7.0), (XC + 1.9, 7.0)):
        drum(b, x, z, F + 0.72, F + 1.06, 0.42, "steel_dark", n=12)
        drum(b, x, z, F + 0.70, F + 0.72, 0.32, None, mat=M_ENGINE, n=12)

    # ---- the tail: twin canted fins, two main engines, a white tail light
    for s in (-1, 1):
        base = [(XC + s * 1.25, -10.6, F + 5.0), (XC + s * 1.25, -8.4, F + YT)]
        tipf = [(XC + s * 2.2, -11.3, F + 7.3), (XC + s * 2.2, -9.9, F + 7.3)]
        q = [base[0], base[1], tipf[1], tipf[0]]
        for side in (-1, 1):
            off = D(dx=side * 0.08)
            b.face([A(*p) + off for p in q], "armour_light" if side == s else "armour_dark", size=(2.2, 2.2), out=D(dx=side))
        b.face([A(*tipf[0]) + D(dx=-0.08), A(*tipf[1]) + D(dx=-0.08), A(*tipf[1]) + D(dx=0.08), A(*tipf[0]) + D(dx=0.08)], "armour_dark", out=UP)
        b.face([A(*base[1]) + D(dx=-0.08), A(*tipf[1]) + D(dx=-0.08), A(*tipf[1]) + D(dx=0.08), A(*base[1]) + D(dx=0.08)], "armour_dark", out=D(dz=1))
        b.face([A(*base[0]) + D(dx=-0.08), A(*tipf[0]) + D(dx=-0.08), A(*tipf[0]) + D(dx=0.08), A(*base[0]) + D(dx=0.08)], "armour_dark", out=D(dz=-1))
        plane(b, A(XC + s * 2.2 + s * 0.09, -11.1, F + 6.6), D(dz=0.9), D(dy=0.3), "hazard_stripes", D(dx=s), tile=1.0)
        drum(b, XC + s * 2.2, -11.25, F + 7.3, F + 7.42, 0.08, None, mat=M_WHITE, n=8)
        # a main engine either side of the tail: a pod, a nozzle and its glow
        ex = XC + s * 1.35
        zbar(b, ex, F + 3.0, -10.4, -7.6, 0.78, "armour_dark", n=12)
        zbar(b, ex, F + 3.0, -11.5, -10.4, 0.66, "steel_dark", n=12)
        zbar(b, ex, F + 3.0, -11.52, -11.5, 0.52, None, n=16, mat=M_ENGINE)
        cbox(c, (ex - 0.8, -11.5, F + 2.2), (ex + 0.8, -7.6, F + 3.8))
    # the nose: a sensor ball, twin chin guns, landing lights; nav lights on the flanks; aerials
    drum(b, XC, 10.0, F + 1.05, F + 1.45, 0.42, "steel_dark", n=16)
    drum(b, XC, 10.0, F + 0.98, F + 1.05, 0.28, None, mat=M_CANOPY, n=16)
    for s in (-1, 1):
        zbar(b, XC + s * 0.45, F + 1.6, 10.3, 12.4, 0.07, "steel_dark", n=10)
        zbar(b, XC + s * 0.45, F + 1.6, 10.3, 10.9, 0.16, "armour_dark", n=10)
        plane(b, A(XC + s * 1.05, 10.62, F + 2.2), D(dx=0.3 * s), D(dy=0.22), None, D(dz=1), mat=M_LAMP)
    drum(b, xf - 0.02, 6.8, F + 4.6, F + 4.8, 0.1, None, mat=M_NAV_R, n=10)
    drum(b, XC + HW_SHIP + 0.02, 6.8, F + 4.6, F + 4.8, 0.1, None, mat=M_NAV_G, n=10)
    drum(b, XC, 0.6, F + YT + 0.5, F + YT + 0.68, 0.12, None, mat=M_NAV_R, n=10)        # anti-collision light
    b.prism(A(XC + 0.3, -6.9, F + YT), A(XC + 0.3, -7.4, F + YT + 1.0), rect(0.04, 0.12), "armour_dark")
    # landing gear: four legs on skid pads, and a twin-wheeled nose leg
    for (gx, gz) in ((XC - 2.0, -7.2), (XC + 2.0, -7.2), (XC - 2.0, 5.6), (XC + 2.0, 5.6)):
        b.prism(A(gx, gz, F + 0.25), A(gx, gz, F + 1.05), ngon(0.12, 10), "chrome", smooth=True)
        b.prism(A(gx, gz, F + 0.70), A(gx, gz, F + 1.05), ngon(0.19, 10), "armour_dark", smooth=True)
        box(b, (gx - 0.4, gz - 0.7, F), (gx + 0.4, gz + 0.7, F + 0.14), "armour_dark", tile=1.2)
        b.prism(A(gx, gz, F + 0.14), A(gx, gz, F + 0.3), ngon(0.15, 10), "chrome")
    gx, gz = XC, 9.4
    b.prism(A(gx, gz, F + 0.3), A(gx, gz, F + 1.25), ngon(0.1, 10), "chrome", smooth=True)
    for s in (-1, 1):
        b.prism(A(gx + s * 0.14, gz, F + 0.3), A(gx + s * 0.36, gz, F + 0.3), ngon(0.3, 16), "rubber", smooth=True)
        b.prism(A(gx + s * 0.37, gz, F + 0.3), A(gx + s * 0.39, gz, F + 0.3), ngon(0.15, 12), "chrome")

    b.finish("Dropship", root)

    # ---- collision: the ramp, the cabin's floor, walls, roof and ends, the solid hull round it
    # (nobody walks underneath), the fans and the engines
    c.prism(A(*rp(rx0 - 0.1, 0.0, 0.11)), A(*rp(rx1 + 0.05, 0.0, 0.11)), rect(2 * rh, 0.22), None)
    cbox(c, (xf, -8.7, F), (XC + HW_SHIP, 9.0, CAB_FLOOR))
    cbox(c, (xf, -8.7, CAB_FLOOR), (xs, -DOOR_Z, F + YT))
    cbox(c, (xf, DOOR_Z, CAB_FLOOR), (xs, 9.0, F + YT))
    cbox(c, (xf, -DOOR_Z, DOOR_TOP), (xs, DOOR_Z, F + YT))
    cbox(c, (xe, -8.7, CAB_FLOOR), (XC + HW_SHIP, 9.0, F + YT))
    cbox(c, (xf, -8.7, CAB_TOP), (XC + HW_SHIP, 9.0, F + YT))
    cbox(c, (xf, -11.2, F + 1.0), (XC + HW_SHIP, zs, F + YT))
    cbox(c, (xf, ze, CAB_FLOOR), (XC + HW_SHIP, 9.0, F + YT))
    cbox(c, (XC - 2.2, 9.0, F + 1.2), (XC + 2.2, 11.45, F + 4.8))
    room.finish_collider(c, "Dropship", root)
    kit.export(root, "dropship.gltf")
    own_textures("dropship.gltf")


def own_textures(filename):
    """Point a model's textures at copies in its own folder (textures/), not at the kit's
    (../kit/textures/): the mobile explorer does not load a model whose files are reached
    through '..'. The copies are the same files, so the World stores them once."""
    import json
    import shutil
    path = os.path.join(kit.OUT_DIR, filename)
    d = json.load(open(path))
    os.makedirs(os.path.join(kit.OUT_DIR, "textures"), exist_ok=True)
    for im in d.get("images", []):
        uri = im.get("uri", "")
        if uri.startswith("../"):
            name = os.path.basename(uri)
            shutil.copyfile(os.path.normpath(os.path.join(kit.OUT_DIR, uri)), os.path.join(kit.OUT_DIR, "textures", name))
            im["uri"] = "textures/" + name
    json.dump(d, open(path, "w"), indent=2)


if __name__ == "__main__":
    build_bay()
    dropship()
    print("EXTRACTION DONE")
