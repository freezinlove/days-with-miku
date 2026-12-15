"""Read Blender reference poses for the Three.js motion audit, without saving a scene."""
import json
import sys
from math import pi
from pathlib import Path

import bpy
from mathutils import Matrix, Quaternion

root = Path(__file__).resolve().parents[1]
art = root / "animation"

out = Path(sys.argv[sys.argv.index("--") + 1])
index = json.loads((art / "library.lock.json").read_text("utf8"))
names = {Path(path).stem: entry["action"] for path, entry in index.items() if path.startswith("actions/")}
result = {"names": list(names), "bones": {}, "props": {}, "cameras": {}, "touches": {}}

# These clips bind their body and mirrored accessory channels directly to the rig.
# Read evaluated joint-to-parent transforms, independent of camera and chair placement.
probes = ("上半身", "上半身2", "首", "左手首", "右手首",
          "左马尾 · 连续截面 37", "右马尾 · 连续截面 37", "刘海 · 弯曲 04", "领带 · 连续截面 15")
bpy.ops.wm.open_mainfile(filepath=str(art / "actions/typing.blend"), load_ui=False, use_scripts=False)
room = bpy.context.scene
rig = room.objects["Miku_V4_arm"]
gaze = room.objects["视线目标 · 屏幕内的文字"]
typing = rig.animation_data.action
scene = bpy.data.scenes.new("动作源抽查")
bpy.context.window.scene = scene
for obj in (rig.parent, rig, gaze):
    scene.collection.objects.link(obj)
rest = {obj: obj.matrix_basis.copy() for obj in (rig, gaze)}
camera_basis = Quaternion((1, 0, 0), -pi / 2)
for key in ("typing", "seated-idle", "startup-greeting", "seated-greeting", "headphone-listen", "chin-rest", "recline-and-yawn",
            "handheld-pickup", "handheld-play", "handheld-dock", "sleep-breathing"):
    if key == "typing":
        action = typing
    else:
        with bpy.data.libraries.load(str(art / "actions" / (key + ".blend"))) as (_, dst):
            dst.actions = [names[key]]
        action, = dst.actions
    for bone in rig.pose.bones:
        bone.matrix_basis = Matrix.Identity(4)
    for obj, transform in rest.items():
        obj.matrix_basis = transform
        ad = obj.animation_data_create()
        ad.use_nla = False
        ad.action = None
        slot = action.slots.get("OB" + obj.name)
        if slot:
            ad.action, ad.action_slot = action, slot
    end = int(action.frame_range.y)
    frames = range(1, end + 1) if key.startswith("handheld-") else sorted({1, 2, 7, 16, (end + 1) // 2, end - 1, end})
    samples = probes
    if key in ("startup-greeting", "seated-greeting"):
        frames = range(1, end + 1)
        samples = (*probes, "頭", "左目D", "右目D")
    rows = result["bones"][key] = {}
    for f in frames:
        scene.frame_set(f)
        bones = rig.evaluated_get(bpy.context.evaluated_depsgraph_get()).pose.bones
        rows[f] = {}
        for name in samples:
            bone = bones[name]
            relative = bone.parent.matrix.inverted() @ bone.matrix
            p, q, _ = relative.decompose()
            rows[f][name] = [bone.parent.name, *p, q.x, q.y, q.z, q.w]

    if key.startswith("handheld-"):
        slot = action.slots["OB掌机演出 · 双屏机身"]
        curves = action.layers[0].strips[0].channelbag(slot).fcurves
        loc = [curves.find("location", index=i) for i in range(3)]
        rot = [curves.find("rotation_quaternion", index=i) for i in range(4)]
        # The machine is authored in room coordinates. Convert Blender Z-up to web Y-up.
        rows = result["props"][key] = []
        for f in range(1, end + 1):
            x, y, z = [curve.evaluate(f) for curve in loc]
            q = camera_basis @ Quaternion([curve.evaluate(f) for curve in rot]).normalized() @ camera_basis.conjugated()
            rows.append([x, z, -y, q.x, q.y, q.z, q.w])

# Touch actions store local offsets. Check the original head rotation and
# expression curves without evaluating the shipped layer or its reference pose.
for key in sorted(k for k in names if k.startswith("touch-")):
    with bpy.data.libraries.load(str(art / "actions" / (key + ".blend"))) as (_, dst):
        dst.actions = [names[key]]
    action, = dst.actions
    strip = action.layers[0].strips[0]
    arm = strip.channelbag(action.slots["OBMiku_V4_arm"]).fcurves
    face = strip.channelbag(action.slots["KEKey.004"]).fcurves
    head = [arm.find('pose.bones["頭"].rotation_quaternion', index=i) for i in range(4)]
    hair = action["独立发束轨道"]
    strands = hair.layers[0].strips[0].channelbag(hair.slots["OBMiku_V4_arm"]).fcurves
    samples = {}
    for name in ("左马尾 · 连续截面 37", "右马尾 · 连续截面 37", "刘海 · 弯曲 04"):
        path = 'pose.bones["' + name + '"].'
        channel = "location" if name.startswith(("左", "右")) else "rotation_quaternion"
        curves = [strands.find(path + channel, index=i) for i in range(3 if channel == "location" else 4)]
        samples[name] = [[curve.evaluate(f) for curve in curves] for f in range(1, int(hair.frame_range.y) + 1)]
    rows = []
    result["touches"][action["基础循环"]] = {"body": rows, "hair": samples}
    for f in range(1, int(action.frame_range.y) + 1):
        q = Quaternion([curve.evaluate(f) for curve in head]).normalized()
        rows.append([[q.x, q.y, q.z, q.w], {c.data_path.split('"')[1]: c.evaluate(f) for c in face}])

for key in ("phone-camera-in", "phone-camera-out", "camera-crt", "camera-achievements"):
    with bpy.data.libraries.load(str(art / "actions" / (key + ".blend"))) as (_, dst):
        dst.actions = [names[key]]
    action, = dst.actions
    curves = action.layers[0].strips[0].channelbag(action.slots[0]).fcurves
    loc = [curves.find("location", index=i) for i in range(3)]
    rot = [curves.find("rotation_quaternion", index=i) for i in range(4)]
    rows = result["cameras"][key] = []
    for f in range(1, int(action.frame_range.y) + 1):
        x, y, z = [curve.evaluate(f) for curve in loc]
        q = camera_basis @ Quaternion([curve.evaluate(f) for curve in rot]).normalized()
        rows.append([x, z, -y, q.x, q.y, q.z, q.w])

out.write_text(json.dumps(result, ensure_ascii=False), "utf8")
