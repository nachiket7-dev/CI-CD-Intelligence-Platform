"""Command line tools.

python -m app.cli sweep --seeds 5     # same report every time: baseline vs candidate over seeds
python -m app.cli demo                # simulate, train, promote and add live runs in the local DB
"""

from __future__ import annotations

import argparse

from .config import Settings
from .db import Database
from .ml.pipeline import CANDIDATE_KINDS
from .realdata import run_and_save_realdata
from .services_ablation import create_ablation
from .services_data import (
    add_live_runs,
    ensure_public_workspace,
    finish_from_simulator,
    simulate_into_db,
)
from .services_models import predict_for_run, promote, train
from .services_results import generate_results_report
from .services_sweep import create_sweep, execute_sweep


def sweep(args: argparse.Namespace) -> None:
    settings = Settings.from_env()
    data = execute_sweep(
        settings,
        seeds=args.seeds,
        runs_per_scenario=args.runs,
        candidate=args.candidate,
    )
    print(f"Synthetic data. {args.seeds} seeds, {args.runs} runs per scenario, candidate={args.candidate}")
    print("Test-set scores on a time-ordered split (mean ± spread over seeds)\n")
    print(f"{'model':<12}{'PR-AUC':>16}{'Brier':>16}{f'recall@precision {settings.precision_target}':>30}")
    for name, r in data["metrics"].items():
        pr_str = f"{r['pr_auc']['mean']:.3f} ± {r['pr_auc']['spread']:.3f}"
        brier_str = f"{r['brier']['mean']:.3f} ± {r['brier']['spread']:.3f}"
        if r["recall"]["mean"] is not None:
            rec_str = f"{r['recall']['mean']:.3f} ± {r['recall']['spread']:.3f}"
        else:
            rec_str = "not reached"
        print(f"{name:<12}{pr_str:>16}{brier_str:>16}{rec_str:>30}")
    passed_s = data["passed_seeds"]
    print(f"\nPromotion gate passed on {passed_s} of {args.seeds} seeds (margin {settings.gate_margin}).")
    if "leave_one_out" in data and data["leave_one_out"]:
        print("\nLeave-one-scenario-out PR-AUC (mean ± spread over seeds):")
        print(f"{'held-out scenario':<20}{'majority':>16}{'logreg':>16}{'candidate':>16}")
        for row in data["leave_one_out"]:
            m_pr = f"{row['majority_pr_auc']['mean']:.3f} ± {row['majority_pr_auc']['spread']:.3f}"
            l_pr = f"{row['logreg_pr_auc']['mean']:.3f} ± {row['logreg_pr_auc']['spread']:.3f}"
            c_pr = f"{row['candidate_pr_auc']['mean']:.3f} ± {row['candidate_pr_auc']['spread']:.3f}"
            print(f"{row['scenario']:<20}{m_pr:>16}{l_pr:>16}{c_pr:>16}")


def demo(args: argparse.Namespace) -> None:
    settings = Settings.from_env()
    db = Database(settings.database_url)
    with db.session() as session:
        simulate_into_db(session, settings, None, args.runs, args.seed, pending=8)
        record = train(session, settings, "hist_gb", args.seed)
        print(f"Trained {record.version}: {record.status}. {record.gate['reason']}")
        if record.status == "candidate":
            promote(session, record)
            if args.showcase:
                scored_runs = add_live_runs(session, settings, 30, args.seed)
                for run in scored_runs:
                    predict_for_run(session, settings, run)
                    finish_from_simulator(session, run)
                drift_runs = add_live_runs(session, settings, 15, args.seed + 100, drift=True)
                for run in drift_runs:
                    predict_for_run(session, settings, run)
                sweep_rec = create_sweep(
                    session,
                    settings,
                    seeds=3,
                    runs_per_scenario=min(args.runs, 500),
                    candidate="hist_gb",
                )
                ablation_rec = create_ablation(
                    session,
                    settings,
                    seeds=2,
                    runs_per_scenario=min(args.runs, 500),
                    candidate="hist_gb",
                )
                print(
                    f"Promoted {record.version}, finished {len(scored_runs)} scored runs for Tracker, "
                    f"added {len(drift_runs)} drifted live runs, and saved sweep #{sweep_rec.id} "
                    f"+ ablation #{ablation_rec.id}."
                )
            else:
                for run in add_live_runs(session, settings, 5, args.seed):
                    predict_for_run(session, settings, run)
                print("Promoted it and added 5 scored live runs.")


