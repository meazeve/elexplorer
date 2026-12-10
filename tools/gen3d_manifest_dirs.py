# -*- coding: utf-8 -*-
"""为 models/{blockout,opening,rigged,island} 四个目录生成机读清单（manifest）。

背景：项目原有清单只有 models/generated/_manifest_3d.json（23 件）和
models/dance/_manifest_luxi.json（14 条），四个主要资产目录此前**零清单**——
接手时无法回答"这个文件是终版还是中间产物""谁在用""哪来的"。

设计原则
--------
1. **数字全部现场计算**（字节/SHA256/顶点/面数/贴图/骨骼/动画），不吃旧文档的二手数字；
   文档里记的数字只在 note 里作对照，并注明差异。
2. **来源（taskId）只写有台账证据的**。查不到就写 "unknown"，并在 evidence 里说明
   查过哪些台账；程序化建模的写 "n/a"。**绝不编造对应关系。**
3. **只读模型、只写清单**，不改动任何 glb。
4. 字段命名/单位/风格沿用 models/generated/_manifest_3d.json。

用法：
  python tools/gen3d_manifest_dirs.py            # 生成 4 份清单
  python tools/gen3d_manifest_dirs.py --dry-run   # 只打印统计，不写文件
"""
import hashlib
import json
import sys
from datetime import datetime
from pathlib import Path

PROJ = Path(__file__).resolve().parent.parent
MODELS = PROJ / "models"

TASK_LEDGER_NOTE = (
    "已查台账：tools/gen3d_tasks.json（17 条，含 name→taskId）、"
    "tools/tasks.json（旧 API 台账快照，total=41 但只存了 20 条，且不含产物文件名）、"
    "3D化说明.md / 3D资产与动画管线说明.md / 3D生成报告.md / 3D生成报告_完整版.md"
)
LEDGER_BLIND = (TASK_LEDGER_NOTE + "。以上台账均无「该文件 ← taskId」的对应记录，"
                "且 tools/tasks.json 不含产物文件名、无法反查，故记 unknown 而不是编一个数字")

# --------------------------------------------------------------------------- #
# GLB 解析（含三角面数；glb_info.py 不含 triangles，这里补上）
# --------------------------------------------------------------------------- #
def read_glb(path: Path) -> dict:
    import struct
    data = path.read_bytes()
    if data[:4] != b"glTF":
        raise ValueError("不是 GLB")
    offset = 12
    while offset < len(data):
        chunk_len, chunk_type = struct.unpack_from("<II", data, offset)
        offset += 8
        chunk = data[offset:offset + chunk_len]
        offset += chunk_len
        if chunk_type == 0x4E4F534A:
            return json.loads(chunk.decode("utf-8", errors="replace"))
    raise ValueError("无 JSON chunk")


def stats(path: Path) -> dict:
    j = read_glb(path)
    meshes = j.get("meshes", [])
    accs = j.get("accessors", [])
    verts = tris = prims = 0
    for m in meshes:
        for p in m.get("primitives", []):
            prims += 1
            attrs = p.get("attributes", {})
            pos = attrs.get("POSITION")
            if pos is not None:
                verts += accs[pos].get("count", 0)
            mode = p.get("mode", 4)
            if mode != 4:            # 非三角形
                continue
            idx = p.get("indices")
            if idx is not None:
                tris += accs[idx].get("count", 0) // 3
            elif pos is not None:
                tris += accs[pos].get("count", 0) // 3
    skins = j.get("skins", [])
    anims = j.get("animations", [])
    ext_used = j.get("extensionsUsed", []) or []
    bones = sum(len(s.get("joints", [])) for s in skins)
    st = path.stat()
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return {
        "bytes": st.st_size,
        "mb": round(st.st_size / 1048576, 2),
        "triangles": tris,
        "vertices": verts,
        "primitives": prims,
        "materials": len(j.get("materials", [])),
        "textures": len(j.get("textures", [])),
        "images": len(j.get("images", [])),
        "draco": any("draco" in e.lower() for e in ext_used),
        "skins": len(skins),
        "bones": bones,
        "animations": len(anims),
        "animNames": [a.get("name", "?") for a in anims],
        "static": (len(skins) == 0 and len(anims) == 0),
        "sha256_16": h.hexdigest()[:16],
    }


