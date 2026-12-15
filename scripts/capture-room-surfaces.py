"""Collect evaluated geometry and Goo surface-colour samples for the offline UV baker."""
import json
from pathlib import Path
import sys
import bpy
import numpy as np
from mathutils import Matrix, Vector, Quaternion

art, work = [Path(p).resolve() for p in sys.argv[sys.argv.index("--")+1:]]
work.mkdir(parents=True, exist_ok=True)
s = bpy.context.scene
s.frame_set(104)
c = s.camera
scene_camera = c.matrix_world.copy()
axes = Matrix.Rotation(-np.pi/2, 4, "X")
crt = "CRT · 凸面玻璃与游戏"
terminal = "直屏 · 27寸平面 · 代码差异"
receiver = "桌面 · 随灯随动作的投影接收面"
keys = {"键帽组", "键帽 · 移印字母"}
rig = s.objects["Miku_V4_mesh"]
# hide_render alone leaves Goo's geometry-node raycasts and fingertip
# proximity queries active. Keep their inputs valid but outside the room,
# so the bake retains shadows from desk props and no fixed typing silhouette.
for tree in bpy.data.node_groups:
    if tree.type != "GEOMETRY": continue
    for node in list(tree.nodes):
        if node.bl_idname != "GeometryNodeObjectInfo" or node.inputs["Object"].default_value != rig: continue
        geo=node.outputs["Geometry"]
        targets=[link.to_socket for link in geo.links]
        offset=tree.nodes.new("GeometryNodeTransform")
        offset.inputs["Translation"].default_value=(0,0,100)
        tree.links.new(geo,offset.inputs["Geometry"])
        for target in targets:
            # Join Geometry is a multi-input socket, so remove its old link explicitly.
            for link in list(target.links):
                if link.from_socket==geo:tree.links.remove(link)
            tree.links.new(offset.outputs["Geometry"],target)
fufu = s.objects["Fufu · revsworks"]
exclude = {rig.name, terminal, crt, "缓存背景 · 可见范围", *(o.name for o in fufu.children_recursive)}
# The four authored contacts are hidden in the source scene. Bake them onto the
# book while the doll is absent, and omit their transparent planes from the GLB.
contacts = tuple(s.objects["绒偶 · 承托面"].children)
for patch in contacts:
    patch.hide_viewport = patch.hide_render = False
    # This cover is darker than the source decal pigment. Retain the artist's
    # opacity ramp and footprint, using a dark ink that also shades green cloth.
    patch.active_material.node_tree.nodes["Emission"].inputs["Color"].default_value = (.004, .006, .009, 1)
glass = ("玻璃 · 窗", "玻璃 · 整面窗", "窗玻璃", "窗面反射", "落地玻璃")
for o in s.objects:
    if o.name in exclude or any(k in o.name for k in glass):
        o.driver_remove("hide_render")
        o.hide_render = True
city = s.objects["夜城 · 完整三维渲染"]
city.driver_remove("hide_render")
city.hide_render = False
# Bypass the historical camera-locked exterior compositor input, retain the Goo grade.
tree = s.compositing_node_group
cache = tree.nodes.get("夜城缓存 · 原始渲染")
if cache:
    for link in list(cache.outputs["Combined"].links):
        mix = link.to_node
        other = next((sock.links[0].from_socket for sock in mix.inputs
                      if sock.is_linked and sock.type == "RGBA" and sock.links[0].from_node != cache), None)
        if other:
            for target in list(mix.outputs[0].links):
                tree.links.new(other, target.to_socket)

def kind(o):
    name = o.name
    if name in keys: return "keys"
    if name.startswith(("青绿双屏掌机", "上屏 · 游戏标题", "掌机 · 转轴分段")): return "handheld"
    if name.startswith(("联名椅", "靠背软垫", "椅背 ·", "靠背 ·")) or (o.parent and o.parent.name.startswith("联名椅")):
        return "seat" if "原底盘" in name else "back"
    return "static"

def save_image(name, dest):
    img = bpy.data.images[name]
    if img.packed_file:
        (work/dest).write_bytes(img.packed_file.data)
    else:
        img.save(filepath=str(work/dest))

