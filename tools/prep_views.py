"""把三视图裁成单视图，并补白成正方形，便于 image-to-3D 单物体建模。
输出到 assets/concept/views/<角色>_<front|side|back>.png
"""
from pathlib import Path
from PIL import Image

PROJ = Path(r"D:\Users\pyz86\Desktop\AI产品\无事发生")
SRC = PROJ / "assets" / "concept"
OUT = SRC / "views"
OUT.mkdir(parents=True, exist_ok=True)

# 三视图：左右三等分（每格 512x1024）
TRIVIEWS = {
    "luxi": "01_luxi_stage_triview.png",
    "aliu": "03_aliu_triview.png",
    "lingyue": "04_lingyue_triview.png",
    "singer": "06_nameless_singer_triview.png",
}
VIEWS = ["front", "side", "back"]


def square_pad(im: Image.Image, margin_ratio: float = 0.10) -> Image.Image:
    """补白成正方形，主体四周留 margin_ratio 的边。"""
    w, h = im.size
    side = int(max(w, h) * (1 + margin_ratio * 2))
    canvas = Image.new("RGB", (side, side), (255, 255, 255))
    canvas.paste(im, ((side - w) // 2, (side - h) // 2))
    return canvas


def main() -> None:
    for key, fname in TRIVIEWS.items():
        path = SRC / fname
        if not path.exists():
            print(f"跳过（不存在）: {fname}")
            continue
        im = Image.open(path).convert("RGB")
        w, h = im.size
        col = w // 3
        for i, view in enumerate(VIEWS):
            box = (i * col, 0, (i + 1) * col, h)
            part = im.crop(box)
            padded = square_pad(part)
            padded = padded.resize((1024, 1024), Image.LANCZOS)
            out = OUT / f"{key}_{view}.png"
            padded.save(out, optimize=True)
            print(f"{out.name}  {out.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()
