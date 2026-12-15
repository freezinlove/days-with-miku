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

root = Path(__file__).resolve().parents[1]
art = root / "animation"
args = argparse.ArgumentParser(description=__doc__)
args.add_argument("--blender", required=True, help="Goo Blender 5.2.1 executable")
args.add_argument("--archive", required=True, type=Path, help="Original Miku_V4.zip")
args.add_argument("--work", type=Path, help="Retain intermediate captures for inspection")
args.add_argument("--include-lighting", action="store_true",
                  help="Include the three reviewed lighting exports in the rehearsal page")
SCRIPTS = ("export-performance.py", "export-test-phone.py", "capture-room-surfaces.py", "capture-exterior.py",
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


def inputs(include_lighting=False):
    files = set(sources)
    if include_lighting:
        files.update(art / "actions" / name for name in
                     ("seated-greeting-02-smile-glint.blend", "seated-idle-smile-cuff.blend"))
        files.update(art / "tools" / name for name in (
            "daylight-balance.py", "daylight-city.py", "daylight-desk.py", "daylight-interior.py",
            "daylight-pegboards.py", "daylight-preview.py", "night-irradiance.py", "window-cabinet.py"))
        files.update(root / "scripts" / name for name in
                     ("build-daylight-preview.py", "build-sleeve-preview.py", "daylight_props.py"))
    return {p.relative_to(root).as_posix(): digest(p) for p in sorted(files)}


def pack_lighting(destination):
    """Store one shared performance and only the reviewed room layers."""
    shared = ("performer.glb", "performance.json", "daylight-exterior.json")
    layers = ("room.json", "desk-surfaces.glb", "chair-shadow.webp", "keyboard-bare.webp",
              "daylight-clouds.webp", *(f"surface-{i}.webp" for i in range(4)),
              *(f"outside-{i}.webp" for i in range(6)), *(f"daylight-sky-{i}.webp" for i in range(6)),
              *(f"daylight-city-{i}.webp" for i in (0, 1, 2, 3, 5)))
    inputs = {"daylight": "sleeve-roll/daylight", "dusk": "sleeve-roll/dusk", "night-cel": "night-desk-b"}
    common = destination / "shared"
    common.mkdir(parents=True)
    for key, folder in inputs.items():
        source = root / "scene-assets" / folder
        info = json.loads((source / "room.json").read_text("utf8"))
        if not (info.get("deskFinishes") and info.get("layeredDaylightExterior")):
            raise ValueError(f"Missing room layers in {source}")
        if bool(info.get("sunsetWindow")) != (key == "dusk") or bool(info.get("nightCel")) != (key == "night-cel"):
            raise ValueError(f"Wrong lighting in {source}")
        if key == "night-cel" and not info.get("nightSources", {}).get("deskShadowUv"):
            raise ValueError("The night export must include the desk shadow bounds")
        for name in shared:
            if not (common / name).exists():
                shutil.copyfile(source / name, common / name)
            elif (common / name).read_bytes() != (source / name).read_bytes():
                raise ValueError(f"Lighting exports disagree on {name} in {source}")
        (destination / key).mkdir()
        for name in layers:
            shutil.copyfile(source / name, destination / key / name)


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


def board_deltas(out, payload):
    import numpy as np
    from PIL import Image

    def linear(rgb):
        x = np.asarray(rgb, dtype=np.float32) / 255.
        return np.where(x <= .04045, x / 12.92, ((x + .055) / 1.055) ** 2.4)
    for source in out.glob("board-light-*"):
        page = source.stem.removeprefix("board-light-")
        delta = linear(Image.open(source).convert("RGB")) - linear(Image.open(out / f"surface-{page}.webp").convert("RGB"))
        # The broad change in illumination can use fewer texels than the paper and lettering.
        delta = np.stack([np.asarray(Image.fromarray(c).resize((1024, 1024), Image.Resampling.BOX))
                          for c in delta.transpose(2, 0, 1)], axis=2)
        encoded = np.rint(128 + 127 * np.sign(delta) * np.sqrt(np.abs(delta)))
        Image.fromarray(encoded.clip(0, 255).astype(np.uint8)).save(payload / f"board-delta-{page}.png")


def build(work, opt):
    ident = inputs(opt.include_lighting)
    work.mkdir(parents=True, exist_ok=True)
    out = work / "pack"; out.mkdir(exist_ok=True)
    scripts = root / "scripts"
    blender(opt, "actions/typing.blend", scripts / "export-performance.py", art, work / "motion")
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
    publish(out, ident, opt.include_lighting)


def publish(out, ident, include_lighting):
    if ident != inputs(include_lighting):
        raise RuntimeError("Source files changed during export. Run again with the new sources.")
    destination_root = root / "scene-assets"
    destination_root.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination_root) as staging:
        payload = Path(staging) / "bundle"
        shutil.copytree(out, payload, ignore=shutil.ignore_patterns("board-light-*"))
        board_deltas(out, payload)
        if include_lighting:
            pack_lighting(payload / "lighting")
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
    opt.archive = opt.archive.resolve()
    if opt.work:
        build(opt.work.resolve(), opt)
    else:
        with tempfile.TemporaryDirectory() as directory:
            build(Path(directory), opt)
