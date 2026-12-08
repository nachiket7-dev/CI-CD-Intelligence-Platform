import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { App } from "@/App";
import { RiskCell } from "@/components/domain/RiskCell";
import { SweepPanel, SweepTable } from "@/components/domain/SweepPanel";
import { AblationPanel, AblationTable } from "@/components/domain/AblationPanel";
import { RealDataPanel, RealDataTable } from "@/components/domain/RealDataPanel";
import { DriftPanel, DriftTable } from "@/components/domain/DriftPanel";
import { IntegrationPanel } from "@/components/domain/IntegrationPanel";
import { RiskCalculator } from "@/components/domain/RiskCalculator";
import { findTargetThreshold, interpolateMetrics, ThresholdChooser } from "@/components/domain/ThresholdChooser";
import { SyntheticBanner } from "@/components/domain/SyntheticBanner";
import { WorkspaceModelSwitch } from "@/components/domain/WorkspaceModelSwitch";
import { DataState } from "@/components/ui/DataState";
import { api, ApiError } from "@/lib/api";
import { formatEffect, formatFeatureValue, formatPercent, formatSpread, parseServerDate, triggerLabel } from "@/lib/format";
import {
  SAMPLE_ABLATION,
  SAMPLE_AVAILABLE_GITHUB_REPOS,
  SAMPLE_DRIFT_REPORT,
  SAMPLE_REALDATA_REPORT,
  SAMPLE_REPORT,
  SAMPLE_SWEEP,
  SAMPLE_WORKSPACE,
} from "@/lib/mocks";
import { riskBand } from "@/lib/risk";
import { LandingPage } from "@/pages/LandingPage";
import { ModelsPage } from "@/pages/ModelsPage";
import { RunsPage } from "@/pages/RunsPage";
import { TrackerView } from "@/pages/TrackerPage";

function Harness({ fn, isEmpty }: { fn: () => Promise<string[]>; isEmpty?: (d: string[]) => boolean }) {
  const query = useQuery({ queryKey: ["t"], queryFn: fn });
  return (
    <DataState query={query} isEmpty={isEmpty} empty={<p>Nothing here yet</p>}>
      {(items) => <p>{items.join(",")}</p>}
    </DataState>
  );
}

const wrap = (ui: React.ReactNode, initialEntries = ["/"]) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={initialEntries}>{ui}</MemoryRouter>
  </QueryClientProvider>
);

afterEach(() => {
  vi.restoreAllMocks();
});

describe("synthetic data label", () => {
  it("is always on screen", () => {
    render(<SyntheticBanner />);
    expect(screen.getByRole("note")).toHaveTextContent(/synthetic data/i);
  });

  it("describes mixed mode accurately", () => {
    render(<SyntheticBanner mode="mixed" />);
    expect(screen.getByRole("note")).toHaveTextContent(/mixed environment/i);
  });

  it("describes live mode with connected repo count", () => {
    render(<SyntheticBanner mode="live" connectedRepos={2} />);
    expect(screen.getByRole("note")).toHaveTextContent(/2 connected repositories/i);
  });
});

describe("api error handling", () => {
  it("falls back to plain-text response body when JSON parsing fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response("Internal Server Error", {
          status: 500,
          statusText: "",
          headers: { "Content-Type": "text/plain" },
        }),
      ),
    );
    await expect(api.health()).rejects.toThrowError(new ApiError(500, "Internal Server Error"));
  });

  it("never leaves error message empty when body and statusText are empty", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("", { status: 502, statusText: "" })),
    );
    await expect(api.health()).rejects.toThrowError(new ApiError(502, "Request failed (502)"));
  });
});

describe("DataState draws all four states", () => {
  it("loading", () => {
    render(wrap(<Harness fn={() => new Promise(() => undefined)} />));
    expect(screen.getByRole("status")).toBeInTheDocument();
  });
  it("full", async () => {
    render(wrap(<Harness fn={async () => ["a", "b"]} />));
    expect(await screen.findByText("a,b")).toBeInTheDocument();
  });
  it("empty", async () => {
    render(wrap(<Harness fn={async () => []} isEmpty={(d) => d.length === 0} />));
    expect(await screen.findByText("Nothing here yet")).toBeInTheDocument();
  });
  it("error, with the reason and a way to retry", async () => {
    render(wrap(<Harness fn={async () => { throw new Error("Cannot reach the backend."); }} />));
    expect(await screen.findByRole("alert")).toHaveTextContent("Cannot reach the backend.");
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });
});

