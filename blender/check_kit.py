"""Check an exported climbing kit before it goes anywhere near the game. No Blender needed:
  python blender/check_kit.py assets/models/kit

The engine draws and collides with ONE side of every triangle, and a Blender render shows both, so
a kit can look perfect in a render and still be full of holes in Decentraland. This reads the
.gltf/.bin files exactly as the engine will and runs three checks:

1. Colliders: every face must point out of its block. Tested with winding numbers: just in front
   of a correct face the mesh winds round the point 0 times (open air) or -1 (buried in a
   neighbouring block). Anything else is a face the player falls or walks through.
2. Visible meshes: every closed solid must be wound consistently and enclose a positive volume,
   or parts of it vanish in the engine.
3. Walk test: drop a probe straight down along the routes a player takes (across every deck,
   up both stairs and past them, through the ladder hatches, in and out of the lifts) and make sure it always
   lands on a front face, at the right height, with no step bigger than a few centimetres.

Exits with an error if anything fails.
"""
import json, sys, os, numpy as np
import math

kit = sys.argv[1] if len(sys.argv) > 1 else "assets/models/kit"
CT = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
NC = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}

def prims(fn):
    g = json.load(open(os.path.join(kit, fn)))
    bufs = [open(os.path.join(kit, b["uri"]), "rb").read() for b in g["buffers"]]
    def acc(i):
        a = g["accessors"][i]; bv = g["bufferViews"][a["bufferView"]]
        off = bv.get("byteOffset", 0) + a.get("byteOffset", 0); n = a["count"] * NC[a["type"]]
        arr = np.frombuffer(bufs[bv["buffer"]], dtype=CT[a["componentType"]], count=n, offset=off)
        return arr.reshape(a["count"], NC[a["type"]]) if NC[a["type"]] > 1 else arr
    for n in g["nodes"]:
        if "mesh" in n:
            for p in g["meshes"][n["mesh"]]["primitives"]:
                mat = g["materials"][p["material"]] if "material" in p else None
                yield n["name"], acc(p["attributes"]["POSITION"]).astype(np.float64), acc(p["indices"]).astype(int).reshape(-1, 3), mat

def winding(q, tri):
    """Winding number of the triangle soup `tri` (T,3,3) round each point in q (Q,3). Inside an
    outward-facing closed solid = -1, inside an inside-out one = +1, in open air = 0."""
    out = np.zeros(len(q))
    for s in range(0, len(q), 256):
        qq = q[s:s + 256][:, None, :]
        A, B, C = tri[None, :, 0] - qq, tri[None, :, 1] - qq, tri[None, :, 2] - qq
        la, lb, lc = (np.linalg.norm(x, axis=2) for x in (A, B, C))
        num = np.einsum("qti,qti->qt", A, np.cross(B, C))
        den = la * lb * lc + np.einsum("qti,qti->qt", A, B) * lc + np.einsum("qti,qti->qt", B, C) * la + np.einsum("qti,qti->qt", C, A) * lb
        out[s:s + 256] = -(2 * np.arctan2(num, den)).sum(1) / (4 * np.pi)
    return out

def check_collider(pos, idx):
    tri = pos[idx]
    n = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]); n /= np.linalg.norm(n, axis=1)[:, None]
    w = winding(tri.mean(1) + 0.003 * n, tri)
    # checked on a plain cube: inside an outward solid reads -1 (and -2 inside two that overlap)
    exposed, buried = np.abs(w) < 0.03, (w < -0.5) & (np.abs(w - np.round(w)) < 0.03)
    wrong = ~(exposed | buried)
    up = n[:, 1] > 0.3                      # faces a player can stand on (glTF is y-up)
    return dict(tris=len(idx), wrong=int(wrong.sum()), buried=int(buried.sum()), walk=int(up.sum()),
                walk_wrong=int((up & wrong).sum()), walk_buried=int((up & buried).sum()))

