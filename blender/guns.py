"""The five guns, modelled as hard-surface parts: machined blocks with eased edges, real cut-outs
(ports, slots, bores, trigger guards) and smooth shading, each in plain gun finishes.

Run from the scene folder (Blender 4.2 or newer, or the bpy Python module):
  blender --background --factory-startup --python blender/guns.py -- .

Writes assets/models/weapons/gun_pistol, gun_rifle, gun_scatter, gun_launcher and gun_beam
(.gltf + .bin each), and prints each gun's middle and animation lengths for src/config.ts. Their finishes use the texture set in assets/models/weapons/textures/, made
from a Cargo by KitBash material by blender/gun_textures.py: run that first. The stand and the
hand's weak-spot core come from blender/weapons.py.

They are shaped like real firearms (a service pistol, a carbine, a pump gun, a shoulder launcher,
a heavy cutter) but fire energy, so each has a glowing cell and emitter in its own colour.

Gun space, in metres: `f` forward along the barrel, `u` up, `r` to the firer's right. The origin
is the top of the grip, where the hand holds it. In the scene that is the model's +Z, +Y and +X.

How a part is made: a closed mesh (a cut-out plate, a swept section, a turned shape), then any
cuts are taken out of it with a boolean, its edges are bevelled, and its shading is set so flat
faces stay flat while the bevels catch the light. The bevels of metal parts get a lighter,
barer version of the finish, the way handling wears the edges of a real gun first.

Moving parts and animations: most of a gun is one mesh, "Body". A part that moves when the gun
fires (the pistol's slide, the scatter gun's fore-end) is its own node under Body, and so is the
muzzle flash, which sits shrunk to nothing until a shot. Each file carries three animations:
  idle   everything at rest (first in the file, so it is what an unanimated copy shows)
  fire   one shot: recoil, the flash, the moving part. The rifle's and the beam cutter's are
         made to loop for as long as the trigger is held.
  raise  the gun swinging up into view
They are written straight into the .gltf after Blender has exported the meshes (see _animate).
"""
import json
import math
import os
import struct
import sys

import bpy
import bmesh
import numpy as np
from mathutils import Matrix, Vector

_argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
ROOT = os.path.abspath(_argv[0] if _argv else ".")
OUT = os.path.join(ROOT, "assets/models/weapons")
ONLY = _argv[1].split(",") if len(_argv) > 1 else None        # e.g. "pistol,rifle" to build just those

bpy.ops.wm.read_factory_settings(use_empty=True)
COL = bpy.context.scene.collection


def G(r, u, f):
    """Gun space -> Blender (the exporter and the engine turn this into +X right, +Y up, +Z forward)."""
    return Vector((-r, -f, u))


# ================================================================== finishes
TEX = os.path.join(OUT, "textures")
_images = {}


def _image(name, data=False):
    if name not in _images:
        img = bpy.data.images.load(os.path.join(TEX, name))
        if data:
            img.colorspace_settings.name = "Non-Color"
        _images[name] = img
    return _images[name]


def _surface(m, normal, orm):
    """Wire a normal map and an occlusion/roughness/metallic map into a material."""
    nt = m.node_tree
    p = nt.nodes["Principled BSDF"]
    nrm = nt.nodes.new("ShaderNodeTexImage"); nrm.image = _image(normal, True)
    nmap = nt.nodes.new("ShaderNodeNormalMap")
    nt.links.new(nrm.outputs["Color"], nmap.inputs["Color"])
    nt.links.new(nmap.outputs["Normal"], p.inputs["Normal"])
    tex = nt.nodes.new("ShaderNodeTexImage"); tex.image = _image(orm, True)
    sep = nt.nodes.new("ShaderNodeSeparateColor")
    nt.links.new(tex.outputs["Color"], sep.inputs["Color"])
    nt.links.new(sep.outputs["Green"], p.inputs["Roughness"])
    nt.links.new(sep.outputs["Blue"], p.inputs["Metallic"])
    m.use_backface_culling = True


def worn(name, tint, painted=False):
    """Worn metal: the shared wear map multiplied by this finish's colour. painted = paint over
    steel, with bare metal showing in the scratches."""
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    base = nt.nodes.new("ShaderNodeTexImage"); base.image = _image("gun_wear_basecolor.jpg")
    mix = nt.nodes.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    mix.blend_type = "MULTIPLY"
    mix.inputs[0].default_value = 1.0
    nt.links.new(base.outputs["Color"], mix.inputs[6])
    mix.inputs[7].default_value = (*tint, 1)
    nt.links.new(mix.outputs[2], nt.nodes["Principled BSDF"].inputs["Base Color"])
    _surface(m, "gun_wear_normal.jpg", "gun_paint_orm.jpg" if painted else "gun_metal_orm.jpg")
    m["uv"] = 0.42          # metres of surface one copy of the texture covers
    return m


def polymer(name, tint):
    """Moulded polymer: the wear map again (fine scuffs), a stippled surface, no metal."""
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    base = nt.nodes.new("ShaderNodeTexImage"); base.image = _image("gun_wear_basecolor.jpg")
    mix = nt.nodes.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    mix.blend_type = "MULTIPLY"
    mix.inputs[0].default_value = 1.0
    nt.links.new(base.outputs["Color"], mix.inputs[6])
    mix.inputs[7].default_value = (*tint, 1)
    nt.links.new(mix.outputs[2], nt.nodes["Principled BSDF"].inputs["Base Color"])
    _surface(m, "gun_poly_normal.jpg", "gun_poly_orm.jpg")
    m["uv"] = 0.12
    return m


def finish_mat(name, color, metallic, rough):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    p = m.node_tree.nodes["Principled BSDF"]
    p.inputs["Base Color"].default_value = (*color, 1)
    p.inputs["Metallic"].default_value = metallic
    p.inputs["Roughness"].default_value = rough
    m.use_backface_culling = True
    m["uv"] = 0.30
    return m


def glow_mat(name, color, strength=6.0):
    m = finish_mat(name, color, 0.0, 0.3)
    p = m.node_tree.nodes["Principled BSDF"]
    p.inputs["Emission Color"].default_value = (*color, 1)
    p.inputs["Emission Strength"].default_value = strength
    return m


METAL = worn("GunMetal", (0.30, 0.31, 0.34))                    # black-oxide steel and anodised alloy
PARK = worn("GunParkerised", (0.46, 0.47, 0.49))                # the greyer phosphate finish
STEEL = worn("GunSteel", (1.0, 1.0, 1.0))                       # bare steel: bolts, barrels, rods
SLIDE = worn("GunSlide", (0.80, 0.81, 0.85))                    # the pistol's grey slide
OLIVE = worn("GunOlive", (0.52, 0.60, 0.33), painted=True)      # olive drab paint
YELLOW = worn("GunYellow", (1.0, 0.70, 0.10), painted=True)     # marking paint
POLY = polymer("GunPolymer", (0.075, 0.075, 0.082))             # black moulded polymer
EARTH = POLY                                                    # (furniture is black, as on the reference)
RUBBER = polymer("GunRubber", (0.040, 0.040, 0.042))
POLY_OLIVE = polymer("GunPolymerOlive", (0.34, 0.38, 0.21))    # olive furniture
POLY_GREY = polymer("GunPolymerGrey", (0.36, 0.36, 0.38))      # the pistol's grey frame
GLASS = finish_mat("GunGlass", (0.02, 0.05, 0.07), 0.90, 0.08)  # lenses
# what the bevelled edges of a part wear down to
EDGE = {METAL: worn("GunMetalEdge", (0.66, 0.67, 0.70)), OLIVE: worn("GunOliveEdge", (0.74, 0.78, 0.62))}
EDGE[PARK] = EDGE[METAL]
EDGE[SLIDE] = STEEL
EDGE[POLY] = polymer("GunPolymerEdge", (0.19, 0.19, 0.20))
EDGE[POLY_OLIVE] = polymer("GunPolymerOliveEdge", (0.55, 0.60, 0.38))
EDGE[POLY_GREY] = polymer("GunPolymerGreyEdge", (0.58, 0.58, 0.60))
def _hot(c):
    return tuple(0.30 + 0.70 * v for v in c)                  # the same colour, burnt towards white


GLOW = {  # each gun's energy colour (src/config.ts uses the same colours for its shots)
    "pistol": glow_mat("GlowPistol", (0.15, 0.8, 1.0)),
    "rifle": glow_mat("GlowRifle", (0.2, 1.0, 0.8)),
    "scatter": glow_mat("GlowScatter", (1.0, 0.55, 0.08)),
    "launcher": glow_mat("GlowLauncher", (1.0, 0.2, 0.9)),
    "beam": glow_mat("GlowBeam", (0.7, 0.25, 1.0)),
}
FLASH = {k: glow_mat("Flash" + k.capitalize(), _hot(tuple(m.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value[:3])), 10.0) for k, m in GLOW.items()}


# ================================================================== closed meshes
def _make(bm, name="part"):
    bmesh.ops.dissolve_limit(bm, angle_limit=0.0005, verts=bm.verts[:], edges=bm.edges[:])   # flat ends back to one face each
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    if bm.calc_volume(signed=True) < 0:
        for f in bm.faces:
            f.normal_flip()
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new(name, me)
    COL.objects.link(ob)
    return ob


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
                continue
            if any(cross(p0, p1, poly[j]) > 0 and cross(p1, p2, poly[j]) > 0 and cross(p2, p0, poly[j]) > 0
                   for j in idx if j not in (i0, i1, i2)):
                continue
            out.append((i0, i1, i2))
            idx.pop(k)
            break
        else:
            break
    if len(idx) == 3:
        out.append(tuple(idx))
    return out


def _capped(bm, rings):
    """Join a list of vertex rings into a closed tube; the two ends are filled (they may be notched)."""
    n = len(rings[0])
    for a, b in zip(rings, rings[1:]):
        for i in range(n):
            bm.faces.new([a[i], a[(i + 1) % n], b[(i + 1) % n], b[i]])


