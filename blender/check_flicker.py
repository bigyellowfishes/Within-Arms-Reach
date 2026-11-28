"""Find surfaces that would flicker in the engine: two visible faces lying in the same plane,
facing the same way, one on top of the other. Reads the .gltf/.bin files directly."""
import json, sys, os, numpy as np
kit = sys.argv[1]
CT = {5121: np.uint8, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
NC = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}
total = 0
for fn in sorted(f for f in os.listdir(kit) if f.endswith(".gltf")):
    g = json.load(open(os.path.join(kit, fn)))
    bufs = [open(os.path.join(kit, b["uri"]), "rb").read() for b in g["buffers"]]
    def acc(i):
        a = g["accessors"][i]; bv = g["bufferViews"][a["bufferView"]]
        arr = np.frombuffer(bufs[bv["buffer"]], CT[a["componentType"]], a["count"] * NC[a["type"]], bv.get("byteOffset", 0) + a.get("byteOffset", 0))
        return arr.reshape(-1, NC[a["type"]]) if NC[a["type"]] > 1 else arr
    tris = []
    for n in g["nodes"]:
        if "mesh" in n and "_collider" not in n["name"]:
            for p in g["meshes"][n["mesh"]]["primitives"]:
                tris.append(acc(p["attributes"]["POSITION"]).astype(float)[acc(p["indices"]).astype(int).reshape(-1, 3)])
    T = np.concatenate(tris)
    nrm = np.cross(T[:, 1] - T[:, 0], T[:, 2] - T[:, 0]); area = np.linalg.norm(nrm, axis=1)
    keep = area > 2e-4; T, nrm, area = T[keep], nrm[keep] / area[keep][:, None], area[keep]
    d = np.einsum("ij,ij->i", nrm, T[:, 0])
    groups = {}
    for i, k in enumerate(zip(*np.round(nrm * 40).astype(int).T, np.round(d / 0.006).astype(int))):
        groups.setdefault(k, []).append(i)
    bad = []; spots = []
    for idx in groups.values():
        if len(idx) < 2: continue
        idx = np.array(idx); P = T[idx]; c = P.mean(1)
        n = nrm[idx[0]]; u = np.cross(n, [0.3, 0.5, 0.81]); u /= np.linalg.norm(u); v = np.cross(n, u)
        A, B, C = (np.stack([P[:, k] @ u, P[:, k] @ v], 1) for k in range(3)); Q = np.stack([c @ u, c @ v], 1)
        def side(p0, p1): return (p1[None, :, 0] - p0[None, :, 0]) * (Q[:, None, 1] - p0[None, :, 1]) - (p1[None, :, 1] - p0[None, :, 1]) * (Q[:, None, 0] - p0[None, :, 0])
        s1, s2, s3 = side(A, B), side(B, C), side(C, A)
        eps = 1e-5
        inside = ((s1 > eps) & (s2 > eps) & (s3 > eps)) | ((s1 < -eps) & (s2 < -eps) & (s3 < -eps))
        gap = np.abs((c[:, None, :] - P[None, :, 0, :]) @ n)       # really in the same plane, not just nearly parallel
        inside &= gap < 0.006
        np.fill_diagonal(inside, False)
        for q in np.where(inside.any(1))[0]:
            bad.append(idx[q]); spots.append(c[q])
    total += len(bad)
    msg = ""
    if bad:
        s = np.array(spots); msg = "  e.g. radius %.2f height %.2f" % (np.hypot(s[0][0], s[0][2]), s[0][1])
    print(f"{fn:24} visible triangles {len(T):6}  lying on top of another {len(bad):4}{msg}")
print("FLICKER CHECK:", "CLEAN" if total == 0 else f"{total} overlapping faces")
sys.exit(1 if total else 0)
