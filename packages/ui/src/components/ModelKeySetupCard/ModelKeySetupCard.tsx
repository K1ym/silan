import { Check, ChevronDown, Eye, EyeOff } from "lucide-react";
import type { ButtonHTMLAttributes, HTMLAttributes, Ref } from "react";
import { useState } from "react";
import { cn } from "../../lib/utils.ts";
import { Button } from "../Button/Button.tsx";
import { SegmentedControl } from "../SegmentedControl/SegmentedControl.tsx";

export type ModelProviderId = "anthropic" | "openai" | "gemini" | (string & {});

export interface ModelProviderPreset {
  readonly id: ModelProviderId;
  readonly label: string;
  readonly models: readonly { id: string; label: string }[];
  readonly keyPlaceholder: string;
}

export const DEFAULT_MODEL_PROVIDER_PRESETS: readonly ModelProviderPreset[] = [
  {
    id: "anthropic",
    label: "Anthropic",
    models: [
      { id: "claude-sonnet-4-5", label: "Claude Sonnet 4.5" },
      { id: "claude-opus-4-5", label: "Claude Opus 4.5" },
    ],
    keyPlaceholder: "sk-ant-api03-••••••••••••8f2a",
  },
  {
    id: "openai",
    label: "OpenAI",
    models: [
      { id: "gpt-5-2", label: "GPT-5.2" },
      { id: "gpt-5-mini", label: "GPT-5 mini" },
    ],
    keyPlaceholder: "sk-proj-••••••••••••4c91",
  },
  {
    id: "gemini",
    label: "Gemini",
    models: [
      { id: "gemini-3-pro", label: "Gemini 3 Pro" },
      { id: "gemini-3-flash", label: "Gemini 3 Flash" },
    ],
    keyPlaceholder: "AIzaSy••••••••••••7d1e",
  },
];

export interface ModelKeySetupCardProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  providers?: readonly ModelProviderPreset[];
  provider?: ModelProviderId;
  defaultProvider?: ModelProviderId;
  model?: string;
  defaultModel?: string;
  apiKey?: string;
  defaultApiKey?: string;
  isSaved?: boolean;
  statusTone?: "saved" | "neutral" | "warning";
  isTesting?: boolean;
  isSaving?: boolean;
  statusText?: string;
  vaultStatusText?: string;
  onProviderChange?: (provider: ModelProviderId) => void;
  onModelChange?: (modelId: string, provider: ModelProviderId) => void;
  onApiKeyChange?: (apiKey: string) => void;
  onTestConnection?: (payload: { provider: ModelProviderId; model: string; apiKey: string }) => void;
  onSaveKey?: (payload: { provider: ModelProviderId; model: string; apiKey: string }) => void;
}

/**
 * Route A Calm Model & API Key Setup Card.
 * Supports both uncontrolled Studio showcase usage and controlled Daemon Vault / Model settings binding.
 */
