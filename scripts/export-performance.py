"""Sample the published, slotted Actions against the shared typing rig in Goo Blender."""
from pathlib import Path
import json
import sys
import math
import bpy
import numpy as np
from mathutils import Euler, Matrix, Quaternion, Vector

art, out = [Path(p).resolve() for p in sys.argv[sys.argv.index("--") + 1:]]
out.mkdir(parents=True, exist_ok=True)
library = json.loads((art / "library.lock.json").read_text("utf8"))
sequence = json.loads((art / "phone-sequence.json").read_text("utf8"))
cameras = ["phone-camera-in", "phone-camera-out", "camera-crt", "camera-achievements"]
clips = ["typing", *(Path(p).stem for p in library if p.startswith("actions/") and not p.startswith("actions/touch-") and
         Path(p).stem not in {*cameras, "typing", "message-bubble", "fufu-idle"})]
basis = Matrix.Rotation(-1.5707963267948966, 4, "X")


def load_action(name):
    path = f"actions/{name}.blend"
    title = library[path]["action"]
    with bpy.data.libraries.load(str(art / path)) as (_, data):
        data.actions = [title]
    return data.actions[0]


def bags(action):
    return action.layers[0].strips[0].channelbags


def hair_weights(action, length):
    encoded = action.get("发束权重曲线")
    if not encoded: return []
    points = json.loads(encoded)
    def cubic(a,b,c,d,t):
        s=1-t
        return s*s*s*a+3*s*s*t*b+3*s*t*t*c+t*t*t*d
    values=[]
    for frame in range(1,length+1):
        if frame<=points[0]["point"][0]:values.append(points[0]["point"][1]);continue
        if frame>=points[-1]["point"][0]:values.append(points[-1]["point"][1]);continue
        a,b=next((a,b) for a,b in zip(points,points[1:]) if a["point"][0]<=frame<=b["point"][0])
        xy=[a["point"],a["right"],b["left"],b["point"]]
        lo,hi=0.,1.
        for _ in range(20):
            mid=(lo+hi)*.5
            if cubic(*(p[0] for p in xy),mid)<frame:lo=mid
            else:hi=mid
        values.append(cubic(*(p[1] for p in xy),(lo+hi)*.5))
    return values


def transforms(bag, count, camera=False):
    curves = {(c.data_path, c.array_index): c for c in bag.fcurves}
    def vector(name, initial, frame):
        return [curves[name, i].evaluate(frame) if (name, i) in curves else x for i, x in enumerate(initial)]
    result = []
    for frame in range(1, count + 1):
        pos = Vector(vector("location", (0, 0, 0), frame))
        quat = Quaternion(vector("rotation_quaternion", (1, 0, 0, 0), frame)).normalized()
        if ("rotation_euler", 0) in curves:
            quat = Euler(vector("rotation_euler", (0, 0, 0), frame)).to_quaternion()
        mat = basis @ Matrix.LocRotScale(pos, quat, None)
        if not camera:
            mat = mat @ basis.transposed()
        p, q, _ = mat.decompose()
        result.append([*p, q.x, q.y, q.z, q.w])
    return result


scene = bpy.context.scene
rig = scene.objects["Miku_V4_arm"]
actor = scene.objects["Miku_V4_mesh"]
caps = scene.objects["键帽组"]
letters = scene.objects["键帽 · 移印字母"]
gaze = scene.objects["视线目标 · 屏幕内的文字"]
typing = rig.animation_data.action
actions = {key: typing if key == "typing" else load_action(key) for key in clips}
messages = {name:json.loads(a["分层时序"].as_string()) for name,a in actions.items() if "分层时序" in a}
keys = actor.data.shape_keys
def coordinates(key):
    result=np.empty((len(key.data),3),np.float32)
    key.data.foreach_get("co",result.ravel())
    return result

# The chin-rest packet supplies these two corrective keys for older shared rigs.
if "托腮 · 左颊承重" not in keys.key_blocks:
    rest=coordinates(keys.reference_key)
    def ease(x):
        t=np.clip(x,0,1)
        return t*t*(3-2*t)
    skin=np.zeros(len(rest))
    for face in actor.data.polygons:
        if actor.material_slots[face.material_index].name=="face":skin[list(face.vertices)]=1
    weight=skin*np.exp(-1.8*np.sum(((rest-[.055,-.108,1.464])/[.023,.023,.020])**2,axis=1))*ease((rest[:,2]-1.445)/.011)
    for label,delta in (("托腮 · 左颊承重",weight[:,None]*[.0013,-.0006,.0028]),
                        ("托腮 · 左嘴角",ease((rest[:,0]+.006)/.024)[:,None]*(coordinates(keys.key_blocks["にやり2"])-rest))):
        if label not in keys.key_blocks:
            key=actor.shape_key_add(name=label,from_mix=False)
            key.data.foreach_set("co",np.ascontiguousarray(rest+delta,np.float32).ravel())

