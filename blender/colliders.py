"""Collision for the lab walls and the boss arm. No Blender needed, only numpy and scipy:
  python blender/colliders.py            (run from the scene folder)

The engine collides with ONE side of every triangle, so collision shapes are built here as plain
closed solids whose faces are wound outwards by construction, and blender/check_kit.py proves it.
In Decentraland a mesh whose name ends in _collider is invisible and is used for collision only.

1. THE WALLS  ->  assets/models/colliders/arena_wall.gltf
   The visible wall (assets/models/lab_walls.glb) is single sheets, pipes and lamp lenses: fine to
   look at, poor to collide with. This writes a separate invisible shell from the same numbers
   blender/lab_walls.py uses: the wall face, the 32 columns with their plinths and lamp housings,
   and the ring beams. The scene loads it next to the visible wall (src/labWalls.ts).

2. THE BOSS  ->  added inside assets/models/boss/boss_*.gltf
   Every mesh node of every arm part gets a child node "<name>_collider": a convex hull fitted to
   that node's own geometry, long parts being cut into a few slabs first so the hull follows their
   shape. The hulls are children of the nodes they wrap, so the fingers' hulls follow the finger
   animation. Running this again replaces the hulls it added before, so it is safe to repeat. If
   blender/robot_arm_boss.py is ever re-run, run this afterwards.
"""
import json
import math
import os
import sys

import numpy as np
from scipy.spatial import ConvexHull, HalfspaceIntersection, QhullError

ROOT = sys.argv[1] if len(sys.argv) > 1 else "."
BOSS_DIR = os.path.join(ROOT, "assets/models/boss")
WALL_OUT = os.path.join(ROOT, "assets/models/colliders/arena_wall.gltf")
TAU = math.tau


# ================================================================== writing glTF
def flat(tris):
    """(T,3,3) triangles -> positions, normals (one flat normal per face) as float32."""
    tris = np.asarray(tris, np.float64)
    n = np.cross(tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0])
    ln = np.linalg.norm(n, axis=1)
    keep = ln > 1e-10
    tris, n = tris[keep], n[keep] / ln[keep][:, None]
    return tris.reshape(-1, 3).astype(np.float32), np.repeat(n, 3, axis=0).astype(np.float32)


def add_mesh(g, blob, name, tris, parent=None):
    """Append one position+normal mesh and a node for it to glTF dict g; blob is the bytearray of
    buffer 0. Returns the new node's index."""
    pos, nrm = flat(tris)
    idx = np.arange(len(pos), dtype=np.uint32)

    def view(data, target):
        while len(blob) % 4:
            blob.append(0)
        g["bufferViews"].append({"buffer": 0, "byteOffset": len(blob), "byteLength": data.nbytes, "target": target})
        blob.extend(data.tobytes())
        return len(g["bufferViews"]) - 1

    def accessor(bv, ctype, count, kind, **extra):
        g["accessors"].append({"bufferView": bv, "componentType": ctype, "count": count, "type": kind, **extra})
        return len(g["accessors"]) - 1

    a_pos = accessor(view(pos, 34962), 5126, len(pos), "VEC3", min=pos.min(0).tolist(), max=pos.max(0).tolist())
    a_nrm = accessor(view(nrm, 34962), 5126, len(nrm), "VEC3")
    a_idx = accessor(view(idx, 34963), 5125, len(idx), "SCALAR")
    g["meshes"].append({"name": name, "primitives": [{"attributes": {"POSITION": a_pos, "NORMAL": a_nrm}, "indices": a_idx, "mode": 4}]})
    g["nodes"].append({"name": name, "mesh": len(g["meshes"]) - 1})
    node = len(g["nodes"]) - 1
    if parent is None:
        g["scenes"][g.get("scene", 0)]["nodes"].append(node)
    else:
        g["nodes"][parent].setdefault("children", []).append(node)
    return node


# ================================================================== solids (faces wound outwards)
def quad(a, b, c, d):
    return [(a, b, c), (a, c, d)]


def block(p):
    """Six-sided solid from 8 corners: p[0..3] one end, p[4..7] the other, same order round.
    Each face is turned to point away from the middle of the solid."""
    p = np.asarray(p, float)
    mid = p.mean(0)
    out = []
    for f in [(0, 1, 2, 3), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]:
        a, b, c, d = (p[i] for i in f)
        if np.dot(np.cross(b - a, c - a), (a + b + c + d) / 4 - mid) < 0:
            a, b, c, d = d, c, b, a
        out += quad(a, b, c, d)
    return out


