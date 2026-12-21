"""报告 API 路由 (T12 扩展)

提供报告生成、预览、模板管理与多格式导出能力。

路由分组:
1. T12 新增路由(字面路径优先注册,避免与 /{task_id} 参数路由冲突):
   - POST /generate              生成报告(JSON/HTML/PDF/Word)
   - GET  /tasks/{task_id}       预览报告(HTML,便于 iframe 嵌入)
   - GET  /tasks/{task_id}/export 导出报告(直接下载文件)
   - GET  /templates             列出全部模板
   - POST /templates             创建模板
   - PUT  /templates/{id}        更新模板
   - DELETE /templates/{id}      删除模板
2. 既有路由(参数路由 /{task_id},仅匹配 int):
   - GET    ""                   报告列表
   - GET    /{task_id}           报告详情
   - DELETE /{task_id}           删除报告
   - GET    /{task_id}/export/word  导出 Word(旧)
   - GET    /{task_id}/export/pdf   导出 PDF(旧)

权限点:
- report:view             生成与预览报告
- report:template_manage  模板管理
- report:export:pdf       导出 PDF
- report:export:word      导出 Word
- report:export:json      导出 JSON
- report:export:html      导出 HTML
"""
from io import BytesIO
from typing import List, Optional

from fastapi import APIRouter, Depends, Query
from fastapi.responses import HTMLResponse, JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.dependencies import get_current_user
from app.core.exceptions import PermissionError
from app.core.permission_codes import PermissionCode
from app.core.rbac_dependency import require_permission
from app.models.review_issue import ReviewIssue
from app.models.review_report import ReviewReport
from app.models.review_task import ReviewTask
from app.models.user import User
from app.schemas.common import PageOut, Resp
from app.schemas.report import DomainReportExportOut, ReportDetailOut, ReportListItem
from app.schemas.report_template import ReportTemplateIn, ReportTemplateOut, ReportTemplateUpdate
from app.services import audit_service, report_service, report_template_service
from app.services.rbac_service import check_permission
from app.services.report_exporter import (
    export_to_html,
    export_to_json,
)
from app.services.report_pdf_exporter import export_to_pdf
from app.services.report_word_exporter import export_to_word

router = APIRouter()

_REPORT_EXPORT_PERMISSION_BY_FORMAT = {
    "json": PermissionCode.REPORT_EXPORT_JSON,
    "html": PermissionCode.REPORT_EXPORT_HTML,
    "pdf": PermissionCode.REPORT_EXPORT_PDF,
    "word": PermissionCode.REPORT_EXPORT_WORD,
}


# ============ T12 请求体 Schema ============

class ReportGenerateIn(BaseModel):
    """报告生成请求体。

    Attributes:
        task_id: 审查任务 ID。
        format: 导出格式(json/html/pdf/word)。
        template_type: 模板类型(simple/detailed/compliance),仅 html 格式使用。
    """
    task_id: int = Field(..., description="审查任务 ID")
    format: str = Field(default="html", pattern="^(json|html|pdf|word)$", description="导出格式")
    template_type: str = Field(default="detailed", pattern="^(simple|detailed|compliance)$",
                               description="模板类型(仅 html 格式使用)")


# ============ T12 内部辅助函数 ============

def _get_task_with_issues(db: Session, task_id: int, user: User) -> tuple:
    """获取审查任务及其全部问题(含权限校验)。

    校验逻辑:
        1. 普通任务必须为 success；沙箱测试失败时仍允许查看已生成的失败报告
        2. 当前用户为发起人/管理员，且具有父项目的当前访问权限

    Args:
        db: 数据库会话。
        task_id: 审查任务 ID。
        user: 当前登录用户。

    Returns:
        tuple: (ReviewTask, List[ReviewIssue], summary, score) 四元组,
            summary 为 AI 总体评价字符串,score 为综合评分。

    Raises:
        NotFoundError: 任务不存在或未完成,或用户无访问权限(code=40400)。
    """
    task = report_service.get_readable_report_task(db, user, task_id)

    if task.review_type in {"sandbox_test", "pentest"}:
        score = report_service.display_report_score(task, task.score)
        return task, [], task.summary or "", score

    # Generic report permission allows an overview, but a generated report may
    # contain every issue's evidence and remediation. Keep those exports behind
    # the same issue-detail permission as the issue API. Security and domain
    # reports use their dedicated source permissions checked above.
    if task.review_type not in {"security_scan", "fullchain_audit"} and not check_permission(
        db, user.id, PermissionCode.ISSUE_VIEW,
    ):
        raise PermissionError(
            f"无操作权限: 需要 {PermissionCode.ISSUE_VIEW}",
            detail={"required_permission": PermissionCode.ISSUE_VIEW},
        )

    score = report_service.display_report_score(task, task.score)

    issues: List[ReviewIssue] = (
        db.query(ReviewIssue)
        .filter(ReviewIssue.task_id == task_id)
        .order_by(ReviewIssue.id.asc())
        .all()
    )
    summary = report_service.display_report_summary(task.summary, score_available=score is not None, score=score)
    return task, issues, summary, score