def realdata_cli(args: argparse.Namespace) -> None:
    settings = Settings.from_env()
    db = Database(settings.database_url)
    with db.session() as session:
        record = run_and_save_realdata(
            session,
            settings,
            csv_path=args.path,
            candidate=args.candidate,
            max_rows=args.max_rows,
            seed=args.seed,
        )
        print(f"Loaded {record.total_rows:,} real-world runs from {args.path}")
        print(f"Dataset: {record.dataset_name} (DOI: {record.doi}, Licence: {record.licence})")
        print("\nAvailable contract features:")
        for feat in record.available_features:
            print(f"  - {feat}")
        print("\nUnbuildable contract features (NOT imputed):")
        for item in record.missing_contract_features:
            print(f"  - {item['feature']}: {item['reason']}")
        print(f"\nTime-ordered evaluation on real test split (candidate: {record.candidate}):")
        target_hdr = f"recall@prec {settings.precision_target}"
        print(f"{'model':<12}{'PR-AUC':>12}{'Brier':>12}{target_hdr:>26}")
        for name, m in record.metrics.items():
            pr_val = f"{m['pr_auc']:.3f}"
            brier_val = f"{m['brier']:.4f}"
            rec = m.get("recall_at_precision")
            rec_val = f"{rec:.3f}" if rec is not None else "not reached"
            print(f"{name:<12}{pr_val:>12}{brier_val:>12}{rec_val:>26}")
        gate = record.gate
        print(f"\nPromotion gate: {'PASSED' if gate['passed'] else 'REJECTED'}")
        print(f"Reason: {gate['reason']}")


def results_cli(args: argparse.Namespace) -> None:
    from pathlib import Path

    settings = Settings.from_env()
    db = Database(settings.database_url)
    with db.session() as session:
        output_path = Path(args.output) if args.output else None
        target_str = str(output_path or "docs/RESULTS.md")
        print(
            f"Regenerating {target_str} with {args.seeds} seeds, "
            f"{args.runs} runs/scenario, candidate={args.candidate}..."
        )
        generate_results_report(
            settings,
            seeds=args.seeds,
            runs_per_scenario=args.runs,
            candidate=args.candidate,
            realdata_path=args.realdata,
            db=session,
            output_path=output_path,
        )
        print(f"Successfully generated {target_str}.")


def sync_github_cli(args: argparse.Namespace) -> None:
    from sqlalchemy import select

    from .clock import utcnow
    from .integrations.github import sync_repository_runs
    from .orm import RepositoryIntegration

    settings = Settings.from_env()
    db = Database(settings.database_url)
    with db.session() as session:
        ws = ensure_public_workspace(session)
        repo = session.scalar(
            select(RepositoryIntegration).where(
                RepositoryIntegration.workspace_id == ws.id,
                RepositoryIntegration.full_name == args.repo,
            )
        )
        if repo is None:
            repo = RepositoryIntegration(
                workspace_id=ws.id,
                provider="github",
                full_name=args.repo,
                enabled=True,
                alert_threshold=0.5,
                created_at=utcnow(),
            )
            session.add(repo)
            session.commit()
            session.refresh(repo)

        summary = sync_repository_runs(session, settings, repo, limit=args.limit)
        print(
            f"Synced {args.repo}: {summary['synced']} new, "
            f"{summary['skipped']} skipped ({summary['total_fetched']} fetched)."
        )
        if args.train:
            record = train(session, settings, args.candidate, args.seed, source="github", workspace_id=ws.id)
            print(f"Trained {record.version} (github): {record.status}. {record.gate['reason']}")
            if record.status == "candidate":
                promote(session, record)
                print(f"Promoted {record.version} as active github model.")


def seed_research_cli(args: argparse.Namespace) -> None:
    settings = Settings.from_env()
    db = Database(settings.database_url)
    with db.session() as session:
        sweep_rec = create_sweep(
            session,
            settings,
            seeds=args.sweep_seeds,
            runs_per_scenario=args.runs,
            candidate=args.candidate,
        )
        ablation_rec = create_ablation(
            session,
            settings,
            seeds=args.ablation_seeds,
            runs_per_scenario=args.runs,
            candidate=args.candidate,
        )
        print(
            f"Saved sweep #{sweep_rec.id} ({sweep_rec.seeds} seeds, "
            f"{sweep_rec.runs_per_scenario} runs/scenario, {sweep_rec.candidate}) "
            f"and ablation #{ablation_rec.id} ({ablation_rec.seeds} seeds)."
        )


