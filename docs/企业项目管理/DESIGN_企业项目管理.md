# 企业项目管理设计

```mermaid
flowchart LR
  A[企业空间项目目录] --> B[项目绑定弹窗]
  A --> C[成员权限弹窗]
  B --> D[本人候选及原项目绑定接口]
  C --> E[授权候选及原授予撤销接口]
  D --> F[现有企业项目服务和权限策略]
  E --> F
  F --> A
```

两个候选读取使用统一的 keyword、limit、offset，返回 items 和 total。本人候选包含 project_id 和 project_name。权限候选包含 user_id、display_name、role 和 is_group_member。显式 role 可为空，同组默认审查由同一项目策略计算。所有写入沿用既有绑定、授予和撤销接口。

项目目录从真实资料读取。前端按账号、企业和请求次序隔离响应。用户重复提交期间保持弹窗和操作状态。失败时保留当前上下文。权限或活动状态变化时由服务端拒绝，重读目录后更新。
