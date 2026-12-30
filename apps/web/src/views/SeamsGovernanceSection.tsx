import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  SeamsActiveRevision, SeamsConflictItem, SeamsRevisionHealthStatus,
  SeamsRevisionHealthVerdict, SeamsRevisionRetirementStatus, SeamsRevisionTelemetry,
} from "@silan/contracts";
import {
  Badge, Button, EmptyState, ErrorBanner, Icon, Switch, toast,
  type BadgeTone,
} from "@silan/ui/components";
import {
  automationApi, type ReconcileSeamsAgingResponse, type SeamsGovernanceReportResponse,
} from "../transport/automation-api.ts";

export interface SeamsGovernanceSectionProps {
  readonly spaceId: string;
  readonly onChanged?: () => void | Promise<void>;
  readonly onToast?: (msg: string) => void;
}

const HEALTH_META: Readonly<Record<SeamsRevisionHealthStatus, { label: string; tone: BadgeTone }>> = {
  healthy: { label: "健康", tone: "success" },
  watch: { label: "观察中", tone: "confirm" },
  protected_anchor: { label: "主权钉选锚点", tone: "accent" },
  retire_stale: { label: "建议退役：长期未触发", tone: "confirm" },
  retire_user_overridden: { label: "建议退役：高频人工覆盖", tone: "danger" },
  retire_low_roi: { label: "建议退役：Token-ROI 偏低", tone: "danger" },
};

const ADVISORY_LABEL: Readonly<Record<SeamsRevisionRetirementStatus, string>> = {
  retire_stale: "长期未触发",
  retire_user_overridden: "高频人工覆盖",
  retire_low_roi: "Token-ROI 偏低",
};

const CONFLICT_META: Readonly<Record<SeamsConflictItem["severity"], { label: string; tone: BadgeTone }>> = {
  hard_conflict: { label: "硬冲突", tone: "danger" },
  budget_bloat: { label: "预算膨胀", tone: "danger" },
  scope_overlap: { label: "范围重叠", tone: "confirm" },
};

const RESOLUTION_LABEL: Readonly<Record<SeamsConflictItem["suggestedResolution"], string>> = {
  supersede: "建议声明替代 (supersede)",
  narrow_scope: "建议收窄复用范围",
  reject: "建议拒绝或精简规则",
};

function formatPercent(ratio: number): string {
  return `${(ratio * 100).toFixed(1)}%`;
}

function formatTokenDelta(delta: number): string {
  const rounded = Math.round(delta);
  return rounded >= 0 ? `+${rounded}` : `${rounded}`;
}

