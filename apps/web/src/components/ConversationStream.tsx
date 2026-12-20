import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useStickToBottom } from "use-stick-to-bottom";
import { ArrowDown, GearSix } from "@/ui/icons";
import { StreamingMarkdown } from "@/components/stream/StreamingMarkdown";
import { StreamingTurnRow } from "@/components/stream/StreamingTurnRow";
import { TurnActions } from "@/components/stream/TurnChrome";
import { LoadingState } from "@/ui/ai/LoadingState";
import { ThinkingState } from "@/ui/ai/ThinkingState";
import { ToolChips } from "@/ui/ai/ToolChips";
import { Badge } from "@/ui/Badge";
import { SilanLogo } from "@/ui/SilanLogo";
import { useSilanReducedMotion } from "@/ui/SilanMotionProvider";
import { SilanUiIcon } from "@/ui/SilanUiIcon";
import type { ConversationTurn, Persona, TurnSaveMeta } from "@/types/domain";
import { cn } from "@/lib/cn";

export type { ConversationTurn, TurnSaveMeta };

function emptyReplyHint(stopReason?: string): string {
  if (stopReason === "toolUse") return "（模型请求了工具调用，未附带额外正文）";
  if (stopReason && stopReason !== "stop" && stopReason !== "end_turn") return `（停止原因：${stopReason}）`;
  return "";
}

