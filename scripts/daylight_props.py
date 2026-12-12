"""Pack the four Blender-authored desk finishes into a local daylight preview."""
import json
from pathlib import Path
import struct

import numpy as np
from PIL import Image


def pack_desk(room: Path, approved: Path, dst: Path):
    # Keep the published atlas and GLB read-only. The overlay replaces one
    # colour page and reuses the room's existing batches, positions and parts.
    desk = np.load(room / "desk-finishes.npz")
    data = np.load(room / "geometry.npz")
    baked = np.load(room / "surface-uv.npz")
    objects = json.loads((room / "objects.json").read_text("utf8"))
    owners, faces = data["objects"], data["faces"]
    xyz = data["vertices"][:, [0, 2, 1]].copy()
    xyz[:, 2] *= -1
    uv, pages = baked["uv"], baked["pages"]
    selected = desk["faces"]
    page = 3
    path = dst / f"surface-{page}.webp"
    colours = np.array(Image.open(path).convert("RGB"))
    strip = desk["strip"]
    start = len(colours) - len(strip)
    if colours.shape != (2048,2048,3) or uv[pages == page, :, 1].max() * 2048 > start-16:
        raise ValueError("Desk palette needs a free bottom strip on surface 3")
    colours[start:] = strip

    # The surface packer groups these particular objects by collection or
    # moving part, then atlas page and board flag. Match the published triangles
    # before remapping anything so a different room can't silently pick up ink.
    parts = np.array([o["collections"][0] if o["group"] == "static" else o["group"]
                      for o in objects])[owners]
    target_parts = np.unique(parts[selected])
    raw = (approved / "surfaces.glb").read_bytes()
    length = struct.unpack_from("<I", raw, 12)[0]
    doc = json.loads(raw[20:20+length])
    bin_data = memoryview(raw)[28+length:]
    views = doc["bufferViews"]
    blocks = [bin_data[v["byteOffset"]:v["byteOffset"]+v["byteLength"]] for v in views]
    slots = doc["accessors"]

    def array(index):
        a = slots[index]
        dt = {5126:"<f4",5123:"<u2",5125:"<u4"}[a["componentType"]]
        return np.frombuffer(blocks[a["bufferView"]], dt).reshape(a["count"], -1)

    def replace(index, values):
        a = slots[index]
        blocks[a["bufferView"]] = values.tobytes()
        a["count"] = len(values)
        if "min" in a:
            a.update(min=values.min(axis=0).tolist(), max=values.max(axis=0).tolist())

    batches = {}
    for node_index,node in enumerate(doc["nodes"]):
        tag = node["extras"]
        if tag["part"] not in target_parts or "page" not in tag:
            continue
        # None of the desk batches subscribe to the board light. Daytime
        # sampling noise can still mark a few surfaces in the bake delta.
        if tag["board"]:
            raise ValueError(f"Unexpected lit desk batch {node['name']}")
        key = tag["part"], tag["page"]
        primitive = doc["meshes"][node["mesh"]]["primitives"][0]
        attrs = primitive["attributes"]
        p, t, idx = attrs["POSITION"], attrs["TEXCOORD_0"], primitive["indices"]
        ix = np.flatnonzero((parts == key[0]) & (pages == key[1]))
        fi = array(idx).reshape(-1,3)
        if not np.array_equal(array(p)[fi],xyz[faces[ix]]) or not np.array_equal(array(t)[fi],uv[ix]):
            raise ValueError(f"Desk preview and approved room differ at {key}")
        batches[key] = node_index, p, t, idx

    # Move UVs within the same part. A handheld surface keeps the same
    # animation parent and shadow behaviour after the page change.
    uv[selected] = desk["uv"]
    pages[selected] = page
    for key,(node_index,p,t,idx) in batches.items():
        ix = np.flatnonzero((parts == key[0]) & (pages == key[1]))
        if not len(ix):
            # The original title screen batch is redundant once the handheld
            # shell and LCD share a page. Do not draw its old triangles again.
            doc["scenes"][0]["nodes"].remove(node_index)
            continue
        values = np.concatenate([xyz[faces[ix]], uv[ix]], axis=2).reshape(-1,5)
        vertices, indices = np.unique(values, axis=0, return_inverse=True)
        if len(vertices) > np.iinfo(array(idx).dtype).max:
            raise ValueError(f"Desk vertex index overflow {key}")
        replace(p,vertices[:,:3])
        replace(t,vertices[:,3:])
        replace(idx,indices.ravel().astype(array(idx).dtype))
    if not all((part,page) in batches for part in target_parts):
        raise ValueError("A prop has no matching destination batch")

    payload = bytearray()
    for v, block in zip(views,blocks):
        payload.extend(b"\0" * (-len(payload)%4))
        v.update(byteOffset=len(payload),byteLength=len(block))
        payload.extend(block)
    doc["buffers"][0]["byteLength"] = len(payload)
    header = json.dumps(doc,ensure_ascii=False,separators=(",",":")).encode()
    header += b" " * (-len(header)%4)
    payload.extend(b"\0" * (-len(payload)%4))
    with (dst/"desk-surfaces.glb").open("wb") as f:
        f.write(struct.pack("<4sIII4s", b"glTF",2,28+len(header)+len(payload),len(header),b"JSON"))
        f.write(header)
        f.write(struct.pack("<I4s",len(payload),b"BIN\0"))
        f.write(payload)
    # Avoid another lossy encode of the other objects sharing the page.
    Image.fromarray(colours).save(path,lossless=True,method=4)
