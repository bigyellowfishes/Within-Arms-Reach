"""Check the collision of the lab walls and the boss arm, read straight from the model files:
  python blender/check_arena.py          (run from the scene folder)

Walls:  shoot probes outwards from inside the arena at every angle and many heights. Each must be
        stopped by the FRONT of a collision face at the wall (the engine ignores the back).
Boss:   every visible piece of every arm part must have its own collision shape; every face of
        every shape must point outwards; and the shape must actually wrap the piece it belongs to.
Exits with an error if anything fails.
"""
import json, math, os, struct, sys
import numpy as np

ROOT = sys.argv[1] if len(sys.argv) > 1 else "."
CT = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
NC = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


def read(path):
    """Every mesh primitive of a .gltf, in its node's own space, with the node tree."""
    g = json.load(open(path))
    bufs = [open(os.path.join(os.path.dirname(path), b["uri"]), "rb").read() for b in g["buffers"]]
    def acc(i):
        a = g["accessors"][i]; bv = g["bufferViews"][a["bufferView"]]
        off = bv.get("byteOffset", 0) + a.get("byteOffset", 0); nc = NC[a["type"]]
        arr = np.frombuffer(bufs[bv["buffer"]], dtype=CT[a["componentType"]], count=a["count"] * nc, offset=off)
        return arr.reshape(-1, nc) if nc > 1 else arr
    tris = {}
    for i, n in enumerate(g["nodes"]):
        if "mesh" in n:
            parts = []
            for p in g["meshes"][n["mesh"]]["primitives"]:
                pos = acc(p["attributes"]["POSITION"]).astype(float)
                idx = acc(p["indices"]).astype(int).reshape(-1, 3) if "indices" in p else np.arange(len(pos)).reshape(-1, 3)
                parts.append(pos[idx])
            tris[i] = np.concatenate(parts)
    return g, tris


def winding(q, tri):
    """Winding number of triangles (T,3,3) round points q (Q,3): 0 in open air, -1 inside one
    outward-facing solid, -2 inside two that overlap. Anything else means faces are inside out."""
    out = np.zeros(len(q))
    for s in range(0, len(q), 128):
        qq = q[s:s + 128][:, None, :]
        A, B, C = tri[None, :, 0] - qq, tri[None, :, 1] - qq, tri[None, :, 2] - qq
        la, lb, lc = (np.linalg.norm(x, axis=2) for x in (A, B, C))
        num = np.einsum("qti,qti->qt", A, np.cross(B, C))
        den = la * lb * lc + np.einsum("qti,qti->qt", A, B) * lc + np.einsum("qti,qti->qt", B, C) * la + np.einsum("qti,qti->qt", C, A) * lb
        out[s:s + 128] = -(2 * np.arctan2(num, den)).sum(1) / (4 * np.pi)
    return out


fails = 0
# ------------------------------------------------------------------ walls
g, tris = read(os.path.join(ROOT, "assets/models/colliders/arena_wall.gltf"))
names = [g["nodes"][i]["name"] for i in tris]
wall = np.concatenate(list(tris.values()))
e1, e2 = wall[:, 1] - wall[:, 0], wall[:, 2] - wall[:, 0]
nrm = np.cross(e1, e2)
print(f"WALLS  {names}: {len(wall)} triangles")
def shoot(o, d):
    """Distance along d from o to the first face hit from its front, or None."""
    front = nrm @ d < -1e-9
    h = np.cross(d, e2); det = np.einsum("ij,ij->i", e1, h)
    ok = front & (np.abs(det) > 1e-12)
    inv = np.where(ok, 1.0 / np.where(ok, det, 1), 0)
    s = o - wall[:, 0]; u = np.einsum("ij,ij->i", s, h) * inv
    q = np.cross(s, e1); v = (q @ d) * inv; t = np.einsum("ij,ij->i", q, e2) * inv
    ok &= (u >= -1e-9) & (v >= -1e-9) & (u + v <= 1 + 1e-9) & (t > 0)
    return t[ok].min() if ok.any() else None
heights = [0.3, 2.0, 3.9, 4.6, 10.1, 16.3, 21.9, 22.5, 28.5, 34.7, 35.3, 40.8, 47.0, 47.9, 53.1, 59.3, 61.0, 66.0, 73.5, 80.0, 100.0, 119.0]
holes, near, far, doorway = 0, 99.0, 0.0, 0
for h in heights:
    for a in np.linspace(0, math.tau, 720, endpoint=False) + 0.0007:
        d = np.array([math.cos(a), 0.0, -math.sin(a)])
        t = shoot(np.array([0.0, h, 0.0]) + d * 50.0, d)
        if 22.4 < h < 31.2 and abs(a - math.pi) < 5.92 / 63.1:
            doorway += t is None       # the starting lab's doorway must be open
            continue
        if t is None:
            holes += 1
        else:
            near, far = min(near, 50 + t), max(far, 50 + t)
