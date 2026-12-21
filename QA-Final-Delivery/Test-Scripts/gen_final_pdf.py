# -*- coding: utf-8 -*-
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.lib import colors
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, PageBreak
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont

font_ok = False
for path, idx in [("/System/Library/Fonts/Hiragino Sans GB.ttc", 0), ("/System/Library/Fonts/STHeiti Light.ttc", 0)]:
    try:
        pdfmetrics.registerFont(TTFont("CJK", path, subfontIndex=idx)); font_ok = True; break
    except Exception as e:
        print("font fail", path, e)
assert font_ok
styles = getSampleStyleSheet()
H1 = ParagraphStyle('H1', parent=styles['Title'], fontName='CJK', fontSize=20, leading=28)
H2 = ParagraphStyle('H2', parent=styles['Heading2'], fontName='CJK', fontSize=13, leading=19, spaceBefore=10, spaceAfter=4)
BODY = ParagraphStyle('BODY', parent=styles['BodyText'], fontName='CJK', fontSize=9.5, leading=15)
SMALL = ParagraphStyle('SMALL', parent=styles['BodyText'], fontName='CJK', fontSize=8.5, leading=12, textColor=colors.HexColor('#555555'))

def P(t, s=BODY): return Paragraph(t, s)
def tbl(data, widths=None):
    t = Table(data, colWidths=widths, hAlign='LEFT')
    t.setStyle(TableStyle([('FONTNAME',(0,0),(-1,-1),'CJK'),('FONTSIZE',(0,0),(-1,-1),8),('GRID',(0,0),(-1,-1),0.3,colors.HexColor('#bbbbbb')),('BACKGROUND',(0,0),(-1,0),colors.HexColor('#3b4a7a')),('TEXTCOLOR',(0,0),(-1,0),colors.white),('VALIGN',(0,0),(-1,-1),'TOP'),('LEFTPADDING',(0,0),(-1,-1),3),('RIGHTPADDING',(0,0),(-1,-1),3),('TOPPADDING',(0,0),(-1,-1),3),('BOTTOMPADDING',(0,0),(-1,-1),3)]))
    return t

story = []
story.append(P("Prism macOS 桌面客户端 · 生产 1.0 最终验收报告", H1))
story.append(P("验收日期：2026-12-22　基线版本：客户端 0.27.77 / 后端 4.10.87 / release b6e7c8b9", SMALL))
story.append(Spacer(1, 6))

story.append(P("1. 项目整体情况", H2))
story.append(P("Prism 是代码安全审查平台：Tauri 2 桌面客户端（Rust + WKWebView，原生 JS）+ FastAPI 后端 + MySQL。客户端提供登录、工作台、云端项目、审查任务、审查报告、安全态势、渗透授权、钱包、审计、智能体工坊、小菱 AI 助手与电脑/界面操作能力。"))
story.append(P("本轮为 1.0 预发布全量真实点击回归：在 720×520 真实窗口用 CUA Accessibility + 键盘/点击 + 截图完成，不用浏览器模拟替代。"))

story.append(P("2. 测试覆盖范围", H2))
story.append(tbl([
 ["范围","说明"],
 ["本轮新验","冷启动、登录、云端项目列表、项目详情往返、任务进度中心、审查报告中心+搜索、小菱能力问答、设置、退出登录、再登录"],
 ["上轮已验(回归沿用)","4 大顶栏 tab、项目新建/上传/发起审查、报告筛选与信息、小菱直答/操作/撤销/截图、会话持久化、任务自动刷新、720 响应式、键盘 Tab、全屏"],
 ["后端","readyz、ops-check、report service/API 单测 71 passed"],
 ["未覆盖","完整渗透/越权、长稳压测、暗色模式、多显示器、系统级菜单逐项点击、hover tooltip 逐像素"],
], [30*mm, 135*mm]))

story.append(P("3. 实际执行的操作（本轮 02:30–03:00）", H2))
for s in ["① kill → open -a Prism 冷启动：进程 643ms；登录页 ~2s 可见（TC001）",
          "② Tab→用户名→Tab→密码→回车 登录 → 工作台（TC002）",
          "③ 顶栏→云端项目列表 → OWASP NodeGoat 详情 → 返回（TC003/TC004）",
          "④ 任务进度中心：上次更新时间、12s 自动刷新（TC005）",
          "⑤ 审查报告中心 → 搜索 user_service → 21→9 条（TC006/TC007）",
          "⑥ 小菱 → 「你能做什么」→ 本地秒回能力介绍（TC008）",
          "⑦ 设置→工作区选项→退出登录→用户名聚焦登录表单（TC009/TC010）",
          "⑧ 输入账号密码→回车→回工作台（TC011）→ 再重启一次 → 再登录成功"]:
    story.append(P(s))

