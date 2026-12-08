"""Training, the registry, promotion and serving."""

from __future__ import annotations

from datetime import datetime
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session, selectinload

from .clock import utcnow
from .config import Settings
from .contract import PRE_RUN_COLUMNS, validate_payload
from .ml import registry
from .ml.evaluate import reliability_points
from .ml.explain import top_signals
from .ml.features import build_features
from .ml.pipeline import MIN_RUNS, run_experiment
from .ml.tracking import log_model_training
from .orm import ModelRecord, Outcome, Prediction, Run, Workspace
from .services_data import (
    DomainError,
    NotFound,
    ensure_public_workspace,
    finished_runs_frame,
    recent_history_for_targets,
)

_BUNDLES: dict[str, dict[str, Any]] = {}
_MAX_BUNDLES_CACHE = 16
_OPTIONAL_PRE_RUN_DEFAULTS: dict[str, Any] = {
    "run_attempt": 1,
    "is_default_branch": 0,
    "touches_tests": 0,
    "docs_only": 0,
}


def get_model(db: Session, model_id: int, workspace_id: int | None = None) -> ModelRecord:
    record = db.get(ModelRecord, model_id)
    if record is None or (workspace_id is not None and record.workspace_id != workspace_id):
        raise NotFound(f"Model {model_id} does not exist.")
    return record


def active_model(
    db: Session, source: str | None = None, workspace_id: int | None = None
) -> ModelRecord | None:
    ws_id = workspace_id if workspace_id is not None else ensure_public_workspace(db).id
    stmt = select(ModelRecord).where(ModelRecord.status == "active", ModelRecord.workspace_id == ws_id)
    if source is not None:
        stmt = stmt.where(ModelRecord.source == source)
    return db.scalar(stmt.order_by(ModelRecord.id.desc()))


def resolve_serving_model(
    db: Session, workspace_id: int, source: str | None = None
) -> tuple[ModelRecord | None, str]:
    """Return (active_model_record, model_scope) honoring shared vs custom workspace routing."""
    public_ws = ensure_public_workspace(db)
    ws = db.get(Workspace, workspace_id) or public_ws
    if ws.id != public_ws.id and ws.model_mode == "custom":
        if source is not None:
            custom = active_model(db, source=source, workspace_id=ws.id)
        else:
            custom = active_model(db, source="github", workspace_id=ws.id) or active_model(
                db, source="simulator", workspace_id=ws.id
            )
        if custom is not None:
            return custom, "custom"

    if source is not None:
        shared = active_model(db, source=source, workspace_id=public_ws.id)
    else:
        shared = active_model(db, source="github", workspace_id=public_ws.id) or active_model(
            db, source="simulator", workspace_id=public_ws.id
        )
    return shared, "shared"


def train(
    db: Session,
    settings: Settings,
    candidate: str,
    seed: int,
    source: str = "simulator",
    workspace_id: int | None = None,
) -> ModelRecord:
    public_ws = ensure_public_workspace(db)
    ws_id = workspace_id if workspace_id is not None else public_ws.id
    min_runs = MIN_RUNS if ws_id == public_ws.id else settings.workspace_min_train_runs
    frame = finished_runs_frame(db, source=source, workspace_id=ws_id, include_ids=True)
    if ws_id != public_ws.id and source == "github" and len(frame) >= min_runs:
        n_failed = int(frame["failed"].sum())
        if n_failed < settings.workspace_min_train_failures:
            raise DomainError(
                f"Found {n_failed} failed GitHub runs out of {len(frame)} finished runs "
                f"(need at least {settings.workspace_min_train_failures} failures to train a custom model). "
                "Keep Shared platform model mode enabled or connect a repository with more CI failures."
            )
    try:
        exp = run_experiment(
            frame,
            seed=seed,
            candidate_kind=candidate,
            precision_target=settings.precision_target,
            gate_margin=settings.gate_margin,
            brier_tolerance=settings.brier_tolerance,
            rolling_window=settings.rolling_window,
            min_runs=min_runs,
        )
    except ValueError as err:
        raise DomainError(str(err)) from err

    next_id = (db.scalar(select(func.max(ModelRecord.id))) or 0) + 1
    version = f"v{next_id:03d}-{candidate}"
    bundle = {
        "model": exp.model,
        "reference": exp.reference,
        "version": version,
        "features": list(exp.reference.keys()),
        "source": source,
    }
    path = registry.save_bundle(settings.models_dir, version, bundle)
    artifact_bytes, artifact_sha256 = registry.dump_bundle_bytes(bundle)
    generalisation = []
    if frame["repo"].nunique() > 1:
        for repo in sorted(frame["repo"].unique()):
            try:
                exp_h = run_experiment(
                    frame,
                    seed=seed,
                    candidate_kind=candidate,
                    holdout_repo=repo,
                    precision_target=settings.precision_target,
                    gate_margin=settings.gate_margin,
                    brier_tolerance=settings.brier_tolerance,
                    rolling_window=settings.rolling_window,
                    min_runs=min_runs,
                )
                generalisation.append(
                    {
                        "scenario": repo,
                        "majority_pr_auc": exp_h.metrics["majority"]["pr_auc"],
                        "logreg_pr_auc": exp_h.metrics["logreg"]["pr_auc"],
                        "candidate_pr_auc": exp_h.metrics["candidate"]["pr_auc"],
                    }
                )
            except ValueError:
                pass

    record = ModelRecord(
        workspace_id=ws_id,
        version=version,
        source=source,
        algo=candidate,
        seed=seed,
        status="candidate" if exp.gate.passed else "rejected",
        alert_threshold=exp.recommended_threshold,
        created_at=utcnow(),
        n_train=exp.n_train,
        n_val=exp.n_val,
        n_test=exp.n_test,
        metrics=exp.metrics,
        report={
            "precision_target": settings.precision_target,
            "windows": exp.windows,
            "thresholds": exp.thresholds,
            "pr_curves": exp.pr_curves,
            "reliability": exp.reliability,
            "generalisation": generalisation,
            "test_predictions": exp.test_predictions,
        },
        importances=exp.importances,
        reference=exp.reference,
        gate=exp.gate.to_dict(),
        artifact_path=str(path),
        artifact_bytes=artifact_bytes,
        artifact_sha256=artifact_sha256,
    )
    db.add(record)
    db.commit()

    log_model_training(
        settings,
        version=version,
        algo=candidate,
        seed=seed,
        metrics=exp.metrics,
        gate=exp.gate.to_dict(),
        artifact_path=path,
        n_train=exp.n_train,
        n_val=exp.n_val,
        n_test=exp.n_test,
    )

    return record


