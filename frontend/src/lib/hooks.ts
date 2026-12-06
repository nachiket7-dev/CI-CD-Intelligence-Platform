import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "./api";
import type {
  AblationRequest,
  AdHocPredictRequest,
  CandidateKind,
  RepositoryCreateRequest,
  RunsQuery,
  SweepRequest,
  WorkspaceModelMode,
} from "./types";
import { useWorkspace } from "./workspace";

export const useHealth = () => {
  const { workspace } = useWorkspace();
  return useQuery({ queryKey: ["health", workspace], queryFn: () => api.health(workspace) });
};

export const useAuthSession = () => useQuery({ queryKey: ["auth", "session"], queryFn: api.authSession });

export const useCurrentWorkspace = (options?: { enabled?: boolean }) => {
  const { workspace } = useWorkspace();
  return useQuery({
    queryKey: ["workspace", "current", workspace],
    queryFn: () => api.currentWorkspace(workspace),
    enabled: options?.enabled ?? true,
  });
};

export const useAvailableGitHubRepos = (options?: { enabled?: boolean }) =>
  useQuery({
    queryKey: ["github", "available"],
    queryFn: api.availableGitHubRepos,
    enabled: options?.enabled ?? true,
  });

export const useRuns = (q: RunsQuery) => {
  const { workspace } = useWorkspace();
  const scoped: RunsQuery = { ...q, workspace: q.workspace ?? workspace };
  return useQuery({ queryKey: ["runs", scoped], queryFn: () => api.runs(scoped) });
};

export const useRun = (id: number) => {
  const { workspace } = useWorkspace();
  return useQuery({ queryKey: ["run", workspace, id], queryFn: () => api.run(id, workspace) });
};

export const useModels = (source?: string) => {
  const { workspace } = useWorkspace();
  return useQuery({ queryKey: ["models", workspace, source], queryFn: () => api.models(source, workspace) });
};

export const useReport = (modelId?: number, source?: string, options?: { enabled?: boolean }) => {
  const { workspace } = useWorkspace();
  return useQuery({
    queryKey: ["report", workspace, modelId ?? "latest", source],
    queryFn: () => api.report(modelId, source, workspace),
    enabled: options?.enabled ?? true,
  });
};

export const useTracker = (source?: string) => {
  const { workspace } = useWorkspace();
  return useQuery({ queryKey: ["tracker", workspace, source], queryFn: () => api.tracker(source, workspace) });
};

export const useSweepLatest = (options?: { enabled?: boolean }) =>
  useQuery({ queryKey: ["sweep", "latest"], queryFn: api.latestSweep, enabled: options?.enabled ?? true });

export const useAblationLatest = (options?: { enabled?: boolean }) =>
  useQuery({ queryKey: ["ablation", "latest"], queryFn: api.latestAblation, enabled: options?.enabled ?? true });

export const useRealDataLatest = (options?: { enabled?: boolean }) =>
  useQuery({ queryKey: ["realdata", "latest"], queryFn: api.latestRealdata, enabled: options?.enabled ?? true });

export const useDrift = (
  recentRuns = 100,
  source?: string,
  options?: { enabled?: boolean; allowEvalFallback?: boolean },
) => {
  const { workspace } = useWorkspace();
  const allowEvalFallback = options?.allowEvalFallback ?? true;
  return useQuery({
    queryKey: ["drift", workspace, recentRuns, source, allowEvalFallback],
    queryFn: () => api.drift(recentRuns, source, workspace, allowEvalFallback),
    enabled: options?.enabled ?? true,
  });
};

export const useRepos = () => {
  const { workspace } = useWorkspace();
  return useQuery({ queryKey: ["repos", workspace], queryFn: () => api.repos(workspace) });
};

export const useAlerts = (limit = 50) => {
  const { workspace } = useWorkspace();
  return useQuery({ queryKey: ["alerts", workspace, limit], queryFn: () => api.alerts(limit, workspace) });
};

