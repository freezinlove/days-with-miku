"""Pack the shared performer, published Actions and indexed surface-UV room."""
import json
import shutil
import struct
import sys
from pathlib import Path
import numpy as np
from PIL import Image

art, work, out = map(Path,sys.argv[1:])
room=work/"room"
motion=work/"motion"
out.mkdir(parents=True,exist_ok=True)

def read_glb(file):
    raw=file.read_bytes()
    length=struct.unpack_from("<I",raw,12)[0]
    return json.loads(raw[20:20+length]),raw[28+length:]

def write_glb(file,g,buffer):
    g["buffers"]=[{"byteLength":len(buffer)}]
    header=json.dumps(g,ensure_ascii=False,separators=(",",":")).encode()
    header+=b" "*(-len(header)%4)
    buffer+=b"\0"*(-len(buffer)%4)
    with file.open("wb") as f:
        f.write(struct.pack("<4sII",b"glTF",2,28+len(header)+len(buffer)))
        f.write(struct.pack("<I4s",len(header),b"JSON")+header)
        f.write(struct.pack("<I4s",len(buffer),b"BIN\0")+buffer)

meta=json.loads((motion/"performance.json").read_text("utf8"))
Image.fromarray(np.load(motion/"greeting-cloth.npy")).save(out/"greeting-cloth.png",optimize=True)
meta["keyboard"]=json.loads((room/"keyboard.json").read_text("utf8"))
phone=json.loads((art/"phone-sequence.json").read_text("utf8"))
meta["phone"]={key:phone[key] for key in ("clips","prop","chair","typing","entry","camera","sequence")}
meta.pop("transitions",None)
(out/"performance.json").write_text(json.dumps(meta,ensure_ascii=False,separators=(",",":")),"utf8")
actor,initial=read_glb(motion/"typing.glb")
buffer=bytearray(initial)
nodes={n["name"]:i for i,n in enumerate(actor["nodes"])}
actor["animations"]=[]
def float_accessor(values,kind,time=False):
    data=np.asarray(values,dtype="<f4")
    buffer.extend(b"\0"*(-len(buffer)%4))
    view=len(actor["bufferViews"])
    actor["bufferViews"].append(dict(buffer=0,byteOffset=len(buffer),byteLength=data.nbytes))
    buffer.extend(data.tobytes())
    accessor=dict(bufferView=view,componentType=5126,count=1,type=kind)
    if time:accessor.update(min=data.tolist(),max=data.tolist())
    actor["accessors"].append(accessor)
    return len(actor["accessors"])-1

