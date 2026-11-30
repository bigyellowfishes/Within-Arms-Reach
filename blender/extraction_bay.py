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
  the dropship  a VTOL troop carrier on the pad, nose out, rear ramp down towards the airlock.
                Its cabin is the extraction point: src/extraction.ts inExtraction() is its inside.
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


# ================================================================== the dropship
# Its long axis runs along X, nose out over the pad's edge, ramp down towards the portal.
SX0, SX1 = 70.2, 79.8              # the open rear frame .. the tip of the nose
CAB_FLOOR = F + 1.25               # the cabin floor, at the top of the ramp
CAB_END = 76.4                     # the bulkhead between cabin and cockpit
CAB_HALF = 1.75                    # the cabin's inside half width
CAB_TOP = F + 3.95

# Hull stations: (X, half width, belly height, roof height) above the deck
STATIONS = [
    (SX0, 2.25, 0.95, 4.10),
    (71.0, 2.35, 0.90, 4.25),
    (75.4, 2.35, 0.90, 4.25),
    (76.6, 2.15, 0.96, 4.10),
    (77.6, 1.78, 1.08, 3.62),
    (78.6, 1.20, 1.30, 2.86),
    (79.4, 0.46, 1.62, 2.28),
    (SX1, 0.10, 1.86, 2.06),
]


def section(w, yb, yt):
    """The hull's cross-section at one station, as (z, y) points round it: flat belly, chamfered
    chines, near-vertical sides, broad shoulders and a flat roof."""
    h = yt - yb
    c1, c2 = min(0.35 * w, 0.42), min(0.30 * w, 0.75)
    return [(-w + c1, yb), (w - c1, yb), (w, yb + c1 * 0.9), (w, yb + h * 0.58), (w - c2 * 0.35, yb + h * 0.80),
            (w - c2, yt), (-w + c2, yt), (-w + c2 * 0.35, yb + h * 0.80), (-w, yb + h * 0.58), (-w, yb + c1 * 0.9)]


def loft(b, rings, cells, inward=False, axis_y=None):
    """A skin through rings of room-space points (X, Z, Y). cells(i, j, centre) picks each face's
    atlas cell, or (None, material). Faces point away from the hull's axis, or towards it."""
    n = len(rings[0])
    for i in range(len(rings) - 1):
        for j in range(n):
            k = (j + 1) % n
            q = [rings[i][j], rings[i + 1][j], rings[i + 1][k], rings[i][k]]
            cen = sum((Vector(p) for p in q), Vector()) / 4
            cell = cells(i, j, cen)
            mat = None
            if isinstance(cell, tuple):
                cell, mat = cell
            ay = axis_y if axis_y is not None else F + 2.6
            outward = D(dz=cen.y, dy=cen.z - ay)
            if inward:
                outward = -outward
            pts = [A(*p) for p in q]
            b.face(pts, cell, mat=mat, size=((Vector(q[1]) - Vector(q[0])).length, (Vector(q[3]) - Vector(q[0])).length), out=outward)


def hull_rings(scale=0.0):
    rings = []
    for X, w, yb, yt in STATIONS:
        rings.append([(X, z, F + y) for z, y in section(w + scale, yb - scale, yt + scale)])
    return rings


