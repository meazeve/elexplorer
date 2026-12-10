"""创建 Lux3D 3D 生成任务并立刻落盘 taskId（不等结果）。

为什么不直接用 lux3d_client.py 的 image/text 子命令：
  它内部默认轮询 60 次 × 15s = 15 分钟；一旦超时就拿不到 taskId 了。
  本脚本只做 create，拿到 taskId 立刻写 tools/gen3d_tasks.json，
  下载统一交给 tools/lux3d_fetch.py <taskId> <out.glb> --wait <秒>。

用法：
  python tools/gen3d_run.py image <名字> <主图URL> [--view URL ...]
        [--face-count 30000] [--custom-size 2200] [--pbr/--no-pbr]
  python tools/gen3d_run.py text <名字> <提示词> [--style cyberpunk]
        [--image URL] [--face-count 30000] [--custom-size 2200]
  python tools/gen3d_run.py list           # 查看已记录任务

只用公开字段；不传 enablePbr 给 G1（SKILL 明确禁止）。
"""
import json
import sys
import time
from pathlib import Path

SKILL = r"C:/Users/pyz86/.workbuddy/skills/lux3d-cn"
sys.path.insert(0, SKILL)
from lux3d_client import (  # noqa: E402
    create_image_to_3d_task,
    create_text_to_3d_task,
)

PROJ = Path(r"D:\Users\pyz86\Desktop\AI产品\无事发生")
REC = PROJ / "tools" / "gen3d_tasks.json"


def load() -> list:
    if REC.exists():
        try:
            return json.loads(REC.read_text(encoding="utf-8"))
        except Exception:
            return []
    return []


def save(items: list) -> None:
    REC.parent.mkdir(parents=True, exist_ok=True)
    REC.write_text(json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8")


def arg(name, default=None):
    if name in sys.argv:
        return sys.argv[sys.argv.index(name) + 1]
    return default


def main() -> int:
    if len(sys.argv) < 2:
        print(__doc__)
        return 2
    cmd = sys.argv[1]
    items = load()

    if cmd == "list":
        for it in items:
            print(json.dumps(it, ensure_ascii=False))
        print(f"共 {len(items)} 条 -> {REC}")
        return 0

    name = sys.argv[2]
    face = arg("--face-count")
    custom = arg("--custom-size")
    common = {
        "version": "G1",
        "faceCount": int(face) if face else None,
        "customSize": float(custom) if custom else None,
        "outputFormat": ["glb"],
    }

    if cmd == "image":
        primary = sys.argv[3]
        views = []
        i = 3
        while i < len(sys.argv):
            if sys.argv[i] == "--view":
                views.append(sys.argv[i + 1])
                i += 2
            else:
                i += 1
        if views:
            task_id = create_image_to_3d_task(imgs=[primary] + views, **common)
            payload = {"imgs": [primary] + views}
        else:
            task_id = create_image_to_3d_task(img=primary, **common)
            payload = {"img": primary}
        record = {
            "name": name, "taskId": str(task_id), "kind": "image-to-3d",
            "createdAtMs": int(time.time() * 1000), "params": {**common}, **payload,
        }
    elif cmd == "text":
        prompt = sys.argv[3]
        style = arg("--style", "cyberpunk")
        img = arg("--image")
        task_id = create_text_to_3d_task(prompt, style=style, img=img, **common)
        record = {
            "name": name, "taskId": str(task_id), "kind": "text-to-3d",
            "createdAtMs": int(time.time() * 1000),
            "params": {**common, "style": style, "img": img}, "prompt": prompt,
        }
    else:
        print(f"未知子命令 {cmd}")
        return 2

    # 同名任务保留最新一条（旧的可能已失败）
    items = [it for it in items if it.get("name") != name]
    items.append(record)
    save(items)
    print("SUBMITTED " + json.dumps({"name": name, "taskId": record["taskId"],
                                     "kind": record["kind"]}, ensure_ascii=False))
    print(json.dumps(record, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