def _hull_tris(q):
    """Exact convex hull of points as outward-wound triangles ([] if they do not span a volume)."""
    if len(q) < 4:
        return []
    try:
        h = ConvexHull(q)
    except QhullError:
        return []
    out = []
    for s, eq in zip(h.simplices, h.equations):
        a, b, c = q[s]
        if np.dot(np.cross(b - a, c - a), eq[:3]) < 0:
            b, c = c, b
        out.append((a, b, c))
    return out


def _directions(fine):
    """26 directions (faces, edges and corners of a cube), or 50 for a closer fit, spread evenly
    enough to shave a hull down from every side."""
    d = set()
    for x in (-1, 0, 1):
        for y in (-1, 0, 1):
            for z in (-1, 0, 1):
                if (x, y, z) != (0, 0, 0):
                    d.add((x, y, z))
    for a in (-1, 1) if fine else ():
        for b in (-2, 2):
            d.update([(a, b, 0), (b, a, 0), (a, 0, b), (b, 0, a), (0, a, b), (0, b, a)])
    d = np.array(sorted(d), float)
    return d / np.linalg.norm(d, axis=1)[:, None]


DIRS_COARSE, DIRS_FINE = _directions(False), _directions(True)


def hull(points, max_tris=220, fine=True, pad=0.01):
    """Convex shape wrapping a point cloud, as outward-wound triangles. The exact hull is used
    when it is simple enough. Otherwise the cloud is boxed in from 26 or 50 directions, which
    gives a shape with that many flat sides at most that still contains every point (it never
    cuts a corner off)."""
    DIRS = DIRS_FINE if fine else DIRS_COARSE
    pts = np.unique(np.round(np.asarray(points, float), 3), axis=0)
    if len(pts) < 4:
        return []
    tris = _hull_tris(pts)
    if tris and len(tris) <= max_tris:
        return tris
    reach = (pts @ DIRS.T).max(0) + pad                      # how far the cloud goes in each direction
    planes = np.hstack([DIRS, -reach[:, None]])              # n.x - reach <= 0
    corners = HalfspaceIntersection(planes, pts.mean(0)).intersections
    return _hull_tris(np.unique(np.round(corners, 4), axis=0))


# ================================================================== 1. the walls
# numbers from blender/lab_walls.py
R = 63.1
WALK, WHITE0, PANEL_TOP = 4.0, 22.4, 99.0
B = PANEL_TOP
G0, G1, TOP = B + 10.6, B + 17.6, B + 20.4
COLUMNS = 32
REACH = 125.0  # the climb goes to the top of the wall (top deck 108m), so every beam up there is solid
BEAMS = [b for b in [(0.6, WHITE0 - 0.8, WHITE0)] + [(0.45, zb - 0.4, zb + 0.4) for zb in (WHITE0 + (PANEL_TOP - WHITE0) * k / 3 for k in (1, 2))] +
         [(0.7, B - 0.8, B), (0.7, B + 9.6, G0), (0.6, G1, G1 + 0.8), (1.0, G1 + 0.8, TOP)] if b[1] < REACH]
LAMPS = [z for z in (WHITE0 + (PANEL_TOP - WHITE0) * (k + 0.5) / 3 - 0.55 for k in range(3)) if z < REACH]
BEHIND = R + 0.4   # how far the solids are sunk into the wall, so nothing is left open at the back
# The blast door on the +X side opens on to the starting lab (blender/lab_room.py). In this
# file's space that door is at angle pi (x = -63). It is four wall segments wide.
DOORWAY = {"angle": math.pi, "half_angle": 2 * TAU / 128, "y0": 22.4, "y1": 31.2}
# The extraction doorway, straight above it at the top of the wall (blender/lab_walls.py TD0, TD1):
# its sill is the top ring's deck. The room behind it is the starting lab's, raised by RISE.
RISE = 14 * (22.4 - WALK) / 3          # from the spawn ring (level 3) to the top ring (level 17)
TOP_DOORWAY = {"y0": DOORWAY["y0"] + RISE, "y1": DOORWAY["y1"] + RISE}


def P(r, a, h):
    """Arena polar (radius, angle, height) -> glTF space (y up). Same turn as the Blender exports."""
    return np.array([r * math.cos(a), h, -r * math.sin(a)])


def radial_box(a, half_w, r_in, z0, z1):
    """Box standing against the wall at angle a, from r_in back into the wall."""
    t = np.array([-math.sin(a), 0.0, -math.cos(a)]) * half_w   # along the wall
    ends = []
    for r in (r_in, BEHIND):
        c0, c1 = P(r, a, z0), P(r, a, z1)
        ends.append([c0 - t, c0 + t, c1 + t, c1 - t])
    return block(ends[0] + ends[1])


