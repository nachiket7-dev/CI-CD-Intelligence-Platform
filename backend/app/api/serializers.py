from __future__ import annotations

from ..orm import (
    AblationRecord,
    AlertDelivery,
    BackgroundJob,
    ModelRecord,
    RealDataRecord,
    RepositoryIntegration,
    Run,
    SweepRecord,
)
from ..schemas import (
    AblationOut,
    AlertDeliveryOut,
    BackgroundJobOut,
    ModelOut,
    OutcomeOut,
    PredictionOut,
    RealDataReportOut,
    ReportOut,
    RepositoryOut,
    RunDetailOut,
    RunOut,
    SweepOut,
    TrailEvent,
)


def _latest(run: Run):
    return run.predictions[-1] if run.predictions else None


def run_out(run: Run, *, backtest_risk: float | None = None) -> RunOut:
    pred = _latest(run)
    status = "pending" if run.outcome is None else ("failed" if run.outcome.failed else "passed")
    return RunOut(
        id=run.id,
        source=run.source,
        external_run_id=run.external_run_id,
        run_attempt=run.run_attempt,
        commit_sha=run.commit_sha,
        branch=run.branch,
        html_url=run.html_url,
        repo=run.repo,
        workflow_id=run.workflow_id,
        workflow_name=run.workflow_name,
        trigger_type=run.trigger_type,
        author=run.author,
        files_changed=run.files_changed,
        lines_changed=run.lines_changed,
        touches_dependencies=bool(run.touches_dependencies),
        touches_ci_config=bool(run.touches_ci_config),
        queue_depth_at_start=run.queue_depth_at_start,
        is_default_branch=bool(run.is_default_branch),
        touches_tests=bool(run.touches_tests),
        docs_only=bool(run.docs_only),
        started_at=run.started_at,
        status=status,
        risk=pred.probability if pred else None,
        backtest_risk=backtest_risk,
        model_version=pred.model.version if pred else None,
    )


def prediction_out(run: Run) -> PredictionOut | None:
    pred = _latest(run)
    if pred is None:
        return None
    return PredictionOut(
        id=pred.id,
        probability=pred.probability,
        model_version=pred.model.version,
        predicted_at=pred.predicted_at,
        signals=pred.signals,
        features=pred.features,
    )


def run_detail(run: Run, *, backtest_risk: float | None = None) -> RunDetailOut:
    pred, outcome = _latest(run), run.outcome
    event_clock = "simulated" if run.source == "simulator" else "system"
    trail = [TrailEvent(kind="started", label="Run started", at=run.started_at, clock=event_clock)]
    if pred:
        trail.append(
            TrailEvent(
                kind="scored",
                label="Risk scored before the run finished",
                at=pred.predicted_at,
                clock="system",
            )
        )
    if outcome:
        trail.append(
            TrailEvent(
                kind="finished",
                label="Run failed" if outcome.failed else "Run passed",
                at=outcome.finished_at,
                clock=event_clock,
            )
        )
        trail.append(
            TrailEvent(kind="recorded", label="Outcome recorded", at=outcome.recorded_at, clock="system")
        )
    base = run_out(run, backtest_risk=backtest_risk)
    return RunDetailOut(
        **base.model_dump(),
        prediction=prediction_out(run),
        outcome=OutcomeOut.model_validate(outcome) if outcome else None,
        trail=trail,
        predicted_before_outcome=(pred.predicted_at <= outcome.recorded_at) if pred and outcome else None,
    )


def model_out(record: ModelRecord) -> ModelOut:
    return ModelOut.model_validate(record, from_attributes=True)


def report_out(record: ModelRecord) -> ReportOut:
    rep = dict(record.report)
    generalisation = rep.pop("generalisation", None)
    test_predictions = rep.pop("test_predictions", []) or []
    return ReportOut(
        model=model_out(record),
        generalisation=generalisation,
        test_predictions=test_predictions,
        **rep,
    )


def sweep_out(record: SweepRecord) -> SweepOut:
    return SweepOut(
        id=record.id,
        created_at=record.created_at,
        seeds=record.seeds,
        runs_per_scenario=record.runs_per_scenario,
        candidate=record.candidate,
        precision_target=record.precision_target,
        gate_pass_rate=record.gate_pass_rate,
        passed_seeds=record.passed_seeds,
        metrics=record.metrics,
        leave_one_out=getattr(record, "leave_one_out", []) or [],
    )


def ablation_out(record: AblationRecord) -> AblationOut:
    return AblationOut(
        id=record.id,
        created_at=record.created_at,
        seeds=record.seeds,
        runs_per_scenario=record.runs_per_scenario,
        candidate=record.candidate,
        full_model_pr_auc=record.full_model_pr_auc,
        groups=record.groups,
        deliberate_leak=record.deliberate_leak,
    )


def realdata_out(record: RealDataRecord) -> RealDataReportOut:
    return RealDataReportOut(
        id=record.id,
        created_at=record.created_at,
        dataset_name=record.dataset_name,
        doi=record.doi,
        licence=record.licence,
        total_rows=record.total_rows,
        candidate=record.candidate,
        metrics=record.metrics,
        gate=record.gate,
        thresholds=record.thresholds,
        importances=record.importances,
        available_features=record.available_features,
        missing_contract_features=record.missing_contract_features,
        dropped_columns=record.dropped_columns,
    )


def repository_out(rec: RepositoryIntegration) -> RepositoryOut:
    return RepositoryOut(
        id=rec.id,
        provider=rec.provider,
        full_name=rec.full_name,
        enabled=rec.enabled,
        alert_threshold=rec.alert_threshold,
        has_slack_webhook=bool(rec.slack_webhook_url),
        has_discord_webhook=bool(rec.discord_webhook_url),
        post_pr_comment=rec.post_pr_comment,
        last_synced_at=rec.last_synced_at,
        created_at=rec.created_at,
    )


def alert_out(rec: AlertDelivery) -> AlertDeliveryOut:
    return AlertDeliveryOut.model_validate(rec, from_attributes=True)


def job_out(rec: BackgroundJob) -> BackgroundJobOut:
    return BackgroundJobOut.model_validate(rec, from_attributes=True)
