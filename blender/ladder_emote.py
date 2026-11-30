"""Ladder-climbing emotes for Decentraland avatars.

Run from the scene folder (Blender 4.2 or newer, or the bpy Python module):
  blender --background --python blender/ladder_emote.py -- blender/avatar_rig_emote.glb assets/emotes

Writes ladder_up_emote.glb and ladder_down_emote.glb (scene emotes must end in _emote.glb).
The skeleton comes from avatar_rig_emote.glb, so the bone names and rest pose are exactly what the
avatar expects; only the animation is new. That file is Pose_emote.glb from Decentraland's public
examples (github.com/decentraland/sdk7-goerli-plaza, avatar-animations scene), unchanged.
blender/view_emote.py reads an emote back and draws it as stick figures, to check it by eye.

The climb is worked out rather than hand-keyed. Hands and feet are placed on rungs and the elbows
and knees are solved from them, so while a hand or foot is "holding on" it stays put in the world
as the body rises: STRIDE below is how far the body travels in one loop, and it must match the
speed the scene carries the player at (LADDER.climbSpeed in src/config.ts = STRIDE / LOOP).
"""
import math
import os
import sys

import bpy
from mathutils import Matrix, Quaternion, Vector

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
RIG = os.path.abspath(argv[0] if argv else "blender/avatar_rig_emote.glb")
OUT = os.path.abspath(argv[1] if len(argv) > 1 else "assets/emotes")

FPS = 30
FRAMES = 12                  # one loop: 0.4 s
LOOP = FRAMES / FPS
STRIDE = 1.02                # metres climbed per loop -> 2.55 m/s
HALF = STRIDE / 2            # how far a hand or foot slides down the body while it holds on

# the pose, in metres, in the avatar's own space: x = its left, -y = forwards (the ladder), z = up
RUNG_Y = -0.36               # where the hands hold
HAND_X = 0.17
HAND_TOP = 1.80              # wrist height when a hand has just reached up
FOOT_Y = -0.27               # ankles, with the toes on the rung in front
FOOT_X = 0.11
FOOT_LOW = 0.14              # ankle height at the bottom of a push

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=RIG)
arm = next(o for o in bpy.data.objects if o.type == "ARMATURE")
for a in list(bpy.data.actions):
    bpy.data.actions.remove(a)
scene = bpy.context.scene
scene.render.fps = FPS
bpy.context.view_layer.objects.active = arm
S = arm.scale.x              # the rig is modelled in centimetres under a 0.01 scale
A = arm.matrix_world.to_quaternion()   # and it is stood up by a turn on the armature object itself

bones = arm.data.bones
REST = {b.name: (arm.matrix_world @ b.head_local) for b in bones}                # joint positions, metres
MROT = {b.name: b.matrix_local.to_quaternion() for b in bones}                   # rest orientation of each bone


def J(name):
    return REST["Avatar_" + name].copy()


def smooth(t):
    return t * t * (3 - 2 * t)


def align(d0, r0, d1, r1):
    """Rotation that takes direction d0 to d1 and, as nearly as it can, the side-reference r0 to r1."""
    def frame(d, r):
        d = d.normalized()
        r = (r - d * r.dot(d)).normalized()
        return Matrix((d, r, d.cross(r))).transposed()
    return (frame(d1, r1) @ frame(d0, r0).inverted()).to_quaternion()


def two_bone(root, target, l1, l2, pole):
    """Middle joint (elbow or knee) of a two-bone limb from root to target, bent towards `pole`."""
    d = target - root
    dist = min(d.length, (l1 + l2) * 0.999)
    d.normalize()
    a = (l1 * l1 - l2 * l2 + dist * dist) / (2 * dist)
    h = math.sqrt(max(l1 * l1 - a * a, 0.0))
    side = (pole - d * pole.dot(d)).normalized()
    return root + d * a + side * h, root + d * dist


def limb_z(u, top):
    """Height of a hand or foot through one loop: holds on and slides down the body for the first
    half, then lets go and reaches back up. Also returns how far it has lifted off the rung."""
    if u < 0.5:
        return top - HALF * (u / 0.5), 0.0
    s = (u - 0.5) / 0.5
    return top - HALF + HALF * smooth(s), math.sin(math.pi * s)


