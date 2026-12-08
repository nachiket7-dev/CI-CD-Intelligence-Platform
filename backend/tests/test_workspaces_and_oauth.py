"""Tests for Checkpoint 2: GitHub OAuth login, isolated workspaces, model routing, and quotas."""

from __future__ import annotations

import hashlib
import hmac
import json
from datetime import datetime, timedelta
from urllib.parse import parse_qs, urlparse

import httpx
from fastapi.testclient import TestClient
from sqlalchemy import select, text

from app.config import Settings
from app.main import create_app
from app.orm import BackgroundJob, Outcome, Run, Workspace


def _sign(body: bytes, secret: str) -> str:
    return "sha256=" + hmac.new(secret.encode("utf-8"), body, hashlib.sha256).hexdigest()


def _oauth_transport(users_by_code: dict[str, dict], repos_by_token: dict[str, list] | None = None):
    repos_by_token = repos_by_token or {}

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if url == "https://github.com/login/oauth/access_token":
            body = parse_qs(request.content.decode("utf-8"))
            code = body.get("code", [""])[0]
            if code not in users_by_code:
                return httpx.Response(400, json={"error": "bad_verification_code"})
            return httpx.Response(200, json={"access_token": f"gho_{code}", "token_type": "bearer"})
        if url == "https://api.github.com/user":
            auth = request.headers.get("Authorization", "")
            token = auth.removeprefix("Bearer ").strip()
            code = token.removeprefix("gho_")
            if code not in users_by_code:
                return httpx.Response(401, json={"message": "Bad credentials"})
            return httpx.Response(200, json=users_by_code[code])
        if url.startswith("https://api.github.com/user/repos"):
            auth = request.headers.get("Authorization", "")
            token = auth.removeprefix("Bearer ").strip()
            return httpx.Response(200, json=repos_by_token.get(token, []))
        return httpx.Response(404)

    return httpx.MockTransport(handler)


def _login_oauth(client: TestClient, code: str, next_path: str = "/monitor?tab=integrations") -> None:
    login_res = client.get(f"/api/auth/github/login?next={next_path}", follow_redirects=False)
    assert login_res.status_code == 302
    loc = urlparse(login_res.headers["location"])
    assert loc.netloc == "github.com"
    state = parse_qs(loc.query)["state"][0]

    cb_res = client.get(
        f"/api/auth/github/callback?code={code}&state={state}",
        follow_redirects=False,
    )
    assert cb_res.status_code == 302


def _seed_github_runs(
    db,
    *,
    workspace_id: int,
    repo: str,
    count: int,
    always_fail: bool | None = None,
    id_offset: int = 1000,
) -> None:
    base = datetime(2026, 2, 1, 8, 0, 0)
    for i in range(count):
        st = base + timedelta(minutes=i * 15)
        deps = 1 if (i % 3 == 0) else 0
        lines = 450 if (i % 2 == 0) else 25
        queue = 9 if (i % 5 == 0) else 1
        if always_fail is None:
            failed = (deps == 1 and lines > 200) or (queue > 6 and lines < 100)
            if i % 17 == 0:
                failed = not failed
        else:
            failed = always_fail
        run = Run(
            workspace_id=workspace_id,
            source="github",
            external_run_id=str(id_offset + i),
            run_attempt=1,
            repo=repo,
            workflow_name="ci",
            trigger_type="pull_request",
            author="dev-0",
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
                duration_s=120.0,
                finished_at=st + timedelta(minutes=2),
                recorded_at=st + timedelta(minutes=2),
            )
        )
    db.commit()


