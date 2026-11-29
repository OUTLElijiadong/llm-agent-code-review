"""微信一次性审批链接的公开入口（无登录态，靠签名校验）。

GET 只展示确认页，POST 才真正审批：

- 微信/浏览器会预取链接，若 GET 直接审批，管理员还没看就被自动通过；
- 确认页不引用外部资源、不缓存，签名参数放在隐藏表单里随 POST 提交。
"""

from html import escape

from fastapi import APIRouter, Depends, Form
from fastapi.responses import HTMLResponse
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.services import approval_link_service

router = APIRouter()

_STYLE = (
    "body{font-family:system-ui,sans-serif;padding:24px;max-width:560px;margin:auto;line-height:1.6}"
    ".card{border:1px solid #e2e8f0;border-radius:12px;padding:16px;margin:16px 0}"
    ".muted{color:#64748b}.risk{color:#b91c1c;font-weight:600}"
    "button{width:100%;padding:14px;border:0;border-radius:10px;font-size:16px;color:#fff}"
    ".approve{background:#16a34a}.reject{background:#dc2626}"
    "small{color:#64748b;display:block;margin-top:12px}"
)


def _response(title: str, inner: str, *, status_code: int = 200) -> HTMLResponse:
    html = (
        "<!doctype html><html lang='zh-CN'><meta charset='utf-8'>"
        "<meta name='viewport' content='width=device-width,initial-scale=1'>"
        f"<title>{escape(title)}</title><style>{_STYLE}</style>"
        f"<body><h2>{escape(title)}</h2>{inner}</body></html>"
    )
    return HTMLResponse(
        html,
        status_code=status_code,
        headers={
            "Cache-Control": "no-store, max-age=0",
            "Pragma": "no-cache",
            "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff",
            "X-Frame-Options": "DENY",
            "Content-Security-Policy": (
                "default-src 'none'; style-src 'unsafe-inline'; "
                "form-action 'self'; frame-ancestors 'none'"
            ),
        },
    )


@router.get("/approvals/{item_id}/{decision}", response_class=HTMLResponse)
def approval_confirm_page(
    item_id: int,
    decision: str,
    e: int,
    t: str,
    db: Session = Depends(get_db),
):
    """手机点开微信里的审批链接：先看确认页，不会自动审批。"""
    try:
        item = approval_link_service.preview(db, item_id, decision, expires=e, token=t)
    except Exception as exc:  # noqa: BLE001 - 统一回一个可读页面
        return _response("链接不可用", f"<p>{escape(str(exc))}</p>", status_code=400)

    approve = item["decision"] == "approve"
    verb = "批准" if approve else "驳回"
    button_class = "approve" if approve else "reject"
    warning = (
        "<p class='risk'>批准后审批会立即生效，请确认这是你本人要执行的动作。</p>"
        if approve
        else "<p class='muted'>驳回后该事项不会执行。</p>"
    )
    inner = f"""
<div class="card">
  <p class="muted">审批事项 #{item['item_id']}</p>
  <h3>{escape(item['title'])}</h3>
  <p class="muted">动作：{escape(item['action'] or '-')}　资源：{escape(item['resource'] or '-')}</p>
  <p class="muted">风险等级：{escape(item['risk_level'] or '-')}</p>
</div>
{warning}
<form action="/api/public/approvals/{item['item_id']}/{escape(item['decision'])}" method="post">
  <input type="hidden" name="e" value="{int(e)}" />
  <input type="hidden" name="t" value="{escape(t)}" />
  <button class="{button_class}" type="submit">确认{verb}</button>
</form>
<small>链接 30 分钟内有效，只能使用一次。微信或浏览器预打开此页不会触发审批。</small>"""
    return _response(f"确认{verb}审批", inner)


@router.post("/approvals/{item_id}/{decision}", response_class=HTMLResponse)
def consume_approval_link(
    item_id: int,
    decision: str,
    e: int = Form(...),
    t: str = Form(...),
    db: Session = Depends(get_db),
):
    """确认页 POST 后校验签名并真正处理审批。"""
    try:
        result = approval_link_service.consume(db, item_id, decision, expires=e, token=t)
    except Exception as exc:  # noqa: BLE001 - 统一回一个可读页面
        return _response("处理失败", f"<p>{escape(str(exc))}</p>", status_code=400)
    verb = "已批准" if result["decision"] == "approve" else "已驳回"
    return _response(
        verb,
        f"<p>审批事项 #{result['item_id']}{verb}。此链接已失效，不能再次使用。</p>",
    )
