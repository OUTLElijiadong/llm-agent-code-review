---
标题: 截图权限生效：screencapture 子进程拿不到 TCC → 改为进程内 CGDisplay 截图（0.27.59–60 / 4.10.78）
类型: 缺陷修复 + 体验
状态: 2026-12-21
更新日期: 2026-12-21
来源: 真机点击 + 系统日志 + 图片核验
置信度: 高
---
# 用户给了屏幕录制权限后，截图仍然失败 → 修到真截到图

## 现象

用户已在 系统设置 → 隐私与安全性 → 屏幕录制 勾选 Prism 并重启。0.27.58 说「截图」仍报
「截图失败（可能尚未授予屏幕录制权限）」。

## 根因（system log 实证）

- 16:53:28 `prism-client[92604]` 的 TCC 请求 → `replayd ... hasScreenCaptureAccess ... TCC Allow`（**Prism 本体已被授权**）
- 16:53:42 `screencapture[92687]` → `TCC Disallow` → 「用户拒绝了应用程序、窗口、显示器捕捉的TCC」

→ 0.27.58 是 **spawn `/usr/sbin/screencapture` 子进程** 来截图，TCC 把 `screencapture` 当独立程序，
不走 Prism 的授权；所以无论怎么给 Prism 勾权限都失败。同样，从 shell 直接 `screencapture -x`
也仍被拒（shell 未授权），这一条不是 Prism 的问题。

## 修复（0.27.59）

改成 **Prism 进程内** 截图：`core_graphics::display::CGDisplay::main().image()`（CGDisplayCreateImage）
→ 取 CGImage 的 BGRA 字节转 RGBA → `image` crate 编码 PNG → 写到系统临时目录
`prism-screenshot-<uuid>.png`，回执带路径与宽高。
- 新增依赖：`core-graphics = "0.25"`、`image = { version="0.25", default-features=false, features=["png"] }`。
- 不再 spawn 子进程；失败才给权限提示。

## 真机结果（0.27.59 / 0.27.60）

| 步骤 | 结果 |
|---|---|
| 说「截图」 | ✅ 「已截屏（2940×1912），保存到：/var/.../T/prism-screenshot-e64a78e0….png」 |
| 核验文件 | ✅ PNG 2940×1912 RGBA，约 372 KB；**read_image 看过**：内容正确（小菱面板 + 桌面） |
| 说「再截一张」 | 一开始不匹配截图正则 → 误发后端（运行进行中）→ 立刻「停止回答」取消；修正则后 ✅ 再次成功、新路径不同 |
| 截图后继续说话 | ✅ 正常，无「运行进行中」异常 |
| 权限跨重装 | ✅ 0.27.58→0.27.59→0.27.60 重装后 TCC 授权仍生效（同一 bundle id） |

## 体验补强（0.27.60）

- 截图说法扩到：截图 / 截屏 / 截个图 / 屏幕截图 / 截一张 / 再截 / 截一下 / 截个屏 / 给我截。
- 回执带分辨率：「已截屏（2940×1912），保存到：…」。
- 截图文件在系统临时目录（未做「在访达中显示」按钮，留作后续）。

## 发布与收尾

- **0.27.60 / 4.10.78**：09:09:52Z 发布完成，sha `473ad4f0`；readyz 4.10.78；manifest 0.27.60（sha 3032cf8b…，9,874,226 B）。
- 磁盘：部署后 85% → 删除已被替代的 4.10.77 部署备份仍 85%；随后排查 `docker system df`：
  **Build Cache 27.36GB 可回收**；用 `cleanup.sh --apply --cache-until 1h`（文档化参数）→ 释放 26.68GB → **73%** → ops-check **ok**。
  （此前部署后反复到 85% 降级的根因也在这里：默认 `cache-until 168h` 不清理本周构建缓存。）
- 误触发的「再截一张」后端运行已用「停止回答」取消。
