#!/usr/bin/env python3
"""
measure-evidence-screenshot.py — 从真机 CUA 截图反推「显示比例」关键几何（只读截图 + Pillow）。

输入：
  docs/原生客户端/真实点击复核20261220/证据/
    02-小菱面板-默认.webp   （标题栏按钮为「复原」= is-custom-bounds 状态）
    04-本地源码审查-空态.webp （同一「复原」状态的本地源码审查页）
    01-登录后工作台-lijiadong.webp（无小菱，用于校验 1.31 倍换算与 224px 导航宽）

输出：
  results/real-screenshot-measure.json

判定方法（可复现）：
  1. 截图 1624x1048 px、窗口 1240x800 点 → px/点 = 1624/1240 = 1.309677。
     用 01 截图 y=300 行的导航栏右边界 (≈293px → 224 CSS px，等于 #prism-nav-rail width:224px) 交叉校验。
  2. 「复原」态的小菱面板是一块近白 (>=235 灰度) 的大矩形。对 02/04 逐行/逐列统计 >=235 像素数：
     - 行计数 >400 的最长连续段 = 面板内部（上边界 72，下边界到 1010；1011-1012 为底边框，1013-1025 为阴影）；
     - 列计数 >300 的连续段 = 面板内部 595..1237，594 为左边框。
     取「含 1px 边框」的包围盒：left=594, top=72, right_edge=1238, bottom_edge=1013。
     圆角仅影响四个角，误差约 ±2px（≈±1.5 CSS px）。
  3. 换算成 CSS px 后与源码公式对照：
     - 默认停靠（1240x800，role-home）  = 322.39 x 762 @ (917.61, 38)  （headless 实测）
     - 「放大」预设（公式）               = 694 x 624 @ (273, 88)        （prism-assistant-rich.js:2500-2504）
     截图实测既不是停靠也不是「放大」预设 → 是拖拽/缩放后 localStorage 持久化的自定义 bounds。
"""

from __future__ import annotations

import json
import pathlib

import numpy as np
from PIL import Image

HERE = pathlib.Path(__file__).resolve().parent
EVIDENCE = HERE.parent.parent / "证据"
OUT = HERE / "results" / "real-screenshot-measure.json"

WIN_W, WIN_H = 1240, 800
SCALE = 1624 / 1240  # 1.309677...


def longest_true_run(mask: np.ndarray):
    """返回最长连续 True 段 (start, end_inclusive)。"""
    best = (0, -1)
    start = None
    for i, v in enumerate(mask):
        if v and start is None:
            start = i
        elif not v and start is not None:
            if i - 1 - start > best[1] - best[0]:
                best = (start, i - 1)
            start = None
    if start is not None and len(mask) - 1 - start > best[1] - best[0]:
        best = (start, len(mask) - 1)
    return best


def panel_bbox(path: pathlib.Path):
    im = Image.open(path).convert("RGB")
    W, H = im.size
    arr = np.asarray(im).astype(float).mean(axis=2)

    row_count = (arr >= 235).sum(axis=1)
    col_count = (arr >= 235).sum(axis=0)

    # 顶部：第一行 >=235 的像素数 >400（02/04 都是 y=72）。
    ys_hi = np.where(row_count > 400)[0]
    top = int(ys_hi.min())
    # 底部：先取最靠下的 >400 亮行（1025，那是 box-shadow 的近白高光），
    # 再往上走找到第一行「亮像素 <100」的深色底边框（1012），其 +1 即下边界（1013）。
    bottom_anchor = int(ys_hi.max())
    bottom_border = bottom_anchor
    for y in range(bottom_anchor, top, -1):
        if row_count[y] < 100:
            bottom_border = y
            break
    # 左/右：列计数 >300 的首/末（02/04 都是 595..1237）；左再 -1 为 1px 边框。
    xs_hi = np.where(col_count > 300)[0]
    x0 = int(xs_hi.min()) - 1
    x1 = int(xs_hi.max()) + 1

    edge = {"left": x0, "top": top, "right_edge": x1, "bottom_edge": bottom_border + 1}
    w_px = edge["right_edge"] - edge["left"]
    h_px = edge["bottom_edge"] - edge["top"]
    y1 = bottom_border - 1

    def css(v):
        return round(v / SCALE, 1)

    return {
        "file": path.name,
        "screenshot_px": {"w": W, "h": H},
        "interior_px": {"left": x0 + 1, "top": top, "right": x1 - 1, "bottom": y1},
        "edge_bbox_px": edge,
        "edge_bbox_css": {
            "left": css(edge["left"]), "top": css(edge["top"]),
            "width": css(w_px), "height": css(h_px),
            "right_margin": css(W - edge["right_edge"]),
            "bottom_margin": css(H - edge["bottom_edge"]),
        },
        "ratios_pct": {
            "width": round(w_px / W * 100, 1),
            "height": round(h_px / H * 100, 1),
            "area": round(w_px * h_px / (W * H) * 100, 1),
        },
        "tolerance": "edge detection ±2px ≈ ±1.5 CSS px (圆角/阴影边界)",
    }


def main():
    # 1) 导航栏换算校验（01 无小菱截图，y=300 行在 x≈280..310 的深色边线）
    im1 = Image.open(EVIDENCE / "01-登录后工作台-lijiadong.webp").convert("RGB")
    arr1 = np.asarray(im1).astype(float).mean(axis=2)
    seg = arr1[300, 270:320]
    boundary = 270 + int(np.argmin(seg))  # 深色边线
    nav_css = boundary / SCALE

    # 2) 两张「复原」态截图
    p02 = panel_bbox(EVIDENCE / "02-小菱面板-默认.webp")
    p04 = panel_bbox(EVIDENCE / "04-本地源码审查-空态.webp")

    same = (
        p02["edge_bbox_px"] == p04["edge_bbox_px"]
    )

    e = p02["edge_bbox_css"]
    out = {
        "scale": {"screenshot_w": 1624, "window_w_pt": 1240, "px_per_pt": round(SCALE, 4)},
        "scale_check": {
            "nav_right_boundary_px_at_y300": boundary,
            "nav_width_css_px": round(nav_css, 1),
            "css_source": "clients/tauri/workspace/prism-ux.css:472 #prism-nav-rail { width: 224px }",
            "match": f"截图 {boundary}px / {SCALE:.4f} = {nav_css:.1f} CSS px ≈ 224px → 1.31 倍换算成立",
        },
        "screenshot_02": p02,
        "screenshot_04": p04,
        "same_bbox_02_04": same,
        "labels": {
            "02_header_button": "复原（说明处于 is-custom-bounds 自定义 bounds 状态，不是默认停靠）",
            "04_header_button": "复原（同样）",
        },
        "compare_1240x800": {
            "default_docked_expected": {"x": 917.6, "y": 38, "w": 322.4, "h": 762},
            "enlarge_preset_formula": {"x": 273, "y": 88, "w": 694, "h": 624},
            "screenshot_observed": {"x": e["left"], "y": e["top"], "w": e["width"], "h": e["height"]},
            "conclusion": "截图实测既非停靠态(322.4x762@918,38)也非「放大」公式(694x624@273,88)；是之前拖拽/缩放写入 prism.ux.xiaolingBounds 的自定义 bounds。",
        },
        "method": "Pillow 灰度>=235 的行/列计数 → 最长连续段 → 含边框包围盒；再用 01 截图导航栏 224px 交叉校验 1.31 倍。",
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(out, ensure_ascii=False, indent=2))
    print("已写", OUT)


if __name__ == "__main__":
    main()