describe("RiskCell", () => {
  it("shows not scored when there is no prediction", () => {
    render(<RiskCell risk={null} />);
    expect(screen.getByText("Not scored")).toBeInTheDocument();
  });
  it("shows the percentage and a band for screen readers", () => {
    render(<RiskCell risk={0.64} />);
    expect(screen.getByText("64%")).toBeInTheDocument();
    expect(screen.getByText("High risk")).toBeInTheDocument();
  });
  it("shows held-out backtest score with eval badge when live risk is null", () => {
    render(<RiskCell risk={null} backtestRisk={0.31} />);
    expect(screen.getByText("31%")).toBeInTheDocument();
    expect(screen.getByText("eval")).toBeInTheDocument();
    expect(screen.getByTitle("Held-out test evaluation score")).toBeInTheDocument();
    expect(screen.queryByText("Not scored")).not.toBeInTheDocument();
  });
});

describe("formatting", () => {
  it("treats naive server datetimes as UTC", () => {
    expect(parseServerDate("2026-01-05T08:00:00").toISOString()).toBe("2026-01-05T08:00:00.000Z");
  });
  it("formats effects in points with a sign", () => {
    expect(formatEffect(0.123)).toBe("+12.3 pts");
    expect(formatEffect(-0.02)).toBe("-2.0 pts");
  });
  it("formats percentages, triggers and feature values for people", () => {
    expect(formatPercent(0.256)).toBe("26%");
    expect(formatFeatureValue("touches_dependencies", 1)).toBe("Yes");
    expect(formatFeatureValue("touches_tests", 1)).toBe("Yes");
    expect(formatFeatureValue("docs_only", 0)).toBe("No");
    expect(formatFeatureValue("day_of_week", 2)).toBe("Wednesday");
    expect(formatFeatureValue("hours_since_last_failure", 168)).toBe("over a week");
    expect(formatFeatureValue("trigger_type", "pull_request")).toBe("Pull request");
    expect(formatFeatureValue("trigger_type", "schedule")).toBe("Schedule");
    expect(formatFeatureValue("trigger_type", "workflow_run")).toBe("Workflow run");
    expect(triggerLabel("pull_request_target")).toBe("pull request target");
  });
  it("bands match the backend tracker", () => {
    expect(riskBand(0.19).band).toBe("low");
    expect(riskBand(0.2).band).toBe("medium");
    expect(riskBand(0.5).band).toBe("high");
  });
  it("formats mean and spread with fallback for null", () => {
    expect(formatSpread({ mean: 0.354, spread: 0.012 })).toBe("0.354 ± 0.012");
    expect(formatSpread({ mean: null, spread: null })).toBe("not reached");
    expect(formatSpread(undefined)).toBe("not reached");
  });
});

describe("SweepPanel", () => {
  it("renders sweep table with mean and spread numbers", () => {
    render(<SweepTable sweep={SAMPLE_SWEEP} />);
    expect(screen.getByText("Majority-class baseline")).toBeInTheDocument();
    expect(screen.getByText("Logistic regression baseline")).toBeInTheDocument();
    expect(screen.getByText("Candidate (hist_gb)")).toBeInTheDocument();
    expect(screen.getAllByText("0.354 ± 0.012").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/Promotion gate passed on/i)).toBeInTheDocument();
    expect(screen.getByText("Generalisation: leave one scenario out")).toBeInTheDocument();
    expect(screen.getByText("Normal test (all scenarios)")).toBeInTheDocument();
    expect(screen.getByText("Held out: busy-queue")).toBeInTheDocument();
    expect(screen.getByText(/measures robustness to a different CI environment/i)).toBeInTheDocument();
  });

  it("renders empty state and responds to run sweep", () => {
    let clicked = false;
    render(<SweepPanel sweep={null} onRunSweep={() => { clicked = true; }} />);
    expect(screen.getByText("No seed sweep yet")).toBeInTheDocument();
    const btn = screen.getByRole("button", { name: "Run sweep" });
    btn.click();
    expect(clicked).toBe(true);
  });
});

describe("AblationPanel", () => {
  it("renders ablation table with baseline and group rows", () => {
    render(<AblationTable ablation={SAMPLE_ABLATION} />);
    expect(screen.getByText("Full candidate model")).toBeInTheDocument();
    expect(screen.getByText("Removed: Rolling history features")).toBeInTheDocument();
    expect(screen.getByText("Removed: Queue and timing")).toBeInTheDocument();
    expect(screen.getByText("Removed: Change size")).toBeInTheDocument();
    expect(screen.getByText("Removed: Dependency and CI-config flags")).toBeInTheDocument();
    expect(screen.getByText("Deliberate leak verification")).toBeInTheDocument();
    expect(screen.getByText("Feature contract check")).toBeInTheDocument();
    expect(screen.getByText("Promotion gate")).toBeInTheDocument();
    expect(screen.getByText("Caught loudly")).toBeInTheDocument();
    expect(screen.getByText("Candidate rejected")).toBeInTheDocument();
  });

  it("renders empty state and responds to run ablation", () => {
    let clicked = false;
    render(<AblationPanel ablation={null} onRunAblation={() => { clicked = true; }} />);
    expect(screen.getByText("No ablation study yet")).toBeInTheDocument();
    const btn = screen.getByRole("button", { name: "Run ablation" });
    btn.click();
    expect(clicked).toBe(true);
  });
});

