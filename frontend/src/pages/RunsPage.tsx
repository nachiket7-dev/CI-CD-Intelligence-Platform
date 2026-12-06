import { useState } from "react";
import { Link } from "react-router-dom";

import { RiskCell } from "@/components/domain/RiskCell";
import { Button } from "@/components/ui/Button";
import { DataState, EmptyState } from "@/components/ui/DataState";
import { SelectField } from "@/components/ui/Field";
import { FilterTabs } from "@/components/ui/FilterTabs";
import { PageHeader } from "@/components/ui/PageHeader";
import { Panel } from "@/components/ui/Panel";
import { RunStatusBadge } from "@/components/ui/Badge";
import { SkeletonRows } from "@/components/ui/Skeleton";
import { Stat, StatRow } from "@/components/ui/Stat";
import { Table, TD, TH } from "@/components/ui/Table";
import { cn } from "@/lib/cn";
import { formatDateTime, formatPercent } from "@/lib/format";
import { useHealth, useLiveRuns, useRuns, useSimulate } from "@/lib/hooks";
import type { RunStatus } from "@/lib/types";
import { useUrlState } from "@/lib/useUrlState";
import { useWorkspace } from "@/lib/workspace";

const PAGE_SIZE = 25;
const EXPLAINER_STORAGE_KEY = "ci_intel_explainer_collapsed";

