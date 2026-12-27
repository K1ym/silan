import { AlertCircle, Check, ChevronRight, Copy, Loader2, RotateCw } from "lucide-react"
import { useState, type ReactNode } from "react"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "../../components/coss/collapsible.tsx"
import { TextShimmer } from "../../components/motion/text-shimmer.tsx"
import { cn } from "../../lib/utils.ts"

export type ToolPart = {
  type: string
  state:
    | "input-streaming"
    | "input-available"
    | "output-available"
    | "output-error"
  input?: Record<string, unknown>
  output?: Record<string, unknown>
  toolCallId?: string
  errorText?: string
  /** Optional elapsed duration caption, e.g. "0.4s". */
  durationLabel?: string
}

export type ToolProps = {
  toolPart: ToolPart
  defaultOpen?: boolean
  /** Optional elapsed duration override, e.g. "0.4s". */
  durationLabel?: string
  /** Optional custom leading linear icon (defaults to understated check or loader). */
  icon?: ReactNode
  onRetry?: () => void
  className?: string
}

function formatScalar(value: unknown): string {
  if (value === null) return "无"
  if (value === undefined) return "—"
  if (typeof value === "string") return value
  if (typeof value === "number" || typeof value === "boolean") return String(value)
  if (Array.isArray(value)) return value.map(formatScalar).join("、")
  return JSON.stringify(value)
}

function summarizeRecord(record?: Record<string, unknown>): string | null {
  if (!record) return null
  const entries = Object.entries(record)
  if (entries.length === 0) return null
  return entries.map(([key, val]) => `${key}：${formatScalar(val)}`).join(" · ")
}

const Tool = ({
  toolPart,
  defaultOpen = false,
  durationLabel,
  icon,
  onRetry,
  className,
}: ToolProps) => {
  const [isOpen, setIsOpen] = useState(defaultOpen)
  const [showRaw, setShowRaw] = useState(false)
  const [copied, setCopied] = useState(false)

  const { state, input, output, toolCallId, errorText } = toolPart
  const resolvedDuration = durationLabel ?? toolPart.durationLabel
  const isStreaming = state === "input-streaming"
  const isError = state === "output-error"
  const inputSummary = summarizeRecord(input)
  const outputSummary = summarizeRecord(output)
  const hasRawData = Boolean(
    (input && Object.keys(input).length > 0) ||
      (output && Object.keys(output).length > 0) ||
      toolCallId
  )
  const hasDetails = Boolean(inputSummary || outputSummary || errorText || isStreaming || toolCallId)

  const handleCopyRaw = () => {
    const rawText = JSON.stringify(
      {
        ...(input ? { input } : {}),
        ...(output ? { output } : {}),
        ...(toolCallId ? { toolCallId } : {}),
      },
      null,
      2
    )
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(rawText)
    }
    setCopied(true)
    if (typeof window !== "undefined") {
      window.setTimeout(() => setCopied(false), 1400)
    }
  }

  const renderLeadingIcon = () => {
    if (isStreaming) {
      return <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" aria-hidden="true" />
    }
    if (isError) {
      return <AlertCircle className="size-3.5 shrink-0 text-destructive-foreground" aria-hidden="true" />
    }
    if (icon) {
      return <span className="inline-flex size-3.5 shrink-0 items-center justify-center text-muted-foreground/80">{icon}</span>
    }
    return <Check className="size-3.5 shrink-0 text-muted-foreground/85" aria-hidden="true" />
  }

  return (
    <div data-slot="tool" data-state={state} className={cn("min-w-0", className)}>
      <Collapsible open={isOpen} onOpenChange={setIsOpen}>
        <CollapsibleTrigger
          className={cn(
            "group/tool inline-flex h-6 max-w-full cursor-pointer items-center gap-1.5 text-left text-[13px] font-normal transition-colors outline-none focus-visible:text-foreground",
            isError
              ? "text-destructive-foreground"
              : "text-muted-foreground hover:text-foreground"
          )}
        >
          {renderLeadingIcon()}
          {isStreaming ? (
            <TextShimmer as="span" className="truncate text-[13px] font-normal">
              {toolPart.type}
            </TextShimmer>
          ) : (
            <span className="truncate">{toolPart.type}</span>
          )}
          {resolvedDuration && !isStreaming ? (
            <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground/80">
              · {resolvedDuration}
            </span>
          ) : null}
          {hasDetails ? (
            <ChevronRight
              aria-hidden="true"
              className={cn(
                "size-3 shrink-0 opacity-60 transition-[transform,opacity] duration-150 group-hover/tool:opacity-100",
                isOpen && "rotate-90"
              )}
            />
          ) : null}
        </CollapsibleTrigger>

        {hasDetails ? (
          <CollapsibleContent className="overflow-hidden">
            <div className="mt-1.5 ml-[6px] space-y-1 border-l border-border py-0.5 pl-3.5 text-[12.5px] leading-relaxed text-muted-foreground">
              {inputSummary ? <div data-tool-summary="input">{inputSummary}</div> : null}
              {outputSummary ? (
                <div data-tool-summary="output" className="text-foreground/85">
                  {outputSummary}
                </div>
              ) : null}
              {isError && errorText ? (
                <div className="text-destructive-foreground">{errorText}</div>
              ) : null}
              {isStreaming && !outputSummary ? (
                <div className="text-muted-foreground/80">正在处理中…</div>
              ) : null}

              {hasRawData || onRetry ? (
                <div className="flex flex-wrap items-center gap-3 pt-0.5">
                  {hasRawData ? (
                    <button
                      type="button"
                      onClick={() => setShowRaw((v) => !v)}
                      className="cursor-pointer text-[11px] font-normal text-muted-foreground transition-colors hover:text-foreground"
                    >
                      {showRaw ? "收起原始参数" : "查看原始参数"}
                    </button>
                  ) : null}
                  {hasRawData && showRaw ? (
                    <button
                      type="button"
                      onClick={handleCopyRaw}
                      className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
                    >
                      <Copy className="size-3" aria-hidden="true" />
                      <span>{copied ? "已复制" : "复制"}</span>
                    </button>
                  ) : null}
                  {onRetry ? (
                    <button
                      type="button"
                      onClick={onRetry}
                      className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
                    >
                      <RotateCw className="size-3" aria-hidden="true" />
                      <span>重试</span>
                    </button>
                  ) : null}
                </div>
              ) : null}
              {hasRawData && showRaw ? (
                <pre className="mt-1.5 max-h-48 overflow-auto rounded-md bg-muted/70 p-2.5 font-mono text-[11px] leading-relaxed text-muted-foreground">
                  {JSON.stringify(
                    {
                      ...(input ? { input } : {}),
                      ...(output ? { output } : {}),
                      ...(toolCallId ? { toolCallId } : {}),
                    },
                    null,
                    2
                  )}
                </pre>
              ) : null}
            </div>
          </CollapsibleContent>
        ) : null}
      </Collapsible>
    </div>
  )
}

