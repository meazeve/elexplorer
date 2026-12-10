# -*- coding: utf-8 -*-
"""ai3d_smoke.py —— 3D 生成服务的「一条最小请求」冒烟自检。

只依赖 Python 标准库（urllib / json / ssl），不需要 requests，不需要任何第三方包。

设计目标
--------
1. 凭据**只从环境变量或本地 gitignore 的配置文件读**，绝无硬编码。
2. 无论成功还是失败，**绝不把 api key 原文打印到 stdout、stderr 或写进任何文件**。
   输出里出现的所有 key 片段都会被替换成 ***。
3. 缺凭据时给**可照抄的修法**（设哪个环境变量 / 配置文件长什么样），退出码 2，不抛栈。

配置优先级（高 → 低）
--------------------
  命令行参数  >  环境变量  >  tools/ai3d.config.json

环境变量
--------
  AI3D_BASE_URL     必填  例：https://api.example.com/v1        （不要带结尾斜杠也行）
  AI3D_API_KEY      必填                              （绝不打印）
  AI3D_MODEL        可选  OpenAI 兼容的 model id；不填则 /models 探测
  AI3D_AUTH_HEADER  可选  默认 Authorization          （自定义 header 名时填这里）
  AI3D_AUTH_SCHEME  可选  默认 "Bearer"               （填 "-" 表示只放 key、不加前缀）
  AI3D_PATH         可选  默认见 --mode

配置文件 tools/ai3d.config.json（已在 .gitignore 里，不会被提交）
----------------------------------------------------------------
  {
    "base_url": "https://api.example.com/v1",
    "api_key": "sk-...",
    "model": "",
    "auth_header": "Authorization",
    "auth_scheme": "Bearer"
  }
  提示：可以只把 api_key 写进文件，base_url 仍从环境变量来，两者可混用。

常用命令
--------
  python tools/ai3d_smoke.py --help
  python tools/ai3d_smoke.py --check                 # 只看凭据来源，不发任何请求
  python tools/ai3d_smoke.py                         # 默认 GET {base_url}/models
  python tools/ai3d_smoke.py --mode chat             # POST {base_url}/chat/completions
  python tools/ai3d_smoke.py --path /lux3d/v1/tasks --method GET
  python tools/ai3d_smoke.py --post-file body.json --path /lux3d/v1/image-to-3d
  python tools/ai3d_smoke.py --config-template       # 打印配置模板（不含任何密钥）

退出码
------
  0 成功（HTTP 2xx）    2 凭据/配置缺失或有误    3 HTTP 非 2xx
  4 网络/超时/SSL 异常   5 参数非法
"""

from __future__ import annotations

import argparse
import json
import os
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

PROJ = Path(__file__).resolve().parent.parent
CONFIG_PATH = PROJ / "tools" / "ai3d.config.json"

DEFAULT_PATH = {  # --mode 对应的默认请求路径
    "models": "/models",
    "chat": "/chat/completions",
}

REDACTED = "***"
ENV_KEYS = ("AI3D_BASE_URL", "AI3D_API_KEY", "AI3D_MODEL",
            "AI3D_AUTH_HEADER", "AI3D_AUTH_SCHEME", "AI3D_PATH")

# 配置文件允许的键名：snake_case 与 camelCase 都认，降低填错概率
FILE_KEYS = {
    "base_url": "base_url", "baseurl": "base_url", "BASE_URL": "base_url",
    "api_key": "api_key", "apikey": "api_key", "API_KEY": "api_key",
    "model": "model", "MODEL": "model",
    "auth_header": "auth_header", "authheader": "auth_header",
    "auth_scheme": "auth_scheme", "authscheme": "auth_scheme",
    "path": "path", "method": "method", "timeout": "timeout",
}


