import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import { Menu } from "@base-ui/react/menu";
import { CaretDown, Check, Copy, SilanUiIcon } from "../icons";
import { cn } from "../lib/cn";
import { copyText } from "../lib/copyText";
import type { SecretRedactor } from "../lib/types";
import { Badge } from "../primitives/Badge";
import { Input } from "../primitives/Input";
import { applyRedactor } from "./ToolChips";

export type UserMessageChip = {
  id: string;
  label: string;
};

export type UserMessageBubbleProps = {
  text?: string;
  chips?: readonly UserMessageChip[];
  animate?: boolean;
  meta?: ReactNode;
  className?: string;
  children?: ReactNode;
};

/** Right-aligned user turn bubble with optional context chips. */
export const UserMessageBubble = memo(function UserMessageBubble({
  text,
  chips,
  animate = false,
  meta,
  className,
  children,
}: UserMessageBubbleProps) {
  if (!text && !children && (!chips || chips.length === 0)) return null;

  return (
    <div className={cn(animate && "anim-fade-up", "flex min-w-0 flex-col items-end gap-1.5 pl-12 max-sm:pl-4", className)}>
      {chips && chips.length > 0 && (
        <div className="flex flex-wrap justify-end gap-1.5">
          {chips.map((chip) => (
            <span
              key={chip.id}
              className="inline-flex h-6 items-center rounded-badge bg-surface px-2 text-meta text-ink-2 shadow-hairline"
            >
              {chip.label}
            </span>
          ))}
        </div>
      )}
      {(text || children) && (
        <div className="min-w-0 max-w-[82%] whitespace-pre-wrap [overflow-wrap:anywhere] rounded-drawer bg-bubble px-3.5 py-2.5 text-read leading-composer text-pretty text-ink">
          {children ?? text}
        </div>
      )}
      {meta}
    </div>
  );
});

export type AgentTurnHeaderProps = {
  speakerName: string;
  speakerHandle?: string;
  autoAttachedBot?: boolean;
  autoAttachedLabel?: string;
  icon?: ReactNode;
  meta?: ReactNode;
  className?: string;
};

/** Compact speaker header shared across live and committed agent turns. */
export const AgentTurnHeader = memo(function AgentTurnHeader({
  speakerName,
  speakerHandle,
  autoAttachedBot = false,
  autoAttachedLabel = "已自动挂载",
  icon,
  meta,
  className,
}: AgentTurnHeaderProps) {
  return (
    <div className={cn("flex flex-wrap items-center gap-2 text-ui", className)}>
      {icon}
      <span className="font-medium text-ink">{speakerName}</span>
      {speakerHandle && <span className="font-mono text-meta text-ink-3">{speakerHandle}</span>}
      {autoAttachedBot && <Badge tone="accent">{autoAttachedLabel}</Badge>}
      {meta}
    </div>
  );
});

export type TurnActionBarProps = {
  copyContent: string;
  hasAnswerText?: boolean;
  citationCount?: number;
  isLatest?: boolean;
  canSaveToNote?: boolean;
  canRecordRuling?: boolean;
  redactor?: SecretRedactor;
  extraActions?: ReactNode;
  onSaveToNote?: () => Promise<boolean> | boolean;
  onRecordRuling?: (chosen: string, flipCondition: string) => Promise<boolean> | boolean;
  onRecordMemory?: (quote: string) => Promise<boolean> | boolean;
  onInspectCitations?: () => void;
  onMenuOpenChange?: (open: boolean) => void;
  onNotify?: (msg: string) => void;
  className?: string;
};

/**
 * Pure props-only turn footer bar with citation trigger, copy action,
 * `@base-ui/react/menu` distillation menu, and inline ruling composer.
 */
