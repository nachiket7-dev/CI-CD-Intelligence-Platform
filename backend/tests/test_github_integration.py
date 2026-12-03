"""Tests for GitHub Actions webhooks, diff feature extraction, alerts, and O(window) feature lookup."""

from __future__ import annotations

import hashlib
import hmac
import json

import httpx
import pandas as pd
from fastapi.testclient import TestClient

from app.config import Settings
from app.integrations.github import (
    GitHubClient,
    handle_workflow_run_webhook,
    is_ci_config_file,
    is_dependency_file,
    verify_github_signature,
)
from app.main import create_app
from app.ml.explain import top_signals
from app.ml.features import build_features
from app.orm import AlertDelivery, RepositoryIntegration, Run
from app.services_data import finished_runs_frame, recent_history_for_targets
from app.services_models import active_model, promote, train


def _sign(body: bytes, secret: str) -> str:
    return "sha256=" + hmac.new(secret.encode("utf-8"), body, hashlib.sha256).hexdigest()


def test_signature_and_file_classifiers() -> None:
    payload = b'{"action":"requested"}'
    sig = _sign(payload, "top-secret")
    assert verify_github_signature(payload, sig, "top-secret") is True
    assert verify_github_signature(payload, "sha256=deadbeef", "top-secret") is False
    assert verify_github_signature(payload, None, "top-secret") is False

    assert is_dependency_file("frontend/package.json") is True
    assert is_dependency_file("backend/requirements-dev.txt") is True
    assert is_dependency_file("src/main.py") is False

    assert is_ci_config_file(".github/workflows/ci.yml") is True
    assert is_ci_config_file(".gitlab-ci.yml") is True
    assert is_ci_config_file("README.md") is False


def test_recent_history_matches_full_frame(client) -> None:
    client.post("/api/simulate", json={"runs_per_scenario": 100, "pending": 5, "seed": 11})
    with client.app.state.db.session() as db:
        full_hist = finished_runs_frame(db, source="simulator")
        pending = db.query(Run).filter(Run.source == "simulator").order_by(Run.id.desc()).limit(3).all()
        targets = pd.DataFrame(
            [
                {
                    "repo": r.repo,
                    "workflow_name": r.workflow_name,
                    "trigger_type": r.trigger_type,
                    "author": r.author,
                    "files_changed": r.files_changed,
                    "lines_changed": r.lines_changed,
                    "touches_dependencies": r.touches_dependencies,
                    "touches_ci_config": r.touches_ci_config,
                    "queue_depth_at_start": r.queue_depth_at_start,
                    "started_at": pd.to_datetime(r.started_at),
                }
                for r in pending
            ]
        )
        bounded_hist = recent_history_for_targets(db, targets, source="simulator", window=20)
        f_full = build_features(targets, full_hist, window=20)
        f_bounded = build_features(targets, bounded_hist, window=20)
        pd.testing.assert_frame_equal(f_full, f_bounded)


def test_top_signals_handles_omitted_features(frame) -> None:
    from app.ml.pipeline import run_experiment

    exp = run_experiment(
        frame,
        seed=7,
        drop_features=["touches_dependencies", "touches_ci_config", "queue_depth_at_start"],
    )
    feats = build_features(frame.iloc[:1], frame).drop(
        columns=["touches_dependencies", "touches_ci_config", "queue_depth_at_start"]
    )
    prob, signals = top_signals(exp.model, feats, exp.reference, k=4)
    assert 0.0 <= prob <= 1.0
    assert len(signals) == 4
    assert all(s["feature"] in exp.reference for s in signals)


