from app.ml.gate import evaluate_gate
from app.ml.pipeline import run_experiment


def _metrics(candidate_pr: float, candidate_brier: float = 0.14):
    base = {"pr_auc": 0.30, "brier": 0.15}
    return {
        "majority": {"pr_auc": 0.18, "brier": 0.16},
        "logreg": base,
        "candidate": {"pr_auc": candidate_pr, "brier": candidate_brier},
    }


def test_gate_passes_a_clear_improvement():
    assert evaluate_gate(_metrics(0.34), [], margin=0.01, brier_tolerance=0.002).passed


def test_gate_rejects_an_improvement_below_the_margin():
    decision = evaluate_gate(_metrics(0.305), [], margin=0.01, brier_tolerance=0.002)
    assert not decision.passed
    assert [c.name for c in decision.checks if not c.passed] == ["beats_baseline_pr_auc"]


def test_gate_rejects_worse_calibration():
    assert not evaluate_gate(_metrics(0.40, 0.20), [], margin=0.01, brier_tolerance=0.002).passed


def test_gate_blocks_on_a_contract_violation():
    decision = evaluate_gate(
        _metrics(0.40), ["'duration_s' is only known after the run"], margin=0.01, brier_tolerance=0.002
    )
    assert not decision.passed


def test_a_deliberately_weak_model_is_rejected(frame):
    exp = run_experiment(frame, seed=1, candidate_kind="weak_stump", gate_margin=0.01)
    assert exp.gate.passed is False


def test_experiment_is_reproducible(frame):
    a = run_experiment(frame, seed=5, candidate_kind="hist_gb")
    b = run_experiment(frame, seed=5, candidate_kind="hist_gb")
    assert a.metrics == b.metrics


def test_recall_at_precision_ignores_terminal_sentinel_and_computes_top_15():
    import numpy as np

    from app.ml.evaluate import recall_at_precision, score

    y = np.array([0] * 14 + [1, 0, 0, 1, 0, 0])
    p = np.linspace(0.01, 0.40, 20)
    # Max real precision is 0.40, so 0.90 is unattainable -> must return None (not 0.0 sentinel)
    assert recall_at_precision(y, p, 0.90) is None

    res = score(y, p, precision_target=0.90)
    assert res["recall_at_precision"] is None
    assert res["recall_at_top_15"] == 0.5
    assert res["lift_at_top_15"] > 3.0

    const_res = score(y, np.full(20, 0.10), precision_target=0.90)
    assert const_res["lift_at_top_15"] == 1.0


def test_rare_event_gate_and_small_sample_calibration(frame):
    rare_metrics = {
        "majority": {"pr_auc": 0.02, "brier": 0.0196},
        "logreg": {"pr_auc": 0.05, "brier": 0.0210},
        "candidate": {"pr_auc": 0.14, "brier": 0.0205},
    }
    assert evaluate_gate(rare_metrics, [], margin=0.01, brier_tolerance=0.002).passed

    bad_cal = {
        **rare_metrics,
        "candidate": {"pr_auc": 0.14, "brier": 0.08},
    }
    assert not evaluate_gate(bad_cal, [], margin=0.01, brier_tolerance=0.002).passed

    # Small validation positive count (< 8) should calibrate safely or pass through without error
    tiny = frame.iloc[:340].copy().reset_index(drop=True)
    tiny["failed"] = False
    tiny.loc[(tiny.index < 120) & (tiny.index % 10 == 0), "failed"] = True  # train positives
    tiny.loc[220, "failed"] = True  # 1 val positive (< 8)
    tiny.loc[235, "failed"] = True  # 2 val positives
    tiny.loc[290, "failed"] = True  # test positive
    exp = run_experiment(tiny, seed=3, candidate_kind="hist_gb")
    assert 0.0 <= exp.metrics["candidate"]["brier"] <= 1.0