def test_github_oauth_login_callback_encrypted_session_and_available_repos(tmp_path) -> None:
    settings = Settings(
        database_url="sqlite://",
        models_dir=tmp_path / "models",
        auth_required=True,
        admin_token="adm",
        session_secret="super-secret-session-key",
        github_client_id="cid_123",
        github_client_secret="csec_456",
        admin_github_login="boss-admin",
    )
    app = create_app(settings)
    app.state.oauth_http_client = httpx.Client(
        transport=_oauth_transport(
            {
                "code_alice": {
                    "id": 101,
                    "login": "alice",
                    "avatar_url": "https://avatars.example/101.png",
                },
                "code_boss": {
                    "id": 999,
                    "login": "boss-admin",
                    "avatar_url": "https://avatars.example/999.png",
                },
            },
            repos_by_token={
                "gho_code_alice": [
                    {
                        "full_name": "alice/api",
                        "private": False,
                        "default_branch": "main",
                        "html_url": "https://github.com/alice/api",
                        "updated_at": "2026-03-01T10:00:00Z",
                    }
                ]
            },
        )
    )

    with TestClient(app) as client:
        # Unauthenticated cannot access available repos
        assert client.get("/api/integrations/github/available").status_code == 401

        # Open redirect prevented
        r_evil = client.get("/api/auth/github/login?next=//evil.example", follow_redirects=False)
        assert r_evil.status_code == 302
        state_evil = parse_qs(urlparse(r_evil.headers["location"]).query)["state"][0]

        # Wrong state rejected
        assert client.get("/api/auth/github/callback?code=code_alice&state=bad").status_code == 400

        # Valid callback sets encrypted session & redirects to safe /monitor?tab=integrations
        cb = client.get(
            f"/api/auth/github/callback?code=code_alice&state={state_evil}", follow_redirects=False
        )
        assert cb.status_code == 302
        assert cb.headers["location"] == "/monitor?tab=integrations"

        sess = client.get("/api/auth/session").json()
        assert sess["authenticated"] is True
        assert sess["is_admin"] is False
        assert sess["github_oauth_enabled"] is True
        assert sess["user"]["login"] == "alice"
        assert sess["user"]["workspace_slug"] == "gh-101"
        assert sess["active_workspace"] == "gh-101"

        # Token is NOT stored in Postgres/SQLite
        with app.state.db.session() as db:
            ws = db.scalar(select(Workspace).where(Workspace.slug == "gh-101"))
            assert ws is not None and ws.webhook_secret
            dump_row = db.execute(text("SELECT * FROM workspaces WHERE slug = 'gh-101'")).mappings().one()
            assert "gho_code_alice" not in json.dumps(dict(dump_row), default=str)

        # Available repos uses session gh_token
        avail = client.get("/api/integrations/github/available")
        assert avail.status_code == 200
        assert avail.json()[0]["full_name"] == "alice/api"

        # Regular user cannot mutate public showcase
        assert client.post("/api/simulate", json={}).status_code == 403

        # Admin GitHub login gets is_admin=True
        client.post("/api/auth/logout")
        _login_oauth(client, "code_boss")
        boss_sess = client.get("/api/auth/session").json()
        assert boss_sess["is_admin"] is True
        assert client.post("/api/simulate", json={"runs_per_scenario": 100, "pending": 1}).status_code == 200


