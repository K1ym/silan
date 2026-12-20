import { useEffect, useRef, useState } from "react";
import { CaretDown, Check, Copy } from "@/ui/icons";
import { SilanUiIcon } from "@/ui/SilanUiIcon";
import { Input } from "@/ui/Input";
import { copyText } from "@/lib/copyText";
import { redactAllSecrets } from "@/lib/promptHelpers";
import type { ConversationTurn, TurnSaveMeta } from "@/types/domain";
import { cn } from "@/lib/cn";

export function TurnActions({
  turn,
  quoteSeed,
  hasAnswerText = true,
  isLatest = false,
  onSaveToNote,
  onRecordRuling,
  onRecordMemory,
  onInspectCitations,
  onMenuOpenChange,
  onNotify,
}: {
  turn: Extract<ConversationTurn, { role: "agent" }>;
  quoteSeed: string;
  hasAnswerText?: boolean;
  isLatest?: boolean;
  onSaveToNote: (turn: Extract<ConversationTurn, { role: "agent" }>) => Promise<boolean>;
  onRecordRuling: (chosen: string, flipCondition: string, meta?: TurnSaveMeta) => Promise<boolean>;
  onRecordMemory: (quote: string, meta?: TurnSaveMeta) => Promise<boolean>;
  onInspectCitations: (turnId: string) => void;
  onMenuOpenChange?: (open: boolean) => void;
  onNotify?: (msg: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  const [saved, setSaved] = useState(false);
  const [savingNote, setSavingNote] = useState(false);
  const [rulingOpen, setRulingOpen] = useState(false);
  const [rulingDone, setRulingDone] = useState(false);
  const [rulingText, setRulingText] = useState("");
  const [flipText, setFlipText] = useState("");
  const [memDone, setMemDone] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    onMenuOpenChange?.(menuOpen);
    return () => { if (menuOpen) onMenuOpenChange?.(false); };
  }, [menuOpen, onMenuOpenChange]);

  useEffect(() => () => { if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current); }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  if (!hasAnswerText && turn.citations.length === 0) return null;

  const handleCopy = () => {
    void copyText(quoteSeed).then((ok) => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      if (ok) {
        setCopied(true);
        copyTimerRef.current = window.setTimeout(() => { copyTimerRef.current = null; setCopied(false); }, 1400);
      } else {
        onNotify?.("复制失败，请手动选中正文复制");
      }
    });
  };

  const triggerSaveNote = async () => {
    if (savingNote || saved) { setMenuOpen(false); return; }
    setSavingNote(true);
    const ok = await onSaveToNote(turn);
    setSavingNote(false);
    if (ok) setSaved(true);
    setMenuOpen(false);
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
    setMenuOpen(false);
  };

  const openRuling = () => {
    if (!rulingOpen && !rulingText) setRulingText(quoteSeed.split(/[。\n]/)[0]?.slice(0, 60) ?? "");
    setRulingOpen((v) => !v);
    setMenuOpen(false);
  };

  const anyDistilled = saved || rulingDone || memDone;
  const keepActionsVisible = isLatest || menuOpen || rulingOpen || copied;

  return (
    <>
      <div className="relative flex items-center justify-between gap-2 text-meta text-ink-3">
        <div>
          {turn.citations.length > 0 && (
            <button
              type="button"
              aria-label={`查看本轮 ${turn.citations.length} 条记忆引用`}
              onClick={() => onInspectCitations(turn.id)}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-control px-1.5 text-ink-3 transition-colors hover:bg-hover hover:text-ink"
            >
              <SilanUiIcon name="citation" size={13} />
              <span className="tabular-nums">记忆引用 {turn.citations.length}</span>
            </button>
          )}
        </div>

        {hasAnswerText && (
          <div
            className={cn(
              "flex items-center gap-1 transition-opacity duration-fast",
              !keepActionsVisible &&
                "opacity-0 group-hover/turn:opacity-100 group-focus-within/turn:opacity-100 [@media(hover:none)]:opacity-100",
            )}
          >
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-control px-2 text-ink-3 transition-colors hover:bg-hover hover:text-ink"
            >
              {copied ? <Check size={12} weight="bold" className="text-green" /> : <Copy size={12.5} />}
              <span>{copied ? "已复制" : "复制"}</span>
            </button>

            <div ref={menuRef} className="relative">
              <button
                type="button"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen((v) => !v)}
                className="inline-flex h-7 shrink-0 items-center gap-1 rounded-control px-2 text-ink-3 transition-colors hover:bg-hover hover:text-ink"
              >
                {anyDistilled ? (
                  <Check size={12} weight="bold" className="text-green" />
                ) : (
                  <SilanUiIcon name="dynamic-note" size={12.5} />
                )}
                <span>沉淀</span>
                <CaretDown size={11} className="text-ink-4" />
              </button>

              {menuOpen && (
                <div
                  role="menu"
                  aria-label="沉淀本轮回复"
                  className="mat-glass-chrome anim-pop-in absolute top-full right-0 z-20 mt-1 flex w-40 flex-col rounded-popover p-1"
                >
                  {turn.turnSpaceId && (
                    <button
                      type="button"
                      role="menuitem"
                      disabled={savingNote}
                      onClick={() => void triggerSaveNote()}
                      className="flex h-8 items-center gap-2 rounded-row px-2 text-left text-ui text-ink-2 transition-colors hover:bg-hover hover:text-ink disabled:opacity-50"
                    >
                      {saved ? <Check size={12.5} weight="bold" className="text-green" /> : <SilanUiIcon name="dynamic-note" size={13} />}
                      <span>{saved ? "已沉淀为动态笔记" : "沉淀为动态笔记"}</span>
                    </button>
                  )}
                  {turn.turnSpaceId && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={openRuling}
                      className="flex h-8 items-center gap-2 rounded-row px-2 text-left text-ui text-ink-2 transition-colors hover:bg-hover hover:text-ink"
                    >
                      {rulingDone ? <Check size={12.5} weight="bold" className="text-green" /> : <SilanUiIcon name="deliberate" size={13} />}
                      <span>{rulingDone ? "已记录裁决" : "记录裁决"}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void triggerMemory()}
                    className="flex h-8 items-center gap-2 rounded-row px-2 text-left text-ui text-ink-2 transition-colors hover:bg-hover hover:text-ink"
                  >
                    {memDone ? <Check size={12.5} weight="bold" className="text-green" /> : <SilanUiIcon name="memory" size={13} />}
                    <span>{memDone ? "已记入记忆" : "记入记忆"}</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {rulingOpen && (
        <div
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
            if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setRulingOpen(false); }
          }}
          className="flex flex-col gap-2 rounded-popover border border-line bg-surface p-3 shadow-hairline"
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