describe("ThresholdChooser", () => {
  it("interpolates metrics accurately between threshold grid points", () => {
    const thresholds = [
      { threshold: 0.1, precision: 0.2, recall: 0.8, flagged_share: 0.7 },
      { threshold: 0.3, precision: 0.4, recall: 0.6, flagged_share: 0.5 },
    ];
    const mid = interpolateMetrics(thresholds, 0.2);
    expect(mid.precision).toBeCloseTo(0.3);
    expect(mid.recall).toBeCloseTo(0.7);
    expect(mid.flagged_share).toBeCloseTo(0.6);
  });

  it("finds the lowest threshold reaching target precision", () => {
    const target = findTargetThreshold(SAMPLE_REPORT.thresholds, 0.5);
    expect(target).toBeDefined();
    expect(target!.threshold).toBe(0.5);
    expect(target!.precision).toBeGreaterThanOrEqual(0.5);
  });

  it("renders slider, number input, target callout and updates on change", () => {
    let chosen = 0.3;
    render(
      <ThresholdChooser
        thresholds={SAMPLE_REPORT.thresholds}
        precisionTarget={SAMPLE_REPORT.precision_target}
        value={chosen}
        onChange={(val) => {
          chosen = val;
        }}
      />,
    );

    expect(screen.getByLabelText("Failure probability threshold")).toBeInTheDocument();
    expect(screen.getByLabelText("Threshold")).toHaveValue(0.3);
    expect(screen.getByText(/Configured precision target: 50%/i)).toBeInTheDocument();
    expect(screen.getByText(/Lowest threshold reaching target precision is/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Use target/i })).toBeInTheDocument();

    const targetBtn = screen.getByRole("button", { name: /Use target/i });
    targetBtn.click();
    expect(chosen).toBe(0.5);
  });

  it("shows Top-15% recommendation when no evaluated threshold reaches the strict 50% precision bar", () => {
    render(
      <ThresholdChooser
        thresholds={[
          { threshold: 0.05, precision: 0.14, recall: 0.72, flagged_share: 0.32 },
          { threshold: 0.12, precision: 0.24, recall: 0.45, flagged_share: 0.15 },
        ]}
        precisionTarget={0.5}
        value={0.12}
        savedThreshold={0.12}
        onChange={() => undefined}
      />,
    );
    expect(screen.getByText(/Showing recommended Top-15% cutoff/i)).toBeInTheDocument();
    expect(screen.getByText(/No evaluated cutoff reaches the strict 50% precision bar/i)).toBeInTheDocument();
  });
});

describe("RealDataPanel", () => {
  it("renders dataset name, evaluated rows and licence", () => {
    render(<RealDataTable report={SAMPLE_REALDATA_REPORT} />);
    expect(
      screen.getByText("Mendeley Data: GitHub Actions CI/CD failure dataset (GADFPD)"),
    ).toBeInTheDocument();
    expect(screen.getByText(/303,079/)).toBeInTheDocument();
    expect(screen.getByText(/CC BY 4.0/)).toBeInTheDocument();
    expect(screen.getByText("Gate passed")).toBeInTheDocument();
  });

  it("lists missing contract features with explicit note that they are not imputed", () => {
    render(<RealDataTable report={SAMPLE_REALDATA_REPORT} />);
    expect(screen.getByText(/Dataset limits and unbuildable features/i)).toBeInTheDocument();
    expect(screen.getByText(/They are not imputed or filled with zeros/i)).toBeInTheDocument();
    expect(screen.getByText("Changes dependencies")).toBeInTheDocument();
    expect(screen.getByText("Changes CI config")).toBeInTheDocument();
    expect(screen.getByText("Queue depth at start")).toBeInTheDocument();
  });

  it("renders scores table and gate checks", () => {
    render(<RealDataTable report={SAMPLE_REALDATA_REPORT} />);
    expect(screen.getByText("Majority-class baseline")).toBeInTheDocument();
    expect(screen.getByText("Logistic regression baseline")).toBeInTheDocument();
    expect(screen.getByText("Candidate (hist_gb)")).toBeInTheDocument();
    expect(screen.getByText("Beats the best baseline on PR-AUC")).toBeInTheDocument();
  });

  it("draws empty state when no report is available", () => {
    render(<RealDataPanel report={null} />);
    expect(screen.getByText("No real data check report yet")).toBeInTheDocument();
    expect(screen.getByText(/python -m app.cli realdata <path>/i)).toBeInTheDocument();
  });

  it("hides local CLI instructions from signed-out visitors when canOperate is false", () => {
    render(<RealDataPanel report={null} canOperate={false} />);
    expect(screen.getByText("No real data check report yet")).toBeInTheDocument();
    expect(screen.queryByText(/python -m app.cli/i)).not.toBeInTheDocument();
    expect(screen.getByText(/Mendeley GitHub Actions failure dataset/i)).toBeInTheDocument();
  });
});