def check_visible(pos, idx):
    uniq, inv = np.unique(np.round(pos, 4), axis=0, return_inverse=True)
    w = inv.reshape(-1)[idx]
    w = w[(w[:, 0] != w[:, 1]) & (w[:, 1] != w[:, 2]) & (w[:, 0] != w[:, 2])]
    parent = np.arange(len(uniq))
    def find(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]; a = parent[a]
        return a
    for t in w:
        a, b, c = find(t[0]), find(t[1]), find(t[2]); parent[b] = a; parent[c] = a
    comp = np.array([find(t[0]) for t in w])
    res = dict(solids=0, inside_out=0, mixed=0, open=0, bad_tris=0)
    for c in np.unique(comp):
        t = w[comp == c]
        e = np.concatenate([t[:, [0, 1]], t[:, [1, 2]], t[:, [2, 0]]])
        cnt = {}
        for a, b in e:
            cnt[(a, b)] = cnt.get((a, b), 0) + 1
        diff = [cnt[k] - cnt.get((k[1], k[0]), 0) for k in cnt]
        if max(diff) >= 2:
            res["mixed"] += 1; res["bad_tris"] += len(t)        # faces disagree with their neighbours
        elif max(diff) == 1:
            res["open"] += 1                                    # a single sheet, pointed on purpose
        else:
            p = uniq[t] - uniq[t].reshape(-1, 3).mean(0)
            vol = np.einsum("ij,ij->i", p[:, 0], np.cross(p[:, 1], p[:, 2])).sum() / 6
            res["solids"] += 1
            if abs(vol) < 1e-9:
                res["solids"] -= 1; res["open"] += 1            # two sheets back to back (a kick plate)
            elif vol < 0:
                res["inside_out"] += 1; res["bad_tris"] += len(t)
    return res

bad = 0
print(f"{'file':22} {'collider':22} {'tris':>5} {'wrong way':>9} {'buried':>6} | {'walkable':>8} {'wrong':>5} {'buried':>6}")
vis = []
for fn in sorted(f for f in os.listdir(kit) if f.endswith(".gltf")):
    for name, pos, idx, mat in prims(fn):
        if "_collider" in name:
            r = check_collider(pos, idx)
            bad += r["wrong"]
            print(f"{fn:22} {name:22} {r['tris']:5} {r['wrong']:9} {r['buried']:6} | {r['walk']:8} {r['walk_wrong']:5} {r['walk_buried']:6}")
        else:
            r = check_visible(pos, idx); r.update(file=fn, name=name, double=bool(mat and mat.get("doubleSided")))
            vis.append(r)
print()
print(f"{'file':22} {'visible mesh':24} {'solids':>6} {'inside out':>10} {'mixed up':>8} {'sheets':>6} {'double sided':>12}")
for r in vis:
    bad += r["inside_out"] + r["mixed"]
    print(f"{r['file']:22} {r['name']:24} {r['solids']:6} {r['inside_out']:10} {r['mixed']:8} {r['open']:6} {str(r['double']):>12}")
print("\nFACES:", "CLEAN" if bad == 0 else f"{bad} PROBLEMS")


# ================================================================== walk test
BAY = math.tau / 40; HB = BAY / 2; LEVEL_H = (22.4 - 4.0) / 3
def coll(fn, turn=0.0, lift=0.0):
    out = []
    for name, pos, idx, mat in prims(fn):
        if "_collider" in name:
            c, s = math.cos(turn), math.sin(turn)      # turn about the vertical (glTF y) axis, as the scene does
            p = np.stack([pos[:, 0] * c + pos[:, 2] * s, pos[:, 1] + lift, -pos[:, 0] * s + pos[:, 2] * c], 1)
            out.append(p[idx])
    return np.concatenate(out)
