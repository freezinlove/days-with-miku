"""Bake and assemble an outdoor lighting overlay for the formal room and actions."""
import argparse
import json
from pathlib import Path
import shutil
import subprocess
import sys

import numpy as np
from PIL import Image
from scipy.ndimage import distance_transform_edt, maximum_filter

ROOT=Path(__file__).resolve().parents[1]
ART=ROOT/"animation"

# Visible bounds on the 80 x 80 parallax grid, including a guard around the
# union of the main, phone, CRT and board shots with movable props hidden.
# Coordinates run from the top left. The two faces meet at x=80 / x=0.
WINDOW_CROPS={1:(48,35,80,59), 2:(0,36,26,59)}


def capture(blender, mode, directory, lighting):
    subprocess.run([blender,"-b","--disable-autoexec",str(ART/"scene/dayswithmiku.blend"),
                    "--python-exit-code","19","-P",str(ART/"tools/daylight-preview.py"),
                    "--",mode,str(directory),lighting],cwd=ROOT,check=True)


def verify_layout(day, night):
    groups={
        "geometry.npz":("vertices","faces","objects","materials"),
        "surface-uv.npz":("uv","pages","chair_uv"),
        **{f"outside-{i}.npz":("v","f","uv") for i in range(6)},
    }
    for filename,fields in groups.items():
        with np.load(day/filename) as a, np.load(night/filename) as b:
            if any(not np.array_equal(a[key],b[key]) for key in fields):
                raise ValueError(f"Preview UV or geometry does not match the approved room: {filename}")


