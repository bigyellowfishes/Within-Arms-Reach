"""Procedural giant robotic arm boss for the Boss Fight scene.

Run (from the scene folder):
  blender --background --factory-startup --python blender/robot_arm_boss.py -- assets/models/robot_arm_boss.glb [preview_dir]

A floor-mounted robotic arm that rises from a turret base in the middle of the arena:
base -> turret (yaws) -> shoulder -> upper arm -> elbow -> forearm -> wrist -> hand.
Origin = centre of the base on the floor. Built for a 4x4-parcel scene (64x64m, ~82m height cap):
modelled at quarter size and scaled x4. Skeletal clawed hand, spiked armour, red sensor eyes. No textures (pure PBR colours) to keep
the file small. Baked clips: Idle, Slam, Sweep, Clench. Prints BOUNDS lines so you can check
every key pose stays inside the parcel.
"""
import bpy
import bmesh
import math
import os
import sys
from mathutils import Vector, Euler, Matrix

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT = os.path.abspath(argv[0] if argv else "robot_hand.glb")
PREVIEW_DIR = os.path.abspath(argv[1]) if len(argv) > 1 else None

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.fps = 30
col = scene.collection

# ------------------------------------------------------------------ materials
def material(name, color, metallic, roughness, emit=None, strength=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    p = m.node_tree.nodes.get("Principled BSDF")
    p.inputs["Base Color"].default_value = (*color, 1)
    p.inputs["Metallic"].default_value = metallic
    p.inputs["Roughness"].default_value = roughness
    if emit:
        p.inputs["Emission Color"].default_value = (*emit, 1)
        p.inputs["Emission Strength"].default_value = strength
    return m

STEEL = material("Steel", (0.56, 0.57, 0.59), 1.0, 0.32)       # armour plates
GUN = material("Gunmetal", (0.07, 0.075, 0.085), 1.0, 0.45)     # chassis
BLACK = material("JointBlack", (0.02, 0.02, 0.022), 0.8, 0.3)   # hinges, cables
CHROME = material("Chrome", (0.9, 0.9, 0.92), 1.0, 0.08)        # piston rods
CORE = material("Core", (1.0, 0.12, 0.04), 0.0, 0.4, emit=(1.0, 0.12, 0.03), strength=8.0)

# ------------------------------------------------------------------ geometry helpers
def finish(name, bm, mat, parent=None, loc=(0, 0, 0), rot=(0, 0, 0), bevel=0.0, bevel_angle=40):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for p in me.polygons:
        p.use_smooth = True
    me.materials.append(mat)
    ob = bpy.data.objects.new(name, me)
    col.objects.link(ob)
    if parent:
        ob.parent = parent
    ob.location = loc
    ob.rotation_euler = rot
    if bevel > 0:
        md = ob.modifiers.new("Bevel", "BEVEL")
        md.width = bevel
        md.segments = 1
        md.limit_method = "ANGLE"
        md.angle_limit = math.radians(bevel_angle)
        md.harden_normals = True
    return ob


def box(name, w, length, h, mat, parent=None, loc=(0, 0, 0), rot=(0, 0, 0), taper=(1, 1), y0=0.0,
        bevel=0.03, z_off=0.0):
    """Box running along +Y from y0 to y0+length. taper=(x, z) scale of the far end."""
    bm = bmesh.new()
    verts = []
    for y, (sx, sz) in ((y0, (1, 1)), (y0 + length, taper)):
        for x in (-1, 1):
            for z in (-1, 1):
                verts.append(bm.verts.new((x * w / 2 * sx, y, z * h / 2 * sz + z_off)))
    v = verts
    for f in ((0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)):
        bm.faces.new([v[i] for i in f])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return finish(name, bm, mat, parent, loc, rot, bevel)


def cyl(name, r, depth, mat, parent=None, loc=(0, 0, 0), rot=(0, 0, 0), sides=12, r2=None, bevel=0.0):
    """Cylinder along local Z (rotate to orient). r2 = radius at +Z end."""
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=sides, radius1=r, radius2=r2 if r2 else r, depth=depth)
    return finish(name, bm, mat, parent, loc, rot, bevel, bevel_angle=30)


def empty(name, parent=None, loc=(0, 0, 0), rot=(0, 0, 0)):
    ob = bpy.data.objects.new(name, None)
    ob.empty_display_size = 0.2
    col.objects.link(ob)
    ob.parent = parent
    ob.location = loc
    ob.rotation_euler = rot
    return ob


