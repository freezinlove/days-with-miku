"""Fit the shared Miku sleeves offline and assemble the three cabinet-B previews."""
from pathlib import Path
import json
import shutil
import struct

import numpy as np
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation

ASSETS = Path(__file__).resolve().parents[1] / "scene-assets"
SOURCES = {"daylight": "daylight-cabinet-b", "dusk": "sunset-cabinet-b", "night-cel": "night-volume"}
SHELL, RIM, PRINT = 36, 38, 42


class Performer:
    """Read the packed preview GLB. Preserve all original samples and mesh indices."""
    def __init__(self, path):
        data = path.read_bytes()
        length = struct.unpack_from("<I", data, 12)[0]
        self.doc = gl = json.loads(data[20:20+length])
        self.buffer = bytearray(data[28+length:])
        self.skin, = gl["skins"]
        self.joints = self.skin["joints"]
        self.nodes = gl["nodes"]
        self.names = [self.nodes[j]["name"] for j in self.joints]
        self.inverse = self.read(self.skin["inverseBindMatrices"]).reshape(-1, 4, 4)
        self.rest = np.linalg.inv(self.inverse.transpose(0, 2, 1).astype(float))
        self.parts = next(m for m in gl["meshes"] if m["name"] == "Miku_V4")["primitives"]
        self.clips = []
        for clip in gl["animations"]:
            if clip["name"] == "phone-reply":  # The reply is a thumb-only overlay.
                continue
            tracks = {c["target"]["node"]: clip["samplers"][c["sampler"]]
                      for c in clip["channels"] if c["target"]["path"] == "rotation"}
            self.clips.append((clip, tracks))
        self.binds = []

    def read(self, index):
        a = self.doc["accessors"][index]
        v = self.doc["bufferViews"][a["bufferView"]]
        if "byteStride" in v or "sparse" in a:
            raise ValueError("Expected tightly packed sleeve attributes")
        dtype = {5121: "u1", 5123: "<u2", 5125: "<u4", 5126: "<f4"}[a["componentType"]]
        n = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}[a["type"]]
        offset = v.get("byteOffset", 0) + a.get("byteOffset", 0)
        return np.frombuffer(self.buffer, dtype, count=n*a["count"], offset=offset).reshape(-1, n).copy()

    def add(self, data, kind, *, joints=False, mesh=False):
        arr = np.asarray(data, dtype="<u2" if joints else "<f4")
        view = dict(buffer=0, byteOffset=len(self.buffer), byteLength=arr.nbytes)
        self.buffer.extend(arr.tobytes())
        if mesh:
            view["target"] = 34962
        acc = dict(bufferView=len(self.doc["bufferViews"]), count=len(arr),
                   componentType=5123 if joints else 5126, type=kind)
        if kind == "VEC3":
            acc.update(min=arr.min(0).tolist(), max=arr.max(0).tolist())
        self.doc["bufferViews"].append(view)
        self.doc["accessors"].append(acc)
        return len(self.doc["accessors"]) - 1

    def helper(self, name, parent, bind):
        ref = self.nodes[self.joints[bind]]
        node = len(self.nodes)
        self.nodes[self.joints[parent]]["children"].append(node)
        self.nodes.append(dict(name=name, translation=ref["translation"], rotation=ref["rotation"]))
        self.binds.append(self.inverse[bind])
        self.joints.append(node)
        return len(self.joints)-1

    def animate(self, clip, joint, clock, rotation):
        values = rotation.as_quat()
        if len(values) != self.doc["accessors"][clock]["count"]:
            raise ValueError("Unexpected sleeve sampling in "+clip["name"])
        channel = dict(sampler=len(clip["samplers"]), target=dict(node=self.joints[joint], path="rotation"))
        clip["channels"].append(channel)
        clip["samplers"].append(dict(input=clock, output=self.add(values, "VEC4"), interpolation="LINEAR"))

    def save(self, path):
        self.skin["inverseBindMatrices"] = self.add(np.concatenate([self.inverse, self.binds]), "MAT4")
        self.doc["buffers"][0]["byteLength"] = len(self.buffer)
        header = json.dumps(self.doc, ensure_ascii=False, separators=(",", ":")).encode()
        header += b" " * (-len(header) % 4)
        with path.open("wb") as file:
            file.write(struct.pack("<4sIII4s", b"glTF", 2, 28+len(header)+len(self.buffer), len(header), b"JSON"))
            file.write(header)
            file.write(struct.pack("<I4s", len(self.buffer), b"BIN\0"))
            file.write(self.buffer)


