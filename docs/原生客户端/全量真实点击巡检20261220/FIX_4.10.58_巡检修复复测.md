---
标题: 全量巡检后的 4.10.58 修复与 0.27.43 复测
类型: 修复验收
状态: 2026-12-20 完成
更新日期: 2026-12-20
观察时间: 2026-12-20 20:35–21:05 Asia/Taipei
来源: /Applications/Prism.app 0.27.43（v4.10.58）真实窗口 CUA
置信度: 高（标注“未验证”的除外）
tags:
- 主题/项目管理
- 类型/体验复核
---
# 全量巡检后的 4.10.58 修复与 0.27.43 复测

原始巡检见 [巡检_全量真实点击.md](巡检_全量真实点击.md)。本轮新增修复提交：`37cea60bb7a6c7289b1647cec295dfadc661dad5`（v4.10.58，客户端 0.27.43）。

## 1. 修复

1. **页面左移 / 被侧栏裁切**（`prism-page-host.js`）：`enterPage()` 除 `stage.scrollTop=0` 外，现在归零 `stage.scrollLeft=0` 并 `stage.parentElement.scrollTo({top:0,left:0})`。根因：本地工作区 code 区横向滚动（点 `/find` 的 `src/app.js:2` 后）留在 `main.editor-canvas`，从本地工作区切页时页面继承 scrollLeft 125px。
2. **合成回合后顶部状态不刷新**（`desktop-assistant.js`）：`interceptSend` handled 分支调用 `syncRuntimeStateFromTurns(current)`；`/help`、`/find`、`/review` 等成功后不再挂「运行未完成」。
3. **失败文案重复**（`prism-assistant-rich.js`）：turn.error 已以「未完成 / 本次运行未完成」开头时不再 prepend「未完成」strong。
4. **打开小菱后的初始焦点**（`desktop-assistant.js`）：initialize finally 若焦点仍在 closeAssistant 且输入可用 → focusAssistant；打开后 `AXTextArea focused`。
5. （保留的兜底）Esc 关闭斜杠补全后若面板还在，把焦点还给输入框；但 0.27.43 实测**菜单展开时 Esc 仍会收起整个小菱面板**（surface 的既有 Esc 收起语义），「只关菜单」未达成 —— 记为后续 UX 待改进（本版未验证此兜底生效）。

## 2. 自动验证

- `node --test clients/tauri/scripts/*.test.cjs`：37 passed / 0 failed；`node --check` 三个改动 JS 通过。
- `CI=true ./build-macos-dmg.sh` → **exit 0**（其中 `check-native.sh` 契约 + cargo test（295）+ clippy 通过；跳过 cargo-audit 未安装）。
- DMG `frontend/public/downloads/Prism-0.27.43-macOS-arm64.dmg`，`sha256 1febe87795c7ea683bcd34ef73219d67b65dce4ed86ec0758b2680e6131f65b4`，size 9,147,164；codesign --verify --deep --strict 通过；Info.plist 0.27.43。旧 0.27.42 DMG 已移除，`latest-macos.json` 同步 0.27.43。

## 3. 0.27.43 真机复测（CUA，1240×800）

| 项目 | 0.27.42（修前） | 0.27.43（修后） |
| --- | --- | --- |
| 打开小菱后的焦点 | 「收起小菱」按钮（Tab 13 次到输入框） | **AXTextArea「给小菱发消息」focused** |
| 本地工作区（/find → 点 src/app.js:2）→ 打开审查报告中心 | 标题 x=304 / 「21 条记录」x=226（被侧栏盖住，见 08） | **标题 x=430、「21 条记录」x=303，正常（见 14）** |
| 同一流程后顶部 pill | 「运行未完成」（上一轮失败残留） | **「● 回答完成」** |
| `/find token` → 点 `src/app.js:2` | 第 2 行高亮 | 同（未回归） |

- 复测步骤：登录 lijiadong → 本地源码审查 → 选择本地文件夹（/tmp/prism-native-click-fixture）→ app.js 打开 → omnibar `?/find token` → 点 `src/app.js:2` → omnibar `?打开审查报告中心` → 读 heading bounds / pill / 截图。
- 未复验：失败文案去重（需再触发一次团队失败，本轮未重复）与 Esc 焦点兜底（见上）。这两项是纯展示/焦点小修，未发现副作用。
- **待跟进（非本版修复，后由 4.10.59 修复，见 FIX_4.10.59_团队billing修复.md）**：reviewer 团队任务成员模型调用 `billing_error`（`模型计费校验失败，调用已停止`；ai_call_log 23404/23411、team 490/491），admin 团队正常。详见巡检报告 §4；本轮未改后端计费代码。

## 4. 发布（v4.10.58）

- 提交 `37cea60bb7a6c7289b1647cec295dfadc661dad5`；增量 bundle 11,065,021 B，SHA256 `13fbf7736bbe8f1191ba296cbe242d29b2e8f7b2dd2d65c6f3a2d712f639b863`（前置 b679ae5a）。
- 发布前停 `prism-ops-executor` / `prism-sandbox-executor`（active→inactive），`deploy.sh all --revision 37cea60b… --confirm-no-external-chat-writers`。发布后 `systemctl start` 恢复。
- 发布结果见 §5（待发布完成后补）。

## 5. 发布结果

- 发布完成：`2026-12-20T13:00:20Z`（`current.env` DEPLOYED_AT_UTC `12:59:52Z`），`current.env` = 37cea60b… / 4.10.58；previous = b679ae5a / 4.10.57。
- 独立恢复验证通过（cr_testdb，tables=188，alembic=128_butler_council）；备份 `code_review_20261220T125015Z_37cea60bb7a6.sql.gz`。
- `/readyz` 与 `/healthz` → `{"status":"ready/ok","version":"4.10.58","release":"37cea60bb7a6c7289b1647cec295dfadc661dad5"}`；前端 buildInfo 4.10.58 / 37cea60b… / 构建 2026-12-20T12:50:13Z；`latest-macos.json` 0.27.43 + sha256 1febe877…，DMG HEAD 200。
- `./ops-check.sh` → EXIT=0，`status=ok`，`can_continue=true`，`全部生产关键检查通过`；release/containers/disk(74%)/memory(34%)/backup/restore/alembic/https 全 ok。
- 发布前已停 `prism-ops-executor`、`prism-sandbox-executor`（inactive）；发布后 `systemctl start` → 两者 active。
- 本地安装：`/Applications/Prism.app` 0.27.43（codesign OK），真机复测见 §3；本轮结束状态为审阅员「审查报告」页、小菱停靠、页面已正常对齐。
