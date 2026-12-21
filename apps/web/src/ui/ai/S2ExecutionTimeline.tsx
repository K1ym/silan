import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Collapsible } from "@base-ui/react/collapsible";
import { useQueryClient } from "@tanstack/react-query";
import { CaretDown, CaretRight, CodeBlock, Pause, Play, Warning } from "@/ui/icons";
import { extractS2WakeRejected, resumeS2Fiber } from "@/api/s2Api";
import { queryKeys } from "@/lib/queryKeys";
import { describeS2Status, formatHarnessLabel, formatS2ToolLabel, formatStepDuration, summarizeS2Trace } from "@/lib/s2TimelineSummary";
import type { S2ExecutionTrace, S2FiberResumeOutcome, S2WakeRejectedOutcome } from "@/lib/v05Contracts";
import type { S2LiveToolStep, S2RuntimeNotice } from "@/lib/v055Contracts";
import type { AgentToolCall } from "@/types/domain";
import { S2LiveStepList } from "@/ui/ai/S2LiveStepList";
import { Badge } from "@/ui/Badge";
import { Button } from "@/ui/Button";
import { useSilanReducedMotion } from "@/ui/SilanMotionProvider";
import { cn } from "@/lib/cn";

type DisplayStep = { id: string; toolName: string; status: string; durationMs?: number; preview?: string };
type SettledTimelineState = { status: "completed" | "rejected" | "failed"; text: string };

export function describeTimelineResumeOutcome(res: S2FiberResumeOutcome, note = ""): SettledTimelineState & { toast: string } {
  const suffix = note ? `：${note}` : "";
  if (res.status === "committed" || res.status === "confirmed") return { status: "completed", text: `已按指示继续执行${suffix}`, toast: "已按指示继续执行" };
  if (res.status === "rejected") return { status: "rejected", text: `已按插话暂停并中止本轮改动${suffix}`, toast: "已按插话暂停并中止本轮改动" };
  if (res.status === "compensation_incomplete") return { status: "failed", text: `补偿未完成，请核查文件状态${res.error ? `：${res.error}` : ""}`, toast: "补偿未完成，请核查文件状态" };
  if (res.status === "rolled_back") return { status: "failed", text: `执行回滚，未提交改动${res.error ? `：${res.error}` : ""}`, toast: "执行回滚，未提交改动" };
  return { status: "failed", text: `执行未完成${suffix}`, toast: "执行未完成" };
}