save_image("night-transit-fm.png", "radio.png")
save_image("key-print.png", "key-print.png")
def surface(name):
    obj = s.objects[name].evaluated_get(bpy.context.evaluated_depsgraph_get())
    mesh = obj.to_mesh()
    mesh.calc_loop_triangles()
    result = {"positions": [], "uv": []}
    uv = mesh.uv_layers.active
    for tri in mesh.loop_triangles:
        for l in tri.loops:
            result["positions"].extend(axes @ (obj.matrix_world @ mesh.vertices[mesh.loops[l].vertex_index].co))
            result["uv"].extend(uv.data[l].uv)
    obj.to_mesh_clear()
    return result
(work/"radio.json").write_text(json.dumps(surface(crt)), "utf8")

shots = []
def render_sample(file):
    if not file.exists():
        s.render.image_settings.file_format="PNG"
        s.render.image_settings.color_mode="RGB"
        s.render.filepath=str(file)
        bpy.ops.render.render(write_still=True)

def capture(label, matrix, moving=False, warm=False, object_prefix=None, excluded_prefixes=()):
    c.matrix_world = matrix
    bpy.context.view_layer.update()
    s.render.resolution_percentage = 100
    s.render.resolution_x,s.render.resolution_y = 1600,900
    proj = c.calc_matrix_camera(bpy.context.evaluated_depsgraph_get(), x=1600, y=900)
    shot = dict(name=label, matrix=np.array(proj @ c.matrix_world.inverted()).tolist(), moving=moving, warm=warm)
    if object_prefix:
        shot["object_prefix"] = object_prefix
    if excluded_prefixes:
        shot["excluded_prefixes"] = excluded_prefixes
    shots.append(shot)
    render_sample(work/(label+".png"))
    print("Surface sample", label, flush=True)

def aimed(pos, target):
    return Matrix.LocRotScale(Vector(pos),(Vector(target)-Vector(pos)).to_track_quat("-Z","Y"),None)

routes = {}
index = json.loads((art/"library.lock.json").read_text("utf8"))
for route in ("phone-camera-in","camera-crt","camera-achievements"):
    path = f"actions/{route}.blend"
    with bpy.data.libraries.load(str(art/path)) as (_, data):
        data.actions = [index[path]["action"]]
    bag = data.actions[0].layers[0].strips[0].channelbags[0]
    curves = {(fc.data_path,fc.array_index):fc for fc in bag.fcurves}
    for tag,frame in (("mid",32),("end",min(75,int(data.actions[0].frame_range.y)))):
        p=Vector([curves["location",i].evaluate(frame) for i in range(3)])
        q=Quaternion([curves["rotation_quaternion",i].evaluate(frame) for i in range(4)]).normalized()
        routes[route+"-"+tag]=Matrix.LocRotScale(p,q,None)
views={"main":scene_camera, **routes, "desk-top":aimed((.10,-.58,1.9),(-.20,-.20,.68)),
       "desk-left":aimed((-.24,-1.05,1.30),(-.48,.12,.82)),
       "room-wide":aimed((.83,-1.54,1.5),(-.25,.12,.95))}
moving = [o for o in s.objects if kind(o) != "static" and not o.hide_render]
translucent = [o for o in s.objects if o.get("unlit_translucent") and not o.hide_render]
# The clear parts are composited by Three. Sample the colour behind them.
for o in translucent: o.hide_render = True
for o in moving: o.hide_render=True
for label,mat in views.items(): capture(label,mat)
wall_props_prefixes = (
    "备用键盘 · ", "壁挂 · 石墨功能区键盘 · ",
    "壁挂 · 雾青六十配列键盘 · ", "壁挂 · 莓紫备用手柄", "壁挂 · 雾蓝双摇杆手柄",
    "壁挂 · 灰紫十六位手柄 · ", "壁挂 · 海盐十六位手柄 · ",
    "挂架 · 冲孔钢钩", "挂架 · 端部护套", "壁挂耳机",
    "洞洞板A · 灯牌", "洞洞板A · 卡带", "洞洞板A · 演出",
)
# Capture both boards and the wall behind them under the same room lighting.
pegboards = s.objects.get("审片 · 洞洞板 A 与 B")
if pegboards:
    main_data = c.data
    c.data = pegboards.data
    try:
        capture("pegboards", pegboards.matrix_world.copy(),
                object_prefix=("室内 · 转角闭合墙", "洞洞板 · ", "洞洞板B · ", *wall_props_prefixes))
    finally:
        c.data = main_data