def drop(tri, r, a, top):
    """Height landed on when falling from `top` at arena polar (r, a). glTF: x = r cos a, z = -r sin a."""
    o = np.array([r * math.cos(a), top, -r * math.sin(a)])
    e1, e2 = tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]
    n = np.cross(e1, e2)
    front = n[:, 1] > 1e-9                       # facing up = hit from above
    d = np.array([0.0, -1.0, 0.0])
    h = np.cross(d, e2); det = np.einsum("ij,ij->i", e1, h)
    ok = front & (np.abs(det) > 1e-12)
    inv = np.where(ok, 1.0 / np.where(ok, det, 1), 0)
    s = o - tri[:, 0]; u = np.einsum("ij,ij->i", s, h) * inv
    q = np.cross(s, e1); v = (q @ d) * inv; t = np.einsum("ij,ij->i", q, e2) * inv
    ok &= (u >= -1e-9) & (v >= -1e-9) & (u + v <= 1 + 1e-9) & (t > 0)
    return top - t[ok].min() if ok.any() else None
fails = 0
def report(label, hs, want=None, maxstep=None):
    global fails
    holes = sum(h is None for h in hs); got = [h for h in hs if h is not None]
    msg = f"{label:58} probes {len(hs):5}  holes {holes:4}"
    bad = holes > 0
    if got and want is not None:
        err = max(abs(h - want) for h in got); msg += f"  worst height error {err*100:5.1f} cm"; bad |= err > 0.02
    if got and maxstep is not None and holes == 0:
        st = max(abs(b - a) for a, b in zip(got, got[1:])); msg += f"  biggest step {st*100:5.1f} cm"; bad |= st > maxstep
    print(msg, "  FAIL" if bad else "  ok"); fails += bad

R_DECK, R_WALL = 57.1, 63.1
BAND = np.linspace(R_DECK + 0.05, R_WALL - 0.04, 41)        # across the band, deck edge to wall
ALONG = np.linspace(-HB * 0.998, HB * 0.998, 121)            # along one bay

def floor(tri, label, z, hole=None):
    """Every probe on a deck must land on it, except inside its opening (r0, r1, a0, a1)."""
    hs, inside = [], 0
    for a in ALONG:
        for r in BAND:
            if hole and hole[0] < r < hole[1] and hole[2] < a < hole[3]:
                inside += 1; continue
            hs.append(drop(tri, r, a, z + 0.5))
    report(label + (f" (opening: {inside} probes left out)" if hole else ""), hs, want=z)

def walk(tri, r, angles, start, headroom=2.0):
    """Walk along a line: at each step fall from head height above the last footing. Returns the
    heights stood on. Anything lower than head height overhead would be landed on instead."""
    hs, h = [], start
    for a in angles:
        h2 = drop(tri, r, a, (h if h is not None else start) + headroom)
        hs.append(h2); h = h2 if h2 is not None else h
    return hs

wk = coll("mod_walkway.gltf")
floor(wk, "mod_walkway.gltf: whole deck, edge to wall", 0.0)

for fn, sign in (("mod_stairs_a.gltf", 1), ("mod_stairs_b.gltf", -1)):
    st = coll(fn)
    la = 1.2 / (R_DECK + 1.7); a_s, a_e = (-HB + la) * sign, (HB - la) * sign
    # the foot deck is solid everywhere; test it from just under the ramp's start height
    hs = [drop(st, r, a, 0.02) for a in ALONG for r in BAND]
    report(f"{fn}: whole foot deck", hs, want=0.0)
    floor(st, f"{fn}: head deck round the stairwell", LEVEL_H, hole=(R_DECK + 0.26, R_DECK + 3.16, min(a_s, a_e) - 0.0015, max(a_s, a_e) + 0.0002))
    for r in (57.8, 58.6, 59.8):
        aa = np.linspace(-HB * 0.998 * sign, HB * 0.998 * sign, 700)
        hs = walk(st, r, aa, 0.0)
        report(f"{fn}: foot deck, flight, head deck at radius {r}", hs, maxstep=0.03)
        if None not in hs:
            run = r * abs(aa[1] - aa[0])
            steep = max(math.degrees(math.atan2(abs(b - a), run)) for a, b in zip(hs, hs[1:]))
            flat0 = sum(1 for h in hs if abs(h) < 0.005) * run; flat1 = sum(1 for h in hs if abs(h - LEVEL_H) < 0.005) * run
            bad = steep > 47 or flat0 < 1.1 or flat1 < 1.1 or abs(hs[-1] - LEVEL_H) > 0.01; fails += bad
            print(" " * 58, f"steepest {steep:4.1f} deg (players slide at 50), clear deck {flat0:.2f} m before the first step and {flat1:.2f} m past the last, 2 m of headroom all the way", "  FAIL" if bad else "  ok")
    # walking past the stairs along the wall side, on both levels
    for z, name in ((0.0, "foot"), (LEVEL_H, "head")):
        for r in (60.6, 61.5, 62.8):
            report(f"{fn}: past the stairs on the {name} deck at radius {r}", [drop(st, r, a, z + 1.9) for a in ALONG], want=z)

