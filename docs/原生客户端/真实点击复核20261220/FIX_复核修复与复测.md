---
标题: 真实点击复核问题修复与 0.27.42 复测
类型: 修复验收
状态: 2026-12-20 完成
更新日期: 2026-12-20
观察时间: 2026-12-20 20:05–20:35 Asia/Taipei
来源: /Applications/Prism.app 0.27.42（v4.10.57）真实窗口 CUA + 无头量测
置信度: 高（标注“无头”的条目除外）
tags:
- 主题/项目管理
- 类型/体验复核
---
# 真实点击复核问题修复与 0.27.42 复测

修复提交：`fix(native): real-click review fixes (v4.10.57)`，客户端 0.27.42，平台 4.10.57。
原复核报告见 [FINAL_真实点击复核.md](FINAL_真实点击复核.md)。复测截图在 `证据/修复后复测/`。

## 1. 修复清单

| # | 问题 | 修复 | 位置 |
| --- | --- | --- | --- |
| P1-1 | 治理审批页内点侧栏 Copilot 安全策略/治理与审批中心/Agent 资产审批 无反应、正文空白 | `close` 事件已排队：`prepareSwitch` 关旧 dialog 后立刻 `showModal` 重开时，迟到的 close 会把新页 `turn++` 并把 `scope=null`、清空 body。close 监听开头加 `if (dialog.open) return;` | `desktop-parity-ops.js` |
| P1-2 | waiting_input→团队状态矛盾 | ① `reconcile()` 后按最新一轮同步顶部 runtime 状态（等待补充/审批/运行中/完成/失败/未提交/待核对），不再让上一轮团队失败留下的「团队未完成」一直挂着；② `answerPending` finally 后 1.2s 补一次后台读，避免停在「等待补充信息」 | `desktop-assistant.js` |
| P1-3 | 小菱执行切页/斜杠后焦点落在页面的关闭按钮/标题；用户与权限中心需 Tab 80 次才能回输入框，中途经过「删除」 | `interceptSend` 的 handled 分支（真正执行的 UI 操作）在 present 后把焦点还给 `#assistant-chat-input`（有 true modal 时不抢） | `desktop-assistant.js` |
| P2-1 | 「搜索全部分区」搜「钱包」「报告」→ 没有匹配的分区 | `browse()` 把 `#prism-nav-rail .prism-nav-item` 的主导航入口纳入检索，单独列「主导航」组，点结果执行原按钮；有命中时不再显示「没有匹配」 | `desktop-sections.js` |
| P2-2 | 已登录时账号弹窗标题仍是「登录账户」 | 改为「当前账户」 | `desktop-account.js` |
| P2-3 | guided 虚拟光标顶部横幅盖住顶栏 tab | 横幅改到顶栏下方 10px（按 `header.bar` 实际 bottom 计算），CSS 兜底也下移 | `prism-virtual-cursor.js`、`prism-ux.css` |
| P2-4 | 侧栏滚动位置跨页残留 | `prism:page-changed` 后把 `[aria-current=page]` 滚到可见（block nearest），没有当前项则回顶 | `prism-shell.js` |
| P2-5 | 悬浮窗尺寸/比例 | ① 自定义 bounds 改存 `sessionStorage`（本会话有效，重启/升级自动回默认停靠 322×762），启动清掉旧 localStorage 的 493×730；② 去掉宽屏 14% 假蒙层（能点却像禁用）；③ 1024×768 停靠：头部 61.94→42、标题单行、chip 296/250→250/250 不超窗；④ 停靠态放不下时 chip 换行（1240/1280 本地 296/272 → 不溢出）；⑤ ≤820 宽且 ≤480 高：隐藏 chip、压缩 turns 最小高，560×400 的 544×384 面板输入框/发送按钮都在视口内；⑥ ≤820 角色首页不再让 project-rail 复活造成横溢 | `prism-assistant-rich.js`、`prism-ux.css`、`prism-native-v2.css`、`desktop-workbench.css`、`workspace-interaction.css` |
| — | KPI `99,999,985,499 积分` 数字中间断 3 行 | `.role-metrics` 最小列宽 140→168、dd 字号 clamp(18,1.8vw,26)、`word-break:keep-all` 取消 `overflow-wrap:anywhere` → 只在「积分」前断（真机 2 行） | `desktop-role-home.css` |
| — | 短别名抢跑（报告模板→报告、Agent 资产审批→审批 等） | `resolveAliasTarget` / `matchVirtualCursorTarget` 改长别名优先；补管理端别名（报告模板、财务复核、角色与权限树配置、权限点字典、Agent/企业资产审批、钱包人工充值、计费与退款流水、7×24 自动运维、运行态势与审计、工单与反馈处理等） | `prism-assistant-rich.js`、`prism-virtual-cursor.js` |
| — | `parseNaturalUiPlan` 只认固定开头、`、` 不拆、`查看…` 不认 | 容忍 `请帮我/麻烦/查看/看看…`；支持 `、；和` 多步与后续裸目标；搜索类 fill 带 `submit:true` | `prism-virtual-cursor.js` |
| — | 「搜索 demo」只赋值不提交（列表不过滤） | `fillField` 在 `opts.submit` 时 `form.requestSubmit()` / Enter；「输入/填入」仍只赋值；找不到匹配输入框时不再乱填 `list[0]` | `prism-virtual-cursor.js` |
| — | 虚拟光标没拦 admin 审批页危险按钮 | 敏感词补 批准生效/批准发布/批准上架/驳回/通过审批 | `prism-virtual-cursor.js` |

