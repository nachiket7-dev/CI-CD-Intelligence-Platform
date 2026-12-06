"""Database tables.

Outcomes live in their own table, apart from the pre-run fields of a run. That separation makes
leakage structurally harder, and lets timestamps prove a prediction was made before its outcome.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import (
    JSON,
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


class Base(DeclarativeBase):
    pass


class Workspace(Base):
    """Tenant workspace: id=1 ('public') is the showcase; signed-in GitHub users get 'gh-<id>'."""

    __tablename__ = "workspaces"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    slug: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    name: Mapped[str] = mapped_column(String(120))
    github_user_id: Mapped[int | None] = mapped_column(Integer, unique=True, nullable=True)
    github_login: Mapped[str | None] = mapped_column(String(80), nullable=True, index=True)
    avatar_url: Mapped[str | None] = mapped_column(String(500), nullable=True)
    webhook_secret: Mapped[str] = mapped_column(String(128), default="", server_default="")
    model_mode: Mapped[str] = mapped_column(String(16), default="shared", server_default="shared")
    created_at: Mapped[datetime] = mapped_column(DateTime)


class Run(Base):
    """One CI run, with only what is known when it starts."""

    __tablename__ = "runs"
    __table_args__ = (
        UniqueConstraint(
            "workspace_id", "source", "external_run_id", "run_attempt", name="uq_runs_ws_external_identity"
        ),
        Index("ix_runs_ws_source_repo_started", "workspace_id", "source", "repo", "started_at"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    workspace_id: Mapped[int] = mapped_column(
        ForeignKey("workspaces.id"), default=1, server_default="1", index=True
    )
    source: Mapped[str] = mapped_column(
        String(24), default="simulator", server_default="simulator", index=True
    )
    external_run_id: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)
    run_attempt: Mapped[int] = mapped_column(Integer, default=1, server_default="1")
    commit_sha: Mapped[str | None] = mapped_column(String(64), nullable=True)
    branch: Mapped[str | None] = mapped_column(String(120), nullable=True)
    html_url: Mapped[str | None] = mapped_column(String(500), nullable=True)

    repo: Mapped[str] = mapped_column(String(80), index=True)
    workflow_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    workflow_name: Mapped[str] = mapped_column(String(80))
    trigger_type: Mapped[str] = mapped_column(String(24))
    author: Mapped[str] = mapped_column(String(40))
    files_changed: Mapped[int] = mapped_column(Integer)
    lines_changed: Mapped[int] = mapped_column(Integer)
    touches_dependencies: Mapped[int] = mapped_column(Integer)
    touches_ci_config: Mapped[int] = mapped_column(Integer)
    queue_depth_at_start: Mapped[int] = mapped_column(Integer)
    is_default_branch: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    touches_tests: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    docs_only: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    started_at: Mapped[datetime] = mapped_column(DateTime, index=True)  # simulated or live UTC time

    outcome: Mapped[Outcome | None] = relationship(back_populates="run", uselist=False)
    predictions: Mapped[list[Prediction]] = relationship(
        back_populates="run", order_by="Prediction.predicted_at"
    )


class Outcome(Base):
    __tablename__ = "outcomes"

    run_id: Mapped[int] = mapped_column(ForeignKey("runs.id"), primary_key=True)
    failed: Mapped[bool] = mapped_column(Boolean)
    duration_s: Mapped[float] = mapped_column(Float)
    finished_at: Mapped[datetime] = mapped_column(DateTime)  # simulated time
    recorded_at: Mapped[datetime] = mapped_column(DateTime)  # system time

    run: Mapped[Run] = relationship(back_populates="outcome")


class SimTruth(Base):
    """The simulator's hidden result for runs still pending. Only the simulator reads this."""

    __tablename__ = "sim_truth"

    run_id: Mapped[int] = mapped_column(ForeignKey("runs.id"), primary_key=True)
    failed: Mapped[bool] = mapped_column(Boolean)
    duration_s: Mapped[float] = mapped_column(Float)


class ModelRecord(Base):
    """The model registry: one row per trained candidate, with its baseline comparison."""

    __tablename__ = "models"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    workspace_id: Mapped[int] = mapped_column(
        ForeignKey("workspaces.id"), default=1, server_default="1", index=True
    )
    version: Mapped[str] = mapped_column(String(60), unique=True)
    source: Mapped[str] = mapped_column(
        String(24), default="simulator", server_default="simulator", index=True
    )
    algo: Mapped[str] = mapped_column(String(40))
    seed: Mapped[int] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String(16), index=True)  # candidate|active|rejected|retired
    alert_threshold: Mapped[float | None] = mapped_column(Float, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime)
    n_train: Mapped[int] = mapped_column(Integer)
    n_val: Mapped[int] = mapped_column(Integer)
    n_test: Mapped[int] = mapped_column(Integer)
    metrics: Mapped[dict[str, Any]] = mapped_column(JSON)
    report: Mapped[dict[str, Any]] = mapped_column(JSON)
    importances: Mapped[dict[str, Any]] = mapped_column(JSON)
    reference: Mapped[dict[str, Any]] = mapped_column(JSON)
    gate: Mapped[dict[str, Any]] = mapped_column(JSON)
    artifact_path: Mapped[str] = mapped_column(String(300))
    artifact_bytes: Mapped[bytes | None] = mapped_column(LargeBinary, nullable=True)
    artifact_sha256: Mapped[str | None] = mapped_column(String(64), nullable=True)


