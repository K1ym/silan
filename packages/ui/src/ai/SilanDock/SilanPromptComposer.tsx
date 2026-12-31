import { useMemo, useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { DropdownMenu, type DropdownMenuItem } from "../../components/DropdownMenu/DropdownMenu.tsx";
import { Icon, type IconName } from "../../components/Icon/Icon.tsx";
import { ProviderGlyph } from "../../components/ProviderGlyph/ProviderGlyph.tsx";
import { cn } from "../../lib/cn.ts";
import {
  MENTION_KIND_META,
  MentionPopover,
  detectMentionQuery,
  filterMentionItems,
  formatMentionContextPrefix,
} from "./MentionPopover.tsx";
import type {
  SilanDockAttachment,
  SilanDockStatus,
  SilanMentionItem,
  SilanPromptProviderOption,
  SilanThinkingEffort,
} from "./SilanDock.tsx";

const EFFORT_OPTIONS: ReadonlyArray<{
  readonly value: SilanThinkingEffort;
  readonly label: string;
}> = [
  { value: "off", label: "关闭" },
  { value: "low", label: "轻量" },
  { value: "medium", label: "均衡" },
  { value: "high", label: "深度" },
];

const EFFORT_LABEL: Readonly<Record<SilanThinkingEffort, string>> = {
  off: "关闭",
  low: "轻量",
  medium: "均衡",
  high: "深度",
};

const EFFORT_LEGACY_SR: Readonly<Record<SilanThinkingEffort, string>> = {
  off: "思考：关闭",
  low: "思考：低",
  medium: "思考：中",
  high: "思考：高",
};

const EFFORT_COMPACT_LABEL: Readonly<Record<SilanThinkingEffort, string>> = {
  off: "关闭",
  low: "低",
  medium: "中",
  high: "高",
};

const LONG_PASTE_LINE_THRESHOLD = 18;
const LONG_PASTE_CHAR_THRESHOLD = 1200;

const MICRO_CHIP_CLASS =
  "h-6 px-2 rounded-sm text-micro font-medium text-ink-secondary hover:text-ink hover:bg-surface-hover inline-flex items-center gap-1.5 transition-colors cursor-pointer select-none";

function attachmentIcon(kind: SilanDockAttachment["kind"]): IconName {
  if (kind === "image") return "image";
  if (kind === "table") return "table";
  return "fileText";
}

export interface SilanPromptComposerProps {
  readonly isPage: boolean;
  /** Narrow right-rail split mode: combines Provider + Model + Thinking into 1 single-line pill (<= 68px total height). */
  readonly compact?: boolean;
  readonly draft: string;
  readonly onDraftChange: (value: string) => void;
  readonly status: SilanDockStatus;
  readonly placeholder: string;
  readonly shortContextLabel?: string;
  readonly contextAttached: boolean;
  readonly onToggleContext: () => void;
  readonly modelLabel?: string;
  readonly providerOptions?: readonly SilanPromptProviderOption[];
  readonly selectedProviderId?: string;
  readonly onSelectProvider?: (providerId: string) => void;
  readonly selectedModelId?: string;
  readonly onSelectModel?: (modelId: string) => void;
  readonly onOpenProviderSettings?: (providerId?: string) => void;
  readonly thinkingEffort?: SilanThinkingEffort;
  readonly onThinkingEffortChange?: (next: SilanThinkingEffort) => void;
  readonly attachments?: readonly SilanDockAttachment[];
  readonly onAttachFiles?: (files: readonly File[]) => void;
  readonly onRemoveAttachment?: (attachmentId: string) => void;
  readonly mentionItems?: readonly SilanMentionItem[];
  readonly onRequestRecallLastUserTurn?: () => boolean;
  readonly onSend: (mentionContextPrefix?: string) => void;
  readonly onStop?: () => void;
  readonly canSteer?: boolean;
}

export function SilanPromptComposer({
  isPage,
  compact = false,
  draft,
  onDraftChange,
  status,
  placeholder,
  shortContextLabel,
  contextAttached,
  onToggleContext,
  modelLabel,
  providerOptions,
  selectedProviderId = "",
  onSelectProvider,
  selectedModelId = "",
  onSelectModel,
  onOpenProviderSettings,
  thinkingEffort,
  onThinkingEffortChange,
  attachments = [],
  onAttachFiles,
  onRemoveAttachment,
  mentionItems,
  onRequestRecallLastUserTurn,
  onSend,
  onStop,
  canSteer = false,
}: SilanPromptComposerProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const shiftKeyHeldRef = useRef(false);

  const [dragActive, setDragActive] = useState(false);
  const [cursorPos, setCursorPos] = useState<number | null>(null);
  const [manualMentionOpen, setManualMentionOpen] = useState(false);
  const [dismissedMentionStart, setDismissedMentionStart] = useState<number | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [selectedMentions, setSelectedMentions] = useState<SilanMentionItem[]>([]);

  const hasMentionCatalog = Boolean(mentionItems && mentionItems.length > 0);
  const effectiveCursor = cursorPos ?? draft.length;
  const detectedMention = useMemo(
    () => (hasMentionCatalog ? detectMentionQuery(draft, effectiveCursor) : null),
    [draft, effectiveCursor, hasMentionCatalog],
  );
  const isInlineMentionActive =
    detectedMention !== null && detectedMention.start !== dismissedMentionStart;
  const mentionOpen = hasMentionCatalog && (isInlineMentionActive || manualMentionOpen);
  const activeQuery = isInlineMentionActive ? detectedMention.query : "";
  const filteredMentions = useMemo(
    () => (mentionOpen && mentionItems ? filterMentionItems(mentionItems, activeQuery) : []),
    [activeQuery, mentionItems, mentionOpen],
  );
  const safeMentionIndex =
    filteredMentions.length > 0 ? Math.min(mentionIndex, filteredMentions.length - 1) : 0;

  const hasDraft = draft.trim().length > 0;
  const hasReadyAttachments = attachments.some(
    (a) => a.status !== "error" && a.status !== "parsing",
  );
  const canSend = hasDraft || hasReadyAttachments || selectedMentions.length > 0;

  const activeProvider = providerOptions?.find((p) => p.id === selectedProviderId) ?? null;
  const activeModels = activeProvider?.models ?? [];
  const activeModel =
    activeModels.find((m) => m.id === selectedModelId) ?? activeModels[0] ?? null;

  const providerMenuItems: DropdownMenuItem[] = useMemo(() => {
    if (!providerOptions || providerOptions.length === 0) return [];
    const items: DropdownMenuItem[] = [
      {
        id: "__default__",
        label: "默认自动",
        icon: "sparkles",
        checked: !selectedProviderId,
        onSelect: () => {
          onSelectProvider?.("");
          onSelectModel?.("");
        },
      },
    ];

    const readyProviders = providerOptions.filter(
      (p) => p.configured !== false && p.models.length > 0,
    );
    const unconfiguredProviders = providerOptions.filter((p) => p.configured === false);

    readyProviders.forEach((p, idx) => {
      items.push({
        id: `prov:${p.id}`,
        label: `${p.label}${p.isCustomGateway ? "（中转）" : ""}`,
        icon: (p.isCustomGateway ? "globe" : "cpu") as IconName,
        checked: p.id === selectedProviderId,
        ...(idx === 0 ? { separatorBefore: true, groupLabel: "已就绪" } : {}),
        onSelect: () => {
          onSelectProvider?.(p.id);
          onSelectModel?.(p.models[0]?.id ?? "");
        },
      });
    });

    unconfiguredProviders.forEach((p, idx) => {
      items.push({
        id: `prov:unconf:${p.id}`,
        label: onOpenProviderSettings ? `${p.label} · 去配置 →` : p.label,
        icon: "key",
        checked: !onOpenProviderSettings && p.id === selectedProviderId,
        ...(idx === 0 ? { separatorBefore: true, groupLabel: "未配置密钥" } : {}),
        onSelect: () => {
          if (onOpenProviderSettings) {
            onOpenProviderSettings(p.id);
            return;
          }
          onSelectProvider?.(p.id);
          onSelectModel?.(p.models[0]?.id ?? "");
        },
      });
    });

    return items;
  }, [onOpenProviderSettings, onSelectModel, onSelectProvider, providerOptions, selectedProviderId]);

  const modelMenuItems: DropdownMenuItem[] = useMemo(
    () =>
      activeModels.map((m) => ({
        id: `mdl:${m.id}`,
        label: m.label,
        icon: (m.reasoning ? "brain" : "cpu") as IconName,
        checked: m.id === (activeModel?.id ?? selectedModelId),
        onSelect: () => onSelectModel?.(m.id),
      })),
    [activeModel?.id, activeModels, onSelectModel, selectedModelId],
  );

  const effortMenuItems: DropdownMenuItem[] = useMemo(
    () =>
      EFFORT_OPTIONS.map((opt, idx) => ({
        id: `eff:${opt.value}`,
        label: opt.label,
        icon: "brain",
        checked: thinkingEffort === opt.value,
        ...(idx === 0 ? { groupLabel: "思考深度" } : {}),
        onSelect: () => onThinkingEffortChange?.(opt.value),
      })),
    [onThinkingEffortChange, thinkingEffort],
  );

  const compactCombinedMenuItems: DropdownMenuItem[] = useMemo(() => {
    const out: DropdownMenuItem[] = [];
    if (providerOptions && providerOptions.length > 0) {
      out.push({
        id: "cmp:__default__",
        label: `自动 · ${modelLabel || "智能路由"}`,
        icon: "sparkles",
        checked: selectedProviderId === "",
        onSelect: () => {
          onSelectProvider?.("");
          onSelectModel?.("");
        },
      });
      const ready = providerOptions.filter((p) => p.configured !== false && p.models.length > 0);
      ready.forEach((prov, pIdx) => {
        prov.models.slice(0, 6).forEach((mdl, mIdx) => {
          const isSelected =
            selectedProviderId === prov.id &&
            (selectedModelId === mdl.id || (!selectedModelId && activeModel?.id === mdl.id));
          out.push({
            id: `cmp:${prov.id}:${mdl.id}`,
            label: `${prov.label} · ${mdl.label}`,
            icon: (prov.isCustomGateway ? "globe" : "cpu") as IconName,
            checked: isSelected,
            ...(pIdx === 0 && mIdx === 0 ? { separatorBefore: true, groupLabel: "已就绪模型" } : {}),
            onSelect: () => {
              onSelectProvider?.(prov.id);
              onSelectModel?.(mdl.id);
            },
          });
        });
      });
    }
    if (thinkingEffort && onThinkingEffortChange) {
      EFFORT_OPTIONS.forEach((opt, idx) => {
        out.push({
          id: `cmp:eff:${opt.value}`,
          label: `思考度：${opt.label}`,
          icon: "brain",
          checked: thinkingEffort === opt.value,
          ...(idx === 0 ? { separatorBefore: out.length > 0, groupLabel: "思考深度" } : {}),
          onSelect: () => onThinkingEffortChange(opt.value),
        });
      });
    }
    return out;
  }, [
    activeModel?.id,
    modelLabel,
    onSelectModel,
    onSelectProvider,
    onThinkingEffortChange,
    providerOptions,
    selectedModelId,
    selectedProviderId,
    thinkingEffort,
  ]);

  const compactModelName = activeModel?.label ?? (modelLabel || "智能路由");
  const compactPillLabel = thinkingEffort
    ? `${compactModelName} · ${EFFORT_COMPACT_LABEL[thinkingEffort]}`
    : compactModelName;
  const compactGlyphTarget = activeProvider?.id || modelLabel || "auto";

  const handleSelectMention = (item: SilanMentionItem) => {
    setSelectedMentions((prev) =>
      prev.some((existing) => existing.id === item.id && existing.kind === item.kind)
        ? prev
        : [...prev, item],
    );
    if (isInlineMentionActive && detectedMention) {
      const before = draft.slice(0, detectedMention.start);
      const after = draft.slice(detectedMention.end);
      const replacement = item.insertText ?? "";
      const nextDraft = `${before}${replacement}${after}`;
      onDraftChange(nextDraft);
      const nextPos = before.length + replacement.length;
      setCursorPos(nextPos);
      window.requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(nextPos, nextPos);
        }
      });
    } else if (item.insertText) {
      const nextDraft = draft ? `${draft} ${item.insertText}` : item.insertText;
      onDraftChange(nextDraft);
      setCursorPos(nextDraft.length);
    }
    setManualMentionOpen(false);
    setDismissedMentionStart(null);
    setMentionIndex(0);
  };

  const triggerSend = () => {
    if (!canSend) return;
    const prefix = formatMentionContextPrefix(selectedMentions);
    setSelectedMentions([]);
    setManualMentionOpen(false);
    setDismissedMentionStart(null);
    onSend(prefix || undefined);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!onAttachFiles) return;
    if (e.dataTransfer.types.includes("Files")) {
      e.preventDefault();
      setDragActive(true);
    }
  };

  const handleDragLeave = () => {
    setDragActive(false);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!onAttachFiles) return;
    setDragActive(false);
    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length > 0) {
      e.preventDefault();
      onAttachFiles(files);
    }
  };

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    if (!onAttachFiles) return;
    const files = Array.from(e.clipboardData?.files ?? []);
    if (files.length > 0) {
      e.preventDefault();
      onAttachFiles(files);
      return;
    }

    const nativeShift = Boolean((e as unknown as { readonly shiftKey?: boolean }).shiftKey);
    const isShiftPaste = nativeShift || shiftKeyHeldRef.current;
    const pastedText = e.clipboardData?.getData("text/plain") ?? "";
    if (!isShiftPaste && pastedText.length > 0) {
      const lineCount = pastedText.split(/\r\n|\r|\n/).length;
      if (lineCount >= LONG_PASTE_LINE_THRESHOLD || pastedText.length >= LONG_PASTE_CHAR_THRESHOLD) {
        e.preventDefault();
        const syntheticFile = new File([pastedText], `粘贴文本-${lineCount}行.txt`, {
          type: "text/plain",
        });
        onAttachFiles([syntheticFile]);
      }
    }
  };

  return (
    <div
      data-testid={compact ? "silan-compact-composer" : undefined}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={cn(
        "relative rounded-composer bg-surface border border-subtle transition-colors duration-150 focus-within:border-accent focus-within:ring-2 focus-within:ring-accent-soft",
        dragActive && "border-accent bg-accent-soft/20",
        compact
          ? "px-3 py-1.5 space-y-1"
          : isPage
            ? "px-3.5 pt-3 pb-2.5 space-y-2.5"
            : "px-3 pt-2.5 pb-2 space-y-2",
      )}
    >
      {mentionOpen ? (
        <MentionPopover
          items={filteredMentions}
          activeIndex={safeMentionIndex}
          onHoverIndex={setMentionIndex}
          onSelect={handleSelectMention}
        />
      ) : null}

      {/* Removable Context Mentions & Attachment Chips */}
      {selectedMentions.length > 0 || attachments.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5" aria-label="已添加上下文与附件">
          {selectedMentions.map((m) => {
            const meta = MENTION_KIND_META[m.kind];
            return (
              <div
                key={`mention:${m.kind}:${m.id}`}
                className="inline-flex items-center gap-1.5 h-6 px-2 rounded-sm bg-accent-soft text-accent-text text-micro font-medium max-w-[220px]"
              >
                <Icon name={meta.icon} size={12} className="shrink-0" />
                <span className="truncate">{m.label}</span>
                <button
                  type="button"
                  aria-label={`移除引用 ${m.label}`}
                  onClick={() =>
                    setSelectedMentions((prev) =>
                      prev.filter((item) => !(item.id === m.id && item.kind === m.kind)),
                    )
                  }
                  className="size-4 rounded-xs inline-flex items-center justify-center text-accent-text/75 hover:text-accent-text cursor-pointer shrink-0"
                >
                  <Icon name="x" size={12} />
                </button>
              </div>
            );
          })}

          {attachments.map((att) => (
            <div
              key={att.id}
              className={cn(
                "inline-flex items-center gap-1.5 h-6 px-2 rounded-sm text-micro max-w-[240px]",
                att.status === "error"
                  ? "bg-danger-surface text-danger"
                  : "border border-hairline bg-recessed text-ink-secondary",
              )}
            >
              {att.status === "parsing" ? (
                <Icon name="loader" size={12} className="animate-spin text-accent shrink-0" />
              ) : (
                <Icon name={attachmentIcon(att.kind)} size={12} className="shrink-0 opacity-80" />
              )}
              <span className="truncate font-medium text-ink">{att.filename}</span>
              {att.summary ? (
                <span className="text-ink-muted shrink-0 hidden sm:inline">· {att.summary}</span>
              ) : null}
              {onRemoveAttachment ? (
                <button
                  type="button"
                  aria-label={`移除附件 ${att.filename}`}
                  onClick={() => onRemoveAttachment(att.id)}
                  className="size-4 rounded-xs inline-flex items-center justify-center text-ink-muted hover:text-ink cursor-pointer shrink-0"
                >
                  <Icon name="x" size={12} />
                </button>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}

      <textarea
        ref={textareaRef}
        value={draft}
        onChange={(e) => {
          const val = e.target.value;
          const nextCursor = e.target.selectionStart ?? val.length;
          setCursorPos(nextCursor);
          setDismissedMentionStart(null);
          setManualMentionOpen(false);
          setMentionIndex(0);
          onDraftChange(val);
        }}
        onSelect={(e) => {
          setCursorPos(e.currentTarget.selectionStart ?? draft.length);
        }}
        onPaste={handlePaste}
        onKeyUp={(e) => {
          shiftKeyHeldRef.current = e.shiftKey;
        }}
        onBlur={() => {
          shiftKeyHeldRef.current = false;
        }}
        onKeyDown={(e) => {
          shiftKeyHeldRef.current = e.shiftKey;

          if (mentionOpen) {
            if (e.key === "ArrowDown" && filteredMentions.length > 0) {
              e.preventDefault();
              setMentionIndex((i) => (i + 1) % filteredMentions.length);
              return;
            }
            if (e.key === "ArrowUp" && filteredMentions.length > 0) {
              e.preventDefault();
              setMentionIndex((i) => (i - 1 + filteredMentions.length) % filteredMentions.length);
              return;
            }
            if (
              (e.key === "Enter" || e.key === "Tab") &&
              !e.nativeEvent.isComposing &&
              filteredMentions.length > 0
            ) {
              e.preventDefault();
              handleSelectMention(filteredMentions[safeMentionIndex]!);
              return;
            }
            if (e.key === "Escape") {
              e.preventDefault();
              if (detectedMention) setDismissedMentionStart(detectedMention.start);
              setManualMentionOpen(false);
              return;
            }
          }

          if (
            e.key === "ArrowUp" &&
            draft === "" &&
            (e.currentTarget.selectionStart ?? 0) === 0 &&
            onRequestRecallLastUserTurn
          ) {
            if (onRequestRecallLastUserTurn()) {
              e.preventDefault();
              return;
            }
          }

          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            triggerSend();
          }
        }}
        rows={isPage ? 2 : 1}
        placeholder={
          status === "running"
            ? "运行中可随时插话更正…"
            : isPage
              ? "和思岚聊聊，或把一件事交给我…"
              : placeholder
        }
        className={cn(
          "w-full bg-transparent text-ink placeholder:text-ink-muted outline-none resize-none field-sizing-content",
          compact
            ? "text-caption leading-5 min-h-[20px] max-h-20"
            : isPage
              ? "text-body max-h-40 min-h-[28px]"
              : "text-ui max-h-28",
        )}
      />

      {onAttachFiles ? (
        <input
          ref={fileInputRef}
          type="file"
          multiple
          aria-label="选择上传附件"
          accept="image/png,image/jpeg,image/webp,image/gif,.pdf,.csv,.tsv,.txt,.md,.json"
          className="hidden"
          onChange={(e) => {
            const picked = Array.from(e.target.files ?? []);
            if (picked.length > 0) {
              onAttachFiles(picked);
            }
            e.target.value = "";
          }}
        />
      ) : null}

      <div
        className={cn(
          "flex items-center justify-between gap-1",
          compact ? "flex-nowrap h-7" : "flex-wrap gap-1.5",
        )}
      >
        {/* Left Chin: Attachment + @ Mention + Context + 3-Tier Brand Micro-Chips */}
        <div
          className={cn(
            "flex items-center min-w-0",
            compact ? "flex-nowrap gap-1 flex-1" : "flex-wrap gap-1",
          )}
        >
          {onAttachFiles ? (
            <button
              type="button"
              aria-label="添加附件"
              title="上传文档、表格或图片（支持拖拽与粘贴）"
              onClick={() => fileInputRef.current?.click()}
              className="size-6 rounded-sm text-ink-muted hover:text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer shrink-0"
            >
              <Icon name={compact ? "plus" : "paperclip"} size="sm" />
            </button>
          ) : null}

          {hasMentionCatalog ? (
            <button
              type="button"
              aria-label="引用工作区内容"
              title="引用笔记、画布、文件或协作者（@）"
              onClick={() => {
                if (mentionOpen) {
                  if (detectedMention) setDismissedMentionStart(detectedMention.start);
                  setManualMentionOpen(false);
                  return;
                }
                setMentionIndex(0);
                setManualMentionOpen(true);
                textareaRef.current?.focus();
              }}
              className={cn(
                "size-6 rounded-sm inline-flex items-center justify-center transition-colors cursor-pointer shrink-0",
                mentionOpen
                  ? "bg-accent-soft text-accent-text"
                  : "text-ink-muted hover:text-ink hover:bg-surface-hover",
              )}
            >
              <Icon name="atSign" size="sm" />
            </button>
          ) : null}

          {compact ? (
            compactCombinedMenuItems.length > 0 ? (
              <DropdownMenu
                side="top"
                align="start"
                items={compactCombinedMenuItems}
                trigger={
                  <button
                    type="button"
                    aria-label="选择模型与思考度"
                    title={compactPillLabel}
                    className={cn(MICRO_CHIP_CLASS, "min-w-0 max-w-[196px]")}
                  >
                    <ProviderGlyph provider={compactGlyphTarget} size={13} />
                    <span className="truncate">{compactPillLabel}</span>
                    <Icon name="chevronDown" size={12} className="shrink-0 opacity-65" />
                  </button>
                }
              />
            ) : (
              <span className="h-6 px-2 rounded-sm text-micro font-medium text-ink-secondary inline-flex items-center gap-1.5 min-w-0 max-w-[180px]">
                <ProviderGlyph provider={compactGlyphTarget} size={13} />
                <span className="truncate">{compactPillLabel}</span>
              </span>
            )
          ) : (
            <>
              {shortContextLabel ? (
                <button
                  type="button"
                  onClick={onToggleContext}
                  className={cn(
                    "h-6 px-2 rounded-sm text-micro font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer max-w-[164px]",
                    contextAttached
                      ? "bg-recessed text-ink-secondary hover:text-ink"
                      : "text-ink-muted hover:bg-surface-hover hover:text-ink-secondary",
                  )}
                >
                  <Icon name="fileText" size={12} className="shrink-0 opacity-75" />
                  <span className="truncate">{shortContextLabel}</span>
                  {contextAttached ? (
                    <Icon name="x" size={12} className="shrink-0 opacity-65" />
                  ) : null}
                </button>
              ) : null}

              {/* Tier 1 & Tier 2: Merged Auto Pill OR Cascading Provider / Model Micro-Chips */}
              {!activeProvider ? (
                providerMenuItems.length > 0 && onSelectProvider ? (
                  <DropdownMenu
                    side="top"
                    align="start"
                    items={providerMenuItems}
                    trigger={
                      <button
                        type="button"
                        aria-label="选择模型供应商"
                        className={cn(MICRO_CHIP_CLASS, "max-w-[208px]")}
                      >
                        <ProviderGlyph provider={modelLabel || "auto"} size={13} />
                        <span className="truncate">自动 · {modelLabel || "智能路由"}</span>
                        <Icon name="chevronDown" size={12} className="shrink-0 opacity-65" />
                      </button>
                    }
                  />
                ) : (
                  <span className="h-6 px-2 rounded-sm text-micro font-medium text-ink-secondary inline-flex items-center gap-1.5 max-w-[196px]">
                    <ProviderGlyph provider={modelLabel || "auto"} size={13} />
                    <span className="truncate">自动 · {modelLabel || "智能路由"}</span>
                  </span>
                )
              ) : (
                <>
                  <DropdownMenu
                    side="top"
                    align="start"
                    items={providerMenuItems}
                    trigger={
                      <button
                        type="button"
                        aria-label="选择模型供应商"
                        className={cn(MICRO_CHIP_CLASS, "max-w-[136px]")}
                      >
                        <ProviderGlyph provider={activeProvider.id} size={13} />
                        <span className="truncate">{activeProvider.label}</span>
                        <Icon name="chevronDown" size={12} className="shrink-0 opacity-65" />
                      </button>
                    }
                  />

                  {modelMenuItems.length > 0 && onSelectModel ? (
                    <>
                      <span
                        aria-hidden="true"
                        className="text-micro text-ink-muted/40 select-none px-0.5"
                      >
                        /
                      </span>
                      <DropdownMenu
                        side="top"
                        align="start"
                        items={modelMenuItems}
                        trigger={
                          <button
                            type="button"
                            aria-label="选择模型"
                            className={cn(MICRO_CHIP_CLASS, "max-w-[168px]")}
                          >
                            <span className="truncate">
                              {activeModel?.label ?? selectedModelId}
                            </span>
                            <Icon name="chevronDown" size={12} className="shrink-0 opacity-65" />
                          </button>
                        }
                      />
                    </>
                  ) : null}
                </>
              )}

              {/* Tier 3: Thinking Effort Pill */}
              {thinkingEffort && onThinkingEffortChange ? (
                <DropdownMenu
                  side="top"
                  align="start"
                  items={effortMenuItems}
                  trigger={
                    <button
                      type="button"
                      aria-label="选择思考度"
                      title="选择思考深度"
                      className={cn(
                        "h-6 px-2 rounded-sm text-micro font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer select-none",
                        thinkingEffort === "high"
                          ? "bg-accent-soft text-accent-text hover:bg-accent-soft"
                          : thinkingEffort === "off"
                            ? "text-ink-muted hover:text-ink-secondary hover:bg-surface-hover"
                            : "text-ink-secondary hover:text-ink hover:bg-surface-hover",
                      )}
                    >
                      <Icon name="brain" size={12} className="shrink-0" />
                      <span>{EFFORT_LABEL[thinkingEffort]}</span>
                      <span className="sr-only">{EFFORT_LEGACY_SR[thinkingEffort]}</span>
                      <Icon name="chevronDown" size={12} className="shrink-0 opacity-65" />
                    </button>
                  }
                />
              ) : null}
            </>
          )}
        </div>

        {/* Right Chin: Running Steer + Stop OR Idle Send */}
        <div className="flex items-center gap-1.5 shrink-0 ml-auto">
          {status === "running" ? (
            <>
              {canSteer && canSend ? (
                <button
                  type="button"
                  aria-label="发送插话"
                  onClick={triggerSend}
                  className="h-7 px-2.5 rounded-pill bg-accent text-accent-fg hover:bg-accent-hover text-micro font-medium inline-flex items-center gap-1 shrink-0 transition-colors cursor-pointer"
                >
                  <Icon name="arrowUp" size={12} strokeWidth={2.2} />
                  <span>插话</span>
                </button>
              ) : null}
              {onStop ? (
                <button
                  type="button"
                  aria-label="停止本次执行"
                  onClick={onStop}
                  className="size-7 rounded-pill bg-solid text-solid-fg hover:bg-solid-hover inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer"
                >
                  <Icon name="stop" size={11} />
                </button>
              ) : !canSteer ? (
                <button
                  type="button"
                  aria-label="发送给 Silan"
                  disabled={!canSend}
                  onClick={triggerSend}
                  className={cn(
                    "size-7 rounded-pill inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer disabled:cursor-default",
                    canSend
                      ? "bg-accent text-accent-fg hover:bg-accent-hover"
                      : "bg-recessed text-ink-muted",
                  )}
                >
                  <Icon name="arrowUp" size="sm" strokeWidth={2} />
                </button>
              ) : null}
            </>
          ) : (
            <button
              type="button"
              aria-label="发送给 Silan"
              disabled={!canSend}
              onClick={triggerSend}
              className={cn(
                "size-7 rounded-pill inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer disabled:cursor-default",
                canSend
                  ? "bg-accent text-accent-fg hover:bg-accent-hover"
                  : "bg-recessed text-ink-muted",
              )}
            >
              <Icon name="arrowUp" size="sm" strokeWidth={2} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
