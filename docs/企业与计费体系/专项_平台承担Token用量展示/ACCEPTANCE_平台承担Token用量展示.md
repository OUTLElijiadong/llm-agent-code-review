# 验收：平台承担 Token 用量展示

## 实现范围

- PlatformModelCostAttempt 按 UTC 日期提供独立统计，不读写个人积分账本、企业钱包或会员额度。
- 管理员用量接口只允许平台最高管理员读取全平台平台承担用量；个人用量接口固定按当前认证账号筛选，忽略调用方提供的 user_id。
- 仅 settled 计入确认 Token 与已结算成本；unknown、reserved 分别列为未知和待核对；not_sent 排除。
- 管理员总览展示平台承担成本面板；个人用量在该账号确有平台承担记录时增加独立视图。二者均标明不扣个人或企业额度。

## 定向验收记录

日期：2026-11-18。测试在服务器 /opt/code-review 候选工作树上执行。

| 项目 | 结果 |
|---|---|
| 后端 test_admin_overview.py、test_personal_token_usage.py | 8 passed |
| 管理员总览前端定向测试 AdminOverview.test.ts | 50 passed |
| 修改文件 ESLint | 通过 |
| 前端 npm run build（vue-tsc 与 Vite） | 通过 |
| 数据库迁移 | 不需要；复用已有成本流水表 |

首次后端定向回归发现“只有未知/待核对日期”累计 Token 时会对 null 相加；已修复后重新运行上述 8 个后端用例全部通过。

## 生产与真实账号验收

- 4.1.69 已发布，完整 SHA 为 7674f8d77c9c39462e165b85a7768b5bd9dadf56；后端与前端镜像同 SHA，诱捕层版本 4.1.69。
- 发布脚本 exit 0；发布前备份独立恢复验证通过，182 张表、Alembic 123_admin_entitlement_token_grants。
- 公网 healthz 返回 version 4.1.69 / release 7674f8d77c9c39462e165b85a7768b5bd9dadf56；readyz 返回 ready，同源 HTTPS 冒烟通过，三个应用容器 healthy。
- 在 4.1.69 后端运行时以只读 Session 执行真实生产成本表聚合：近 7 天 33 次调用、33 次 settled、unknown/reserved 均为 0、815,367 Token。此为聚合函数的生产数据核对，不代替已登录 API 与浏览器验收。
- Safari 当前仍显示 OrcaTerm 服务器终端，未处于 Prism 管理员页面；真实浏览器 UI 与真实管理员账号尚未验收。
- 生产 code_review 用户表未找到 lijd1107。未猜测账号映射，也未读取凭据字段。

## 未覆盖范围

- 本次未重跑完整后端套件。此前完整结果为 11,414 passed、842 skipped、362 failed、32 errors；32 个 setup error 曾在修复后定向通过，其他失败尚未逐项归因。本记录不把完整套件标记为全绿。
- 本次未验证真实供应商调用、支付沙箱、退款或商户交易；本功能不改变支付和销售开关。

## 2026-11-18 生产网站只读浏览器验收

- 通过 Codex 浏览器打开 `https://www.lijiadong.cn`，生产登录页可见，标题为“登录 - 棱镜 Prism”，账号/密码字段和注册入口正常呈现。
- 点击注册入口后到达 `/register`，呈现账号、昵称、邮箱、密码、确认密码、内测码和验证码字段；未提交注册。
- 未登录直达 `/admin` 被重定向到 `/login?redirect=/admin/operations?section=overview`，表明当前会话没有越过管理员路由守卫，返回路径保留。
- 未提交登录表单，未创建或修改任何生产业务数据。未取得真实管理员会话，因此管理员面板、赠予与撤销操作仍未验收；生产用户表无 `lijd1107`。Safari 原生窗口当前仍在 OrcaTerm，网页验收使用独立 Codex 浏览器会话。
- 该网页检查与 4.1.69 healthz/readyz 是两类证据；只证明公开认证入口与未登录路由保护，不证明登录后页面或企业角色功能。