# --------------------------------------------------------------------------- #
# 文件读取（Windows 坑：PowerShell / 记事本写的 UTF-8 常带 BOM，JSON 会解析失败）
# --------------------------------------------------------------------------- #
def read_text_any(path: Path) -> str:
    """按 BOM 自动识别编码读取文本（UTF-8 / UTF-8-BOM / UTF-16），否则当 UTF-8。"""
    data = path.read_bytes()
    if data.startswith(b"\xef\xbb\xbf"):
        return data[3:].decode("utf-8", errors="replace")
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        return data.decode("utf-16", errors="replace")
    if data[:2] in (b"{\x00", b"[\x00"):  # 无 BOM 的 UTF-16LE（PowerShell 5.1 的 > 重定向）
        return data.decode("utf-16-le", errors="replace")
    return data.decode("utf-8", errors="replace")


# --------------------------------------------------------------------------- #
# 凭据读取
# --------------------------------------------------------------------------- #
def load_config_file() -> tuple[dict, str]:
    """返回 (配置字典, 说明)。文件不存在不算错误。"""
    if not CONFIG_PATH.exists():
        return {}, f"未找到 {CONFIG_PATH}"
    try:
        text = read_text_any(CONFIG_PATH)
    except OSError as exc:
        return {}, f"配置文件读取失败（{exc.strerror}）"
    try:
        raw = json.loads(text)
    except json.JSONDecodeError as exc:
        return {}, (f"配置文件 JSON 解析失败（{exc.msg}，第 {exc.lineno} 行）"
                    "；可用 --config-template 重新生成一份")
    if not isinstance(raw, dict):
        return {}, "配置文件顶层必须是 JSON 对象 {}"
    cfg = {}
    for k, v in raw.items():
        nk = FILE_KEYS.get(k)
        if nk is None:
            continue
        if isinstance(v, str):
            v = v.strip()
        cfg[nk] = v
    return cfg, f"已读取 {CONFIG_PATH}（键：{', '.join(sorted(cfg)) or '无'}）"


def resolve(args) -> tuple[dict, list]:
    """合并 命令行 > 环境变量 > 配置文件。返回 (配置, 来源说明行)。"""
    file_cfg, file_note = load_config_file()

    def pick(cli_val, env_name, file_key, default=None):
        if cli_val not in (None, ""):
            return cli_val, "命令行"
        env_val = os.environ.get(env_name, "")
        if env_val.strip():
            return env_val.strip(), f"环境变量 {env_name}"
        if file_cfg.get(file_key) not in (None, ""):
            return file_cfg[file_key], "配置文件"
        return default, "默认值"

    cfg = {}
    notes = [file_note]
    cfg["base_url"], src = pick(args.base_url, "AI3D_BASE_URL", "base_url")
    notes.append(f"base_url      <- {src}")
    cfg["api_key"], src = pick(args.api_key, "AI3D_API_KEY", "api_key")
    notes.append(f"api_key       <- {src}" + ("（已隐藏）" if cfg["api_key"] else ""))
    cfg["model"], src = pick(args.model, "AI3D_MODEL", "model")
    notes.append(f"model         <- {src if cfg['model'] else '未设置（可选）'}")
    cfg["auth_header"], src = pick(args.auth_header, "AI3D_AUTH_HEADER", "auth_header", "Authorization")
    notes.append(f"auth_header   <- {src}")
    cfg["auth_scheme"], src = pick(args.auth_scheme, "AI3D_AUTH_SCHEME", "auth_scheme", "Bearer")
    notes.append(f"auth_scheme   <- {src}")
    cfg["path"], src = pick(args.path or None, "AI3D_PATH", "path")
    notes.append(f"path          <- {src}" + (f"（{cfg['path']}）" if cfg["path"] else "（按 --mode 取默认）"))
    cfg["method"] = (args.method or file_cfg.get("method") or "").upper() or None
    try:
        cfg["timeout"] = float(args.timeout if args.timeout is not None
                               else file_cfg.get("timeout") or 30)
    except (TypeError, ValueError):
        cfg["timeout"] = 30.0
    return cfg, notes


def describe_key(key: str) -> str:
    """只给长度与是否疑似占位符，绝不回显内容。"""
    if not key:
        return "缺失"
    length = len(key)
    looks_placeholder = any(w in key.lower() for w in ("xxx", "your", "replace", "填", "todo"))
    warn = "（疑似占位符，请确认）" if looks_placeholder else ""
    return f"已加载，长度 {length}，内容已隐藏{warn}"


