"""Exercise scene build guards without running Blender or publishing a bundle."""
from importlib import import_module
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from room_inputs import ROOM_INPUTS, digest, lighting_fingerprint

build = import_module("build-scene-assets")


class BuildChecks(unittest.TestCase):
    def test_motion(self):
        with TemporaryDirectory() as directory, patch.object(build, "blender") as export:
            work = Path(directory)
            folder = work / "motion"
            folder.mkdir()
            clip = folder / "typing.glb"
            clip.write_bytes(b"initial")
            (folder / "greeting-cloth.npy").write_bytes(b"cloth")
            (folder / "performance.json").write_text('{"clips":{"typing":{}}}')
            options = SimpleNamespace(work=work)
            script = "scripts/export-performance.py"
            inputs = {script: digest(build.root / script)}
            build.sample_motion(work, options, inputs)
            build.sample_motion(work, options, inputs)
            self.assertEqual(export.call_count, 1)
            clip.write_bytes(b"changed")
            build.sample_motion(work, options, inputs)
            self.assertEqual(export.call_count, 2)
            source = "animation/actions/typing.blend"
            with patch.object(build, "root", work):
                (work / source).parent.mkdir(parents=True)
                for version in (b"first", b"second"):
                    (work / source).write_bytes(version)
                    build.sample_motion(work, options, {source: digest(work / source)})
                self.assertEqual(export.call_count, 4)
                build.sample_motion(work, SimpleNamespace(work=None), {source: digest(work / source)})
                self.assertEqual(export.call_count, 5)

    def test_lighting(self):
        inputs = {name: "old" for name in ROOM_INPUTS}
        original = lighting_fingerprint("layout", inputs)
        with TemporaryDirectory() as directory:
            work = Path(directory)
            (work / "daylight").mkdir()
            info = {"sha256": "old", "lightingFingerprint": original}
            (work / "daylight/room.json").write_text(json.dumps(info))
            for index, name in enumerate(("animation/scene/dayswithmiku.blend", "scripts/pack-performance.py",
                                          "scripts/export-three-scene.py", "scripts/daylight_props.py", "layout")):
                changed = {**inputs, name: "new"}
                key = lighting_fingerprint("other" if name == "layout" else "layout", changed)
                with self.assertRaisesRegex(ValueError, "stale lighting"):
                    build.pack_lighting(work / str(index), work, changed, key)
            self.assertEqual(original, lighting_fingerprint("layout", {**inputs, "animation/actions/typing.blend": "new"}))

    def test_explicit_lighting_files(self):
        lock = json.loads((build.root / "scene-assets.lock.json").read_text("utf8"))
        inputs, fingerprint = lock["sources"], lock["lightingFingerprint"]
        with TemporaryDirectory() as directory:
            work = Path(directory)
            layers = work / "layers"
            build.pack_lighting(layers, None, inputs, fingerprint)
            for path in layers.glob("*/room.json"):
                info = json.loads(path.read_text("utf8"))
                info["lightingFingerprint"] = fingerprint
                path.write_text(json.dumps(info), "utf8")
            build.pack_lighting(work / "good", layers, inputs, fingerprint)
            for index, (name, data) in enumerate((
                ("dusk/surface-2.webp", b""),
                ("dusk/surface-2.webp", b"broken"),
                ("night-cel/desk-surfaces.glb", b""),
            )):
                path = layers / name
                original = path.read_bytes()
                path.write_bytes(data)
                with self.assertRaisesRegex(ValueError, name):
                    build.pack_lighting(work / str(index), layers, inputs, fingerprint)
                path.write_bytes(original)


if __name__ == "__main__":
    unittest.main()