def promote(db: Session, record: ModelRecord) -> ModelRecord:
    if record.status == "active":
        raise DomainError(f"{record.version} is already the active model.")
    if record.status != "candidate" or not record.gate.get("passed"):
        raise DomainError(
            f"{record.version} was rejected by the gate and cannot be promoted. {record.gate['reason']}"
        )
    db.execute(
        update(ModelRecord)
        .where(
            ModelRecord.status == "active",
            ModelRecord.source == record.source,
            ModelRecord.workspace_id == record.workspace_id,
        )
        .values(status="retired")
    )
    record.status = "active"
    public_ws = ensure_public_workspace(db)
    if record.workspace_id != public_ws.id:
        ws = db.get(Workspace, record.workspace_id)
        if ws is not None:
            ws.model_mode = "custom"
    db.commit()
    return record


def set_model_threshold(db: Session, record: ModelRecord, threshold: float) -> ModelRecord:
    if not 0.01 <= threshold <= 0.99:
        raise DomainError("Alert threshold must be between 0.01 and 0.99.")
    record.alert_threshold = float(threshold)
    db.commit()
    db.refresh(record)
    return record


def _cache_bundle(key: str, bundle: dict[str, Any]) -> dict[str, Any]:
    if key not in _BUNDLES and len(_BUNDLES) >= _MAX_BUNDLES_CACHE:
        _BUNDLES.pop(next(iter(_BUNDLES)))
    _BUNDLES[key] = bundle
    return bundle


def _bundle(record: ModelRecord) -> dict[str, Any]:
    cache_key = f"{record.artifact_path}:{record.artifact_sha256 or record.id}"
    if cache_key in _BUNDLES:
        return _BUNDLES[cache_key]
    path = Path(record.artifact_path)
    if path.exists():
        return _cache_bundle(cache_key, registry.load_bundle(path))
    if record.artifact_bytes:
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(record.artifact_bytes)
        except OSError:
            pass
        return _cache_bundle(cache_key, registry.load_bundle_bytes(record.artifact_bytes))
    raise DomainError("Model artifact is missing from ephemeral storage; please retrain and promote a model.")


def _score_frame(
    db: Session,
    settings: Settings,
    targets: pd.DataFrame,
    record: ModelRecord,
    source: str,
    history_workspace_id: int,
):
    history = recent_history_for_targets(
        db, targets, source=source, window=settings.rolling_window, workspace_id=history_workspace_id
    )
    feats = build_features(targets, history, window=settings.rolling_window)
    bundle = _bundle(record)
    return top_signals(bundle["model"], feats, bundle["reference"]), feats.iloc[0].to_dict()


def _plain(d: dict[str, Any]) -> dict[str, Any]:
    return {k: (v.item() if hasattr(v, "item") else v) for k, v in d.items()}


