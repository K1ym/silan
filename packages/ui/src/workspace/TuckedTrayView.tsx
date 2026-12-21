import { useEffect, useState } from "react";
import { cn } from "../lib/cn";

export type TuckedTrayApprovalItem = {
  id: string;
  stateLabel: string;
  actionable: boolean;
  authorized?: boolean;
  title: string;
  subtitle?: string;
  target?: string | null;
  outcomeDetail?: string | null;
};

export type TuckedTrayExecutionItem = {
  id?: string;
  label: string;
  detail: string;
  tone?: "accent" | "amber";
  actionLabel?: string;
};

export type TuckedTrayPersonaItem = {
  name: string;
  roleLabel: string;
  isRole?: boolean;
  blindReview?: boolean;
};

export type TuckedTrayPlanItem = {
  id: string;
  goal: string;
  verifiedCount: number;
  totalCount: number;
  status: string;
};

export type TuckedTrayFollowupItem = {
  id: string;
  title: string;
  status?: "working" | "waiting" | "pending";
  label?: string;
  actionLabel?: string;
};

export type TuckedTrayMode =
  | { kind: "approval"; approval: TuckedTrayApprovalItem }
  | { kind: "execution"; execution: TuckedTrayExecutionItem }
  | { kind: "persona"; persona: TuckedTrayPersonaItem }
  | { kind: "plan"; plan: TuckedTrayPlanItem }
  | { kind: "followup"; followup: TuckedTrayFollowupItem }
  | { kind: "quote"; quote: string }
  | null;

export type ResolveTuckedTrayInput = {
  approval?: TuckedTrayApprovalItem | null;
  activeExecution?: TuckedTrayExecutionItem | null;
  persona?: TuckedTrayPersonaItem | null;
  activePlan?: TuckedTrayPlanItem | null;
  followup?: TuckedTrayFollowupItem | null;
  followups?: readonly TuckedTrayFollowupItem[] | null;
  selectionQuote?: string | null;
};

/**
 * Pure 5-tier single-tray priority resolver (at most 1 visible at any instant):
 * P0 (approval) > P1 (active execution / collaborator isolation) > P1.5 (active plan) > P2 (followups) > P3 (quote / idle)
 */
export function resolveTuckedTrayMode(input: ResolveTuckedTrayInput): TuckedTrayMode {
  if (input.approval) return { kind: "approval", approval: input.approval };
  if (input.activeExecution) return { kind: "execution", execution: input.activeExecution };
  if (input.persona && input.persona.isRole !== false) return { kind: "persona", persona: input.persona };
  if (input.activePlan && input.activePlan.status !== "completed" && input.activePlan.status !== "abandoned") {
    return { kind: "plan", plan: input.activePlan };
  }
  const nextFollowup = input.followup ?? input.followups?.[0] ?? null;
  if (nextFollowup) return { kind: "followup", followup: nextFollowup };
  const trimmedQuote = input.selectionQuote?.trim();
  if (trimmedQuote) return { kind: "quote", quote: trimmedQuote };
  return null;
}

export type TuckedTrayViewProps = ResolveTuckedTrayInput & {
  busy?: boolean;
  onAuthorize?: (id: string) => void;
  onCancel?: (id: string) => void;
  onSnooze?: (id: string) => void;
  onActionExecution?: (execution: TuckedTrayExecutionItem) => void;
  onResetPersona?: () => void;
  onOpenPlan?: (plan: TuckedTrayPlanItem) => void;
  onSelectFollowup?: (followup: TuckedTrayFollowupItem) => void;
  onClearSelectionQuote?: () => void;
  className?: string;
};

