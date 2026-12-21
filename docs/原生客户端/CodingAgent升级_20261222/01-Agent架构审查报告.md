# 01 · Agent 架构审查报告（改造前）

日期 2026-12-22 · 基线 0.27.77 / 4.10.87

## 1. 检查范围

| 层 | 文件（行数） |
|---|---|
| 小菱主 Agent（服务端 Responses 循环） | `backend/app/services/agent_responses_service.py`（6619） |
| 模型网关（DeepSeek Responses） | `deepseek_responses_service.py`（1319）、`deepseek_responses_runtime.py`（3250） |
| 团队/子 Agent | `agent_mesh_dispatcher.py`、`agent_teams.py`、`agent_mesh_service.py` |
| 本机（Ollama）助手 | `clients/tauri/src-tauri/src/local_assistant.rs`（1592） |
| 本地工作区 / 编辑日志 | `local_workspace.rs`（3291）、`local_edit_journal.rs`、`local_workspace_snapshot.rs` |
| 前端对话/富回合 | `desktop-assistant.js`（2566）、`prism-assistant-rich.js`（3134） |
| 界面操作（虚拟光标） | `prism-virtual-cursor.js`（681）、`workspace_computer_action`（Rust） |
| 本地 Butler 快捷流程 | `prism-butler.js`（1247） |

## 2. 架构总览（改造前）

```
用户 → 小菱面板（desktop-assistant.js / prism-assistant-rich.js）
        ├─ 本地拦截（Greeting / 能力介绍 / 知识直答 / 界面操作 / 截图 …）
        │       └─ prism-virtual-cursor.js → 点击/填表/滚动（仅当前页面 DOM）
        │       └─ workspace_computer_action（打开应用/URL、截图、全屏、最小化）
        ├─ 本机 Ollama 模式（local_assistant.rs）→ 单轮问答 / 源码修改提案（逐处 replace）
        └─ 主站 Agent Responses（/api/agent-responses/stream）
                → AgentResponsesService 循环（服务端）
                    ├─ 模型：DeepSeek Responses（deepseek-v4-flash/pro）
                    ├─ 工具：list_agents、create_agent_team、get_agent_team、
                    │        cancel_agent_team、user_describe_capabilities、
                    │        user_execute_capability、ask_user …
                    ├─ 子 Agent 团队：只读代码审查角色（reader/reviewer/…）
                    ├─ 计费/权限/审批门（billing_runtime_gate、RBAC、ops）
                    └─ SSE 事件 → 前端富回合（思考/工具活动/团队卡片）
        └─ 本地工作区（local_workspace.rs）：读取/搜索/列表/编辑（人手 ⌘I）、编辑日志撤销、
          本地静态规则预检（local_review_rules）、Git 状态。**智能体不能调用这些写能力。**
```

## 3. 逐模块判断

| 检查项 | 现状 | 判定 |
|---|---|---|
| Agent 主入口 | `agent_responses_service.py` 服务端 Responses 循环 + 前端拦截器（本地短路） | 有，但只做"回答/审查编排" |
| 系统提示词 | 服务端多段职责提示（团队、协作、审查） | 有，无编程智能体身份 |
| 模型调用 | `deepseek_responses_service`（Responses API，流式，计费门） | 有 |
| 模型供应商 | 仅 DeepSeek（配置项）；无按模型能力的能力层 | 单供应商 |
| 工具注册/分发 | 服务端固定工具表 + `AgentResponsesService` 分发 | 有（团队类工具） |
| 执行循环 | 服务端 round-trip（多轮工具调用） | 有（但本地文件/终端无工具） |
| 上下文管理 | Responses transcript + 压缩 | 有（对话级） |
| 对话历史 | 服务端会话 + 本地会话列表（0.27.63-66 修） | 有 |
| 项目文件读取 | 服务端只针对"审查文件内容"（上传/云端） | 有（云端）/ 本地：只能人手看 |
| 文件修改 | `local_assistant_proposal` / `workspace_apply_edit`（**要人点**）；服务端无写工具 | ❌ 无自主写 |
| 终端执行 | 无任何命令执行工具 | ❌ |
| 任务状态 | 会话历史有；无"编程任务进度/计划"状态 | ❌ |
| 错误处理 | 工具失败可重试（审查类）；无"读错误→改→再试"的编码闭环 | 部分 |
| 权限控制 | RBAC、计费门、ops 审批、工具分类 | 有（缺"代码写入"授权层） |
| 流式输出 | SSE 事件流 | 有 |
| UI 展示 | 富回合/思考/团队卡/工具活动/readout | 有（无 diff/终端/计划视图） |
| 本地 Butler | `/review /audit-changes /scan-project /find /fix`：规则/模板驱动 | 非 Agent（无工具循环） |

## 4. 核心判断

**改造前的"小菱" = 一个受治理的、团队式的「审查 / 问答 / 界面助理」，不是自主 Coding Agent。**

- 能理解复杂需求、能多轮工具调用（团队类）、能流式、有权限门。
- 但**没有**：自主读写本地项目文件的工具链、**没有**终端执行、**没有** Plan→Act→Observe→Evaluate→Continue 的编码闭环、
  没有"运行测试→看报错→再改"的修复能力、没有编程任务状态/暂停/恢复、没有代码 diff 审阅视图。
- `/fix` 只把"要改的建议"做成 Hunk 提示，仍需人手编辑。

## 5. 改造前的 18 项能力实测判定

| # | 能力 | 结论 | 依据 |
|---|---|---|---|
| 1 | 理解复杂任务 | 部分 ✅ | 能回答并拆解；但交付为文字建议 |
| 2 | 读取整个项目 | ❌ 本地 | 只能读单个文件/被审内容；需人手操作 |
| 3 | 理解文件关联 | 部分 | 审查有上下文检索；本地无索引 |
| 4 | 自主拆解任务 | ✅（文字） | 服务端会拆 |
| 5 | 生成执行计划 | ❌ | 无计划对象/UI |
| 6 | 调用工具 | ✅（团队/界面） | 有服务端团队工具 |
| 7 | 读取文件 | 部分 | 人手打开；无 agent 工具 |
| 8 | 创建文件 | ❌ | — |
| 9 | 修改文件 | ❌（要人确认点保存） | proposal 需人手 |
| 10 | 删除文件 | ❌ | — |
| 11 | 执行终端命令 | ❌ | 无命令 |
| 12 | 运行测试 | ❌ | 无 |
| 13 | 读错误日志 | 部分 | 界面能读，不用于自主修复 |
| 14 | 根据错误继续修复 | ❌ | — |
| 15 | 连续多步 | 部分（审核团队轮） | 非编码步骤 |
| 16 | 记住任务进度 | ❌ | 只有对话历史 |
| 17 | 处理中途失败 | 部分 | 有重试；无改策略再试 |
| 18 | 如实汇报结果 | ✅ | 有 grounding/证据要求 |

**结论：18 项中"完整具备"≈ 4 项（问答/团队/流式/汇报），缺口集中在"本地执行 + 状态 + 闭环"。**
