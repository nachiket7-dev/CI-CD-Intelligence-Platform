from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Body, Depends, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..db import get_session
from ..orm import ModelRecord
from ..realdata import get_latest_realdata
from ..schemas import (
    AblationIn,
    AblationOut,
    BackgroundJobOut,
    ModelOut,
    RealDataReportOut,
    ReportOut,
    SweepOut,
    SweepRequest,
    ThresholdUpdateRequest,
    TrackerOut,
    TrainRequest,
)
from ..services_ablation import create_ablation, get_latest_ablation
from ..services_data import NotFound
from ..services_jobs import submit_job
from ..services_models import get_model, predict_payload, promote, set_model_threshold, tracker, train
from ..services_sweep import create_sweep, get_latest_sweep
from .auth import ReadWorkspaceDep, WriteWorkspaceDep, rate_limit_predict
from .deps import SettingsDep
from .serializers import ablation_out, job_out, model_out, realdata_out, report_out, sweep_out

router = APIRouter(tags=["models"])
DB = Annotated[Session, Depends(get_session)]


@router.get("/models", response_model=list[ModelOut])
def list_models(db: DB, ws_ctx: ReadWorkspaceDep, source: str | None = None) -> list[ModelOut]:
    ws, _ = ws_ctx
    stmt = select(ModelRecord).where(ModelRecord.workspace_id == ws.id).order_by(ModelRecord.id.desc())
    if source is not None:
        stmt = stmt.where(ModelRecord.source == source)
    rows = db.scalars(stmt).all()
    return [model_out(r) for r in rows]


@router.post("/models/train", response_model=ModelOut | BackgroundJobOut)
def train_model(
    body: TrainRequest,
    request: Request,
    db: DB,
    settings: SettingsDep,
    ws_ctx: WriteWorkspaceDep,
    wait: bool = True,
) -> ModelOut | BackgroundJobOut:
    """Train the baselines and a candidate, then run the promotion gate. Weak candidates are rejected."""
    ws, _ = ws_ctx
    ws_id = ws.id
    if wait:
        return model_out(
            train(db, settings, body.candidate, body.seed, source=body.source, workspace_id=ws_id)
        )

    def _work(worker_db: Session, worker_settings) -> dict[str, Any]:
        rec = train(
            worker_db,
            worker_settings,
            body.candidate,
            body.seed,
            source=body.source,
            workspace_id=ws_id,
        )
        return {
            "model_id": rec.id,
            "version": rec.version,
            "source": rec.source,
            "status": rec.status,
            "gate_passed": bool(rec.gate.get("passed")),
        }

    job = submit_job(
        request.app.state.db,
        settings,
        kind="model_train",
        payload={"candidate": body.candidate, "seed": body.seed, "source": body.source},
        work_fn=_work,
        workspace_id=ws_id,
    )
    return job_out(job)


@router.post("/models/{model_id}/promote", response_model=ModelOut)
def promote_model(model_id: int, db: DB, ws_ctx: WriteWorkspaceDep) -> ModelOut:
    ws, _ = ws_ctx
    return model_out(promote(db, get_model(db, model_id, workspace_id=ws.id)))


@router.patch("/models/{model_id}/threshold", response_model=ModelOut)
def update_model_threshold(
    model_id: int, body: ThresholdUpdateRequest, db: DB, ws_ctx: WriteWorkspaceDep
) -> ModelOut:
    ws, _ = ws_ctx
    rec = get_model(db, model_id, workspace_id=ws.id)
    return model_out(set_model_threshold(db, rec, body.alert_threshold))


@router.get("/reports/latest", response_model=ReportOut)
def latest_report(db: DB, ws_ctx: ReadWorkspaceDep, source: str | None = None) -> ReportOut:
    ws, _ = ws_ctx
    stmt = select(ModelRecord).where(ModelRecord.workspace_id == ws.id).order_by(ModelRecord.id.desc())
    if source is not None:
        stmt = stmt.where(ModelRecord.source == source)
    record = db.scalars(stmt).first()
    if record is None:
        raise NotFound("No evaluation report yet. Train a model first.")
    return report_out(record)


@router.get("/reports/ablation", response_model=AblationOut)
def latest_ablation_report(db: DB) -> AblationOut:
    return ablation_out(get_latest_ablation(db))


