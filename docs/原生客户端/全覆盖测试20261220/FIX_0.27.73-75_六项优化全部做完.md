---
标题: 六项优化全部做完：报告搜索/筛选/信息、新手引导、任务自动刷新、图表浮动读数、小菱撤销（0.27.75 / 4.10.85）
类型: 体验优化
状态: 2026-12-21
更新日期: 2026-12-21
来源: 真机 720×520 + 后端测试
置信度: 高
---
# 「全部做完」——上一轮列的 6 条全落地

| # | 优化 | 实现 | 真机复验 |
|---|---|---|---|
| 1 | 审查报告中心搜索 + 状态筛选 | 后端 `reports.py` / `report_service.list_reports` 加 `keyword`（任务名/项目名 ilike）与 `status`；Rust `LibraryRequest::List` 加 `status` 并允许 Reports 传 keyword；前端报告页加 `搜索审查报告` 输入 + `筛选报告状态`（全部状态/已完成/部分完成/失败） | 0.27.74 字段链路通（搜索框/状态下拉出现，换页调用不再报 unknown field）→ 待部署 4.10.85 后验真实过滤（见下） |
| 2 | 新手引导挪到顶部 + 设置里可重开 | `mountOnboardingChecklist` 把卡片插到 `.role-links` 之前（不再压在 Token 图后）；`工作区选项` 对话框加「重新显示新手引导」按钮 → `prismRoleHome.showOnboarding()`；修了移动后判重仍看旧容器导致重复卡片的 bug（查 `home` 而不是 `body`） | ✅ 登录后卡片就在 hero 下方；「知道了」消失；设置 → 重新显示 → 卡片回来且只有 1 张 |
| 3 | 报告条目补 时间/任务号/评分 | Rust `desktop_library.rs` Reports facts 加 `评分`、`任务号`；前端报告行 facts 上限 2→6 | ✅ 行下显示：项目 · 状态 · 评分 · 问题数 · 创建时间 · 任务号（如「评分 54 · 问题数 10 · 创建时间 2026/10/28 11:41:09 · 任务号 256」） |
| 4 | 任务进度中心自动刷新 + 上次更新时间 | 打开期间每 12s `load(true)`（关窗 clearInterval）；控制条显示「上次更新 HH:MM:SS · 每 12 秒自动刷新」 | ✅ 21:06:39 → 21:06:52 自动变 |
| 5 | Token 趋势图浮动读数 tooltip | `renderAreaLineChart` 加 `.prism-chart-tooltip`，hover/focus/click 时贴着数据点显示读数（连同原 readout + aria-live） | 待真机 hover 验证（见下） |
| 6 | 小菱「撤销上一步」 | 虚拟光标 `fillField`/`selectOption` 记下 previous value → `undoLast()`；input 恢复正常值并派发 input/change；说「撤销 / 撤回 / 撤销刚才的输入」→ 本地处理（不进后端） | ✅ 项目名称填 `E2E-撤销测试` → 说「撤销」→ 字段恢复空 + 回「已撤销上一步：把「项目名称」改回「（空）」。」；无操作时提示「没有可撤销的上一步…」 |

## 测试

- `backend/tests/unit/services/test_report_service.py` + `tests/test_report_api.py`：**71 passed**。
## 部署后真机复验（4.10.85）

- 报告搜索：`user_service` → **21 → 9 条记录** ✅（标题里 user_service 高亮）
- 状态筛选：选「失败」→ **0 条记录**，空态「没有找到匹配「user_service」的审查报告」；切回「全部状态」→ 9 条 ✅
- 报告行：`项目 本科答辩演示 · 状态 已完成 · 评分 54 · 问题数 10 · 创建时间 2026/10/28 11:41:09 · 任务号 256` ✅
- （npx/cua 无 hover 通道，图表浮动 tooltip 的 hover 未逐像素验证；readout 文案 + aria-live 已验。）

## 发布

- **0.27.75 / 4.10.85**：13:18:09Z 发布完成，sha `b8bd0d93`；readyz 4.10.85；manifest 0.27.75（sha 5e70b445…，9,881,611 B）。
- ops-check **ok**，磁盘 79%。
