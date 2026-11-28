"""The stand a gun is found on, and the hand's weak-spot core.

Run from the scene folder (Blender 4.2 or newer, or the bpy Python module):
  blender --background --factory-startup --python blender/weapons.py -- .

Writes assets/models/weapons/weapon_stand and weak_core (.gltf + .bin each). It borrows the kit's
builder, materials and atlas from blender/modules.py, so both are the same steel as everything
else in the lab. The five guns themselves are modelled by blender/guns.py.

Stand space, in metres: `f` along the tray (the way a gun's barrel lies), `u` up, `r` away from
the player. In the scene that is the model's +Z, +Y and +X.
"""
import math
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
_argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
ROOT = os.path.abspath(_argv[0] if _argv else ".")
sys.argv = [sys.argv[0], "--", os.path.join(ROOT, "assets/models/weapons"), os.path.join(ROOT, "assets/models/kit/textures")]
sys.path.insert(0, HERE)

import bpy                        # noqa: E402
import bmesh                      # noqa: E402
from mathutils import Vector      # noqa: E402

import modules as kit             # noqa: E402  (the climbing kit's generator, used as a library)

rect, ngon = kit.rect, kit.ngon


def G(r, u, f):
    """Gun space -> builder space."""
    return Vector((-r, -f, u))


M_STAND = kit.lamp_material("StandLight", (0.85, 0.95, 1.0), 4.0)
M_CORE = kit.lamp_material("WeakCore", (1.0, 0.25, 0.05), 8.0)


# ================================================================== helpers on top of the kit's builder
def _inset(outline, c):
    """The outline moved inwards by c (mitred corners). Outline: (f, u) points, either way round."""
    n = len(outline)
    area = sum(outline[i][0] * outline[(i + 1) % n][1] - outline[(i + 1) % n][0] * outline[i][1] for i in range(n))
    s = 1.0 if area > 0 else -1.0
    normals = []
    for i in range(n):
        (x0, y0), (x1, y1) = outline[i], outline[(i + 1) % n]
        ex, ey = x1 - x0, y1 - y0
        ln = math.hypot(ex, ey) or 1.0
        normals.append((-ey / ln * s, ex / ln * s))
    out = []
    for i in range(n):
        (ax, ay), (bx, by) = normals[i - 1], normals[i]
        k = c / max(0.35, 1.0 + ax * bx + ay * by)
        out.append((outline[i][0] + (ax + bx) * k, outline[i][1] + (ay + by) * k))
    return out


def _ears(poly):
    """Cut a simple polygon (it may have notches) into triangles: a list of index triples."""
    n = len(poly)
    area = sum(poly[i][0] * poly[(i + 1) % n][1] - poly[(i + 1) % n][0] * poly[i][1] for i in range(n))
    idx = list(range(n)) if area > 0 else list(range(n - 1, -1, -1))
    cross = lambda o, a, c: (a[0] - o[0]) * (c[1] - o[1]) - (a[1] - o[1]) * (c[0] - o[0])
    out = []
    guard = 0
    while len(idx) > 3 and guard < 10000:
        guard += 1
        for k in range(len(idx)):
            i0, i1, i2 = idx[k - 1], idx[k], idx[(k + 1) % len(idx)]
            p0, p1, p2 = poly[i0], poly[i1], poly[i2]
            if cross(p0, p1, p2) <= 1e-12:
                continue                                         # a notch, not an ear
            if any(cross(p0, p1, poly[j]) > 0 and cross(p1, p2, poly[j]) > 0 and cross(p2, p0, poly[j]) > 0
                   for j in idx if j not in (i0, i1, i2)):
                continue                                         # another corner pokes into it
            out.append((i0, i1, i2))
            idx.pop(k)
            break
        else:
            break
    if len(idx) == 3:
        out.append(tuple(idx))
    return out


