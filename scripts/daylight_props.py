"""Pack the Blender-authored daylight finishes into the approved room layout."""
import json
from pathlib import Path
import struct

import numpy as np
from PIL import Image


def daylight_palette(pixels):
    """Finish authored indoor colours in display space, before the lossless pack."""
    # Indigo bounce in shade, peach in sunlight. Preserve the dark inks, paper
    # whites and strong local colours. Never process window or character textures.
    x = pixels.astype(np.float32) / 255
    y = (x @ np.array([.213,.715,.072],np.float32))[...,None]
    mid = 4*y*(1-y)
    cool = np.array([-.044,-.012,.055],np.float32)
    warm = np.array([.048,.024,-.036],np.float32)
    x += mid * (cool + (warm-cool)*y + .105*(x-y))
    return np.rint(np.clip(x*255,0,255)).astype(np.uint8)


def finish_sunset(dst):
    """Bake the evening material ramps into the same texture slots, without a post pass."""
    def palette(block,zone):
        c=block.astype(np.float32)
        r,g,b=np.moveaxis(c,-1,0)
        level=.32*r+.52*g+.16*b
        def ramp(stops):
            samples=np.array([list(bytes.fromhex(k)) for k in stops.split()])
            return np.stack([np.interp(level,[0,45,105,168,223,255],band)
                             for band in samples.T],axis=-1)
        stops={
            "room":"080d1b 211a28 56313e 98534b dc8b64 ffdf93",
            "board":"090f19 211d32 4a3344 855354 c6866f f3c488",
            "desk":"151225 302133 693b46 b66957 ec9e67 ffd78d",
            "key":"0f0d1f 271830 5d3044 9d5356 e58767 ffc383",
            "shadow":"080d1c 171423 342437 673a45 904758 b66c60",
        }
        base=ramp(stops[zone])
        # Keep local dyes in solid colours, especially the turquoise handheld,
        # cobalt glaze and cherry upholstery. Neutral surfaces pick up more bounce.
        chroma=(c-level[:,:,None])*[.58,.61,.46]
        navy=np.clip((b-g-12)/40,0,1)*np.clip((b-r)/33,0,1)
        chroma*=1-.67*navy[:,:,None]
        red=np.clip((r-g-57)/105,0,1)
        chroma+=red[:,:,None]*[15,-6,-1]
        cyan=np.clip((g-r-12)/54,0,1)
        blue=np.clip((b-r-30)/55,0,1)*np.clip((g-r+20)/55,0,1)
        cold=np.maximum(cyan,.4*blue)*(1-.75*navy)
        base+=cold[:,:,None]*np.array([-45,12,26])
        return np.clip(base+chroma,0,255).round().astype(np.uint8)

    for name,zone in (("surface-0","room"),("surface-1","board"),("surface-2","room"),
                      ("surface-3","desk"),("chair-shadow","shadow"),("keyboard-bare","key")):
        path=dst/(name+".webp")
        with Image.open(path) as texture:
            original=np.array(texture.convert("RGB"))
        sheet=np.empty_like(original)
        for row in range(0,len(sheet),128):
            sheet[row:row+128]=palette(original[row:row+128],zone)
        if name=="surface-0":
            # The worktop, floor and walls already have painted sunset gradients.
            # Include their four texels of bleed so mipmaps preserve the edges.
            for x,y,w,h in ((503,9,852,510),(573,1356,208,201),(335,1066,316,276),
                            (663,1066,329,276),(793,1356,196,84)):
                area=np.s_[y-4:y+h+4,x-4:x+w+4]
                sheet[area]=original[area]
        Image.fromarray(sheet).save(path,lossless=True,method=3)


DESK_TOP=(503,9,852,510)


