import { useEffect, useState } from "react";
import { ArrowClockwise, CaretDown, CaretRight, CheckCircle, Play, Warning } from "../icons";
import { cn } from "../lib/cn";
import type { SilanTone } from "../lib/types";
import { Badge } from "../primitives/Badge";
import { Button } from "../primitives/Button";
import { Input } from "../primitives/Input";

export type PlanRunStatus =
  | "draft"
  | "running"
  | "replanning"
  | "paused_epoch_flip"
  | "hysteresis_blocked"
  | "completed"
  | "abandoned";

export type PlanStepStatus =
  | "pending"
  | "ready"
  | "running"
  | "verified"
  | "invalidated"
  | "superseded"
  | "failed"
  | "skipped";

export type PlanAssumptionStatus = "assumed" | "verified" | "falsified" | "superseded";

export type PlanRunSummary = {
  id: string;
  goal: string;
  status: PlanRunStatus;
  replanCount: number;
  maxReplans: number;
};

export type PlanStepItem = {
  id: string;
  title: string;
  status: PlanStepStatus;
  actionKind?: string;
};

export type PlanEdgeItem = {
  fromStepId: string;
  toStepId: string;
  edgeKind?: "causal" | "data";
};

export type PlanAssumptionItem = {
  id: string;
  statement: string;
  status: PlanAssumptionStatus;
  falsifiedReason?: string | null;
};

export type PlanBundleData = {
  run: PlanRunSummary;
  steps: readonly PlanStepItem[];
  assumptions: readonly PlanAssumptionItem[];
  edges?: readonly PlanEdgeItem[];
};

const STEP_STATUS_COPY: Record<PlanStepStatus, { label: string; dot: string; tone: SilanTone }> = {
  pending: { label: "待执行", dot: "bg-line-strong", tone: "neutral" },
  ready: { label: "就绪", dot: "bg-accent", tone: "accent" },
  running: { label: "进行中", dot: "bg-accent", tone: "accent" },
  verified: { label: "已验证", dot: "bg-green", tone: "green" },
  invalidated: { label: "已失效", dot: "bg-amber", tone: "amber" },
  superseded: { label: "已替换", dot: "bg-line-strong", tone: "neutral" },
  failed: { label: "失败", dot: "bg-red", tone: "red" },
  skipped: { label: "已跳过", dot: "bg-line-strong", tone: "neutral" },
};

const RUN_STATUS_LABEL: Record<PlanRunStatus, string> = {
  draft: "草稿",
  running: "进行中",
  replanning: "待局部重规划",
  paused_epoch_flip: "权限变更已暂停",
  hysteresis_blocked: "等待人工确认",
  completed: "已完成",
  abandoned: "已中止",
};

const ASSUMPTION_LABEL: Record<PlanAssumptionStatus, { label: string; tone: SilanTone }> = {
  assumed: { label: "有效前提", tone: "neutral" },
  verified: { label: "已核实", tone: "green" },
  falsified: { label: "已证伪", tone: "amber" },
  superseded: { label: "已替换", tone: "neutral" },
};

export type PlanStepsViewProps = {
  hasSpace?: boolean;
  plans?: readonly PlanRunSummary[];
  selectedRunId?: string | null;
  onSelectRun?: (runId: string) => void;
  bundle: PlanBundleData | null;
  loadingPlans?: boolean;
  plansError?: string | null;
  loadingBundle?: boolean;
  bundleError?: string | null;
  busyKey?: string | null;
  onRetryPlans?: () => Promise<void> | void;
  onRefreshBundle?: (runId: string) => Promise<void> | void;
  onDeferNotice?: () => void;
  onReground?: (runId: string, opts: { confirmCompensatingAction?: boolean }) => Promise<void> | void;
  onReplan?: (runId: string, opts: { title: string; replacesStepId?: string }) => Promise<void> | void;
  onDispatchStep?: (runId: string, step: PlanStepItem) => Promise<void> | void;
  onVerifyStep?: (runId: string, step: PlanStepItem) => Promise<void> | void;
  onFalsifyAssumption?: (
    runId: string,
    assumption: PlanAssumptionItem,
    reason: string,
  ) => Promise<void> | void;
  defaultAssumptionsOpen?: boolean;
  className?: string;
};

/**
 * Pure Props-only multi-step plan & assumption tree panel.
 * Preserves recovery banner (including hysteresis gate & falsified assumptions),
 * local replan toggle, step dispatch/verify controls, and collapsible assumption tree.
 */