def slab(b, outline, width, cell, ch=0.003, r0=0.0, mat=None):
    """A side silhouette, given as (f, u) points, cut out of plate `width` thick, with its edges
    eased by `ch` so it catches the light like a machined part and not like a cardboard cut-out.
    The outline may have notches: the two flat sides are cut into triangles here."""
    ch = min(ch, width / 2 - 0.0005)
    if ch <= 0.0002:
        small = outline
        rings = [[G(r0 + s * width / 2, u, f) for f, u in outline] for s in (-1, 1)]
    else:
        small = _inset(outline, ch)
        rings = [[G(r0 - width / 2, u, f) for f, u in small], [G(r0 - width / 2 + ch, u, f) for f, u in outline],
                 [G(r0 + width / 2 - ch, u, f) for f, u in outline], [G(r0 + width / 2, u, f) for f, u in small]]
    b._shell(rings, cell, mat, False, caps=False)
    for s in (-1, 1):
        for tri in _ears(small):
            b.face([G(r0 + s * width / 2, small[i][1], small[i][0]) for i in tri], cell, mat, size=(0.2, 0.2), out=G(s, 0, 0) - G(0, 0, 0))


def bar(b, f0, f1, u, w, h, cell, ch=0.003, r=0.0, mat=None):
    """A chamfered bar running forward from f0 to f1, w wide and h tall, centred on (r, u)."""
    b.prism(G(r, u, f0), G(r, u, f1), rect(w, h, ch), cell, mat)


def lathe(b, stations, u, cell, n=14, r=0.0, mat=None):
    """A turned part on the barrel's axis: stations are (f, radius) pairs."""
    rings = [[G(r + rad * math.cos(math.tau * k / n), u + rad * math.sin(math.tau * k / n), f) for k in range(n)] for f, rad in stations]
    b._shell(rings, cell, mat, True)


def rod(b, p0, p1, rad, cell, n=8, mat=None):
    """A round rod between two gun-space points (r, u, f)."""
    b.prism(G(*p0), G(*p1), ngon(rad, n), cell, mat, smooth=True)


def hose(b, pts, rad, cell, n=6):
    b.pipe([G(*p) for p in pts], rad, cell, n=n)


def export(b, name):
    root = kit.new_root(name)
    b.finish(name, root)
    kit.export(root, name + ".gltf")


# ================================================================== the stand a gun is found on
STAND_W, STAND_H = 1.50, 1.02      # width along the wall; height of the tray


def stand():
    """A steel armoury stand: a plinth, two uprights and a padded tray the gun lies on, lit from a
    strip under the tray. Stand space is gun space: the gun lies along f, the player comes at it
    from -r, and the origin is on the floor under the middle of the tray. The mat is at
    STAND_H + 0.008."""
    b, c = kit.Builder(), kit.Builder()
    w = STAND_W
    b.prism(G(0, 0.03, -w / 2), G(0, 0.03, w / 2), rect(0.52, 0.06, 0.015), "armour_dark")                 # plinth
    b.prism(G(0, 0.075, -w / 2 + 0.05), G(0, 0.075, w / 2 - 0.05), rect(0.40, 0.03, 0.008), "steel_rough")
    for f in (-0.48, 0.48):
        b.prism(G(0, 0.09, f), G(0, STAND_H - 0.12, f), rect(0.07, 0.10, 0.012), "steel_rough")           # uprights
        slab(b, [(f - 0.11, 0.09), (f + 0.11, 0.09), (f + 0.04, 0.24), (f - 0.04, 0.24)], 0.14, "armour_dark", ch=0.01)     # gussets
    b.prism(G(0, STAND_H - 0.15, -w / 2 + 0.12), G(0, STAND_H - 0.15, w / 2 - 0.12), rect(0.16, 0.07, 0.012), "armour_dark")   # cross beam
    b.prism(G(0, STAND_H - 0.190, -0.50), G(0, STAND_H - 0.190, 0.50), rect(0.06, 0.012, 0.0), None, mat=M_STAND)             # light strip under it
    # the tray the gun lies on: a steel pan with a rubber mat and a low lip all round
    b.prism(G(0, STAND_H - 0.02, -w / 2 + 0.04), G(0, STAND_H - 0.02, w / 2 - 0.04), rect(0.50, 0.04, 0.010), "steel_dark")
    b.prism(G(0, STAND_H + 0.004, -w / 2 + 0.08), G(0, STAND_H + 0.004, w / 2 - 0.08), rect(0.43, 0.008, 0.0), "rubber")
    for s in (-1, 1):
        b.prism(G(s * 0.237, STAND_H + 0.012, -w / 2 + 0.04), G(s * 0.237, STAND_H + 0.012, w / 2 - 0.04), rect(0.026, 0.026, 0.006), "armour_dark")
        b.prism(G(-0.224, STAND_H + 0.012, s * (w / 2 - 0.053)), G(0.224, STAND_H + 0.012, s * (w / 2 - 0.053)), rect(0.026, 0.026, 0.006), "armour_dark")
    # a small hazard-edged placard on the front, tilted up towards the player
    # (its two posts stand on the plinth and lean back with it)
    face = [G(-0.2285, 0.30, -0.30), G(-0.2285, 0.30, 0.30), G(-0.209, 0.62, 0.30), G(-0.209, 0.62, -0.30)]
    b.prism(G(-0.225, 0.06, -0.32), G(-0.19, 0.64, -0.32), rect(0.03, 0.03, 0.006), "steel_dark")
    b.prism(G(-0.225, 0.06, 0.32), G(-0.19, 0.64, 0.32), rect(0.03, 0.03, 0.006), "steel_dark")
    b.face(face, "hazard_stripes", uv=[(0, 0.35), (1, 0.35), (1, 0.65), (0, 0.65)], out=G(-1, 0.15, 0) - G(0, 0, 0))
    b.face([p + (G(0.004, 0, 0) - G(0, 0, 0)) for p in face], "steel_dark", size=(0.6, 0.3), out=G(1, -0.15, 0) - G(0, 0, 0))
    root = kit.new_root("WeaponStand")
    b.finish("WeaponStand", root)
    # collision: one block, so players walk round it
    g = c.bm(kit.M_ATLAS)
    lo, hi = (-0.27, 0.0, -w / 2), (0.27, STAND_H + 0.03, w / 2)
    corners = [G(x, y, z) for x in (lo[0], hi[0]) for y in (lo[1], hi[1]) for z in (lo[2], hi[2])]
    mid = sum(corners, Vector()) / 8
    for quad in ((0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)):
        f = g.faces.new([g.verts.new(corners[k]) for k in quad])
        f.normal_update()
        if f.normal.dot(f.calc_center_median() - mid) < 0:
            f.normal_flip()
    for layer in list(g.loops.layers.uv):
        g.loops.layers.uv.remove(layer)
    bmesh.ops.triangulate(g, faces=g.faces[:])
    me = bpy.data.meshes.new("WeaponStand_collider")
    g.to_mesh(me)
    g.free()
    ob = bpy.data.objects.new("WeaponStand_collider", me)
    kit.col.objects.link(ob)
    ob.parent = root
    kit.export(root, "weapon_stand.gltf")


