import { useEffect, useRef, useState } from "react";
import { TuckedTrayView, type TuckedTrayApprovalItem } from "@silan/ui/workspace";
import type { DaemonEffectSummary } from "@/api/silanTypes";
import { describeEffectState, summarizeEffectAction } from "@/lib/effectCopy";
import { playSoundCue } from "@/lib/soundCues";
import type { ActionOutcome, Persona, SessionThreadSummary } from "@/types/domain";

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

/** Thin daemon-effect / sound-cue / snoozeLocal adapter over `@silan/ui/workspace` `TuckedTrayView`. */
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
  const [busy, setBusy] = useState(false);
  const [localSnoozedIds, setLocalSnoozedIds] = useState<Set<string>>(() => new Set());
  const lastAlertedEffectIdRef = useRef<string | null>(null);

  const visibleEffect = pendingEffect && (onSnoozeEffect || !localSnoozedIds.has(pendingEffect.effectId)) ? pendingEffect : null;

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
    const approval: TuckedTrayApprovalItem = {
      id: eff.effectId,
      stateLabel: stateInfo.label,
      actionable: stateInfo.actionable,
      authorized: eff.state === "Authorized",
      title: summary.title,
      subtitle: summary.subtitle,
      target: summary.target,
      outcomeDetail: eff.outcomeDetail,
    };

    const decide = async (action: "authorize" | "cancel") => {
      if (!onDecideEffect || busy) return;
      setBusy(true);
      try {
        const res = await onDecideEffect(eff.effectId, action);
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
      onNotify?.("已暂缓提醒，动作仍保留在「此刻」待确认");
    };

    return (
      <TuckedTrayView
        approval={approval}
        busy={busy}
        onAuthorize={() => void decide("authorize")}
        onCancel={() => void decide("cancel")}
        onSnooze={snoozeLocal}
      />
    );
  }

  if (mode.kind === "persona") {
    return <TuckedTrayView persona={mode.persona} onResetPersona={onResetPersona} />;
  }

  if (mode.kind === "plan") {
    return <TuckedTrayView activePlan={mode.plan} onOpenPlan={onOpenPlan ? () => onOpenPlan() : undefined} />;
  }

  if (mode.kind === "thread" && onResumeThread) {
    return (
      <TuckedTrayView
        followup={{ id: mode.thread.id, title: mode.thread.title, status: mode.status }}
        onSelectFollowup={() => onResumeThread(mode.thread)}
      />
    );
  }

  return (
    <TuckedTrayView
      selectionQuote={mode.kind === "quote" ? mode.quote : null}
      onClearSelectionQuote={onClearSelectionQuote}
    />
  );
}