def reingest_github_cli(args: argparse.Namespace) -> None:
    from sqlalchemy import delete, select

    from .integrations.github import is_ignored_run_fields, sync_repository_runs
    from .orm import AlertDelivery, Outcome, Prediction, RepositoryIntegration, Run

    settings = Settings.from_env()
    db = Database(settings.database_url)
    with db.session() as session:
        ws = ensure_public_workspace(session)
        if args.clean_bots:
            gh_runs = list(
                session.scalars(select(Run).where(Run.source == "github", Run.workspace_id == ws.id)).all()
            )
            bot_ids = [r.id for r in gh_runs if is_ignored_run_fields(r.trigger_type, r.workflow_name)]
            if bot_ids:
                session.execute(delete(AlertDelivery).where(AlertDelivery.run_id.in_(bot_ids)))
                session.execute(delete(Prediction).where(Prediction.run_id.in_(bot_ids)))
                session.execute(delete(Outcome).where(Outcome.run_id.in_(bot_ids)))
                session.execute(delete(Run).where(Run.id.in_(bot_ids)))
                session.commit()
            print(f"Removed {len(bot_ids)} bot/non-CI GitHub runs.")

        repos = list(
            session.scalars(
                select(RepositoryIntegration)
                .where(RepositoryIntegration.workspace_id == ws.id)
                .order_by(RepositoryIntegration.id.asc())
            ).all()
        )
        for repo in repos:
            summary = sync_repository_runs(
                session,
                settings,
                repo,
                limit=args.limit,
                resync_features=args.resync_features,
            )
            print(
                f"Re-synced {repo.full_name}: {summary['synced']} new, "
                f"{summary.get('refreshed', 0)} refreshed, "
                f"{summary['skipped']} skipped ({summary['total_fetched']} fetched)."
            )

        if args.train and repos:
            record = train(session, settings, args.candidate, args.seed, source="github", workspace_id=ws.id)
            print(f"Trained {record.version} (github): {record.status}. {record.gate['reason']}")
            if record.status == "candidate":
                promote(session, record)
                print(f"Promoted {record.version} as active github model.")


def main() -> None:
    parser = argparse.ArgumentParser(prog="app.cli")
    sub = parser.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("results", help="regenerate docs/RESULTS.md from real benchmark runs")
    p.add_argument("--seeds", type=int, default=5, help="number of seeds to evaluate")
    p.add_argument("--runs", type=int, default=1000, help="runs per scenario")
    p.add_argument("--candidate", choices=CANDIDATE_KINDS, default="hist_gb")
    p.add_argument("--realdata", type=str, default=None, help="path to real-world dataset CSV")
    p.add_argument("--output", type=str, default=None, help="custom output path for RESULTS.md")
    p.set_defaults(func=results_cli)
    p = sub.add_parser("sweep", help="baseline vs candidate over several seeds, in memory")
    p.add_argument("--seeds", type=int, default=5)
    p.add_argument("--runs", type=int, default=1000, help="runs per scenario")
    p.add_argument("--candidate", choices=CANDIDATE_KINDS, default="hist_gb")
    p.set_defaults(func=sweep)
    p = sub.add_parser("demo", help="fill the local database with a ready-to-use demo")
    p.add_argument("--seed", type=int, default=42)
    p.add_argument("--runs", type=int, default=1000, help="runs per scenario")
    p.add_argument(
        "--showcase",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="populate tracker reliability, drift runs, sweep, and ablation reports",
    )
    p.set_defaults(func=demo)
    p = sub.add_parser("realdata", help="evaluate on public real-world CI/CD dataset")
    p.add_argument("path", help="path to real data CSV file")
    p.add_argument("--candidate", choices=CANDIDATE_KINDS, default="hist_gb")
    p.add_argument("--max-rows", type=int, default=None, help="maximum rows to load")
    p.add_argument("--seed", type=int, default=42)
    p.set_defaults(func=realdata_cli)
    p = sub.add_parser("sync-github", help="sync real GitHub Actions runs for owner/repo")
    p.add_argument("repo", help="GitHub repository in owner/repo format")
    p.add_argument("--limit", type=int, default=300, help="maximum runs to fetch")
    p.add_argument("--train", action="store_true", help="train and promote a model after syncing")
    p.add_argument("--candidate", choices=CANDIDATE_KINDS, default="hist_gb")
    p.add_argument("--seed", type=int, default=42)
    p.set_defaults(func=sync_github_cli)
    p = sub.add_parser(
        "reingest-github",
        help="clean non-CI bot runs and re-sync connected GitHub repositories",
    )
    p.add_argument("--clean-bots", action="store_true", help="delete existing bot/non-CI GitHub runs first")
    p.add_argument(
        "--resync-features",
        action="store_true",
        help="refresh pre-run metadata and diff features on existing GitHub runs",
    )
    p.add_argument("--limit", type=int, default=300, help="maximum runs to fetch per repository")
    p.add_argument("--train", action="store_true", help="retrain and promote github model after re-sync")
    p.add_argument("--candidate", choices=CANDIDATE_KINDS, default="hist_gb")
    p.add_argument("--seed", type=int, default=42)
    p.set_defaults(func=reingest_github_cli)
    p = sub.add_parser(
        "seed-research",
        help="persist multi-seed sweep and ablation reports without modifying runs",
    )
    p.add_argument("--sweep-seeds", type=int, default=3)
    p.add_argument("--ablation-seeds", type=int, default=2)
    p.add_argument("--runs", type=int, default=500, help="runs per scenario")
    p.add_argument("--candidate", choices=CANDIDATE_KINDS, default="hist_gb")
    p.set_defaults(func=seed_research_cli)
    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
