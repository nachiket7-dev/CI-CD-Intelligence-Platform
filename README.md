# CI/CD Intelligence Platform

Estimate how likely a CI run is to fail **before it finishes**, and show why.

**Live demo:** [https://ci-cd-intelligence.onrender.com](https://ci-cd-intelligence.onrender.com) — synced with live GitHub Actions workflow runs (`fastapi/fastapi`, `pallets/flask`), with one-click presets in **Risk check** (`/predict`) open to all visitors, plus **Sign in with GitHub** personal workspaces where users can connect their own public repositories and score runs with either the **Shared platform model** or a **Custom workspace model**.

A model trained strictly on pre-run metadata (commit/PR churn, changed test/docs/dependency/CI files, retry attempt, branch, rolling workflow/repository failure streaks, and causal concurrency queue depth) scores incoming CI runs before they finish. A promotion gate decides whether a candidate model may serve. Serialized model bundles persist directly in PostgreSQL (`BYTEA`) alongside their disk cache so predictions survive container restarts. A five-destination Console UI shows overview (`/`), runs (`/runs`), interactive risk checks (`/predict`), operational accuracy/drift/webhooks (`/monitor`), and model governance (`/models`).

> **Data provenance:** Live views display synced GitHub Actions telemetry (`source=github`); sandbox and benchmark reports in [docs/RESULTS.md](docs/RESULTS.md) use synthetic runs from the seeded simulator (`source=simulator`). Both are strictly isolated and labelled in the UI.

Free stack: Python, FastAPI, PostgreSQL / SQLite, scikit-learn, React, Tailwind CSS v4.

## Architecture & Measured Profile

```mermaid
flowchart LR
    subgraph Identity ["Workspaces & Access"]
        VIS["Public Showcase Visitor"] --> WSP["Workspace: public"]
        GHU["Sign in with GitHub (OAuth)"] --> WSU["Workspace: gh-<user> (Max 2 repos)"]
    end

    subgraph Ingest ["Causal Ingestion & Feature Contract"]
        WSP --> SYNC["GitHub Webhook / Sync (Bot-filtered, workflow_id, causal queue depth)"]
        WSU --> SYNC
        SYNC --> FEAT["Strict Pre-Run Features (contract.py + PR diff + rolling streaks)"]
    end

    subgraph MLOps ["Gated Training & Serving"]
        FEAT --> SPLIT["Time-Ordered Split + Calibration + Gate"]
        SPLIT --> REG["Postgres Model Registry + Compressed BYTEA Artifact"]
        REG --> SCORE["Shared Global or Custom Model Scoring + Occlusion Signals"]
    end

    subgraph UI ["5-Destination Console UI"]
        SCORE --> CONSOLE["Overview (/) · Runs (/runs) · Risk check (/predict) · Monitor (/monitor) · Models (/models)"]
        SCORE --> ALERTS["Slack / Discord / Sticky GitHub PR Comment"]
    end
```

- **Measured inference footprint:** On synthetic benchmark runs (`seed=42`, `hist_gb`), single-run risk scoring plus feature-occlusion attribution (`top_signals`) averages **9.10 ms** in-process, with compressed model bundles weighing **107.6 KB** inside PostgreSQL `BYTEA`.
- **Top-K triage capture:** Across the `seed=42` time-ordered test split, flagging the riskiest **15%** of builds captures **33.3%** of failing runs (**2.22×** lift over random selection; overall multi-seed PR-AUC **0.365 ± 0.053** across 5 seeds in [docs/RESULTS.md](docs/RESULTS.md)).

## Quick start

You need Python 3.11+ and Node 22+.

```bash
# 1. Backend
cd backend
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
python -m app.cli demo            # simulate runs, train, promote, populate Tracker/Drift/Sweep/Ablation
uvicorn app.main:app --reload     # API on http://localhost:8000 (docs at /docs)

# 2. Frontend, in a second terminal
cd frontend
npm install
npm run dev                       # http://localhost:5173
```

No backend yet? `npm run dev:mock` runs the whole UI on in-memory sample data.

Try it:
- **Overview (`/`) & Runs (`/runs`)**: Start with live telemetry, a prediction specimen, and the 4-step starter guide on `/`, then open `/runs` to view the executive status bar and click into any run for its pre-run causal trail and occlusion signals.
- **Risk check (`/predict`)**: Click a 1-click PR preset (*Routine small PR*, *Dependency upgrade*, *High-churn queue spike*) to inspect predicted risk, alert threshold check, and driving signals.
- **Monitor (`/monitor`)**: Track live calibration accuracy (`?tab=accuracy`), PSI/KS input drift (`?tab=drift`), and repository webhooks/alerts (`?tab=integrations`).
- **Models (`/models`)**: Review gate checks (`?tab=summary`), threshold trade-offs (`?tab=evaluation`), and multi-seed/ablation/real-data benchmarks (`?tab=research`).

## How it works

| Step | What happens | Where |
|---|---|---|
| Simulate | Four scenarios (stable, risky dependencies, flaky workflows, busy queue) produce runs with a hidden outcome. Same seed, same data. | `backend/app/simulator`, `backend/scenarios/*.json` |
| Contract | Written list of allowed pre-run inputs (commit size, test/docs/dependency/CI flags, retry attempt, branch, streaks, queue depth) and forbidden post-run fields. | `backend/app/contract.py` |
| Features | Pre-run fields plus causally ordered rolling rates/streaks from runs that had already finished. | `backend/app/ml/features.py` |
| Split | Strict time-ordered train (60%), validation (20%), and test (20%). Never shuffled. | `backend/app/ml/split.py` |
| Train and compare | Majority-class and logistic regression baselines against gradient boosting, random forest, or weak stump candidates with guarded Platt calibration. | `backend/app/ml/pipeline.py` |
| Gate | Candidate must beat the best baseline on PR-AUC by margin, maintain rare-event-aware calibration, and satisfy the leakage contract. | `backend/app/ml/gate.py` |
| Persist & Serve | Bundles serialize to both disk cache and PostgreSQL `BYTEA`; predictions score before completion and compare against immutable later outcomes. | `backend/app/services_models.py`, `backend/app/ml/registry.py` |
| Explain | Per-run signal attributions computed by single-feature occlusion against training medians/modes. | `backend/app/ml/explain.py` |

## Commands

| Task | Command |
|---|---|
| Backend tests & lint | `cd backend && python -m pytest && ruff check app tests && ruff format --check app tests` |
| Seed local showcase | `cd backend && python -m app.cli demo` (use `--no-showcase` for fast minimal seed) |
| Clean bot noise & re-sync GitHub | `cd backend && python -m app.cli reingest-github --clean-bots --train` |
| Sync a single GitHub repo | `cd backend && python -m app.cli sync-github owner/repo --limit 300 --train` |
| Baseline vs candidate sweep | `cd backend && python -m app.cli sweep --seeds 5` |
| Regenerate `docs/RESULTS.md` | `cd backend && python -m app.cli results --seeds 5 --runs 1000` |
| Database migrations | `cd backend && alembic upgrade head` |
| Frontend checks | `cd frontend && npm run typecheck && npm test && npm run build` |
| Design lint (Hallmark) | `bash scripts/setup-hallmark.sh --local && cd frontend && npm run slop` |
| Playwright E2E checks | `cd frontend && npm run test:e2e` |

## API

| Endpoint | Purpose |
|---|---|
| `GET /api/health` | Health summary, run counts, active model & threshold |
| `GET /api/auth/session`, `GET /api/auth/github/login` | Session status and optional GitHub OAuth sign-in |
| `GET/PATCH /api/workspaces/current` | Read workspace webhook config or switch `"shared"` vs `"custom"` model mode |
| `GET /api/runs`, `GET /api/runs/{id}` | List and inspect runs, causal trails, signals, and outcomes |
| `POST /api/runs/{id}/predict`, `/finish`, `/outcome` | Score a pending run or record outcomes |
| `POST /api/predict` | Score hypothetical pre-run metadata (post-run fields rejected with `422`) |
| `POST /api/models/train` | Train baselines + candidate and run gate (`?wait=false` for background job) |
| `POST /api/models/{id}/promote`, `PATCH /api/models/{id}/threshold` | Promote a gate-passing candidate or adjust alert threshold |
| `GET /api/reports/latest`, `/sweeps/latest`, `/ablation`, `/realdata` | Model evaluation, multi-seed sweeps, ablation, and public dataset checks |
| `GET /api/tracker` | Live prediction reliability and calibration against outcomes |
| `GET /api/drift` | PSI and Kolmogorov-Smirnov feature drift against the training window |
| `GET /api/integrations/github/available`, `GET/POST /api/integrations/github/repos` | List signed-in user GitHub repos, register repos, configure Slack/Discord/sticky PR comments |
| `POST /api/integrations/github/repos/{id}/sync` | Backfill GitHub runs with bot filtering, PR file diffs, and causal concurrency |
| `POST /api/webhooks/github`, `/api/webhooks/github/{workspace_slug}` | Signed (`X-Hub-Signature-256`) GitHub `workflow_run` ingestion |
| `GET /api/jobs/{id}` | Poll background sync, training, sweep, or ablation job progress |

### GitHub Action Integration Recipe

See [.github/workflows/ci-risk-check.yml](.github/workflows/ci-risk-check.yml) for a copy-paste workflow that calls `POST /api/predict?source=github` on pull requests and logs the failure risk & top drivers without blocking merges.

## Deployment (Docker Compose & Render)

Run the full PostgreSQL + FastAPI + Nginx stack locally:

```bash
cp .env.example .env
docker compose up --build
```

- Frontend: http://localhost:5173
- Backend API: http://localhost:8000 (docs at `/docs`)

Or deploy directly to Render using [render.yaml](render.yaml) and [Dockerfile.render](Dockerfile.render) (`alembic upgrade head` runs at container boot before `uvicorn` binds `$PORT`):

- Set `CI_INTEL_GITHUB_CLIENT_ID`, `CI_INTEL_GITHUB_CLIENT_SECRET`, and `CI_INTEL_ADMIN_GITHUB_LOGIN` in Render to enable **Sign in with GitHub** workspaces (optional `CI_INTEL_GITHUB_OAUTH_SCOPE=read:user public_repo`). Without those variables, legacy operator token login (`CI_INTEL_ADMIN_TOKEN`) remains available.
- After upgrading an existing Render PostgreSQL database, run `python -m app.cli reingest-github --clean-bots --train` once so historical bot noise is purged, queue concurrency is causally reconstructed, and `ModelRecord.artifact_bytes` is stored in Postgres.

## Building the UI further with other coding tools

The UI follows [Hallmark](https://github.com/Nutlope/hallmark), governed by [DESIGN.md](DESIGN.md) (Console graphite colourway, 4 to 5 top-bar destinations, flat hairline surfaces), [AGENTS.md](AGENTS.md), and `/design` (dev-only component showroom). Verify with `npm run dev:mock` and `npm run slop`.

## Layout

```text
backend/    FastAPI, SQLAlchemy, Alembic, scikit-learn. Tests in backend/tests.
frontend/   React 18, Vite, TypeScript, Tailwind v4, Playwright E2E.
docs/       Benchmark report (RESULTS.md) and UI briefs.
scripts/    Hallmark setup and design-lint runner.
DESIGN.md   Locked design system.      AGENTS.md   Rules for coding agents.
```

## Honest limits

- The simulator is a parameterized stochastic model, so strong synthetic metrics do not imply identical discrimination on unmodeled external repositories.
- Top signals come from single-feature occlusion on model inputs — they describe model associations, not proven root causes.
- Real-world upstream polling only sees completed runs (`0` pre-outcome tracker pairs) unless a repository webhook fires on `workflow_run` `requested`/`in_progress` events.