@router.get("/reports/realdata", response_model=RealDataReportOut)
def latest_realdata_report(db: DB) -> RealDataReportOut:
    return realdata_out(get_latest_realdata(db))


@router.post("/reports/ablation", response_model=AblationOut | BackgroundJobOut)
def run_ablation_report(
    body: AblationIn,
    request: Request,
    db: DB,
    settings: SettingsDep,
    ws_ctx: WriteWorkspaceDep,
    wait: bool = True,
) -> AblationOut | BackgroundJobOut:
    ws, _ = ws_ctx
    if wait:
        return ablation_out(
            create_ablation(
                db,
                settings,
                seeds=body.seeds,
                runs_per_scenario=body.runs_per_scenario,
                candidate=body.candidate,
            )
        )

    def _work(worker_db: Session, worker_settings) -> dict[str, Any]:
        rec = create_ablation(
            worker_db,
            worker_settings,
            seeds=body.seeds,
            runs_per_scenario=body.runs_per_scenario,
            candidate=body.candidate,
        )
        return {"ablation_id": rec.id, "candidate": rec.candidate, "seeds": rec.seeds}

    job = submit_job(
        request.app.state.db,
        settings,
        kind="ablation",
        payload={
            "seeds": body.seeds,
            "runs_per_scenario": body.runs_per_scenario,
            "candidate": body.candidate,
        },
        work_fn=_work,
        workspace_id=ws.id,
    )
    return job_out(job)


@router.post("/reports/sweep", response_model=SweepOut | BackgroundJobOut)
def run_sweep_report(
    body: SweepRequest,
    request: Request,
    db: DB,
    settings: SettingsDep,
    ws_ctx: WriteWorkspaceDep,
    wait: bool = True,
) -> SweepOut | BackgroundJobOut:
    ws, _ = ws_ctx
    if wait:
        return sweep_out(
            create_sweep(
                db,
                settings,
                seeds=body.seeds,
                runs_per_scenario=body.runs_per_scenario,
                candidate=body.candidate,
            )
        )

    def _work(worker_db: Session, worker_settings) -> dict[str, Any]:
        rec = create_sweep(
            worker_db,
            worker_settings,
            seeds=body.seeds,
            runs_per_scenario=body.runs_per_scenario,
            candidate=body.candidate,
        )
        return {
            "sweep_id": rec.id,
            "candidate": rec.candidate,
            "gate_pass_rate": rec.gate_pass_rate,
            "passed_seeds": rec.passed_seeds,
        }

    job = submit_job(
        request.app.state.db,
        settings,
        kind="sweep",
        payload={
            "seeds": body.seeds,
            "runs_per_scenario": body.runs_per_scenario,
            "candidate": body.candidate,
        },
        work_fn=_work,
        workspace_id=ws.id,
    )
    return job_out(job)


@router.get("/reports/sweeps/latest", response_model=SweepOut)
@router.get("/reports/sweep/latest", response_model=SweepOut)
def latest_sweep_report(db: DB) -> SweepOut:
    return sweep_out(get_latest_sweep(db))


@router.get("/reports/{model_id}", response_model=ReportOut)
def model_report(model_id: int, db: DB, ws_ctx: ReadWorkspaceDep) -> ReportOut:
    ws, _ = ws_ctx
    return report_out(get_model(db, model_id, workspace_id=ws.id))


@router.get("/tracker", response_model=TrackerOut)
def prediction_tracker(db: DB, ws_ctx: ReadWorkspaceDep, source: str | None = None) -> dict[str, Any]:
    ws, _ = ws_ctx
    return tracker(db, source=source, workspace_id=ws.id)


@router.post("/predict", dependencies=[Depends(rate_limit_predict)])
def predict(
    db: DB,
    payload: Annotated[dict[str, Any], Body()],
    settings: SettingsDep,
    ws_ctx: ReadWorkspaceDep,
    source: str | None = None,
) -> dict[str, Any]:
    """Score an ad-hoc run from pre-run fields. Post-run fields are rejected."""
    ws, _ = ws_ctx
    return predict_payload(db, settings, payload, source=source, workspace_id=ws.id)