export function TuckedTrayView(p: TuckedTrayViewProps) {
  const [previewOpen, setPreviewOpen] = useState(false);

  useEffect(() => {
    setPreviewOpen(false);
  }, [p.approval?.id]);

  const mode = resolveTuckedTrayMode(p);
  if (!mode) return null;

  const baseCls = cn("silan-tucked-tray mat-card-subtle anim-fade-up", p.className);
  const rowCls = cn(baseCls, "flex flex-wrap items-center justify-between gap-2 px-3 py-1.5");

  if (mode.kind === "approval") {
    const item = mode.approval;
    const isAuthorized = Boolean(item.authorized);
    const headline = item.target ? `${item.title} · ${item.target}` : item.title;
    return (
      <div data-tray-kind="p0-approval" className={cn(baseCls, "flex flex-col gap-2 px-3 py-2")}>
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", isAuthorized ? "bg-accent" : "bg-amber")} />
            <span className={cn("shrink-0 text-meta font-medium", isAuthorized ? "text-accent-ink" : "text-amber")}>{item.stateLabel}</span>
            <span className="tray-text min-w-0 break-words whitespace-normal text-ui text-ink-2">{headline}</span>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2.5">
            <button type="button" aria-expanded={previewOpen} onClick={() => setPreviewOpen((v) => !v)} className="text-meta text-ink-3 transition-colors hover:text-ink">
              {previewOpen ? "收起详情" : "查看全文"}
            </button>
            {item.actionable && (
              <>
                {p.onSnooze && <button type="button" disabled={p.busy} onClick={() => p.onSnooze?.(item.id)} className="text-meta text-ink-3 transition-colors hover:text-ink disabled:opacity-40">暂缓</button>}
                {p.onCancel && <button type="button" disabled={p.busy} onClick={() => p.onCancel?.(item.id)} className="text-meta text-ink-3 transition-colors hover:text-red disabled:opacity-40">取消</button>}
                {p.onAuthorize && (
                  <button type="button" disabled={p.busy} onClick={() => p.onAuthorize?.(item.id)} className="inline-flex h-6 items-center rounded-control bg-ink px-2.5 text-meta font-medium text-surface transition-opacity hover:opacity-90 disabled:opacity-40">
                    {p.busy ? "处理中…" : "确认"}
                  </button>
                )}
              </>
            )}
          </div>
        </div>
        {previewOpen && (
          <div className="flex flex-col gap-1 border-t border-line-soft pt-2 text-meta leading-relaxed text-ink-3">
            <div className="font-medium text-ink-2">{item.subtitle ? `${item.title} · ${item.subtitle}` : item.title}</div>
            {item.target && <div className="break-all font-mono text-micro text-ink-3">目标：{item.target}</div>}
            {item.outcomeDetail && <div className="break-words whitespace-normal text-meta text-ink-2">动作详情：{item.outcomeDetail}</div>}
            {isAuthorized && <div className="text-micro text-accent-ink">已获批准，正在等待系统派发执行。</div>}
          </div>
        )}
      </div>
    );
  }

  if (mode.kind === "execution") {
    const isAmber = mode.execution.tone === "amber";
    return (
      <div data-tray-kind="p1-execution" className={rowCls}>
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", isAmber ? "bg-amber" : "bg-accent")} />
          <span className={cn("shrink-0 text-meta font-medium", isAmber ? "text-amber" : "text-accent-ink")}>{mode.execution.label}</span>
          <span className="tray-text min-w-0 break-words whitespace-normal text-ui text-ink-2">{mode.execution.detail}</span>
        </div>
        {p.onActionExecution && mode.execution.actionLabel && (
          <button type="button" onClick={() => p.onActionExecution?.(mode.execution)} className="shrink-0 text-meta font-medium text-ink transition-colors hover:text-accent-ink">
            {mode.execution.actionLabel}
          </button>
        )}
      </div>
    );
  }

  if (mode.kind === "persona") {
    return (
      <div data-tray-kind="p1-isolation" className={rowCls}>
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", mode.persona.blindReview ? "bg-amber" : "bg-accent")} />
          <span className="shrink-0 text-meta font-medium text-ink">{mode.persona.name}</span>
          <span className="tray-text min-w-0 break-words whitespace-normal text-meta text-ink-3">{mode.persona.roleLabel}</span>
        </div>
        {p.onResetPersona && <button type="button" onClick={p.onResetPersona} className="shrink-0 text-meta text-ink-3 transition-colors hover:text-ink">切回 Silan</button>}
      </div>
    );
  }

  if (mode.kind === "plan") {
    const { plan } = mode;
    const isPaused = plan.status === "replanning" || plan.status === "paused_epoch_flip" || plan.status === "hysteresis_blocked";
    return (
      <div data-tray-kind="p15-plan" className={rowCls}>
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", isPaused ? "bg-amber" : "bg-accent")} />
          <span className={cn("shrink-0 text-meta font-medium", isPaused ? "text-amber" : "text-accent-ink")}>{isPaused ? "计划待确认" : "执行计划"}</span>
          <span className="tray-text min-w-0 break-words whitespace-normal text-ui text-ink-2">
            {plan.goal}（已完成 {plan.verifiedCount} / {plan.totalCount} 步）
          </span>
        </div>
        {p.onOpenPlan && <button type="button" onClick={() => p.onOpenPlan?.(plan)} className="shrink-0 text-meta font-medium text-ink transition-colors hover:text-accent-ink">查看计划</button>}
      </div>
    );
  }

  if (mode.kind === "followup") {
    const isWaiting = mode.followup.status === "waiting";
    const statusLabel = mode.followup.label ?? (isWaiting ? "等待确认" : mode.followup.status === "pending" ? "跟进提醒" : "进行中");
    return (
      <div data-tray-kind="p2-followup" className={rowCls}>
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", isWaiting ? "bg-amber" : "bg-accent")} />
          <span className={cn("shrink-0 text-meta font-medium", isWaiting ? "text-amber" : "text-accent-ink")}>{statusLabel}</span>
          <span className="tray-text min-w-0 break-words whitespace-normal text-ui text-ink-2">{mode.followup.title}</span>
        </div>
        {p.onSelectFollowup && (
          <button type="button" onClick={() => p.onSelectFollowup?.(mode.followup)} className="shrink-0 text-meta font-medium text-ink transition-colors hover:text-accent-ink">
            {mode.followup.actionLabel ?? "继续"}
          </button>
        )}
      </div>
    );
  }

  return (
    <div data-tray-kind="p3-quote" className={rowCls}>
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-accent" />
        <span className="shrink-0 text-meta font-medium text-accent-ink">引用选区</span>
        <span className="tray-text min-w-0 break-words whitespace-normal text-meta text-ink-2">「{mode.quote}」</span>
      </div>
      {p.onClearSelectionQuote && <button type="button" onClick={p.onClearSelectionQuote} className="shrink-0 text-meta text-ink-3 transition-colors hover:text-ink">移除</button>}
    </div>
  );
}
