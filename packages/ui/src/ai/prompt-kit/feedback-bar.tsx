import { Check, ChevronLeft, ChevronRight, Copy, RotateCw, ThumbsDown, ThumbsUp, X } from "lucide-react"
import { useState, type ReactNode } from "react"
import { cn } from "../../lib/utils.ts"

export type FeedbackBarVariant = "inline" | "card"

export type FeedbackBarLabels = {
  helpful?: string
  notHelpful?: string
  close?: string
  copy?: string
  retry?: string
  prevVersion?: string
  nextVersion?: string
}

export type FeedbackBarProps = {
  className?: string
  /** Optional compact prompt caption. */
  title?: string
  icon?: ReactNode
  /** Default "inline" renders a frameless Claude/Codex micro action row; "card" keeps a quiet bordered strip. */
  variant?: FeedbackBarVariant
  labels?: FeedbackBarLabels
  /** Optional version branch stepper (`2 / 3`) absorbed from affectUI `message-actions-clean`. */
  version?: number
  totalVersions?: number
  onVersionChange?: (nextVersion: number) => void
  /** Optional expandable negative-feedback reason chips (e.g. `不够准确`, `篇幅偏长`). */
  feedbackReasons?: readonly string[]
  onFeedbackSubmit?: (reason: string) => void
  onCopy?: () => void
  onRetry?: () => void
  onHelpful?: () => void
  onNotHelpful?: () => void
  onClose?: () => void
}

const DEFAULT_FEEDBACK_REASONS: readonly string[] = [
  "不够准确",
  "篇幅偏长",
  "未按指令",
  "其他",
]

export function FeedbackBar({
  className,
  title,
  icon,
  variant = "inline",
  labels,
  version,
  totalVersions,
  onVersionChange,
  feedbackReasons,
  onFeedbackSubmit,
  onCopy,
  onRetry,
  onHelpful,
  onNotHelpful,
  onClose,
}: FeedbackBarProps) {
  const [copied, setCopied] = useState(false)
  const [rating, setRating] = useState<"up" | "down" | null>(null)
  const [reasonsOpen, setReasonsOpen] = useState(false)
  const [pickedReason, setPickedReason] = useState<string | null>(null)

  const helpfulLabel = labels?.helpful ?? "有帮助"
  const notHelpfulLabel = labels?.notHelpful ?? "待改进"
  const closeLabel = labels?.close ?? "关闭"
  const copyLabel = labels?.copy ?? "复制"
  const retryLabel = labels?.retry ?? "重新生成"
  const prevVersionLabel = labels?.prevVersion ?? "上一版回复"
  const nextVersionLabel = labels?.nextVersion ?? "下一版回复"

  const reasons = feedbackReasons ?? (onFeedbackSubmit ? DEFAULT_FEEDBACK_REASONS : undefined)
  const hasStepper =
    typeof version === "number" && typeof totalVersions === "number" && totalVersions > 1

  const btnClass =
    "inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"

  const handleCopy = () => {
    onCopy?.()
    setCopied(true)
    if (typeof window !== "undefined") {
      window.setTimeout(() => setCopied(false), 1400)
    }
  }

  const handleHelpful = () => {
    setRating("up")
    setReasonsOpen(false)
    onHelpful?.()
  }

  const handleNotHelpful = () => {
    setRating("down")
    if (reasons && reasons.length > 0) {
      setReasonsOpen((v) => !v)
    }
    onNotHelpful?.()
  }

  const stepperEl = hasStepper ? (
    <span
      data-slot="feedback-version-stepper"
      className="mr-1 inline-flex items-center gap-0.5 font-mono text-xs tabular-nums text-muted-foreground"
    >
      <button
        type="button"
        aria-label={prevVersionLabel}
        disabled={version! <= 1}
        onClick={() => onVersionChange?.(Math.max(1, version! - 1))}
        className={btnClass}
      >
        <ChevronLeft className="size-3.5" aria-hidden="true" />
      </button>
      <span className="px-0.5">
        {version} / {totalVersions}
      </span>
      <button
        type="button"
        aria-label={nextVersionLabel}
        disabled={version! >= totalVersions!}
        onClick={() => onVersionChange?.(Math.min(totalVersions!, version! + 1))}
        className={btnClass}
      >
        <ChevronRight className="size-3.5" aria-hidden="true" />
      </button>
    </span>
  ) : null

  if (variant === "card") {
    return (
      <div
        data-slot="feedback-bar"
        data-variant="card"
        className={cn(
          "inline-flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card px-3 py-1.5 text-xs shadow-xs",
          className
        )}
      >
        {icon}
        {title ? <span className="font-normal text-muted-foreground">{title}</span> : null}
        <div className="flex items-center gap-0.5">
          {stepperEl}
          {onCopy ? (
            <button type="button" className={btnClass} aria-label={copyLabel} onClick={handleCopy}>
              {copied ? <Check className="size-3.5 text-success-foreground" /> : <Copy className="size-3.5" />}
            </button>
          ) : null}
          <button
            type="button"
            className={cn(btnClass, rating === "up" && "text-brand-text")}
            aria-label={helpfulLabel}
            aria-pressed={rating === "up"}
            onClick={handleHelpful}
          >
            <ThumbsUp className="size-3.5" />
          </button>
          <button
            type="button"
            className={cn(btnClass, rating === "down" && "text-foreground")}
            aria-label={notHelpfulLabel}
            aria-pressed={rating === "down"}
            onClick={handleNotHelpful}
          >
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
    <div className="flex flex-col gap-1.5">
      <div
        data-slot="feedback-bar"
        data-variant="inline"
        className={cn(
          "-ml-1.5 inline-flex flex-wrap items-center gap-0.5 text-xs text-muted-foreground",
          className
        )}
      >
        {stepperEl}
        {onCopy ? (
          <button type="button" className={btnClass} aria-label={copyLabel} onClick={handleCopy}>
            {copied ? <Check className="size-3.5 text-success-foreground" /> : <Copy className="size-3.5" />}
          </button>
        ) : null}
        <button
          type="button"
          className={cn(btnClass, rating === "up" && "text-brand-text")}
          aria-label={helpfulLabel}
          aria-pressed={rating === "up"}
          onClick={handleHelpful}
        >
          <ThumbsUp className="size-3.5" />
        </button>
        <button
          type="button"
          className={cn(btnClass, rating === "down" && "text-foreground")}
          aria-label={notHelpfulLabel}
          aria-pressed={rating === "down"}
          onClick={handleNotHelpful}
        >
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
        {pickedReason ? (
          <span className="ml-1.5 text-xs text-muted-foreground">已记录：{pickedReason}</span>
        ) : null}
        {onClose ? (
          <button type="button" className={btnClass} aria-label={closeLabel} onClick={onClose}>
            <X className="size-3.5" />
          </button>
        ) : null}
      </div>

      {reasons && reasons.length > 0 ? (
        <div
          className={cn(
            "grid transition-[grid-template-rows] duration-180 ease-out",
            reasonsOpen ? "grid-rows-[1fr]" : "grid-rows-[0fr]"
          )}
        >
          <div className="overflow-hidden">
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              {reasons.map((reason) => (
                <button
                  key={reason}
                  type="button"
                  onClick={() => {
                    setPickedReason(reason)
                    setReasonsOpen(false)
                    onFeedbackSubmit?.(reason)
                  }}
                  className="cursor-pointer rounded-lg border border-border bg-card px-2.5 py-1 text-xs text-foreground shadow-xs transition-colors hover:border-border-strong hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {reason}
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
