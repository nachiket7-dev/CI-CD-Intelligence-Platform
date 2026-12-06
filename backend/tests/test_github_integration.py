"""Tests for GitHub Actions webhooks, diff feature extraction, alerts, and O(window) feature lookup."""

from __future__ import annotations

import hashlib
import hmac
import json

import httpx
import pandas as pd
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.config import Settings
from app.contract import PRE_RUN_COLUMNS
from app.integrations.alerts import dispatch_alerts_for_prediction
from app.integrations.github import (
    GitHubClient,
    handle_workflow_run_webhook,
    is_ci_config_file,
    is_dependency_file,
    normalize_workflow_name,
    sync_repository_runs,
    verify_github_signature,
)
from app.main import create_app
from app.ml.explain import top_signals
from app.ml.features import build_features
from app.orm import AlertDelivery, Prediction, RepositoryIntegration, Run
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
                    **{c: getattr(r, c) for c in PRE_RUN_COLUMNS if c != "started_at"},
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


def test_bot_filtering_normalization_pr_diff_and_causal_queue_depth(tmp_path) -> None:
    from datetime import datetime

    settings = Settings(database_url="sqlite://", models_dir=tmp_path / "models")
    app = create_app(settings)

    def gh_handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if "/actions/runs" in url:
            return httpx.Response(
                200,
                json={
                    "workflow_runs": [
                        {
                            "id": 1,
                            "workflow_id": 10,
                            "name": "Issue Manager",
                            "event": "issue_comment",
                            "status": "completed",
                            "conclusion": "success",
                            "run_started_at": "2026-03-01T10:00:00Z",
                            "updated_at": "2026-03-01T10:01:00Z",
                            "head_sha": "sha1",
                            "head_branch": "main",
                            "actor": {"login": "github-actions[bot]"},
                        },
                        {
                            "id": 2,
                            "workflow_id": 20,
                            "name": "CI Tests #456",
                            "event": "pull_request",
                            "status": "completed",
                            "conclusion": "success",
                            "run_started_at": "2026-03-01T10:00:00Z",
                            "updated_at": "2026-03-01T10:10:00Z",
                            "head_sha": "sha2",
                            "head_branch": "feat/tests",
                            "pull_requests": [{"number": 456}],
                            "actor": {"login": "alice"},
                        },
                        {
                            "id": 3,
                            "workflow_id": 20,
                            "name": "CI Tests #457",
                            "event": "push",
                            "status": "completed",
                            "conclusion": "failure",
                            "run_started_at": "2026-03-01T10:05:00Z",
                            "updated_at": "2026-03-01T10:08:00Z",
                            "head_sha": "sha3",
                            "head_branch": "main",
                            "actor": {"login": "dependabot[bot]"},
                        },
                    ]
                },
            )
        if "/pulls/456/files" in url:
            return httpx.Response(
                200,
                json=[
                    {"filename": "tests/test_core.py", "changes": 24},
                    {"filename": "README.md", "changes": 4},
                ],
            )
        if "/commits/sha3" in url:
            return httpx.Response(
                200,
                json={
                    "stats": {"total": 10},
                    "files": [{"filename": "docs/guide.md", "changes": 10}],
                },
            )
        return httpx.Response(404)

    gh_http = httpx.Client(transport=httpx.MockTransport(gh_handler))
    with TestClient(app):
        with app.state.db.session() as db:
            assert normalize_workflow_name("CI Tests #456") == "CI Tests"
            assert normalize_workflow_name("Deploy (#PR)") == "Deploy"

            repo = RepositoryIntegration(
                provider="github",
                full_name="acme/core",
                enabled=True,
                created_at=datetime(2026, 3, 1, 9, 0, 0),
            )
            db.add(repo)
            db.commit()

            summary = sync_repository_runs(
                db, settings, repo, limit=50, gh_client=GitHubClient(http_client=gh_http)
            )
            assert summary["synced"] == 2
            assert summary["skipped"] == 1

            runs = list(db.scalars(select(Run).where(Run.repo == "acme/core").order_by(Run.started_at)).all())
            assert len(runs) == 2
            r2, r3 = runs
            assert r2.workflow_name == "CI Tests"
            assert r2.workflow_id == "20"
            assert r2.touches_tests == 1
            assert r2.docs_only == 0
            assert r2.is_default_branch == 0
            assert r2.queue_depth_at_start == 0

            # r3 started while r2 was still running -> causal queue_depth_at_start == 1
            assert r3.workflow_name == "CI Tests"
            assert r3.docs_only == 1
            assert r3.is_default_branch == 1
            assert r3.queue_depth_at_start == 1

            # Cancelled webhook resolves an existing pending run cleanly instead of leaving it orphaned
            pending_run = Run(
                source="github",
                external_run_id="777",
                run_attempt=1,
                repo="acme/core",
                workflow_name="CI Tests",
                trigger_type="pull_request",
                author="alice",
                files_changed=1,
                lines_changed=5,
                touches_dependencies=0,
                touches_ci_config=0,
                queue_depth_at_start=0,
                started_at=datetime(2026, 3, 1, 11, 0, 0),
            )
            db.add(pending_run)
            db.commit()
            res = handle_workflow_run_webhook(
                db,
                settings,
                {
                    "action": "completed",
                    "repository": {"full_name": "acme/core"},
                    "workflow_run": {
                        "id": 777,
                        "run_attempt": 1,
                        "name": "CI Tests",
                        "event": "pull_request",
                        "conclusion": "cancelled",
                        "updated_at": "2026-03-01T11:02:00Z",
                    },
                },
                gh_client=GitHubClient(http_client=gh_http),
            )
            assert res["outcome_recorded"] is True
            assert res["failed"] is False


