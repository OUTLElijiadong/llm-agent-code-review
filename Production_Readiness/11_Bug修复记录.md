# 11 · Bug 修复记录

| 编号 | 级别 | 标题 | 涉及文件 | 根因 | 修复内容 | 回归结果 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| FIX-01 | **P1** | Coding Agent 命令注入绕过 | `clients/tauri/src-tauri/src/workspace_window.rs` | `/bin/sh -lc` 仅校验首词且允许 `sh -c` | 新增 `parse_and_validate_coding_command()` + 直接 `Command::new` 执行 + 20 项拒绝单测 | PASS (`cargo test` 297 passed) |
| FIX-02 | **P1** | Coding Agent 8 项执行缺陷 | `clients/tauri/workspace/prism-coding-agent.js`, `prism-assistant-rich.js`, `prism-shell.js` | 状态硬编码成功、快照不失效、写后不可改、备份被覆写、无 stop()、无注入边界、超 60 条无压缩、无进度且 git 失败报 ok | 逐项根因修复并新增 `clients/tauri/scripts/test-coding-agent.test.cjs` | PASS (`12/12` 压测 + `45/45` JS 单测) |
| FIX-03 | **P1** | 客户端硬编码版本号漂移 | `index.html`, `tray-popover.html`, `tray-popover.js`, `prism-particles.js`, `prism-shell.js`, `check-native-contract.py` | 4 处残留 `0.27.43`，1 处残留 `0.27.23` | 启动动态同步 `CARGO_PKG_VERSION`，更新兜底值至 `0.27.89`，契约脚本新增版本一致性校验 | PASS (`post_05` & `post_14` 均为 `0.27.89`) |
| FIX-04 | **P2** | 退出登录时小菱登录帮助遮挡表单 | `clients/tauri/workspace/desktop-account.js` | `logout()` 未收起打开中的 `#assistant-chat-panel` | 退出后自动点击关闭小菱并兜底 `hidden = true` | PASS (`logout_collapses_xiaoling: true`) |
| FIX-05 | **P2** | 访客小菱面板全宽横铺遮挡登录/注册页 | `clients/tauri/workspace/prism-native-v2.css` | 访客态未收敛尺寸 | 改为右下角 `min(440px, calc(100vw - 40px))` 悬浮卡片 | PASS (`post_03_guest_xiaoling.png`) |
| FIX-06 | **P2** | 注册页报错时密码👁图标掉出红框 | `clients/tauri/workspace/prism-components-ux.js`, `prism-ux.css` | `.prism-pwd-eye { bottom: 6px }` 相对包含错误文案的父容器定位 | 新增仅包裹 `<input>` 的 `.prism-pwd-input-wrap`，改用垂直居中定位 | PASS (`post_03_guest_xiaoling.png`) |
| FIX-07 | **P2** | `960–1120px` 顶栏按钮与导航胶囊重叠 | `clients/tauri/workspace/prism-native-v2.css` | `header.bar` 折行断点仅 `959px` | 将 `body.has-prism-sidebar header.bar` 折行断点提升至 `1160px` | PASS (`post_08_editor_bp_960.png`, 0 重叠) |
| FIX-08 | **P2** | `735px` 窄窗主题切换按钮消失 | `clients/tauri/workspace/prism-native-v2.css` | `@media (max-width: 900px)` 隐藏 `#theme-cycle-btn` | 移除隐藏规则 | PASS (`post_08_editor_narrow_735.png`) |
| FIX-09 | **P2** | Omnibar (`⌘K`) 失焦后 `Esc` 无效 | `clients/tauri/workspace/prism-omnibar.js` | `Escape` 仅绑在输入框上 | 移至 `document` 捕获级监听 | PASS (`omnibar_esc_closes_when_blurred: true`) |
| FIX-10 | **P2** | 停靠小菱 `#assistant-work-toggle` 右侧裁剪 `7px` | `clients/tauri/workspace/prism-native-v2.css` | 工具容器缺少宽度约束 | 增加 `max-width: 100%; box-sizing: border-box;` | PASS (`post_12_xiaoling_docked.png`) |
| FIX-11 | **P2** | 协同指挥台异常数据导致 `TypeError` 与 `undefined` | `clients/tauri/workspace/prism-council.js` | 未判断 `Array.isArray(pending_approvals)` 及缺失字段无回退 | 增加数组校验与字段兜底文案 | PASS (`page_errors: 0`, `post_13_super_admin_stage.png`) |
| FIX-12 | **P2** | 角色首页新手清单按钮锯齿错位 | `clients/tauri/workspace/prism-ux.css` | `.prism-onboarding-label` 未占满剩余空间 | 增加 `flex: 1; min-width: 0;` | PASS (`post_04_role_home_light.png`) |
| FIX-13 | **P3** | 标签页关闭按钮 `×` 宽度仅 `16px` | `clients/tauri/workspace/prism-ux.css` | 仅设 `min-height: 20px` | 设为 `min-width: 20px; min-height: 20px; display: inline-grid; place-items: center;` | PASS (`total_layout_issues: 0`) |