def desk_visibility(lamp,source):
    """Return the lamp contribution and the fraction in cast shadow."""
    from scipy.ndimage import gaussian_filter
    visibility=np.clip(lamp/np.maximum(source,.05),0,1)
    # Keep 35% of the old transition centred on the same visibility. On
    # steep silhouettes allow one texel of antialiasing in the packed atlas.
    guide=gaussian_filter(visibility,.70,mode="nearest")
    width=np.maximum(.47*.35,1.85*np.hypot(*np.gradient(guide)))
    t=np.clip(.5+(guide-.515)/width,0,1)
    coverage=t*t*(3-2*t)
    strength=.98*np.clip((source-.18)/.8,0,1)
    result=np.maximum(0,lamp+strength*source*(coverage-visibility))
    return result,strength*(1-coverage)


def finish_night(dst,room):
    """Combine indirect colour and linear Cycles irradiance in existing charts."""
    from scipy.ndimage import gaussian_filter
    energy=np.load(room/"night-irradiance.npy")
    direct_lamp=np.load(room/"night-direct.npy")
    def light_chart(sheet,box,reflectance,gain,origin=None,*,table=False):
        x,y,w,h=box
        sx,sy=origin or (x,y)
        field=gaussian_filter(energy[sy:sy+h,sx:sx+w],(.87,.87,0),mode="nearest")
        if table:
            # Compress only the penumbra. Preserve the lamp's falloff and
            # bounced colour inside the shadow and outside the direct beam.
            source=gaussian_filter(direct_lamp[sy:sy+h,sx:sx+w],.85,mode="nearest")
            lamp=gaussian_filter(energy[sy:sy+h,sx:sx+w,0],.48,mode="nearest")
            field[:,:,0],shadow=desk_visibility(lamp,source)
        # R tracks the desk disk, G the long wall light. Their source colours
        # are applied to irradiance, never interpolated into display RGB.
        direct=field @ np.array([[1.,.85,.52],[1.,.735,.29]],np.float32)
        pixels=sheet[y:y+h,x:x+w].astype(np.float32)/255
        ambient=np.where(pixels<=.04045,pixels/12.92,((pixels+.055)/1.055)**2.4)
        if table:
            # A cool bounce in the umbra only. Keep the ambient luminance
            # and let the warm light fade naturally outside the beam.
            luma=np.array([.2126,.7152,.0722],np.float32)
            cool=np.array([.70,.77,1.52],np.float32)
            cool/=cool @ luma
            ambient+=.30*shadow[:,:,None]*((ambient @ luma)[:,:,None]*cool-ambient)
        signal=ambient+direct*reflectance*gain
        # Soft shoulder for papers and other high-albedo materials.
        over=np.maximum(0,signal-.71)
        signal=np.minimum(.71,signal)+.29*over/(.29+over)
        encoded=np.where(signal<.0031308,12.92*signal,1.055*signal**(1/2.4)-.055)
        sheet[y:y+h,x:x+w]=(255*encoded).round().astype(np.uint8)

    def tint(p,region):
        a=p.astype(np.float32)
        r,g,b=np.moveaxis(a,-1,0)
        y=.24*r+.57*g+.19*b
        tones={
            "room":"030b14 081325 122238 243c53 425c73 878688",
            "paper":"080d19 101727 202333 3b343e 56505b 897664",
            "plush":"050b19 0d1426 15263a 2d4257 595b6b a47c74",
            "desk":"070d1b 0f172a 242339 484052 967456 e1c37e",
            "keyboard":"050e19 0b1422 112333 213649 425f70 78909a",
            "shade":"03070f 070f1d 101927 1b293a 374159 596075",
        }
        lookup=np.array([list(bytes.fromhex(s)) for s in tones[region].split()])
        ramp=np.stack([np.interp(y,[0,46,100,160,216,255],c) for c in lookup.T],axis=2)
        chroma=a-y[:,:,None]
        cyan=np.clip((g-r-14)/55,0,1)
        blue=np.clip((b-r-30)/80,0,1)
        cool=np.maximum(cyan,blue)[:,:,None]
        red=np.clip((r-g-50)/100,0,1)
        accent=np.stack([.19*r,-.06*g,-.04*b],axis=2)*red[:,:,None]
        ink=ramp+.28*chroma+accent
        # Enamel, turquoise cloth and the cyan paint keep their own hues in shade.
        reflected=a*[.28,.39,.50]+[1,3,9]
        ink+=cool*(reflected-ink)
        # Lift indoor midtones without washing out the low end or the lamps.
        level=ink @ [.24,.57,.19]
        lift=np.clip((level-17)/33,0,1)*np.clip((180-level)/70,0,1)
        ink+=lift[:,:,None]*[4.5,4.,4.]
        return np.clip(ink,0,255).round().astype(np.uint8)

    for name,tag in (("surface-0","room"),("surface-1","plush"),("surface-3","desk"),
                     ("chair-shadow","shade"),("keyboard-bare","keyboard")):
        path=dst/(name+".webp")
        with Image.open(path) as texture:
            original=np.array(texture.convert("RGB"))
        sheet=original.copy()
        if tag in ("room","plush"):
            source="room-finishes.npz" if tag=="room" else "pegboard-finishes.npz"
            with np.load(room/source) as bake:
                rects=bake["rects"]
        elif tag=="desk":
            rects=[(0,1920,2048,128)]
        else:
            rects=[(0,0,sheet.shape[1],len(sheet))]
        for x,y,w,h in rects:
            area=np.s_[y:y+h,x:x+w]
            sheet[area]=tint(original[area],tag)
        if tag=="room":
            # Keep the low ambient wood grain, wall and floor colours.
            for x,y,w,h in ((503,9,852,510),(573,1356,208,201),(335,1066,316,276),
                            (663,1066,329,276),(793,1356,196,84)):
                area=np.s_[y-4:y+h+4,x-4:x+w+4]
                sheet[area]=original[area]
            for x,y,w,h in ((604,1573,1056,420),(1366,9,218,506),(486,810,349,233)):
                area=np.s_[y:y+h,x:x+w]
                sheet[area]=tint(original[area],"paper")
            for box,albedo,gain in (
                (DESK_TOP,[.96,.88,.63],.039),           # wood
                ((573,1356,208,201),[.46,.38,.41],.07),  # floor
                ((335,1066,316,276),[.93,.98,.8],.15),   # side wall
                ((663,1066,329,276),[1.,.95,.71],.16),   # return wall
                ((793,1356,196,84),[.57,.57,.55],.43),   # cabinet top
                ((335,1356,227,198),[.40,.45,.6],.18),
                ((793,1454,196,99),[.40,.45,.6],.18),
                ((11,10,470,504),[.35,.19,.21],.19),    # felt
            ):
                light_chart(sheet,box,albedo,gain,table=box==DESK_TOP)
            # Printed receivers use their local pigment for the diffuse term.
            for x,y,w,h in ((486,537,602,262),(847,810,316,190),(486,810,349,233),
                            (1100,537,196,259),(612,1582,565,389),(1188,1582,228,264),
                            (1188,1857,228,112),(1430,1912,218,68),(1430,1582,218,320),
                            (1174,810,163,174),(1174,995,91,54),(1277,995,55,54)):
                paint=(original[y:y+h,x:x+w].astype(np.float32)/255)**1.65
                light_chart(sheet,(x,y,w,h),paint,.172 if y>=1500 else .124,table=y<1500)
        elif tag=="plush":
            for i,(x,y,w,h) in enumerate(rects[:2]):
                sheet[y:y+h,x:x+w]=original[y:y+h,x:x+w]
                paint=original[y:y+h,x:x+w].astype(np.float32)/255
                light_chart(sheet,(x,y,w,h),paint,.68,(2048,512*i))
            # The sign letters and pictograms have their own low luminance.
            # The figure, plush faces and illustrated cards remain diffuse.
            with np.load(room/"pegboard-finishes.npz") as board:
                for x,y in board["signs"]:
                    sheet[y:y+16,x:x+64]=np.rint(original[y:y+16,x:x+64]*.86)
        Image.fromarray(sheet).save(path,lossless=True,method=3)


