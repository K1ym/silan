import { useEffect, useState } from "react";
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
 * Adapted from prompt-kit's MIT `Reasoning` + `TextShimmer` on native Base UI Collapsible:
 * Auto-opens smoothly while thinking streams, then auto-folds into a whisper-quiet single row.
 */
export function ReasoningTrace({
  content,
  isStreaming = false,
  durationMs,
  defaultOpen = false,
  className,
}: ReasoningTraceProps) {
  const [open, setOpen] = useState(defaultOpen || isStreaming);
  const [wasAutoOpened, setWasAutoOpened] = useState(isStreaming);

  useEffect(() => {
    if (isStreaming && !wasAutoOpened) {
      setOpen(true);
      setWasAutoOpened(true);
    } else if (!isStreaming && wasAutoOpened) {
      setOpen(false);
      setWasAutoOpened(false);
    }
  }, [isStreaming, wasAutoOpened]);

  if (!content.trim() && !isStreaming) return null;

  const durationText = formatDuration(durationMs);

  return (
    <BaseCollapsible
      open={open}
      onOpenChange={setOpen}
      className={cn("group/reasoning", className)}
      triggerClassName="inline-flex items-center gap-2 py-1 text-caption text-ink-muted hover:text-ink transition-colors select-none"
      trigger={
        <>
          <Icon
            name="sparkles"
            size="sm"
            className={cn("shrink-0", isStreaming ? "text-accent" : "opacity-75")}
          />
          {isStreaming ? (
            <span className="silan-shimmer font-medium">正在思考…</span>
          ) : (
            <span className="font-medium">
              {durationText ? `已思考 ${durationText}` : "查看思考过程"}
            </span>
          )}
          <Icon
            name="chevronDown"
            size="sm"
            className={cn(
              "shrink-0 opacity-65 transition-transform duration-150",
              open && "rotate-180",
            )}
          />
        </>
      }
      panelClassName="pt-2 pb-1"
    >
      <div className="border-l border-subtle pl-4 text-caption text-ink-secondary space-y-2 max-h-[256px] overflow-y-auto">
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
