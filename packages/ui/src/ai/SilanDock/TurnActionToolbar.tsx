import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "../../components/Button/Button.tsx";
import { DropdownMenu, type DropdownMenuItem } from "../../components/DropdownMenu/DropdownMenu.tsx";
import { Icon, type IconName } from "../../components/Icon/Icon.tsx";
import { cn } from "../../lib/cn.ts";
import { BotAvatar, type SilanBotRole } from "../BotAvatar/BotAvatar.tsx";
import type { SilanPromptProviderOption, SilanSubAgentItem } from "./SilanDock.tsx";

export function resolveCollaboratorBotRole(rawRole?: string): SilanBotRole {
  if (
    rawRole === "researcher" ||
    rawRole === "writer" ||
    rawRole === "planner" ||
    rawRole === "verifier" ||
    rawRole === "coder" ||
    rawRole === "core"
  ) {
    return rawRole;
  }
  if (!rawRole) return "researcher";
  const lower = rawRole.toLowerCase();
  if (lower.includes("write") || lower.includes("edit") || lower.includes("文")) return "writer";
  if (lower.includes("plan") || lower.includes("策")) return "planner";
  if (lower.includes("verif") || lower.includes("review") || lower.includes("审")) return "verifier";
  if (lower.includes("code") || lower.includes("dev")) return "coder";
  return "researcher";
}

function sanitizeCollaboratorText(raw: string, fallback: string): string {
  const cleaned = raw
    .replace(/\[(?:sub_[a-zA-Z0-9_-]+|col_[a-zA-Z0-9_-]+|S2|internal|subagent)\]/gi, "")
    .replace(/子智能体协作者|异步子代理|子智能体/g, "协作者")
    .trim();
  return cleaned || fallback;
}

function formatSubAgentDuration(ms?: number): string | null {
  if (ms === undefined || ms < 0) return null;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function SubAgentCollaborationRow({ item }: { readonly item: SilanSubAgentItem }) {
  const [expanded, setExpanded] = useState(false);
  const role = resolveCollaboratorBotRole(item.role);
  const hasSummary = Boolean(item.summary && item.summary.trim().length > 0);
  const displayTitle = sanitizeCollaboratorText(item.agentName, "协作者");
  const displayObjective = sanitizeCollaboratorText(item.objective, "执行协作任务");
  const durationLabel = formatSubAgentDuration(item.durationMs);

  const headerInner = (
    <div className="flex items-center justify-between gap-2 min-w-0">
      <div className="flex items-center gap-2 min-w-0 flex-1">
        <BotAvatar
          seed={item.agentName || item.id}
          role={role}
          size={18}
          status={item.status === "running" ? "running" : "idle"}
          decorative
        />
        <span className="text-caption font-medium text-ink shrink-0 max-w-[144px] truncate">
          {displayTitle}
        </span>
        {item.roleLabel ? (
          <span className="px-1.5 py-0.5 rounded-xs bg-recessed text-micro text-ink-secondary shrink-0">
            {item.roleLabel}
          </span>
        ) : null}
        <span className="text-micro text-ink-secondary truncate min-w-0">
          {displayObjective}
        </span>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        {item.status === "running" ? (
          <span className="inline-flex items-center gap-1.5 text-micro text-accent-text">
            <span className="size-1.5 rounded-pill bg-accent animate-pulse shrink-0" />
            <span className="silan-shimmer">执行中</span>
          </span>
        ) : item.status === "done" ? (
          <span className="text-micro text-ink-muted tabular-nums">
            {durationLabel ?? "已完成"}
          </span>
        ) : (
          <span className="text-micro text-danger">异常</span>
        )}
        {hasSummary ? (
          <Icon
            name="chevronDown"
            size={12}
            className={cn(
              "text-ink-muted transition-transform duration-150 shrink-0",
              expanded && "rotate-180",
            )}
          />
        ) : null}
      </div>
    </div>
  );

  return (
    <div
      className="rounded-control border border-hairline bg-surface px-3 py-2"
      aria-label={`协作者：${displayTitle}`}
    >
      {hasSummary ? (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
          className="w-full text-left cursor-pointer select-none"
        >
          {headerInner}
        </button>
      ) : (
        headerInner
      )}

      {hasSummary && expanded ? (
        <div className="rounded-none border-t border-hairline mt-2 pt-2 text-caption text-ink-secondary whitespace-pre-wrap break-words max-h-44 overflow-y-auto">
          {item.summary}
        </div>
      ) : null}
    </div>
  );
}

export interface UserTurnInlineEditorProps {
  readonly initialValue: string;
  readonly compact?: boolean;
  readonly onCommit: (nextContent: string) => void;
  readonly onCancel: () => void;
}

export function UserTurnInlineEditor({
  initialValue,
  compact = false,
  onCommit,
  onCancel,
}: UserTurnInlineEditorProps) {
  const [editDraft, setEditDraft] = useState(initialValue);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
    return () => window.cancelAnimationFrame(raf);
  }, []);

  const trimmed = editDraft.trim();

  const submitEdit = () => {
    if (!trimmed) return;
    onCommit(trimmed);
  };

  return (
    <div
      className={cn(
        "w-full rounded-sheet border border-accent bg-surface p-3 space-y-2.5",
        compact ? "max-w-[88%]" : "max-w-[78%]",
      )}
    >
      <textarea
        ref={textareaRef}
        aria-label="编辑消息内容"
        value={editDraft}
        onChange={(e) => setEditDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
            return;
          }
          if (e.key === "Enter" && (!e.shiftKey || e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            submitEdit();
          }
        }}
        rows={2}
        className="w-full bg-transparent text-ui text-ink leading-[1.62] outline-none resize-none field-sizing-content max-h-48"
      />
      <div className="flex items-center justify-end gap-1.5">
        <Button variant="ghost" size="xs" onClick={onCancel}>
          取消
        </Button>
        <Button variant="primary" size="xs" disabled={!trimmed} onClick={submitEdit}>
          保存并重发
        </Button>
      </div>
    </div>
  );
}