collection_camera = s.objects.get("审片 · 洞洞板 B 收藏")
if collection_camera:
    main_data = c.data
    sample_lens = collection_camera.data.copy()
    c.data = sample_lens
    try:
        capture("pegboard-b-collection", collection_camera.matrix_world.copy(), object_prefix="洞洞板B · 收藏")
        capture("pegboard-b-collection-side", aimed((.86, 1.02, 1.58), (.115, 2.18, 1.285)),
                object_prefix="洞洞板B · 收藏")
        sample_lens.lens = 38
        capture("pegboard-b-figurine", aimed((-.073, 1.53, 1.626), (-.077, 2.14, 1.595)),
                object_prefix="洞洞板B · 收藏手办")
        capture("pegboard-b-figurine-side", aimed((-.389, 1.57, 1.66), (-.077, 2.14, 1.595)),
                object_prefix="洞洞板B · 收藏手办")
        capture("pegboard-b-fufu", aimed((.112, 1.17, 1.15), (.112, 2.15, .976)),
                object_prefix="洞洞板B · 收藏Fufu")
        capture("pegboard-b-fufu-side", aimed((.53, 1.21, 1.16), (.12, 2.14, .975)),
                object_prefix="洞洞板B · 收藏Fufu")
    finally:
        c.data = main_data
        bpy.data.cameras.remove(sample_lens)
strip_review = s.objects.get("审片 · A 与 B 暖光灯带")
if strip_review:
    main_data = c.data
    c.data = strip_review.data
    try:
        capture("cabinet-warm-strip", strip_review.matrix_world.copy(), object_prefix=(
            "窗柜 · 背面嵌入灯带", "窗柜 · 灯槽遮光翻边", "窗柜 · 暖带墙面安装轨",
            "室内 · 转角闭合墙", "洞洞板 · ", "洞洞板B · ",
            "洞洞板A · 卡带",
        ))
    finally:
        c.data = main_data
wall_props = s.objects.get("审片 · 洞洞板 A 挂件")
if wall_props:
    main_data = c.data
    sample_lens = wall_props.data.copy()
    c.data = sample_lens
    try:
        capture("pegboard-a", wall_props.matrix_world.copy(), object_prefix=wall_props_prefixes)
        # Sample the finish behind the hanging props with matching visibility
        # in the render and the baker's depth buffer.
        hidden = [o for o in s.objects if o.name.startswith(wall_props_prefixes) and not o.hide_render]
        for o in hidden:
            o.hide_render = True
        try:
            capture("pegboard-a-clean", wall_props.matrix_world.copy(),
                    object_prefix="洞洞板 · ", excluded_prefixes=wall_props_prefixes)
        finally:
            for o in hidden:
                o.hide_render = False
        sample_lens.lens = 42
        capture("headsets-front", aimed((-.627, 1.28, 1.69), (-.551, 2.18, 1.615)),
                object_prefix="壁挂耳机")
        capture("headsets-side", aimed((-.095, 1.42, 1.77), (-.545, 2.18, 1.626)),
                object_prefix="壁挂耳机")
    finally:
        c.data = main_data
        bpy.data.cameras.remove(sample_lens)
