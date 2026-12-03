"""Repository integrations, historical GitHub sync, and alert history endpoints."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..clock import utcnow
from ..db import get_session
from ..integrations.github import sync_repository_runs
from ..orm import AlertDelivery, RepositoryIntegration
from ..schemas import (
    AlertDeliveryOut,
    BackgroundJobOut,
    RepositoryCreateRequest,
    RepositoryOut,
    RepositoryUpdateRequest,
)
from ..services_data import DomainError, NotFound
from ..services_jobs import submit_job
from .auth import OperatorDep
from .deps import SettingsDep
from .serializers import alert_out, job_out, repository_out

router = APIRouter(tags=["integrations"])
DB = Annotated[Session, Depends(get_session)]


def _get_repo(db: Session, repo_id: int) -> RepositoryIntegration:
    rec = db.get(RepositoryIntegration, repo_id)
    if rec is None:
        raise NotFound(f"Repository integration {repo_id} does not exist.")
    return rec


@router.get("/integrations/github/repos", response_model=list[RepositoryOut])
def list_github_repos(db: DB) -> list[RepositoryOut]:
    rows = db.scalars(select(RepositoryIntegration).order_by(RepositoryIntegration.created_at.desc())).all()
    return [repository_out(r) for r in rows]


@router.post("/integrations/github/repos", response_model=RepositoryOut)
def create_github_repo(body: RepositoryCreateRequest, db: DB, _: OperatorDep) -> RepositoryOut:
    name = body.full_name.strip()
    if "/" not in name:
        raise DomainError("Repository must use 'owner/repo' format.")
    existing = db.scalar(select(RepositoryIntegration).where(RepositoryIntegration.full_name == name))
    if existing is not None:
        raise DomainError(f"Repository '{name}' is already connected.")
    rec = RepositoryIntegration(
        provider="github",
        full_name=name,
        enabled=True,
        alert_threshold=body.alert_threshold,
        slack_webhook_url=body.slack_webhook_url or None,
        discord_webhook_url=body.discord_webhook_url or None,
        post_pr_comment=body.post_pr_comment,
        created_at=utcnow(),
    )
    db.add(rec)
    db.commit()
    db.refresh(rec)
    return repository_out(rec)


@router.patch("/integrations/github/repos/{repo_id}", response_model=RepositoryOut)
def update_github_repo(repo_id: int, body: RepositoryUpdateRequest, db: DB, _: OperatorDep) -> RepositoryOut:
    rec = _get_repo(db, repo_id)
    if body.enabled is not None:
        rec.enabled = body.enabled
    if body.alert_threshold is not None:
        rec.alert_threshold = body.alert_threshold
    if body.slack_webhook_url is not None:
        rec.slack_webhook_url = body.slack_webhook_url or None
    if body.discord_webhook_url is not None:
        rec.discord_webhook_url = body.discord_webhook_url or None
    if body.post_pr_comment is not None:
        rec.post_pr_comment = body.post_pr_comment
    db.commit()
    db.refresh(rec)
    return repository_out(rec)


@router.delete("/integrations/github/repos/{repo_id}")
def delete_github_repo(repo_id: int, db: DB, _: OperatorDep) -> dict[str, str]:
    rec = _get_repo(db, repo_id)
    db.delete(rec)
    db.commit()
    return {"status": "deleted"}


@router.post("/integrations/github/repos/{repo_id}/sync", response_model=BackgroundJobOut | dict[str, Any])
def sync_github_repo(
    repo_id: int,
    request: Request,
    db: DB,
    settings: SettingsDep,
    _: OperatorDep,
    limit: Annotated[int, Query(ge=10, le=1000)] = 200,
    wait: bool = False,
) -> Any:
    rec = _get_repo(db, repo_id)
    if wait:
        return sync_repository_runs(db, settings, rec, limit=limit)

    target_id = rec.id
    target_name = rec.full_name

    def _work(worker_db: Session, worker_settings) -> dict[str, Any]:
        repo_row = _get_repo(worker_db, target_id)
        return sync_repository_runs(worker_db, worker_settings, repo_row, limit=limit)

    job = submit_job(
        request.app.state.db,
        settings,
        kind="github_sync",
        payload={"repo_id": target_id, "full_name": target_name, "limit": limit},
        work_fn=_work,
    )
    return job_out(job)


@router.get("/alerts", response_model=list[AlertDeliveryOut])
def list_alerts(db: DB, limit: Annotated[int, Query(ge=1, le=200)] = 50) -> list[AlertDeliveryOut]:
    rows = db.scalars(select(AlertDelivery).order_by(AlertDelivery.created_at.desc()).limit(limit)).all()
    return [alert_out(r) for r in rows]
