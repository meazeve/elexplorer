# -*- coding: utf-8 -*-
"""llm_router.py —— 多上游 LLM 路由（纯标准库，被 serve.py 引用）

设计目标（对应 task-14）
------------------------
1. **多个接口，哪个通畅用哪个**：优先级 + 同优先级内加权轮询；
   连接失败 / 超时 / 429 / 5xx → 自动切下一个，失败者进 cooldown（冷却期内不再被选）。
2. **按模型族分流**：请求里带 `model` 时，只路由到"声明了该模型或该族"的 provider，
   `qwen*` 与 `deepseek*` 两族能正确识别（大小写、`Qwen3.8-27B`/`deepseek-chat` 都认）。
3. **轻量探活 + 缓存**：`GET {base}/models`，超时短（默认 3s），结果缓存 TTL≥30s，
   不让探活把上游打满（上游真实 chat 要 28~60s，探活绝不能走 chat）。
4. **绝不泄露 key**：日志、/health、_route 里只有 provider 名字与错误摘要；
   任何字符串出口都过 `redact()`。
5. **向后兼容**：旧配置 `{endpoint, apiKey, model}` 能直接跑（自动折成一个 provider）。

配置形态（新）
--------------
{
  "providers": [
    {"name": "amd-radeon", "base_url": "https://.../v1", "api_key": "...",
     "models": ["Qwen3.8-27B"], "families": ["qwen"], "auth": "bearer",
     "priority": 10, "weight": 1, "enabled": true, "timeout_s": 75}
  ],
  "routing": {"cooldown_s": 60, "probe_ttl_s": 30, "probe_timeout_s": 3,
              "default_total_budget_s": 180, "default_try_timeout_s": 75}
}

兼容旧形态
----------
{"endpoint": "https://host/v1/chat/completions", "apiKey": "...", "model": "X"}
→ provider{name:"legacy", base_url: <endpoint 去掉 /chat/completions>, auth:"bearer"}

环境变量
--------
LLM_PROVIDERS_JSON   直接给 providers 数组（JSON 字符串），优先级高于配置文件
LLM_ENDPOINT / LLM_API_KEY / LLM_MODEL   旧的单点覆盖，仍然支持
"""

from __future__ import annotations

import json
import os
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

DEFAULT_ROUTING = {
    "cooldown_s": 60.0,          # 失败后冷却时长
    "probe_ttl_s": 30.0,         # 探活结果缓存
    "probe_timeout_s": 3.0,      # 探活超时（轻量，不要用 chat）
    "default_total_budget_s": 180.0,
    "default_try_timeout_s": 75.0,   # 上游实测 28~60s，给足余量
    "max_attempts": 4,
}

# 模型族识别：前缀 → 族名
FAMILY_PREFIXES = (
    ("qwen", "qwen"),
    ("deepseek", "deepseek"),
    ("gpt", "openai"),
    ("claude", "anthropic"),
    ("glm", "zhipu"),
    ("llama", "meta"),
)


def detect_family(model):
    """从模型名猜族；认不出返回 ''。"""
    if not model:
        return ""
    m = str(model).strip().lower()
    for prefix, fam in FAMILY_PREFIXES:
        if m.startswith(prefix):
            return fam
    return ""


def redact(text, *secrets):
    """把所有已知密钥从字符串里抹掉（日志/诊断出口统一走这里）。"""
    if not text:
        return text
    out = str(text)
    for s in secrets:
        if s and len(str(s)) >= 6:
            out = out.replace(str(s), "***")
    return out


