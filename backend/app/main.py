"""FastAPI application factory."""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import func, select

from .api import auth, drift, integrations, jobs, models, runs, sim, webhooks
from .config import Settings
from .contract import ContractViolation
from .db import Database
from .orm import RepositoryIntegration, Run
from .schemas import HealthOut, RunCounts
from .services_data import DomainError, NotFound, counts, scenario_catalog
from .services_jobs import reap_stale_jobs
from .services_models import resolve_serving_model
from .services_scheduler import scheduler_loop


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings.from_env()
    db = Database(settings.database_url, auto_migrate=not settings.skip_import_migrations)
    settings.models_dir.mkdir(parents=True, exist_ok=True)

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        reap_stale_jobs(db)
        task: asyncio.Task | None = None
        if settings.enable_scheduler:
            task = asyncio.create_task(scheduler_loop(db, settings))
        try:
            yield
        finally:
            if task is not None:
                task.cancel()

    app = FastAPI(
        title="CI/CD Intelligence Platform",
        version="0.1.0",
        description="Failure-risk prediction for CI runs.",
        lifespan=lifespan,
    )
    app.state.settings = settings
    app.state.db = db

    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(settings.cors_origins),
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.exception_handler(DomainError)
    async def _domain(_: Request, exc: DomainError) -> JSONResponse:
        return JSONResponse(status_code=409, content={"detail": str(exc)})

    @app.exception_handler(NotFound)
    async def _not_found(_: Request, exc: NotFound) -> JSONResponse:
        return JSONResponse(status_code=404, content={"detail": str(exc)})

    @app.exception_handler(ContractViolation)
    async def _contract(_: Request, exc: ContractViolation) -> JSONResponse:
        return JSONResponse(status_code=422, content={"detail": str(exc)})

    @app.get("/api/health", response_model=HealthOut, tags=["meta"])
    def health(request: Request, workspace: str | None = Query(None)) -> HealthOut:
        with app.state.db.session() as session:
            ws, _ = auth.resolve_workspace(
                session, request, settings, workspace=workspace, require_write=False
            )
            model, _ = resolve_serving_model(session, ws.id, source="github")
            if model is None:
                model, _ = resolve_serving_model(session, ws.id, source="simulator")
            has_live = (
                session.scalar(
                    select(func.count())
                    .select_from(Run)
                    .where(Run.workspace_id == ws.id, Run.source == "github")
                )
                or 0
            ) > 0
            has_sim = (
                session.scalar(
                    select(func.count())
                    .select_from(Run)
                    .where(Run.workspace_id == ws.id, Run.source == "simulator")
                )
                or 0
            ) > 0
            mode = "mixed" if (has_live and has_sim) else ("live" if has_live else "simulator")
            connected_repos = (
                session.scalar(
                    select(func.count())
                    .select_from(RepositoryIntegration)
                    .where(RepositoryIntegration.workspace_id == ws.id)
                )
                or 0
            )
            return HealthOut(
                status="ok",
                mode=mode,
                auth_required=settings.auth_required,
                connected_repos=connected_repos,
                active_model=model.version if model else None,
                active_model_source=model.source if model else None,
                active_model_threshold=model.alert_threshold if model else None,
                runs=RunCounts(**counts(session, workspace_id=ws.id)),
                scenarios=list(scenario_catalog(settings)),
            )

    for router in (
        runs.router,
        sim.router,
        models.router,
        drift.router,
        auth.router,
        jobs.router,
        integrations.router,
        webhooks.router,
    ):
        app.include_router(router, prefix="/api")

    if settings.static_dir and settings.static_dir.exists():
        static_root = settings.static_dir.resolve()
        assets_dir = static_root / "assets"
        if assets_dir.exists():
            app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

        @app.get("/{full_path:path}", include_in_schema=False)
        def serve_spa(full_path: str):
            if full_path.startswith("api/") or full_path == "api":
                raise HTTPException(status_code=404, detail="Not found")
            candidate = (static_root / full_path).resolve()
            if full_path and candidate.is_file() and candidate.is_relative_to(static_root):
                return FileResponse(candidate)
            return FileResponse(static_root / "index.html")

    return app


app = create_app()
