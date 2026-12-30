import type { ReactNode } from "react";
import { Toast as BaseUiToast } from "@base-ui/react/toast";
import { AlertCircle, AlertTriangle, CheckCircle2, X } from "lucide-react";
import { cn } from "../lib/cn.ts";

export type BaseToastTone = "neutral" | "success" | "confirm" | "danger";
export type BaseToastPosition = "top-right" | "bottom-center";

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

export function dispatchBaseToast(input: string | BaseToastOptions): string {
  const opts: BaseToastOptions =
    typeof input === "string" ? { title: input } : input;
  return baseToastManager.add({
    id: opts.id,
    title: opts.title,
    description: opts.description,
    type: opts.tone ?? "neutral",
    timeout: opts.timeout,
    priority: opts.tone === "danger" ? "high" : "low",
    data: {
      tone: opts.tone ?? "neutral",
      action: opts.action,
    },
  });
}

export function dismissBaseToast(id?: string): void {
  baseToastManager.close(id);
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
          "fixed z-50 flex flex-col gap-2 w-[min(360px,calc(100%-32px))] pointer-events-none outline-none",
          position === "top-right"
            ? "top-4 right-4 items-end"
            : "bottom-6 left-1/2 -translate-x-1/2 items-center",
        )}
      >
        {toasts.map((item) => {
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
                "pointer-events-auto w-full rounded-control bg-surface border px-3.5 py-2.5 text-ink",
                "transition-[opacity,transform] duration-150 data-[starting-style]:opacity-0 data-[starting-style]:translate-y-2 data-[ending-style]:opacity-0 data-[ending-style]:scale-95",
                TONE_ACCENT_BAR[tone],
              )}
              style={{ boxShadow: "var(--shadow-popover)" }}
            >
              <BaseUiToast.Content className="flex items-start gap-2.5">
                {TONE_INDICATOR[tone]}
                <div className="flex-1 min-w-0 space-y-0.5">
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
                      baseToastManager.close(item.id);
                    }}
                    className="shrink-0 h-7 px-2.5 rounded-sm bg-accent-soft text-accent-text hover:opacity-90 text-micro font-medium transition-opacity cursor-pointer"
                  >
                    {action.label}
                  </BaseUiToast.Action>
                ) : null}
                <BaseUiToast.Close
                  aria-label="关闭通知"
                  className="shrink-0 size-6 rounded-sm inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-hover transition-colors cursor-pointer"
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
  position = "bottom-center",
  timeout = 4200,
  limit = 4,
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
