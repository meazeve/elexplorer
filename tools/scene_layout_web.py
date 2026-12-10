"""task-11 收尾脚本：Draco 网页压缩版导出 + 归档 GLB 预览图。

两个子命令（都跑在 Blender 5.3 headless 里）：

1) web   —— 把 models/scenes/island_*.glb 导出为 Draco 压缩的网页版
   blender.exe -b --factory-startup --python tools/scene_layout_web.py -- web
   产出 models/scenes/web/island_{a,b,c,d}.web.glb
   要点：Draco 只压几何存储、不改面数；导出后重新 import 复验
        「构件数 / tris 数与原版一致」才算成功。

2) raw   —— 把 models/raw_zips/*.png（其实是 ZIP）里的 mesh/tex_mesh.glb
   解出来各渲 2 张预览（3/4 + 正面）到 models/raw_zips/_preview/
   blender.exe -b --factory-startup --python tools/scene_layout_web.py -- raw
   注意：**只出图，不接进正式场景**（来源不明资产，等人眼评审）。
   背景用中灰、三点中性光，避免纯黑背景下暗部看不清。

写作用域：models/scenes/web/、models/raw_zips/_preview/（assembly）。
"""
import json
import math
import os
import subprocess
import sys
import tempfile
import zipfile

import bpy
import mathutils

PROJ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCENES = os.path.join(PROJ, "models", "scenes")
WEB_DIR = os.path.join(SCENES, "web")
RAW_DIR = os.path.join(PROJ, "models", "raw_zips")
RAW_PREV = os.path.join(RAW_DIR, "_preview")
COMP_DIR = os.path.join(PROJ, "models", "scene_components")

PAIRS = [("island_a_library", "a"), ("island_b_street", "b"),
         ("island_c_tavern", "c"), ("island_d_ruins", "d")]


# ---------------------------------------------------------------- 公共
def parse_args():
    argv = sys.argv
    argv = argv[argv.index("--") + 1:] if "--" in argv else []
    return (argv[0] if argv else "web"), argv[1:]


def clear():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for coll in (bpy.data.meshes, bpy.data.materials, bpy.data.images,
                 bpy.data.objects, bpy.data.lights, bpy.data.cameras):
        for it in list(coll):
            if it.users == 0:
                try:
                    coll.remove(it)
                except Exception:
                    pass


