"""把 3DGS 的 PLY 转成 three.js 可直接加载的点云 JSON。

3DGS 的 PLY 每个顶点 = 一个高斯点：
  x, y, z          位置
  f_dc_0..2        颜色（球谐 DC 分量，需要 SH → RGB）
  opacity          logit 空间的不透明度
  scale_0..2, rot_0..3  高斯椭球参数（点云渲染用不到，忽略）

输出：JSON {positions:[x,y,z,...], colors:[r,g,b,...]}，
     r/g/b 在 0~1。点数过多会抽稀（默认上限 6 万）。

用法：
  python tools/ply_to_points.py models/blockout/3dgs/scene.ply models/blockout/3dgs/scene.points.json [--max 60000]
"""
import json
import math
import struct
import sys
from pathlib import Path

SH_C0 = 0.28209479177387814


def read_ply_header(f):
    line = f.readline().decode("ascii", errors="replace").strip()
    if line != "ply":
        raise ValueError("不是 PLY 文件")
    fmt = None
    count = 0
    props = []
    while True:
        raw = f.readline()
        if not raw:
            raise ValueError("头部未结束")
        line = raw.decode("ascii", errors="replace").strip()
        if line.startswith("format"):
            fmt = line.split()[1]
        elif line.startswith("element vertex"):
            count = int(line.split()[2])
        elif line.startswith("property"):
            parts = line.split()
            props.append(parts[-1])
        elif line == "end_header":
            break
    return fmt, count, props


def sigmoid(x):
    return 1.0 / (1.0 + math.exp(-x))


def main() -> int:
    if len(sys.argv) < 3:
        print(__doc__)
        return 2
    src = Path(sys.argv[1])
    dst = Path(sys.argv[2])
    max_pts = 60000
    if "--max" in sys.argv:
        max_pts = int(sys.argv[sys.argv.index("--max") + 1])

    with open(src, "rb") as f:
        fmt, count, props = read_ply_header(f)
        if fmt != "binary_little_endian":
            print("暂只支持 binary_little_endian，当前:", fmt)
            return 1

        n_props = len(props)
        stride = n_props * 4
        idx = {name: i for i, name in enumerate(props)}
        need = ["x", "y", "z"]
        for k in need:
            if k not in idx:
                print("缺少属性:", k)
                return 1

        step = max(1, count // max_pts)
        positions = []
        colors = []
        kept = 0
        skipped_low_opacity = 0

        for i in range(count):
            buf = f.read(stride)
            if len(buf) < stride:
                break
            vals = struct.unpack("<" + "f" * n_props, buf)
            if i % step != 0:
                continue

            # 不透明度过滤（logit）
            if "opacity" in idx:
                a = sigmoid(vals[idx["opacity"]])
                if a < 0.35:
                    skipped_low_opacity += 1
                    continue

            x, y, z = vals[idx["x"]], vals[idx["y"]], vals[idx["z"]]
            # 3DGS 约定通常 y 向下，three.js y 向上 → 取反
            positions.extend([x, -y, z])

            if all(k in idx for k in ("f_dc_0", "f_dc_1", "f_dc_2")):
                r = max(0.0, min(1.0, SH_C0 * vals[idx["f_dc_0"]] + 0.5))
                g = max(0.0, min(1.0, SH_C0 * vals[idx["f_dc_1"]] + 0.5))
                b = max(0.0, min(1.0, SH_C0 * vals[idx["f_dc_2"]] + 0.5))
            else:
                r = g = b = 0.7
            colors.extend([round(r, 4), round(g, 4), round(b, 4)])
            kept += 1

    dst.parent.mkdir(parents=True, exist_ok=True)
    data = {"positions": positions, "colors": colors, "count": kept}
    dst.write_text(json.dumps(data), encoding="utf-8")
    print(f"点数 {count} → 保留 {kept}（抽稀 step={step}，低不透明度跳过 {skipped_low_opacity}）")
    print(f"已写 {dst}  ({dst.stat().st_size / 1024:.0f} KB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