def build_wall():
    tris = []
    segs = 128
    # the wall face: one sheet all the way up, facing the arena. It starts at the ground, below
    # the portal, so there is no way out underneath it.
    for i in range(segs):
        a0, a1 = TAU * i / segs, TAU * (i + 1) / segs
        # the starting lab's doorway is left open: there the sheet is in two parts, below the
        # sill and above the head (the door leaves carry their own collision)
        doorway = abs((a0 + a1) / 2 - DOORWAY["angle"]) < DOORWAY["half_angle"]
        spans = ((0.0, DOORWAY["y0"]), (DOORWAY["y1"], TOP_DOORWAY["y0"]), (TOP_DOORWAY["y1"], TOP)) if doorway else ((0.0, TOP),)
        for y0, y1 in spans:
            a, b, c, d = P(R, a0, y0), P(R, a1, y0), P(R, a1, y1), P(R, a0, y1)
            if np.dot(np.cross(b - a, c - a), -(a + c) / 2 * np.array([1, 0, 1])) < 0:   # must face the centre
                a, b, c, d = d, c, b, a
            tris += quad(a, b, c, d)
    # each doorway's steel jambs and header (from blender/lab_walls.py), and the wall beside them
    for rise in (0.0, RISE):
        y0, y1, top = DOORWAY["y0"] + rise, DOORWAY["y1"] + rise, 32.0 + rise
        for side in (-1, 1):
            z = side * 6.4
            tris += block([[-BEHIND, y0, z - 0.48], [-62.03, y0, z - 0.48], [-62.03, top, z - 0.48], [-BEHIND, top, z - 0.48],
                           [-BEHIND, y0, z + 0.48], [-62.03, y0, z + 0.48], [-62.03, top, z + 0.48], [-BEHIND, top, z + 0.48]])
        tris += block([[-BEHIND, y1, -7.09], [-62.4, y1, -7.09], [-62.4, top, -7.09], [-BEHIND, top, -7.09],
                       [-BEHIND, y1, 7.09], [-62.4, y1, 7.09], [-62.4, top, 7.09], [-BEHIND, top, 7.09]])
    # ring beams: ledges that stick out of the wall
    # (one unbroken hoop each: top, front and underside, with its back sunk into the wall)
    hoop = 64
    for depth, z0, z1 in BEAMS:
        mid_r, mid_z = (R - depth + BEHIND) / 2, (z0 + z1) / 2
        across_top_door = z0 < TOP_DOORWAY["y1"] and z1 > TOP_DOORWAY["y0"]
        for i in range(hoop):
            a0, a1 = TAU * i / hoop, TAU * (i + 1) / hoop
            if across_top_door and abs((a0 + a1) / 2 - DOORWAY["angle"]) < DOORWAY["half_angle"]:
                continue   # the gallery's sill and header beams stop either side of the extraction doorway
            ring0 = [P(R - depth, a0, z0), P(BEHIND, a0, z0), P(BEHIND, a0, z1), P(R - depth, a0, z1)]
            ring1 = [P(R - depth, a1, z0), P(BEHIND, a1, z0), P(BEHIND, a1, z1), P(R - depth, a1, z1)]
            mid = (P(mid_r, a0, mid_z) + P(mid_r, a1, mid_z)) / 2
            for j in range(4):
                a, b, c, d = ring0[j], ring1[j], ring1[(j + 1) % 4], ring0[(j + 1) % 4]
                if np.dot(np.cross(b - a, c - a), (a + b + c + d) / 4 - mid) < 0:
                    a, b, c, d = d, c, b, a
                tris += quad(a, b, c, d)
    # columns, their plinths and the lamp housings on them
    for k in range(COLUMNS):
        a = (k + 0.5) * TAU / COLUMNS
        tris += radial_box(a, 0.55, R - 0.85, WALK, G1 + 0.8)
        tris += radial_box(a, 0.75, R - 1.0, WALK, WALK + 1.2)
        for zl in LAMPS:
            tris += radial_box(a, 0.45, R - 1.45, zl, zl + 1.1)
    g = {"asset": {"version": "2.0", "generator": "blender/colliders.py"}, "scene": 0, "scenes": [{"nodes": []}],
         "nodes": [], "meshes": [], "accessors": [], "bufferViews": [], "buffers": [{}]}
    blob = bytearray()
    add_mesh(g, blob, "ArenaWall_collider", np.array(tris))
    os.makedirs(os.path.dirname(WALL_OUT), exist_ok=True)
    g["buffers"][0] = {"uri": "arena_wall.bin", "byteLength": len(blob)}
    open(WALL_OUT[:-5] + ".bin", "wb").write(blob)
    json.dump(g, open(WALL_OUT, "w"))
    print(f"WALL  arena_wall.gltf: {len(tris)} triangles")


