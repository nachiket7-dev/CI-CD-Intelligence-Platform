"""GitHub Actions webhook handler and REST API backfill client."""

from __future__ import annotations

import hashlib
import heapq
import hmac
import logging
import re
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from ..clock import utcnow
from ..config import Settings
from ..orm import Outcome, RepositoryIntegration, Run
from ..services_data import ensure_public_workspace
from ..services_models import predict_for_run, resolve_serving_model
from .alerts import dispatch_alerts_for_prediction

logger = logging.getLogger(__name__)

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
DOC_BASENAMES = frozenset(
    {"license", "licence", "changelog", "readme", "contributing", "authors", "codeowners"}
)
DOC_EXTENSIONS = (".md", ".mdx", ".rst", ".txt", ".adoc")
DEFAULT_BRANCHES = frozenset({"main", "master", "develop"})

FAILURE_CONCLUSIONS = frozenset({"failure", "timed_out", "startup_failure", "action_required"})
IGNORED_CONCLUSIONS = frozenset({"cancelled", "skipped", "neutral", "stale"})

IGNORED_EVENTS = frozenset({"issue_comment", "project_card", "discussion"})
IGNORED_WORKFLOW_NAMES = frozenset({"issue manager", "conflict detector", "add to project"})
IGNORED_WORKFLOW_PREFIXES = ("dynamic/", "issue manager", "conflict detector", "add to project")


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


def is_test_file(filename: str) -> bool:
    lower = filename.lower().lstrip("./")
    base = lower.rsplit("/", 1)[-1]
    if (
        lower.startswith(("tests/", "test/", "__tests__/", "spec/"))
        or "/tests/" in lower
        or "/test/" in lower
        or "/__tests__/" in lower
        or "/spec/" in lower
    ):
        return True
    return (
        base == "conftest.py"
        or (base.startswith("test_") and base.endswith(".py"))
        or base.endswith(("_test.py", "_test.go", ".test.ts", ".test.tsx", ".test.js", ".test.jsx"))
        or base.endswith((".spec.ts", ".spec.tsx", ".spec.js", ".spec.jsx"))
    )


def is_doc_file(filename: str) -> bool:
    lower = filename.lower().lstrip("./")
    base = lower.rsplit("/", 1)[-1]
    stem = base.split(".", 1)[0]
    return (
        lower.startswith(("docs/", "doc/"))
        or lower.endswith(DOC_EXTENSIONS)
        or base in DOC_BASENAMES
        or stem in DOC_BASENAMES
    )


def is_ignored_workflow(wf: dict[str, Any]) -> str | None:
    """Return a non-empty reason if this GitHub workflow_run is non-CI bot automation."""
    event = str(wf.get("event") or "").strip().lower()
    if event in IGNORED_EVENTS:
        return f"event '{event}' excluded"
    name = str(wf.get("name") or "").strip().lower()
    path = str(wf.get("path") or "").strip().lower()
    if name in IGNORED_WORKFLOW_NAMES or any(name.startswith(p) for p in IGNORED_WORKFLOW_PREFIXES):
        return f"workflow '{wf.get('name')}' excluded"
    if path.startswith("dynamic/"):
        return f"dynamic workflow '{path}' excluded"
    return None


def is_ignored_run_fields(trigger_type: str, workflow_name: str) -> bool:
    """Check stored Run fields against bot/non-CI filters."""
    ev = trigger_type.strip().lower()
    name = workflow_name.strip().lower()
    return (
        ev in IGNORED_EVENTS
        or name in IGNORED_WORKFLOW_NAMES
        or any(name.startswith(p) for p in IGNORED_WORKFLOW_PREFIXES)
    )


def normalize_workflow_name(raw_name: str | None, workflow_id: str | int | None = None) -> str:
    """Normalize dynamic PR/Dependabot suffixes (e.g. 'CI #1234', 'Tests (#PR)') for grouping."""
    fallback = f"workflow-{workflow_id if workflow_id is not None else 'ci'}"
    if not raw_name:
        return fallback[:80]
    cleaned = re.sub(r"\s*(?:\(#?(?:\d+|PR)\)|#(?:\d+|PR))\s*$", "", raw_name, flags=re.IGNORECASE)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return (cleaned or fallback)[:80]


