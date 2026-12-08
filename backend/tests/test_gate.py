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
    # Rare-regime (~4% prevalence) uses dampened weighting with Bayes logit_offset prior restoration
    assert exp.model.logit_offset > 0.0
    assert exp.model.calibrator is None  # skipped because n_val_pos < 3
    # Uncalibrated-raw Brier would be higher without logit_offset prior restoration
    assert exp.metrics["candidate"]["brier"] < exp.metrics["candidate"]["brier_uncalibrated"] + 0.01

    # Backward compatibility: legacy pickled CalibratedModel without logit_offset still scores cleanly
    from app.ml.features import build_features

    delattr(exp.model, "logit_offset")
    legacy_feats = build_features(tiny.iloc[:10], tiny.iloc[:10]).iloc[:5]
    legacy_probs = exp.model.predict_proba(legacy_feats)
    assert legacy_probs.shape == (5, 2)
    assert ((legacy_probs >= 0.0) & (legacy_probs <= 1.0)).all()


def test_single_class_and_empty_window_errors_are_actionable(frame):
    import pytest

    all_pass = frame.iloc[:320].copy().reset_index(drop=True)
    all_pass["failed"] = False
    with pytest.raises(ValueError) as exc_all:
        run_experiment(all_pass, seed=1, candidate_kind="hist_gb")
    msg_all = str(exc_all.value)
    assert "passed" in msg_all and "320" in msg_all and "Shared" in msg_all

    no_test_fail = all_pass.copy()
    no_test_fail.loc[10, "failed"] = True
    no_test_fail.loc[210, "failed"] = True
    with pytest.raises(ValueError) as exc_split:
        run_experiment(no_test_fail, seed=1, candidate_kind="hist_gb")
    msg_split = str(exc_split.value)
    assert "train:" in msg_split and "validation:" in msg_split and "test:" in msg_split


def test_threshold_grid_and_recommended_threshold():
    import numpy as np

    from app.ml.evaluate import THRESHOLDS, recommended_threshold, threshold_table

    assert THRESHOLDS == (0.05, 0.08, 0.1, 0.12, 0.15, 0.2, 0.3, 0.4, 0.5)

    # Multiple thresholds (0.12, 0.15, 0.2, 0.3) meet precision >= 0.5 -> choose lowest (0.12)
    y = np.array([0, 0, 0, 0, 0, 0, 0, 1, 0, 1, 1])
    p = np.array([0.06, 0.06, 0.07, 0.08, 0.10, 0.10, 0.10, 0.12, 0.15, 0.20, 0.30])
    table = threshold_table(y, p)
    assert len(table) == len(THRESHOLDS)
    assert recommended_threshold(y, p, precision_target=0.5) == 0.12

    # Unattainable precision_target -> top-15% quantile rounded to 2 decimals & clamped to [0.05, 0.50]
    y_rare = np.array([0] * 15 + [1] + [0] * 4)
    p_rare = np.linspace(0.02, 0.21, 20)
    rec = recommended_threshold(y_rare, p_rare, precision_target=0.8, target_flagged=0.15)
    assert rec == round(float(np.quantile(p_rare, 0.85)), 2)

    assert recommended_threshold(np.array([0, 0, 0, 0]), np.array([0.01, 0.02, 0.02, 0.03]), 0.5) == 0.05
    assert recommended_threshold(np.array([0, 0, 0, 0]), np.array([0.60, 0.70, 0.80, 0.90]), 0.5) == 0.50
    assert recommended_threshold(np.array([]), np.array([]), 0.5) == 0.15
