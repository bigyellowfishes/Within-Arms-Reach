"""Checks the starting lab's collision by firing rays at it, the way the engine does: a ray only
hits the front of a triangle. Reads the .gltf/.bin files directly (numpy only).
  python blender/check_start.py           (run from the scene folder)

Room space is metres from the arena centre: X towards the door wall and on into the room, Y up,
Z along the wall. The numbers must agree with blender/lab_room.py.
"""
import json
import os
import sys

import numpy as np

ROOT = sys.argv[1] if len(sys.argv) > 1 else "."
START = os.path.join(ROOT, "assets/models/start")
CT = {5121: np.uint8, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
NC = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}
DOOR_HALF, FLOOR, DOOR_TOP = 5.92, 22.4, 31.2
X0, X1, HALF_W, CEIL = 63.45, 79.45, 7.5, 31.6
PODS = [(X0 + dx, s * 4.75) for dx in (3.4, 7.3, 11.2) for s in (-1, 1)]


def colliders(name):
    g = json.load(open(os.path.join(START, name)))
    bufs = [open(os.path.join(START, b["uri"]), "rb").read() for b in g["buffers"]]

    def acc(i):
        a = g["accessors"][i]; bv = g["bufferViews"][a["bufferView"]]
        arr = np.frombuffer(bufs[bv["buffer"]], CT[a["componentType"]], a["count"] * NC[a["type"]], bv.get("byteOffset", 0) + a.get("byteOffset", 0))
        return arr.reshape(-1, NC[a["type"]]) if NC[a["type"]] > 1 else arr
    tris = []
    for n in g["nodes"]:
        if "mesh" in n and "_collider" in n["name"]:
            for p in g["meshes"][n["mesh"]]["primitives"]:
                t = acc(p["attributes"]["POSITION"]).astype(float)[acc(p["indices"]).astype(int).reshape(-1, 3)]
                tris.append(t * [-1, 1, 1])        # glTF -> room space: the engine mirrors x, which also turns the winding
    return np.concatenate(tris)[:, ::-1]           # ...so turn it back


def hit(T, o, d, far=60.0):
    """Distance along the ray to the first triangle whose front faces it (None = nothing)."""
    o, d = np.array(o, float), np.array(d, float)
    e1, e2 = T[:, 1] - T[:, 0], T[:, 2] - T[:, 0]
    p = np.cross(d, e2); det = np.einsum("ij,ij->i", e1, p)
    ok = det > 1e-9                                # front faces only
    inv = np.where(ok, 1.0 / np.where(ok, det, 1), 0)
    s = o - T[:, 0]; u = np.einsum("ij,ij->i", s, p) * inv
    q = np.cross(s, e1); v = (q @ d) * inv; t = np.einsum("ij,ij->i", e2, q) * inv
    ok &= (u >= -1e-9) & (v >= -1e-9) & (u + v <= 1 + 1e-9) & (t > 1e-6) & (t < far)
    return float(t[ok].min()) if ok.any() else None


room, leaf_a, leaf_b = colliders("lab_room.gltf"), colliders("door_leaf_a.gltf"), colliders("door_leaf_b.gltf")
shut = np.concatenate([room, leaf_a, leaf_b])
slid = np.concatenate([room, leaf_a + [0, 0, 6.1], leaf_b - [0, 0, 6.1]])
fails = []


def expect(what, ok):
    if not ok:
        fails.append(what)


# 1. the floor: solid everywhere a player can stand, including through the doorway
n = 0
for x in np.arange(63.0, X1 - 0.3, 0.37):
    for z in np.arange(-HALF_W + 0.3, HALF_W - 0.29, 0.37):
        if x < X0 + 0.5 and abs(z) > DOOR_HALF - 0.1:
            continue
        t = hit(room, (x, FLOOR + 1.5, z), (0, -1, 0))
        n += 1
        expect(f"floor missing at X {x:.2f} Z {z:.2f}", t is not None and t <= 1.5 + 0.01)