function readExplainerCollapsed(): boolean {
  try {
    return window.localStorage.getItem(EXPLAINER_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function RunsPage() {
  const health = useHealth();
  const { workspace, canOperateWorkspace, hasUser } = useWorkspace();
  const [status, setStatus] = useUrlState("status", "all");
  const [repo, setRepo] = useUrlState("repo", "all");
  const [sourceParam, setSourceParam] = useUrlState("source", "");
  const [coreParam, setCoreParam] = useUrlState("core", "0");
  const [page, setPage] = useUrlState("page", "0");
  const [explainerCollapsed, setExplainerCollapsed] = useState<boolean>(readExplainerCollapsed);
  const defaultSource = workspace === "mine" || health.data?.mode === "live" ? "github" : "all";
  const source = sourceParam || defaultSource;
  const coreOnly = coreParam === "1";
  const offset = Number(page) * PAGE_SIZE;

  const canOperate = canOperateWorkspace;

  const runs = useRuns({
    status: status === "all" ? undefined : (status as RunStatus),
    repo: repo === "all" ? undefined : repo,
    source: source === "all" ? undefined : source,
    core_only: coreOnly || undefined,
    limit: PAGE_SIZE,
    offset,
  });
  const simulate = useSimulate();
  const live = useLiveRuns();
  const counts = runs.data?.counts;
  const summaryCounts = counts ?? health.data?.runs;
  const finishedCount = (summaryCounts?.passed ?? 0) + (summaryCounts?.failed ?? 0);
  const failedCount = summaryCounts?.failed ?? 0;

  const change = (setter: (v: string) => void) => (v: string) => {
    setter(v);
    if (page !== "0") setPage("0");
  };

  const toggleExplainer = () => {
    setExplainerCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(EXPLAINER_STORAGE_KEY, next ? "1" : "0");
      } catch {
        /* localStorage unavailable */
      }
      return next;
    });
  };

  return (
    <>
      <PageHeader
        title="Runs"
        description={
          source === "github"
            ? "Live GitHub Actions runs, newest first. Pending runs are scored before they finish."
            : "Every CI run, newest first. Pending runs are scored before they finish."
        }
        actions={
          canOperate && workspace !== "mine" && source !== "github" && Boolean(counts?.total) ? (
            <details className="text-right">
              <summary className="inline-flex h-9 cursor-pointer list-none items-center rounded-pill border border-rule-2 px-3.5 text-sm font-medium text-ink hover:bg-paper-3 pointer-coarse:h-11">
                Sandbox tools
              </summary>
              <div className="mt-2 flex flex-wrap justify-end gap-2">
                <Button type="button" variant="secondary" onClick={() => live.mutate(5)} busy={live.isPending}>
                  Add 5 live runs
                </Button>
                <Button type="button" variant="secondary" onClick={() => simulate.mutate()} busy={simulate.isPending}>
                  Generate dataset
                </Button>
              </div>
            </details>
          ) : undefined
        }
      />
      {hasUser && workspace === "public" && !canOperate && (
        <p className="mb-4 text-sm text-muted">
          Viewing Public showcase (read-only). Switch to My workspace in the header to manage your own runs and models.
        </p>
      )}
      {(simulate.isError || live.isError) && (
        <p role="alert" aria-live="assertive" className="mb-4 text-bad">
          {(simulate.error ?? live.error)?.message}
        </p>
      )}
      <Panel
        className="mb-6"
        title="How CI/CD Intelligence works"
        action={
          <Button
            type="button"
            variant="quiet"
            aria-expanded={!explainerCollapsed}
            onClick={toggleExplainer}
          >
            {explainerCollapsed ? "Show guide" : "Hide"}
          </Button>
        }
      >
        {!explainerCollapsed && (
          <>
            <div className="grid gap-4 sm:grid-cols-3">
              <div>
                <h3 className="text-sm font-medium text-ink">
                  <span className="num mr-1.5 font-outlier text-cool">1.</span>{" "}
                  Predict before CI runs
                </h3>
                <p className="mt-1 text-sm text-ink-2">
                  Uses pre-run code churn, dependencies, retry attempt, streaks, and queue depth. Post-run duration and exit logs are strictly blocked.
                </p>
              </div>
              <div>
                <h3 className="text-sm font-medium text-ink">
                  <span className="num mr-1.5 font-outlier text-cool">2.</span>{" "}
                  Calibrated and gated
                </h3>
                <p className="mt-1 text-sm text-ink-2">
                  Time-ordered training with Platt calibration, an automated promotion gate, and Postgres artifact storage for sub-10 ms scoring.
                </p>
              </div>
              <div>
                <h3 className="text-sm font-medium text-ink">
                  <span className="num mr-1.5 font-outlier text-cool">3.</span>{" "}
                  Triage impact and live loop
                </h3>
                <p className="mt-1 text-sm text-ink-2">
                  Shows captured risk scores, out-of-sample calibration, and input drift, or connect your own repos via Sign in with GitHub.
                </p>
              </div>
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-rule pt-3 text-sm">
              <button
                type="button"
                onClick={() => {
                  setStatus("failed");
                  setPage("0");
                }}
                className="font-medium text-accent hover:underline"
              >
                Inspect caught failures
              </button>
              <Link
                to={hasUser ? `/predict?ws=${workspace}` : "/predict"}
                className="font-medium text-ink-2 hover:text-ink hover:underline"
              >
                Try Risk check
              </Link>
              <Link
                to={hasUser ? `/models?ws=${workspace}` : "/models"}
                className="font-medium text-ink-2 hover:text-ink hover:underline"
              >
                View model gate
              </Link>
            </div>
          </>
        )}
      </Panel>
      <Panel className="mb-6">
        <StatRow>
          <Stat
            label="Active model"
            value={health.data?.active_model ?? "None"}
            tone={health.data?.active_model ? "cool" : "ink"}
            note={
              health.data?.active_model_threshold != null
                ? `Alert >= ${formatPercent(health.data.active_model_threshold)}`
                : undefined
            }
          />
          <Stat
            label="Runs tracked"
            value={summaryCounts ? summaryCounts.total.toLocaleString() : "—"}
            note={summaryCounts?.pending ? `${summaryCounts.pending} running` : undefined}
          />
          <Stat
            label="Failure rate"
            value={finishedCount > 0 ? formatPercent(failedCount / finishedCount) : "n/a"}
            tone={finishedCount > 0 && failedCount / finishedCount >= 0.25 ? "bad" : "ink"}
            note={finishedCount > 0 ? `${failedCount} of ${finishedCount} finished` : undefined}
          />
          <Stat
            label="Risk check"
            measured={false}
            value={
              <Link to="/predict" className="text-accent hover:underline">
                Score a PR
              </Link>
            }
            note="Estimate before CI runs"
          />
        </StatRow>
      </Panel>
      <Panel>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <FilterTabs
            label="Filter by status"
            value={status}
            onChange={change(setStatus)}
            options={[
              { value: "all", label: "All", count: counts?.total },
              { value: "pending", label: "Running", count: counts?.pending },
              { value: "passed", label: "Passed", count: counts?.passed },
              { value: "failed", label: "Failed", count: counts?.failed },
            ]}
          />
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              aria-pressed={coreOnly}
              onClick={() => change(setCoreParam)(coreOnly ? "0" : "1")}
              className={cn(
                "inline-flex h-9 items-center rounded-pill border px-3 text-sm font-medium whitespace-nowrap transition-colors duration-(--dur-micro) pointer-coarse:h-11",
                coreOnly
                  ? "border-accent bg-accent-soft text-accent"
                  : "border-rule-2 text-ink-2 hover:bg-paper-3 hover:text-ink",
              )}
            >
              Core CI only
            </button>
            <SelectField
              label="Source"
              name="source"
              value={source}
              onChange={(e) => change(setSourceParam)(e.target.value)}
              options={[
                { value: "all", label: "All sources" },
                { value: "github", label: "GitHub Actions" },
                { value: "simulator", label: "Sandbox simulator" },
              ]}
            />
            <SelectField
              label="Repository"
              name="repo"
              value={repo}
              onChange={(e) => change(setRepo)(e.target.value)}
              options={[{ value: "all", label: "All repositories" }, ...(runs.data?.repos ?? []).map((r) => ({ value: r, label: r }))]}
            />
          </div>
        </div>
        <DataState
          query={runs}
          skeleton={<SkeletonRows rows={8} label="Loading runs" />}
          isEmpty={(d) => d.items.length === 0}
          empty={
            <EmptyState
              title={counts?.total ? "No runs match these filters" : "No runs yet"}
              body={
                counts?.total
                  ? "Clear a filter to see more runs."
                  : workspace === "mine"
                    ? "Connect a GitHub repository under Monitor to sync workflow history and score new runs."
                    : "Generate a simulated dataset to get started. It takes a few seconds and needs no external service."
              }
              action={
                counts?.total || status !== "all" || repo !== "all" || source !== defaultSource || coreOnly ? (
                  <Button
                    type="button"
                    onClick={() => {
                      setStatus("all");
                      setRepo("all");
                      setSourceParam("");
                      setCoreParam("0");
                      setPage("0");
                    }}
                  >
                    Clear filters
                  </Button>
                ) : workspace === "mine" ? (
                  <Link to="/monitor?tab=integrations" className="text-sm font-medium text-accent hover:underline">
                    Connect a repository
                  </Link>
                ) : canOperate ? (
                  <Button type="button" variant="primary" onClick={() => simulate.mutate()} busy={simulate.isPending}>
                    Generate dataset
                  </Button>
                ) : undefined
              }
            />
          }
        >
          {(data) => {
            const total = status === "all" ? data.counts.total : data.counts[status as RunStatus];
            return (
              <>
                {/* Narrow screens: restack each row into a labelled block (< 640px) */}
                <div className="divide-y divide-rule sm:hidden" role="feed" aria-label="CI runs list">
                  {data.items.map((r) => (
                    <article key={r.id} className="py-3.5 first:pt-0 last:pb-0">
                      <div className="flex items-start justify-between gap-3">
                        <Link to={`/runs/${r.id}`} className="font-medium text-ink hover:underline">
                          <span className="num font-outlier">#{r.id}</span> {r.workflow_name}
                        </Link>
                        <RunStatusBadge status={r.status} />
                      </div>
                      <div className="mt-2.5 flex items-end justify-between gap-3">
                        <dl className="m-0 space-y-0.5 text-xs text-muted">
                          <div>
                            <dt className="inline text-muted">Repository: </dt>
                            <dd className="inline text-ink-2">{r.repo}</dd>
                          </div>
                          <div>
                            <dt className="inline text-muted">Changes: </dt>
                            <dd className="num inline font-outlier text-ink-2">{r.lines_changed} lines</dd>
                          </div>
                          <div>
                            <dt className="inline text-muted">Started: </dt>
                            <dd className="num inline font-outlier text-ink-2">{formatDateTime(r.started_at)}</dd>
                          </div>
                        </dl>
                        <div className="shrink-0 text-right">
                          <RiskCell risk={r.risk} backtestRisk={r.backtest_risk} />
                        </div>
                      </div>
                    </article>
                  ))}
                </div>

                {/* Wide screens: real semantic <table> (>= 640px) */}
                <div className="hidden sm:block">
                  <Table caption="CI runs with failure risk and outcome">
                    <thead>
                      <tr>
                        <TH>Run</TH>
                        <TH>Repository</TH>
                        <TH className="text-right">Lines changed</TH>
                        <TH>Started</TH>
                        <TH>Risk</TH>
                        <TH>Status</TH>
                      </tr>
                    </thead>
                    <tbody>
                      {data.items.map((r) => (
                        <tr key={r.id}>
                          <TD>
                            <Link to={`/runs/${r.id}`} className="text-ink hover:underline">
                              <span className="num font-outlier">#{r.id}</span> {r.workflow_name}
                            </Link>
                          </TD>
                          <TD className="text-ink-2">{r.repo}</TD>
                          <TD className="num text-right font-outlier">{r.lines_changed}</TD>
                          <TD className="num font-outlier text-ink-2">{formatDateTime(r.started_at)}</TD>
                          <TD>
                            <RiskCell risk={r.risk} backtestRisk={r.backtest_risk} />
                          </TD>
                          <TD>
                            <RunStatusBadge status={r.status} />
                          </TD>
                        </tr>
                      ))}
                    </tbody>
                  </Table>
                </div>
                <div className="mt-4 flex items-center justify-between gap-3 text-sm text-muted">
                  <span className="num" aria-live="polite">
                    Showing {offset + 1} to {Math.min(offset + PAGE_SIZE, total)} of {total}
                  </span>
                  <span className="flex gap-2">
                    <Button disabled={offset === 0} onClick={() => setPage(String(Number(page) - 1))} aria-label="Previous page">Previous</Button>
                    <Button disabled={offset + PAGE_SIZE >= total} onClick={() => setPage(String(Number(page) + 1))} aria-label="Next page">Next</Button>
                  </span>
                </div>
              </>
            );
          }}
        </DataState>
      </Panel>
    </>
  );
}
