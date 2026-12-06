import { cn } from "@/lib/cn";
import { formatPercent } from "@/lib/format";
import { riskBand } from "@/lib/risk";

/** A risk reading in the table: the figure in the measured face, with a hairline bar for scanning. */
export function RiskCell({
  risk,
  backtestRisk = null,
}: {
  risk: number | null;
  backtestRisk?: number | null;
}) {
  const shown = risk ?? backtestRisk;
  const isEval = risk === null && backtestRisk !== null && backtestRisk !== undefined;
  if (shown === null || shown === undefined) return <span className="text-muted">Not scored</span>;
  const { band, label } = riskBand(shown);
  return (
    <div
      className="flex items-center gap-2.5"
      title={isEval ? `${label} (Held-out test evaluation score)` : label}
    >
      <span className="num w-10 font-outlier text-ink">{formatPercent(shown)}</span>
      <span aria-hidden="true" className="h-1.5 w-16 overflow-hidden rounded-pill bg-paper-3 sm:w-24">
        <span
          className={cn("block h-full", band === "high" ? "bg-bad" : band === "medium" ? "bg-accent" : "bg-cool")}
          style={{ width: `${Math.max(2, shown * 100)}%` }}
        />
      </span>
      {isEval && (
        <span
          title="Held-out test evaluation score"
          className="inline-flex items-center rounded-pill bg-paper-3 px-1.5 py-0.5 text-xs text-muted"
        >
          eval
        </span>
      )}
      <span className="visually-hidden">
        {isEval ? `${label}, held-out test evaluation score` : label}
      </span>
    </div>
  );
}
