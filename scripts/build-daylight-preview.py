"""Bake and assemble an outdoor lighting overlay for the formal room and actions."""
import argparse
import json
from pathlib import Path
import shutil
import subprocess
import sys

import numpy as np
from PIL import Image

ROOT=Path(__file__).resolve().parents[1]
ART=ROOT/"animation"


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


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--blender",required=True)
    parser.add_argument("--reference-room",type=Path,required=True,help="The room intermediate directory from the approved bundle build")
    parser.add_argument("--work",type=Path,required=True)
    parser.add_argument("--lighting",choices=("daylight","dusk"),default="daylight")
    parser.add_argument("--output",type=Path,help="Destination for the local preview overlay")
    parser.add_argument("--reuse-captures",action="store_true",help="Assemble from completed captures and UV bake in the work directory")
    opt=parser.parse_args()
    work=opt.work.resolve()
    room=work/"room-final"
    atlas=work/"assets"
    settings=work/"day-settings"
    if not opt.reuse_captures:
        capture(opt.blender,"room",room,opt.lighting)
        capture(opt.blender,"exterior",room,opt.lighting)
        capture(opt.blender,"settings",settings,opt.lighting)
        if opt.lighting=="daylight":
            capture(opt.blender,"clouds",room,opt.lighting)
        subprocess.run([sys.executable,str(ROOT/"scripts/bake-room-atlas.py"),str(room),str(atlas)],check=True)
    verify_layout(room,opt.reference_room.resolve())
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
    if opt.lighting=="daylight":
        with Image.open(room/"cloud-bank-color.png") as color, Image.open(room/"cloud-bank-opacity.png") as opacity:
            clouds=color.convert("RGBA")
            clouds.putalpha(opacity.getchannel("R"))
            clouds.save(dst/"daylight-clouds.webp",quality=93,alpha_quality=100,method=4)
        original["daylightClouds"]="bank"
    (dst/"room.json").write_text(json.dumps(original,ensure_ascii=False),"utf8")
    for name in lock["files"]:
        if name.startswith(("surface-","outside-")) or name=="chair-shadow.webp":
            shutil.copyfile(atlas/name,dst/name)
    Image.open(room/"keyboard-bare.png").convert("RGB").save(dst/"keyboard-bare.webp",quality=97,method=4)
    print(f"{opt.lighting.capitalize()} preview overlay ready: {dst}")


if __name__=="__main__":
    main()
