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

from fit_sleeves import fit_sleeves

root = Path(__file__).resolve().parents[1]
art = root / "animation"
args = argparse.ArgumentParser(description=__doc__)
args.add_argument("--blender", required=True, help="Goo Blender 5.2.1 executable")
args.add_argument("--archive", required=True, type=Path, help="Original Miku_V4.zip")
args.add_argument("--work", type=Path, help="Retain intermediate captures for inspection")
args.add_argument("--prepare-room", action="store_true", help="Keep a reference room for baking; do not publish")
args.add_argument("--lighting", type=Path, help="Directory containing newly baked daylight, dusk and night-cel layers")
SCRIPTS = ("export-touches.py", "export-performance.py", "export-test-phone.py", "capture-room-surfaces.py", "capture-exterior.py",
           "bake-room-atlas.py", "pack-performance.py", "export-message-bubble.py", "export-three-scene.py")
sources = [art / "scene/dayswithmiku.blend", art / "scene/media/crt-glass.png", art / "props/phone.blend",
           art / "characters/miku.blend", art / "characters/source.json", art / "transitions.json",
           art / "phone-sequence.json", art / "library.lock.json", art / "tools/export-fufu-idle.py"]
sources.extend(art / path for path in json.loads((art / "library.lock.json").read_text("utf8")) if path.startswith("actions/"))
sources.extend(root / "scripts" / name for name in SCRIPTS)


def digest(path):
    data = path.read_bytes()
    # A Git checkout may use CRLF on Windows. Source identity uses LF.
    return hashlib.sha256(data.replace(b"\r\n", b"\n") if path.suffix in {".py", ".json"} else data).hexdigest()


def inputs():
    files = set(sources)
    files.update(art / "tools" / name for name in (
        "daylight-balance.py", "daylight-city.py", "daylight-desk.py", "daylight-interior.py",
        "daylight-pegboards.py", "daylight-preview.py", "night-irradiance.py", "window-cabinet.py"))
    files.update(root / "scripts" / name for name in ("build-daylight-preview.py", "fit_sleeves.py", "daylight_props.py"))
    return {path.relative_to(root).as_posix(): digest(path) for path in sorted(files)}


def pack_lighting(destination, source, ident):
    previous = None
    if source is None:
        previous = json.loads((root / "scene-assets.lock.json").read_text("utf8"))
        for path, fingerprint in ident.items():
            if path.startswith(("animation/scene/", "animation/tools/daylight-", "animation/tools/night-",
                                "animation/tools/window-", "scripts/daylight_", "scripts/build-daylight-",
                                "scripts/bake-room-", "scripts/capture-")) and previous["sources"].get(path) != fingerprint:
                raise ValueError(f"Room source changed: {path}. Re-bake layers and pass --lighting.")
        source = root / "scene-assets" / previous["bundle"] / "lighting"
    layers = ("room.json", "desk-surfaces.glb", "chair-shadow.webp", "keyboard-bare.webp",
              "daylight-clouds.webp", *(f"surface-{index}.webp" for index in range(4)),
              *(f"daylight-sky-{index}.webp" for index in range(6)),
              *(f"daylight-city-{index}.webp" for index in (0, 1, 2, 3, 5)))
    destination.mkdir()
    for period in ("daylight", "dusk", "night-cel"):
        folder = source / period
        info = json.loads((folder / "room.json").read_text("utf8"))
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
    if previous:
        for path in destination.rglob("*"):
            if path.is_file() and digest(path) != previous["files"]["lighting/" + path.relative_to(destination).as_posix()]:
                raise ValueError(f"Changed lighting asset: {path}")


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


def build(work, opt):
    ident = inputs()
    work.mkdir(parents=True, exist_ok=True)
    out = work / "pack"; out.mkdir(exist_ok=True)
    scripts = root / "scripts"
    blender(opt, "actions/typing.blend", scripts / "export-performance.py", art, work / "motion")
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
        pack_lighting(payload / "lighting", lighting, ident)
        files = {p.relative_to(payload).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
                 for p in sorted(payload.rglob("*")) if p.is_file()}
        bundle = hashlib.sha256(json.dumps(files, sort_keys=True, ensure_ascii=False,
                                           separators=(",", ":")).encode()).hexdigest()
        destination = destination_root / bundle
        if not destination.exists():
            payload.rename(destination)
        lock = {"format": 2, "bundle": bundle, "artRevision": art_revision(), "sources": ident, "files": files}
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
