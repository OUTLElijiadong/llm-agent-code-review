import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.services.enterprise_agent_team_worker_slots import hold_model_task_slot


def test_sqlite_workers_share_local_slots_and_release_on_exception():
    engine = create_engine("sqlite://")
    factory = sessionmaker(bind=engine)
    try:
        with hold_model_task_slot(factory) as first:
            assert first
            with pytest.raises(ValueError, match="worker ended"):
                with hold_model_task_slot(factory) as second:
                    assert second
                    with hold_model_task_slot(factory) as third:
                        assert not third
                    raise ValueError("worker ended")
            with hold_model_task_slot(factory) as next_worker:
                assert next_worker
    finally:
        engine.dispose()