export const useJob = (jobId: number | null) => {
  const { workspace } = useWorkspace();
  return useQuery({
    queryKey: ["job", workspace, jobId],
    queryFn: () => api.job(jobId!, workspace),
    enabled: jobId !== null,
    refetchInterval: (query) => {
      const s = query.state.data?.status;
      return s === "queued" || s === "running" ? 1200 : false;
    },
  });
};

/** Any action can change runs, models, the tracker and the health summary, so refresh everything. */
function useAction<TVars, TResult>(fn: (vars: TVars) => Promise<TResult>) {
  const queryClient = useQueryClient();
  return useMutation<TResult, Error, TVars>({
    mutationFn: fn,
    onSuccess: () => queryClient.invalidateQueries(),
  });
}

export const useSimulate = () => useAction((_: void) => api.simulate());
export const useLiveRuns = () =>
  useAction((options?: number | { count?: number; drift?: boolean }) => api.liveRuns(options ?? 5));

export const useScoreRun = () => {
  const { workspace } = useWorkspace();
  return useAction((id: number) => api.scoreRun(id, workspace));
};

export const useFinishRun = () => {
  const { workspace } = useWorkspace();
  return useAction((id: number) => api.finishRun(id, workspace));
};

export const useTrain = () => {
  const { workspace } = useWorkspace();
  return useAction((vars: CandidateKind | { candidate: CandidateKind; source?: string; wait?: boolean }) =>
    typeof vars === "string"
      ? api.train(vars, 42, "simulator", undefined, workspace)
      : api.train(vars.candidate, 42, vars.source ?? "simulator", vars.wait, workspace),
  );
};

export const usePromote = () => {
  const { workspace } = useWorkspace();
  return useAction((id: number) => api.promote(id, workspace));
};

export const useUpdateThreshold = () => {
  const { workspace } = useWorkspace();
  return useAction(({ id, alert_threshold }: { id: number; alert_threshold: number }) =>
    api.updateModelThreshold(id, alert_threshold, workspace),
  );
};

export const useRunSweep = () =>
  useAction((vars: (SweepRequest & { wait?: boolean }) = {}) => {
    const { wait, ...req } = vars;
    return api.runSweep(req, wait);
  });

export const useRunAblation = () =>
  useAction((vars: (AblationRequest & { wait?: boolean }) = {}) => {
    const { wait, ...req } = vars;
    return api.runAblation(req, wait);
  });

export const useLogin = () => useAction((token: string) => api.login(token));

export const useLogout = () => {
  const queryClient = useQueryClient();
  const { clearWorkspacePreference } = useWorkspace();
  return useMutation({
    mutationFn: (_: void) => api.logout(),
    onSuccess: () => {
      clearWorkspacePreference();
      queryClient.invalidateQueries();
    },
  });
};

export const useUpdateWorkspaceMode = () => {
  const { workspace } = useWorkspace();
  return useAction((model_mode: WorkspaceModelMode) => api.updateWorkspaceMode(model_mode, workspace));
};

export const useCreateRepo = () => {
  const { workspace } = useWorkspace();
  return useAction((body: RepositoryCreateRequest) => api.createRepo(body, workspace));
};

export const useDeleteRepo = () => {
  const { workspace } = useWorkspace();
  return useAction((id: number) => api.deleteRepo(id, workspace));
};

export const useSyncRepo = () => {
  const { workspace } = useWorkspace();
  return useAction(({ id, limit }: { id: number; limit?: number }) => api.syncRepo(id, limit, workspace));
};

export const useAdHocPredict = () => {
  const { workspace } = useWorkspace();
  return useAction((vars: AdHocPredictRequest | { body: AdHocPredictRequest; source?: string }) =>
    "body" in vars ? api.predictAdHoc(vars.body, vars.source, workspace) : api.predictAdHoc(vars, undefined, workspace),
  );
};
