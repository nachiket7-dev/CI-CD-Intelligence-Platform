# CI/CD Intelligence Platform

Estimate how likely a CI run is to fail **before it finishes**, and show why.

**Live demo:** [https://ci-cd-intelligence.onrender.com](https://ci-cd-intelligence.onrender.com) — synced with live GitHub Actions workflow runs (`fastapi/fastapi`, `pallets/flask`) and real-time webhook scoring, with a rate-limited **Risk check** (`/predict`) open to visitors and mutating controls guarded by operator authentication.

A model trained strictly on pre-run metadata (commit churn, changed dependency/CI files, rolling workflow & author failure rates, queue depth) scores incoming CI runs before they finish. A promotion gate decides whether a candidate model may serve. A dashboard shows each score, its occlusion signals, drift monitoring, and later how predictions compared with reality. A seeded simulator sandbox is also included for reproducible multi-seed benchmarks and leakage testing.

> **Data provenance:** Live views display real synced GitHub Actions runs (`source=github`); sandbox and benchmark reports in `docs/RESULTS.md` use synthetic simulator runs (`source=simulator`). Both are strictly isolated and labelled in the UI.

Free tools only: Python, FastAPI, PostgreSQL / SQLite, scikit-learn, React, Tailwind CSS v4.

## Quick start

You need Python 3.11+ and Node 22+.

```bash
# 1. Backend
cd backend
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
python -m app.cli demo            # simulate 4,000 runs, train, promote, add scored live runs
uvicorn app.main:app --reload     # API on http://localhost:8000 (docs at /docs)

# 2. Frontend, in a second terminal
cd frontend
npm install
npm run dev                       # http://localhost:5173
```

No backend yet? `npm run dev:mock` runs the whole UI on in-memory sample data.

Try it: open **Runs**, filter to Running, open a run, choose **Score this run**, then **Finish run**. Open **Tracker** to see the prediction beside the outcome. Open **Models**, train the "deliberately weak" candidate, and watch the gate reject it.

## How it works

| Step | What happens | Where |
|---|---|---|
| Simulate | Four scenarios (stable, risky dependencies, flaky workflows, busy queue) produce runs with a hidden outcome. Same seed, same data. | `backend/app/simulator`, `backend/scenarios/*.json` |
| Contract | A written list of allowed pre-run features, and of forbidden post-run fields. | `backend/app/contract.py` |
| Features | Pre-run fields plus rolling rates from runs that had already finished. | `backend/app/ml/features.py` |
| Split | Time-ordered train, validation and test. Never shuffled. | `backend/app/ml/split.py` |
| Train and compare | Majority-class and logistic regression baselines against a candidate (gradient boosting by default), with calibration. | `backend/app/ml/pipeline.py` |
| Gate | The candidate must beat the best baseline on PR-AUC by a margin, with no worse calibration and a clean contract. | `backend/app/ml/gate.py` |
| Serve and record | Score a pending run before it finishes, record the real outcome later, never edit the score. | `backend/app/services_models.py` |
| Explain | Per-run signals by occlusion: what the risk would be if a feature had its typical value. | `backend/app/ml/explain.py` |

## Commands

| Task | Command |
|---|---|
| Backend tests | `cd backend && python -m pytest` |
| Baseline vs candidate over seeds | `python -m app.cli sweep --seeds 5` |
| Database migrations (autogenerate) | `cd backend && alembic revision --autogenerate -m "description"` |
| Database migrations (upgrade) | `cd backend && alembic upgrade head` |
| Lint and format | `ruff check app tests && ruff format app tests` |
| Frontend checks | `cd frontend && npm run typecheck && npm test && npm run build` |
| Design lint (Hallmark) | `bash scripts/setup-hallmark.sh --local && cd frontend && npm run slop` |

## API

| Endpoint | Purpose |
|---|---|
| `POST /api/simulate` | Replace runs with a fresh simulated dataset |
| `POST /api/simulate/live` | Add pending runs, scored on arrival if a model is active |
| `GET /api/runs`, `GET /api/runs/{id}` | List and read runs, with risk, signals and trail |
| `POST /api/runs/{id}/predict` | Score a pending run (finished runs are refused) |
| `POST /api/runs/{id}/finish` | Demo helper: reveal the simulated result and record it |
| `POST /api/runs/{id}/outcome` | Record a real outcome |
| `POST /api/predict` | Score an ad hoc run from pre-run fields. Post-run fields get a 422 |
| `POST /api/models/train` | Train baselines and a candidate, then run the gate |
| `POST /api/models/{id}/promote` | Make a gate-passing candidate the active model |
| `GET /api/reports/latest` | Evaluation report: metrics, curves, thresholds, importances |
| `GET /api/tracker` | Prediction against reality |
| `POST /api/webhooks/github` | Signed (`X-Hub-Signature-256`) GitHub `workflow_run` ingestion & live scoring |
| `GET/POST /api/integrations/github/repos` | Register repositories, alert thresholds, and Slack/Discord/PR comment channels |
| `POST /api/integrations/github/repos/{id}/sync` | Backfill historical GitHub Actions workflow runs in a background job |
| `GET /api/drift` | PSI and Kolmogorov-Smirnov drift comparison against the training window |

## Building the UI further with other coding tools

The UI follows [Hallmark](https://github.com/Nutlope/hallmark), a design skill for AI coding assistants. This repo is set up so any agent produces screens that match:

- `DESIGN.md` is the locked design system (the Console theme, graphite). Agents defer to it.
- `AGENTS.md` and `CLAUDE.md` are the rules and commands agents read automatically.
- `/design` is a living style guide of every component in every state (development only).
- `npm run dev:mock` lets you build UI with no backend running.
- `npm run slop` runs Hallmark's design linter and fails on generic, generated-looking patterns.
- `docs/UI_BRIEFS.md` has ready-to-paste prompts for common next steps.

## Deployment (Docker Compose & Render)

Run the full PostgreSQL + FastAPI + Nginx stack locally with:

```bash
cp .env.example .env
docker compose up --build
```

- Frontend: http://localhost:5173
- Backend API: http://localhost:8000 (docs at `/docs`)

Or deploy directly to Render using the 1-click blueprint in [render.yaml](render.yaml) and [Dockerfile.render](Dockerfile.render). Everything still runs locally with SQLite without Docker, and CI does not require Docker.

## Optional MLflow Tracking

MLflow experiment tracking is **optional and off by default**. It runs against a local file store with no server needed:

1. Install MLflow in the backend: `pip install mlflow`
2. Enable tracking via environment variable: `export CI_ENABLE_MLFLOW=true`
3. Train a candidate: each run logs its algorithm hyperparameters, gate decision, evaluation metrics (PR-AUC, Brier score), and the serialized model artifact into `backend/data/mlruns`.
4. Inspect runs with the MLflow UI: `cd backend && mlflow ui` (on http://localhost:5000).

CI and tests do not require MLflow.

## Layout

```text
backend/    FastAPI, SQLAlchemy, scikit-learn. Tests in backend/tests.
frontend/   React 18, Vite, TypeScript, Tailwind v4.
docs/       UI briefs for coding tools.
scripts/    Hallmark setup and the design-lint runner.
DESIGN.md   Locked design system.      AGENTS.md   Rules for coding agents.
```

## Results

Evaluation reports are compiled from benchmark runs across multi-seed sweeps, held-out scenarios, feature ablations, and public real-world datasets:

- **Benchmark Report**: See [docs/RESULTS.md](docs/RESULTS.md) for full empirical scores across seeds, spread figures, and analysis against each success measure.
- **Regenerate Results**: Run `python -m app.cli results --seeds 5 --runs 1000` to re-execute all benchmarks and regenerate `docs/RESULTS.md` directly from script outputs without hand-typed numbers.
- **Limits**: All benchmark metrics are computed from synthetic runs generated by the seeded simulator. They show that the pipeline, contract enforcer, calibration, and gate function as specified, but do not imply identical discriminative performance in unmodeled production repositories.

## Honest limits and next steps

- The simulator is a noisy logistic model with a few interactions, so logistic regression is a strong baseline and the gate rejects some candidates. That is the gate working. Run `python -m app.cli sweep` to see the pass rate over seeds.
- Database schema is managed with Alembic migrations and automatically upgrades on app start for SQLite. Generate new revisions with `alembic revision --autogenerate`.
- Optional extensions built: GitHub Actions webhook & REST sync (`/integrations`), interactive Risk check (`/predict`), Data drift view (`/drift`), MLflow tracking, operator authentication, Slack/Discord/PR-comment alerts, and PostgreSQL + Docker Compose deployment.
- Top signals describe the model, not proven causes of a failure.
# CI-CD-Intelligence-Platform
