import { useEffect, useState } from "react";

import { SignalList } from "@/components/domain/SignalList";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { SelectField } from "@/components/ui/Field";
import { Panel } from "@/components/ui/Panel";
import { featureLabel, formatEffect, formatFeatureValue, formatPercent } from "@/lib/format";
import { riskBand } from "@/lib/risk";
import type { AdHocPredictRequest, AdHocPredictResponse, Run } from "@/lib/types";

interface RiskCalculatorInitialValues {
  repo?: string;
  workflow?: string;
  trigger?: string;
  author?: string;
  files?: string;
  lines?: string;
  queue?: string;
  attempt?: string;
  deps?: boolean;
  ci?: boolean;
  tests?: boolean;
  docs?: boolean;
}

interface RiskCalculatorProps {
  repos: string[];
  source?: string;
  recentRuns?: Run[];
  onPredict: (req: AdHocPredictRequest) => void;
  result?: AdHocPredictResponse;
  alertThreshold?: number | null;
  initialValues?: RiskCalculatorInitialValues;
  isBusy?: boolean;
  error?: Error | null;
}

interface DemoPreset {
  label: string;
  repo?: string;
  workflow: string;
  trigger: string;
  author: string;
  files: string;
  lines: string;
  queue: string;
  attempt: string;
  deps: boolean;
  ci: boolean;
  tests: boolean;
  docs: boolean;
}

const SIMULATOR_PRESETS: DemoPreset[] = [
  {
    label: "Routine small PR",
    workflow: "unit-tests",
    trigger: "pull_request",
    author: "dev-01",
    files: "2",
    lines: "28",
    queue: "1",
    attempt: "1",
    deps: false,
    ci: false,
    tests: true,
    docs: false,
  },
  {
    label: "Dependency upgrade",
    workflow: "package-audit",
    trigger: "pull_request",
    author: "dependabot[bot]",
    files: "5",
    lines: "340",
    queue: "3",
    attempt: "1",
    deps: true,
    ci: false,
    tests: false,
    docs: false,
  },
  {
    label: "High-churn queue spike",
    workflow: "integration-tests",
    trigger: "push",
    author: "dev-04",
    files: "18",
    lines: "1240",
    queue: "14",
    attempt: "2",
    deps: true,
    ci: true,
    tests: true,
    docs: false,
  },
];

const GITHUB_PRESETS: DemoPreset[] = [
  {
    label: "Safe docs change",
    repo: "fastapi/fastapi",
    workflow: "Deploy Docs",
    trigger: "push",
    author: "tiangolo",
    files: "2",
    lines: "18",
    queue: "0",
    attempt: "1",
    deps: false,
    ci: false,
    tests: false,
    docs: true,
  },
  {
    label: "Medium test PR",
    repo: "fastapi/fastapi",
    workflow: "Test",
    trigger: "pull_request",
    author: "contributor",
    files: "7",
    lines: "210",
    queue: "3",
    attempt: "1",
    deps: false,
    ci: false,
    tests: true,
    docs: false,
  },
  {
    label: "Retry + dependency spike",
    repo: "fastapi/fastapi",
    workflow: "Test",
    trigger: "pull_request",
    author: "dependabot[bot]",
    files: "16",
    lines: "940",
    queue: "10",
    attempt: "2",
    deps: true,
    ci: true,
    tests: true,
    docs: false,
  },
];

const STANDARD_TRIGGERS = [
  { value: "pull_request", label: "Pull request" },
  { value: "push", label: "Push" },
  { value: "schedule", label: "Schedule" },
  { value: "workflow_run", label: "Workflow run" },
  { value: "issue_comment", label: "Issue comment" },
  { value: "pull_request_target", label: "Pull request target" },
];

