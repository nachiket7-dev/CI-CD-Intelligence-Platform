"""GitHub Actions webhook handler and REST API backfill client."""

from __future__ import annotations

import hashlib
import hmac
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..clock import utcnow
from ..config import Settings
from ..orm import Outcome, RepositoryIntegration, Run
from ..services_models import active_model, predict_for_run
from .alerts import dispatch_alerts_for_prediction

DEPENDENCY_BASENAMES = frozenset(
    {
        "package.json",
        "package-lock.json",
        "yarn.lock",
        "pnpm-lock.yaml",
        "requirements.txt",
        "requirements-dev.txt",
        "pyproject.toml",
        "poetry.lock",
        "uv.lock",
        "pipfile",
        "pipfile.lock",
        "go.mod",
        "go.sum",
        "cargo.toml",
        "cargo.lock",
        "pom.xml",
        "build.gradle",
        "build.gradle.kts",
        "gemfile",
        "gemfile.lock",
        "dockerfile",
        "docker-compose.yml",
        "docker-compose.yaml",
    }
)

CI_CONFIG_BASENAMES = frozenset({".gitlab-ci.yml", "jenkinsfile", ".travis.yml", "azure-pipelines.yml"})

FAILURE_CONCLUSIONS = frozenset({"failure", "timed_out", "startup_failure", "action_required"})
IGNORED_CONCLUSIONS = frozenset({"cancelled", "skipped", "neutral", "stale"})


def verify_github_signature(payload: bytes, signature_header: str | None, secret: str) -> bool:
    """Validate X-Hub-Signature-256 HMAC signature from GitHub webhooks."""
    if not signature_header or not signature_header.startswith("sha256=") or not secret:
        return False
    expected = "sha256=" + hmac.new(secret.encode("utf-8"), payload, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, signature_header)


def is_dependency_file(filename: str) -> bool:
    lower = filename.lower()
    base = lower.rsplit("/", 1)[-1]
    return base in DEPENDENCY_BASENAMES or (base.startswith("requirements") and base.endswith(".txt"))


def is_ci_config_file(filename: str) -> bool:
    lower = filename.lower()
    base = lower.rsplit("/", 1)[-1]
    return (
        lower.startswith(".github/workflows/")
        or lower.startswith(".github/actions/")
        or lower.startswith(".circleci/")
        or base in CI_CONFIG_BASENAMES
    )


def _parse_utc(value: str | None) -> datetime:
    if not value:
        return utcnow()
    dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if dt.tzinfo is not None:
        dt = dt.astimezone(UTC).replace(tzinfo=None)
    return dt


@dataclass
class CommitFeatures:
    files_changed: int = 1
    lines_changed: int = 0
    touches_dependencies: int = 0
    touches_ci_config: int = 0


