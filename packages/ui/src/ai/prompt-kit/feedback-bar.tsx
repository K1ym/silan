import { Copy, RotateCw, ThumbsDown, ThumbsUp, X } from "lucide-react"
import { cn } from "../../lib/utils.ts"

export type FeedbackBarVariant = "inline" | "card"

export type FeedbackBarLabels = {
  helpful?: string
  notHelpful?: string
  close?: string
  copy?: string
  retry?: string
}

export type FeedbackBarProps = {
  className?: string
  /** Optional compact prompt caption. */
  title?: string
  icon?: React.ReactNode
  /** Default "inline" renders a frameless Claude/Codex micro action row; "card" keeps a quiet bordered strip. */
  variant?: FeedbackBarVariant
  labels?: FeedbackBarLabels
  onCopy?: () => void
  onRetry?: () => void
  onHelpful?: () => void
  onNotHelpful?: () => void
  onClose?: () => void
}

export function FeedbackBar({
  className,
  title,
  icon,
  variant = "inline",
  labels,
  onCopy,
  onRetry,
  onHelpful,
  onNotHelpful,
  onClose,
}: FeedbackBarProps) {
  const helpfulLabel = labels?.helpful ?? "有帮助"
  const notHelpfulLabel = labels?.notHelpful ?? "待改进"
  const closeLabel = labels?.close ?? "关闭"
  const copyLabel = labels?.copy ?? "复制"
  const retryLabel = labels?.retry ?? "重新生成"

  const btnClass =
    "inline-flex size-6.5 cursor-pointer items-center justify-center rounded-md text-muted-foreground/75 transition-colors hover:bg-accent hover:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"

  if (variant === "card") {
    return (
      <div
        data-slot="feedback-bar"
        data-variant="card"
        className={cn(
          "inline-flex items-center gap-2 rounded-[10px] border border-border bg-background px-3 py-1.5 text-xs",
          className
        )}
      >
        {icon}
        {title ? <span className="font-normal text-muted-foreground">{title}</span> : null}
        <div className="flex items-center gap-0.5">
          {onCopy ? (
            <button type="button" className={btnClass} aria-label={copyLabel} onClick={onCopy}>
              <Copy className="size-3.5" />
            </button>
          ) : null}
          <button type="button" className={btnClass} aria-label={helpfulLabel} onClick={onHelpful}>
            <ThumbsUp className="size-3.5" />
          </button>
          <button type="button" className={btnClass} aria-label={notHelpfulLabel} onClick={onNotHelpful}>
            <ThumbsDown className="size-3.5" />
          </button>
          {onRetry ? (
            <button type="button" className={btnClass} aria-label={retryLabel} onClick={onRetry}>
              <RotateCw className="size-3.5" />
            </button>
          ) : null}
          {onClose ? (
            <button type="button" className={btnClass} aria-label={closeLabel} onClick={onClose}>
              <X className="size-3.5" />
            </button>
          ) : null}
        </div>
      </div>
    )
  }

  return (
    <div
      data-slot="feedback-bar"
      data-variant="inline"
      className={cn(
        "-ml-1.5 inline-flex items-center gap-1 text-xs text-muted-foreground/75",
        className
      )}
    >
      {onCopy ? (
        <button type="button" className={btnClass} aria-label={copyLabel} onClick={onCopy}>
          <Copy className="size-3.5" />
        </button>
      ) : null}
      <button type="button" className={btnClass} aria-label={helpfulLabel} onClick={onHelpful}>
        <ThumbsUp className="size-3.5" />
      </button>
      <button type="button" className={btnClass} aria-label={notHelpfulLabel} onClick={onNotHelpful}>
        <ThumbsDown className="size-3.5" />
      </button>
      {onRetry ? (
        <button type="button" className={btnClass} aria-label={retryLabel} onClick={onRetry}>
          <RotateCw className="size-3.5" />
        </button>
      ) : null}
      {title ? (
        <span className="ml-1 inline-flex items-center gap-1 text-xs font-normal text-muted-foreground">
          {icon}
          <span>{title}</span>
        </span>
      ) : null}
      {onClose ? (
        <button type="button" className={btnClass} aria-label={closeLabel} onClick={onClose}>
          <X className="size-3.5" />
        </button>
      ) : null}
    </div>
  )
}
