"""Read an emote .glb back (no Blender), pose the skeleton from the file's own animation data and
draw it as stick figures, plus measure whether hands and feet really stay put while holding on."""
import json, struct, sys, math
import numpy as np
import matplotlib; matplotlib.use("Agg")
import matplotlib.pyplot as plt
path, out, speed = sys.argv[1], sys.argv[2], float(sys.argv[3])
d = open(path, "rb").read(); ln, _ = struct.unpack_from("<II", d, 12); g = json.loads(d[20:20 + ln]); blob = d[20 + ln + 8:]
def acc(i):
    a = g["accessors"][i]; bv = g["bufferViews"][a["bufferView"]]
    nc = {"SCALAR": 1, "VEC3": 3, "VEC4": 4}[a["type"]]
    arr = np.frombuffer(blob, np.float32, a["count"] * nc, bv.get("byteOffset", 0) + a.get("byteOffset", 0))
    return arr.reshape(-1, nc) if nc > 1 else arr
nodes = g["nodes"]; parent = {}
for i, n in enumerate(nodes):
    for c in n.get("children", []): parent[c] = i
anim = g["animations"][0]; times = acc(anim["samplers"][0]["input"])
track = {}
for ch in anim["channels"]:
    track[(ch["target"]["node"], ch["target"]["path"])] = acc(anim["samplers"][ch["sampler"]]["output"])
def qm(q):
    x, y, z, w = q
    return np.array([[1-2*(y*y+z*z), 2*(x*y-z*w), 2*(x*z+y*w)], [2*(x*y+z*w), 1-2*(x*x+z*z), 2*(y*z-x*w)], [2*(x*z-y*w), 2*(y*z+x*w), 1-2*(x*x+y*y)]])
def world(frame):
    W = {}
    def get(i):
        if i in W: return W[i]
        n = nodes[i]
        t = track[(i, "translation")][frame] if (i, "translation") in track else n.get("translation", [0, 0, 0])
        r = track[(i, "rotation")][frame] if (i, "rotation") in track else n.get("rotation", [0, 0, 0, 1])
        s = track[(i, "scale")][frame] if (i, "scale") in track else n.get("scale", [1, 1, 1])
        M = np.eye(4); M[:3, :3] = qm(r) * np.array(s)[None, :]; M[:3, 3] = t
        W[i] = (get(parent[i]) @ M) if i in parent else M
        return W[i]
    return {nodes[i]["name"].replace("Avatar_", ""): get(i)[:3, 3] for i in range(len(nodes))}
chains = [["Hips", "Spine", "Spine1", "Spine2", "Neck", "Head"], ["Spine2", "LeftShoulder", "LeftArm", "LeftForeArm", "LeftHand", "LeftHandMiddle1", "LeftHandMiddle2", "LeftHandMiddle3", "LeftHandMiddle4"],
          ["Spine2", "RightShoulder", "RightArm", "RightForeArm", "RightHand", "RightHandMiddle1", "RightHandMiddle2", "RightHandMiddle3", "RightHandMiddle4"],
          ["Hips", "LeftUpLeg", "LeftLeg", "LeftFoot", "LeftToeBase"], ["Hips", "RightUpLeg", "RightLeg", "RightFoot", "RightToeBase"]]
n = len(times); show = [0, n // 6, n // 3, n // 2, 2 * n // 3, 5 * n // 6]
fig, ax = plt.subplots(2, len(show), figsize=(3.0 * len(show), 9.5))
for k, f in enumerate(show):
    P = world(f)   # glTF space: y up, +z = the avatar's front
    for row, (hx, name) in enumerate(((2, "side (ladder on the right)"), (0, "from behind"))):
        a = ax[row, k]
        for c in chains:
            pts = np.array([P[b] for b in c]); col = "tab:red" if "Left" in c[1] else ("tab:blue" if "Right" in c[1] else "k")
            a.plot(pts[:, hx] * (1 if hx == 2 else -1), pts[:, 1], "-o", color=col, ms=2.5, lw=2)
        head = P["Head"]; a.add_patch(plt.Circle((head[hx] * (1 if hx == 2 else -1), head[1] + 0.12), 0.11, fill=False))
        if hx == 2:
            a.plot([0.40, 0.40], [0, 2.2], color="goldenrod", lw=3)
            for rz in np.arange(0.05 - (speed * times[f]) % 0.3, 2.2, 0.3): a.plot([0.36, 0.44], [rz, rz], color="goldenrod", lw=2)
        a.set_xlim(-0.75, 0.75); a.set_ylim(-0.05, 2.25); a.set_aspect("equal"); a.set_title(f"{name}\n{times[f]:.2f} s", fontsize=8); a.axis("off")
plt.tight_layout(); plt.savefig(out, dpi=80)
# planted check: while holding on, a hand or foot should not move in the world as the body rises
for limb in ("LeftHand", "RightHand", "LeftFoot", "RightFoot"):
    z = np.array([world(f)[limb][1] + speed * times[f] for f in range(n)])      # world height
    dz = np.abs(np.diff(z)); still = dz < 0.012
    print(f"{limb:10} still for {still.mean() * 100:3.0f}% of the loop; body-space height {min(world(f)[limb][1] for f in range(n)):.2f}..{max(world(f)[limb][1] for f in range(n)):.2f} m; in front by {np.mean([world(f)[limb][2] for f in range(n)]):.2f} m")
P0, P1 = world(0), world(n - 1)
print("loop closes (largest joint jump between last and first frame):", round(max(np.linalg.norm(P0[k] - P1[k]) for k in P0), 4), "m;  hips travel", round(max(np.linalg.norm(world(f)["Hips"] - P0["Hips"]) for f in range(n)), 3), "m")
