import { memo, useMemo, type ReactNode } from "react";
import {
  AgentTurnBody as UiAgentTurnBody,
  getThinkingExpanded,
  markTurnStreamed,
  setThinkingExpanded,
  thinkingFingerprint,
  wasTurnRecentlyStreamed,
  type ToolCallDisplayItem,
} from "@silan/ui/ai";
import { formatToolDetail, formatToolLabel, resolveToolDisplayName } from "@/ui/ai/ToolChips";
import { redactAllSecrets } from "@/lib/promptHelpers";
import type { AgentToolCall } from "@/types/domain";

export {
  getThinkingExpanded,
  markTurnStreamed,
  setThinkingExpanded,
  thinkingFingerprint,
  wasTurnRecentlyStreamed,
};

const READ_KIND_RE = /^(?:read|list|search|recall|query|get|fetch|open|retrieve)_|^memory_search$/i;

function toToolDisplayItem(tc: AgentToolCall, idx: number): ToolCallDisplayItem {
  return {
    key: tc.id ?? `${tc.name}-${idx}`,
    name: tc.name,
    label: formatToolLabel(tc),
    groupName: resolveToolDisplayName(tc.name),
    isReadKind: READ_KIND_RE.test(tc.name),
    status: tc.status,
    argsDetail: tc.arguments && Object.keys(tc.arguments).length > 0 ? formatToolDetail(tc.arguments) : null,
    resultDetail: formatToolDetail(tc.resultPreview),
  };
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

/** Thin domain adapter mapping `AgentToolCall[]` into pure `@silan/ui/ai` `AgentTurnBody`. */
export const AgentTurnBody = memo(function AgentTurnBody({ toolCalls, ...rest }: AgentTurnBodyProps) {
  const mappedTools = useMemo<ToolCallDisplayItem[] | undefined>(
    () => (toolCalls && toolCalls.length > 0 ? toolCalls.map(toToolDisplayItem) : undefined),
    [toolCalls],
  );
  return <UiAgentTurnBody {...rest} toolCalls={mappedTools} redactor={redactAllSecrets} />;
});
