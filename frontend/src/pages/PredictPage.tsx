import { RiskCalculator } from "@/components/domain/RiskCalculator";
import { PageHeader } from "@/components/ui/PageHeader";
import { useAdHocPredict, useRuns } from "@/lib/hooks";

export function PredictPage() {
  const runs = useRuns({ limit: 1 });
  const predict = useAdHocPredict();

  return (
    <>
      <PageHeader
        title="Risk check"
        description="Test how the active model scores a hypothetical pull request or commit before it runs."
      />
      <RiskCalculator
        repos={runs.data?.repos ?? []}
        onPredict={(req) => predict.mutate(req)}
        result={predict.data}
        isBusy={predict.isPending}
        error={predict.error}
      />
    </>
  );
}