class Prediction(Base):
    __tablename__ = "predictions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    run_id: Mapped[int] = mapped_column(ForeignKey("runs.id"), index=True)
    model_id: Mapped[int] = mapped_column(ForeignKey("models.id"))
    probability: Mapped[float] = mapped_column(Float)
    features: Mapped[dict[str, Any]] = mapped_column(JSON)
    signals: Mapped[list[dict[str, Any]]] = mapped_column(JSON)
    predicted_at: Mapped[datetime] = mapped_column(DateTime)  # system time

    run: Mapped[Run] = relationship(back_populates="predictions")
    model: Mapped[ModelRecord] = relationship()


class SweepRecord(Base):
    """Result of an in-memory sweep of baselines vs candidate over several seeds."""

    __tablename__ = "sweeps"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    created_at: Mapped[datetime] = mapped_column(DateTime)
    seeds: Mapped[int] = mapped_column(Integer)
    runs_per_scenario: Mapped[int] = mapped_column(Integer)
    candidate: Mapped[str] = mapped_column(String(40))
    precision_target: Mapped[float] = mapped_column(Float)
    gate_pass_rate: Mapped[float] = mapped_column(Float)
    passed_seeds: Mapped[int] = mapped_column(Integer)
    metrics: Mapped[dict[str, Any]] = mapped_column(JSON)
    leave_one_out: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)


class AblationRecord(Base):
    """Result of feature ablation study and deliberate leakage verification."""

    __tablename__ = "ablations"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    created_at: Mapped[datetime] = mapped_column(DateTime)
    seeds: Mapped[int] = mapped_column(Integer)
    runs_per_scenario: Mapped[int] = mapped_column(Integer)
    candidate: Mapped[str] = mapped_column(String(40))
    full_model_pr_auc: Mapped[dict[str, float]] = mapped_column(JSON)
    groups: Mapped[list[dict[str, Any]]] = mapped_column(JSON)
    deliberate_leak: Mapped[dict[str, Any]] = mapped_column(JSON)


class RealDataRecord(Base):
    """Result of an evaluation check on the public real-world CI/CD dataset."""

    __tablename__ = "realdata_reports"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    created_at: Mapped[datetime] = mapped_column(DateTime)
    dataset_name: Mapped[str] = mapped_column(String(120))
    doi: Mapped[str] = mapped_column(String(60))
    licence: Mapped[str] = mapped_column(String(40))
    total_rows: Mapped[int] = mapped_column(Integer)
    candidate: Mapped[str] = mapped_column(String(40))
    metrics: Mapped[dict[str, Any]] = mapped_column(JSON)
    gate: Mapped[dict[str, Any]] = mapped_column(JSON)
    thresholds: Mapped[list[dict[str, Any]]] = mapped_column(JSON)
    importances: Mapped[dict[str, float]] = mapped_column(JSON)
    available_features: Mapped[list[str]] = mapped_column(JSON)
    missing_contract_features: Mapped[list[dict[str, str]]] = mapped_column(JSON)
    dropped_columns: Mapped[list[str]] = mapped_column(JSON)


class RepositoryIntegration(Base):
    """Connected CI/CD repository (e.g. GitHub owner/repo) and alert settings."""

    __tablename__ = "repositories"
    __table_args__ = (
        UniqueConstraint("workspace_id", "full_name", name="uq_repositories_workspace_full_name"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    workspace_id: Mapped[int] = mapped_column(
        ForeignKey("workspaces.id"), default=1, server_default="1", index=True
    )
    provider: Mapped[str] = mapped_column(String(24), default="github", server_default="github")
    full_name: Mapped[str] = mapped_column(String(160), index=True)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True, server_default="1")
    alert_threshold: Mapped[float | None] = mapped_column(Float, nullable=True)
    slack_webhook_url: Mapped[str | None] = mapped_column(String(500), nullable=True)
    discord_webhook_url: Mapped[str | None] = mapped_column(String(500), nullable=True)
    post_pr_comment: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    last_synced_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime)


class BackgroundJob(Base):
    """Asynchronous background job tracking for training, sweeps, ablations, and repo sync."""

    __tablename__ = "background_jobs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    workspace_id: Mapped[int | None] = mapped_column(
        ForeignKey("workspaces.id"), nullable=True, default=1, server_default="1", index=True
    )
    kind: Mapped[str] = mapped_column(String(32), index=True)
    status: Mapped[str] = mapped_column(String(24), index=True)  # queued|running|succeeded|failed
    payload: Mapped[dict[str, Any]] = mapped_column(JSON)
    result_ref: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime)
    started_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)


class AlertDelivery(Base):
    """Audit log of risk alerts dispatched for high-risk live CI runs."""

    __tablename__ = "alerts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    run_id: Mapped[int] = mapped_column(ForeignKey("runs.id"), index=True)
    prediction_id: Mapped[int] = mapped_column(ForeignKey("predictions.id"), index=True)
    channel: Mapped[str] = mapped_column(String(32))  # slack|discord|github_comment
    threshold_used: Mapped[float] = mapped_column(Float)
    probability: Mapped[float] = mapped_column(Float)
    status: Mapped[str] = mapped_column(String(24))  # sent|failed|skipped
    detail: Mapped[str] = mapped_column(String(500))
    created_at: Mapped[datetime] = mapped_column(DateTime)