class Provider:
    def __init__(self, name, base_url, api_key, models=None, families=None,
                 auth="bearer", priority=100, weight=1, enabled=True, timeout_s=None):
        self.name = str(name)
        self.base_url = str(base_url or "").rstrip("/")
        self.api_key = str(api_key or "")
        self.models = [str(x) for x in (models or [])]
        self.families = [str(x).lower() for x in (families or [])]
        self.auth = (auth or "bearer").lower()
        self.priority = int(priority)
        self.weight = max(1, int(weight or 1))
        self.enabled = bool(enabled)
        self.timeout_s = float(timeout_s) if timeout_s else None
        # 运行期状态
        self.cooldown_until = 0.0
        self.last_ms = None
        self.last_error = ""
        self.ok = None              # 探活结果 True/False/None(未探)
        self.probed_at = 0.0
        self.probe_note = ""

    # ---------- 能力匹配 ----------
    def supports(self, model):
        if not model:
            return True
        want = str(model).strip().lower()
        if want in (m.lower() for m in self.models):
            return True
        fam = detect_family(model)
        if fam and fam in self.families:
            return True
        # provider 声明的模型里有同族前缀的，也算支持（例如声明 qwen3-32b，请求 qwen3-8b）
        if fam:
            for m in self.models:
                if str(m).lower().startswith(fam):
                    return True
        return False

    def in_cooldown(self, now=None):
        now = time.time() if now is None else now
        return self.cooldown_until > now

    def endpoint(self, path="/chat/completions"):
        base = self.base_url
        if base.endswith("/chat/completions"):
            base = base[: -len("/chat/completions")]
        return base + path

    def auth_header(self):
        if not self.api_key:
            return {}
        if self.auth == "raw":
            return {"Authorization": self.api_key}
        return {"Authorization": "Bearer " + self.api_key}

    def public(self, now=None):
        """对外可见信息（不含 key）。"""
        now = time.time() if now is None else now
        cd = self.cooldown_until
        return {
            "name": self.name,
            "base_host": _host_of(self.base_url),
            "models": self.models,
            "families": self.families,
            "priority": self.priority,
            "weight": self.weight,
            "enabled": self.enabled,
            "has_key": bool(self.api_key),
            "auth": self.auth,
            "ok": self.ok,
            "last_ms": self.last_ms,
            "last_error": self.last_error,
            "cooldown_until": round(cd, 3) if cd > now else None,
            "cooldown_remaining_s": round(cd - now, 1) if cd > now else 0,
            "probe_note": self.probe_note,
        }


def _host_of(url):
    try:
        return urllib.parse.urlparse(url).netloc or url
    except Exception:
        return url


class RouteResult:
    def __init__(self, status, body, route):
        self.status = status
        self.body = body        # bytes 或 dict
        self.route = route

    def json(self):
        if isinstance(self.body, dict):
            return self.body
        try:
            return json.loads(self.body.decode("utf-8", "replace"))
        except Exception:
            return {"raw": self.body.decode("utf-8", "replace") if self.body else ""}


