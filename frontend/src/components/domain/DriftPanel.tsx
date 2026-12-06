import type { UseQueryResult } from "@tanstack/react-query";

import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { DataState, EmptyState } from "@/components/ui/DataState";
import { Panel } from "@/components/ui/Panel";
import { SkeletonRows } from "@/components/ui/Skeleton";
import { Stat, StatRow } from "@/components/ui/Stat";
import { Table, TD, TH } from "@/components/ui/Table";
import { featureLabel, formatDateTime, formatDecimal, formatPercent } from "@/lib/format";
import type { DriftReport, DriftStatus } from "@/lib/types";

export function DriftStatusBadge({ status }: { status: DriftStatus }) {
  const toneMap: Record<DriftStatus, "ok" | "person" | "bad"> = {
    stable: "ok",
    watch: "person",
    shifted: "bad",
  };
  const labelMap: Record<DriftStatus, string> = {
    stable: "Stable",
    watch: "Watch",
    shifted: "Shifted",
  };
  return <Badge tone={toneMap[status]}>{labelMap[status]}</Badge>;
}

function driftExecutiveSummary(report: DriftReport): string {
  const shifted = report.numeric_features.filter((f) => f.status === "shifted");
  const watch = report.numeric_features.filter((f) => f.status === "watch");
  if (shifted.length > 0) {
    const names = shifted.slice(0, 3).map((f) => featureLabel(f.feature)).join(", ");
    return `Significant distribution shift detected in ${shifted.length} ${shifted.length === 1 ? "feature" : "features"} (${names}). Retrain the model on recent runs if live accuracy drops.`;
  }
  if (watch.length > 0) {
    const names = watch.slice(0, 3).map((f) => featureLabel(f.feature)).join(", ");
    return `Moderate shift detected in ${names}. Keep monitoring failure rates and prediction calibration.`;
  }
  return "Live inputs closely match the training window across all tracked features.";
}

