"""Webhook ingestion endpoints for external CI/CD providers."""

from __future__ import annotations

import json
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy.orm import Session

from ..db import get_session
from ..integrations.github import handle_workflow_run_webhook, verify_github_signature
from .deps import SettingsDep

router = APIRouter(prefix="/webhooks", tags=["webhooks"])
DB = Annotated[Session, Depends(get_session)]


@router.post("/github")
async def github_webhook(request: Request, db: DB, settings: SettingsDep) -> dict[str, Any]:
    raw_body = await request.body()
    sig = request.headers.get("X-Hub-Signature-256")

    if settings.github_webhook_secret:
        if not verify_github_signature(raw_body, sig, settings.github_webhook_secret):
            raise HTTPException(status_code=401, detail="Invalid GitHub webhook signature.")
    elif settings.auth_required:
        raise HTTPException(
            status_code=503,
            detail="CI_INTEL_GITHUB_WEBHOOK_SECRET must be configured when auth is required.",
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

    return handle_workflow_run_webhook(db, settings, payload)