def guides(model, side):
    """Separate elbow flexion from forearm roll in the local bind frame."""
    upper, elbow, roll, wrist = (model.names.index(side+n) for n in ("腕捩", "ひじ", "手捩", "手首R"))
    prefix = "Sleeve" + ("L" if side == "左" else "R")
    bend = [model.helper(prefix+"Bend"+str(i), upper, elbow) for i in range(1,4)]
    shaft = [model.helper(prefix+"Roll"+str(i), upper, elbow) for i in range(4)]
    cuff = model.helper(prefix+"Cuff", roll, wrist)
    ei, ri, wi = (model.joints[i] for i in (elbow, roll, wrist))
    e0, r0, w0 = (Rotation.from_quat(model.nodes[i]["rotation"]) for i in (ei, ri, wi))
    for clip, tracks in model.clips:
        ec, rc, wc = (tracks[i] for i in (ei, ri, wi))
        e, r, w = (model.read(c["output"]) for c in (ec, rc, wc))
        if not np.array_equal(model.read(rc["input"]), model.read(ec["input"])):
            if not np.allclose(r, r[0], atol=1e-6):
                raise ValueError("Unsynchronised twist in "+clip["name"])
            r = np.repeat(r[:1], len(e), axis=0)
        local = e0.inv() * Rotation.from_quat(e)
        # The forearm runs along local Y. The right rig starts at a quarter turn.
        twist = local.as_quat()
        twist[:, [0, 2]] = 0
        swing = local * Rotation.from_quat(twist).inv()
        spin = swing.inv() * local * Rotation.from_quat(r) * r0.inv()
        for i, joint in enumerate(bend, 1):
            model.animate(clip, joint, ec["input"],
                          e0 * Rotation.from_rotvec(i*.25*swing.as_rotvec()))
        for i, joint in enumerate(shaft):
            model.animate(clip, joint, ec["input"],
                          e0 * swing * Rotation.from_rotvec(i*.25*spin.as_rotvec()))
        wrist_delta = w0.inv() * Rotation.from_quat(w)
        model.animate(clip, cuff, wc["input"], w0 * Rotation.from_rotvec(.5*wrist_delta.as_rotvec()))
    return [upper, *bend, *shaft, roll, cuff, wrist]


def smooth(t):
    t = np.clip(t, 0, 1)
    return t*t*(3-2*t)


def round_trim(model, arrays, side_mask):
    """Fair all eight contours together, including both copies at the UV seam."""
    p, _, weights = arrays[RIM]
    uv = model.read(model.parts[RIM]["attributes"]["TEXCOORD_0"])
    # The last V sample duplicates the first at the wrap seam.
    _, loop = np.unique(uv[side_mask, 0].round(3), return_inverse=True)
    _, around = np.unique(uv[side_mask, 1].round(4), return_inverse=True)
    key = loop * 21 + (around % 21)
    unique, first = np.unique(key, return_index=True)
    if not np.array_equal(unique, np.arange(8*21)):
        raise ValueError("Unexpected trim UV layout")
    idx = np.flatnonzero(side_mask)[first]
    # Use one offset per cross-section to keep the thickness of the piping.
    center = p[idx].reshape(8,21,3).mean(0)
    relaxed = center
    influence = weights[idx, 2].reshape(8,21).mean(0)
    for _ in range(3):
        relaxed = (np.roll(relaxed, 1, 0) + 2*relaxed + np.roll(relaxed, -1, 0))*.25
        influence = (np.roll(influence, 1) + 2*influence + np.roll(influence, -1))*.25
    p[side_mask] += (relaxed-center)[key % 21]
    weights[side_mask, 2] = influence[key % 21]
    weights[side_mask, 1] = 1-weights[side_mask, 2]