for fn, s_ in (("mod_ladder_a.gltf", 1), ("mod_ladder_b.gltf", -1)):
    lad = coll(fn); R_L = R_DECK + 1.7
    hs = [drop(lad, r, a, 3.0) for a in ALONG for r in BAND]
    report(f"{fn}: whole foot deck", hs, want=0.0)
    grid = [(r, a) for a in ALONG for r in BAND]
    top = [drop(lad, r, a, LEVEL_H + 0.5) for r, a in grid]
    open_ = [(r, a) for (r, a), h in zip(grid, top) if h is not None and h < 1.0]
    wrong = sum(1 for h in top if h is None or (abs(h - LEVEL_H) > 0.02 and h > 1.0))
    size = (max(r for r, a in open_) - min(r for r, a in open_), (max(a for r, a in open_) - min(a for r, a in open_)) * R_L) if open_ else (0, 0)
    stand = s_ * (0.60 - 0.40) / R_L
    ring_ = [(R_L + 0.4 * math.cos(t), stand + 0.4 * math.sin(t) / R_L) for t in np.linspace(0, math.tau, 24, endpoint=False)] + [(R_L, stand)]
    falls = [drop(lad, r, a, LEVEL_H + 0.5) for r, a in ring_]
    clear = all(h is not None and h < 0.02 for h in falls)
    bad = wrong > 0 or min(size) < 1.0 or not clear; fails += bad
    print(f"{fn + ': head deck with its hatch':58} probes {len(grid):5}  bad {wrong:4}  hatch {size[0]:.2f} m x {size[1]:.2f} m, room for a climber's body all the way up: {clear}", "  FAIL" if bad else "  ok")

car = coll("mod_lift_car.gltf")
m_ = 1.75 / R_DECK * 0.9
shaft = (R_DECK + 0.4 + 0.15, R_DECK + 3.2, -m_ - 0.02 / R_DECK, m_ + 0.02 / R_DECK)
for span in (1, 2, 3):
    fr = coll(f"mod_lift_frame_{span}.gltf")
    for k in range(span + 1):
        floor(fr, f"lift {span}: deck at level +{k} round the shaft", k * LEVEL_H, hole=(shaft[0] - 0.06, shaft[1] + 0.06, shaft[2] - 0.001, shaft[3] + 0.001))
    for stop, y in (("bottom", 0.0), ("top", span * LEVEL_H)):
        world = np.concatenate([fr, coll("mod_lift_car.gltf", lift=y)])
        report(f"lift {span}: car at the {stop} stop -> deck -> wall", [drop(world, r, 0.0, y + 1.0) for r in np.linspace(R_DECK + 0.75, R_WALL - 0.04, 301)], want=y, maxstep=0.03)
        report(f"lift {span}: car at the {stop} stop, along the bay", [drop(world, R_DECK + 1.8, a, y + 1.0) for a in np.linspace(-m_ * 0.93, m_ * 0.93, 60)], want=y, maxstep=0.03)
print("\nWALK TEST:", "PASS" if fails == 0 else f"{fails} FAILED")
sys.exit(1 if (bad or fails) else 0)
