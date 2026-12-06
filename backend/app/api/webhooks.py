"""Webhook ingestion endpoints for external CI/CD providers."""

from __future__ import annotations

import json
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import Settings
from ..db import get_session
from ..integrations.github import handle_workflow_run_webhook, verify_github_signature
from ..orm import Workspace
from ..services_data import ensure_public_workspace
from .deps import SettingsDep

router = APIRouter(prefix="/webhooks", tags=["webhooks"])
DB = Annotated[Session, Depends(get_session)]


async def _process_github_webhook(
    request: Request,
    db: Session,
    settings: Settings,
    *,
    workspace_id: int,
    secret: str | None,
    require_secret: bool,
) -> dict[str, Any]:
    raw_body = await request.body()
    sig = request.headers.get("X-Hub-Signature-256")

    if secret:
        if not verify_github_signature(raw_body, sig, secret):
            raise HTTPException(status_code=401, detail="Invalid GitHub webhook signature.")
    elif require_secret:
        raise HTTPException(
            status_code=503,
            detail="Webhook secret must be configured when auth is required.",
        )

    event = request.headers.get("X-GitHub-Event", "workflow_run")
    if event == "ping":
        return {"status": "ok", "event": "ping"}
    if event != "workflow_run":
        return {"status": "ignored", "event": event}

    try:
        payload = json.loads(raw_body.decode("utf-8"))
    except ValueError as err:
        raise HTTPException(status_code=400, detail="Invalid JSON webhook payload.") from err

    return handle_workflow_run_webhook(db, settings, payload, workspace_id=workspace_id)


@router.post("/github")
async def github_webhook(request: Request, db: DB, settings: SettingsDep) -> dict[str, Any]:
    public_ws = ensure_public_workspace(db)
    return await _process_github_webhook(
        request,
        db,
        settings,
        workspace_id=public_ws.id,
        secret=settings.github_webhook_secret,
        require_secret=settings.auth_required,
    )


@router.post("/github/{workspace_slug}")
async def github_workspace_webhook(
    workspace_slug: str, request: Request, db: DB, settings: SettingsDep
) -> dict[str, Any]:
    ws = db.scalar(select(Workspace).where(Workspace.slug == workspace_slug))
    if ws is None:
        raise HTTPException(status_code=404, detail="Workspace not found.")
    secret = settings.github_webhook_secret if ws.slug == "public" else ws.webhook_secret
    return await _process_github_webhook(
        request,
        db,
        settings,
        workspace_id=ws.id,
        secret=secret,
        require_secret=(ws.slug != "public" or settings.auth_required),
    )
