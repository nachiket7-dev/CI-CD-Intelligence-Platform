import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import type { Workspace, WorkspaceModelMode } from "@/lib/types";

interface WorkspaceModelSwitchProps {
  workspace: Workspace;
  canEdit: boolean;
  isSwitching?: boolean;
  isTraining?: boolean;
  onSelectMode: (mode: WorkspaceModelMode) => void;
  onTrainCustom?: () => void;
}

export function WorkspaceModelSwitch({
  workspace,
  canEdit,
  isSwitching = false,
  isTraining = false,
  onSelectMode,
  onTrainCustom,
}: WorkspaceModelSwitchProps) {
  const minRuns = Math.max(1, workspace.min_custom_runs);
  const minFailures = Math.max(1, workspace.min_custom_failures);
  const finished = Math.max(0, workspace.finished_github_runs);
  const failed = Math.max(0, workspace.failed_github_runs);
  const hasEnoughRuns = finished >= minRuns;
  const hasEnoughFailures = failed >= minFailures;
  const readyForCustom = hasEnoughRuns && hasEnoughFailures;
  const remaining = Math.max(0, minRuns - finished);
  const remainingFailures = Math.max(0, minFailures - failed);
  const progressPct = Math.min(100, (finished / minRuns) * 100);

  return (
    <div className="grid gap-6 divide-y divide-rule lg:grid-cols-2 lg:gap-0 lg:divide-x lg:divide-y-0">
      <div className="min-w-0 pb-5 lg:pr-6 lg:pb-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-medium text-ink">Shared platform model</h3>
          <Badge tone={workspace.model_mode === "shared" ? "person" : "neutral"}>
            {workspace.model_mode === "shared" ? "Selected" : "Available"}
          </Badge>
        </div>
        <p className="mt-2 text-sm text-muted">
          Use the pre-trained showcase model immediately — zero cold start, calibrated using your repo&apos;s causal history.
        </p>
        {workspace.shared_model_version && (
          <p className="mt-2 text-sm text-ink-2">
            Active model: <span className="num font-outlier text-cool">{workspace.shared_model_version}</span>
          </p>
        )}
        {canEdit && workspace.model_mode !== "shared" && (
          <div className="mt-4">
            <Button type="button" variant="secondary" busy={isSwitching} onClick={() => onSelectMode("shared")}>
              Use shared model
            </Button>
          </div>
        )}
      </div>

      <div className="min-w-0 pt-5 lg:pt-0 lg:pl-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-medium text-ink">Custom workspace model</h3>
          <Badge tone={workspace.model_mode === "custom" ? "person" : readyForCustom ? "cool" : "neutral"}>
            {workspace.model_mode === "custom"
              ? "Selected"
              : readyForCustom
                ? "Ready"
                : hasEnoughRuns
                  ? "Needs failed runs"
                  : "Needs more runs"}
          </Badge>
        </div>
        <p className="mt-2 text-sm text-muted">
          Train a dedicated model on your workspace&apos;s finished GitHub runs (
          <span className="num font-outlier text-ink">{finished}</span> /{" "}
          <span className="num font-outlier text-ink">{minRuns}</span> runs,{" "}
          <span className="num font-outlier text-ink">{failed}</span> /{" "}
          <span className="num font-outlier text-ink">{minFailures}</span> failed).
        </p>
        <div aria-hidden="true" className="mt-2.5 h-1 rounded-pill bg-paper-3">
          <div className="h-full rounded-pill bg-cool" style={{ width: `${Math.max(2, progressPct)}%` }} />
        </div>
        {workspace.custom_model_version && (
          <p className="mt-2.5 text-sm text-ink-2">
            Workspace model: <span className="num font-outlier text-cool">{workspace.custom_model_version}</span>
          </p>
        )}
        {!hasEnoughRuns && (
          <p className="mt-2.5 text-sm text-muted">
            Sync <span className="num font-outlier text-ink">{remaining}</span> more finished GitHub{" "}
            {remaining === 1 ? "run" : "runs"} before training a custom model.
          </p>
        )}
        {hasEnoughRuns && !hasEnoughFailures && (
          <p className="mt-2.5 text-sm text-muted">
            Need <span className="num font-outlier text-ink">{remainingFailures}</span> more failed{" "}
            {remainingFailures === 1 ? "run" : "runs"} before custom training. Keep the shared platform model
            selected on clean repositories or connect an active repo with CI failures.
          </p>
        )}
        {canEdit && (readyForCustom || Boolean(workspace.custom_model_version)) && (
          <div className="mt-4 flex flex-wrap gap-2">
            {workspace.model_mode !== "custom" && workspace.custom_model_version && (
              <Button type="button" variant="secondary" busy={isSwitching} onClick={() => onSelectMode("custom")}>
                Use custom model
              </Button>
            )}
            {readyForCustom && onTrainCustom && (
              <Button type="button" variant="secondary" busy={isTraining} onClick={onTrainCustom}>
                Train custom model
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
