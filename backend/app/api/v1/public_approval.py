"""微信一次性审批链接的公开入口（无登录态，靠签名校验）。"""

from fastapi import APIRouter, Depends
from fastapi.responses import HTMLResponse
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.services import approval_link_service

router = APIRouter()


@router.get("/approvals/{item_id}/{decision}", response_class=HTMLResponse)
def consume_approval_link(
    item_id: int,
    decision: str,
    e: int,
    t: str,
    db: Session = Depends(get_db),
):
    """手机点开微信里的审批链接，校验签名后直接处理。"""
    try:
        result = approval_link_service.consume(db, item_id, decision, expires=e, token=t)
    except Exception as exc:  # noqa: BLE001 - 统一回一个可读页面
        return HTMLResponse(_page("处理失败", str(exc)), status_code=400)
    verb = "已批准" if result["decision"] == "approve" else "已驳回"
    return HTMLResponse(_page(verb, f"审批事项 #{result['item_id']}{verb}。此链接已失效，不能再次使用。"))


def _page(title: str, body: str) -> str:
    return (
        "<!doctype html><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'>"
        f"<title>{title}</title><body style='font-family:sans-serif;padding:32px'>"
        f"<h2>{title}</h2><p>{body}</p></body>"
    )