export function SeamsGovernanceSection({ spaceId, onChanged, onToast }: SeamsGovernanceSectionProps) {
  const [report, setReport] = useState<SeamsGovernanceReportResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pinningKey, setPinningKey] = useState<string | null>(null);
  const [agingBusy, setAgingBusy] = useState(false);
  const [confirmingExecuteAging, setConfirmingExecuteAging] = useState(false);
  const [lastAgingOutcome, setLastAgingOutcome] = useState<ReconcileSeamsAgingResponse | null>(null);
  const [restoringKey, setRestoringKey] = useState<string | null>(null);

  const notify = useCallback((msg: string) => {
    if (onToast) onToast(msg);
    else toast(msg);
  }, [onToast]);

  const loadGovernance = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await automationApi.getSeamsGovernance(spaceId);
      setReport(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载 SEAMS P3 长期治理报告失败");
    } finally {
      setLoading(false);
    }
  }, [spaceId]);

  useEffect(() => {
    setLastAgingOutcome(null);
    setConfirmingExecuteAging(false);
    void loadGovernance();
  }, [loadGovernance]);

  const telemetryByKey = useMemo(() => {
    const map = new Map<string, SeamsRevisionTelemetry>();
    for (const item of report?.telemetry ?? []) {
      map.set(`${item.targetId}@${item.revision}`, item);
    }
    return map;
  }, [report]);

  const verdictByKey = useMemo(() => {
    const map = new Map<string, SeamsRevisionHealthVerdict>();
    for (const item of report?.healthVerdicts ?? []) {
      map.set(`${item.targetId}@${item.revision}`, item);
    }
    return map;
  }, [report]);

  const handleTogglePin = async (rev: SeamsActiveRevision, pinned: boolean) => {
    const key = `${rev.targetId}@${rev.revision}`;
    setPinningKey(key);
    setError(null);
    try {
      const res = await automationApi.pinSeamsRevision(spaceId, rev.targetId, {
        pinned,
        revision: rev.revision,
      });
      await loadGovernance();
      await onChanged?.();
      notify(res.pinnedByHuman ? `已将 ${rev.targetId} r${rev.revision} 钉选为主权保护锚点` : `已解除 ${rev.targetId} r${rev.revision} 的主权钉选`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "更新主权钉选状态失败");
    } finally {
      setPinningKey(null);
    }
  };

  const handleReconcileAging = async (dryRun: boolean) => {
    setAgingBusy(true);
    setError(null);
    try {
      const outcome = await automationApi.reconcileSeamsAging(spaceId, { dryRun });
      setLastAgingOutcome(outcome);
      if (!dryRun) {
        setConfirmingExecuteAging(false);
        await loadGovernance();
        await onChanged?.();
        notify(
          outcome.retiredRevisions.length > 0
            ? `老化清理完成：已退役 ${outcome.retiredRevisions.length} 项修订并解锁 ${outcome.unlockedStates.length} 个目标`
            : "老化体检完成：当前无须退役的未钉选修订",
        );
      } else {
        const candidates = outcome.verdicts.filter((v) => v.shouldRetire && !v.pinnedByHuman);
        notify(`老化预演完成：识别 ${candidates.length} 项可退役候选修订（未写入变更）`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : dryRun ? "预演老化评估失败" : "执行老化清理失败");
    } finally {
      setAgingBusy(false);
    }
  };

  const handleRestoreRetired = async (rev: SeamsActiveRevision) => {
    const key = `${rev.targetId}@${rev.revision}`;
    setRestoringKey(key);
    setError(null);
    try {
      const res = await automationApi.restoreRetiredSeamsRevision(spaceId, rev.targetId, {
        revision: rev.revision,
        resetOverrideCounters: true,
      });
      await loadGovernance();
      await onChanged?.();
      notify(`已恢复 ${res.revision.targetId} r${res.revision.revision} 并重置老化观察窗口`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "恢复已退役修订失败");
    } finally {
      setRestoringKey(null);
    }
  };

  const budget = report?.budget ?? null;
  const conflictMatrix = report?.conflictMatrix ?? null;
  const activeRevisions = report?.activeRevisions ?? [];
  const retiredRevisions = report?.retiredRevisions ?? [];
  const verdicts = report?.healthVerdicts ?? [];
  const pinnedCount = verdicts.filter((v) => v.pinnedByHuman).length;
  const retireCandidatesCount = verdicts.filter((v) => v.shouldRetire && !v.pinnedByHuman).length;

  const budgetStatus = !budget
    ? { label: "等待读取", tone: "neutral" as BadgeTone, barClass: "bg-accent" }
    : budget.totalActiveChars > budget.maxActiveCharsCeiling || conflictMatrix?.blocking
      ? { label: "超出上限或存在阻塞冲突", tone: "danger" as BadgeTone, barClass: "bg-danger" }
      : budget.utilizationRatio >= 0.8
        ? { label: "接近容量阈值", tone: "confirm" as BadgeTone, barClass: "bg-confirm-dot" }
        : { label: "容量健康", tone: "success" as BadgeTone, barClass: "bg-accent" };

  const utilizationPct = budget ? Math.min(100, Math.max(0, Math.round(budget.utilizationRatio * 100))) : 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h3 className="text-ui font-semibold text-ink">长期治理与容量看板 (P3)</h3>
          <p className="text-caption text-ink-muted">
            实时监控活跃软层预算、跨修订冲突矩阵、采纳/覆盖/Token-ROI 遥测，并管理人工主权钉选、老化清理与退役恢复。
          </p>
        </div>
        <Button variant="secondary" size="sm" disabled={loading} onClick={() => void loadGovernance()}>
          <Icon name="refresh" size="sm" />
          刷新治理状态
        </Button>
      </div>

      {error ? (
        <ErrorBanner message={error} onRetry={() => void loadGovernance()} onDismiss={() => setError(null)} />
      ) : null}

      {loading && !report ? (
        <p className="text-caption text-ink-muted">正在加载 P3 长期治理报告...</p>
      ) : !report || !budget || !conflictMatrix ? (
        <EmptyState
          compact
          icon="shield"
          title="尚未获取治理快照"
          description="点击「刷新治理状态」以读取当前空间的软层容量、冲突矩阵与修订健康遥测。"
        />
      ) : (
        <div className="space-y-6">
          {/* 1. 活跃软层容量与预算 */}
          <div className="rounded-control bg-recessed p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <h4 className="text-ui font-semibold text-ink">活跃软层容量与预算</h4>
                <Badge tone={budgetStatus.tone} size="xs" dot>{budgetStatus.label}</Badge>
              </div>
              <span className="font-mono tabular-nums text-caption text-ink">
                {budget.totalActiveChars.toLocaleString()} / {budget.maxActiveCharsCeiling.toLocaleString()} 字符 ({formatPercent(budget.utilizationRatio)})
              </span>
            </div>

            <div
              role="progressbar"
              aria-label="活跃软层字符预算占用"
              aria-valuemin={0}
              aria-valuemax={budget.maxActiveCharsCeiling}
              aria-valuenow={budget.totalActiveChars}
              className="h-2 w-full rounded-pill bg-surface overflow-hidden"
            >
              <div className={`h-full rounded-pill ${budgetStatus.barClass}`} style={{ width: `${utilizationPct}%` }} />
            </div>

            <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums">
              <Badge tone="neutral" size="xs">估算注入 ~{budget.estimatedActiveTokens.toLocaleString()} tokens</Badge>
              <Badge tone="accent" size="xs">活跃修订 {activeRevisions.length}</Badge>
              <Badge tone="neutral" size="xs" icon="pin">主权钉选 {pinnedCount}</Badge>
              <Badge tone={retireCandidatesCount > 0 ? "confirm" : "neutral"} size="xs">建议退役 {retireCandidatesCount}</Badge>
              <Badge tone="neutral" size="xs">已退役 {retiredRevisions.length}</Badge>
            </div>
          </div>

          {/* 2. 跨修订冲突矩阵 */}
          <div className="space-y-3 border-t border-hairline pt-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-ui font-semibold text-ink">跨修订冲突矩阵</h4>
              <Badge
                tone={conflictMatrix.conflicts.length === 0 ? "success" : conflictMatrix.blocking ? "danger" : "confirm"}
                size="xs"
                dot
              >
                {conflictMatrix.conflicts.length === 0
                  ? "零冲突"
                  : conflictMatrix.blocking
                    ? `阻塞冲突 ${conflictMatrix.conflicts.length} 项`
                    : `范围重叠 ${conflictMatrix.conflicts.length} 项`}
              </Badge>
            </div>

            {conflictMatrix.conflicts.length === 0 ? (
              <EmptyState
                compact
                icon="checkCircle"
                title="未检测到跨修订冲突"
                description="当前活跃软框架修订之间不存在硬性互斥、作用域重叠或预算膨胀问题。"
              />
            ) : (
              <div className="divide-y divide-hairline border-t border-b border-hairline">
                {conflictMatrix.conflicts.map((item, idx) => {
                  const meta = CONFLICT_META[item.severity];
                  return (
                    <div
                      key={`${item.candidateTargetId}-${item.conflictingTargetId ?? "budget"}-${idx}`}
                      className="py-3 space-y-2"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone={meta.tone} size="xs" dot>{meta.label}</Badge>
                        <span className="font-mono text-caption font-semibold text-ink">{item.candidateTargetId}</span>
                        {item.conflictingTargetId ? (
                          <>
                            <span className="text-micro text-ink-muted">↔</span>
                            <span className="font-mono text-caption font-semibold text-ink">
                              {item.conflictingTargetId}
                              {item.conflictingRevision !== null ? ` r${item.conflictingRevision}` : ""}
                            </span>
                          </>
                        ) : null}
                        <Badge tone="neutral" size="xs">{RESOLUTION_LABEL[item.suggestedResolution]}</Badge>
                      </div>
                      <p className="text-caption text-ink-secondary">{item.reason}</p>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* 3. 修订遥测与主权钉选 */}
          <div className="space-y-3 border-t border-hairline pt-6">
            <div className="space-y-1">
              <h4 className="text-ui font-semibold text-ink">修订遥测与主权钉选</h4>
              <p className="text-caption text-ink-muted">
                人工钉选为保护锚点后，该修订免受自动老化退役与静默替代，直至主动解除钉选。
              </p>
            </div>

            {activeRevisions.length === 0 ? (
              <EmptyState
                compact
                icon="sliders"
                title="暂无活跃修订遥测"
                description="晋升软框架提案后，此处将实时展示采纳轮次、人工覆盖率与 Token-ROI 评估。"
              />
            ) : (
              <div className="divide-y divide-hairline border-t border-b border-hairline">
                {activeRevisions.map((rev) => {
                  const key = `${rev.targetId}@${rev.revision}`;
                  const verdict = verdictByKey.get(key);
                  const telem = telemetryByKey.get(key);
                  const isPinned = verdict?.pinnedByHuman ?? telem?.pinnedByHuman ?? false;
                  const healthMeta = verdict ? HEALTH_META[verdict.status] : HEALTH_META.healthy;
                  const appliedTurns = verdict?.appliedTurns ?? telem?.appliedTurns ?? 0;
                  const unappliedStreak = verdict?.consecutiveUnappliedTurns ?? telem?.consecutiveUnappliedTurns ?? 0;
                  const positiveCount = verdict?.positiveOutcomeCount ?? telem?.positiveOutcomeCount ?? 0;
                  const overrideCount = verdict?.userOverrideCount ?? telem?.userOverrideCount ?? 0;
                  const overrideStreak = verdict?.consecutiveOverrideCount ?? telem?.consecutiveOverrideCount ?? 0;
                  const overrideRatio = verdict?.overrideRatio ?? (appliedTurns > 0 ? overrideCount / appliedTurns : 0);
                  const avgTokens = verdict?.avgTotalTokensPerTurn ?? 0;
                  const tokenDelta = verdict?.avgTokenDeltaPerTurn ?? 0;

                  return (
                    <div key={rev.id} className="flex flex-wrap items-start justify-between gap-4 py-3">
                      <div className="min-w-0 flex-1 space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-ui font-semibold text-ink">{rev.targetId}</span>
                          <Badge tone="accent" size="xs">r{rev.revision}</Badge>
                          <Badge tone={healthMeta.tone} size="xs" dot={!isPinned} icon={isPinned ? "pin" : undefined}>
                            {healthMeta.label}
                          </Badge>
                          {isPinned && verdict?.advisoryRetirementStatus ? (
                            <Badge tone="confirm" size="xs">
                              已保护（建议参考：{ADVISORY_LABEL[verdict.advisoryRetirementStatus]}）
                            </Badge>
                          ) : null}
                        </div>

                        <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums text-micro">
                          <Badge tone="neutral" size="xs">采纳 {appliedTurns} 轮（正向 {positiveCount} · 连续未触发 {unappliedStreak}）</Badge>
                          <Badge tone={overrideCount > 0 ? "confirm" : "neutral"} size="xs">
                            覆盖 {overrideCount} 次 ({formatPercent(overrideRatio)} · 连覆 {overrideStreak})
                          </Badge>
                          <Badge tone={tokenDelta > 300 ? "danger" : "neutral"} size="xs">
                            Token-ROI {Math.round(avgTokens)} tok/轮 (Δ{formatTokenDelta(tokenDelta)})
                          </Badge>
                          {verdict ? <Badge tone="neutral" size="xs">注入 {verdict.injectedChars} 字符</Badge> : null}
                        </div>

                        {verdict ? <p className="text-caption text-ink-secondary">{verdict.reason}</p> : null}
                      </div>

                      <div className="flex items-center gap-3 shrink-0">
                        <span className="text-caption text-ink-secondary">{isPinned ? "解除钉选" : "钉选锚点"}</span>
                        <Switch
                          ariaLabel={`${isPinned ? "解除钉选" : "钉选锚点"} ${rev.targetId}`}
                          checked={isPinned}
                          disabled={pinningKey === key}
                          onCheckedChange={(checked) => void handleTogglePin(rev, checked)}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* 4. 老化体检与退役恢复 */}
          <div className="space-y-4 border-t border-hairline pt-6">
            <div className="rounded-control bg-recessed p-4 space-y-3">
              <div className="space-y-1">
                <h4 className="text-ui font-semibold text-ink">老化体检与清理</h4>
                <p className="text-caption text-ink-muted">
                  先执行预演（dryRun）核对候选退役清单；正式执行仅退役未钉选且达标的修订，并解锁目标以便重新演进。
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button variant="secondary" size="sm" disabled={agingBusy} onClick={() => void handleReconcileAging(true)}>
                  <Icon name="scan" size="sm" />
                  {agingBusy ? "评估中..." : "预演老化 (dryRun)"}
                </Button>
                {!confirmingExecuteAging ? (
                  <Button
                    variant="danger"
                    size="sm"
                    disabled={agingBusy}
                    onClick={() => setConfirmingExecuteAging(true)}
                  >
                    <Icon name="trash" size="sm" />
                    执行老化清理
                  </Button>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-caption font-medium text-danger">
                      确认退役所有达标且未钉选的修订（后续可恢复）？
                    </span>
                    <Button
                      variant="danger"
                      size="sm"
                      disabled={agingBusy}
                      onClick={() => void handleReconcileAging(false)}
                    >
                      确认执行老化清理
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={agingBusy}
                      onClick={() => setConfirmingExecuteAging(false)}
                    >
                      取消
                    </Button>
                  </div>
                )}
              </div>

              {lastAgingOutcome ? (
                <div className="border-t border-hairline pt-3 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={lastAgingOutcome.dryRun ? "confirm" : "success"} size="xs" dot>
                      {lastAgingOutcome.dryRun ? "老化预演结果（未写入）" : "老化清理执行结果"}
                    </Badge>
                    <span className="text-micro text-ink-muted">
                      评估修订 {lastAgingOutcome.verdicts.length} 项
                      {lastAgingOutcome.dryRun
                        ? ` · 预计退役 ${lastAgingOutcome.verdicts.filter((v) => v.shouldRetire && !v.pinnedByHuman).length} 项`
                        : ` · 已退役 ${lastAgingOutcome.retiredRevisions.length} 项 · 已解锁 ${lastAgingOutcome.unlockedStates.length} 项`}
                    </span>
                  </div>
                  {lastAgingOutcome.dryRun ? (
                    (() => {
                      const planned = lastAgingOutcome.verdicts.filter((v) => v.shouldRetire && !v.pinnedByHuman);
                      return planned.length === 0 ? (
                        <p className="text-caption text-ink-secondary">当前无符合自动退役条件的未钉选修订。</p>
                      ) : (
                        <div className="flex flex-wrap gap-2">
                          {planned.map((v) => (
                            <Badge key={`${v.targetId}@${v.revision}`} tone="confirm" size="xs">
                              预计退役：{v.targetId} r{v.revision}（{HEALTH_META[v.status].label}）
                            </Badge>
                          ))}
                        </div>
                      );
                    })()
                  ) : lastAgingOutcome.retiredRevisions.length === 0 ? (
                    <p className="text-caption text-ink-secondary">本次清理未退役任何修订。</p>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {lastAgingOutcome.retiredRevisions.map((r) => (
                        <Badge key={r.id} tone="neutral" size="xs">
                          已退役：{r.targetId} r{r.revision}
                        </Badge>
                      ))}
                    </div>
                  )}
                </div>
              ) : null}
            </div>

            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <h4 className="text-ui font-semibold text-ink">已退役修订与恢复</h4>
                <Badge tone="neutral" size="xs">{retiredRevisions.length}</Badge>
              </div>

              {retiredRevisions.length === 0 ? (
                <EmptyState
                  compact
                  icon="undo"
                  title="暂无已退役修订"
                  description="经老化清理退役的软框架修订会保留在此处，可随时恢复并开启新的遥测观察窗口。"
                />
              ) : (
                <div className="divide-y divide-hairline border-t border-b border-hairline">
                  {retiredRevisions.map((rev) => {
                    const key = `${rev.targetId}@${rev.revision}`;
                    return (
                      <div key={rev.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-caption font-semibold text-ink">{rev.targetId}</span>
                            <Badge tone="neutral" size="xs">r{rev.revision}</Badge>
                            <Badge tone="confirm" size="xs">已退役</Badge>
                          </div>
                          <p className="text-caption text-ink-secondary">
                            {rev.retirementReason ?? "经长期治理老化策略退役"}
                          </p>
                        </div>
                        <Button
                          variant="secondary"
                          size="xs"
                          disabled={restoringKey === key}
                          onClick={() => void handleRestoreRetired(rev)}
                        >
                          <Icon name="undo" size="sm" />
                          {restoringKey === key ? "恢复中..." : "恢复已退役修订"}
                        </Button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
