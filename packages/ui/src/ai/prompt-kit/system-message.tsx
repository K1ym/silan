import { cva, type VariantProps } from "class-variance-authority"
import { AlertCircle, AlertTriangle, Info } from "lucide-react"
import type * as React from "react"
import { Button } from "../../components/coss/button.tsx"
import { cn } from "../../lib/utils.ts"

const systemMessageVariants = cva(
  "flex flex-row items-center gap-3 rounded-xl border py-2.5 pr-2.5 pl-3.5 text-sm",
  {
    variants: {
      variant: {
        action: "text-foreground",
        error: "text-destructive-foreground",
        warning: "text-warning-foreground",
      },
      fill: {
        true: "bg-background",
        false: "",
      },
    },
    compoundVariants: [
      {
        variant: "action",
        fill: true,
        class: "border-transparent bg-muted",
      },
      {
        variant: "error",
        fill: true,
        class: "border-transparent bg-destructive/10",
      },
      {
        variant: "warning",
        fill: true,
        class: "border-transparent bg-warning/12",
      },
      {
        variant: "action",
        fill: false,
        class: "border-border bg-card",
      },
      {
        variant: "error",
        fill: false,
        class: "border-destructive/35 bg-card",
      },
      {
        variant: "warning",
        fill: false,
        class: "border-warning/35 bg-card",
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
        return <AlertCircle className="size-4 shrink-0" />
      case "warning":
        return <AlertTriangle className="size-4 shrink-0" />
      default:
        return <Info className="size-4 shrink-0 text-brand-text" />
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
      <div className="flex flex-1 flex-row items-center gap-2.5 leading-normal">
        {resolvedIcon ? (
          <div className="flex shrink-0 items-center justify-center">{resolvedIcon}</div>
        ) : null}
        <div className="min-w-0 flex-1 text-sm">{children}</div>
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
