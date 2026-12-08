"""Repository integrations, workspaces, historical GitHub sync, and alert history endpoints."""

from __future__ import annotations

from typing import Annotated, Any

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..clock import utcnow
from ..config import Settings
from ..db import get_session
from ..integrations.github import sync_repository_runs
from ..orm import AlertDelivery, Outcome, RepositoryIntegration, Run, Workspace
from ..schemas import (
    AlertDeliveryOut,
    AvailableRepoOut,
    BackgroundJobOut,
    RepositoryCreateRequest,
    RepositoryOut,
    RepositoryUpdateRequest,
    WorkspaceOut,
    WorkspaceUpdateRequest,
)
from ..services_data import DomainError, NotFound, ensure_public_workspace
from ..services_jobs import submit_job
from ..services_models import active_model
from .auth import AuthContext, ReadWorkspaceDep, WriteWorkspaceDep, get_auth_context, resolve_workspace
from .deps import SettingsDep
from .serializers import alert_out, job_out, repository_out

router = APIRouter(tags=["integrations"])
DB = Annotated[Session, Depends(get_session)]


def _get_repo(db: Session, repo_id: int, workspace_id: int | None = None) -> RepositoryIntegration:
    rec = db.get(RepositoryIntegration, repo_id)
    if rec is None or (workspace_id is not None and rec.workspace_id != workspace_id):
        raise NotFound(f"Repository integration {repo_id} does not exist.")
    return rec


def _workspace_out(db: Session, settings: Settings, ws: Workspace, ctx: AuthContext) -> WorkspaceOut:
    public_ws = ensure_public_workspace(db)
    shared_model = active_model(db, source="github", workspace_id=public_ws.id) or active_model(
        db, source="simulator", workspace_id=public_ws.id
    )
    custom_model = active_model(db, source="github", workspace_id=ws.id) if ws.id != public_ws.id else None
    finished_github_runs = (
        db.scalar(
            select(func.count())
            .select_from(Run)
            .join(Outcome, Outcome.run_id == Run.id)
            .where(Run.workspace_id == ws.id, Run.source == "github")
        )
        or 0
    )
    failed_github_runs = (
        db.scalar(
            select(func.count())
            .select_from(Run)
            .join(Outcome, Outcome.run_id == Run.id)
            .where(Run.workspace_id == ws.id, Run.source == "github", Outcome.failed.is_(True))
        )
        or 0
    )
    webhook_url = (
        f"{settings.public_base_url}/api/webhooks/github"
        if ws.slug == "public"
        else f"{settings.public_base_url}/api/webhooks/github/{ws.slug}"
    )
    can_see_secret = ctx.is_admin or (ctx.workspace_id == ws.id)
    raw_secret = settings.github_webhook_secret if ws.slug == "public" else ws.webhook_secret
    return WorkspaceOut(
        id=ws.id,
        slug=ws.slug,
        name=ws.name,
        model_mode="custom" if ws.model_mode == "custom" else "shared",
        github_login=ws.github_login,
        avatar_url=ws.avatar_url,
        webhook_url=webhook_url,
        webhook_secret=raw_secret if can_see_secret else None,
        shared_model_version=shared_model.version if shared_model else None,
        custom_model_version=custom_model.version if custom_model else None,
        finished_github_runs=int(finished_github_runs),
        failed_github_runs=int(failed_github_runs),
        min_custom_runs=300 if ws.id == public_ws.id else settings.workspace_min_train_runs,
        min_custom_failures=settings.workspace_min_train_failures,
        max_repos=settings.workspace_max_repos,
        max_sync_limit=settings.workspace_max_sync_limit,
    )


@router.get("/workspaces/current", response_model=WorkspaceOut)
def get_current_workspace(
    request: Request,
    db: DB,
    settings: SettingsDep,
    workspace: str | None = Query(None),
) -> WorkspaceOut:
    ctx = get_auth_context(request, settings)
    target = workspace if workspace is not None else ("mine" if ctx.user is not None else "public")
    ws, ctx = resolve_workspace(db, request, settings, workspace=target, require_write=False)
    return _workspace_out(db, settings, ws, ctx)


@router.patch("/workspaces/current", response_model=WorkspaceOut)
def update_current_workspace(
    body: WorkspaceUpdateRequest,
    request: Request,
    db: DB,
    settings: SettingsDep,
    workspace: str | None = Query(None),
) -> WorkspaceOut:
    ctx = get_auth_context(request, settings)
    target = workspace if workspace is not None else ("mine" if ctx.user is not None else "public")
    ws, ctx = resolve_workspace(db, request, settings, workspace=target, require_write=True)
    ws.model_mode = body.model_mode
    db.commit()
    db.refresh(ws)
    return _workspace_out(db, settings, ws, ctx)


