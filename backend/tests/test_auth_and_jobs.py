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
