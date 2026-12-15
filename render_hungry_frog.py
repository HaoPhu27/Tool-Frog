"""Read-only Unity mesh and material helpers for baking board sprites."""

import os
import re
import struct
import sys

UNITY_ASSETS = r"D:/Xgame/HungryFrogGame/Assets/_HungryFrog"


FROG_FBX = os.path.join(UNITY_ASSETS, "Models/Characters/Frog/Frog.fbx")


FOOD_ASSET = os.path.join(UNITY_ASSETS, "Meshes/Gameplay/Food_Readable.asset")


FROG_MAT_DIR = os.path.join(UNITY_ASSETS, "Materials/Characters/Frog")


def log(*a):
    print("[hf]", *a, flush=True)


def read_text(path):
    with open(path, "r", encoding="utf-8", errors="replace") as f:
        return f.read()


def meta_guid(path):
    m = re.search(r"^guid:\s*([0-9a-f]{32})", read_text(path), re.M)
    return m.group(1) if m else None


def srgb_to_linear(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def parse_unity_mat(path):
    txt = read_text(path)
    out = {"name": re.search(r"^\s*m_Name:\s*(\S+)\s*$", txt, re.M).group(1), "path": path}
    for key in ("_BaseColor", "_OutlineColor", "_ShadowTint"):
        m = re.search(r"- %s:\s*\{r:\s*([-\d.eE]+),\s*g:\s*([-\d.eE]+),\s*b:\s*([-\d.eE]+),\s*a:\s*([-\d.eE]+)\}"
                      % key, txt)
        if m:
            out[key] = tuple(float(x) for x in m.groups())
    for key in ("_Exposure", "_Saturation", "_SpecularRoughness", "_FresnelMin", "_FresnelMax"):
        m = re.search(r"- %s:\s*([-\d.eE]+)" % key, txt)
        out[key] = float(m.group(1)) if m else None
    m = re.search(r"- _BaseMap:\s*\n\s*m_Texture:\s*\{fileID:\s*(\d+)", txt)
    out["has_texture"] = bool(m and int(m.group(1)) != 0)
    return out


def load_frog_native_mats():
    mats = {}
    for fn in sorted(os.listdir(FROG_MAT_DIR)):
        if fn.endswith(".mat") and not fn.endswith(".meta"):
            m = parse_unity_mat(os.path.join(FROG_MAT_DIR, fn))
            mats[m["name"]] = m
    return mats


WIDTH = {0: 4, 1: 2, 2: 1, 3: 4, 4: 2, 5: 1, 6: 1, 7: 2, 8: 2, 9: 4, 10: 2, 11: 1, 12: 1}


PYFMT = {0: "f", 1: "e", 2: "B", 3: "i", 4: "h", 5: "B", 6: "b", 7: "H", 8: "b", 9: "I",
         10: "h", 11: "B", 12: "b"}


NORMALIZED = {8: (127.0, -1.0), 10: (32767.0, -1.0), 5: (255.0, 0.0), 7: (65535.0, 0.0),
              11: (255.0, 0.0), 2: (255.0, 0.0)}


CHANNELS = ["position", "normal", "tangent", "color", "uv0", "uv1", "uv2", "uv3", "uv4",
            "uv5", "uv6", "uv7", "blend_weight", "blend_index"]


def _yi(txt, key, default=None):
    m = re.search(r"^\s*%s:\s*(-?\d+)\s*$" % re.escape(key), txt, re.M)
    return int(m.group(1)) if m else default


def _yhex(txt, key):
    m = re.search(r"^\s*%s:[ \t]*([0-9a-fA-F]*)[ \t]*$" % re.escape(key), txt, re.M)
    return m.group(1) if m else ""


def decode_unity_mesh(asset_path, keep_indices=True, require_readable=True):
    txt = read_text(asset_path)
    if _yi(txt, "m_MeshCompression", 0) != 0:
        raise RuntimeError("compressed mesh not supported: " + asset_path)
    if require_readable and _yi(txt, "m_IsReadable", 0) != 1:
        raise RuntimeError("mesh not readable: " + asset_path)
    name = re.search(r"^\s*m_Name:\s*(\S+)\s*$", txt, re.M).group(1)
    vcount = _yi(txt, "m_VertexCount")
    data_size = _yi(txt, "m_DataSize")
    raw = bytes.fromhex(_yhex(txt, "_typelessdata"))

    ch_block = txt.split("m_Channels:", 1)[1].split("m_DataSize:", 1)[0]
    channels = [tuple(int(x) for x in e) for e in re.findall(
        r"- stream:\s*(\d+)\s*\n\s*offset:\s*(\d+)\s*\n\s*format:\s*(\d+)\s*\n\s*dimension:\s*(\d+)",
        ch_block)]
    # Unity stores channel flags in the high nibble of dimension.
    channels = [(stream, offset, fmt, dimension & 15) for stream, offset, fmt, dimension in channels]
    if len(channels) < 14:
        raise RuntimeError("unexpected m_Channels count %d in %s" % (len(channels), asset_path))
    stride = max(off + WIDTH[fmt] * dim for (_, off, fmt, dim) in channels)
    if stride * vcount != data_size:
        raise RuntimeError("vertex stride %d * %d != m_DataSize %d in %s"
                           % (stride, vcount, data_size, asset_path))
    if len(raw) != data_size:
        raise RuntimeError("_typelessdata is %d bytes, expected %d in %s"
                           % (len(raw), data_size, asset_path))

    attrs = {}
    for ci, (_, off, fmt, dim) in enumerate(channels):
        if dim == 0:
            continue
        ch_name = CHANNELS[ci]
        if ch_name in ("blend_weight", "blend_index", "uv4", "uv5", "uv6", "uv7"):
            continue  # not needed for static sprite rendering
        try:
            vals = [struct.unpack_from("<%d%s" % (dim, PYFMT[fmt]), raw, i * stride + off)
                    for i in range(vcount)]
        except struct.error as exc:
            raise RuntimeError("%s channel %s fmt %d dim %d: %s" % (asset_path, ch_name, fmt, dim, exc))
        if fmt in NORMALIZED and ch_name in ("normal", "tangent", "color"):
            scale, shift = NORMALIZED[fmt]
            vals = [tuple((v * 2.0 - 1.0) if shift else (v / scale) for v in t) for t in vals]
        attrs[ch_name] = vals

    index_format = _yi(txt, "m_IndexFormat", 0)
    ib = bytes.fromhex(_yhex(txt, "m_IndexBuffer"))
    if index_format == 0:
        indices = list(struct.unpack("<%dH" % (len(ib) // 2), ib))
    else:
        indices = list(struct.unpack("<%dI" % (len(ib) // 4), ib))

    submeshes = []
    for m in re.finditer(
            r"- serializedVersion:\s*\d+\s*\n\s*firstByte:\s*(\d+)\s*\n\s*indexCount:\s*(\d+)\s*\n"
            r"\s*topology:\s*(\d+)\s*\n\s*baseVertex:\s*(\d+)\s*\n\s*firstVertex:\s*(\d+)\s*\n"
            r"\s*vertexCount:\s*(\d+)", txt):
        g = [int(x) for x in m.groups()]
        submeshes.append({"firstByte": g[0], "indexCount": g[1], "topology": g[2],
                          "baseVertex": g[3], "firstVertex": g[4], "vertexCount": g[5]})
    if not submeshes:
        raise RuntimeError("no submeshes parsed in " + asset_path)

    # ---- invariant checks ---------------------------------------------------------
    iw = 2 if index_format == 0 else 4
    total = 0
    for sm in submeshes:
        if sm["topology"] != 0:
            raise RuntimeError("%s: topology %d (only triangles supported)" % (asset_path, sm["topology"]))
        if sm["indexCount"] % 3:
            raise RuntimeError("%s: indexCount not divisible by 3" % asset_path)
        start = sm["firstByte"] // iw
        tri = indices[start: start + sm["indexCount"]]
        if len(tri) != sm["indexCount"]:
            raise RuntimeError("%s: index buffer truncated for submesh" % asset_path)
        if tri and max(tri) + sm["baseVertex"] >= vcount:
            raise RuntimeError("%s: index out of vertex range" % asset_path)
        total += sm["indexCount"]
    pos = attrs["position"]
    bb_min = [min(p[i] for p in pos) for i in range(3)]
    bb_max = [max(p[i] for p in pos) for i in range(3)]
    if not all(abs(v) < 1e4 for v in bb_min + bb_max):
        raise RuntimeError("%s: nonsensical position bounds" % asset_path)

    mesh = {
        "name": name,
        "asset": asset_path,
        "vertex_count": vcount,
        "index_count": len(indices),
        "index_format": "uint16" if index_format == 0 else "uint32",
        "stride": stride,
        "data_size": data_size,
        "channels": {CHANNELS[i]: {"offset": c[1], "format": c[2], "dimension": c[3]}
                     for i, c in enumerate(channels) if c[3]},
        "bounds_min": bb_min,
        "bounds_max": bb_max,
        "submeshes": submeshes,
        "attrs": attrs,
        "indices": indices if keep_indices else None,
    }
    return mesh


def reset_scene(bpy):
    bpy.ops.wm.read_factory_settings(use_empty=True)


def configure_render(bpy, size, samples, validate):
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    sc.cycles.device = "CPU"
    sc.cycles.samples = samples
    sc.cycles.use_adaptive_sampling = True
    sc.cycles.adaptive_threshold = 0.02 if validate else 0.005
    sc.cycles.max_bounces = 4
    sc.cycles.diffuse_bounces = 2
    sc.cycles.glossy_bounces = 2
    sc.cycles.transmission_bounces = 2
    sc.cycles.transparent_max_bounces = 8
    sc.cycles.use_denoising = not validate
    sc.cycles.use_persistent_data = True
    sc.render.threads_mode = "AUTO"
    sc.render.resolution_x = size
    sc.render.resolution_y = size
    sc.render.resolution_percentage = 100
    sc.render.film_transparent = True
    sc.render.filter_size = 1.2
    ims = sc.render.image_settings
    ims.file_format = "PNG"
    ims.color_mode = "RGBA"
    ims.color_depth = "8"
    ims.compression = 15
    # Linear materials -> exact palette colours; alpha stays straight so the editor can tint/scale.
    sc.view_settings.view_transform = "Standard"
    sc.view_settings.look = "None"
    sc.view_settings.exposure = 0.0
    sc.view_settings.gamma = 1.0


def make_material(bpy, name, rgb, roughness, coat=0.0, sheen=0.0, emission=0.0):
    mat = bpy.data.materials.get(name)
    if mat:
        return mat
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    if bsdf is None:
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        out = nt.nodes.get("Material Output") or nt.nodes.new("ShaderNodeOutputMaterial")
        nt.links.new(bsdf.outputs[0], out.inputs[0])
    mat.use_backface_culling = False   # Unity frog/toon materials are single sided; scene lighting is soft
                                     # so two-sided shading avoids dark interior walls on thin parts.
    rgba = (rgb[0], rgb[1], rgb[2], 1.0)
    bsdf.inputs["Base Color"].default_value = rgba
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = 0.0
    bsdf.inputs["IOR"].default_value = 1.45
    if "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = coat
        bsdf.inputs["Coat Roughness"].default_value = 0.15
    if "Sheen Weight" in bsdf.inputs:
        bsdf.inputs["Sheen Weight"].default_value = sheen
    if emission > 0:
        bsdf.inputs["Emission Color"].default_value = rgba
        bsdf.inputs["Emission Strength"].default_value = emission
    mat.diffuse_color = rgba
    return mat


def import_unity_mesh(bpy, mesh, rgb):
    """Rebuild the decoded Unity mesh 1:1 (positions, custom normals, UVs, triangles)."""
    me = bpy.data.meshes.new(mesh["name"])
    iw = 2 if mesh["index_format"] == "uint16" else 4
    faces = []
    for sm in mesh["submeshes"]:
        start = sm["firstByte"] // iw
        tri = mesh["indices"][start:start + sm["indexCount"]]
        bv = sm["baseVertex"]
        faces.extend((tri[i] + bv, tri[i + 1] + bv, tri[i + 2] + bv) for i in range(0, len(tri), 3))
    me.from_pydata([tuple(p) for p in mesh["attrs"]["position"]], [], faces)
    me.update()

    if "uv0" in mesh["attrs"]:
        uv = me.uv_layers.new(name="uv0")
        uvs = mesh["attrs"]["uv0"]
        for poly in me.polygons:
            for li in poly.loop_indices:
                u, v = uvs[me.loops[li].vertex_index][:2]
                uv.data[li].uv = (u, v)

    for p in me.polygons:
        p.use_smooth = True
    if "normal" in mesh["attrs"]:
        normals = mesh["attrs"]["normal"]
        try:  # per-vertex Unity normals as custom split normals (exact authored smoothing)
            me.normals_split_custom_set([tuple(normals[l.vertex_index][:3]) for l in me.loops])
        except Exception as exc:
            log("WARN custom normals unavailable (%s); smooth shading used" % exc)

    obj = bpy.data.objects.new(mesh["name"], me)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(make_material(bpy, "food|native", rgb, 0.5, coat=0.15, sheen=0.2))
    return [obj]


def world_points(objs):
    import mathutils
    pts = []
    for o in objs:
        mw = o.matrix_world
        pts.extend(mw @ v.co for v in o.data.vertices)
    return pts


def render_png(path):
    bpy = sys.modules["bpy"]
    os.makedirs(os.path.dirname(path), exist_ok=True)
    sc = bpy.context.scene
    sc.render.filepath = path
    bpy.ops.render.render(write_still=True)
    return path