export interface ToolGroupProps {
  items: readonly ToolPart[]
  summaryLabel?: string
  totalDurationLabel?: string
  defaultOpen?: boolean
  className?: string
}

/**
 * Route A B1 / B4 Silent Multi-Tool Trace Group (`✓ 已调用 3 项工具 · 0.6s ⌄`).
 * Collapses consecutive quiet tool lookups into a single frameless line with smooth CSS grid expand.
 */
function ToolGroup({
  items,
  summaryLabel,
  totalDurationLabel,
  defaultOpen = false,
  className,
}: ToolGroupProps) {
  const [open, setOpen] = useState(defaultOpen)
  const anyStreaming = items.some((t) => t.state === "input-streaming")
  const anyError = items.some((t) => t.state === "output-error")
  const resolvedSummary =
    summaryLabel ??
    (anyStreaming ? `正在核对 ${items.length} 项资料…` : `已调用 ${items.length} 项工具`)

  return (
    <div data-slot="tool-group" className={cn("flex min-w-0 flex-col", className)}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={cn(
          "group/tool-group inline-flex h-6 w-fit max-w-full cursor-pointer items-center gap-1.5 text-left text-[13px] font-normal transition-colors outline-none focus-visible:text-foreground",
          anyError ? "text-destructive-foreground" : "text-muted-foreground hover:text-foreground"
        )}
      >
        {anyStreaming ? (
          <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
        ) : anyError ? (
          <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
        ) : (
          <Check className="size-3.5 shrink-0 text-muted-foreground/85" aria-hidden="true" />
        )}
        <span className="truncate">{resolvedSummary}</span>
        {totalDurationLabel && !anyStreaming ? (
          <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground/80">
            · {totalDurationLabel}
          </span>
        ) : null}
        <ChevronRight
          aria-hidden="true"
          className={cn(
            "size-3 shrink-0 opacity-60 transition-[transform,opacity] duration-150 group-hover/tool-group:opacity-100",
            open && "rotate-90"
          )}
        />
      </button>

      <div
        className={cn(
          "grid transition-[grid-template-rows] duration-180 ease-out",
          open ? "grid-rows-[1fr]" : "grid-rows-[0fr]"
        )}
      >
        <div className="overflow-hidden">
          <div className="mt-1.5 ml-[6px] flex flex-col gap-1 border-l border-border py-0.5 pl-3.5">
            {items.map((part, idx) => (
              <Tool key={part.toolCallId ?? `${part.type}-${idx}`} toolPart={part} />
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

export { Tool, ToolGroup }