def plate(outline, width, r0=0.0):
    """A side silhouette, given as (f, u) points, cut out of plate `width` thick, centred on r0."""
    bm = bmesh.new()
    a = [bm.verts.new(G(r0 - width / 2, u, f)) for f, u in outline]
    b = [bm.verts.new(G(r0 + width / 2, u, f)) for f, u in outline]
    _capped(bm, [a, b])
    for tri in _ears(outline):
        bm.faces.new([a[i] for i in tri])
        bm.faces.new([b[i] for i in tri])
    return _make(bm)


def bar(section, f0, f1):
    """A cross-section, given as (r, u) points, run forward from f0 to f1."""
    bm = bmesh.new()
    a = [bm.verts.new(G(r, u, f0)) for r, u in section]
    b = [bm.verts.new(G(r, u, f1)) for r, u in section]
    _capped(bm, [a, b])
    for tri in _ears(section):
        bm.faces.new([a[i] for i in tri])
        bm.faces.new([b[i] for i in tri])
    return _make(bm)


def box(r0, r1, u0, u1, f0, f1):
    return bar([(r0, u0), (r1, u0), (r1, u1), (r0, u1)], f0, f1)


def lathe(stations, u=0.0, r=0.0, n=20):
    """A turned part on a fore-and-aft axis through (r, u): stations are (f, radius) pairs."""
    bm = bmesh.new()
    rings = [[bm.verts.new(G(r + rad * math.cos(math.tau * k / n), u + rad * math.sin(math.tau * k / n), f)) for k in range(n)] for f, rad in stations]
    _capped(bm, rings)
    bm.faces.new(rings[0])
    bm.faces.new(rings[-1])
    return _make(bm)


def loft(rings):
    """A smooth skin through a stack of closed outlines (each a list of gun-space points, the
    same number in each): for parts that are sculpted, not machined, like a moulded grip."""
    bm = bmesh.new()
    vr = [[bm.verts.new(G(*p)) for p in ring] for ring in rings]
    _capped(bm, vr)
    bm.faces.new(vr[0])
    bm.faces.new(vr[-1])
    return _make(bm)


def _ring(bm, centre, axis, rad, n):
    axis = axis.normalized()
    side = axis.cross(Vector((0, 0, 1)))
    if side.length < 1e-4:
        side = axis.cross(Vector((1, 0, 0)))
    side.normalize()
    up = side.cross(axis)
    return [bm.verts.new(centre + side * (rad * math.cos(math.tau * k / n)) + up * (rad * math.sin(math.tau * k / n))) for k in range(n)]


def rod(p0, p1, rad, n=12):
    """A round rod between two gun-space points (r, u, f)."""
    bm = bmesh.new()
    a, b = G(*p0), G(*p1)
    rings = [_ring(bm, a, b - a, rad, n), _ring(bm, b, b - a, rad, n)]
    _capped(bm, rings)
    bm.faces.new(rings[0])
    bm.faces.new(rings[1])
    return _make(bm)


def cone(p0, p1, rad, n=6):
    """A spike: a round base at p0, a point at p1 (gun-space points)."""
    bm = bmesh.new()
    a, b = G(*p0), G(*p1)
    ring = _ring(bm, a, b - a, rad, n)
    tip = bm.verts.new(b)
    for i in range(n):
        bm.faces.new([ring[i], ring[(i + 1) % n], tip])
    bm.faces.new(ring)
    return _make(bm)


def pipe(points, rad, n=10):
    """A round tube bent through a list of gun-space points."""
    bm = bmesh.new()
    pts = [G(*p) for p in points]
    rings = []
    for i, p in enumerate(pts):
        d = pts[min(i + 1, len(pts) - 1)] - pts[max(i - 1, 0)]
        rings.append(_ring(bm, p, d, rad, n))
    _capped(bm, rings)
    bm.faces.new(rings[0])
    bm.faces.new(rings[-1])
    return _make(bm)


# ================================================================== cutting, bevelling, shading
def _apply(ob):
    dg = bpy.context.evaluated_depsgraph_get()
    dg.update()
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(dg))
    ob.modifiers.clear()
    old = ob.data
    ob.data = me
    bpy.data.meshes.remove(old)


def _merge(objects, name="cutters"):
    bm = bmesh.new()
    for o in objects:
        bm.from_mesh(o.data)
        bpy.data.objects.remove(o)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new(name, me)
    COL.objects.link(ob)
    return ob


def cut(ob, cutters):
    """Take every cutter out of the part, one after another (cutters may overlap each other)."""
    cutters = list(cutters)
    if not cutters:
        return ob
    for tool in cutters:
        m = ob.modifiers.new("cut", "BOOLEAN")
        m.operation = "DIFFERENCE"
        m.solver = "EXACT"
        m.object = tool
    _apply(ob)
    for tool in cutters:
        bpy.data.objects.remove(tool)
    return ob


PARTS = []          # (object, the node it belongs to)
ORIGINS = {}        # node name -> the point it turns and scales about (gun space); Body's is the grip
HIDDEN = set()      # nodes that sit shrunk to nothing until an animation shows them
_seed = [1]