# ================================================================== 2. the boss
CT = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
PARTS = ["boss_base", "boss_turret", "boss_upper", "boss_fore", "boss_tele1", "boss_tele2", "boss_tele3", "boss_hand"]
SLAB = 5.0        # long parts are cut into slabs about this long before hulling
MAX_SLABS = 7


def strip_old(g, blob):
    """Remove the colliders a previous run added (it leaves a note of where the file ended)."""
    note = g.get("extras", {}).get("colliders")
    if not note:
        return
    for key in ("nodes", "meshes", "accessors", "bufferViews"):
        del g[key][note[key]:]
    for n in g["nodes"]:
        if "children" in n:
            n["children"] = [c for c in n["children"] if c < note["nodes"]]
            if not n["children"]:
                del n["children"]
    del blob[note["binLength"]:]
    del g["extras"]["colliders"]


def node_points(g, blob, node):
    """All triangles of a node's mesh, in the node's own space, as (T,3,3)."""
    out = []
    for p in g["meshes"][node["mesh"]]["primitives"]:
        def acc(i):
            a = g["accessors"][i]; bv = g["bufferViews"][a["bufferView"]]
            off = bv.get("byteOffset", 0) + a.get("byteOffset", 0)
            nc = {"SCALAR": 1, "VEC3": 3}[a["type"]]
            arr = np.frombuffer(bytes(blob), dtype=CT[a["componentType"]], count=a["count"] * nc, offset=off)
            return arr.reshape(-1, nc) if nc > 1 else arr
        pos = acc(p["attributes"]["POSITION"]).astype(float)
        idx = acc(p["indices"]).astype(int).reshape(-1, 3) if "indices" in p else np.arange(len(pos)).reshape(-1, 3)
        out.append(pos[idx])
    return np.concatenate(out)


def slab_points(tris, axis, lo, hi):
    """The points of a triangle soup that lie between two planes across `axis`, including where
    its edges cross the planes (so each slab's hull is properly closed off at both ends)."""
    pts = [tris.reshape(-1, 3)]
    for a, b in ((0, 1), (1, 2), (2, 0)):
        p, q = tris[:, a], tris[:, b]
        for cut in (lo, hi):
            d0, d1 = p[:, axis] - cut, q[:, axis] - cut
            cross = (d0 * d1) < 0
            t = d0[cross] / (d0[cross] - d1[cross])
            pts.append(p[cross] + (q[cross] - p[cross]) * t[:, None])
    pts = np.concatenate(pts)
    return pts[(pts[:, axis] >= lo - 1e-6) & (pts[:, axis] <= hi + 1e-6)]


def fit(tris, max_tris=220, fine=True):
    """Convex pieces that wrap a mesh: one hull, or a row of hulls for anything long."""
    pts = tris.reshape(-1, 3)
    size = pts.max(0) - pts.min(0)
    axis = int(np.argmax(size))
    others = np.sort(np.delete(size, axis))
    n = 1 if size[axis] < 1.5 * others[-1] else int(min(MAX_SLABS, max(2, math.ceil(size[axis] / SLAB))))
    out = []
    lo = pts[:, axis].min()
    for k in range(n):
        a, b = lo + size[axis] * k / n, lo + size[axis] * (k + 1) / n
        out += hull(slab_points(tris, axis, a, b) if n > 1 else pts, max_tris, fine)
    return out


def build_boss():
    total = 0
    for part in PARTS:
        path = os.path.join(BOSS_DIR, part + ".gltf")
        g = json.load(open(path))
        bin_path = os.path.join(BOSS_DIR, g["buffers"][0]["uri"])
        blob = bytearray(open(bin_path, "rb").read())
        strip_old(g, blob)
        note = {"binLength": len(blob), **{k: len(g[k]) for k in ("nodes", "meshes", "accessors", "bufferViews")}}
        count = 0
        for i in range(note["nodes"]):
            node = g["nodes"][i]
            if "mesh" not in node or "_collider" in node.get("name", ""):
                continue
            # the hand is 18 small moving pieces, so its shapes are kept simpler than the arm's
            tris = fit(node_points(g, blob, node), 96, False) if part == "boss_hand" else fit(node_points(g, blob, node))
            if tris:
                add_mesh(g, blob, node.get("name", f"node{i}") + "_collider", np.array(tris), parent=i)
                count += len(tris)
        g.setdefault("extras", {})["colliders"] = note
        g["buffers"][0]["byteLength"] = len(blob)
        open(bin_path, "wb").write(blob)
        json.dump(g, open(path, "w"))
        total += count
        print(f"BOSS  {part}.gltf: {len(g['nodes']) - note['nodes']} collision shapes, {count} triangles")
    print(f"BOSS  total {total} triangles")


if __name__ == "__main__":
    build_wall()
    build_boss()
