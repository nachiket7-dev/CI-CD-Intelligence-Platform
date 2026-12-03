import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "./api";
import type {
  AblationRequest,
  AdHocPredictRequest,
  CandidateKind,
  RepositoryCreateRequest,
  RunsQuery,
  SweepRequest,
} from "./types";

export const useHealth = () => useQuery({ queryKey: ["health"], queryFn: api.health });
export const useAuthSession = () => useQuery({ queryKey: ["auth", "session"], queryFn: api.authSession });
export const useRuns = (q: RunsQuery) => useQuery({ queryKey: ["runs", q], queryFn: () => api.runs(q) });
export const useRun = (id: number) => useQuery({ queryKey: ["run", id], queryFn: () => api.run(id) });
export const useModels = (source?: string) =>
  useQuery({ queryKey: ["models", source], queryFn: () => api.models(source) });
export const useReport = (modelId?: number) =>
  useQuery({ queryKey: ["report", modelId ?? "latest"], queryFn: () => api.report(modelId) });
export const useTracker = (source?: string) =>
  useQuery({ queryKey: ["tracker", source], queryFn: () => api.tracker(source) });
export const useSweepLatest = () => useQuery({ queryKey: ["sweep", "latest"], queryFn: api.latestSweep });
export const useAblationLatest = () => useQuery({ queryKey: ["ablation", "latest"], queryFn: api.latestAblation });
export const useRealDataLatest = () => useQuery({ queryKey: ["realdata", "latest"], queryFn: api.latestRealdata });
export const useDrift = (recentRuns = 100, source?: string) =>
  useQuery({ queryKey: ["drift", recentRuns, source], queryFn: () => api.drift(recentRuns, source) });
export const useRepos = () => useQuery({ queryKey: ["repos"], queryFn: api.repos });
export const useAlerts = (limit = 50) => useQuery({ queryKey: ["alerts", limit], queryFn: () => api.alerts(limit) });
export const useJob = (jobId: number | null) =>
  useQuery({
    queryKey: ["job", jobId],
    queryFn: () => api.job(jobId!),
    enabled: jobId !== null,
    refetchInterval: (query) => {
      const s = query.state.data?.status;
      return s === "queued" || s === "running" ? 1200 : false;
    },
  });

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
export const useScoreRun = () => useAction((id: number) => api.scoreRun(id));
export const useFinishRun = () => useAction((id: number) => api.finishRun(id));
export const useTrain = () =>
  useAction((vars: CandidateKind | { candidate: CandidateKind; source?: string }) =>
    typeof vars === "string" ? api.train(vars) : api.train(vars.candidate, 42, vars.source ?? "simulator"),
  );
export const usePromote = () => useAction((id: number) => api.promote(id));
export const useUpdateThreshold = () =>
  useAction(({ id, alert_threshold }: { id: number; alert_threshold: number }) =>
    api.updateModelThreshold(id, alert_threshold),
  );
export const useRunSweep = () => useAction((req: SweepRequest = {}) => api.runSweep(req));
export const useRunAblation = () => useAction((req: AblationRequest = {}) => api.runAblation(req));
export const useLogin = () => useAction((token: string) => api.login(token));
export const useLogout = () => useAction((_: void) => api.logout());
export const useCreateRepo = () => useAction((body: RepositoryCreateRequest) => api.createRepo(body));
export const useDeleteRepo = () => useAction((id: number) => api.deleteRepo(id));
export const useSyncRepo = () => useAction(({ id, limit }: { id: number; limit?: number }) => api.syncRepo(id, limit));
export const useAdHocPredict = () =>
  useAction((body: AdHocPredictRequest) => api.predictAdHoc(body));
