"""批准执行不能把模型生成的密码提交给修改密码工具。"""

import pytest

from app.services.deepseek_responses_runtime import (
    DeepSeekResponsesRuntime,
    ToolCall,
    ToolExecutionResult,
)
from tests.unit.services.test_deepseek_responses_runtime import (
    InMemoryCheckpointStore,
    ScriptedTransport,
    _function_response,
    _message_response,
)


class PasswordApprovalExecutor:
    def __init__(self) -> None:
        self.calls: list[tuple[ToolCall, bool]] = []

    async def execute(self, call: ToolCall, *, approved: bool = False) -> ToolExecutionResult:
        self.calls.append((call, approved))
        if not approved:
            return ToolExecutionResult.approval_required(
                operation="修改密码",
                impact="验证旧密码并设置新密码",
                danger=True,
            )
        return ToolExecutionResult.success({"changed": True})


@pytest.mark.asyncio
async def test_approving_change_password_is_blocked_without_execution() -> None:
    executor = PasswordApprovalExecutor()
    store = InMemoryCheckpointStore()
    transport = ScriptedTransport([
        _function_response(("call_password", "change_own_password", {
            "old_password": "wrong-old-password",
            "new_password": "new-password-1",
        })),
        _message_response("不应执行到模型续跑"),
    ])
    runtime = DeepSeekResponsesRuntime(
        transport=transport,
        tool_executor=executor,
        checkpoint_store=store,
    )
    started = await runtime.start("帮我改密码", run_id="run_password_guard")
    assert started.status == "waiting_approval"

    result = await runtime.approve("run_password_guard", "call_password", confirmation="确认")
    assert result.status == "failed"
    assert "密码修改不能通过对话审批执行" in result.error
    assert [(call.name, approved) for call, approved in executor.calls] == [("change_own_password", False)]