print(f"floor: {n} probes")
# 2. the walls and ceiling hold from the inside, at several heights
n = 0
for y in (FLOOR + 0.3, FLOOR + 1.0, FLOOR + 1.9, FLOOR + 5.0, CEIL - 0.3):
    for k in np.linspace(0.02, 0.98, 41):
        x, z = X0 + 0.6 + k * (X1 - X0 - 1.2), -HALF_W + 0.3 + k * (2 * HALF_W - 0.6)
        for o, d, lim in (((x, y, 0), (0, 0, 1), HALF_W), ((x, y, 0), (0, 0, -1), HALF_W), ((71, y, z), (1, 0, 0), X1 - 71)):
            t = hit(room, o, d); n += 1
            expect(f"wall open at {o} towards {d}", t is not None and t <= lim + 0.01)
        if abs(z) > DOOR_HALF + 0.05 or y > DOOR_TOP + 0.05:      # the door wall, beside and above the doorway
            t = hit(room, (71, y, z), (-1, 0, 0)); n += 1
            expect(f"door wall open at Y {y:.1f} Z {z:.2f}", t is not None and t <= 71 - X0 + 0.35)
for x in np.arange(X0 + 0.3, X1 - 0.2, 0.9):
    for z in np.arange(-HALF_W + 0.3, HALF_W - 0.2, 0.9):
        if any(np.hypot(x - px, z - pz) < 1.5 for px, pz in PODS):
            continue
        t = hit(room, (x, CEIL - 1, z), (0, 1, 0)); n += 1
        expect(f"ceiling open at X {x:.1f} Z {z:.1f}", t is not None and t <= 1.01)
print(f"walls and ceiling: {n} probes")
# 3. the door: shut it stops players both ways, open it lets them through
n = 0
for y in (FLOOR + 0.3, FLOOR + 1.0, FLOOR + 1.9):
    for z in np.linspace(-DOOR_HALF + 0.45, DOOR_HALF - 0.45, 31):
        out, back = hit(shut, (66, y, z), (-1, 0, 0), 6.0), hit(shut, (61.5, y, z), (1, 0, 0), 6.0)
        expect(f"shut door lets players out at Z {z:.2f}", out is not None and out < 3.2)
        expect(f"shut door lets players in at Z {z:.2f}", back is not None and back < 2.2)
        expect(f"open door still blocked at Y {y:.1f} Z {z:.2f}", hit(slid, (66, y, z), (-1, 0, 0), 6.0) is None)
        n += 3
print(f"door: {n} probes")
# 4. the pods are solid and the way down the middle is clear
for px, pz in PODS:
    t = hit(room, (px, FLOOR + 1.0, 0), (0, 0, np.sign(pz)))
    expect(f"pod at X {px:.1f} Z {pz:.1f} is not solid", t is not None and t < abs(pz) - 0.9)
t = hit(room, (X0 + 0.6, FLOOR + 1.0, 0), (1, 0, 0))
expect("something blocks the middle of the room", t is not None and t > 13)

# 5. nothing of the wall model is left standing in the doorway (blender/start_room.py clears it).
#    This looks at what is drawn, not at collision: any triangle, seen from either side.
import struct
raw = open(os.path.join(ROOT, "assets/models/lab_walls.glb"), "rb").read()
jlen = struct.unpack_from("<I", raw, 12)[0]
wg = json.loads(raw[20:20 + jlen]); wbin = 20 + jlen + 8
wall = []
for mesh in wg["meshes"]:
    for p in mesh["primitives"]:
        a = wg["accessors"][p["attributes"]["POSITION"]]; bv = wg["bufferViews"][a["bufferView"]]
        pos = np.frombuffer(raw, np.float32, a["count"] * 3, wbin + bv.get("byteOffset", 0) + a.get("byteOffset", 0)).reshape(-1, 3).astype(float)
        ia = wg["accessors"][p["indices"]]; ibv = wg["bufferViews"][ia["bufferView"]]
        idx = np.frombuffer(raw, CT[ia["componentType"]], ia["count"], wbin + ibv.get("byteOffset", 0) + ia.get("byteOffset", 0)).reshape(-1, 3).astype(int)
        t = pos[idx] * [-1, 1, 1]
        near = (t[:, :, 0].max(1) > 60) & (np.abs(t[:, :, 2]).min(1) < 7)       # only the triangles round this door
        wall.append((mesh["name"], t[near]))
n = 0
for y in np.arange(FLOOR + 0.2, DOOR_TOP - 0.05, 0.61):
    for z in np.arange(-5.45, 5.46, 0.47):
        n += 1
        for name, T in wall:
            both = np.concatenate([T, T[:, ::-1]])
            if len(both) and hit(both, (50, y, z), (1, 0, 0), 14.5) is not None:
                expect(f"the wall model's {name} is drawn across the doorway at Y {y:.1f} Z {z:.2f}", False)
print(f"doorway in the wall model: {n} probes")

for f in fails[:25]:
    print("  FAIL", f)
print("START CHECK:", "PASS" if not fails else f"{len(fails)} failures")
sys.exit(1 if fails else 0)
