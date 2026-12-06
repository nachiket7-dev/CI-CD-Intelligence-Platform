import type { UseQueryResult } from "@tanstack/react-query";

import { GateChecks } from "@/components/domain/GateChecks";
import { Badge } from "@/components/ui/Badge";
import { DataState } from "@/components/ui/DataState";
import { Panel } from "@/components/ui/Panel";
import { SkeletonRows } from "@/components/ui/Skeleton";
import { Table, TD, TH } from "@/components/ui/Table";
import { featureLabel, formatDecimal } from "@/lib/format";
import type { RealDataReport } from "@/lib/types";

export function RealDataTable({ report }: { report: RealDataReport }) {
  const rows = [
    { key: "majority", name: "Majority-class baseline" },
    { key: "logreg", name: "Logistic regression baseline" },
    { key: "candidate", name: `Candidate (${report.candidate})` },
  ] as const;

  return (
    <div className="space-y-6">
      <div className="border-b border-rule pb-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-sm font-medium text-ink">{report.dataset_name}</div>
            <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted">
              <span>DOI {report.doi}</span>
              <span>Licence {report.licence}</span>
              <span>
                Evaluated rows <span className="num font-outlier">{report.total_rows.toLocaleString()}</span>
              </span>
            </div>
          </div>
          <Badge tone={report.gate.passed ? "ok" : "bad"}>
            {report.gate.passed ? "Gate passed" : "Gate rejected"}
          </Badge>
        </div>
      </div>

      <div className="border-b border-rule pb-4">
        <h3 className="mb-1 text-sm font-medium text-ink">Dataset limits and unbuildable features</h3>
        <p className="mb-3 text-sm text-muted">
          Features that cannot be computed from the dataset metadata are completely omitted from the model inputs.
          They are not imputed or filled with zeros or synthetic defaults.
        </p>
        <ul className="m-0 list-none space-y-2 p-0">
          {report.missing_contract_features.map((m) => (
            <li key={m.feature} className="flex flex-col gap-0.5 text-sm sm:flex-row sm:gap-2">
              <span className="shrink-0 font-medium text-ink">{featureLabel(m.feature)}</span>
              <span className="text-muted">{m.reason}</span>
            </li>
          ))}
        </ul>
      </div>

      <Table caption="Real-world GitHub Actions test scores across baselines and candidate">
        <thead>
          <tr>
            <TH>Model</TH>
            <TH className="text-right">PR-AUC</TH>
            <TH className="text-right">Recall at 50% precision</TH>
            <TH className="text-right">Brier score</TH>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ key, name }) => {
            const m = report.metrics[key];
            return (
              <tr key={key}>
                <TD className={key === "candidate" ? "font-medium text-ink" : "text-ink-2"}>{name}</TD>
                <TD className="num text-right font-outlier">{formatDecimal(m.pr_auc)}</TD>
                <TD className="num text-right font-outlier">
                  {m.recall_at_precision === null ? "not reached" : formatDecimal(m.recall_at_precision)}
                </TD>
                <TD className="num text-right font-outlier">{formatDecimal(m.brier, 4)}</TD>
              </tr>
            );
          })}
        </tbody>
      </Table>

      <div className="border-t border-rule pt-4">
        <h3 className="mb-2 text-sm font-medium text-ink">Gate verification on real data</h3>
        <p className="mb-3 text-sm text-muted">{report.gate.reason}</p>
        <GateChecks checks={report.gate.checks} />
      </div>
    </div>
  );
}

interface RealDataPanelProps {
  query?: UseQueryResult<RealDataReport | null, Error>;
  report?: RealDataReport | null;
  canOperate?: boolean;
}

function RealDataEmpty({ canOperate = true }: { canOperate?: boolean }) {
  return (
    <div className="flex flex-col items-start gap-3 py-8">
      <h3>No real data check report yet</h3>
      {canOperate ? (
        <p className="text-ink-2">
          Run <code className="text-ink">python -m app.cli realdata &lt;path&gt;</code> with the Mendeley GitHub
          Actions dataset to evaluate the model on real data.
        </p>
      ) : (
        <p className="max-w-[60ch] text-ink-2">
          This check evaluates the pipeline against the public Mendeley GitHub Actions failure dataset (GADFPD, 303,079
          runs) under strict pre-run feature isolation without imputing unavailable fields. No benchmark report is
          published in this workspace yet.
        </p>
      )}
    </div>
  );
}

export function RealDataPanel({ query, report, canOperate = true }: RealDataPanelProps) {
  if (query) {
    return (
      <Panel
        title="Real data check"
        description="Evaluation against the public GitHub Actions dataset with pre-run feature isolation and promotion gating."
      >
        <DataState
          query={query}
          skeleton={<SkeletonRows rows={4} label="Loading real data check" />}
          isEmpty={(d) => d === null}
          empty={<RealDataEmpty canOperate={canOperate} />}
        >
          {(data) => (data ? <RealDataTable report={data} /> : null)}
        </DataState>
      </Panel>
    );
  }

  return (
    <Panel
      title="Real data check"
      description="Evaluation against the public GitHub Actions dataset with pre-run feature isolation and promotion gating."
    >
      {report ? <RealDataTable report={report} /> : <RealDataEmpty canOperate={canOperate} />}
    </Panel>
  );
}