def pack_daylight_exterior(room, output):
    origin=json.loads((room/"exterior.json").read_text("utf8"))["origin"]
    relief=[]
    for index in range(6):
        with Image.open(room/f"daylight-sky-{index}.png") as sky:
            sky.resize((512,512),Image.Resampling.LANCZOS).save(output/f"daylight-sky-{index}.webp",quality=96,method=4)
        with Image.open(room/f"daylight-city-{index}.png") as capture:
            city=np.array(capture)
        alpha=city[:,:,3]
        if not alpha.any():
            relief.append(None)
            continue

        with np.load(room/f"outside-{index}.npz") as projection:
            vertices=projection["v"]
        width=int(round(len(vertices)**.5))
        intervals=width-1
        size=len(alpha)
        step=size//intervals
        sample=np.minimum(np.arange(width)*step,size-1)
        depth=np.max(np.abs(vertices-origin),axis=1).reshape(width,width)
        # Newly drawn roof props can cover a sample that was sky in the
        # original depth bake. Extend the nearest real facade under them.
        on_building=(alpha[np.ix_(sample,sample)]>=128) & (depth<3999)
        if not on_building.any():
            raise ValueError(f"Daylight city tile {index} has no depth samples")
        nearest=distance_transform_edt(~on_building,return_distances=False,return_indices=True)
        depth=depth[tuple(nearest)]
        # Coverage, including antennas, stays in the full-resolution alpha.
        # The grid supplies parallax. Its density is independent of the
        # resolution of the colour pass. Collapse a flat tile to four corners.
        depth=np.minimum(np.rint(depth),3900).astype(int)
        stride=intervals if depth.min()==depth.max() else (2 if intervals==160 else 1)
        row=intervals//stride
        block=step*stride
        tile={"stride":stride}
        depth=depth[::stride,::stride]
        if index in WINDOW_CROPS and size>1280:
            if row!=80 or block*row!=size or alpha.shape!=(size,size):
                raise ValueError(f"Unexpected city projection on tile {index}")
            x0,y0,x1,y1=tile["crop"]=WINDOW_CROPS[index]
            city=city[y0*block:y1*block,x0*block:x1*block].copy()
            alpha=city[:,:,3]
            depth=depth[y0:y1+1,x0:x1+1]
        # Retain the support of the linear texture filter at cell boundaries.
        rows,cols=depth.shape
        active=maximum_filter(alpha,3).reshape(rows-1,block,cols-1,block).max(axis=(1,3))>0
        relief.append({**tile,"depth":depth.ravel().tolist(),"cells":np.flatnonzero(active).tolist()})

        # Give transparent edge samples their neighbouring building colour, keeping
        # the renderer's coverage intact through texture filtering and mipmaps.
        nearest=distance_transform_edt(alpha==0,return_distances=False,return_indices=True)
        city[:,:,:3]=city[tuple(nearest)][:,:,:3]
        Image.fromarray(city).save(output/f"daylight-city-{index}.webp",quality=95,alpha_quality=100,method=4,exact=True)
    (output/"daylight-exterior.json").write_text(json.dumps({
        "origin":[origin[0],origin[2],-origin[1]],"tiles":relief,
    },separators=(",",":")),"utf8")


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--blender",required=True)
    parser.add_argument("--reference-room",type=Path,required=True,help="The room intermediate directory from the approved bundle build")
    parser.add_argument("--work",type=Path,required=True)
    parser.add_argument("--lighting",choices=("daylight","dusk"),default="daylight")
    parser.add_argument("--output",type=Path,help="Destination for the local preview overlay")
    parser.add_argument("--reuse-captures",action="store_true",help="Assemble from completed captures and UV bake in the work directory")
    parser.add_argument("--reuse-night-lighting",action="store_true",
                        help="Keep the existing night lamps, irradiance, and exterior when tuning desk shadows")
    parser.add_argument("--desk-finishes",action="store_true",help="Bake the four daytime desk samples on the existing atlas")
    parser.add_argument("--pegboard-finishes",action="store_true",help="Include the desk samples and both daylight pegboards")
    parser.add_argument("--room-finishes",action="store_true",help="Include both boards, the desk, chair, walls, noticeboard and cabinets")
    parser.add_argument("--final-grade",action="store_true",help="Include the room finishes, desk contacts and shared indoor daylight palette")
    parser.add_argument("--cabinet-b",action="store_true",help="Use the wider window cabinet on top of the final daylight grade")
    variant=parser.add_mutually_exclusive_group()
    variant.add_argument("--sunset-from",type=Path,help="Relight the cabinet-B room using this approved daytime performance overlay")
    variant.add_argument("--night-from",type=Path,help="Bake a night study using the approved cabinet-B daytime performance")
    opt=parser.parse_args()
    sunset=opt.sunset_from is not None
    night_cel=opt.night_from is not None
    relight=sunset or night_cel
    if opt.reuse_night_lighting and not (night_cel and opt.reuse_captures):
        parser.error("--reuse-night-lighting requires --night-from and --reuse-captures")
    if relight:
        source=(opt.night_from or opt.sunset_from).resolve()
        if opt.output is None or opt.output.resolve()==source:
            parser.error("Specify a separate preview output directory")
        for name in ("performance.json","performer.glb","desk-surfaces.glb","daylight-exterior.json"):
            if not (source/name).is_file():
                parser.error(f"Missing daytime asset: {name}")
        opt.cabinet_b=True
        opt.lighting="night-cel" if night_cel else "sunset"
    if opt.cabinet_b:
        opt.final_grade=True
    if opt.final_grade:
        opt.room_finishes=True
    if opt.room_finishes:
        opt.pegboard_finishes=True
    if opt.pegboard_finishes:
        opt.desk_finishes=True
    if opt.desk_finishes and opt.lighting=="dusk":
        parser.error("--desk-finishes requires daylight")
    work=opt.work.resolve()
    room=work/"room-final"
    atlas=work/"assets"
    settings=work/(f"{opt.lighting}-settings" if relight else "day-settings")
    if not opt.reuse_captures:
        base="daylight" if relight else opt.lighting
        capture(opt.blender,"room",room,base)
        capture(opt.blender,"exterior",room,base)
        if not relight:
            capture(opt.blender,"settings",settings,opt.lighting)
        if opt.lighting=="daylight":
            capture(opt.blender,"clouds",room,opt.lighting)
            capture(opt.blender,"exterior-layers",room,opt.lighting)
        subprocess.run([sys.executable,str(ROOT/"scripts/bake-room-atlas.py"),str(room),str(atlas)],check=True)
    verify_layout(room,opt.reference_room.resolve())
    if relight:
        # A relight can share the approved daylight capture directory.
        # Keep its materials and cube captures independently reproducible.
        base_room=room
        room=work/f"{opt.lighting}-room"
        room.mkdir(exist_ok=True)
        if opt.reuse_night_lighting:
            verify_layout(base_room,room)
            for name in ("night-irradiance.npy","night-direct.npy","night-sources.json"):
                if not (room/name).is_file():
                    parser.error(f"Missing cached {name}. Rerun without --reuse-night-lighting.")
        for name in ("geometry.npz","objects.json","surface-uv.npz","keyboard-bare.png",
                     "exterior.json",*(f"outside-{i}.npz" for i in range(6))):
            shutil.copyfile(base_room/name,room/name)
        if not opt.reuse_night_lighting:
            for mode in ("settings","clouds","exterior-layers"):
                capture(opt.blender,mode,settings if mode=="settings" else room,opt.lighting)
    if opt.desk_finishes:
        capture(opt.blender,"desk-finishes",room,opt.lighting)
    if opt.pegboard_finishes:
        capture(opt.blender,"pegboard-finishes",room,opt.lighting)
    if opt.cabinet_b:
        capture(opt.blender,"cabinet-b",room,opt.lighting)
        if night_cel and not opt.reuse_night_lighting:
            subprocess.run([opt.blender,"-b","--disable-autoexec",str(ART/"scene/dayswithmiku.blend"),
                            "--python-exit-code","19","-P",str(ART/"tools/night-irradiance.py"),
                            "--",str(room)],cwd=ROOT,check=True)
    elif opt.room_finishes:
        capture(opt.blender,"final-grade" if opt.final_grade else "room-finishes",room,opt.lighting)
    lock=json.loads((ROOT/"scene-assets.lock.json").read_text("utf8"))
    night=ROOT/"scene-assets"/lock["bundle"]
    dst=(opt.output or ROOT/"scene-assets"/f"{opt.lighting}-preview").resolve()
    dst.mkdir(exist_ok=True,parents=True)
    original=json.loads((night/"room.json").read_text("utf8"))
    day=json.loads((settings/"room.json").read_text("utf8"))
    lights={light["name"]:light for light in day["lights"]}
    # The shader keeps the same five area-light slots. Disabled lamps retain
    # their positions for sampling but contribute zero light.
    original["lights"]=[lights.get(light["name"],{**light,"power":0}) for light in original["lights"]]
    if opt.lighting=="daylight" or relight:
        with Image.open(room/"cloud-bank-color.png") as color, Image.open(room/"cloud-bank-opacity.png") as opacity:
            clouds=color.convert("RGBA")
            clouds.putalpha(opacity.getchannel("R"))
            clouds.save(dst/"daylight-clouds.webp",quality=93,alpha_quality=100,method=4)
        original["daylightClouds"]="bank"
        pack_daylight_exterior(room,dst)
        if relight and (dst/"daylight-exterior.json").read_bytes()!=(source/"daylight-exterior.json").read_bytes():
            raise ValueError("Relighting changed the approved city projection")
        original["layeredDaylightExterior"]=True
    for name in lock["files"]:
        if name.startswith(("surface-","outside-")) or name=="chair-shadow.webp":
            # Keep the original lamps and unmodified fixture islands at night.
            shutil.copyfile((night if night_cel else atlas)/name,dst/name)
    if opt.desk_finishes:
        from daylight_props import pack_desk
        pack_desk(room,night,dst,pegboards=opt.pegboard_finishes,interior=opt.room_finishes,
                  final_grade=opt.final_grade)
        original["deskFinishes"]=True
    Image.open(room/"keyboard-bare.png").convert("RGB").save(dst/"keyboard-bare.webp",quality=97,method=4)
    if relight:
        if night_cel:
            from daylight_props import finish_night, DESK_TOP
            finish_night(dst,room)
            original["nightCel"]=True
            original["nightVolume"]=True
            original["nightSources"]=json.loads((room/"night-sources.json").read_text("utf8"))
            x,y,w,h=DESK_TOP
            original["nightSources"]["deskShadowUv"]=[v/2048 for v in (x,y,x+w,y+h)]
        else:
            from daylight_props import finish_sunset
            finish_sunset(dst)
            original["sunsetWindow"]=True
        for name in ("performance.json","performer.glb"):
            shutil.copyfile(source/name,dst/name)
    (dst/"room.json").write_text(json.dumps(original,ensure_ascii=False),"utf8")
    print(f"{opt.lighting.capitalize()} preview overlay ready: {dst}")


if __name__=="__main__":
    main()
