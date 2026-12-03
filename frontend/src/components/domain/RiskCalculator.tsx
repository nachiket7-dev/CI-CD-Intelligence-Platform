import { useState } from "react";

import { SignalList } from "@/components/domain/SignalList";
import { Button } from "@/components/ui/Button";
import { SelectField } from "@/components/ui/Field";
import { Panel } from "@/components/ui/Panel";
import { formatPercent } from "@/lib/format";
import { riskBand } from "@/lib/risk";
import type { AdHocPredictRequest, AdHocPredictResponse } from "@/lib/types";

interface RiskCalculatorProps {
  repos: string[];
  onPredict: (req: AdHocPredictRequest) => void;
  result?: AdHocPredictResponse;
  isBusy?: boolean;
  error?: Error | null;
}

export function RiskCalculator({
  repos,
  onPredict,
  result,
  isBusy = false,
  error = null,
}: RiskCalculatorProps) {
  const defaultRepo = repos[0] ?? "stable";
  const [repo, setRepo] = useState(defaultRepo);
  const [workflow, setWorkflow] = useState("ci");
  const [trigger, setTrigger] = useState("pull_request");
  const [author, setAuthor] = useState("dev-01");
  const [filesChanged, setFilesChanged] = useState("6");
  const [linesChanged, setLinesChanged] = useState("180");
  const [queueDepth, setQueueDepth] = useState("3");
  const [touchesDeps, setTouchesDeps] = useState(false);
  const [touchesCi, setTouchesCi] = useState(false);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onPredict({
      repo: repo || defaultRepo,
      workflow_name: workflow.trim() || "ci",
      trigger_type: trigger,
      author: author.trim() || "dev-01",
      files_changed: Math.max(1, parseInt(filesChanged, 10) || 1),
      lines_changed: Math.max(0, parseInt(linesChanged, 10) || 0),
      touches_dependencies: touchesDeps ? 1 : 0,
      touches_ci_config: touchesCi ? 1 : 0,
      queue_depth_at_start: Math.max(0, parseInt(queueDepth, 10) || 0),
    });
  };

  const repoOptions = (repos.length ? repos : ["stable", "risky-deps", "flaky-workflows"]).map((r) => ({
    value: r,
    label: r,
  }));

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <Panel
        title="Pre-run inputs"
        description="Estimate failure risk from metadata known before a build starts. Nothing is stored."
      >
        <form onSubmit={handleSubmit} className="grid gap-4 sm:grid-cols-2">
          <SelectField
            label="Repository"
            name="calc-repo"
            value={repo}
            onChange={(e) => setRepo(e.target.value)}
            options={repoOptions}
          />
          <SelectField
            label="Trigger"
            name="calc-trigger"
            value={trigger}
            onChange={(e) => setTrigger(e.target.value)}
            options={[
              { value: "pull_request", label: "Pull request" },
              { value: "push", label: "Push" },
              { value: "schedule", label: "Schedule" },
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
              <div className="num font-outlier text-display text-cool" aria-label={`${formatPercent(result.probability)} chance of failure`}>
                {formatPercent(result.probability)}
              </div>
              <p className="mt-1 text-sm text-ink-2">
                {riskBand(result.probability).label} risk, scored by{" "}
                <span className="num font-outlier">{result.model_version}</span>.
              </p>
            </div>
          ) : (
            <p className="text-sm text-muted">
              Enter pre-run commit details and choose Estimate risk to inspect the active model’s score.
            </p>
          )}
        </Panel>
        {result && result.signals.length > 0 && (
          <Panel
            title="Top signals"
            description="How much each input moved the score compared with a typical run."
          >
            <SignalList signals={result.signals} />
          </Panel>
        )}
      </div>
    </div>
  );
}