def test_cross_tenant_isolation_and_same_repo_multi_workspace(tmp_path) -> None:
    settings = Settings(
        database_url="sqlite://",
        models_dir=tmp_path / "models",
        auth_required=True,
        admin_token="adm",
        session_secret="sec",
        github_client_id="cid",
        github_client_secret="csec",
    )
    app = create_app(settings)
    app.state.oauth_http_client = httpx.Client(
        transport=_oauth_transport(
            {
                "c1": {"id": 101, "login": "alice"},
                "c2": {"id": 202, "login": "bob"},
            }
        )
    )

    with TestClient(app) as alice, TestClient(app) as bob, TestClient(app) as anon:
        assert anon.get("/api/runs?workspace=mine").status_code == 401
        assert anon.get("/api/runs?workspace=gh-101").status_code == 401

        _login_oauth(alice, "c1")
        _login_oauth(bob, "c2")

        # Both connect the SAME OSS repo without unique constraint collisions
        r_a = alice.post(
            "/api/integrations/github/repos?workspace=mine",
            json={"full_name": "tiangolo/fastapi"},
        )
        r_b = bob.post(
            "/api/integrations/github/repos?workspace=mine",
            json={"full_name": "tiangolo/fastapi"},
        )
        assert r_a.status_code == 200
        assert r_b.status_code == 200
        repo_a_id = r_a.json()["id"]
        repo_b_id = r_b.json()["id"]

        # Seed a run & job in Bob's workspace
        with app.state.db.session() as db:
            ws_b = db.scalar(select(Workspace).where(Workspace.slug == "gh-202"))
            assert ws_b is not None
            _seed_github_runs(db, workspace_id=ws_b.id, repo="tiangolo/fastapi", count=3, id_offset=5000)
            bob_run_id = db.scalar(select(Run.id).where(Run.workspace_id == ws_b.id))
            bob_job = BackgroundJob(
                workspace_id=ws_b.id,
                kind="github_sync",
                status="succeeded",
                payload={},
                created_at=datetime(2026, 2, 1, 8, 0, 0),
            )
            db.add(bob_job)
            db.commit()
            bob_job_id = bob_job.id

        # Alice cannot access Bob's workspace directly or his resource IDs via ?workspace=mine
        assert alice.get("/api/runs?workspace=gh-202").status_code == 403
        assert alice.get(f"/api/runs/{bob_run_id}?workspace=mine").status_code == 404
        assert alice.delete(f"/api/integrations/github/repos/{repo_b_id}?workspace=mine").status_code == 404
        assert alice.get(f"/api/jobs/{bob_job_id}?workspace=mine").status_code == 404

        # Alice sees 0 runs; Bob sees 3 runs; Public sees 0 runs
        assert alice.get("/api/runs?workspace=mine").json()["counts"]["total"] == 0
        assert bob.get("/api/runs?workspace=mine").json()["counts"]["total"] == 3
        assert anon.get("/api/runs?workspace=public").json()["counts"]["total"] == 0
        assert len(alice.get("/api/integrations/github/repos?workspace=mine").json()) == 1
        assert alice.get("/api/integrations/github/repos?workspace=mine").json()[0]["id"] == repo_a_id