def active_blocks(doc, blocks):
    """Reindex this flat, single-scene GLB without the retired UV batches."""
    if len(doc["scenes"])!=1 or any("children" in n for n in doc["nodes"]):
        raise ValueError("Unexpected room hierarchy")
    roots=doc["scenes"][0]["nodes"]
    doc["nodes"]=[doc["nodes"][i] for i in roots]
    doc["scenes"][0]["nodes"]=list(range(len(roots)))
    doc["meshes"]=[doc["meshes"][n["mesh"]] for n in doc["nodes"]]
    accessors=[]
    active=[]
    for i,node in enumerate(doc["nodes"]):
        node["mesh"]=i
        for prim in doc["meshes"][i]["primitives"]:
            attrs=prim["attributes"]
            for owner,key in [(prim,"indices"),*((attrs,k) for k in attrs)]:
                a=doc["accessors"][owner[key]].copy()
                active.append(a["bufferView"])
                a["bufferView"]=owner[key]=len(accessors)
                accessors.append(a)
    doc["accessors"]=accessors
    doc["bufferViews"]=[doc["bufferViews"][i].copy() for i in active]
    return [blocks[i] for i in active]


def pack_desk(room: Path, approved: Path, dst: Path, *, pegboards=False, interior=False, final_grade=False):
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
    finish = daylight_palette if final_grade else np.asarray
    colours[start:] = finish(strip)

    # The surface packer groups these particular objects by collection or
    # moving part, then atlas page and board flag. Match the published triangles
    # before remapping anything so a different room can't silently pick up ink.
    parts = np.array(["crt" if obj["name"].startswith("CRT · ") and not obj["name"].startswith("CRT · 后线")
                      else obj["collections"][0] if obj["group"] == "static" else obj["group"]
                      for obj in objects])[owners]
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

    def write_batch(key, node_index, p, t, idx, triangles, shadow=None):
        if not len(triangles):
            # The old title screen batch is redundant when it shares a page.
            doc["scenes"][0]["nodes"].remove(node_index)
            return
        channels = 7 if shadow is not None else 5
        vertices, indices = np.unique(triangles.reshape(-1,channels),axis=0,return_inverse=True)
        dtype = array(idx).dtype
        if len(vertices) > np.iinfo(dtype).max:
            # The collection wall already uses 32-bit indices on its large
            # mesh. Its vertex count can move with the UV page assignment.
            dtype = np.dtype("<u4")
            slots[idx]["componentType"] = 5125
        replace(p,vertices[:,:3])
        replace(t,vertices[:,3:5])
        if shadow is not None:
            replace(shadow,vertices[:,5:])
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
            pack_boards(board,doc,array,write_batch,xyz[faces],uv,pages,dst,finish)
    if interior:
        with np.load(room/"room-finishes.npz") as art:
            pack_interior(art,doc,array,write_batch,xyz[faces],uv,pages,dst,finish)

    if final_grade:
        blocks=active_blocks(doc,blocks)
        views=doc["bufferViews"]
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


