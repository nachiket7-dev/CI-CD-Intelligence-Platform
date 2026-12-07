import { Link } from "react-router-dom";

import { LineChart } from "@/components/charts/LineChart";
import { RunStatusBadge } from "@/components/ui/Badge";
import { DataState, EmptyState } from "@/components/ui/DataState";
import { PageHeader } from "@/components/ui/PageHeader";
import { Panel } from "@/components/ui/Panel";
import { SkeletonRows } from "@/components/ui/Skeleton";
import { Stat, StatRow } from "@/components/ui/Stat";
import { Table, TD, TH } from "@/components/ui/Table";
import { formatDateTime, formatDecimal, formatPercent } from "@/lib/format";
import { useReport, useTracker } from "@/lib/hooks";
import type { Report, Tracker } from "@/lib/types";

function buildEvalTracker(report: Report, awaiting: number): Tracker {
  const preds = report.test_predictions ?? [];
  const band = (label: string, lo: number, hi: number) => {
    const sel = preds.filter((r) => r.probability >= lo && r.probability < hi);
    return {
      label,
      range: [lo, Math.min(hi, 1)] as [number, number],
      count: sel.length,
      failure_rate: sel.length ? sel.filter((r) => r.failed).length / sel.length : null,
    };
  };
  return {
    n_scored: report.model.n_test,
    n_awaiting: awaiting,
    brier: report.model.metrics.candidate.brier,
    reliability: report.reliability.candidate,
    bands: [band("Low", 0, 0.2), band("Medium", 0.2, 0.5), band("High", 0.5, 1.01)],
    recent: preds.slice(0, 25).map((r) => ({
      run_id: r.run_id,
      repo: r.repo,
      workflow_name: r.workflow_name,
      probability: r.probability,
      failed: r.failed,
      predicted_at: r.predicted_at ?? r.started_at,
      recorded_at: r.started_at,
      alert_threshold: report.model.alert_threshold,
    })),
  };
}

function TrackerPanels({
  t,
  isEvalReplay = false,
  report,
}: {
  t: Tracker;
  isEvalReplay?: boolean;
  report?: Report;
}) {
  const highBand = t.bands.find((b) => b.range[0] >= 0.5 || b.label === "High");
  const showCalibration = isEvalReplay
    ? t.reliability.length > 0
    : t.n_scored >= 20 && t.reliability.length > 0;
  const hasRunMeta = t.recent.some((r) => r.repo || r.workflow_name);
  const top15Recall = report?.model.metrics.candidate.recall_at_top_15;
  const top15Lift = report?.model.metrics.candidate.lift_at_top_15;
  const showTop15Fallback =
    isEvalReplay && (!highBand || highBand.count === 0) && top15Recall !== undefined && top15Recall !== null;

  return (
    <div className="space-y-6">
      <Panel>
        {isEvalReplay && (
          <p className="mb-4 border-b border-rule pb-3 text-sm text-ink-2">
            Held-out out-of-sample test replay (awaiting live webhooks). Runs shown here were scored strictly before the model saw their outcomes.
          </p>
        )}
        <StatRow>
          <Stat
            label={isEvalReplay ? "Held-out test runs" : "Scored & finished"}
            value={t.n_scored}
            note={isEvalReplay && report ? `Model ${report.model.version}` : undefined}
          />
          <Stat label={isEvalReplay ? "Awaiting live webhooks" : "Still running"} value={t.n_awaiting} />
          {showTop15Fallback ? (
            <Stat
              label="Top-15% capture"
              value={formatPercent(top15Recall)}
              tone="cool"
              note={top15Lift != null ? `${formatDecimal(top15Lift, 1)}x lift` : undefined}
            />
          ) : (
            <Stat
              label="High-risk hit rate"
              value={highBand && highBand.failure_rate !== null ? formatPercent(highBand.failure_rate) : "n/a"}
              tone="cool"
              note={highBand ? `${highBand.count} runs >= ${formatPercent(highBand.range[0])}` : undefined}
            />
          )}
          <Stat
            label="Calibration (Brier)"
            value={formatDecimal(t.brier, 3)}
            tone="cool"
            note="Lower is better"
          />
        </StatRow>
      </Panel>

      <div className={showCalibration ? "grid gap-6 lg:grid-cols-2" : "space-y-6"}>
        <Panel
          title="Failure rate by risk band"
          description="A well-calibrated model fails more often in higher bands."
        >
          <Table caption="Observed failure rate for each risk band">
            <thead>
              <tr>
                <TH>Band</TH>
                <TH className="text-right">Runs</TH>
                <TH className="text-right">Failed</TH>
              </tr>
            </thead>
            <tbody>
              {t.bands.map((b) => (
                <tr key={b.label}>
                  <TD>
                    {b.label}{" "}
                    <span className="num font-outlier text-muted">
                      {formatPercent(b.range[0])} to {formatPercent(b.range[1])}
                    </span>
                  </TD>
                  <TD className="num text-right font-outlier">{b.count}</TD>
                  <TD className="num text-right font-outlier">
                    {b.failure_rate === null ? "n/a" : formatPercent(b.failure_rate)}
                  </TD>
                </tr>
              ))}
            </tbody>
          </Table>
          {!showCalibration && (
            <p className="mt-3 text-sm text-muted">
              The calibration reliability chart appears once at least 20 scored runs have finished.
            </p>
          )}
        </Panel>

        {showCalibration && (
          <Panel title="Calibration" description="Predicted risk against how often those runs failed.">
            <LineChart
              title={isEvalReplay ? "Reliability of held-out test predictions" : "Reliability of live predictions"}
              xLabel="Predicted chance of failure"
              yLabel="Observed failure rate"
              diagonal
              series={[
                {
                  name: isEvalReplay ? "Held-out test" : "Live predictions",
                  tone: "cool",
                  markers: true,
                  points: t.reliability.map((p) => ({ x: p.mean_predicted, y: p.observed_rate })),
                },
              ]}
            />
          </Panel>
        )}
      </div>

      <Panel title={isEvalReplay ? "Held-out test predictions" : "Recent predictions"}>
        <Table caption="Most recent scored runs and their outcomes">
          <thead>
            <tr>
              <TH>Run</TH>
              {hasRunMeta && <TH>Repository</TH>}
              <TH className="text-right">Predicted</TH>
              <TH>Outcome</TH>
              <TH>{isEvalReplay ? "Started" : "Scored"}</TH>
            </tr>
          </thead>
          <tbody>
            {t.recent.map((r) => (
              <tr key={r.run_id}>
                <TD>
                  <Link
                    to={`/runs/${r.run_id}`}
                    aria-label={`View run #${r.run_id}`}
                    className="text-ink hover:underline"
                  >
                    <span className="num font-outlier">#{r.run_id}</span>
                    {r.workflow_name && <span className="ml-2 text-ink-2">{r.workflow_name}</span>}
                  </Link>
                </TD>
                {hasRunMeta && <TD className="text-ink-2">{r.repo ?? "—"}</TD>}
                <TD className="num text-right font-outlier">{formatPercent(r.probability)}</TD>
                <TD>
                  <RunStatusBadge status={r.failed ? "failed" : "passed"} />
                </TD>
                <TD className="num font-outlier text-ink-2">{formatDateTime(r.predicted_at)}</TD>
              </tr>
            ))}
          </tbody>
        </Table>
      </Panel>
    </div>
  );
}