# --------------------------------------------------------------------------- #
# 请求
# --------------------------------------------------------------------------- #
def build_url(base_url: str, path: str) -> str:
    base = base_url.strip()
    if not base:
        raise ValueError("base_url 为空")
    if not base.lower().startswith(("http://", "https://")):
        raise ValueError("base_url 必须以 http:// 或 https:// 开头")
    if path:
        if not path.startswith("/"):
            path = "/" + path
        # 已带 /v1 再拼 /v1/... 这种重复，属于最高频的手填错误
        if base.rstrip("/").endswith("/v1") and path.startswith("/v1/"):
            path = path[3:]
        return base.rstrip("/") + path
    return base


def auth_headers(cfg: dict) -> dict:
    header = cfg.get("auth_header") or "Authorization"
    scheme = (cfg.get("auth_scheme") or "Bearer").strip()
    headers = {"Accept": "application/json", "User-Agent": "ai3d_smoke/1.0"}
    if scheme in ("-", "", "none", "NONE"):
        headers[header] = cfg["api_key"]
    else:
        headers[header] = f"{scheme} {cfg['api_key']}"
    return headers


def redact(text: str, secret: str) -> str:
    if not text:
        return text
    if secret:
        text = text.replace(secret, REDACTED)
    return text


def do_request(cfg: dict, method: str, url: str, body: bytes | None,
               insecure: bool) -> tuple[int | None, float, str, str]:
    """返回 (状态码或 None, 耗时秒, 响应正文, 错误说明)。"""
    headers = auth_headers(cfg)
    if body is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    ctx = ssl._create_unverified_context() if insecure else None  # noqa: S323
    started = time.perf_counter()
    try:
        with urllib.request.urlopen(req, timeout=cfg["timeout"], context=ctx) as resp:
            raw = resp.read()
            elapsed = time.perf_counter() - started
            return resp.status, elapsed, raw.decode("utf-8", errors="replace"), ""
    except urllib.error.HTTPError as exc:  # 4xx / 5xx：正文里通常有真正原因
        raw = b""
        try:
            raw = exc.read()
        except Exception:  # noqa: BLE001
            pass
        elapsed = time.perf_counter() - started
        return exc.code, elapsed, raw.decode("utf-8", errors="replace"), str(exc.reason)
    except urllib.error.URLError as exc:
        elapsed = time.perf_counter() - started
        return None, elapsed, "", f"网络不可达：{exc.reason}"
    except (TimeoutError, OSError) as exc:
        elapsed = time.perf_counter() - started
        return None, elapsed, "", f"{type(exc).__name__}: {exc}"


def hint_for(status: int | None) -> str:
    """按状态码给最可能的病因，直接对应本轮换凭据的已知断点。"""
    if status is None:
        return ("连不上主机：先确认 base_url 域名/DNS/代理；公司网关要过代理请设 HTTPS_PROXY。")
    if status == 401:
        return ("鉴权没过：① scheme 可能不是 Bearer（试 --auth-scheme - 或 ApiKey）；"
                "② header 名可能不叫 Authorization（试 --auth-header X-Api-Key）；"
                "③ key 可能属于另一个区域/环境。")
    if status == 403:
        return ("被拒绝：多半是 key 权限不含该模型，或该接口要额外的项目/团队 header。")
    if status == 404:
        return ("路径不存在：base_url 里是否已经含 /v1？生成类接口常是 /v1/xxx 或 /lux3d/v1/xxx，"
                "用 --path 明确指定，别让它自动拼。")
    if status == 405:
        return "方法不对：这个路径可能要 POST（加 --post '{}'）。"
    if status == 429:
        return "限流/额度：老管线里「连续失败」的经典真因就是额度，换 key 后先跑一次小请求确认。"
    if 500 <= status < 600:
        return "服务端错误：换个时间重试，同时保存响应正文（里面通常有 request id）。"
    return ""


