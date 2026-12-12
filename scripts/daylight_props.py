"""Pack the Blender-authored desk and optional pegboards into a daylight preview."""
import json
from pathlib import Path
import struct

import numpy as np
from PIL import Image


def pack_desk(room: Path, approved: Path, dst: Path, *, pegboards=False):
    # Keep the published atlas and GLB read-only. Reuse the room's existing
    # batches, positions and parts, including the handheld animation parent.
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

    def write_batch(key, node_index, p, t, idx, triangles):
        if not len(triangles):
            # The old title screen batch is redundant when it shares a page.
            doc["scenes"][0]["nodes"].remove(node_index)
            return
        vertices, indices = np.unique(triangles.reshape(-1,5),axis=0,return_inverse=True)
        dtype = array(idx).dtype
        if len(vertices) > np.iinfo(dtype).max:
            # The collection wall already uses 32-bit indices on its large
            # mesh. Its vertex count can move with the UV page assignment.
            dtype = np.dtype("<u4")
            slots[idx]["componentType"] = 5125
        replace(p,vertices[:,:3])
        replace(t,vertices[:,3:])
        replace(idx,indices.ravel().astype(dtype))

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
        values = np.concatenate([xyz[faces[ix]], uv[ix]], axis=2)
        write_batch(key,node_index,p,t,idx,values)
    if not all((part,page) in batches for part in target_parts):
        raise ValueError("A prop has no matching destination batch")

    if pegboards:
        with np.load(room/"pegboard-finishes.npz") as board:
            pack_boards(board,doc,array,write_batch,xyz[faces],uv,pages,dst)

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


def pack_boards(board, doc, array, write_batch, tri, uv, pages, dst):
    # Day and night captures may disagree on the board-light mask. Use the
    # published position + UV triplets to extract only the two collections.
    def keys(values):
        return np.ascontiguousarray(values, dtype="<f4").reshape(-1,15).view("V60").ravel()

    selected = board["faces"]
    island = board["uv"]
    atlas = dst/"surface-1.webp"
    image = np.array(Image.open(atlas).convert("RGB"))
    used = pages==1
    used[selected]=False
    occupied = uv[used]*2048
    for i,(x,y,w,h) in enumerate(board["rects"]):
        # Refuse to overwrite unrelated islands if the room layout changes.
        if np.any(((occupied.max(1)>[x-1,y-1]) & (occupied.min(1)<[x+w+1,y+h+1])).all(1)):
            raise ValueError(f"Pegboard finish overlaps another UV island at {x},{y}")
        image[y:y+h,x:x+w]=board[f"patch{i}"]

    source = np.concatenate([tri[selected],uv[selected]],axis=2)
    painted = np.concatenate([tri[selected],island],axis=2)
    count = 0
    placed = False
    for node_index,node in enumerate(doc["nodes"]):
        tag = node["extras"]
        if tag.get("part")!="夜航 · 墙饰与椅面":
            continue
        page = tag["page"]
        primitive = doc["meshes"][node["mesh"]]["primitives"][0]
        attrs = primitive["attributes"]
        p,t,idx = attrs["POSITION"],attrs["TEXCOORD_0"],primitive["indices"]
        original = np.column_stack((array(p),array(t)))[array(idx).reshape(-1,3)]
        match = np.isin(keys(original),keys(source[pages[selected]==page]))
        if not match.any():
            continue
        count += match.sum()
        remaining = original[~match]
        if page==1 and not tag["board"]:
            remaining = np.concatenate([remaining,painted])
            placed = True
        write_batch(node["name"],node_index,p,t,idx,remaining)
    if not placed or count!=len(selected):
        raise ValueError("Pegboard geometry does not match the approved room")
    Image.fromarray(image).save(atlas,lossless=True,method=4)