def _is_default_branch(branch: str | None, repo_default_branch: str | None = None) -> int:
    if not branch:
        return 0
    b = branch.strip()
    if repo_default_branch and b == repo_default_branch.strip():
        return 1
    return int(b.lower() in DEFAULT_BRANCHES)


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
    touches_tests: int = 0
    docs_only: int = 0


def _summarize_files(files: list[dict[str, Any]], total_lines: int | None = None) -> CommitFeatures:
    filenames = [str(f.get("filename", "")) for f in files if f.get("filename")]
    files_changed = max(1, len(files)) if files else 1
    lines_changed = (
        int(total_lines)
        if (total_lines is not None and total_lines > 0)
        else sum(int(f.get("changes") or 0) for f in files)
    )
    touches_deps = int(any(is_dependency_file(fn) for fn in filenames))
    touches_ci = int(any(is_ci_config_file(fn) for fn in filenames))
    touches_tests = int(any(is_test_file(fn) for fn in filenames))
    docs_only = int(bool(filenames) and all(is_doc_file(fn) for fn in filenames))
    return CommitFeatures(
        files_changed=files_changed,
        lines_changed=max(0, lines_changed),
        touches_dependencies=touches_deps,
        touches_ci_config=touches_ci,
        touches_tests=touches_tests,
        docs_only=docs_only,
    )


