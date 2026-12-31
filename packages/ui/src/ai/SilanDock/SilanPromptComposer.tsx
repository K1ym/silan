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

function attachmentIcon(kind: SilanDockAttachment["kind"]): IconName {
  if (kind === "image") return "image";
  if (kind === "table") return "table";
  return "fileText";
}

export interface SilanPromptComposerProps {
  readonly isPage: boolean;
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
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={cn(
        "bg-surface rounded-card shadow-[var(--shadow-card)] transition-shadow focus-within:shadow-[var(--shadow-card-hover)]",
        dragActive && "ring-1 ring-accent",
        isPage ? "p-4 space-y-3" : "p-3 space-y-2",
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
          isPage ? "text-body max-h-40 min-h-[28px]" : "text-ui max-h-28",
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

      <div className="flex flex-wrap items-center justify-between gap-2">
        {/* Left Toolbar: Attachment Upload + Context Pill + 3-Tier Cascade */}
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          {onAttachFiles ? (
            <button
              type="button"
              aria-label="添加附件"
              title="上传文档、表格或图片（支持拖拽与粘贴）"
              onClick={() => fileInputRef.current?.click()}
              className="size-7 rounded-pill text-ink-muted hover:text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer shrink-0"
            >
              <Icon name="paperclip" size="sm" />
            </button>
          ) : null}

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
        </div>

        {/* Right Toolbar: Stop & Send */}
        <div className="flex items-center gap-2 shrink-0 ml-auto">
          {status === "running" && onStop ? (
            <button
              type="button"
              aria-label="停止任务"
              onClick={onStop}
              className="h-8 w-8 rounded-pill bg-solid text-solid-fg hover:bg-solid-hover inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer"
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
                "h-8 w-8 rounded-pill inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer disabled:cursor-default",
                canSend
                  ? "bg-accent text-accent-fg hover:bg-accent-hover"
                  : "bg-recessed text-ink-muted",
              )}
            >
              <Icon name="arrowUp" size="md" strokeWidth={2} />
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
