import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "../../components/coss/collapsible.tsx"
import { cn } from "../../lib/utils.ts"
import { ChevronRight, Circle } from "lucide-react"
import React from "react"

export type ChainOfThoughtItemProps = React.ComponentProps<"div">

export const ChainOfThoughtItem = ({
  children,
  className,
  ...props
}: ChainOfThoughtItemProps) => (
  <div
    className={cn("text-[12.5px] leading-[1.6] text-muted-foreground/90", className)}
    {...props}
  >
    {children}
  </div>
)

export type ChainOfThoughtTriggerProps = React.ComponentProps<
  typeof CollapsibleTrigger
> & {
  leftIcon?: React.ReactNode
  swapIconOnHover?: boolean
}

export const ChainOfThoughtTrigger = ({
  children,
  className,
  leftIcon,
  swapIconOnHover: _swapIconOnHover,
  ...props
}: ChainOfThoughtTriggerProps) => (
  <CollapsibleTrigger
    className={cn(
      "group/trigger inline-flex max-w-full cursor-pointer items-center justify-start gap-1.5 text-left text-[13px] font-normal text-muted-foreground transition-colors hover:text-foreground outline-none focus-visible:text-foreground",
      className
    )}
    {...props}
  >
    {leftIcon ? (
      <span className="inline-flex size-3.5 shrink-0 items-center justify-center text-muted-foreground/70">
        {leftIcon}
      </span>
    ) : (
      <span className="inline-flex size-3.5 shrink-0 items-center justify-center text-muted-foreground/60">
        <Circle className="size-1.5 fill-current" />
      </span>
    )}
    <span className="truncate">{children}</span>
    <ChevronRight
      aria-hidden="true"
      className="size-3 shrink-0 opacity-55 transition-[transform,opacity] duration-150 group-hover/trigger:opacity-100 group-data-[panel-open]/trigger:rotate-90 group-aria-expanded/trigger:rotate-90"
    />
  </CollapsibleTrigger>
)

export type ChainOfThoughtContentProps = React.ComponentProps<
  typeof CollapsibleContent
>

export const ChainOfThoughtContent = ({
  children,
  className,
  ...props
}: ChainOfThoughtContentProps) => {
  return (
    <CollapsibleContent
      className={cn("overflow-hidden text-muted-foreground", className)}
      {...props}
    >
      <div className="grid grid-cols-[min-content_minmax(0,1fr)] gap-x-3">
        <div className="ml-[6.5px] h-full w-px bg-border group-data-[last=true]:hidden" />
        <div className="ml-[6.5px] h-full w-px bg-border group-data-[last=false]:hidden" />
        <div className="mt-1.5 space-y-1.5 pb-1">{children}</div>
      </div>
    </CollapsibleContent>
  )
}

export type ChainOfThoughtProps = {
  children: React.ReactNode
  className?: string
}

export function ChainOfThought({ children, className }: ChainOfThoughtProps) {
  const childrenArray = React.Children.toArray(children)

  return (
    <div className={cn("space-y-0", className)}>
      {childrenArray.map((child, index) => (
        <React.Fragment key={index}>
          {React.isValidElement(child) &&
            React.cloneElement(
              child as React.ReactElement<ChainOfThoughtStepProps>,
              {
                isLast: index === childrenArray.length - 1,
              }
            )}
        </React.Fragment>
      ))}
    </div>
  )
}

export type ChainOfThoughtStepProps = {
  children: React.ReactNode
  className?: string
  isLast?: boolean
}

export const ChainOfThoughtStep = ({
  children,
  className,
  isLast = false,
  ...props
}: ChainOfThoughtStepProps & React.ComponentProps<typeof Collapsible>) => {
  return (
    <Collapsible
      className={cn("group", className)}
      data-last={isLast}
      {...props}
    >
      {children}
      <div className="flex justify-start group-data-[last=true]:hidden">
        <div className="ml-[6.5px] h-3.5 w-px bg-border" />
      </div>
    </Collapsible>
  )
}