def predict_for_run(db: Session, settings: Settings, run: Run) -> Prediction:
    record, _ = resolve_serving_model(db, run.workspace_id, source=run.source)
    if record is None:
        raise DomainError(f"No active model for '{run.source}' yet. Train a candidate and promote it first.")
    if run.outcome is not None:
        raise DomainError(f"Run {run.id} already finished, so scoring it now would be hindsight.")
    targets = pd.DataFrame([{c: getattr(run, c) for c in PRE_RUN_COLUMNS}])
    targets["started_at"] = pd.to_datetime(targets["started_at"])
    (prob, signals), feats = _score_frame(
        db, settings, targets, record, run.source, history_workspace_id=run.workspace_id
    )
    prediction = Prediction(
        run_id=run.id,
        model_id=record.id,
        probability=prob,
        features=_plain(feats),
        signals=signals,
        predicted_at=utcnow(),
    )
    db.add(prediction)
    db.commit()
    db.refresh(run)
    return prediction


def predict_payload(
    db: Session,
    settings: Settings,
    payload: dict[str, Any],
    source: str | None = None,
    workspace_id: int | None = None,
) -> dict[str, Any]:
    """Score an ad-hoc run described only by pre-run fields. Nothing is stored."""
    validate_payload(payload)  # raises ContractViolation if post-run fields are present
    ws_id = workspace_id if workspace_id is not None else ensure_public_workspace(db).id
    record, model_scope = resolve_serving_model(db, ws_id, source=source)
    if record is None:
        if source is not None:
            raise DomainError(f"No active model for '{source}' yet. Train a candidate and promote it first.")
        raise DomainError("No active model yet. Train a candidate and promote it first.")

    row: dict[str, Any] = {}
    for k in PRE_RUN_COLUMNS:
        if k == "started_at":
            continue
        val = payload.get(k)
        if val is None and k in _OPTIONAL_PRE_RUN_DEFAULTS:
            val = _OPTIONAL_PRE_RUN_DEFAULTS[k]
        elif isinstance(val, bool):
            val = int(val)
        row[k] = val
    missing = [k for k, v in row.items() if v is None]
    if missing:
        raise DomainError("Missing pre-run fields: " + ", ".join(missing))
    last = db.scalar(
        select(func.max(Run.started_at)).where(Run.source == record.source, Run.workspace_id == ws_id)
    )
    row["started_at"] = pd.to_datetime(payload.get("started_at") or last or datetime(2026, 1, 5))
    targets = pd.DataFrame([row])
    (prob, signals), feats = _score_frame(
        db, settings, targets, record, record.source, history_workspace_id=ws_id
    )
    return {
        "probability": prob,
        "model_version": record.version,
        "model_source": record.source,
        "model_scope": model_scope,
        "alert_threshold": record.alert_threshold,
        "signals": signals,
        "features": _plain(feats),
    }


def tracker(db: Session, source: str | None = None, workspace_id: int | None = None) -> dict[str, Any]:
    """Prediction versus reality, using only predictions made before the outcome existed."""
    ws_id = workspace_id if workspace_id is not None else ensure_public_workspace(db).id
    latest = (
        select(Prediction.run_id, func.max(Prediction.id).label("pid")).group_by(Prediction.run_id).subquery()
    )
    stmt = (
        select(Prediction, Outcome, Run)
        .join(latest, latest.c.pid == Prediction.id)
        .join(Run, Run.id == Prediction.run_id)
        .outerjoin(Outcome, Outcome.run_id == Prediction.run_id)
        .where(Run.workspace_id == ws_id)
        .options(selectinload(Prediction.model))
        .order_by(Prediction.predicted_at.desc())
    )
    if source is not None:
        stmt = stmt.where(Run.source == source)
    rows = db.execute(stmt).all()
    scored = [(p, o, r) for p, o, r in rows if o is not None and p.predicted_at <= o.recorded_at]
    awaiting = sum(1 for _, o, _ in rows if o is None)
    probs = np.array([p.probability for p, _, _ in scored])
    y = np.array([int(o.failed) for _, o, _ in scored])
    bands = []
    for label, lo, hi in (("Low", 0.0, 0.2), ("Medium", 0.2, 0.5), ("High", 0.5, 1.01)):
        sel = (probs >= lo) & (probs < hi) if len(probs) else np.array([], dtype=bool)
        bands.append(
            {
                "label": label,
                "range": [lo, min(hi, 1.0)],
                "count": int(sel.sum()),
                "failure_rate": float(y[sel].mean()) if sel.any() else None,
            }
        )
    return {
        "n_scored": len(scored),
        "n_awaiting": awaiting,
        "brier": float(np.mean((probs - y) ** 2)) if len(scored) else None,
        "reliability": reliability_points(y, probs, bins=4) if len(scored) >= 20 else [],
        "bands": bands,
        "recent": [
            {
                "run_id": p.run_id,
                "repo": r.repo,
                "workflow_name": r.workflow_name,
                "probability": p.probability,
                "alert_threshold": p.model.alert_threshold if p.model else None,
                "failed": o.failed,
                "predicted_at": p.predicted_at,
                "recorded_at": o.recorded_at,
            }
            for p, o, r in scored[:25]
        ],
    }
