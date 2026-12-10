#!/usr/bin/env python3
"""对 canonical 后端执行 ASGI 线程池和 CORS 回归测试。

从项目根目录运行：
    python support-patches/test_modelscope_blocking_chat.py

直接提取生产处理函数和 CORS 配置，不导入 Gradio，也不连接上游服务。
"""
from __future__ import annotations

import ast
import asyncio
import json
import os
import tempfile
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import patch

import httpx
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.concurrency import run_in_threadpool

ROOT = Path(__file__).resolve().parents[1]
APP_PATH = ROOT / "modelscope-gradio-package" / "app.py"


def production_source() -> str:
    """直接验证已经合入补丁的生产源码。"""
    source = APP_PATH.read_text(encoding="utf-8")
    if "from starlette.concurrency import run_in_threadpool" not in source:
        raise AssertionError("生产源码缺少 run_in_threadpool 导入")
    return source


def extract_asgi_app(source: str, router: Any, static_dir: Path) -> FastAPI:
    """使用生产处理函数及中间件注册语句构建测试应用。"""
    tree = ast.parse(source, filename=str(APP_PATH))
    names = {"json_error", "health", "chat", "cors_origins"}
    selected = [node for node in tree.body if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name in names]
    if {node.name for node in selected} != names:
        raise AssertionError("未找到预期的生产处理函数")
    middleware = [node for node in tree.body if isinstance(node, ast.Expr)
                  and isinstance(node.value, ast.Call)
                  and isinstance(node.value.func, ast.Attribute)
                  and isinstance(node.value.func.value, ast.Name)
                  and node.value.func.value.id == "app"
                  and node.value.func.attr == "add_middleware"]
    if len(middleware) != 1:
        raise AssertionError("预期恰好一个 CORS 中间件注册语句")
    module = ast.Module(body=selected + middleware, type_ignores=[])
    ast.fix_missing_locations(module)
    namespace = {
        "Any": Any,
        "FastAPI": FastAPI,
        "CORSMiddleware": CORSMiddleware,
        "Request": Request,
        "JSONResponse": JSONResponse,
        "ROUTER": router,
        "app": FastAPI(),
        "json": json,
        "os": os,
        "run_in_threadpool": run_in_threadpool,
    }
    exec(compile(module, str(APP_PATH), "exec"), namespace)
    app = namespace["app"]
    app.mount("/", StaticFiles(directory=str(static_dir), html=True), name="game")
    return app


class BlockingRouter:
    def __init__(self, api_key: str = "test-key") -> None:
        self.providers = [SimpleNamespace(api_key=api_key)] if api_key else [SimpleNamespace(api_key="")]
        self.entered = threading.Event()
        self.release = threading.Event()

    def health(self, probe: bool = False) -> dict[str, Any]:
        return {"ok": True, "probe": probe}

    def chat(self, **kwargs: Any) -> Any:
        self.entered.set()
        if not self.release.wait(timeout=5):
            raise TimeoutError("test did not release blocking router")
        return SimpleNamespace(status=200, route="mock", json=lambda: {"choices": []})


class BlockingChatRegression(unittest.IsolatedAsyncioTestCase):
    async def test_slow_post_does_not_block_health_or_static_get(self) -> None:
        router = BlockingRouter()
        with tempfile.TemporaryDirectory() as tmp:
            Path(tmp, "index.html").write_text("static-ok", encoding="utf-8")
            app = extract_asgi_app(production_source(), router, Path(tmp))
            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
                slow = asyncio.create_task(client.post("/llm/chat", json={"messages": []}))
                try:
                    reached = await asyncio.get_running_loop().run_in_executor(None, router.entered.wait, 2)
                    self.assertTrue(reached, "chat did not enter mocked blocking router")
                    health, static = await asyncio.wait_for(
                        asyncio.gather(client.get("/health"), client.get("/")), timeout=2
                    )
                    self.assertEqual(health.status_code, 200)
                    self.assertEqual(static.status_code, 200)
                    self.assertEqual(static.text, "static-ok")
                    self.assertFalse(slow.done(), "slow chat unexpectedly completed before release")
                finally:
                    router.release.set()
                response = await asyncio.wait_for(slow, timeout=2)
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.json()["_route"], "mock")

    async def test_missing_key_returns_503_without_calling_router(self) -> None:
        router = BlockingRouter(api_key="")
        with tempfile.TemporaryDirectory() as tmp:
            app = extract_asgi_app(production_source(), router, Path(tmp))
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
                response = await client.post("/llm/chat", json={"messages": []})
            self.assertEqual(response.status_code, 503)
            self.assertEqual(response.json(), {"error": "LLM provider key is not configured"})
            self.assertFalse(router.entered.is_set(), "router called despite missing key")

    async def test_cors_preflight_and_missing_key_response(self) -> None:
        cases = [
            ("", ["http://localhost:8000", "http://127.0.0.1:8000"]),
            (" http://localhost:5173, , http://127.0.0.1:4173 ",
             ["http://localhost:5173", "http://127.0.0.1:4173"]),
        ]
        for configured, allowed in cases:
            with self.subTest(configured=configured), patch.dict(os.environ, {"CORS_ORIGINS": configured}):
                router = BlockingRouter(api_key="")
                with tempfile.TemporaryDirectory() as tmp:
                    app = extract_asgi_app(production_source(), router, Path(tmp))
                    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
                        for origin in allowed:
                            preflight = await client.options("/llm/chat", headers={
                                "Origin": origin,
                                "Access-Control-Request-Method": "POST",
                                "Access-Control-Request-Headers": "content-type",
                            })
                            self.assertEqual(preflight.status_code, 200)
                            self.assertEqual(preflight.headers["access-control-allow-origin"], origin)
                            self.assertNotIn("access-control-allow-credentials", preflight.headers)
                            response = await client.post("/llm/chat", json={"messages": []}, headers={"Origin": origin})
                            self.assertEqual(response.status_code, 503)
                            self.assertEqual(response.headers["access-control-allow-origin"], origin)
                            self.assertFalse(router.entered.is_set(), "缺少密钥时仍调用了 router")
                        denied = await client.options("/llm/chat", headers={
                            "Origin": "http://localhost:9999",
                            "Access-Control-Request-Method": "POST",
                        })
                        self.assertEqual(denied.status_code, 400)
                        self.assertNotIn("access-control-allow-origin", denied.headers)


if __name__ == "__main__":
    unittest.main(verbosity=2)