class LLMRouter:
    def __init__(self, conf=None, log=None):
        self.log = log or (lambda msg: print("[llm-router] " + msg, flush=True))
        self._lock = threading.Lock()
        self._rr = {}          # priority -> 轮询计数
        self.last_route = None
        self.reload(conf or {})

    # ------------------------------------------------------------------ 配置
    def reload(self, conf):
        conf = conf or {}
        routing = dict(DEFAULT_ROUTING)
        routing.update(conf.get("routing") or {})
        self.routing = routing
        self.providers = self._build_providers(conf)
        self.config_mode = "providers" if conf.get("providers") else "legacy"
        # 默认对话模型：请求没带 model 时用它（避免默认落到推理型 Qwen 吃 5~50s）
        self.default_model = (conf.get("default_model") or conf.get("model") or "").strip()
        # 明确不是 chat 模型的（如 d3 / d3-flash / Clef），带了就直接 400 且不参与候选
        self.non_chat = set(str(x) for x in (conf.get("non_chat_models") or []))
        names = ", ".join(p.name for p in self.providers) or "(空)"
        self.log("配置加载完成 mode=%s providers=%s default_model=%s"
                 % (self.config_mode, names, self.default_model or "(未设)"))

    def _build_providers(self, conf):
        providers = []
        raw = conf.get("providers")
        # 环境变量优先：LLM_PROVIDERS_JSON 直接给数组
        env_providers = os.environ.get("LLM_PROVIDERS_JSON", "").strip()
        if env_providers:
            try:
                raw = json.loads(env_providers)
                self.log("使用环境变量 LLM_PROVIDERS_JSON（%d 个 provider）" % len(raw or []))
            except Exception as e:  # noqa: BLE001
                self.log("LLM_PROVIDERS_JSON 解析失败，回退配置文件: %s" % e)
        if raw:
            for i, item in enumerate(raw):
                if not isinstance(item, dict):
                    continue
                providers.append(Provider(
                    name=item.get("name") or ("provider-%d" % i),
                    base_url=item.get("base_url") or item.get("baseUrl") or item.get("endpoint") or "",
                    api_key=item.get("api_key") or item.get("apiKey") or "",
                    models=item.get("models") or ([item["model"]] if item.get("model") else []),
                    families=item.get("families") or [],
                    auth=item.get("auth") or "bearer",
                    priority=item.get("priority", 100),
                    weight=item.get("weight", 1),
                    enabled=item.get("enabled", True),
                    timeout_s=item.get("timeout_s"),
                ))
        if not providers:
            # ---- 向后兼容：旧的单 endpoint / apiKey / model ----
            endpoint = os.environ.get("LLM_ENDPOINT") or conf.get("endpoint") or ""
            key = os.environ.get("LLM_API_KEY") or conf.get("apiKey") or ""
            model = os.environ.get("LLM_MODEL") or conf.get("model") or ""
            if endpoint or key:
                providers.append(Provider(
                    name="legacy",
                    base_url=endpoint,
                    api_key=key,
                    models=[model] if model else [],
                    families=[detect_family(model)] if detect_family(model) else [],
                    auth="bearer",
                    priority=100, weight=1,
                ))
                self.log("检测到旧版单点配置，已折叠为 provider=legacy")
        next_key = os.environ.get("OPENAI_NEXT_API_KEY", "").strip()
        if next_key:
            # Public /api/pricing catalog lists these chat-capable candidates.
            # Its model_ratio/completion_ratio fields do not state currency or
            # per-token units, so they cannot verify a USD/M-token threshold.
            # Availability of this specific credential still requires an
            # authenticated request; the public /v1/models endpoint returns 401.
            next_models = [
                "gpt-4o-mini", "gpt-4.1-mini", "gpt-5-mini",
                "deepseek-chat", "gemini-2.5-flash-lite",
            ]
            providers.append(Provider(name="openai-next", base_url="https://api.openai-next.com/v1",
                                      api_key=next_key, models=next_models,
                                      priority=1000, timeout_s=20))
        return [p for p in providers if p.base_url]

    # ------------------------------------------------------------------ 选择
    def _candidates(self, model=None, providers_hint=None, now=None):
        now = time.time() if now is None else now
        hint = [str(x).lower() for x in (providers_hint or [])]
        out = []
        for p in self.providers:
            if not p.enabled:
                continue
            if p.in_cooldown(now):
                continue
            if not p.supports(model):
                continue
            if hint and p.name.lower() not in hint:
                continue
            out.append(p)
        # 优先级升序；同优先级内按 weight 造槽位做轮询
        out.sort(key=lambda x: (x.priority, x.name))
        return out

    def _ordered_for_attempt(self, candidates):
        """按 priority 分组，组内加权轮询，返回尝试顺序。"""
        if not candidates:
            return []
        ordered = []
        by_pri = {}
        for p in candidates:
            by_pri.setdefault(p.priority, []).append(p)
        for pri in sorted(by_pri):
            group = by_pri[pri]
            slots = []
            for p in group:
                slots.extend([p] * p.weight)
            if not slots:
                continue
            with self._lock:
                start = self._rr.get(pri, 0)
                self._rr[pri] = (start + 1) % len(slots)
            rotated = slots[start % len(slots):] + slots[: start % len(slots)]
            # 去重保持首次出现顺序
            seen = set()
            for p in rotated:
                if p.name in seen:
                    continue
                seen.add(p.name)
                ordered.append(p)
        return ordered

    def select(self, model=None, providers_hint=None):
        cands = self._candidates(model=model, providers_hint=providers_hint)
        ordered = self._ordered_for_attempt(cands)
        return ordered[0] if ordered else None

    # ------------------------------------------------------------------ 探活
    def probe(self, provider, force=False):
        now = time.time()
        ttl = float(self.routing.get("probe_ttl_s", 30))
        if not force and provider.probed_at and (now - provider.probed_at) < ttl:
            return provider.ok
        url = provider.endpoint("/models")
        req = urllib.request.Request(url, method="GET",
                                     headers={"Accept": "application/json", **provider.auth_header()})
        started = time.perf_counter()
        try:
            with urllib.request.urlopen(req, timeout=float(self.routing.get("probe_timeout_s", 3))) as r:
                r.read(2048)
                provider.ok = True
                provider.probe_note = "GET /models %s" % r.status
        except urllib.error.HTTPError as e:
            if e.code == 404:
                # 网关不一定实现 /models：可达即视为 ok，但注明探活方式不可用
                provider.ok = True
                provider.probe_note = "GET /models 404（网关未提供该端点，按可达处理）"
            elif e.code in (401, 403):
                provider.ok = False
                provider.probe_note = "GET /models %s（鉴权/权限问题）" % e.code
            else:
                provider.ok = False
                provider.probe_note = "GET /models %s" % e.code
        except Exception as e:  # noqa: BLE001
            provider.ok = False
            provider.probe_note = "探活失败: %s" % _short_err(e, provider)
        finally:
            provider.probed_at = time.time()
            provider.last_ms = int((time.perf_counter() - started) * 1000)
        self.log("probe %-14s ok=%s %sms %s" % (provider.name, provider.ok,
                                                provider.last_ms, provider.probe_note))
        return provider.ok

    def health(self, probe=False):
        now = time.time()
        rows = []
        for p in self.providers:
            if probe:
                self.probe(p)
            rows.append(p.public(now))
        # 总体 ok：至少一个 provider 可用（未被冷却/未探活失败）
        alive = [p for p in self.providers if p.enabled and not p.in_cooldown(now) and p.ok is not False]
        return {
            "ok": bool(alive),
            "config_mode": self.config_mode,
            "provider_count": len(self.providers),
            "alive_count": len(alive),
            "default_model": self.default_model or None,
            "non_chat_models": sorted(self.non_chat),
            "providers": rows,
            "routing": self.routing,
            "last_route": self.last_route,
            "note": "本响应不含任何 api key；has_key 只表示是否配置了 key",
        }

    # ------------------------------------------------------------------ 调用
    def chat(self, messages, model=None, temperature=0.8, max_tokens=220,
             response_format=None, providers_hint=None,
             total_budget_s=None, try_timeout_s=None, extra_body=None):
        """按候选顺序尝试，返回 RouteResult(status, body, route)。"""
        budget = float(total_budget_s or self.routing.get("default_total_budget_s", 180))
        per_try = float(try_timeout_s or self.routing.get("default_try_timeout_s", 75))
        max_attempts = int(self.routing.get("max_attempts", 4))
        cooldown = float(self.routing.get("cooldown_s", 60))

        # 请求没指定 model → 用配置里的默认对话模型；
        # 但**只有当某个 provider 真的支持它**时才强制，否则退回"让 provider 自己挑"，
        # 避免默认模型把整套 provider 全过滤掉（曾经导致 QA 场景全 503）。
        automatic = not model
        if not model and self.default_model:
            if self._candidates(model=self.default_model, providers_hint=providers_hint):
                model = self.default_model
            else:
                self.log("默认模型 %s 无 provider 支持，本次不强制（退回 provider 默认）"
                         % self.default_model)

        # 明确不是 chat 模型：直接拒绝，别浪费一次上游往返
        if model and model in self.non_chat:
            route = {"provider": None, "model": model, "attempts": [], "failed_over": False,
                     "reason": "not_a_chat_model"}
            self.last_route = dict(route, ts=time.time())
            self.log("拒绝：%s 不是 chat 模型（配置 non_chat_models）" % model)
            return RouteResult(400, {"error": "model is not a chat model",
                                     "model": model, "_route": route}, route)

        cands = self._ordered_for_attempt(
            self._candidates(model=model, providers_hint=providers_hint))
        if automatic:
            backup = self._candidates(model="gpt-4o-mini", providers_hint=providers_hint)
            cands.extend(p for p in backup if p.name == "openai-next" and p not in cands)
        attempts = []
        started_all = time.perf_counter()

        if not cands:
            route = {"provider": None, "model": model, "attempts": [],
                     "failed_over": False,
                     "reason": "no_candidate" if not self.providers else "all_in_cooldown_or_unsupported"}
            self.last_route = dict(route, ts=time.time())
            self.log("无可用 provider（model=%s hint=%s）" % (model, providers_hint))
            return RouteResult(503, {"error": "no llm provider available",
                                     "reason": route["reason"],
                                     "_route": route}, route)

        for p in cands[:max_attempts]:
            elapsed = time.perf_counter() - started_all
            if elapsed >= budget:
                self.log("总预算 %.0fs 已耗尽，停止转移" % budget)
                break
            timeout = min(per_try, max(1.0, budget - elapsed))
            body = {
                "model": ("gpt-4o-mini" if automatic and p.name == "openai-next"
                          else model or (p.models[0] if p.models else "")),
                "messages": messages or [],
                "temperature": temperature,
                "max_tokens": max_tokens,
            }
            if response_format:
                body["response_format"] = response_format
            if extra_body:
                body.update(extra_body)

            t0 = time.perf_counter()
            try:
                data = json.dumps(body, ensure_ascii=False).encode("utf-8")
                req = urllib.request.Request(
                    p.endpoint("/chat/completions"), data=data, method="POST",
                    headers={"Content-Type": "application/json",
                             "Accept": "application/json", **p.auth_header()})
                with urllib.request.urlopen(req, timeout=timeout) as r:
                    raw = r.read()
                ms = int((time.perf_counter() - t0) * 1000)
                p.last_ms = ms
                p.last_error = ""
                p.ok = True
                attempts.append({"provider": p.name, "error": None, "ms": ms, "status": 200})
                route = {
                    "provider": p.name,
                    "model": body["model"],
                    "attempts": attempts,
                    "failed_over": len(attempts) > 1,
                    "total_ms": int((time.perf_counter() - started_all) * 1000),
                }
                self.last_route = dict(route, ts=time.time())
                self.log("选路成功 provider=%s model=%s %sms attempts=%d failed_over=%s"
                         % (p.name, body["model"], ms, len(attempts), route["failed_over"]))
                return RouteResult(200, raw, route)

            except urllib.error.HTTPError as e:
                ms = int((time.perf_counter() - t0) * 1000)
                detail = ""
                try:
                    detail = e.read().decode("utf-8", "ignore")[:300]
                except Exception:
                    pass
                err = "HTTP %s" % e.code
                p.last_error = err
                p.last_ms = ms
                attempts.append({"provider": p.name, "error": err, "ms": ms,
                                 "status": e.code, "detail": redact(detail, p.api_key)})
                retryable = e.code in (408, 409, 425, 429) or 500 <= e.code < 600
                if retryable:
                    p.cooldown_until = time.time() + cooldown
                    self.log("转移：provider=%s %s（重试类错误）→ cooldown %.0fs"
                             % (p.name, err, cooldown))
                    continue
                # 非重试类 4xx：不再转移（避免掩盖请求本身的错误），直接回给调用方
                route = {"provider": p.name, "model": body["model"], "attempts": attempts,
                         "failed_over": len(attempts) > 1, "reason": "non_retryable_4xx",
                         "total_ms": int((time.perf_counter() - started_all) * 1000)}
                self.last_route = dict(route, ts=time.time())
                self.log("不转移：provider=%s %s（请求类错误）" % (p.name, err))
                return RouteResult(e.code, {"error": "upstream %s" % e.code,
                                            "detail": redact(detail, p.api_key),
                                            "_route": route}, route)

            except Exception as e:  # 连接拒绝/超时/DNS 等
                ms = int((time.perf_counter() - t0) * 1000)
                err = _short_err(e, p)
                p.last_error = err
                p.last_ms = ms
                p.cooldown_until = time.time() + cooldown
                attempts.append({"provider": p.name, "error": err, "ms": ms})
                self.log("转移：provider=%s %s → cooldown %.0fs" % (p.name, err, cooldown))
                continue

        route = {"provider": None, "model": model, "attempts": attempts,
                 "failed_over": len(attempts) > 1, "reason": "all_attempts_failed",
                 "total_ms": int((time.perf_counter() - started_all) * 1000)}
        self.last_route = dict(route, ts=time.time())
        self.log("全部 provider 失败 attempts=%s" % [a["provider"] for a in attempts])
        return RouteResult(502, {"error": "all llm providers failed",
                                 "attempts": attempts, "_route": route}, route)


def _short_err(exc, provider=None):
    """把异常压成一行可读摘要，并把 key 抹掉。"""
    name = type(exc).__name__
    msg = str(exc)
    if isinstance(exc, urllib.error.URLError):
        msg = str(getattr(exc, "reason", msg))
    msg = msg.replace("\n", " ")[:160]
    if provider is not None:
        msg = redact(msg, provider.api_key)
    return "%s: %s" % (name, msg)


# --------------------------------------------------------------------- 便捷入口
def load_config(path):
    """读配置：环境变量 LLM_CONFIG_JSON 优先，其次文件；失败返回 {}。"""
    env = os.environ.get("LLM_CONFIG_JSON", "").strip()
    if env:
        try:
            return json.loads(env)
        except Exception:
            pass
    if path and os.path.exists(path):
        try:
            with open(path, "r", encoding="utf-8") as f:
                return json.load(f) or {}
        except Exception as e:  # noqa: BLE001
            print("[llm-router] 配置读取失败: %s" % e)
    return {}


def build_default_router(config_path):
    return LLMRouter(load_config(config_path))
