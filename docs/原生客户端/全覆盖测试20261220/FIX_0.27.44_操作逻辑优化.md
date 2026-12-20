---
标题: 0.27.44 / 4.10.62 操作逻辑与人类心智优化 — 实现与真机复测
类型: 修复验收
状态: 2026-12-20
更新日期: 2026-12-20
观察时间: 2026-12-20 23:30–23:55 Asia/Taipei
来源: 真机 CUA 点击（0.27.44）+ DB + 构建产物
置信度: 高
---
# 0.27.44 / 4.10.62 操作逻辑优化（按评估的 6 条建议全做）

## 1. 改动清单

| # | 建议 | 改动 |
|---|---|---|
| 1 | 任务进度自动刷新 + 完成主按钮 | `desktop-library.js` `taskStatus`: 新增 `taskStillRunning()`（按 facts 的「状态」判终态）、`scheduleTaskPoll()`（2s 轮询 `task_status`，`current(step)` 守卫防串页）、提示「正在自动刷新任务状态（每 2 秒）…」；到终态自动重画 →「查看报告」出现；「刷新任务状态」按钮保留。 |
| 2 | 发起审查带当前项目 | `desktop-library.js` `detail()`：打开项目详情时写 `localStorage['prism.desktop.lastQualityProject']`；`desktop-quality-review.js` 侧栏入口本来就读这个 key（由「上次发起」变「最近查看」）；项目详情里的「发起云端审查」仍带 preselect id。 |
| 3 | 主名统一 | `prism-shell.js` 顶栏 tab = 侧栏主名：**审查工作台 / 云端项目列表 / 任务进度中心 / 审查报告中心**；admin 顶栏：**系统全景大屏 / 用户与权限中心 / 治理与审批中心 / 财务复核与退款**；侧栏「角色首页总览」→「审查工作台」。别名加 `工作台` → 审查工作台。 |
| 4 | 小菱说人话 | `prism-assistant-rich.js`: 「重新读取服务端状态」→「刷新状态」；汇总里 `claim_checks` 字样去掉，改「核验明细」；「部分完成，可在团队详情查看已交付的任务」→「部分完成：已交付的结果可在团队详情查看，未完成部分可重新发起。」；已完成回合的「N 项未完成：工具调用」后加「（不影响已给出的回答）」。后端 `agent_team_summary.py` 两处 summary 文案同步去 `claim_checks`。 |
| 5 | admin 侧栏按问题域重组 | `prism-shell.js`: 平台管理后台 → 5 组：**总览与协同**（小菱协同指挥台、系统全景大屏）/ **用户与权限**（用户与权限中心、角色与权限树配置、权限点字典）/ **治理与审批**（治理与审批中心、Agent 资产审批、企业资产发布审批、报告模板）/ **运行与安全**（运行态势与审计、7×24 自动运维 AutoLoop、Copilot 安全策略、工单与反馈处理）/ **钱与账**（财务复核与退款、模型费率目录、钱包人工充值 直充、计费与退款流水）。仍是原 17 项 + 社区 4 项，权限/条件不变。 |
| 6 | 搜索入口固定 + 404 文案 | `prism-ux.css`: `#prism-nav-rail > .prism-nav-cmd { position: sticky; top: 0; z-index: 6 }`；`desktop_account.rs` 404/410 文案：`内容不存在或已移除。` → `未找到这条记录，或这项操作暂不可用；如刚提交过，请刷新后核对。` |

版本：客户端 **0.27.44**（Cargo.toml/Cargo.lock）、平台 **4.10.62**（VERSION）。

## 2. 真机复测（0.27.44 安装后）

