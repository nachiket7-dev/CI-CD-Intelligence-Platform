"""Threshold-based alert delivery to Slack, Discord, and GitHub PR comments."""

from __future__ import annotations

from typing import Any

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..clock import utcnow
from ..config import Settings
from ..orm import AlertDelivery, Prediction, RepositoryIntegration, Run


def _format_alert_message(
    settings: Settings,
    run: Run,
    prediction: Prediction,
    threshold: float,
) -> str:
    pct = round(prediction.probability * 100)
    thresh_pct = round(threshold * 100)
    run_url = f"{settings.public_base_url}/runs/{run.id}"
    signals = prediction.signals[:3]
    sig_lines = [f"- {s['feature']}: {s['value']} (effect {s['effect'] * 100:+.1f} pts)" for s in signals]
    lines = [
        f"High CI failure risk detected ({pct}% >= {thresh_pct}% threshold)",
        f"Repo: {run.repo} | Workflow: {run.workflow_name} | Trigger: {run.trigger_type}",
    ]
    if run.branch:
        lines.append(f"Branch: {run.branch} | Commit: {(run.commit_sha or '')[:8]}")
    if sig_lines:
        lines.append("Top signals:")
        lines.extend(sig_lines)
    lines.append(f"Dashboard: {run_url}")
    if run.html_url:
        lines.append(f"GitHub Run: {run.html_url}")
    return "\n".join(lines)


def _send_webhook(
    client: httpx.Client,
    url: str,
    payload: dict[str, Any],
) -> tuple[str, str]:
    try:
        resp = client.post(url, json=payload, timeout=8.0)
        if 200 <= resp.status_code < 300:
            return "sent", f"HTTP {resp.status_code}"
        return "failed", f"HTTP {resp.status_code}: {resp.text[:200]}"
    except Exception as exc:
        return "failed", str(exc)[:300]


def dispatch_alerts_for_prediction(
    db: Session,
    settings: Settings,
    run: Run,
    prediction: Prediction,
    *,
    pr_number: int | None = None,
    http_client: httpx.Client | None = None,
    token_override: str | None = None,
) -> list[AlertDelivery]:
    """Dispatch alerts for a scored live run when probability meets or exceeds threshold."""
    repo_cfg = db.scalar(
        select(RepositoryIntegration).where(
            RepositoryIntegration.workspace_id == run.workspace_id,
            RepositoryIntegration.full_name == run.repo,
        )
    )
    if repo_cfg is None or not repo_cfg.enabled:
        return []

    model_thresh = prediction.model.alert_threshold if prediction.model else None
    threshold = (
        repo_cfg.alert_threshold
        if repo_cfg.alert_threshold is not None
        else (model_thresh if model_thresh is not None else settings.precision_target)
    )
    if prediction.probability < threshold:
        return []

    message = _format_alert_message(settings, run, prediction, threshold)
    deliveries: list[AlertDelivery] = []

    owns_client = http_client is None
    client = http_client or httpx.Client(timeout=8.0)
    try:
        if repo_cfg.slack_webhook_url:
            status, detail = _send_webhook(client, repo_cfg.slack_webhook_url, {"text": message})
            deliveries.append(
                AlertDelivery(
                    run_id=run.id,
                    prediction_id=prediction.id,
                    channel="slack",
                    threshold_used=threshold,
                    probability=prediction.probability,
                    status=status,
                    detail=detail,
                    created_at=utcnow(),
                )
            )

        if repo_cfg.discord_webhook_url:
            status, detail = _send_webhook(client, repo_cfg.discord_webhook_url, {"content": message})
            deliveries.append(
                AlertDelivery(
                    run_id=run.id,
                    prediction_id=prediction.id,
                    channel="discord",
                    threshold_used=threshold,
                    probability=prediction.probability,
                    status=status,
                    detail=detail,
                    created_at=utcnow(),
                )
            )

        if repo_cfg.post_pr_comment and pr_number is not None:
            gh_token = token_override or settings.github_token
            if not gh_token:
                deliveries.append(
                    AlertDelivery(
                        run_id=run.id,
                        prediction_id=prediction.id,
                        channel="github_comment",
                        threshold_used=threshold,
                        probability=prediction.probability,
                        status="skipped",
                        detail="Missing CI_INTEL_GITHUB_TOKEN for PR comments.",
                        created_at=utcnow(),
                    )
                )
            else:
                comment_url = f"https://api.github.com/repos/{run.repo}/issues/{pr_number}/comments"
                headers = {
                    "Authorization": f"Bearer {gh_token}",
                    "Accept": "application/vnd.github+json",
                    "X-GitHub-Api-Version": "2022-11-28",
                }
                marker = "<!-- ci-intel-risk -->"
                body = f"{marker}\n{message}"
                try:
                    existing_id: int | None = None
                    list_resp = client.get(
                        comment_url, params={"per_page": 100}, headers=headers, timeout=8.0
                    )
                    if list_resp.status_code == 200:
                        comments = list_resp.json()
                        if isinstance(comments, list):
                            for comment in comments:
                                if marker in str(comment.get("body") or "") and comment.get("id") is not None:
                                    existing_id = int(comment["id"])
                                    break
                    if existing_id is not None:
                        patch_url = f"https://api.github.com/repos/{run.repo}/issues/comments/{existing_id}"
                        resp = client.patch(patch_url, json={"body": body}, headers=headers, timeout=8.0)
                    else:
                        resp = client.post(comment_url, json={"body": body}, headers=headers, timeout=8.0)
                    status = "sent" if 200 <= resp.status_code < 300 else "failed"
                    detail = f"HTTP {resp.status_code}"
                except Exception as exc:
                    status, detail = "failed", str(exc)[:300]
                deliveries.append(
                    AlertDelivery(
                        run_id=run.id,
                        prediction_id=prediction.id,
                        channel="github_comment",
                        threshold_used=threshold,
                        probability=prediction.probability,
                        status=status,
                        detail=detail,
                        created_at=utcnow(),
                    )
                )
    finally:
        if owns_client:
            client.close()

    for delivery in deliveries:
        db.add(delivery)
    if deliveries:
        db.commit()
    return deliveries
