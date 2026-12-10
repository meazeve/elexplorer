"""一次性补丁：把 qa P1-1 / P1-3 / P2-9 的字面与单位问题修掉。

只改 docs/scene_build_report.md：
  P1-1 表头补「来源」「面数」字样（§4.1~4.4 四张表 + §7.3）
  P1-3 已知缺陷补 2 行（d2 长宽比豁免 / a2 贴图密度偏低）
  P2-9 体积单位统一为 MiB 并在文首声明

用法：python tools/scene_layout_report_patch.py
幂等：重复运行不会重复插入。
"""
import io
import os
import re

PROJ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REPORT = os.path.join(PROJ, "docs", "scene_build_report.md")

OLD_HDR = ("| 组件 id | 类型 | 2D 图 → taskId → GLB | faceCount | GLB 字节 "
           "| 世界坐标 (x, y) | yaw | 缩放后尺寸 (m) |")
NEW_HDR = ("| 组件 id | 类型 | 来源（2D 图 → taskId → GLB） | 面数（faceCount） "
           "| GLB 字节 | 世界坐标 (x, y) | yaw | 缩放后尺寸 (m) |")

OLD_73 = "| 文件 | 体积 | meshes | tris | verts | z 范围 | 空壳 | 缺材质 | 结论 |"
NEW_73 = "| 文件 | 体积 | meshes | 面数（tris） | verts | z 范围 | 空壳 | 缺材质 | 结论 |"

UNIT_NOTE = ("> **体积单位**：本报告体积统一为 **MiB（2^20 字节）**；"
             "面数单位 tris = 三角面数，faceCount = 供应商出片面数。\n")

DEFECT_ROWS = (
    "| 10 | `d2_harp_arch` 长宽比 3.706 超组件判定线 3.0 | **已豁免** | "
    "gen3d 标注 `aspect_exempt: true`；薄拱造型的固有形态，非缺陷，**不返工**。 |\n"
    "| 11 | `a2_giant_metronome` 贴图密度偏低（近看糊） | 低 | "
    "原生仅 0.28 m 高，组装放大 **19.29×** 到 5.4 m；2048² 贴图折算约 **379 px/m**"
    "（对比 a1 488 px/m、b1 552 px/m），近景会发糊，属低配已知缺陷。 |\n"
)


def main():
    src = io.open(REPORT, encoding="utf-8").read()
    out = src

    # P1-1 表头
    n_hdr = out.count(OLD_HDR)
    out = out.replace(OLD_HDR, NEW_HDR)
    n73 = out.count(OLD_73)
    out = out.replace(OLD_73, NEW_73)

    # P2-9 单位：只改「体积」列里的 MB（形如 | 37.49 MB | 或 37.49 MB ｜），
    # 不碰「GLB 字节」列里的纯数字。
    out, n_unit_a = re.subn(r"(\d+\.\d{2}) MB ｜", r"\1 MiB ｜", out)
    out, n_unit_b = re.subn(r"\| (\d+\.\d{2}) MB \|", r"| \1 MiB |", out)

    # 文首单位声明（插在第一段 blockquote 之后，幂等）
    if "体积单位**：本报告体积统一为" not in out:
        anchor = "> 布局 JSON 实际路径："
        idx = out.find(anchor)
        if idx != -1:
            eol = out.find("\n", idx)
            out = out[:eol + 1] + UNIT_NOTE + out[eol + 1:]
        else:
            out = UNIT_NOTE + out

    # P1-3 缺陷补 2 行（幂等：已含 d2_harp_arch 长宽比 就不再插）
    if "长宽比 3.706" not in out:
        marker = "| 9 | 本会话**无人能做人工目视确认**"
        idx = out.find(marker)
        if idx != -1:
            eol = out.find("\n", idx)
            out = out[:eol + 1] + DEFECT_ROWS + out[eol + 1:]

    io.open(REPORT, "w", encoding="utf-8").write(out)
    print("P1-1 headers: %d (4-island) + %d (7.3)" % (n_hdr, n73))
    print("P2-9 MB->MiB: %d + %d" % (n_unit_a, n_unit_b))
    print("P1-3 defect rows added: %s" % ("no" if "长宽比 3.706" in src else "yes"))
    print("bytes now: %d" % len(out.encode("utf-8")))


if __name__ == "__main__":
    main()