| 项 | 操作 | 结果 |
|---|---|---|
| 命名（reviewer） | 登录 reviewer → 看顶栏/侧栏 | ✅ 顶栏：审查工作台｜云端项目列表｜任务进度中心｜审查报告中心；侧栏首项「审查工作台」；`/` 导航别名仍认「首页/工作台」 |
| 命名（admin） | 退出→admin 登录 | ✅ 顶栏：小菱协同指挥台｜系统全景大屏｜用户与权限中心｜治理与审批中心｜财务复核与退款 |
| admin 分组 | 看侧栏 | ✅ 5 组：总览与协同 / 用户与权限 / 治理与审批 / 运行与安全 / 钱与账（+ 社区与账户）；21 入口齐全（nav 28 项=搜索+6 组头+21入口） |
| sticky 搜索 | 侧栏向下滚 | ✅「搜索全部分区」仍在顶部（y=99），未滚走 |
| 当前项目 → 发起审查 | 建自建项目 182 → 上传 e2e 文件 → 点侧栏「发起云端审查」 | ✅ 弹窗「云端项目」= **E2E-自动刷新-20261220-2345**（不是上一次的 本科答辩演示） |
| 自动刷新 | 启动审查 → 已创建任务 **#258** → 查看任务进度（**不点刷新**） | ✅ 首屏 运行中 / 已审文件 0 / 问题数 0；随后**自动**变「已完成」+ 出现「查看报告」（DB：258 success 1/1，3 问题 81 分，15:38:30→15:38:47，17s）→ 点「查看报告」进入 审查报告 |
| 删除 | 删自建 182 | ✅ 确认后回云端项目列表，182 消失；DB status=deleted；其它原有数据未动 |

### 2.1 发现并修掉的插曲

第一次 0.27.44 构建的提示行用了 `el('p', 'role-note', '正在自动刷新…')`，而该文件 `el(tag, text, style)` 的签名是 text 第二参数 → 页面显示成文字「role-note」。已改为 `el('p', '正在自动刷新任务状态（每 2 秒）…', 'role-note')` 并重新构建安装（0.27.44）。**提示行的最终文字没有再次在运行态真机上看到**（第二次登录 reviewer 时登录表单的 Tab 焦点异常，停在 scroll area；未继续折腾）；自动刷新行为本身已在第一次构建（同一逻辑）真机确认。此为唯一未复验的细节，如实记录。

## 3. 构建 / 安装 / 分发

- `./build-macos-dmg.sh`：cargo 测试/编译 + app 成功；**DMG 打包步骤失败**（Finder AppleEvent 超时 -1712；`osascript` 查 Finder 也超时，`killall Finder` 后仍不行）。
- 改用 `npx tauri build --bundles app` 重建 app（含提示词修正）→ `/Applications/Prism.app` 安装 0.27.44。
- DMG 用 `hdiutil create -volname Prism -srcfolder`（Prism.app + Applications 链接）手工生成：`Prism-0.27.44-macOS-arm64.dmg`（9,804,062 B，sha256 `2a6b65a2…`）；`hdiutil attach -readonly` 校验卷内 Prism.app + Applications、`codesign --verify --deep --strict` 通过、版本 0.27.44；已放 `frontend/public/downloads/` 并更新 `latest-macos.json`（0.27.44 / sha / size）。
- 说明：手工 DMG 没有 Tauri 打包脚本里的自定义窗口布局（图标排布）；功能与签名正常。

## 4. 部署

（待 4.10.62 部署后补）

## 4. 部署（4.10.62）

- `发布完成 2026-12-20T15:54:00Z`（DEPLOYED_AT_UTC 15:53:31Z，sha 5313687c…），备份 `code_review_20261220T154357Z_5313687c1a06.sql.gz`，独立恢复验证 188 表 / 128_butler_council，`ops-check.sh` EXIT=0 `status=ok`。
- readyz：4.10.62 / 5313687c；buildInfo 4.10.62 / 5313687c / 15:43:55Z；cr_backend 234.5MiB / 768MiB；executors active。
- 下载：`https://lijiadong.cn/downloads/latest-macos.json` → 0.27.44 / sha `2a6b65a2…` / 9804062 B；GET DMG → 200，sha256 一致。`/Applications/Prism.app` 已安装 0.27.44（本轮已复测后再装）。
