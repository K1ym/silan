import { memo, useEffect, useMemo } from "react";
import { AgentTurnBody, markTurnStreamed } from "@/components/stream/AgentTurnBody";
import { LoadingState } from "@/ui/ai/LoadingState";
import { S2ExecutionTimeline } from "@/ui/ai/S2ExecutionTimeline";
import { S2LiveStepList } from "@/ui/ai/S2LiveStepList";
import { StreamingText } from "@/ui/ai/StreamingText";
import { isS2ToolName } from "@/lib/s2TimelineSummary";
import { useStreamStore, deriveStreamPhase, type StreamingToolCall, type StreamTurnPhase } from "@/stores/useStreamStore";
import { AgentTotem } from "@/ui/AgentTotem";
import { SilanLogo, type SilanMotionState } from "@/ui/SilanLogo";
import type { AgentToolCall, Persona } from "@/types/domain";

export { deriveStreamPhase, type StreamTurnPhase };

const PHASE_COPY: Record<StreamTurnPhase, { visible: string; announce: string }> = {
  waiting: { visible: "正在等待回应…", announce: "正在等待回应" },
  thinking: { visible: "思考中", announce: "正在思考" },
  working: { visible: "处理中", announce: "正在处理工具" },
  streaming: { visible: "", announce: "正在生成回复" },
  error: { visible: "未完成", announce: "回应未完成" },
};

function toAgentToolCall(tc: StreamingToolCall): AgentToolCall {
  const status =
    tc.status === "done"
      ? "completed"
      : tc.status === "error"
        ? "failed"
        : tc.status === "running"
          ? "running"
          : "requested";
  return { id: tc.id, name: tc.name, arguments: tc.args, status, resultPreview: tc.resultPreview };
}

/**
 * Live Streaming Turn Row mounted strictly OUTSIDE `@tanstack/react-virtual`.
 * Subscribes ONLY to `useStreamStore((s) => s.buffers[threadId])` so high-frequency
 * SSE token updates trigger `0` historical turn, sidebar, or topbar re-renders.
 * Uses ONE non-nested sr-only `role="status"` announcing discrete phases only (Codex Bug #7).
 */
export const StreamingTurnRow = memo(function StreamingTurnRow({
  threadId,
  inFlight,
  multiSpeaker = false,
  onSelectCitation,
}: {
  threadId: string | null;
  inFlight: { prompt: string; speaker: Persona; spaceId: string | null; startedAtMs: number } | null;
  multiSpeaker?: boolean;
  onSelectCitation?: (citationId: string) => void;
}) {
  const buffer = useStreamStore((s) => (threadId ? s.buffers[threadId] : undefined));
  const liveSteps = buffer?.liveSteps ?? [];
  const runtimeNotice = buffer?.runtimeNotice ?? null;
  const hasStream = Boolean(
    buffer &&
      (buffer.status === "streaming" ||
        buffer.text ||
        buffer.thinking ||
        buffer.toolCalls.length > 0 ||
        liveSteps.length > 0 ||
        runtimeNotice ||
        buffer.error),
  );
  const mappedTools = useMemo(
    () => (buffer && buffer.toolCalls.length > 0 ? buffer.toolCalls.map(toAgentToolCall) : []),
    [buffer?.toolCalls],
  );
  const hasS2Tools = useMemo(() => mappedTools.some((t) => isS2ToolName(t.name)), [mappedTools]);
  const nonS2Tools = useMemo(
    () => (hasS2Tools ? mappedTools.filter((t) => !isS2ToolName(t.name)) : mappedTools),
    [hasS2Tools, mappedTools],
  );
  const thinkingKeys = useMemo(
    () => [buffer?.turnId, threadId ? `stream:${threadId}` : null],
    [buffer?.turnId, threadId],
  );

  useEffect(() => {
    if (!inFlight && !hasStream) return;
    markTurnStreamed([buffer?.turnId, threadId ? `thread:${threadId}` : null]);
  }, [inFlight, hasStream, buffer?.turnId, threadId]);

  if (!inFlight && !hasStream) return null;

  const speaker = inFlight?.speaker;
  const isRole = Boolean(speaker?.isRole);
  const isStreaming = buffer?.status === "streaming" || Boolean(inFlight && !buffer);
  const phase = deriveStreamPhase({
    status: buffer?.status,
    text: buffer?.text,
    thinking: buffer?.thinking,
    toolCalls: mappedTools,
    liveSteps,
  });

  // Stop Forget-Me-Not / totem thinking animation immediately once prose text begins streaming.
  const logoState: SilanMotionState =
    phase === "streaming" || phase === "error" || !isStreaming
      ? "idle"
      : phase === "working"
        ? "working"
        : "thinking";
  const showHeader = isRole || multiSpeaker || Boolean(speaker?.handle && speaker.handle !== "@silan");
  const showWaitingLine = isStreaming && phase === "waiting";
  const showQuietPhaseMark = !showHeader && isStreaming && (phase === "waiting" || phase === "thinking" || phase === "working");
  const workingLabel =
    mappedTools.some((t) => t.status === "running") || liveSteps.some((s) => s.status === "running")
      ? "处理中"
      : "等待工具处理";
  const visiblePhaseLabel = phase === "working" ? workingLabel : PHASE_COPY[phase].visible;

  return (
    <div className="anim-fade-in">
      <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {PHASE_COPY[phase].announce}
      </span>

      <AgentTurnBody
        isRole={isRole}
        showHeader={showHeader}
        speakerName={speaker?.name ?? "Silan"}
        speakerHandle={speaker?.isRole ? speaker.handle : undefined}
        headerIcon={
          isRole ? (
            <AgentTotem seed={speaker?.botId ?? speaker?.id ?? "bot"} size={22} state={logoState === "working" ? "thinking" : logoState} />
          ) : (
            <SilanLogo size={20} variant="quarter-glass" state={logoState} className="shrink-0" />
          )
        }
        headerMeta={
          isStreaming && phase !== "streaming" ? (
            <span className="text-meta text-ink-3">{visiblePhaseLabel}</span>
          ) : null
        }
        thinking={buffer?.thinking}
        isStreaming={isStreaming}
        hasAnswerText={Boolean(buffer?.text)}
        thinkingKeys={thinkingKeys}
        toolCalls={nonS2Tools}
      >
        {hasS2Tools && (
          <S2ExecutionTimeline
            liveTools={mappedTools}
            liveSteps={liveSteps}
            runtimeNotice={runtimeNotice}
            isStreaming={isStreaming}
            harness={speaker?.harness ?? "s2"}
            spaceId={inFlight?.spaceId ?? buffer?.spaceId ?? null}
          />
        )}

        {!hasS2Tools && (liveSteps.length > 0 || runtimeNotice) && (
          <S2LiveStepList steps={liveSteps} notice={runtimeNotice} isStreaming={isStreaming} />
        )}

        {showQuietPhaseMark && (
          <div className="flex items-center gap-2 text-meta text-ink-3">
            <SilanLogo size={20} variant="quarter-glass" state={logoState} className="shrink-0" />
            <span>{visiblePhaseLabel}</span>
          </div>
        )}

        {showHeader && showWaitingLine && <LoadingState label="正在等待回应…" compact />}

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
      </AgentTurnBody>
    </div>
  );
});
