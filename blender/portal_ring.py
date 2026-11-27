"""Procedural purple portal ring that surrounds the boss platform.

Run (from the scene folder):
  blender --background --factory-startup --python blender/portal_ring.py -- assets/models/portal_ring.glb [preview_dir]

A flat ring from the platform edge (INNER_R) out to OUTER_R, made of stacked translucent
energy layers. Each layer has polar UVs (U runs around the ring, V runs outward), so a
tileable streak texture becomes a spiral; the layers counter-rotate in a baked, seamless
60s "Swirl" clip. Bright rims glow at both edges: where the portal meets the centre
platform and where it meets the outer walkway ring.
Origin = ring centre; the layers sit between z=0 and z=0.3 (Blender up).
"""
import bpy
import bmesh
import math
import os
import sys

import numpy as np

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT = os.path.abspath(argv[0] if argv else "portal_ring.glb")
PREVIEW_DIR = os.path.abspath(argv[1]) if len(argv) > 1 else None

INNER_R = 31.4      # tucked just under the platform edge (platform radius 31.8)
OUTER_R = 63.8      # tucked just under the outer walkway's inner edge (walkway 63.6-95.4m)
SEGMENTS = 160      # around the ring
RINGS = 6           # radial subdivisions
CLIP_FRAMES = 1800  # 60s at 30fps
TEX_W, TEX_H = 512, 256

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.fps = 30
col = scene.collection
rng = np.random.default_rng(7)

# ------------------------------------------------------------------ textures (tileable around the ring)
u = np.linspace(0, 1, TEX_W, endpoint=False)[None, :]   # around
v = np.linspace(0, 1, TEX_H)[:, None]                   # outward (0 = platform edge)
TAU = 2 * np.pi


def tile_noise(octaves):
    """Smooth noise that tiles in U: a sum of waves with integer U frequencies."""
    n = np.zeros((TEX_H, TEX_W))
    for f in octaves:
        for _ in range(3):
            fu = int(rng.integers(1, f + 1))
            fv = rng.uniform(0.5, f)
            ph = rng.uniform(0, TAU)
            n += np.sin(TAU * (fu * u + fv * v) + ph) / f
    return (n - n.min()) / (n.max() - n.min())


def smooth(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0, 1)
    return t * t * (3 - 2 * t)


def save_image(name, rgba):
    img = bpy.data.images.new(name, TEX_W, TEX_H, alpha=True)
    img.pixels.foreach_set(np.ascontiguousarray(rgba, dtype=np.float32).ravel())
    img.filepath_raw = os.path.join(bpy.app.tempdir, f"{name}.png")
    img.file_format = "PNG"
    img.save()
    return img


outer_fade = 1 - smooth(0.93, 1.0, v)          # energy runs right up to the walkway
inner_glow = np.exp(-v * 9)                     # brighter right next to the platform

# Layer 1: near-black violet base with a few broad, uneven spiral bands
n1 = tile_noise([1, 2, 4])
bands = smooth(0.2, 1.0, 0.5 + 0.5 * np.sin(TAU * (3 * u + 1.2 * v) + 4 * n1)) * (0.4 + 0.6 * n1)
base = np.stack([0.025 + 0.22 * bands + 0.55 * inner_glow,
                 0.0 + 0.015 * bands + 0.12 * inner_glow,
                 0.07 + 0.45 * bands + 0.75 * inner_glow], -1)
base_a = np.broadcast_to(0.96 * outer_fade, (TEX_H, TEX_W))[..., None]
TEX_BASE = save_image("portal_base", np.concatenate([np.clip(base, 0, 1), base_a], -1))

# Layer 2: long, ragged spiral arms of violet energy with hot magenta cores
n2 = tile_noise([1, 3, 6])
arm_wave = 0.5 + 0.5 * np.sin(TAU * (4 * u + 1.8 * v) + 3 * n2)
arms = smooth(0.5, 0.97, arm_wave) * smooth(0.25, 0.75, tile_noise([2, 5]))
core = smooth(0.85, 1.0, arm_wave)
arms_rgb = np.stack([0.45 + 0.5 * core, 0.06 + 0.35 * core, 0.95 + 0 * core], -1)
arms_a = (arms * outer_fade * (0.5 + 0.5 * inner_glow))[..., None]
TEX_ARMS = save_image("portal_arms", np.concatenate([np.clip(arms_rgb, 0, 1), arms_a], -1))

