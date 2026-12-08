"""Runtime settings. Everything has a local-first default; override with environment variables."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parent.parent


@dataclass(frozen=True)
class Settings:
    database_url: str = f"sqlite:///{BACKEND_ROOT / 'data' / 'ci_intel.db'}"
    models_dir: Path = BACKEND_ROOT / "models"
    scenarios_dir: Path = BACKEND_ROOT / "scenarios"
    cors_origins: tuple[str, ...] = ("http://localhost:5173", "http://127.0.0.1:5173")

    # Evaluation and gate defaults (see the project document: promotion gate).
    precision_target: float = 0.5  # "recall at fixed precision" is read at this precision
    gate_margin: float = 0.01  # candidate PR-AUC must beat the best baseline by at least this
    brier_tolerance: float = 0.002  # candidate Brier may be at most this much worse
    rolling_window: int = 20  # how many earlier finished runs feed the rolling features

    # Optional MLflow tracking (off by default, local file store, no server)
    enable_mlflow: bool = False
    mlflow_tracking_uri: str | None = None
    mlflow_experiment_name: str = "ci-cd-intelligence"

    # Production showcase & GitHub integration settings
    auth_required: bool = False
    admin_token: str | None = None
    github_token: str | None = None
    github_webhook_secret: str | None = None
    github_client_id: str | None = None
    github_client_secret: str | None = None
    github_oauth_scope: str = "read:user public_repo"
    admin_github_login: str | None = None
    session_secret: str | None = None
    workspace_max_repos: int = 2
    workspace_max_sync_limit: int = 400
    workspace_min_train_runs: int = 150
    workspace_min_train_failures: int = 5
    public_base_url: str = "http://localhost:5173"
    enable_scheduler: bool = False
    scheduler_interval_s: int = 300
    predict_rate_limit_per_min: int = 30
    static_dir: Path | None = None
    skip_import_migrations: bool = False

    @classmethod
    def from_env(cls) -> Settings:
        d = cls()
        enable_mlflow = os.getenv(
            "CI_INTEL_ENABLE_MLFLOW", os.getenv("CI_ENABLE_MLFLOW", "false")
        ).lower() in ("true", "1", "yes")
        mlflow_tracking_uri = os.getenv("CI_INTEL_MLFLOW_TRACKING_URI", os.getenv("MLFLOW_TRACKING_URI"))
        mlflow_experiment_name = os.getenv(
            "CI_INTEL_MLFLOW_EXPERIMENT_NAME",
            os.getenv("MLFLOW_EXPERIMENT_NAME", d.mlflow_experiment_name),
        )
        auth_required = os.getenv("CI_INTEL_AUTH_REQUIRED", "false").lower() in ("true", "1", "yes")
        enable_scheduler = os.getenv("CI_INTEL_ENABLE_SCHEDULER", "false").lower() in ("true", "1", "yes")
        skip_import_migrations = os.getenv("CI_INTEL_SKIP_IMPORT_MIGRATE", "false").lower() in (
            "true",
            "1",
            "yes",
        )
        return cls(
            database_url=os.getenv("CI_INTEL_DATABASE_URL", d.database_url),
            models_dir=Path(os.getenv("CI_INTEL_MODELS_DIR", str(d.models_dir))),
            scenarios_dir=d.scenarios_dir,
            cors_origins=tuple(os.getenv("CI_INTEL_CORS_ORIGINS", ",".join(d.cors_origins)).split(",")),
            precision_target=float(os.getenv("CI_INTEL_PRECISION_TARGET", d.precision_target)),
            gate_margin=float(os.getenv("CI_INTEL_GATE_MARGIN", d.gate_margin)),
            brier_tolerance=float(os.getenv("CI_INTEL_BRIER_TOLERANCE", d.brier_tolerance)),
            rolling_window=int(os.getenv("CI_INTEL_ROLLING_WINDOW", d.rolling_window)),
            enable_mlflow=enable_mlflow,
            mlflow_tracking_uri=mlflow_tracking_uri,
            mlflow_experiment_name=mlflow_experiment_name,
            auth_required=auth_required,
            admin_token=os.getenv("CI_INTEL_ADMIN_TOKEN") or None,
            github_token=os.getenv("CI_INTEL_GITHUB_TOKEN") or None,
            github_webhook_secret=os.getenv("CI_INTEL_GITHUB_WEBHOOK_SECRET") or None,
            github_client_id=os.getenv("CI_INTEL_GITHUB_CLIENT_ID") or None,
            github_client_secret=os.getenv("CI_INTEL_GITHUB_CLIENT_SECRET") or None,
            github_oauth_scope=os.getenv("CI_INTEL_GITHUB_OAUTH_SCOPE", d.github_oauth_scope),
            admin_github_login=os.getenv("CI_INTEL_ADMIN_GITHUB_LOGIN") or None,
            session_secret=os.getenv("CI_INTEL_SESSION_SECRET") or None,
            workspace_max_repos=int(os.getenv("CI_INTEL_WORKSPACE_MAX_REPOS", d.workspace_max_repos)),
            workspace_max_sync_limit=int(
                os.getenv("CI_INTEL_WORKSPACE_MAX_SYNC_LIMIT", d.workspace_max_sync_limit)
            ),
            workspace_min_train_runs=int(
                os.getenv("CI_INTEL_WORKSPACE_MIN_TRAIN_RUNS", d.workspace_min_train_runs)
            ),
            workspace_min_train_failures=int(
                os.getenv("CI_INTEL_WORKSPACE_MIN_TRAIN_FAILURES", d.workspace_min_train_failures)
            ),
            public_base_url=os.getenv("CI_INTEL_PUBLIC_BASE_URL", d.public_base_url).rstrip("/"),
            enable_scheduler=enable_scheduler,
            scheduler_interval_s=int(os.getenv("CI_INTEL_SCHEDULER_INTERVAL_S", d.scheduler_interval_s)),
            predict_rate_limit_per_min=int(
                os.getenv("CI_INTEL_PREDICT_RATE_LIMIT_PER_MIN", d.predict_rate_limit_per_min)
            ),
            static_dir=Path(os.getenv("CI_INTEL_STATIC_DIR")) if os.getenv("CI_INTEL_STATIC_DIR") else None,
            skip_import_migrations=skip_import_migrations,
        )
