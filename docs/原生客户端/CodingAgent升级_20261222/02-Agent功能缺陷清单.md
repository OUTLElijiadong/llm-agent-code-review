# 02 · Agent 功能缺陷清单（能力差距 → 修复状态）

改造版本：**0.27.78 / 4.10.88**。状态图例：✅已实现并实测 / 🟡部分 / ⛔未做（明确限制）。

| ID | 缺陷 / 能力缺口 | 严重度 | 改造前证据 | 改造后 | 状态 |
|---|---|---|---|---|---|
| G-01 | 无编码任务循环：一次回答就结束，无 Plan→Act→Observe→Evaluate→Continue | P1 | 服务端团队循环仅覆盖审查/问答 | 客户端 `prism-coding-agent.js`：最多 12 步循环，每步读模型 JSON 决策→执行工具→把真实结果回灌→再决策 | ✅ |
| G-02 | 本地文件读取无 Agent 工具（只能人手点开） | P1 | 小菱无文件工具；本地工作区只有 UI 操作 | `list_files`/`read_file`/`search_text` 工具（复用 workspace_read / workspace_search_text / snapshot） | ✅ |
| G-03 | 不能创建/修改文件 | P1 | 仅 `local_assistant_proposal` 人工点应用 | `write_file`/`apply_edit`（先 read_file 才能写；唯一 old 匹配；走 `workspace_apply_edit` 的编辑日志可撤销） | ✅ |
| G-04 | 不能执行终端命令 | P1 | 无任何 exec | `run_command`：`/bin/sh -lc`，cwd=工作区，白名单（python3/pytest/node/npm/cargo/git/…），危险词拦截，超时（默认60s 上限300s），输出进临时文件防管道阻塞 | ✅ |
| G-05 | 不能跑测试 / 不能根据报错再改 | P1 | 无 | `run_command` 输出真实 exit_code/stdout/stderr 回灌；实测修复闭环（见 07） | ✅ |
| G-06 | 无任务计划/进度状态 | P1 | 仅有对话历史 | 每步保存 state(changed/steps/messages) 到 localStorage `prism:coding-agent:task:v1`；`继续编程任务` 可续跑 | ✅（v1 无独立计划对象，见限制） |
| G-07 | 无中断/恢复；关闭后进度丢失 | P2 | — | state 持久化；重启后说「继续编程任务」继续（需重新打开同一工作区） | ✅ |
| G-08 | 无 diff 审阅/回滚入口 | P2 | 编辑有人工日志，但 agent 改动没入口看 | 回复列「修改过的文件」+ `workspace_undo_edit` 现有 undo 机制可回滚；工具调用记录在呼吸点 | 🟡（无独立 diff 面板） |
| G-09 | 无危险命令/参数校验 | P1(安全) | — | Rust 侧白名单+禁词；`write_file` 必须先读；路径走后端 workspace 校验（相对路径，拒绝越界） | ✅（见 09 安全测试） |
| G-10 | 终端输出可能泄漏密钥 | P2(安全) | — | 输出截断 16k 字符；不主动打印密钥；真实密钥从不进入客户端 JS | 🟡（未做自动脱敏） |
| G-11 | 无模型工具调用能力检测 | P2 | 单一模型 | 走 DeepSeek chat/completions 的 JSON 决策协议（不依赖 function-calling 字段）；模型失败会明确报错 | ✅ |
| G-12 | 无按模型能力配置层 | P3 | 单 provider | 沿用平台 DeepSeek 配置（deepseek_model） | ⛔ 未做多模型 |
| G-13 | 无"修改前先读原文"约束 | P2 | — | runTool 强制：没 read_file 过 → 拒绝 write/apply_edit | ✅ |
| G-14 | 无上下文预算管理 | P2 | 服务端对话有压缩 | 限制 messages ≤60 条 / ≤240k 字符；超限报错提示；工具结果截断（读20k/搜索8k/命令12k） | 🟡（无自动摘要） |
| G-15 | 无独立「编程工作台」UI | P2 | 只有聊天流 | 走既有小菱富回合：每步 tool_calls 显示（步骤 n·工具，completed/failed），最终答复 + 修改文件列表 | 🟡（无专门计划/终端/diff 面板） |
| G-16 | 计费：新端点不走 billing ledger | P1(上线前) | 平台有 billing_runtime_gate | 本原型**直接调 DeepSeek，未记账**：仅内测原型，上线前需接入计费/审计门 | ⛔ 明确限制 |
| G-17 | 工具可访问工作区外路径？ | P1(安全) | — | `workspace_read/apply_edit` 走原有 Workspace 相对路径校验；`exec` cwd 固定 root，但 `sh` 仍可访问绝对路径（白名单只限首词） | 🟡 见 09 |
| G-18 | 「小菱」提示词/能力介绍未提编程任务 | P3 | 旧能力介绍 | 未改文案（能力介绍仍是旧的）；用 `/code` 可用 | ⛔ 待补 |

## 严重度汇总

- P1（核心能力/安全）：G-01..06、G-09、G-16、G-17 → 其中 **6 项已实测实现**；G-16/17 作为**已知限制**在 09 安全报告写明。
- P2：G-07、G-08、G-10、G-13、G-14、G-15 → 5 项部分/实现。
- P3：G-12、G-18 → 未做。

**一句话**：核心编码闭环（读→改→跑→改→报）已打通并实测；「计费接入、全量脱敏、独立编程工作台」是明确的 1.0 后缺口。