export function DriftTable({ report }: { report: DriftReport }) {
  const shiftedCount = report.numeric_features.filter((f) => f.status === "shifted").length;
  const watchCount = report.numeric_features.filter((f) => f.status === "watch").length;
  const isEvalFallback = report.window_mode === "eval_fallback";

  return (
    <div className="space-y-6">
      <div className="border-b border-rule pb-5">
        {isEvalFallback && (
          <p className="mb-4 rounded-pill bg-paper-3 px-3 py-2 text-sm text-ink-2">
            Evaluation window comparison: no newer runs have arrived after the model&apos;s evaluation split, so the test window is being compared against the training window.
          </p>
        )}
        <StatRow>
          <Stat
            label="Overall status"
            measured={false}
            value={<DriftStatusBadge status={report.overall_status} />}
            note={report.model_version ? `Model ${report.model_version}` : undefined}
          />
          <Stat
            label="Reference runs"
            value={report.n_reference.toLocaleString()}
            note={`${formatDateTime(report.reference_window.from)} to ${formatDateTime(report.reference_window.to)}`}
          />
          <Stat
            label={isEvalFallback ? "Test window runs" : "Live runs"}
            value={report.n_live.toLocaleString()}
            note={`${formatDateTime(report.live_window.from)} to ${formatDateTime(report.live_window.to)}`}
          />
          <Stat
            label="Shifted features"
            value={shiftedCount}
            tone={shiftedCount > 0 ? "bad" : watchCount > 0 ? "ink" : "ok"}
            note={watchCount > 0 ? `${watchCount} on watch` : "All others stable"}
          />
        </StatRow>
        <p className="mt-4 text-sm text-ink-2">{driftExecutiveSummary(report)}</p>
      </div>

      <Table caption="Numeric feature drift comparing training window to recent live runs, sorted by PSI">
        <thead>
          <tr>
            <TH>Feature</TH>
            <TH className="text-right">PSI</TH>
            <TH className="text-right">Reference mean</TH>
            <TH className="text-right">{isEvalFallback ? "Test mean" : "Live mean"}</TH>
            <TH>Status</TH>
            <TH>What to do about it</TH>
          </tr>
        </thead>
        <tbody>
          {report.numeric_features.map((row) => (
            <tr key={row.feature}>
              <TD className="font-medium text-ink">{featureLabel(row.feature)}</TD>
              <TD className="num text-right font-outlier">{formatDecimal(row.psi, 3)}</TD>
              <TD className="num text-right font-outlier text-ink-2">{formatDecimal(row.reference_mean, 2)}</TD>
              <TD className="num text-right font-outlier text-ink">{formatDecimal(row.live_mean, 2)}</TD>
              <TD>
                <DriftStatusBadge status={row.status} />
              </TD>
              <TD className="text-sm text-muted">{row.recommendation}</TD>
            </tr>
          ))}
        </tbody>
      </Table>

      <details className="border-t border-rule pt-4">
        <summary className="cursor-pointer text-sm font-medium text-ink-2 hover:text-ink">
          KS statistics and categorical breakdown
        </summary>
        <div className="mt-4 space-y-6">
          <div>
            <h3 className="mb-2 text-sm font-medium text-ink">Kolmogorov-Smirnov test details</h3>
            <Table caption="Kolmogorov-Smirnov statistic and p-value per numeric feature">
              <thead>
                <tr>
                  <TH>Feature</TH>
                  <TH className="text-right">KS statistic</TH>
                  <TH className="text-right">p-value</TH>
                  <TH className="text-right">Ref std</TH>
                  <TH className="text-right">Live std</TH>
                </tr>
              </thead>
              <tbody>
                {report.numeric_features.map((row) => (
                  <tr key={row.feature}>
                    <TD className="text-ink">{featureLabel(row.feature)}</TD>
                    <TD className="num text-right font-outlier">{formatDecimal(row.ks_statistic, 3)}</TD>
                    <TD className="num text-right font-outlier text-ink-2">{formatDecimal(row.ks_pvalue, 3)}</TD>
                    <TD className="num text-right font-outlier text-ink-2">{formatDecimal(row.reference_std, 2)}</TD>
                    <TD className="num text-right font-outlier text-ink-2">{formatDecimal(row.live_std, 2)}</TD>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>

          {report.categorical_features.length > 0 && (
            <div className="border-t border-rule pt-4">
              <h3 className="mb-1 text-sm font-medium text-ink">Categorical feature share breakdown</h3>
              <p className="mb-4 text-sm text-muted">
                Proportion of categories in the training window compared against recent live runs.
              </p>
              <div className="divide-y divide-rule border-t border-rule">
                {report.categorical_features.map((catRow) => (
                  <div key={catRow.feature} className="py-4 first:pt-4 last:pb-0">
                    <div className="mb-3 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-ink">{featureLabel(catRow.feature)}</span>
                        <span className="text-sm text-muted">
                          PSI <span className="num font-outlier">{formatDecimal(catRow.psi, 3)}</span>
                        </span>
                      </div>
                      <DriftStatusBadge status={catRow.status} />
                    </div>
                    <Table caption={`Category proportions for ${catRow.feature}`}>
                      <thead>
                        <tr>
                          <TH>Category</TH>
                          <TH className="text-right">Reference share</TH>
                          <TH className="text-right">Live share</TH>
                          <TH className="text-right">Change</TH>
                        </tr>
                      </thead>
                      <tbody>
                        {catRow.shares.map((share) => {
                          const prefix = share.delta > 0 ? "+" : "";
                          return (
                            <tr key={share.category}>
                              <TD className="text-ink">{share.category}</TD>
                              <TD className="num text-right font-outlier">
                                {formatPercent(share.reference_share, 1)}
                                <span className="ml-1 text-xs text-muted">({share.reference_count})</span>
                              </TD>
                              <TD className="num text-right font-outlier">
                                {formatPercent(share.live_share, 1)}
                                <span className="ml-1 text-xs text-muted">({share.live_count})</span>
                              </TD>
                              <TD
                                className={`num text-right font-outlier ${
                                  Math.abs(share.delta) > 0.1 ? "text-accent" : "text-muted"
                                }`}
                              >
                                {prefix}
                                {formatPercent(share.delta, 1)}
                              </TD>
                            </tr>
                          );
                        })}
                      </tbody>
                    </Table>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </details>
    </div>
  );
}

interface DriftPanelProps {
  query?: UseQueryResult<DriftReport | null, Error>;
  report?: DriftReport | null;
  onSimulateLive?: () => void;
  onSimulateDrift?: () => void;
  isSimulating?: boolean;
}

export function DriftPanel({
  query,
  report,
  onSimulateLive,
  onSimulateDrift,
  isSimulating,
}: DriftPanelProps) {
  const hasSimControls = Boolean(onSimulateLive || onSimulateDrift);
  const actions = hasSimControls ? (
    <div className="flex flex-wrap items-center gap-2">
      {onSimulateLive && (
        <Button type="button" variant="secondary" busy={isSimulating} onClick={onSimulateLive}>
          Add live runs
        </Button>
      )}
      {onSimulateDrift && (
        <Button type="button" variant="primary" busy={isSimulating} onClick={onSimulateDrift}>
          Simulate drift
        </Button>
      )}
    </div>
  ) : undefined;

  if (query) {
    return (
      <Panel
        title="Distribution drift"
        description="Population Stability Index and Kolmogorov-Smirnov test per numeric feature, comparing training to live runs."
        action={query.data ? actions : undefined}
      >
        <DataState
          query={query}
          skeleton={<SkeletonRows rows={6} label="Loading data drift report" />}
          isEmpty={(d) => d === null}
          empty={
            <EmptyState
              title="No live runs to compare"
              body="The model training window has no subsequent live runs yet."
              action={actions}
            />
          }
        >
          {(data) => (data ? <DriftTable report={data} /> : null)}
        </DataState>
      </Panel>
    );
  }

  return (
    <Panel
      title="Distribution drift"
      description="Population Stability Index and Kolmogorov-Smirnov test per numeric feature, comparing training to live runs."
      action={report ? actions : undefined}
    >
      {report ? (
        <DriftTable report={report} />
      ) : (
        <EmptyState
          title="No live runs to compare"
          body="The model training window has no subsequent live runs yet."
          action={actions}
        />
      )}
    </Panel>
  );
}