@router.get("/integrations/github/available", response_model=list[AvailableRepoOut])
def list_available_github_repos(request: Request, settings: SettingsDep) -> list[AvailableRepoOut]:
    ctx = get_auth_context(request, settings)
    token = ctx.gh_token or (settings.github_token if ctx.is_admin else None)
    if not ctx.authenticated or not token:
        raise HTTPException(status_code=401, detail="Sign in with GitHub to list available repositories.")

    injected = getattr(request.app.state, "oauth_http_client", None)
    owns_client = injected is None
    client = injected or httpx.Client(timeout=15.0, follow_redirects=True)
    try:
        resp = client.get(
            "https://api.github.com/user/repos",
            params={"sort": "updated", "per_page": 30, "affiliation": "owner,collaborator"},
            headers={
                "Authorization": f"Bearer {token}",
                "Accept": "application/vnd.github+json",
                "X-GitHub-Api-Version": "2022-11-28",
            },
        )
        if resp.status_code != 200:
            raise HTTPException(status_code=502, detail=f"GitHub API returned {resp.status_code}")
        items = resp.json()
        return [
            AvailableRepoOut(
                full_name=str(r["full_name"]),
                private=bool(r.get("private", False)),
                default_branch=r.get("default_branch"),
                html_url=str(r.get("html_url") or ""),
                updated_at=r.get("updated_at"),
            )
            for r in items
            if isinstance(r, dict) and r.get("full_name")
        ]
    finally:
        if owns_client:
            client.close()


@router.get("/integrations/github/repos", response_model=list[RepositoryOut])
def list_github_repos(db: DB, ws_ctx: ReadWorkspaceDep) -> list[RepositoryOut]:
    ws, _ = ws_ctx
    rows = db.scalars(
        select(RepositoryIntegration)
        .where(RepositoryIntegration.workspace_id == ws.id)
        .order_by(RepositoryIntegration.created_at.desc())
    ).all()
    return [repository_out(r) for r in rows]


@router.post("/integrations/github/repos", response_model=RepositoryOut)
def create_github_repo(
    body: RepositoryCreateRequest, db: DB, settings: SettingsDep, ws_ctx: WriteWorkspaceDep
) -> RepositoryOut:
    ws, ctx = ws_ctx
    name = body.full_name.strip()
    if "/" not in name:
        raise DomainError("Repository must use 'owner/repo' format.")
    existing = db.scalar(
        select(RepositoryIntegration).where(
            RepositoryIntegration.workspace_id == ws.id,
            RepositoryIntegration.full_name == name,
        )
    )
    if existing is not None:
        raise DomainError(f"Repository '{name}' is already connected.")
    if not ctx.is_admin:
        current_count = (
            db.scalar(
                select(func.count())
                .select_from(RepositoryIntegration)
                .where(RepositoryIntegration.workspace_id == ws.id)
            )
            or 0
        )
        if current_count >= settings.workspace_max_repos:
            raise DomainError(f"Workspace repository limit reached ({settings.workspace_max_repos} max).")
    rec = RepositoryIntegration(
        workspace_id=ws.id,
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
def update_github_repo(
    repo_id: int, body: RepositoryUpdateRequest, db: DB, ws_ctx: WriteWorkspaceDep
) -> RepositoryOut:
    ws, _ = ws_ctx
    rec = _get_repo(db, repo_id, workspace_id=ws.id)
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
def delete_github_repo(repo_id: int, db: DB, ws_ctx: WriteWorkspaceDep) -> dict[str, str]:
    ws, _ = ws_ctx
    rec = _get_repo(db, repo_id, workspace_id=ws.id)
    db.delete(rec)
    db.commit()
    return {"status": "deleted"}


@router.post("/integrations/github/repos/{repo_id}/sync", response_model=BackgroundJobOut | dict[str, Any])
def sync_github_repo(
    repo_id: int,
    request: Request,
    db: DB,
    settings: SettingsDep,
    ws_ctx: WriteWorkspaceDep,
    limit: Annotated[int, Query(ge=10, le=1000)] = 200,
    wait: bool = False,
) -> Any:
    ws, ctx = ws_ctx
    rec = _get_repo(db, repo_id, workspace_id=ws.id)
    effective_limit = limit if ctx.is_admin else min(limit, settings.workspace_max_sync_limit)
    gh_token = ctx.gh_token
    if wait:
        return sync_repository_runs(db, settings, rec, limit=effective_limit, token_override=gh_token)

    target_id = rec.id
    target_ws_id = ws.id
    target_name = rec.full_name

    def _work(worker_db: Session, worker_settings) -> dict[str, Any]:
        repo_row = _get_repo(worker_db, target_id, workspace_id=target_ws_id)
        return sync_repository_runs(
            worker_db, worker_settings, repo_row, limit=effective_limit, token_override=gh_token
        )

    job = submit_job(
        request.app.state.db,
        settings,
        kind="github_sync",
        payload={"repo_id": target_id, "full_name": target_name, "limit": effective_limit},
        work_fn=_work,
        workspace_id=target_ws_id,
    )
    return job_out(job)


@router.get("/alerts", response_model=list[AlertDeliveryOut])
def list_alerts(
    db: DB, ws_ctx: ReadWorkspaceDep, limit: Annotated[int, Query(ge=1, le=200)] = 50
) -> list[AlertDeliveryOut]:
    ws, _ = ws_ctx
    rows = db.scalars(
        select(AlertDelivery)
        .join(Run, Run.id == AlertDelivery.run_id)
        .where(Run.workspace_id == ws.id)
        .order_by(AlertDelivery.created_at.desc())
        .limit(limit)
    ).all()
    return [alert_out(r) for r in rows]