class GitHubClient:
    """Thin GitHub REST API v3 client with per-PR/commit diff caching."""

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

    def _cache_key(self, full_name: str, sha: str | None, pr_number: int | None = None) -> tuple[str, str]:
        cache_id = f"pr:{pr_number}" if pr_number is not None else f"sha:{sha or ''}"
        return (full_name, cache_id)

    def has_cached_features(self, full_name: str, sha: str | None, pr_number: int | None = None) -> bool:
        return self._cache_key(full_name, sha, pr_number) in self._commit_cache

    def fetch_commit_features(
        self, full_name: str, sha: str | None, pr_number: int | None = None
    ) -> CommitFeatures:
        if not sha and pr_number is None:
            return CommitFeatures()
        key = self._cache_key(full_name, sha, pr_number)
        if key in self._commit_cache:
            return self._commit_cache[key]

        if pr_number is not None:
            pr_url = f"https://api.github.com/repos/{full_name}/pulls/{pr_number}/files"
            try:
                resp = self.client.get(pr_url, params={"per_page": 100}, headers=self._headers())
                if resp.status_code == 200:
                    files = resp.json()
                    if isinstance(files, list) and files:
                        feats = _summarize_files(files)
                        self._commit_cache[key] = feats
                        return feats
                else:
                    logger.warning(
                        "GitHub PR files request returned %s for %s#%s: %s",
                        resp.status_code,
                        full_name,
                        pr_number,
                        resp.text[:200],
                    )
            except Exception as exc:
                logger.warning("GitHub PR files fetch failed for %s#%s: %s", full_name, pr_number, exc)

        if not sha:
            return CommitFeatures()

        sha_key = (full_name, f"sha:{sha}")
        if sha_key in self._commit_cache:
            feats = self._commit_cache[sha_key]
            self._commit_cache[key] = feats
            return feats

        url = f"https://api.github.com/repos/{full_name}/commits/{sha}"
        try:
            resp = self.client.get(url, headers=self._headers())
            if resp.status_code != 200:
                logger.warning(
                    "GitHub commit request returned %s for %s@%s: %s",
                    resp.status_code,
                    full_name,
                    sha,
                    resp.text[:200],
                )
                return CommitFeatures()
            data = resp.json()
            files = data.get("files") or []
            stats = data.get("stats") or {}
            feats = _summarize_files(files, total_lines=int(stats.get("total") or 0))
            self._commit_cache[key] = feats
            self._commit_cache[sha_key] = feats
            return feats
        except Exception as exc:
            logger.warning("GitHub commit fetch failed for %s@%s: %s", full_name, sha, exc)
            return CommitFeatures()

    def fetch_queue_depth(self, full_name: str, exclude_run_id: str | None = None) -> int:
        url = f"https://api.github.com/repos/{full_name}/actions/runs"
        active_ids: set[str] = set()
        for status in ("queued", "in_progress"):
            try:
                resp = self.client.get(
                    url, params={"status": status, "per_page": 30}, headers=self._headers()
                )
                if resp.status_code != 200:
                    if resp.status_code in (403, 429):
                        logger.warning(
                            "GitHub queue depth (%s) returned %s for %s",
                            status,
                            resp.status_code,
                            full_name,
                        )
                    continue
                runs = resp.json().get("workflow_runs") or []
                for r in runs:
                    rid = str(r.get("id"))
                    if rid != exclude_run_id:
                        active_ids.add(rid)
            except Exception as exc:
                logger.warning("GitHub queue depth (%s) failed for %s: %s", status, full_name, exc)
        return len(active_ids)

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
    workspace_id: int = 1,
    fetch_queue: bool = True,
    repo_default_branch: str | None = None,
) -> tuple[Run, bool]:
    ext_id = str(wf["id"])
    attempt = int(wf.get("run_attempt") or 1)
    existing = db.scalar(
        select(Run).where(
            Run.workspace_id == workspace_id,
            Run.source == "github",
            Run.external_run_id == ext_id,
            Run.run_attempt == attempt,
        )
    )
    if existing is not None:
        return existing, False

    sha = wf.get("head_sha")
    pr_number = _extract_pr_number(wf)
    feats = gh.fetch_commit_features(repo_name, sha, pr_number=pr_number)
    queue_depth = gh.fetch_queue_depth(repo_name, exclude_run_id=ext_id) if fetch_queue else 0
    actor = (wf.get("triggering_actor") or wf.get("actor") or {}).get("login") or "unknown"
    started_at = _parse_utc(wf.get("run_started_at") or wf.get("created_at"))
    trigger = str(wf.get("event") or "push").lower()
    raw_wf_id = wf.get("workflow_id")
    wf_id = str(raw_wf_id)[:64] if raw_wf_id is not None else None
    wf_name = normalize_workflow_name(wf.get("name"), raw_wf_id)
    branch = wf.get("head_branch")
    default_branch = repo_default_branch or (wf.get("repository") or {}).get("default_branch")

    run = Run(
        workspace_id=workspace_id,
        source="github",
        external_run_id=ext_id,
        run_attempt=attempt,
        commit_sha=str(sha)[:64] if sha else None,
        branch=str(branch)[:120] if branch else None,
        html_url=str(wf.get("html_url"))[:500] if wf.get("html_url") else None,
        repo=repo_name[:80],
        workflow_id=wf_id,
        workflow_name=wf_name,
        trigger_type=trigger[:24],
        author=str(actor)[:40],
        files_changed=feats.files_changed,
        lines_changed=feats.lines_changed,
        touches_dependencies=feats.touches_dependencies,
        touches_ci_config=feats.touches_ci_config,
        queue_depth_at_start=queue_depth,
        is_default_branch=_is_default_branch(branch, default_branch),
        touches_tests=feats.touches_tests,
        docs_only=feats.docs_only,
        started_at=started_at,
    )
    db.add(run)
    db.commit()
    db.refresh(run)
    return run, True


