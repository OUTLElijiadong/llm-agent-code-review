"""
FastAPI应用主入口
"""
from contextlib import asynccontextmanager
from datetime import datetime, timezone

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from slowapi.errors import RateLimitExceeded

from app.api import api_router
from app.api.responses import router as responses_router
from app.api.v1 import discussion as discussion_router
from app.api.v1.ws_discussion import ws_discuss
from app.core.config import settings
from app.core.error_handlers import register_handlers
from app.core.logger import setup_logger
from app.core.observability import (
    RequestContextMiddleware,
    database_is_ready,
    get_request_id,
    render_metrics,
)
from app.core.rate_limit import limiter
from app.core.request_size_limit import (
    ENTERPRISE_KNOWLEDGE_ATTACHMENT_MAX_BYTES,
    MULTIPART_OVERHEAD_BYTES,
    STATEMENT_IMPORT_REQUEST_MAX_BYTES,
    UploadRequestSizeLimitMiddleware,
)
from app.core.site_request_context import SiteRequestContextMiddleware
from app.core.uvicorn_log_filter import install_uvicorn_asgi_error_filter


def _ensure_schema() -> None:
    """轻量自动补列: 为已存在的旧库补上新增列,避免升级后查询报错

    采用 inspector 判断 + 幂等 ALTER,SQLite/MySQL 通用。
    新建库由 init 脚本/建表逻辑直接带列,这里会跳过。
    """
    from loguru import logger
    from sqlalchemy import inspect, text

    from app.core.database import engine

    try:
        insp = inspect(engine)
        if "user" not in insp.get_table_names():
            return
        cols = {c["name"] for c in insp.get_columns("user")}
        if "token_version" in cols:
            return
        tbl = engine.dialect.identifier_preparer.quote("user")
        with engine.begin() as conn:
            conn.execute(text(
                f"ALTER TABLE {tbl} ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0"
            ))
        logger.info("[schema] 已为 user 表自动补建 token_version 列")
    except Exception as e:  # 补列失败不应阻断启动
        logger.warning(f"[schema] token_version 自动补列检查失败(忽略): {e}")


def _reconcile_orphan_reviews() -> list[tuple[int, int, str]]:
    """启动时分流孤儿普通审查与圆桌，并返回普通审查恢复引用。

    审查在后台守护线程中执行,进程重启/崩溃会让线程随进程消失,但 DB 中任务仍停留在
    status='running',在前端表现为永远「运行中」。新进程刚启动尚未派生任何审查线程,
    因此此刻所有 running 任务都是上一个进程遗留的孤儿。保持 running 并写入恢复提示，
    待 Agent 注册完成后重新派发，避免页面关闭或服务更新造成任务永久中止。
    """
    from loguru import logger
    from sqlalchemy import inspect

    from app.core.database import SessionLocal, engine

    try:
        insp = inspect(engine)
        if "review_task" not in insp.get_table_names():
            return []
        db = SessionLocal()
        try:
            from app.agents.discussion_bus import interrupt_orphan_roundtable
            from app.models.review_task import ReviewTask
            from app.models.roundtable import RoundtableSession

            # 圆桌执行器无法交给普通审查流水线恢复。会话与其报告任务必须
            # 在同一事务里落为 interrupted，保留已发表的原始发言和用量记录。
            if "roundtable_session" in insp.get_table_names():
                for row in db.query(RoundtableSession).filter(
                    RoundtableSession.status.in_(("active", "paused")),
                ).with_for_update().all():
                    interrupt_orphan_roundtable(db, row)
            for task in db.query(ReviewTask).filter(
                ReviewTask.status == "running", ReviewTask.review_type == "discuss",
            ).with_for_update().all():
                task.status = "failed"
                task.error_message = "圆桌执行进程重启，任务已中断；请重新发起"
                task.end_time = datetime.now(timezone.utc)
                task.coverage = {**(task.coverage or {}), "stage": "interrupted"}

            orphans = db.query(ReviewTask).filter(
                ReviewTask.status == "running", ReviewTask.review_type != "discuss",
            ).all()
            task_refs = [
                (int(t.id), int(t.user_id), str(t.execution_token or ""))
                for t in orphans
            ]
            for t in orphans:
                t.error_message = "进程重启导致审查中断，服务端正在自动恢复"
                t.end_time = None
            db.commit()
            if orphans:
                logger.warning(
                    f"[reconcile] 识别 {len(orphans)} 个孤儿普通审查任务，等待自动恢复"
                )
            return task_refs
        finally:
            db.close()
    except Exception as e:  # 回收失败不应阻断启动
        logger.warning(f"[reconcile] 孤儿审查任务识别失败(忽略): {e}")
        return []