wall_display = s.objects.get("洞洞板A · 灯牌与卡带")
if wall_display:
    main_data = c.data
    sample_lens = main_data.copy()
    c.data = sample_lens
    display_prefixes = ("洞洞板A · 灯牌", "洞洞板A · 卡带", "洞洞板A · 演出")
    try:
        sample_lens.lens = 35
        capture("pegboard-display-front", aimed((-.587, 1.13, 1.20), (-.623, 2.19, 1.158)),
                object_prefix=display_prefixes)
        capture("pegboard-display-side", aimed((-.08, 1.34, 1.43), (-.59, 2.18, 1.19)),
                object_prefix=display_prefixes)
        capture("pegboard-sign-close", aimed((-.465, 1.69, 1.36), (-.482, 2.183, 1.328)),
                object_prefix="洞洞板A · 灯牌")
        if s.objects.get("洞洞板A · 演出纸品"):
            paper_close = aimed((-.535, 1.64, 1.13), (-.531, 2.204, 1.105))
            sample_lens.lens = 46
            capture("pegboard-mementos", paper_close, object_prefix="洞洞板A · 演出")
            # The overlapping ticket and clips must stay out of the card's print.
            overlay_prefixes = ("洞洞板A · 演出票根", "洞洞板A · 演出固定夹")
            overlays = [o for o in s.objects if o.name.startswith(overlay_prefixes) and not o.hide_render]
            for o in overlays:
                o.hide_render = True
            try:
                capture("pegboard-memento-card", paper_close, object_prefix="洞洞板A · 演出纪念卡",
                        excluded_prefixes=overlay_prefixes)
            finally:
                for o in overlays:
                    o.hide_render = False
    finally:
        c.data = main_data
        bpy.data.cameras.remove(sample_lens)
# A light-state sheet provides the authored board colour change independently of the camera.
lamp = s.objects.get("展板灯 · 宽幅暖光")
if lamp:
    lamp.data.animation_data_clear()
    lamp.data.energy=5
    capture("board-lit",views["camera-achievements-end"],warm=True)
    lamp.data.energy=0
for o in moving: o.hide_render=False
chair_band=bpy.data.node_groups["联名椅 · 夜景分档受光"].nodes["人物投影 · 分档受光"].inputs[1]
lit_band=chair_band.default_value
for label,mat in {"main":scene_camera,"phone":views["phone-camera-in-end"],"top":views["desk-top"],
    "front":aimed((0,-1.65,1.32),(0,.08,.99)), "back":aimed((.25,.85,1.42),(0,.12,1.05)),
    "side":aimed((-.98,-.42,1.18),(-.14,.05,.95)),
    "console":aimed((-.38,-.34,1.00),(-.59,.12,.75))}.items():
    capture("props-"+label,mat,True)
    chair_band.default_value=0
    render_sample(work/("chair-shadow-"+label+".png"))
    chair_band.default_value=lit_band
(work/"views.json").write_text(json.dumps(shots), "utf8")

# All playable caps taper inward. An orthographic surface unwrap from above
# therefore covers their tops and four bevels without overlapping islands.
# The original alpha print uses a constant ink pigment and its own morph track.
caps=s.objects["键帽组"]
points=np.array([caps.matrix_world @ v.co for v in caps.data.vertices])
center=(points.min(axis=0)+points.max(axis=0))/2
width=float(np.ptp(points[:,0]))*1.025
res_x,res_y=2048,768
height=width*res_y/res_x
if height < np.ptp(points[:,1]): raise ValueError("Keyboard exceeds its surface sheet")
keyboard_cam=c.copy();keyboard_cam.data=c.data.copy()
s.collection.objects.link(keyboard_cam)
keyboard_cam.animation_data_clear();keyboard_cam.data.animation_data_clear()
keyboard_cam.data.type="ORTHO";keyboard_cam.data.ortho_scale=width
keyboard_cam.data.clip_start=.001
keyboard_cam.data.shift_x=keyboard_cam.data.shift_y=0
keyboard_cam.matrix_world=Matrix.Translation((center[0],center[1],points[:,2].max()+.09))
s.camera=keyboard_cam
s.render.resolution_x,s.render.resolution_y=res_x,res_y
letters=s.objects["键帽 · 移印字母"]
letters.hide_render=True
render_sample(work/"keyboard-bare.png")
letters.hide_render=False
ink_node=letters.active_material.node_tree.nodes["Mix (Legacy)"]
exposure=2**s.view_settings.exposure
ink=[c*exposure for c in ink_node.inputs["Color1"].default_value[:3]]
(work/"keyboard.json").write_text(json.dumps(dict(center=center[:2].tolist(),size=[width,height],
                                                surfaceHeight=float(points[:,2].max()),ink=ink)), "utf8")
