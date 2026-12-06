"""Background job runner backed by the database."""

from __future__ import annotations

from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from .clock import utcnow
from .config import Settings
from .db import Database
from .orm import BackgroundJob
from .services_data import NotFound

_EXECUTOR = ThreadPoolExecutor(max_workers=1, thread_name_prefix="ci-intel-job")


def get_job(db: Session, job_id: int, workspace_id: int | None = None) -> BackgroundJob:
    job = db.get(BackgroundJob, job_id)
    if job is None or (workspace_id is not None and job.workspace_id != workspace_id):
        raise NotFound(f"Job {job_id} does not exist.")
    return job


def list_jobs(db: Session, limit: int = 25, workspace_id: int | None = None) -> list[BackgroundJob]:
    stmt = select(BackgroundJob)
    if workspace_id is not None:
        stmt = stmt.where(BackgroundJob.workspace_id == workspace_id)
    return list(db.scalars(stmt.order_by(BackgroundJob.created_at.desc()).limit(limit)).all())


def reap_stale_jobs(database: Database) -> int:
    """Mark any queued/running jobs left over from a prior process crash as failed."""
    with database.session() as db:
        result = db.execute(
            update(BackgroundJob)
            .where(BackgroundJob.status.in_(("queued", "running")))
            .values(
                status="failed",
                error="Interrupted by server restart before completion.",
                finished_at=utcnow(),
            )
        )
        db.commit()
        return int(result.rowcount or 0)


def submit_job(
    database: Database,
    settings: Settings,
    kind: str,
    payload: dict[str, Any],
    work_fn: Callable[[Session, Settings], dict[str, Any]],
    *,
    workspace_id: int = 1,
) -> BackgroundJob:
    """Persist a queued job and execute ``work_fn`` asynchronously on the worker pool."""
    with database.session() as db:
        job = BackgroundJob(
            workspace_id=workspace_id,
            kind=kind,
            status="queued",
            payload=payload,
            created_at=utcnow(),
        )
        db.add(job)
        db.commit()
        db.refresh(job)
        job_id = job.id

    def _run() -> None:
        with database.session() as worker_db:
            rec = worker_db.get(BackgroundJob, job_id)
            if rec is None:
                return
            rec.status = "running"
            rec.started_at = utcnow()
            worker_db.commit()
            try:
                result = work_fn(worker_db, settings)
                rec.status = "succeeded"
                rec.result_ref = result
            except Exception as exc:
                worker_db.rollback()
                rec = worker_db.get(BackgroundJob, job_id)
                if rec is not None:
                    rec.status = "failed"
                    rec.error = str(exc)[:1000]
            finally:
                if rec is not None:
                    rec.finished_at = utcnow()
                    worker_db.commit()

    _EXECUTOR.submit(_run)
    return job