export interface UserTurnActionToolbarProps {
  readonly copied: boolean;
  readonly onCopy: () => void;
  readonly onStartEdit?: () => void;
}

export function UserTurnActionToolbar({
  copied,
  onCopy,
  onStartEdit,
}: UserTurnActionToolbarProps) {
  return (
    <div className="opacity-0 group-hover/user-turn:opacity-100 focus-within:opacity-100 transition-opacity duration-150 flex items-center justify-end gap-1 mt-1">
      <button
        type="button"
        aria-label={copied ? "已复制" : "复制消息"}
        onClick={onCopy}
        className="h-6 px-2 rounded-xs text-micro text-ink-muted hover:text-ink hover:bg-surface-hover inline-flex items-center gap-1 transition-colors cursor-pointer select-none"
      >
        <Icon name={copied ? "check" : "copy"} size={12} />
        <span>{copied ? "已复制" : "复制"}</span>
      </button>
      {onStartEdit ? (
        <button
          type="button"
          aria-label="编辑消息"
          onClick={onStartEdit}
          className="h-6 px-2 rounded-xs text-micro text-ink-muted hover:text-ink hover:bg-surface-hover inline-flex items-center gap-1 transition-colors cursor-pointer select-none"
        >
          <Icon name="pencil" size={12} />
          <span>编辑</span>
        </button>
      ) : null}
    </div>
  );
}

export interface AssistantTurnActionToolbarProps {
  readonly turnId: string;
  readonly content: string;
  readonly isError?: boolean;
  readonly copied: boolean;
  readonly isLatestCompleted: boolean;
  readonly isRunning: boolean;
  readonly compact?: boolean;
  readonly modelLabel?: string;
  readonly costLabel?: string;
  readonly providerOptions?: readonly SilanPromptProviderOption[];
  readonly onCopy: () => void;
  readonly onRegenerateTurn?: (
    turnId: string,
    overrideProviderId?: string,
    overrideModelId?: string,
  ) => void;
  readonly onSaveTurnAsNote?: (content: string, turnId: string) => void;
}