def tube(name, points, radius, mat, parent=None, sides=6):
    """Cable through a list of points (bezier, converted to a low-res mesh)."""
    cu = bpy.data.curves.new(name, "CURVE")
    cu.dimensions = "3D"
    cu.resolution_u = 5
    cu.bevel_depth = radius
    cu.bevel_resolution = max(0, sides // 2 - 2)
    cu.use_fill_caps = True
    sp = cu.splines.new("BEZIER")
    sp.bezier_points.add(len(points) - 1)
    for bp, p in zip(sp.bezier_points, points):
        bp.co = p
        bp.handle_left_type = bp.handle_right_type = "AUTO"
    ob = bpy.data.objects.new(name, cu)
    col.objects.link(ob)
    ob.data.materials.append(mat)
    ob.parent = parent
    return ob


X90 = (math.radians(90), 0, 0)   # cylinder along Y
Y90 = (0, math.radians(90), 0)   # cylinder along X

R = math.radians

# Extra materials for the scarier look
DARK = material("DarkSteel", (0.22, 0.22, 0.23), 1.0, 0.42)          # worn, darker armour
SCORCH = material("Scorched", (0.12, 0.08, 0.06), 0.7, 0.65)          # heat-stained metal
HAZARD = material("Hazard", (0.9, 0.62, 0.04), 0.2, 0.55)
EYE = material("Eye", (1.0, 0.05, 0.02), 0.0, 0.2, emit=(1.0, 0.04, 0.01), strength=14.0)
BLADE = material("Blade", (0.7, 0.71, 0.74), 1.0, 0.18)              # sharpened talons


def spike(name, r, length, mat, parent, loc, rot, sides=6):
    """Cone: base at loc, tip `length` along the cylinder's local +Z after `rot`."""
    ob = cyl(name, r, length, mat, parent, loc=loc, rot=rot, sides=sides, r2=0.0)
    ob.data.transform(Matrix.Translation((0, 0, length / 2)))
    return ob


# ================================================================== RIG LAYOUT
# Base (static) -> Turret (yaw, Z) -> Shoulder (pitch, X) -> [upper arm] -> Elbow (pitch, X)
# -> [forearm] -> Wrist (pitch, X) -> Hand -> fingers.
# Modelled at quarter size, then the whole rig is scaled x4 (BOSS_SCALE).
BOSS_SCALE = 4.0
UPPER_L = 6.2     # section 1: shoulder -> elbow
FORE_L = 5.4      # section 2: elbow -> wrist
HAND_SCALE = 1.15
SHOULDER_Z = 3.0

root = empty("RobotArmBoss")
root.scale = (BOSS_SCALE,) * 3
TO_BACK = (R(90), 0, 0)    # cylinder/cone axis -> -Y (backwards)
TO_FRONT = (R(-90), 0, 0)  # -> +Y
UP = (R(90), 0, 0)         # box helper runs along +Y; this turns it to run along +Z

# ------------------------------------------------------------------ base
cyl("Base_Plinth", 3.3, 0.7, GUN, root, loc=(0, 0, 0.35), sides=8, bevel=0.06)
cyl("Base_Ring", 2.75, 0.5, DARK, root, loc=(0, 0, 0.95), sides=16, bevel=0.04)
for k in range(8):
    a = R(22.5 + 45 * k)
    box(f"Base_Buttress_{k}", 0.35, 0.9, 0.9, GUN, root, loc=(math.cos(a) * 2.75, math.sin(a) * 2.75, 0.75),
        rot=(0, 0, a - R(90)), y0=-0.45, taper=(1, 0.45), bevel=0.03)
for k in range(16):  # hazard chevrons around the plinth top
    a = R(11.25 + 22.5 * k)
    box(f"Base_Hazard_{k}", 0.55, 0.32, 0.03, HAZARD if k % 2 else BLACK, root,
        loc=(math.cos(a) * 3.05, math.sin(a) * 3.05, 0.715), rot=(0, 0, a), y0=-0.16, bevel=0)

# ------------------------------------------------------------------ turret
turret = empty("Turret", root, (0, 0, 1.25))
cyl("Turret_Drum", 2.15, 1.1, GUN, turret, loc=(0, 0, 0.55), sides=14, bevel=0.05)
cyl("Turret_Cap", 1.9, 0.25, DARK, turret, loc=(0, 0, 1.2), sides=14, bevel=0.03)
for s in (-1, 1):
    box(f"Yoke_{s}", 0.45, 2.3, 3.0, DARK, turret, loc=(s * 1.45, 0, 2.2), y0=-1.15, taper=(1, 0.8), bevel=0.06)
    cyl(f"Yoke_Bolt_{s}", 0.55, 0.2, CHROME, turret, loc=(s * 1.72, 0, SHOULDER_Z), rot=Y90, sides=10)
    spike(f"Yoke_Spike_{s}", 0.22, 0.9, BLADE, turret, loc=(s * 1.45, -0.6, 3.6), rot=(R(-20), 0, 0))
# the watching eye: a big red sensor lens on the turret front
cyl("Turret_EyeHousing", 0.5, 0.25, BLACK, turret, loc=(0, 2.1, 0.6), rot=TO_FRONT, sides=12)
cyl("Turret_Eye", 0.32, 0.12, EYE, turret, loc=(0, 2.25, 0.6), rot=TO_FRONT, sides=12)

# ------------------------------------------------------------------ section 1: shoulder + upper arm
shoulder = empty("Shoulder", turret, (0, 0, SHOULDER_Z))
cyl("Shoulder_Hinge", 1.0, 2.5, BLACK, shoulder, rot=Y90, sides=14, bevel=0.03)
box("Upper_Core", 1.4, UPPER_L, 1.2, GUN, shoulder, rot=UP, y0=0.4, taper=(0.82, 0.85), bevel=0.08)
box("Upper_PlateFront", 1.3, UPPER_L * 0.72, 0.16, DARK, shoulder, loc=(0, 0.66, 0), rot=UP,
    y0=1.0, taper=(0.85, 1), bevel=0.04)
for k in range(5):  # hazard slashes on the front plate
    box(f"Upper_Stripe_{k}", 0.13, 0.75, 0.03, HAZARD, shoulder, loc=(-0.45 + k * 0.22, 0.76, 1.35),
        rot=(R(90), R(35), 0), y0=-0.37, bevel=0)
# Pauldron: angled armour slab over the back of the shoulder, crowned with spikes
box("Pauldron", 2.1, 2.4, 0.3, DARK, shoulder, loc=(0, -0.95, 0.1), rot=(R(105), 0, 0), y0=-0.2,
    taper=(0.75, 1), bevel=0.06)
for k, x in enumerate((-0.6, 0.0, 0.6)):
    spike(f"Pauldron_Spike_{k}", 0.2, 1.1 if x == 0 else 0.8, BLADE, shoulder,
          loc=(x, -1.15, 1.2 + (0.25 if x == 0 else 0)), rot=(R(55), 0, 0))
for s in (-1, 1):  # big exposed hydraulic rams
    cyl(f"Upper_RamSleeve_{s}", 0.24, 2.8, SCORCH, shoulder, loc=(s * 0.92, 0.15, 2.0), sides=10, bevel=0.02)
    cyl(f"Upper_RamRod_{s}", 0.11, 2.6, CHROME, shoulder, loc=(s * 0.9, 0.15, 4.4), sides=8)
tube("Upper_Cable_0", [(0.35, -0.7, 1.4), (0.6, -1.1, 3.2), (0.3, -0.8, 5.6)], 0.1, BLACK, shoulder, sides=6)
tube("Upper_Cable_1", [(-0.35, -0.7, 1.6), (-0.7, -1.2, 3.6), (-0.3, -0.8, 5.7)], 0.1, BLACK, shoulder, sides=6)
tube("Upper_Cable_2", [(0.0, -0.65, 1.8), (0.1, -1.35, 3.0), (0.05, -0.75, 4.6)], 0.07, BLACK, shoulder, sides=6)

# ------------------------------------------------------------------ section 2: elbow + forearm
elbow = empty("Elbow", shoulder, (0, 0, UPPER_L))
cyl("Elbow_Hinge", 0.85, 1.9, BLACK, elbow, rot=Y90, sides=14, bevel=0.03)
for s in (-1, 1):
    cyl(f"Elbow_Cap_{s}", 0.62, 0.12, CHROME, elbow, loc=(s * 1.0, 0, 0), rot=Y90, sides=10)
spike("Elbow_Spike", 0.4, 1.6, BLADE, elbow, loc=(0, -0.7, -0.2), rot=(R(100), 0, 0), sides=8)
cyl("Fore_Shell", 0.76, FORE_L - 0.5, DARK, elbow, loc=(0, 0, FORE_L / 2 + 0.1), sides=14, r2=0.56, bevel=0.03)
for j, z in enumerate((1.2, 2.6, 4.0)):
    cyl(f"Fore_Rib_{j}", 0.78 - j * 0.07, 0.12, GUN, elbow, loc=(0, 0, z), sides=14)
for k, z in enumerate((1.6, 2.4, 3.2, 4.0)):  # serrated dorsal fins along the back
    fin = spike(f"Fore_Fin_{k}", 0.28, 0.7 - k * 0.08, BLADE, elbow, loc=(0, -0.62 + k * 0.035, z),
                rot=(R(70), 0, 0), sides=4)
    fin.scale = (0.35, 1, 1)
cyl("Fore_RamSleeve", 0.17, 2.0, SCORCH, elbow, loc=(0, 0.8, 1.7), sides=8)
cyl("Fore_RamRod", 0.08, 2.0, CHROME, elbow, loc=(0, 0.74, 3.5), sides=6)
tube("Fore_Cable", [(0.5, -0.55, 0.8), (0.7, -0.75, 2.7), (0.42, -0.5, 4.8)], 0.09, BLACK, elbow, sides=6)
cyl("Fore_EyeHousing", 0.24, 0.12, BLACK, elbow, loc=(0, 0.64, 4.7), rot=TO_FRONT, sides=10)
cyl("Fore_Eye", 0.15, 0.08, EYE, elbow, loc=(0, 0.7, 4.7), rot=TO_FRONT, sides=10)

# ------------------------------------------------------------------ wrist + hand
# Telescoping forearm: three nested stages slide out of the sleeve. Retracted, the wrist sits at
# FORE_L exactly as before; each stage can extend up to TELE_MAX (the scene drives this).
TELE_L = 5.0
TELE_MAX = TELE_L - 0.5
TELE_R = (0.5, 0.43, 0.37)
tele_parent = elbow
TELES = []
for k, tr in enumerate(TELE_R):
    tk = empty(f"Tele{k + 1}", tele_parent, (0, 0, FORE_L - TELE_L if k == 0 else 0))
    cyl(f"Tele{k + 1}_Tube", tr, TELE_L, STEEL, tk, loc=(0, 0, TELE_L / 2), sides=14, bevel=0.02)
    cyl(f"Tele{k + 1}_Collar", tr + 0.07, 0.3, GUN, tk, loc=(0, 0, TELE_L - 0.15), sides=14, bevel=0.02)
    cyl(f"Tele{k + 1}_Hazard", tr + 0.015, 0.18, HAZARD, tk, loc=(0, 0, TELE_L - 0.55), sides=14)
    for j in range(3):  # guide rails along each stage
        ang = math.tau * j / 3
        box(f"Tele{k + 1}_Rail{j}", 0.07, TELE_L * 0.8, 0.07, CHROME, tk,
            loc=(math.cos(ang) * (tr + 0.02), math.sin(ang) * (tr + 0.02), TELE_L * 0.1), rot=UP, bevel=0)
    TELES.append(tk)
    tele_parent = tk
wrist = empty("Wrist", TELES[-1], (0, 0, TELE_L))
hand = empty("Hand", wrist, (0, 0, 0), (R(90), 0, 0))   # fingers along the forearm, back of hand faces -Y
hand.scale = (HAND_SCALE,) * 3
cyl("Wrist_Hinge", 0.44, 1.3, BLACK, hand, loc=(0, -0.1, 0), rot=Y90, sides=12, bevel=0.02)

PW_WRIST, PW_KNUCKLE, PL, PH = 1.55, 1.95, 2.0, 0.55
palm = box("Palm", PW_WRIST, PL, PH, GUN, hand, taper=(PW_KNUCKLE / PW_WRIST, 0.82), bevel=0.1)
box("PalmPlate_Rear", 1.3, 0.95, 0.1, DARK, palm, loc=(0, 0.06, PH / 2 + 0.03), taper=(1.1, 1), bevel=0.03)
box("PalmPlate_Front", 1.6, 0.8, 0.1, DARK, palm, loc=(0, 1.08, PH / 2), taper=(1.06, 1), bevel=0.03)
for s in (-1, 1):
    box(f"PalmSide_{s}", 0.12, 1.75, 0.38, DARK, palm, loc=(s * 0.86, 0.12, 0.08),
        rot=(0, R(-28 * s), R(-5 * s)), bevel=0.03)
    for v in range(3):  # glowing heat vents in the side armour
        box(f"Vent_{s}_{v}", 0.05, 0.32, 0.04, EYE, palm, loc=(s * 0.93, 0.35 + v * 0.42, 0.12),
            rot=(0, R(-28 * s), R(-5 * s)), bevel=0)
box("PalmPad", 1.35, 1.7, 0.08, BLACK, palm, loc=(0, 0.15, -PH * 0.41 - 0.03), taper=(1.1, 1), bevel=0.02)
# Sensor cluster: one large eye flanked by two small ones
cyl("EyeCluster", 0.4, 0.14, BLACK, palm, loc=(0, 0.48, PH / 2 + 0.12), sides=8, bevel=0.015)
cyl("Eye_Main", 0.2, 0.1, EYE, palm, loc=(0, 0.48, PH / 2 + 0.17), sides=10)
for s in (-1, 1):
    cyl(f"Eye_Small_{s}", 0.085, 0.1, EYE, palm, loc=(s * 0.27, 0.6, PH / 2 + 0.15), sides=8)

FINGER_X = (-0.7, -0.235, 0.235, 0.7)
for i, x in enumerate(FINGER_X):
    cyl(f"PistonSleeve_{i}", 0.055, 0.5, SCORCH, palm, loc=(x * 0.93, 1.0, PH / 2 + 0.1), rot=X90, sides=8)
    cyl(f"PistonRod_{i}", 0.028, 0.55, CHROME, palm, loc=(x * 0.97, 1.5, PH / 2 + 0.08), rot=X90, sides=6)

JOINTS = {}
REST = {}
REST_CURL = {"J1": 10, "J2": 18, "J3": 14}


def finger(name, base_loc, splay, lengths, width, height, parent):
    """Skeletal finger: thin exposed frame, partial armour, chrome tendons, curved talon tip."""
    pivot = None
    for n, L in enumerate(lengths):
        jn = f"J{n + 1}"
        curl = -R(REST_CURL[jn])
        if n == 0:
            pivot = empty(f"{name}_{jn}", parent, base_loc, (curl, 0, R(splay)))
        else:
            pivot = empty(f"{name}_{jn}", pivot, (0, lengths[n - 1], 0), (curl, 0, 0))
        JOINTS[f"{name}_{jn}"] = pivot
        REST[f"{name}_{jn}"] = pivot.rotation_euler.copy()
        tip = n == len(lengths) - 1
        cyl(f"{name}_Hinge{n}", height * 0.46, width * 1.05, BLACK, pivot, rot=Y90, sides=10, bevel=0.012)
        # exposed skeletal frame
        box(f"{name}_Bone{n}", width * 0.62, L - 0.06, height * 0.65, GUN, pivot, y0=0.03,
            taper=(0.8, 0.8), bevel=0.02)
        # partial armour shell on top, leaving the frame visible at the joints
        box(f"{name}_Plate{n}", width * 0.92, L * 0.55, height * 0.28, DARK, pivot,
            y0=L * 0.2, z_off=height * 0.3, taper=(0.85, 1), bevel=0.025)
        # tendons on both sides
        for s in (-1, 1):
            cyl(f"{name}_Tendon{n}_{s}", 0.022, L * 0.75, CHROME, pivot,
                loc=(s * width * 0.36, L * 0.5, -height * 0.05), rot=X90, sides=5)
        if tip:  # long curved talon
            box(f"{name}_Talon", width * 0.95, L * 0.8 + 0.7, height * 0.62, BLADE, pivot,
                y0=L * 0.2, z_off=height * 0.08, rot=(R(-18), 0, 0), taper=(0.05, 0.1), bevel=0.012)


FINGERS = [  # name, x, knuckle y offset, splay(deg), phalanx lengths, width
    ("Index", FINGER_X[0], 0.0, 9, (1.5, 0.95, 0.72), 0.3),
    ("Middle", FINGER_X[1], 0.06, 2, (1.62, 1.04, 0.78), 0.31),
    ("Ring", FINGER_X[2], 0.0, -5, (1.52, 0.98, 0.74), 0.3),
    ("Pinky", FINGER_X[3], -0.14, -13, (1.2, 0.76, 0.6), 0.27),
]
for name, x, dy, splay, lengths, w in FINGERS:
    box(f"{name}_KnuckleCap", w * 1.15, 0.34, 0.2, DARK, palm, loc=(x, PL + dy - 0.32, PH * 0.3), bevel=0.05)
    spike(f"{name}_KnuckleSpike", 0.1, 0.38, BLADE, palm, loc=(x, PL + dy - 0.16, PH * 0.3 + 0.08),
          rot=(R(-35), 0, 0), sides=5)
    finger(name, (x, PL + dy - 0.02, 0.04), splay, lengths, w, 0.3, palm)

thumb_mount = empty("Thumb_Mount", palm, (-0.78, 0.42, -0.1), (R(6), R(-30), R(42)))
box("Thumb_Housing", 0.5, 0.8, 0.44, GUN, thumb_mount, y0=-0.25, taper=(0.9, 0.9), bevel=0.06)
box("Thumb_HousingPlate", 0.46, 0.6, 0.1, DARK, thumb_mount, y0=-0.1, z_off=0.24, bevel=0.03)
finger("Thumb", (0, 0.55, 0), 0, (1.05, 0.78, 0.62), 0.36, 0.34, thumb_mount)

# ================================================================== merge meshes per moving part
def activate(ob):
    bpy.context.view_layer.objects.active = ob


bpy.ops.object.select_all(action="DESELECT")
for ob in [o for o in col.all_objects if o.type == "CURVE"]:
    activate(ob)
    ob.select_set(True)
    bpy.ops.object.convert(target="MESH")
    ob.select_set(False)
for ob in [o for o in col.all_objects if o.type == "MESH"]:
    activate(ob)
    for md in list(ob.modifiers):
        bpy.ops.object.modifier_apply(modifier=md.name)

groups = {}
for ob in col.all_objects:
    if ob.type == "MESH" and not ob.children:
        groups.setdefault(ob.parent, []).append(ob)
for parent, obs in groups.items():
    target = parent if parent is not None and parent.type == "MESH" else obs[0]
    members = obs if target in obs else obs + [target]
    if len(members) > 1:
        bpy.ops.object.select_all(action="DESELECT")
        for o in members:
            o.select_set(True)
        activate(target)
        bpy.ops.object.join()
    if parent is not None and parent.type == "EMPTY":
        target.name = f"{parent.name}_Mesh"

# ================================================================== finger animation clips (hand part)
CURL_SCALE = {"J1": 1.0, "J2": 1.15, "J3": 0.9}
ORDER = [f[0] for f in FINGERS] + ["Thumb"]


def pose_fingers(curl=0.35, thumb=0.25, wave=0.0, t=0.0):
    for jname, ob in JOINTS.items():
        fname, j = jname.split("_")
        i = ORDER.index(fname)
        # slow flex + a faster, creepy twitch
        amt = (thumb if fname == "Thumb" else curl) + wave * (math.sin(i * 1.3 + t) + 0.4 * math.sin(i * 2.7 + 4 * t))
        r = REST[jname]
        ob.rotation_euler = (r.x - R(70) * amt * CURL_SCALE[j], r.y, r.z)


def key_clip(clip, frames):
    """frames: list of (frame, curl, thumb, wave)."""
    for i, (frame, curl, thumb, wave) in enumerate(frames):
        pose_fingers(curl, thumb, wave, frame * 2 * math.pi / 120)
        for ob in JOINTS.values():
            if 0 < i < len(frames) - 1:  # invisible wobble so the exporter keeps every channel
                ob.rotation_euler[1] += R(0.01) * (i % 2 * 2 - 1)
            ob.keyframe_insert("rotation_euler", frame=frame)
    for ob in JOINTS.values():
        ad = ob.animation_data
        ad.action.name = f"{clip}_{ob.name}"
        track = ad.nla_tracks.new()
        track.name = clip
        strip = track.strips.new(clip, int(frames[0][0]), ad.action)
        if getattr(ad, "action_slot", None) is not None and hasattr(strip, "action_slot"):
            strip.action_slot = ad.action_slot
        ad.action = None
    pose_fingers()


key_clip("Idle", [(f, 0.35, 0.25, 0.07) for f in range(0, 121, 10)])                   # 4s loop, twitching claw
key_clip("Open", [(0, 0.35, 0.25, 0), (6, 0.15, 0.12, 0), (12, 0.0, 0.0, 0)])          # spread before a grab
key_clip("Grab", [(0, 0.0, 0.0, 0), (8, 0.7, 0.5, 0), (14, 1.0, 0.7, 0)])               # close and hold
key_clip("Release", [(0, 1.0, 0.7, 0), (8, 0.4, 0.3, 0), (14, 0.35, 0.25, 0)])
key_clip("Clench", [(0, 0.35, 0.25, 0), (16, 1.0, 0.7, 0), (42, 1.0, 0.7, 0), (60, 0.35, 0.25, 0)])

# ================================================================== KitBash3D surface textures
# Metal Leaking Dirty (Heavy Metal kit) on the dark armour and chassis, Rough Steel (Warfare kit)
# on the light steel. 1k copies made by blender/kitbash_textures.py live in assets/textures/kb/.
KB_DIR = os.path.join(os.path.dirname(OUT), "..", "textures", "kb")
UV_TILE = 1.6  # model units per texture repeat (x4 in the scene: ~6.4m)


def kb_texture(mat, name, tint=1.0):
    """Swap a flat material for a KitBash texture set (basecolor, roughness, normal)."""
    nt = mat.node_tree
    p = nt.nodes["Principled BSDF"]
    def img(channel, non_color):
        im = bpy.data.images.load(os.path.join(KB_DIR, f"{name}_{channel}.jpg"), check_existing=True)
        if non_color:
            im.colorspace_settings.name = "Non-Color"
        node = nt.nodes.new("ShaderNodeTexImage")
        node.image = im
        return node
    base = img("basecolor", False)
    if tint != 1.0:  # darken/lighten while keeping the texture's detail
        mix = nt.nodes.new("ShaderNodeMix")
        mix.data_type = "RGBA"
        mix.blend_type = "MULTIPLY"
        mix.inputs["Factor"].default_value = 1.0
        nt.links.new(base.outputs["Color"], mix.inputs["A"])
        mix.inputs["B"].default_value = (tint, tint, tint, 1)
        nt.links.new(mix.outputs["Result"], p.inputs["Base Color"])
    else:
        nt.links.new(base.outputs["Color"], p.inputs["Base Color"])
    nt.links.new(img("roughness", True).outputs["Color"], p.inputs["Roughness"])
    nmap = nt.nodes.new("ShaderNodeNormalMap")
    nt.links.new(img("normal", True).outputs["Color"], nmap.inputs["Color"])
    nt.links.new(nmap.outputs["Normal"], p.inputs["Normal"])


kb_texture(DARK, "dirty_metal")             # armour plates: grimy, streaked
kb_texture(GUN, "dirty_metal", tint=0.45)   # chassis: the same metal, darker
kb_texture(SCORCH, "dirty_metal", tint=0.7)
kb_texture(STEEL, "rough_steel")            # light steel: telescope stages, base ring


def add_uvs():
    """Box-project texture coordinates onto every mesh (the models were built without any)."""
    for ob in [o for o in col.all_objects if o.type == "MESH"]:
        bpy.ops.object.select_all(action="DESELECT")
        ob.select_set(True)
        bpy.context.view_layer.objects.active = ob
        if not ob.data.uv_layers:
            ob.data.uv_layers.new(name="UVMap")
        bpy.ops.object.mode_set(mode="EDIT")
        bpy.ops.mesh.select_all(action="SELECT")
        bpy.ops.uv.cube_project(cube_size=UV_TILE, scale_to_bounds=False, correct_aspect=True)
        bpy.ops.object.mode_set(mode="OBJECT")


add_uvs()

# ================================================================== export the boss as jointed parts
# Each part's origin is its pivot. The scene parents them in code and drives the joints:
#   base (static) -> turret (yaw) -> upper (shoulder pitch) -> fore (elbow pitch)
#   -> tele1 -> tele2 -> tele3 (slide along the arm) -> hand (wrist pitch, finger clips)
# Up the arm is +Z here, which is +Y in the scene whichever way the engine turns models.
PART_DIR = os.path.join(os.path.dirname(OUT), "boss")
os.makedirs(PART_DIR, exist_ok=True)
PARTS = [("boss_base", root, turret), ("boss_turret", turret, shoulder), ("boss_upper", shoulder, elbow),
         ("boss_fore", elbow, TELES[0]), ("boss_tele1", TELES[0], TELES[1]), ("boss_tele2", TELES[1], TELES[2]),
         ("boss_tele3", TELES[2], wrist), ("boss_hand", wrist, None)]


def subtree(ob, stop):
    out = [ob]
    for c in ob.children:
        if c is not stop:
            out += subtree(c, stop)
    return out


total_tris = 0
for name, pivot, stop in PARTS:
    objs = subtree(pivot, stop)
    pivot.parent = None                      # becomes the part's root, at the origin
    pivot.location = (0, 0, 0)
    pivot.rotation_euler = (0, 0, 0)
    pivot.scale = (BOSS_SCALE,) * 3
    bpy.ops.object.select_all(action="DESELECT")
    for ob in objs:
        ob.select_set(True)
    path = os.path.join(PART_DIR, name + ".gltf")
    bpy.ops.export_scene.gltf(
        filepath=path, export_format="GLTF_SEPARATE", export_texture_dir="textures", export_image_format="JPEG", export_jpeg_quality=85,
        use_selection=True, export_apply=True, export_yup=True,
        export_texcoords=True, export_tangents=True, export_cameras=False, export_lights=False,
        export_animations=(name == "boss_hand"), export_animation_mode="NLA_TRACKS",
        export_optimize_animation_size=False,
    )
    tris = sum(sum(len(p.vertices) - 2 for p in ob.data.polygons) for ob in objs if ob.type == "MESH")
    total_tris += tris
    print(f"PART {name}: triangles={tris} bytes={os.path.getsize(path)}")
print(f"BOSS_STATS triangles={total_tris}")
print(f"RIG world metres: turret_y={1.25 * BOSS_SCALE} shoulder_y={SHOULDER_Z * BOSS_SCALE} upper={UPPER_L * BOSS_SCALE} "
      f"fore={FORE_L * BOSS_SCALE} tele1_base={(FORE_L - TELE_L) * BOSS_SCALE} tele_len={TELE_L * BOSS_SCALE} "
      f"tele_max={TELE_MAX * BOSS_SCALE}")

# ================================================================== preview: reassemble and reach for the wall
if PREVIEW_DIR:
    os.makedirs(PREVIEW_DIR, exist_ok=True)
    for (name, pivot, stop), (_, parent, _) in zip(PARTS[1:], PARTS[:-1]):
        pivot.scale = (1, 1, 1)
        pivot.parent = parent
    root.location = (0, 0, 4.0)             # stands on the 4m platform in the scene
    turret.location = (0, 0, 1.25)
    shoulder.location = (0, 0, SHOULDER_Z)
    elbow.location = (0, 0, UPPER_L)
    wrist.location = (0, 0, TELE_L)

    def reach(fwd, h, hand_deg, lh=6.0):
        """Model-unit IK with a telescoping forearm (same maths as the scene code).
        fwd/h are measured from the base on the platform; hand_deg from straight up."""
        sz = 1.25 + SHOULDER_Z
        wy = fwd - lh * math.sin(math.radians(hand_deg))
        wz = h - lh * math.cos(math.radians(hand_deg))
        dy, dz = wy, wz - sz
        d = math.hypot(dy, dz)
        lf = min(max(d - UPPER_L * 0.35, FORE_L), FORE_L + 3 * TELE_MAX)
        d = min(d, UPPER_L + lf - 0.01)
        inner = math.acos((UPPER_L ** 2 + lf ** 2 - d ** 2) / (2 * UPPER_L * lf))
        alpha = math.acos((UPPER_L ** 2 + d ** 2 - lf ** 2) / (2 * UPPER_L * d))
        phi1 = math.degrees(math.atan2(dy, dz) - alpha)
        phi2 = phi1 + 180 - math.degrees(inner)
        shoulder.rotation_euler = (R(-phi1), 0, 0)
        elbow.rotation_euler = (R(-(phi2 - phi1)), 0, 0)
        wrist.rotation_euler = (R(-(hand_deg - phi2)), 0, 0)
        ext = (lf - FORE_L) / 3
        TELES[0].location = (0, 0, FORE_L - TELE_L + ext)
        TELES[1].location = (0, 0, ext)
        TELES[2].location = (0, 0, ext)

    for ob in JOINTS.values():
        for t in ob.animation_data.nla_tracks:
            t.mute = True
    pose_fingers(0.1, 0.05)
    sc = bpy.context.scene
    for eng in ("BLENDER_EEVEE", "BLENDER_EEVEE_NEXT"):
        try:
            sc.render.engine = eng
            break
        except TypeError:
            pass
    sc.render.resolution_x, sc.render.resolution_y = 1400, 900
    w = bpy.data.worlds.new("W")
    w.use_nodes = True
    w.node_tree.nodes["Background"].inputs["Color"].default_value = (0.3, 0.32, 0.35, 1)
    sc.world = w
    sun = bpy.data.objects.new("Sun", bpy.data.lights.new("Sun", "SUN"))
    sun.data.energy = 3
    col.objects.link(sun)
    sun.rotation_euler = (R(50), 0, R(150))
    bpy.ops.mesh.primitive_cylinder_add(vertices=128, radius=95.0, depth=120, location=(0, 0, 60))
    bpy.context.active_object.data.materials.append(material("WallStandIn", (0.75, 0.77, 0.8), 0.0, 0.6))
    bpy.ops.mesh.primitive_cylinder_add(vertices=96, radius=31.8, depth=4, location=(0, 0, 2))
    cam = bpy.data.objects.new("Cam", bpy.data.cameras.new("Cam"))
    cam.data.lens = 16
    col.objects.link(cam)
    sc.camera = cam
    # targets: fingertips ~86m out (in front of the modules), at three heights above the ground
    for sname, h_world, hd in (("reach_low", 12, 95), ("reach_mid", 55, 92), ("reach_high", 105, 85)):
        reach(86 / BOSS_SCALE, (h_world - 4) / BOSS_SCALE, hd)
        cam.location = (-80, -40, 60)
        cam.rotation_euler = (Vector((10, 45, 50)) - cam.location).to_track_quat("-Z", "Y").to_euler()
        sc.render.filepath = os.path.join(PREVIEW_DIR, f"boss_{sname}.png")
        bpy.ops.render.render(write_still=True)
