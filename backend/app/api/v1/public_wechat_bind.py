"""微信扫码绑定的公开页面（无登录态，靠一次性二维码令牌）。

安全口径：

- 绑定密钥只允许通过 POST 表单提交，不能出现在 URL/访问日志/浏览器历史里；
- 页面不缓存、不引用外部资源，避免令牌经 Referer 泄漏；
- 令牌一次性，提交成功后立即失效，过期或重复提交都返回可读错误页。
"""

from html import escape

from fastapi import APIRouter, Depends, Form
from fastapi.responses import HTMLResponse
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.services import wechat_bind_service

router = APIRouter()

_PROVIDER_LABELS = (
    ("wecom_webhook", "企业微信机器人 Webhook"),
    ("serverchan", "Server 酱"),
    ("pushplus", "PushPlus"),
    ("wxpusher", "WxPusher"),
    ("webhook", "自定义 Webhook"),
)

_STYLE = (
    "body{font-family:system-ui,sans-serif;padding:24px;max-width:520px;margin:auto}"
    "input,select,button{width:100%;padding:10px;margin:8px 0;box-sizing:border-box}"
    "button{background:#2563eb;color:#fff;border:0;border-radius:8px;font-size:16px}"
    "small{color:#64748b}"
)


def _response(title: str, inner: str, *, status_code: int = 200) -> HTMLResponse:
    """统一输出无缓存、同源表单的移动端页面。"""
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


@router.get("/wechat-bind/{token}", response_class=HTMLResponse)
def wechat_bind_page(token: str, db: Session = Depends(get_db)):
    """手机扫码后打开的限时绑定页。"""
    try:
        session = wechat_bind_service._load_session(db, token)
    except Exception as exc:  # noqa: BLE001 - 统一返回可读页面
        return _response("二维码失效", f"<p>{escape(str(exc))}</p>", status_code=400)

    current_provider = str(session.get("provider") or "wecom_webhook")
    options = "".join(
        f'<option value="{escape(value)}"{" selected" if value == current_provider else ""}>'
        f"{escape(label)}</option>"
        for value, label in _PROVIDER_LABELS
    )
    inner = f"""
<p>通道：<b>{escape(current_provider)}</b>。提交后配置会加密保存到数据库，二维码立即失效。</p>
<form action="/api/public/wechat-bind/{escape(token)}/complete" method="post" autocomplete="off">
  <label>推送通道</label>
  <select name="provider">{options}</select>
  <label>Webhook / Token</label>
  <input name="target" required maxlength="512" autocomplete="off" spellcheck="false"
         placeholder="粘贴 Webhook 地址或推送 Token" />
  <label>话题 / UID（可选）</label>
  <input name="topic_or_uid" maxlength="120" autocomplete="off" />
  <button type="submit">确认绑定</button>
  <small>密钥只通过 POST 提交，不会出现在链接或访问日志中。</small>
</form>"""
    return _response("绑定微信推送", inner)


@router.post("/wechat-bind/{token}/complete", response_class=HTMLResponse)
def wechat_bind_complete(
    token: str,
    provider: str = Form(...),
    target: str = Form(...),
    topic_or_uid: str = Form(""),
    db: Session = Depends(get_db),
):
    """提交绑定信息（POST 表单），落库后关闭二维码。"""
    try:
        result = wechat_bind_service.complete_binding(
            db,
            token,
            provider=provider,
            target=target,
            topic_or_uid=topic_or_uid,
        )
    except Exception as exc:  # noqa: BLE001 - 统一返回可读页面
        return _response("绑定失败", f"<p>{escape(str(exc))}</p>", status_code=400)
    return _response(
        "绑定成功",
        f"<p>微信推送通道 {escape(result['provider'])} 已绑定，管理小菱重大事件将推送到该通道。</p>",
    )