s.camera=c
bpy.data.objects.remove(keyboard_cam,do_unlink=True)

# Use the dense source for sampling. Reduce only the runtime geometry.
for name in ("联名椅 · 成型肩翼与石墨靠背","联名椅 · 独立绗缝头枕与莓色端片"):
    obj=s.objects[name]
    mod=next(m for m in obj.modifiers if m.type=="NODES")
    mod.node_group=mod.node_group.copy()
    node=next(n for n in mod.node_group.nodes if n.bl_idname=="GeometryNodeSubdivideMesh")
    node.inputs["Level"].default_value=0
for o in translucent: o.hide_render = False
for o in s.objects:
    if o.type=="MESH" and o.name.startswith(("窗柜 ·","矮柜 ·","收纳格 ·")):
        mod=o.modifiers.new("Coplanar boards","DECIMATE")
        mod.decimate_type="DISSOLVE"; mod.angle_limit=np.deg2rad(.05)
        mod.delimit={"NORMAL","MATERIAL","SHARP","SEAM","UV"}; mod.use_dissolve_boundaries=True
    if o.name in ("壁挂 · 莓紫备用手柄","壁挂 · 雾蓝双摇杆手柄"):
        o.modifiers.new("Gamepad surface","DECIMATE").ratio=.65
bpy.context.view_layer.update()
verts=[]; faces=[]; materials=[]; ids=[]; objects=[]; palettes={}; base=[]; offset=0
for item in bpy.context.evaluated_depsgraph_get().object_instances:
    o=item.object
    if o.type not in {"MESH","CURVE","FONT","SURFACE"} or o.hide_render or o.original in contacts or o.original.name in exclude: continue
    if o.original.display_type in {"WIRE","BOUNDS"} or any(k in o.name for k in glass): continue
    if any(col.hide_render for col in o.original.users_collection) and not item.is_instance: continue
    m=o.to_mesh()
    try:
        if not m or not m.polygons: continue
        m.calc_loop_triangles()
        v=np.empty((len(m.vertices),3),np.float32); m.vertices.foreach_get("co",v.ravel())
        mat=np.array(item.matrix_world); v=(v@mat[:3,:3].T+mat[:3,3]).astype(np.float32)
        f=np.empty((len(m.loop_triangles),3),np.int32); m.loop_triangles.foreach_get("vertices",f.ravel())
        mi=np.empty(len(f),np.int32); m.loop_triangles.foreach_get("material_index",mi)
        if o.name==receiver:
            # Its planar outline comes from the actual support immediately underneath.
            # Material has already contributed to the source samples.
            continue
        slots=[]
        for material in m.materials:
            key=material.name if material else ""
            if key not in palettes:
                palettes[key]=len(base); base.append(list(material.diffuse_color[:3]) if material else [.1,.1,.1])
            slots.append(palettes[key])
        if not slots: slots=[0]
        col=[c.name for c in o.original.users_collection]
        record = dict(name=o.original.name, group=kind(o.original), collections=col)
        if o.original.get("unlit_translucent"):
            record["translucent"] = list(m.materials[0].diffuse_color)
        objects.append(record)
        verts.append(v);faces.append(f+offset);offset+=len(v)
        ids.append(np.full(len(f),len(objects)-1,np.int32));materials.append(np.take(slots,mi))
    finally: o.to_mesh_clear()
np.savez(work/"geometry.npz", vertices=np.concatenate(verts),faces=np.concatenate(faces),
         objects=np.concatenate(ids), materials=np.concatenate(materials),colors=np.array(base))
(work/"objects.json").write_text(json.dumps(objects,ensure_ascii=False),"utf8")
print("Geometry",offset,sum(len(f) for f in faces),flush=True)
