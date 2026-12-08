/**
 * Mock backend for building UI without the API running (`npm run dev:mock`).
 *
 * It is stateful in memory, so scoring, finishing, training and promoting behave like the real
 * thing. Everything here is SAMPLE data: totals add up and dates sequence, but none of it is a
 * measurement. The UI shows a "sample data" banner whenever mocks are on.
 */
import type {
  AblationReport,
  AdHocPredictRequest,
  AlertDelivery,
  AuthUser,
  AvailableGitHubRepo,
  BackgroundJob,
  CandidateKind,
  DriftReport,
  Model,
  ModelScores,
  Prediction,
  RealDataReport,
  Report,
  RepositoryCreateRequest,
  RepositoryIntegration,
  Run,
  RunDetail,
  Signal,
  SweepReport,
  Tracker,
  Workspace,
  WorkspaceModelMode,
} from "./types";

const wait = (ms = 220) => new Promise((resolve) => setTimeout(resolve, ms));

function seeded(seed: number) {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const REPOS = ["stable", "risky-deps", "flaky-workflows"];
const WORKFLOWS: Record<string, string[]> = {
  stable: ["build", "unit-tests", "lint"],
  "risky-deps": ["build", "integration-tests", "package-audit"],
  "flaky-workflows": ["build", "e2e-browser", "deploy-preview"],
};
const BASE = Date.UTC(2026, 0, 5, 8, 0, 0);
const iso = (ms: number) => new Date(ms).toISOString().replace("Z", "");

interface MockRun extends Run {
  willFail: boolean;
  duration: number;
  prediction: Prediction | null;
  outcome: RunDetail["outcome"];
}

function scores(
  prAuc: number,
  brier: number,
  recall: number | null,
  n = 96,
  brierUncalibrated?: number,
  recallTop15: number | null = 0.42,
  liftTop15: number | null = 2.8,
): ModelScores {
  return {
    pr_auc: prAuc,
    brier,
    prevalence: 0.19,
    recall_at_precision: recall,
    recall_at_top_15: recallTop15,
    lift_at_top_15: liftTop15,
    precision_target: 0.5,
    n,
    brier_uncalibrated: brierUncalibrated ?? Math.round((brier + 0.007) * 10000) / 10000,
  };
}

function makeModel(id: number, algo: Model["algo"], status: Model["status"]): Model {
  const weak = algo === "weak_stump";
  const candidate = weak
    ? scores(0.19, 0.157, null, 96, 0.162, 0.16, 1.07)
    : scores(0.35, 0.145, 0.14, 96, 0.152, 0.44, 2.93);
  const passed = !weak;
  return {
    id,
    version: `v${String(id).padStart(3, "0")}-${algo}`,
    source: "simulator",
    algo,
    seed: 42,
    status,
    alert_threshold: status === "active" ? 0.45 : null,
    created_at: iso(Date.now()),
    n_train: 2400,
    n_val: 800,
    n_test: 800,
    metrics: {
      majority: scores(0.19, 0.157, null, 96, undefined, 0.15, 1.0),
      logreg: scores(0.34, 0.148, 0.125, 96, undefined, 0.38, 2.53),
      candidate,
    },
    gate: {
      passed,
      reason: passed ? "Passed all gate checks." : "Rejected: Candidate PR-AUC 0.190 vs best baseline (logreg) 0.340: gain -0.150, required +0.010.",
      checks: [
        { name: "beats_baseline_pr_auc", passed, detail: `Candidate PR-AUC ${candidate.pr_auc.toFixed(3)} vs best baseline (logreg) 0.340: gain ${(candidate.pr_auc - 0.34).toFixed(3)}, required +0.010.` },
        { name: "brier_not_worse", passed, detail: `Candidate Brier ${candidate.brier.toFixed(4)} vs best baseline 0.1480 (tolerance 0.0020).` },
        { name: "leakage_contract", passed: true, detail: "Feature columns satisfy the contract." },
      ],
    },
    importances: {
      workflow_fail_rate_recent: 0.118,
      queue_depth_at_start: 0.041,
      lines_changed: 0.035,
      touches_dependencies: 0.026,
      hours_since_last_failure: 0.019,
      author_recent_fail_rate: 0.012,
      hour_of_day: 0.006,
    },
  };
}

const rand = seeded(7);
let nextRunId = 1;
const runs: MockRun[] = [];
function addRun(startMs: number, pending: boolean): MockRun {
  const repo = REPOS[Math.floor(rand() * REPOS.length)];
  const workflows = WORKFLOWS[repo];
  const lines = Math.max(1, Math.round(Math.exp(3 + rand() * 3.2)));
  const deps = rand() < 0.22;
  const risk = 0.08 + (deps ? 0.18 : 0) + Math.min(0.25, lines / 2400) + (repo === "flaky-workflows" ? 0.12 : 0);
  const willFail = rand() < risk;
  const duration = 120 + rand() * 600;
  const run: MockRun = {
    id: nextRunId++,
    repo,
    workflow_name: workflows[Math.floor(rand() * workflows.length)],
    trigger_type: ["push", "pull_request", "schedule"][Math.floor(rand() * 3)],
    author: `dev-0${Math.floor(rand() * 6)}`,
    files_changed: Math.max(1, Math.round(lines / 30)),
    lines_changed: lines,
    touches_dependencies: deps,
    touches_ci_config: rand() < 0.05,
    touches_tests: rand() < 0.35,
    docs_only: rand() < 0.08,
    run_attempt: rand() < 0.1 ? 2 : 1,
    queue_depth_at_start: Math.round(rand() * 9),
    branch: "main",
    commit_sha: `a1b2c3d${String(nextRunId).padStart(2, "0")}`,
    started_at: iso(startMs),
    status: pending ? "pending" : willFail ? "failed" : "passed",
    risk: null,
    backtest_risk: null,
    model_version: null,
    willFail,
    duration,
    prediction: null,
    outcome: pending
      ? null
      : { failed: willFail, duration_s: duration, finished_at: iso(startMs + duration * 1000), recorded_at: iso(BASE) },
  };
  runs.push(run);
  return run;
}
for (let i = 0; i < 54; i++) addRun(BASE + i * 41 * 60_000, i >= 48);

const models: Model[] = [makeModel(2, "weak_stump", "rejected"), makeModel(1, "hist_gb", "active")];

function signalsFor(run: MockRun): Signal[] {
  const all: Signal[] = [
    { feature: "workflow_fail_rate_recent", value: run.repo === "flaky-workflows" ? 0.31 : 0.12, typical: 0.15, effect: run.repo === "flaky-workflows" ? 0.09 : -0.02 },
    { feature: "lines_changed", value: run.lines_changed, typical: 52, effect: Math.min(0.14, (run.lines_changed - 52) / 1600) },
    { feature: "touches_dependencies", value: run.touches_dependencies ? 1 : 0, typical: 0, effect: run.touches_dependencies ? 0.07 : -0.01 },
    { feature: "queue_depth_at_start", value: run.queue_depth_at_start, typical: 5, effect: (run.queue_depth_at_start - 5) / 90 },
  ];
  return all.sort((a, b) => Math.abs(b.effect) - Math.abs(a.effect));
}

function score(run: MockRun) {
  const signals = signalsFor(run);
  const p = Math.min(0.92, Math.max(0.03, 0.15 + signals.reduce((sum, s) => sum + s.effect, 0)));
  run.risk = p;
  run.model_version = models.find((m) => m.status === "active")!.version;
  run.prediction = {
    id: run.id,
    probability: p,
    model_version: run.model_version,
    predicted_at: iso(Date.now()),
    signals,
    features: {
      repo: run.repo,
      workflow_name: run.workflow_name,
      trigger_type: run.trigger_type,
      files_changed: run.files_changed,
      lines_changed: run.lines_changed,
      touches_dependencies: Number(run.touches_dependencies),
      touches_ci_config: Number(run.touches_ci_config),
      queue_depth_at_start: run.queue_depth_at_start,
      workflow_fail_rate_recent: 0.14,
      hours_since_last_failure: 31.5,
      author_recent_fail_rate: 0.17,
      hour_of_day: 14,
      day_of_week: 2,
    },
  };
}
// Enough earlier predictions so the tracker and reliability chart render in mock mode.
const finishedRuns = runs.filter((r) => r.status !== "pending");
finishedRuns.slice(-24).forEach((r) => {
  score(r);
  r.prediction!.predicted_at = iso(BASE);
});
// Populate held-out test evaluation scores on earlier finished rows that were not live-scored.
finishedRuns
  .filter((r) => r.risk === null)
  .slice(-16)
  .forEach((r) => {
    const sigs = signalsFor(r);
    r.backtest_risk = Math.min(
      0.88,
      Math.max(0.04, Math.round((0.14 + sigs.reduce((sum, s) => sum + s.effect, 0)) * 1000) / 1000),
    );
  });
runs.filter((r) => r.status === "pending").slice(0, 3).forEach(score);

function detail(run: MockRun): RunDetail {
  const trail: RunDetail["trail"] = [{ kind: "started", label: "Run started", at: run.started_at, clock: "simulated" }];
  if (run.prediction) trail.push({ kind: "scored", label: "Risk scored before the run finished", at: run.prediction.predicted_at, clock: "system" });
  if (run.outcome) {
    trail.push({ kind: "finished", label: run.outcome.failed ? "Run failed" : "Run passed", at: run.outcome.finished_at, clock: "simulated" });
    trail.push({ kind: "recorded", label: "Outcome recorded", at: run.outcome.recorded_at, clock: "system" });
  }
  const { willFail: _w, duration: _d, ...rest } = run;
  return { ...rest, trail, predicted_before_outcome: run.prediction && run.outcome ? true : null };
}

const counts = (list: MockRun[]) => ({
  total: list.length,
  pending: list.filter((r) => r.status === "pending").length,
  passed: list.filter((r) => r.status === "passed").length,
  failed: list.filter((r) => r.status === "failed").length,
});

function report(model: Model): Report {
  const pr = (top: number, power: number) =>
    Array.from({ length: 21 }, (_, i) => {
      const recall = i / 20;
      return { recall, precision: 0.19 + (top - 0.19) * Math.pow(1 - recall, power) };
    });
  const weak = model.algo === "weak_stump";
  const rel = (spread: number) =>
    [0.06, 0.12, 0.18, 0.25, 0.33, 0.45].map((p) => ({ mean_predicted: p, observed_rate: Math.max(0.02, p + spread * (0.5 - p)), count: 16 }));
  return {
    model,
    precision_target: 0.5,
    windows: {
      train: { from: "2026-01-05T08:00:00", to: "2026-02-18T11:12:00" },
      validation: { from: "2026-02-18T11:20:00", to: "2026-03-06T09:40:00" },
      test: { from: "2026-03-06T09:55:00", to: "2026-03-24T17:30:00" },
    },
    thresholds: [0.05, 0.08, 0.1, 0.12, 0.15, 0.2, 0.3, 0.4, 0.5].map((t) => ({
      threshold: t,
      precision: Math.round(Math.min(0.5, 0.16 + t * 0.68) * 1000) / 1000,
      recall: Math.round(Math.max(0.18, 0.96 - t * 1.48) * 1000) / 1000,
      flagged_share: Math.round(Math.max(0.12, 0.88 - t * 1.44) * 1000) / 1000,
    })),
    pr_curves: { majority: pr(0.19, 0), logreg: pr(0.62, 3.2), candidate: pr(weak ? 0.2 : 0.66, weak ? 6 : 3.0) },
    reliability: { candidate: rel(weak ? 0.5 : 0.12), logreg: rel(0.2) },
    generalisation: [
      { scenario: "busy-queue", majority_pr_auc: 0.182, logreg_pr_auc: 0.315, candidate_pr_auc: weak ? 0.183 : 0.328 },
      { scenario: "flaky-workflows", majority_pr_auc: 0.21, logreg_pr_auc: 0.322, candidate_pr_auc: weak ? 0.195 : 0.339 },
      { scenario: "risky-deps", majority_pr_auc: 0.188, logreg_pr_auc: 0.334, candidate_pr_auc: weak ? 0.19 : 0.345 },
      { scenario: "stable", majority_pr_auc: 0.185, logreg_pr_auc: 0.351, candidate_pr_auc: weak ? 0.189 : 0.362 },
    ],
    test_predictions: runs
      .filter((r) => r.outcome !== null)
      .slice(-24)
      .reverse()
      .map((r) => ({
        run_id: r.id,
        repo: r.repo,
        workflow_name: r.workflow_name,
        probability: r.backtest_risk ?? r.risk ?? 0.16,
        failed: r.outcome!.failed,
        started_at: r.started_at,
      })),
  };
}

export const SAMPLE_REPORT: Report = report(models[1]);

function tracker(): Tracker {
  const scored = runs.filter((r) => r.outcome && r.prediction);
  const brier = scored.reduce((s, r) => s + Math.pow(r.prediction!.probability - Number(r.outcome!.failed), 2), 0) / Math.max(1, scored.length);
  const band = (label: string, lo: number, hi: number) => {
    const sel = scored.filter((r) => r.prediction!.probability >= lo && r.prediction!.probability < hi);
    return { label, range: [lo, Math.min(hi, 1)] as [number, number], count: sel.length, failure_rate: sel.length ? sel.filter((r) => r.outcome!.failed).length / sel.length : null };
  };
  const reliability =
    scored.length >= 20
      ? [
          [0, 0.15],
          [0.15, 0.25],
          [0.25, 0.4],
          [0.4, 1.01],
        ]
          .map(([lo, hi]) => {
            const bin = scored.filter((r) => r.prediction!.probability >= lo && r.prediction!.probability < hi);
            if (!bin.length) return null;
            return {
              mean_predicted: bin.reduce((s, r) => s + r.prediction!.probability, 0) / bin.length,
              observed_rate: bin.filter((r) => r.outcome!.failed).length / bin.length,
              count: bin.length,
            };
          })
          .filter((x): x is { mean_predicted: number; observed_rate: number; count: number } => x !== null)
      : [];
  const threshold = models.find((m) => m.status === "active")?.alert_threshold ?? 0.45;
  return {
    n_scored: scored.length,
    n_awaiting: runs.filter((r) => !r.outcome && r.prediction).length,
    brier: scored.length ? brier : null,
    reliability,
    bands: [band("Low", 0, 0.2), band("Medium", 0.2, 0.5), band("High", 0.5, 1.01)],
    recent: scored
      .slice(-12)
      .reverse()
      .map((r) => ({
        run_id: r.id,
        probability: r.prediction!.probability,
        failed: r.outcome!.failed,
        predicted_at: r.prediction!.predicted_at,
        recorded_at: r.outcome!.recorded_at,
        repo: r.repo,
        workflow_name: r.workflow_name,
        alert_threshold: threshold,
      })),
  };
}

export function makeMockSweep(candidate: CandidateKind = "hist_gb", seeds = 5, runsPerScenario = 1000): SweepReport {
  const weak = candidate === "weak_stump";
  return {
    id: 1,
    created_at: iso(Date.now()),
    seeds,
    runs_per_scenario: runsPerScenario,
    candidate,
    precision_target: 0.5,
    gate_pass_rate: weak ? 0.0 : 1.0,
    passed_seeds: weak ? 0 : seeds,
    metrics: {
      majority: {
        pr_auc: { mean: 0.191, spread: 0.002 },
        brier: { mean: 0.155, spread: 0.001 },
        recall: { mean: null, spread: null },
      },
      logreg: {
        pr_auc: { mean: 0.342, spread: 0.015 },
        brier: { mean: 0.147, spread: 0.002 },
        recall: { mean: 0.128, spread: 0.024 },
      },
      candidate: {
        pr_auc: weak ? { mean: 0.19, spread: 0.005 } : { mean: 0.354, spread: 0.012 },
        brier: weak ? { mean: 0.156, spread: 0.003 } : { mean: 0.144, spread: 0.002 },
        recall: weak ? { mean: null, spread: null } : { mean: 0.142, spread: 0.018 },
      },
    },
    leave_one_out: [
      {
        scenario: "busy-queue",
        majority_pr_auc: { mean: 0.182, spread: 0.004 },
        logreg_pr_auc: { mean: 0.315, spread: 0.012 },
        candidate_pr_auc: weak ? { mean: 0.183, spread: 0.006 } : { mean: 0.328, spread: 0.014 },
      },
      {
        scenario: "flaky-workflows",
        majority_pr_auc: { mean: 0.21, spread: 0.005 },
        logreg_pr_auc: { mean: 0.322, spread: 0.018 },
        candidate_pr_auc: weak ? { mean: 0.195, spread: 0.008 } : { mean: 0.339, spread: 0.016 },
      },
      {
        scenario: "risky-deps",
        majority_pr_auc: { mean: 0.188, spread: 0.003 },
        logreg_pr_auc: { mean: 0.334, spread: 0.014 },
        candidate_pr_auc: weak ? { mean: 0.19, spread: 0.005 } : { mean: 0.345, spread: 0.011 },
      },
      {
        scenario: "stable",
        majority_pr_auc: { mean: 0.185, spread: 0.003 },
        logreg_pr_auc: { mean: 0.351, spread: 0.011 },
        candidate_pr_auc: weak ? { mean: 0.189, spread: 0.004 } : { mean: 0.362, spread: 0.015 },
      },
    ],
  };
}

export const SAMPLE_SWEEP: SweepReport = makeMockSweep("hist_gb");
let latestSweep: SweepReport | null = SAMPLE_SWEEP;

export function makeMockAblation(
  candidate: CandidateKind = "hist_gb",
  seeds = 5,
  runsPerScenario = 1000,
): AblationReport {
  return {
    id: 1,
    created_at: iso(Date.now()),
    seeds,
    runs_per_scenario: runsPerScenario,
    candidate,
    full_model_pr_auc: { mean: 0.354, spread: 0.012 },
    groups: [
      {
        group_id: "rolling_history",
        name: "Rolling history features",
        features: ["workflow_fail_rate_recent", "hours_since_last_failure", "author_recent_fail_rate"],
        pr_auc: { mean: 0.312, spread: 0.015 },
        delta_pr_auc: { mean: -0.042, spread: 0.008 },
      },
      {
        group_id: "queue_and_timing",
        name: "Queue and timing",
        features: ["queue_depth_at_start", "hour_of_day", "day_of_week"],
        pr_auc: { mean: 0.341, spread: 0.011 },
        delta_pr_auc: { mean: -0.013, spread: 0.005 },
      },
      {
        group_id: "change_size",
        name: "Change size",
        features: ["files_changed", "lines_changed"],
        pr_auc: { mean: 0.338, spread: 0.014 },
        delta_pr_auc: { mean: -0.016, spread: 0.006 },
      },
      {
        group_id: "dependency_and_ci_flags",
        name: "Dependency and CI-config flags",
        features: ["touches_dependencies", "touches_ci_config"],
        pr_auc: { mean: 0.348, spread: 0.013 },
        delta_pr_auc: { mean: -0.006, spread: 0.003 },
      },
    ],
    deliberate_leak: {
      forbidden_field: "duration_s",
      contract_caught: true,
      contract_error: "'duration_s' is only known after the run (forbidden)",
      gate_caught: true,
      gate_passed: false,
      gate_violations: ["'duration_s' is only known after the run (forbidden)"],
    },
  };
}

export const SAMPLE_ABLATION: AblationReport = makeMockAblation("hist_gb");
let latestAblation: AblationReport | null = SAMPLE_ABLATION;

export const SAMPLE_REALDATA_REPORT: RealDataReport = {
  id: 1,
  created_at: iso(Date.now()),
  dataset_name: "Mendeley Data: GitHub Actions CI/CD failure dataset (GADFPD)",
  doi: "10.17632/mggwn7rj9f.1",
  licence: "CC BY 4.0",
  total_rows: 303079,
  candidate: "hist_gb",
  metrics: {
    majority: scores(0.185, 0.158, null),
    logreg: scores(0.338, 0.149, 0.12),
    candidate: scores(0.358, 0.143, 0.15, 96, 0.151),
  },
  gate: {
    passed: true,
    reason: "Passed all gate checks.",
    checks: [
      { name: "beats_baseline_pr_auc", passed: true, detail: "Candidate PR-AUC 0.358 vs best baseline 0.338: gain +0.020, required +0.010." },
      { name: "brier_not_worse", passed: true, detail: "Candidate Brier 0.1430 vs best baseline 0.1490." },
      { name: "leakage_contract", passed: true, detail: "Clean: no columns violate contract.py." },
    ],
  },
  thresholds: [
    { threshold: 0.1, precision: 0.24, recall: 0.88, flagged_share: 0.76 },
    { threshold: 0.2, precision: 0.32, recall: 0.72, flagged_share: 0.52 },
    { threshold: 0.3, precision: 0.41, recall: 0.58, flagged_share: 0.38 },
    { threshold: 0.4, precision: 0.48, recall: 0.44, flagged_share: 0.25 },
    { threshold: 0.5, precision: 0.54, recall: 0.32, flagged_share: 0.16 },
  ],
  importances: {
    workflow_fail_rate_recent: 0.124,
    lines_changed: 0.045,
    files_changed: 0.038,
    hours_since_last_failure: 0.022,
    author_recent_fail_rate: 0.015,
    hour_of_day: 0.008,
  },
  available_features: [
    "repo",
    "workflow_name",
    "trigger_type",
    "files_changed",
    "lines_changed",
    "workflow_fail_rate_recent",
    "hours_since_last_failure",
    "author_recent_fail_rate",
    "hour_of_day",
    "day_of_week",
  ],
  missing_contract_features: [
    {
      feature: "touches_dependencies",
      reason: "Commit churn is recorded, but not individual file paths or diffs.",
    },
    {
      feature: "touches_ci_config",
      reason: "Changes to .github/workflows/* are not flagged in commit metadata.",
    },
    {
      feature: "queue_depth_at_start",
      reason: "Runner queue depth at start instant is not available in the dataset.",
    },
  ],
  dropped_columns: [
    "duration",
    "status",
    "commit_sha",
    "head_sha",
    "node_id",
    "message",
    "msg_len",
    "is_merge",
    "num_parents",
    "additions",
    "deletions",
    "author_name",
    "author_email",
    "committer_name",
    "committer_email",
    "triggering_actor_login",
    "time_since_last_commit",
    "timestamp_raw",
    "commit_date",
    "timestamp",
    "run_attempt",
    "run_number",
    "head_branch",
  ],
};
let latestRealdata: RealDataReport | null = SAMPLE_REALDATA_REPORT;

export const SAMPLE_DRIFT_REPORT: DriftReport = {
  model_version: "v004-hist_gb",
  window_mode: "live",
  reference_window: { from: "2026-01-05T08:13:48", to: "2026-01-15T07:39:41" },
  live_window: { from: "2026-01-31T00:16:22", to: "2026-02-02T16:45:10" },
  n_reference: 2400,
  n_live: 100,
  overall_status: "shifted",
  numeric_features: [
    {
      feature: "queue_depth_at_start",
      psi: 0.428,
      ks_statistic: 0.612,
      ks_pvalue: 0.000001,
      status: "shifted",
      reference_mean: 2.85,
      live_mean: 18.24,
      reference_std: 1.94,
      live_std: 4.12,
      recommendation: "Significant shift. Retrain the model on recent data or check CI environment changes.",
    },
    {
      feature: "workflow_fail_rate_recent",
      psi: 0.142,
      ks_statistic: 0.185,
      ks_pvalue: 0.0215,
      status: "watch",
      reference_mean: 0.189,
      live_mean: 0.245,
      reference_std: 0.12,
      live_std: 0.15,
      recommendation: "Moderate shift detected. Monitor failure rate and model predictions closely.",
    },
    {
      feature: "hours_since_last_failure",
      psi: 0.082,
      ks_statistic: 0.112,
      ks_pvalue: 0.142,
      status: "stable",
      reference_mean: 14.2,
      live_mean: 12.8,
      reference_std: 10.5,
      live_std: 9.8,
      recommendation: "Distribution matches training. No action needed.",
    },
    {
      feature: "files_changed",
      psi: 0.045,
      ks_statistic: 0.078,
      ks_pvalue: 0.451,
      status: "stable",
      reference_mean: 5.6,
      live_mean: 5.4,
      reference_std: 4.2,
      live_std: 3.9,
      recommendation: "Distribution matches training. No action needed.",
    },
    {
      feature: "lines_changed",
      psi: 0.038,
      ks_statistic: 0.065,
      ks_pvalue: 0.628,
      status: "stable",
      reference_mean: 148.5,
      live_mean: 142.1,
      reference_std: 195.0,
      live_std: 182.4,
      recommendation: "Distribution matches training. No action needed.",
    },
    {
      feature: "author_recent_fail_rate",
      psi: 0.035,
      ks_statistic: 0.061,
      ks_pvalue: 0.695,
      status: "stable",
      reference_mean: 0.192,
      live_mean: 0.188,
      reference_std: 0.11,
      live_std: 0.105,
      recommendation: "Distribution matches training. No action needed.",
    },
    {
      feature: "touches_dependencies",
      psi: 0.018,
      ks_statistic: 0.042,
      ks_pvalue: 0.945,
      status: "stable",
      reference_mean: 0.18,
      live_mean: 0.20,
      reference_std: 0.38,
      live_std: 0.40,
      recommendation: "Distribution matches training. No action needed.",
    },
    {
      feature: "touches_ci_config",
      psi: 0.012,
      ks_statistic: 0.025,
      ks_pvalue: 0.999,
      status: "stable",
      reference_mean: 0.10,
      live_mean: 0.11,
      reference_std: 0.30,
      live_std: 0.31,
      recommendation: "Distribution matches training. No action needed.",
    },
    {
      feature: "hour_of_day",
      psi: 0.052,
      ks_statistic: 0.091,
      ks_pvalue: 0.312,
      status: "stable",
      reference_mean: 13.4,
      live_mean: 14.1,
      reference_std: 4.8,
      live_std: 4.6,
      recommendation: "Distribution matches training. No action needed.",
    },
    {
      feature: "day_of_week",
      psi: 0.048,
      ks_statistic: 0.084,
      ks_pvalue: 0.385,
      status: "stable",
      reference_mean: 2.1,
      live_mean: 2.3,
      reference_std: 1.4,
      live_std: 1.5,
      recommendation: "Distribution matches training. No action needed.",
    },
  ],
  categorical_features: [
    {
      feature: "trigger_type",
      psi: 0.022,
      status: "stable",
      recommendation: "Distribution matches training. No action needed.",
      shares: [
        { category: "push", reference_count: 1440, reference_share: 0.60, live_count: 58, live_share: 0.58, delta: -0.02 },
        { category: "pull_request", reference_count: 720, reference_share: 0.30, live_count: 32, live_share: 0.32, delta: 0.02 },
        { category: "schedule", reference_count: 240, reference_share: 0.10, live_count: 10, live_share: 0.10, delta: 0.00 },
      ],
    },
    {
      feature: "repo",
      psi: 0.018,
      status: "stable",
      recommendation: "Distribution matches training. No action needed.",
      shares: [
        { category: "busy-queue", reference_count: 600, reference_share: 0.25, live_count: 26, live_share: 0.26, delta: 0.01 },
        { category: "flaky-workflows", reference_count: 600, reference_share: 0.25, live_count: 24, live_share: 0.24, delta: -0.01 },
        { category: "risky-deps", reference_count: 600, reference_share: 0.25, live_count: 25, live_share: 0.25, delta: 0.00 },
        { category: "stable", reference_count: 600, reference_share: 0.25, live_count: 25, live_share: 0.25, delta: 0.00 },
      ],
    },
  ],
};
let latestDrift: DriftReport | null = SAMPLE_DRIFT_REPORT;
let mockAuthenticated = true;
let mockUser: AuthUser | null = null;
let mockWorkspaceMode: WorkspaceModelMode = "shared";

export const SAMPLE_WORKSPACE: Workspace = {
  id: 2,
  slug: "gh-octocat",
  name: "octocat",
  model_mode: "shared",
  github_login: "octocat",
  avatar_url: null,
  webhook_url: "/api/webhooks/github/gh-octocat",
  webhook_secret: "whsec_sample_8d7f6a5e4c3b2a10",
  shared_model_version: "v001-hist_gb",
  custom_model_version: null,
  finished_github_runs: 48,
  failed_github_runs: 6,
  min_custom_runs: 150,
  min_custom_failures: 5,
  max_repos: 2,
  max_sync_limit: 400,
};

export const SAMPLE_AVAILABLE_GITHUB_REPOS: AvailableGitHubRepo[] = [
  {
    full_name: "octocat/api-service",
    private: false,
    default_branch: "main",
    html_url: "https://github.com/octocat/api-service",
    updated_at: "2026-03-20T12:00:00",
  },
  {
    full_name: "octocat/web-client",
    private: false,
    default_branch: "main",
    html_url: "https://github.com/octocat/web-client",
    updated_at: "2026-03-19T09:30:00",
  },
  {
    full_name: "octocat/infra-configs",
    private: false,
    default_branch: "main",
    html_url: "https://github.com/octocat/infra-configs",
    updated_at: "2026-03-15T16:45:00",
  },
];

const mockRepos: RepositoryIntegration[] = [
  {
    id: 1,
    provider: "github",
    full_name: "acme/web-platform",
    enabled: true,
    alert_threshold: 0.45,
    has_slack_webhook: true,
    has_discord_webhook: false,
    post_pr_comment: true,
    last_synced_at: iso(Date.now() - 18 * 60_000),
    created_at: iso(Date.now() - 86_400_000),
  },
];
const mockAlerts: AlertDelivery[] = [
  {
    id: 1,
    run_id: 29,
    prediction_id: 1,
    channel: "slack",
    threshold_used: 0.45,
    probability: 0.62,
    status: "sent",
    detail: "HTTP 200",
    created_at: iso(Date.now() - 12 * 60_000),
  },
];
const mockJobs: BackgroundJob[] = [];

function fail(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}

export async function mockRequest<T>(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
): Promise<T> {
  await wait();
  const url = new URL(path, "http://mock");
  const p = url.pathname;
  const out = (value: unknown) => value as T;

  if (method === "GET" && p === "/health") {
    const active = models.find((m) => m.status === "active");
    return out({
      status: "ok",
      mode: "simulator",
      auth_required: false,
      connected_repos: mockRepos.length,
      active_model: active?.version ?? null,
      active_model_source: active?.source ?? "simulator",
      active_model_threshold: active?.alert_threshold ?? null,
      runs: counts(runs),
      scenarios: REPOS,
    });
  }

  if (method === "GET" && p === "/auth/session")
    return out({
      auth_required: false,
      authenticated: mockAuthenticated,
      github_oauth_enabled: true,
      user: mockUser,
      active_workspace: mockUser ? "mine" : "public",
    });
  if (method === "POST" && p === "/auth/login") {
    mockAuthenticated = true;
    return out({
      auth_required: false,
      authenticated: true,
      github_oauth_enabled: true,
      user: mockUser,
      active_workspace: mockUser ? "mine" : "public",
    });
  }
  if (method === "POST" && p === "/auth/logout") {
    mockAuthenticated = false;
    mockUser = null;
    return out({
      auth_required: false,
      authenticated: false,
      github_oauth_enabled: true,
      user: null,
      active_workspace: "public",
    });
  }

  if (method === "GET" && p === "/workspaces/current") {
    const ws = url.searchParams.get("workspace") ?? (mockUser ? "mine" : "public");
    if (ws === "mine") {
      return out({
        ...SAMPLE_WORKSPACE,
        slug: mockUser?.workspace_slug ?? SAMPLE_WORKSPACE.slug,
        name: mockUser?.login ?? SAMPLE_WORKSPACE.name,
        github_login: mockUser?.login ?? SAMPLE_WORKSPACE.github_login,
        model_mode: mockWorkspaceMode,
      });
    }
    return out({
      id: 1,
      slug: "public",
      name: "Public Showcase",
      model_mode: "shared",
      github_login: null,
      avatar_url: null,
      webhook_url: "/api/webhooks/github/public",
      webhook_secret: null,
      shared_model_version: models.find((m) => m.status === "active")?.version ?? null,
      custom_model_version: null,
      finished_github_runs: 0,
      failed_github_runs: 0,
      min_custom_runs: 150,
      min_custom_failures: 5,
      max_repos: 10,
      max_sync_limit: 400,
    });
  }

  if (method === "PATCH" && p === "/workspaces/current") {
    const nextMode = (body as { model_mode?: WorkspaceModelMode } | undefined)?.model_mode;
    if (nextMode === "shared" || nextMode === "custom") {
      mockWorkspaceMode = nextMode;
    }
    return out({
      ...SAMPLE_WORKSPACE,
      slug: mockUser?.workspace_slug ?? SAMPLE_WORKSPACE.slug,
      name: mockUser?.login ?? SAMPLE_WORKSPACE.name,
      github_login: mockUser?.login ?? SAMPLE_WORKSPACE.github_login,
      model_mode: mockWorkspaceMode,
    });
  }

  if (method === "GET" && p === "/integrations/github/available") {
    return out(SAMPLE_AVAILABLE_GITHUB_REPOS);
  }

  if (method === "GET" && p === "/runs") {
    const status = url.searchParams.get("status");
    const repo = url.searchParams.get("repo");
    const coreOnly = url.searchParams.get("core_only") === "true";
    const limit = Number(url.searchParams.get("limit") ?? 50);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const scoped = runs.filter(
      (r) =>
        (!repo || r.repo === repo) &&
        (!coreOnly || (!r.docs_only && !/lint|docs|lock|release/i.test(r.workflow_name))),
    );
    const filtered = scoped.filter((r) => !status || r.status === status).slice().reverse();
    return out({ items: filtered.slice(offset, offset + limit).map(detail), counts: counts(scoped), repos: REPOS });
  }

  const runMatch = p.match(/^\/runs\/(\d+)(?:\/(predict|finish))?$/);
  if (runMatch) {
    const run = runs.find((r) => r.id === Number(runMatch[1]));
    if (!run) fail(404, `Run ${runMatch[1]} does not exist.`);
    if (method === "GET") return out(detail(run));
    if (runMatch[2] === "predict") {
      if (run.outcome) fail(409, `Run ${run.id} already finished, so scoring it now would be hindsight.`);
      if (!models.some((m) => m.status === "active")) fail(409, "No active model yet. Train a candidate and promote it first.");
      score(run);
    } else if (runMatch[2] === "finish") {
      if (run.outcome) fail(409, `Run ${run.id} already has a recorded outcome.`);
      const startMs = new Date(`${run.started_at}Z`).getTime();
      run.outcome = { failed: run.willFail, duration_s: run.duration, finished_at: iso(startMs + run.duration * 1000), recorded_at: iso(Date.now()) };
      run.status = run.willFail ? "failed" : "passed";
    }
    return out(detail(run));
  }

  if (method === "POST" && p === "/simulate") return out(counts(runs));
  if (method === "POST" && p === "/simulate/live") {
    const { count = 5, drift = false } = (body as { count?: number; drift?: boolean } | undefined) ?? {};
    const last = new Date(`${runs[runs.length - 1].started_at}Z`).getTime();
    const created = Array.from({ length: count }, (_, i) => {
      const r = addRun(last + (i + 1) * 23 * 60_000, true);
      if (drift) {
        r.queue_depth_at_start = Math.round(18 + Math.random() * 8);
      }
      return r;
    });
    if (models.some((m) => m.status === "active")) created.forEach(score);
    return out(created.map(detail));
  }

  if (method === "GET" && p === "/models") return out(models.slice().sort((a, b) => b.id - a.id));
  if (method === "POST" && p === "/models/train") {
    const algo = (body as { candidate: Model["algo"] }).candidate;
    const weak = algo === "weak_stump";
    const model = makeModel(Math.max(...models.map((m) => m.id)) + 1, algo, weak ? "rejected" : "candidate");
    models.unshift(model);
    if (url.searchParams.get("wait") === "false") {
      const job: BackgroundJob = {
        id: mockJobs.length + 1,
        kind: "train",
        status: "succeeded",
        payload: { candidate: algo },
        result_ref: { model_id: model.id },
        created_at: iso(Date.now()),
        started_at: iso(Date.now()),
        finished_at: iso(Date.now()),
      };
      mockJobs.unshift(job);
      return out(job);
    }
    return out(model);
  }
  const promote = p.match(/^\/models\/(\d+)\/promote$/);
  if (method === "POST" && promote) {
    const model = models.find((m) => m.id === Number(promote[1]));
    if (!model) fail(404, "Model does not exist.");
    if (model.status !== "candidate") fail(409, `${model.version} cannot be promoted. ${model.gate.reason}`);
    models.forEach((m) => m.status === "active" && (m.status = "retired"));
    model.status = "active";
    return out(model);
  }

  const rep = p.match(/^\/reports\/(latest|\d+)$/);
  if (method === "GET" && rep) {
    const model = rep[1] === "latest" ? models.slice().sort((a, b) => b.id - a.id)[0] : models.find((m) => m.id === Number(rep[1]));
    if (!model) fail(404, "No evaluation report yet. Train a model first.");
    return out(report(model));
  }
  if (method === "GET" && (p === "/reports/sweeps/latest" || p === "/reports/sweep/latest")) {
    if (!latestSweep) fail(404, "No seed sweep report yet. Run a sweep first.");
    return out(latestSweep);
  }
  if (method === "POST" && p === "/reports/sweep") {
    const candidateKind = (body as { candidate?: CandidateKind } | undefined)?.candidate ?? "hist_gb";
    const seedsCount = (body as { seeds?: number } | undefined)?.seeds ?? 5;
    const runsCount = (body as { runs_per_scenario?: number } | undefined)?.runs_per_scenario ?? 1000;
    latestSweep = makeMockSweep(candidateKind, seedsCount, runsCount);
    if (url.searchParams.get("wait") === "false") {
      const job: BackgroundJob = {
        id: mockJobs.length + 1,
        kind: "sweep",
        status: "succeeded",
        payload: { candidate: candidateKind },
        result_ref: { sweep_id: latestSweep.id },
        created_at: iso(Date.now()),
        started_at: iso(Date.now()),
        finished_at: iso(Date.now()),
      };
      mockJobs.unshift(job);
      return out(job);
    }
    return out(latestSweep);
  }
  if (method === "GET" && p === "/reports/ablation") {
    if (!latestAblation) fail(404, "No ablation report yet. Run an ablation study first.");
    return out(latestAblation);
  }
  if (method === "POST" && p === "/reports/ablation") {
    const candidateKind = (body as { candidate?: CandidateKind } | undefined)?.candidate ?? "hist_gb";
    const seedsCount = (body as { seeds?: number } | undefined)?.seeds ?? 5;
    const runsCount = (body as { runs_per_scenario?: number } | undefined)?.runs_per_scenario ?? 1000;
    latestAblation = makeMockAblation(candidateKind, seedsCount, runsCount);
    if (url.searchParams.get("wait") === "false") {
      const job: BackgroundJob = {
        id: mockJobs.length + 1,
        kind: "ablation",
        status: "succeeded",
        payload: { candidate: candidateKind },
        result_ref: { ablation_id: latestAblation.id },
        created_at: iso(Date.now()),
        started_at: iso(Date.now()),
        finished_at: iso(Date.now()),
      };
      mockJobs.unshift(job);
      return out(job);
    }
    return out(latestAblation);
  }
  if (method === "GET" && p === "/reports/realdata") {
    if (!latestRealdata) fail(404, "No real data check report yet.");
    return out(latestRealdata);
  }
  if (method === "GET" && p.startsWith("/drift")) {
    if (!latestDrift) fail(404, "No live runs found after model evaluation window.");
    return out(latestDrift);
  }
  if (method === "GET" && p === "/tracker") return out(tracker());

  const threshMatch = p.match(/^\/models\/(\d+)\/threshold$/);
  if (method === "PATCH" && threshMatch) {
    const model = models.find((m) => m.id === Number(threshMatch[1]));
    if (!model) fail(404, "Model does not exist.");
    model.alert_threshold = (body as { alert_threshold: number }).alert_threshold;
    return out(model);
  }

  if (method === "GET" && p === "/integrations/github/repos") return out(mockRepos);
  if (method === "POST" && p === "/integrations/github/repos") {
    const req = body as RepositoryCreateRequest;
    const rec: RepositoryIntegration = {
      id: mockRepos.length + 1,
      provider: "github",
      full_name: req.full_name,
      enabled: true,
      alert_threshold: req.alert_threshold ?? 0.5,
      has_slack_webhook: Boolean(req.slack_webhook_url),
      has_discord_webhook: Boolean(req.discord_webhook_url),
      post_pr_comment: Boolean(req.post_pr_comment),
      last_synced_at: null,
      created_at: iso(Date.now()),
    };
    mockRepos.unshift(rec);
    return out(rec);
  }
  const delRepo = p.match(/^\/integrations\/github\/repos\/(\d+)$/);
  if (method === "DELETE" && delRepo) {
    const idx = mockRepos.findIndex((r) => r.id === Number(delRepo[1]));
    if (idx >= 0) mockRepos.splice(idx, 1);
    return out({ status: "deleted" });
  }
  const syncRepo = p.match(/^\/integrations\/github\/repos\/(\d+)\/sync$/);
  if (method === "POST" && syncRepo) {
    const repo = mockRepos.find((r) => r.id === Number(syncRepo[1]));
    if (repo) repo.last_synced_at = iso(Date.now());
    const job: BackgroundJob = {
      id: mockJobs.length + 1,
      kind: "github_sync",
      status: "succeeded",
      payload: { repo_id: Number(syncRepo[1]), full_name: repo?.full_name ?? "unknown" },
      result_ref: { synced: 42, skipped: 8, total_fetched: 50 },
      created_at: iso(Date.now()),
      started_at: iso(Date.now()),
      finished_at: iso(Date.now()),
    };
    mockJobs.unshift(job);
    return out(job);
  }
  if (method === "GET" && p === "/alerts") return out(mockAlerts);
  const jobMatch = p.match(/^\/jobs\/(\d+)$/);
  if (method === "GET" && jobMatch) {
    const j = mockJobs.find((x) => x.id === Number(jobMatch[1]));
    if (!j) fail(404, "Job does not exist.");
    return out(j);
  }
  if (method === "POST" && p === "/predict") {
    const req = body as AdHocPredictRequest;
    const active = models.find((m) => m.status === "active") ?? models[0];
    const base =
      0.09 +
      (req.touches_dependencies ? 0.21 : 0) +
      (req.touches_ci_config ? 0.14 : 0) +
      (req.run_attempt && req.run_attempt > 1 ? 0.16 : 0) +
      (req.docs_only ? -0.05 : 0) +
      (req.touches_tests ? -0.015 : 0) +
      Math.min(0.24, req.lines_changed / 1800) +
      Math.min(0.16, req.queue_depth_at_start * 0.018);
    const probability = Math.max(0.02, Math.min(0.95, Math.round(base * 1000) / 1000));
    const signals: Signal[] = [
      {
        feature: "touches_dependencies",
        value: req.touches_dependencies,
        typical: 0,
        effect: req.touches_dependencies ? 0.21 : -0.02,
      },
      {
        feature: "lines_changed",
        value: req.lines_changed,
        typical: 52,
        effect: Math.round(((req.lines_changed - 52) / 1800) * 1000) / 1000,
      },
      {
        feature: "queue_depth_at_start",
        value: req.queue_depth_at_start,
        typical: 3,
        effect: Math.round((req.queue_depth_at_start - 3) * 0.015 * 1000) / 1000,
      },
      {
        feature: "touches_ci_config",
        value: req.touches_ci_config,
        typical: 0,
        effect: req.touches_ci_config ? 0.14 : -0.01,
      },
      {
        feature: "trigger_type",
        value: req.trigger_type,
        typical: "push",
        effect: req.trigger_type === "pull_request" ? 0.02 : -0.01,
      },
    ];
    return out({
      probability,
      model_version: active?.version ?? "v001-hist_gb",
      model_source: active?.source ?? "simulator",
      alert_threshold: active?.alert_threshold ?? 0.45,
      signals,
      features: {
        repo: req.repo,
        workflow_name: req.workflow_name,
        trigger_type: req.trigger_type,
        files_changed: req.files_changed,
        lines_changed: req.lines_changed,
        touches_dependencies: req.touches_dependencies,
        touches_ci_config: req.touches_ci_config,
        run_attempt: req.run_attempt ?? 1,
        touches_tests: req.touches_tests ?? 0,
        docs_only: req.docs_only ?? 0,
        queue_depth_at_start: req.queue_depth_at_start,
      },
    });
  }

  return fail(404, `Mock route not implemented: ${method} ${p}`);
}