def test_sticky_pr_comment_patches_existing_marker(tmp_path) -> None:
    from datetime import datetime

    from app.orm import ModelRecord

    settings = Settings(
        database_url="sqlite://",
        models_dir=tmp_path / "models",
        github_token="ghp_test",
    )
    app = create_app(settings)
    calls: list[tuple[str, str, dict | None]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content) if request.content else None
        calls.append((request.method, str(request.url), body))
        if request.method == "GET" and "/issues/42/comments" in str(request.url):
            return httpx.Response(
                200,
                json=[
                    {"id": 100, "body": "unrelated comment"},
                    {"id": 555, "body": "<!-- ci-intel-risk -->\nold risk"},
                ],
            )
        if request.method == "PATCH" and "/issues/comments/555" in str(request.url):
            return httpx.Response(200, json={"id": 555})
        return httpx.Response(404)

    http = httpx.Client(transport=httpx.MockTransport(handler))
    with TestClient(app):
        with app.state.db.session() as db:
            now = datetime(2026, 3, 1, 10, 0, 0)
            repo = RepositoryIntegration(
                provider="github",
                full_name="acme/web",
                enabled=True,
                alert_threshold=0.4,
                post_pr_comment=True,
                created_at=now,
            )
            model = ModelRecord(
                version="v001-hist_gb",
                source="github",
                algo="hist_gb",
                seed=1,
                status="active",
                alert_threshold=0.4,
                created_at=now,
                n_train=10,
                n_val=5,
                n_test=5,
                metrics={},
                report={},
                importances={},
                reference={},
                gate={"passed": True},
                artifact_path="unused.joblib",
            )
            run = Run(
                source="github",
                external_run_id="9001",
                run_attempt=1,
                repo="acme/web",
                workflow_name="ci",
                trigger_type="pull_request",
                author="alice",
                files_changed=2,
                lines_changed=20,
                touches_dependencies=0,
                touches_ci_config=0,
                queue_depth_at_start=1,
                started_at=now,
            )
            db.add_all([repo, model, run])
            db.flush()
            pred = Prediction(
                run_id=run.id,
                model_id=model.id,
                probability=0.75,
                features={},
                signals=[],
                predicted_at=now,
            )
            db.add(pred)
            db.commit()
            db.refresh(pred)

            deliveries = dispatch_alerts_for_prediction(
                db, settings, run, pred, pr_number=42, http_client=http
            )
            assert len(deliveries) == 1
            assert deliveries[0].status == "sent"
            assert any(m == "PATCH" and "/issues/comments/555" in u for m, u, _ in calls)
            assert not any(m == "POST" for m, _, _ in calls)