@asynccontextmanager
async def lifespan(app: FastAPI):
    """应用生命周期: 启动时初始化日志、补齐表结构、Agent注册中心与治理调度器"""
    setup_logger()
    from app.services.project_access_audit import start_project_denial_audit, stop_project_denial_audit

    start_project_denial_audit()
    _ensure_schema()
    orphan_reviews = _reconcile_orphan_reviews()
    from app.agents.event_bus import AgentEventBus
    from app.agents.orchestrator import get_orchestrator

    # 部署重启善后:把执行中的运行转为带恢复标记的可重试状态；原生等待态保留。
    from app.api.v1.agent_responses import sweep_stale_active_runs
    from app.core.database import SessionLocal as _SessionLocal
    from app.services import agent_mesh_service
    from app.services.agent_mesh_dispatcher import start_agent_mesh_dispatcher, stop_agent_mesh_dispatcher
    from app.services.agent_scheduler_runtime import start_agent_governance_scheduler, stop_agent_governance_scheduler
    from app.services.agent_team_dispatcher import start_agent_team_dispatcher, stop_agent_team_dispatcher
    from app.services.billing_subscription_runtime import (
        start_billing_subscription_scheduler,
        stop_billing_subscription_scheduler,
    )
    from app.services.enterprise_agent_team_dispatcher import (
        start_enterprise_agent_team_dispatcher,
        stop_enterprise_agent_team_dispatcher,
    )
    from app.services.enterprise_assistant_dispatcher import (
        start_enterprise_assistant_dispatcher,
        stop_enterprise_assistant_dispatcher,
    )
    from app.services.jarvis_patrol_service import start_jarvis_patrol, stop_jarvis_patrol
    from app.services.project_import_dispatcher import (
        start_project_import_dispatcher,
        stop_project_import_dispatcher,
    )

    _sweep_db = _SessionLocal()
    try:
        _swept = sweep_stale_active_runs(_sweep_db)
        _jarvis_cleanup = agent_mesh_service.sweep_blocked_jarvis_messages(_sweep_db)
        # 调度任务没有独立 worker 心跳；在新进程尚未启动 APScheduler 前，
        # 超过保守租约的 running 记录必然属于旧进程。收敛失败不阻断启动，
        # 后续健康巡检仍会把近期卡住记录交给人工处理。
        try:
            from app.services import scheduler_service as _scheduler_service

            _recovered_job_runs = _scheduler_service.reconcile_stale_job_runs(_sweep_db)
            if _recovered_job_runs:
                from loguru import logger as _logger

                _logger.warning(
                    "[startup] 清扫 {} 个旧进程遗留的调度运行，可由管理员重新运行",
                    len(_recovered_job_runs),
                )
        except Exception:  # noqa: BLE001 - 清扫失败不阻断启动(下次启动再试)
            from loguru import logger as _logger

            _logger.exception("[startup] 调度运行清扫失败(不阻断启动)")
        if _swept:
            from loguru import logger as _logger

            _logger.info("[startup] 清扫 {} 个部署重启遗留的僵尸运行", _swept)
        if _jarvis_cleanup["messages"] or _jarvis_cleanup["runs"]:
            from loguru import logger as _logger

            _logger.info(
                "[startup] JARVIS 成本保护收敛 messages={} runs={}",
                _jarvis_cleanup["messages"],
                _jarvis_cleanup["runs"],
            )
        # 旧版按启动时状态恢复；多进程下不能据此证明其他进程的线程已退出。
        try:
            from app.services import pentest_service as _pentest_service

            _pentest_swept = _pentest_service.sweep_stale_engagements(_sweep_db)
            if _pentest_swept:
                from loguru import logger as _logger

                _logger.warning("[startup] 清扫 {} 个重启遗留的 running 渗透委托", _pentest_swept)
        except Exception:  # noqa: BLE001 - 清扫失败不阻断启动(下次重启再试)
            from loguru import logger as _logger

            _logger.exception("[startup] 渗透委托清扫失败(不阻断启动)")
        try:
            from app.services import remote_pentest_service as _remote_pentest_service

            _remote_swept = _remote_pentest_service.sweep_stale_running_tasks(_sweep_db)
            if _remote_swept:
                from loguru import logger as _logger

                _logger.warning("[startup] 收敛 {} 个重启遗留的远程评估并保存部分报告", _remote_swept)
        except Exception:  # noqa: BLE001 - 清扫失败不阻断启动(下次启动再试)
            from loguru import logger as _logger

            _logger.exception("[startup] 远程评估孤儿任务清扫失败(不阻断启动)")
    finally:
        import asyncio

        _sweep_db.close()

    # Use an independent clean session after the preceding startup stages
    # release their connection; recovery must never commit their pending work.
    from loguru import logger

    with _SessionLocal() as _report_db:
        try:
            from app.services import pentest_service as _pentest_service

            _terminal_reports = _pentest_service.sweep_missing_terminal_reports(_report_db)
            if _terminal_reports:
                logger.warning("[startup] 补齐 {} 个终态渗透报告", _terminal_reports)
        except Exception:  # noqa: BLE001 - recovery retries on the next sweep
            logger.exception("[startup] 终态渗透报告补发失败(不阻断启动)")

    get_orchestrator()
    AgentEventBus.instance().start_relay()
    start_agent_mesh_dispatcher()
    import asyncio

    from app.api.v1.ws_discussion import bind_main_loop

    bind_main_loop(asyncio.get_running_loop())
    start_agent_team_dispatcher()
    start_enterprise_assistant_dispatcher()
    start_enterprise_agent_team_dispatcher()
    start_billing_subscription_scheduler()
    start_agent_governance_scheduler()
    start_jarvis_patrol()
    start_project_import_dispatcher()
    from app.services.pentest_service import (
        start_pentest_retention_sweeper,
        stop_pentest_retention_sweeper,
    )

    start_pentest_retention_sweeper()
    from app.services.report_retention_service import (
        start_report_retention_sweeper,
        stop_report_retention_sweeper,
    )
    from app.services.runtime_cache_service import (
        start_runtime_cache_sweeper,
        stop_runtime_cache_sweeper,
    )

    start_report_retention_sweeper()
    start_runtime_cache_sweeper()
    from app.services.background_task_recovery import (
        start_agent_run_recovery,
        start_terminal_receipt_recovery_scheduler,
        stop_terminal_receipt_recovery_scheduler,
    )
    from app.services.review_service import resume_interrupted_tasks
    from app.services.sandbox_service import resume_interrupted_environments

    start_agent_run_recovery()
    start_terminal_receipt_recovery_scheduler()
    resume_interrupted_tasks(orphan_reviews)
    resume_interrupted_environments()
    # 五分钟内已经接受的追问即使重启后过了禁言时间，也必须继续回答；
    # 原始问题与回答状态均以账号隔离的持久发言账本为准。
    try:
        from sqlalchemy.orm import sessionmaker

        from app.agents.discussion_bus import DiscussionBus
        from app.services.roundtable_followup_service import resume_pending_followups

        roundtable_bus = DiscussionBus.instance()
        with _SessionLocal() as _roundtable_db:
            roundtable_bus.enable_persistence(sessionmaker(
                bind=_roundtable_db.get_bind(), expire_on_commit=False,
            ))
        await resume_pending_followups(roundtable_bus)
    except Exception:  # noqa: BLE001 - 启动后用户重连仍可恢复，不阻断其它业务
        from loguru import logger as _logger

        _logger.exception("[startup] 圆桌追问自动续答失败；用户重连时仍可恢复")
    try:
        yield
    finally:
        AgentEventBus.instance().stop_relay()
        stop_agent_mesh_dispatcher()
        stop_agent_team_dispatcher()
        stop_enterprise_assistant_dispatcher()
        stop_enterprise_agent_team_dispatcher()
        stop_billing_subscription_scheduler()
        stop_agent_governance_scheduler()
        stop_jarvis_patrol()
        stop_project_import_dispatcher()
        await stop_runtime_cache_sweeper()
        stop_report_retention_sweeper()
        stop_pentest_retention_sweeper()
        stop_terminal_receipt_recovery_scheduler()
        await asyncio.to_thread(stop_project_denial_audit, timeout=2.0)