const CommittedTurnRow = memo(function CommittedTurnRow({
  turn, showSpeaker, animate, onSaveToNote, onRecordRuling, onRecordMemory,
  onInspectCitations, onOpenSettings, onMenuOpenChange, onNotify,
}: {
  turn: ConversationTurn;
  showSpeaker: boolean;
  animate: boolean;
  onSaveToNote: (turn: Extract<ConversationTurn, { role: "agent" }>) => Promise<boolean>;
  onRecordRuling: (chosen: string, flipCondition: string, meta?: TurnSaveMeta) => Promise<boolean>;
  onRecordMemory: (quote: string, meta?: TurnSaveMeta) => Promise<boolean>;
  onInspectCitations: (turnId: string) => void;
  onOpenSettings: () => void;
  onMenuOpenChange: (turnId: string, open: boolean) => void;
  onNotify?: (msg: string) => void;
}) {
  const handleMenuChange = useCallback((open: boolean) => onMenuOpenChange(turn.id, open), [onMenuOpenChange, turn.id]);
  const handleSelectCitation = useCallback(() => onInspectCitations(turn.id), [onInspectCitations, turn.id]);

  if (turn.role === "user") {
    return (
      <div className={cn(animate && "anim-fade-up", "flex min-w-0 flex-col items-end gap-1.5 pl-12 max-sm:pl-4")}>
        {turn.chips && turn.chips.length > 0 && (
          <div className="flex flex-wrap justify-end gap-1.5">
            {turn.chips.map((c) => (
              <span key={c.id} className="inline-flex h-6 items-center rounded-badge bg-surface px-2 text-meta text-ink-2 shadow-hairline">
                {c.label}
              </span>
            ))}
          </div>
        )}
        {turn.text && (
          <div className="min-w-0 max-w-[88%] whitespace-pre-wrap [overflow-wrap:anywhere] rounded-drawer bg-bubble px-3.5 py-2.5 text-base leading-composer text-pretty text-ink">
            {turn.text}
          </div>
        )}
      </div>
    );
  }

  const isLocalOnly = turn.content.kind === "local-context";
  const answerText = turn.content.kind === "answer" ? turn.content.text : "";
  const hasAnswerText = answerText.trim().length > 0;
  const quoteSeed = hasAnswerText
    ? answerText
    : turn.citations.map((c) => `${c.title}：${c.evidenceQuote}`).join("；");

  return (
    <div className={cn(animate && "anim-fade-up", "flex flex-col", turn.isRole && "border-l-2 border-line-strong pl-4")}>
      {showSpeaker && (
        <div className="mb-1.5 flex flex-wrap items-center gap-2 text-ui">
          <span className="font-medium text-ink">{turn.speaker}</span>
          {turn.speakerHandle && <span className="font-mono text-meta text-ink-3">{turn.speakerHandle}</span>}
          {turn.autoAttachedBot && <Badge tone="accent">已自动挂载</Badge>}
        </div>
      )}

      {turn.thinking && (
        <ThinkingState thinking={turn.thinking} isStreaming={false} hasAnswerText={hasAnswerText} />
      )}

      {turn.toolCalls && turn.toolCalls.length > 0 && <ToolChips toolCalls={turn.toolCalls} />}

      {isLocalOnly && turn.content.kind === "local-context" ? (
        <div className="mat-card rounded-card p-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="text-ui font-medium text-ink">本轮仅整理了本地语境</div>
              <p className="mt-1 text-meta leading-relaxed text-ink-3">
                尚未配置模型通道，未发起云端推理。本地文档、记忆与检索均已就绪
                {turn.content.citationCount > 0 ? `，本次命中 ${turn.content.citationCount} 条记忆引用。` : "。"}
              </p>
            </div>
            <SilanLogo size={24} variant="quarter-glass" state="idle" className="shrink-0" />
          </div>
          {turn.citations.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {turn.citations.slice(0, 4).map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={handleSelectCitation}
                  className="inline-flex max-w-full items-center gap-1 rounded-badge bg-page px-2 py-1 text-meta text-ink-2 shadow-hairline transition-colors hover:bg-hover hover:text-ink"
                >
                  <span className="size-1.5 shrink-0 rounded-full bg-accent" />
                  <span className="truncate">{c.title}</span>
                </button>
              ))}
            </div>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line-soft pt-2.5">
            {turn.citations.length > 0 && (
              <button
                type="button"
                onClick={handleSelectCitation}
                className="inline-flex h-7 items-center gap-1 rounded-control px-2 text-meta font-medium text-ink-2 transition-colors hover:bg-hover hover:text-ink"
              >
                <SilanUiIcon name="citation" size={13} />
                <span>记忆引用 ({turn.citations.length})</span>
              </button>
            )}
            <button
              type="button"
              onClick={onOpenSettings}
              className="inline-flex h-7 items-center gap-1 rounded-control bg-accent-tint px-2.5 text-meta font-medium text-accent-ink transition-opacity hover:opacity-90"
            >
              <GearSix size={12.5} />
              <span>配置模型路由</span>
            </button>
          </div>
        </div>
      ) : hasAnswerText ? (
        <StreamingMarkdown content={answerText} onSelectCitation={handleSelectCitation} />
      ) : (
        <div className="rounded-row border border-line-soft bg-canvas px-3 py-2 text-meta text-ink-3">
          本轮未返回正文回复{emptyReplyHint(turn.stopReason)}
        </div>
      )}

      {!isLocalOnly && (
        <TurnActions
          turn={turn}
          quoteSeed={quoteSeed}
          onSaveToNote={onSaveToNote}
          onRecordRuling={onRecordRuling}
          onRecordMemory={onRecordMemory}
          onInspectCitations={onInspectCitations}
          onMenuOpenChange={handleMenuChange}
          onNotify={onNotify}
        />
      )}
    </div>
  );
});

