def _prepare(client, *, candidate="hist_gb"):
    # 1,000 runs per scenario is the app default and gives the gate enough data to be meaningful.
    client.post("/api/simulate", json={"runs_per_scenario": 1000, "pending": 6, "seed": 42})
    return client.post("/api/models/train", json={"candidate": candidate, "seed": 42}).json()


def test_predict_needs_an_active_model(client):
    client.post("/api/simulate", json={"runs_per_scenario": 300, "pending": 6})
    run_id = client.get("/api/runs?status=pending").json()["items"][0]["id"]
    res = client.post(f"/api/runs/{run_id}/predict")
    assert res.status_code == 409


def test_training_needs_enough_finished_runs(client):
    res = client.post("/api/models/train", json={})
    assert res.status_code == 409


def test_full_flow_scores_before_the_outcome_exists(client):
    model = _prepare(client)
    assert model["status"] == "candidate", model["gate"]["reason"]
    assert client.post(f"/api/models/{model['id']}/promote").json()["status"] == "active"

    run_id = client.get("/api/runs?status=pending").json()["items"][0]["id"]
    scored = client.post(f"/api/runs/{run_id}/predict").json()
    assert scored["status"] == "pending" and scored["outcome"] is None
    probability = scored["prediction"]["probability"]
    assert 0.0 <= probability <= 1.0 and scored["prediction"]["signals"]

    done = client.post(f"/api/runs/{run_id}/finish").json()
    assert done["status"] in ("passed", "failed")
    assert done["predicted_before_outcome"] is True
    assert done["prediction"]["probability"] == probability  # the stored prediction is untouched

    tracker = client.get("/api/tracker").json()
    assert tracker["n_scored"] == 1
    assert tracker["recent"][0]["repo"]
    assert tracker["recent"][0]["workflow_name"]
    assert "alert_threshold" in tracker["recent"][0]


def test_weak_candidate_is_rejected_and_cannot_be_promoted(client):
    model = _prepare(client, candidate="weak_stump")
    assert model["status"] == "rejected"
    res = client.post(f"/api/models/{model['id']}/promote")
    assert res.status_code == 409


def test_finished_runs_cannot_be_scored_in_hindsight(client):
    model = _prepare(client)
    assert model["status"] == "candidate", model["gate"]["reason"]
    client.post(f"/api/models/{model['id']}/promote")
    finished_id = client.get("/api/runs?status=passed&limit=1").json()["items"][0]["id"]
    assert client.post(f"/api/runs/{finished_id}/predict").status_code == 409


def test_predict_rejects_post_run_fields(client):
    res = client.post("/api/predict", json={"repo": "stable", "duration_s": 12, "failed": True})
    assert res.status_code == 422
    assert "after a run finishes" in res.json()["detail"]


def test_unknown_run_is_a_404(client):
    assert client.get("/api/runs/999999").status_code == 404


def test_health_reports_scenarios(client):
    body = client.get("/api/health").json()
    assert body["status"] == "ok" and "stable" in body["scenarios"]


def test_recommended_threshold_and_readonly_backtest_risk(client):
    from app.orm import ModelRecord

    model = _prepare(client)
    assert isinstance(model["alert_threshold"], float)
    assert 0.05 <= model["alert_threshold"] <= 0.50

    report = client.get(f"/api/reports/{model['id']}").json()
    test_preds = report["test_predictions"]
    assert 1 <= len(test_preds) <= 200
    assert test_preds == sorted(
        test_preds, key=lambda item: (item["started_at"], item["run_id"]), reverse=True
    )
    sample = test_preds[0]

    # Before promotion, candidate test_predictions are NOT surfaced as active backtest_risk
    before_runs = client.get("/api/runs?limit=200").json()["items"]
    sample_before = next((r for r in before_runs if r["id"] == sample["run_id"]), None)
    assert sample_before is not None
    assert sample_before["backtest_risk"] is None

    # After promotion, backtest_risk is hydrated read-only without touching predictions or tracker
    assert client.post(f"/api/models/{model['id']}/promote").status_code == 200
    after_runs = client.get("/api/runs?limit=200").json()["items"]
    sample_after = next((r for r in after_runs if r["id"] == sample["run_id"]), None)
    assert sample_after is not None
    assert sample_after["risk"] is None
    assert sample_after["backtest_risk"] == sample["probability"]

    detail = client.get(f"/api/runs/{sample['run_id']}").json()
    assert detail["risk"] is None
    assert detail["backtest_risk"] == sample["probability"]

    # Tracker n_scored ignores backtests, and hindsight scoring on finished test runs stays 409
    assert client.get("/api/tracker").json()["n_scored"] == 0
    assert client.post(f"/api/runs/{sample['run_id']}/predict").status_code == 409

    # Backward compatibility: older ModelRecord without test_predictions in report
    with client.app.state.db.session() as db:
        rec = db.get(ModelRecord, model["id"])
        assert rec is not None
        rep = dict(rec.report)
        rep.pop("test_predictions", None)
        rec.report = rep
        db.commit()
    legacy_report = client.get(f"/api/reports/{model['id']}").json()
    assert legacy_report["test_predictions"] == []


def test_runs_core_only_filter(client):
    from datetime import datetime, timedelta

    from app.orm import Outcome, Run

    base = datetime(2026, 4, 1, 10, 0, 0)
    workflows = [
        ("Test", True),
        ("CI", False),
        ("Deploy Docs", False),
        ("Build Docs", False),
        ("Lock inactive closed issues", False),
        ("Create Draft Release", False),
        ("Prepare Release", False),
        ("Zizmor", False),
        ("Coverage status", False),
        ("Labeler", False),
        ("Configured Graph Update for docs", False),
        ("Issue Manager / triage", False),
    ]
    with client.app.state.db.session() as db:
        for i, (wf_name, failed) in enumerate(workflows):
            st = base + timedelta(minutes=i * 10)
            run = Run(
                source="github",
                external_run_id=str(7000 + i),
                run_attempt=1,
                repo="acme/repo",
                workflow_name=wf_name,
                trigger_type="push",
                author="alice",
                files_changed=2,
                lines_changed=20,
                touches_dependencies=0,
                touches_ci_config=0,
                queue_depth_at_start=0,
                started_at=st,
            )
            db.add(run)
            db.flush()
            if i != 1:  # keep "CI" pending to check pending count consistency too
                db.add(
                    Outcome(
                        run_id=run.id,
                        failed=failed,
                        duration_s=30.0,
                        finished_at=st + timedelta(seconds=30),
                        recorded_at=st + timedelta(seconds=30),
                    )
                )
        db.commit()

    all_res = client.get("/api/runs?source=github").json()
    assert all_res["counts"] == {"total": 12, "pending": 1, "passed": 10, "failed": 1}

    core_res = client.get("/api/runs?source=github&core_only=true").json()
    assert [item["workflow_name"] for item in core_res["items"]] == ["CI", "Test"]
    assert core_res["counts"] == {"total": 2, "pending": 1, "passed": 0, "failed": 1}