constant_time=float_accessor([1/30],"SCALAR",time=True)
for key in meta["clips"]:
    g,b=read_glb(motion/(key+".glb"))
    samplers=[];channels=[];accessors={};views={}
    def copy_accessor(i):
        if key=="typing":return i
        if i in accessors:return accessors[i]
        a=g["accessors"][i].copy()
        vi=a["bufferView"]
        if vi not in views:
            view=g["bufferViews"][vi].copy()
            off=view.get("byteOffset",0)
            buffer.extend(b"\0"*(-len(buffer)%4))
            view["byteOffset"]=len(buffer)
            buffer.extend(b[off:off+view["byteLength"]])
            views[vi]=len(actor["bufferViews"]);actor["bufferViews"].append(view)
        a["bufferView"]=views[vi]
        accessors[i]=len(actor["accessors"]);actor["accessors"].append(a)
        return accessors[i]
    for a in g["animations"]:
        for channel in a["channels"]:
            target=channel["target"].copy()
            name=g["nodes"][target["node"]]["name"]
            if key=="phone-reply" and (name not in phone["clips"][key]["mask"] or target["path"]!="rotation"):continue
            target["node"]=nodes[name]
            samp=a["samplers"][channel["sampler"]].copy()
            for what in ("input","output"):samp[what]=copy_accessor(samp[what])
            if target["path"]=="weights":
                source_mesh=g["meshes"][g["nodes"][channel["target"]["node"]]["mesh"]]
                target_mesh=actor["meshes"][actor["nodes"][target["node"]]["mesh"]]
                source_names=source_mesh["extras"]["targetNames"]
                target_names=target_mesh["extras"]["targetNames"]
                if source_names!=target_names:
                    output=actor["accessors"][samp["output"]].copy()
                    view=actor["bufferViews"][output["bufferView"]]
                    off=view.get("byteOffset",0)+output.get("byteOffset",0)
                    old=np.frombuffer(buffer,dtype="<f4",offset=off,count=output["count"]).copy().reshape(-1,len(source_names))
                    weights=np.zeros((len(old),len(target_names)),"<f4")
                    destination={name:i for i,name in enumerate(target_names)}
                    for index,name in enumerate(source_names):
                        if name in destination:
                            weights[:,destination[name]]=old[:,index]
                        elif np.any(np.abs(old[:,index])>1e-6):
                            raise ValueError(f"{key}: cached motion animates missing morph {name}; re-export this clip")
                    buffer.extend(b"\0"*(-len(buffer)%4))
                    output.update(bufferView=len(actor["bufferViews"]),byteOffset=0,count=weights.size)
                    output.pop("min",None);output.pop("max",None)
                    actor["bufferViews"].append(dict(buffer=0,byteOffset=len(buffer),byteLength=weights.nbytes))
                    buffer.extend(weights.tobytes())
                    samp["output"]=len(actor["accessors"]);actor["accessors"].append(output)
            channels.append({"sampler":len(samplers),"target":target})
            samplers.append(samp)
    # A static channel can live solely on a node in a single-clip GLB. When
    # reusing the typing skeleton, preserve that clip's own local transform.
    animated={(c["target"]["node"],c["target"]["path"]) for c in channels}
    for node in g["nodes"] if key not in ("typing","phone-reply") else []:
        index=nodes.get(node["name"])
        if index is None:continue
        for path,default in (("translation",[0,0,0]),("rotation",[0,0,0,1]),("scale",[1,1,1])):
            if (index,path) in animated:continue
            value=np.asarray(node.get(path,default))
            base=actor["nodes"][index].get(path,default)
            if path=="rotation" and np.dot(value,base)<0:value=-value
            if np.allclose(value,base,rtol=0,atol=1e-6):continue
            output=float_accessor(value,"VEC4" if path=="rotation" else "VEC3")
            channels.append(dict(sampler=len(samplers),target=dict(node=index,path=path)))
            samplers.append(dict(input=constant_time,output=output,interpolation="LINEAR"))
    if not channels:raise ValueError("Empty action "+key)
    actor["animations"].append(dict(name=key,samplers=samplers,channels=channels))
write_glb(out/"performer.glb",actor,buffer)

data=np.load(room/"geometry.npz"); baked=np.load(room/"surface-uv.npz")
v=data["vertices"][:,[0,2,1]].copy();v[:,2]*=-1
f,owners=data["faces"],data["objects"]
objs=json.loads((room/"objects.json").read_text("utf8"))
uv,pages=baked["uv"],baked["pages"]
chair_uv=baked["chair_uv"]
g={"asset":{"version":"2.0"},"scene":0,"scenes":[{"nodes":[]}],"nodes":[],"meshes":[],"bufferViews":[],"accessors":[]}
buffer=bytearray()
def add(array,kind,component,bounds=False):
    buffer.extend(b"\0"*(-len(buffer)%4))
    view=len(g["bufferViews"]);g["bufferViews"].append(dict(buffer=0,byteOffset=len(buffer),byteLength=array.nbytes))
    buffer.extend(array.tobytes())
    a=dict(bufferView=view,componentType=component,type=kind,count=len(array))
    if bounds:a.update(min=array.min(axis=0).tolist(),max=array.max(axis=0).tolist())
    g["accessors"].append(a);return len(g["accessors"])-1
zones=[]
for o in objs:
    name=o["name"];collections=o["collections"]
    if "translucent" in o:zone="translucent"
    elif "玻璃 · 整面窗" in name:zone="glass"
    elif name.startswith("CRT · ") and not name.startswith("CRT · 后线"):zone="crt"
    elif o["group"]!="static":zone=o["group"]
    elif collections[0].startswith("城区"):zone=collections[0]
    elif any("天空" in c for c in collections):zone="sky"
    elif any(k in name for k in ("展板","板上","钉在板","入场票","便笺","草图")):zone="board"
    else:zone=collections[0]
    zones.append(zone)
