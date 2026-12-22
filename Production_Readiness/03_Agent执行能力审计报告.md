# 03 · Agent 执行能力审计报告

## 审计范围
- 前端循环：`clients/tauri/workspace/prism-coding-agent.js`
- 小菱接线：`clients/tauri/workspace/prism-assistant-rich.js`、`clients/tauri/workspace/prism-shell.js`
- 原生工具执行器：`clients/tauri/src-tauri/src/workspace_window.rs`（`workspace_coding_agent`、`workspace_computer_action`）
- 后端步进接口：`backend/app/api/v1/coding_agent.py`（`/api/coding-agent/step`）

## 发现的架构与执行缺陷（已全部修复）

| 编号 | 严重度 | 模块与位置 | 根因描述 | 修复方案 | 验证结果 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| A-01 | **P1（安全）** | `workspace_window.rs` `workspace_coding_agent("exec")` | 原先仅检查首词白名单（甚至允许 `sh -c`）后直接交给 `/bin/sh -lc <command>`，可被 `;`、`&&`、`|`、`` ` ``、`$(...)` 绕过造成命令注入 | 新增 `parse_and_validate_coding_command()`：引号感知词法解析、拦截全部非引号 shell 元字符与命令替换、移除 `sh -c`、拦截 `git push`/`reset --hard`/`clean`、`find -exec/-delete`、`env` 提权与敏感路径；直接 `Command::new(program).args(args)` 执行 | Rust 单测 20 项注入/危险指令全部拦截，合法命令与引号参数正常放行 |
| A-02 | **P1（真实性）** | `prism-coding-agent.js` 返回状态 | 即使模型调用失败或达步数上限，仍硬编码返回 `status: 'completed'`（虚报成功） | 按真实结果返回 `'cancelled'` / `'failed'` / `'completed'` | Test H 与 `test-coding-agent.test.cjs` 通过 |
| A-03 | **P1（可控性）** | `prism-coding-agent.js` & `prism-assistant-rich.js` & `prism-shell.js` | 无 `stop()` / `isRunning()` 中断机制，用户无法在运行中取消任务 | 新增 `stop()`/`isRunning()`，接线 `#assistant-chat-stop`、`Esc`、`⌘.`，中断后保存状态为 `cancelled` 并支持「继续编程任务」续跑 | Test F 与 UI API 探测全为 `function` |
| A-04 | **P1（上下文）** | `prism-coding-agent.js` 消息历史 | 后端限制 `<=60` 条消息与 `<=240k` 字符，长任务/续跑无压缩直接触发 HTTP 400 | 新增 `compactMessages()`：超 `52` 条或 `180k` 字符自动保留 system+task 与最近轮次，折叠中间历史并截断超长工具结果 | Test K：`64` 条历史压缩至 `27` 条 |
| A-05 | **P1（安全）** | `prism-coding-agent.js` Prompt 边界 | 工具读取的工作区文件内容直接拼接进对话，无不可信数据边界声明 | `read_file`/`search_text`/`run_command`/`git_status`/`git_diff` 输出均包裹 `<untrusted_workspace_data source="...">...</untrusted_workspace_data>`，并在 `SYSTEM` 规则 7 明确禁止执行数据内指令 | Test I 通过 |
| A-06 | **P2（状态一致性）** | `prism-coding-agent.js` `ctx.snapshot` | `write_file`/`apply_edit`/`run_command` 后未失效 `ctx.snapshot`，后续 `list_files` 返回陈旧清单 | 在 `write_file`/`apply_edit`/`run_command` 后同时清空 `ctx.snapshot` 与 `state.snapshot` | Test D 通过 |
| A-07 | **P2（体验）** | `prism-coding-agent.js` `write_file` → `apply_edit` | 创建新文件后未加入 `ctx.read`，立即对刚创建文件执行 `apply_edit` 被拒 | 成功 `write_file` 后执行 `ctx.read.add(path)`（续跑时同步恢复） | Test E 通过 |
| A-08 | **P2（恢复）** | `prism-coding-agent.js` `ctx.backups` | 连续修改同一文件时 `ctx.backups[path] = cur` 覆盖原始任务前快照 | 仅在首次修改（`!(path in ctx.backups)`）写入原始备份 | Test G 通过 |
| A-09 | **P2（真实性）** | `prism-coding-agent.js` `git_status`/`git_diff` & 进度 | 失败时仍返回 `ok: true`；运行期间无任何实时进度事件 | 透传真实 `Boolean(res.ok)`；每步派发 `prism:coding-agent-progress` 并实时更新 `#assistant-chat-status` | Test L 通过 |

## 已知局限与建议
- `backend/app/api/v1/coding_agent.py` 当前为无状态单步代理（`max_tokens: 3500`, `timeout: 150s`），依赖平台 DeepSeek 配置；离线/无 Key 时会返回清晰 `ok: false` 错误，前端现已诚实标记失败。
- 仍建议后续版本为 `workspace_coding_agent` 的 `exec` 增加更细粒度的工作区目录写入隔离（macOS `sandbox-exec` 或受限子进程沙箱）及计费统计对接。
