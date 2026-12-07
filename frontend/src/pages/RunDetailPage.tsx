import { Link, useParams } from "react-router-dom";

import { PredictionTrail } from "@/components/domain/PredictionTrail";
import { RiskReading } from "@/components/domain/RiskReading";
import { SignalList } from "@/components/domain/SignalList";
import { Button } from "@/components/ui/Button";
import { DataState } from "@/components/ui/DataState";
import { PageHeader } from "@/components/ui/PageHeader";
import { Panel } from "@/components/ui/Panel";
import { SkeletonRows } from "@/components/ui/Skeleton";
import {
  featureLabel,
  formatDateTime,
  formatDuration,
  formatEffect,
  formatFeatureValue,
  triggerLabel,
} from "@/lib/format";
import { useFinishRun, useHealth, useRun, useScoreRun } from "@/lib/hooks";
import type { RunDetail } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";

function Facts({ items }: { items: [string, string][] }) {
  return (
    <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
      {items.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-muted">{k}</dt>
          <dd className="num m-0 text-right font-outlier text-ink-2">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function predictPrefillUrl(r: RunDetail): string {
  const params = new URLSearchParams({
    repo: r.repo,
    workflow: r.workflow_name,
    trigger: r.trigger_type,
    author: r.author,
    files: String(r.files_changed),
    lines: String(r.lines_changed),
    queue: String(r.queue_depth_at_start),
    deps: r.touches_dependencies ? "1" : "0",
    ci: r.touches_ci_config ? "1" : "0",
  });
  if (r.run_attempt !== undefined) params.set("attempt", String(r.run_attempt));
  if (r.touches_tests !== undefined) params.set("tests", r.touches_tests ? "1" : "0");
  if (r.docs_only !== undefined) params.set("docs", r.docs_only ? "1" : "0");
  return `/predict?${params.toString()}`;
}

export function RunDetailPage() {
  const id = Number(useParams().id);
  const run = useRun(id);
  const health = useHealth();
  const { canOperateWorkspace } = useWorkspace();
  const score = useScoreRun();
  const finish = useFinishRun();
  const error = score.error ?? finish.error;
  const canOperate = canOperateWorkspace;

  return (
    <>
      <p className="mb-3 text-sm">
        <Link to="/runs" className="text-ink-2">Back to runs</Link>
      </p>
      <DataState query={run} skeleton={<SkeletonRows rows={5} label="Loading run" />}>
        {(r) => {
          const shortSha = r.commit_sha ? r.commit_sha.slice(0, 7) : null;
          const branchNote = [r.branch, shortSha].filter(Boolean).join(" @ ");
          const topSignal = r.prediction?.signals[0];
          const preRunFacts: [string, string][] = [
            ...(r.branch ? ([["Branch", r.branch]] as [string, string][]) : []),
            ...(shortSha ? ([["Commit", shortSha]] as [string, string][]) : []),
            ["Files changed", String(r.files_changed)],
            ["Lines changed", String(r.lines_changed)],
            ["Changes dependencies", r.touches_dependencies ? "Yes" : "No"],
            ["Changes CI config", r.touches_ci_config ? "Yes" : "No"],
            ...(r.touches_tests !== undefined
              ? ([["Changes tests", r.touches_tests ? "Yes" : "No"]] as [string, string][])
              : []),
            ...(r.docs_only !== undefined ? ([["Docs only", r.docs_only ? "Yes" : "No"]] as [string, string][]) : []),
            ...(r.run_attempt !== undefined ? ([["Run attempt", String(r.run_attempt)]] as [string, string][]) : []),
            ["Queue depth", String(r.queue_depth_at_start)],
          ];

          return (
            <>
              <PageHeader
                title={`Run ${r.id}`}
                description={`${r.workflow_name} in ${r.repo}, triggered by ${triggerLabel(r.trigger_type)} from ${r.author}${branchNote ? ` (${branchNote})` : ""}.`}
                actions={
                  r.status === "pending" && canOperate ? (
                    <>
                      {!r.prediction && (
                        <Button
                          variant="primary"
                          busy={score.isPending}
                          onClick={() => score.mutate(r.id)}
                          disabled={!health.data?.active_model}
                        >
                          Score this run
                        </Button>
                      )}
                      {r.source !== "github" && (
                        <Button
                          busy={finish.isPending}
                          onClick={() => finish.mutate(r.id)}
                        >
                          Finish run
                        </Button>
                      )}
                    </>
                  ) : r.html_url ? (
                    <a href={r.html_url} target="_blank" rel="noreferrer" className="text-sm text-accent hover:underline">
                      View on GitHub
                    </a>
                  ) : undefined
                }
              />
              {error && <p role="alert" aria-live="assertive" className="mb-4 text-bad">{error.message}</p>}
              {r.status === "pending" && !r.prediction && health.data && !health.data.active_model && (
                <p className="mb-4 text-ink-2">
                  There is no active model to score with. <Link to="/models">Train and promote one</Link> first.
                </p>
              )}
              <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
                <div className="space-y-6">
                  <Panel>
                    <RiskReading run={r} />
                    {!r.prediction && r.status !== "pending" && (
                      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-rule pt-3">
                        <span className="text-sm text-muted">
                          {r.backtest_risk != null
                            ? "Preload these inputs into Risk check to test hypothetical changes."
                            : "Historical run without a live pre-run score."}
                        </span>
                        <Link
                          to={predictPrefillUrl(r)}
                          className="inline-flex h-9 items-center justify-center rounded-pill border border-rule-2 px-3.5 text-sm font-medium whitespace-nowrap text-ink no-underline transition-colors duration-(--dur-micro) hover:bg-paper-3 active:bg-paper pointer-coarse:h-11"
                        >
                          Test in Risk check
                        </Link>
                      </div>
                    )}
                  </Panel>
                  {r.prediction && (
                    <Panel
                      title="Top signals"
                      description="How much each feature moved the risk compared with a typical value. These are signals about the model, not proven causes."
                    >
                      {topSignal && (
                        <p className="mb-4 text-sm text-ink-2">
                          Strongest signal: {featureLabel(topSignal.feature)} ({formatEffect(topSignal.effect)} compared with typical).
                        </p>
                      )}
                      <SignalList signals={r.prediction.signals} />
                    </Panel>
                  )}
                  {r.outcome && (
                    <Panel title="Outcome">
                      <Facts
                        items={[
                          ["Result", r.outcome.failed ? "Failed" : "Passed"],
                          ["Duration", formatDuration(r.outcome.duration_s)],
                          ["Finished", formatDateTime(r.outcome.finished_at)],
                        ]}
                      />
                    </Panel>
                  )}
                </div>
                <div className="space-y-6">
                  <Panel title="Trail" description="What happened, in order.">
                    <PredictionTrail run={r} />
                  </Panel>
                  <Panel title="Known when the run started" description="Pre-run inputs recorded before the run finished.">
                    <Facts items={preRunFacts} />
                    {r.prediction && (
                      <details className="mt-4 border-t border-rule pt-3">
                        <summary className="cursor-pointer text-sm font-medium text-ink-2 hover:text-ink">
                          Inspect full feature vector
                        </summary>
                        <div className="mt-3">
                          <Facts
                            items={Object.entries(r.prediction.features).map(([k, v]) => [
                              featureLabel(k),
                              formatFeatureValue(k, v),
                            ])}
                          />
                        </div>
                      </details>
                    )}
                  </Panel>
                </div>
              </div>
            </>
          );
        }}
      </DataState>
    </>
  );
}
