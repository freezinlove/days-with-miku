"""Build the four-camera scene bundle from the art library and switch the application lock to it."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from zipfile import ZipFile

from PIL import Image

from fit_sleeves import fit_sleeves
from room_inputs import ROOM_INPUTS, digest, layout_digest, lighting_fingerprint

root = Path(__file__).resolve().parents[1]
art = root / "animation"
args = argparse.ArgumentParser(description=__doc__)
args.add_argument("--blender", required=True, help="Goo Blender 5.2.1 executable")
args.add_argument("--archive", required=True, type=Path, help="Original Miku_V4.zip")
args.add_argument("--work", type=Path, help="Retain intermediate captures for inspection")
args.add_argument("--prepare-room", action="store_true", help="Keep a reference room for baking; do not publish")
args.add_argument("--lighting", type=Path, help="Directory containing newly baked daylight, dusk and night-cel layers")


def inputs():
    files = {root / name for name in ROOM_INPUTS}
    files.update(root / "scripts" / name for name in ("export-touches.py", "export-performance.py",
                 "export-test-phone.py", "export-message-bubble.py", "fit_sleeves.py"))
    files.update(art / name for name in ("props/phone.blend", "characters/miku.blend", "characters/source.json",
                 "transitions.json", "phone-sequence.json", "library.lock.json", "tools/export-fufu-idle.py"))
    files.update(art / name for name in json.loads((art / "library.lock.json").read_text("utf8"))
                 if name.startswith("actions/"))
    return {path.relative_to(root).as_posix(): digest(path) for path in sorted(files)}


def pack_lighting(destination, source, ident, fingerprint):
    previous = None
    if source is None:
        previous = json.loads((root / "scene-assets.lock.json").read_text("utf8"))
        if any(previous["sources"].get(name) != ident[name] for name in ROOM_INPUTS):
            raise ValueError("Room source changed. Re-bake layers and pass --lighting.")
        source = root / "scene-assets" / previous["bundle"] / "lighting"
    layers = ("room.json", "desk-surfaces.glb", "chair-shadow.webp", "keyboard-bare.webp",
              "daylight-clouds.webp", *(f"surface-{index}.webp" for index in range(4)),
              *(f"daylight-sky-{index}.webp" for index in range(6)),
              *(f"daylight-city-{index}.webp" for index in (0, 1, 2, 3, 5)))
    destination.mkdir()
    for period in ("daylight", "dusk", "night-cel"):
        folder = source / period
        info = json.loads((folder / "room.json").read_text("utf8"))
        recorded = previous if previous else info
        if info.get("sha256") != ident["animation/scene/dayswithmiku.blend"] or recorded.get("lightingFingerprint") != fingerprint:
            raise ValueError(f"Unverified or stale lighting in {folder}. Re-bake the room.")
        if not (info.get("deskFinishes") and info.get("layeredDaylightExterior")):
            raise ValueError(f"Missing room layers in {folder}")
        if bool(info.get("sunsetWindow")) != (period == "dusk") or bool(info.get("nightCel")) != (period == "night-cel"):
            raise ValueError(f"Wrong lighting in {folder}")
        if period == "night-cel" and not info.get("nightSources", {}).get("deskShadowUv"):
            raise ValueError("Missing desk shadow bounds")
        exterior = folder / "daylight-exterior.json"
        if not exterior.exists():
            exterior = source / "daylight-exterior.json"
        shared = destination / exterior.name
        if shared.exists() and digest(exterior) != digest(shared):
            raise ValueError("Lighting layers disagree on the window projection")
        shutil.copyfile(exterior, shared)
        (destination / period).mkdir()
        for name in layers:
            shutil.copyfile(folder / name, destination / period / name)
    for path in destination.rglob("*"):
        if not path.is_file():
            continue
        name = path.relative_to(destination).as_posix()
        if not path.stat().st_size:
            raise ValueError(f"Empty lighting asset: {name}")
        if previous:
            if digest(path) != previous["files"]["lighting/" + name]:
                raise ValueError(f"Changed lighting asset: {name}")
        elif path.suffix == ".webp":
            try:
                with Image.open(path, formats=["WEBP"]) as texture:
                    texture.load()
            except (OSError, ValueError, SyntaxError) as error:
                raise ValueError(f"Invalid lighting texture: {name}") from error


def art_revision():
    if not (art / ".git").exists() or not shutil.which("git"):
        return None
    if subprocess.check_output(["git", "status", "--porcelain"], cwd=art).strip():
        return None
    return subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=art, text=True).strip()


def blender(opt, source, script, *rest):
    command = [opt.blender, "-b", "--disable-autoexec"]
    command.extend([str(art / source)] if source else ["--factory-startup"])
    subprocess.run([*command, "--python-exit-code", "19", "-P", str(script), "--", *map(str, rest)], cwd=root, check=True)


def extract_textures(archive, work):
    original = json.loads((art / "characters/source.json").read_text("utf8"))
    if hashlib.sha256(archive.read_bytes()).hexdigest() != original["sha256"]:
        raise ValueError("Miku archive differs from animation/characters/source.json")
    model = Path(original["model"])
    with ZipFile(archive, metadata_encoding="cp932") as source:
        for member in source.infolist():
            relative = Path(member.filename)
            if relative.is_relative_to(model.parent) and not member.is_dir():
                dest = (work / "original" / relative).resolve()
                if not dest.is_relative_to(work / "original"):
                    raise ValueError("Invalid source package path")
                dest.parent.mkdir(parents=True, exist_ok=True)
                with source.open(member) as src, dest.open("wb") as dst:
                    shutil.copyfileobj(src, dst)
    return work / "original" / model.parent


def motion_manifest(folder):
    meta = json.loads((folder / "performance.json").read_text("utf8"))
    names = ["performance.json", "greeting-cloth.npy", *(name + ".glb" for name in meta["clips"])]
    return {name: digest(folder / name) for name in names}


def sample_motion(work, opt, ident):
    folder = work / "motion"
    script = root / "scripts/export-performance.py"
    if not opt.work:
        blender(opt, "actions/typing.blend", script, art, folder)
        return
    motion = {path: value for path, value in ident.items() if path.startswith((
        "animation/actions/", "animation/characters/", "animation/phone-sequence.json",
        "animation/library.lock.json", "scripts/export-performance.py"))}
    marker = folder / "samples.json"
    if marker.is_file():
        try:
            cache = json.loads(marker.read_text("utf8"))
            if cache["inputs"] == motion and cache["files"] == motion_manifest(folder):
                print("Reusing verified motion samples")
                return
        except (OSError, ValueError, KeyError, TypeError):
            pass
    blender(opt, "actions/typing.blend", script, art, folder)
    if any(digest(root / path) != value for path, value in motion.items()):
        raise RuntimeError("Motion sources changed while sampling")
    marker.write_text(json.dumps({"inputs": motion, "files": motion_manifest(folder)}), "utf8")


def build(work, opt):
    ident = inputs()
    work.mkdir(parents=True, exist_ok=True)
    out = work / "pack"; out.mkdir(exist_ok=True)
    scripts = root / "scripts"
    sample_motion(work, opt, ident)
    blender(opt, "actions/typing.blend", scripts / "export-touches.py", art, out / "touches.json")
    blender(opt, "scene/dayswithmiku.blend", scripts / "capture-room-surfaces.py", art, work / "room")
    blender(opt, "scene/dayswithmiku.blend", scripts / "capture-exterior.py", art, work / "room")
    blender(opt, None, scripts / "export-test-phone.py", art, out)
    blender(opt, None, scripts / "export-message-bubble.py", art, out)
    blender(opt, "scene/dayswithmiku.blend", scripts / "export-three-scene.py", "settings", work, out)
    blender(opt, "actions/typing.blend", scripts / "export-three-scene.py", "materials", extract_textures(opt.archive, work), out)
    blender(opt, "actions/fufu-idle.blend", art / "tools/export-fufu-idle.py", out / "fufu-idle.glb")
    for script, arguments in (("bake-room-atlas.py", [work / "room", out]), ("pack-performance.py", [art, work, out])):
        subprocess.run([sys.executable, str(scripts / script), *map(str, arguments)], check=True)
    shutil.copyfile(art / "scene/media/crt-glass.png", out / "crt-glass.png")
    shutil.copyfile(art / "transitions.json", out / "transitions.json")
    if opt.prepare_room:
        if inputs() != ident:
            raise RuntimeError("Sources changed while preparing the room")
        fingerprint = lighting_fingerprint(layout_digest(work / "room"), ident)
        (work / "room" / "lighting.sha256").write_text(fingerprint, "ascii")
        print(f"Reference ready: {work / 'room'}")
        return
    publish(out, ident, opt.lighting)


def publish(out, ident, lighting):
    if ident != inputs():
        raise RuntimeError("Source files changed during export. Run again with the new sources.")
    destination_root = root / "scene-assets"
    destination_root.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination_root) as staging:
        payload = Path(staging) / "bundle"
        payload.mkdir()
        for name in ("performer.glb", "performance.json", "greeting-cloth.png", "touches.json", "transitions.json",
                     "phone.glb", "message-bubble.glb", "fufu-idle.glb", "radio.json", "radio.png", "key-print.png",
                     "crt-glass.png", "materials.json"):
            shutil.copyfile(out / name, payload / name)
        shutil.copytree(out / "textures", payload / "textures")
        fit_sleeves(payload / "performer.glb")
        fingerprint = lighting_fingerprint(layout_digest(out.parent / "room"), ident)
        pack_lighting(payload / "lighting", lighting, ident, fingerprint)
        files = {p.relative_to(payload).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
                 for p in sorted(payload.rglob("*")) if p.is_file()}
        bundle = hashlib.sha256(json.dumps(files, sort_keys=True, ensure_ascii=False,
                                           separators=(",", ":")).encode()).hexdigest()
        destination = destination_root / bundle
        if not destination.exists():
            payload.rename(destination)
        lock = {"format": 2, "bundle": bundle, "artRevision": art_revision(), "sources": ident,
                "lightingFingerprint": fingerprint, "files": files}
        # Commit the pointer last. Readers already serving the previous bundle keep using it.
        pending = Path(staging) / "lock.json"
        pending.write_text(json.dumps(lock, ensure_ascii=False, indent=2) + "\n", encoding="utf8", newline="\n")
        pending.replace(root / "scene-assets.lock.json")
    print(f"Scene ready: {destination}")


if __name__ == "__main__":
    opt = args.parse_args()
    if opt.prepare_room and (not opt.work or opt.lighting):
        args.error("--prepare-room needs --work without --lighting")
    opt.archive = opt.archive.resolve()
    if opt.work:
        build(opt.work.resolve(), opt)
    else:
        with tempfile.TemporaryDirectory() as directory:
            build(Path(directory), opt)