def refresh_github_run_features(
    run: Run,
    repo_name: str,
    wf: dict[str, Any],
    gh: GitHubClient,
    *,
    repo_default_branch: str | None = None,
) -> bool:
    """Refresh pre-run metadata and PR/commit diff features on an existing GitHub run."""
    changed = False
    raw_wf_id = wf.get("workflow_id")
    wf_id = str(raw_wf_id)[:64] if raw_wf_id is not None else None
    if wf_id is not None and run.workflow_id != wf_id:
        run.workflow_id = wf_id
        changed = True

    branch = wf.get("head_branch") or run.branch
    if branch is not None:
        branch_str = str(branch)[:120]
        if run.branch != branch_str:
            run.branch = branch_str
            changed = True

    sha = wf.get("head_sha") or run.commit_sha
    if sha is not None:
        sha_str = str(sha)[:64]
        if run.commit_sha != sha_str:
            run.commit_sha = sha_str
            changed = True

    if wf.get("html_url"):
        html_url = str(wf.get("html_url"))[:500]
        if run.html_url != html_url:
            run.html_url = html_url
            changed = True

    if run.predictions:
        return changed

    wf_name = normalize_workflow_name(wf.get("name"), raw_wf_id)
    if run.workflow_name != wf_name:
        run.workflow_name = wf_name
        changed = True

    default_branch = repo_default_branch or (wf.get("repository") or {}).get("default_branch")
    is_default = _is_default_branch(branch, default_branch)
    if run.is_default_branch != is_default:
        run.is_default_branch = is_default
        changed = True

    pr_number = _extract_pr_number(wf)
    feats = gh.fetch_commit_features(repo_name, sha, pr_number=pr_number)
    if gh.has_cached_features(repo_name, sha, pr_number=pr_number):
        for attr, val in (
            ("files_changed", feats.files_changed),
            ("lines_changed", feats.lines_changed),
            ("touches_dependencies", feats.touches_dependencies),
            ("touches_ci_config", feats.touches_ci_config),
            ("touches_tests", feats.touches_tests),
            ("docs_only", feats.docs_only),
        ):
            if getattr(run, attr) != val:
                setattr(run, attr, val)
                changed = True

    return changed


def reconstruct_queue_depths(
    db: Session, repo_name: str, source: str = "github", workspace_id: int = 1
) -> int:
    """Causally backfill queue_depth_at_start from overlapping earlier finished runs."""
    runs = list(
        db.scalars(
            select(Run)
            .where(Run.workspace_id == workspace_id, Run.source == source, Run.repo == repo_name)
            .options(selectinload(Run.outcome), selectinload(Run.predictions))
            .execution_options(populate_existing=True)
            .order_by(Run.started_at.asc(), Run.id.asc())
        ).all()
    )
    if not runs:
        return 0

    active_finishes: list[datetime] = []
    updated = 0
    idx = 0
    n = len(runs)
    while idx < n:
        batch_start = runs[idx].started_at
        while active_finishes and active_finishes[0] <= batch_start:
            heapq.heappop(active_finishes)

        depth = len(active_finishes)
        j = idx
        while j < n and runs[j].started_at == batch_start:
            target = runs[j]
            if target.outcome is not None and not target.predictions and target.queue_depth_at_start != depth:
                target.queue_depth_at_start = depth
                updated += 1
            j += 1

        for k in range(idx, j):
            r = runs[k]
            if r.outcome is not None and r.outcome.finished_at > batch_start:
                heapq.heappush(active_finishes, r.outcome.finished_at)
        idx = j

    if updated:
        db.commit()
    return updated


