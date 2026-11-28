"""Opens the doorway to the starting lab. No Blender needed, only numpy:
  python blender/start_room.py            (run from the scene folder)

The blast doors in assets/models/lab_walls.glb are painted on. For the door on the +X side of the
arena this:
1. removes the slab and the hazard band: the four corners of each are moved to one point, so the
   quad is still in the file but draws nothing;
2. clears the wall's dark backing sheet out of the opening. The backing is one tall strip per wall
   column, floor to gallery, so the four strips behind the door are cut back to start at the
   door's header, and the door's centre-seam quad is moved to become the backing below the sill.
Only corner positions change. The triangle lists are left alone on purpose: meshes in this file
share them (the hazard paint and the backing use the same list), so collapsing a triangle in one
mesh removes a triangle from another. Nothing else in the file moves. Safe to run again.

The room behind the doorway and the two door leaves that take the slab's place are modelled by
blender/lab_room.py. The matching gap in the wall's collision is cut by blender/colliders.py
(DOORWAY there must agree with the numbers here).

Coordinates are metres from the arena centre: x towards the door, y up, z along the wall.
(The wall file is in glTF space, where the +X door is at x = -63.)
"""
import json
import os
import struct
import sys

import numpy as np

ROOT = sys.argv[1] if len(sys.argv) > 1 else "."
WALLS = os.path.join(ROOT, "assets/models/lab_walls.glb")

# the doorway (from blender/lab_walls.py): between the steel jambs, sill to header
DOOR_HALF = 5.92
DOOR_Y0, DOOR_Y1 = 22.4, 31.2


# ================================================================== open the doorway
def open_doorway():
    d = bytearray(open(WALLS, "rb").read())
    jlen = struct.unpack_from("<I", d, 12)[0]
    g = json.loads(d[20:20 + jlen])
    bin0 = 20 + jlen + 8
    CT = {5121: np.uint8, 5123: np.uint16, 5125: np.uint32}
    gone = cut = 0
    sill = False
    for mesh in g["meshes"]:
        if not any(k in mesh["name"] for k in ("PanelDark", "Hazard", "Seam")):
            continue
        for p in mesh["primitives"]:
            a = g["accessors"][p["attributes"]["POSITION"]]; bv = g["bufferViews"][a["bufferView"]]
            poff = bin0 + bv.get("byteOffset", 0) + a.get("byteOffset", 0)
            assert bv.get("byteStride", 12) == 12, "positions are expected to be packed"
            pos = np.frombuffer(d, np.float32, a["count"] * 3, poff).reshape(-1, 3).copy()
            ia = g["accessors"][p["indices"]]; ibv = g["bufferViews"][ia["bufferView"]]
            idx = np.frombuffer(d, CT[ia["componentType"]], ia["count"],
                                bin0 + ibv.get("byteOffset", 0) + ia.get("byteOffset", 0)).reshape(-1, 3).astype(int)
            tri = pos[idx]
            at_door = (tri[:, :, 0] < -62.5) & (np.abs(tri[:, :, 2]) < DOOR_HALF + 0.4)
            inside = (at_door & (tri[:, :, 1] > DOOR_Y0 - 0.05) & (tri[:, :, 1] < DOOR_Y1 + 0.05)).all(1)

            if "Seam" not in mesh["name"]:
                # 1. the painted door: every quad wholly inside the opening
                corners = np.unique(idx[inside])
                assert not (np.isin(idx, corners).any(1) & ~inside).any(), "a door quad shares corners with the wall"
                area = np.linalg.norm(np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]), axis=1)
                gone += int((inside & (area > 1e-6)).sum())
                if len(corners):
                    pos[corners] = pos[corners].mean(0)
            else:
                # 2. the backing strips behind the door: full-height quads, each with its own four
                #    corners. Lift their feet from the walkway to the door's header.
                tall = at_door.all(1) & (tri[:, :, 1].min(1) < DOOR_Y0 - 1) & (tri[:, :, 1].max(1) > DOOR_Y1 + 1)
                strip = np.unique(idx[tall])
                feet = strip[pos[strip, 1] < DOOR_Y0 - 1] if len(strip) else strip
                assert not (np.isin(idx, feet).any(1) & ~tall).any(), "a backing strip shares corners with other triangles"
                # 3. the door's centre seam (a strip a few centimetres either side of z = 0) becomes
                #    one flat sheet of backing below the sill, just behind the wall, as wide as the
                #    four strips
                seam = np.unique(idx[inside & (np.abs(tri[:, :, 2]) < 0.1).all(1)])
                if len(feet) and len(seam) == 4:
                    foot_y, z_edge = float(pos[feet, 1].min()), float(np.abs(pos[strip, 2]).max())
                    low_y, low_z = pos[seam, 1] < (DOOR_Y0 + DOOR_Y1) / 2, pos[seam, 2] < 0
                    pos[seam, 0] = float(a["min"][0])                      # as far back as the backing goes
                    pos[seam, 1] = np.where(low_y, foot_y, DOOR_Y0)
                    pos[seam, 2] = np.where(low_z, -z_edge, z_edge)
                    gone += 2
                    sill = True
                pos[feet, 1] = DOOR_Y1
                cut += len(feet) // 2
            d[poff:poff + pos.size * 4] = pos.astype("<f4").tobytes()
    open(WALLS, "wb").write(d)
    print(f"START lab_walls.glb: {gone} door triangles removed, {cut} backing strips cut back to the header, "
          f"backing below the sill {'added' if sill else 'left as it is'}" + (" (already open)" if gone == 0 and cut == 0 else ""))


if __name__ == "__main__":
    open_doorway()