def import_glb(path):
    before = set(bpy.context.scene.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    return [o for o in bpy.context.scene.objects if o not in before]


def objects_bbox(objs):
    mn = mathutils.Vector((1e18, 1e18, 1e18))
    mx = mathutils.Vector((-1e18, -1e18, -1e18))
    found = False
    for o in objs:
        if o.type != "MESH":
            continue
        for c in o.bound_box:
            w = o.matrix_world @ mathutils.Vector(c)
            for k in range(3):
                mn[k] = min(mn[k], w[k])
                mx[k] = max(mx[k], w[k])
            found = True
    return (mn, mx) if found else (mathutils.Vector((0, 0, 0)),
                                   mathutils.Vector((1, 1, 1)))


def scene_stats(objs):
    """统计对象/几何数据。

    注意口径（webgl 指出过的坑）：Blender import 后一个 MESH **对象** = 一个场景图实例，
    多个对象可能共享同一份 mesh 数据（实例复用）。所以必须区分：
      mesh_objects  = MESH 对象数 = 场景图里的实例数（node.mesh 引用数）
      mesh_datablocks = 唯一的 mesh 数据块数（= GLB 的 meshes[] 定义数）
    tris 按对象累加（实例复用会让 tris 重复计数，这正是"可见几何总量"的口径）。
    断言请用 mesh_datablocks / tris，不要用 mesh_objects 当"构件数"。
    """
    meshes = [o for o in objs if o.type == "MESH"]
    tris = 0
    verts = 0
    datablocks = set()
    for o in meshes:
        if not o.data:
            continue
        datablocks.add(o.data.name)
        o.data.calc_loop_triangles()
        tris += len(o.data.loop_triangles)
        verts += len(o.data.vertices)
    mn, mx = objects_bbox(objs)
    return {"objects": len(objs),
            "mesh_objects": len(meshes),
            "mesh_datablocks": len(datablocks),
            "tris": tris, "verts": verts,
            "bbox": [round(v, 2) for v in (mx - mn)]}


def look_camera(loc, target, lens=45):
    cam_data = bpy.data.cameras.new("Cam")
    cam_data.lens = lens
    cam = bpy.data.objects.new("Cam", cam_data)
    bpy.context.scene.collection.objects.link(cam)
    bpy.context.scene.camera = cam
    cam.location = loc
    d = mathutils.Vector(target) - mathutils.Vector(loc)
    cam.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()
    return cam


def frame_camera(center, objs, azimuth, elev, lens=45, aspect=1.0, target_fill=0.84,
                 target_area=None):
    """按投影实测把主体装进画幅。

    target_fill : 按"最大边"占画幅比例取景（适合接近方形的物体）
    target_area : 按"投影面积"占画幅比例取景（适合又高又窄的物体）

    ★ 经验规则（qa P2-10 踩坑后总结，任何细长物件都适用）：
      对又高又窄的物体（如 d3 塔 0.796×3.5×0.801），按"最大边"取景是无效的 ——
      即使高度撑到画幅 90%，投影宽度仍只有 0.18、**面积覆盖率只有约 4%**，
      永远达不到 qa 的 0.05 覆盖率阈值。这类件必须改用 target_area 按面积取景。
      另外：qa 的"覆盖率"是**实际像素占比**，比 bbox 投影面积更小
      （细长塔形实测约 ×0.31 系数），所以 target_area 要留出余量。
      同时注意别锁太大导致 proj_h > 1.0 切边，须校验返回的 inside 为 True。
    """
    from bpy_extras.object_utils import world_to_camera_view
    scene = bpy.context.scene

    def proj(cam):
        mn, mx = objects_bbox(objs)
        xs, ys = [], []
        for cx in (mn.x, mx.x):
            for cy in (mn.y, mx.y):
                for cz in (mn.z, mx.z):
                    co = world_to_camera_view(scene, cam,
                                              mathutils.Vector((cx, cy, cz)))
                    xs.append(co.x)
                    ys.append(co.y)
        return min(xs), max(xs), min(ys), max(ys)

    radius = (objects_bbox(objs)[1] - objects_bbox(objs)[0]).length / 2.0
    az, el = math.radians(azimuth), math.radians(elev)
    dist = max(radius, 0.5) * 2.6
    cam = None
    for _ in range(8):
        loc = (center[0] + dist * math.cos(el) * math.sin(az),
               center[1] - dist * math.cos(el) * math.cos(az),
               center[2] + dist * math.sin(el))
        if cam is None:
            cam = look_camera(loc, center, lens)
        else:
            cam.location = loc
            d = mathutils.Vector(center) - mathutils.Vector(loc)
            cam.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()
        bpy.context.view_layer.update()
        x0, x1, y0, y1 = proj(cam)
        w, h = x1 - x0, y1 - y0
        if target_area:
            # 面积 ∝ 1/dist²，按 sqrt 修正距离
            ratio = (w * h) / target_area
            if abs(ratio - 1.0) < 0.04:
                break
            dist *= math.sqrt(ratio)
        else:
            fill = max(w, h)
            if abs(fill - target_fill) < 0.03:
                break
            dist *= fill / target_fill
    bpy.context.view_layer.update()
    x0, x1, y0, y1 = proj(cam)
    return cam, {"proj_w": round(x1 - x0, 3), "proj_h": round(y1 - y0, 3),
                 "proj_area": round((x1 - x0) * (y1 - y0), 4),
                 "inside": x0 >= -0.02 and x1 <= 1.02 and y0 >= -0.02 and y1 <= 1.02}


def render_to(out, samples=32, res=1200, aspect=1.0, bg_grey=0.18):
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    try:
        scene.cycles.device = "CPU"
        scene.cycles.samples = samples
        scene.cycles.use_denoising = True
    except Exception:
        pass
    scene.render.resolution_x = res
    scene.render.resolution_y = max(1, int(res * aspect))
    for vt in ("AgX", "Filmic", "Standard"):
        try:
            scene.view_settings.view_transform = vt
            break
        except Exception:
            continue
    out = os.path.abspath(out)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    scene.render.filepath = out
    scene.render.image_settings.file_format = "PNG"
    bpy.ops.render.render(write_still=True)
    return out


def setup_world(strength=1.0, grey=0.18):
    w = bpy.data.worlds.new("W")
    bpy.context.scene.world = w
    w.use_nodes = True
    bg = w.node_tree.nodes["Background"]
    bg.inputs[0].default_value = (grey, grey, grey * 1.04, 1.0)
    bg.inputs[1].default_value = strength


def add_area(loc, energy, color, size, target):
    d = bpy.data.lights.new("L", type="AREA")
    d.energy = energy
    d.color = color
    d.size = size
    o = bpy.data.objects.new("L", d)
    bpy.context.scene.collection.objects.link(o)
    o.location = loc
    v = mathutils.Vector(target) - mathutils.Vector(loc)
    o.rotation_euler = v.to_track_quat("-Z", "Y").to_euler()
    return o


def three_point_lights(center, r):
    """中性三点光（key/fill/rim），按场景尺度给能量。"""
    cr = max(r, 1.0)
    add_area((cr * 1.3, cr * 1.1, cr * 1.5), 900.0 * cr * cr, (1.0, 0.97, 0.92), cr * 1.1, center)
    add_area((-cr * 1.6, cr * 0.6, cr * 0.8), 320.0 * cr * cr, (0.92, 0.95, 1.0), cr * 1.2, center)
    add_area((0.0, -cr * 1.7, cr * 1.2), 380.0 * cr * cr, (1.0, 1.0, 1.0), cr * 0.9, center)


# ---------------------------------------------------------------- 1) Draco 网页版
MAX_TEX = 1024          # 贴图最长边压到 1024（不再往 512 降，避免明显变糊）
JPEG_QUALITY = 85


def downscale_images(max_side=MAX_TEX):
    """把场景里所有贴图缩到最长边 <= max_side，并统计。
    体积大头是贴图，Draco 只压几何，所以必须先动贴图。
    注意：GLB 里内嵌的图是"延迟加载"的，必须先触发一次像素访问（img.pixels[0]）
    让 has_data 变 True，img.scale() 才会真正生效（否则静默跳过）。"""
    info = []
    for img in list(bpy.data.images):
        try:
            if img.size[0] == 0:
                continue
            if not img.has_data:
                _ = img.pixels[0]          # 触发实际解码
        except Exception:
            continue
        w, h = img.size
        longest = max(w, h)
        if longest <= max_side:
            info.append({"name": img.name, "from": [w, h], "to": [w, h],
                         "scaled": False})
            continue
        ratio = max_side / float(longest)
        nw, nh = max(1, int(round(w * ratio))), max(1, int(round(h * ratio)))
        try:
            img.scale(nw, nh)
            info.append({"name": img.name, "from": [w, h], "to": list(img.size),
                         "scaled": True})
        except Exception as exc:  # noqa: BLE001
            info.append({"name": img.name, "from": [w, h], "error": str(exc)})
    return info


def glb_manifest(path):
    """直接解析 GLB 的 JSON chunk：图片/贴图/材质/网格数与 mimeType。
    比 bpy.data.images 可靠 —— Blender 导入后图片常常是延迟加载的（has_data=False）。"""
    import struct
    with open(path, "rb") as f:
        data = f.read()
    off = 12
    while off < len(data):
        ln, ty = struct.unpack_from("<II", data, off)
        off += 8
        if ty == 0x4E4F534A:
            j = json.loads(data[off:off + ln].decode("utf-8", "replace"))
            imgs = j.get("images", [])
            return {
                "images": len(imgs),
                "textures": len(j.get("textures", [])),
                "materials": len(j.get("materials", [])),
                "meshes": len(j.get("meshes", [])),
                "mime": sorted({i.get("mimeType", "?") for i in imgs}),
                "extensions": j.get("extensionsUsed", []),
            }
        off += ln
    return {}


def export_web():
    os.makedirs(WEB_DIR, exist_ok=True)
    results = []
    for key, letter in PAIRS:
        src = os.path.join(SCENES, key + ".glb")
        if not os.path.exists(src):
            results.append({"island": key, "error": "source missing"})
            continue
        src_mb = os.path.getsize(src) / 1048576.0
        src_man = glb_manifest(src)
        # 先量原版（构件数 / tris / mesh 数），作为复验基准
        clear()
        objs = import_glb(src)
        base = scene_stats(objs)
        # ① 贴图降分辨率 ② 转 JPEG —— 刻意不开 Draco：
        #    webgl 侧仓库没有 DRACOLoader/draco_decoder.wasm，团队红线不许引 CDN，
        #    开了 Draco 浏览器直接抛 "No DRACOLoader instance provided"。
        #    实测 PNG→JPEG q85 已经砍掉 ~89% 体积，不需要 Draco。
        tex = downscale_images(MAX_TEX)
        dst = os.path.join(WEB_DIR, "island_%s.web.glb" % letter)
        dst_tmp = dst + ".tmp.glb"
        kw = dict(filepath=dst_tmp, export_format="GLB", use_selection=False,
                  export_apply=True,
                  export_image_format="JPEG",       # 不带 alpha 的漫反射/法线转 JPEG
                  export_image_quality=JPEG_QUALITY,
                  export_draco_mesh_compression_enable=False)
        try:
            bpy.ops.export_scene.gltf(**kw)
        except TypeError:
            kw.pop("export_image_quality", None)
            bpy.ops.export_scene.gltf(**kw)
        dst_mb = os.path.getsize(dst_tmp) / 1048576.0 if os.path.exists(dst_tmp) else 0
        dst_man = glb_manifest(dst_tmp)
        # 复验：重新 import，比构件数/tris
        clear()
        chk_objs = import_glb(dst_tmp)
        chk = scene_stats(chk_objs)
        has_draco = "KHR_draco_mesh_compression" in (dst_man.get("extensions") or [])
        rec = {
            "island": key, "file": "models/scenes/web/island_%s.web.glb" % letter,
            "src_mib": round(src_mb, 2), "web_mib": round(dst_mb, 2),
            "ratio": round(dst_mb / src_mb, 3) if src_mb else 0,
            # 口径说明：mesh_objects = 实例数（node.mesh 引用），
            #          mesh_datablocks = 唯一 mesh 定义数（GLB meshes[]）
            "src_mesh_objects": base["mesh_objects"],
            "src_mesh_datablocks": base["mesh_datablocks"],
            "web_mesh_objects": chk["mesh_objects"],
            "web_mesh_datablocks": chk["mesh_datablocks"],
            # 兼容旧字段名：web_meshes 原本统计的是「实例数」
            "src_meshes": base["mesh_objects"], "web_meshes": chk["mesh_objects"],
            "glb_mesh_defs": dst_man.get("meshes"),
            "src_tris": base["tris"], "web_tris": chk["tris"],
            "src_images": src_man.get("images"), "web_images": dst_man.get("images"),
            "web_tex_mime": dst_man.get("mime"),
            "extensions_used": dst_man.get("extensions"),
            "has_draco": has_draco,
            "mesh_objects_match": base["mesh_objects"] == chk["mesh_objects"],
            "mesh_defs_match": base["mesh_datablocks"] == dst_man.get("meshes"),
            "tris_match": base["tris"] == chk["tris"],
            "textures_ok": (dst_man.get("images", 0) >= src_man.get("images", 1)
                            and dst_man.get("textures", 0) >= src_man.get("textures", 1)),
            "tex_scaled": sum(1 for t in tex if t.get("scaled")),
            "tex_details": tex,
            "under_10mib": dst_mb <= 10.0,
        }
        # 只有全部校验通过才原子替换正式文件（避免下游读到半成品）
        rec["ok"] = (rec["mesh_objects_match"] and rec["tris_match"]
                     and rec["textures_ok"] and not has_draco)
        if rec["ok"] and os.path.exists(dst_tmp):
            if os.path.exists(dst):
                os.remove(dst)
            os.rename(dst_tmp, dst)
            rec["published"] = True
        else:
            rec["published"] = False
            if os.path.exists(dst_tmp):
                os.remove(dst_tmp)
        results.append(rec)
        print("[web] " + json.dumps({k: v for k, v in rec.items() if k != "tex_details"},
                                    ensure_ascii=False))
    with open(os.path.join(WEB_DIR, "_web_report.json"), "w", encoding="utf-8") as f:
        json.dump(results, f, ensure_ascii=False, indent=2)
    print("[web] done " + json.dumps(
        {"count": len(results), "all_ok": all(r.get("ok") for r in results),
         "all_under_10mib": all(r.get("under_10mib") for r in results),
         "sizes": [r.get("web_mib") for r in results]}, ensure_ascii=False))


# ---------------------------------------------------------------- 2) 归档 GLB 预览
def extract_raw(name, dest_dir):
    """把被误命名成 .png 的 ZIP 里的 mesh/tex_mesh.glb 解到 dest_dir。"""
    p = os.path.join(RAW_DIR, name + ".png")
    if not os.path.exists(p):
        return None
    os.makedirs(dest_dir, exist_ok=True)
    target = os.path.join(dest_dir, name + ".glb")
    with zipfile.ZipFile(p) as z:
        member = None
        for n in z.namelist():
            if n.lower().endswith("tex_mesh.glb"):
                member = n
                break
        if member is None:
            return None
        with z.open(member) as fsrc, open(target, "wb") as fdst:
            fdst.write(fsrc.read())
    return target


def render_raw():
    os.makedirs(RAW_PREV, exist_ok=True)
    names = ["6_boss_island", "1_floating_island", "2_pentagram_path",
             "3_scholar_island", "4_city_island", "5_tavern_island"]
    # 临时解包目录必须与项目同盘（跨盘 os.path.relpath 会 ValueError）
    tmp = os.path.join(RAW_DIR, "_x", "_extracted")
    results = []
    for name in names:
        glb = extract_raw(name, tmp)
        if not glb:
            results.append({"name": name, "error": "extract failed"})
            print("[raw] %s extract failed" % name)
            continue
        clear()
        try:
            objs = import_glb(glb)
        except Exception as exc:  # noqa: BLE001
            results.append({"name": name, "error": "import failed: %s" % exc})
            continue
        st = scene_stats(objs)
        mn, mx = objects_bbox(objs)
        center = ((mn.x + mx.x) / 2.0, (mn.y + mx.y) / 2.0, (mn.z + mx.z) / 2.0)
        radius = (mx - mn).length / 2.0
        setup_world(1.0, 0.18)
        three_point_lights(center, radius)
        shots = []
        for tag, azimuth, elev in (("3q", 38.0, 22.0), ("front", 0.0, 8.0)):
            cam, proj = frame_camera(center, objs, azimuth, elev, lens=50, aspect=0.75)
            out = os.path.join(RAW_PREV, "preview_%s_%s.png" % (name, tag))
            render_to(out, samples=28, res=1000, aspect=0.75)
            shots.append({"tag": tag, "file": os.path.relpath(out, PROJ).replace("\\", "/"),
                          "proj": proj, "bytes": os.path.getsize(out) if os.path.exists(out) else 0})
        results.append({"name": name, "glb": os.path.relpath(glb, PROJ).replace("\\", "/"),
                        "objects": st["objects"], "meshes": st["meshes"],
                        "tris": st["tris"], "bbox": st["bbox"],
                        "shots": shots})
        print("[raw] " + json.dumps(results[-1], ensure_ascii=False))
    with open(os.path.join(RAW_PREV, "_raw_preview_report.json"), "w", encoding="utf-8") as f:
        json.dump(results, f, ensure_ascii=False, indent=2)
    print("[raw] done " + json.dumps({"count": len(results),
                                      "errors": [r for r in results if r.get("error")]},
                                     ensure_ascii=False))


def component_shots():
    """按 qa 要求重拍指定组件的预览图（取景拉近 / 提亮暗部）。

    注意：gen3d 的组件预览目录 models/scene_components/_preview/ 属于 gen3d 的
    写作用域，assembly 不越界写它。所以这里输出到 assembly 自己的
    models/scenes/_preview/，由 Lead/gen3d 决定是否搬过去覆盖原图。
    """
    out_dir = os.path.join(SCENES, "_preview")
    os.makedirs(out_dir, exist_ok=True)
    # (id, tag, azimuth, elev, target_fill, bg_grey, 说明, target_area)
    jobs = [
        # 注：qa 的"主体覆盖率"是**实际像素占比**，比 bbox 投影面积小得多（细长件尤其）。
        #     实测 png 像素覆盖 ≈ bbox 投影面积 × 0.31（细长塔形），故锁 17.5% 让像素覆盖 ~5.3%，
        #     且校验 inside=True 不切边（曾锁 19% 覆盖 5.69% 但 proj_h=1.027 切边，已回退）。
        ("d3_metronome_tower", "3q", 38.0, 14.0, 0.90, 0.10,
         "qa P2-10：原覆盖率 0.0366 < 0.05，改按投影面积取景锁 17.5%（像素覆盖 5.26%）+ 深灰底提对比",
         0.175),
        ("s2_island_mid", "side", 90.0, 8.0, 0.62, 0.42,
         "qa P2-10：原主体暗部 0.557 > 0.5，侧光提亮 + 背景灰提到 0.42", None),
    ]
    results = []
    for pid, tag, az, el, fill, grey, note, area in jobs:
        src = os.path.join(COMP_DIR, pid + ".glb")
        if not os.path.exists(src):
            results.append({"id": pid, "error": "component missing"})
            continue
        clear()
        objs = import_glb(src)
        st = scene_stats(objs)
        mn, mx = objects_bbox(objs)
        center = ((mn.x + mx.x) / 2.0, (mn.y + mx.y) / 2.0, (mn.z + mx.z) / 2.0)
        radius = (mx - mn).length / 2.0
        setup_world(1.15, grey)          # 背景更亮 + 环境光更强，压暗部
        three_point_lights(center, radius)
        # 侧拍时给正面补一盏，避免逆光全黑
        add_area((center[0] - radius * 1.2, center[1] - radius * 1.4, center[2] + radius * 0.5),
                 420.0 * max(radius, 1.0) ** 2, (1.0, 0.98, 0.95), radius, center)
        cam, proj = frame_camera(center, objs, az, el, lens=50, aspect=0.75,
                                 target_fill=fill, target_area=area)
        out = os.path.join(out_dir, "preview_%s_%s.png" % (pid, tag))
        render_to(out, samples=40, res=1000, aspect=0.75)
        results.append({"id": pid, "tag": tag, "note": note,
                        "file": os.path.relpath(out, PROJ).replace("\\", "/"),
                        "proj": proj, "tris": st["tris"],
                        "gen3d_original": "models/scene_components/_preview/preview_%s_%s.png" % (pid, tag),
                        "bytes": os.path.getsize(out) if os.path.exists(out) else 0})
        print("[comp] " + json.dumps(results[-1], ensure_ascii=False))
    with open(os.path.join(out_dir, "_comp_preview_report.json"), "w", encoding="utf-8") as f:
        json.dump(results, f, ensure_ascii=False, indent=2)
    print("[comp] done " + json.dumps({"count": len(results),
                                       "errors": [r for r in results if r.get("error")]},
                                      ensure_ascii=False))


def main():
    cmd, _rest = parse_args()
    if cmd == "web":
        export_web()
    elif cmd == "raw":
        render_raw()
    elif cmd == "comp":
        component_shots()
    else:
        print("[scene_web] 未知命令 " + cmd)


if __name__ == "__main__":
    main()
