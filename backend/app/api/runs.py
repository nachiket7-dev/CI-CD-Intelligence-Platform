from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Query
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from ..db import get_session
from ..orm import ModelRecord, Outcome, Prediction, Run
from ..schemas import OutcomeRequest, RunCounts, RunDetailOut, RunListOut, RunStatus
from ..services_data import apply_core_only_filter, counts, finish_from_simulator, get_run, record_outcome
from ..services_models import predict_for_run
from .auth import ReadWorkspaceDep, WriteWorkspaceDep
from .deps import SettingsDep
from .serializers import run_detail, run_out

router = APIRouter(prefix="/runs", tags=["runs"])
DB = Annotated[Session, Depends(get_session)]


def _load(db: Session, run_id: int, workspace_id: int | None = None) -> Run:
    get_run(db, run_id, workspace_id=workspace_id)  # raises NotFound
    stmt = (
        select(Run)
        .where(Run.id == run_id)
        .options(selectinload(Run.outcome), selectinload(Run.predictions).selectinload(Prediction.model))
    )
    if workspace_id is not None:
        stmt = stmt.where(Run.workspace_id == workspace_id)
    return db.scalars(stmt).one()


def _backtest_risk_map(db: Session, workspace_id: int, source: str | None = None) -> dict[int, float]:
    stmt = (
        select(ModelRecord)
        .where(ModelRecord.workspace_id == workspace_id, ModelRecord.status == "active")
        .order_by(ModelRecord.id.asc())
    )
    if source is not None:
        stmt = stmt.where(ModelRecord.source == source)
    mapping: dict[int, float] = {}
    for model in db.scalars(stmt).all():
        if not isinstance(model.report, dict):
            continue
        for item in model.report.get("test_predictions") or []:
            run_id = item.get("run_id")
            prob = item.get("probability")
            if run_id is not None and prob is not None:
                mapping[int(run_id)] = float(prob)
    return mapping


@router.get("", response_model=RunListOut)
def list_runs(
    db: DB,
    ws_ctx: ReadWorkspaceDep,
    status: RunStatus | None = None,
    repo: str | None = None,
    source: str | None = None,
    core_only: bool = False,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> RunListOut:
    ws, _ = ws_ctx
    stmt = (
        select(Run)
        .outerjoin(Outcome, Outcome.run_id == Run.id)
        .where(Run.workspace_id == ws.id)
        .options(selectinload(Run.outcome), selectinload(Run.predictions).selectinload(Prediction.model))
        .order_by(Run.started_at.desc(), Run.id.desc())
        .limit(limit)
        .offset(offset)
    )
    if source:
        stmt = stmt.where(Run.source == source)
    if repo:
        stmt = stmt.where(Run.repo == repo)
    if core_only:
        stmt = apply_core_only_filter(stmt)
    if status == "pending":
        stmt = stmt.where(Outcome.run_id.is_(None))
    elif status == "failed":
        stmt = stmt.where(Outcome.failed.is_(True))
    elif status == "passed":
        stmt = stmt.where(Outcome.failed.is_(False))
    repo_stmt = select(Run.repo).where(Run.workspace_id == ws.id).distinct()
    if source:
        repo_stmt = repo_stmt.where(Run.source == source)
    repos = sorted(db.scalars(repo_stmt).all())
    risk_map = _backtest_risk_map(db, ws.id, source=source)
    return RunListOut(
        items=[run_out(r, backtest_risk=risk_map.get(r.id)) for r in db.scalars(stmt).all()],
        counts=RunCounts(**counts(db, repo, source=source, workspace_id=ws.id, core_only=core_only)),
        repos=repos,
    )


@router.get("/{run_id}", response_model=RunDetailOut)
def read_run(run_id: int, db: DB, ws_ctx: ReadWorkspaceDep) -> RunDetailOut:
    ws, _ = ws_ctx
    run = _load(db, run_id, workspace_id=ws.id)
    risk_map = _backtest_risk_map(db, ws.id, source=run.source)
    return run_detail(run, backtest_risk=risk_map.get(run.id))


@router.post("/{run_id}/predict", response_model=RunDetailOut)
def score_run(run_id: int, db: DB, settings: SettingsDep, ws_ctx: WriteWorkspaceDep) -> RunDetailOut:
    ws, _ = ws_ctx
    predict_for_run(db, settings, _load(db, run_id, workspace_id=ws.id))
    return run_detail(_load(db, run_id, workspace_id=ws.id))


@router.post("/{run_id}/outcome", response_model=RunDetailOut)
def post_outcome(run_id: int, body: OutcomeRequest, db: DB, ws_ctx: WriteWorkspaceDep) -> RunDetailOut:
    ws, _ = ws_ctx
    record_outcome(db, _load(db, run_id, workspace_id=ws.id), body.failed, body.duration_s)
    return run_detail(_load(db, run_id, workspace_id=ws.id))


@router.post("/{run_id}/finish", response_model=RunDetailOut)
def finish_run(run_id: int, db: DB, ws_ctx: WriteWorkspaceDep) -> RunDetailOut:
    """Demo helper: reveal the simulator's hidden result for a pending run and record it."""
    ws, _ = ws_ctx
    finish_from_simulator(db, _load(db, run_id, workspace_id=ws.id))
    return run_detail(_load(db, run_id, workspace_id=ws.id))
