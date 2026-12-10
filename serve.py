#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
《Elexplorer（电子探索）》本地启动器 = 静态文件服务 + LLM 代理

为什么需要这层代理：
  1. AMD Radeon 的 OpenAI 兼容端点不返回 Access-Control-Allow-Origin，
     浏览器直连会被 CORS 拦死；
  2. API Key 不该出现在前端代码里（页面源码可读、会被截图带进演示）。

用法：
    python serve.py            # 默认 http://127.0.0.1:8000
    python serve.py 8080       # 指定端口

Key 来源优先级：环境变量 > llm.config.json > 内置默认（首次运行会写回配置文件）。
没有配置 Key 时，游戏照常可玩——NPC 走本地规则决策，只是少了"模型自由发挥"。

接口：
    POST /llm/chat   请求体 {messages:[{role,content}], temperature?, max_tokens?}
                     返回上游 chat.completion 原样 JSON
    GET  /health     健康检查，返回模型与配置状态（不泄露 Key）
"""

import json
import os
import sys
import urllib.error
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

# Windows 控制台默认 GBK，打印 ✓/✗ 等符号会 UnicodeEncodeError 直接崩掉服务。
# 这里统一把标准输出/错误切到 UTF-8（不支持的字符用 replace 兜底，绝不因打印中断）。
try:
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    sys.stderr.reconfigure(encoding='utf-8', errors='replace')
except Exception:
    pass

ROOT = os.path.dirname(os.path.abspath(__file__))
# 允许用 LLM_CONFIG_PATH 指向另一份配置文件（QA 隔离 / 多账号切换用；不设则用项目根下的）
CONF_PATH = os.environ.get('LLM_CONFIG_PATH') or os.path.join(ROOT, 'llm.config.json')

DEFAULTS = {
    'endpoint': 'https://developer.amd.com.cn/radeon/api/v1/chat/completions',
    # ⚠️ 密钥一律不写进源码：只从 llm.config.json（已 .gitignore）或环境变量 LLM_API_KEY 读。
    # 2026-11-17 安全修补：此处原本硬编码了一个真实 key，一旦本文件被提交/分享即泄露。
    'apiKey': '',
    'model': 'Qwen3.8-27B',
}


def load_conf():
    conf = dict(DEFAULTS)
    if os.path.exists(CONF_PATH):
        try:
            with open(CONF_PATH, 'r', encoding='utf-8') as f:
                conf.update(json.load(f) or {})
        except Exception as e:
            print('[warn] llm.config.json 读取失败:', e)
    # 环境变量优先（注意：用 or 而不是 get(default)，否则"变量存在但为空"会把配置清空）
    conf['endpoint'] = os.environ.get('LLM_ENDPOINT') or conf.get('endpoint')
    conf['apiKey'] = os.environ.get('LLM_API_KEY') or conf.get('apiKey')
    conf['model'] = os.environ.get('LLM_MODEL') or conf.get('model')
    if not os.path.exists(CONF_PATH):
        try:
            with open(CONF_PATH, 'w', encoding='utf-8') as f:
                json.dump(conf, f, ensure_ascii=False, indent=2)
            print('[info] 已写入 llm.config.json（该文件含密钥，勿提交到公开仓库）')
        except Exception:
            pass
    return conf


CONF = load_conf()

# ---------- 多上游路由（llm_router.py） ----------
# 有 providers 就多路；只有旧 endpoint/apiKey 就自动折成单路（向后兼容）。
try:
    import llm_router
    ROUTER = llm_router.LLMRouter(CONF, log=lambda m: print(m, flush=True))
except Exception as e:  # noqa: BLE001
    ROUTER = None
    print('[warn] llm_router 加载失败，回退单上游模式:', e)


class ElexServer(ThreadingHTTPServer):
    """并发友好的 HTTP 服务（多智能体并行跑浏览器回归的必需项）。

    背景（dev-npc 实测定位）：socketserver 默认 request_queue_size = 5。
    5 个 agent 同时拉 100MB 级 GLB 时，已完成 TCP 握手但还没被 accept 的连接
    会被内核（Windows backlog 上限）直接丢掉，客户端就报
      ECONNREFUSED / Failed to fetch dynamically imported module
    而同一时刻 /index.html 又是 200 —— 看起来像代码坏了，其实是服务端 backlog 太小。
    """
    request_queue_size = 256     # listen backlog（默认 5，太小）
    daemon_threads = True        # 退出时不被工作线程挂住
    allow_reuse_address = True   # 重启立刻能绑端口，避免 TIME_WAIT 占用


class Handler(SimpleHTTPRequestHandler):
    server_version = 'Elexplorer/1.0'

    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def end_headers(self):
        # 开发期禁用缓存：ES 模块被强缓存会导致"改了代码但界面没变"。
        # 所有响应都不缓存，保证刷新即拿到最新 JS/CSS。
        self.send_header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
        self.send_header('Pragma', 'no-cache')
        self.send_header('Expires', '0')
        super().end_headers()

    def log_message(self, fmt, *args):
        # 静音常规静态日志，只保留错误
        if args and str(args[1]).startswith(('4', '5')):
            sys.stderr.write('%s - %s\n' % (self.address_string(), fmt % args))

    # ---------- 配置热重载 ----------
    _conf_mtime = None

    def _maybe_reload_conf(self):
        """llm.config.json 变了就热重载（加新 base_url/key 不用重启服务）。"""
        global CONF
        try:
            mt = os.path.getmtime(CONF_PATH)
        except OSError:
            return
        if Handler._conf_mtime is None:
            Handler._conf_mtime = mt
            return
        if mt == Handler._conf_mtime:
            return
        Handler._conf_mtime = mt
        try:
            new_conf = load_conf()
            CONF.clear()
            CONF.update(new_conf)
            if ROUTER is not None:
                ROUTER.reload(new_conf)
            print('[info] llm.config.json 已变更 → 已热重载 provider 配置（无需重启）', flush=True)
        except Exception as e:  # noqa: BLE001
            print('[warn] 配置热重载失败，继续用旧配置:', e, flush=True)

    # ---------- LLM 代理（多上游路由） ----------
    def do_POST(self):
        self._maybe_reload_conf()
        if self.path.split('?')[0] != '/llm/chat':
            self.send_error(404, 'Not Found')
            return
        try:
            length = int(self.headers.get('Content-Length') or 0)
            payload = json.loads(self.rfile.read(length) or b'{}')
        except Exception as e:
            self._json(400, {'error': 'bad json: %s' % e})
            return

        # 请求级可选参数（前端不需要传，诊断/测试用）
        model = payload.get('model') or None
        hint = payload.get('providers_hint') or None
        try_timeout = payload.get('timeout_s')
        budget = payload.get('budget_s')
        rf = payload.get('response_format', {'type': 'json_object'})

        # 网关附加规则（实测 2026-11-17）：用 response_format=json_object 时，
        # prompt 里必须出现 "json" 字样，否则上游 400：
        #   "Prompt must contain the word 'json' in some form to use 'response_format' of type 'json_object'."
        # 现有 npc_brain.js / dialogue.js 的提示词都带了 JSON 要求，但这里做兜底，
        # 避免以后有人改提示词漏掉导致整条链路静默 400。
        messages = list(payload.get('messages') or [])
        if isinstance(rf, dict) and rf.get('type') == 'json_object':
            blob = json.dumps(messages, ensure_ascii=False).lower()
            if 'json' not in blob:
                messages.append({'role': 'system',
                                 'content': '输出必须是合法 JSON 对象（json only，不要解释文字）。'})

        if ROUTER is not None:
            res = ROUTER.chat(
                messages=messages,
                model=model,
                temperature=payload.get('temperature', 0.8),
                max_tokens=payload.get('max_tokens', 220),
                response_format=rf,
                providers_hint=hint,
                try_timeout_s=try_timeout,
                total_budget_s=budget,
            )
            route = res.route
            if res.status == 200:
                self._send_upstream_ok(res.body, route)
            else:
                obj = res.json()
                obj['_route'] = route
                self._json(res.status, obj)
            return

        # ---- 兜底：llm_router 不可用时沿用旧单点逻辑（保证服务不因路由层出问题而挂） ----
        if not CONF.get('apiKey'):
            self._json(503, {'error': 'no api key configured'})
            return
        body = {
            'model': CONF.get('model') or payload.get('model'),
            'messages': payload.get('messages') or [],
            'temperature': payload.get('temperature', 0.8),
            'max_tokens': payload.get('max_tokens', 220),
            'response_format': {'type': 'json_object'},
        }
        data = json.dumps(body, ensure_ascii=False).encode('utf-8')
        req = urllib.request.Request(
            CONF['endpoint'], data=data, method='POST',
            headers={
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + CONF['apiKey'],
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                raw = r.read()
            self._send_upstream_ok(raw, {'provider': 'legacy-direct', 'failed_over': False})
        except urllib.error.HTTPError as e:
            detail = e.read().decode('utf-8', 'ignore')[:400]
            self._json(e.code, {'error': 'upstream %s' % e.code, 'detail': detail})
        except Exception as e:
            self._json(502, {'error': 'upstream failed: %s' % e})

    def _send_upstream_ok(self, raw, route):
        """把上游 chat.completion 原样回给前端，同时注入 _route 供诊断。"""
        try:
            obj = json.loads(raw.decode('utf-8'))
            if isinstance(obj, dict):
                obj['_route'] = route
                raw = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        except Exception:
            pass
        try:
            self.send_response(200)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Cache-Control', 'no-store')
            self.send_header('X-LLM-Provider', str((route or {}).get('provider')))
            self.send_header('X-LLM-Failed-Over', '1' if (route or {}).get('failed_over') else '0')
            self.send_header('Content-Length', str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
        except (ConnectionAbortedError, ConnectionResetError, BrokenPipeError):
            pass   # 浏览器等不及先断了：上游已经成功，安静收场即可

    def do_GET(self):
        self._maybe_reload_conf()
        path = self.path.split('?')[0]
        if path == '/health':
            # 服务端并发配置（排查"随机 ECONNREFUSED/模块加载失败"时第一眼要看这个）
            srv_info = {
                'class': type(self.server).__name__,
                'request_queue_size': getattr(self.server, 'request_queue_size', None),
                'daemon_threads': getattr(self.server, 'daemon_threads', None),
                'note': 'request_queue_size 默认 5 太小；本服务已设 256，多 agent 并发拉 GLB 不再丢连接',
            }
            if ROUTER is not None:
                # probe=1 时才真去探活（默认读缓存，避免探活拖慢 /health）
                want_probe = 'probe=1' in self.path
                payload = ROUTER.health(probe=want_probe)
                payload['server'] = srv_info
                self._json(200, payload)
            else:
                self._json(200, {
                    'ok': True,
                    'model': CONF.get('model'),
                    'hasKey': bool(CONF.get('apiKey')),
                    'endpoint': CONF.get('endpoint'),
                    'providers': [],
                    'note': 'llm_router 未加载，单上游模式',
                    'server': srv_info,
                })
            return
        if path == '/llm/routes':
            if ROUTER is not None:
                h = ROUTER.health(probe=False)
                self._json(200, {
                    'config_mode': h['config_mode'],
                    'providers': h['providers'],
                    'routing': h['routing'],
                    'last_route': h['last_route'],
                })
            else:
                self._json(200, {'config_mode': 'none', 'providers': [], 'last_route': None})
            return
        super().do_GET()

    def _json(self, code, obj):
        raw = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    httpd = ElexServer(('127.0.0.1', port), Handler)
    print('Elexplorer · 电子探索  serving at http://127.0.0.1:%d/index.html' % port)
    print('并发配置：request_queue_size=%d daemon_threads=%s（默认 backlog 仅 5，多 agent 并拉 GLB 会丢连接）'
          % (httpd.request_queue_size, httpd.daemon_threads))
    if ROUTER is not None:
        provs = ROUTER.providers
        print('LLM 路由：%d 个 provider（%s），诊断口 GET /health 与 /llm/routes'
              % (len(provs), '、'.join('%s[pri%d]' % (p.name, p.priority) for p in provs)))
        print('  默认 model：%s' % (CONF.get('model') or '(未设置)'))
    else:
        print('NPC 模型：%s  (%s)' % (CONF.get('model'),
                                      'key ✓' if CONF.get('apiKey') else 'key ✗ 走本地规则'))
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print('\nbye')


if __name__ == '__main__':
    main()