class GitHubClient:
    """Thin GitHub REST API v3 client with per-commit diff caching."""

    def __init__(self, token: str | None = None, http_client: httpx.Client | None = None):
        self.token = token
        self._owns_client = http_client is None
        self.client = http_client or httpx.Client(timeout=15.0, follow_redirects=True)
        self._commit_cache: dict[tuple[str, str], CommitFeatures] = {}

    def close(self) -> None:
        if self._owns_client:
            self.client.close()

    def __enter__(self) -> GitHubClient:
        return self

    def __exit__(self, *_: object) -> None:
        self.close()

    def _headers(self) -> dict[str, str]:
        headers = {
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
        }
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        return headers

    def fetch_commit_features(self, full_name: str, sha: str | None) -> CommitFeatures:
        if not sha:
            return CommitFeatures()
        key = (full_name, sha)
        if key in self._commit_cache:
            return self._commit_cache[key]

        url = f"https://api.github.com/repos/{full_name}/commits/{sha}"
        try:
            resp = self.client.get(url, headers=self._headers())
            if resp.status_code != 200:
                return CommitFeatures()
            data = resp.json()
            files = data.get("files") or []
            stats = data.get("stats") or {}
            files_changed = max(1, len(files)) if files else 1
            lines_changed = int(stats.get("total") or 0)
            if lines_changed == 0 and files:
                lines_changed = sum(int(f.get("changes") or 0) for f in files)
            touches_deps = int(any(is_dependency_file(str(f.get("filename", ""))) for f in files))
            touches_ci = int(any(is_ci_config_file(str(f.get("filename", ""))) for f in files))
            feats = CommitFeatures(
                files_changed=files_changed,
                lines_changed=max(0, lines_changed),
                touches_dependencies=touches_deps,
                touches_ci_config=touches_ci,
            )
            self._commit_cache[key] = feats
            return feats
        except Exception:
            return CommitFeatures()

    def fetch_queue_depth(self, full_name: str, exclude_run_id: str | None = None) -> int:
        url = f"https://api.github.com/repos/{full_name}/actions/runs"
        try:
            resp = self.client.get(url, params={"status": "queued", "per_page": 30}, headers=self._headers())
            if resp.status_code != 200:
                return 0
            runs = resp.json().get("workflow_runs") or []
            return sum(1 for r in runs if str(r.get("id")) != exclude_run_id)
        except Exception:
            return 0

    def list_workflow_runs(self, full_name: str, limit: int = 200) -> list[dict[str, Any]]:
        collected: list[dict[str, Any]] = []
        page = 1
        while len(collected) < limit:
            per_page = min(100, limit - len(collected))
            resp = self.client.get(
                f"https://api.github.com/repos/{full_name}/actions/runs",
                params={"per_page": per_page, "page": page},
                headers=self._headers(),
            )
            if resp.status_code != 200:
                detail = resp.text[:200]
                raise RuntimeError(f"GitHub API returned {resp.status_code} for {full_name}: {detail}")
            batch = resp.json().get("workflow_runs") or []
            if not batch:
                break
            collected.extend(batch)
            if len(batch) < per_page:
                break
            page += 1
        return collected[:limit]


def _extract_pr_number(wf: dict[str, Any]) -> int | None:
    prs = wf.get("pull_requests") or []
    if prs and isinstance(prs[0], dict) and prs[0].get("number") is not None:
        return int(prs[0]["number"])
    return None


def _upsert_github_run(
    db: Session,
    repo_name: str,
    wf: dict[str, Any],
    gh: GitHubClient,
    *,
    fetch_queue: bool = True,
) -> tuple[Run, bool]:
    ext_id = str(wf["id"])
    attempt = int(wf.get("run_attempt") or 1)
    existing = db.scalar(
        select(Run).where(
            Run.source == "github",
            Run.external_run_id == ext_id,
            Run.run_attempt == attempt,
        )
    )
    if existing is not None:
        return existing, False

    sha = wf.get("head_sha")
    feats = gh.fetch_commit_features(repo_name, sha)
    queue_depth = gh.fetch_queue_depth(repo_name, exclude_run_id=ext_id) if fetch_queue else 0
    actor = (wf.get("triggering_actor") or wf.get("actor") or {}).get("login") or "unknown"
    started_at = _parse_utc(wf.get("run_started_at") or wf.get("created_at"))
    trigger = str(wf.get("event") or "push").lower()
    wf_name = str(wf.get("name") or f"workflow-{wf.get('workflow_id', 'ci')}")[:80]
    branch = wf.get("head_branch")

    run = Run(
        source="github",
        external_run_id=ext_id,
        run_attempt=attempt,
        commit_sha=str(sha)[:64] if sha else None,
        branch=str(branch)[:120] if branch else None,
        html_url=str(wf.get("html_url"))[:500] if wf.get("html_url") else None,
        repo=repo_name[:80],
        workflow_name=wf_name,
        trigger_type=trigger[:24],
        author=str(actor)[:40],
        files_changed=feats.files_changed,
        lines_changed=feats.lines_changed,
        touches_dependencies=feats.touches_dependencies,
        touches_ci_config=feats.touches_ci_config,
        queue_depth_at_start=queue_depth,
        started_at=started_at,
    )
    db.add(run)
    db.commit()
    db.refresh(run)
    return run, True