def test_reingest_github_resync_features_refreshes_existing_runs_and_caches_sha(
    tmp_path, monkeypatch
) -> None:
    import argparse
    from datetime import datetime

    from app.cli import reingest_github_cli
    from app.orm import Outcome

    db_url = f"sqlite:///{tmp_path}/reingest.db"
    monkeypatch.setenv("CI_INTEL_DATABASE_URL", db_url)
    monkeypatch.setenv("CI_INTEL_MODELS_DIR", str(tmp_path / "models"))
    settings = Settings(database_url=db_url, models_dir=tmp_path / "models")
    app = create_app(settings)

    commit_fetches: list[str] = []
    pr_fetches: list[str] = []

    def gh_handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if "/actions/runs" in url:
            return httpx.Response(
                200,
                json={
                    "workflow_runs": [
                        {
                            "id": 201,
                            "workflow_id": 77,
                            "name": "CI Tests #101",
                            "event": "pull_request",
                            "status": "completed",
                            "conclusion": "success",
                            "run_started_at": "2026-03-01T10:00:00Z",
                            "updated_at": "2026-03-01T10:08:00Z",
                            "head_sha": "shared_sha_1",
                            "head_branch": "main",
                            "pull_requests": [{"number": 101}],
                            "actor": {"login": "alice"},
                        },
                        {
                            "id": 202,
                            "workflow_id": 88,
                            "name": "Lint #102",
                            "event": "push",
                            "status": "completed",
                            "conclusion": "success",
                            "run_started_at": "2026-03-01T10:02:00Z",
                            "updated_at": "2026-03-01T10:05:00Z",
                            "head_sha": "shared_sha_2",
                            "head_branch": "main",
                            "actor": {"login": "bob"},
                        },
                        {
                            "id": 203,
                            "workflow_id": 89,
                            "name": "Docs #102",
                            "event": "push",
                            "status": "completed",
                            "conclusion": "success",
                            "run_started_at": "2026-03-01T10:03:00Z",
                            "updated_at": "2026-03-01T10:06:00Z",
                            "head_sha": "shared_sha_2",
                            "head_branch": "feature/docs",
                            "actor": {"login": "bob"},
                        },
                    ]
                },
            )
        if "/pulls/101/files" in url:
            pr_fetches.append(url)
            return httpx.Response(
                200,
                json=[{"filename": "tests/test_api.py", "changes": 18}],
            )
        if "/commits/shared_sha_2" in url:
            commit_fetches.append(url)
            return httpx.Response(
                200,
                json={
                    "stats": {"total": 12},
                    "files": [{"filename": "docs/index.md", "changes": 12}],
                },
            )
        return httpx.Response(404)

    gh_http = httpx.Client(transport=httpx.MockTransport(gh_handler))

    with TestClient(app):
        with app.state.db.session() as db:
            repo = RepositoryIntegration(
                provider="github",
                full_name="acme/web",
                enabled=True,
                created_at=datetime(2026, 3, 1, 9, 0, 0),
            )
            db.add(repo)
            # Pre-existing legacy GitHub runs missing workflow_id, normalized name, branch/diff flags
            for ext_id, wf_name, branch, st, fin in (
                (
                    "201",
                    "CI Tests #101",
                    "main",
                    datetime(2026, 3, 1, 10, 0, 0),
                    datetime(2026, 3, 1, 10, 8, 0),
                ),
                (
                    "202",
                    "Lint #102",
                    "main",
                    datetime(2026, 3, 1, 10, 2, 0),
                    datetime(2026, 3, 1, 10, 5, 0),
                ),
                (
                    "203",
                    "Docs #102",
                    "feature/docs",
                    datetime(2026, 3, 1, 10, 3, 0),
                    datetime(2026, 3, 1, 10, 6, 0),
                ),
            ):
                r = Run(
                    source="github",
                    external_run_id=ext_id,
                    run_attempt=1,
                    repo="acme/web",
                    workflow_id=None,
                    workflow_name=wf_name,
                    branch=branch,
                    trigger_type="push",
                    author="alice",
                    files_changed=1,
                    lines_changed=0,
                    touches_dependencies=0,
                    touches_ci_config=0,
                    queue_depth_at_start=0,
                    is_default_branch=0,
                    touches_tests=0,
                    docs_only=0,
                    started_at=st,
                )
                db.add(r)
                db.flush()
                db.add(
                    Outcome(
                        run_id=r.id,
                        failed=False,
                        duration_s=(fin - st).total_seconds(),
                        finished_at=fin,
                        recorded_at=fin,
                    )
                )
            # Bot run to test --clean-bots together with --resync-features
            bot_run = Run(
                source="github",
                external_run_id="999",
                run_attempt=1,
                repo="acme/web",
                workflow_name="Issue Manager",
                trigger_type="issue_comment",
                author="github-actions[bot]",
                files_changed=1,
                lines_changed=0,
                touches_dependencies=0,
                touches_ci_config=0,
                queue_depth_at_start=0,
                started_at=datetime(2026, 3, 1, 9, 30, 0),
            )
            db.add(bot_run)
            db.commit()

    orig_init = GitHubClient.__init__

    def _patched_init(self, token=None, http_client=None):
        orig_init(self, token=token, http_client=http_client or gh_http)

    monkeypatch.setattr(GitHubClient, "__init__", _patched_init)

    reingest_github_cli(
        argparse.Namespace(
            clean_bots=True,
            resync_features=True,
            limit=50,
            train=False,
            candidate="hist_gb",
            seed=42,
        )
    )

    assert len(pr_fetches) == 1
    # shared_sha_2 appears on both run 202 and 203 -> fetched only once via GitHubClient cache
    assert len(commit_fetches) == 1

    with app.state.db.session() as db:
        runs = list(db.scalars(select(Run).where(Run.repo == "acme/web").order_by(Run.started_at)).all())
        assert [r.external_run_id for r in runs] == ["201", "202", "203"]
        r201, r202, r203 = runs
        assert r201.workflow_id == "77"
        assert r201.workflow_name == "CI Tests"
        assert r201.is_default_branch == 1
        assert r201.touches_tests == 1
        assert r201.docs_only == 0
        assert r201.queue_depth_at_start == 0

        assert r202.workflow_id == "88"
        assert r202.workflow_name == "Lint"
        assert r202.is_default_branch == 1
        assert r202.docs_only == 1
        assert r202.queue_depth_at_start == 1  # overlaps r201

        assert r203.workflow_id == "89"
        assert r203.workflow_name == "Docs"
        assert r203.is_default_branch == 0
        assert r203.docs_only == 1
        assert r203.queue_depth_at_start == 2  # overlaps r201 and r202
