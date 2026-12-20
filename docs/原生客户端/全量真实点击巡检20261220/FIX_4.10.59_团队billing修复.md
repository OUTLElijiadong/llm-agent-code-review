---
标题: reviewer 团队 billing_error 根因与 4.10.59 修复
类型: 修复验收
状态: 2026-12-20 完成
更新日期: 2026-12-20
观察时间: 2026-12-20 20:55–21:50 Asia/Taipei
来源: 生产 DB（ai_call_log / billing_reservation）+ 诊断发布 + 真机复测
置信度: 高
tags:
- 主题/项目管理
- 类型/体验复核
---
# reviewer 团队 billing_error 根因与 4.10.59 修复

## 1. 根因（诊断发布 80981fd4 / e2ff473b 抓到）

`ai_call_log.error_message`（诊断后）：
> 模型计费校验失败，调用已停止〔模型返回用量缺失，待人工对账；HTTP 400；{"error":{"message":"Prompt must contain the word 'json' in some form to use 'response_format' of type 'json_object'. ..."}}〕

链条：
1. `temporary_agent_runtime.run_temporary_agent` 的 `answer_question` 分支把默认系统提示词整个替换，新提示词只写「Schema：…」而**没有 json 字样**；
2. `BaseAgent.call_json` 对所有 json_mode 请求都发送 `response_format: {"type": "json_object"}`；
3. DeepSeek 对 JSON mode 的要求是 prompt 中必须出现 word `json` → 返回 HTTP 400、无 usage；
4. `metered_call` 因「模型返回用量缺失，待人工对账」抛 `BillingError`（预占保持 unknown）→ `agents/base` → `模型计费校验失败，调用已停止` → team task 失败 → 「团队未完成」。
5. 因此 coordinator（`chat_assistant`，Responses 协议/别的提示词）正常，admin 团队（platform_cost_scope，不经过该 user 团队计费分支）正常；只有 reviewer 这种 `answer_question` 临时成员必败。

此前 11-28 的成功记录对应旧提示词/旧 JSON 分支；12-08 起 failure 也是 unknown，相符。

## 2. 修复

- `backend/app/services/temporary_agent_runtime.py`：`answer_question` 系统提示词补上
  「严格输出符合以下 Schema 的 JSON 对象（json_object），不要输出额外文字。」
- `backend/tests/unit/services/test_temporary_agent_runtime.py`：断言 prompt 含 json 字样与这句。
- `backend/app/agents/base.py`：BillingError 记录带上自有错误详情 + HTTP 状态（不记录供应商响应体）。
- 版本 `VERSION` 4.10.59（客户端代码未改，仍 0.27.43）。诊断期间额外两次同版本发布（80981fd4、e2ff473b）只为抓错误详情，正式修复提交 `a4293949`。

## 3. 自动验证

- `.venv/bin/python -m pytest tests/unit/services/test_temporary_agent_runtime.py -q` → **80 passed**。
- py_compile 通过。

## 4. 发布与真机复测

（发布完成后补，见下节。）

### 4.1 诊断发布（两次同版本，仅为了抓错误详情）

- 80981fd4：把 `BillingError` 的自有 message 与 HTTP status 写进 ai_call_log.error_message → 抓到 `模型返回用量缺失，待人工对账；HTTP 400`。
- e2ff473b：再带 provider 响应体 → 抓到根因原文 `Prompt must contain the word 'json' ... json_object`。正式修复提交 `a4293949` 已把 provider body 截掉，只保留自有 error 详情 + HTTP status。

### 4.2 发布

- 发布提交 `a4293949905786901eead722a0a977f1295cd782`；`发布完成 2026-12-20T13:38:30Z`（`current.env` DEPLOYED_AT_UTC 13:38:01Z），previous = `37cea60b` / 4.10.58；VERSION 4.10.59（客户端代码未改，仍 0.27.43）。
- bundle `/tmp/prism-4.10.59.bundle` 63,728 B，sha256 `f04176169ba89aefa04e7ff174c9a6ec6ef8a5cc1daf2c2544c3341ed4cafd1b`；前置 e2ff473b。
- 备份 `code_review_20261220T132821Z_a42939499057.sql.gz`；隔离恢复验证（tables=188、alembic=128_butler_council）通过；`ops-check.sh` EXIT=0 `status=ok can_continue=true`。
- `/readyz` → 4.10.59 / a4293949…；buildInfo 4.10.59 / a429… / 构建 13:28:19Z；manifest 仍是 0.27.43（下载 sha256 1febe877…）；executors stop→deploy→start 后 active。

### 4.3 真机复测（0.27.43 客户端 + 4.10.59 后端，reviewer 真实窗口）

| 时间(UTC) | 操作/结果 |
| --- | --- |
| 13:38 | 「请用一句话说明你能做什么」→ team 494：临时成员调用**成功**（ai_call_log `code_reviewer` success，不再有 billing_error）→ verify 却报 `finding_coverage_incomplete`（bounded `one_line`）→ 显示「部分完成」 |
| 13:39 | 「什么是跨站脚本攻击？请用一句话回答」→ team 495 同样 `finding_coverage_incomplete`（bounded `xss_one_line`）→「部分完成」 |
| 13:40 | 点快捷 chip「团队复核」→ **waiting_input**：出现两个选项「我自己填写项目名称或 project_id」「先帮我列出我名下有哪些项目」（16）→ 点后者 → 续跑 |
| 13:41 | team 496「列出名下项目」**completed** → 顶部「● 回答完成」、团队卡「已完成」、汇总已完成；处理记录 18 项里 1 个工具调用未完成（不影响）→（17） |

结论：billing_error 已消失，reviewer 团队链路（含 waiting_input 回答→续跑→团队完成→回答完成）已经真正跑通。**新观察（未改）**：简答类/纯文本任务被协调器分给 `code_reviewer` 时，该成员输出不带 coverage 字段，verify 会以 `finding_coverage_incomplete` 把整轮判「部分完成」（team 494/495）；这是团队分工/覆盖契约的模型侧问题，不是计费，留待后续评估。