/** Calm 1-line default-collapsed S2 execution timeline (`@base-ui/react` Collapsible + rAF coalescing). */
export const S2ExecutionTimeline = memo(function S2ExecutionTimeline({
  trace = null, liveTools = [], liveSteps = [], runtimeNotice = null, isStreaming = false, harness = "s2", spaceId = null, suspendedFiberId = null, onNotify, onFiberResumed,
}: {
  trace?: S2ExecutionTrace | null; liveTools?: readonly AgentToolCall[]; liveSteps?: readonly S2LiveToolStep[]; runtimeNotice?: S2RuntimeNotice | null;
  isStreaming?: boolean; harness?: string | null; spaceId?: string | null; suspendedFiberId?: string | null; onNotify?: (msg: string) => void; onFiberResumed?: () => void;
}) {
  const reducedMotion = useSilanReducedMotion();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [sandboxOpenId, setSandboxOpenId] = useState<string | null>(null);
  const [interjectOpen, setInterjectOpen] = useState(false);
  const [interjectionText, setInterjectionText] = useState("");
  const [busyAction, setBusyAction] = useState<"approve" | "pause" | null>(null);
  const [wakeRejected, setWakeRejected] = useState<S2WakeRejectedOutcome | null>(null);
  const [settled, setSettled] = useState<SettledTimelineState | null>(null);

  const [snap, setSnap] = useState(() => ({ trace, liveTools, liveSteps }));
  const rafRef = useRef<number | null>(null);
  const latestRef = useRef({ trace, liveTools, liveSteps });
  latestRef.current = { trace, liveTools, liveSteps };

  useEffect(() => {
    if (!isStreaming || typeof globalThis.requestAnimationFrame !== "function") {
      if (rafRef.current !== null && typeof globalThis.cancelAnimationFrame === "function") {
        globalThis.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      setSnap({ trace, liveTools, liveSteps });
      return;
    }
    if (rafRef.current !== null) return;
    rafRef.current = globalThis.requestAnimationFrame(() => {
      rafRef.current = null;
      setSnap({ trace: latestRef.current.trace, liveTools: latestRef.current.liveTools, liveSteps: latestRef.current.liveSteps });
    });
  }, [isStreaming, trace, liveTools, liveSteps]);

  useEffect(() => () => {
    if (rafRef.current !== null && typeof globalThis.cancelAnimationFrame === "function") {
      globalThis.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const effectiveTrace = isStreaming ? snap.trace : trace;
  const effectiveLiveTools = isStreaming ? snap.liveTools : liveTools;
  const effectiveLiveSteps = isStreaming ? snap.liveSteps : liveSteps;

  const steps = useMemo<DisplayStep[]>(() => {
    if (effectiveTrace?.toolCalls?.length) {
      return effectiveTrace.toolCalls.map((tc) => ({
        id: tc.callId || `step-${tc.stepIndex}`, toolName: tc.toolName, status: tc.status, durationMs: tc.durationMs,
      }));
    }
    return effectiveLiveTools.map((tc, idx) => ({
      id: tc.id ?? `${tc.name}-${idx}`, toolName: tc.name, status: tc.status, preview: tc.resultPreview,
    }));
  }, [effectiveTrace, effectiveLiveTools]);

  const fiberId = suspendedFiberId ?? effectiveTrace?.suspendedFiberId ?? null;
  const derivedRawStatus = settled ? settled.status : fiberId ? "suspended" : isStreaming ? "running"
    : steps.some((s) => s.status === "error" || s.status === "failed" || s.status === "blocked") ? "failed" : "completed";
  const statusInfo = describeS2Status(derivedRawStatus);
  const summaryTools = effectiveLiveTools.length > 0 ? effectiveLiveTools : effectiveLiveSteps.map((s) => ({ name: s.toolName }));
  const summaryLine = summarizeS2Trace(effectiveTrace, summaryTools);
  const harnessLabel = formatHarnessLabel(harness);

  const handleInterjectSubmit = async (approved: boolean) => {
    if (!spaceId || !fiberId || busyAction) return;
    setBusyAction(approved ? "approve" : "pause"); setWakeRejected(null);
    const trimmed = interjectionText.trim();
    try {
      const res = await resumeS2Fiber(spaceId, fiberId, { approved, reason: trimmed || (approved ? undefined : "用户暂停并插话调整方向") });
      const next = describeTimelineResumeOutcome(res, trimmed);
      setSettled({ status: next.status, text: next.text }); setInterjectOpen(false); setInterjectionText("");
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.s2Batches(spaceId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.spaceSnapshot(spaceId) }),
      ]);
      onNotify?.(next.toast); onFiberResumed?.();
    } catch (err) {
      const rej = extractS2WakeRejected(err);
      if (rej) { setWakeRejected(rej); onNotify?.("该暂停点已过期或已被处理，无需重复操作"); }
      else onNotify?.(`操作失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally { setBusyAction(null); }
  };

  return (
    <div className="mat-card-subtle rounded-card border border-line bg-canvas px-3 py-2">
      <Collapsible.Root open={open} onOpenChange={setOpen}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Collapsible.Trigger className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-meta text-ink-2 transition-colors hover:text-ink">
            {open ? <CaretDown size={12} className="shrink-0 text-ink-3" /> : <CaretRight size={12} className="shrink-0 text-ink-3" />}
            <span className="truncate font-medium text-ink">{summaryLine}</span>
          </Collapsible.Trigger>
          <div className="flex shrink-0 items-center gap-1.5">
            <Badge tone={statusInfo.tone} pill>{statusInfo.label}</Badge>
            <Badge tone="neutral" mono>{harnessLabel}</Badge>
            {fiberId && spaceId && !settled && !wakeRejected && (
              <Button size="xs" variant="secondary" onClick={() => setInterjectOpen((v) => !v)}>
                <Pause size={11.5} /><span>暂停 / 插话</span>
              </Button>
            )}
          </div>
        </div>

        <Collapsible.Panel className={cn("overflow-hidden", !reducedMotion && "transition-[height,opacity] duration-fast ease-out")}>
          <div className="mt-2.5 border-t border-line-soft pt-2">
            {!effectiveTrace?.toolCalls?.length && effectiveLiveSteps.length > 0 ? (
              <S2LiveStepList steps={effectiveLiveSteps} notice={runtimeNotice} isStreaming={isStreaming} compact />
            ) : steps.length > 0 ? (
              <ol className="flex flex-col gap-1.5">
                {steps.map((step, idx) => {
                  const st = describeS2Status(step.status);
                  const isSandbox = step.toolName === "sandbox_compute" || Boolean(step.preview);
                  const isSandboxOpen = sandboxOpenId === step.id;
                  const durationLabel = formatStepDuration(step.durationMs);
                  return (
                    <li key={step.id} className="flex flex-col gap-1 rounded-row bg-surface px-2.5 py-1.5 text-meta">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="font-mono text-micro text-ink-3 tabular-nums">{idx + 1}.</span>
                          <span className="truncate text-ink">{formatS2ToolLabel(step.toolName)}</span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {durationLabel && <span className="font-mono text-micro text-ink-3 tabular-nums">{durationLabel}</span>}
                          <Badge tone={st.tone}>{st.label}</Badge>
                          {isSandbox && (
                            <button
                              type="button" aria-expanded={isSandboxOpen}
                              onClick={() => setSandboxOpenId((cur) => (cur === step.id ? null : step.id))}
                              className="inline-flex items-center gap-1 rounded-control px-1.5 py-0.5 text-micro text-ink-3 hover:bg-hover hover:text-ink"
                            >
                              <CodeBlock size={11} /><span>{isSandboxOpen ? "收起输出" : "沙箱详情"}</span>
                            </button>
                          )}
                        </div>
                      </div>
                      {isSandbox && isSandboxOpen && (
                        <pre className="mt-1 max-h-36 overflow-auto whitespace-pre-wrap break-all rounded-control bg-inset px-2 py-1.5 font-mono text-micro text-ink-2">
                          {step.preview || "沙箱复算已在受限环境中执行完毕，无额外标准输出。"}
                        </pre>
                      )}
                    </li>
                  );
                })}
              </ol>
            ) : (
              <p className="text-meta text-ink-3">暂无展开步骤记录。</p>
            )}
          </div>
        </Collapsible.Panel>
      </Collapsible.Root>

      {interjectOpen && fiberId && spaceId && !settled && (
        <div className="mt-2.5 rounded-row border border-line-amber bg-amber-tint p-2.5">
          <div className="mb-1.5 text-meta font-medium text-ink">暂停并插话指示</div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={interjectionText}
              onChange={(e) => setInterjectionText(e.target.value)}
              placeholder="输入补充说明或暂停原因（例如：保留原注释后再更新）"
              aria-label="插话指令"
              className="h-7 min-w-[200px] flex-1 rounded-control border border-line bg-surface px-2.5 text-meta text-ink placeholder:text-ink-3"
            />
            <Button size="xs" variant="primary" disabled={busyAction !== null} onClick={() => void handleInterjectSubmit(true)}>
              <Play size={11.5} /><span>{busyAction === "approve" ? "处理中…" : "附言继续"}</span>
            </Button>
            <Button size="xs" variant="secondary" disabled={busyAction !== null} onClick={() => void handleInterjectSubmit(false)}>
              <Pause size={11.5} /><span>{busyAction === "pause" ? "处理中…" : "暂停中止"}</span>
            </Button>
          </div>
        </div>
      )}

      {wakeRejected && (
        <div className="mt-2 flex items-start gap-1.5 rounded-row border border-line-amber bg-amber-tint px-2.5 py-1.5 text-meta text-ink">
          <Warning size={13.5} className="mt-0.5 shrink-0 text-amber" />
          <span>该等待确认点已失效或已处理（状态：{wakeRejected.wakeState}{wakeRejected.reason ? `，${wakeRejected.reason}` : ""}）。</span>
        </div>
      )}

      {settled && (
        <div role={settled.status === "failed" ? "alert" : "status"} className={cn("mt-2 rounded-row px-2.5 py-1.5 text-meta", settled.status === "failed" ? "border border-line-danger bg-red-tint text-red" : "bg-surface text-ink-2")}>
          {settled.text}
        </div>
      )}
    </div>
  );
});