export function AssistantTurnActionToolbar({
  turnId,
  content,
  isError = false,
  copied,
  isLatestCompleted,
  isRunning,
  compact = false,
  modelLabel,
  costLabel,
  providerOptions,
  onCopy,
  onRegenerateTurn,
  onSaveTurnAsNote,
}: AssistantTurnActionToolbarProps) {
  const hasContent = content.trim().length > 0;
  const honestCostLabel =
    costLabel && costLabel !== "费用未知" ? costLabel : undefined;

  const retryModelItems: DropdownMenuItem[] = useMemo(() => {
    if (!onRegenerateTurn || !providerOptions || providerOptions.length === 0) return [];
    const readyProviders = providerOptions.filter(
      (p) => p.configured !== false && p.models.length > 0,
    );
    const items: DropdownMenuItem[] = [];
    readyProviders.forEach((prov, pIdx) => {
      prov.models.slice(0, 6).forEach((mdl, mIdx) => {
        items.push({
          id: `retry:${prov.id}:${mdl.id}`,
          label: `${prov.label} · ${mdl.label}`,
          icon: (mdl.reasoning ? "brain" : "cpu") as IconName,
          ...(pIdx === 0 && mIdx === 0 ? { groupLabel: "换模型重试" } : {}),
          onSelect: () => onRegenerateTurn(turnId, prov.id, mdl.id),
        });
      });
    });
    return items;
  }, [onRegenerateTurn, providerOptions, turnId]);

  const showCopy = Boolean(hasContent && !isError);
  const showRegenerate = Boolean(onRegenerateTurn && !isRunning);
  const showSaveNote = Boolean(onSaveTurnAsNote && hasContent && !isError);

  if (!showCopy && !showRegenerate && !modelLabel && !honestCostLabel) {
    return null;
  }

  return (
    <div
      className={cn(
        "transition-opacity duration-150 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 pt-0.5",
        isLatestCompleted || isError
          ? "opacity-100"
          : "opacity-0 group-hover/assistant-turn:opacity-100 focus-within:opacity-100",
      )}
    >
      <div className="flex items-center gap-0.5 flex-nowrap shrink-0">
        {showCopy ? (
          <button
            type="button"
            onClick={onCopy}
            className={cn(
              "h-6 rounded-xs text-micro text-ink-muted hover:text-ink hover:bg-surface-hover inline-flex items-center gap-1 transition-colors cursor-pointer select-none whitespace-nowrap shrink-0",
              compact ? "px-1.5 -ml-1.5" : "px-2 -ml-2",
            )}
          >
            <Icon name={copied ? "check" : "copy"} size={12} className="shrink-0" />
            <span>{copied ? "已复制" : "复制"}</span>
          </button>
        ) : null}

        {showRegenerate && onRegenerateTurn ? (
          <span className="inline-flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              aria-label="重新生成"
              onClick={() => onRegenerateTurn(turnId)}
              className={cn(
                "h-6 rounded-xs text-micro text-ink-muted hover:text-ink hover:bg-surface-hover inline-flex items-center gap-1 transition-colors cursor-pointer select-none whitespace-nowrap shrink-0",
                !showCopy ? (compact ? "px-1.5 -ml-1.5" : "px-2 -ml-2") : compact ? "px-1.5" : "px-2",
              )}
            >
              <Icon name="refresh" size={12} className="shrink-0" />
              <span>重新生成</span>
            </button>
            {retryModelItems.length > 0 ? (
              <DropdownMenu
                side="top"
                align="start"
                items={retryModelItems}
                trigger={
                  <button
                    type="button"
                    aria-label="换模型重试"
                    title="换模型重试"
                    className={cn(
                      "h-6 rounded-xs text-micro text-ink-muted hover:text-ink hover:bg-surface-hover inline-flex items-center justify-center gap-1 transition-colors cursor-pointer select-none whitespace-nowrap shrink-0",
                      isError ? (compact ? "px-1.5" : "px-2") : "w-5",
                    )}
                  >
                    {isError ? <span>换模型重试</span> : null}
                    <Icon name="chevronDown" size={12} className="shrink-0" />
                  </button>
                }
              />
            ) : null}
          </span>
        ) : null}

        {showSaveNote && onSaveTurnAsNote ? (
          <button
            type="button"
            aria-label="沉淀为笔记"
            onClick={() => onSaveTurnAsNote(content, turnId)}
            className={cn(
              "h-6 rounded-xs text-micro text-ink-muted hover:text-ink hover:bg-surface-hover inline-flex items-center gap-1 transition-colors cursor-pointer select-none whitespace-nowrap shrink-0",
              compact ? "px-1.5" : "px-2",
            )}
          >
            <Icon name="filePlus" size={12} className="shrink-0" />
            <span>存为笔记</span>
          </button>
        ) : null}
      </div>

      {modelLabel || honestCostLabel ? (
        <div
          title={
            modelLabel && honestCostLabel
              ? `${modelLabel} · ${honestCostLabel}`
              : (modelLabel ?? honestCostLabel)
          }
          className={cn(
            "text-micro text-ink-muted flex items-center gap-1 min-w-0 select-none",
            compact ? "max-w-[168px]" : "max-w-[240px]",
          )}
        >
          {modelLabel ? <span className="truncate">{modelLabel}</span> : null}
          {honestCostLabel ? (
            <span className="shrink-0">{modelLabel ? `· ${honestCostLabel}` : honestCostLabel}</span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