def test_github_webhook_lifecycle_and_alerts(tmp_path) -> None:
    settings = Settings(
        database_url="sqlite://",
        models_dir=tmp_path / "models",
        github_webhook_secret="whsec_test",
    )
    app = create_app(settings)

    def gh_handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if "/commits/" in url:
            return httpx.Response(
                200,
                json={
                    "stats": {"total": 240},
                    "files": [
                        {"filename": "package.json", "changes": 40},
                        {"filename": ".github/workflows/ci.yml", "changes": 200},
                    ],
                },
            )
        if "status=queued" in url:
            return httpx.Response(200, json={"workflow_runs": [{"id": 111}, {"id": 222}]})
        return httpx.Response(404)

    alert_posts: list[dict] = []

    def alert_handler(request: httpx.Request) -> httpx.Response:
        alert_posts.append({"url": str(request.url), "body": json.loads(request.content)})
        return httpx.Response(204)

    gh_http = httpx.Client(transport=httpx.MockTransport(gh_handler))
    alert_http = httpx.Client(transport=httpx.MockTransport(alert_handler))

    with TestClient(app) as c:
        # 1. Seed & train a github-scoped active model using realistic synthetic-free bootstrap
        with app.state.db.session() as db:
            # Populate 320 historical github runs so train() can fit and promote a github model
            from datetime import datetime, timedelta

            from app.orm import Outcome

            base = datetime(2026, 2, 1, 8, 0, 0)
            for i in range(400):
                st = base + timedelta(minutes=i * 15)
                # Non-linear interaction so HistGB beats linear LogReg cleanly through the real gate
                deps = 1 if (i % 3 == 0) else 0
                lines = 450 if (i % 2 == 0) else 25
                queue = 9 if (i % 5 == 0) else 1
                failed = (deps == 1 and lines > 200) or (queue > 6 and lines < 100)
                if i % 17 == 0:
                    failed = not failed
                run = Run(
                    source="github",
                    external_run_id=str(10000 + i),
                    run_attempt=1,
                    repo="acme/web",
                    workflow_name="ci",
                    trigger_type="pull_request",
                    author=f"dev-{i % 5}",
                    files_changed=12 if lines > 200 else 2,
                    lines_changed=lines,
                    touches_dependencies=deps,
                    touches_ci_config=0,
                    queue_depth_at_start=queue,
                    started_at=st,
                )
                db.add(run)
                db.flush()
                db.add(
                    Outcome(
                        run_id=run.id,
                        failed=failed,
                        duration_s=180.0,
                        finished_at=st + timedelta(minutes=3),
                        recorded_at=st + timedelta(minutes=3),
                    )
                )
            db.add(
                RepositoryIntegration(
                    provider="github",
                    full_name="acme/web",
                    enabled=True,
                    alert_threshold=0.05,
                    slack_webhook_url="https://hooks.slack.test/services/T/B/X",
                    created_at=base,
                )
            )
            db.commit()
            rec = train(db, settings, "hist_gb", seed=42, source="github")
            if rec.status == "candidate":
                promote(db, rec)
            assert active_model(db, source="github") is not None

        # 2. Verify unsigned webhook is rejected with 401
        bad_res = c.post("/api/webhooks/github", json={"action": "requested"})
        assert bad_res.status_code == 401

        # 3. Process in_progress webhook -> creates run, scores it, dispatches alert
        in_progress_payload = {
            "action": "in_progress",
            "repository": {"full_name": "acme/web"},
            "workflow_run": {
                "id": 999001,
                "run_attempt": 1,
                "name": "ci",
                "event": "pull_request",
                "head_sha": "abcdef123456",
                "head_branch": "feat/auth",
                "html_url": "https://github.com/acme/web/actions/runs/999001",
                "run_started_at": "2026-03-01T10:00:00Z",
                "actor": {"login": "dev-0"},
            },
        }
        with app.state.db.session() as db:
            res = handle_workflow_run_webhook(
                db,
                settings,
                in_progress_payload,
                gh_client=GitHubClient(http_client=gh_http),
                alert_http_client=alert_http,
            )
            assert res["status"] == "processed"
            assert res["created"] is True
            assert res["scored"] is True
            assert res["alerts_sent"] == 1
            run_id = res["run_id"]
            assert db.query(AlertDelivery).filter(AlertDelivery.run_id == run_id).count() == 1
            assert len(alert_posts) == 1

            # 4. Duplicate delivery is idempotent
            dup = handle_workflow_run_webhook(
                db,
                settings,
                in_progress_payload,
                gh_client=GitHubClient(http_client=gh_http),
                alert_http_client=alert_http,
            )
            assert dup["created"] is False
            assert dup["scored"] is False

            # 5. Completed webhook records outcome
            completed_payload = {
                **in_progress_payload,
                "action": "completed",
                "workflow_run": {
                    **in_progress_payload["workflow_run"],
                    "conclusion": "failure",
                    "updated_at": "2026-03-01T10:04:30Z",
                },
            }
            done = handle_workflow_run_webhook(
                db,
                settings,
                completed_payload,
                gh_client=GitHubClient(http_client=gh_http),
            )
            assert done["outcome_recorded"] is True
            assert done["failed"] is True
