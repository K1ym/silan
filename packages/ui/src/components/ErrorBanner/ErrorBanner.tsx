import { cn } from "../../lib/cn.ts";
import { Button } from "../Button/Button.tsx";
import { Icon } from "../Icon/Icon.tsx";

export type ErrorBannerTone = "danger" | "confirm";

export interface ErrorBannerProps {
  readonly tone?: ErrorBannerTone;
  readonly title?: string;
  readonly message: string;
  readonly onRetry?: () => void;
  readonly retryLabel?: string;
  readonly onDismiss?: () => void;
  readonly className?: string;
}

export function ErrorBanner({
  tone = "danger",
  title,
  message,
  onRetry,
  retryLabel = "重试",
  onDismiss,
  className,
}: ErrorBannerProps) {
  const isDanger = tone === "danger";

  return (
    <div
      role="alert"
      className={cn(
        "rounded-control px-3.5 py-3 flex items-start gap-2.5 border border-hairline",
        isDanger
          ? "bg-danger-surface text-danger"
          : "bg-confirm-surface text-confirm",
        className,
      )}
    >
      <Icon
        name={isDanger ? "alert" : "alertTriangle"}
        size="sm"
        className="shrink-0 mt-0.5"
      />
      <div className="flex-1 min-w-0 space-y-0.5">
        {title ? (
          <div className="text-caption font-semibold leading-snug">{title}</div>
        ) : null}
        <p className="text-caption leading-snug break-words">{message}</p>
      </div>
      {onRetry || onDismiss ? (
        <div className="flex items-center gap-1.5 shrink-0">
          {onRetry ? (
            <Button variant="secondary" size="xs" onClick={onRetry}>
              {retryLabel}
            </Button>
          ) : null}
          {onDismiss ? (
            <button
              type="button"
              aria-label="关闭提示"
              onClick={onDismiss}
              className="size-6 rounded-sm inline-flex items-center justify-center opacity-75 hover:opacity-100 hover:bg-surface-hover transition-colors cursor-pointer"
            >
              <Icon name="x" size="sm" />
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