story.append(P("4. 用户体验 / UI 视觉问题与处理", H2))
story.append(tbl([
 ["问题","严重度","处理"],
 ["「退出登录」入口难找（只在账号设置弹窗里叫「退出账户」）","P2","设置→工作区选项加「退出登录」（仅登录显示）；文案统一（0.27.76）"],
 ["退出后只显示「登录 Prism」按钮，不直接给登录表单","P3","logout 后 placeInline()，用户名自动聚焦（0.27.77）"],
 ["非致命步骤失败显示红色警告","P2","仅整轮失败红；完成轮改中性「未成功」（0.27.69）"],
 ["Token 图 Y 轴大数被裁 / 30 点过密","P3","动态凭据 padL + M 格式；抽稀 12 点（0.27.70/72）"],
 ["搜索无结果显示首次空态「暂无云端项目」","P2","专属空态 + 清空搜索（0.27.70）"],
 ["任务中心 success 英文徽标","P3","中文「已完成」（0.27.71）"],
 ["小菱步骤失败没重试 / 说法不自然 / 新会话串台等","P1-P2","见 05-缺陷清单.xlsx 共 21 项（全部已修复回归通过）"],
], [75*mm, 13*mm, 77*mm]))

story.append(P("5. 最终评分（加权）", H2))
story.append(tbl([
 ["验收项","权重","得分","加权"],
 ["人类使用逻辑","20%","92","18.40"],["用户体验","20%","90","18.00"],["UI视觉舒适度","15%","87","13.05"],
 ["功能完整性","15%","91","13.65"],["交互可靠性","10%","90","9.00"],["稳定性","10%","88","8.80"],
 ["安全性","5%","86","4.30"],["性能","5%","88","4.40"],["合计","100%","—","89.6"]
],[40*mm,20*mm,25*mm,30*mm]))
story.append(P("等级：89.6 / 100 → 「基本达到交付标准」。P0 = 0；P1 未解决 = 0；数据丢失风险 = 无。", BODY))

story.append(P("6. 尚未解决的问题 / 尚未测试", H2))
story.append(P("待确认（非阻断）：① 从工作台 tile→智能体工坊→关闭后回「功能导航」页（分区父级，属设计；略绕）；② 小菱失败文案偏技术，可再口语化；③ 图表 hover tooltip 未逐像素自动化验（readout 已验）。"))
story.append(P("未测：完整渗透/越权写入、恶意上传/注入、30 分钟长稳压测、暗色模式、多显示器、系统菜单逐项点击、VoiceOver 实测。"))

story.append(P("7. 是否建议交付", H2))
story.append(P("建议：可发布生产 1.0。无 P0/P1 遗留；21 个已修缺陷回归 21/21 通过；36 条用户任务实测通过；ops-check ok（磁盘 80%）、readyz 4.10.87。上述 3 个观察项登记为 1.0 后续迭代即可。"))

story.append(Spacer(1, 8))
story.append(P("交付物：01 测试环境 / 02 测试用例.xlsx / 03 体验评估 / 04 UI 视觉审查 / 05 缺陷清单.xlsx / 06 修复记录 / 07 回归测试报告 / 08 性能 / 09 安全 / 10 最终验收（本 PDF）/ Screenshots 11 张 / Logs / Test-Scripts", SMALL))

doc = SimpleDocTemplate("../10-最终验收报告.pdf", pagesize=A4, leftMargin=16*mm, rightMargin=16*mm, topMargin=14*mm, bottomMargin=14*mm)
def footer(canv, doc_):
    canv.saveState(); canv.setFont('CJK', 8); canv.setFillColor(colors.HexColor('#777777'))
    canv.drawString(16*mm, 8*mm, "Prism 1.0 最终验收报告 · 2026-12-22 · 基线 0.27.77 / 4.10.87")
    canv.drawRightString(A4[0]-16*mm, 8*mm, f"{canv.getPageNumber()}")
    canv.restoreState()
doc.build(story, onFirstPage=footer, onLaterPages=footer)
print("pdf written")
