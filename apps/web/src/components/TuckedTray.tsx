import { useEffect, useRef, useState } from "react";
import type { DaemonEffectSummary } from "@/api/silanTypes";
import { describeEffectState, summarizeEffectAction } from "@/lib/effectCopy";
import { playSoundCue } from "@/lib/soundCues";
import type { ActionOutcome, Persona, SessionThreadSummary } from "@/types/domain";
import { cn } from "@/lib/cn";

const TRAY_EFFECT_PRIORITY: Readonly<Record<string, number>> = { Proposed: 0, Prepared: 0, Authorized: 1 };

export function pickVisibleTrayEffect(
  effects: readonly DaemonEffectSummary[],
  spaceId: string | null | undefined,
  snoozedIds?: ReadonlySet<string> | null,
): DaemonEffectSummary | null {
  let best: DaemonEffectSummary | null = null;
  let bestRank = Number.POSITIVE_INFINITY;
  for (const eff of effects) {
    const rank = TRAY_EFFECT_PRIORITY[eff.state];
    if (rank === undefined) continue;
    if (snoozedIds?.has(eff.effectId)) continue;
    if (spaceId && eff.spaceId && eff.spaceId !== spaceId) continue;
    if (rank < bestRank) {
      best = eff;
      bestRank = rank;
      if (bestRank === 0) break;
    }
  }
  return best;
}

export type TuckedTrayActivePlan = {
  id: string;
  goal: string;
  verifiedCount: number;
  totalCount: number;
  status: string;
};

export type TuckedTrayMode =
  | { kind: "effect"; effect: DaemonEffectSummary }
  | { kind: "persona"; persona: Persona }
  | { kind: "plan"; plan: TuckedTrayActivePlan }
  | { kind: "thread"; thread: SessionThreadSummary; status: "working" | "waiting" }
  | { kind: "quote"; quote: string }
  | null;

/**
 * Pure single-tray priority resolver (at most 1 visible at any instant, non-destructive across state switches):
 * P0 待确认 > P1 协作者隔离 > P1.5 活跃计划条 > P2 运行中线程 > P3 选区引用
 */
export function resolveTuckedTrayMode(input: {
  pendingEffect?: DaemonEffectSummary | null;
  persona?: Persona | null;
  activePlan?: TuckedTrayActivePlan | null;
  runningThread?: SessionThreadSummary | null;
  runningThreadStatus?: "working" | "waiting";
  hasResumeThread?: boolean;
  selectionQuote?: string | null;
}): TuckedTrayMode {
  if (input.pendingEffect) return { kind: "effect", effect: input.pendingEffect };
  if (input.persona?.isRole) return { kind: "persona", persona: input.persona };
  if (input.activePlan && input.activePlan.status !== "completed" && input.activePlan.status !== "abandoned") {
    return { kind: "plan", plan: input.activePlan };
  }
  if (input.runningThread && input.hasResumeThread !== false) {
    return { kind: "thread", thread: input.runningThread, status: input.runningThreadStatus ?? "working" };
  }
  const trimmedQuote = input.selectionQuote?.trim();
  if (trimmedQuote) return { kind: "quote", quote: trimmedQuote };
  return null;
}