def handle_workflow_run_webhook(
    db: Session,
    settings: Settings,
    payload: dict[str, Any],
    *,
    workspace_id: int | None = None,
    token_override: str | None = None,
    gh_client: GitHubClient | None = None,
    alert_http_client: httpx.Client | None = None,
) -> dict[str, Any]:
    """Process a GitHub ``workflow_run`` webhook event without target leakage."""
    wf = payload.get("workflow_run")
    if not isinstance(wf, dict):
        return {"status": "ignored", "reason": "not a workflow_run event"}

    repo_info = payload.get("repository") or wf.get("repository") or {}
    repo_name = repo_info.get("full_name") if isinstance(repo_info, dict) else None
    if not repo_name:
        return {"status": "ignored", "reason": "missing repository full_name"}

    ignored_reason = is_ignored_workflow(wf)
    if ignored_reason is not None:
        return {"status": "ignored", "reason": ignored_reason}

    ws_id = workspace_id if workspace_id is not None else ensure_public_workspace(db).id
    repo_default_branch = repo_info.get("default_branch") if isinstance(repo_info, dict) else None
    action = str(payload.get("action") or "")
    owns_gh = gh_client is None
    gh = gh_client or GitHubClient(token_override or settings.github_token)
    try:
        if action in {"requested", "in_progress"}:
            run, created = _upsert_github_run(
                db,
                repo_name,
                wf,
                gh,
                workspace_id=ws_id,
                fetch_queue=True,
                repo_default_branch=repo_default_branch,
            )
            scored = False
            alerts_sent = 0
            serving_model, _ = resolve_serving_model(db, ws_id, source="github")
            if not run.predictions and run.outcome is None and serving_model is not None:
                pred = predict_for_run(db, settings, run)
                scored = True
                deliveries = dispatch_alerts_for_prediction(
                    db,
                    settings,
                    run,
                    pred,
                    pr_number=_extract_pr_number(wf),
                    http_client=alert_http_client,
                    token_override=token_override,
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
            ext_id = str(wf["id"])
            attempt = int(wf.get("run_attempt") or 1)
            existing = db.scalar(
                select(Run).where(
                    Run.workspace_id == ws_id,
                    Run.source == "github",
                    Run.external_run_id == ext_id,
                    Run.run_attempt == attempt,
                )
            )
            if conclusion in IGNORED_CONCLUSIONS and existing is None:
                return {"status": "ignored", "reason": f"conclusion '{conclusion}' excluded"}

            run, created = _upsert_github_run(
                db,
                repo_name,
                wf,
                gh,
                workspace_id=ws_id,
                fetch_queue=False,
                repo_default_branch=repo_default_branch,
            )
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
    token_override: str | None = None,
    gh_client: GitHubClient | None = None,
    resync_features: bool = False,
) -> dict[str, int]:
    """Backfill historical workflow runs from GitHub Actions into the local database."""
    ws_id = integration.workspace_id
    owns_gh = gh_client is None
    gh = gh_client or GitHubClient(token_override or settings.github_token)
    try:
        raw_runs = gh.list_workflow_runs(integration.full_name, limit=limit)
        # Process oldest-first so started_at ordering is preserved cleanly
        raw_runs.sort(key=lambda r: r.get("run_started_at") or r.get("created_at") or "")
        synced = 0
        refreshed = 0
        skipped = 0
        serving_model, _ = resolve_serving_model(db, ws_id, source="github")
        for wf in raw_runs:
            if is_ignored_workflow(wf) is not None:
                skipped += 1
                continue
            status = str(wf.get("status") or "").lower()
            conclusion = str(wf.get("conclusion") or "").lower()
            ext_id = str(wf["id"])
            attempt = int(wf.get("run_attempt") or 1)
            existing = db.scalar(
                select(Run).where(
                    Run.workspace_id == ws_id,
                    Run.source == "github",
                    Run.external_run_id == ext_id,
                    Run.run_attempt == attempt,
                )
            )
            if status == "completed" and conclusion in IGNORED_CONCLUSIONS and existing is None:
                skipped += 1
                continue

            run, created = _upsert_github_run(
                db,
                integration.full_name,
                wf,
                gh,
                workspace_id=ws_id,
                fetch_queue=(status != "completed"),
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
            elif status != "completed" and not run.predictions and serving_model is not None:
                predict_for_run(db, settings, run)

            if created:
                synced += 1
            elif resync_features and refresh_github_run_features(run, integration.full_name, wf, gh):
                refreshed += 1
            else:
                skipped += 1

        if refreshed:
            db.commit()
        reconstruct_queue_depths(db, integration.full_name, source="github", workspace_id=ws_id)
        integration.last_synced_at = utcnow()
        db.commit()
        return {
            "synced": synced,
            "refreshed": refreshed,
            "skipped": skipped,
            "total_fetched": len(raw_runs),
        }
    finally:
        if owns_gh:
            gh.close()