def pose(phase):
    """Rest-to-pose rotation (in avatar space) for every bone we move, and the hips' position."""
    R = {}
    w = math.tau * phase
    hips = J("Hips") + Vector((0.025 * math.sin(w), 0.03, -0.03 + 0.015 * math.cos(2 * w)))
    torso = Quaternion((0, 1, 0), math.radians(3.0) * math.sin(w)) @ Quaternion((1, 0, 0), math.radians(9))
    chest = torso @ Quaternion((1, 0, 0), math.radians(5))
    R["Hips"] = torso
    for n in ("Spine", "Spine1"):
        R[n] = torso
    for n in ("Spine2", "LeftShoulder", "RightShoulder", "Neck"):
        R[n] = chest
    R["Head"] = chest @ Quaternion((1, 0, 0), math.radians(-24))     # look up the ladder

    def torso_point(name, q=torso):
        return hips + q @ (J(name) - J("Hips"))

    spine2 = torso_point("Spine2")
    for side, sx, off in (("Left", 1, 0.0), ("Right", -1, 0.5)):
        # ---- arm: this hand works with the opposite foot
        z, lift = limb_z((phase + off) % 1.0, HAND_TOP)
        wrist_goal = Vector((sx * HAND_X, RUNG_Y + 0.08 * lift, z))
        shoulder = spine2 + chest @ (J(side + "Arm") - J("Spine2"))
        l1 = (J(side + "ForeArm") - J(side + "Arm")).length
        l2 = (J(side + "Hand") - J(side + "ForeArm")).length
        elbow, wrist = two_bone(shoulder, wrist_goal, l1, l2, Vector((sx * 0.7, 0.25, -1.0)))
        out, down, fwd = Vector((sx, 0, 0)), Vector((0, 0, -1)), Vector((0, -1, 0))
        R[side + "Arm"] = align(out, down, elbow - shoulder, Vector((sx * 0.3, 0.4, -1.0)))
        # the palm (which faces down in the rest pose) turns to face the ladder
        R[side + "ForeArm"] = align(out, down, wrist - elbow, fwd + Vector((0, 0, -0.35)))
        R[side + "Hand"] = R[side + "ForeArm"]
        grip = math.radians(62 - 40 * lift)                       # fingers close on the rung, open to reach
        for finger in ("Index", "Middle", "Ring", "Pinky"):
            acc = R[side + "Hand"]
            for k in (1, 2, 3):
                acc = acc @ Quaternion((0, 1, 0), sx * grip)      # curl towards the palm
                R[f"{side}Hand{finger}{k}"] = acc
            R[f"{side}Hand{finger}4"] = acc
        for k in (1, 2, 3, 4):
            R[f"{side}HandThumb{k}"] = R[side + "Hand"]

        # ---- leg: half a loop out of step with the arm on the same side
        z, lift = limb_z((phase + off + 0.5) % 1.0, FOOT_LOW + HALF)
        ankle_goal = Vector((sx * FOOT_X, FOOT_Y + 0.07 * lift, z))
        hip = torso_point(side + "UpLeg")
        l1 = (J(side + "Leg") - J(side + "UpLeg")).length
        l2 = (J(side + "Foot") - J(side + "Leg")).length
        knee, ankle = two_bone(hip, ankle_goal, l1, l2, Vector((sx * 0.6, -0.8, 0.15)))   # knees forward and a little out, clear of the rungs
        kdir = Vector((sx * 0.6, -0.8, 0.0))
        R[side + "UpLeg"] = align(down, fwd, knee - hip, kdir)
        R[side + "Leg"] = align(down, fwd, ankle - knee, kdir)
        foot = Quaternion((0, 0, 1), sx * math.radians(-14)) @ Quaternion((1, 0, 0), math.radians(-8 - 22 * lift))
        R[side + "Foot"] = foot
        R[side + "ToeBase"] = foot
    return hips, R


def key(frame, phase):
    hips, R = pose(phase)
    for pb in arm.pose.bones:
        name = pb.name[len("Avatar_"):]
        r = R.get(name)
        parent = pb.parent.name[len("Avatar_"):] if pb.parent else None
        if r is None:                       # anything we did not pose simply follows its parent
            r = R.get(parent, Quaternion())
            R[name] = r
        rp = R.get(parent, Quaternion()) if parent else Quaternion()
        # the turns were worked out in the avatar's upright space: bring them into the armature's own
        r, rp = A.conjugated() @ r @ A, A.conjugated() @ rp @ A
        m = MROT[pb.name]
        pb.rotation_mode = "QUATERNION"
        q = m.conjugated() @ (rp.conjugated() @ r) @ m           # the same turn, in the bone's own space
        prev = pb.get("_q")
        if prev is not None and Quaternion(prev).dot(q) < 0:      # keep to the short way round between keys
            q = -q
        pb["_q"] = list(q)
        pb.rotation_quaternion = q
        pb.scale = (1, 1, 1)
        pb.location = (0, 0, 0)
        if name == "Hips":                                        # the only bone that moves, by a few centimetres
            pb.location = m.conjugated() @ (A.conjugated() @ (hips - J("Hips")) / S)
        for path in ("rotation_quaternion", "location", "scale"):
            pb.keyframe_insert(path, frame=frame)


def build(name, reverse):
    arm.animation_data_clear()
    for pb in arm.pose.bones:
        if "_q" in pb:
            del pb["_q"]
    arm.animation_data_create()
    act = bpy.data.actions.new(name)
    arm.animation_data.action = act
    for f in range(FRAMES + 1):
        phase = (f / FRAMES) % 1.0
        key(f, (1.0 - phase) % 1.0 if reverse else phase)
    scene.frame_start, scene.frame_end = 0, FRAMES
    os.makedirs(OUT, exist_ok=True)
    path = os.path.join(OUT, name.lower() + "_emote.glb")
    bpy.ops.object.select_all(action="DESELECT")
    arm.select_set(True)
    bpy.ops.export_scene.gltf(
        filepath=path, export_format="GLB", use_selection=True, export_yup=True,
        export_animations=True, export_frame_range=True, export_force_sampling=True,
        export_optimize_animation_size=False, export_optimize_animation_keep_anim_armature=True,
        export_animation_mode="ACTIVE_ACTIONS", export_skins=True, export_def_bones=False,
        export_cameras=False, export_lights=False, export_materials="NONE",
    )
    bpy.data.actions.remove(act)
    print(f"EMOTE {os.path.basename(path)}: {FRAMES} frames at {FPS} fps, {STRIDE} m per loop = {STRIDE / LOOP:.2f} m/s")


build("Ladder_Up", False)
build("Ladder_Down", True)
