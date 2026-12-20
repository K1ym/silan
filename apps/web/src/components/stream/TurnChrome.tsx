import { useEffect, useRef, useState } from "react";
import { CaretDown, CaretRight, Check, DotsThree, Wrench } from "@/ui/icons";
import { SilanUiIcon } from "@/ui/SilanUiIcon";
import { Input } from "@/ui/Input";
import { redactAllSecrets } from "@/lib/promptHelpers";
import type { StreamingToolCall } from "@/stores/useStreamStore";
import type { ConversationTurn, TurnSaveMeta } from "@/types/domain";
import { cn } from "@/lib/cn";

export function ThinkingDisclosure({
  thinking,
  isStreaming = false,
}: {
  thinking: string;
  isStreaming?: boolean;
}) {
  const [open, setOpen] = useState(isStreaming);
  if (!thinking.trim()) return null;

  return (
    <div className="mb-2 rounded-row border border-line-soft bg-canvas">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center gap-1.5 px-3 py-1.5 text-left text-meta text-ink-3 transition-colors hover:text-ink"
      >
        {open ? <CaretDown size={12} /> : <CaretRight size={12} />}
        <SilanUiIcon name="deliberate" size={12.5} />
        <span>{isStreaming ? "思考中" : "思考过程"}</span>
      </button>
      {open && (
        <div className="border-t border-line-soft px-3 py-2 whitespace-pre-wrap text-meta leading-prose text-ink-3">
          {thinking}
        </div>
      )}
    </div>
  );
}

const TOOL_STATUS_COPY: Record<NonNullable<StreamingToolCall["status"]>, { label: string; dot: string }> = {
  running: { label: "处理中", dot: "bg-accent" },
  done: { label: "已完成", dot: "bg-green" },
  error: { label: "未完成", dot: "bg-red" },
};

export function ToolActivityRow({ toolCall }: { toolCall: StreamingToolCall }) {
  const status = TOOL_STATUS_COPY[toolCall.status ?? "running"];
  return (
    <div className="flex items-center justify-between gap-2 border-b border-line-soft py-1.5 text-meta text-ink-3">
      <span className="inline-flex min-w-0 items-center gap-1.5">
        <Wrench size={12.5} className="shrink-0 text-ink-4" />
        <span className="truncate font-mono text-ink-2">{toolCall.name}</span>
      </span>
      <span className="inline-flex shrink-0 items-center gap-1.5 text-micro text-ink-3">
        <span aria-hidden className={cn("size-1.5 rounded-full", status.dot)} />
        <span>{status.label}</span>
      </span>
    </div>
  );
}