zone=np.array(zones)[owners]
zone[(zone=="seat") & (v[f,1].mean(axis=1)<.39)]="base"
for name in sorted(set(zone)):
    if name in ("keys","sky","glass","translucent") or name.startswith("城区"):continue
    mask=zone==name
    for pg in np.unique(pages[mask]):
        for lit in (False,True):
            ix=np.flatnonzero(mask & (pages==pg) & (baked["board"][owners]==lit))
            if not len(ix):continue
            chair=name in ("seat","back","base")
            attrs=[v[f[ix]],uv[ix]]
            if chair:attrs.append(chair_uv[ix])
            values=np.concatenate(attrs,axis=2).astype("<f4").reshape(-1,7 if chair else 5)
            values,indices=np.unique(values,axis=0,return_inverse=True)
            p=add(np.ascontiguousarray(values[:,:3]),"VEC3",5126,True)
            tex=add(np.ascontiguousarray(values[:,3:5]),"VEC2",5126)
            attributes={"POSITION":p,"TEXCOORD_0":tex}
            if chair:attributes["TEXCOORD_1"]=add(np.ascontiguousarray(values[:,5:7]),"VEC2",5126)
            ind=add(indices.astype("<u2" if len(values)<65536 else "<u4"),"SCALAR",5123 if len(values)<65536 else 5125)
            idx=len(g["nodes"])
            g["scenes"][0]["nodes"].append(idx)
            g["nodes"].append(dict(name=f"{name}_{pg}_{int(lit)}",mesh=idx,extras=dict(part=name,page=int(pg),board=bool(lit))))
            g["meshes"].append(dict(primitives=[dict(attributes=attributes,indices=ind)]))
clear_colors = sorted({tuple(o["translucent"]) for o in objs if "translucent" in o})
if clear_colors:
    g["extensionsUsed"] = ["KHR_materials_unlit"]
    g["materials"] = []
    for color in clear_colors:
        selected = np.array([tuple(o.get("translucent", ())) == color for o in objs])
        positions, indices = np.unique(v[f[selected[owners]]].reshape(-1, 3), axis=0, return_inverse=True)
        material = len(g["materials"])
        g["materials"].append(dict(alphaMode="BLEND", doubleSided=True,
                                  pbrMetallicRoughness=dict(baseColorFactor=list(color)),
                                  extensions={"KHR_materials_unlit": {}}))
        p = add(positions.astype("<f4"), "VEC3", 5126, True)
        small = len(positions) <= 65536
        ind = add(indices.astype("<u2" if small else "<u4"), "SCALAR", 5123 if small else 5125)
        idx = len(g["nodes"])
        g["scenes"][0]["nodes"].append(idx)
        g["nodes"].append(dict(name="Clear display", mesh=idx, extras=dict(part="translucent")))
        g["meshes"].append(dict(primitives=[dict(attributes={"POSITION": p}, indices=ind, material=material)]))
for k in range(6):
    data=np.load(room/f"outside-{k}.npz")
    points=data["v"][:,[0,2,1]].astype("<f4"); points[:,2]*=-1
    p=add(np.ascontiguousarray(points),"VEC3",5126,True)
    tex=add(data["uv"].astype("<f4"),"VEC2",5126)
    indices=add(data["f"].astype("<u2").ravel(),"SCALAR",5123)
    idx=len(g["nodes"]);g["scenes"][0]["nodes"].append(idx)
    g["nodes"].append(dict(name=f"Exterior_{k}",mesh=idx,extras=dict(part="sky",exterior=k)))
    g["meshes"].append(dict(primitives=[dict(attributes={"POSITION":p,"TEXCOORD_0":tex},indices=indices)]))
write_glb(out/"surfaces.glb",g,buffer)
for file in ("radio.json","radio.png","key-print.png"):
    shutil.copyfile(room/file,out/file)
Image.open(room/"keyboard-bare.png").convert("RGB").save(out/"keyboard-bare.webp",quality=97,method=4)
print("Room batches",len(g["nodes"]),"clips",len(actor["animations"]),flush=True)
