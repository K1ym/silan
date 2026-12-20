import { memo, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { ThinkingState } from "@/ui/ai/ThinkingState";
import { ToolChips } from "@/ui/ai/ToolChips";
import { Badge } from "@/ui/Badge";
import type { AgentToolCall } from "@/types/domain";
import { cn } from "@/lib/cn";

const MAX_HANDOFF_ENTRIES = 64;
const thinkingExpandedMap = new Map<string, boolean>();
const recentlyStreamedMap = new Map<string, number>();

function trimMap<T>(map: Map<string, T>): void {
  while (map.size > MAX_HANDOFF_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

export function thinkingFingerprint(thinking?: string): string | null {
  const trimmed = thinking?.trim();
  return trimmed ? `fp:${trimmed.length}:${trimmed.slice(0, 64)}` : null;
}

export function getThinkingExpanded(keys: readonly (string | null | undefined)[]): boolean | undefined {
  for (const k of keys) if (k && thinkingExpandedMap.has(k)) return thinkingExpandedMap.get(k);
  return undefined;
}

export function setThinkingExpanded(keys: readonly (string | null | undefined)[], expanded: boolean): void {
  for (const k of keys) {
    if (!k) continue;
    thinkingExpandedMap.delete(k);
    thinkingExpandedMap.set(k, expanded);
  }
  trimMap(thinkingExpandedMap);
}

export function markTurnStreamed(keys: readonly (string | null | undefined)[]): void {
  const now = Date.now();
  for (const k of keys) {
    if (!k) continue;
    recentlyStreamedMap.delete(k);
    recentlyStreamedMap.set(k, now);
  }
  trimMap(recentlyStreamedMap);
}

export function wasTurnRecentlyStreamed(keys: readonly (string | null | undefined)[], windowMs = 4000): boolean {
  const now = Date.now();
  for (const k of keys) {
    if (!k) continue;
    const ts = recentlyStreamedMap.get(k);
    if (ts !== undefined && now - ts <= windowMs) return true;
  }
  return false;
}

export type AgentTurnBodyProps = {
  isRole: boolean;
  showHeader: boolean;
  speakerName: string;
  speakerHandle?: string;
  autoAttachedBot?: boolean;
  headerIcon?: ReactNode;
  headerMeta?: ReactNode;
  thinking?: string;
  isStreaming?: boolean;
  hasAnswerText: boolean;
  thinkingKeys?: readonly (string | null | undefined)[];
  toolCalls?: readonly AgentToolCall[];
  animate?: boolean;
  className?: string;
  children?: ReactNode;
};

/**
 * Shared visual anatomy for BOTH `StreamingTurnRow` and `CommittedTurnRow`:
 * unified `gap-2.5` spacing, identical header rules, and live -> committed ThinkingState handoff.
 */
export const AgentTurnBody = memo(function AgentTurnBody({
  isRole, showHeader, speakerName, speakerHandle, autoAttachedBot = false,
  headerIcon, headerMeta, thinking, isStreaming = false, hasAnswerText,
  thinkingKeys, toolCalls, animate = false, className, children,
}: AgentTurnBodyProps) {
  const allKeys = useMemo(() => [...(thinkingKeys ?? []), thinkingFingerprint(thinking)], [thinkingKeys, thinking]);
  const [expandedOverride, setExpandedOverride] = useState<boolean | undefined>(() => getThinkingExpanded(allKeys));

  useEffect(() => {
    if (expandedOverride !== undefined) setThinkingExpanded(allKeys, expandedOverride);
    else {
      const existing = getThinkingExpanded(allKeys);
      if (existing !== undefined) setExpandedOverride(existing);
    }
  }, [allKeys, expandedOverride]);

  const handleThinkingToggle = useCallback((next: boolean) => {
    setExpandedOverride(next);
    setThinkingExpanded(allKeys, next);
  }, [allKeys]);

  return (
    <div className={cn("group/turn flex flex-col gap-2.5", animate && "anim-fade-up", isRole && "border-l-2 border-line-strong pl-4", className)}>
      {showHeader && (
        <div className="flex flex-wrap items-center gap-2 text-ui">
          {headerIcon}
          <span className="font-medium text-ink">{speakerName}</span>
          {speakerHandle && <span className="font-mono text-meta text-ink-3">{speakerHandle}</span>}
          {autoAttachedBot && <Badge tone="accent">已自动挂载</Badge>}
          {headerMeta}
        </div>
      )}
      {thinking && (
        <ThinkingState thinking={thinking} isStreaming={isStreaming} hasAnswerText={hasAnswerText} expanded={expandedOverride} onToggle={handleThinkingToggle} />
      )}
      {toolCalls && toolCalls.length > 0 && <ToolChips toolCalls={toolCalls} />}
      {children}
    </div>
  );
});