export function ModelKeySetupCard({
  ref,
  providers = DEFAULT_MODEL_PROVIDER_PRESETS,
  provider: controlledProvider,
  defaultProvider = "anthropic",
  model: controlledModel,
  defaultModel,
  apiKey: controlledApiKey,
  defaultApiKey = "",
  isSaved: controlledSaved,
  statusTone,
  isTesting = false,
  isSaving = false,
  statusText: controlledStatusText,
  vaultStatusText = "已加密保存在本机保险库",
  onProviderChange,
  onModelChange,
  onApiKeyChange,
  onTestConnection,
  onSaveKey,
  className,
  ...rest
}: ModelKeySetupCardProps) {
  const [uncontrolledProvider, setUncontrolledProvider] = useState<ModelProviderId>(defaultProvider);
  const activeProviderId = controlledProvider ?? uncontrolledProvider;
  const currentProvider = providers.find((p) => p.id === activeProviderId) ?? providers[0]!;

  const [uncontrolledModel, setUncontrolledModel] = useState<string>(
    defaultModel ?? currentProvider.models[0]?.id ?? "claude-sonnet-4-5",
  );
  const [uncontrolledApiKey, setUncontrolledApiKey] = useState<string>(defaultApiKey);
  const [revealed, setRevealed] = useState(false);
  const [uncontrolledSaved, setUncontrolledSaved] = useState<boolean>(
    () => defaultApiKey.trim().length > 0,
  );
  const [uncontrolledStatusNote, setUncontrolledStatusNote] = useState<string>(() =>
    defaultApiKey.trim().length > 0 ? vaultStatusText : "尚未保存密钥 · 仅加密存储于本机保险库",
  );

  const activeModelId =
    controlledModel ??
    (currentProvider.models.some((m) => m.id === uncontrolledModel)
      ? uncontrolledModel
      : (currentProvider.models[0]?.id ?? uncontrolledModel));
  const activeApiKey = controlledApiKey ?? uncontrolledApiKey;
  const activeSaved = controlledSaved ?? uncontrolledSaved;
  const effectiveStatusTone = statusTone ?? (activeSaved ? "saved" : "neutral");
  const activeStatusNote = controlledStatusText ?? uncontrolledStatusNote;

  const handleProviderChange = (next: string) => {
    const picked = (providers.find((p) => p.id === next) ?? providers[0]!) as ModelProviderPreset;
    if (controlledProvider === undefined) {
      setUncontrolledProvider(picked.id);
    }
    onProviderChange?.(picked.id);
    if (controlledModel === undefined && picked.models[0]) {
      setUncontrolledModel(picked.models[0].id);
      onModelChange?.(picked.models[0].id, picked.id);
    }
  };

  const handleModelSelect = (nextModel: string) => {
    if (controlledModel === undefined) {
      setUncontrolledModel(nextModel);
    }
    onModelChange?.(nextModel, activeProviderId);
  };

  const handleApiKeyInput = (nextKey: string) => {
    if (controlledApiKey === undefined) {
      setUncontrolledApiKey(nextKey);
    }
    onApiKeyChange?.(nextKey);
  };

  return (
    <section
      ref={ref}
      aria-label={rest["aria-label"] ?? "模型与密钥配置"}
      data-slot="model-key-setup-card"
      className={cn(
        "flex flex-col gap-4 rounded-card bg-card p-5 text-card-foreground shadow-card",
        className,
      )}
      {...rest}
    >
      <div className="flex flex-col gap-1">
        <h2 className="m-0 text-[15px] font-semibold tracking-tight text-foreground">
          模型服务与密钥
        </h2>
        <p className="m-0 text-[13px] text-muted-foreground">
          密钥仅存于你的本机加密保险库，直连对应模型服务。
        </p>
      </div>

      <SegmentedControl
        fullWidth
        size="sm"
        aria-label="模型服务商"
        value={activeProviderId}
        onValueChange={handleProviderChange}
      >
        {providers.map((p) => (
          <SegmentedControl.Item key={p.id} value={p.id}>
            {p.label}
          </SegmentedControl.Item>
        ))}
      </SegmentedControl>

      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">默认模型</span>
          <div className="relative flex items-center">
            <select
              aria-label="默认模型"
              value={activeModelId}
              onChange={(e) => handleModelSelect(e.target.value)}
              className="h-9 w-full cursor-pointer appearance-none rounded-control bg-background pr-8 pl-3 text-[13.5px] font-medium text-foreground shadow-keycap-secondary outline-none transition-shadow focus-visible:ring-2 focus-visible:ring-ring"
            >
              {currentProvider.models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
            <ChevronDown
              aria-hidden="true"
              className="pointer-events-none absolute right-2.5 size-4 text-muted-foreground"
            />
          </div>
        </label>

        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">访问密钥</span>
          <div className="relative flex items-center">
            <input
              aria-label="访问密钥"
              type={revealed ? "text" : "password"}
              value={activeApiKey}
              placeholder={currentProvider.keyPlaceholder}
              onChange={(e) => handleApiKeyInput(e.target.value)}
              className="h-9 w-full rounded-control bg-background pr-9 pl-3 font-mono text-[13px] text-foreground shadow-keycap-secondary outline-none transition-shadow placeholder:text-muted-foreground/75 focus-visible:ring-2 focus-visible:ring-ring"
            />
            <button
              type="button"
              aria-label={revealed ? "隐藏密钥" : "显示密钥"}
              onClick={() => setRevealed((v) => !v)}
              className="absolute right-1.5 inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {revealed ? (
                <EyeOff className="size-3.5" aria-hidden="true" />
              ) : (
                <Eye className="size-3.5" aria-hidden="true" />
              )}
            </button>
          </div>
        </label>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/75 pt-3.5">
        <span className="inline-flex items-center gap-2 text-xs font-medium text-muted-foreground">
          <span
            aria-hidden="true"
            className={cn(
              "inline-block size-2 shrink-0 rounded-full",
              effectiveStatusTone === "saved"
                ? "bg-success"
                : effectiveStatusTone === "warning"
                  ? "bg-warning"
                  : "bg-border-strong",
            )}
          />
          <span>{activeStatusNote}</span>
        </span>

        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            loading={isTesting}
            onClick={() => {
              if (!activeApiKey.trim() && !activeSaved) {
                if (controlledStatusText === undefined) {
                  setUncontrolledStatusNote("请先填写访问密钥后再测试连接");
                }
                return;
              }
              if (!onTestConnection && controlledStatusText === undefined) {
                setUncontrolledStatusNote(`演示环境就绪 · ${currentProvider.label}（连接本机服务后可实测）`);
              }
              onTestConnection?.({
                provider: activeProviderId,
                model: activeModelId,
                apiKey: activeApiKey,
              });
            }}
          >
            测试连接
          </Button>
          <Button
            size="sm"
            variant="accent"
            loading={isSaving}
            leading={<Check className="size-3.5" aria-hidden="true" />}
            onClick={() => {
              if (!activeApiKey.trim() && !activeSaved) {
                if (controlledStatusText === undefined) {
                  setUncontrolledStatusNote("请填写有效的访问密钥");
                }
                return;
              }
              if (controlledSaved === undefined) {
                setUncontrolledSaved(true);
              }
              if (controlledStatusText === undefined) {
                setUncontrolledStatusNote(vaultStatusText);
              }
              onSaveKey?.({
                provider: activeProviderId,
                model: activeModelId,
                apiKey: activeApiKey,
              });
            }}
          >
            保存
          </Button>
        </div>
      </div>
    </section>
  );
}