## 2. 自动化验证

- `clients/tauri/check-native.sh`：**exit 0**（native contract 101 commands / 3 capability / 103 allow rules OK，node tests，cargo test 295 passed/0 failed，clippy 通过；cargo-audit 未安装，脚本按原逻辑跳过）。
- `node --test clients/tauri/scripts/*.test.cjs`：**37 passed / 0 failed**；含新增/更新的 3 个 parseNaturalUiPlan / 长别名测试。
- `npx vitest run src/test/native*.test.ts`：**22 passed**（3 files）。
- `docs/.../tools/measure-proportion.mjs` 重新量测（4 视口 × 2 场景，results/proportion-measurements.json、screens/ 已刷新）：

| 指标（真机目标断点） | 修复前 | 修复后 |
| --- | --- | --- |
| 1024×768 工作台停靠 header 高 | 61.94 | **42** |
| 1024 标题「小菱」 | 27.47×48.94（折两行） | **30×23.39（单行）** |
| 1024 快捷 chip scroll/client | 296 / 250（超 46） | **250 / 250** |
| 1240/1280 本地停靠 chip 溢出 | 1 个（团队复核 超窗 24px） | **0** |
| 560×400 工作台 compose 底 vs 面板底 | +28.48（发送在视口外） | **−15（在视口内）** |
| 560×400 本地 compose 底 vs 面板底 | +89.55 | **−15** |
| 宽屏蒙层 | rgba(15,23,42,.14) 全屏 | **无**（backdrop None） |
| 宽屏 `放大`→`复原` | — | 694×624@(273,88) → **322.39×762@(917.61,38) 与 default 完全一致** |
| 1240 初始 KPI 钱包 dd lines | 3（数字中间断） | **2（只在「积分」前断）** |

- 4 视口 default 态 `docHorizontalOverflow` 仍全 false；560 local 的 15 个 `tok-cmt` 溢出是代码区原有横向滚动，不属本轮。
- 校验未通过/未覆盖：无头 mock 的 1240 初始 KPI 列数（4 列）与真机真实数据（5 列）略不同；真机 1024×768 / 560×400 窗口未用 CUA 改写窗口尺寸，仅无头量测（WKWebView 字体可能有 1–2px 差）。

## 3. 真机复测（0.27.42 安装包，CUA 真实窗口，1240×800）

