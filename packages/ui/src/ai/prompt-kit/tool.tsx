import { AlertCircle, ChevronRight, FileSearch, Loader2 } from "lucide-react"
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
}

export type ToolProps = {
  toolPart: ToolPart
  defaultOpen?: boolean
  /** Optional custom leading linear icon (defaults to understated muted icon). */
  icon?: ReactNode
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

const Tool = ({ toolPart, defaultOpen = false, icon, className }: ToolProps) => {
  const [isOpen, setIsOpen] = useState(defaultOpen)
  const [showRaw, setShowRaw] = useState(false)

  const { state, input, output, toolCallId, errorText } = toolPart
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

  const renderLeadingIcon = () => {
    if (isStreaming) {
      return <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" aria-hidden="true" />
    }
    if (isError) {
      return <AlertCircle className="size-3.5 shrink-0 text-destructive-foreground" aria-hidden="true" />
    }
    if (icon) {
      return <span className="inline-flex size-3.5 shrink-0 items-center justify-center text-muted-foreground/70">{icon}</span>
    }
    return <FileSearch className="size-3.5 shrink-0 text-muted-foreground/70" aria-hidden="true" />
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
          {hasDetails ? (
            <ChevronRight
              aria-hidden="true"
              className={cn(
                "size-3 shrink-0 opacity-55 transition-[transform,opacity] duration-150 group-hover/tool:opacity-100",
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

              {hasRawData ? (
                <div className="pt-0.5">
                  <button
                    type="button"
                    onClick={() => setShowRaw((v) => !v)}
                    className="cursor-pointer text-[11px] font-normal text-muted-foreground/75 transition-colors hover:text-foreground"
                  >
                    {showRaw ? "收起原始参数" : "查看原始参数"}
                  </button>
                  {showRaw ? (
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
              ) : null}
            </div>
          </CollapsibleContent>
        ) : null}
      </Collapsible>
    </div>
  )
}

export { Tool }