export function TuckedTray({
  pendingEffect = null,
  persona,
  activePlan = null,
  onOpenPlan,
  runningThread = null,
  runningThreadStatus = "working",
  selectionQuote = null,
  onClearSelectionQuote,
  onDecideEffect,
  onSnoozeEffect,
  onResetPersona,
  onResumeThread,
  onNotify,
}: {
  pendingEffect?: DaemonEffectSummary | null;
  persona?: Persona;
  activePlan?: TuckedTrayActivePlan | null;
  onOpenPlan?: () => void;
  runningThread?: SessionThreadSummary | null;
  runningThreadStatus?: "working" | "waiting";
  selectionQuote?: string | null;
  onClearSelectionQuote?: () => void;
  onDecideEffect?: (effectId: string, action: "authorize" | "cancel") => Promise<ActionOutcome>;
  onSnoozeEffect?: (effectId: string) => void;
  onResetPersona?: () => void;
  onResumeThread?: (thread: SessionThreadSummary) => void;
  onNotify?: (msg: string) => void;
}) {
  const [previewOpen, setPreviewOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [localSnoozedIds, setLocalSnoozedIds] = useState<Set<string>>(() => new Set());
  const lastAlertedEffectIdRef = useRef<string | null>(null);

  const visibleEffect = pendingEffect && (onSnoozeEffect || !localSnoozedIds.has(pendingEffect.effectId)) ? pendingEffect : null;

  useEffect(() => { setPreviewOpen(false); }, [visibleEffect?.effectId]);

  useEffect(() => {
    if (!visibleEffect || !describeEffectState(visibleEffect.state).actionable) return;
    if (lastAlertedEffectIdRef.current === visibleEffect.effectId) return;
    lastAlertedEffectIdRef.current = visibleEffect.effectId;
    playSoundCue("attention");
  }, [visibleEffect]);

  const mode = resolveTuckedTrayMode({
    pendingEffect: visibleEffect,
    persona,
    activePlan,
    runningThread,
    runningThreadStatus,
    hasResumeThread: Boolean(onResumeThread),
    selectionQuote,
  });

  if (!mode) return null;

  if (mode.kind === "effect") {
    const eff = mode.effect;
    const stateInfo = describeEffectState(eff.state);
    const summary = summarizeEffectAction(eff);
    const headline = summary.target ? `${summary.title} · ${summary.target}` : summary.title;
    const isAuthorized = eff.state === "Authorized";

    const decide = async (action: "authorize" | "cancel") => {
      if (!onDecideEffect || busy) return;
      setBusy(true);
      try {
        const res = await onDecideEffect(eff.effectId, action);
        setPreviewOpen(false);
        onNotify?.(res.message);
      } catch (err) {
        onNotify?.(err instanceof Error ? err.message : "操作处理失败");
      } finally {
        setBusy(false);
      }
    };

    const snoozeLocal = () => {
      if (onSnoozeEffect) onSnoozeEffect(eff.effectId);
      else setLocalSnoozedIds((cur) => new Set(cur).add(eff.effectId));
      setPreviewOpen(false);
      onNotify?.("已暂缓提醒，动作仍保留在「此刻」待确认");
    };

    return (
      <div data-tray-kind="p0-approval" className="silan-tucked-tray mat-card-subtle anim-fade-up flex flex-col gap-2 px-3 py-2">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", isAuthorized ? "bg-accent" : "bg-amber")} />
            <span className={cn("shrink-0 text-meta font-medium", isAuthorized ? "text-accent-ink" : "text-amber")}>{stateInfo.label}</span>
            <span className="tray-text min-w-0 break-words whitespace-normal text-ui text-ink-2">{headline}</span>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2.5">
            <button type="button" aria-expanded={previewOpen} onClick={() => setPreviewOpen((v) => !v)} className="text-meta text-ink-3 transition-colors hover:text-ink">
              {previewOpen ? "收起详情" : "查看全文"}
            </button>
            {stateInfo.actionable && (
              <>
                <button type="button" disabled={busy} onClick={snoozeLocal} className="text-meta text-ink-3 transition-colors hover:text-ink disabled:opacity-40">暂缓</button>
                <button type="button" disabled={busy} onClick={() => void decide("cancel")} className="text-meta text-ink-3 transition-colors hover:text-red disabled:opacity-40">取消</button>
                <button type="button" disabled={busy} onClick={() => void decide("authorize")} className="inline-flex h-6 items-center rounded-control bg-ink px-2.5 text-meta font-medium text-surface transition-opacity hover:opacity-90 disabled:opacity-40">
                  {busy ? "处理中…" : "确认"}
                </button>
              </>
            )}
          </div>
        </div>

        {previewOpen && (
          <div className="flex flex-col gap-1 border-t border-line-soft pt-2 text-meta leading-relaxed text-ink-3">
            <div className="font-medium text-ink-2">{summary.title} · {summary.subtitle}</div>
            {summary.target && <div className="break-all font-mono text-micro text-ink-3">目标：{summary.target}</div>}
            {eff.outcomeDetail && <div className="break-words text-meta text-ink-2">动作详情：{eff.outcomeDetail}</div>}
            {isAuthorized && <div className="text-micro text-accent-ink">已获批准，正在等待系统派发执行。</div>}
          </div>
        )}
      </div>
    );
  }

  if (mode.kind === "persona") {
    return (
      <div data-tray-kind="p1-isolation" className="silan-tucked-tray mat-card-subtle anim-fade-up flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", mode.persona.blindReview ? "bg-amber" : "bg-accent")} />
          <span className="shrink-0 text-meta font-medium text-ink">{mode.persona.name}</span>
          <span className="tray-text min-w-0 break-words whitespace-normal text-meta text-ink-3">{mode.persona.roleLabel}</span>
        </div>
        {onResetPersona && <button type="button" onClick={onResetPersona} className="shrink-0 text-meta text-ink-3 transition-colors hover:text-ink">切回 Silan</button>}
      </div>
    );
  }

  if (mode.kind === "plan") {
    const { plan } = mode;
    const isPaused = plan.status === "replanning" || plan.status === "paused_epoch_flip" || plan.status === "hysteresis_blocked";
    return (
      <div data-tray-kind="p15-plan" className="silan-tucked-tray mat-card-subtle anim-fade-up flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", isPaused ? "bg-amber" : "bg-accent")} />
          <span className={cn("shrink-0 text-meta font-medium", isPaused ? "text-amber" : "text-accent-ink")}>{isPaused ? "计划待确认" : "执行计划"}</span>
          <span className="tray-text min-w-0 break-words whitespace-normal text-ui text-ink-2">
            {plan.goal}（已完成 {plan.verifiedCount} / {plan.totalCount} 步）
          </span>
        </div>
        {onOpenPlan && <button type="button" onClick={onOpenPlan} className="shrink-0 text-meta font-medium text-ink transition-colors hover:text-accent-ink">查看计划</button>}
      </div>
    );
  }

  if (mode.kind === "thread" && onResumeThread) {
    const isWaiting = mode.status === "waiting";
    return (
      <div data-tray-kind="p2-thread" className="silan-tucked-tray mat-card-subtle anim-fade-up flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", isWaiting ? "bg-amber" : "bg-accent")} />
          <span className={cn("shrink-0 text-meta font-medium", isWaiting ? "text-amber" : "text-accent-ink")}>{isWaiting ? "等待确认" : "进行中"}</span>
          <span className="tray-text min-w-0 break-words whitespace-normal text-ui text-ink-2">{mode.thread.title}</span>
        </div>
        <button type="button" onClick={() => onResumeThread(mode.thread)} className="shrink-0 text-meta font-medium text-ink transition-colors hover:text-accent-ink">继续</button>
      </div>
    );
  }

  return (
    <div data-tray-kind="p3-quote" className="silan-tucked-tray mat-card-subtle anim-fade-up flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-accent" />
        <span className="shrink-0 text-meta font-medium text-accent-ink">引用选区</span>
        <span className="tray-text min-w-0 break-words whitespace-normal text-meta text-ink-2">「{mode.kind === "quote" ? mode.quote : ""}」</span>
      </div>
      {onClearSelectionQuote && <button type="button" onClick={onClearSelectionQuote} className="shrink-0 text-meta text-ink-3 transition-colors hover:text-ink">移除</button>}
    </div>
  );
}
