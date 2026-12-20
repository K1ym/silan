import { useState } from "react";
import type { DaemonEffectSummary } from "@/api/silanTypes";
import type { ActionOutcome, Persona, SessionThreadSummary } from "@/types/domain";
import { cn } from "@/lib/cn";

/**
 * Ultra-Slim Single-Line Tucked Tray (Nested directly above PromptBar):
 * Priority order (at most 1 visible at any instant):
 *   P0 Pending Approval (`待确认`) > P1 1v1 Isolated Bot Contract > P2 Active Thread Resume
 */
export function TuckedTray({
  pendingEffect = null,
  persona,
  resumeThread = null,
  onDecideEffect,
  onResetPersona,
  onResumeThread,
  onNotify,
}: {
  pendingEffect?: DaemonEffectSummary | null;
  persona?: Persona;
  resumeThread?: SessionThreadSummary | null;
  onDecideEffect?: (effectId: string, action: "authorize" | "cancel") => Promise<ActionOutcome>;
  onResetPersona?: () => void;
  onResumeThread?: (thread: SessionThreadSummary) => void;
  onNotify?: (msg: string) => void;
}) {
  const [previewOpen, setPreviewOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  // P0: Pending Ring-0 2PC Confirmation (`待确认`)
  if (pendingEffect) {
    const title = pendingEffect.targetPath || pendingEffect.sinkId || pendingEffect.portId;
    const decide = async (action: "authorize" | "cancel") => {
      if (!onDecideEffect || busy) return;
      setBusy(true);
      const res = await onDecideEffect(pendingEffect.effectId, action);
      setBusy(false);
      setPreviewOpen(false);
      onNotify?.(res.message);
    };

    return (
      <div className="silan-tucked-tray mat-card-subtle anim-fade-up flex flex-col gap-2 px-3 py-1.5">
        <div className="flex min-w-0 items-center justify-between gap-2.5">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-amber" />
            <span className="shrink-0 text-meta font-medium text-amber">待确认</span>
            <span className="min-w-0 truncate text-ui text-ink-2" title={title}>
              {title}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => setPreviewOpen((v) => !v)}
              className="text-meta text-ink-3 transition-colors hover:text-ink"
            >
              {previewOpen ? "收起" : "查看"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void decide("cancel")}
              className="text-meta text-ink-3 transition-colors hover:text-ink disabled:opacity-40"
            >
              暂缓
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void decide("authorize")}
              className={cn(
                "inline-flex h-6 items-center rounded-control bg-ink px-2.5 text-meta font-medium text-surface transition-opacity hover:opacity-90 disabled:opacity-40",
              )}
            >
              {busy ? "处理中…" : "确认"}
            </button>
          </div>
        </div>

        {previewOpen && (
          <div className="border-t border-line-soft pt-2 text-meta leading-relaxed text-ink-3">
            <div className="font-medium text-ink-2">
              {pendingEffect.portId} · {pendingEffect.effectiveClass}
            </div>
            <div className="mt-0.5 break-all font-mono text-micro text-ink-3">
              目标：{pendingEffect.targetPath ?? pendingEffect.sinkId}
            </div>
            {pendingEffect.outcomeDetail && (
              <div className="mt-0.5 text-micro text-ink-3">{pendingEffect.outcomeDetail}</div>
            )}
          </div>
        )}
      </div>
    );
  }

  // P1: 1v1 Isolated Collaborator Contract Bar
  if (persona?.isRole) {
    return (
      <div className="silan-tucked-tray mat-card-subtle anim-fade-up flex items-center justify-between gap-2.5 px-3 py-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span
            aria-hidden
            className={cn("size-1.5 shrink-0 rounded-full", persona.blindReview ? "bg-amber" : "bg-accent")}
          />
          <span className="shrink-0 text-meta font-medium text-ink">
            {persona.name}
          </span>
          <span className="min-w-0 truncate text-meta text-ink-3">
            {persona.roleLabel}
          </span>
        </div>
        {onResetPersona && (
          <button
            type="button"
            onClick={onResetPersona}
            className="shrink-0 text-meta text-ink-3 transition-colors hover:text-ink"
          >
            切回 Silan
          </button>
        )}
      </div>
    );
  }

  // P2: Active Thread Resume Bar (when Dynamic Notes lead Space Home)
  if (resumeThread && onResumeThread) {
    return (
      <div className="silan-tucked-tray mat-card-subtle anim-fade-up flex items-center justify-between gap-2.5 px-3 py-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-accent" />
          <span className="shrink-0 text-meta font-medium text-accent-ink">近期对话</span>
          <span className="min-w-0 truncate text-ui text-ink-2">{resumeThread.title}</span>
        </div>
        <button
          type="button"
          onClick={() => onResumeThread(resumeThread)}
          className="shrink-0 text-meta font-medium text-ink transition-colors hover:text-accent-ink"
        >
          继续
        </button>
      </div>
    );
  }

  return null;
}