def test_shared_vs_custom_model_routing_and_causal_history_isolation(tmp_path) -> None:
    settings = Settings(
        database_url="sqlite://",
        models_dir=tmp_path / "models",
        auth_required=True,
        admin_token="adm",
        session_secret="sec",
        github_client_id="cid",
        github_client_secret="csec",
        workspace_min_train_runs=150,
    )
    app = create_app(settings)
    app.state.oauth_http_client = httpx.Client(
        transport=_oauth_transport(
            {
                "c1": {"id": 101, "login": "alice"},
                "c2": {"id": 202, "login": "bob"},
            }
        )
    )

    with TestClient(app) as admin_client, TestClient(app) as alice, TestClient(app) as bob:
        # 1. Train & promote Shared Global Platform Model in public workspace
        with app.state.db.session() as db:
            _seed_github_runs(db, workspace_id=1, repo="org/shared", count=360, id_offset=100)

        admin_headers = {"Authorization": "Bearer adm"}
        pub_model = admin_client.post(
            "/api/models/train",
            json={"candidate": "hist_gb", "seed": 42, "source": "github"},
            headers=admin_headers,
        ).json()
        assert pub_model["status"] == "candidate", pub_model["gate"]["reason"]
        promote_res = admin_client.post(f"/api/models/{pub_model['id']}/promote", headers=admin_headers)
        assert promote_res.status_code == 200

        # 2. Alice & Bob sign in; Alice has passing history, Bob has failing history on same repo name
        _login_oauth(alice, "c1")
        _login_oauth(bob, "c2")

        with app.state.db.session() as db:
            ws_a = db.scalar(select(Workspace).where(Workspace.slug == "gh-101"))
            ws_b = db.scalar(select(Workspace).where(Workspace.slug == "gh-202"))
            assert ws_a is not None and ws_b is not None
            _seed_github_runs(
                db, workspace_id=ws_a.id, repo="org/app", count=15, always_fail=False, id_offset=2000
            )
            _seed_github_runs(
                db, workspace_id=ws_b.id, repo="org/app", count=160, always_fail=False, id_offset=3000
            )
            # Make Bob's dataset have clean non-linear failure signal (and recent failing streak)
            bob_runs = list(
                db.scalars(
                    select(Run).where(Run.workspace_id == ws_b.id).order_by(Run.started_at.asc())
                ).all()
            )
            for idx, r in enumerate(bob_runs):
                if idx >= len(bob_runs) - 6:
                    r.touches_dependencies = 1
                    r.lines_changed = 450
                    r.outcome.failed = True
                else:
                    r.outcome.failed = (r.touches_dependencies == 1 and r.lines_changed > 200) or (
                        r.queue_depth_at_start > 6 and r.lines_changed < 100
                    )
            db.commit()

        payload = {
            "repo": "org/app",
            "workflow_name": "ci",
            "trigger_type": "pull_request",
            "author": "dev-0",
            "files_changed": 3,
            "lines_changed": 40,
            "touches_dependencies": 0,
            "touches_ci_config": 0,
            "queue_depth_at_start": 1,
        }
        pred_a = alice.post("/api/predict?workspace=mine", json=payload).json()
        pred_b = bob.post("/api/predict?workspace=mine", json=payload).json()

        # Both score with Shared Global Model, but causal history is strictly workspace-isolated
        assert pred_a["model_version"] == pub_model["version"]
        assert pred_a["model_scope"] == "shared"
        assert pred_b["model_version"] == pub_model["version"]
        assert pred_b["model_scope"] == "shared"
        assert pred_a["features"]["workflow_fail_rate_recent"] < 0.2
        assert pred_b["features"]["workflow_fail_rate_recent"] > 0.35
        assert (
            pred_b["features"]["workflow_fail_rate_recent"]
            > pred_a["features"]["workflow_fail_rate_recent"] + 0.2
        )
        assert pred_b["features"]["workflow_failure_streak"] >= 5

        # 3. Alice cannot train custom model with < 150 runs; Bob (160 runs) CAN train & promote custom model
        assert (
            alice.post(
                "/api/models/train?workspace=mine",
                json={"candidate": "hist_gb", "seed": 42, "source": "github"},
            ).status_code
            == 409
        )
        bob_model = bob.post(
            "/api/models/train?workspace=mine",
            json={"candidate": "hist_gb", "seed": 42, "source": "github"},
        ).json()
        assert bob_model["status"] == "candidate", bob_model["gate"]["reason"]
        assert bob.post(f"/api/models/{bob_model['id']}/promote?workspace=mine").status_code == 200

        # Workspace switched to custom automatically; Shared Global Model in public remains untouched!
        ws_b_info = bob.get("/api/workspaces/current?workspace=mine").json()
        assert ws_b_info["model_mode"] == "custom"
        assert ws_b_info["custom_model_version"] == bob_model["version"]
        assert ws_b_info["shared_model_version"] == pub_model["version"]
        assert ws_b_info["finished_github_runs"] == 160
        assert ws_b_info["failed_github_runs"] >= 5
        assert ws_b_info["min_custom_failures"] == 5

        pred_b_custom = bob.post("/api/predict?workspace=mine", json=payload).json()
        assert pred_b_custom["model_version"] == bob_model["version"]
        assert pred_b_custom["model_scope"] == "custom"

        # Toggling back to shared restores Shared Global Model routing
        bob.patch("/api/workspaces/current?workspace=mine", json={"model_mode": "shared"})
        pred_b_shared = bob.post("/api/predict?workspace=mine", json=payload).json()
        assert pred_b_shared["model_version"] == pub_model["version"]
        assert pred_b_shared["model_scope"] == "shared"