def file_digest(path: Path) -> dict:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return {"bytes": path.stat().st_size,
            "mb": round(path.stat().st_size / 1048576, 2),
            "sha256_16": h.hexdigest()[:16]}


CONVENTIONS = {
    "units": "米",
    "up": "glTF +Y",
    "stele_facing": "-Z",
    "stele_origin": "底面 y=0，XZ 居中",
    "island_origin": "顶面 y=0，XZ 居中，岛体向 -Y 延伸",
    "inherited_from": "models/generated/_manifest_3d.json（字段命名与单位保持一致）",
}

# --------------------------------------------------------------------------- #
# 来源与状态（人工核实；taskId 只写有证据的）
# --------------------------------------------------------------------------- #
UNKNOWN = {"taskId": "unknown", "capability": "unknown", "evidence": LEDGER_BLIND}

# 说明：「已接入」的判定方式 = 在 adventure/*.js、opening.js、index.html 里 grep 到该路径
P = {
    # ---------------- blockout ----------------
    "models/blockout/altar.glb": dict(
        title="出生岛中心石台（祭坛）",
        status="已接入：adventure/world.js:386（缩放 3.9988、高 1.93，见 PRD.md:240）",
        gen=UNKNOWN),
    "models/blockout/baton.glb": dict(
        title="指挥棒（世界道具）",
        status="已接入：adventure/world.js:466",
        gen=UNKNOWN),
    "models/blockout/bridge_arch_glb.glb": dict(
        title="桥拱（场景件）",
        status="未接入：adventure/*.js 与 opening.js 内均无该路径引用（grep 确认）",
        gen=UNKNOWN),
    "models/blockout/metronome.glb": dict(
        title="节拍器地标",
        status="已接入：adventure/world.js:440",
        gen={"taskId": "unknown", "capability": "text-to-3d",
             "evidence": "3D化说明.md §二 表第 2 行：节拍器 metronome.glb，text-to-3D，"
                         "10.93 MB / 11,485 顶点 —— 与该文件实测完全一致，可确认是同一件；"
                         "但该行 taskId 一列记的是「—」，故 taskId 记 unknown"}),
    "models/blockout/pendant.glb": dict(
        title="三瓣挂坠（主线解谜道具）",
        status="已接入：adventure/world.js:246（pendant_shard）",
        gen={"taskId": "unknown", "capability": "text-to-3d",
             "evidence": "3D化说明.md §二 表第 3 行：三瓣挂坠 pendant.glb，text-to-3D，"
                         "9.25 MB / 9,982 顶点 —— 与该文件实测完全一致；该行 taskId 记为「—」"}),
    "models/blockout/pillar.glb": dict(
        title="断柱（三岛边缘）",
        status="已接入：adventure/world.js:410",
        gen=UNKNOWN),
    "models/blockout/stele.glb": dict(
        title="断碑 / 石板（主交付，已接入游戏）",
        status="已接入：adventure/index.js:1056；美术评价见 3D生成报告.md §3（碑面偏空白）",
        gen={"taskId": "8142742", "capability": "image-to-3d",
             "evidence": "models/generated/_manifest_3d.json（key=stele）与 3D生成报告.md §4 表均为 8142742"}),
    "models/blockout/stele_alt_dark.glb": dict(
        title="石碑压暗材质变体",
        status="备选，未采用（3D生成报告_完整版.md 第七节第 2 条）",
        gen={"taskId": "8142742", "capability": "image-to-3d（材质压暗派生，非独立生成）",
             "evidence": "3D生成报告_完整版.md 第 19 行：石碑（压暗材质版）taskId 记 8142742，与 stele 同源"}),
    "models/blockout/stele_b.glb": dict(
        title="断碑 变体 B（AI 概念图版，人眼认为美术更达标）",
        status="备选；是否升为游戏主碑待 Lead 决策（3D生成报告.md §1）",
        gen={"taskId": "8143031", "capability": "image-to-3d",
             "evidence": "models/generated/_manifest_3d.json（key=stele_b）与 3D生成报告_完整版.md 第 15 行"}),
    "models/blockout/windchime.glb": dict(
        title="风铃（聆月据点道具）",
        status="已接入：adventure/world.js:467",
        gen=UNKNOWN),

    # ---------------- opening ----------------
    "models/opening/luxi.glb": dict(
        title="律析 · 静态模型（开场演出用）",
        status="已接入：opening.js:26 + adventure/index.js:41",
        gen={"taskId": "8017029", "capability": "image-to-3d",
             "evidence": "3D化说明.md §二 表：models/opening/luxi.glb 10.07MB / 18,082 顶点 / taskId 8017029"}),
    "models/opening/aliu.glb": dict(
        title="阿琉 · 静态模型（开场演出用）",
        status="已接入：opening.js:27 + adventure/index.js:42",
        gen={"taskId": "8017253", "capability": "image-to-3d",
             "evidence": "3D化说明.md §二 表：aliu.glb 9.74MB / 16,371 顶点 / taskId 8017253"}),
    "models/opening/lingyue.glb": dict(
        title="聆月 · 静态模型（开场演出用）",
        status="已接入：opening.js:28 + adventure/index.js:43",
        gen={"taskId": "8018007", "capability": "image-to-3d",
             "evidence": "3D化说明.md §二 表：lingyue.glb 8.75MB / 18,442 顶点 / taskId 8018007"}),
    "models/opening/shard.glb": dict(
        title="乐符碎片（开场三碎片）",
        status="已接入：opening.js:29",
        gen={"taskId": "8018061", "capability": "text-to-3d",
             "evidence": "3D化说明.md §二 表：shard.glb 6.88MB / 9,372 顶点 / taskId 8018061"}),
    "models/opening/note_full.glb": dict(
        title="完整乐符（开场合体 / 高岛乐符雕塑）",
        status="已接入：opening.js:30；adventure/world.js:193 仍是占位注释（「后续换 note_full.glb」）",
        gen={"taskId": "8018542", "capability": "text-to-3d",
             "evidence": "3D化说明.md §二 表：note_full.glb / taskId 8018542（该表记 8.83MB，"
                         "实测 8.62MB，差 0.21MB，疑后续重新导出，以本清单实测为准）"}),
    "models/opening/crystal.glb": dict(
        title="发光水晶（note_shard 物品模型）",
        status="已接入：adventure/world.js:245（index.js:385 注释称「用 Aholo 生成的 crystal.glb」）",
        gen=UNKNOWN),
    "models/opening/singer.glb": dict(
        title="无名歌者 · 单体模型（终局形态）",
        status="未接入：opening.js 的 ASSETS 里没有 singer，仅 开场3D动画提示词.md 的计划中出现；"
               "现用「三少女重叠合拢」编排替代（3D化说明.md §三）",
        gen={"taskId": "unknown", "capability": "image-to-3d",
             "evidence": "3D资产与动画管线说明.md §二 表第 1 行：无名歌者 singer.glb，image-to-3D 单视图，"
                         "8.66MB / 22,340 顶点（与该文件实测一致），但 taskId 一列记「—」；"
                         "同文记载「之前失败 2 次，换 Key 后成功」"}),
    "models/opening/singer_apose.glb": dict(
        title="无名歌者 · A-Pose 重出版（为绑骨准备）",
        status="未接入；曾上传换公网 URL（tools/glb_urls.json 有记录），绑骨结果未产出",
        gen={"taskId": "unknown", "capability": "image-to-3d",
             "evidence": LEDGER_BLIND + "；tools/glb_urls.json 显示该文件确实进过后处理链路"}),
    "models/opening/lingyue_apose.glb": dict(
        title="聆月 · A-Pose 重出版（高模 266,568 顶点）",
        status="已作为 lingyue_rigged.glb 的绑骨基准（3D资产与动画管线说明.md §4.3 明确要求用它而非旧静态版）",
        gen={"taskId": "unknown", "capability": "image-to-3d",
             "evidence": LEDGER_BLIND}),

    # ---------------- island ----------------
    "models/island/island_platform.glb": dict(
        title="浮空岛平台（当前游戏主岛）",
        status="已接入：adventure/world.js:517（DEFAULT_ISLAND_MODEL，7 座实例）",
        gen={"taskId": "8142745", "capability": "image-to-3d（G1 双视图 imgs）",
             "evidence": "models/generated/_manifest_3d.json（key=island）+ 3D生成报告.md §4 表 + tools/gen3d_tasks.json(island_pil)"}),
    "models/island/island_platform_ai.glb": dict(
        title="浮空岛 · AI 概念图版（A/B 备选）",
        status="未接入；A/B 备选（3D生成报告_完整版.md §8.2）",
        gen={"taskId": "8144196", "capability": "image-to-3d",
             "evidence": "models/generated/_manifest_3d.json（key=island_ai）+ 3D生成报告_完整版.md 第 17 行"}),
    "models/island/island_platform_ai_lifted.glb": dict(
        title="浮空岛 · AI 版 + 暗部校正 + 抬升（当前运行时开关版）",
        status="已接入为运行时开关：adventure/world.js:522（?island=ai 或 localStorage bn_adv_island_model）",
        gen={"taskId": "8144196", "capability": "image-to-3d + Blender 抬升后处理",
             "evidence": "3D生成报告_完整版.md 第 18 行（taskId 8144196，与本文件的 AI 源同源；"
                         "抬升/压暗为本地 Blender 后处理，无独立 taskId）"}),
    "models/island/notes/note_whole.glb": dict(
        title="全音符（空心符头，无符干）", status="未接入：待替换 world_extension.js 的程序化环岛（实测报告-跳舞与情绪反馈.md:184）",
        gen={"taskId": "n/a", "capability": "procedural-modeling",
             "evidence": "tools/gen3d_notes.py（Blender 程序化建模，非生成服务任务；3D生成报告_完整版.md 第十二节亦记为「程序化建模」）"}),
    "models/island/notes/note_half.glb": dict(
        title="二分音符（空心符头 + 符干）", status="未接入：同上",
        gen={"taskId": "n/a", "capability": "procedural-modeling", "evidence": "tools/gen3d_notes.py"}),
    "models/island/notes/note_quarter.glb": dict(
        title="四分音符（实心符头 + 符干）", status="未接入：同上",
        gen={"taskId": "n/a", "capability": "procedural-modeling", "evidence": "tools/gen3d_notes.py"}),
    "models/island/notes/note_eighth.glb": dict(
        title="八分音符（+1 符尾）", status="未接入：同上",
        gen={"taskId": "n/a", "capability": "procedural-modeling", "evidence": "tools/gen3d_notes.py"}),
    "models/island/notes/note_sixteenth.glb": dict(
        title="十六分音符（+2 符尾）", status="未接入：同上",
        gen={"taskId": "n/a", "capability": "procedural-modeling", "evidence": "tools/gen3d_notes.py"}),
    "models/island/notes/note_beamed.glb": dict(
        title="双八分音符（两符头 + 符杠）", status="未接入：同上",
        gen={"taskId": "n/a", "capability": "procedural-modeling", "evidence": "tools/gen3d_notes.py"}),

    # ---------------- rigged ----------------
    "models/rigged/luxi_rigged.glb": dict(
        title="律析 · 绑骨基准模型（52 根 Mixamo 骨骼）",
        status="绑骨基准：被换装材质重绘（8150892）与 retarget 当输入用；游戏实际播的是下面 5 个 clip",
        gen={"taskId": "8060735", "capability": "auto-rig",
             "evidence": "3D资产与动画管线说明.md §二 表第 4 行（taskId 8060735，skins=1，52 骨骼）+ tools/tasks.json"}),
    "models/rigged/luxi_idle_animation.glb": dict(
        title="律析 · Idle_Loop（待机）", status="已接入：adventure/index.js:53",
        gen={"taskId": "8061785", "capability": "animation-retarget（Idle_Loop）",
             "evidence": "3D资产与动画管线说明.md §二 表第 6 行 + tools/tasks.json(8061785)"}),
    "models/rigged/luxi_talking_animation.glb": dict(
        title="律析 · Idle_Talking_Loop（说话）", status="已接入：adventure/index.js:54",
        gen={"taskId": "8061788", "capability": "animation-retarget（Idle_Talking_Loop）",
             "evidence": "3D资产与动画管线说明.md §二 表第 7 行 + tools/tasks.json(8061788)"}),
    "models/rigged/luxi_walk_animation.glb": dict(
        title="律析 · Walk_Loop（行走）", status="已接入：adventure/index.js:55",
        gen={"taskId": "8061836", "capability": "animation-retarget（Walk_Loop）",
             "evidence": "3D资产与动画管线说明.md §二 表第 8 行 + tools/tasks.json(8061836)"}),
    "models/rigged/luxi_dance_animation.glb": dict(
        title="律析 · Dance_Loop（跳舞 / 好结局演出）", status="已接入：adventure/index.js:56",
        gen={"taskId": "8061840", "capability": "animation-retarget（Dance_Loop）",
             "evidence": "3D资产与动画管线说明.md §二 表第 9 行 + tools/tasks.json(8061840)"}),
    "models/rigged/luxi_climb_animation.glb": dict(
        title="律析 · ClimbUp_1m（攀爬）", status="已接入：adventure/index.js:57",
        gen={"taskId": "8061843", "capability": "animation-retarget（ClimbUp_1m）",
             "evidence": "3D资产与动画管线说明.md §二 表第 10 行 + tools/tasks.json(8061843)"}),
}

