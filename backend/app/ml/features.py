"""Leakage-safe feature builder.

``build_features(targets, history)`` scores the rows in ``targets`` using only:

1. the pre-run columns of each target row (``contract.PRE_RUN_COLUMNS``), and
2. runs in ``history`` that had ALREADY FINISHED when the target run started.

The builder selects the pre-run columns explicitly, so hidden columns (outcome, duration) of a
target run cannot be read even if they are present in the frame. Training passes the same frame as
targets and history; serving passes one pending run and the finished runs from the database.
"""

from __future__ import annotations

import numpy as np
import pandas as pd

from ..contract import FEATURE_COLUMNS, PRE_RUN_COLUMNS

DEFAULT_WINDOW = 20
SMOOTHING = 2.0  # pseudo-runs at the prior rate, so a tiny history never gives a 0% or 100% rate
HOURS_CAP = 168.0  # one week
DEFAULT_PRIOR = 0.15  # fixed on purpose: a prior learned from the data would leak the future
BOT_AUTHORS = frozenset(
    {
        "dependabot",
        "renovate",
        "github-actions",
        "codecov",
        "pre-commit-ci",
        "mergify",
        "greenkeeper",
        "allcontributors",
    }
)


def _seconds(series: pd.Series) -> np.ndarray:
    return series.to_numpy(dtype="datetime64[s]").astype("int64")


def _rolling_rate(
    targets: pd.DataFrame,
    history: pd.DataFrame,
    keys: list[str],
    window: int,
    prior: float | np.ndarray,
) -> np.ndarray:
    """Smoothed failure rate over the last ``window`` runs that finished before each target started."""
    prior_arr = (
        np.full(len(targets), float(prior), dtype=float)
        if np.ndim(prior) == 0
        else np.asarray(prior, dtype=float)
    )
    out = prior_arr.copy()
    if history.empty:
        return out
    by = keys[0] if len(keys) == 1 else keys
    hist_groups = {
        k: g.sort_values("finished_at", kind="mergesort") for k, g in history.groupby(by, sort=False)
    }
    for key, group in targets.groupby(by, sort=False):
        hist = hist_groups.get(key)
        if hist is None:
            continue
        finished = _seconds(hist["finished_at"])
        failed_cum = np.concatenate([[0], np.cumsum(hist["failed"].to_numpy(dtype=int))])
        idx_rows = targets.index.get_indexer(group.index)
        starts = _seconds(group["started_at"])
        n_done = np.searchsorted(finished, starts, side="right")  # finished at or before start
        lo = np.maximum(0, n_done - window)
        fails = failed_cum[n_done] - failed_cum[lo]
        total = n_done - lo
        p_row = prior_arr[idx_rows]
        out[idx_rows] = (fails + p_row * SMOOTHING) / (total + SMOOTHING)
    return out


def _workflow_failure_streak(
    targets: pd.DataFrame,
    history: pd.DataFrame,
    window: int,
) -> np.ndarray:
    """Consecutive recent failures of (repo, workflow_name) finished at or before start, capped at window."""
    out = np.zeros(len(targets), dtype=float)
    if history.empty:
        return out
    hist_groups = {
        k: g.sort_values("finished_at", kind="mergesort")
        for k, g in history.groupby(["repo", "workflow_name"], sort=False)
    }
    for key, group in targets.groupby(["repo", "workflow_name"], sort=False):
        hist = hist_groups.get(key)
        if hist is None:
            continue
        finished = _seconds(hist["finished_at"])
        failed_arr = hist["failed"].to_numpy(dtype=bool)
        streaks = np.zeros(len(failed_arr) + 1, dtype=float)
        cur = 0
        for idx, is_fail in enumerate(failed_arr, start=1):
            cur = cur + 1 if is_fail else 0
            streaks[idx] = float(min(cur, window))
        idx_rows = targets.index.get_indexer(group.index)
        starts = _seconds(group["started_at"])
        n_done = np.searchsorted(finished, starts, side="right")
        out[idx_rows] = streaks[n_done]
    return out


def _hours_since_last_failure(targets: pd.DataFrame, history: pd.DataFrame) -> np.ndarray:
    out = np.full(len(targets), HOURS_CAP, dtype=float)
    failed_hist = history[history["failed"]]
    if failed_hist.empty:
        return out
    groups = {
        k: np.sort(_seconds(g["finished_at"]))
        for k, g in failed_hist.groupby(["repo", "workflow_name"], sort=False)
    }
    for key, group in targets.groupby(["repo", "workflow_name"], sort=False):
        times = groups.get(key)
        if times is None:
            continue
        idx_rows = targets.index.get_indexer(group.index)
        starts = _seconds(group["started_at"])
        j = np.searchsorted(times, starts, side="right")
        hours = np.where(j > 0, (starts - times[np.maximum(j - 1, 0)]) / 3600.0, HOURS_CAP)
        out[idx_rows] = np.minimum(hours, HOURS_CAP)
    return out


def _is_bot_author(series: pd.Series) -> np.ndarray:
    s = series.fillna("").astype(str).str.strip().str.lower()
    is_bot = (
        s.str.contains(r"\[bot\]$", regex=True)
        | s.str.endswith("-bot")
        | s.str.endswith("_bot")
        | s.isin(BOT_AUTHORS)
        | s.str.startswith("dependabot")
        | s.str.startswith("renovate")
    )
    return is_bot.astype(int).to_numpy()


def build_features(
    targets: pd.DataFrame,
    history: pd.DataFrame,
    *,
    window: int = DEFAULT_WINDOW,
    prior_rate: float | None = None,
) -> pd.DataFrame:
    """Return one row of contract features per target row, in the same order."""
    present_pre = [c for c in PRE_RUN_COLUMNS if c in targets.columns]
    t = targets[present_pre].copy()  # never touches outcome or duration columns of a target
    hist = history[["repo", "workflow_name", "author", "finished_at", "failed"]]
    base_prior = DEFAULT_PRIOR if prior_rate is None else float(prior_rate)

    feats = t.drop(columns=[c for c in ["author", "started_at"] if c in t.columns]).copy()
    repo_rate = _rolling_rate(t, hist, ["repo"], window, base_prior)
    causal_prior = repo_rate if prior_rate is None else np.full(len(t), base_prior, dtype=float)

    feats["repo_fail_rate_recent"] = repo_rate
    feats["workflow_fail_rate_recent"] = _rolling_rate(
        t, hist, ["repo", "workflow_name"], window, causal_prior
    )
    feats["workflow_failure_streak"] = _workflow_failure_streak(t, hist, window)
    feats["hours_since_last_failure"] = _hours_since_last_failure(t, hist)
    feats["author_recent_fail_rate"] = _rolling_rate(t, hist, ["repo", "author"], window, causal_prior)
    feats["is_bot_author"] = _is_bot_author(t["author"]) if "author" in t.columns else 0
    started = pd.to_datetime(t["started_at"])
    feats["hour_of_day"] = started.dt.hour
    feats["day_of_week"] = started.dt.day_of_week
    return feats[[c for c in FEATURE_COLUMNS if c in feats.columns]]