bad = holes > 0 or far > 63.11 or near < 61.5
fails += bad
doorway_probes = sum(1 for h in heights if 22.4 < h < 31.2 for a in np.linspace(0, math.tau, 720, endpoint=False) + 0.0007 if abs(a - math.pi) < 5.92 / 63.1)
bad = doorway != doorway_probes
fails += bad
print(f"WALLS  the starting lab's doorway: {doorway} of {doorway_probes} probes pass through", "  FAIL" if bad else "  ok")
print(f"WALLS  outward probes {len(heights) * 720}: holes {holes}, stopped between {near:.2f} m and {far:.2f} m from the centre (wall face is 63.10)", "  FAIL" if bad else "  ok")
# standing on the beams, plinths and lamp housings: drop a probe on each from above
stands = 0; tested = 0
for label, r, h in [("beam under the gate sill", 62.8, 22.4), ("beam at 47.9 m", 62.9, 48.33), ("beam at 73.5 m", 62.9, 73.87), ("column plinth", 62.4, 5.2), ("lamp housing at 35 m", 62.0, 35.72)]:
    col = label.startswith("column") or label.startswith("lamp")
    angs = [(k + 0.5) * math.tau / 32 for k in range(32)] if col else np.linspace(0, math.tau, 180, endpoint=False) + 0.003
    got = []
    for a in angs:
        if not col and min(abs((a - (k + 0.5) * math.tau / 32 + math.pi) % math.tau - math.pi) for k in range(32)) * 63 < 0.6:
            continue   # a column stands here instead
        t = shoot(np.array([r * math.cos(a), h + 1.0, -r * math.sin(a)]), np.array([0.0, -1.0, 0.0]))
        got.append(None if t is None else h + 1.0 - t)
    bad = any(x is None or abs(x - h) > 0.02 for x in got)
    fails += bad
    print(f"WALLS  top of the {label:26} probes {len(got):4}", "  FAIL" if bad else "  ok")

# ------------------------------------------------------------------ boss
for part in ["boss_base", "boss_turret", "boss_upper", "boss_fore", "boss_tele1", "boss_tele2", "boss_tele3", "boss_hand"]:
    g, tris = read(os.path.join(ROOT, "assets/models/boss", part + ".gltf"))
    nodes = g["nodes"]
    pieces = wrong = total = 0; missing = []; cover = []
    for i, n in enumerate(nodes):
        if i not in tris or "_collider" in n.get("name", ""):
            continue
        pieces += 1
        kids = [c for c in n.get("children", []) if c in tris and nodes[c].get("name", "").endswith("_collider")]
        if not kids or any(k in nodes[c] for c in kids for k in ("translation", "rotation", "scale", "matrix")):
            missing.append(n.get("name")); continue
        col = np.concatenate([tris[c] for c in kids])
        total += len(col)
        cn = np.cross(col[:, 1] - col[:, 0], col[:, 2] - col[:, 0]); cn /= np.linalg.norm(cn, axis=1)[:, None]
        w = winding(col.mean(1) + 0.004 * cn, col)
        wrong += int((np.abs(w - np.round(w)) > 0.03).sum() + (np.round(w) > 0).sum())
        # does the shape wrap the piece? pull each visible corner a touch towards the middle and
        # ask whether it is inside the collision shape
        v = np.unique(np.round(tris[i].reshape(-1, 3), 3), axis=0)
        if len(v) > 400:
            v = v[:: len(v) // 400]
        mid = (tris[i].reshape(-1, 3).max(0) + tris[i].reshape(-1, 3).min(0)) / 2
        inside = winding(v + (mid - v) * 0.04, col) < -0.5
        cover.append(inside.mean())
    bad = bool(missing) or wrong > 0 or (cover and min(cover) < 0.9)
    fails += bad
    print(f"BOSS   {part:12} pieces {pieces:3}  with a collision shape {pieces - len(missing):3}  triangles {total:5}  facing wrong {wrong:3}  "
          f"piece least wrapped {min(cover) * 100 if cover else 0:5.1f}%", "  FAIL " + str(missing) if bad else "  ok")
print("\nARENA CHECK:", "PASS" if fails == 0 else f"{fails} FAILED")
sys.exit(1 if fails else 0)
