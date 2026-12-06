import { formatPercent } from "@/lib/format";
import { riskBand } from "@/lib/risk";
import type { RunDetail } from "@/lib/types";
import { Badge, RunStatusBadge } from "../ui/Badge";

/** The signature object: one reading, set large, with who measured it and what happened next. */
export function RiskReading({ run }: { run: RunDetail }) {
  const p = run.prediction?.probability ?? null;
  const evalP = p === null ? (run.backtest_risk ?? null) : null;
  return (
    <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm text-muted">
            {evalP !== null ? "Out-of-sample test score" : "Chance this run fails"}
          </p>
          {evalP !== null && <Badge tone="neutral">Held-out test</Badge>}
        </div>
        {p !== null ? (
          <p className="num font-outlier text-3xl text-cool" aria-label={`${formatPercent(p)} chance of failure`}>
            {formatPercent(p)}
          </p>
        ) : evalP !== null ? (
          <p className="num font-outlier text-3xl text-cool" aria-label={`${formatPercent(evalP)} out-of-sample test score`}>
            {formatPercent(evalP)}
          </p>
        ) : (
          <p className="font-outlier text-3xl text-muted">Not scored</p>
        )}
        <p className="mt-1 text-sm text-ink-2">
          {p !== null
            ? `${riskBand(p).label}. Scored by ${run.prediction!.model_version} before the run finished.`
            : evalP !== null
              ? `${riskBand(evalP).label}. Evaluated strictly on the chronological test split before the model saw this outcome.`
              : "No score yet. Scoring uses only what is known when the run starts."}
        </p>
      </div>
      <div className="text-right">
        <p className="text-sm text-muted">What happened</p>
        <div className="mt-1">
          <RunStatusBadge status={run.status} />
        </div>
      </div>
    </div>
  );
}
