from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from ..db import get_session
from ..schemas import LiveRunsRequest, RunCounts, RunOut, SimulateRequest
from ..services_data import add_live_runs, counts, scenario_catalog, simulate_into_db
from ..services_models import predict_for_run, resolve_serving_model
from .auth import ReadWorkspaceDep, WriteWorkspaceDep
from .deps import SettingsDep
from .serializers import run_out

router = APIRouter(tags=["simulator"])
DB = Annotated[Session, Depends(get_session)]


@router.get("/scenarios")
def list_scenarios(settings: SettingsDep) -> list[dict[str, str]]:
    return [{"name": s.name, "description": s.description} for s in scenario_catalog(settings).values()]


@router.post("/simulate", response_model=RunCounts)
def simulate(body: SimulateRequest, db: DB, settings: SettingsDep, ws_ctx: WriteWorkspaceDep) -> RunCounts:
    """Replace all simulated runs with a freshly simulated dataset. The model registry is kept."""
    ws, _ = ws_ctx
    return RunCounts(
        **simulate_into_db(
            db,
            settings,
            body.scenarios,
            body.runs_per_scenario,
            body.seed,
            body.pending,
            workspace_id=ws.id,
        )
    )


@router.post("/simulate/live", response_model=list[RunOut])
def live_runs(
    body: LiveRunsRequest, db: DB, settings: SettingsDep, ws_ctx: WriteWorkspaceDep
) -> list[RunOut]:
    """Add new pending runs. If a model is active, each one is scored before it can finish."""
    ws, _ = ws_ctx
    runs = add_live_runs(
        db,
        settings,
        body.count,
        body.seed,
        drift=body.drift,
        drift_queue_boost=body.drift_queue_boost,
        workspace_id=ws.id,
    )
    model, _ = resolve_serving_model(db, ws.id, source="simulator")
    if model is not None:
        for run in runs:
            predict_for_run(db, settings, run)
    return [run_out(r) for r in runs]


@router.get("/counts", response_model=RunCounts)
def run_counts(db: DB, ws_ctx: ReadWorkspaceDep) -> RunCounts:
    ws, _ = ws_ctx
    return RunCounts(**counts(db, workspace_id=ws.id))