# 阿琉/聆月的绑骨与 clip：台账无反查能力，统一 unknown + 说明
for _p, _t, _st in [
    ("models/rigged/aliu_rigged.glb", "阿琉 · 绑骨基准模型", "绑骨基准（游戏播下面 4 个 clip）"),
    ("models/rigged/aliu_idle_animation.glb", "阿琉 · idle", "已接入：adventure/index.js:61"),
    ("models/rigged/aliu_talking_animation.glb", "阿琉 · talking", "已接入：adventure/index.js:62"),
    ("models/rigged/aliu_walk_animation.glb", "阿琉 · walk", "已接入：adventure/index.js:63"),
    ("models/rigged/aliu_pickup_animation.glb", "阿琉 · pickup", "已接入：adventure/index.js:64"),
    ("models/rigged/lingyue_rigged.glb", "聆月 · 绑骨基准模型（高模 266,568 顶点）",
     "绑骨基准；体积 42.8MB 远超 15MB 验收线，LOD 待做"),
    ("models/rigged/lingyue_idle_animation.glb", "聆月 · idle", "已接入：adventure/index.js:68"),
    ("models/rigged/lingyue_talking_animation.glb", "聆月 · talking", "已接入：adventure/index.js:69"),
    ("models/rigged/lingyue_walk_animation.glb", "聆月 · walk", "已接入：adventure/index.js:70"),
    ("models/rigged/lingyue_pickup_animation.glb", "聆月 · pickup", "已接入：adventure/index.js:71"),
]:
    P[_p] = dict(title=_t, status=_st, gen=dict(
        taskId="unknown",
        capability="auto-rig / animation-retarget",
        evidence=LEDGER_BLIND + "；另：tools/tasks.json 里确实记着 auto-rig 8080223、8091832 与多条 "
                                "animation-retarget（status=3），但该台账不含产物文件名，无法证明对应关系"))

