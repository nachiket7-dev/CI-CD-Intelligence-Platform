import { useEffect, useState } from "react";

import { SignalList } from "@/components/domain/SignalList";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { SelectField } from "@/components/ui/Field";
import { Panel } from "@/components/ui/Panel";
import { featureLabel, formatEffect, formatPercent } from "@/lib/format";
import { riskBand } from "@/lib/risk";
import type { AdHocPredictRequest, AdHocPredictResponse } from "@/lib/types";

interface RiskCalculatorInitialValues {
  repo?: string;
  workflow?: string;
  trigger?: string;
  author?: string;
  files?: string;
  lines?: string;
  queue?: string;
  deps?: boolean;
  ci?: boolean;
}

interface RiskCalculatorProps {
  repos: string[];
  onPredict: (req: AdHocPredictRequest) => void;
  result?: AdHocPredictResponse;
  alertThreshold?: number | null;
  initialValues?: RiskCalculatorInitialValues;
  isBusy?: boolean;
  error?: Error | null;
}

interface DemoPreset {
  label: string;
  workflow: string;
  trigger: string;
  author: string;
  files: string;
  lines: string;
  queue: string;
  deps: boolean;
  ci: boolean;
}

const DEMO_PRESETS: DemoPreset[] = [
  {
    label: "Routine small PR",
    workflow: "unit-tests",
    trigger: "pull_request",
    author: "dev-01",
    files: "2",
    lines: "28",
    queue: "1",
    deps: false,
    ci: false,
  },
  {
    label: "Dependency upgrade",
    workflow: "package-audit",
    trigger: "pull_request",
    author: "dependabot[bot]",
    files: "5",
    lines: "340",
    queue: "3",
    deps: true,
    ci: false,
  },
  {
    label: "High-churn queue spike",
    workflow: "integration-tests",
    trigger: "push",
    author: "dev-04",
    files: "18",
    lines: "1240",
    queue: "14",
    deps: true,
    ci: true,
  },
];

export function RiskCalculator({
  repos,
  onPredict,
  result,
  alertThreshold = null,
  initialValues,
  isBusy = false,
  error = null,
}: RiskCalculatorProps) {
  const defaultRepo = repos[0] ?? "stable";
  const [repo, setRepo] = useState(initialValues?.repo || defaultRepo);
  const [workflow, setWorkflow] = useState(initialValues?.workflow || "ci");
  const [trigger, setTrigger] = useState(initialValues?.trigger || "pull_request");
  const [author, setAuthor] = useState(initialValues?.author || "dev-01");
  const [filesChanged, setFilesChanged] = useState(initialValues?.files || "6");
  const [linesChanged, setLinesChanged] = useState(initialValues?.lines || "180");
  const [queueDepth, setQueueDepth] = useState(initialValues?.queue || "3");
  const [touchesDeps, setTouchesDeps] = useState(initialValues?.deps ?? false);
  const [touchesCi, setTouchesCi] = useState(initialValues?.ci ?? false);

  useEffect(() => {
    if (!initialValues?.repo && repos.length > 0 && !repos.includes(repo)) {
      setRepo(repos[0]);
    }
  }, [initialValues?.repo, repos, repo]);

  const buildRequest = (overrides?: Partial<AdHocPredictRequest>): AdHocPredictRequest => ({
    repo: overrides?.repo ?? (repo || defaultRepo),
    workflow_name: overrides?.workflow_name ?? (workflow.trim() || "ci"),
    trigger_type: overrides?.trigger_type ?? trigger,
    author: overrides?.author ?? (author.trim() || "dev-01"),
    files_changed: overrides?.files_changed ?? Math.max(1, parseInt(filesChanged, 10) || 1),
    lines_changed: overrides?.lines_changed ?? Math.max(0, parseInt(linesChanged, 10) || 0),
    touches_dependencies: overrides?.touches_dependencies ?? (touchesDeps ? 1 : 0),
    touches_ci_config: overrides?.touches_ci_config ?? (touchesCi ? 1 : 0),
    queue_depth_at_start: overrides?.queue_depth_at_start ?? Math.max(0, parseInt(queueDepth, 10) || 0),
  });

  const applyPreset = (preset: DemoPreset) => {
    const activeRepo = repos.includes(repo) ? repo : defaultRepo;
    setRepo(activeRepo);
    setWorkflow(preset.workflow);
    setTrigger(preset.trigger);
    setAuthor(preset.author);
    setFilesChanged(preset.files);
    setLinesChanged(preset.lines);
    setQueueDepth(preset.queue);
    setTouchesDeps(preset.deps);
    setTouchesCi(preset.ci);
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
      }),
    );
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onPredict(buildRequest());
  };

  const repoList = repos.length ? repos : ["stable", "risky-deps", "flaky-workflows"];
  const allRepos = repo && !repoList.includes(repo) ? [repo, ...repoList] : repoList;
  const repoOptions = allRepos.map((r) => ({ value: r, label: r }));
  const effectiveThreshold = result?.alert_threshold ?? alertThreshold;
  const topSignal = result?.signals[0];

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <Panel
        title="Pre-run inputs"
        description="Estimate failure risk from metadata known before a build starts. Nothing is stored."
      >
        <div className="mb-4 border-b border-rule pb-4">
          <p className="mb-2 text-sm text-muted">Try a preset</p>
          <div className="flex flex-wrap gap-2">
            {DEMO_PRESETS.map((preset) => (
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
        <form onSubmit={handleSubmit} className="grid gap-4 sm:grid-cols-2">
          <SelectField
            stacked
            label="Repository"
            name="calc-repo"
            value={repo}
            onChange={(e) => setRepo(e.target.value)}
            options={repoOptions}
          />
          <SelectField
            stacked
            label="Trigger"
            name="calc-trigger"
            value={trigger}
            onChange={(e) => setTrigger(e.target.value)}
            options={[
              { value: "pull_request", label: "Pull request" },
              { value: "push", label: "Push" },
              { value: "schedule", label: "Schedule" },
              { value: "pull_request_target", label: "Pull request target" },
            ]}
          />
          <div>
            <label htmlFor="calc-workflow" className="block text-sm text-muted">
              Workflow name
            </label>
            <input
              id="calc-workflow"
              type="text"
              value={workflow}
              onChange={(e) => setWorkflow(e.target.value)}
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
              onChange={(e) => setAuthor(e.target.value)}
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
              onChange={(e) => setFilesChanged(e.target.value)}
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
              onChange={(e) => setLinesChanged(e.target.value)}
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
              onChange={(e) => setQueueDepth(e.target.value)}
              className="num mt-1.5 h-9 w-full rounded-pill border border-rule-2 bg-paper px-3 font-outlier text-sm text-ink pointer-coarse:h-11"
            />
          </div>
          <div className="flex flex-col justify-end gap-2">
            <label htmlFor="calc-deps" className="flex items-center gap-2 text-sm text-ink-2">
              <input
                id="calc-deps"
                type="checkbox"
                checked={touchesDeps}
                onChange={(e) => setTouchesDeps(e.target.checked)}
                className="size-4 accent-accent"
              />
              Touches dependency files
            </label>
            <label htmlFor="calc-ci" className="flex items-center gap-2 text-sm text-ink-2">
              <input
                id="calc-ci"
                type="checkbox"
                checked={touchesCi}
                onChange={(e) => setTouchesCi(e.target.checked)}
                className="size-4 accent-accent"
              />
              Touches CI configuration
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
                {riskBand(result.probability).label} risk, scored by{" "}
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
