# 共识：平台承担 Token 用量展示

## 需求与数据契约

两个现有用量接口都增加独立的 `platform_cost` 对象，不改变原有 `daily` 字段：

- `/admin/overview/token-usage` 汇总平台成本表中的全部平台管理员调用。
- `/me/token-usage` 只汇总 `actor_user_id == 当前登录用户.id` 的记录，不接受账号筛选参数。
- 每日对象返回 `date`、`tokens`、`input_tokens`、`output_tokens`、`calls`、`settled_calls`、`unknown_calls`、`pending_calls`、`actual_cost_cny_micros`。
- 总计对象返回同名汇总字段、时间范围和 UTC 时区。

`settled` 行按实际 Token/实际成本计入；`unknown` 仅增加未知调用数；`reserved` 仅增加待处理调用数；`not_sent` 排除。仅未知/待处理且没有已结算用量的日期，`tokens` 为 `null`，不伪造零。

## 权限与计费不变量

- 全平台汇总继续要求 `require_super_admin`。
- 个人汇总使用登录账号身份，不能读其他人的平台成本。
- 平台成本以独立图表展示，不与 `AiCallLog` 或 `BillingReservation` 相加。
- 企业用量 API 不读取 `platform_model_cost_attempt`；不得因此增加企业 Token 或扣费。
- UI 显示“平台承担”，展示实际成本仅用于平台财务认知，不代表向当前用户扣款。

## 交付与验收

不需要数据库迁移。新增聚合的 UTC 日期、状态、用户隔离、未知和待处理用例；前端覆盖空态、正常、未知及刷新错误。执行针对新增路径的定向测试，不重跑已经执行过的全量后端套件。生产发布后核对接口/镜像版本与健康状态；真实管理员浏览器验收等待已登录账号。