greeting=actions["startup-greeting"]
cloth=greeting["衣料配套"].all_objects
lookup=cloth["启动问候 · 衣料顶点对应表"].data.attributes["问候衣料截面索引"]
indices=np.empty(len(lookup.data),np.int32)
lookup.data.foreach_get("value",indices)
assert len(indices)==len(actor.data.vertices)
attr=actor.data.attributes.new("_greeting","FLOAT","POINT")
for i in np.flatnonzero(indices):
    attr.data[int(i)].value=float(indices[i])
assert attr.data[int(np.argmax(indices))].value==indices.max()
samples=np.stack([coordinates(key)[:,[0,2,1]] for key in cloth["问候衣料 · 内嵌摆动与接触"].data.shape_keys.key_blocks])
samples[:,:,2]*=-1
samples*=actor.matrix_world.to_scale().x
scale=np.maximum(np.max(abs(samples),axis=(0,1)),1e-6)
np.save(out/"greeting-cloth.npy",np.rint(samples/scale*127+128).astype(np.uint8))
owners = {"OBMiku_V4_arm": rig, "KEKey.004": keys, "KEKey": caps.data.shape_keys,
          "KEKey.002": letters.data.shape_keys, "OB视线目标 · 屏幕内的文字": gaze}
# Isolate the actor and its constraint targets. Room geometry must not be evaluated per pose.
performance = bpy.data.scenes.new("Performance")
bpy.context.window.scene = performance
performance.render.fps = 30
for obj in (rig.parent, rig, actor, caps, letters, gaze):
    performance.collection.objects.link(obj)
face_actions=set(actions.values())
for name,plan in messages.items():
    table=actions[name]["分层时序"]
    face_actions.update(table[r["action"]] for r in plan["轨道"] if r["action"]!="主动作")
paths = {fc.data_path for action in face_actions for bag in bags(action)
         if bag.slot.identifier == "KEKey.004" for fc in bag.fcurves
         if any(abs(p.co.y)>1e-6 for p in fc.keyframe_points)}
paths.add(keys.key_blocks["はぅ"].path_from_id("value"))
if keys.animation_data:
    paths.update(fc.data_path for fc in keys.animation_data.drivers)
for k in list(keys.key_blocks)[1:][::-1]:
    if k.path_from_id("value") not in paths and abs(k.value) < 0.00001:
        actor.shape_key_remove(k)
for mat in actor.data.materials:
    mat.node_tree.nodes.clear()
    output = mat.node_tree.nodes.new("ShaderNodeOutputMaterial")
    base = mat.node_tree.nodes.new("ShaderNodeBsdfPrincipled")
    mat.node_tree.links.new(base.outputs[0], output.inputs["Surface"])
for owner in owners.values():
    ad = owner.animation_data_create()
    ad.use_nla = False
    ad.action = None
performance.frame_set(1)
bpy.ops.object.select_all(action="DESELECT")
for obj in (rig, actor, caps, letters):
    obj.hide_set(False)
    obj.select_set(True)
bpy.context.view_layer.objects.active = rig
meta = {"cameras": {}, "clips": {}, "phone": {key: sequence[key] for key in
        ("clips", "prop", "chair", "typing", "entry", "camera", "sequence")}}
time_curve=greeting.layers[0].strips[0].channelbag(greeting.slots["KEKey.001"]).fcurves[0]
weight_curve=next(fc for fc in greeting.layers[0].strips[0].channelbag(greeting.slots["OBMiku_V4_mesh"]).fcurves if "接触烘焙" in fc.data_path)
meta["cloth"]={"scale":scale.tolist(),"frames":[[time_curve.evaluate(f)/10,weight_curve.evaluate(f)]
    for f in range(1,1+int(greeting.frame_range.y))]}

