import { SelectField } from "@/components/ui/Field";
import { FilterTabs } from "@/components/ui/FilterTabs";
import { PageHeader } from "@/components/ui/PageHeader";
import { useHealth } from "@/lib/hooks";
import { useUrlState } from "@/lib/useUrlState";
import { useWorkspace } from "@/lib/workspace";
import { DriftView } from "./DriftPage";
import { IntegrationsView } from "./IntegrationsPage";
import { TrackerView } from "./TrackerPage";

export function MonitorPage() {
  const health = useHealth();
  const { workspace, canOperateWorkspace, hasUser } = useWorkspace();
  const [tab, setTab] = useUrlState("tab", "accuracy");
  const [sourceParam, setSourceParam] = useUrlState("source", "");

  const canOperate = canOperateWorkspace;
  const isLiveMode = health.data?.mode === "live";

  const accuracyDefault = workspace === "mine" || isLiveMode ? "github" : "all";
  const driftDefault = workspace === "mine" || isLiveMode ? "github" : "simulator";
  const effectiveAccuracySource = sourceParam || accuracyDefault;
  const effectiveDriftSource =
    sourceParam && sourceParam !== "all" ? sourceParam : driftDefault;

  return (
    <>
      <PageHeader
        title="Monitor"
        description="Live prediction accuracy, input drift, and connected GitHub repositories."
        actions={
          tab === "accuracy" ? (
            <SelectField
              label="Source"
              name="monitor-source"
              value={effectiveAccuracySource}
              onChange={(e) => setSourceParam(e.target.value)}
              options={[
                { value: "all", label: "All sources" },
                { value: "github", label: "GitHub Actions" },
                { value: "simulator", label: "Sandbox simulator" },
              ]}
            />
          ) : tab === "drift" ? (
            <SelectField
              label="Source"
              name="monitor-drift-source"
              value={effectiveDriftSource}
              onChange={(e) => setSourceParam(e.target.value)}
              options={[
                { value: "github", label: "GitHub Actions" },
                { value: "simulator", label: "Sandbox simulator" },
              ]}
            />
          ) : undefined
        }
      />

      {hasUser && workspace === "public" && !canOperate && (
        <p className="mb-4 text-sm text-muted">
          Viewing Public showcase (read-only). Switch to My workspace in the header to connect your own repositories.
        </p>
      )}

      <div className="mb-6">
        <FilterTabs
          label="Monitor sections"
          value={tab}
          onChange={setTab}
          options={[
            { value: "accuracy", label: "Live accuracy" },
            { value: "drift", label: "Input drift" },
            { value: "integrations", label: "Repos & alerts" },
          ]}
        />
      </div>

      {tab === "accuracy" && (
        <TrackerView source={effectiveAccuracySource === "all" ? undefined : effectiveAccuracySource} />
      )}
      {tab === "drift" && (
        <DriftView source={effectiveDriftSource} canOperate={canOperate} />
      )}
      {tab === "integrations" && <IntegrationsView />}
    </>
  );
}