export function ConversationStream({
  turns, inFlight, loadingThread = false, threadId = null, scrollContainerRef,
  onSaveToNote, onRecordRuling, onRecordMemory, onInspectCitations, onOpenSettings, onNotify,
}: {
  turns: ConversationTurn[];
  inFlight: { prompt: string; speaker: Persona; spaceId: string | null; startedAtMs: number } | null;
  loadingThread?: boolean;
  threadId?: string | null;
  scrollContainerRef?: React.RefObject<HTMLDivElement | null>;
  onSaveToNote: (turn: Extract<ConversationTurn, { role: "agent" }>) => Promise<boolean>;
  onRecordRuling: (chosen: string, flipCondition: string, meta?: TurnSaveMeta) => Promise<boolean>;
  onRecordMemory: (quote: string, meta?: TurnSaveMeta) => Promise<boolean>;
  onInspectCitations: (turnId: string) => void;
  onOpenSettings: () => void;
  onNotify?: (msg: string) => void;
}) {
  const reducedMotion = useSilanReducedMotion();
  const { scrollRef, contentRef, isAtBottom, scrollToBottom } = useStickToBottom({
    initial: reducedMotion ? "instant" : "smooth",
    resize: "instant",
  });
  const scrollElRef = useRef<HTMLDivElement | null>(null);
  const isAtBottomRef = useRef(isAtBottom);
  isAtBottomRef.current = isAtBottom;
  const seenTurnIdsRef = useRef<Set<string>>(new Set());
  const [openMenuTurnId, setOpenMenuTurnId] = useState<string | null>(null);

  const handleRowMenuOpenChange = useCallback((turnId: string, open: boolean) => {
    setOpenMenuTurnId((cur) => (open ? turnId : cur === turnId ? null : cur));
  }, []);

  const handleLiveCitation = useCallback(() => {
    onNotify?.("本轮回复生成完成后可在右侧工作面查看完整记忆引用");
  }, [onNotify]);

  useEffect(() => {
    for (const t of turns) seenTurnIdsRef.current.add(t.id);
  }, [turns]);

  const attachScrollRef = useCallback(
    (el: HTMLDivElement | null) => {
      scrollElRef.current = el;
      scrollRef(el);
      if (scrollContainerRef) scrollContainerRef.current = el;
    },
    [scrollRef, scrollContainerRef],
  );

  const multiSpeaker = useMemo(() => {
    const names = new Set<string>();
    for (const t of turns) if (t.role === "agent") names.add(t.speaker);
    return names.size > 1;
  }, [turns]);

  const virtualizer = useVirtualizer({
    count: turns.length,
    getScrollElement: () => scrollElRef.current,
    estimateSize: () => 148,
    overscan: 6,
    getItemKey: (index) => turns[index]?.id ?? index,
  });

  useEffect(() => {
    if (isAtBottomRef.current && (turns.length > 0 || inFlight)) {
      void scrollToBottom({ animation: reducedMotion ? "instant" : "smooth", preserveScrollPosition: true });
    }
  }, [turns.length, inFlight, reducedMotion, scrollToBottom]);

  const virtualItems = virtualizer.getVirtualItems();

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div ref={attachScrollRef} className="min-h-0 flex-1 overflow-y-auto">
        <div ref={contentRef} className="mx-auto flex w-full max-w-[708px] flex-col gap-6 px-5 pt-3 pb-6 md:px-6">
          {loadingThread && turns.length === 0 && !inFlight && (
            <div className="flex justify-center py-8">
              <LoadingState label="正在加载历史对话…" />
            </div>
          )}

          {turns.length > 0 && (
            <div style={{ height: `${virtualizer.getTotalSize()}px`, position: "relative", width: "100%" }}>
              {virtualItems.map((vRow) => {
                const turn = turns[vRow.index];
                if (!turn) return null;
                return (
                  <div
                    key={vRow.key}
                    data-index={vRow.index}
                    ref={virtualizer.measureElement}
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      transform: `translateY(${vRow.start}px)`,
                      zIndex: openMenuTurnId === turn.id ? 25 : undefined,
                    }}
                    className="pb-6"
                  >
                    <CommittedTurnRow
                      turn={turn}
                      showSpeaker={turn.role === "agent" && (turn.isRole || multiSpeaker || Boolean(turn.speakerHandle))}
                      animate={!seenTurnIdsRef.current.has(turn.id)}
                      onSaveToNote={onSaveToNote}
                      onRecordRuling={onRecordRuling}
                      onRecordMemory={onRecordMemory}
                      onInspectCitations={onInspectCitations}
                      onOpenSettings={onOpenSettings}
                      onMenuOpenChange={handleRowMenuOpenChange}
                      onNotify={onNotify}
                    />
                  </div>
                );
              })}
            </div>
          )}

          <StreamingTurnRow threadId={threadId} inFlight={inFlight} onSelectCitation={handleLiveCitation} />
        </div>
      </div>

      {!isAtBottom && (turns.length > 0 || inFlight) && (
        <button
          type="button"
          aria-label="回到底部"
          onClick={() => void scrollToBottom({ animation: reducedMotion ? "instant" : "smooth" })}
          className="mat-glass-chrome anim-pop-in absolute right-5 bottom-4 z-10 inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-meta font-medium text-ink transition-opacity hover:opacity-90"
        >
          <ArrowDown size={13} />
          <span>回到底部</span>
        </button>
      )}
    </div>
  );
}
