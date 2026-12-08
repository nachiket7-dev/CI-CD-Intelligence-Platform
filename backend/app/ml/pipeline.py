"""Training and evaluation: baselines against a candidate, on a time-ordered split."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

import numpy as np
import pandas as pd
from sklearn.compose import ColumnTransformer
from sklearn.dummy import DummyClassifier
from sklearn.ensemble import HistGradientBoostingClassifier, RandomForestClassifier
from sklearn.inspection import permutation_importance
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import brier_score_loss, log_loss
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder, StandardScaler
from sklearn.tree import DecisionTreeClassifier

from ..contract import CATEGORICAL_FEATURES, FEATURE_COLUMNS, NUMERIC_FEATURES, check_columns
from . import evaluate
from .features import build_features
from .gate import GateDecision, evaluate_gate
from .split import time_split

CANDIDATE_KINDS = ("hist_gb", "random_forest", "weak_stump")
MIN_RUNS = 300


def _preprocessor(
    scale: bool,
    categorical_cols: list[str] = CATEGORICAL_FEATURES,
    numeric_cols: list[str] = NUMERIC_FEATURES,
) -> ColumnTransformer:
    transformers = []
    if categorical_cols:
        transformers.append(
            ("cat", OneHotEncoder(handle_unknown="ignore", sparse_output=False), categorical_cols)
        )
    if numeric_cols:
        transformers.append(("num", StandardScaler() if scale else "passthrough", numeric_cols))
    return ColumnTransformer(transformers, verbose_feature_names_out=False)


def build_estimator(
    kind: str,
    seed: int,
    categorical_cols: list[str] = CATEGORICAL_FEATURES,
    numeric_cols: list[str] = NUMERIC_FEATURES,
    *,
    min_samples_leaf: int = 20,
    l2_regularization: float = 1.0,
):
    if kind == "majority":
        return DummyClassifier(strategy="prior")
    if kind == "logreg":
        clf = LogisticRegression(max_iter=2000, C=1.0)
        return Pipeline([("prep", _preprocessor(True, categorical_cols, numeric_cols)), ("clf", clf)])
    if kind == "hist_gb":
        clf = HistGradientBoostingClassifier(
            learning_rate=0.06,
            max_iter=250,
            max_depth=4,
            min_samples_leaf=min_samples_leaf,
            l2_regularization=l2_regularization,
            random_state=seed,
        )
    elif kind == "random_forest":
        clf = RandomForestClassifier(n_estimators=300, min_samples_leaf=5, n_jobs=-1, random_state=seed)
    elif kind == "weak_stump":  # deliberately weak, to show the gate rejecting a model
        clf = DecisionTreeClassifier(max_depth=1, random_state=seed)
    else:
        raise ValueError(f"Unknown model kind '{kind}'. Choose one of {CANDIDATE_KINDS}.")
    return Pipeline([("prep", _preprocessor(False, categorical_cols, numeric_cols)), ("clf", clf)])


def _logit(p: np.ndarray) -> np.ndarray:
    p = np.clip(p, 1e-6, 1 - 1e-6)
    return np.log(p / (1 - p))


class CalibratedModel:
    """A fitted pipeline plus Bayes prior-shift correction and optional Platt calibrator."""

    def __init__(
        self,
        base: Any,
        calibrator: LogisticRegression | None = None,
        logit_offset: float = 0.0,
    ):
        self.base = base
        self.calibrator = calibrator
        self.logit_offset = float(logit_offset)

    def predict_proba(self, X: pd.DataFrame) -> np.ndarray:
        raw = self.base.predict_proba(X)[:, 1]
        adj_logits = _logit(raw) - float(getattr(self, "logit_offset", 0.0))
        if self.calibrator is None:
            cal = 1.0 / (1.0 + np.exp(-np.clip(adj_logits, -30.0, 30.0)))
        else:
            cal = self.calibrator.predict_proba(adj_logits.reshape(-1, 1))[:, 1]
        return np.column_stack([1 - cal, cal])


@dataclass
class Experiment:
    seed: int
    candidate_kind: str
    n_train: int
    n_val: int
    n_test: int
    windows: dict[str, dict[str, str]]
    metrics: dict[str, dict[str, Any]]  # test-set scores: majority, logreg, candidate
    thresholds: list[dict[str, float]]  # candidate, on the test set
    pr_curves: dict[str, list[dict[str, float]]]
    reliability: dict[str, list[dict[str, float]]]
    importances: dict[str, float]
    reference: dict[str, Any]
    leakage_violations: list[str]
    gate: GateDecision
    model: CalibratedModel
    holdout_repo: str | None = None
    recommended_threshold: float = 0.15
    test_predictions: list[dict[str, Any]] = field(default_factory=list)


def _window(frame: pd.DataFrame, idx: pd.Index) -> dict[str, str]:
    started = frame.loc[idx, "started_at"]
    return {"from": started.min().isoformat(), "to": started.max().isoformat()}


def run_experiment(
    runs: pd.DataFrame,
    *,
    seed: int,
    candidate_kind: str = "hist_gb",
    holdout_repo: str | None = None,
    drop_features: list[str] | None = None,
    leak_column: str | None = None,
    precision_target: float = 0.5,
    gate_margin: float = 0.01,
    brier_tolerance: float = 0.002,
    rolling_window: int = 20,
    min_runs: int = MIN_RUNS,
) -> Experiment:
    """Train and compare on finished runs. ``runs`` needs pre-run columns plus finished_at, failed."""
    runs = runs.reset_index(drop=True)
    if len(runs) < min_runs:
        raise ValueError(f"Need at least {min_runs} finished runs to train; found {len(runs)}.")
    if runs["failed"].nunique() < 2:
        outcome_word = "failed" if bool(runs["failed"].iloc[0]) else "passed"
        raise ValueError(
            f"All {len(runs)} finished runs {outcome_word}, so there is nothing to learn. "
            "Keep Shared platform model mode enabled or connect a repository with historical CI failures."
        )

    if holdout_repo is not None:
        if holdout_repo not in runs["repo"].values:
            raise ValueError(f"Holdout repo '{holdout_repo}' not found in runs.")
        main_runs = runs[runs["repo"] != holdout_repo].sort_values("started_at", kind="mergesort")
        test_runs = runs[runs["repo"] == holdout_repo].sort_values("started_at", kind="mergesort")
        if len(main_runs) < min_runs:
            raise ValueError(
                f"Need at least {min_runs} finished runs to train; "
                f"found {len(main_runs)} after holding out '{holdout_repo}'."
            )
        if main_runs["failed"].nunique() < 2:
            outcome_word = "failed" if bool(main_runs["failed"].iloc[0]) else "passed"
            raise ValueError(
                f"All {len(main_runs)} finished training runs {outcome_word}, so there is nothing to learn."
            )
        if test_runs.empty:
            raise ValueError(f"Holdout repo '{holdout_repo}' has no test runs.")
        n_main = len(main_runs)
        n_tr = int(n_main * 0.75)
        tr = main_runs.index[:n_tr]
        va = main_runs.index[n_tr:]
        te = test_runs.index
    else:
        tr, va, te = time_split(runs)

    X = build_features(runs, runs, window=rolling_window)
    if drop_features:
        X = X.drop(columns=[c for c in drop_features if c in X.columns])
    if leak_column:
        X[leak_column] = runs[leak_column].to_numpy()

    cat_cols = [c for c in CATEGORICAL_FEATURES if c in X.columns]
    num_cols = [c for c in NUMERIC_FEATURES if c in X.columns]
    if leak_column and leak_column not in cat_cols and leak_column not in num_cols:
        num_cols.append(leak_column)

    y = runs["failed"].astype(int).to_numpy()
    X_tr, X_va, X_te = X.loc[tr], X.loc[va], X.loc[te]
    y_tr, y_va, y_te = y[tr.to_numpy()], y[va.to_numpy()], y[te.to_numpy()]

    if len(np.unique(y_tr)) < 2 or len(np.unique(y_va)) < 2 or len(np.unique(y_te)) < 2:
        raise ValueError(
            "Custom training needs both passed and failed runs in every chronological window "
            f"(train: {int(y_tr.sum())}/{len(y_tr)} failed, "
            f"validation: {int(y_va.sum())}/{len(y_va)} failed, "
            f"test: {int(y_te.sum())}/{len(y_te)} failed). "
            "Keep Shared platform model mode enabled, sync more history, "
            "or connect an active repository with distributed failures."
        )

    n_train = len(y_tr)
    n_tr_pos = int(np.sum(y_tr == 1))
    n_tr_neg = n_train - n_tr_pos
    prevalence_tr = n_tr_pos / max(1, n_train)

    is_rare_regime = prevalence_tr < 0.12 and n_tr_neg > n_tr_pos > 0
    pos_w = min(4.0, float(np.sqrt(n_tr_neg / n_tr_pos))) if is_rare_regime else 1.0
    cand_leaf = (20 if n_train >= 300 else max(8, n_train // 20)) if is_rare_regime else 20
    cand_l2 = 2.0 if (is_rare_regime and n_tr_pos < 25) else 1.0

    fitted = {}
    for name, kind in (("majority", "majority"), ("logreg", "logreg"), ("candidate", candidate_kind)):
        if name == "candidate":
            est = build_estimator(
                kind,
                seed,
                categorical_cols=cat_cols,
                numeric_cols=num_cols,
                min_samples_leaf=cand_leaf,
                l2_regularization=cand_l2,
            )
        else:
            est = build_estimator(kind, seed, categorical_cols=cat_cols, numeric_cols=num_cols)
        if name == "candidate" and pos_w > 1.0 and kind in ("hist_gb", "random_forest"):
            sample_weight = np.where(y_tr == 1, pos_w, 1.0)
            est.fit(X_tr, y_tr, clf__sample_weight=sample_weight)
        else:
            est.fit(X_tr, y_tr)
        fitted[name] = est

    applied_pos_w = pos_w if (pos_w > 1.0 and candidate_kind in ("hist_gb", "random_forest")) else 1.0
    logit_offset = float(np.log(applied_pos_w))

    raw_va = fitted["candidate"].predict_proba(X_va)[:, 1]
    adj_logits_va = _logit(raw_va) - logit_offset
    adj_va = 1.0 / (1.0 + np.exp(-np.clip(adj_logits_va, -30.0, 30.0)))
    logits_va = adj_logits_va.reshape(-1, 1)
    n_val_pos = int(np.sum(y_va == 1))
    adj_va_brier = float(brier_score_loss(y_va, adj_va))
    adj_va_logloss = float(log_loss(y_va, np.clip(adj_va, 1e-6, 1 - 1e-6), labels=[0, 1]))

    calibrator: LogisticRegression | None = None
    c_candidates = (0.5,) if n_val_pos < 8 else (1e6, 1.0)
    for c_val in c_candidates:
        if n_val_pos < 3:
            break
        trial = LogisticRegression(C=c_val, max_iter=1000).fit(logits_va, y_va)
        cal_va = trial.predict_proba(logits_va)[:, 1]
        cal_brier = float(brier_score_loss(y_va, cal_va))
        cal_logloss = float(log_loss(y_va, np.clip(cal_va, 1e-6, 1 - 1e-6), labels=[0, 1]))
        if cal_brier <= adj_va_brier + 1e-6 and cal_logloss <= adj_va_logloss + 1e-6:
            calibrator = trial
            break
    candidate = CalibratedModel(fitted["candidate"], calibrator, logit_offset=logit_offset)

    probs_te = {
        "majority": fitted["majority"].predict_proba(X_te)[:, 1],
        "logreg": fitted["logreg"].predict_proba(X_te)[:, 1],
        "candidate": candidate.predict_proba(X_te)[:, 1],
    }
    metrics = {k: evaluate.score(y_te, p, precision_target) for k, p in probs_te.items()}
    raw_te = fitted["candidate"].predict_proba(X_te)[:, 1]
    metrics["candidate"]["brier_uncalibrated"] = evaluate.score(y_te, raw_te, precision_target)["brier"]

    importance = permutation_importance(
        fitted["candidate"], X_va, y_va, scoring="average_precision", n_repeats=5, random_state=seed
    )
    importances = {
        col: round(float(v), 5)
        for col, v in sorted(
            zip(X_va.columns, importance.importances_mean, strict=True), key=lambda kv: -kv[1]
        )
    }
    reference: dict[str, Any] = {c: X_tr[c].median() for c in num_cols if c in X_tr.columns}
    reference.update({c: X_tr[c].mode().iloc[0] for c in cat_cols if c in X_tr.columns})

    violations = check_columns(X.columns)
    gate = evaluate_gate(metrics, violations, margin=gate_margin, brier_tolerance=brier_tolerance)
    rec_threshold = evaluate.recommended_threshold(
        y_te, probs_te["candidate"], precision_target=precision_target
    )

    test_predictions: list[dict[str, Any]] = []
    if "id" in runs.columns and len(te) > 0:
        te_rows = runs.loc[te, ["id", "repo", "workflow_name", "started_at", "failed"]].copy()
        te_rows["probability"] = probs_te["candidate"]
        te_rows = (
            te_rows.dropna(subset=["id"])
            .sort_values(["started_at", "id"], ascending=[False, False], kind="mergesort")
            .head(200)
        )
        for row in te_rows.itertuples(index=False):
            started_val = row.started_at
            started_iso = started_val.isoformat() if hasattr(started_val, "isoformat") else str(started_val)
            test_predictions.append(
                {
                    "run_id": int(row.id),
                    "repo": str(row.repo),
                    "workflow_name": str(row.workflow_name),
                    "probability": float(row.probability),
                    "failed": bool(row.failed),
                    "started_at": started_iso,
                }
            )

    return Experiment(
        seed=seed,
        candidate_kind=candidate_kind,
        n_train=len(tr),
        n_val=len(va),
        n_test=len(te),
        windows={"train": _window(runs, tr), "validation": _window(runs, va), "test": _window(runs, te)},
        metrics=metrics,
        thresholds=evaluate.threshold_table(y_te, probs_te["candidate"]),
        pr_curves={k: evaluate.pr_curve_points(y_te, p) for k, p in probs_te.items()},
        reliability={
            "candidate": evaluate.reliability_points(y_te, probs_te["candidate"]),
            "logreg": evaluate.reliability_points(y_te, probs_te["logreg"]),
        },
        importances=importances,
        reference={k: (v.item() if hasattr(v, "item") else v) for k, v in reference.items()},
        leakage_violations=violations,
        gate=gate,
        model=candidate,
        holdout_repo=holdout_repo,
        recommended_threshold=rec_threshold,
        test_predictions=test_predictions,
    )


__all__ = ["CANDIDATE_KINDS", "FEATURE_COLUMNS", "Experiment", "run_experiment", "build_estimator"]
