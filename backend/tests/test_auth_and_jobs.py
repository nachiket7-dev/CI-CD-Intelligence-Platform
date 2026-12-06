"""Tests for operator authentication, predict rate limiting, threshold persistence, and background jobs."""

from __future__ import annotations

import time

from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from app.services_jobs import get_job, submit_job


def test_operator_auth_guards_mutations_but_allows_public_reads(tmp_path) -> None:
    settings = Settings(
        database_url="sqlite://",
        models_dir=tmp_path / "models",
        auth_required=True,
        admin_token="secret-passphrase",
        predict_rate_limit_per_min=3,
    )
    with TestClient(create_app(settings)) as client:
        # Public reads succeed
        health = client.get("/api/health").json()
        assert health["auth_required"] is True
        assert client.get("/api/runs").status_code == 200
        assert client.get("/api/auth/session").json() == {
            "auth_required": True,
            "authenticated": False,
            "is_admin": False,
            "github_oauth_enabled": False,
            "user": None,
            "active_workspace": "public",
        }

        # Mutating endpoints are blocked with 401
        assert client.post("/api/simulate", json={}).status_code == 401
        assert client.post("/api/models/train", json={}).status_code == 401
        assert (
            client.post("/api/integrations/github/repos", json={"full_name": "acme/web"}).status_code == 401
        )

        # Wrong passphrase rejected
        assert client.post("/api/auth/login", json={"token": "wrong"}).status_code == 401

        # Correct passphrase logs in via cookie
        login_res = client.post("/api/auth/login", json={"token": "secret-passphrase"})
        assert login_res.status_code == 200
        assert login_res.json()["authenticated"] is True

        # Now mutations succeed
        sim_res = client.post("/api/simulate", json={"runs_per_scenario": 300, "pending": 3, "seed": 42})
        assert sim_res.status_code == 200

        repo_res = client.post(
            "/api/integrations/github/repos",
            json={"full_name": "acme/web", "alert_threshold": 0.45},
        )
        assert repo_res.status_code == 200
        assert repo_res.json()["full_name"] == "acme/web"

        # Logout restores read-only mode
        assert client.post("/api/auth/logout").json()["authenticated"] is False
        assert client.post("/api/simulate", json={}).status_code == 401


def test_predict_rate_limiter(tmp_path) -> None:
    settings = Settings(
        database_url="sqlite://",
        models_dir=tmp_path / "models",
        auth_required=False,
        predict_rate_limit_per_min=2,
    )
    with TestClient(create_app(settings)) as client:
        # 1st & 2nd pass the rate limiter (409 because no active model yet, not 429)
        assert client.post("/api/predict", json={"repo": "stable"}).status_code == 409
        assert client.post("/api/predict", json={"repo": "stable"}).status_code == 409
        # 3rd hits 429 rate limit
        assert client.post("/api/predict", json={"repo": "stable"}).status_code == 429


def test_threshold_persistence_and_background_job(client) -> None:
    client.post("/api/simulate", json={"runs_per_scenario": 1000, "pending": 4, "seed": 42})
    model = client.post("/api/models/train", json={"candidate": "hist_gb", "seed": 42}).json()
    res = client.patch(f"/api/models/{model['id']}/threshold", json={"alert_threshold": 0.42})
    assert res.status_code == 200
    assert res.json()["alert_threshold"] == 0.42

    app = client.app
    job = submit_job(
        app.state.db,
        app.state.settings,
        kind="test_job",
        payload={"x": 1},
        work_fn=lambda _db, _s: {"ok": True},
    )
    for _ in range(40):
        with app.state.db.session() as db:
            rec = get_job(db, job.id)
            if rec.status in ("succeeded", "failed"):
                break
        time.sleep(0.05)
    assert rec.status == "succeeded"
    assert rec.result_ref == {"ok": True}


def test_spa_static_serving_and_postgres_url_normalization(tmp_path) -> None:
    from app.db import normalize_database_url

    assert normalize_database_url("postgres://u:p@host/db") == "postgresql+psycopg://u:p@host/db"
    assert normalize_database_url("postgresql://u:p@host/db") == "postgresql+psycopg://u:p@host/db"

    static_dir = tmp_path / "static"
    static_dir.mkdir()
    (static_dir / "index.html").write_text("<html><body>CI Intel SPA</body></html>", encoding="utf-8")

    settings = Settings(database_url="sqlite://", models_dir=tmp_path / "models", static_dir=static_dir)
    with TestClient(create_app(settings)) as client:
        root_res = client.get("/")
        assert root_res.status_code == 200
        assert "CI Intel SPA" in root_res.text
        spa_res = client.get("/integrations")
        assert spa_res.status_code == 200
        assert "CI Intel SPA" in spa_res.text
        assert client.get("/api/health").status_code == 200


