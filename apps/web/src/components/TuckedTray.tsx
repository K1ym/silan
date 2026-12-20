import { useEffect, useRef, useState } from "react";
import type { DaemonEffectSummary } from "@/api/silanTypes";
import { describeEffectState, summarizeEffectAction } from "@/lib/effectCopy";
import { playSoundCue } from "@/lib/soundCues";
import type { ActionOutcome, Persona, SessionThreadSummary } from "@/types/domain";
import { cn } from "@/lib/cn";

/**
 * Ultra-Slim Single-Line Tucked Tray (Nested directly above PromptBar):
 * Priority order (at most 1 visible at any instant):
 *   P0 Pending Confirmation (`待确认` / `Authorized`) > P1 1v1 Isolated Collaborator > P2 Active Thread Resume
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
  const [snoozedIds, setSnoozedIds] = useState<Set<string>>(() => new Set());
  const lastAlertedEffectIdRef = useRef<string | null>(null);

  const visibleEffect =
    pendingEffect && !snoozedIds.has(pendingEffect.effectId) ? pendingEffect : null;

  useEffect(() => {
    if (!visibleEffect) return;
    const stateInfo = describeEffectState(visibleEffect.state);
    if (!stateInfo.actionable) return;
    if (lastAlertedEffectIdRef.current === visibleEffect.effectId) return;
    lastAlertedEffectIdRef.current = visibleEffect.effectId;
    playSoundCue("attention");
  }, [visibleEffect]);

  // P0: External Action Confirmation (honestly separates 暂缓 [local snooze] vs 取消 [cancelEffect])
  if (visibleEffect) {
    const stateInfo = describeEffectState(visibleEffect.state);
    const summary = summarizeEffectAction(visibleEffect);
    const headline = summary.target ? `${summary.title} · ${summary.target}` : summary.title;
    const isAuthorized = visibleEffect.state === "Authorized";

    const decide = async (action: "authorize" | "cancel") => {
      if (!onDecideEffect || busy) return;
      setBusy(true);
      try {
        const res = await onDecideEffect(visibleEffect.effectId, action);
        setPreviewOpen(false);
        onNotify?.(res.message);
      } catch (err) {
        onNotify?.(err instanceof Error ? err.message : "操作处理失败");
      } finally {
        setBusy(false);
      }
    };

    const snoozeLocal = () => {
      setSnoozedIds((cur) => new Set(cur).add(visibleEffect.effectId));
      setPreviewOpen(false);
      onNotify?.("已暂缓提醒，动作仍保留在「此刻」待确认");
    };

    return (
      <div className="silan-tucked-tray mat-card-subtle anim-fade-up flex flex-col gap-2 px-3 py-1.5">
        <div className="flex min-w-0 items-center justify-between gap-2.5">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <span
              aria-hidden
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                isAuthorized ? "bg-accent" : "bg-amber",
              )}
            />
            <span
              className={cn(
                "shrink-0 text-meta font-medium",
                isAuthorized ? "text-accent-ink" : "text-amber",
              )}
            >
              {stateInfo.label}
            </span>
            <span className="min-w-0 truncate text-ui text-ink-2" title={headline}>
              {headline}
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
            {stateInfo.actionable && (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={snoozeLocal}
                  className="text-meta text-ink-3 transition-colors hover:text-ink disabled:opacity-40"
                >
                  暂缓
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void decide("cancel")}
                  className="text-meta text-ink-3 transition-colors hover:text-red disabled:opacity-40"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void decide("authorize")}
                  className="inline-flex h-6 items-center rounded-control bg-ink px-2.5 text-meta font-medium text-surface transition-opacity hover:opacity-90 disabled:opacity-40"
                >
                  {busy ? "处理中…" : "确认"}
                </button>
              </>
            )}
          </div>
        </div>

        {previewOpen && (
          <div className="border-t border-line-soft pt-2 text-meta leading-relaxed text-ink-3">
            <div className="font-medium text-ink-2">
              {summary.title} · {summary.subtitle}
            </div>
            {summary.target && (
              <div className="mt-0.5 break-all font-mono text-micro text-ink-3">
                目标：{summary.target}
              </div>
            )}
            {isAuthorized && (
              <div className="mt-0.5 text-micro text-accent-ink">
                已获授权并进入执行流程，正在等待回执。
              </div>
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
          <span className="shrink-0 text-meta font-medium text-ink">{persona.name}</span>
          <span className="min-w-0 truncate text-meta text-ink-3">{persona.roleLabel}</span>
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