# 兼容一条笔误占位键（不参与生成）
P.pop("models/blockout/bridge_arch_glb.glgb", None)


def build(dir_name: str, scope_title: str, extra_sections=None, skip=()):
    d = MODELS / dir_name
    assets = []
    for p in sorted(d.glob("*.glb")):
        rel = f"models/{dir_name}/{p.name}"
        if p.name in skip:
            continue
        st = stats(p)
        meta = P.get(rel)
        item = {"key": p.stem, "file": rel}
        if meta:
            item["title"] = meta["title"]
            item["status"] = meta["status"]
        else:
            item["title"] = p.stem
            item["status"] = "未标注（生成器未收录该文件的说明）"
        item.update({
            "bytes": st["bytes"], "mb": st["mb"],
            "triangles": st["triangles"], "vertices": st["vertices"],
            "materials": st["materials"], "textures": st["textures"], "images": st["images"],
            "draco": st["draco"],
            "static": st["static"],
            "skins": st["skins"], "bones": st["bones"],
            "animations": st["animations"], "animNames": st["animNames"],
            "sha256_16": st["sha256_16"],
            "generation": meta["gen"] if meta else UNKNOWN,
        })
        assets.append(item)

    out = {
        "generatedAt": datetime.now().strftime("%Y-%m-%dT%H:%M:%S"),
        "schema": "与 models/generated/_manifest_3d.json 一致（v1）",
        "project": "无事发生 / 浮空遗迹（《Elexplorer》3D 资产）",
        "scope": scope_title,
        "generatedBy": "tools/gen3d_manifest_dirs.py（数字全部现场计算，非二手引用）",
        "conventions": CONVENTIONS,
        "fieldNotes": {
            "static": "skins==0 且 animations==0",
            "sha256_16": "文件 SHA256 前 16 位（用于证明「这份就是当初那份」）",
            "generation.taskId": "只写有台账证据的；查不到写 unknown；程序化建模写 n/a",
            "triangles": "由 glTF accessor 现算（indices/3 或 POSITION/3，mode=4）",
        },
        "assets": assets,
    }
    if extra_sections:
        out.update(extra_sections)
    return out


