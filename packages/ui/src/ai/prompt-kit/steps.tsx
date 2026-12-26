import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "../../components/coss/collapsible.tsx"
import { cn } from "../../lib/utils.ts"
import { ChevronRight } from "lucide-react"

export type StepsItemProps = React.ComponentProps<"div">

export const StepsItem = ({
  children,
  className,
  ...props
}: StepsItemProps) => (
  <div
    className={cn("text-[12.5px] leading-[1.6] text-muted-foreground/90", className)}
    {...props}
  >
    {children}
  </div>
)

export type StepsTriggerProps = React.ComponentProps<
  typeof CollapsibleTrigger
> & {
  leftIcon?: React.ReactNode
  swapIconOnHover?: boolean
}

export const StepsTrigger = ({
  children,
  className,
  leftIcon,
  swapIconOnHover: _swapIconOnHover,
  ...props
}: StepsTriggerProps) => (
  <CollapsibleTrigger
    className={cn(
      "group/trigger inline-flex w-full cursor-pointer items-center justify-start gap-1.5 text-left text-[13px] font-normal text-muted-foreground transition-colors hover:text-foreground outline-none focus-visible:text-foreground",
      className
    )}
    {...props}
  >
    {leftIcon ? (
      <span className="inline-flex size-3.5 shrink-0 items-center justify-center text-muted-foreground/70">
        {leftIcon}
      </span>
    ) : null}
    <span className="truncate">{children}</span>
    <ChevronRight
      aria-hidden="true"
      className="size-3 shrink-0 opacity-55 transition-[transform,opacity] duration-150 group-hover/trigger:opacity-100 group-data-[panel-open]/trigger:rotate-90 group-aria-expanded/trigger:rotate-90"
    />
  </CollapsibleTrigger>
)

export type StepsContentProps = React.ComponentProps<
  typeof CollapsibleContent
> & {
  bar?: React.ReactNode
}

export const StepsContent = ({
  children,
  className,
  bar,
  ...props
}: StepsContentProps) => {
  return (
    <CollapsibleContent
      className={cn("overflow-hidden text-muted-foreground", className)}
      {...props}
    >
      <div className="mt-2 grid max-w-full min-w-0 grid-cols-[min-content_minmax(0,1fr)] items-start gap-x-3">
        <div className="min-w-0 self-stretch">{bar ?? <StepsBar />}</div>
        <div className="min-w-0 space-y-1.5 py-0.5">{children}</div>
      </div>
    </CollapsibleContent>
  )
}

export type StepsBarProps = React.HTMLAttributes<HTMLDivElement>

export const StepsBar = ({ className, ...props }: StepsBarProps) => (
  <div
    className={cn("ml-[6.5px] h-full w-px bg-border", className)}
    aria-hidden="true"
    {...props}
  />
)

export type StepsProps = React.ComponentProps<typeof Collapsible>

export function Steps({ defaultOpen = true, className, ...props }: StepsProps) {
  return (
    <Collapsible
      className={cn(className)}
      defaultOpen={defaultOpen}
      {...props}
    />
  )
}