def test_workspace_webhook_signature_and_non_admin_quotas(tmp_path) -> None:
    settings = Settings(
        database_url="sqlite://",
        models_dir=tmp_path / "models",
        auth_required=True,
        admin_token="adm",
        session_secret="sec",
        github_client_id="cid",
        github_client_secret="csec",
        workspace_max_repos=2,
        workspace_max_sync_limit=50,
    )
    app = create_app(settings)
    app.state.oauth_http_client = httpx.Client(
        transport=_oauth_transport({"c1": {"id": 101, "login": "alice"}})
    )

    with TestClient(app) as alice, TestClient(app) as anon:
        _login_oauth(alice, "c1")

        # Quota: max_repos = 2
        r1 = alice.post("/api/integrations/github/repos?workspace=mine", json={"full_name": "a/one"})
        assert r1.status_code == 200
        r2 = alice.post("/api/integrations/github/repos?workspace=mine", json={"full_name": "a/two"})
        assert r2.status_code == 200
        r3 = alice.post("/api/integrations/github/repos?workspace=mine", json={"full_name": "a/three"})
        assert r3.status_code == 409
        assert "limit" in r3.json()["detail"].lower()

        # Quota: sync limit capped to workspace_max_sync_limit
        repo_id = alice.get("/api/integrations/github/repos?workspace=mine").json()[0]["id"]
        job_res = alice.post(
            f"/api/integrations/github/repos/{repo_id}/sync?workspace=mine&limit=400&wait=false"
        )
        assert job_res.status_code == 200
        assert job_res.json()["payload"]["limit"] == 50

        # Per-workspace webhook verification & isolation
        ws_info = alice.get("/api/workspaces/current?workspace=mine").json()
        secret = ws_info["webhook_secret"]
        assert secret

        assert anon.post("/api/webhooks/github/unknown-ws", json={}).status_code == 404
        assert anon.post("/api/webhooks/github/gh-101", json={"action": "ping"}).status_code == 401

        wh_body = json.dumps(
            {
                "action": "completed",
                "repository": {"full_name": "a/one"},
                "workflow_run": {
                    "id": 88801,
                    "run_attempt": 1,
                    "name": "ci",
                    "event": "push",
                    "conclusion": "success",
                    "run_started_at": "2026-03-01T10:00:00Z",
                    "updated_at": "2026-03-01T10:02:00Z",
                    "actor": {"login": "alice"},
                },
            }
        ).encode("utf-8")
        res = anon.post(
            "/api/webhooks/github/gh-101",
            content=wh_body,
            headers={"X-GitHub-Event": "workflow_run", "X-Hub-Signature-256": _sign(wh_body, secret)},
        )
        assert res.status_code == 200
        assert res.json()["created"] is True
        assert alice.get("/api/runs?workspace=mine").json()["counts"]["total"] == 1
        assert anon.get("/api/runs?workspace=public").json()["counts"]["total"] == 0


def test_clean_repo_with_enough_runs_but_few_failures_reports_409(tmp_path) -> None:
    settings = Settings(
        database_url="sqlite://",
        models_dir=tmp_path / "models",
        auth_required=True,
        admin_token="adm",
        session_secret="sec",
        github_client_id="cid",
        github_client_secret="csec",
        workspace_min_train_runs=150,
        workspace_min_train_failures=5,
    )
    app = create_app(settings)
    app.state.oauth_http_client = httpx.Client(
        transport=_oauth_transport({"code_clean": {"id": 303, "login": "clean-dev"}})
    )
    with TestClient(app) as client:
        _login_oauth(client, "code_clean")
        with app.state.db.session() as db:
            ws = db.scalar(select(Workspace).where(Workspace.slug == "gh-303"))
            assert ws is not None
            _seed_github_runs(
                db, workspace_id=ws.id, repo="clean-dev/app", count=160, always_fail=False, id_offset=9000
            )
            runs = list(db.scalars(select(Run).where(Run.workspace_id == ws.id).order_by(Run.id.asc())).all())
            runs[10].outcome.failed = True
            runs[100].outcome.failed = True
            db.commit()

        ws_info = client.get("/api/workspaces/current?workspace=mine").json()
        assert ws_info["finished_github_runs"] == 160
        assert ws_info["failed_github_runs"] == 2
        assert ws_info["min_custom_failures"] == 5

        res = client.post(
            "/api/models/train?workspace=mine",
            json={"candidate": "hist_gb", "seed": 42, "source": "github"},
        )
        assert res.status_code == 409
        assert "2 failed GitHub runs" in res.json()["detail"]
        assert "Shared platform model" in res.json()["detail"]
