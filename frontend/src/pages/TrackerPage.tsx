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
import { useTracker } from "@/lib/hooks";

export function TrackerView({ source }: { source?: string }) {
  const tracker = useTracker(source);
  const awaiting = tracker.data?.n_awaiting ?? 0;

  return (
    <DataState
      query={tracker}
      skeleton={<SkeletonRows rows={6} label="Loading tracker" />}
      isEmpty={(t) => t.n_scored === 0}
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
                <Link to="/?status=pending" className="text-sm font-medium text-accent hover:underline">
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
        const highBand = t.bands.find((b) => b.range[0] >= 0.5 || b.label === "High");
        const showCalibration = t.n_scored >= 20 && t.reliability.length > 0;
        const hasRunMeta = t.recent.some((r) => r.repo || r.workflow_name);

        return (
          <div className="space-y-6">
            <Panel>
              <StatRow>
                <Stat label="Scored & finished" value={t.n_scored} />
                <Stat label="Still running" value={t.n_awaiting} />
                <Stat
                  label="High-risk hit rate"
                  value={highBand && highBand.failure_rate !== null ? formatPercent(highBand.failure_rate) : "n/a"}
                  tone="cool"
                  note={highBand ? `${highBand.count} runs >= ${formatPercent(highBand.range[0])}` : undefined}
                />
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
                    title="Reliability of live predictions"
                    xLabel="Predicted chance of failure"
                    yLabel="Observed failure rate"
                    diagonal
                    series={[
                      {
                        name: "Live predictions",
                        tone: "cool",
                        markers: true,
                        points: t.reliability.map((p) => ({ x: p.mean_predicted, y: p.observed_rate })),
                      },
                    ]}
                  />
                </Panel>
              )}
            </div>

            <Panel title="Recent predictions">
              <Table caption="Most recent scored runs and their outcomes">
                <thead>
                  <tr>
                    <TH>Run</TH>
                    {hasRunMeta && <TH>Repository</TH>}
                    <TH className="text-right">Predicted</TH>
                    <TH>Outcome</TH>
                    <TH>Scored</TH>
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
