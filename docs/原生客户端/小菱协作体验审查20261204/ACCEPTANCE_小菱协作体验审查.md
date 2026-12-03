# 验收记录

2026 年 12 月 4 日，以 `f48c71ed` 作为工作树版本，仓库的 Mac DMG 版本为 0.27.13。首次提交纳入 74 个文件、7,526 行新增。提交后的 `git status --short --branch -uall` 仅有分支信息。

## 可重复检查

| 验证层 | 做法与实际结果 | 证据所及 |
|---|---|---|
| Mac 安装包 | 重新计算 DMG 的 SHA-256，与下载清单相同。只读挂载并复制到临时目录，`codesign --verify --deep --strict` 通过。核对进程路径和应用版本后打开登录画面。 | 来自当前工作树的分发包；本机原有的 0.27.11 安装未被替换。 |
| 原生窗口 | 点击「小菱 → 如何登录？ → 前往登录」，看见对应帮助与登录表单；从「打开本地项目」选择仅含 demo.js 的临时目录，点文件后看到源码。 | 涵盖真实窗口、原生文件选择器和本地源码打开。成员回合和报告另用隔离环境检查。 |
| 成员视觉 | 当前工作区 HTML、CSS 与 JS 在 macOS WKWebView 和 Chromium 渲染。注入同一份普通成员、两条消息和空团队回执，等待成员界面就绪，按内容区尺寸测量。 | 560 × 400 时正文可用框高 56，但顶边已到纵坐标 399，编辑框与发送按钮分别在 548、612 开始。960 × 640 时正文可见框高 74，1280 × 800 时为 250。单位均为 CSS 像素。截图含合成数据。 |
| 团队与会话 | 点击组队、发送和停止，分别注入创建拒绝、延迟完成、取消失败、等待补答、两轮历史和会话切换后的异常。检查实际渲染文字、发送的命令和归属。 | 能重现错误完成数、停止后被覆盖、等待态丢失、审批信息缺失、团队卡错挂与取消标签错误。同会话断线后可从原账本找回已有回答。 |
| 调度 | 把「暂停任务 123」送入现行解析与确认卡。用其产生的更新参数调用内存 SQLite 中的实际调度服务。 | 原任务每天 09:00，暂停后周期落库为 interval@15m，恢复后触发器仍为 15 分钟。使用暂停的调度器，没有执行计划任务。 |
| 本地报告 | 使用实际工作区报告渲染和合成 Tauri 回执，打开文件并运行本地规则，点击报告的第 2 行，检查源码选区和可用操作。 | 报告仍打开，选区为 [0,0]。托管、导出和关闭可见，缺少该条发现的定位与复查入口。 |

## 已有测试

- 原生检查运行 `CARGO_NET_OFFLINE=true clients/tauri/check-native.sh`，退出码 0。79 个 Tauri 命令与 79 个授权规则匹配，JavaScript 12 项通过，Rust 276 项通过、4 项忽略。Clippy 完成并给出警告。可选的 cargo-audit 在此环境未安装。
- 四个被忽略的 Rust HTTP 用例指向隔离 FastAPI 夹具，当前检出未提供所指的 backend/tests/test_native_role_http_contract.py。这四项仍缺联调证据。[夹具引用](../../../clients/tauri/src-tauri/src/desktop_role_http_contract_test.rs#L30)
- 另行运行团队直接创建、取消、终态通知与企业澄清的四组后端用例，210 项通过，3 条警告。可在 backend 目录执行以下命令。

```sh
.venv/bin/python -m pytest -q \
  tests/unit/api/test_agent_teams_api.py::test_agent_teams_public_create_requires_xiaoling \
  tests/unit/services/test_agent_team_cancellation.py \
  tests/unit/services/test_agent_team_terminal_notification.py \
  tests/unit/services/test_enterprise_assistant_team_clarification.py
```

生产账号的完整委派、模型回答质量、真实计费及企业跨账号联调仍待独立验收。验收标准见[待办](TODO_小菱协作体验审查.md)。
