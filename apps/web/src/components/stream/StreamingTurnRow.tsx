import { memo, useMemo } from "react";
import { LoadingState } from "@/ui/ai/LoadingState";
import { StreamingText } from "@/ui/ai/StreamingText";
import { ThinkingState } from "@/ui/ai/ThinkingState";
import { ToolChips } from "@/ui/ai/ToolChips";
import { useStreamStore, type StreamingToolCall } from "@/stores/useStreamStore";
import { AgentTotem } from "@/ui/AgentTotem";
import { SilanLogo } from "@/ui/SilanLogo";
import type { AgentToolCall, Persona } from "@/types/domain";
import { cn } from "@/lib/cn";

function toAgentToolCall(tc: StreamingToolCall): AgentToolCall {
  const status =
    tc.status === "done"
      ? "completed"
      : tc.status === "error"
        ? "failed"
        : tc.status === "running"
          ? "running"
          : "requested";
  return { id: tc.id, name: tc.name, arguments: tc.args, status };
}

/**
 * Live Streaming Turn Row mounted strictly OUTSIDE `@tanstack/react-virtual`.
 * Subscribes ONLY to `useStreamStore((s) => s.buffers[threadId])` so high-frequency
 * SSE token updates trigger `0` historical turn, sidebar, or topbar re-renders.
 */
export const StreamingTurnRow = memo(function StreamingTurnRow({
  threadId,
  inFlight,
  onSelectCitation,
}: {
  threadId: string | null;
  inFlight: { prompt: string; speaker: Persona; spaceId: string | null; startedAtMs: number } | null;
  onSelectCitation?: (citationId: string) => void;
}) {
  const buffer = useStreamStore((s) => (threadId ? s.buffers[threadId] : undefined));
  const hasStream = Boolean(
    buffer && (buffer.status === "streaming" || buffer.text || buffer.thinking || buffer.toolCalls.length > 0 || buffer.error),
  );
  const mappedTools = useMemo(
    () => (buffer && buffer.toolCalls.length > 0 ? buffer.toolCalls.map(toAgentToolCall) : []),
    [buffer?.toolCalls],
  );

  if (!inFlight && !hasStream) return null;

  const speaker = inFlight?.speaker;
  const isStreaming = buffer?.status === "streaming" || Boolean(inFlight && !buffer);
  const hasAnyContent = Boolean(buffer?.text || buffer?.thinking || mappedTools.length > 0 || buffer?.error);
  const statusLabel = buffer?.status === "error"
    ? "未完成"
    : mappedTools.some((t) => t.status === "running")
      ? "处理中"
      : mappedTools.some((t) => t.status === "requested")
        ? "等待工具处理"
        : "思考中";

  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        "anim-fade-in flex flex-col gap-2 py-1",
        speaker?.isRole && "border-l-2 border-line-strong pl-4",
      )}
    >
      <div className="flex items-center gap-2.5 text-ui text-ink-3">
        {speaker?.isRole ? (
          <AgentTotem
            seed={speaker.botId ?? speaker.id}
            size={24}
            state={isStreaming ? "thinking" : "idle"}
          />
        ) : (
          <SilanLogo
            size={24}
            variant="quarter-glass"
            state={isStreaming ? "thinking" : "idle"}
            className="shrink-0"
          />
        )}
        <span className="font-medium text-ink">{speaker?.name ?? "Silan"}</span>
        {isStreaming && <span className="text-meta text-ink-3">{statusLabel}</span>}
      </div>

      {isStreaming && !hasAnyContent && <LoadingState label="正在等待回应…" compact />}

      {buffer?.thinking && (
        <ThinkingState
          thinking={buffer.thinking}
          isStreaming={isStreaming}
          hasAnswerText={Boolean(buffer.text)}
        />
      )}

      {mappedTools.length > 0 && <ToolChips toolCalls={mappedTools} />}

      {buffer?.text && (
        <StreamingText
          content={buffer.text}
          isStreaming={buffer.status === "streaming"}
          onSelectCitation={onSelectCitation}
        />
      )}

      {buffer?.status === "error" && buffer.error && (
        <div className="rounded-row border border-line-danger bg-red-tint px-3 py-2 text-meta text-ink">
          未完成：{buffer.error}
        </div>
      )}
    </div>
  );
});