def fit(model):
    arrays = {}
    shell_attr = model.parts[SHELL]["attributes"]
    normals = model.read(shell_attr["NORMAL"])
    for mi, count in ((SHELL, 2257), (RIM, 441), (PRINT, 300)):
        a = model.parts[mi]["attributes"]
        pos, indices, weights = [model.read(a[n]) for n in ("POSITION", "JOINTS_0", "WEIGHTS_0")]
        if len(pos) != count:
            raise ValueError("Recheck the sleeve topology for this performer")
        arrays[mi] = (pos, indices.astype("<u2"), weights)
    for side, sign in (("左", 1), ("右", -1)):
        chain = np.array(guides(model, side))
        elbow = model.rest[model.names.index(side+"ひじ"), :3, 3]
        wrist = model.rest[model.names.index(side+"手首"), :3, 3]
        axis = wrist - elbow
        length2 = axis @ axis
        # Match the printed layer to its corresponding shell corners.
        base = arrays[SHELL][0].copy()
        lookup = cKDTree(base)
        rim = arrays[RIM][0]
        border = np.flatnonzero((rim[:, 0]*sign > 0) & (lookup.query(rim)[0] < 1e-6))
        seam = rim[border]
        if len(seam) != 22:
            raise ValueError("Unexpected wrist seam")
        gap, mates = cKDTree(seam).query(base)
        shell_edge = np.flatnonzero(gap < 1e-6)
        if len(shell_edge) != 22:
            raise ValueError("Unexpected sleeve edge")
        def cylindrical(p):
            t = (p-elbow) @ axis / length2
            radial = p-elbow-t[:, None]*axis
            radii = np.linalg.norm(radial, axis=1)
            return t, radial, radii, radial / radii[:, None]
        ends, _, _, directions = cylindrical(seam)
        for mi in (SHELL, RIM):
            p, ids, weights = arrays[mi]
            selected = np.flatnonzero(p[:, 0]*sign > 0)
            t, radial, radius, normal = cylindrical(p[selected])
            # The original opening is slanted. Parameterise along the sleeve to
            # that seam so the trim and shell meet even on the thumb side.
            end = ends[(normal @ directions.T).argmax(1)]
            forearm = np.clip((t-.045)/.80, 0, 1)
            bend = 4*smooth((t+.165)/.33)
            palm = smooth((t-.875)/(end-.875))
            # Chain intervals 0..4 bend, 4..8 roll, 8..10 rotate at the cuff.
            phase = np.minimum(bend + 4*forearm + 2*palm, 10.)
            if mi == RIM:
                phase[:] = 10
            take = t > -.19
            low = np.minimum(np.floor(phase[take]).astype(int), 9)
            frac = phase[take]-low
            ix = selected[take]
            thumb = model.names.index(side+"親指０")
            follow = np.sum(weights[ix]*(ids[ix] == thumb), axis=1) * .76
            ids[ix] = 0
            weights[ix] = 0
            ids[ix, :2] = np.c_[chain[low], chain[low+1]]
            weights[ix, :2] = np.c_[1-frac, frac]*(1-follow[:, None])
            ids[ix, 2] = thumb
            weights[ix, 2] = follow
            # Keep the approved thickness through the middle and support the
            # rounded elbow and flared cuff without disturbing the upper band.
            gain = .058*smooth((t-.21)/.19)*(1-smooth((t-.7)/.15))
            gain += (.075 + .045*smooth(np.abs(t)/.08))*(1-smooth((np.abs(t)-.08)/.16))
            gain += .11*smooth((t-.775)/.10)*(1-smooth((t-.91)/.13))
            if mi == SHELL:
                # Soften the irregular folds just behind the rolled trim.
                gain += smooth((t-.75)/.06)*(1-smooth((t-.90)/.09))*.56*(.023/radius-1)
                gain += (1-smooth(np.abs(t)/.19))*.6*(.029/radius-1)
                # Keep a continuous lighting normal through the tight rings.
                blend = .50*(1-smooth(np.abs(t)/.21))
                blend += .46*smooth((t-.72)/.10)*(1-smooth((t-.91)/.09))
                n = normals[selected] + blend[:,None]*(normal-normals[selected])
                changed = blend > 0
                normals[selected[changed]] = n[changed] / np.linalg.norm(n[changed], axis=1, keepdims=True)
            p[selected] += radial*gain[:, None] - .18*np.maximum(t-.995,0)[:,None]*axis
        round_trim(model, arrays, rim[:, 0]*sign > 0)
        # Copy from the trim to every coincident shell vertex, including UV splits.
        for body_attr, rim_attr in zip(arrays[SHELL], arrays[RIM]):
            body_attr[shell_edge] = rim_attr[border[mates[shell_edge]]]
        p, ids, weights = arrays[PRINT]
        dest = np.flatnonzero(p[:, 0]*sign > 0)
        dist, parent = lookup.query(p[dest])
        if dist.max() > .0002:
            raise ValueError("The sleeve print has moved off the shell")
        body, joints, skin = arrays[SHELL]
        p[dest] += body[parent] - base[parent]
        ids[dest], weights[dest] = joints[parent], skin[parent]
    shell_attr["NORMAL"] = model.add(normals, "VEC3", mesh=True)
    for mi, (p, ids, weights) in arrays.items():
        if not np.isfinite(p).all() or not np.allclose(weights.sum(axis=1), 1) or weights.min() < 0:
            raise ValueError(f"Invalid sleeve surface or weights on primitive {mi}")
        attr = model.parts[mi]["attributes"]
        attr["POSITION"] = model.add(p, "VEC3", mesh=True)
        attr["JOINTS_0"] = model.add(ids, "VEC4", mesh=True, joints=True)
        attr["WEIGHTS_0"] = model.add(weights, "VEC4", mesh=True)


def main():
    output = ASSETS / "sleeve-roll"
    base = ASSETS / SOURCES["night-cel"]
    for folder in SOURCES.values():
        if (base / "performance.json").read_bytes() != (ASSETS / folder / "performance.json").read_bytes():
            raise ValueError("Incompatible performance metadata in "+folder)
    model = Performer(base / "performer.glb")
    fit(model)
    shared = output / "night-cel" / "performer.glb"
    shared.parent.mkdir(exist_ok=True, parents=True)
    model.save(shared)
    for label, folder in SOURCES.items():
        source = ASSETS / folder
        dst = output / label
        dst.mkdir(exist_ok=True, parents=True)
        for file in source.iterdir():
            if file.is_file() and file.name != "performer.glb":
                shutil.copyfile(file, dst / file.name)
        if dst != shared.parent:
            shutil.copyfile(shared, dst / "performer.glb")
        print(label, dst)


if __name__ == "__main__":
    main()
