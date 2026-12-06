import { mockRequest } from "./mocks";
import type {
  AblationReport,
  AblationRequest,
  AdHocPredictRequest,
  AdHocPredictResponse,
  AlertDelivery,
  AuthSession,
  AvailableGitHubRepo,
  BackgroundJob,
  CandidateKind,
  DriftReport,
  Health,
  Model,
  RealDataReport,
  Report,
  RepositoryCreateRequest,
  RepositoryIntegration,
  Run,
  RunCounts,
  RunDetail,
  RunList,
  RunsQuery,
  SweepReport,
  SweepRequest,
  Tracker,
  Workspace,
  WorkspaceModelMode,
  WorkspaceScope,
} from "./types";

/** Set VITE_USE_MOCKS=true (npm run dev:mock) to build UI without the backend running. */
export const USE_MOCKS = import.meta.env.VITE_USE_MOCKS === "true";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
): Promise<T> {
  if (USE_MOCKS) return mockRequest<T>(method, path, body);

  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      credentials: "include",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, "Cannot reach the backend. Start it with `uvicorn app.main:app --reload` in backend/.");
  }
  if (!res.ok) {
    let detail = "";
    const text = await res.text().catch(() => "");
    if (text) {
      try {
        const json = JSON.parse(text);
        if (json && typeof json === "object" && "detail" in json && json.detail !== undefined) {
          detail = typeof json.detail === "string" ? json.detail : JSON.stringify(json.detail);
        } else {
          detail = text.trim();
        }
      } catch {
        detail = text.trim();
      }
    }
    detail = detail || res.statusText || `Request failed (${res.status})`;
    throw new ApiError(res.status, detail);
  }
  return res.json() as Promise<T>;
}

function query(params: Record<string, string | number | boolean | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}

export const api = {
  health: (workspace?: WorkspaceScope) => request<Health>("GET", `/health${query({ workspace })}`),
  runs: (q: RunsQuery) =>
    request<RunList>(
      "GET",
      `/runs${query({
        ...q,
        core_only: q.core_only ? "true" : undefined,
      })}`,
    ),
  run: (id: number, workspace?: WorkspaceScope) => request<RunDetail>("GET", `/runs/${id}${query({ workspace })}`),
  scoreRun: (id: number, workspace?: WorkspaceScope) =>
    request<RunDetail>("POST", `/runs/${id}/predict${query({ workspace })}`),
  finishRun: (id: number, workspace?: WorkspaceScope) =>
    request<RunDetail>("POST", `/runs/${id}/finish${query({ workspace })}`),
  simulate: (body: { runs_per_scenario?: number; seed?: number; pending?: number } = {}) =>
    request<RunCounts>("POST", "/simulate", body),
  liveRuns: (options: number | { count?: number; drift?: boolean } = 5) => {
    const body = typeof options === "number" ? { count: options } : options;
    return request<Run[]>("POST", "/simulate/live", body);
  },
  models: (source?: string, workspace?: WorkspaceScope) =>
    request<Model[]>("GET", `/models${query({ source, workspace })}`),
  train: (candidate: CandidateKind, seed = 42, source = "simulator", wait?: boolean, workspace?: WorkspaceScope) =>
    request<Model | BackgroundJob>(
      "POST",
      `/models/train${query({ wait: wait === false ? "false" : undefined, workspace })}`,
      { candidate, seed, source },
    ),
  promote: (id: number, workspace?: WorkspaceScope) =>
    request<Model>("POST", `/models/${id}/promote${query({ workspace })}`),
  updateModelThreshold: (id: number, alert_threshold: number, workspace?: WorkspaceScope) =>
    request<Model>("PATCH", `/models/${id}/threshold${query({ workspace })}`, { alert_threshold }),
  report: (modelId?: number, source?: string, workspace?: WorkspaceScope) =>
    request<Report>(
      "GET",
      modelId ? `/reports/${modelId}${query({ workspace })}` : `/reports/latest${query({ source, workspace })}`,
    ),
  tracker: (source?: string, workspace?: WorkspaceScope) =>
    request<Tracker>("GET", `/tracker${query({ source, workspace })}`),
  latestSweep: async () => {
    try {
      return await request<SweepReport | null>("GET", "/reports/sweeps/latest");
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) return null;
      throw err;
    }
  },
  runSweep: (body: SweepRequest = {}, wait?: boolean) =>
    request<SweepReport | BackgroundJob>(
      "POST",
      `/reports/sweep${query({ wait: wait === false ? "false" : undefined })}`,
      body,
    ),
  latestAblation: async () => {
    try {
      return await request<AblationReport | null>("GET", "/reports/ablation");
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) return null;
      throw err;
    }
  },
  runAblation: (body: AblationRequest = {}, wait?: boolean) =>
    request<AblationReport | BackgroundJob>(
      "POST",
      `/reports/ablation${query({ wait: wait === false ? "false" : undefined })}`,
      body,
    ),
  latestRealdata: async () => {
    try {
      return await request<RealDataReport | null>("GET", "/reports/realdata");
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) return null;
      throw err;
    }
  },
  drift: async (
    recentRuns = 100,
    source?: string,
    workspace?: WorkspaceScope,
    allowEvalFallback = true,
  ) => {
    try {
      return await request<DriftReport | null>(
        "GET",
        `/drift${query({
          recent_runs: recentRuns,
          source,
          workspace,
          allow_eval_fallback: allowEvalFallback ? "true" : undefined,
        })}`,
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) return null;
      throw err;
    }
  },
  authSession: () => request<AuthSession>("GET", "/auth/session"),
  login: (token: string) => request<AuthSession>("POST", "/auth/login", { token }),
  logout: () => request<AuthSession>("POST", "/auth/logout"),
  currentWorkspace: (workspace?: WorkspaceScope) =>
    request<Workspace>("GET", `/workspaces/current${query({ workspace })}`),
  updateWorkspaceMode: (model_mode: WorkspaceModelMode, workspace: WorkspaceScope = "mine") =>
    request<Workspace>("PATCH", `/workspaces/current${query({ workspace })}`, { model_mode }),
  availableGitHubRepos: () => request<AvailableGitHubRepo[]>("GET", "/integrations/github/available"),
  repos: (workspace?: WorkspaceScope) =>
    request<RepositoryIntegration[]>("GET", `/integrations/github/repos${query({ workspace })}`),
  createRepo: (body: RepositoryCreateRequest, workspace?: WorkspaceScope) =>
    request<RepositoryIntegration>("POST", `/integrations/github/repos${query({ workspace })}`, body),
  deleteRepo: (id: number, workspace?: WorkspaceScope) =>
    request<{ status: string }>("DELETE", `/integrations/github/repos/${id}${query({ workspace })}`),
  syncRepo: (id: number, limit = 200, workspace?: WorkspaceScope) =>
    request<BackgroundJob>("POST", `/integrations/github/repos/${id}/sync${query({ limit, workspace })}`),
  alerts: (limit = 50, workspace?: WorkspaceScope) =>
    request<AlertDelivery[]>("GET", `/alerts${query({ limit, workspace })}`),
  job: (id: number, workspace?: WorkspaceScope) =>
    request<BackgroundJob>("GET", `/jobs/${id}${query({ workspace })}`),
  predictAdHoc: (body: AdHocPredictRequest, source?: string, workspace?: WorkspaceScope) =>
    request<AdHocPredictResponse>("POST", `/predict${query({ source, workspace })}`, body),
};