export function TurnActions({
  turn,
  quoteSeed,
  onSaveToNote,
  onRecordRuling,
  onRecordMemory,
  onInspectCitations,
  onMenuOpenChange,
  onNotify,
}: {
  turn: Extract<ConversationTurn, { role: "agent" }>;
  quoteSeed: string;
  onSaveToNote: (turn: Extract<ConversationTurn, { role: "agent" }>) => Promise<boolean>;
  onRecordRuling: (chosen: string, flipCondition: string, meta?: TurnSaveMeta) => Promise<boolean>;
  onRecordMemory: (quote: string, meta?: TurnSaveMeta) => Promise<boolean>;
  onInspectCitations: (turnId: string) => void;
  onMenuOpenChange?: (open: boolean) => void;
  onNotify?: (msg: string) => void;
}) {
  const [saved, setSaved] = useState(false);
  const [savingNote, setSavingNote] = useState(false);
  const [rulingOpen, setRulingOpen] = useState(false);
  const [rulingDone, setRulingDone] = useState(false);
  const [rulingText, setRulingText] = useState("");
  const [flipText, setFlipText] = useState("");
  const [memDone, setMemDone] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    onMenuOpenChange?.(moreOpen);
    return () => { if (moreOpen) onMenuOpenChange?.(false); };
  }, [moreOpen, onMenuOpenChange]);

  useEffect(() => {
    if (!moreOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMoreOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [moreOpen]);

  const triggerSaveNote = async () => {
    if (savingNote || saved) return;
    setSavingNote(true);
    const ok = await onSaveToNote(turn);
    setSavingNote(false);
    if (ok) setSaved(true);
  };

  const triggerMemory = async () => {
    const meta: TurnSaveMeta = {
      spaceId: turn.turnSpaceId,
      botId: turn.speakerBotId,
      isRole: turn.isRole,
      speakerName: turn.speaker,
    };
    const ok = await onRecordMemory(quoteSeed.slice(0, 120), meta);
    if (ok) setMemDone(true);
    setMoreOpen(false);
  };

  const openRuling = () => {
    if (!rulingOpen && !rulingText) setRulingText(quoteSeed.split(/[。\n]/)[0]?.slice(0, 60) ?? "");
    setRulingOpen((v) => !v);
  };

  return (
    <>
      <div className="turn-actions-wrap relative mt-2.5">
        <div className="flex flex-nowrap items-center gap-1 text-meta text-ink-3">
          {turn.citations.length > 0 && (
            <button
              type="button"
              aria-label={`查看本轮 ${turn.citations.length} 条记忆引用`}
              onClick={() => onInspectCitations(turn.id)}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-control px-2 text-ink-3 transition-colors hover:bg-hover hover:text-ink"
            >
              <SilanUiIcon name="citation" size={13} />
              <span className="tabular-nums">记忆引用 {turn.citations.length}</span>
            </button>
          )}
          {turn.turnSpaceId && (
            <button
              type="button"
              disabled={savingNote}
              onClick={() => void triggerSaveNote()}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-control px-2 text-ink-3 transition-colors hover:bg-hover hover:text-ink disabled:opacity-50"
            >
              {saved ? <Check size={12.5} weight="bold" className="text-green" /> : <SilanUiIcon name="dynamic-note" size={13} />}
              <span>{saved ? "已沉淀" : "沉淀为动态笔记"}</span>
            </button>
          )}
          {turn.turnSpaceId && (
            <button
              type="button"
              onClick={openRuling}
              className="turn-action-secondary h-7 shrink-0 items-center gap-1 rounded-control px-2 text-ink-3 transition-colors hover:bg-hover hover:text-ink"
            >
              {rulingDone ? <Check size={12.5} weight="bold" className="text-green" /> : <SilanUiIcon name="deliberate" size={13} />}
              <span>{rulingDone ? "已记录裁决" : "记录裁决"}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void triggerMemory()}
            className="turn-action-secondary h-7 shrink-0 items-center gap-1 rounded-control px-2 text-ink-3 transition-colors hover:bg-hover hover:text-ink"
          >
            {memDone ? <Check size={12.5} weight="bold" className="text-green" /> : <SilanUiIcon name="memory" size={13} />}
            <span>{memDone ? "已记入记忆" : "记入记忆"}</span>
          </button>
          <div ref={moreMenuRef} className="turn-action-overflow relative">
            <button
              type="button"
              aria-label="更多操作"
              aria-expanded={moreOpen}
              onClick={() => setMoreOpen((v) => !v)}
              className="inline-flex h-7 items-center justify-center rounded-control px-1.5 text-ink-3 hover:bg-hover hover:text-ink"
            >
              <DotsThree size={15} weight="bold" />
            </button>
            {moreOpen && (
              <div className="mat-glass-chrome anim-pop-in absolute top-full left-0 z-20 mt-1 flex w-32 flex-col rounded-popover p-1">
                {turn.turnSpaceId && (
                  <button type="button" onClick={() => { setMoreOpen(false); openRuling(); }} className="flex h-7.5 items-center gap-1.5 rounded-row px-2 text-left text-ui text-ink-2 hover:bg-hover hover:text-ink">
                    <SilanUiIcon name="deliberate" size={13} /><span>记录裁决</span>
                  </button>
                )}
                <button type="button" onClick={() => void triggerMemory()} className="flex h-7.5 items-center gap-1.5 rounded-row px-2 text-left text-ui text-ink-2 hover:bg-hover hover:text-ink">
                  <SilanUiIcon name="memory" size={13} /><span>记入记忆</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {rulingOpen && (
        <div
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
            if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setRulingOpen(false); }
          }}
          className="mt-2.5 flex flex-col gap-2 rounded-popover border border-line bg-surface p-3 shadow-hairline"
        >
          <Input uiSize="sm" tone="page" value={rulingText} onChange={(e) => setRulingText(e.target.value)} placeholder="本条裁决决定…" aria-label="裁决决定" />
          <Input uiSize="sm" tone="page" value={flipText} onChange={(e) => setFlipText(e.target.value)} placeholder="翻案前提（什么新证据出现时应重新推翻？）" aria-label="翻案前提" />
          <div className="flex items-center justify-end gap-1.5">
            <button type="button" onClick={() => setRulingOpen(false)} className="h-7 rounded-control px-2 text-meta text-ink-3 hover:bg-hover hover:text-ink">取消</button>
            <button
              type="button"
              disabled={!rulingText.trim()}
              onClick={() => {
                const c = rulingText.trim();
                const f = flipText.trim() || "若后续新证据推翻当前核心前提时复审";
                if (redactAllSecrets(`${c}\n${f}`).redactedCount > 0) {
                  setRulingText(""); setFlipText("");
                  onNotify?.("检测到疑似明文凭据，已拦截裁决落盘");
                  return;
                }
                void onRecordRuling(c, f, { spaceId: turn.turnSpaceId }).then((ok) => {
                  if (ok) { setRulingDone(true); setRulingOpen(false); }
                });
              }}
              className="h-7 rounded-control bg-ink px-2.5 text-meta font-medium text-surface disabled:opacity-40"
            >
              确认记录
            </button>
          </div>
        </div>
      )}
    </>
  );
}
