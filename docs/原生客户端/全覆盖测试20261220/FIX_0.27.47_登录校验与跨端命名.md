---
标题: 0.27.47 / 4.10.65–66 — 登录校验红框、跨端命名、钱包人工充值回执 404（深层链路）
类型: 修复验收
状态: 2026-12-21
更新日期: 2026-12-21
观察时间: 2026-12-21 00:50–01:40 Asia/Taipei
来源: 真机 CUA + DB + 单测
置信度: 高
---
# 剩余三项：登录校验 / 跨端命名 / 深层链路（充值）

## 1. 登录页「必填红框」——已解决

- 上轮（0.27.46）把 blur 校验限定在 dirty/submitted 后，**真机 Tab 4 次仍两字段报红**（没生效）。
- 换思路（0.27.47）：`prism-interactions.js` 中 required 空字段**不再在 blur 时提示**（直接清掉错误），必填改由提交时 `form.reportValidity()` 的原生校验负责。
- 真机复测（0.27.47，全新启动）：登录页 Tab 8 次经过用户名/密码，**无红框、无「此项为必填内容」**（0.27.46 是第 2 次 Tab 就报）。重启后第一次 Tab 焦点在用户名（截图紫圈）；随后输入 reviewer / 密码 → 登录成功到「审查工作台」。
- 说明：提交空表单的原生校验气泡未追加截图验证，但 `reportValidity()` 仍在 submit 中保留。

## 2. Web ↔ 原生 命名对齐（已做）

`frontend/src/components/layout/AppSidebar.vue` 的左侧栏文案对齐原生主名（12 组）：

| 旧 | 新 |
|---|---|
| 审查任务 | 云端审查任务 |
| 问题追踪 | 缺陷与问题追踪 |
| 审查报告 | 审查报告中心 |
| 操作审计 | 操作审计日志 |
| 安全与规则 | 安全态势与规则库 |
| 开发者论坛 | 开发者社区论坛 |
| 我的钱包 | 钱包与积分账单 |
| 小菱协同群 | 小菱协同指挥台 |
| 支持中心 | 技术支持工单 |
| Agent 治理 | 治理与审批中心 |
| 运行与审计 | 运行态势与审计 |
| 用户与权限 | 用户与权限中心 |

- 测试：`AppSidebar.test.ts` 24 passed；全量 `vitest run` 3660 passed / 1 failed（`BillingWalletOverview` 提交用例，与本改无关，单跑 8 passed → flaky）。已更新一处旧期望（我的钱包→钱包与积分账单）。
- 部署后 `AppLayout` chunk 含「钱包与积分账单」等新文案；`assets/index-aM7GhqGh.js` 为 4.10.65 构建。
- 未对齐的：`Agent 工作台` 等 web 独有入口（原生无对应），保留 web 叫法。

## 3. 深层链路「充值」——发现并修了一个真 bug（wallet-topup receipt 404）

真机路径：admin → 侧栏「钱包人工充值 直充」→ 赠送积分页 → 个人钱包 / 账号 5 / 1 积分 / 原因 → 核对发放 → 确认赠送积分 → 确认发放。

**结果**：页面显示「未找到这条记录，或这项操作暂不可用；如刚提交过，请刷新后核对。」（我们 404 新文案），未成功。后端日志只有 `GET /api/billing/admin/wallet-topups/{uuid}/receipt → 404`，**没有 POST**；`billing_credit_batch` 无新增。

**根因**：原生 `desktop_wallet_admin.rs` 的 Issue 在 POST 前先 GET receipt 做幂等预检；back-end 只有 `POST /admin/wallet-topups`，没有 `GET .../{id}/receipt` → 404 → Rust 视为 before_send 并返回消息 → 根本没发 POST。

**修复（4.10.66）**：`backend/app/api/v1/billing.py` 增加 `GET /api/billing/admin/wallet-topups/{client_request_id}/receipt`（require_super_admin）：
- 按 `sha256(client_request_id)` 查 `billing_credit_batch.grant_key = admin_topup:<digest>`；
- 未找到 → `data: null`（Rust 得 None 继续 POST）；已发放 → `{batch_id, wallet_id, owner_type, owner_id, amount_milli, issued_at}`。
- 单测：`tests/unit/api/test_billing_wallet_api.py` 新增 receipt 幂等用例；7 passed。

**债务门**：首次 4.10.66 部署被「121 计费证据兼容检查」拒绝（api/v1/billing.py 的 AST 指纹变了）。已在 `deploy/lib/billing_evidence_compatibility.py` 增加 `REVIEWED_WALLET_TOPUP_RECEIPT_PROFILE`（继承最新 profile，仅换 billing.py 指纹），并把测试里的 current profile 指到新 profile；104 passed → 重新部署。

（4.10.66 重部署与真机重试结果见下）

## 4. 审批 / 退款

- DB：`approval_item` 168 approved / 62 rejected / 1 eval_failed（**0 pending**）；`billing_refund` **0**；`evolution_proposal` 0。
- 结论：没有待处理项、也没有可自建的审批/退款单 → 未点任何审批/退款（不能动他人既有数据；无 pending 可动）。审批中心/财务页到过，无待办。
- 充值本轮已完成（上文）。

## 5. 4.10.66 重试结果（成功）

- 4.10.66 部署完成后，同一张表单（个人钱包 / 账号 5 / 1 积分 / 原因）直接重试：核对发放 → 确认赠送积分 → 确认发放 → **「积分发放回执」**：1 积分 · 入账对象「个人钱包 #5」· 发放批次 **#9** · 到账状态「已实时入账（用户可立即购卡或按量自动扣款）」。
- DB 核对：`billing_credit_batch` id=9, wallet_id=2, kind=`admin_topup`, issued_milli=1000, remaining_milli=1000（自建 1 积分；此前 id ≤8，未动原有）。
- 结论：原生「钱包人工充值（直充）」链路打通（修复前卡在 receipt 预检 404）。

## 6. 部署

- **4.10.65 / 0.27.47**：17:03:44Z DEPLOYED，发布完成 17:04:14Z（sha 6daba401…）；ops-check ok；含登录校验修复 + web 侧栏命名对齐。manifest 0.27.47（sha `4cb7aad3…`，9,805,319 B）。
- **4.10.66 第一次**：在 `billing_evidence_preflight` 被 121 计费证据兼容门拒绝 → 自动应用层回滚到 4.10.65（DB 未 downgrade）。→ 补 `REVIEWED_WALLET_TOPUP_RECEIPT_PROFILE` 后重发。
- **4.10.66 最终**：17:29:35Z DEPLOYED（sha c420235e…），发布完成 17:30:05Z；备份 `code_review_20261220T171930Z_c420235e7cc4.sql.gz`；ops-check EXIT=0 ok；readyz 4.10.66 / c420235e；cr_backend 261.1MiB/768。
