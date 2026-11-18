"""Shared worker slots for enterprise tasks whose only effect is model inference."""

from collections.abc import Iterator
from contextlib import contextmanager
from hashlib import sha256
from threading import BoundedSemaphore

from sqlalchemy import text

# Replicas must contend for the same two names even if local pool sizes differ.
_MODEL_WORKER_LIMIT = 2
_SQLITE_LOCAL_SLOTS = BoundedSemaphore(_MODEL_WORKER_LIMIT)
_GET_LOCK = text("SELECT GET_LOCK(:name, 0)")


@contextmanager
def hold_model_task_slot(session_factory) -> Iterator[bool]:
    """Try a slot before claiming a task and hold it until its worker has exited.

    All application replicas must use the same MySQL primary. The lock belongs
    to a dedicated connection, so rollback, job deadlines and lease expiry do
    not release it. MySQL releases it when that connection closes or is lost.
    SQLite is only a single-process development fallback.
    """
    with session_factory() as session:
        bind = session.get_bind()
        engine = getattr(bind, "engine", bind)
    if engine.dialect.name == "sqlite":
        acquired = _SQLITE_LOCAL_SLOTS.acquire(blocking=False)
        try:
            yield acquired
        finally:
            if acquired:
                _SQLITE_LOCAL_SLOTS.release()
        return
    if engine.dialect.name != "mysql":
        raise RuntimeError("企业模型任务跨副本并发限流需要 MySQL")

    with engine.connect() as connection:
        # Rollback alone does not release MySQL named locks. Detach first so
        # physical disconnect is guaranteed on close, even after a SQL error.
        connection.detach()
        database = connection.scalar(text("SELECT DATABASE()"))
        if not database:
            raise RuntimeError("企业模型任务并发锁缺少有效的数据库范围")
        namespace = sha256(database.encode("utf-8")).hexdigest()[:24]
        acquired = False
        for slot in range(_MODEL_WORKER_LIMIT):
            name = f"prism:enterprise:model:{namespace}:{slot}"
            state = connection.scalar(_GET_LOCK, {"name": name})
            if state == 1:
                acquired = True
                break
            if state != 0:
                raise RuntimeError("企业模型任务共享并发锁状态未知")
        connection.commit()
        yield acquired
