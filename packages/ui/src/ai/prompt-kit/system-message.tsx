import { cva, type VariantProps } from "class-variance-authority"
import { AlertCircle, AlertTriangle, Info } from "lucide-react"
import type * as React from "react"
import { Button } from "../../components/coss/button.tsx"
import { cn } from "../../lib/utils.ts"

const systemMessageVariants = cva(
  "flex flex-row items-center gap-2.5 rounded-[10px] border py-2 pr-2.5 pl-3 text-[13px]",
  {
    variants: {
      variant: {
        action: "border-border/75 bg-muted/60 text-foreground",
        error: "border-destructive/20 bg-destructive/6 text-destructive-foreground",
        warning: "border-warning/20 bg-warning/6 text-warning-foreground",
      },
      fill: {
        true: "",
        false: "",
      },
    },
    compoundVariants: [
      {
        variant: "action",
        fill: false,
        class: "border-border bg-surface-subtle/60",
      },
    ],
    defaultVariants: {
      variant: "action",
      fill: false,
    },
  }
)

export type SystemMessageProps = React.ComponentProps<"div"> &
  VariantProps<typeof systemMessageVariants> & {
    icon?: React.ReactNode
    isIconHidden?: boolean
    cta?: {
      label: string
      onClick?: () => void
      variant?: "solid" | "outline" | "ghost"
    }
  }

export function SystemMessage({
  children,
  variant = "action",
  fill = false,
  icon,
  isIconHidden = false,
  cta,
  className,
  ...props
}: SystemMessageProps) {
  const getDefaultIcon = () => {
    if (isIconHidden) return null
    switch (variant) {
      case "error":
        return <AlertCircle className="size-3.5 shrink-0" />
      case "warning":
        return <AlertTriangle className="size-3.5 shrink-0" />
      default:
        return <Info className="size-3.5 shrink-0 text-muted-foreground" />
    }
  }

  const resolvedIcon = isIconHidden ? null : (icon ?? getDefaultIcon())

  return (
    <div
      data-slot="system-message"
      data-variant={variant}
      className={cn(systemMessageVariants({ variant, fill }), className)}
      {...props}
    >
      <div className="flex flex-1 flex-row items-center gap-2 leading-normal">
        {resolvedIcon ? (
          <div className="flex shrink-0 items-center justify-center">{resolvedIcon}</div>
        ) : null}
        <div className="min-w-0 flex-1 text-[13px]">{children}</div>
      </div>

      {cta ? (
        <Button
          variant={cta.variant === "outline" ? "outline" : cta.variant === "ghost" ? "ghost" : "default"}
          size="sm"
          onClick={cta.onClick}
        >
          {cta.label}
        </Button>
      ) : null}
    </div>
  )
}