# --------------------------------------------------------------------------- #
# 主流程
# --------------------------------------------------------------------------- #
def print_template() -> None:
    tpl = {
        "base_url": "https://<你的服务域名>/v1",
        "api_key": "<在此填 key；该文件已被 .gitignore 忽略>",
        "model": "<可选：model id，和 2D/3D 接口一致就填>",
        "auth_header": "Authorization",
        "auth_scheme": "Bearer",
    }
    print(f"# 写到 {CONFIG_PATH} 即可（已 gitignore，不会进仓库）：")
    print(json.dumps(tpl, ensure_ascii=False, indent=2))


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(
        prog="ai3d_smoke.py",
        description="3D 生成服务冒烟自检：发一条最小请求，打印 HTTP 状态码 / 耗时 / 错误正文（key 永不回显）。",
        epilog="凭据优先级：命令行 > 环境变量 AI3D_* > tools/ai3d.config.json。配置文件已在 .gitignore。",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        add_help=True,
    )
    ap.add_argument("--base-url", metavar="URL", help="服务根地址，例 https://api.example.com/v1（也可用 AI3D_BASE_URL）")
    ap.add_argument("--api-key", metavar="KEY", help="密钥；建议改用环境变量 AI3D_API_KEY 或配置文件，避免进 shell 历史")
    ap.add_argument("--model", metavar="ID", help="model id（OpenAI 兼容服务需要；也可用 AI3D_MODEL）")
    ap.add_argument("--mode", choices=sorted(DEFAULT_PATH), default="models",
                    help="探测模式：models=GET /models（默认）；chat=POST /chat/completions 发一句话")
    ap.add_argument("--path", metavar="/p", help="显式指定请求路径，覆盖 --mode 的默认值")
    ap.add_argument("--method", metavar="GET|POST", help="显式指定 HTTP 方法")
    ap.add_argument("--post", metavar="JSON", help="POST 请求体（JSON 字符串）；给了就按 POST 发。"
                                                   "注意：PowerShell 会吞掉里面的双引号，长 JSON 请用 --post-file")
    ap.add_argument("--post-file", metavar="PATH", help="从 UTF-8 文件读 POST 请求体（Windows 下最稳）")
    ap.add_argument("--auth-header", metavar="NAME", help="鉴权 header 名，默认 Authorization")
    ap.add_argument("--auth-scheme", metavar="SCHEME", help='鉴权前缀，默认 Bearer；填 - 表示只放 key')
    ap.add_argument("--timeout", type=float, metavar="秒", help="超时秒数，默认 30")
    ap.add_argument("--max-body", type=int, default=1200, metavar="N", help="响应正文最多打印多少字符，默认 1200")
    ap.add_argument("--insecure", action="store_true", help="跳过 TLS 证书校验（仅内网自签证书时用）")
    ap.add_argument("--check", action="store_true", help="只检查凭据来源与最终 URL，不发请求")
    ap.add_argument("--config-template", action="store_true", help="打印 tools/ai3d.config.json 模板后退出")
    ap.add_argument("--json", action="store_true", help="以 JSON 输出结果（便于脚本消费）")
    args = ap.parse_args(argv)

    if args.config_template:
        print_template()
        return 0

    cfg, notes = resolve(args)
    secret = cfg.get("api_key") or ""

    method = (args.method or cfg.get("method") or "").upper() or (
        "POST" if (args.post or args.post_file or args.mode == "chat") else "GET")
    path = cfg.get("path") or DEFAULT_PATH[args.mode]

    # ---- 凭据体检 ----
    problems = []
    if not cfg.get("base_url"):
        problems.append("缺少 base_url：设环境变量 AI3D_BASE_URL，或写 tools/ai3d.config.json 的 base_url")
    if not secret:
        problems.append("缺少 api_key：设环境变量 AI3D_API_KEY，或写 tools/ai3d.config.json 的 api_key")
    if args.mode == "chat" and not cfg.get("model") and not args.path:
        problems.append("--mode chat 需要 model id：设 AI3D_MODEL 或传 --model")

    if not args.json:
        print("== 3D 生成服务冒烟自检 ==")
        for line in notes:
            print("  " + line)
        print(f"  api_key       = {describe_key(secret)}")

    if problems:
        print("\n[失败] 配置不全，未发送任何请求：")
        for p in problems:
            print("  - " + p)
        print("\n修法（任选其一）：")
        print('  A) PowerShell 当前会话：  $env:AI3D_BASE_URL="https://..."; $env:AI3D_API_KEY="..."; $env:AI3D_MODEL="..."')
        print("  B) 写配置文件：            python tools/ai3d_smoke.py --config-template  > tools/ai3d.config.json")
        print("  提示：该配置文件已在 .gitignore 第 3 行，不会被提交。")
        if args.json:
            print(json.dumps({"ok": False, "stage": "config", "problems": problems},
                             ensure_ascii=False))
        return 2

    try:
        url = build_url(cfg["base_url"], path)
    except ValueError as exc:
        print(f"\n[失败] {exc}")
        return 5

    body = None
    body_src = None
    if args.post_file:
        try:
            body_src = read_text_any(Path(args.post_file))
        except OSError as exc:
            print(f"\n[失败] 读不到 --post-file：{exc}")
            return 5
    elif args.post:
        body_src = args.post
    if body_src is not None:
        try:
            body = json.dumps(json.loads(body_src), ensure_ascii=False).encode("utf-8")
        except json.JSONDecodeError as exc:
            print(f"\n[失败] 请求体不是合法 JSON：{exc.msg}（第 {exc.lineno} 行第 {exc.colno} 列）")
            print(f"   收到的内容前 200 字符：{body_src[:200]}")
            print("   Windows 常见原因：PowerShell 会把参数里的双引号吞掉，")
            print("   请求体较长时请改用 --post-file body.json（UTF-8 保存）。")
            return 5
    elif method == "POST" and args.mode == "chat":
        body = json.dumps({
            "model": cfg.get("model"),
            "messages": [{"role": "user", "content": "ping"}],
            "max_tokens": 1,
            "stream": False,
        }, ensure_ascii=False).encode("utf-8")

    safe_url = redact(url, secret)
    if args.check:
        print(f"\n[仅检查] 方法={method}  URL={safe_url}  超时={cfg['timeout']}s  "
              f"鉴权头={cfg['auth_header']}: {cfg['auth_scheme']} <key 已隐藏>")
        print("[OK] 配置齐全，可以发请求了（去掉 --check 即真发）。")
        return 0

    if not args.json:
        print(f"\n-> {method} {safe_url}")
        if body:
            print(f"   请求体：{redact(body.decode('utf-8'), secret)[:300]}")

    status, elapsed, text, err = do_request(cfg, method, url, body, args.insecure)
    text = redact(text, secret)

    ok = status is not None and 200 <= status < 300
    if args.json:
        print(json.dumps({"ok": ok, "status": status, "elapsedMs": round(elapsed * 1000),
                          "url": safe_url, "method": method, "error": err,
                          "bodyHead": text[:args.max_body]}, ensure_ascii=False))
        return 0 if ok else (3 if status is not None else 4)

    print(f"<- HTTP {status if status is not None else '无响应'}  耗时 {elapsed * 1000:.0f} ms")
    if err:
        print(f"   错误：{err}")
    if text.strip():
        shown = text[:args.max_body]
        suffix = "" if len(text) <= args.max_body else f"\n...（共 {len(text)} 字符，已截断）"
        print("   响应正文：")
        print("   " + shown.replace("\n", "\n   ") + suffix)
    else:
        print("   响应正文：（空）")

    if ok:
        print("\n[OK] 端点连通、鉴权通过。下一步可接真任务（图生3D 需要先把图换成公网 URL）。")
        return 0
    print("\n[失败] 请求未通过：")
    print("  " + (hint_for(status) or "看上面的响应正文。"))
    return 3 if status is not None else 4


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except KeyboardInterrupt:
        print("\n已中断", file=sys.stderr)
        raise SystemExit(130)
