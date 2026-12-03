"""Optional background scheduler for periodic GitHub sync and drift-triggered retraining."""

from __future__ import annotations

import asyncio
import logging

from sqlalchemy import select

from .config import Settings
from .db import Database
from .integrations.github import sync_repository_runs
from .orm import RepositoryIntegration
from .services_drift import compute_drift
from .services_models import promote, train

logger = logging.getLogger(__name__)


def run_scheduler_tick(database: Database, settings: Settings) -> None:
    """Sync enabled GitHub repos, evaluate drift, and trigger gated retrain if shifted."""
    with database.session() as db:
        repos = list(
            db.scalars(select(RepositoryIntegration).where(RepositoryIntegration.enabled.is_(True))).all()
        )
        for repo in repos:
            try:
                sync_repository_runs(db, settings, repo, limit=100)
            except Exception as exc:
                logger.warning("Scheduled sync failed for %s: %s", repo.full_name, exc)

        try:
            drift = compute_drift(db, recent_runs=100, source="github")
        except Exception:
            return

        if drift.overall_status == "shifted":
            try:
                record = train(db, settings, candidate="hist_gb", seed=42, source="github")
                if record.status == "candidate":
                    promote(db, record)
                    logger.info("Drift-triggered retrain promoted %s", record.version)
                else:
                    logger.info("Drift-triggered retrain rejected by gate: %s", record.gate.get("reason"))
            except Exception as exc:
                logger.warning("Drift-triggered retrain failed: %s", exc)


async def scheduler_loop(database: Database, settings: Settings) -> None:
    interval = max(30, settings.scheduler_interval_s)
    while True:
        await asyncio.sleep(interval)
        await asyncio.to_thread(run_scheduler_tick, database, settings)