def scan_extra(d: Path, suffixes, kind_title):
    """非 glb 附属文件（zip 原始包 / 点云等）的清单。"""
    items = []
    for p in sorted(d.rglob("*")):
        if not p.is_file() or p.suffix.lower() not in suffixes:
            continue
        dg = file_digest(p)
        items.append({
            "key": p.stem,
            "file": str(p.relative_to(PROJ)).replace("\\", "/"),
            "bytes": dg["bytes"], "mb": dg["mb"], "sha256_16": dg["sha256_16"],
            "kind": kind_title,
        })
    return items


def main() -> int:
    dry = "--dry-run" in sys.argv
    plans = []

    # blockout
    archives = scan_extra(MODELS / "blockout", {".zip"}, "zip")
    pointclouds = scan_extra(MODELS / "blockout", {".ply", ".spz", ".jpg", ".json"}, "point-cloud/asset")
    pointclouds = [x for x in pointclouds if "3dgs" in x["file"]]
    m = build("blockout", "models/blockout/ —— 场景件与道具（石碑、祭坛、断柱、节拍器等）",
              {"archives": archives, "pointClouds": pointclouds})
    plans.append((MODELS / "blockout" / "_manifest_blockout.json", m))

    # opening
    archives = scan_extra(MODELS / "opening", {".zip"}, "zip")
    m = build("opening", "models/opening/ —— 开场演出与静态角色（三少女 / 歌者 / 碎片 / 完整乐符）",
              {"archives": archives})
    plans.append((MODELS / "opening" / "_manifest_opening.json", m))

    # island（含 notes 子目录）
    notes = []
    nd = MODELS / "island" / "notes"
    if nd.is_dir():
        for p in sorted(nd.glob("*.glb")):
            rel = f"models/island/notes/{p.name}"
            st = stats(p)
            meta = P.get(rel, {})
            notes.append({
                "key": p.stem, "title": meta.get("title", p.stem),
                "status": meta.get("status", ""),
                "file": rel, "bytes": st["bytes"], "mb": st["mb"],
                "triangles": st["triangles"], "vertices": st["vertices"],
                "materials": st["materials"], "textures": st["textures"], "images": st["images"],
                "draco": st["draco"], "static": st["static"],
                "skins": st["skins"], "bones": st["bones"],
                "animations": st["animations"], "animNames": st["animNames"],
                "sha256_16": st["sha256_16"],
                "generation": meta.get("gen", UNKNOWN),
            })
    m = build("island", "models/island/ —— 浮空岛平台（主岛 + AI 变体）与立体音符装饰体")
    m["notes_subdir"] = notes
    plans.append((MODELS / "island" / "_manifest_island.json", m))

    # rigged
    m = build("rigged", "models/rigged/ —— 三位少女的绑骨基准与动画 clip（52 根 Mixamo 骨骼）")
    plans.append((MODELS / "rigged" / "_manifest_rigged.json", m))

    for path, data in plans:
        n = len(data["assets"])
        extra = ""
        for k in ("archives", "pointClouds", "notes_subdir"):
            if k in data:
                extra += f" {k}={len(data[k])}"
        if dry:
            print(f"[dry-run] {path.name}: assets={n}{extra}")
            continue
        path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"[写出] {path}  assets={n}{extra}  ({path.stat().st_size} 字节)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