# Layer 3: faint thin wisps spiralling the other way
n3 = tile_noise([1, 3, 6])
wisp = smooth(0.9, 1.0, 0.5 + 0.5 * np.sin(TAU * (5 * u - 2.2 * v) + 2.5 * n3))
wisp_rgb = np.stack([0.8 + 0 * wisp, 0.35 + 0.3 * wisp, 1.0 + 0 * wisp], -1)
wisp_a = (0.32 * wisp * outer_fade * smooth(0.35, 0.8, tile_noise([2, 4])))[..., None]
TEX_WISP = save_image("portal_wisps", np.concatenate([np.clip(wisp_rgb, 0, 1), wisp_a], -1))

# Rim: hot glow band at the platform edge fading outward
rim_t = np.exp(-v * 5) * (0.75 + 0.25 * tile_noise([6, 16])) * (1 - smooth(0.75, 1.0, v))  # fully clear at the band's far edge
rim_rgb = np.stack([0.9 + 0 * rim_t, 0.45 + 0.4 * rim_t, 1.0 + 0 * rim_t], -1)
TEX_RIM = save_image("portal_rim", np.concatenate([np.clip(rim_rgb, 0, 1), rim_t[..., None]], -1))

# Outer rim: the same hot band mirrored, glowing at the portal's outer edge and fading inward
orim_t = np.exp(-(1 - v) * 5) * (0.75 + 0.25 * tile_noise([6, 16])) * (1 - smooth(0.75, 1.0, 1 - v))
orim_rgb = np.stack([0.9 + 0 * orim_t, 0.45 + 0.4 * orim_t, 1.0 + 0 * orim_t], -1)
TEX_OUTER_RIM = save_image("portal_outer_rim", np.concatenate([np.clip(orim_rgb, 0, 1), orim_t[..., None]], -1))


# ------------------------------------------------------------------ materials
def portal_material(name, img, strength):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    p = nt.nodes.get("Principled BSDF")
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = img
    tex.extension = "REPEAT"
    nt.links.new(tex.outputs["Color"], p.inputs["Base Color"])
    nt.links.new(tex.outputs["Color"], p.inputs["Emission Color"])
    nt.links.new(tex.outputs["Alpha"], p.inputs["Alpha"])
    p.inputs["Emission Strength"].default_value = strength
    p.inputs["Metallic"].default_value = 0.0
    p.inputs["Roughness"].default_value = 1.0
    if hasattr(m, "surface_render_method"):
        m.surface_render_method = "BLENDED"
    else:
        m.blend_method = "BLEND"
    m.use_backface_culling = False
    return m