export function TrackerView({ source }: { source?: string }) {
  const tracker = useTracker(source);
  const awaiting = tracker.data?.n_awaiting ?? 0;
  const needEvalFallback = tracker.isSuccess && tracker.data.n_scored === 0;
  const report = useReport(undefined, source, { enabled: needEvalFallback });

  const canShowEvalReplay =
    needEvalFallback &&
    report.isSuccess &&
    report.data.model.n_test > 0 &&
    Boolean(report.data.test_predictions?.length);

  return (
    <DataState
      query={tracker}
      skeleton={<SkeletonRows rows={6} label="Loading tracker" />}
      isEmpty={(t) => t.n_scored === 0 && !report.isPending && !canShowEvalReplay}
      empty={
        <Panel>
          <EmptyState
            title="No scored runs have finished yet"
            body={
              awaiting > 0
                ? `Score a running run, then finish it, and the comparison appears here. Runs waiting for an outcome: ${awaiting}.`
                : "No runs are waiting for an outcome right now. Incoming runs are scored automatically when they start, or you can test inputs in Risk check."
            }
            action={
              awaiting > 0 ? (
                <Link to="/runs?status=pending" className="text-sm font-medium text-accent hover:underline">
                  Open running runs
                </Link>
              ) : (
                <Link to="/predict" className="text-sm font-medium text-accent hover:underline">
                  Try Risk check
                </Link>
              )
            }
          />
        </Panel>
      }
    >
      {(t) => {
        if (t.n_scored === 0 && report.isPending) {
          return <SkeletonRows rows={6} label="Loading evaluation replay" />;
        }
        if (canShowEvalReplay && report.data) {
          return (
            <TrackerPanels
              t={buildEvalTracker(report.data, t.n_awaiting)}
              isEvalReplay
              report={report.data}
            />
          );
        }
        return <TrackerPanels t={t} />;
      }}
    </DataState>
  );
}

export function TrackerPage() {
  return (
    <>
      <PageHeader
        title="Prediction tracker"
        description="How scores compared with what happened. Only runs scored before they finished are counted."
      />
      <TrackerView />
    </>
  );
}