def _get_template_content(db: Session, template_type: str) -> str:
    """获取模板内容(优先数据库内置模板,降级到文件系统)。

    Args:
        db: 数据库会话。
        template_type: 模板类型(simple/detailed/compliance)。

    Returns:
        str: Jinja2 模板字符串。
    """
    return report_template_service.get_builtin_template_content(db, template_type)


def _report_export_task(db: Session, user: User, task: ReviewTask) -> dict:
    """导出与详情页共用项目、冻结文件清单及来源事实，不修改 ORM 对象。"""
    detail = report_service.get_report_detail(db, user, task.id)
    return {
        **{column.name: getattr(task, column.name) for column in ReviewTask.__table__.columns},
        "project_name": detail["project"].get("project_name", ""),
        "files": detail["files"],
        "source": detail["source"],
        "agent_releases": detail["task"].get("agent_releases", []),
        "summary": detail["summary"],
    }


def _get_report_evidence(db: Session, task_id: int) -> dict:
    """读取沙箱报告的结构化证据，普通审查任务没有证据时返回空字典。"""
    row = db.query(ReviewReport).filter(ReviewReport.task_id == task_id).first()
    if row is None or not isinstance(row.content_json, dict):
        return {}
    evidence = row.content_json.get("evidence")
    return evidence if isinstance(evidence, dict) else {}


