"""Drift analysis endpoints comparing training window to recent live runs."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from ..db import get_session
from ..schemas import DriftReportOut
from ..services_drift import compute_drift
from .auth import ReadWorkspaceDep

router = APIRouter(tags=["drift"])
DB = Annotated[Session, Depends(get_session)]


@router.get("/drift", response_model=DriftReportOut)
def get_drift(
    db: DB,
    ws_ctx: ReadWorkspaceDep,
    recent_runs: Annotated[int, Query(ge=5, le=500)] = 100,
    model_id: Annotated[int | None, Query()] = None,
    source: Annotated[str | None, Query()] = None,
    allow_eval_fallback: bool = False,
) -> DriftReportOut:
    """Compare the active model's training window distribution to recent live runs."""
    ws, _ = ws_ctx
    return compute_drift(
        db,
        recent_runs=recent_runs,
        model_id=model_id,
        source=source,
        workspace_id=ws.id,
        allow_eval_fallback=allow_eval_fallback,
    )