def test_db_artifact_bytes_fallback_and_strict_predict_source(tmp_path) -> None:
    from pathlib import Path

    from app.orm import ModelRecord
    from app.services_models import _BUNDLES

    settings = Settings(database_url=f"sqlite:///{tmp_path}/art.db", models_dir=tmp_path / "models")
    with TestClient(create_app(settings)) as client:
        client.post("/api/simulate", json={"runs_per_scenario": 1000, "pending": 4, "seed": 42})
        model = client.post("/api/models/train", json={"candidate": "hist_gb", "seed": 42}).json()
        client.post(f"/api/models/{model['id']}/promote")
        client.patch(f"/api/models/{model['id']}/threshold", json={"alert_threshold": 0.37})

        health = client.get("/api/health").json()
        assert health["active_model"] == model["version"]
        assert health["active_model_source"] == "simulator"
        assert health["active_model_threshold"] == 0.37

        # Explicit source="github" must NOT fall back to simulator model
        miss_src = client.post(
            "/api/predict?source=github",
            json={
                "repo": "stable",
                "workflow_name": "ci",
                "trigger_type": "push",
                "author": "dev-01",
                "files_changed": 3,
                "lines_changed": 40,
                "touches_dependencies": 0,
                "touches_ci_config": 0,
                "queue_depth_at_start": 1,
            },
        )
        assert miss_src.status_code == 409

        # Delete local .joblib artifact and clear in-memory cache -> must hydrate from DB artifact_bytes
        with client.app.state.db.session() as db:
            rec = db.get(ModelRecord, model["id"])
            assert rec is not None and rec.artifact_bytes is not None and rec.artifact_sha256 is not None
            Path(rec.artifact_path).unlink(missing_ok=True)
        _BUNDLES.clear()

        pred_res = client.post(
            "/api/predict",
            json={
                "repo": "stable",
                "workflow_name": "ci",
                "trigger_type": "push",
                "author": "dev-01",
                "files_changed": 3,
                "lines_changed": 40,
                "touches_dependencies": 0,
                "touches_ci_config": 0,
                "queue_depth_at_start": 1,
            },
        )
        assert pred_res.status_code == 200
        body = pred_res.json()
        assert body["model_version"] == model["version"]
        assert body["model_source"] == "simulator"
        assert body["alert_threshold"] == 0.37

        # If both disk file and DB bytes are missing, return clean HTTP 409 DomainError (never 500)
        with client.app.state.db.session() as db:
            rec = db.get(ModelRecord, model["id"])
            assert rec is not None
            Path(rec.artifact_path).unlink(missing_ok=True)
            rec.artifact_bytes = None
            db.commit()
        _BUNDLES.clear()

        missing_res = client.post(
            "/api/predict",
            json={
                "repo": "stable",
                "workflow_name": "ci",
                "trigger_type": "push",
                "author": "dev-01",
                "files_changed": 3,
                "lines_changed": 40,
                "touches_dependencies": 0,
                "touches_ci_config": 0,
                "queue_depth_at_start": 1,
            },
        )
        assert missing_res.status_code == 409


def test_async_wait_false_jobs_and_startup_reaper(tmp_path) -> None:
    from app.clock import utcnow
    from app.orm import BackgroundJob

    db_url = f"sqlite:///{tmp_path}/jobs.db"
    settings = Settings(database_url=db_url, models_dir=tmp_path / "models")
    with TestClient(create_app(settings)) as client:
        client.post("/api/simulate", json={"runs_per_scenario": 400, "pending": 2, "seed": 42})
        job = client.post(
            "/api/models/train?wait=false",
            json={"candidate": "hist_gb", "seed": 42},
        )
        assert job.status_code == 200
        job_data = job.json()
        assert job_data["kind"] == "model_train"
        for _ in range(300):
            polled = client.get(f"/api/jobs/{job_data['id']}").json()
            if polled["status"] in ("succeeded", "failed"):
                break
            time.sleep(0.05)
        assert polled["status"] == "succeeded", polled.get("error")
        assert polled["result_ref"]["version"].endswith("-hist_gb")

        sweep_job = client.post(
            "/api/reports/sweep?wait=false",
            json={"seeds": 1, "runs_per_scenario": 100, "candidate": "hist_gb"},
        ).json()
        assert sweep_job["kind"] == "sweep"
        for _ in range(300):
            polled_s = client.get(f"/api/jobs/{sweep_job['id']}").json()
            if polled_s["status"] in ("succeeded", "failed"):
                break
            time.sleep(0.05)
        assert polled_s["status"] == "succeeded", polled_s.get("error")

        # Seed a stale running job and restart app -> lifespan reaper must mark it failed
        with client.app.state.db.session() as db:
            stale = BackgroundJob(
                kind="ablation",
                status="running",
                payload={},
                created_at=utcnow(),
                started_at=utcnow(),
            )
            db.add(stale)
            db.commit()
            stale_id = stale.id

    with TestClient(create_app(settings)) as client2:
        reaped = client2.get(f"/api/jobs/{stale_id}").json()
        assert reaped["status"] == "failed"
        assert "restart" in reaped["error"].lower()


def test_proxy_forwarded_rate_limit_and_https_cookie(tmp_path) -> None:
    settings = Settings(
        database_url="sqlite://",
        models_dir=tmp_path / "models",
        auth_required=True,
        admin_token="top-secret",
        public_base_url="https://ci-intel.example.com",
        predict_rate_limit_per_min=1,
    )
    with TestClient(create_app(settings)) as client:
        login = client.post("/api/auth/login", json={"token": "top-secret"})
        assert login.status_code == 200
        assert "Secure" in login.headers.get("set-cookie", "")

        assert (
            client.post(
                "/api/predict", json={"repo": "stable"}, headers={"X-Forwarded-For": "1.1.1.1, 10.0.0.1"}
            ).status_code
            == 409
        )
        assert (
            client.post(
                "/api/predict", json={"repo": "stable"}, headers={"X-Forwarded-For": "1.1.1.1, 10.0.0.1"}
            ).status_code
            == 429
        )
        # Different forwarded IP gets its own bucket
        assert (
            client.post(
                "/api/predict", json={"repo": "stable"}, headers={"X-Forwarded-For": "2.2.2.2"}
            ).status_code
            == 409
        )
