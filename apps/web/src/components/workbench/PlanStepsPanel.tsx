import { useCallback, useEffect, useState } from "react";
import { PlanStepsView } from "@silan/ui/workspace";
import {
  dispatchPlanStep,
  falsifyPlanAssumption,
  getPlanRun,
  regroundPlanRun,
  replanRun,
  verifyPlanStep,
} from "@/api/executionApi";
import { useSpacePlansQuery } from "@/hooks/useV04DomainQueries";
import type { PlanRunBundle } from "@/lib/v04Contracts";

/** Connected React Query + `executionApi` container wrapping `@silan/ui/workspace` `PlanStepsView`. */
export function PlanStepsPanel({ spaceId, onNotify }: { spaceId: string | null; onNotify: (msg: string) => void }) {
  const plansQuery = useSpacePlansQuery(spaceId, { enabled: Boolean(spaceId) });
  const plans = plansQuery.data ?? [];

  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const effectiveRunId = selectedRunId && plans.some((p) => p.id === selectedRunId) ? selectedRunId : (plans[0]?.id ?? null);

  const [bundle, setBundle] = useState<PlanRunBundle | null>(null);
  const [loading, setLoading] = useState(false);
  const [bundleErr, setBundleErr] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const loadBundle = useCallback(async (runId: string) => {
    setLoading(true);
    setBundleErr(null);
    try {
      setBundle(await getPlanRun(runId));
    } catch (err) {
      setBundleErr(err instanceof Error ? err.message : "读取计划详情失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!effectiveRunId) {
      setBundle(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setBundleErr(null);
    void getPlanRun(effectiveRunId)
      .then((res) => { if (!cancelled) setBundle(res); })
      .catch((err) => { if (!cancelled) setBundleErr(err instanceof Error ? err.message : "读取计划详情失败"); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [effectiveRunId]);

  const runAction = async (key: string, fn: () => Promise<void>) => {
    if (busyKey) return;
    setBusyKey(key);
    try {
      await fn();
      if (effectiveRunId) await loadBundle(effectiveRunId);
      await plansQuery.refetch();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "计划操作失败");
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <PlanStepsView
      hasSpace={Boolean(spaceId)}
      plans={plans}
      selectedRunId={effectiveRunId}
      onSelectRun={setSelectedRunId}
      bundle={bundle}
      loadingPlans={plansQuery.isPending}
      plansError={plansQuery.isError ? (plansQuery.error instanceof Error ? plansQuery.error.message : "连接异常") : null}
      loadingBundle={loading}
      bundleError={bundleErr}
      busyKey={busyKey}
      onRetryPlans={async () => { await plansQuery.refetch(); }}
      onRefreshBundle={loadBundle}
      onDeferNotice={() => onNotify("已保持关联外部确认暂缓")}
      onReground={(runId, opts) =>
        runAction("reground", async () => {
          const isHysteresisBlocked = opts.confirmCompensatingAction === true || bundle?.run.status === "hysteresis_blocked";
          await regroundPlanRun(runId, {
            reason: isHysteresisBlocked ? "人工确认补偿动作后重新校准" : "人工确认后重新校准",
            ...(isHysteresisBlocked ? { confirmCompensatingAction: true } : {}),
          });
          onNotify("已完成权限校准并刷新计划状态");
        })
      }
      onReplan={(runId, opts) =>
        runAction("replan", async () => {
          await replanRun(runId, {
            replacementSteps: [{ id: `step-${Date.now()}`, replacesStepId: opts.replacesStepId, title: opts.title, actionKind: "draft" }],
          });
          onNotify("已完成局部重规划");
        })
      }
      onDispatchStep={(runId, step) =>
        runAction(`dispatch:${step.id}`, async () => {
          await dispatchPlanStep(runId, step.id, {});
          onNotify(`已派发步骤「${step.title}」`);
        })
      }
      onVerifyStep={(runId, step) =>
        runAction(`verify:${step.id}`, async () => {
          await verifyPlanStep(runId, step.id, {});
          onNotify(`已验证步骤「${step.title}」`);
        })
      }
      onFalsifyAssumption={(runId, assumption, reason) =>
        runAction(`falsify:${assumption.id}`, async () => {
          await falsifyPlanAssumption(runId, assumption.id, { reason });
          onNotify("已证伪该前提，受影响步骤与关联确认已暂停");
        })
      }
    />
  );
}
