import { USE_MOCKS } from "@/lib/api";
import type { WorkspaceScope } from "@/lib/types";

/** Always visible. States whether the current environment shows live GitHub telemetry or synthetic runs. */
export function SyntheticBanner({
  mode,
  connectedRepos = 0,
  workspace = "public",
}: {
  mode?: "live" | "mixed" | "simulator";
  connectedRepos?: number;
  workspace?: WorkspaceScope;
}) {
  if (!USE_MOCKS && workspace === "mine" && connectedRepos === 0) {
    return (
      <div role="note" className="border-b border-rule bg-paper-3 text-sm text-ink-2">
        <div className="container py-1.5">
          Personal workspace. Connect a GitHub repository in Monitor to score live workflow runs.
        </div>
      </div>
    );
  }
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
  if (!USE_MOCKS && mode === "mixed") {
    return (
      <div role="note" className="border-b border-rule bg-paper-3 text-sm text-ink-2">
        <div className="container py-1.5">
          Mixed environment: live GitHub Actions telemetry alongside sandbox benchmark runs.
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
