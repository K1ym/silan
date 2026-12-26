import {
  CheckCircle,
  ChevronDown,
  Loader2,
  Settings,
  XCircle,
} from "lucide-react"
import { useState } from "react"
import { Button } from "../../components/coss/button.tsx"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "../../components/coss/collapsible.tsx"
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
  className?: string
}

const Tool = ({ toolPart, defaultOpen = false, className }: ToolProps) => {
  const [isOpen, setIsOpen] = useState(defaultOpen)

  const { state, input, output, toolCallId } = toolPart

  const getStateIcon = () => {
    switch (state) {
      case "input-streaming":
        return <Loader2 className="size-4 animate-spin text-brand-text" />
      case "input-available":
        return <Settings className="size-4 text-warning-foreground" />
      case "output-available":
        return <CheckCircle className="size-4 text-success-foreground" />
      case "output-error":
        return <XCircle className="size-4 text-destructive-foreground" />
      default:
        return <Settings className="size-4 text-muted-foreground" />
    }
  }

  const getStateBadge = () => {
    const baseClasses = "rounded-full px-2 py-0.5 text-xs font-medium"
    switch (state) {
      case "input-streaming":
        return (
          <span className={cn(baseClasses, "bg-brand-soft text-brand-text")}>
            执行中
          </span>
        )
      case "input-available":
        return (
          <span className={cn(baseClasses, "bg-muted text-warning-foreground")}>
            已就绪
          </span>
        )
      case "output-available":
        return (
          <span className={cn(baseClasses, "bg-muted text-success-foreground")}>
            已完成
          </span>
        )
      case "output-error":
        return (
          <span
            className={cn(
              baseClasses,
              "bg-destructive/12 text-destructive-foreground"
            )}
          >
            执行异常
          </span>
        )
      default:
        return (
          <span className={cn(baseClasses, "bg-muted text-muted-foreground")}>
            待处理
          </span>
        )
    }
  }

  const formatValue = (value: unknown): string => {
    if (value === null) return "null"
    if (value === undefined) return "undefined"
    if (typeof value === "string") return value
    if (typeof value === "object") {
      return JSON.stringify(value, null, 2)
    }
    return String(value)
  }

  return (
    <div
      className={cn(
        "border-border mt-3 overflow-hidden rounded-lg border",
        className
      )}
    >
      <Collapsible open={isOpen} onOpenChange={setIsOpen}>
        <CollapsibleTrigger
          render={
            <Button
              variant="ghost"
              className="bg-background h-auto w-full justify-between rounded-b-none px-3 py-2 font-normal"
            >
              <div className="flex items-center gap-2">
                {getStateIcon()}
                <span className="text-sm font-medium text-foreground">
                  {toolPart.type}
                </span>
                {getStateBadge()}
              </div>
              <ChevronDown
                className={cn(
                  "size-4 text-muted-foreground transition-transform duration-150",
                  isOpen && "rotate-180"
                )}
              />
            </Button>
          }
        />
        <CollapsibleContent className="border-border border-t overflow-hidden">
          <div className="bg-background space-y-3 p-3">
            {input && Object.keys(input).length > 0 && (
              <div>
                <h4 className="text-muted-foreground mb-1.5 text-xs font-medium">
                  输入
                </h4>
                <div className="bg-muted/40 border-border rounded-md border p-2.5 font-mono text-xs">
                  {Object.entries(input).map(([key, value]) => (
                    <div key={key} className="mb-1 last:mb-0">
                      <span className="text-muted-foreground">{key}:</span>{" "}
                      <span className="text-foreground">{formatValue(value)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {output && (
              <div>
                <h4 className="text-muted-foreground mb-1.5 text-xs font-medium">
                  输出
                </h4>
                <div className="bg-muted/40 border-border max-h-60 overflow-auto rounded-md border p-2.5 font-mono text-xs">
                  <pre className="m-0 whitespace-pre-wrap text-foreground">
                    {formatValue(output)}
                  </pre>
                </div>
              </div>
            )}

            {state === "output-error" && toolPart.errorText && (
              <div>
                <h4 className="mb-1.5 text-xs font-medium text-destructive-foreground">
                  错误说明
                </h4>
                <div className="border-destructive/30 bg-destructive/8 rounded-md border p-2.5 text-xs text-destructive-foreground">
                  {toolPart.errorText}
                </div>
              </div>
            )}

            {state === "input-streaming" && (
              <div className="text-muted-foreground text-xs">
                正在执行工具调用…
              </div>
            )}

            {toolCallId && (
              <div className="text-muted-foreground border-border border-t pt-2 text-xs">
                <span className="font-mono">调用编号：{toolCallId}</span>
              </div>
            )}
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}

export { Tool }
