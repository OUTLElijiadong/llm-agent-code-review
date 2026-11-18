# 设计：平台承担 Token 用量展示

## 架构与数据流

```mermaid
flowchart LR
  P[PlatformModelCostAttempt] --> A[UTC 聚合函数]
  A -->|全平台，super_admin| O[/admin/overview/token-usage]
  A -->|actor_user_id=当前用户| M[/me/token-usage]
  O --> U[AdminOverview 平台承担图表]
  M --> V[PersonalTokenUsage 平台承担视图]
  L[AiCallLog] --> O0[原模型日志图]
  L --> M0[原个人日志图]
  R[BillingReservation] --> E[企业/个人积分计费图]
```

## 分层

- **存储**：复用现有 `PlatformModelCostAttempt`，不新增表或迁移。
- **聚合**：在管理员用量服务中以 `created_at`、`status`、`actor_user_id` 读取并按 UTC 自然日汇总。
- **API**：原有两个接口增加 `platform_cost`，原有模型日志数据契约不变。
- **前端**：增加可复用的只读平台成本用量面板，分别嵌入平台总览和个人用量；个人端只在账号有平台成本记录时展示。

## 状态处理

`settled` 贡献实际输入/输出 Token 和人民币微元成本；`unknown` 保留未知调用标记；`reserved` 表示未结束/待核对请求；`not_sent` 不计已发生调用。费用字段只来自账本已结算值，不按预占上界冒充实际支出。

## 异常策略

- 读取失败时显示失败状态和重试入口，不把失败改成 0。
- 空窗口返回完整日期序列与 0；只有未结算状态的日期返回 `tokens: null`。
- 非法 `days` 沿用现有 Query 限制；不存在的用户不能经个人路由指定查询。
- 两个来源分别展示，避免从时间近似匹配推断重复或强行合并。
