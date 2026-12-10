"""批量评估候选 sheet，输出可比较的一行摘要，便于挑图。

用法: python tools/eval_sheets.py island|npc _wip/*.png ...
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from make_final_2d import MARGIN_MIN, judge, panel_boxes  # noqa: E402


def one(mode: str, p: Path) -> dict:
    info = panel_boxes(p)
    bad = judge(info)
    ps = info["panels"]
    row = {
        "file": p.name,
        "split_by": info.get("split_by"),
        "dividers": info.get("dividers", []),
        "n": len(ps),
        "bg_std": info["bg_std"],
        "margins_min": round(min((min(x["margin_l"], x["margin_r"],
                                      x["margin_t"], x["margin_b"]) for x in ps),
                                 default=0), 3),
        "panel_w": [x["x1"] - x["x0"] + 1 for x in ps],
        "panel_h": [x["y1"] - x["y0"] + 1 for x in ps],
        "fills": [round(x["fill"], 2) for x in ps],
        "verdict": "OK" if not bad else "REJECT",
        "why": "; ".join(bad)[:160],
    }
    return row


def main() -> int:
    mode = sys.argv[1]
    for a in sys.argv[2:]:
        p = Path(a)
        if not p.exists():
            continue
        print(json.dumps(one(mode, p), ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