def handle_workflow_run_webhook(
    db: Session,
    settings: Settings,
    payload: dict[str, Any],
    *,
    gh_client: GitHubClient | None = None,
    alert_http_client: httpx.Client | None = None,
) -> dict[str, Any]:
    """Process a GitHub ``workflow_run`` webhook event without target leakage."""
    wf = payload.get("workflow_run")
    if not isinstance(wf, dict):
        return {"status": "ignored", "reason": "not a workflow_run event"}

    repo_name = (payload.get("repository") or {}).get("full_name") or (wf.get("repository") or {}).get(
        "full_name"
    )
    if not repo_name:
        return {"status": "ignored", "reason": "missing repository full_name"}

    action = str(payload.get("action") or "")
    owns_gh = gh_client is None
    gh = gh_client or GitHubClient(settings.github_token)
    try:
        if action in {"requested", "in_progress"}:
            run, created = _upsert_github_run(db, repo_name, wf, gh, fetch_queue=True)
            scored = False
            alerts_sent = 0
            if not run.predictions and run.outcome is None and active_model(db, source="github") is not None:
                pred = predict_for_run(db, settings, run)
                scored = True
                deliveries = dispatch_alerts_for_prediction(
                    db,
                    settings,
                    run,
                    pred,
                    pr_number=_extract_pr_number(wf),
                    http_client=alert_http_client,
                )
                alerts_sent = sum(1 for d in deliveries if d.status == "sent")
            return {
                "status": "processed",
                "action": action,
                "run_id": run.id,
                "created": created,
                "scored": scored,
                "alerts_sent": alerts_sent,
            }

        if action == "completed":
            conclusion = str(wf.get("conclusion") or "").lower()
            if conclusion in IGNORED_CONCLUSIONS:
                return {"status": "ignored", "reason": f"conclusion '{conclusion}' excluded"}

            run, created = _upsert_github_run(db, repo_name, wf, gh, fetch_queue=False)
            if run.outcome is None:
                finished_at = _parse_utc(wf.get("updated_at"))
                if finished_at <= run.started_at:
                    finished_at = run.started_at + timedelta(seconds=1)
                duration_s = max(1.0, (finished_at - run.started_at).total_seconds())
                failed = conclusion in FAILURE_CONCLUSIONS
                outcome = Outcome(
                    run_id=run.id,
                    failed=failed,
                    duration_s=duration_s,
                    finished_at=finished_at,
                    recorded_at=utcnow(),
                )
                db.add(outcome)
                db.commit()
                return {
                    "status": "processed",
                    "action": action,
                    "run_id": run.id,
                    "created": created,
                    "outcome_recorded": True,
                    "failed": failed,
                }
            return {
                "status": "processed",
                "action": action,
                "run_id": run.id,
                "created": created,
                "outcome_recorded": False,
            }

        return {"status": "ignored", "reason": f"unsupported action '{action}'"}
    finally:
        if owns_gh:
            gh.close()


def sync_repository_runs(
    db: Session,
    settings: Settings,
    integration: RepositoryIntegration,
    *,
    limit: int = 200,
    gh_client: GitHubClient | None = None,
) -> dict[str, int]:
    """Backfill historical workflow runs from GitHub Actions into the local database."""
    owns_gh = gh_client is None
    gh = gh_client or GitHubClient(settings.github_token)
    try:
        raw_runs = gh.list_workflow_runs(integration.full_name, limit=limit)
        # Process oldest-first so started_at ordering is preserved cleanly
        raw_runs.sort(key=lambda r: r.get("run_started_at") or r.get("created_at") or "")
        synced = 0
        skipped = 0
        for wf in raw_runs:
            status = str(wf.get("status") or "").lower()
            conclusion = str(wf.get("conclusion") or "").lower()
            if status == "completed" and conclusion in IGNORED_CONCLUSIONS:
                skipped += 1
                continue
            run, created = _upsert_github_run(
                db, integration.full_name, wf, gh, fetch_queue=(status != "completed")
            )
            if status == "completed" and run.outcome is None:
                finished_at = _parse_utc(wf.get("updated_at"))
                if finished_at <= run.started_at:
                    finished_at = run.started_at + timedelta(seconds=1)
                duration_s = max(1.0, (finished_at - run.started_at).total_seconds())
                db.add(
                    Outcome(
                        run_id=run.id,
                        failed=(conclusion in FAILURE_CONCLUSIONS),
                        duration_s=duration_s,
                        finished_at=finished_at,
                        recorded_at=utcnow(),
                    )
                )
                db.commit()
            elif status != "completed" and not run.predictions and active_model(db, source="github"):
                predict_for_run(db, settings, run)

            if created:
                synced += 1
            else:
                skipped += 1

        integration.last_synced_at = utcnow()
        db.commit()
        return {"synced": synced, "skipped": skipped, "total_fetched": len(raw_runs)}
    finally:
        if owns_gh:
            gh.close()
