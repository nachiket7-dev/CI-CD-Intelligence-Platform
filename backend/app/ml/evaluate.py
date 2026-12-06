"""Metrics for a rare-event classifier: PR-AUC, recall at fixed precision, calibration."""

from __future__ import annotations

from typing import Any

import numpy as np
from sklearn.metrics import average_precision_score, brier_score_loss, precision_recall_curve

THRESHOLDS = (0.05, 0.08, 0.1, 0.12, 0.15, 0.2, 0.3, 0.4, 0.5)


def recall_at_precision(y_true: np.ndarray, p: np.ndarray, target: float) -> float | None:
    precision, recall, _ = precision_recall_curve(y_true, p)
    if len(precision) <= 1:
        return None
    # Drop sklearn's terminal (precision=1.0, recall=0.0) sentinel point
    precision, recall = precision[:-1], recall[:-1]
    ok = precision >= target
    return float(recall[ok].max()) if ok.any() else None


def top_k_metrics(y_true: np.ndarray, p: np.ndarray, fraction: float = 0.15) -> tuple[float, float]:
    """Return (recall_at_top_fraction, lift_at_top_fraction) over the top-scored fraction."""
    n = len(y_true)
    total_pos = int(np.sum(y_true == 1))
    if n == 0 or total_pos == 0:
        return 0.0, 0.0
    k = max(1, int(np.ceil(fraction * n)))
    if np.all(p == p[0]):
        recall = float(k / n)
        return recall, 1.0
    top_idx = np.argsort(-p, kind="mergesort")[:k]
    recall = float(np.sum(y_true[top_idx] == 1) / total_pos)
    prevalence = float(total_pos / n)
    top_rate = float(np.mean(y_true[top_idx] == 1))
    lift = float(top_rate / prevalence) if prevalence > 0 else 0.0
    return recall, lift


def threshold_table(y_true: np.ndarray, p: np.ndarray) -> list[dict[str, float]]:
    rows = []
    for th in THRESHOLDS:
        flagged = p >= th
        tp = float(np.sum(flagged & (y_true == 1)))
        rows.append(
            {
                "threshold": th,
                "precision": tp / flagged.sum() if flagged.any() else 0.0,
                "recall": tp / max(1.0, float(np.sum(y_true == 1))),
                "flagged_share": float(flagged.mean()) if len(p) else 0.0,
            }
        )
    return rows


def recommended_threshold(
    y_true: np.ndarray,
    p: np.ndarray,
    precision_target: float = 0.5,
    target_flagged: float = 0.15,
) -> float:
    """Return lowest evaluated threshold meeting precision_target, else a clamped top-flagged quantile."""
    y = np.asarray(y_true).astype(int)
    probs = np.asarray(p, dtype=float)
    if len(probs) == 0:
        return 0.15
    for row in threshold_table(y, probs):
        if row["flagged_share"] > 0 and row["precision"] >= precision_target:
            return float(row["threshold"])
    cutoff = float(np.quantile(probs, 1.0 - target_flagged))
    return round(min(0.50, max(0.05, cutoff)), 2)


def pr_curve_points(y_true: np.ndarray, p: np.ndarray, max_points: int = 60) -> list[dict[str, float]]:
    precision, recall, _ = precision_recall_curve(y_true, p)
    if len(recall) > max_points:
        keep = np.unique(np.linspace(0, len(recall) - 1, max_points).astype(int))
        precision, recall = precision[keep], recall[keep]
    return [{"recall": float(r), "precision": float(pr)} for r, pr in zip(recall, precision, strict=True)]


def reliability_points(y_true: np.ndarray, p: np.ndarray, bins: int = 8) -> list[dict[str, float]]:
    """Quantile bins of predicted probability against the observed failure share."""
    if len(p) < bins * 5:
        bins = max(2, len(p) // 5)
    order = np.argsort(p)
    points = []
    for chunk in np.array_split(order, bins):
        if len(chunk) == 0:
            continue
        points.append(
            {
                "mean_predicted": float(p[chunk].mean()),
                "observed_rate": float(y_true[chunk].mean()),
                "count": int(len(chunk)),
            }
        )
    return points


def score(y_true: np.ndarray, p: np.ndarray, precision_target: float) -> dict[str, Any]:
    y = np.asarray(y_true).astype(int)
    p = np.asarray(p, dtype=float)
    recall_top_15, lift_top_15 = top_k_metrics(y, p, fraction=0.15)
    return {
        "pr_auc": float(average_precision_score(y, p)),
        "brier": float(brier_score_loss(y, p)),
        "prevalence": float(y.mean()),
        "recall_at_precision": recall_at_precision(y, p, precision_target),
        "recall_at_top_15": recall_top_15,
        "lift_at_top_15": lift_top_15,
        "precision_target": precision_target,
        "n": int(len(y)),
    }