def nla(owner, action, slot, start=1):
    ad=owner.animation_data_create()
    ad.use_nla=True
    track=ad.nla_tracks.new(prev=ad.nla_tracks[-1]) if ad.nla_tracks else ad.nla_tracks.new()
    strip=track.strips.new(action.name,int(math.floor(start)),action)
    strip.action_slot=action.slots[slot]
    strip.frame_start=start
    strip.extrapolation='NOTHING'
    return strip

def bind_message(name,action):
    plan=messages[name]
    table=action["分层时序"]
    base=actions[{"idle-message":"seated-idle","handheld-message":"handheld-play","sleep-message":"sleep-breathing"}[name]]
    bindings=dict(owners)
    props={}
    for row in plan["轨道"]:
        slot=row["slot"]
        if slot not in bindings:
            obj=bpy.data.objects.new(slot[2:],None)
            performance.collection.objects.link(obj)
            obj.rotation_mode='QUATERNION'
            bindings[slot]=props[slot[2:]]=obj
    end=math.ceil(max(r["end"] for r in plan["轨道"]))+1
    for bag in bags(base):
        slot=bag.slot.identifier
        if slot in bindings:
            strip=nla(bindings[slot],base,slot)
            strip.action_frame_end=1+plan["原循环身体续播至"]
            if slot=="OBMiku_V4_arm" and "原循环身体起始相位" in plan:
                # The reaching pose was authored at this sway phase. Keep the
                # accessory and finger tracks on their own published clocks.
                chain=set()
                for tip in ("左手首","右手首","頭"):
                    bone=rig.pose.bones[tip]
                    chain.update(b.path_from_id() for b in [bone,*bone.parent_recursive])
                reach=bpy.data.actions.new("闲坐来信 · 起手参考相位")
                reach_slot=reach.slots.new("OBJECT",rig.name)
                curves=reach.layers.new("起手").strips.new(type="KEYFRAME").channelbag(reach_slot,ensure=True).fcurves
                for fc in bag.fcurves:
                    if fc.data_path.rsplit(".",1)[0] in chain:curves.new_from_fcurve(fc)
                reach_strip=nla(rig,reach,slot)
                phase=plan["原循环身体起始相位"]
                reach_strip.action_frame_end=phase+plan["原循环身体续播至"]
                reach_strip.action_frame_start=phase
    for bag in bags(typing):
        slot=bag.slot.identifier
        if slot in bindings:
            s=nla(bindings[slot],typing,slot,1+plan["接入打字"])
            s.action_frame_start=plan["打字循环起始相位"]
            s.blend_in=plan["打字身体混入帧数"]
    for r in sorted(plan["轨道"],key=lambda r:r["order"]):
        a=action if r["action"]=="主动作" else table[r["action"]]
        s=nla(bindings[r["slot"]],a,r["slot"],1+r["start"])
        s.action_frame_start,s.action_frame_end=r["clip"]
        s.frame_start,s.frame_end=1+r["start"],1+r["end"]
        s.blend_type,s.extrapolation=r["blend"],r["extends"]
        s.blend_in,s.blend_out=r["blend_in"],r["blend_out"]
        if r["animated_weight"]:
            s.use_animated_influence=True
            for c in r["curves"]:
                fc=next(fc for fc in s.fcurves if fc.data_path==c["path"])
                fc.keyframe_points.clear()
                for xy,interp,lt,lh,rt,rh in c["points"]:
                    p=fc.keyframe_points.insert(1+xy[0],xy[1],options={'FAST'})
                    p.interpolation=interp;p.handle_left_type=lt;p.handle_right_type=rt
                    p.handle_left=(1+lh[0],lh[1]);p.handle_right=(1+rh[0],rh[1])
                fc.update()
    tracks={p:[] for p in props}
    # After a reaction strip releases a prop, it returns to the published room
    # transform (the handheld is docked, not at the scene origin).
    prop_ends={p:1+max(r["end"] for r in plan["轨道"] if r["slot"]=="OB"+p) for p in props}
    docked={b.slot.identifier[2:]:transforms(b,1)[0] for b in bags(actions["handheld-pickup"])
            if b.slot.identifier[2:] in props}
    for frame in range(1,end+1):
        performance.frame_set(frame)
        for p,obj in props.items():
            pos,q,_=(basis @ obj.matrix_world @ basis.transposed()).decompose()
            tracks[p].append(docked[p] if frame>prop_ends[p] else [*pos,q.x,q.y,q.z,q.w])
    return end,tracks,props

