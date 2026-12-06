import { useMemo } from "react";
import { useSearchParams } from "react-router-dom";

import { RiskCalculator } from "@/components/domain/RiskCalculator";
import { PageHeader } from "@/components/ui/PageHeader";
import { useAdHocPredict, useHealth, useRuns } from "@/lib/hooks";

export function PredictPage() {
  const [params] = useSearchParams();
  const health = useHealth();
  const activeSource =
    health.data?.active_model_source ?? (health.data?.mode === "live" ? "github" : "simulator");
  const runs = useRuns({ source: activeSource, limit: 20 });
  const predict = useAdHocPredict();

  const initialValues = useMemo(() => {
    const repo = params.get("repo") ?? undefined;
    const workflow = params.get("workflow") ?? undefined;
    const trigger = params.get("trigger") ?? undefined;
    const author = params.get("author") ?? undefined;
    const files = params.get("files") ?? undefined;
    const lines = params.get("lines") ?? undefined;
    const queue = params.get("queue") ?? undefined;
    const attempt = params.get("attempt") ?? undefined;
    const deps = params.get("deps");
    const ci = params.get("ci");
    const tests = params.get("tests");
    const docs = params.get("docs");
    if (
      !repo &&
      !workflow &&
      !trigger &&
      !author &&
      !files &&
      !lines &&
      !queue &&
      !attempt &&
      deps === null &&
      ci === null &&
      tests === null &&
      docs === null
    ) {
      return undefined;
    }
    return {
      repo,
      workflow,
      trigger,
      author,
      files,
      lines,
      queue,
      attempt,
      deps: deps === "1" ? true : deps === "0" ? false : undefined,
      ci: ci === "1" ? true : ci === "0" ? false : undefined,
      tests: tests === "1" ? true : tests === "0" ? false : undefined,
      docs: docs === "1" ? true : docs === "0" ? false : undefined,
    };
  }, [params]);

  return (
    <>
      <PageHeader
        title="Risk check"
        description="Test how the active model scores a hypothetical pull request or commit before it runs."
      />
      <RiskCalculator
        repos={runs.data?.repos ?? []}
        source={activeSource}
        recentRuns={runs.data?.items ?? []}
        initialValues={initialValues}
        alertThreshold={health.data?.active_model_threshold ?? null}
        onPredict={(req) =>
          predict.mutate({
            body: req,
            source: health.data?.active_model_source ?? undefined,
          })
        }
        result={predict.data}
        isBusy={predict.isPending}
        error={predict.error}
      />
    </>
  );
}
