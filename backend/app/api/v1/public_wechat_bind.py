"""微信扫码绑定的公开页面（无登录态，靠一次性二维码令牌）。"""

from html import escape

from fastapi import APIRouter, Depends, Query
from fastapi.responses import HTMLResponse
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.services import wechat_bind_service

router = APIRouter()


@router.get("/wechat-bind/{token}", response_class=HTMLResponse)
def wechat_bind_page(token: str, db: Session = Depends(get_db)):
    """手机扫码后打开的限时绑定页。"""
    try:
        session = wechat_bind_service._load_session(db, token)
    except Exception as exc:  # noqa: BLE001 - 统一返回可读页面
        return HTMLResponse(_page("二维码失效", escape(str(exc))), status_code=400)
    provider = escape(str(session.get("provider") or "wecom_webhook"))
    return HTMLResponse(f"""<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>绑定微信推送</title>
<style>body{{font-family:system-ui,sans-serif;padding:24px;max-width:520px;margin:auto}}input,select,button{{width:100%;padding:10px;margin:8px 0;box-sizing:border-box}}</style>
<h2>绑定管理小菱微信推送</h2>
<p>通道：<b>{provider}</b>。提交后配置会加密保存到数据库，二维码立即失效。</p>
<form action="/api/public/wechat-bind/{escape(token)}/complete" method="get">
  <label>推送通道</label>
  <select name="provider">
    <option value="wecom_webhook">企业微信机器人 Webhook</option>
    <option value="serverchan">Server 酱</option>
    <option value="pushplus">PushPlus</option>
    <option value="wxpusher">WxPusher</option>
    <option value="webhook">自定义 Webhook</option>
  </select>
  <label>Webhook / Token</label>
  <input name="target" required maxlength="512" placeholder="粘贴 Webhook 地址或推送 Token" />
  <label>话题 / UID（可选）</label>
  <input name="topic_or_uid" maxlength="120" />
  <button type="submit">确认绑定</button>
</form></html>""")


@router.get("/wechat-bind/{token}/complete", response_class=HTMLResponse)
def wechat_bind_complete(
    token: str,
    provider: str = Query(...),
    target: str = Query(...),
    topic_or_uid: str = Query(""),
    db: Session = Depends(get_db),
):
    """提交绑定信息，落库后关闭二维码。"""
    try:
        result = wechat_bind_service.complete_binding(
            db,
            token,
            provider=provider,
            target=target,
            topic_or_uid=topic_or_uid,
        )
    except Exception as exc:  # noqa: BLE001 - 统一返回可读页面
        return HTMLResponse(_page("绑定失败", escape(str(exc))), status_code=400)
    return HTMLResponse(_page(
        "绑定成功",
        f"微信推送通道 {escape(result['provider'])} 已绑定，管理小菱重大事件将推送到该通道。",
    ))


def _page(title: str, body: str) -> str:
    return (
        "<!doctype html><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'>"
        f"<title>{title}</title><body style='font-family:sans-serif;padding:32px'>"
        f"<h2>{title}</h2><p>{body}</p></body>"
    )
