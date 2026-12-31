import type { ReactNode } from "react";
import { Toast as BaseUiToast } from "@base-ui/react/toast";
import { AlertCircle, AlertTriangle, CheckCircle2, X } from "lucide-react";
import { cn } from "../lib/cn.ts";

export type BaseToastTone = "neutral" | "success" | "confirm" | "danger";
export type BaseToastPosition = "bottom-right" | "top-right" | "bottom-center";

export interface BaseToastAction {
  readonly label: string;
  readonly onClick: () => void;
}

export interface BaseToastData {
  readonly tone?: BaseToastTone;
  readonly action?: BaseToastAction;
}

export interface BaseToastOptions {
  readonly id?: string;
  readonly title: string;
  readonly description?: string;
  readonly tone?: BaseToastTone;
  readonly action?: BaseToastAction;
  readonly timeout?: number;
}

export const baseToastManager = BaseUiToast.createToastManager<BaseToastData>();

const MAX_ACTIVE_TOASTS = 2;
const DEFAULT_INFO_TIMEOUT_MS = 3000;
const DEFAULT_ALERT_TIMEOUT_MS = 4200;

interface TrackedToastEntry {
  readonly id: string;
  readonly semanticKey: string;
  tone: BaseToastTone;
  isErrorLike: boolean;
  timer: number | null;
}

const trackedToasts = new Map<string, TrackedToastEntry>();

function looksLikeErrorToast(title: string, tone: BaseToastTone): boolean {
  if (tone === "danger") return true;
  if (tone === "success") return false;
  return /(?:失败|异常|未完成|无法|错误|不可达)/.test(title);
}

function clearTrackedTimer(entry: TrackedToastEntry | undefined): void {
  if (!entry || entry.timer === null || typeof window === "undefined") return;
  window.clearTimeout(entry.timer);
  entry.timer = null;
}

function scheduleTrackedExpiry(entry: TrackedToastEntry, timeoutMs: number): void {
  clearTrackedTimer(entry);
  if (timeoutMs <= 0 || typeof window === "undefined") return;
  entry.timer = window.setTimeout(() => {
    trackedToasts.delete(entry.id);
    baseToastManager.close(entry.id);
  }, timeoutMs);
}

function closeTrackedToast(id: string): void {
  const existing = trackedToasts.get(id);
  clearTrackedTimer(existing);
  trackedToasts.delete(id);
  baseToastManager.close(id);
}

export function dispatchBaseToast(input: string | BaseToastOptions): string {
  const opts: BaseToastOptions =
    typeof input === "string" ? { title: input } : input;
  const tone: BaseToastTone = opts.tone ?? "neutral";
  const isError = looksLikeErrorToast(opts.title, tone);
  const timeoutMs =
    opts.timeout ??
    (isError || tone === "confirm" ? DEFAULT_ALERT_TIMEOUT_MS : DEFAULT_INFO_TIMEOUT_MS);
  const semanticKey = opts.id
    ? `id:${opts.id}`
    : `${tone}::${opts.title.trim()}::${(opts.description ?? "").trim()}`;

  // When a new success/info toast arrives, dismiss stale error toasts from earlier failed probes
  if (!isError && tone !== "confirm") {
    for (const [activeId, entry] of [...trackedToasts.entries()]) {
      if (entry.isErrorLike) {
        closeTrackedToast(activeId);
      }
    }
  }

  // Deduplicate active toast with identical semantic key / title+description in place
  for (const entry of trackedToasts.values()) {
    if (entry.semanticKey === semanticKey) {
      entry.tone = tone;
      entry.isErrorLike = isError;
      baseToastManager.update(entry.id, {
        title: opts.title,
        description: opts.description,
        type: tone,
        timeout: timeoutMs,
        data: {
          tone,
          action: opts.action,
        },
      });
      scheduleTrackedExpiry(entry, timeoutMs);
      return entry.id;
    }
  }

  // Cap visible stack at 2 items by evicting the oldest active toast
  while (trackedToasts.size >= MAX_ACTIVE_TOASTS) {
    const oldestId = trackedToasts.keys().next().value;
    if (!oldestId) break;
    closeTrackedToast(oldestId);
  }

  const createdId = baseToastManager.add({
    id: opts.id,
    title: opts.title,
    description: opts.description,
    type: tone,
    timeout: timeoutMs,
    priority: isError ? "high" : "low",
    data: {
      tone,
      action: opts.action,
    },
  });

  const tracked: TrackedToastEntry = {
    id: createdId,
    semanticKey,
    tone,
    isErrorLike: isError,
    timer: null,
  };
  trackedToasts.set(createdId, tracked);
  scheduleTrackedExpiry(tracked, timeoutMs);
  return createdId;
}