describe("DriftPanel", () => {
  it("renders numeric drift table sorted by PSI with status and recommendations", () => {
    render(<DriftTable report={SAMPLE_DRIFT_REPORT} />);
    expect(screen.getAllByText("Queue depth at start").length).toBeGreaterThan(0);
    expect(screen.getByText("0.428")).toBeInTheDocument();
    expect(screen.getByText("0.612")).toBeInTheDocument();
    expect(
      screen.getByText(/Significant shift. Retrain the model on recent data/i),
    ).toBeInTheDocument();
    expect(screen.getAllByText("Shifted").length).toBeGreaterThan(0);
  });

  it("renders categorical feature share breakdown", () => {
    render(<DriftTable report={SAMPLE_DRIFT_REPORT} />);
    expect(screen.getByText("Categorical feature share breakdown")).toBeInTheDocument();
    expect(screen.getByText("Trigger")).toBeInTheDocument();
    expect(screen.getByText("pull_request")).toBeInTheDocument();
    expect(screen.getByText("60.0%")).toBeInTheDocument();
    expect(screen.getByText("32.0%")).toBeInTheDocument();
  });

  it("draws empty state with action buttons when no live runs exist", () => {
    render(
      <DriftPanel
        report={null}
        onSimulateLive={() => undefined}
        onSimulateDrift={() => undefined}
      />,
    );
    expect(screen.getByText("No live runs to compare")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add live runs" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Simulate drift" })).toBeInTheDocument();
  });

  it("renders eval_fallback banner and Test window runs label", () => {
    render(<DriftTable report={{ ...SAMPLE_DRIFT_REPORT, window_mode: "eval_fallback" }} />);
    expect(screen.getByText(/Evaluation window comparison:/i)).toBeInTheDocument();
    expect(screen.getByText("Test window runs")).toBeInTheDocument();
    expect(screen.getByText("Test mean")).toBeInTheDocument();
  });
});