# ------------------------------------------------------------------ ring meshes (polar UVs)
def ring_layer(name, r0, r1, z, mat, repeat):
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    grid = []
    for j in range(RINGS + 1):
        r = r0 + (r1 - r0) * j / RINGS
        row = []
        for i in range(SEGMENTS + 1):  # duplicate seam column so the texture wraps cleanly
            a = math.tau * i / SEGMENTS
            row.append(bm.verts.new((math.cos(a) * r, math.sin(a) * r, z)))
        grid.append(row)
    for j in range(RINGS):
        for i in range(SEGMENTS):
            f = bm.faces.new((grid[j][i], grid[j][i + 1], grid[j + 1][i + 1], grid[j + 1][i]))
            for loop, (ii, jj) in zip(f.loops, ((i, j), (i + 1, j), (i + 1, j + 1), (i, j + 1))):
                loop[uv_layer].uv = (repeat * ii / SEGMENTS, jj / RINGS)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    if bm.faces[0].normal.z < 0:
        bmesh.ops.reverse_faces(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    me.materials.append(mat)
    ob = bpy.data.objects.new(name, me)
    col.objects.link(ob)
    return ob


root = bpy.data.objects.new("PortalRing", None)
col.objects.link(root)

LAYERS = [  # name, r0, r1, z, texture, emission, UV repeats around ring, revolutions per clip
    ("Portal_Base", INNER_R, OUTER_R, 0.00, TEX_BASE, 1.2, 1, 1),
    ("Portal_Arms", INNER_R, OUTER_R, 0.12, TEX_ARMS, 3.5, 2, -1),
    ("Portal_Wisps", INNER_R, OUTER_R, 0.22, TEX_WISP, 4.0, 3, 2),
    ("Portal_Rim", INNER_R, INNER_R + 5.0, 0.30, TEX_RIM, 7.0, 6, -3),
    ("Portal_OuterRim", OUTER_R - 5.0, OUTER_R, 0.30, TEX_OUTER_RIM, 7.0, 12, 2),
]
spinning = []
for name, r0, r1, z, tex, strength, repeat, revs in LAYERS:
    ob = ring_layer(name, r0, r1, z, portal_material(name + "_Mat", tex, strength), repeat)
    ob.parent = root
    spinning.append((ob, revs))

# ------------------------------------------------------------------ seamless swirl animation
for ob, revs in spinning:
    for k in range(5):  # quarter-turn keys so quaternion export never takes the short way round
        frame = CLIP_FRAMES * k / 4
        ob.rotation_euler = (0, 0, math.tau * revs * k / 4)
        ob.keyframe_insert("rotation_euler", frame=frame)
    for fc in ob.animation_data.action.fcurves if hasattr(ob.animation_data.action, "fcurves") else []:
        for kp in fc.keyframe_points:
            kp.interpolation = "LINEAR"
    ad = ob.animation_data
    ad.action.name = f"Swirl_{ob.name}"
    track = ad.nla_tracks.new()
    track.name = "Swirl"
    strip = track.strips.new("Swirl", 0, ad.action)
    if getattr(ad, "action_slot", None) is not None and hasattr(strip, "action_slot"):
        strip.action_slot = ad.action_slot
    ad.action = None

# Blender 4.4+ layered actions keep curves in channelbags; make every key linear there too
for act in bpy.data.actions:
    curves = []
    if hasattr(act, "fcurves"):
        try:
            curves = list(act.fcurves)
        except Exception:
            curves = []
    for layer in getattr(act, "layers", []):
        for strip in layer.strips:
            for bag in getattr(strip, "channelbags", []):
                curves += list(bag.fcurves)
    for fc in curves:
        for kp in fc.keyframe_points:
            kp.interpolation = "LINEAR"

# ------------------------------------------------------------------ export
os.makedirs(os.path.dirname(OUT), exist_ok=True)
bpy.ops.object.select_all(action="DESELECT")
for ob in col.all_objects:
    ob.select_set(True)
bpy.ops.export_scene.gltf(
    filepath=OUT, export_format="GLB", use_selection=True, export_yup=True,
    export_texcoords=True, export_tangents=False, export_cameras=False, export_lights=False,
    export_animations=True, export_animation_mode="NLA_TRACKS", export_frame_step=15,
    export_image_format="AUTO",
)
tris = sum(len(o.data.polygons) * 2 for o in col.all_objects if o.type == "MESH")
print(f"PORTAL_STATS triangles={tris} bytes={os.path.getsize(OUT)}")

# ------------------------------------------------------------------ preview render
if PREVIEW_DIR:
    from mathutils import Vector
    os.makedirs(PREVIEW_DIR, exist_ok=True)
    for name in ("BLENDER_EEVEE", "BLENDER_EEVEE_NEXT"):
        try:
            scene.render.engine = name
            break
        except TypeError:
            pass
    scene.render.resolution_x, scene.render.resolution_y = 1200, 800
    world = bpy.data.worlds.new("W")
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.03, 0.03, 0.05, 1)
    scene.world = world
    # stand-in for the raised steel platform
    bpy.ops.mesh.primitive_cylinder_add(vertices=96, radius=31.8, depth=4, location=(0, 0, 0.1))
    plat = bpy.context.active_object
    pm = bpy.data.materials.new("Plat")
    pm.use_nodes = True
    pm.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.16, 0.17, 0.19, 1)
    pm.node_tree.nodes["Principled BSDF"].inputs["Metallic"].default_value = 0.8
    plat.data.materials.append(pm)
    bpy.ops.mesh.primitive_plane_add(size=128, location=(0, 0, -1.9))
    ground = bpy.context.active_object
    gm = bpy.data.materials.new("Ground")
    gm.use_nodes = True
    gm.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.1, 0.2, 0.08, 1)
    ground.data.materials.append(gm)
    sun = bpy.data.objects.new("Sun", bpy.data.lights.new("Sun", "SUN"))
    sun.data.energy = 2
    col.objects.link(sun)
    sun.rotation_euler = (math.radians(50), 0, math.radians(30))
    cam = bpy.data.objects.new("Cam", bpy.data.cameras.new("Cam"))
    cam.data.lens = 22
    col.objects.link(cam)
    scene.camera = cam
    for sname, loc, target in (("overview", (70, -70, 60), (0, 0, 0)), ("edge", (-20, -26, 8), (-30, -45, 0))):
        cam.location = loc
        cam.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
        scene.frame_set(200)
        scene.render.filepath = os.path.join(PREVIEW_DIR, f"portal_{sname}.png")
        bpy.ops.render.render(write_still=True)