export function dismissBaseToast(id?: string): void {
  if (id) {
    closeTrackedToast(id);
    return;
  }
  for (const entry of trackedToasts.values()) {
    clearTrackedTimer(entry);
  }
  trackedToasts.clear();
  baseToastManager.close();
}

const TONE_INDICATOR: Readonly<Record<BaseToastTone, ReactNode>> = {
  neutral: null,
  success: <CheckCircle2 size={15} strokeWidth={2} className="text-success shrink-0 mt-0.5" />,
  confirm: <AlertTriangle size={15} strokeWidth={2} className="text-confirm shrink-0 mt-0.5" />,
  danger: <AlertCircle size={15} strokeWidth={2} className="text-danger shrink-0 mt-0.5" />,
};

const TONE_ACCENT_BAR: Readonly<Record<BaseToastTone, string>> = {
  neutral: "border-hairline",
  success: "border-hairline",
  confirm: "border-hairline",
  danger: "border-hairline",
};

function BaseToastViewportList({ position }: { readonly position: BaseToastPosition }) {
  const { toasts } = BaseUiToast.useToastManager<BaseToastData>();

  return (
    <BaseUiToast.Portal>
      <BaseUiToast.Viewport
        className={cn(
          "fixed z-[80] flex flex-col gap-2 w-[min(300px,calc(100%-32px))] pointer-events-none outline-none",
          position === "bottom-right"
            ? "bottom-4 right-4 items-end"
            : position === "top-right"
              ? "top-12 right-4 items-end"
              : "bottom-6 left-1/2 -translate-x-1/2 items-center",
        )}
      >
        {toasts.slice(-MAX_ACTIVE_TOASTS).map((item) => {
          const tone: BaseToastTone =
            item.data?.tone ??
            (item.type === "success" || item.type === "confirm" || item.type === "danger"
              ? item.type
              : "neutral");
          const action = item.data?.action;

          return (
            <BaseUiToast.Root
              key={item.id}
              toast={item}
              className={cn(
                "pointer-events-auto w-full rounded-control bg-surface border px-4 py-3 text-ink",
                "transition-[opacity,transform] duration-150 data-[starting-style]:opacity-0 data-[starting-style]:translate-y-2 data-[ending-style]:opacity-0 data-[ending-style]:scale-95",
                TONE_ACCENT_BAR[tone],
              )}
              style={{ boxShadow: "var(--shadow-popover)" }}
            >
              <BaseUiToast.Content className="flex items-start gap-2">
                {TONE_INDICATOR[tone]}
                <div className="flex-1 min-w-0 space-y-1">
                  {item.title ? (
                    <BaseUiToast.Title className="text-caption font-medium text-ink leading-snug">
                      {item.title}
                    </BaseUiToast.Title>
                  ) : null}
                  {item.description ? (
                    <BaseUiToast.Description className="text-micro text-ink-secondary leading-snug">
                      {item.description}
                    </BaseUiToast.Description>
                  ) : null}
                </div>
                {action ? (
                  <BaseUiToast.Action
                    onClick={() => {
                      action.onClick();
                      closeTrackedToast(item.id);
                    }}
                    className="shrink-0 h-7 px-3 rounded-sm bg-accent-soft text-accent-text hover:opacity-90 text-micro font-medium transition-opacity cursor-pointer"
                  >
                    {action.label}
                  </BaseUiToast.Action>
                ) : null}
                <BaseUiToast.Close
                  aria-label="关闭通知"
                  onClick={() => closeTrackedToast(item.id)}
                  className="shrink-0 w-6 h-6 min-w-[24px] min-h-[24px] rounded-sm inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-hover transition-colors cursor-pointer"
                >
                  <X size={13} strokeWidth={1.75} />
                </BaseUiToast.Close>
              </BaseUiToast.Content>
            </BaseUiToast.Root>
          );
        })}
      </BaseUiToast.Viewport>
    </BaseUiToast.Portal>
  );
}

export interface BaseToasterProps {
  readonly position?: BaseToastPosition;
  readonly timeout?: number;
  readonly limit?: number;
  readonly children?: ReactNode;
}

export function BaseToaster({
  position = "bottom-right",
  timeout = DEFAULT_INFO_TIMEOUT_MS,
  limit = MAX_ACTIVE_TOASTS,
  children,
}: BaseToasterProps) {
  return (
    <BaseUiToast.Provider
      toastManager={baseToastManager}
      timeout={timeout}
      limit={limit}
    >
      {children}
      <BaseToastViewportList position={position} />
    </BaseUiToast.Provider>
  );
}
