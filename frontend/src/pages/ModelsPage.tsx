import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { LineChart } from "@/components/charts/LineChart";
import { AblationPanel } from "@/components/domain/AblationPanel";
import { GateChecks } from "@/components/domain/GateChecks";
import { MetricsTable } from "@/components/domain/MetricsTable";
import { RealDataPanel } from "@/components/domain/RealDataPanel";
import { SweepPanel } from "@/components/domain/SweepPanel";
import { findTargetThreshold, ThresholdChooser } from "@/components/domain/ThresholdChooser";
import { WorkspaceModelSwitch } from "@/components/domain/WorkspaceModelSwitch";
import { Badge, ModelStatusBadge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { DataState, EmptyState } from "@/components/ui/DataState";
import { SelectField } from "@/components/ui/Field";
import { FilterTabs } from "@/components/ui/FilterTabs";
import { PageHeader } from "@/components/ui/PageHeader";
import { Panel } from "@/components/ui/Panel";
import { SkeletonRows } from "@/components/ui/Skeleton";
import { Stat, StatRow } from "@/components/ui/Stat";
import { Table, TD, TH } from "@/components/ui/Table";
import { featureLabel, formatDateTime, formatDecimal, formatPercent } from "@/lib/format";
import {
  useAblationLatest,
  useCurrentWorkspace,
  useHealth,
  useJob,
  useModels,
  usePromote,
  useRealDataLatest,
  useReport,
  useRunAblation,
  useRunSweep,
  useSweepLatest,
  useTrain,
  useUpdateThreshold,
  useUpdateWorkspaceMode,
} from "@/lib/hooks";
import type { CandidateKind, Model, Report } from "@/lib/types";
import { isBackgroundJob } from "@/lib/types";
import { useUrlState } from "@/lib/useUrlState";
import { useWorkspace } from "@/lib/workspace";

const CANDIDATES: { value: CandidateKind; label: string }[] = [
  { value: "hist_gb", label: "Gradient boosting" },
  { value: "random_forest", label: "Random forest" },
  { value: "weak_stump", label: "Deliberately weak (the gate should reject it)" },
];

function Importances({ values }: { values: Record<string, number> }) {
  const sorted = Object.entries(values).sort(([, a], [, b]) => b - a);
  const significant = sorted.filter(([, v]) => v > 0.0001).slice(0, 8);
  const entries = significant.length >= 2 ? significant : sorted.filter(([, v]) => v > 0).slice(0, 3);
  if (entries.length === 0) {
    return (
      <p className="text-sm text-muted">
        No single feature produced measurable validation PR-AUC lift on this split.
      </p>
    );
  }
  const max = Math.max(0.0001, ...entries.map(([, v]) => v));
  return (
    <div className="space-y-3">
      <ul className="m-0 list-none space-y-3 p-0">
        {entries.map(([name, v]) => (
          <li key={name}>
            <div className="flex justify-between gap-4 text-sm">
              <span className="text-ink">{featureLabel(name)}</span>
              <span className="num font-outlier text-ink-2">{formatDecimal(v, 3)}</span>
            </div>
            <div aria-hidden="true" className="mt-1 h-1 rounded-pill bg-paper-3">
              <div className="h-full rounded-pill bg-cool" style={{ width: `${Math.max(1, (v / max) * 100)}%` }} />
            </div>
          </li>
        ))}
      </ul>
      {significant.length < 2 && (
        <p className="text-xs text-muted">
          Showing top non-zero contributors; features with zero validation importance are omitted.
        </p>
      )}
    </div>
  );
}

function modelVerdict(m: Model): string {
  const cand = m.metrics.candidate;
  const maj = m.metrics.majority;
  const logreg = m.metrics.logreg;
  const bestBaseline = Math.max(maj.pr_auc, logreg.pr_auc);
  const bestBaselineName = maj.pr_auc >= logreg.pr_auc ? "majority baseline" : "logistic regression";
  const gain = cand.pr_auc - bestBaseline;
  if (m.status === "active") {
    return `Active model: cleared every promotion gate check and scores ${formatDecimal(cand.pr_auc)} PR-AUC against ${formatDecimal(bestBaseline)} for the best baseline (${bestBaselineName}).`;
  }
  if (m.gate.passed) {
    return `Ready to promote: passed all gate checks (${gain >= 0 ? "+" : ""}${formatDecimal(gain)} PR-AUC vs best baseline, ${bestBaselineName}).`;
  }
  return m.gate.reason;
}

function EvaluationTab({
  report,
  thresholdParam,
  onThresholdChange,
  onApplyThreshold,
  isApplyingThreshold,
}: {
  report: Report;
  thresholdParam: string;
  onThresholdChange: (next: string) => void;
  onApplyThreshold?: (val: number) => void;
  isApplyingThreshold?: boolean;
}) {
  const m = report.model;
  const cand = m.metrics.candidate;
  const targetRow = findTargetThreshold(report.thresholds, report.precision_target);
  const parsed = parseFloat(thresholdParam);
  const currentThreshold = !isNaN(parsed) && parsed > 0 ? parsed : (m.alert_threshold ?? targetRow?.threshold ?? 0.12);

  return (
    <div className="space-y-6">
      <Panel
        title={`Comparison for ${m.version}`}
        description={`Scores on the final, held-out period of ${m.n_test} runs. Training used ${m.n_train} earlier runs.`}
      >
        <MetricsTable metrics={m.metrics} precisionTarget={report.precision_target} />
      </Panel>
      <Panel
        title="Choosing a threshold"
        description="Flagging more runs catches more failures and raises false alarms. Adjust the cutoff to explore precision and recall trade-offs."
      >
        <ThresholdChooser
          thresholds={report.thresholds}
          precisionTarget={report.precision_target}
          value={currentThreshold}
          savedThreshold={m.alert_threshold}
          onChange={(val) => onThresholdChange(String(Math.round(val * 100) / 100))}
          onApplyThreshold={onApplyThreshold}
          isApplying={isApplyingThreshold}
        />
      </Panel>
      <div className="grid gap-6 lg:grid-cols-2">
        <Panel title="Precision and recall" description="Higher and further right is better.">
          <LineChart
            title="Precision against recall for each model"
            xLabel="Recall"
            yLabel="Precision"
            series={[
              { name: "Majority class", tone: "faint", points: report.pr_curves.majority.map((p) => ({ x: p.recall, y: p.precision })) },
              { name: "Logistic regression", tone: "muted", points: report.pr_curves.logreg.map((p) => ({ x: p.recall, y: p.precision })) },
              { name: "Candidate", tone: "cool", points: report.pr_curves.candidate.map((p) => ({ x: p.recall, y: p.precision })) },
            ]}
          />
        </Panel>
        <Panel title="Calibration" description="When the model says 30%, about 30% of those runs should fail.">
          <LineChart
            title="Observed failure rate against predicted risk"
            xLabel="Predicted chance of failure"
            yLabel="Observed failure rate"
            diagonal
            series={[
              { name: "Logistic regression", tone: "muted", markers: true, points: report.reliability.logreg.map((p) => ({ x: p.mean_predicted, y: p.observed_rate })) },
              { name: "Candidate", tone: "cool", markers: true, points: report.reliability.candidate.map((p) => ({ x: p.mean_predicted, y: p.observed_rate })) },
            ]}
          />
          {cand?.brier_uncalibrated !== undefined && (
            <div className="mt-4 border-t border-rule pt-4">
              <h4 className="mb-3 text-sm font-medium text-ink">Brier score before and after calibration</h4>
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
                <div>
                  <div className="text-sm text-muted">Before calibration (raw)</div>
                  <div className="num mt-1 font-outlier text-xl text-ink-2">{formatDecimal(cand.brier_uncalibrated, 4)}</div>
                </div>
                <div>
                  <div className="text-sm text-muted">After calibration (Platt)</div>
                  <div className="num mt-1 font-outlier text-xl text-cool">{formatDecimal(cand.brier, 4)}</div>
                </div>
                <div>
                  <div className="text-sm text-muted">Difference</div>
                  <div className="num mt-1 font-outlier text-xl text-ok">
                    {formatDecimal(cand.brier - cand.brier_uncalibrated, 4)}
                  </div>
                </div>
              </div>
            </div>
          )}
        </Panel>
      </div>
      <Panel title="Time-ordered split" description="Training always comes before validation, which comes before the test period.">
        <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
          {(["train", "validation", "test"] as const).map((k) => (
            <div key={k} className="contents">
              <dt className="text-muted">{k === "train" ? "Training" : k === "validation" ? "Validation" : "Test"}</dt>
              <dd className="num m-0 text-right font-outlier text-ink-2">
                {formatDateTime(report.windows[k].from)} to {formatDateTime(report.windows[k].to)}
              </dd>
            </div>
          ))}
        </dl>
      </Panel>
    </div>
  );
}

export function ModelsPage() {
  const queryClient = useQueryClient();
  const health = useHealth();
  const { workspace, canOperateWorkspace, hasUser } = useWorkspace();
  const defaultSource = workspace === "mine" || health.data?.mode === "live" ? "github" : "simulator";
  const [sourceParam, setSourceParam] = useUrlState("source", "");
  const source = sourceParam || defaultSource;

  const [tab, setTab] = useUrlState("tab", "summary");
  const [selected, setSelected] = useUrlState("model", "");
  const [thresholdParam, setThresholdParam] = useUrlState("threshold", "");

  const models = useModels(source);
  const workspaceQuery = useCurrentWorkspace({ enabled: workspace === "mine" && hasUser });
  const modelList = models.data ?? [];
  const defaultModel = modelList.find((m) => m.status === "active") ?? modelList[0];
  const inspected = modelList.find((m) => String(m.id) === selected) ?? defaultModel;
  const inspectedId = inspected?.id;

  const report = useReport(inspectedId, source, { enabled: Boolean(inspectedId) && tab === "evaluation" });
  const sweep = useSweepLatest({ enabled: tab === "research" });
  const ablation = useAblationLatest({ enabled: tab === "research" });
  const realdata = useRealDataLatest({ enabled: tab === "research" });

  const train = useTrain();
  const promote = usePromote();
  const runSweep = useRunSweep();
  const runAblation = useRunAblation();
  const updateThreshold = useUpdateThreshold();
  const updateWorkspaceMode = useUpdateWorkspaceMode();

  const [candidate, setCandidate] = useState<CandidateKind>("hist_gb");
  const [activeJobId, setActiveJobId] = useState<number | null>(null);
  const [activeJobKind, setActiveJobKind] = useState<"train" | "sweep" | "ablation" | null>(null);
  const job = useJob(activeJobId);

  const canOperate = canOperateWorkspace;
  const isJobRunning = job.data?.status === "queued" || job.data?.status === "running";

  useEffect(() => {
    if (!job.data) return;
    if (job.data.status === "succeeded") {
      queryClient.invalidateQueries();
      const createdModelId = job.data.result_ref?.model_id;
      if (typeof createdModelId === "number") {
        setSelected(String(createdModelId));
      }
      setActiveJobId(null);
      setActiveJobKind(null);
    } else if (job.data.status === "failed") {
      setActiveJobId(null);
      setActiveJobKind(null);
    }
  }, [job.data, queryClient, setSelected]);

  const error =
    train.error ??
    promote.error ??
    runSweep.error ??
    runAblation.error ??
    updateThreshold.error ??
    updateWorkspaceMode.error;
  const showActions = canOperate && modelList.some((m) => m.status === "candidate");

  const startTrain = (kind: CandidateKind) => {
    train.mutate(
      { candidate: kind, source, wait: false },
      {
        onSuccess: (res) => {
          if (isBackgroundJob(res)) {
            if (res.status === "succeeded") {
              const id = res.result_ref?.model_id;
              if (typeof id === "number") setSelected(String(id));
            } else {
              setActiveJobKind("train");
              setActiveJobId(res.id);
            }
          } else {
            setSelected(String(res.id));
          }
        },
      },
    );
  };

  const startSweep = () => {
    runSweep.mutate(
      { candidate, wait: false },
      {
        onSuccess: (res) => {
          if (isBackgroundJob(res) && res.status !== "succeeded") {
            setActiveJobKind("sweep");
            setActiveJobId(res.id);
          }
        },
      },
    );
  };

  const startAblation = () => {
    runAblation.mutate(
      { candidate, wait: false },
      {
        onSuccess: (res) => {
          if (isBackgroundJob(res) && res.status !== "succeeded") {
            setActiveJobKind("ablation");
            setActiveJobId(res.id);
          }
        },
      },
    );
  };

  return (
    <>
      <PageHeader
        title="Models"
        description="Inspect the active model, compare against baselines, and verify the promotion gate."
        actions={
          <SelectField
            label="Source"
            name="model-source"
            value={source}
            onChange={(e) => {
              setSourceParam(e.target.value);
              if (selected) setSelected("");
            }}
            options={[
              { value: "github", label: "GitHub Actions" },
              { value: "simulator", label: "Sandbox simulator" },
            ]}
          />
        }
      />

      {hasUser && workspace === "public" && !canOperate && (
        <p className="mb-4 text-sm text-muted">
          Viewing Public showcase (read-only). Switch to My workspace in the header to train or select models for your own repositories.
        </p>
      )}
      {error && (
        <p role="alert" aria-live="assertive" className="mb-4 text-bad">
          {error.message}
        </p>
      )}
      {job.data && (isJobRunning || job.data.status === "failed") && (
        <p
          role={job.data.status === "failed" ? "alert" : "status"}
          aria-live="polite"
          className={`mb-4 text-sm ${job.data.status === "failed" ? "text-bad" : "text-ink-2"}`}
        >
          Background {job.data.kind} job <span className="num font-outlier">#{job.data.id}</span>: {job.data.status}
          {job.data.error && ` — ${job.data.error}`}
        </p>
      )}

      {inspected && (
        <Panel
          className="mb-6"
          title={inspected.version}
          action={
            <div className="flex flex-wrap items-center gap-2">
              <ModelStatusBadge status={inspected.status} />
              {canOperate && inspected.status === "candidate" && (
                <Button
                  type="button"
                  variant="primary"
                  busy={promote.isPending}
                  onClick={() => promote.mutate(inspected.id)}
                >
                  Promote
                </Button>
              )}
            </div>
          }
        >
          <StatRow>
            <Stat
              label="PR-AUC"
              value={formatDecimal(inspected.metrics.candidate.pr_auc)}
              tone="cool"
              note={`Best baseline ${formatDecimal(Math.max(inspected.metrics.majority.pr_auc, inspected.metrics.logreg.pr_auc))}`}
            />
            <Stat
              label="Top-15% capture"
              value={
                inspected.metrics.candidate.recall_at_top_15 !== undefined &&
                inspected.metrics.candidate.recall_at_top_15 !== null
                  ? formatPercent(inspected.metrics.candidate.recall_at_top_15)
                  : inspected.metrics.candidate.recall_at_precision !== null
                    ? formatPercent(inspected.metrics.candidate.recall_at_precision)
                    : "n/a"
              }
              tone="cool"
              note={
                inspected.metrics.candidate.lift_at_top_15 !== undefined &&
                inspected.metrics.candidate.lift_at_top_15 !== null
                  ? `${formatDecimal(inspected.metrics.candidate.lift_at_top_15, 1)}x lift`
                  : inspected.metrics.candidate.recall_at_precision !== null
                    ? `at ${formatPercent(inspected.metrics.candidate.precision_target)} precision`
                    : undefined
              }
            />
            <Stat
              label="Brier score"
              value={formatDecimal(inspected.metrics.candidate.brier, 4)}
              note={`Best baseline ${formatDecimal(Math.min(inspected.metrics.majority.brier, inspected.metrics.logreg.brier), 4)}`}
            />
            <Stat
              label="Alert threshold"
              value={inspected.alert_threshold != null ? formatPercent(inspected.alert_threshold) : "Not set"}
              note={inspected.alert_threshold != null ? "Cutoff for PR and chat alerts" : undefined}
            />
          </StatRow>
          <p className="mt-4 border-t border-rule pt-3 text-sm text-ink-2">{modelVerdict(inspected)}</p>
        </Panel>
      )}

      <div className="mb-6">
        <FilterTabs
          label="Model sections"
          value={tab}
          onChange={setTab}
          options={[
            { value: "summary", label: "Summary" },
            { value: "evaluation", label: "Evaluation" },
            { value: "research", label: "Research" },
          ]}
        />
      </div>

      <div className="min-w-0 max-w-full space-y-6">
        {tab === "summary" && (
          <>
            {workspace === "mine" && hasUser && (
              <Panel
                title="Prediction model source"
                description="Choose whether live runs in your workspace use the shared platform model or a model trained on your own GitHub runs."
              >
                <DataState query={workspaceQuery} skeleton={<SkeletonRows rows={3} label="Loading workspace model settings" />}>
                  {(ws) => (
                    <WorkspaceModelSwitch
                      workspace={ws}
                      canEdit={canOperate}
                      isSwitching={updateWorkspaceMode.isPending}
                      isTraining={train.isPending || (isJobRunning && activeJobKind === "train")}
                      onSelectMode={(mode) => updateWorkspaceMode.mutate(mode)}
                      onTrainCustom={() => startTrain("hist_gb")}
                    />
                  )}
                </DataState>
              </Panel>
            )}

            <Panel title="Registry">
              <DataState
                query={models}
                skeleton={<SkeletonRows rows={3} label="Loading models" />}
                isEmpty={(d) => d.length === 0}
                empty={
                  workspace === "mine" ? (
                    (() => {
                      const wsData = workspaceQuery.data;
                      const hasEnoughRuns = Boolean(wsData && wsData.finished_github_runs >= wsData.min_custom_runs);
                      const hasEnoughFailures = Boolean(wsData && wsData.failed_github_runs >= wsData.min_custom_failures);
                      const ready = hasEnoughRuns && hasEnoughFailures;
                      const emptyBody = !wsData || !hasEnoughRuns
                        ? `Your workspace currently uses the shared platform model. Sync at least ${wsData?.min_custom_runs ?? 150} finished GitHub runs to train a custom workspace model.`
                        : !hasEnoughFailures
                          ? `Your workspace currently uses the shared platform model. ${wsData.finished_github_runs} finished runs are synced, with ${wsData.failed_github_runs} of ${wsData.min_custom_failures} failed runs needed before custom training.`
                          : "Train a custom candidate model on your workspace's finished GitHub runs.";
                      return (
                        <EmptyState
                          title="No custom workspace models yet"
                          body={emptyBody}
                          action={
                            canOperate && ready ? (
                              <Button
                                type="button"
                                variant="primary"
                                busy={train.isPending || (isJobRunning && activeJobKind === "train")}
                                onClick={() => startTrain("hist_gb")}
                              >
                                Train custom model
                              </Button>
                            ) : undefined
                          }
                        />
                      );
                    })()
                  ) : (
                    <EmptyState
                      title="No models yet"
                      body="Train a candidate. It needs at least 300 finished runs, so generate a dataset first if the Runs page is empty."
                      action={
                        canOperate ? (
                          <Button
                            type="button"
                            variant="primary"
                            busy={train.isPending || (isJobRunning && activeJobKind === "train")}
                            onClick={() => startTrain("hist_gb")}
                          >
                            Train model
                          </Button>
                        ) : undefined
                      }
                    />
                  )
                }
              >
                {(list) => (
                  <Table caption="Trained models and their gate result">
                    <thead>
                      <tr>
                        <TH>Version</TH>
                        <TH>Status</TH>
                        <TH className="text-right">PR-AUC</TH>
                        <TH className="text-right">
                          <span className="sm:hidden">Brier</span>
                          <span className="hidden sm:inline">Brier score</span>
                        </TH>
                        <TH className="hidden sm:table-cell">Trained</TH>
                        {showActions && (
                          <TH className="pr-0 sm:pr-4">
                            <span className="visually-hidden">Actions</span>
                          </TH>
                        )}
                      </tr>
                    </thead>
                    <tbody>
                      {list.map((m) => {
                        const isInspected = m.id === inspected?.id;
                        return (
                          <tr key={m.id} className={isInspected ? "bg-paper-3" : undefined}>
                            <TD>
                              <div className="flex flex-wrap items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => setSelected(String(m.id))}
                                  aria-label={`Select model ${m.version}`}
                                  aria-pressed={isInspected}
                                  className="num font-outlier text-ink underline underline-offset-4"
                                >
                                  {m.version}
                                </button>
                                {isInspected && <Badge tone="cool">Inspecting</Badge>}
                              </div>
                            </TD>
                            <TD>
                              <ModelStatusBadge status={m.status} />
                            </TD>
                            <TD className="num text-right font-outlier">{formatDecimal(m.metrics.candidate.pr_auc)}</TD>
                            <TD className="num text-right font-outlier">{formatDecimal(m.metrics.candidate.brier, 4)}</TD>
                            <TD className="hidden num font-outlier text-ink-2 sm:table-cell">{formatDateTime(m.created_at)}</TD>
                            {showActions && (
                              <TD className="pr-0 text-right sm:pr-4">
                                {m.status === "candidate" && (
                                  <Button
                                    type="button"
                                    variant="primary"
                                    busy={promote.isPending}
                                    onClick={() => promote.mutate(m.id)}
                                  >
                                    Promote
                                  </Button>
                                )}
                              </TD>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                  </Table>
                )}
              </DataState>
            </Panel>

            {inspected && (
              <div className="grid gap-6 lg:grid-cols-2">
                <Panel
                  title="Promotion gate"
                  description={inspected.gate.passed ? "The candidate cleared every check." : "The candidate was rejected."}
                >
                  <GateChecks checks={inspected.gate.checks} />
                </Panel>
                <Panel
                  title="Top risk drivers"
                  description="How much shuffling each feature hurts PR-AUC on the validation period."
                >
                  <Importances values={inspected.importances} />
                </Panel>
              </div>
            )}

            {canOperate && (
              <Panel>
                <details>
                  <summary className="cursor-pointer text-sm font-medium text-ink">
                    Train or test weak candidate
                  </summary>
                  <p className="mt-2 text-sm text-muted">
                    Train a new candidate model on {source === "github" ? "GitHub Actions" : "sandbox simulator"} runs,
                    or verify that a deliberately weak model is blocked by the gate.
                  </p>
                  <div className="mt-4 flex flex-wrap items-center gap-3">
                    <SelectField
                      label="Candidate"
                      name="candidate"
                      value={candidate}
                      onChange={(e) => setCandidate(e.target.value as CandidateKind)}
                      options={CANDIDATES}
                    />
                    <Button
                      type="button"
                      variant={showActions ? "secondary" : "primary"}
                      busy={train.isPending || (isJobRunning && activeJobKind === "train")}
                      onClick={() => startTrain(candidate)}
                    >
                      Train and run gate
                    </Button>
                  </div>
                </details>
              </Panel>
            )}
          </>
        )}

        {tab === "evaluation" && (
          modelList.length === 0 ? (
            <Panel>
              <EmptyState
                title="No evaluation report yet"
                body="Train a model on the Summary tab to inspect precision-recall curves, calibration, and alert thresholds."
              />
            </Panel>
          ) : (
            <DataState query={report} skeleton={<SkeletonRows rows={6} label="Loading evaluation report" />}>
              {(r) => (
                <EvaluationTab
                  report={r}
                  thresholdParam={thresholdParam}
                  onThresholdChange={setThresholdParam}
                  onApplyThreshold={
                    canOperate
                      ? (val) => updateThreshold.mutate({ id: r.model.id, alert_threshold: val })
                      : undefined
                  }
                  isApplyingThreshold={updateThreshold.isPending}
                />
              )}
            </DataState>
          )
        )}

        {tab === "research" && (
          <>
            <SweepPanel
              query={sweep}
              onRunSweep={canOperate ? startSweep : undefined}
              isBusy={runSweep.isPending || (isJobRunning && activeJobKind === "sweep")}
            />
            <AblationPanel
              query={ablation}
              onRunAblation={canOperate ? startAblation : undefined}
              isBusy={runAblation.isPending || (isJobRunning && activeJobKind === "ablation")}
            />
            <RealDataPanel query={realdata} canOperate={canOperate} />
          </>
        )}
      </div>
    </>
  );
}