describe("IntegrationPanel & RiskCalculator", () => {
  it("renders connected repositories and alert deliveries", () => {
    const reposQuery = {
      status: "success",
      data: [
        {
          id: 1,
          provider: "github",
          full_name: "acme/web-platform",
          enabled: true,
          alert_threshold: 0.45,
          has_slack_webhook: true,
          has_discord_webhook: false,
          post_pr_comment: true,
          last_synced_at: null,
          created_at: "2026-03-01T10:00:00",
        },
      ],
      refetch: () => Promise.resolve(),
    } as never;
    const alertsQuery = {
      status: "success",
      data: [
        {
          id: 1,
          run_id: 29,
          prediction_id: 1,
          channel: "slack",
          threshold_used: 0.45,
          probability: 0.62,
          status: "sent",
          detail: "HTTP 200",
          created_at: "2026-03-01T10:05:00",
        },
      ],
      refetch: () => Promise.resolve(),
    } as never;

    render(
      wrap(
        <IntegrationPanel
          reposQuery={reposQuery}
          alertsQuery={alertsQuery}
          canEdit={true}
          onAddRepo={() => undefined}
          onSyncRepo={() => undefined}
          onDeleteRepo={() => undefined}
        />,
      ),
    );
    expect(screen.getAllByText("acme/web-platform").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Slack").length).toBeGreaterThan(0);
    expect(screen.getAllByText("PR comment").length).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: "#29" })).toHaveAttribute("href", "/runs/29");
    expect(screen.getByText("sent")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy" })).toBeInTheDocument();
  });

  it("renders RiskCalculator estimated risk, threshold verdict, signals, and presets", () => {
    const onPredict = vi.fn();
    render(
      <RiskCalculator
        repos={["acme/web-platform"]}
        alertThreshold={0.45}
        onPredict={onPredict}
        result={{
          probability: 0.58,
          model_version: "v001-hist_gb",
          alert_threshold: 0.45,
          signals: [
            { feature: "touches_dependencies", value: 1, typical: 0, effect: 0.21 },
          ],
          features: {},
        }}
      />,
    );
    expect(screen.getByText("58%")).toBeInTheDocument();
    expect(screen.getByText(/Would trigger alert \(>= 45%\)/)).toBeInTheDocument();
    expect(screen.getByText(/v001-hist_gb/)).toBeInTheDocument();
    expect(screen.getByText("Top signals")).toBeInTheDocument();
    expect(screen.getByText(/Strongest signal: Changes dependencies/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Dependency upgrade" }));
    expect(onPredict).toHaveBeenCalledWith(
      expect.objectContaining({
        repo: "acme/web-platform",
        touches_dependencies: 1,
      }),
    );
  });

  it("avoids Low risk risk typo and supports GitHub presets plus recent run replay", () => {
    const onPredict = vi.fn();
    render(
      <RiskCalculator
        repos={["fastapi/fastapi", "pallets/flask"]}
        source="github"
        recentRuns={[
          {
            id: 404,
            repo: "pallets/flask",
            workflow_name: "Tests",
            trigger_type: "pull_request",
            author: "davidism",
            files_changed: 4,
            lines_changed: 112,
            touches_dependencies: true,
            touches_ci_config: false,
            touches_tests: true,
            docs_only: false,
            run_attempt: 2,
            queue_depth_at_start: 2,
            started_at: "2026-03-10T11:00:00",
            status: "failed",
            risk: null,
            backtest_risk: 0.42,
            model_version: null,
          },
        ]}
        alertThreshold={0.12}
        onPredict={onPredict}
        result={{
          probability: 0.08,
          model_version: "v003-hist_gb",
          alert_threshold: 0.12,
          signals: [
            { feature: "trigger_type", value: "pull_request", typical: "push", effect: 0.01 },
          ],
          features: {},
        }}
      />,
    );

    expect(screen.queryByText(/Low risk risk/i)).not.toBeInTheDocument();
    expect(screen.getByText(/Low risk, scored by/i)).toBeInTheDocument();
    expect(screen.getByText(/This run: Pull request/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Retry + dependency spike" }));
    expect(onPredict).toHaveBeenCalledWith(
      expect.objectContaining({
        repo: "fastapi/fastapi",
        workflow_name: "Test",
        run_attempt: 2,
        touches_dependencies: 1,
      }),
    );

    fireEvent.change(screen.getByLabelText("Replay real recent run"), { target: { value: "404" } });
    expect(onPredict).toHaveBeenLastCalledWith(
      expect.objectContaining({
        repo: "pallets/flask",
        workflow_name: "Tests",
        run_attempt: 2,
        touches_tests: 1,
        touches_dependencies: 1,
      }),
    );
  });
});

describe("App navigation & redirects", () => {
  it("renders the 5 primary destinations in the top bar", async () => {
    render(wrap(<App />, ["/"]));
    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(nav).toHaveTextContent("Overview");
    expect(nav).toHaveTextContent("Runs");
    expect(nav).toHaveTextContent("Risk check");
    expect(nav).toHaveTextContent("Monitor");
    expect(nav).toHaveTextContent("Models");
    expect(nav).not.toHaveTextContent("Tracker");
    expect(nav).not.toHaveTextContent("Drift");
    expect(nav).not.toHaveTextContent("Integrations");
  });

  it("redirects legacy /tracker, /drift, and /integrations routes to /monitor", async () => {
    render(wrap(<App />, ["/drift"]));
    expect(await screen.findByRole("heading", { name: "Monitor" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Input drift" })).toHaveAttribute("aria-pressed", "true");
  });
});

describe("GitHub auth, workspace switcher, model switch & repo importer", () => {
  it("shows Sign in with GitHub link and hides operator token prompt when GitHub OAuth is enabled", async () => {
    vi.spyOn(api, "authSession").mockResolvedValue({
      auth_required: true,
      authenticated: false,
      github_oauth_enabled: true,
      user: null,
      active_workspace: "public",
    });
    vi.spyOn(api, "health").mockResolvedValue({
      status: "ok",
      mode: "live",
      auth_required: true,
      connected_repos: 2,
      active_model: "v001-hist_gb",
      runs: { total: 10, pending: 0, passed: 8, failed: 2 },
      scenarios: [],
    });
    vi.spyOn(api, "runs").mockResolvedValue({
      items: [],
      counts: { total: 0, pending: 0, passed: 0, failed: 0 },
      repos: [],
    });

    render(wrap(<App />, ["/"]));
    const signInLinks = await screen.findAllByRole("link", { name: "Sign in with GitHub" });
    expect(signInLinks[0]).toHaveAttribute(
      "href",
      "/api/auth/github/login?next=%2Fmonitor%3Ftab%3Dintegrations",
    );
    expect(screen.queryByRole("button", { name: "Operator sign in" })).not.toBeInTheDocument();
  });

  it("shows workspace switcher defaulting to My workspace when signed in with GitHub", async () => {
    window.sessionStorage.clear();
    vi.spyOn(api, "authSession").mockResolvedValue({
      auth_required: true,
      authenticated: true,
      is_admin: false,
      github_oauth_enabled: true,
      user: {
        github_user_id: 42,
        login: "octocat",
        avatar_url: null,
        workspace_slug: "gh-octocat",
      },
      active_workspace: "mine",
    });
    const healthSpy = vi.spyOn(api, "health").mockResolvedValue({
      status: "ok",
      mode: "live",
      auth_required: true,
      connected_repos: 1,
      active_model: "v001-hist_gb",
      runs: { total: 0, pending: 0, passed: 0, failed: 0 },
      scenarios: [],
    });
    vi.spyOn(api, "runs").mockResolvedValue({
      items: [],
      counts: { total: 0, pending: 0, passed: 0, failed: 0 },
      repos: [],
    });

    render(wrap(<App />, ["/"]));
    expect(await screen.findByText("@octocat")).toBeInTheDocument();
    const mineBtn = screen.getByRole("button", { name: "My workspace" });
    const publicBtn = screen.getByRole("button", { name: "Public showcase" });
    expect(mineBtn).toHaveAttribute("aria-pressed", "true");
    expect(publicBtn).toHaveAttribute("aria-pressed", "false");
    expect(healthSpy).toHaveBeenCalledWith("mine");

    fireEvent.click(publicBtn);
    expect(publicBtn).toHaveAttribute("aria-pressed", "true");
    expect(mineBtn).toHaveAttribute("aria-pressed", "false");
    expect(healthSpy).toHaveBeenCalledWith("public");
  });

  it("falls back to Operator sign in when GitHub OAuth is disabled and auth is required", async () => {
    vi.spyOn(api, "authSession").mockResolvedValue({
      auth_required: true,
      authenticated: false,
      github_oauth_enabled: false,
      user: null,
    });
    vi.spyOn(api, "health").mockResolvedValue({
      status: "ok",
      mode: "simulator",
      auth_required: true,
      connected_repos: 0,
      active_model: null,
      runs: { total: 0, pending: 0, passed: 0, failed: 0 },
      scenarios: [],
    });
    vi.spyOn(api, "runs").mockResolvedValue({
      items: [],
      counts: { total: 0, pending: 0, passed: 0, failed: 0 },
      repos: [],
    });

    render(wrap(<App />, ["/"]));
    expect(await screen.findByRole("button", { name: "Operator sign in" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Sign in with GitHub" })).not.toBeInTheDocument();
  });

  it("always keeps Sign in with GitHub visible when a legacy operator cookie is active", async () => {
    vi.spyOn(api, "authSession").mockResolvedValue({
      auth_required: true,
      authenticated: true,
      is_admin: true,
      github_oauth_enabled: true,
      user: null,
      active_workspace: "public",
    });
    vi.spyOn(api, "health").mockResolvedValue({
      status: "ok",
      mode: "live",
      auth_required: true,
      connected_repos: 2,
      active_model: "v003-hist_gb",
      runs: { total: 10, pending: 0, passed: 8, failed: 2 },
      scenarios: [],
    });
    vi.spyOn(api, "runs").mockResolvedValue({
      items: [],
      counts: { total: 0, pending: 0, passed: 0, failed: 0 },
      repos: [],
    });

    render(wrap(<App />, ["/"]));
    const signInLinks = await screen.findAllByRole("link", { name: "Sign in with GitHub" });
    expect(signInLinks.length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("Operator session")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeInTheDocument();
  });

  it("renders WorkspaceModelSwitch progress below min_custom_runs and enables custom actions when ready", () => {
    const onSelectMode = vi.fn();
    const onTrainCustom = vi.fn();
    const { rerender } = render(
      <WorkspaceModelSwitch
        workspace={SAMPLE_WORKSPACE}
        canEdit={true}
        onSelectMode={onSelectMode}
        onTrainCustom={onTrainCustom}
      />,
    );

    expect(screen.getByText("Shared platform model")).toBeInTheDocument();
    expect(screen.getByText("Custom workspace model")).toBeInTheDocument();
    expect(screen.getByText(/48/)).toBeInTheDocument();
    expect(screen.getByText(/150/)).toBeInTheDocument();
    expect(screen.getByText(/more finished GitHub runs before training/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Train custom model" })).not.toBeInTheDocument();

    rerender(
      <WorkspaceModelSwitch
        workspace={{
          ...SAMPLE_WORKSPACE,
          finished_github_runs: 180,
          failed_github_runs: 1,
          custom_model_version: null,
        }}
        canEdit={true}
        onSelectMode={onSelectMode}
        onTrainCustom={onTrainCustom}
      />,
    );

    expect(screen.getByText("Needs failed runs")).toBeInTheDocument();
    expect(screen.getByText("4")).toBeInTheDocument();
    expect(screen.getByText(/more failed runs before custom training/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Train custom model" })).not.toBeInTheDocument();

    rerender(
      <WorkspaceModelSwitch
        workspace={{
          ...SAMPLE_WORKSPACE,
          finished_github_runs: 180,
          failed_github_runs: 12,
          custom_model_version: "v002-hist_gb",
        }}
        canEdit={true}
        onSelectMode={onSelectMode}
        onTrainCustom={onTrainCustom}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Use custom model" }));
    expect(onSelectMode).toHaveBeenCalledWith("custom");
    fireEvent.click(screen.getByRole("button", { name: "Train custom model" }));
    expect(onTrainCustom).toHaveBeenCalled();
  });

  it("renders per-workspace webhook secret reveal/hide and 1-click GitHub repo importer with max_repos limit", () => {
    const onAddRepo = vi.fn();
    const reposQuery = {
      status: "success",
      data: [
        {
          id: 1,
          provider: "github",
          full_name: "octocat/api-service",
          enabled: true,
          alert_threshold: 0.45,
          has_slack_webhook: false,
          has_discord_webhook: false,
          post_pr_comment: false,
          last_synced_at: null,
          created_at: "2026-03-01T10:00:00",
        },
      ],
      refetch: () => Promise.resolve(),
    } as never;
    const emptyReposQuery = {
      status: "success",
      data: [],
      refetch: () => Promise.resolve(),
    } as never;
    const alertsQuery = {
      status: "success",
      data: [],
      refetch: () => Promise.resolve(),
    } as never;
    const availableReposQuery = {
      status: "success",
      data: SAMPLE_AVAILABLE_GITHUB_REPOS,
      refetch: () => Promise.resolve(),
    } as never;

    const { rerender } = render(
      wrap(
        <IntegrationPanel
          reposQuery={emptyReposQuery}
          alertsQuery={alertsQuery}
          workspaceData={{ ...SAMPLE_WORKSPACE, max_repos: 1 }}
          availableReposQuery={availableReposQuery}
          canEdit={true}
          onAddRepo={onAddRepo}
          onSyncRepo={() => undefined}
          onDeleteRepo={() => undefined}
        />,
      ),
    );

    expect(screen.getByText(/\/api\/webhooks\/github\/gh-octocat/)).toBeInTheDocument();
    expect(screen.queryByText(SAMPLE_WORKSPACE.webhook_secret!)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reveal" }));
    expect(screen.getByText(SAMPLE_WORKSPACE.webhook_secret!)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Hide" }));
    expect(screen.queryByText(SAMPLE_WORKSPACE.webhook_secret!)).not.toBeInTheDocument();

    const connectButtons = screen.getAllByRole("button", { name: "Connect" });
    fireEvent.click(connectButtons[0]);
    expect(onAddRepo).toHaveBeenCalledWith({
      full_name: "octocat/api-service",
      alert_threshold: 0.45,
      post_pr_comment: false,
    });

    rerender(
      wrap(
        <IntegrationPanel
          reposQuery={reposQuery}
          alertsQuery={alertsQuery}
          workspaceData={{ ...SAMPLE_WORKSPACE, max_repos: 1 }}
          availableReposQuery={availableReposQuery}
          canEdit={true}
          onAddRepo={onAddRepo}
          onSyncRepo={() => undefined}
          onDeleteRepo={() => undefined}
        />,
      ),
    );

    expect(screen.getByText("Connected")).toBeInTheDocument();
    expect(screen.getByText(/Repository limit reached \(1\/1\)/i)).toBeInTheDocument();
    for (const btn of screen.getAllByRole("button", { name: "Connect" })) {
      expect(btn).toBeDisabled();
    }
  });
});

describe("Recruiter polish: Core CI toggle, ModelsPage dead drivers, TrackerView fallback", () => {
  it("renders Core CI only toggle on RunsPage", async () => {
    vi.spyOn(api, "health").mockResolvedValue({
      status: "ok",
      mode: "live",
      auth_required: false,
      connected_repos: 2,
      active_model: "v003-hist_gb",
      runs: { total: 2, pending: 0, passed: 1, failed: 1 },
      scenarios: [],
    });
    const runsSpy = vi.spyOn(api, "runs").mockResolvedValue({
      items: [],
      counts: { total: 0, pending: 0, passed: 0, failed: 0 },
      repos: ["fastapi/fastapi"],
    });

    render(wrap(<RunsPage />, ["/runs"]));
    expect(await screen.findByRole("button", { name: "Core CI only" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Core CI only" }));
    expect(runsSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ core_only: true }),
    );
  });

  it("filters <= 0.0001 dead importance rows on ModelsPage", async () => {
    vi.spyOn(api, "health").mockResolvedValue({
      status: "ok",
      mode: "live",
      auth_required: false,
      connected_repos: 2,
      active_model: "v003-hist_gb",
      active_model_source: "github",
      runs: { total: 100, pending: 0, passed: 85, failed: 15 },
      scenarios: [],
    });
    vi.spyOn(api, "models").mockResolvedValue([
      {
        ...SAMPLE_REPORT.model,
        source: "github",
        importances: {
          workflow_fail_rate_recent: 0.082,
          lines_changed: 0.031,
          hour_of_day: 0.0,
          day_of_week: 0.0001,
        },
      },
    ]);

    render(wrap(<ModelsPage />, ["/models"]));
    expect(await screen.findByText("Recent workflow failure rate")).toBeInTheDocument();
    expect(screen.getByText("Lines changed")).toBeInTheDocument();
    expect(screen.queryByText("Hour of day")).not.toBeInTheDocument();
    expect(screen.queryByText("Day of week")).not.toBeInTheDocument();
  });

  it("renders held-out evaluation replay in TrackerView when n_scored === 0", async () => {
    vi.spyOn(api, "tracker").mockResolvedValue({
      n_scored: 0,
      n_awaiting: 2,
      brier: null,
      reliability: [],
      bands: [
        { label: "Low", range: [0, 0.2], count: 0, failure_rate: null },
        { label: "Medium", range: [0.2, 0.5], count: 0, failure_rate: null },
        { label: "High", range: [0.5, 1], count: 0, failure_rate: null },
      ],
      recent: [],
    });
    vi.spyOn(api, "report").mockResolvedValue(SAMPLE_REPORT);

    render(wrap(<TrackerView source="github" />, ["/monitor"]));
    expect(
      await screen.findByText(/Held-out out-of-sample test replay \(awaiting live webhooks\)/i),
    ).toBeInTheDocument();
    expect(screen.getByText("Held-out test runs")).toBeInTheDocument();
    expect(screen.getByText("Held-out test predictions")).toBeInTheDocument();
  });
});

describe("LandingPage", () => {
  it("renders loading skeletons while queries are pending", () => {
    vi.spyOn(api, "health").mockReturnValue(new Promise(() => undefined));
    vi.spyOn(api, "runs").mockReturnValue(new Promise(() => undefined));
    vi.spyOn(api, "report").mockReturnValue(new Promise(() => undefined));
    vi.spyOn(api, "authSession").mockReturnValue(new Promise(() => undefined));

    render(wrap(<LandingPage />, ["/"]));
    expect(screen.getByRole("heading", { name: "Catch CI failures before a run finishes" })).toBeInTheDocument();
    expect(screen.getAllByRole("status").length).toBeGreaterThanOrEqual(2);
  });

  it("renders live telemetry, specimen receipt, and starter guide links", async () => {
    vi.spyOn(api, "authSession").mockResolvedValue({
      auth_required: true,
      authenticated: false,
      github_oauth_enabled: true,
      user: null,
      active_workspace: "public",
    });
    vi.spyOn(api, "health").mockResolvedValue({
      status: "ok",
      mode: "live",
      auth_required: true,
      connected_repos: 2,
      active_model: "v004-hist_gb",
      active_model_source: "github",
      active_model_threshold: 0.35,
      runs: { total: 711, pending: 0, passed: 601, failed: 110 },
      scenarios: [],
    });
    vi.spyOn(api, "report").mockResolvedValue(SAMPLE_REPORT);
    vi.spyOn(api, "runs").mockResolvedValue({
      items: [
        {
          id: 42,
          repo: "fastapi/fastapi",
          workflow_name: "Test Suite",
          trigger_type: "pull_request",
          author: "dev-1",
          files_changed: 5,
          lines_changed: 214,
          touches_dependencies: true,
          touches_ci_config: false,
          queue_depth_at_start: 3,
          started_at: "2026-02-10T09:12:00",
          status: "failed",
          risk: null,
          backtest_risk: 0.68,
          model_version: "v004-hist_gb",
        },
      ],
      counts: { total: 1, pending: 0, passed: 0, failed: 1 },
      repos: ["fastapi/fastapi"],
    });

    render(wrap(<LandingPage />, ["/"]));
    expect(await screen.findByText("68%")).toBeInTheDocument();
    expect(screen.getByText("Out-of-sample test score")).toBeInTheDocument();
    expect(screen.getByText("fastapi/fastapi")).toBeInTheDocument();
    expect(screen.getByText("Test Suite")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open full receipt" })).toHaveAttribute("href", "/runs/42");
    expect(screen.getByText("v004-hist_gb")).toBeInTheDocument();
    expect(screen.getByText("711")).toBeInTheDocument();
    expect(screen.getByText("Top-15% capture")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in with GitHub" })).toBeInTheDocument();

    expect(screen.getByRole("link", { name: "Open failed runs" })).toHaveAttribute("href", "/runs?status=failed");
    expect(screen.getByRole("link", { name: "Open Risk check" })).toHaveAttribute("href", "/predict");
    expect(screen.getByRole("link", { name: "Open Monitor" })).toHaveAttribute("href", "/monitor");
    expect(screen.getByRole("link", { name: "Open Models" })).toHaveAttribute("href", "/models");
  });

  it("renders error state when telemetry queries fail", async () => {
    vi.spyOn(api, "health").mockRejectedValue(new Error("Backend unreachable"));
    vi.spyOn(api, "runs").mockRejectedValue(new Error("Backend unreachable"));
    vi.spyOn(api, "report").mockRejectedValue(new Error("Backend unreachable"));
    vi.spyOn(api, "authSession").mockResolvedValue({
      auth_required: false,
      authenticated: false,
      github_oauth_enabled: false,
      user: null,
      active_workspace: "public",
    });

    render(wrap(<LandingPage />, ["/"]));
    const alerts = await screen.findAllByRole("alert");
    expect(alerts.length).toBeGreaterThanOrEqual(1);
    expect(alerts[0]).toHaveTextContent("Backend unreachable");
  });
});
