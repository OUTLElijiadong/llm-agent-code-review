"""Coding Agent 模型步进端点。

给 macOS 客户端内置的「编程智能体」循环提供单步模型输出：
客户端把 task + 历史对话（含工具结果）发来，这里调用平台已配置的
DeepSeek 兼容 chat/completions，返回模型的原始 JSON 决策内容。
服务端不存任务状态，状态由客户端保存（可中断/恢复）。
"""
from __future__ import annotations

import logging
from typing import List

import httpx
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from app.core.config import settings
from app.schemas.common import Resp
from app.core.dependencies import get_current_user
from app.models.user import User

logger = logging.getLogger(__name__)

router = APIRouter()


class CodingAgentMessage(BaseModel):
    role: str = Field(default="user", max_length=16)
    content: str = ""


class CodingAgentStepIn(BaseModel):
    messages: List[CodingAgentMessage] = Field(default_factory=list)
    step: int = Field(default=0, ge=0, le=100)
    max_steps: int = Field(default=12, ge=1, le=30)


class CodingAgentStepOut(BaseModel):
    ok: bool = True
    content: str = ""
    error: str = ""
    model: str = ""


def _reply(**kwargs) -> Resp[CodingAgentStepOut]:
    return Resp(data=CodingAgentStepOut(**kwargs))


@router.post("/step", response_model=Resp[CodingAgentStepOut])
async def coding_agent_step(payload: CodingAgentStepIn, user: User = Depends(get_current_user)):
    """单步模型调用：返回编程智能体下一步的 JSON 决策文本（统一 Resp 信封）。"""
    messages = payload.messages or []
    if not messages:
        raise HTTPException(status_code=400, detail="messages 不能为空")
    if len(messages) > 60:
        raise HTTPException(status_code=400, detail="编程智能体对话过长（>60 条），请开始新任务")
    total_chars = sum(len(m.content or "") for m in messages)
    if total_chars > 240_000:
        raise HTTPException(status_code=400, detail="编程智能体上下文过长（>240k 字符），请开始新任务")

    api_key = str(getattr(settings, "deepseek_api_key", "") or "").strip()
    base_url = str(getattr(settings, "deepseek_base_url", "") or "").strip().rstrip("/")
    model = str(getattr(settings, "deepseek_model", "") or "deepseek-chat").strip() or "deepseek-chat"
    if not api_key or not base_url:
        return _reply(ok=False, error="模型未配置（缺少 DeepSeek API 配置）。")
    endpoint = f"{base_url}/chat/completions" if base_url.endswith("/v1") else f"{base_url}/v1/chat/completions"

    clean_messages = [
        {"role": m.role if m.role in {"system", "user", "assistant"} else "user", "content": m.content}
        for m in messages
    ][:60]
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(150.0, connect=15.0), trust_env=False) as client:
            resp = await client.post(
                endpoint,
                headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
                json={
                    "model": model,
                    "messages": clean_messages,
                    "temperature": 0.1,
                    "max_tokens": 3500,
                    "stream": False,
                },
            )
        if resp.status_code >= 400:
            detail = ""
            try:
                detail = str((resp.json() or {}).get("error") or "")[:300]
            except Exception:  # noqa: BLE001
                detail = resp.text[:200]
            logger.warning("[coding-agent] upstream %s: %s", resp.status_code, detail)
            return _reply(ok=False, error=f"模型调用失败（HTTP {resp.status_code}）：{detail}", model=model)
        data = resp.json()
        choices = data.get("choices") or []
        if not choices:
            return _reply(ok=False, error="模型没有返回 choices。", model=model)
        content = str(((choices[0] or {}).get("message") or {}).get("content") or "").strip()
        return _reply(ok=True, content=content, model=model)
    except httpx.TimeoutException:
        return _reply(ok=False, error="模型调用超时（150s）。", model=model)
    except Exception as exc:  # noqa: BLE001
        logger.warning("[coding-agent] step failed: %s", exc)
        return _reply(ok=False, error=f"模型调用异常：{exc}", model=model)