def _build_download_response(
    content: bytes,
    media_type: str,
    filename: str,
) -> StreamingResponse:
    """构建文件下载响应(StreamingResponse + Content-Disposition)。

    Args:
        content: 文件二进制内容。
        media_type: MIME 类型(如 application/pdf)。
        filename: 下载文件名。

    Returns:
        StreamingResponse: 带 Content-Disposition: attachment 的流式响应。
    """
    return StreamingResponse(
        BytesIO(content),
        media_type=media_type,
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


def _ensure_report_export_permission(db: Session, user: User, format: str) -> None:
    """校验指定报告格式的独立导出权限。"""
    permission = _REPORT_EXPORT_PERMISSION_BY_FORMAT[format]
    if not check_permission(db, user.id, permission):
        raise PermissionError(
            f"无操作权限: 需要 {permission}",
            detail={"required_permission": permission, "format": format},
        )


def _ensure_report_view_permission(db: Session, user: User) -> None:
    """导出前也必须具备报告查看权限，格式权限不能代替内容读取权限。"""
    if not check_permission(db, user.id, PermissionCode.REPORT_VIEW):
        raise PermissionError(
            f"无操作权限: 需要 {PermissionCode.REPORT_VIEW}",
            detail={"required_permission": PermissionCode.REPORT_VIEW},
        )


def _ensure_report_export_permissions(db: Session, user: User, format: str) -> None:
    """报告导出同时要求查看权限和具体格式权限。"""
    _ensure_report_view_permission(db, user)
    _ensure_report_export_permission(db, user, format)


def _domain_export_response(db: Session, user: User, task: ReviewTask, format: str, *, download: bool = False):
    """所有报告出口共用来源分流，并以同一领域正文生成各格式。"""
    payload = report_service.get_domain_report_export(db, user, task, format)
    if payload is None:
        return None
    if format == "json":
        from app.services.report_text import clean_report_payload

        payload = clean_report_payload(payload)
        content = DomainReportExportOut(**payload).model_dump_json(indent=2)
        if download:
            return _build_download_response(
                content.encode("utf-8"), "application/json", f"{task.review_type}_report_{task.id}.json",
            )
        return Response(content=content, media_type="application/json")

    from app.services.domain_report_exporter import export_markdown_report

    title = str(payload.get("task_info", {}).get("task_name") or task.task_name or "安全评估报告")
    content, media_type = export_markdown_report(title, payload["domain_markdown"], format)
    if format == "html" and not download:
        return HTMLResponse(content=content.decode("utf-8"))
    extension = {"html": "html", "pdf": "pdf", "word": "docx"}[format]
    return _build_download_response(content, media_type, f"{task.review_type}_report_{task.id}.{extension}")


# ============ T12 报告生成与导出路由(字面路径优先) ============

@router.post("/generate")
def generate_report(
    payload: ReportGenerateIn,
    db: Session = Depends(get_db),
    user: User = Depends(require_permission(PermissionCode.REPORT_VIEW)),
):
    """生成报告(支持 JSON / HTML / PDF / Word 四种格式)。

    根据 payload.format 调用对应导出器:
    - json: 返回 JSON 响应
    - html: 返回 HTML 响应(使用指定模板渲染)
    - pdf:  返回 PDF 字节流下载
    - word: 返回 Word 字节流下载

    Args:
        payload: 报告生成请求体(task_id / format / template_type)。
        db: 数据库会话(由 Depends 注入)。
        user: 当前用户(由 require_permission 注入,已校验 report:view 权限)。

    Returns:
        Response: 根据格式返回 JSONResponse / HTMLResponse / StreamingResponse。

    Raises:
        NotFoundError: 任务不存在或未完成(404)。
    """
    fmt = payload.format
    _ensure_report_export_permission(db, user, fmt)
    task, issues, summary, score = _get_task_with_issues(db, payload.task_id, user)
    domain_response = _domain_export_response(db, user, task, fmt)
    if domain_response is not None:
        return domain_response
    evidence = _get_report_evidence(db, payload.task_id)
    export_task = _report_export_task(db, user, task)

    if fmt == "json":
        json_str = export_to_json(export_task, issues, summary, score, evidence)
        return Response(content=json_str, media_type="application/json")

    if fmt == "html":
        template_content = _get_template_content(db, payload.template_type)
        html_str = export_to_html(export_task, issues, summary, score, template_content, evidence)
        return HTMLResponse(content=html_str)

    if fmt == "pdf":
        pdf_bytes = export_to_pdf(export_task, issues, summary, score, payload.template_type, evidence)
        return _build_download_response(
            pdf_bytes,
            "application/pdf",
            f"review_report_{payload.task_id}.pdf",
        )

    if fmt == "word":
        word_bytes = export_to_word(export_task, issues, summary, score, payload.template_type, evidence)
        return _build_download_response(
            word_bytes,
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            f"review_report_{payload.task_id}.docx",
        )

    # 理论上不会到达(Pydantic pattern 已校验)
    return Resp(code=40001, message=f"不支持的格式: {fmt}")


@router.get("/tasks/{task_id}")
def preview_report(
    task_id: int,
    template_type: str = Query(default="detailed", pattern="^(simple|detailed|compliance)$"),
    db: Session = Depends(get_db),
    user: User = Depends(require_permission(PermissionCode.REPORT_VIEW)),
):
    """预览报告(返回 HTML,便于前端 iframe 嵌入)。

    Args:
        task_id: 审查任务 ID(路径参数)。
        template_type: 模板类型(simple/detailed/compliance),默认 detailed。
        db: 数据库会话(由 Depends 注入)。
        user: 当前用户(由 require_permission 注入,已校验 report:view 权限)。

    Returns:
        HTMLResponse: 渲染后的 HTML 报告字符串。

    Raises:
        NotFoundError: 任务不存在或未完成(404)。
    """
    task, issues, summary, score = _get_task_with_issues(db, task_id, user)
    domain_response = _domain_export_response(db, user, task, "html")
    if domain_response is not None:
        return domain_response
    evidence = _get_report_evidence(db, task_id)
    template_content = _get_template_content(db, template_type)
    html_str = export_to_html(_report_export_task(db, user, task), issues, summary, score, template_content, evidence)
    return HTMLResponse(content=html_str)


def _require_report_export_permission(
    format: str = Query(default="pdf", pattern="^(json|html|pdf|word)$"),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> User:
    """校验查看权和实际格式权限，避免导出权限绕过报告查看授权。"""
    _ensure_report_export_permissions(db, user, format)
    return user


def _report_file_stem(task) -> str:
    """导出文件名前缀: 渗透测试报告与普通审查报告区分命名。"""
    prefix = "pentest_report" if getattr(task, "review_type", "") == "pentest" else "review_report"
    return f"{prefix}_{task.id}"


@router.get("/tasks/{task_id}/export")
def export_report(
    task_id: int,
    format: str = Query(default="pdf", pattern="^(json|html|pdf|word)$"),
    template_type: str = Query(default="detailed", pattern="^(simple|detailed|compliance)$"),
    db: Session = Depends(get_db),
    user: User = Depends(_require_report_export_permission),
):
    """导出报告(直接下载文件,返回 StreamingResponse with Content-Disposition: attachment)。

    Args:
        task_id: 审查任务 ID(路径参数)。
        format: 导出格式(json/html/pdf/word),默认 pdf。
        template_type: 模板类型(simple/detailed/compliance),默认 detailed。
        db: 数据库会话(由 Depends 注入)。
        user: 当前用户(按 format 校验对应 report:export:* 权限)。

    Returns:
        StreamingResponse: 带下载头的流式响应;JSON/HTML 格式同样以文件下载方式返回。

    Raises:
        NotFoundError: 任务不存在或未完成(404)。
    """
    task, issues, summary, score = _get_task_with_issues(db, task_id, user)
    domain_response = _domain_export_response(db, user, task, format, download=True)
    if domain_response is not None:
        return domain_response
    evidence = _get_report_evidence(db, task_id)
    export_task = _report_export_task(db, user, task)

    if format == "json":
        json_str = export_to_json(export_task, issues, summary, score, evidence)
        return _build_download_response(
            json_str.encode("utf-8"),
            "application/json",
            f"{_report_file_stem(task)}.json",
        )

    if format == "html":
        template_content = _get_template_content(db, template_type)
        html_str = export_to_html(export_task, issues, summary, score, template_content, evidence)
        return _build_download_response(
            html_str.encode("utf-8"),
            "text/html",
            f"{_report_file_stem(task)}.html",
        )

    if format == "pdf":
        pdf_bytes = export_to_pdf(export_task, issues, summary, score, template_type, evidence)
        return _build_download_response(
            pdf_bytes,
            "application/pdf",
            f"{_report_file_stem(task)}.pdf",
        )

    if format == "word":
        word_bytes = export_to_word(export_task, issues, summary, score, template_type, evidence)
        return _build_download_response(
            word_bytes,
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            f"{_report_file_stem(task)}.docx",
        )

    # 理论上不会到达
    return Resp(code=40001, message=f"不支持的格式: {format}")


# ============ T12 模板管理路由 ============

@router.get("/templates", response_model=Resp[List[ReportTemplateOut]])
def list_templates(
    template_type: Optional[str] = Query(default=None, pattern="^(simple|detailed|compliance|custom)$"),
    db: Session = Depends(get_db),
    user: User = Depends(require_permission(PermissionCode.REPORT_TEMPLATE_MANAGE)),
):
    """列出全部报告模板(可按类型筛选)。

    Args:
        template_type: 模板类型筛选(simple/detailed/compliance/custom),为空返回全部。
        db: 数据库会话(由 Depends 注入)。
        user: 当前用户(由 require_permission 注入,已校验 report:template_manage 权限)。

    Returns:
        Resp[List[ReportTemplateOut]]: 模板列表(含内置与自定义)。
    """
    templates = report_template_service.list_templates(db, template_type)
    return Resp(data=[ReportTemplateOut.model_validate(t) for t in templates])


@router.post("/templates", response_model=Resp[ReportTemplateOut])
def create_template(
    payload: ReportTemplateIn,
    db: Session = Depends(get_db),
    user: User = Depends(require_permission(PermissionCode.REPORT_TEMPLATE_MANAGE)),
):
    """创建自定义报告模板。

    Args:
        payload: 模板创建请求体(name/type/content/description)。
        db: 数据库会话(由 Depends 注入)。
        user: 当前用户(由 require_permission 注入,已校验 report:template_manage 权限)。

    Returns:
        Resp[ReportTemplateOut]: 已创建的模板对象。
    """
    template = report_template_service.create_template(db, payload, creator_id=user.id)
    audit_service.log(
        db, user, "report_template_create",
        target_type="report_template", target_id=str(template.id),
        detail=f"创建报告模板 {template.name}",
    )
    return Resp(data=ReportTemplateOut.model_validate(template))


@router.put("/templates/{template_id}", response_model=Resp[ReportTemplateOut])
def update_template(
    template_id: int,
    payload: ReportTemplateUpdate,
    db: Session = Depends(get_db),
    user: User = Depends(require_permission(PermissionCode.REPORT_TEMPLATE_MANAGE)),
):
    """更新报告模板(内置模板亦可修改内容,但 is_builtin 不可变)。

    Args:
        template_id: 模板主键 ID(路径参数)。
        payload: 模板更新请求体(全部字段可选)。
        db: 数据库会话(由 Depends 注入)。
        user: 当前用户(由 require_permission 注入,已校验 report:template_manage 权限)。

    Returns:
        Resp[ReportTemplateOut]: 更新后的模板对象。

    Raises:
        NotFoundError: 模板不存在(404)。
    """
    template = report_template_service.update_template(db, template_id, payload)
    audit_service.log(
        db, user, "report_template_update",
        target_type="report_template", target_id=str(template_id),
        detail=f"更新报告模板 {template.name}",
    )
    return Resp(data=ReportTemplateOut.model_validate(template))


@router.delete("/templates/{template_id}")
def delete_template(
    template_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(require_permission(PermissionCode.REPORT_TEMPLATE_MANAGE)),
):
    """删除报告模板(系统内置模板不可删除,返回 400)。

    Args:
        template_id: 模板主键 ID(路径参数)。
        db: 数据库会话(由 Depends 注入)。
        user: 当前用户(由 require_permission 注入,已校验 report:template_manage 权限)。

    Returns:
        Resp[None]: 删除成功返回 data=None;内置模板删除失败返回 400。

    Raises:
        NotFoundError: 模板不存在(404)。
    """
    try:
        report_template_service.delete_template(db, template_id)
        audit_service.log(
            db, user, "report_template_delete",
            target_type="report_template", target_id=str(template_id),
            detail="删除报告模板",
        )
    except ValueError:
        # 内置模板不可删除,返回 400(而非全局 500)
        return JSONResponse(
            content={"code": 40000, "message": "内置模板不可删除", "data": None},
            status_code=400,
        )
    return Resp(data=None)


# ============ 既有路由(参数路由 /{task_id},仅匹配 int) ============

@router.delete("/{task_id}", response_model=Resp[None],
               dependencies=[Depends(require_permission(PermissionCode.REVIEW_CANCEL))])
def delete_report(task_id: int, db: Session = Depends(get_db),
                  user: User = Depends(get_current_user)):
    """删除报告"""
    report_service.delete_report(db, user, task_id)
    audit_service.log(
        db, user, "report_delete",
        target_type="review_task", target_id=str(task_id),
        detail="删除审查报告(软删任务)",
    )
    return Resp(data=None)


@router.get("", response_model=Resp[PageOut[ReportListItem]],
            dependencies=[Depends(require_permission(PermissionCode.REPORT_VIEW))])
def list_reports(
    project_id: int = Query(None),
    start: str = Query(""),
    end: str = Query(""),
    keyword: str = Query(""),
    status: str = Query(""),
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    include_history: bool = Query(False),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """报告列表"""
    result = report_service.list_reports(
        db, user, project_id, start, end, page, page_size, include_history=include_history,
        keyword=keyword, status=status,
    )
    return Resp(data=PageOut(**result))


@router.get("/{task_id}", response_model=Resp[ReportDetailOut],
            dependencies=[Depends(require_permission(PermissionCode.REPORT_VIEW))])
def get_report(task_id: int, db: Session = Depends(get_db),
               user: User = Depends(get_current_user)):
    """报告详情"""
    data = report_service.get_report_detail(db, user, task_id)
    return Resp(data=ReportDetailOut(**data))


@router.get("/{task_id}/export/word")
def export_word(task_id: int, db: Session = Depends(get_db),
                user: User = Depends(get_current_user)):
    """兼容旧 Word 地址，委托统一报告导出器。"""
    _ensure_report_export_permissions(db, user, "word")
    task, issues, summary, score = _get_task_with_issues(db, task_id, user)
    domain_response = _domain_export_response(db, user, task, "word", download=True)
    if domain_response is not None:
        return domain_response
    evidence = _get_report_evidence(db, task_id)
    content = export_to_word(_report_export_task(db, user, task), issues, summary, score, "detailed", evidence)
    return _build_download_response(
        content,
        media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        filename=f"review_report_{task_id}.docx",
    )


@router.get("/{task_id}/export/pdf")
def export_pdf(task_id: int, db: Session = Depends(get_db),
               user: User = Depends(get_current_user)):
    """兼容旧 PDF 地址，委托统一报告导出器。"""
    _ensure_report_export_permissions(db, user, "pdf")
    task, issues, summary, score = _get_task_with_issues(db, task_id, user)
    domain_response = _domain_export_response(db, user, task, "pdf", download=True)
    if domain_response is not None:
        return domain_response
    evidence = _get_report_evidence(db, task_id)
    content = export_to_pdf(_report_export_task(db, user, task), issues, summary, score, "detailed", evidence)
    return _build_download_response(
        content,
        media_type="application/pdf",
        filename=f"review_report_{task_id}.pdf",
    )