export function PlanStepsView({
  hasSpace = true,
  plans = [],
  selectedRunId = null,
  onSelectRun,
  bundle,
  loadingPlans = false,
  plansError = null,
  loadingBundle = false,
  bundleError = null,
  busyKey = null,
  onRetryPlans,
  onRefreshBundle,
  onDeferNotice,
  onReground,
  onReplan,
  onDispatchStep,
  onVerifyStep,
  onFalsifyAssumption,
  defaultAssumptionsOpen = true,
  className,
}: PlanStepsViewProps) {
  const [assumptionsOpen, setAssumptionsOpen] = useState(defaultAssumptionsOpen);
  const [falsifyingId, setFalsifyingId] = useState<string | null>(null);
  const [falsifyReason, setFalsifyReason] = useState("");
  const [replanOpen, setReplanOpen] = useState(false);
  const [replanTitle, setReplanTitle] = useState("");
  const [deferredNotice, setDeferredNotice] = useState(false);
  const [localBusyKey, setLocalBusyKey] = useState<string | null>(null);

  useEffect(() => {
    setDeferredNotice(false);
    setReplanOpen(false);
    setReplanTitle("");
    setFalsifyingId(null);
    setFalsifyReason("");
  }, [bundle?.run.id]);

  const effectiveBusy = busyKey ?? localBusyKey;

  const runLocalAction = async (key: string, fn: () => Promise<void> | void) => {
    if (effectiveBusy !== null) return;
    setLocalBusyKey(key);
    try {
      await fn();
    } finally {
      setLocalBusyKey(null);
    }
  };

  if (!hasSpace) {
    return (
      <div className={cn("px-4 py-6 text-meta text-ink-3", className)}>
        进入某个空间后，可按需查看多步计划与前提假设树。
      </div>
    );
  }
  if (loadingPlans) {
    return (
      <div className={cn("px-4 py-6 text-meta text-ink-3", className)}>正在加载空间计划…</div>
    );
  }
  if (plansError) {
    return (
      <div className={cn("px-4 py-5", className)}>
        <p className="text-meta text-red">无法读取计划列表：{plansError}</p>
        {onRetryPlans && (
          <Button
            size="xs"
            variant="secondary"
            className="mt-2"
            onClick={() => void onRetryPlans()}
          >
            <ArrowClockwise size={12} />
            重试
          </Button>
        )}
      </div>
    );
  }
  if (plans.length === 0 && !bundle && !loadingBundle && !bundleError) {
    return (
      <div className={cn("px-4 py-6 text-meta text-ink-3", className)}>
        当前空间暂无多步执行计划。
      </div>
    );
  }

  const effectiveRunId = selectedRunId ?? bundle?.run.id ?? plans[0]?.id ?? null;
  const falsifiedList = (bundle?.assumptions ?? []).filter((a) => a.status === "falsified");
  const invalidatedSteps = (bundle?.steps ?? []).filter((s) => s.status === "invalidated");
  const isHysteresisBlocked = bundle?.run.status === "hysteresis_blocked";
  const needsRecovery =
    falsifiedList.length > 0 ||
    bundle?.run.status === "replanning" ||
    bundle?.run.status === "paused_epoch_flip" ||
    isHysteresisBlocked;

  const stepStatusById = new Map((bundle?.steps ?? []).map((s) => [s.id, s.status]));
  const runCanDispatch =
    bundle?.run.status === "draft" ||
    bundle?.run.status === "running" ||
    bundle?.run.status === "replanning";

  const canDispatchStep = (stepId: string, status: PlanStepStatus): boolean => {
    if (!runCanDispatch) return false;
    if (status === "ready") return true;
    if (status !== "pending") return false;
    const deps = (bundle?.edges ?? []).filter((e) => e.toStepId === stepId);
    return deps.every((e) => {
      const ps = stepStatusById.get(e.fromStepId);
      return ps === "verified" || ps === "superseded" || ps === "skipped";
    });
  };

  return (
    <div className={cn("flex flex-col divide-y divide-line-soft", className)}>
      {plans.length > 1 && (
        <div className="flex items-center gap-1 overflow-x-auto px-4 py-2.5 [scrollbar-width:none]">
          {plans.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => onSelectRun?.(p.id)}
              className={cn(
                "h-6.5 max-w-44 shrink-0 truncate rounded-control px-2 text-meta transition-colors",
                p.id === effectiveRunId
                  ? "bg-hover-2 font-medium text-ink"
                  : "text-ink-3 hover:bg-hover hover:text-ink",
              )}
            >
              {p.goal}
            </button>
          ))}
        </div>
      )}

      {loadingBundle && !bundle ? (
        <div className="px-4 py-5 text-meta text-ink-3">正在读取步骤与假设…</div>
      ) : bundleError ? (
        <div className="px-4 py-5 text-meta text-red">{bundleError}</div>
      ) : bundle ? (
        <>
          <section className="px-4 py-3.5">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0 flex-1">
                <div className="text-ui font-medium text-ink">{bundle.run.goal}</div>
                <div className="mt-1 flex flex-wrap items-center gap-2 text-micro text-ink-4">
                  <Badge
                    tone={
                      bundle.run.status === "completed"
                        ? "green"
                        : needsRecovery
                          ? "amber"
                          : "accent"
                    }
                  >
                    {RUN_STATUS_LABEL[bundle.run.status]}
                  </Badge>
                  <span>
                    已重规划 {bundle.run.replanCount} / {bundle.run.maxReplans}
                  </span>
                </div>
              </div>
              {onRefreshBundle && (
                <Button
                  size="xs"
                  variant="quiet"
                  onClick={() => void onRefreshBundle(bundle.run.id)}
                  aria-label="刷新计划"
                >
                  <ArrowClockwise size={12} />
                </Button>
              )}
            </div>

            {needsRecovery && (
              <div className="mt-3 border-l-2 border-amber bg-canvas px-3 py-2.5 text-meta text-ink-2">
                <div className="flex items-center gap-1.5 font-medium text-ink">
                  <Warning size={13} className="text-amber" />
                  <span>
                    {isHysteresisBlocked
                      ? "已触发防震荡人工确认门禁"
                      : falsifiedList.length > 0
                        ? "前提假设已被证伪"
                        : "计划运行前提已变化"}
                  </span>
                </div>
                <p className="mt-1 leading-relaxed text-ink-3">
                  {isHysteresisBlocked
                    ? "该计划涉及补偿性或多次重规划动作，需你明确确认后才可重新校准恢复。"
                    : deferredNotice
                      ? "关联的外发确认已保持暂缓，你可以决定是否局部重规划或重新校准权限。"
                      : "建议先暂缓关联外部确认，或对受影响步骤执行局部重规划。"}
                </p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  <Button
                    size="xs"
                    variant="secondary"
                    onClick={() => {
                      setDeferredNotice(true);
                      onDeferNotice?.();
                    }}
                  >
                    暂缓确认
                  </Button>
                  {onReplan && (
                    <Button
                      size="xs"
                      variant="primary"
                      onClick={() => setReplanOpen((v) => !v)}
                    >
                      局部重规划
                    </Button>
                  )}
                  {onReground && (
                    <Button
                      size="xs"
                      variant={isHysteresisBlocked ? "secondary" : "quiet"}
                      disabled={effectiveBusy !== null}
                      onClick={() =>
                        void runLocalAction("reground", () =>
                          onReground(bundle.run.id, {
                            confirmCompensatingAction: isHysteresisBlocked ? true : undefined,
                          }),
                        )
                      }
                    >
                      {isHysteresisBlocked ? "确认补偿动作并校准" : "重新校准"}
                    </Button>
                  )}
                </div>

                {replanOpen && onReplan && (
                  <div className="mt-2.5 flex flex-col gap-2 border-t border-line-soft pt-2.5">
                    <Input
                      uiSize="xs"
                      tone="surface"
                      placeholder="输入替换步骤标题（例如：改用备选车次并重新核对）"
                      value={replanTitle}
                      onChange={(e) => setReplanTitle(e.target.value)}
                    />
                    <div className="flex items-center gap-1.5">
                      <Button
                        size="xs"
                        variant="primary"
                        disabled={!replanTitle.trim() || effectiveBusy !== null}
                        onClick={() =>
                          void runLocalAction("replan", async () => {
                            await onReplan(bundle.run.id, {
                              title: replanTitle.trim(),
                              replacesStepId: invalidatedSteps[0]?.id,
                            });
                            setReplanTitle("");
                            setReplanOpen(false);
                          })
                        }
                      >
                        提交重规划
                      </Button>
                      <Button size="xs" variant="quiet" onClick={() => setReplanOpen(false)}>
                        取消
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}

            <ol className="mt-3.5 flex flex-col gap-2.5 border-l border-line-strong pl-3">
              {bundle.steps.map((step) => {
                const st = STEP_STATUS_COPY[step.status];
                return (
                  <li key={step.id} className="flex flex-col gap-1">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", st.dot)} />
                        <span
                          className={cn(
                            "text-ui break-words",
                            step.status === "verified" ? "text-ink-3" : "text-ink",
                          )}
                        >
                          {step.title}
                        </span>
                      </div>
                      <Badge tone={st.tone}>{st.label}</Badge>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 pl-3.5 text-micro text-ink-4">
                      {onDispatchStep && canDispatchStep(step.id, step.status) && (
                        <button
                          type="button"
                          disabled={effectiveBusy !== null}
                          onClick={() =>
                            void runLocalAction(`dispatch:${step.id}`, () =>
                              onDispatchStep(bundle.run.id, step),
                            )
                          }
                          className="inline-flex items-center gap-1 text-accent-ink hover:underline disabled:opacity-40"
                        >
                          <Play size={11} /> 派发执行
                        </button>
                      )}
                      {onVerifyStep && step.status === "running" && (
                        <button
                          type="button"
                          disabled={effectiveBusy !== null}
                          onClick={() =>
                            void runLocalAction(`verify:${step.id}`, () =>
                              onVerifyStep(bundle.run.id, step),
                            )
                          }
                          className="inline-flex items-center gap-1 text-green hover:underline disabled:opacity-40"
                        >
                          <CheckCircle size={11} /> 标记已验证
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
          </section>

          <section className="px-4 py-3.5">
            <button
              type="button"
              onClick={() => setAssumptionsOpen((v) => !v)}
              aria-expanded={assumptionsOpen}
              className="flex w-full items-center justify-between text-meta font-medium text-ink-3 hover:text-ink"
            >
              <span className="inline-flex items-center gap-1.5">
                {assumptionsOpen ? <CaretDown size={12} /> : <CaretRight size={12} />}
                <span>前提假设树 ({bundle.assumptions.length})</span>
              </span>
            </button>

            {assumptionsOpen && (
              <div className="mt-2.5 divide-y divide-line-soft">
                {bundle.assumptions.length === 0 ? (
                  <p className="text-meta text-ink-3">该计划未声明额外前提假设。</p>
                ) : (
                  bundle.assumptions.map((a) => {
                    const meta = ASSUMPTION_LABEL[a.status];
                    const isEditing = falsifyingId === a.id;
                    return (
                      <div key={a.id} className="py-2.5 first:pt-0">
                        <div className="flex items-center justify-between gap-2">
                          <Badge tone={meta.tone}>{meta.label}</Badge>
                          {onFalsifyAssumption &&
                            a.status !== "falsified" &&
                            a.status !== "superseded" && (
                              <button
                                type="button"
                                onClick={() => {
                                  setFalsifyingId(isEditing ? null : a.id);
                                  setFalsifyReason("");
                                }}
                                className="text-micro text-ink-3 hover:text-amber"
                              >
                                {isEditing ? "收起" : "证伪此前提"}
                              </button>
                            )}
                        </div>
                        <p className="mt-1 break-words text-meta text-ink-2">{a.statement}</p>
                        {a.falsifiedReason && (
                          <p className="mt-1 text-micro text-amber">证伪说明：{a.falsifiedReason}</p>
                        )}
                        {isEditing && onFalsifyAssumption && (
                          <div className="mt-2 flex flex-col gap-1.5">
                            <Input
                              uiSize="xs"
                              tone="surface"
                              placeholder="填写证伪依据（例如：最新时刻表已取消该班次）"
                              value={falsifyReason}
                              onChange={(e) => setFalsifyReason(e.target.value)}
                            />
                            <div className="flex items-center gap-1.5">
                              <Button
                                size="xs"
                                variant="primary"
                                disabled={effectiveBusy !== null}
                                onClick={() =>
                                  void runLocalAction(`falsify:${a.id}`, async () => {
                                    await onFalsifyAssumption(
                                      bundle.run.id,
                                      a,
                                      falsifyReason.trim() || "新证据与该前提不符",
                                    );
                                    setFalsifyingId(null);
                                    setFalsifyReason("");
                                  })
                                }
                              >
                                确认证伪
                              </Button>
                              <Button size="xs" variant="quiet" onClick={() => setFalsifyingId(null)}>
                                取消
                              </Button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </section>
        </>
      ) : null}
    </div>
  );
}