export function TurnActionBar({
  copyContent,
  hasAnswerText = true,
  citationCount = 0,
  isLatest = false,
  canSaveToNote = false,
  canRecordRuling = false,
  redactor,
  extraActions,
  onSaveToNote,
  onRecordRuling,
  onRecordMemory,
  onInspectCitations,
  onMenuOpenChange,
  onNotify,
  className,
}: TurnActionBarProps) {
  const [copied, setCopied] = useState(false);
  const [saved, setSaved] = useState(false);
  const [savingNote, setSavingNote] = useState(false);
  const [rulingOpen, setRulingOpen] = useState(false);
  const [rulingDone, setRulingDone] = useState(false);
  const [rulingText, setRulingText] = useState("");
  const [flipText, setFlipText] = useState("");
  const [memDone, setMemDone] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof globalThis.setTimeout> | null>(null);

  useEffect(() => {
    onMenuOpenChange?.(menuOpen);
    return () => {
      if (menuOpen) onMenuOpenChange?.(false);
    };
  }, [menuOpen, onMenuOpenChange]);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) globalThis.clearTimeout(copyTimerRef.current);
    },
    [],
  );

  const showCitations = citationCount > 0 && Boolean(onInspectCitations);
  const showSaveToNote = canSaveToNote && Boolean(onSaveToNote);
  const showRecordRuling = canRecordRuling && Boolean(onRecordRuling);
  const showRecordMemory = Boolean(onRecordMemory);
  const hasDistillMenu = showSaveToNote || showRecordRuling || showRecordMemory;

  if (!hasAnswerText && !showCitations && !extraActions) return null;

  const handleCopy = () => {
    void copyText(copyContent).then((ok) => {
      if (copyTimerRef.current !== null) globalThis.clearTimeout(copyTimerRef.current);
      if (ok) {
        setCopied(true);
        copyTimerRef.current = globalThis.setTimeout(() => {
          copyTimerRef.current = null;
          setCopied(false);
        }, 1400);
      } else {
        onNotify?.("复制失败，请手动选中正文复制");
      }
    });
  };

  const triggerSaveNote = async () => {
    if (!onSaveToNote || savingNote || saved) {
      setMenuOpen(false);
      return;
    }
    setSavingNote(true);
    try {
      const ok = await onSaveToNote();
      if (ok) setSaved(true);
    } finally {
      setSavingNote(false);
      setMenuOpen(false);
    }
  };

  const triggerMemory = async () => {
    if (!onRecordMemory) {
      setMenuOpen(false);
      return;
    }
    const ok = await onRecordMemory(copyContent.slice(0, 120));
    if (ok) setMemDone(true);
    setMenuOpen(false);
  };

  const openRuling = () => {
    if (!rulingOpen && !rulingText) {
      setRulingText(copyContent.split(/[。\n]/)[0]?.slice(0, 60) ?? "");
    }
    setRulingOpen((v) => !v);
    setMenuOpen(false);
  };

  const anyDistilled = saved || rulingDone || memDone;
  const keepActionsVisible = isLatest || menuOpen || rulingOpen || copied;

  return (
    <>
      <div className={cn("relative flex items-center justify-between gap-2 text-meta text-ink-3", className)}>
        <div>
          {showCitations && (
            <button
              type="button"
              aria-label={`查看本轮 ${citationCount} 条记忆引用`}
              onClick={onInspectCitations}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-control px-1.5 text-ink-3 transition-colors hover:bg-hover hover:text-ink"
            >
              <SilanUiIcon name="citation" size={13} />
              <span className="tabular-nums">记忆引用 {citationCount}</span>
            </button>
          )}
        </div>

        {(hasAnswerText || extraActions) && (
          <div
            className={cn(
              "flex items-center gap-1 transition-opacity duration-fast",
              !keepActionsVisible &&
                "opacity-0 group-hover/turn:opacity-100 group-focus-within/turn:opacity-100 [@media(hover:none)]:opacity-100",
            )}
          >
            {extraActions}

            {hasAnswerText && (
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex h-7 shrink-0 items-center gap-1 rounded-control px-2 text-ink-3 transition-colors hover:bg-hover hover:text-ink"
              >
                {copied ? <Check size={12} weight="bold" className="text-green" /> : <Copy size={12.5} />}
                <span>{copied ? "已复制" : "复制"}</span>
              </button>
            )}

            {hasAnswerText && hasDistillMenu && (
              <Menu.Root open={menuOpen} onOpenChange={setMenuOpen}>
                <Menu.Trigger className="inline-flex h-7 shrink-0 items-center gap-1 rounded-control px-2 text-ink-3 transition-colors hover:bg-hover hover:text-ink">
                  {anyDistilled ? (
                    <Check size={12} weight="bold" className="text-green" />
                  ) : (
                    <SilanUiIcon name="dynamic-note" size={12.5} />
                  )}
                  <span>沉淀</span>
                  <CaretDown size={11} className="text-ink-4" />
                </Menu.Trigger>

                <Menu.Portal>
                  <Menu.Positioner side="bottom" align="end" sideOffset={4} className="z-30">
                    <Menu.Popup
                      aria-label="沉淀本轮回复"
                      className="mat-glass-chrome anim-pop-in flex w-40 flex-col rounded-popover p-1 outline-none"
                    >
                      {showSaveToNote && (
                        <Menu.Item
                          disabled={savingNote}
                          onClick={() => void triggerSaveNote()}
                          className="flex h-8 cursor-pointer items-center gap-2 rounded-row px-2 text-left text-ui text-ink-2 transition-colors outline-none data-[highlighted]:bg-hover data-[highlighted]:text-ink data-[disabled]:opacity-50"
                        >
                          {saved ? (
                            <Check size={12.5} weight="bold" className="text-green" />
                          ) : (
                            <SilanUiIcon name="dynamic-note" size={13} />
                          )}
                          <span>{saved ? "已沉淀为动态笔记" : "沉淀为动态笔记"}</span>
                        </Menu.Item>
                      )}
                      {showRecordRuling && (
                        <Menu.Item
                          onClick={openRuling}
                          className="flex h-8 cursor-pointer items-center gap-2 rounded-row px-2 text-left text-ui text-ink-2 transition-colors outline-none data-[highlighted]:bg-hover data-[highlighted]:text-ink"
                        >
                          {rulingDone ? (
                            <Check size={12.5} weight="bold" className="text-green" />
                          ) : (
                            <SilanUiIcon name="deliberate" size={13} />
                          )}
                          <span>{rulingDone ? "已记录裁决" : "记录裁决"}</span>
                        </Menu.Item>
                      )}
                      {showRecordMemory && (
                        <Menu.Item
                          onClick={() => void triggerMemory()}
                          className="flex h-8 cursor-pointer items-center gap-2 rounded-row px-2 text-left text-ui text-ink-2 transition-colors outline-none data-[highlighted]:bg-hover data-[highlighted]:text-ink"
                        >
                          {memDone ? (
                            <Check size={12.5} weight="bold" className="text-green" />
                          ) : (
                            <SilanUiIcon name="memory" size={13} />
                          )}
                          <span>{memDone ? "已记入记忆" : "记入记忆"}</span>
                        </Menu.Item>
                      )}
                    </Menu.Popup>
                  </Menu.Positioner>
                </Menu.Portal>
              </Menu.Root>
            )}
          </div>
        )}
      </div>

      {rulingOpen && showRecordRuling && onRecordRuling && (
        <div
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              setRulingOpen(false);
            }
          }}
          className="flex flex-col gap-2 rounded-popover border border-line bg-surface p-3 shadow-hairline"
        >
          <Input
            uiSize="sm"
            tone="page"
            value={rulingText}
            onChange={(e) => setRulingText(e.target.value)}
            placeholder="本条裁决决定…"
            aria-label="裁决决定"
          />
          <Input
            uiSize="sm"
            tone="page"
            value={flipText}
            onChange={(e) => setFlipText(e.target.value)}
            placeholder="翻案前提（什么新证据出现时应重新推翻？）"
            aria-label="翻案前提"
          />
          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setRulingOpen(false)}
              className="h-7 rounded-control px-2 text-meta text-ink-3 hover:bg-hover hover:text-ink"
            >
              取消
            </button>
            <button
              type="button"
              disabled={!rulingText.trim()}
              onClick={() => {
                const chosen = rulingText.trim();
                const flipCondition = flipText.trim() || "若后续新证据推翻当前核心前提时复审";
                if (redactor && applyRedactor(`${chosen}\n${flipCondition}`, redactor).redactedCount > 0) {
                  setRulingText("");
                  setFlipText("");
                  onNotify?.("检测到疑似明文凭据，已拦截裁决落盘");
                  return;
                }
                void Promise.resolve(onRecordRuling(chosen, flipCondition)).then((ok) => {
                  if (ok) {
                    setRulingDone(true);
                    setRulingOpen(false);
                  }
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