def pack_boards(board, doc, array, write_batch, tri, uv, pages, dst, finish):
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
        image[y:y+h,x:x+w]=finish(board[f"patch{i}"])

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


def pack_interior(art, doc, array, write_batch, tri, uv, pages, dst, finish):
    """Use the existing colour sheet and chair shadow sampler, including while reclining."""
    selected=art["faces"]
    original=tri[selected]
    old_uv=uv[selected]
    page=pages[selected]
    new_uv,shadow=art["uv"],art["shadow_uv"]
    chair=art["chair"]
    used=pages==0
    used[selected]=False
    occupied=uv[used]*2048
    atlas=dst/"surface-0.webp"
    image=np.array(Image.open(atlas).convert("RGB"))
    for i,(x,y,w,h) in enumerate(art["rects"]):
        if np.any(((occupied.max(1)>[x-1,y-1]) & (occupied.min(1)<[x+w+1,y+h+1])).all(1)):
            raise ValueError(f"Interior finish overlaps another UV island at {x},{y}")
        image[y:y+h,x:x+w]=finish(art[f"patch{i}"])

    # The base and seat share a Blender object. Preserve that split and the
    # face order of each moving node, including its separate shadow coordinates.
    zone=np.where(chair==2,"back",np.where(original[:,:,1].mean(1)<.39,"base","seat"))
    moving=chair!=0
    # Keep the tabletop in its existing local batch so it can be culled
    # independently of the far wall and keep using 16-bit indices.
    desktop=art["desktop"] if "desktop" in art else np.zeros_like(chair)
    wall="游戏墙 · 双板、挂件及墙面"
    groups={wall:~moving & (desktop==0)}
    cabinet=None
    if "cabinet_remove" in art:
        remove=art["cabinet_remove"]
        if not remove.any() or np.any(remove & ~groups[wall]):
            raise ValueError("Replacement cabinet must be in the static wall batch")
        groups[wall] &= ~remove
        xyz=art["cabinet_xyz"][:,:,[0,2,1]].copy()
        xyz[:,:,2]*=-1
        cabinet=np.concatenate([xyz,art["cabinet_uv"]],axis=2)
        if not np.isfinite(cabinet).all() or not 0<len(cabinet)<=remove.sum():
            raise ValueError("Invalid or over-budget window cabinet")
    if desktop.any():
        groups["动态阴影 · 桌上遮挡物"]=desktop==1
        groups["ProArt · 27 英寸平面显示器"]=desktop==2
    if np.any((desktop>2)|(moving & (desktop!=0))):
        raise ValueError("Invalid daylight room group")
    def keys(values):
        return np.ascontiguousarray(values,dtype="<f4").reshape(-1,15).view("V60").ravel()
    source=np.concatenate([original,old_uv],axis=2)
    source_keys={pg:keys(source[(page==pg)&~moving]) for pg in np.unique(page)}
    placed=set()
    count=0
    for i in doc["scenes"][0]["nodes"].copy():
        node=doc["nodes"][i]
        tag=node["extras"]
        part,pg=tag["part"],tag.get("page")
        if pg is None or pg not in source_keys:
            continue
        prim=doc["meshes"][node["mesh"]]["primitives"][0]
        attrs=prim["attributes"]
        p,t,idx=attrs["POSITION"],attrs["TEXCOORD_0"],prim["indices"]
        current=np.column_stack((array(p),array(t)))[array(idx).reshape(-1,3)]
        if part in ("back","seat","base"):
            take=moving & (page==pg) & (zone==part)
            if not np.array_equal(current,source[take]):
                raise ValueError(f"Chair layout changed: {node['name']}")
            updated=np.concatenate([original[take],new_uv[take],shadow[take]],axis=2)
            write_batch(part,i,p,t,idx,updated,attrs["TEXCOORD_1"])
            tag["page"]=0
            if part=="back":
                tag["daylightCushion"]=True
            count+=len(updated)
            continue
        match=np.isin(keys(current),source_keys[pg])
        destination=part in groups and pg==0 and not tag["board"]
        if not match.any() and not destination:
            continue
        count+=int(match.sum())
        remaining=current[~match]
        if destination:
            take=groups[part]
            static=np.concatenate([original[take],new_uv[take]],axis=2)
            if part==wall and cabinet is not None:
                static=np.concatenate([static,cabinet])
            remaining=np.concatenate([remaining,static])
            placed.add(part)
        write_batch(part,i,p,t,idx,remaining)
    if placed!=groups.keys() or count!=len(selected):
        raise ValueError(f"Unexpected room layout: matched {count}/{len(selected)}")
    Image.fromarray(image).save(atlas,lossless=True,method=4)
    Image.fromarray(finish(art["shadows"])).save(dst/"chair-shadow.webp",lossless=True,method=4)
