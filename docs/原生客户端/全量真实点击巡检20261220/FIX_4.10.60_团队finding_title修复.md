---
标题: 团队 finding 缺 title 导致 finding_coverage_incomplete 的 4.10.60 修复
类型: 修复验收
状态: 2026-12-20 完成
更新日期: 2026-12-20
来源: 生产 DB result_json 重放 + 单元测试
置信度: 高
---
# 团队 finding 缺 title → finding_coverage_incomplete（4.10.60）

## 根因

4.10.59 修掉 billing_error 后，简答类团队（494 一句话能力说明、495 XSS 一句话解释）仍「部分完成」：
`verify` 报 `finding_coverage_incomplete`，`bounded_finding_tasks` 为 `one_line` / `xss_one_line`。

- 用 495 的 `agent_team_task.result_json` 本地重放 `summarize_dependencies` 复现：status failed / bounded ['xss_one_line'] / findings 0。
- `agent_team_summary.summarize_dependencies` 遍历 `evidence[].data.issues`；`if not item.get('title'): bounded_tasks.append(...)`。
- `code_reviewer` 的提示词/契约里 issue 只有 `severity, issue_type, line, description, suggestion`，没有 `title` → 所有由 `agent:code_reviewer` 产出 issue 的团队任务都会被判 bounded。
- 给该 result 的每条 issue 补 `title` 后重放：status completed、bounded []、findings 1 → 确认。

## 修复

`backend/app/services/agent_mesh_dispatcher.py` 新增 `normalize_review_issue_titles(data)`，在 code_reviewer handler `orch.review_code(...)` 成功后对 `result.data["issues"]` 缺失/空 title 的条目补 `issue_type`（再不行用 description 前 60 字 / 未命名问题）；已有 title 不动。
回归：`test_code_reviewer_issues_get_title_fallback_for_team_summary`（`test_agent_mesh_dispatcher.py` 64 passed；summary 85 passed）。
版本 VERSION 4.10.60（客户端不改，仍 0.27.43）。
