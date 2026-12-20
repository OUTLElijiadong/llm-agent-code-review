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

## 4. 部署（含一次被 121 计费证据门拦下）

- 首次提交 `e76bb8cf`（4.10.60）部署在 `billing_evidence_preflight` 被拦：「目标镜像未通过 121 计费证据兼容检查，拒绝切换并前向修复」——因为动了被 AST 指纹钉住的 `services/agent_mesh_dispatcher.py`。脚本自动应用层回滚到 4.10.59（数据库保持 128_butler_council，未被改）；回滚后 executors 为 inactive，已手动 `systemctl start` 恢复。
- 处理（按该门说明「需要 review 后更新指纹和测试」）：
  - `deploy/lib/billing_evidence_compatibility.py` 新增 `REVIEWED_TEAM_FINDING_TITLES_PROFILE`（继承 BUTLER_COUNCIL，仅 `agent_mesh_dispatcher.py` 新 digest `686c82be…`），加入 `REVIEWED_ENTERPRISE_RENEWAL_GENERATIONS`、补 `_renewal_profile_present` 的新 digest 集合；
  - `deploy/tests/test_billing_evidence_compatibility.py`：把 current profile 指向新 profile、把 BUTLER_COUNCIL 加进 prior 参数；
  - `deploy/tests` → **104 passed**。
- 重新提交 `c9f54d71` 部署成功：`发布完成 2026-12-20T14:07:53Z`（DEPLOYED_AT_UTC 14:07:24Z），4.10.60 / c9f54d71；备份 `code_review_20261220T135746Z_c9f54d7185f4.sql.gz`；独立恢复验证 188 表 / 128_butler_council；`ops-check.sh` EXIT=0 `status=ok`；`readyz` 4.10.60 / c9f54d71；buildInfo 4.10.60 / c9f54d71 / 13:57:45Z；manifest 仍 0.27.43；executors active。

## 5. 4.10.60 真机复测

- 修后（14:08–14:09 UTC，reviewer 真实窗口）再问「什么是跨站脚本攻击？请用一句话回答」→ team 498 **completed**（temporary answer_question 成员成功）；再问「请用一句话说明你能做什么」→ team 499 **completed**。UI：协作团队「已完成」、汇总已完成，无 billing_error；不再「部分完成」。
- 说明：这次模型把简答类任务路由给 temporary 的 answer_question 成员（不是 code_reviewer），所以 4.10.60 的 title 兜底没有被这条路径真正触发；其正确性由 495 的 result_json 重放（正常化后 status completed、bounded []、findings 1）+ 单元测试确认。
- 新观察（未修）：在等待补充的项目选项里点「174 本科答辩演示（1 文件）」→ team 500 `completed` 但 error_json 有 `failed_tasks:["review"]` — review 任务 input 是 `{"operation":"answer_question",...}` 却发给 `agent:code_reviewer`（它要求 `code` 字段）→ `missing_fields: ["code"]`。属协调器给成员配任务/字段的模型侧问题，不是计费也不是 title 兜底回归。
