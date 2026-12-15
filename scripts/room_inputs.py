"""Shared source and layout identity for the three baked room layers."""
import hashlib
import json
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
ROOM_INPUTS = (
    "animation/scene/dayswithmiku.blend", "animation/scene/media/crt-glass.png",
    "scripts/capture-room-surfaces.py", "scripts/capture-exterior.py", "scripts/bake-room-atlas.py",
    "scripts/pack-performance.py", "scripts/export-three-scene.py", "scripts/build-daylight-preview.py",
    "scripts/daylight_props.py", "scripts/room_inputs.py",
    *(f"animation/tools/{name}.py" for name in (
        "daylight-balance", "daylight-city", "daylight-desk", "daylight-interior",
        "daylight-pegboards", "daylight-preview", "night-irradiance", "window-cabinet")),
)
LAYOUT = {
    "geometry.npz": ("vertices", "faces", "objects", "materials"),
    "surface-uv.npz": ("uv", "pages", "chair_uv"),
    **{f"outside-{index}.npz": ("v", "f", "uv") for index in range(6)},
}


def digest(path):
    data = path.read_bytes()
    return hashlib.sha256(data.replace(b"\r\n", b"\n") if path.suffix in {".py", ".json"} else data).hexdigest()


def layout_digest(room):
    result = hashlib.sha256()
    for filename, fields in LAYOUT.items():
        with np.load(room / filename) as data:
            for field in fields:
                values = data[field]
                result.update(str((values.shape, values.dtype.str)).encode())
                result.update(values.tobytes())
    return result.hexdigest()


def lighting_fingerprint(layout, sources=None):
    files = {name: digest(ROOT / name) if sources is None else sources[name] for name in ROOM_INPUTS}
    return hashlib.sha256(json.dumps([files, layout], sort_keys=True).encode()).hexdigest()