1. **升级安装**：`/Applications/Prism.app` `CFBundleShortVersionString=0.27.42`，`codesign --verify --deep --strict` 通过；工作区选项显示「当前版本 · 0.27.42」。
2. **默认停靠恢复**：重启后管理员/审阅员打开小菱，均为右侧停靠（约 322 宽），不再出现上次遗留的 493×730；「放大」→居中宽屏（无假蒙层）→「复原」→回右侧停靠（见 09/10）。
3. **P1-1**：admin 顶栏「治理审批」→「平台治理与自演化提案审批中心」→ 侧栏「Copilot 安全策略」→ 标题「小菱 Copilot 安全防护策略中心」且「小菱安全策略」radio 选中；内容正常（01）。随后从该页直接切「用户与权限中心」等也正常。
4. **P1-3**：通过 导航 输入 `?打开用户与权限中心`（admin）→ 1/1 已执行，**AX 焦点 = AXTextArea「给小菱发消息」**（11）；审阅员 guided 的 `?打开审查报告中心` 完成后同样 AXTextArea focused（08）。
5. **P2-1**：搜索全部分区 → 输入「钱包」→ 出现「主导航」组：钱包与积分账单 / 钱包人工充值；点「钱包与积分账单」→ 打开「个人钱包」（02/03）。
6. **别名**：导航 → `?打开报告模板` → 标题「报告模板」（此前会去审查报告中心）（04）。
7. **P2-2**：审阅员「账号设置」→ 弹窗标题「当前账户」（05）。
8. **P2-3**：切「鼠标·视觉演示」→ 导航 `?打开审查报告中心` → 帧见「小菱正在点击「审查报告中心」…／停止接管」横幅位于顶栏下方，**未盖住顶栏 tab**（07）；切回静默快执后成功。
9. **P2-4**：切换页面后侧栏无残留滚动：审查报告页侧栏顶部「个人空间/搜索全部分区」可见。
10. **KPI**：审阅员「审查工作台」1240：钱包余额 `99,999,985,499` 一行 +「积分」下一行，不再在数位中间断（06）。
11. 正常回退：审阅员退出后重新登录成功；测试结束停在审阅员「审查报告」页、小菱默认停靠、静默快执。

## 4. 仍未完全复核的部分

- **P1-2 长链路**：本轮做了状态对账与延迟重读的代码修复及自动化测试，但没有再次跑一遍完整的「backup_database → 等待补充 → 团队失败 → 再读」真机长链路（模型耗时较长，且上一轮该链路的「团队未完成」经 DB 核对是 team 488 真失败 + team 487 已完成两轮混排）。建议下一轮用 admin 触发 waiting_input 时重点看顶部状态是否随最新一轮收敛。
- 真机 1024×768 / 560×400 仅无头量测；未用真机窗口缩放验证。
- `browser_actions` 形状不匹配、审批卡片等静态候选未改（无真机可复现路径，未擅自重构）。

## 5. 生产发布（v4.10.57）

- 发布提交（代码）：`b679ae5a25fcbf080b6b0492df8cfb6503754827`
- 发布方式：增量 Git bundle（23,887,848 B，SHA256 `fd69b734a62b0ddfca30a6afadb19599d5dbb9ac983d2e7445b68444d89c30c9`，前置 `b8d0a32b`）→ `/opt/code-review` 精确 checkout → `deploy.sh all --revision b679ae5… --confirm-no-external-chat-writers`。
- 走 119 门：先 `systemctl stop prism-ops-executor prism-sandbox-executor`（均为 active→inactive），再带确认开关发布。第一次因未带开关在 `chat_authority_preflight` 被拦（尚未改动任何状态）；停写后第二次成功。
- 发布完成：`2026-12-20T12:30:03Z`（`current.env` DEPLOYED_AT_UTC `12:29:32Z`）；回退点 previous = `b8d0a32b` / 4.10.56。
- 迁移：无新增，`alembic=128_butler_council`；隔离恢复验证通过（cr_testdb，tables=188）。
- 备份：`/opt/code-review/backups/code_review_20261220T121935Z_b679ae5a25fc.sql.gz`（约 956 MB，gzip/checksum ok；ops-check 读取）。
- 镜像：`prism-backend:b679ae5a…`、`prism-frontend:b679ae5a…`、`prism-decoy:4.10.57`；cr_backend / cr_frontend / cr_mysql / cr_clamav healthy。
- 公网：`/readyz` → `{"status":"ready","version":"4.10.57","release":"b679ae5a…"}`；`/healthz` status ok；前端 buildInfo：`4.10.57` / `b679ae5a…` / 构建时间 2026-12-20T12:19:34Z；`/downloads/latest-macos.json` version `0.27.42`、sha256 `94b7582d…`、size 9,146,704，DMG HEAD 200。
- 发布后恢复：`systemctl start prism-ops-executor prism-sandbox-executor` → 两者 active。
- `./ops-check.sh` → EXIT=0，`status=ok`，`can_continue=true`，summary「全部生产关键检查通过」：release/containers/disk(73%)/memory(33%)/backup/restore/alembic/https 全 ok。
- 本文件在发布之后另有一次 docs-only 提交（不影响生产 RELEASE_SHA=b679ae5a…）。
