"""Export local touch offsets, V4 wrist helpers and the authored hair deltas."""
import json
import sys
from pathlib import Path

import bpy
from mathutils import Matrix, Quaternion, Vector

art, output = map(Path, sys.argv[sys.argv.index("--") + 1:])
library = json.loads((art / "library.lock.json").read_text("utf8"))
rig = bpy.context.scene.objects["Miku_V4_arm"]
typing = rig.animation_data.action
scene = bpy.data.scenes.new("Touch sampling")
bpy.context.window.scene = scene
for obj in (rig.parent, rig):
    scene.collection.objects.link(obj)


def action(key):
    if key == "typing":
        return typing
    path = f"actions/{key}.blend"
    with bpy.data.libraries.load(str(art / path)) as (_, data):
        data.actions = [library[path]["action"]]
    return data.actions[0]


def add_hair(result, hair, frames):
    # The two source bakes have already been differenced in Blender. Combine
    # rotations in bone space, but translate in the glTF parent's axes.
    curves = hair.layers[0].strips[0].channelbag(hair.slots["OBMiku_V4_arm"]).fcurves
    paths = {}
    for fc in curves:
        paths.setdefault(fc.data_path, {})[fc.array_index] = fc
    result["positions"] = {}
    for path, channels in paths.items():
        bone = rig.path_resolve(path.rsplit(".", 1)[0]).bone
        location = path.endswith(".location")
        track = result["positions" if location else "rotations"][bone.name] = []
        if location:
            basis = (bone.parent.matrix_local.inverted() @ bone.matrix_local).to_quaternion()
        for frame in frames:
            values = [channels[i].evaluate(frame) for i in range(3 if location else 4)]
            if location:
                row = basis @ Vector(values)
            else:
                q = Quaternion(values).normalized()
                row = (q.x, q.y, q.z, q.w)
            track.append([round(x, 6) for x in row])


def sample(key):
    touch = action(key)
    loop = touch["基础循环"]
    ad = rig.animation_data
    ad.action = None
    ad.use_nla = False
    for bone in rig.pose.bones:
        bone.matrix_basis = Matrix.Identity(4)
    ad.action = action(loop)
    ad.action_slot = ad.action.slots["OBMiku_V4_arm"]
    scene.frame_set(touch["参考帧"])
    ad.action = None
    strip = touch.layers[0].strips[0]
    curves = strip.channelbag(touch.slots["OBMiku_V4_arm"]).fcurves
    face = strip.channelbag(touch.slots["KEKey.004"]).fcurves
    bones = {rig.path_resolve(fc.data_path.rsplit(".", 1)[0]) for fc in curves}
    # The hand is skinned to helper bones as well as the keyed wrist.
    for side in ("左", "右"):
        if rig.pose.bones[side + "手首"] in bones:
            bones.update(b for b in rig.pose.bones if b.name.startswith(side + "手首"))
    bones = sorted(bones, key=lambda b: b.name)
    initial = {b: b.rotation_quaternion.copy() for b in bones}
    poses = {b: [curves.find(b.path_from_id("rotation_quaternion"), index=i) for i in range(4)]
             for b in bones}

    def local(b):
        return (b.parent.matrix.inverted() @ b.matrix).to_quaternion()

    hair = touch["独立发束轨道"]
    body_frames = int(touch.frame_range.y)
    frames = range(1, int(hair.frame_range.y) + 1)
    assert hair["基础循环"] == loop and len(frames) > body_frames
    targets = {b: [] for b in bones}
    for frame in frames:
        for b, channels in poses.items():
            if channels[0]:
                b.rotation_quaternion = initial[b] @ Quaternion([c.evaluate(frame) for c in channels]).normalized()
        bpy.context.view_layer.update()
        if frame == 1:
            reference = {b: local(b).inverted() for b in bones}
        for b in bones:
            q = (reference[b] @ local(b)).normalized()
            if q.w < 0:
                q.negate()
            targets[b].append([round(x, 7) for x in (q.x, q.y, q.z, q.w)])
    rotations = {b.name: values for b, values in targets.items()
                 if any(abs(x) > .00001 for row in values for x in row[:3])}
    shapes = {fc.data_path.split('"')[1]: [round(fc.evaluate(f), 6) for f in frames] for fc in face}
    result = dict(clip=key, frames=len(frames), bodyFrames=body_frames, rotations=rotations, shapes=shapes)
    if "左手离握" in touch:
        result["release"] = list(touch["左手离握"])
        result["reference"] = {}
        for b in bones:
            if b.name.startswith("左") and b.name in rotations:
                q = reference[b].inverted()
                result["reference"][b.name] = [q.x, q.y, q.z, q.w]
    add_hair(result, hair, frames)
    return loop, result


result = dict(sample(Path(path).stem) for path in library if path.startswith("actions/touch-"))
output.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")), "utf8")
