---
标题: 巡检建议三项全部做完：搜索高亮 / 趋势图抽稀与读数提示 / 刷新 loading（0.27.72 / 4.10.84）
类型: 体验优化
状态: 2026-12-21
更新日期: 2026-12-21
来源: 真机点击 + 截图
置信度: 高
---
# 「请你全部做完」

上一轮巡检给出的三条「接下来值得做」全部落地并真机验证：

| # | 建议 | 实现 | 真机复验（0.27.72） |
|---|---|---|---|
| 1 | 搜索结果高亮命中关键词 | `desktop-library.js` 新增 `highlightSearchText()`（命中片段包 `<mark class="library-search-hit">`）；`prism-ux.css` 加浅品牌色高亮底 | 搜 `Demo` → 1 条记录 `Local-File-Inclusion-`**`Demo`**` 0e0e4709`，Demo 有浅紫高亮 |
| 2 | 30 个 Token 趋势点在 720 小窗偏密 → 抽稀 + 悬停读点提示 | `prism-charts.js`：`mapped.length > 16` 时视觉圆点按 `ceil(n/12)` 抽稀（首尾必显），但**每个点仍有透明热区**（`prism-chart-hit`，r=8）带 title / hover / focus / click 读数；readout 默认文案 →「共 30 个观测点 · 悬停或聚焦数据点看读数」，并加 `aria-live="polite"` | 截图：30 点 → 12 个可视点；读文案出现「悬停或聚焦数据点看读数」 |
| 3 | 任务中心「刷新任务队列」无 loading 态 | 点击后 `disabled` + 文案「正在刷新…」+ `aria-busy=true`；`load(true)` 成功后 body 重绘自动恢复，失败时 finally 恢复按钮 | 点击瞬间 AX 树为 `AXButton disabled "正在刷新…"`；~1.5s 后恢复「刷新任务队列」可点 |

## 发布

- **0.27.72 / 4.10.84**：12:36:40Z 发布完成，sha `97075768`；readyz 4.10.84；manifest 0.27.72（sha 505907b7…，9,877,766 B）。
- ops-check **ok**，磁盘 78%。
