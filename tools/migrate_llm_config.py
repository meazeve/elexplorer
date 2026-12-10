# -*- coding: utf-8 -*-
"""把 llm.config.json 从旧的单点写法就地升级为多 provider 写法。

**全程不打印 key**：只输出 provider 名字、host、模型列表、以及"key 是否存在 + 长度"。
旧字段（endpoint/apiKey/model）保留，便于回退与向后兼容。

用法：
  python tools/migrate_llm_config.py           # 就地升级（先备份 .bak）
  python tools/migrate_llm_config.py --dry-run # 只打印将要写入的结构（key 打码）
"""
import json
import os
import shutil
import sys
from urllib.parse import urlparse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CONF = os.path.join(ROOT, "llm.config.json")


def host(url):
    try:
        return urlparse(url or "").netloc
    except Exception:
        return "?"


def base_of(endpoint):
    """https://host/v1/chat/completions → https://host/v1"""
    if not endpoint:
        return ""
    ep = endpoint.rstrip("/")
    suffix = "/chat/completions"
    return ep[: -len(suffix)] if ep.endswith(suffix) else ep


def mask(key):
    if not key:
        return "(无)"
    return "已配置(长度 %d)" % len(key)


def main():
    dry = "--dry-run" in sys.argv
    if not os.path.exists(CONF):
        print("找不到 %s" % CONF)
        return 2
    with open(CONF, "r", encoding="utf-8") as f:
        old = json.load(f) or {}

    if old.get("providers"):
        print("已是多 provider 配置（%d 个），不重复迁移。" % len(old["providers"]))
        return 0

    endpoint = old.get("endpoint", "")
    key = old.get("apiKey", "")
    model = old.get("model", "")
    base = base_of(endpoint)

    providers = []
    if base:
        providers.append({
            "name": "amd-radeon",
            "base_url": base,
            "api_key": key,
            "models": [model] if model else [],
            "families": ["qwen"] if str(model).lower().startswith("qwen") else [],
            "auth": "bearer",          # AMD 网关实测用 Bearer
            "priority": 10,
            "weight": 1,
            "enabled": True,
            "timeout_s": 75,
        })
    # 预留第二路（等用户给新的 base url/key 后，只需在 providers 数组里加一项）
    new = {
        "model": model,
        "routing": {
            "cooldown_s": 60,
            "probe_ttl_s": 30,
            "probe_timeout_s": 3,
            "default_total_budget_s": 180,
            "default_try_timeout_s": 75,
            "max_attempts": 4,
        },
        "providers": providers,
        # 旧字段原样保留：llm_router 在没有 providers 时会用它兜底
        "endpoint": endpoint,
        "apiKey": key,
        "_note": "多 provider 配置：加新接口只需在 providers 数组里 append 一项"
                 "（name/base_url/api_key/models/families/priority/weight）。"
                 "旧 endpoint/apiKey 字段保留用于向后兼容，可留可删。",
    }

    print("=== 将写入的结构（key 已隐藏）===")
    view = json.loads(json.dumps(new))
    for p in view["providers"]:
        p["api_key"] = mask(p["api_key"])
    view["apiKey"] = mask(view.get("apiKey"))
    print(json.dumps(view, ensure_ascii=False, indent=2))
    print("\nprovider 概览：")
    for p in providers:
        print("  - %-12s host=%-28s models=%s families=%s auth=%s pri=%d"
              % (p["name"], host(p["base_url"]), p["models"], p["families"],
                 p["auth"], p["priority"]))

    if dry:
        print("\n[dry-run] 未写文件")
        return 0

    shutil.copyfile(CONF, CONF + ".bak")
    with open(CONF, "w", encoding="utf-8") as f:
        json.dump(new, f, ensure_ascii=False, indent=2)
    print("\n已写入 %s（备份 %s.bak）" % (CONF, os.path.basename(CONF)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