export interface MemoryPlainRowProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  content: string;
  meta?: string;
  deleteLabel?: string;
  deleteText?: string;
  deleteButtonProps?: ButtonHTMLAttributes<HTMLButtonElement> & Record<string, unknown>;
  onDelete?: () => void;
}

/**
 * Route A B2 / C2 Zero-Badge Plain Memory Row.
 * Pure human sentence + optional quiet provenance caption + understated trailing forget button.
 * Zero protocol badges, zero nested cards.
 */
export function MemoryPlainRow({
  ref,
  content,
  meta,
  deleteLabel = "删除这条记忆",
  deleteText = "删除",
  deleteButtonProps,
  onDelete,
  className,
  ...rest
}: MemoryPlainRowProps) {
  return (
    <div
      ref={ref}
      data-slot="memory-plain-row"
      className={cn(
        "group flex items-center justify-between gap-3 border-b border-border/70 py-3 last:border-b-0",
        className,
      )}
      {...rest}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="m-0 break-words text-[14px] leading-relaxed text-foreground">{content}</p>
        {meta ? <span className="text-xs text-muted-foreground">{meta}</span> : null}
      </div>

      {onDelete ? (
        <button
          type="button"
          aria-label={deleteLabel}
          onClick={onDelete}
          {...deleteButtonProps}
          className={cn(
            "inline-flex h-8 shrink-0 cursor-pointer items-center justify-center rounded-md px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
            deleteButtonProps?.className,
          )}
        >
          {deleteText}
        </button>
      ) : null}
    </div>
  );
}
