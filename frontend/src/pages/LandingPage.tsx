import { Link } from "react-router-dom";

import { RunStatusBadge } from "@/components/ui/Badge";
import { DataState, EmptyState } from "@/components/ui/DataState";
import { Panel } from "@/components/ui/Panel";
import { SkeletonRows } from "@/components/ui/Skeleton";
import { Stat, StatRow } from "@/components/ui/Stat";
import { formatDecimal, formatPercent } from "@/lib/format";
import { useAuthSession, useHealth, useReport, useRuns } from "@/lib/hooks";
import type { Run } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";

const ARCHITECTURE_STEPS = [
  {
    index: "01",
    title: "Collect pre-run signals",
    body: "Changed files, line churn, dependency, CI, test and docs flags, retry attempt, author and workflow failure streaks, and causal queue concurrency.",
  },
  {
    index: "02",
    title: "Block future leakage",
    body: "The feature contract refuses post-run duration and exit logs; training always runs on chronological 60 / 20 / 20 splits.",
  },
  {
    index: "03",
    title: "Calibrate, gate and persist",
    body: "Candidate gradient boosting models must beat baselines on PR-AUC and calibration; compressed joblib bundles persist in PostgreSQL.",
  },
  {
    index: "04",
    title: "Score, monitor and explain",
    body: "Sub-10 ms single-run scoring with feature occlusion explanations, out-of-sample reliability curves, PSI and KS drift checks, and sticky PR comments.",
  },
];

const STARTER_STEPS = [
  {
    index: "01",
    title: "Inspect caught CI failures",
    body: "Review held-out evaluation risk scores beside real passed and failed builds and open their causal timelines.",
    to: "/runs?status=failed",
    action: "Open failed runs",
  },
  {
    index: "02",
    title: "Test a hypothetical or real PR",
    body: "Click one-click presets or replay a recent run to see predicted failure probability and driving signals.",
    to: "/predict",
    action: "Open Risk check",
  },
  {
    index: "03",
    title: "Check accuracy, drift and webhooks",
    body: "Inspect out-of-sample calibration curves, input distribution stability, and connected repository webhooks.",
    to: "/monitor",
    action: "Open Monitor",
  },
  {
    index: "04",
    title: "Review gate checks or connect your repo",
    body: "Compare candidate models against baselines or sign in with GitHub to switch to your own workspace model.",
    to: "/models",
    action: "Open Models",
  },
];

function pickSpecimenRun(items: Run[]): Run | null {
  const scored = items.filter((r) => r.risk !== null || (r.backtest_risk ?? null) !== null);
  if (scored.length === 0) return null;
  const failedScored = scored.filter((r) => r.status === "failed");
  if (failedScored.length > 0) {
    return failedScored.reduce((best, r) => {
      const bestScore = best.risk ?? best.backtest_risk ?? 0;
      const curScore = r.risk ?? r.backtest_risk ?? 0;
      return curScore > bestScore ? r : best;
    });
  }
  return scored[0];
}