for name in cameras:
    action = load_action(name)
    bag = bags(action)[0]
    length = int(action.frame_range.y)
    poses = transforms(bag, length, True)
    light = next((c for c in bag.fcurves if "展板灯亮度" in c.data_path), None)
    meta["cameras"][name] = {"poses": poses, "light": [light.evaluate(i+1) for i in range(length)] if light else []}
rest_objects = {owner:owner.matrix_basis.copy() for owner in (rig,gaze)}
for name, action in actions.items():
    length = int(action.frame_range.y)
    tracks = {}
    for owner in owners.values():
        owner.animation_data.action = None
    for owner, transform in rest_objects.items():
        owner.matrix_basis = transform
    for bone in rig.pose.bones:
        bone.matrix_basis = Matrix.Identity(4)
    for owner in (keys, caps.data.shape_keys, letters.data.shape_keys):
        for k in list(owner.key_blocks)[1:]:
            k.value = 0
    prop_owners={}
    for bag in ([] if name in messages else bags(action)):
        key = bag.slot.identifier
        if key in owners:
            ad = owners[key].animation_data
            ad.action = action
            ad.action_slot = bag.slot
        elif name=="recline-and-yawn" and key=="OB靠背软垫 · 随呼吸受压":
            tracks["哈欠 · 靠背变换"]=transforms(bag,length)
        elif key.startswith(("OB掌机演出","OB椅背 · 后靠铰轴","OB手机 · 握持根节点")):
            tracks[key[2:]] = transforms(bag, length)
    if name in messages:length,tracks,prop_owners=bind_message(name,action)
    # Phone Actions publish the hair as a separate replacement track.
    accessory = action.get("独立发束轨道")
    if isinstance(accessory, bpy.types.Action):
        ad = rig.animation_data
        ad.use_nla = True
        ad.action = None
        for a in (action, accessory):
            track = ad.nla_tracks.new(prev=ad.nla_tracks[-1]) if ad.nla_tracks else ad.nla_tracks.new()
            strip = track.strips.new(a.name, 1, a)
            strip.action_slot = next(s for s in a.slots if s.identifier == "OBMiku_V4_arm")
            strip.extrapolation = 'HOLD'
    last=max(length,int(accessory.frame_range.y)) if isinstance(accessory,bpy.types.Action) else length
    meta["clips"][name] = {"frames": length, "accessoryFrames":last,"hairWeights":hair_weights(action,last),
                          "period": int(action.get("循环周期帧数", 0)), "props": tracks}
    for source, field in (("接入阅读帧","readingFrame"),("手机推镜帧","cameraFrame"),("目标循环交接相位","targetPhase")):
        if source in action:
            meta["clips"][name][field] = int(action[source])
    if name in ("startup-greeting", "seated-greeting") and "targetPhase" not in meta["clips"][name]:
        raise ValueError("启动问候需要在 Action 上标明目标循环交接相位")
    if name in messages:
        plan=messages[name]
        if "原循环身体起始相位" in plan:
            meta["clips"][name]["referencePhase"]=plan["原循环身体起始相位"]
        meta["clips"][name]["typingHandoff"]={"start":plan["接入打字"],"phase":plan["打字循环起始相位"]}
        if name=="handheld-message":
            dock=next(r for r in plan["轨道"] if r["slot"]=="OB掌机演出 · 双屏机身")
            meta["clips"][name]["releasePlay"]=[1+dock["start"],1+plan["原循环身体续播至"]]
    if (out / (name + ".glb")).is_file():
        print("Reusing sampled clip", name, flush=True)
    else:
        performance.frame_start, performance.frame_end = 1, last
        performance.frame_set(1)
        print("SAMPLING", name, length, flush=True)
        bpy.ops.export_scene.gltf(filepath=str(out / (name+".glb")), use_selection=True,
            use_active_scene=True, export_animation_mode="SCENE", export_frame_range=True,
            export_force_sampling=True, export_frame_step=1, export_def_bones=True,
            export_morph_normal=False, export_try_sparse_sk=True, export_materials="PLACEHOLDER",export_attributes=True,
            export_vertex_color="NONE", export_animations=True, export_lights=False)
    for obj in prop_owners.values():bpy.data.objects.remove(obj,do_unlink=True)
    for owner in owners.values():
        ad=owner.animation_data
        for track in list(ad.nla_tracks):ad.nla_tracks.remove(track)
        ad.use_nla=False
(out / "performance.json").write_text(json.dumps(meta, ensure_ascii=False, separators=(",", ":")), "utf8")
