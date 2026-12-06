import { useState } from "react";

import { IntegrationPanel } from "@/components/domain/IntegrationPanel";
import { PageHeader } from "@/components/ui/PageHeader";
import {
  useAlerts,
  useAvailableGitHubRepos,
  useCreateRepo,
  useCurrentWorkspace,
  useDeleteRepo,
  useJob,
  useRepos,
  useSyncRepo,
} from "@/lib/hooks";
import { useWorkspace } from "@/lib/workspace";

export function IntegrationsView() {
  const { workspace, canOperateWorkspace, hasUser } = useWorkspace();
  const repos = useRepos();
  const alerts = useAlerts();
  const workspaceQuery = useCurrentWorkspace();
  const availableReposQuery = useAvailableGitHubRepos({
    enabled: workspace === "mine" && hasUser,
  });
  const createRepo = useCreateRepo();
  const deleteRepo = useDeleteRepo();
  const syncRepo = useSyncRepo();
  const [activeJobId, setActiveJobId] = useState<number | null>(null);
  const [syncingRepoId, setSyncingRepoId] = useState<number | null>(null);
  const [connectingRepoName, setConnectingRepoName] = useState<string | null>(null);
  const job = useJob(activeJobId);

  const canEdit = canOperateWorkspace;
  const error = createRepo.error ?? deleteRepo.error ?? syncRepo.error;

  const isJobRunning = job.data?.status === "queued" || job.data?.status === "running";

  return (
    <>
      {error && (
        <p role="alert" aria-live="assertive" className="mb-4 text-bad">
          {error.message}
        </p>
      )}
      {job.data && (
        <p role="status" aria-live="polite" className="mb-4 text-sm text-ink-2">
          Sync job <span className="num font-outlier">#{job.data.id}</span>: {job.data.status}
          {job.data.status === "succeeded" && job.data.result_ref && (
            <>
              {" "}
              (<span className="num font-outlier">{String(job.data.result_ref.synced ?? 0)}</span> new runs imported)
            </>
          )}
          {job.data.status === "failed" && job.data.error && <> — {job.data.error}</>}
        </p>
      )}
      <IntegrationPanel
        reposQuery={repos}
        alertsQuery={alerts}
        workspaceData={workspaceQuery.data}
        availableReposQuery={workspace === "mine" && hasUser ? availableReposQuery : undefined}
        canEdit={canEdit}
        isBusy={createRepo.isPending}
        connectingRepoName={createRepo.isPending ? connectingRepoName : null}
        syncingRepoId={syncRepo.isPending || isJobRunning ? syncingRepoId : null}
        onAddRepo={(body) => {
          setConnectingRepoName(body.full_name);
          createRepo.mutate(body, {
            onSettled: () => setConnectingRepoName(null),
          });
        }}
        onDeleteRepo={(id) => deleteRepo.mutate(id)}
        onSyncRepo={(id) => {
          setSyncingRepoId(id);
          syncRepo.mutate(
            { id, limit: workspaceQuery.data?.max_sync_limit ?? 400 },
            {
              onSuccess: (createdJob) => {
                setActiveJobId(createdJob.id);
              },
            },
          );
        }}
      />
    </>
  );
}

export function IntegrationsPage() {
  return (
    <>
      <PageHeader
        title="Integrations"
        description="Connect GitHub Actions repositories to score live builds and send threshold alerts."
      />
      <IntegrationsView />
    </>
  );
}
