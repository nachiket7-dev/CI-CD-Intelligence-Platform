import { DriftPanel } from "@/components/domain/DriftPanel";
import { PageHeader } from "@/components/ui/PageHeader";
import { useDrift, useLiveRuns } from "@/lib/hooks";
import { useWorkspace } from "@/lib/workspace";

export function DriftView({ source, canOperate }: { source?: string; canOperate?: boolean }) {
  const drift = useDrift(100, source);
  const liveRuns = useLiveRuns();
  const allowSim = Boolean(canOperate) && source !== "github";

  return (
    <div className="space-y-6">
      {liveRuns.error && (
        <p role="alert" aria-live="assertive" className="text-bad">
          {liveRuns.error.message}
        </p>
      )}
      <DriftPanel
        query={drift}
        onSimulateLive={allowSim ? () => liveRuns.mutate({ count: 25, drift: false }) : undefined}
        onSimulateDrift={allowSim ? () => liveRuns.mutate({ count: 25, drift: true }) : undefined}
        isSimulating={liveRuns.isPending}
      />
    </div>
  );
}

export function DriftPage() {
  const { canOperateWorkspace } = useWorkspace();

  return (
    <>
      <PageHeader
        title="Data drift"
        description="Compare the training window against recent live runs to detect distribution shift in model inputs."
      />
      <DriftView canOperate={canOperateWorkspace} />
    </>
  );
}