def _box_uv(me, size):
    """Box-map a part at true scale: each face is textured from whichever side it mostly faces,
    so the wear is the same size everywhere. Every part starts at its own spot in the texture."""
    layer = me.uv_layers.new(name="UVMap")
    nv, nl, npoly = len(me.vertices), len(me.loops), len(me.polygons)
    co = np.empty(nv * 3); me.vertices.foreach_get("co", co); co = co.reshape(-1, 3)
    vi = np.empty(nl, dtype=np.int32); me.loops.foreach_get("vertex_index", vi)
    pn = np.empty(npoly * 3); me.polygons.foreach_get("normal", pn); pn = pn.reshape(-1, 3)
    start = np.empty(npoly, dtype=np.int32); me.polygons.foreach_get("loop_start", start)
    total = np.empty(npoly, dtype=np.int32); me.polygons.foreach_get("loop_total", total)
    owner = np.empty(nl, dtype=np.int64)                 # which polygon each loop belongs to
    for k in range(npoly):
        owner[start[k]:start[k] + total[k]] = k
    ln = pn[owner]
    axis = np.abs(ln).argmax(1)
    p = co[vi]
    u = np.where(axis == 0, p[:, 1], p[:, 0])
    v = np.where(axis == 2, p[:, 1], p[:, 2])
    _seed[0] = (_seed[0] * 1664525 + 1013904223) % 4294967296
    ou, ov = (_seed[0] % 1000) / 1000.0, ((_seed[0] // 1000) % 1000) / 1000.0
    layer.data.foreach_set("uv", np.column_stack([u / size + ou, v / size + ov]).ravel())


def done(ob, mat, bevel=0.0010, segs=2, sharp=42.0, part="Body"):
    """Finish a part: ease its edges, set its shading and give it its material. Flat faces keep
    one normal right up to the bevel (hardened normals), so they shade flat and the bevel alone
    carries the highlight, as on a machined part. `part` names the node it ends up in: "Body"
    unless it is something that moves on its own."""
    for p in ob.data.polygons:
        p.use_smooth = True
    ob.data.materials.clear()
    ob.data.materials.append(mat)
    if bevel > 0:
        m = ob.modifiers.new("bevel", "BEVEL")
        m.width = bevel
        m.segments = segs
        m.limit_method = "ANGLE"
        m.angle_limit = math.radians(32)
        m.harden_normals = True
        if mat in EDGE:                          # the bevel's own faces take the worn-edge finish
            ob.data.materials.append(EDGE[mat])
            m.material = 1
        _apply(ob)
    else:
        ob.data.set_sharp_from_angle(angle=math.radians(sharp))
        w = ob.modifiers.new("normals", "WEIGHTED_NORMAL")
        w.keep_sharp = True
        w.weight = 80
        _apply(ob)
    _box_uv(ob.data, mat.get("uv", 0.30))
    PARTS.append((ob, part))
    return ob


def _join(objects, name):
    bpy.ops.object.select_all(action="DESELECT")
    for o in objects:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    if len(objects) > 1:
        bpy.ops.object.join()
    ob = bpy.context.view_layer.objects.active
    ob.name = name
    ob.data.name = name
    tri = ob.modifiers.new("tri", "TRIANGULATE")     # the exporter needs triangles to work out tangents for the normal maps
    if hasattr(tri, "keep_custom_normals"):
        tri.keep_custom_normals = True
    _apply(ob)
    return ob


def export(name, clips=None):
    """Join the finished parts into one object per node (Body, and each moving part under it),
    write them out, then add the animations."""
    global PARTS
    groups = {}
    for ob, part in PARTS:
        groups.setdefault(part, []).append(ob)
    body = _join(groups.pop("Body"), "Body")
    made = [body]
    for part, objects in groups.items():
        ob = _join(objects, part)
        if part in ORIGINS:                          # move its origin to the point it turns and scales about
            o = G(*ORIGINS[part])
            ob.data.transform(Matrix.Translation(-o))
            ob.location = o
        ob.parent = body
        made.append(ob)
    bpy.ops.object.select_all(action="DESELECT")
    for ob in made:
        ob.select_set(True)
    bpy.context.view_layer.objects.active = body
    os.makedirs(OUT, exist_ok=True)
    path = os.path.join(OUT, name + ".gltf")
    bpy.ops.export_scene.gltf(
        filepath=path, export_format="GLTF_SEPARATE", use_selection=True, export_yup=True,
        export_texcoords=True, export_normals=True, export_tangents=True, export_cameras=False, export_lights=False,
        export_animations=False, export_keep_originals=True,
    )
    tris = 0
    for ob in made:
        ob.data.calc_loop_triangles()
        tris += len(ob.data.loop_triangles)
    for ob in made:
        bpy.data.objects.remove(ob)
    lengths = _animate(path, clips or {})
    mid = _middle(path)
    print(f"GUN {name}: triangles={tris} nodes={len(made)} middle(u,f)=({mid[0]:.3f}, {mid[1]:.3f}) clips={lengths}")
    PARTS = []
    ORIGINS.clear()
    HIDDEN.clear()


# ================================================================== animations
# A clip is (length in seconds, {node: {"move" | "turn" | "scale": track}}). A track is either a
# list of keys (time, value[, ease]) or a function of time. Values are in gun space:
#   move   (r, u, f) metres from rest
#   turn   (muzzle up, muzzle right, roll) degrees
#   scale  one number, or (r, u, f) factors; 0 hides the node
# ease says how a key is arrived at: "smooth" (default), "out" (fast then settling, for a kick),
# "in" (slow then fast, for a part slamming home) or "lin".
FPS = 120
_NOTHING = 1e-4      # "scale 0": small enough to vanish, without handing the engine a zero matrix
_EASE = {"smooth": lambda x: x * x * (3 - 2 * x), "out": lambda x: 1 - (1 - x) ** 2, "in": lambda x: x * x, "lin": lambda x: x}


def _triple(v):
    return (v, v, v) if isinstance(v, (int, float)) else tuple(v)


def _sample(track, t):
    if callable(track):
        return _triple(track(t))
    keys = sorted(track, key=lambda k: k[0])
    if t <= keys[0][0]:
        return _triple(keys[0][1])
    for a, b in zip(keys, keys[1:]):
        if t <= b[0]:
            x = _EASE[b[2] if len(b) > 2 else "smooth"]((t - a[0]) / max(1e-9, b[0] - a[0]))
            va, vb = _triple(a[1]), _triple(b[1])
            return tuple(p + (q - p) * x for p, q in zip(va, vb))
    return _triple(keys[-1][1])


def _quat(pitch, yaw, roll):
    """glTF quaternion (x, y, z, w) for a turn given in gun space. The file's axes are x = -r, y = u, z = f."""
    def about(axis, deg):
        h = math.radians(deg) / 2
        q = [0.0, 0.0, 0.0, math.cos(h)]
        q[axis] = math.sin(h)
        return q

    def mul(a, b):
        ax, ay, az, aw = a
        bx, by, bz, bw = b
        return [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz]
    return mul(about(1, -yaw), mul(about(0, -pitch), about(2, roll)))


_REST = {"move": (0.0, 0.0, 0.0), "turn": (0.0, 0.0, 0.0), "scale": (1.0, 1.0, 1.0)}
_PATH = {"move": "translation", "turn": "rotation", "scale": "scale"}


def _animate(path, clips):
    """Add the clips to an exported .gltf: idle first, then the rest. Every clip keys every node
    that any clip moves, so starting one always puts the whole gun in a known pose."""
    with open(path) as fh:
        doc = json.load(fh)
    bin_path = os.path.join(os.path.dirname(path), doc["buffers"][0]["uri"])
    with open(bin_path, "rb") as fh:
        blob = bytearray(fh.read())
    index = {n.get("name"): k for k, n in enumerate(doc["nodes"])}
    for name in HIDDEN:
        doc["nodes"][index[name]]["scale"] = [_NOTHING] * 3
    moved = sorted({(node, kind) for _, tracks in clips.values() for node, kinds in tracks.items() for kind in kinds} | {(n, "scale") for n in HIDDEN})

    def rest(node, kind):
        return (0.0, 0.0, 0.0) if (kind == "scale" and node in HIDDEN) else _REST[kind]

    def add(data, kind, count, lo=None, hi=None):
        while len(blob) % 4:
            blob.append(0)
        doc["bufferViews"].append({"buffer": 0, "byteOffset": len(blob), "byteLength": len(data) * 4})
        blob.extend(struct.pack(f"<{len(data)}f", *data))
        acc = {"bufferView": len(doc["bufferViews"]) - 1, "componentType": 5126, "count": count, "type": kind}
        if lo is not None:
            acc["min"], acc["max"] = lo, hi
        doc["accessors"].append(acc)
        return len(doc["accessors"]) - 1

    doc["animations"] = []
    lengths = {}
    for clip, (length, tracks) in [("idle", (0.1, {}))] + list(clips.items()):
        steps = max(1, round(length * FPS))
        times = [length * k / steps for k in range(steps + 1)]
        t_acc = add(times, "SCALAR", len(times), [times[0]], [times[-1]])
        anim = {"name": clip, "samplers": [], "channels": []}
        for node, kind in moved:
            base = doc["nodes"][index[node]]
            track = tracks.get(node, {}).get(kind)
            out = []
            for t in times:
                v = _sample(track, t) if track is not None else rest(node, kind)
                if kind == "move":
                    o = base.get("translation", [0.0, 0.0, 0.0])
                    out += [o[0] - v[0], o[1] + v[1], o[2] + v[2]]
                elif kind == "turn":
                    out += _quat(*v)
                else:
                    out += [max(_NOTHING, x) for x in v]
            anim["samplers"].append({"input": t_acc, "output": add(out, "VEC4" if kind == "turn" else "VEC3", len(times)), "interpolation": "LINEAR"})
            anim["channels"].append({"sampler": len(anim["samplers"]) - 1, "target": {"node": index[node], "path": _PATH[kind]}})
        if anim["channels"]:
            doc["animations"].append(anim)
            lengths[clip] = round(length, 3)
    if not doc["animations"]:
        del doc["animations"]
    doc["buffers"][0]["byteLength"] = len(blob)
    with open(bin_path, "wb") as fh:
        fh.write(blob)
    with open(path, "w") as fh:
        json.dump(doc, fh, separators=(",", ":"))
    return lengths


def _middle(path):
    """The middle of the gun at rest, as (u, f): where a floating pickup should turn about."""
    with open(path) as fh:
        doc = json.load(fh)
    lo, hi = [1e9] * 3, [-1e9] * 3
    for node in doc["nodes"]:
        if "mesh" not in node or node.get("name", "").startswith("Flash"):
            continue
        o = node.get("translation", [0.0, 0.0, 0.0])
        for prim in doc["meshes"][node["mesh"]]["primitives"]:
            acc = doc["accessors"][prim["attributes"]["POSITION"]]
            for k in range(3):
                lo[k] = min(lo[k], acc["min"][k] + o[k])
                hi[k] = max(hi[k], acc["max"][k] + o[k])
    return ((lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2)


def flash(key, at, long, wide, spikes=4, part="Flash", back=False):
    """A muzzle flash at `at`: a tongue of light along the barrel and a ring of spikes round it.
    It is its own node, shrunk to nothing until the fire animation shows it."""
    r, u, f = at
    s = -1.0 if back else 1.0
    mat = FLASH[key]
    done(lathe([(f - s * long * 0.03, wide * 0.20), (f + s * long * 0.20, wide * 0.50), (f + s * long * 0.55, wide * 0.26), (f + s * long, 0.0008)], u, r, n=10), mat, bevel=0, part=part)
    for k in range(spikes):
        t = math.tau * (k + 0.5) / spikes
        c, sn = math.cos(t), math.sin(t)
        done(cone((r + c * wide * 0.10, u + sn * wide * 0.10, f + s * long * 0.06), (r + c * wide, u + sn * wide, f + s * long * 0.30), wide * 0.17, n=5), mat, bevel=0, part=part)
    ORIGINS[part] = at
    HIDDEN.add(part)


def raise_clip(drop=0.20):
    """The gun swinging up into view: the same for every gun, a little lower to start for the big ones."""
    return (0.30, {"Body": {"move": [(0, (0.03, -drop, -0.06)), (0.26, (0, 0, 0), "out")], "turn": [(0, (-38, 6, -8)), (0.26, (0, 0, 0), "out")]}})


# ================================================================== shared pieces
def slots(f0, step, count, long, u0, u1, r_in, r_out, both=True):
    """Cutters for a row of grooves down one or both sides: each `long` along f, between two heights, from r_in out."""
    out = []
    for k in range(count):
        for s in ((1, -1) if both else (1,)):
            a, b = sorted((s * r_in, s * r_out))
            out.append(box(a, b, u0, u1, f0 + k * step, f0 + k * step + long))
    return out


def rail(f0, f1, u, width=0.0212, mat=None):
    """A Picatinny rail: a dovetail base with its row of cross lugs."""
    done(bar([(-width / 2 + 0.002, u), (width / 2 - 0.002, u), (width / 2, u + 0.0035), (width / 2 - 0.0025, u + 0.0062),
              (-width / 2 + 0.0025, u + 0.0062), (-width / 2, u + 0.0035)], f0, f1), mat or METAL, bevel=0.0004, segs=1)
    lugs = []
    f = f0 + 0.004
    while f + 0.0052 < f1 - 0.002:
        lugs.append(bar([(-width / 2 + 0.0024, u + 0.0062), (width / 2 - 0.0024, u + 0.0062), (width / 2 - 0.0034, u + 0.0094), (-width / 2 + 0.0034, u + 0.0094)], f, f + 0.0052))
        f += 0.0100
    done(_merge(lugs, "lugs"), mat or METAL, bevel=0.0, sharp=30)


def guard(f0, f1, u_top, drop, mat, width=0.012, thick=0.0045):
    """A trigger guard: a bow of flat strip hanging under the frame from f0 to f1."""
    outer = [(f1, u_top), (f1 - 0.004, u_top - drop + 0.010), (f1 - 0.014, u_top - drop), (f0 + 0.012, u_top - drop), (f0, u_top - drop + 0.014), (f0 - 0.002, u_top)]
    t = thick
    inner = [(f1 - t, u_top + 0.002), (f1 - 0.004 - t, u_top - drop + 0.010 + t * 0.6), (f1 - 0.014 - t * 0.4, u_top - drop + t), (f0 + 0.012 + t * 0.4, u_top - drop + t),
             (f0 + t, u_top - drop + 0.014 + t * 0.5), (f0 - 0.002 + t, u_top + 0.002)]
    done(cut(plate(outer, width), [plate(inner, width + 0.01)]), mat, bevel=0.0008)


def trigger_blade(f, u, mat=None):
    """A curved trigger hanging from (f, u)."""
    done(plate([(f - 0.004, u), (f + 0.005, u), (f + 0.004, u - 0.010), (f + 0.0005, u - 0.021), (f - 0.004, u - 0.029), (f - 0.008, u - 0.028), (f - 0.0045, u - 0.019), (f - 0.002, u - 0.009)], 0.0065),
         mat or METAL, bevel=0.0010)


def pistol_grip(f, u, mat, width=0.030, long=0.100):
    """A rifle-style pistol grip hanging behind (f, u): raked back, flared at the foot, a
    beavertail at the top and a textured panel let into each side."""
    done(plate([(f + 0.004, u), (f - 0.046, u), (f - 0.060, u + 0.005), (f - 0.068, u - 0.004), (f - 0.066, u - 0.030), (f - 0.086, u - long + 0.004), (f - 0.091, u - long - 0.008),
                (f - 0.040, u - long - 0.015), (f - 0.033, u - long - 0.004), (f - 0.026, u - 0.060), (f - 0.014, u - 0.036), (f - 0.008, u - 0.028), (f + 0.004, u - 0.012)], width),
         mat, bevel=0.0055, segs=3)
    for sd in (-1, 1):
        done(plate([(f - 0.021, u - 0.036), (f - 0.033, u - 0.064), (f - 0.045, u - long + 0.001), (f - 0.078, u - long + 0.007), (f - 0.061, u - 0.036)], 0.0026, r0=sd * width / 2), RUBBER, bevel=0.0008, segs=1)


def bore(f_front, depth, rad, u, r=0.0, n=16):
    """A cutter for a hole drilled back from a front face."""
    return lathe([(f_front - depth, rad), (f_front + 0.01, rad)], u, r, n)


# ================================================================== 1. pulse pistol
def _interp(table, x):
    """Straight-line interpolation through a list of (x, y) pairs, x descending or ascending."""
    pts = sorted(table)
    if x <= pts[0][0]:
        return pts[0][1]
    for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
        if x <= x1:
            return y0 + (y1 - y0) * (x - x0) / (x1 - x0)
    return pts[-1][1]


def pistol():
    """The showcase piece: a compact striker-fired service pistol in the modern polymer-framed
    pattern (a little over life size, so it reads in an avatar's hand). Grey slide and frame, a
    sculpted black grip, and a weapon light on the rail. About 15,000 triangles."""
    glow = GLOW["pistol"]
    A = 0.0495                                                    # the barrel's axis
    # ---- slide: flat sides, chamfered top, cocking grooves, an ejection port, a rail line and a top rib
    slide = bar([(-0.0145, 0.0340), (0.0145, 0.0340), (0.0145, 0.0585), (0.0100, 0.0655), (-0.0100, 0.0655), (-0.0145, 0.0585)], -0.092, 0.098)
    cuts = []
    for sd in (-1, 1):
        for k in range(7):                                        # cocking grooves
            f = -0.0865 + k * 0.0056
            cuts.append(plate([(f, 0.0395), (f + 0.0027, 0.0395), (f + 0.0042, 0.0620), (f + 0.0015, 0.0620)], 0.010, r0=sd * 0.0186))
        a, b = sorted((sd * 0.0139, sd * 0.03))
        cuts.append(box(a, b, 0.0368, 0.0380, -0.10, 0.11))                                      # the line where the slide rides the frame
    cuts.append(box(0.0010, 0.03, 0.0475, 0.09, -0.024, 0.020))                                  # ejection port, top and right
    cuts.append(plate([(0.098, 0.028), (0.110, 0.028), (0.110, 0.0440), (0.098, 0.0380)], 0.05))  # the nose, cut back underneath
    cuts.append(plate([(0.090, 0.0700), (0.110, 0.0700), (0.110, 0.0560), (0.098, 0.0610)], 0.05)) # and eased on top
    cuts.append(bore(0.098, 0.014, 0.0100, A, n=24))
    cuts.append(bore(0.098, 0.006, 0.0032, 0.0378, n=12))
    done(cut(slide, cuts), SLIDE, bevel=0.0009, segs=2, part="Slide")
    done(box(-0.0045, 0.0045, 0.0650, 0.0664, -0.068, 0.078), SLIDE, bevel=0.0005, segs=1, part="Slide")       # sighting rib along the top
    hood = box(-0.0115, 0.0115, 0.0400, 0.0635, -0.026, 0.022)
    done(cut(hood, [box(-0.0012, 0.0012, 0.060, 0.07, -0.024, -0.016)]), METAL, bevel=0.0006, segs=1)   # barrel hood, with its witness slot
    muzzle = lathe([(-0.020, 0.0092), (0.0992, 0.0092), (0.1012, 0.0080)], A, n=24)               # the barrel: hidden in the slide until it runs back, its end standing a little proud
    done(cut(muzzle, [lathe([(0.090, 0.0062), (0.0985, 0.0062), (0.1020, 0.0074)], A, n=20)]), METAL, bevel=0)
    done(lathe([(0.0930, 0.0061), (0.0968, 0.0061)], A, n=20), glow, bevel=0)                    # the emitter, down the bore
    done(lathe([(0.0300, 0.0029), (0.0962, 0.0029)], 0.0378, n=12), STEEL, bevel=0)              # guide rod, likewise
    done(box(0.0145, 0.0157, 0.0513, 0.0552, -0.046, -0.026), METAL, bevel=0.0003, segs=1, part="Slide")       # extractor
    done(box(-0.0120, 0.0120, 0.0365, 0.0625, -0.0934, -0.0915), POLY, bevel=0, part="Slide")                  # slide cover plate
    done(rod((0, 0.0500, -0.0934), (0, 0.0500, -0.0946), 0.0040, n=14), STEEL, bevel=0, part="Slide")          # striker, in the cover plate
    # sights: a notched rear and a blade front, each with its glowing dots
    done(cut(box(-0.0108, 0.0108, 0.0655, 0.0740, -0.0885, -0.0735), [box(-0.0022, 0.0022, 0.0695, 0.08, -0.095, -0.06)]), METAL, bevel=0.0006, segs=1, part="Slide")
    done(box(-0.0125, 0.0125, 0.0640, 0.0660, -0.0870, -0.0750), METAL, bevel=0.0004, segs=1, part="Slide")   # its dovetail base
    done(plate([(0.082, 0.0655), (0.094, 0.0655), (0.0915, 0.0722), (0.0845, 0.0722)], 0.0040), METAL, bevel=0.0005, segs=1, part="Slide")
    for r in (-0.0062, 0.0062):
        done(rod((r, 0.0712, -0.0885), (r, 0.0712, -0.0892), 0.0011, n=8), glow, bevel=0, part="Slide")
    done(rod((0, 0.0700, 0.0838), (0, 0.0700, 0.0831), 0.0012, n=8), glow, bevel=0, part="Slide")
    # ---- frame: a slim grey bar under the slide, the dust cover with its rail slot, a rounded trigger guard, a beavertail
    frame = plate([(0.096, 0.0340), (0.097, 0.0240), (0.092, 0.0140), (0.022, 0.0140), (0.0215, -0.0040), (0.0200, -0.0130), (0.0165, -0.0205), (0.0110, -0.0250), (0.0040, -0.0270),
                   (-0.0220, -0.0270), (-0.0300, -0.0245), (-0.0360, -0.0200), (-0.0460, 0.0040), (-0.0860, 0.0040), (-0.0960, 0.0130), (-0.1000, 0.0240), (-0.0980, 0.0310), (-0.0920, 0.0340)], 0.0270)
    opening = plate([(0.0150, 0.0085), (0.0150, -0.0040), (0.0138, -0.0115), (0.0105, -0.0170), (0.0055, -0.0205), (-0.0010, -0.0215), (-0.0210, -0.0215), (-0.0270, -0.0190),
                     (-0.0300, -0.0140), (-0.0300, 0.0085)], 0.06)
    done(cut(frame, [opening, box(-0.03, 0.03, 0.0100, 0.0185, 0.0770, 0.0830)]), POLY_GREY, bevel=0.0016, segs=3)
    for sd in (-1, 1):
        ledge = plate([(0.022, 0.0170), (0.050, 0.0170), (0.053, 0.0200), (0.050, 0.0232), (0.022, 0.0232)], 0.0024, r0=sd * 0.0140)   # ribbed thumb ledge above the guard
        a, b = sorted((sd * 0.0144, sd * 0.02))
        done(cut(ledge, [box(a, b, 0.016, 0.025, 0.0255 + k * 0.0050, 0.0273 + k * 0.0050) for k in range(5)]), POLY_GREY, bevel=0.0005, segs=1)
        stop = plate([(-0.060, 0.0215), (-0.030, 0.0215), (-0.026, 0.0255), (-0.030, 0.0300), (-0.060, 0.0300)], 0.0026, r0=sd * 0.0146)    # ribbed slide stop, both sides
        done(cut(stop, [box(a, b, 0.0235, 0.032, -0.0565 + k * 0.0050, -0.0547 + k * 0.0050) for k in range(5)]), METAL, bevel=0.0005, segs=1)
        done(plate([(-0.004, 0.0190), (0.002, 0.0190), (0.003, 0.0255), (-0.003, 0.0255)], 0.0020, r0=sd * 0.0138), PARK, bevel=0.0005, segs=1)   # take-down tabs
        done(rod((sd * 0.0118, 0.0020, -0.0340), (sd * 0.0152, 0.0020, -0.0340), 0.0042, n=14), POLY, bevel=0.0005, segs=1)                       # magazine catch
    for f in (-0.080, -0.069):
        done(rod((-0.0142, 0.0200, f), (0.0142, 0.0200, f), 0.0022, n=10), METAL, bevel=0)                                                        # frame pins
    trigger_blade(-0.004, 0.0120, POLY)
    done(plate([(-0.0052, 0.0020), (-0.0030, 0.0020), (-0.0052, -0.0150), (-0.0078, -0.0140)], 0.0020), METAL, bevel=0.0004, segs=1)              # the trigger's safety tab
    # ---- the grip: sculpted, black and textured all over, raked, with a palm swell and finger grooves
    back = [(0.012, -0.0880), (-0.006, -0.0925), (-0.020, -0.0965), (-0.036, -0.1010), (-0.050, -0.1040), (-0.064, -0.1070), (-0.072, -0.1085)]
    wide = [(0.012, 0.0132), (-0.004, 0.0142), (-0.022, 0.0152), (-0.044, 0.0156), (-0.064, 0.0152), (-0.072, 0.0160)]
    rings = []
    for k in range(16):
        u = 0.012 - k * (0.084 / 15)
        front = -0.0335 - (0.008 - u) * (0.0255 / 0.078)        # raked back as it goes down
        if -0.066 < u < -0.008:
            front += 0.0016 * math.cos(math.tau * (u + 0.008) / 0.0193)            # three finger swells down the front strap
        rear = _interp(back, u)
        c, d, w = (front + rear) / 2, (front - rear) / 2, _interp(wide, u)
        ring = []
        for q in range(24):
            t = math.tau * q / 24
            x, y = math.cos(t), math.sin(t)
            ring.append((w * math.copysign(abs(y) ** 0.62, y), u, c + d * math.copysign(abs(x) ** 0.62, x)))
        rings.append(ring)
    done(loft(rings), RUBBER, bevel=0, sharp=60)
    done(plate([(-0.0540, -0.0700), (-0.1100, -0.0635), (-0.1140, -0.0700), (-0.1110, -0.0790), (-0.0500, -0.0870), (-0.0460, -0.0780)], 0.0325), POLY, bevel=0.0024, segs=3)   # magazine floor plate
    done(box(-0.0030, 0.0030, -0.0872, -0.0850, -0.0900, -0.0700), POLY, bevel=0.0005, segs=1)                                                   # its retaining tab
    # ---- weapon light on the rail: clamp and thumb screw, tail cap, body with a label plate, a finned head, a crenellated bezel
    L = -0.0030                                                   # the light's axis
    done(box(-0.0150, 0.0150, 0.0090, 0.0180, 0.030, 0.072), METAL, bevel=0.0012, segs=2)
    screw = rod((0.0150, 0.0135, 0.051), (0.0188, 0.0135, 0.051), 0.0046, n=16)
    done(cut(screw, [box(0.0178, 0.02, 0.0128, 0.0142, 0.045, 0.057)]), STEEL, bevel=0.0004, segs=1)
    done(rod((-0.0172, 0.0135, 0.051), (-0.0150, 0.0135, 0.051), 0.0036, n=12), STEEL, bevel=0.0004, segs=1)
    tail = [(0.0160, 0.0092), (0.0180, 0.0112)]
    for k in range(4):
        f = 0.0185 + k * 0.0022
        tail += [(f, 0.0120), (f + 0.0011, 0.0113)]
    tail += [(0.0275, 0.0120), (0.0290, 0.0118)]
    done(lathe(tail, L, n=28), METAL, bevel=0)                                                                                                   # knurled tail cap
    done(lathe([(0.0290, 0.0118), (0.0760, 0.0118), (0.0800, 0.0150)], L, n=28), METAL, bevel=0)
    done(box(0.0108, 0.0124, L - 0.0050, L + 0.0050, 0.040, 0.066), PARK, bevel=0.0004, segs=1)                                                 # label plate
    fins = [(0.0800, 0.0150), (0.0820, 0.0168)]
    for k in range(4):
        f = 0.0830 + k * 0.0042
        fins += [(f, 0.0168), (f + 0.0006, 0.0182), (f + 0.0024, 0.0182), (f + 0.0030, 0.0168)]
    fins += [(0.1000, 0.0168), (0.1010, 0.0180), (0.1130, 0.0180), (0.1145, 0.0166)]
    head = lathe(fins, L, n=32)
    notch = []
    for k in range(3):                                                                                                                           # three slots across the rim make a six-toothed bezel
        t = math.pi * k / 3
        c, sn = math.cos(t), math.sin(t)
        notch.append(bar([(c * 0.03 - sn * 0.0026, L + sn * 0.03 + c * 0.0026), (c * 0.03 + sn * 0.0026, L + sn * 0.03 - c * 0.0026),
                          (-c * 0.03 + sn * 0.0026, L - sn * 0.03 - c * 0.0026), (-c * 0.03 - sn * 0.0026, L - sn * 0.03 + c * 0.0026)], 0.1118, 0.12))
    done(cut(head, [bore(0.1145, 0.0115, 0.0148, L, n=28)] + notch), METAL, bevel=0.0005, segs=1)
    done(lathe([(0.1020, 0.0147), (0.1032, 0.0147), (0.1050, 0.0060), (0.1052, 0.0040)], L, n=28), STEEL, bevel=0)                               # reflector
    done(lathe([(0.1048, 0.0146), (0.1066, 0.0146)], L, n=28), glow, bevel=0)                                                                    # the lens, lit
    for sd in (-1, 1):
        paddle = plate([(0.0080, L - 0.0090), (0.0185, L - 0.0100), (0.0185, L + 0.0090), (0.0100, L + 0.0100)], 0.0045, r0=sd * 0.0118)         # ribbed paddle switches
        a, b = sorted((sd * 0.0133, sd * 0.02))
        done(cut(paddle, [box(a, b, L - 0.007 + k * 0.0040, L - 0.0055 + k * 0.0040, 0.0, 0.03) for k in range(4)]), POLY, bevel=0.0006, segs=1)
    # ---- firing: a snap of recoil, the slide running back over the barrel and home, a short flash
    flash("pistol", (0, A, 0.1015), 0.11, 0.030, spikes=4)
    export("gun_pistol", {
        "fire": (0.20, {
            "Body": {"move": [(0, (0, 0, 0)), (0.035, (0, 0.003, -0.014), "out"), (0.19, (0, 0, 0))],
                     "turn": [(0, (0, 0, 0)), (0.045, (7, 0.6, 0), "out"), (0.19, (0, 0, 0))]},
            "Slide": {"move": [(0, (0, 0, 0)), (0.03, (0, 0, -0.030), "out"), (0.055, (0, 0, -0.030)), (0.11, (0, 0, 0), "in")]},
            "Flash": {"scale": [(0, 1.0), (0.02, 1.15, "lin"), (0.055, 0, "lin")]},
        }),
        "raise": raise_clip(0.16),
    })


# ================================================================== 2. auto rifle
def rifle():
    glow = GLOW["rifle"]
    # upper receiver: flat sides, chamfered top, an ejection port with the bolt showing
    upper = bar([(-0.020, 0.040), (0.020, 0.040), (0.020, 0.078), (0.013, 0.0875), (-0.013, 0.0875), (-0.020, 0.078)], -0.108, 0.226)
    done(cut(upper, [box(0.012, 0.04, 0.052, 0.073, 0.036, 0.122)]), METAL, bevel=0.0012)
    done(box(-0.015, 0.0165, 0.050, 0.075, 0.030, 0.128), STEEL, bevel=0.0006, segs=1, part="Bolt")           # bolt carrier in the port
    done(plate([(-0.012, 0.058), (0.030, 0.050), (0.030, 0.046), (-0.020, 0.046)], 0.006, r0=0.0215), METAL, bevel=0.0010)   # case deflector
    done(rod((0.020, 0.064, -0.050), (0.031, 0.068, -0.074), 0.0058, n=12), METAL, bevel=0.0006, segs=1)      # forward assist
    # lower receiver with its magazine well; trigger guard, trigger, pins and controls
    lower = plate([(0.224, 0.040), (0.224, 0.014), (0.212, 0.004), (0.168, 0.002), (0.162, -0.042), (0.064, -0.035), (0.058, -0.006), (-0.036, -0.006), (-0.072, 0.008), (-0.102, 0.028), (-0.118, 0.034), (-0.118, 0.040)], 0.0385)
    done(cut(lower, [box(-0.012, 0.012, -0.06, 0.02, 0.066, 0.154)]), METAL, bevel=0.0014)
    guard(-0.022, 0.058, -0.006, 0.040, METAL)
    trigger_blade(0.012, -0.006)
    for f, u in ((0.196, 0.026), (-0.092, 0.026)):
        done(rod((-0.0200, u, f), (0.0200, u, f), 0.0042, n=10), STEEL, bevel=0.0004, segs=1)                # take-down pins
    done(rod((0.0185, 0.012, 0.040), (0.0235, 0.012, 0.040), 0.0050, n=12), METAL, bevel=0.0006, segs=1)     # magazine release
    done(plate([(0.048, 0.010), (0.076, 0.010), (0.080, 0.030), (0.052, 0.034)], 0.0030, r0=-0.0205), METAL, bevel=0.0008, segs=1)   # bolt catch
    done(rod((-0.0240, 0.022, -0.040), (-0.0185, 0.022, -0.040), 0.0058, n=12), METAL, bevel=0.0006, segs=1) # selector
    done(plate([(-0.044, 0.019), (-0.016, 0.019), (-0.014, 0.025), (-0.044, 0.026)], 0.0030, r0=-0.0245), METAL, bevel=0.0008, segs=1)
    done(plate([(-0.132, 0.078), (-0.104, 0.078), (-0.104, 0.092), (-0.126, 0.092), (-0.132, 0.086)], 0.046), METAL, bevel=0.0012)        # charging handle
    pistol_grip(-0.020, -0.006, EARTH)
    # the energy cell where a magazine would be: ribbed, with a charge window down each side
    cell = plate([(0.068, -0.020), (0.152, -0.020), (0.160, -0.100), (0.172, -0.186), (0.098, -0.198), (0.082, -0.100)], 0.0235)
    win = [(0.118, -0.058), (0.130, -0.058), (0.150, -0.172), (0.138, -0.174)]
    ribs = [plate([(0.07, -0.070 - k * 0.030), (0.18, -0.062 - k * 0.030), (0.18, -0.066 - k * 0.030), (0.07, -0.074 - k * 0.030)], 0.004, r0=sd * 0.0125) for k in range(4) for sd in (-1, 1)]
    done(cut(cell, ribs + [plate(win, 0.06)]), POLY, bevel=0.0012)
    done(plate(win, 0.0205), glow, bevel=0)
    done(plate([(0.094, -0.198), (0.176, -0.185), (0.178, -0.194), (0.096, -0.208)], 0.028), POLY, bevel=0.0014)
    # handguard: a hollow eight-sided tube with slots, the barrel and gas tube showing inside it
    octa = lambda w, h, c: [(-w / 2 + c, -h / 2), (w / 2 - c, -h / 2), (w / 2, -h / 2 + c), (w / 2, h / 2 - c), (w / 2 - c, h / 2), (-w / 2 + c, h / 2), (-w / 2, h / 2 - c), (-w / 2, -h / 2 + c)]
    up = lambda sec, du: [(r, u + du) for r, u in sec]
    hg = bar(up(octa(0.047, 0.054, 0.013), 0.060), 0.228, 0.548)
    hollow = [bar(up(octa(0.041, 0.048, 0.011), 0.060), 0.236, 0.56)]
    for k in range(5):
        hollow.append(box(-0.04, 0.04, 0.056, 0.064, 0.252 + k * 0.058, 0.288 + k * 0.058))                 # slots through both sides
        hollow.append(box(-0.0045, 0.0045, 0.02, 0.05, 0.252 + k * 0.058, 0.288 + k * 0.058))               # and along the bottom
    for sr in (-1, 1):                                                                                      # more slots on the four slanted faces
        for su in (-1, 1):
            c = (sr * 0.0170, 0.060 + su * 0.0205)
            d, nrm = (0.0026 * sr, -0.0026 * su), (0.010 * sr, 0.010 * su)
            sec = [(c[0] + d[0] + nrm[0], c[1] + d[1] + nrm[1]), (c[0] - d[0] + nrm[0], c[1] - d[1] + nrm[1]), (c[0] - d[0] - nrm[0], c[1] - d[1] - nrm[1]), (c[0] + d[0] - nrm[0], c[1] + d[1] - nrm[1])]
            hollow += [bar(sec, 0.252 + k * 0.058, 0.288 + k * 0.058) for k in range(5)]
    done(cut(hg, hollow), METAL, bevel=0.0010, segs=1)
    done(lathe([(0.226, 0.0095), (0.640, 0.0095)], 0.060, n=14), PARK, bevel=0)                               # barrel
    done(lathe([(0.226, 0.0034), (0.470, 0.0034)], 0.0755, n=8), STEEL, bevel=0)                              # gas tube
    done(box(-0.012, 0.012, 0.048, 0.081, 0.462, 0.492), PARK, bevel=0.0015)                                  # gas block
    rail(-0.100, 0.546, 0.0875)
    # muzzle device: ported, with the emitter glowing through the ports
    brake = lathe([(0.628, 0.0115), (0.636, 0.0150), (0.700, 0.0150), (0.706, 0.0125)], 0.060, n=16)
    ports = [box(-0.03, 0.03, 0.0565, 0.0635, 0.648 + k * 0.016, 0.657 + k * 0.016) for k in range(3)] + [bore(0.706, 0.07, 0.0090, 0.060)]
    done(cut(brake, ports), METAL, bevel=0.0006, segs=1)
    done(lathe([(0.640, 0.0080), (0.7045, 0.0080)], 0.060, n=12), glow, bevel=0)
    # stock: buffer tube, an adjustable butt with a cut-out, a rubber pad
    done(lathe([(-0.300, 0.0150), (-0.106, 0.0150)], 0.062, n=16), METAL, bevel=0)
    done(lathe([(-0.122, 0.0190), (-0.106, 0.0190)], 0.062, n=16), METAL, bevel=0.0010, segs=1)               # castle nut
    butt = plate([(-0.166, 0.086), (-0.348, 0.090), (-0.356, 0.082), (-0.360, -0.040), (-0.350, -0.050), (-0.322, -0.048), (-0.254, 0.024), (-0.200, 0.034), (-0.166, 0.036)], 0.040)
    done(cut(butt, [plate([(-0.336, 0.034), (-0.338, -0.022), (-0.322, -0.022), (-0.280, 0.026), (-0.290, 0.034)], 0.06)]), EARTH, bevel=0.0035, segs=2)
    done(plate([(-0.356, 0.090), (-0.370, 0.086), (-0.376, -0.046), (-0.360, -0.052)], 0.042), RUBBER, bevel=0.0030, segs=2)
    done(plate([(-0.236, 0.036), (-0.196, 0.036), (-0.200, 0.026), (-0.232, 0.020)], 0.022), METAL, bevel=0.0012, segs=1)   # adjustment lever
    # a scope in two ring mounts, and an angled fore grip under the handguard
    S = 0.130
    scope = lathe([(-0.060, 0.0185), (-0.036, 0.0185), (-0.024, 0.0130), (0.072, 0.0130), (0.090, 0.0215), (0.148, 0.0215), (0.152, 0.0195)], S, n=20)
    done(cut(scope, [bore(0.152, 0.010, 0.0185, S), lathe([(-0.07, 0.0155), (-0.052, 0.0155)], S, n=16)]), METAL, bevel=0.0007, segs=1)
    done(lathe([(0.1385, 0.0183), (0.1420, 0.0183)], S, n=18), glow, bevel=0)                                  # objective, lit
    done(lathe([(-0.0530, 0.0153), (-0.0505, 0.0153)], S, n=16), GLASS, bevel=0)                               # eyepiece
    done(lathe([(0.016, 0.0205), (0.040, 0.0205)], S, n=18), METAL, bevel=0.0008, segs=1)                      # turret saddle
    done(rod((0, S + 0.018, 0.028), (0, S + 0.036, 0.028), 0.0100, n=14), METAL, bevel=0.0008, segs=1)        # elevation turret
    done(rod((0.018, S, 0.028), (0.034, S, 0.028), 0.0095, n=14), METAL, bevel=0.0008, segs=1)                # windage turret
    for f in (-0.012, 0.050):
        done(lathe([(f, 0.0165), (f + 0.013, 0.0165)], S, n=18), METAL, bevel=0.0008, segs=1)                 # ring
        done(box(-0.0125, 0.0125, 0.097, S - 0.010, f, f + 0.013), METAL, bevel=0.0010, segs=1)               # its base on the rail
        done(rod((0.0125, 0.103, f + 0.0065), (0.0175, 0.103, f + 0.0065), 0.0048, n=10), STEEL, bevel=0)    # clamp nut
    done(plate([(0.318, 0.034), (0.436, 0.034), (0.432, 0.022), (0.396, 0.000), (0.338, -0.010), (0.326, -0.004)], 0.030), EARTH, bevel=0.0040, segs=2)
    # a light under the front of the handguard
    done(box(-0.008, 0.008, 0.024, 0.036, 0.474, 0.520), METAL, bevel=0.0012, segs=1)
    lamp = lathe([(0.462, 0.0100), (0.520, 0.0100), (0.524, 0.0128), (0.544, 0.0128), (0.548, 0.0112)], 0.015, n=18)
    done(cut(lamp, [bore(0.548, 0.008, 0.0098, 0.015)]), METAL, bevel=0.0005, segs=1)
    done(lathe([(0.5380, 0.0096), (0.5410, 0.0096)], 0.015, n=16), glow, bevel=0)
    # ---- firing: two shots to a loop (config.ts fires every 0.09s), the second kicking the other way; the bolt cycles with each
    flash("rifle", (0, 0.060, 0.7065), 0.17, 0.040, spikes=4)
    shot = 0.09
    move, turn, bolt, fl = [], [], [], []
    for k, side in enumerate((1, -1)):
        t = k * shot
        move += [(t, (0, 0, 0)), (t + 0.018, (side * 0.0008, 0.0008, -0.007), "out"), (t + 0.085, (0, 0, 0))]
        turn += [(t, (0, 0, 0)), (t + 0.020, (1.3, side * 0.35, side * 0.5), "out"), (t + 0.085, (0, 0, 0))]
        bolt += [(t, (0, 0, 0)), (t + 0.020, (0, 0, -0.034), "out"), (t + 0.060, (0, 0, 0), "in")]
        fl += [(t + 0.0001, 1.0), (t + 0.015, 1.1, "lin"), (t + 0.040, 0, "lin"), (t + 0.0899, 0)]
    export("gun_rifle", {
        "fire": (2 * shot, {"Body": {"move": move, "turn": turn}, "Bolt": {"move": bolt}, "Flash": {"scale": fl}}),
        "raise": raise_clip(0.22),
    })


# ================================================================== 3. scatter gun
def scatter():
    glow = GLOW["scatter"]
    # receiver: round-topped, with an ejection port and a loading port underneath
    rec = bar([(-0.021, 0.006), (0.021, 0.006), (0.021, 0.074), (0.016, 0.084), (0.007, 0.089), (-0.007, 0.089), (-0.016, 0.084), (-0.021, 0.074)], -0.088, 0.208)
    done(cut(rec, [box(0.012, 0.04, 0.050, 0.074, 0.044, 0.136), box(-0.011, 0.011, -0.01, 0.016, 0.030, 0.150)]), METAL, bevel=0.0014)
    done(box(-0.016, 0.0175, 0.048, 0.076, 0.038, 0.142), STEEL, bevel=0.0006, segs=1, part="Bolt")           # bolt
    done(plate([(-0.088, 0.008), (0.020, 0.008), (0.020, 0.000), (-0.088, -0.002)], 0.030), POLY, bevel=0.0014)    # trigger group
    guard(-0.080, 0.006, 0.000, 0.040, POLY)
    trigger_blade(-0.050, 0.000)
    done(rod((0.0195, 0.022, -0.020), (0.0245, 0.022, -0.020), 0.0045, n=12), STEEL, bevel=0.0005, segs=1)   # safety
    # a slim buttstock with a sling slot and a recoil pad, and a separate pistol grip
    stock = plate([(-0.086, 0.082), (-0.150, 0.074), (-0.368, 0.064), (-0.376, 0.054), (-0.382, -0.060), (-0.372, -0.070), (-0.340, -0.066), (-0.214, 0.006), (-0.130, 0.014), (-0.088, 0.008)], 0.038)
    relief = [plate([(-0.350, 0.024), (-0.350, -0.030), (-0.338, -0.030), (-0.338, 0.024)], 0.06)]
    relief += [plate([(-0.330, 0.042), (-0.150, 0.052), (-0.150, 0.046), (-0.330, 0.036)], 0.004, r0=sd * 0.0185) for sd in (-1, 1)]
    done(cut(stock, relief), POLY, bevel=0.0050, segs=3)
    done(plate([(-0.376, 0.064), (-0.392, 0.058), (-0.398, -0.064), (-0.382, -0.070)], 0.041), RUBBER, bevel=0.0035, segs=2)
    pistol_grip(-0.084, 0.004, POLY, width=0.031, long=0.098)
    # barrel over a magazine tube; a perforated heat shield; the clamp that ties them together
    done(lathe([(0.206, 0.0128), (0.660, 0.0128)], 0.066, n=16), METAL, bevel=0)
    done(lathe([(0.206, 0.0136), (0.590, 0.0136)], 0.027, n=16), METAL, bevel=0)
    done(lathe([(0.588, 0.0156), (0.612, 0.0156), (0.616, 0.0120)], 0.027, n=16), STEEL, bevel=0.0006, segs=1)    # magazine cap
    done(box(-0.0042, 0.0042, 0.0850, 0.0885, 0.214, 0.650), METAL, bevel=0.0005, segs=1)                    # vent rib along the barrel
    for k in range(9):
        done(box(-0.0022, 0.0022, 0.0775, 0.0855, 0.232 + k * 0.050, 0.244 + k * 0.050), METAL, bevel=0)
    done(bar([(-0.019, 0.010), (0.019, 0.010), (0.022, 0.030), (0.022, 0.064), (0.017, 0.084), (-0.017, 0.084), (-0.022, 0.064), (-0.022, 0.030)], 0.560, 0.578), METAL, bevel=0.0016)
    # the sliding fore-end, ribbed, on its action bars
    ribs = [(0.276, 0.0200), (0.282, 0.0245)]
    for k in range(9):
        f = 0.290 + k * 0.0185
        ribs += [(f, 0.0245), (f + 0.004, 0.0262), (f + 0.010, 0.0262), (f + 0.014, 0.0245)]
    ribs += [(0.462, 0.0245), (0.468, 0.0200)]
    done(lathe(ribs, 0.027, n=20), POLY, bevel=0, part="Pump")
    for sd in (-1, 1):
        done(box(sd * 0.0165 - 0.0015, sd * 0.0165 + 0.0015, 0.034, 0.042, 0.200, 0.286), STEEL, bevel=0.0005, segs=1, part="Pump")
    # the choke: three emitters in a crown
    choke = lathe([(0.640, 0.0128), (0.648, 0.0200), (0.676, 0.0200), (0.682, 0.0170)], 0.066, n=18)
    done(cut(choke, [bore(0.682, 0.030, 0.0145, 0.066)] + [box(-0.0025, 0.0025, 0.04, 0.10, 0.672, 0.69), box(-0.04, 0.04, 0.0635, 0.0685, 0.672, 0.69)]), METAL, bevel=0.0006, segs=1)
    for k in range(3):
        t = math.tau * k / 3 + math.pi / 2
        done(lathe([(0.650, 0.0052), (0.668, 0.0052)], 0.066 + 0.0072 * math.sin(t), r=0.0072 * math.cos(t), n=10), glow, bevel=0)
    # ghost-ring sights
    ring = lathe([(-0.050, 0.0085), (-0.045, 0.0085)], 0.104, n=14)
    done(cut(ring, [lathe([(-0.06, 0.0055), (-0.03, 0.0055)], 0.104, n=12)]), METAL, bevel=0.0005, segs=1)
    done(box(-0.008, 0.008, 0.089, 0.0965, -0.062, -0.034), METAL, bevel=0.0008, segs=1)
    done(plate([(0.636, 0.078), (0.652, 0.078), (0.650, 0.094), (0.640, 0.094)], 0.004), METAL, bevel=0.0005, segs=1)
    for sd in (-1, 1):
        done(plate([(0.630, 0.078), (0.658, 0.078), (0.656, 0.098), (0.648, 0.100), (0.640, 0.092), (0.632, 0.088)], 0.0022, r0=sd * 0.0075), METAL, bevel=0.0005, segs=1)
    # ---- firing: a heavy kick, then the fore-end is racked back and forward and the bolt goes with it
    flash("scatter", (0, 0.066, 0.683), 0.22, 0.070, spikes=6)
    rack = [(0.28, (0, 0, 0)), (0.42, (0, 0, -0.065)), (0.46, (0, 0, -0.065)), (0.58, (0, 0, 0), "in")]
    export("gun_scatter", {
        "fire": (0.78, {
            "Body": {"move": [(0, (0, 0, 0)), (0.05, (0, 0.006, -0.040), "out"), (0.30, (0, 0, -0.004)), (0.42, (0, -0.004, -0.014)), (0.58, (0, 0, 0.004), "in"), (0.72, (0, 0, 0))],
                     "turn": [(0, (0, 0, 0)), (0.07, (12, 1, 0), "out"), (0.30, (1.5, 0, 0)), (0.42, (-1.5, 0, 2.5)), (0.58, (0.6, 0, 0), "in"), (0.72, (0, 0, 0))]},
            "Pump": {"move": rack},
            "Bolt": {"move": [(t, (0, 0, f * 0.9), *e) for t, (_, _, f), *e in rack]},
            "Flash": {"scale": [(0, 1.0), (0.03, 1.2, "lin"), (0.08, 0, "lin")]},
        }),
        "raise": raise_clip(0.22),
    })


# ================================================================== 4. launcher
def launcher():
    glow = GLOW["launcher"]
    U = 0.105                                                     # the tube's axis, above the grip
    # the tube: a muzzle ring at the front, a venturi at the back, open at both ends
    tube = lathe([(-0.524, 0.074), (-0.512, 0.076), (-0.462, 0.053), (-0.430, 0.057), (0.500, 0.057), (0.512, 0.066), (0.574, 0.066), (0.580, 0.062)], U, n=28)
    done(cut(tube, [lathe([(0.470, 0.050), (0.60, 0.050)], U, n=24), lathe([(-0.60, 0.090), (-0.512, 0.066), (-0.462, 0.043), (-0.40, 0.043)], U, n=24)]), METAL, bevel=0.0012, segs=1)
    done(lathe([(-0.360, 0.0590), (-0.354, 0.0602), (0.106, 0.0602), (0.112, 0.0590)], U, n=28), OLIVE, bevel=0)                  # olive sleeve over the middle
    done(lathe([(0.474, 0.0495), (0.500, 0.0495), (0.530, 0.036), (0.548, 0.014), (0.552, 0.004)], U, n=20), glow, bevel=0, part="Charge")   # the charge, seated in the bore
    ORIGINS["Charge"] = (0, U, 0.474)
    done(lathe([(-0.4005, 0.0425), (-0.400, 0.0425)], U, n=20), RUBBER, bevel=0)                                                 # blast seal, deep in the venturi
    for f in (-0.384, -0.150, 0.136, 0.404):                                                                                    # steel bands, each with its clamp bolt
        done(lathe([(f - 0.013, 0.0622), (f + 0.013, 0.0622)], U, n=28), PARK, bevel=0.0010, segs=1)
        done(box(-0.009, 0.009, U - 0.073, U - 0.056, f - 0.009, f + 0.009), PARK, bevel=0.0012, segs=1)
        done(rod((-0.013, U - 0.0665, f), (0.013, U - 0.0665, f), 0.0036, n=8), STEEL, bevel=0)
    done(lathe([(0.430, 0.0592), (0.452, 0.0592)], U, n=28), YELLOW, bevel=0.0006, segs=1)                                                    # warning bands
    done(lathe([(-0.426, 0.0592), (-0.410, 0.0592)], U, n=28), YELLOW, bevel=0.0006, segs=1)
    # fire control: housing, grip, guard and trigger under the middle; a vertical fore grip
    done(plate([(-0.082, 0.004), (0.116, 0.004), (0.124, 0.022), (0.124, 0.056), (-0.090, 0.056), (-0.090, 0.016)], 0.046), METAL, bevel=0.0020)
    pistol_grip(-0.010, 0.004, POLY, width=0.032, long=0.104)
    guard(-0.012, 0.070, 0.004, 0.042, METAL)
    trigger_blade(0.022, 0.004)
    done(plate([(0.040, 0.030), (0.074, 0.030), (0.078, 0.036), (0.040, 0.040)], 0.0035, r0=-0.0245), YELLOW, bevel=0.0008, segs=1)   # safety lever
    done(plate([(0.246, 0.056), (0.304, 0.056), (0.298, 0.030), (0.252, 0.030)], 0.040), METAL, bevel=0.0018)
    done(plate([(0.256, 0.032), (0.294, 0.032), (0.291, -0.020), (0.288, -0.078), (0.262, -0.078), (0.259, -0.020)], 0.034), POLY_OLIVE, bevel=0.0075, segs=3)
    # sight on top, on a rail: body, lit lens, eyecup and an elevation knob
    T = U + 0.100
    done(box(-0.0125, 0.0125, U + 0.055, T - 0.026, 0.130, 0.270), METAL, bevel=0.0014, segs=1)
    body = bar([(-0.020, T - 0.026), (0.020, T - 0.026), (0.026, T - 0.018), (0.026, T + 0.018), (0.020, T + 0.026), (-0.020, T + 0.026), (-0.026, T + 0.018), (-0.026, T - 0.018)], 0.124, 0.276)
    done(cut(body, [bore(0.276, 0.014, 0.0190, T)]), METAL, bevel=0.0016)
    done(lathe([(0.2585, 0.0188), (0.2630, 0.0188)], T, n=18), glow, bevel=0)
    done(lathe([(0.090, 0.0235), (0.108, 0.0215), (0.126, 0.0195)], T, n=16), RUBBER, bevel=0.0010, segs=1)
    done(rod((0, T + 0.026, 0.200), (0, T + 0.042, 0.200), 0.0105, n=14), METAL, bevel=0.0010, segs=1)
    done(rod((0.026, T, 0.200), (0.040, T, 0.200), 0.0095, n=14), METAL, bevel=0.0010, segs=1)
    # shoulder rest, folding front sight, carry handle, and the energy cell cabled to the fire control
    done(plate([(-0.336, 0.054), (-0.204, 0.054), (-0.214, 0.014), (-0.262, -0.022), (-0.312, -0.030), (-0.346, -0.022)], 0.058), POLY_OLIVE, bevel=0.0060, segs=3)
    done(plate([(0.470, 0.158), (0.492, 0.158), (0.490, 0.206), (0.482, 0.212), (0.474, 0.206)], 0.005), METAL, bevel=0.0008, segs=1)
    done(box(-0.012, 0.012, 0.156, 0.166, 0.462, 0.500), METAL, bevel=0.0012, segs=1)
    done(pipe([(0, U + 0.056, -0.132), (0, U + 0.086, -0.112), (0, U + 0.092, -0.080), (0, U + 0.092, 0.036), (0, U + 0.086, 0.068), (0, U + 0.056, 0.088)], 0.0068, n=10), METAL, bevel=0)
    done(lathe([(-0.062, 0.0105), (0.018, 0.0105)], U + 0.092, n=12), RUBBER, bevel=0.0012, segs=1)
    cellbox = bar([(0.052, U - 0.040), (0.080, U - 0.040), (0.086, U - 0.032), (0.086, U + 0.014), (0.080, U + 0.022), (0.052, U + 0.022)], -0.124, 0.084)
    done(cut(cellbox, [box(0.08, 0.1, U - 0.022, U + 0.004, -0.096, 0.056)]), PARK, bevel=0.0016)
    done(box(0.060, 0.0845, U - 0.022, U + 0.004, -0.096, 0.056), glow, bevel=0)
    done(pipe([(0.070, U - 0.010, 0.084), (0.072, U - 0.014, 0.130), (0.064, U - 0.030, 0.180), (0.046, 0.066, 0.212), (0.026, 0.048, 0.236)], 0.0052, n=8), RUBBER, bevel=0)
    # ---- firing: flame out of both ends, a long shove back, and the bore empty until the next charge has grown in it
    flash("launcher", (0, U, 0.580), 0.42, 0.14, spikes=6)
    flash("launcher", (0, U, -0.524), 0.70, 0.19, spikes=6, part="FlashBack", back=True)
    export("gun_launcher", {
        "fire": (2.2, {
            "Body": {"move": [(0, (0, 0, 0)), (0.08, (0, -0.015, -0.070), "out"), (0.50, (0, 0.004, 0.006)), (0.90, (0, 0, 0))],
                     "turn": [(0, (0, 0, 0)), (0.10, (5, 0, -1.5), "out"), (0.50, (-0.8, 0, 0.3)), (0.90, (0, 0, 0))]},
            "Charge": {"scale": [(0, 0), (1.45, 0), (2.10, 1.0)]},
            "Flash": {"scale": [(0, 1.0), (0.05, 1.25, "lin"), (0.14, 0, "lin")]},
            "FlashBack": {"scale": [(0, 1.0), (0.06, 1.3, "lin"), (0.20, 0, "lin")]},
        }),
        "raise": raise_clip(0.26),
    })


# ================================================================== 5. beam cutter
def beam():
    glow = GLOW["beam"]
    U = 0.060                                                     # the beam's axis
    # housing: a machined block with louvres, an inset service panel and a status window each side
    house = plate([(-0.172, 0.006), (0.248, 0.006), (0.262, 0.020), (0.262, 0.102), (0.242, 0.118), (-0.150, 0.118), (-0.178, 0.094)], 0.070)
    cuts = []
    for sd in (-1, 1):
        a, b = sorted((sd * 0.0338, sd * 0.05))
        cuts.append(box(a, b, 0.026, 0.096, 0.024, 0.206))                                                    # service panel recess
        for k in range(5):
            cuts.append(plate([(-0.150 + k * 0.026, 0.030), (-0.138 + k * 0.026, 0.030), (-0.126 + k * 0.026, 0.092), (-0.138 + k * 0.026, 0.092)], 0.02, r0=sd * 0.0345))   # louvres
    done(cut(house, cuts), METAL, bevel=0.0020)
    for sd in (-1, 1):
        panel = box(*sorted((sd * 0.0325, sd * 0.0345)), 0.030, 0.092, 0.028, 0.202)
        done(cut(panel, [box(-0.05, 0.05, 0.052, 0.070, 0.060, 0.170)]), PARK, bevel=0.0006, segs=1)
        done(box(*sorted((sd * 0.0315, sd * 0.0335)), 0.052, 0.070, 0.060, 0.170), glow, bevel=0)
        for f in (0.036, 0.194):
            for u in (0.036, 0.086):
                done(rod((sd * 0.0340, u, f), (sd * 0.0362, u, f), 0.0036, n=8), STEEL, bevel=0)              # panel screws
    done(box(-0.030, 0.030, 0.116, 0.122, -0.150, 0.010), PARK, bevel=0.0008, segs=1)                         # cooling fins on their base
    for k in range(9):
        done(box(-0.028, 0.028, 0.122, 0.144, -0.146 + k * 0.0175, -0.1415 + k * 0.0175), STEEL, bevel=0.0005, segs=1)
    done(pipe([(0, 0.116, 0.040), (0, 0.160, 0.056), (0, 0.176, 0.082), (0, 0.176, 0.190), (0, 0.160, 0.214), (0, 0.116, 0.230)], 0.0078, n=10), METAL, bevel=0)   # carry handle
    done(lathe([(0.092, 0.0125), (0.180, 0.0125)], 0.176, n=14), RUBBER, bevel=0.0014, segs=1)
    # the emitter: a bulkhead, three rails carrying a stack of coils, and a focusing ring with three tines
    done(lathe([(0.262, 0.047), (0.288, 0.047), (0.298, 0.038), (0.304, 0.038)], U, n=24), METAL, bevel=0.0014, segs=1)
    for k in range(3):
        t = math.tau * k / 3 + math.pi / 2
        c, sn = 0.037 * math.cos(t), 0.037 * math.sin(t)
        done(rod((c, U + sn, 0.262), (c, U + sn, 0.676), 0.0062, n=10), STEEL, bevel=0)
        done(plate([(0.700, U + 0.040), (0.756, U + 0.022), (0.762, U + 0.026), (0.704, U + 0.052)], 0.008) if k == 0 else
             rod((0.046 * math.cos(t), U + 0.046 * math.sin(t), 0.700), (0.024 * math.cos(t), U + 0.024 * math.sin(t), 0.760), 0.0048, n=8), STEEL, bevel=0.0008 if k == 0 else 0, segs=1)
    for k in range(6):
        f = 0.330 + k * 0.057
        done(lathe([(f - 0.017, 0.0290), (f - 0.014, 0.0310), (f + 0.014, 0.0310), (f + 0.017, 0.0290)], U, n=20), PARK, bevel=0)
        done(lathe([(f - 0.0055, 0.0322), (f + 0.0055, 0.0322)], U, n=20), glow, bevel=0, part=f"Coil{k}")
        ORIGINS[f"Coil{k}"] = (0, U, f)
    done(lathe([(0.300, 0.0105), (0.676, 0.0105)], U, n=12), STEEL, bevel=0)                                  # the core rod through the coils
    lensring = lathe([(0.668, 0.046), (0.674, 0.051), (0.702, 0.051), (0.710, 0.045)], U, n=24)
    done(cut(lensring, [bore(0.710, 0.020, 0.036, U, n=20)]), METAL, bevel=0.0012, segs=1)
    done(lathe([(0.688, 0.0355), (0.696, 0.0355), (0.701, 0.020)], U, n=20), glow, bevel=0)
    # power pack under the housing, cabled to the back; grips fore and aft; a skeleton stock
    pack = plate([(-0.018, 0.006), (0.200, 0.006), (0.200, -0.100), (0.188, -0.114), (-0.006, -0.120), (-0.018, -0.108)], 0.060)
    done(cut(pack, slots(0.006, 0.030, 6, 0.012, -0.100, -0.012, 0.0285, 0.05) + [box(-0.022, 0.022, -0.090, -0.030, 0.19, 0.22)]), OLIVE, bevel=0.0020)
    done(box(-0.022, 0.022, -0.090, -0.030, 0.190, 0.1985), glow, bevel=0)
    for (r0, r1, rad, mat) in ((0.020, 0.012, 0.0078, RUBBER), (-0.020, -0.012, 0.0058, YELLOW)):
        done(pipe([(r0, -0.060, -0.018), (r0, -0.086, -0.060), (r0 * 1.1, -0.070, -0.130), (r0, -0.010, -0.176), (r1, 0.060, -0.180)], rad, n=8), mat, bevel=0)
        done(lathe([(-0.026, rad + 0.0035), (-0.012, rad + 0.0035)], -0.060, r=r0, n=10), STEEL, bevel=0.0006, segs=1)
    pistol_grip(-0.056, 0.006, POLY, width=0.033, long=0.104)
    guard(-0.060, 0.000, 0.006, 0.040, METAL)
    trigger_blade(-0.030, 0.006)
    done(lathe([(0.350, 0.052), (0.370, 0.052)], U, n=24), METAL, bevel=0.0012, segs=1)                       # clamp ring for the fore grip
    done(plate([(0.342, U - 0.050), (0.378, U - 0.050), (0.375, U - 0.100), (0.372, U - 0.158), (0.348, U - 0.158), (0.345, U - 0.100)], 0.034), POLY, bevel=0.0075, segs=3)
    for sd in (-1, 1):
        done(rod((sd * 0.022, 0.094, -0.170), (sd * 0.022, 0.094, -0.404), 0.0068, n=10), METAL, bevel=0)
    done(rod((0, 0.012, -0.172), (0, -0.012, -0.404), 0.0068, n=10), METAL, bevel=0)
    done(plate([(-0.400, 0.114), (-0.418, 0.108), (-0.424, -0.022), (-0.404, -0.026)], 0.066), RUBBER, bevel=0.0040, segs=2)
    done(box(-0.030, 0.030, 0.086, 0.102, -0.300, -0.284), METAL, bevel=0.0014, segs=1)                       # stock brace
    # ---- firing (a loop, for as long as the beam is on): the whole gun hums, light runs down the coils to the lens, a ball of it burns there
    flash("beam", (0, U, 0.704), 0.16, 0.060, spikes=6)
    L = 0.4
    w = lambda cycles, t, phase=0.0: math.sin(math.tau * cycles * t / L + phase)
    tracks = {
        "Body": {"move": lambda t: (0.0005 * w(9, t), 0.0006 * w(6, t), -0.003 + 0.0010 * w(6, t, 1.0)),
                 "turn": lambda t: (0.25 * w(6, t), 0.20 * w(9, t), 0.30 * w(3, t))},
        "Flash": {"scale": lambda t: 0.85 + 0.15 * w(4, t)},
    }
    for k in range(6):
        tracks[f"Coil{k}"] = {"scale": (lambda t, k=k: (lambda s: (s, s, 1.0))(1.0 + 0.16 * max(0.0, w(2, t, -math.tau * k / 6))))}
    export("gun_beam", {"fire": (L, tracks), "raise": raise_clip(0.24)})


BUILD = {"pistol": pistol, "rifle": rifle, "scatter": scatter, "launcher": launcher, "beam": beam}

if __name__ == "__main__":
    for key, make in BUILD.items():
        if ONLY is None or key in ONLY:
            make()
    print("GUNS DONE")
