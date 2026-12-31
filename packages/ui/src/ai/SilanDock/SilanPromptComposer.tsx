import { useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { DropdownMenu, type DropdownMenuItem } from "../../components/DropdownMenu/DropdownMenu.tsx";
import { Icon, type IconName } from "../../components/Icon/Icon.tsx";
import { cn } from "../../lib/cn.ts";
import type {
  SilanDockAttachment,
  SilanDockStatus,
  SilanPromptProviderOption,
  SilanThinkingEffort,
} from "./SilanDock.tsx";

const EFFORT_OPTIONS: ReadonlyArray<{ readonly value: SilanThinkingEffort; readonly label: string }> = [
  { value: "off", label: "关闭" },
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
];

const EFFORT_SHORT_LABEL: Readonly<Record<SilanThinkingEffort, string>> = {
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
  readonly thinkingEffort?: SilanThinkingEffort;
  readonly onThinkingEffortChange?: (next: SilanThinkingEffort) => void;
  readonly attachments?: readonly SilanDockAttachment[];
  readonly onAttachFiles?: (files: readonly File[]) => void;
  readonly onRemoveAttachment?: (attachmentId: string) => void;
  readonly onSend: () => void;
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
  thinkingEffort,
  onThinkingEffortChange,
  attachments = [],
  onAttachFiles,
  onRemoveAttachment,
  onSend,
  onStop,
  canSteer = false,
}: SilanPromptComposerProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragActive, setDragActive] = useState(false);

  const hasDraft = draft.trim().length > 0;
  const hasReadyAttachments = attachments.some((a) => a.status !== "error" && a.status !== "parsing");
  const canSend = hasDraft || hasReadyAttachments;

  const activeProvider = providerOptions?.find((p) => p.id === selectedProviderId) ?? null;
  const activeModels = activeProvider?.models ?? [];
  const activeModel = activeModels.find((m) => m.id === selectedModelId) ?? activeModels[0] ?? null;

  const providerMenuItems: DropdownMenuItem[] = providerOptions
    ? [
        {
          id: "__default__",
          label: selectedProviderId === "" ? "✓ 默认自动" : "默认自动",
          icon: "sparkles",
          onSelect: () => {
            onSelectProvider?.("");
            onSelectModel?.("");
          },
        },
        ...providerOptions.map((p) => ({
          id: `prov:${p.id}`,
          label: `${p.id === selectedProviderId ? "✓ " : ""}${p.label}${p.isCustomGateway ? "（中转）" : ""}`,
          icon: (p.isCustomGateway ? "globe" : "cpu") as IconName,
          onSelect: () => {
            onSelectProvider?.(p.id);
            const firstModel = p.models[0]?.id ?? "";
            onSelectModel?.(firstModel);
          },
        })),
      ]
    : [];

  const modelMenuItems: DropdownMenuItem[] = activeModels.map((m) => ({
    id: `mdl:${m.id}`,
    label: `${m.id === (activeModel?.id ?? selectedModelId) ? "✓ " : ""}${m.label}`,
    icon: (m.reasoning ? "sparkles" : "cpu") as IconName,
    onSelect: () => onSelectModel?.(m.id),
  }));

  const effortMenuItems: DropdownMenuItem[] = EFFORT_OPTIONS.map((opt) => ({
    id: `eff:${opt.value}`,
    label: `${thinkingEffort === opt.value ? "✓ " : ""}思考度：${opt.label}`,
    icon: "sparkles",
    onSelect: () => onThinkingEffortChange?.(opt.value),
  }));

  const compactCombinedMenuItems: DropdownMenuItem[] = [
    ...(providerOptions && providerOptions.length > 0
      ? [
          {
            id: "cmp:__default__",
            label:
              selectedProviderId === ""
                ? `✓ 默认自动${modelLabel ? `（${modelLabel}）` : ""}`
                : `默认自动${modelLabel ? `（${modelLabel}）` : ""}`,
            icon: "sparkles" as IconName,
            onSelect: () => {
              onSelectProvider?.("");
              onSelectModel?.("");
            },
          },
          ...providerOptions.flatMap((prov) =>
            prov.models.slice(0, 6).map((mdl) => {
              const isSelected =
                selectedProviderId === prov.id &&
                (selectedModelId === mdl.id || (!selectedModelId && activeModel?.id === mdl.id));
              return {
                id: `cmp:${prov.id}:${mdl.id}`,
                label: `${isSelected ? "✓ " : ""}${prov.label} · ${mdl.label}`,
                icon: (prov.isCustomGateway ? "globe" : "cpu") as IconName,
                onSelect: () => {
                  onSelectProvider?.(prov.id);
                  onSelectModel?.(mdl.id);
                },
              };
            }),
          ),
        ]
      : []),
    ...(thinkingEffort && onThinkingEffortChange ? effortMenuItems : []),
  ];

  const compactModelName = activeModel?.label ?? (modelLabel || "默认模型");
  const compactPillLabel = thinkingEffort
    ? `${compactModelName} · ${EFFORT_COMPACT_LABEL[thinkingEffort]}`
    : compactModelName;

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
    }
  };

  return (
    <div
      data-testid={compact ? "silan-compact-composer" : undefined}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={cn(
        "bg-surface shadow-[var(--shadow-card)] transition-shadow focus-within:shadow-[var(--shadow-card-hover)]",
        dragActive && "ring-1 ring-accent",
        compact
          ? "rounded-control px-3 py-1.5 space-y-1"
          : isPage
            ? "rounded-card p-4 space-y-3"
            : "rounded-card p-3 space-y-2",
      )}
    >
      {/* Removable Attachment Chips */}
      {attachments.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2" aria-label="已添加附件">
          {attachments.map((att) => (
            <div
              key={att.id}
              className={cn(
                "inline-flex items-center gap-1.5 h-7 px-2.5 rounded-control text-micro max-w-[220px]",
                att.status === "error"
                  ? "bg-danger-surface text-danger"
                  : "bg-recessed text-ink-secondary",
              )}
            >
              {att.status === "parsing" ? (
                <Icon name="loader" size="sm" className="animate-spin text-accent shrink-0" />
              ) : (
                <Icon name={attachmentIcon(att.kind)} size="sm" className="shrink-0 opacity-80" />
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
                  className="size-4 rounded-pill inline-flex items-center justify-center text-ink-muted hover:text-ink cursor-pointer shrink-0"
                >
                  <Icon name="x" size="sm" />
                </button>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}

      <textarea
        value={draft}
        onChange={(e) => onDraftChange(e.target.value)}
        onPaste={handlePaste}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            onSend();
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
          compact ? "flex-nowrap h-7" : "flex-wrap gap-2",
        )}
      >
        {/* Left Toolbar: Attachment Upload + Context Pill + Compact Combined Pill OR 3-Tier Cascade */}
        <div
          className={cn(
            "flex items-center min-w-0",
            compact ? "flex-nowrap gap-1 flex-1" : "flex-wrap gap-1.5",
          )}
        >
          {onAttachFiles ? (
            <button
              type="button"
              aria-label="添加附件"
              title="上传文档、表格或图片（支持拖拽与粘贴）"
              onClick={() => fileInputRef.current?.click()}
              className={cn(
                "rounded-pill text-ink-muted hover:text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer shrink-0",
                compact ? "w-6 h-6 min-w-[24px] min-h-[24px]" : "size-7",
              )}
            >
              <Icon name={compact ? "plus" : "paperclip"} size="sm" />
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
                    className="inline-flex items-center gap-1 h-6 px-2 rounded-pill bg-recessed hover:bg-surface-hover text-micro text-ink-secondary hover:text-ink transition-colors cursor-pointer min-w-0 max-w-[196px]"
                  >
                    <span className="truncate">{compactPillLabel}</span>
                    <Icon name="chevronDown" size="sm" className="shrink-0 opacity-65" />
                  </button>
                }
              />
            ) : (
              <span className="text-micro text-ink-muted truncate max-w-[180px]">
                {compactPillLabel}
              </span>
            )
          ) : (
            <>
              {shortContextLabel ? (
                <button
                  type="button"
                  onClick={onToggleContext}
                  className={cn(
                    "inline-flex items-center gap-1 h-7 px-2.5 rounded-pill text-micro transition-colors cursor-pointer max-w-[168px]",
                    contextAttached
                      ? "bg-recessed text-ink-secondary hover:text-ink"
                      : "text-ink-muted hover:bg-surface-hover hover:text-ink-secondary",
                  )}
                >
                  <Icon name="fileText" size="sm" className="shrink-0 opacity-75" />
                  <span className="truncate">{shortContextLabel}</span>
                  {contextAttached ? <Icon name="x" size="sm" className="shrink-0 opacity-65" /> : null}
                </button>
              ) : null}

              {/* Tier 1: Provider Selector */}
              {providerOptions && providerOptions.length > 0 && onSelectProvider ? (
                <DropdownMenu
                  side="top"
                  align="start"
                  items={providerMenuItems}
                  trigger={
                    <button
                      type="button"
                      aria-label="选择模型供应商"
                      className="inline-flex items-center gap-1 h-7 px-2.5 rounded-pill bg-recessed hover:bg-surface-hover text-micro text-ink-secondary hover:text-ink transition-colors cursor-pointer max-w-[136px]"
                    >
                      <span className="truncate">
                        {activeProvider ? activeProvider.label : "默认自动"}
                      </span>
                      <Icon name="chevronDown" size="sm" className="shrink-0 opacity-65" />
                    </button>
                  }
                />
              ) : null}

              {/* Tier 2: Cascading Model Selector */}
              {providerOptions && providerOptions.length > 0 && onSelectModel ? (
                activeProvider && modelMenuItems.length > 0 ? (
                  <DropdownMenu
                    side="top"
                    align="start"
                    items={modelMenuItems}
                    trigger={
                      <button
                        type="button"
                        aria-label="选择模型"
                        className="inline-flex items-center gap-1 h-7 px-2.5 rounded-pill bg-recessed hover:bg-surface-hover text-micro text-ink-secondary hover:text-ink transition-colors cursor-pointer max-w-[168px]"
                      >
                        <span className="truncate">{activeModel?.label ?? selectedModelId}</span>
                        <Icon name="chevronDown" size="sm" className="shrink-0 opacity-65" />
                      </button>
                    }
                  />
                ) : modelLabel ? (
                  <span className="inline-flex items-center h-7 px-2 text-micro text-ink-muted truncate max-w-[144px]">
                    {modelLabel}
                  </span>
                ) : null
              ) : modelLabel ? (
                <span
                  className={cn(
                    "text-micro text-ink-muted truncate max-w-[136px]",
                    isPage && "hidden sm:inline",
                  )}
                >
                  {modelLabel}
                </span>
              ) : null}

              {/* Tier 3: Thinking Effort Selector */}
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
                        "inline-flex items-center gap-1 h-7 px-2.5 rounded-pill text-micro transition-colors cursor-pointer",
                        thinkingEffort === "high"
                          ? "bg-accent-soft text-accent-text font-medium"
                          : thinkingEffort === "off"
                            ? "text-ink-muted hover:bg-surface-hover hover:text-ink-secondary"
                            : "bg-recessed text-ink-secondary hover:text-ink",
                      )}
                    >
                      <Icon name="sparkles" size="sm" className="shrink-0" />
                      <span>{EFFORT_SHORT_LABEL[thinkingEffort]}</span>
                      <Icon name="chevronDown" size="sm" className="shrink-0 opacity-65" />
                    </button>
                  }
                />
              ) : null}
            </>
          )}
        </div>

        {/* Right Toolbar: Stop & Send */}
        <div className="flex items-center gap-1.5 shrink-0 ml-auto">
          {status === "running" && onStop ? (
            <button
              type="button"
              aria-label="停止任务"
              onClick={onStop}
              className={cn(
                "rounded-pill bg-solid text-solid-fg hover:bg-solid-hover inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer",
                compact ? "w-7 h-7 min-w-[28px] min-h-[28px]" : "h-8 w-8",
              )}
            >
              <Icon name="stop" size="sm" />
            </button>
          ) : null}
          {status !== "running" || !onStop || (canSteer && canSend) ? (
            <button
              type="button"
              aria-label={status === "running" ? "发送更正" : "发送给 Silan"}
              disabled={!canSend}
              onClick={onSend}
              className={cn(
                "rounded-pill inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer disabled:cursor-default",
                compact ? "w-7 h-7 min-w-[28px] min-h-[28px]" : "h-8 w-8",
                canSend
                  ? "bg-accent text-accent-fg hover:bg-accent-hover"
                  : "bg-recessed text-ink-muted",
              )}
            >
              <Icon name="arrowUp" size={compact ? "sm" : "md"} strokeWidth={2} />
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
