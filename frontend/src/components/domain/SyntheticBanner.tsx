import { USE_MOCKS } from "@/lib/api";

/** Always visible. States whether the current environment shows live GitHub telemetry or synthetic runs. */
export function SyntheticBanner({
  mode,
  connectedRepos = 0,
}: {
  mode?: "live" | "mixed" | "simulator";
  connectedRepos?: number;
}) {
  if (!USE_MOCKS && mode === "live") {
    return (
      <div role="note" className="border-b border-rule bg-paper-3 text-sm text-ink-2">
        <div className="container py-1.5">
          Live GitHub Actions telemetry across{" "}
          <span className="num font-outlier text-ink">{connectedRepos}</span>{" "}
          connected {connectedRepos === 1 ? "repository" : "repositories"}.
        </div>
      </div>
    );
  }
  return (
    <div role="note" className="border-b border-rule bg-paper-3 text-sm text-ink-2">
      <div className="container py-1.5">
        Synthetic data. Results show that the pipeline works, not that it holds on real repositories.
        {USE_MOCKS && " Mock mode: the figures below are sample data and no backend is running."}
      </div>
    </div>
  );
}