# ================================================================== the hand's weak spot
CORE_R = 1.0   # the model is one metre in radius; the scene scales it to fit each spot


def core():
    """A power core let into the hand: a bolted steel collar round a glowing dome, guarded by
    four ribs. It looks along f (the scene turns it to face out of the hand) and sits with its
    collar on the surface at f = 0. The whole model is the target, so it has no separate
    collision mesh."""
    b = kit.Builder()
    lathe(b, [(-0.30, 1.00), (0.10, 1.00), (0.22, 0.90), (0.22, 0.70), (0.08, 0.66)], 0.0, "armour_dark", n=20)         # collar
    for k in range(10):
        t = math.tau * (k + 0.5) / 10
        lathe(b, [(0.22, 0.055), (0.29, 0.055)], 0.80 * math.sin(t), "chrome", n=6, r=0.80 * math.cos(t))               # bolts
    dome = [(0.06, 0.66)] + [(0.08 + 0.50 * math.sin(a), 0.66 * math.cos(a)) for a in [math.radians(d) for d in (12, 26, 40, 54, 68, 80)]] + [(0.595, 0.03)]
    lathe(b, dome, 0.0, None, n=20, mat=M_CORE)
    for k in range(4):                                                                                                    # guard ribs over the dome
        t = math.tau * k / 4 + math.pi / 4
        c0, s0 = math.cos(t), math.sin(t)
        b.pipe([G(0.86 * c0, 0.86 * s0, 0.20), G(0.74 * c0, 0.74 * s0, 0.44), G(0.50 * c0, 0.50 * s0, 0.62), G(0.20 * c0, 0.20 * s0, 0.70)], 0.045, "steel_rough", n=6)
    lathe(b, [(0.66, 0.24), (0.72, 0.24), (0.74, 0.20)], 0.0, "steel_rough", n=10)                                       # the hub the ribs meet at
    export(b, "weak_core")


if __name__ == "__main__":
    stand()
    core()
    print("WEAPONS DONE")
