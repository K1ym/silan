import { memo, useEffect, useRef, useState } from "react";
import { Collapsible } from "@base-ui/react/collapsible";
import { CaretDown, CaretRight, CodeBlock, Pause, Play, Warning } from "../icons";
import { cn } from "../lib/cn";
import { formatStepDuration } from "../lib/diffLines";
import type { ExecutionNoticeItem, ExecutionStepItem, SecretRedactor, SilanTone } from "../lib/types";
import { Badge } from "../primitives/Badge";
import { Button } from "../primitives/Button";
import { useSilanReducedMotion } from "../primitives/SilanMotionProvider";
import { ExecutionStepList } from "./ExecutionStepList";
import { applyRedactor } from "./ToolChips";

export type SettledTimelineCopy = {
  status: "completed" | "rejected" | "failed";
  text: string;
};

export type ExecutionTimelineProps = {
  summaryLine: string;
  statusLabel: string;
  statusTone: SilanTone;
  harnessLabel?: string;
  steps?: readonly ExecutionStepItem[];
  liveSteps?: readonly ExecutionStepItem[];
  notice?: ExecutionNoticeItem | null;
  isStreaming?: boolean;
  canInterject?: boolean;
  wakeRejectedCopy?: string | null;
  settledCopy?: SettledTimelineCopy | null;
  defaultOpen?: boolean;
  redactor?: SecretRedactor;
  onInterject?: (approved: boolean, note: string) => Promise<SettledTimelineCopy | void> | void;
};

/** Calm 1-line default-collapsed execution timeline (`@base-ui/react` Collapsible + rAF coalescing). */
export const ExecutionTimeline = memo(function ExecutionTimeline({
  summaryLine,
  statusLabel,
  statusTone,
  harnessLabel,
  steps = [],
  liveSteps = [],
  notice = null,
  isStreaming = false,
  canInterject = false,
  wakeRejectedCopy = null,
  settledCopy = null,
  defaultOpen = false,
  redactor,
  onInterject,
}: ExecutionTimelineProps) {
  const reducedMotion = useSilanReducedMotion();
  const [open, setOpen] = useState(defaultOpen);
  const [sandboxOpenId, setSandboxOpenId] = useState<string | null>(null);
  const [interjectOpen, setInterjectOpen] = useState(false);
  const [interjectionText, setInterjectionText] = useState("");
  const [busyAction, setBusyAction] = useState<"approve" | "pause" | null>(null);
  const [localSettled, setLocalSettled] = useState<SettledTimelineCopy | null>(null);

  const [snap, setSnap] = useState(() => ({ steps, liveSteps }));
  const rafRef = useRef<number | null>(null);
  const latestRef = useRef({ steps, liveSteps });
  latestRef.current = { steps, liveSteps };

  useEffect(() => {
    if (!isStreaming || typeof globalThis.requestAnimationFrame !== "function") {
      if (rafRef.current !== null && typeof globalThis.cancelAnimationFrame === "function") {
        globalThis.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      setSnap({ steps, liveSteps });
      return;
    }
    if (rafRef.current !== null) return;
    rafRef.current = globalThis.requestAnimationFrame(() => {
      rafRef.current = null;
      setSnap({ steps: latestRef.current.steps, liveSteps: latestRef.current.liveSteps });
    });
  }, [isStreaming, steps, liveSteps]);

  useEffect(() => () => {
    if (rafRef.current !== null && typeof globalThis.cancelAnimationFrame === "function") {
      globalThis.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const effectiveSteps = isStreaming ? snap.steps : steps;
  const effectiveLiveSteps = isStreaming ? snap.liveSteps : liveSteps;
  const effectiveSettled = settledCopy ?? localSettled;
  const showInterjectAction = Boolean(canInterject && onInterject && !effectiveSettled && !wakeRejectedCopy);

  const handleInterjectSubmit = async (approved: boolean) => {
    if (!onInterject || busyAction) return;
    setBusyAction(approved ? "approve" : "pause");
    const trimmed = interjectionText.trim();
    try {
      const res = await onInterject(approved, trimmed);
      if (res) setLocalSettled(res);
      setInterjectOpen(false);
      setInterjectionText("");
    } catch {
      /* caller surfaces error state via props */
    } finally {
      setBusyAction(null);
    }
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
            <Badge tone={statusTone} pill>{statusLabel}</Badge>
            {harnessLabel && <Badge tone="neutral" mono>{harnessLabel}</Badge>}
            {showInterjectAction && (
              <Button size="xs" variant="secondary" onClick={() => setInterjectOpen((v) => !v)}>
                <Pause size={11.5} /><span>暂停 / 插话</span>
              </Button>
            )}
          </div>
        </div>

        <Collapsible.Panel className={cn("overflow-hidden", !reducedMotion && "transition-[height,opacity] duration-fast ease-out")}>
          <div className="mt-2.5 border-t border-line-soft pt-2">
            {!effectiveSteps.length && effectiveLiveSteps.length > 0 ? (
              <ExecutionStepList steps={effectiveLiveSteps} notice={notice} isStreaming={isStreaming} compact redactor={redactor} />
            ) : effectiveSteps.length > 0 ? (
              <ol className="flex flex-col gap-1.5">
                {effectiveSteps.map((step, idx) => {
                  const isSandbox = Boolean(step.isSandbox || step.outputPreview);
                  const isSandboxOpen = sandboxOpenId === step.id;
                  const durationLabel = formatStepDuration(step.durationMs);
                  const safePreview = step.outputPreview ? applyRedactor(step.outputPreview, redactor).cleaned : "";
                  return (
                    <li key={step.id} className="flex flex-col gap-1 rounded-row bg-surface px-2.5 py-1.5 text-meta">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="font-mono text-micro text-ink-3 tabular-nums">{(step.stepIndex ?? idx) + 1}.</span>
                          <span className="truncate text-ink">{step.title}</span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {durationLabel && <span className="font-mono text-micro text-ink-3 tabular-nums">{durationLabel}</span>}
                          <Badge tone={step.statusTone}>{step.statusLabel}</Badge>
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
                          {safePreview || "沙箱复算已在受限环境中执行完毕，无额外标准输出。"}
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

      {interjectOpen && showInterjectAction && (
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

      {wakeRejectedCopy && (
        <div className="mt-2 flex items-start gap-1.5 rounded-row border border-line-amber bg-amber-tint px-2.5 py-1.5 text-meta text-ink">
          <Warning size={13.5} className="mt-0.5 shrink-0 text-amber" />
          <span>{wakeRejectedCopy}</span>
        </div>
      )}

      {effectiveSettled && (
        <div
          role={effectiveSettled.status === "failed" ? "alert" : "status"}
          className={cn(
            "mt-2 rounded-row px-2.5 py-1.5 text-meta",
            effectiveSettled.status === "failed" ? "border border-line-danger bg-red-tint text-red" : "bg-surface text-ink-2",
          )}
        >
          {effectiveSettled.text}
        </div>
      )}
    </div>
  );
});
