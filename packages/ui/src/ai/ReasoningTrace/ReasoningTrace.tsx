import { useEffect, useRef, useState } from "react";
import { Streamdown } from "streamdown";
import { cjk } from "@streamdown/cjk";
import { Icon } from "../../components/Icon/Icon.tsx";
import { cn } from "../../lib/cn.ts";
import { BaseCollapsible } from "../../primitives/BaseCollapsible.tsx";

export interface ReasoningTraceProps {
  readonly content: string;
  readonly isStreaming?: boolean;
  readonly durationMs?: number;
  readonly defaultOpen?: boolean;
  readonly className?: string;
}

const REASONING_PLUGINS = { cjk };

function formatDuration(ms?: number): string {
  if (!ms || ms < 100) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)} 秒`;
}

/**
 * Calm, non-oscillating reasoning trace:
 * Opens smoothly once when thinking begins, stays steady at compact height across
 * intermediate tool calls without bouncing open/closed, and folds once when answer text starts.
 */
export function ReasoningTrace({
  content,
  isStreaming = false,
  durationMs,
  defaultOpen = false,
  className,
}: ReasoningTraceProps) {
  const [open, setOpen] = useState(defaultOpen || isStreaming);
  const prevStreamingRef = useRef(isStreaming);
  const hasAutoSettledRef = useRef(false);
  const userToggledRef = useRef(false);

  useEffect(() => {
    if (!content.trim() && isStreaming) {
      hasAutoSettledRef.current = false;
      userToggledRef.current = false;
    }

    if (isStreaming && !prevStreamingRef.current) {
      if (!hasAutoSettledRef.current && !userToggledRef.current) {
        setOpen(true);
      }
    } else if (!isStreaming && prevStreamingRef.current) {
      hasAutoSettledRef.current = true;
      if (!userToggledRef.current && !defaultOpen) {
        setOpen(false);
      }
    }

    prevStreamingRef.current = isStreaming;
  }, [content, defaultOpen, isStreaming]);

  if (!content.trim() && !isStreaming) return null;

  const durationText = formatDuration(durationMs);

  return (
    <BaseCollapsible
      open={open}
      onOpenChange={(next) => {
        userToggledRef.current = true;
        setOpen(next);
      }}
      className={cn("group/reasoning", className)}
      triggerClassName="h-6 text-micro text-ink-muted hover:text-ink-secondary inline-flex items-center gap-1.5 transition-colors cursor-pointer select-none"
      trigger={
        <>
          <Icon
            name="brain"
            size={12}
            className={cn("shrink-0", isStreaming ? "text-accent" : "text-ink-muted")}
          />
          {isStreaming ? (
            <span className="silan-shimmer font-medium">正在思考…</span>
          ) : (
            <span className="font-medium">
              {durationText ? `已思考 ${durationText}` : "查看思考过程"}
            </span>
          )}
          <Icon
            name="chevronRight"
            size={12}
            className={cn(
              "shrink-0 opacity-70 transition-transform duration-150",
              open && "rotate-90",
            )}
          />
        </>
      }
      panelClassName="pt-0.5 pb-1"
    >
      <div className="rounded-none border-l-2 border-hairline pl-3 my-1.5 text-caption text-ink-secondary space-y-1.5 max-h-[168px] overflow-y-auto">
        {content.trim() ? (
          <Streamdown plugins={REASONING_PLUGINS} isAnimating={isStreaming}>
            {content}
          </Streamdown>
        ) : (
          <span className="text-ink-muted">正在梳理上下文与核对前提…</span>
        )}
      </div>
    </BaseCollapsible>
  );
}