def dropship():
    root = kit.new_root("Dropship")
    b, c = kit.Builder(), kit.Builder()

    # ---- the hull, light grey, with the canopy glazed into the nose and a dark belly
    def hull_cell(i, j, cen):
        X, Z, Y = cen
        if 76.6 < X < 78.6 and j in (4, 5, 6, 7):
            return (None, M_CANOPY)
        if j == 0:
            return "damaged"
        if j in (1, 9):
            return "panel_dark"
        if j in (4, 7, 5, 6):
            return "armour_light" if X < 76.6 else "armour_dark"
        return "armour_dark"
    loft(b, hull_rings(), hull_cell)
    # nose cap
    tip = [(SX1, z, F + y) for z, y in section(0.10, 1.86, 2.06)]
    b.face([A(*p) for p in tip], "armour_dark", out=D(dx=1))
    # canopy frame bars
    for X in (77.45, 78.2, 78.85):
        k = min(range(len(STATIONS) - 1), key=lambda i: abs((STATIONS[i][0] + STATIONS[i + 1][0]) / 2 - X))
    for z_off in (-0.02, 0.02):
        pass
    beam(b, A(76.6, 0.0, F + 4.16), A(78.6, 0.0, F + 2.92), 0.10, 0.08, "steel_dark", ch=0.01)       # the windscreen's centre post
    # a dorsal spine along the roof, with intake vents: the engines' gearbox and cross-shaft
    box(b, (71.2, -0.65, F + 4.2), (76.2, 0.65, F + 4.62), "armour_dark", tile=1.8, skip="y")
    for s in (-1, 1):
        plane(b, A(72.2, s * 0.66, F + 4.27), D(dx=1.6), D(dy=0.28), "vent_cover", D(dz=s), tile=1.6)
    box(b, (75.4, -0.5, F + 4.62), (76.0, 0.5, F + 4.8), "steel_dark", tile=1.0, skip="y")
    # sponsons low on both flanks, housing the main gear
    for s in (-1, 1):
        z = sorted((s * 2.3, s * 2.85))
        box(b, (71.3, z[0], F + 0.95), (74.9, z[1], F + 1.85), "armour_dark", tile=1.8)
        box(b, (71.6, z[0] + (0.0 if s > 0 else -0.03), F + 1.85), (74.6, z[1] + (0.03 if s > 0 else 0.0), F + 1.95), "steel_dark", tile=1.0)
        plane(b, A(71.6, s * 2.855, F + 1.15), D(dx=1.0), D(dy=0.5), "vent_cover", D(dz=s), tile=1.0)
    # panel lines: thin dark bands round the hull at the frame stations
    for X0b in (71.2, 72.8, 74.4, 75.6):
        w, yb, yt = 2.40, 0.90, 4.45
        ring0 = [(X0b - 0.03, z, F + y) for z, y in section(w + 0.015, yb - 0.015, yt + 0.015)]
        ring1 = [(X0b + 0.03, z, F + y) for z, y in section(w + 0.015, yb - 0.015, yt + 0.015)]
        loft(b, [ring0, ring1], lambda i, j, cen: "armour_dark")
    # a red stripe and cabin windows down both sides, decals on the flat flanks
    for s in (-1, 1):
        zf = s * 2.415
        plane(b, A(71.3, zf, F + 2.25), D(dx=4.2), D(dy=0.16), "paint_red", D(dz=s), tile=1.5)
        for k in range(4):
            x = 71.7 + k * 0.95
            plane(b, A(x, zf, F + 2.6), D(dx=0.55), D(dy=0.55), None, D(dz=s), mat=M_CANOPY)
            for (p0, p1) in ((A(x - 0.04, zf, F + 2.56), A(x + 0.59, zf, F + 2.56)), (A(x - 0.04, zf, F + 3.19), A(x + 0.59, zf, F + 3.19))):
                beam(b, p0, p1, 0.04, 0.06, "armour_dark", ch=0.0)
        panel(b, A(75.7, zf, F + 1.3), D(dx=1.0), D(dy=0.7), D(dz=s), "vent_cover", proud=0.04, bevel=0.03)
    # the rear frame: the lip between the hull skin and the cabin
    outer = [(SX0, z, F + y) for z, y in section(2.25, 0.95, 4.10)]
    inner_sec = [(-CAB_HALF, CAB_FLOOR - F), (CAB_HALF, CAB_FLOOR - F), (CAB_HALF, CAB_FLOOR - F + 0.3),
                 (CAB_HALF, 2.55), (CAB_HALF - 0.25, 2.95), (CAB_HALF - 0.55, CAB_TOP - F), (-CAB_HALF + 0.55, CAB_TOP - F),
                 (-CAB_HALF + 0.25, 2.95), (-CAB_HALF, 2.55), (-CAB_HALF, CAB_FLOOR - F + 0.3)]
    inner = [(SX0, z, F + y) for z, y in inner_sec]
    for j in range(len(outer)):
        k = (j + 1) % len(outer)
        q = [outer[j], outer[k], inner[k], inner[j]]
        b.face([A(*p) for p in q], "hazard_stripes" if j in (5,) else "armour_dark", size=(1.0, 0.4), out=D(dx=-1))
    # the cabin: skin inside the hull from the rear frame to the bulkhead, lit green
    cab = [[(X, z, F + y) for z, y in inner_sec] for X in (SX0, CAB_END)]
    loft(b, cab, lambda i, j, cen: "panel_light" if j not in (0, 5) else ("floor_perforated" if j == 0 else "panel_dark"), inward=True, axis_y=F + 2.6)
    # the bulkhead, with a cockpit doorway glowing with screens
    bh = [(CAB_END, z, F + y) for z, y in inner_sec]
    b.face([A(*p) for p in bh], "armour_dark", out=D(dx=-1))
    plane(b, A(CAB_END - 0.01, -0.45, CAB_FLOOR + 0.3), D(dz=0.9), D(dy=1.9), None, D(dx=-1), mat=M_SCREEN)
    # cabin lights: a green strip down the ceiling
    plane(b, A(SX0 + 0.3, -0.2, CAB_TOP - 0.02), D(dx=CAB_END - SX0 - 0.6), D(dz=0.4), None, -UP, mat=M_GREEN)
    # troop seats down both sides: a long bench with seat backs and straps
    for s in (-1, 1):
        z = s * (CAB_HALF - 0.32)
        beam(b, A(SX0 + 0.6, z, CAB_FLOOR + 0.48), A(CAB_END - 0.3, z, CAB_FLOOR + 0.48), 0.55, 0.07, "paint_red", ch=0.01)
        for k in range(6):
            x = SX0 + 0.85 + k * (CAB_END - SX0 - 1.4) / 5
            b.prism(A(x, z, CAB_FLOOR), A(x, z, CAB_FLOOR + 0.48), rect(0.05, 0.05), "chrome")
            panel(b, A(x - 0.25, s * (CAB_HALF - 0.02), CAB_FLOOR + 0.62), D(dx=0.5), D(dy=0.75), D(dz=-s), "rubber", proud=0.06, bevel=0.03)
        b.prism(A(SX0 + 0.4, s * 0.55, CAB_TOP - 0.25), A(CAB_END - 0.3, s * 0.55, CAB_TOP - 0.25), ngon(0.035, 8), "chrome", smooth=True)
    # the ramp: down from the cabin floor to the deck, grating between hazard edges, with rams
    ry0, ry1, rx0, rx1, rh = F + 0.03, CAB_FLOOR, 67.6, SX0, 1.75
    dirv = Vector((rx1 - rx0, 0, ry1 - ry0))
    slope = dirv.normalized()
    nrm = Vector((-slope.z, 0, slope.x))
    def rp(x, z, h=0.0):
        t = (x - rx0) / (rx1 - rx0)
        return (x - nrm.x * h, z, ry0 + (ry1 - ry0) * t - nrm.z * h)
    surf = [rp(rx0, -rh), rp(rx1, -rh), rp(rx1, rh), rp(rx0, rh)]
    b.face([A(*p) for p in surf], "floor_perforated", size=(dirv.length, 2 * rh), out=UP)
    for s in (-1, 1):
        e = [rp(rx0, s * rh), rp(rx1, s * rh), rp(rx1, s * (rh - 0.3)), rp(rx0, s * (rh - 0.3))]
        b.face([A(p[0], p[1], p[2] + 0.01) for p in e], "hazard_stripes", size=(dirv.length, 0.3), out=UP)
        # side wall of the ramp, and a ram from the hull to the ramp
        sw = [rp(rx0, s * rh), rp(rx1, s * rh), rp(rx1, s * rh, 0.18), rp(rx0, s * rh, 0.18)]
        b.face([A(*p) for p in sw], "armour_dark", size=(dirv.length, 0.2), out=D(dz=s))
        b.prism(A(SX0 + 0.3, s * 1.92, F + 1.9), A(*rp(69.3, s * 1.92, -0.04)), ngon(0.05, 8), "chrome", smooth=True)
        b.prism(A(SX0 + 0.3, s * 1.92, F + 1.9), A(SX0 - 0.25, s * 1.92, F + 1.62), ngon(0.09, 10), "steel_dark", smooth=True)
    under = [rp(rx0, -rh, 0.18), rp(rx1, -rh, 0.18), rp(rx1, rh, 0.18), rp(rx0, rh, 0.18)]
    b.face([A(*p) for p in under], "armour_dark", size=(dirv.length, 2 * rh), out=-UP)

    # ---- stub wings and the two ducted-fan engines that lift it
    for s in (-1, 1):
        wz0, wz1 = s * 2.3, s * 5.45
        sec = lambda z, ch: [(73.0 + (2.2 - ch) / 2, z, F + 3.55), (73.0 + (2.2 - ch) / 2 + ch, z, F + 3.6), (73.0 + (2.2 - ch) / 2 + ch, z, F + 3.85), (73.0 + (2.2 - ch) / 2, z, F + 3.95)]
        r0, r1 = sec(wz0, 2.2), sec(wz1, 1.7)
        for j in range(4):
            k = (j + 1) % 4
            q = [r0[j], r1[j], r1[k], r0[k]]
            cen = sum((Vector(p) for p in q), Vector()) / 4
            b.face([A(*p) for p in q], "armour_light" if j != 0 else "armour_dark", size=(3.3, 1.0), out=D(dx=cen.x - 74.1, dy=cen.z - (F + 3.75)))
        b.face([A(*p) for p in r1], "armour_dark", out=D(dz=s))
        # the nacelle: a fat duct round a fan, pointing down
        nx, nz = 74.1, s * 6.55
        R8 = 1.12
        drum(b, nx, nz, F + 2.40, F + 2.62, R8 + 0.08, "steel_dark", n=8)
        drum(b, nx, nz, F + 2.62, F + 4.35, R8, "armour_dark", n=8)
        drum(b, nx, nz, F + 4.35, F + 4.55, R8 + 0.06, "panel_dark", n=8)
        drum(b, nx, nz, F + 4.55, F + 4.62, R8 - 0.12, "vent_cover", n=8)
        drum(b, nx, nz, F + 4.62, F + 4.64, R8 - 0.35, None, mat=M_ENGINE, n=16)   # the fan, glowing through the intake grille
        drum(b, nx, nz, F + 2.37, F + 2.40, R8 - 0.1, None, mat=M_ENGINE, n=16)    # and from below
        for k in range(8):                                                         # armour strakes round the duct
            t = math.tau * (k + 0.5) / 8
            if k % 2:
                continue
            b.prism(A(nx + (R8 + 0.02) * math.cos(t), nz + (R8 + 0.02) * math.sin(t), F + 2.75),
                    A(nx + (R8 + 0.02) * math.cos(t), nz + (R8 + 0.02) * math.sin(t), F + 4.25), rect(0.08, 0.30, 0.02), "steel_rough")
        for k in range(6):                                                         # stator vanes across the outlet
            t = math.pi * k / 6
            b.prism(A(nx + 1.1 * math.cos(t), nz + 1.1 * math.sin(t), F + 2.42), A(nx - 1.1 * math.cos(t), nz - 1.1 * math.sin(t), F + 2.42), rect(0.06, 0.12), "steel_dark")
        b.prism(A(nx, s * 5.6, F + 3.75), A(nx, s * 5.35, F + 3.75), rect(1.4, 0.45, 0.05), "steel_dark")   # pylon
        # navigation lights: red to port (-Z), green to starboard
        drum(b, nx, nz + s * (R8 + 0.12), F + 3.4, F + 3.6, 0.09, None, mat=M_NAV_R if s < 0 else M_NAV_G, n=10)
        c.prism(A(nx, nz, F + 2.35), A(nx, nz, F + 4.65), ngon(R8 + 0.1, 8), None)
        cbox(c, (73.0, min(wz0, wz1), F + 3.5), (75.2, max(wz0, wz1), F + 4.0))

    # ---- twin tail fins, canted out, and a white tail light
    for s in (-1, 1):
        base = [(SX0 + 0.15, s * 1.45, F + 4.12), (71.9, s * 1.45, F + 4.22)]
        tipf = [(SX0 - 0.45, s * 2.0, F + 5.45), (70.55, s * 2.0, F + 5.45)]
        q = [base[0], base[1], tipf[1], tipf[0]]
        for side in (-1, 1):
            off = D(dz=side * 0.07)
            b.face([A(*p) + off for p in q], "armour_light" if side == s else "armour_dark", size=(2.0, 1.7), out=D(dz=side))
        top_edge = [tipf[0], tipf[1]]
        b.face([A(*tipf[0]) + D(dz=-0.07), A(*tipf[1]) + D(dz=-0.07), A(*tipf[1]) + D(dz=0.07), A(*tipf[0]) + D(dz=0.07)], "armour_dark", out=UP)
        b.face([A(*base[1]) + D(dz=-0.07), A(*tipf[1]) + D(dz=-0.07), A(*tipf[1]) + D(dz=0.07), A(*base[1]) + D(dz=0.07)], "armour_dark", out=D(dx=1))
        b.face([A(*base[0]) + D(dz=-0.07), A(*tipf[0]) + D(dz=-0.07), A(*tipf[0]) + D(dz=0.07), A(*base[0]) + D(dz=0.07)], "armour_dark", out=D(dx=-1))
        drum(b, SX0 - 0.35, s * 2.0, F + 5.45, F + 5.57, 0.07, None, mat=M_WHITE, n=8)
    # sensor ball under the nose, an aerial and a red anti-collision light on the roof
    drum(b, 78.4, 0.0, F + 0.88, F + 1.25, 0.30, "steel_dark", n=16)
    drum(b, 78.4, 0.0, F + 0.83, F + 0.88, 0.20, None, mat=M_CANOPY, n=16)
    b.prism(A(72.0, 0.0, F + 4.62), A(71.6, 0.0, F + 5.4), rect(0.04, 0.12), "armour_dark")
    drum(b, 74.0, 0.0, F + 4.62, F + 4.79, 0.12, None, mat=M_NAV_R, n=10)
    # landing gear: a twin-wheel nose leg and two main legs on skid pads
    for (gx, gz, wheels) in ((77.4, 0.0, True), (72.2, -2.55, False), (72.2, 2.55, False)):
        b.prism(A(gx, gz, F + 0.25), A(gx, gz, F + 1.05), ngon(0.09, 10), "chrome", smooth=True)
        b.prism(A(gx, gz, F + 0.70), A(gx, gz, F + 1.05), ngon(0.14, 10), "armour_dark", smooth=True)
        if wheels:
            for s in (-1, 1):
                b.prism(A(gx, gz + s * 0.12, F + 0.27), A(gx, gz + s * 0.32, F + 0.27), ngon(0.27, 16), "rubber", smooth=True)
                b.prism(A(gx, gz + s * 0.33, F + 0.27), A(gx, gz + s * 0.35, F + 0.27), ngon(0.14, 12), "chrome")
        else:
            box(b, (gx - 0.55, gz - 0.25, F), (gx + 0.55, gz + 0.25, F + 0.12), "armour_dark", tile=1.2)
            b.prism(A(gx, gz, F + 0.12), A(gx, gz, F + 0.3), ngon(0.12, 10), "chrome")
    # a stencilled hazard band on the hull either side of the ramp hinge
    for s in (-1, 1):
        plane(b, A(SX0 + 0.05, s * 2.2, F + 1.0), D(dx=0.9), D(dy=0.18), "hazard_stripes", D(dz=s), tile=1.0)

    b.finish("Dropship", root)

    # ---- collision: the ramp, the cabin (floor, walls, roof, bulkhead), the nose, and a solid
    # belly so nobody walks underneath
    c.prism(A(*rp(rx0 - 0.1, 0.0, 0.09)), A(*rp(rx1 + 0.05, 0.0, 0.09)), rect(2 * rh, 0.18), None)
    cbox(c, (SX0, -2.3, F), (CAB_END, 2.3, CAB_FLOOR))
    for s in (-1, 1):
        z = sorted((s * CAB_HALF, s * 2.45))
        cbox(c, (SX0, z[0], CAB_FLOOR), (CAB_END, z[1], F + 4.45))
    cbox(c, (SX0, -2.3, CAB_TOP), (CAB_END, 2.3, F + 4.45))
    cbox(c, (CAB_END, -2.3, F), (78.8, 2.3, F + 4.1))
    cbox(c, (78.8, -1.2, F + 1.0), (SX1, 1.2, F + 2.9))
    for s in (-1, 1):
        z = sorted((s * 2.3, s * 2.85))
        cbox(c, (71.3, z[0], F), (74.9, z[1], F + 1.95))
    cbox(c, (71.2, -0.65, F + 4.2), (76.2, 0.65, F + 4.8))
    room.finish_collider(c, "Dropship", root)
    kit.export(root, "dropship.gltf")


if __name__ == "__main__":
    build_bay()
    dropship()
    print("EXTRACTION DONE")