export function LandingPage() {
  const health = useHealth();
  const session = useAuthSession();
  const { workspace, hasUser } = useWorkspace();

  const activeSource =
    workspace === "mine" || health.data?.mode === "live"
      ? "github"
      : (health.data?.active_model_source ?? undefined);

  const report = useReport(undefined, activeSource);
  const runs = useRuns({ source: activeSource, core_only: true, limit: 25 });

  const githubOAuthEnabled = Boolean(session.data?.github_oauth_enabled);
  const user = session.data?.user ?? null;

  const withWs = (path: string) => {
    if (!hasUser) return path;
    return path.includes("?") ? `${path}&ws=${workspace}` : `${path}?ws=${workspace}`;
  };

  return (
    <div className="space-y-8">
      <section className="grid items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="space-y-4">
          <h1 className="max-w-[20ch]">Catch CI failures before a run finishes</h1>
          <p className="max-w-[60ch] text-ink-2">
            Strict pre-run failure prediction powered by commit churn, workflow streaks, and queue concurrency. Every model is calibrated, gate-checked, and persisted before outcomes exist.
          </p>
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Link
              to={withWs("/predict")}
              className="inline-flex h-9 items-center justify-center rounded-pill bg-accent px-4 text-sm font-medium whitespace-nowrap text-accent-ink no-underline transition-colors duration-(--dur-micro) hover:opacity-90 active:opacity-80 pointer-coarse:h-11"
            >
              Try Risk check
            </Link>
            <Link
              to={withWs("/runs")}
              className="inline-flex h-9 items-center justify-center rounded-pill border border-rule-2 px-4 text-sm font-medium whitespace-nowrap text-ink no-underline transition-colors duration-(--dur-micro) hover:bg-paper-3 active:bg-paper pointer-coarse:h-11"
            >
              Browse CI runs
            </Link>
            {githubOAuthEnabled && !user && (
              <a
                href={`/api/auth/github/login?next=${encodeURIComponent("/monitor?tab=integrations")}`}
                className="inline-flex h-9 items-center justify-center rounded-pill border border-rule-2 px-4 text-sm font-medium whitespace-nowrap text-ink no-underline transition-colors duration-(--dur-micro) hover:bg-paper-3 active:bg-paper pointer-coarse:h-11"
              >
                Sign in with GitHub
              </a>
            )}
          </div>
        </div>

        <Panel title="Live prediction specimen">
          <DataState
            query={runs}
            skeleton={<SkeletonRows rows={4} label="Loading prediction specimen" />}
            isEmpty={(d) => pickSpecimenRun(d.items) === null}
            empty={
              <EmptyState
                title="No scored specimen yet"
                body="Generate a dataset or connect a repository to inspect a live prediction receipt."
                action={
                  <Link to={withWs("/runs")} className="text-sm font-medium text-accent hover:underline">
                    Browse CI runs
                  </Link>
                }
              />
            }
          >
            {(data) => {
              const specimen = pickSpecimenRun(data.items)!;
              const score = specimen.risk ?? specimen.backtest_risk ?? 0;
              const isEval = specimen.risk === null && (specimen.backtest_risk ?? null) !== null;
              return (
                <div className="space-y-4">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="num font-outlier text-display text-cool">{formatPercent(score)}</p>
                      <p className="text-xs text-muted">
                        {isEval ? "Out-of-sample test score" : "Pre-run score"}
                      </p>
                    </div>
                    <RunStatusBadge status={specimen.status} />
                  </div>
                  <div className="space-y-1 border-t border-rule pt-3">
                    <p className="text-sm font-medium text-ink">{specimen.repo}</p>
                    <p className="text-sm text-ink-2">{specimen.workflow_name}</p>
                  </div>
                  <dl className="m-0 grid grid-cols-2 gap-4 border-t border-rule pt-3 text-sm">
                    <div>
                      <dt className="text-xs text-muted">Lines changed</dt>
                      <dd className="num mt-0.5 font-outlier text-ink-2">{specimen.lines_changed}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted">Queue depth</dt>
                      <dd className="num mt-0.5 font-outlier text-ink-2">{specimen.queue_depth_at_start}</dd>
                    </div>
                  </dl>
                  <div className="border-t border-rule pt-3">
                    <Link
                      to={withWs(`/runs/${specimen.id}`)}
                      className="text-sm font-medium text-accent hover:underline"
                    >
                      Open full receipt
                    </Link>
                  </div>
                </div>
              );
            }}
          </DataState>
        </Panel>
      </section>

      <Panel>
        <DataState query={health} skeleton={<SkeletonRows rows={2} label="Loading live metrics" />}>
          {(h) => {
            const cand = report.data?.model.metrics.candidate;
            const maj = report.data?.model.metrics.majority;
            const log = report.data?.model.metrics.logreg;
            const bestBaselinePrAuc =
              maj && log ? Math.max(maj.pr_auc, log.pr_auc) : null;
            return (
              <StatRow>
                <Stat
                  label="Active model"
                  value={h.active_model ?? "None"}
                  tone={h.active_model ? "cool" : "ink"}
                  note={
                    h.active_model_threshold != null
                      ? `Alert threshold ${formatPercent(h.active_model_threshold)}`
                      : undefined
                  }
                />
                <Stat
                  label="Tracked runs"
                  value={h.runs.total.toLocaleString()}
                  note={`${h.runs.passed.toLocaleString()} passed, ${h.runs.failed.toLocaleString()} failed`}
                />
                <Stat
                  label="Top-15% capture"
                  value={cand?.recall_at_top_15 != null ? formatPercent(cand.recall_at_top_15) : "n/a"}
                  tone={cand?.recall_at_top_15 != null ? "cool" : "ink"}
                  note={
                    cand?.lift_at_top_15 != null
                      ? `${cand.lift_at_top_15.toFixed(1)}x lift over random`
                      : undefined
                  }
                />
                <Stat
                  label="PR-AUC vs baseline"
                  value={cand ? formatDecimal(cand.pr_auc) : "n/a"}
                  note={
                    bestBaselinePrAuc !== null
                      ? `vs ${formatDecimal(bestBaselinePrAuc)} best baseline`
                      : "Train a model to compare"
                  }
                />
              </StatRow>
            );
          }}
        </DataState>
      </Panel>

      <section aria-labelledby="architecture-heading" className="space-y-3">
        <h2 id="architecture-heading">Zero-leakage pipeline</h2>
        <div className="grid gap-px overflow-hidden rounded-card border border-rule bg-rule sm:grid-cols-2 lg:grid-cols-4">
          {ARCHITECTURE_STEPS.map((step) => (
            <div key={step.index} className="bg-paper-2 p-4">
              <p className="num font-outlier text-sm text-cool">{step.index}</p>
              <h3 className="mt-1.5 text-base font-medium text-ink">{step.title}</h3>
              <p className="mt-1.5 text-sm text-ink-2">{step.body}</p>
            </div>
          ))}
        </div>
      </section>

      <Panel
        title="Starter guide"
        description="Four steps to inspect the model, test a PR, and try your own repository."
      >
        <ol className="m-0 list-none divide-y divide-rule p-0">
          {STARTER_STEPS.map((step) => (
            <li key={step.index} className="flex flex-col gap-2 py-3.5 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
              <div className="flex items-start gap-3">
                <span className="num mt-0.5 shrink-0 font-outlier text-sm text-cool">{step.index}</span>
                <div>
                  <h3 className="text-sm font-medium text-ink">{step.title}</h3>
                  <p className="mt-0.5 max-w-[60ch] text-sm text-ink-2">{step.body}</p>
                </div>
              </div>
              <Link
                to={withWs(step.to)}
                className="shrink-0 text-sm font-medium text-accent hover:underline"
              >
                {step.action}
              </Link>
            </li>
          ))}
        </ol>
      </Panel>

      <p className="max-w-[70ch] text-sm text-muted">
        Top signals reflect model associations from single-feature occlusion rather than proven failure causes. Upstream public repositories show strictly held-out chronological evaluation scores until a live webhook repository triggers pending runs.
      </p>
    </div>
  );
}