install_uvicorn_asgi_error_filter()

app = FastAPI(
    title="棱镜 Prism · 智能代码审查平台",
    version=settings.app_version,
    docs_url="/docs" if settings.openapi_enabled else None,
    redoc_url="/redoc" if settings.openapi_enabled else None,
    openapi_url="/openapi.json" if settings.openapi_enabled else None,
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.add_middleware(
    UploadRequestSizeLimitMiddleware,
    max_source_bytes=settings.max_upload_size + MULTIPART_OVERHEAD_BYTES,
    max_folder_bytes=512 * 1024 * 1024,
    max_avatar_bytes=1024 * 1024,
    max_knowledge_attachment_bytes=min(
        settings.max_upload_size, ENTERPRISE_KNOWLEDGE_ATTACHMENT_MAX_BYTES,
    ) + MULTIPART_OVERHEAD_BYTES,
    max_statement_bytes=STATEMENT_IMPORT_REQUEST_MAX_BYTES,
    max_json_bytes=4 * 1024 * 1024,
)
app.add_middleware(RequestContextMiddleware)
app.add_middleware(SiteRequestContextMiddleware)

# 接口限流: 注册 Limiter 与 429 处理器(返回项目统一的 Resp 信封)
app.state.limiter = limiter


@app.exception_handler(RateLimitExceeded)
async def _rate_limit_handler(request: Request, exc: RateLimitExceeded):
    """命中限流时返回 429 + 统一错误结构"""
    request_id = get_request_id(request)
    response = JSONResponse(
        status_code=429,
        headers={"X-Request-Id": request_id},
        content={
            "code": 42900,
            "message": "请求过于频繁,请稍后再试",
            "detail": str(exc.detail) if getattr(exc, "detail", None) else None,
            "request_id": request_id,
        },
    )
    # SlowAPI 根据当前窗口注入 Retry-After / X-RateLimit-*；旧处理器覆盖响应后
    # 丢失这些兼容头，客户端无法判断何时可重试。
    try:
        return limiter._inject_headers(response, request.state.view_rate_limit)
    except Exception:
        return response


register_handlers(app)
def _native_version_tuple(value: str) -> tuple[int, ...]:
    parts = []
    for part in str(value or "").split("."):
        try:
            parts.append(int(part))
        except ValueError:
            parts.append(0)
    return tuple(parts)


@app.middleware("http")
async def native_client_version_gate(request, call_next):
    """Reject writes from an outdated native client that explicitly advertises its version."""
    version = request.headers.get("x-prism-client-version", "").strip()
    if version and request.method in {"POST", "PUT", "PATCH", "DELETE"}:
        minimum = str(getattr(settings, "min_native_client_version", "") or "")
        if minimum and _native_version_tuple(version) < _native_version_tuple(minimum):
            from fastapi.responses import JSONResponse

            return JSONResponse(
                status_code=426,
                content={
                    "code": 42600,
                    "message": f"原生客户端版本过低（当前 {version}，最低 {minimum}），请从 /download 更新后重试",
                },
            )
    return await call_next(request)


app.include_router(api_router, prefix="/api")
app.include_router(responses_router)
app.add_api_websocket_route("/api/ws/discuss/{session_id}", ws_discuss)
app.include_router(discussion_router.router, prefix="/api")


@app.get("/healthz", include_in_schema=False)
def healthz() -> dict[str, str]:
    """返回进程存活状态与不可变发布标识。

    Returns:
        dict[str, str]: 存活状态和当前应用 release。
    """
    return {
        "status": "ok",
        "version": settings.app_version,
        "release": settings.app_release,
    }


@app.get("/readyz", include_in_schema=False)
def readyz() -> JSONResponse:
    """检查数据库连接并返回应用就绪状态。

    Returns:
        JSONResponse: 数据库可用时 200，否则返回不含凭据的 503。
    """
    if database_is_ready():
        return JSONResponse(
            status_code=200,
            content={
                "status": "ready",
                "version": settings.app_version,
                "release": settings.app_release,
            },
            headers={"Cache-Control": "no-store"},
        )
    return JSONResponse(
        status_code=503,
        content={
            "status": "not_ready",
            "version": settings.app_version,
            "release": settings.app_release,
        },
        headers={"Cache-Control": "no-store"},
    )


@app.get("/metrics", include_in_schema=False)
def metrics() -> Response:
    """返回 Prometheus 文本指标；公网网关不得代理此端点。

    Returns:
        Response: Prometheus exposition format 响应。
    """
    payload, content_type = render_metrics()
    return Response(content=payload, media_type=content_type)