export function RiskCalculator({
  repos,
  source = "simulator",
  recentRuns = [],
  onPredict,
  result,
  alertThreshold = null,
  initialValues,
  isBusy = false,
  error = null,
}: RiskCalculatorProps) {
  const isGitHub = source === "github";
  const presets = isGitHub ? GITHUB_PRESETS : SIMULATOR_PRESETS;
  const defaultRepo = repos[0] ?? (isGitHub ? "fastapi/fastapi" : "stable");
  const defaultWorkflow = isGitHub ? "Test" : "ci";

  const [repo, setRepo] = useState(initialValues?.repo || defaultRepo);
  const [workflow, setWorkflow] = useState(initialValues?.workflow || defaultWorkflow);
  const [trigger, setTrigger] = useState(initialValues?.trigger || "pull_request");
  const [author, setAuthor] = useState(initialValues?.author || (isGitHub ? "contributor" : "dev-01"));
  const [filesChanged, setFilesChanged] = useState(initialValues?.files || "6");
  const [linesChanged, setLinesChanged] = useState(initialValues?.lines || "180");
  const [queueDepth, setQueueDepth] = useState(initialValues?.queue || "3");
  const [runAttempt, setRunAttempt] = useState(initialValues?.attempt || "1");
  const [touchesDeps, setTouchesDeps] = useState(initialValues?.deps ?? false);
  const [touchesCi, setTouchesCi] = useState(initialValues?.ci ?? false);
  const [touchesTests, setTouchesTests] = useState(initialValues?.tests ?? false);
  const [docsOnly, setDocsOnly] = useState(initialValues?.docs ?? false);
  const [selectedReplayId, setSelectedReplayId] = useState("");

  useEffect(() => {
    if (!initialValues?.repo && repos.length > 0 && !repos.includes(repo)) {
      setRepo(repos[0]);
    }
  }, [initialValues?.repo, repos, repo]);

  useEffect(() => {
    if (!initialValues?.workflow) {
      setWorkflow(isGitHub ? "Test" : "ci");
    }
  }, [initialValues?.workflow, isGitHub]);

  useEffect(() => {
    if (!initialValues) return;
    if (initialValues.repo !== undefined) setRepo(initialValues.repo);
    if (initialValues.workflow !== undefined) setWorkflow(initialValues.workflow);
    if (initialValues.trigger !== undefined) setTrigger(initialValues.trigger);
    if (initialValues.author !== undefined) setAuthor(initialValues.author);
    if (initialValues.files !== undefined) setFilesChanged(initialValues.files);
    if (initialValues.lines !== undefined) setLinesChanged(initialValues.lines);
    if (initialValues.queue !== undefined) setQueueDepth(initialValues.queue);
    if (initialValues.attempt !== undefined) setRunAttempt(initialValues.attempt);
    if (initialValues.deps !== undefined) setTouchesDeps(initialValues.deps);
    if (initialValues.ci !== undefined) setTouchesCi(initialValues.ci);
    if (initialValues.tests !== undefined) setTouchesTests(initialValues.tests);
    if (initialValues.docs !== undefined) setDocsOnly(initialValues.docs);
  }, [initialValues]);

  const buildRequest = (overrides?: Partial<AdHocPredictRequest>): AdHocPredictRequest => ({
    repo: overrides?.repo ?? (repo || defaultRepo),
    workflow_name: overrides?.workflow_name ?? (workflow.trim() || defaultWorkflow),
    trigger_type: overrides?.trigger_type ?? trigger,
    author: overrides?.author ?? (author.trim() || "dev-01"),
    files_changed: overrides?.files_changed ?? Math.max(1, parseInt(filesChanged, 10) || 1),
    lines_changed: overrides?.lines_changed ?? Math.max(0, parseInt(linesChanged, 10) || 0),
    touches_dependencies: overrides?.touches_dependencies ?? (touchesDeps ? 1 : 0),
    touches_ci_config: overrides?.touches_ci_config ?? (touchesCi ? 1 : 0),
    queue_depth_at_start: overrides?.queue_depth_at_start ?? Math.max(0, parseInt(queueDepth, 10) || 0),
    run_attempt: overrides?.run_attempt ?? Math.max(1, parseInt(runAttempt, 10) || 1),
    touches_tests: overrides?.touches_tests ?? (touchesTests ? 1 : 0),
    docs_only: overrides?.docs_only ?? (docsOnly ? 1 : 0),
  });

  const applyPreset = (preset: DemoPreset) => {
    const activeRepo =
      preset.repo && repos.includes(preset.repo)
        ? preset.repo
        : repos.includes(repo)
          ? repo
          : defaultRepo;
    setSelectedReplayId("");
    setRepo(activeRepo);
    setWorkflow(preset.workflow);
    setTrigger(preset.trigger);
    setAuthor(preset.author);
    setFilesChanged(preset.files);
    setLinesChanged(preset.lines);
    setQueueDepth(preset.queue);
    setRunAttempt(preset.attempt);
    setTouchesDeps(preset.deps);
    setTouchesCi(preset.ci);
    setTouchesTests(preset.tests);
    setDocsOnly(preset.docs);
    onPredict(
      buildRequest({
        repo: activeRepo,
        workflow_name: preset.workflow,
        trigger_type: preset.trigger,
        author: preset.author,
        files_changed: parseInt(preset.files, 10),
        lines_changed: parseInt(preset.lines, 10),
        touches_dependencies: preset.deps ? 1 : 0,
        touches_ci_config: preset.ci ? 1 : 0,
        queue_depth_at_start: parseInt(preset.queue, 10),
        run_attempt: parseInt(preset.attempt, 10),
        touches_tests: preset.tests ? 1 : 0,
        docs_only: preset.docs ? 1 : 0,
      }),
    );
  };

  const finishedRuns = recentRuns.filter((r) => r.status === "failed" || r.status === "passed");
  const replayChoices = [
    ...finishedRuns.filter((r) => r.status === "failed").slice(0, 6),
    ...finishedRuns.filter((r) => r.status === "passed").slice(0, 6),
  ].slice(0, 12);

  const applyReplay = (runIdStr: string) => {
    setSelectedReplayId(runIdStr);
    const chosen = replayChoices.find((r) => String(r.id) === runIdStr);
    if (!chosen) return;
    const attemptVal = String(chosen.run_attempt ?? 1);
    const testsVal = Boolean(chosen.touches_tests);
    const docsVal = Boolean(chosen.docs_only);
    setRepo(chosen.repo);
    setWorkflow(chosen.workflow_name);
    setTrigger(chosen.trigger_type);
    setAuthor(chosen.author);
    setFilesChanged(String(chosen.files_changed));
    setLinesChanged(String(chosen.lines_changed));
    setQueueDepth(String(chosen.queue_depth_at_start));
    setRunAttempt(attemptVal);
    setTouchesDeps(chosen.touches_dependencies);
    setTouchesCi(chosen.touches_ci_config);
    setTouchesTests(testsVal);
    setDocsOnly(docsVal);
    onPredict(
      buildRequest({
        repo: chosen.repo,
        workflow_name: chosen.workflow_name,
        trigger_type: chosen.trigger_type,
        author: chosen.author,
        files_changed: chosen.files_changed,
        lines_changed: chosen.lines_changed,
        touches_dependencies: chosen.touches_dependencies ? 1 : 0,
        touches_ci_config: chosen.touches_ci_config ? 1 : 0,
        queue_depth_at_start: chosen.queue_depth_at_start,
        run_attempt: chosen.run_attempt ?? 1,
        touches_tests: testsVal ? 1 : 0,
        docs_only: docsVal ? 1 : 0,
      }),
    );
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onPredict(buildRequest());
  };

  const repoList = repos.length
    ? repos
    : isGitHub
      ? ["fastapi/fastapi", "pallets/flask"]
      : ["stable", "risky-deps", "flaky-workflows"];
  const allRepos = repo && !repoList.includes(repo) ? [repo, ...repoList] : repoList;
  const repoOptions = allRepos.map((r) => ({ value: r, label: r }));
  const triggerOptions = STANDARD_TRIGGERS.some((t) => t.value === trigger)
    ? STANDARD_TRIGGERS
    : [{ value: trigger, label: formatFeatureValue("trigger_type", trigger) }, ...STANDARD_TRIGGERS];
  const effectiveThreshold = result?.alert_threshold ?? alertThreshold;
  const topSignal = result?.signals[0];

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <Panel
        title="Pre-run inputs"
        description="Estimate failure risk from metadata known before a build starts. Nothing is stored."
      >
        <div className="mb-4 space-y-3 border-b border-rule pb-4">
          <div>
            <p className="mb-2 text-sm text-muted">Try a preset</p>
            <div className="flex flex-wrap gap-2">
              {presets.map((preset) => (
                <Button
                  key={preset.label}
                  type="button"
                  variant="secondary"
                  disabled={isBusy}
                  onClick={() => applyPreset(preset)}
                >
                  {preset.label}
                </Button>
              ))}
            </div>
          </div>
          {replayChoices.length > 0 && (
            <SelectField
              stacked
              label="Replay real recent run"
              name="replay-run"
              value={selectedReplayId}
              disabled={isBusy}
              onChange={(e) => applyReplay(e.target.value)}
              options={[
                { value: "", label: "Select a recorded build to load and score..." },
                ...replayChoices.map((r) => ({
                  value: String(r.id),
                  label: `#${r.id} (${r.status === "failed" ? "Failed" : "Passed"}) ${r.repo}: ${r.workflow_name}`,
                })),
              ]}
            />
          )}
        </div>
        <form onSubmit={handleSubmit} className="grid gap-4 sm:grid-cols-2">
          <SelectField
            stacked
            label="Repository"
            name="calc-repo"
            value={repo}
            onChange={(e) => {
              setSelectedReplayId("");
              setRepo(e.target.value);
            }}
            options={repoOptions}
          />
          <SelectField
            stacked
            label="Trigger"
            name="calc-trigger"
            value={trigger}
            onChange={(e) => {
              setSelectedReplayId("");
              setTrigger(e.target.value);
            }}
            options={triggerOptions}
          />
          <div>
            <label htmlFor="calc-workflow" className="block text-sm text-muted">
              Workflow name
            </label>
            <input
              id="calc-workflow"
              type="text"
              value={workflow}
              onChange={(e) => {
                setSelectedReplayId("");
                setWorkflow(e.target.value);
              }}
              className="mt-1.5 h-9 w-full rounded-pill border border-rule-2 bg-paper px-3 text-sm text-ink pointer-coarse:h-11"
            />
          </div>
          <div>
            <label htmlFor="calc-author" className="block text-sm text-muted">
              Author
            </label>
            <input
              id="calc-author"
              type="text"
              value={author}
              onChange={(e) => {
                setSelectedReplayId("");
                setAuthor(e.target.value);
              }}
              className="mt-1.5 h-9 w-full rounded-pill border border-rule-2 bg-paper px-3 text-sm text-ink pointer-coarse:h-11"
            />
          </div>
          <div>
            <label htmlFor="calc-files" className="block text-sm text-muted">
              Files changed
            </label>
            <input
              id="calc-files"
              type="number"
              min={1}
              value={filesChanged}
              onChange={(e) => {
                setSelectedReplayId("");
                setFilesChanged(e.target.value);
              }}
              className="num mt-1.5 h-9 w-full rounded-pill border border-rule-2 bg-paper px-3 font-outlier text-sm text-ink pointer-coarse:h-11"
            />
          </div>
          <div>
            <label htmlFor="calc-lines" className="block text-sm text-muted">
              Lines changed
            </label>
            <input
              id="calc-lines"
              type="number"
              min={0}
              value={linesChanged}
              onChange={(e) => {
                setSelectedReplayId("");
                setLinesChanged(e.target.value);
              }}
              className="num mt-1.5 h-9 w-full rounded-pill border border-rule-2 bg-paper px-3 font-outlier text-sm text-ink pointer-coarse:h-11"
            />
          </div>
          <div>
            <label htmlFor="calc-queue" className="block text-sm text-muted">
              Queue depth at start
            </label>
            <input
              id="calc-queue"
              type="number"
              min={0}
              value={queueDepth}
              onChange={(e) => {
                setSelectedReplayId("");
                setQueueDepth(e.target.value);
              }}
              className="num mt-1.5 h-9 w-full rounded-pill border border-rule-2 bg-paper px-3 font-outlier text-sm text-ink pointer-coarse:h-11"
            />
          </div>
          <div>
            <label htmlFor="calc-attempt" className="block text-sm text-muted">
              Run attempt
            </label>
            <input
              id="calc-attempt"
              type="number"
              min={1}
              max={10}
              value={runAttempt}
              onChange={(e) => {
                setSelectedReplayId("");
                setRunAttempt(e.target.value);
              }}
              className="num mt-1.5 h-9 w-full rounded-pill border border-rule-2 bg-paper px-3 font-outlier text-sm text-ink pointer-coarse:h-11"
            />
          </div>
          <div className="grid gap-2 sm:col-span-2 sm:grid-cols-2">
            <label htmlFor="calc-deps" className="flex items-center gap-2 text-sm text-ink-2">
              <input
                id="calc-deps"
                type="checkbox"
                checked={touchesDeps}
                onChange={(e) => {
                  setSelectedReplayId("");
                  setTouchesDeps(e.target.checked);
                }}
                className="size-4 accent-accent"
              />
              Touches dependency files
            </label>
            <label htmlFor="calc-ci" className="flex items-center gap-2 text-sm text-ink-2">
              <input
                id="calc-ci"
                type="checkbox"
                checked={touchesCi}
                onChange={(e) => {
                  setSelectedReplayId("");
                  setTouchesCi(e.target.checked);
                }}
                className="size-4 accent-accent"
              />
              Touches CI configuration
            </label>
            <label htmlFor="calc-tests" className="flex items-center gap-2 text-sm text-ink-2">
              <input
                id="calc-tests"
                type="checkbox"
                checked={touchesTests}
                onChange={(e) => {
                  setSelectedReplayId("");
                  setTouchesTests(e.target.checked);
                }}
                className="size-4 accent-accent"
              />
              Changes tests
            </label>
            <label htmlFor="calc-docs" className="flex items-center gap-2 text-sm text-ink-2">
              <input
                id="calc-docs"
                type="checkbox"
                checked={docsOnly}
                onChange={(e) => {
                  setSelectedReplayId("");
                  setDocsOnly(e.target.checked);
                }}
                className="size-4 accent-accent"
              />
              Docs only
            </label>
          </div>
          <div className="flex justify-end sm:col-span-2">
            <Button type="submit" variant="primary" busy={isBusy}>
              Estimate risk
            </Button>
          </div>
        </form>
        {error && (
          <p role="alert" aria-live="assertive" className="mt-4 text-sm text-bad">
            {error.message}
          </p>
        )}
      </Panel>

      <div className="space-y-6">
        <Panel title="Estimated risk">
          {result ? (
            <div>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="num font-outlier text-display text-cool" aria-label={`${formatPercent(result.probability)} chance of failure`}>
                  {formatPercent(result.probability)}
                </div>
                {effectiveThreshold !== null && effectiveThreshold !== undefined && (
                  <Badge tone={result.probability >= effectiveThreshold ? "bad" : "ok"}>
                    {result.probability >= effectiveThreshold
                      ? `Would trigger alert (>= ${formatPercent(effectiveThreshold)})`
                      : `Below alert threshold (${formatPercent(effectiveThreshold)})`}
                  </Badge>
                )}
              </div>
              <p className="mt-2 text-sm text-ink-2">
                {riskBand(result.probability).label}, scored by{" "}
                <span className="num font-outlier">{result.model_version}</span>.
              </p>
            </div>
          ) : (
            <p className="text-sm text-muted">
              Choose a preset or enter pre-run commit details and select Estimate risk to inspect the active model’s score.
            </p>
          )}
        </Panel>
        {result && result.signals.length > 0 && (
          <Panel
            title="Top signals"
            description="How much each input moved the score compared with a typical run."
          >
            {topSignal && (
              <p className="mb-4 text-sm text-ink-2">
                Strongest signal: {featureLabel(topSignal.feature)} ({formatEffect(topSignal.effect)} compared with typical).
              </p>
            )}
            <SignalList signals={result.signals} />
          </Panel>
        )}
      </div>
    </div>
  );
}
