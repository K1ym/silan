import { ChevronRightIcon } from "lucide-react"
import React, {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react"
import { TextShimmer } from "../../components/motion/text-shimmer.tsx"
import { cn } from "../../lib/utils.ts"
import { ThinkingRaySpinner } from "../ThinkingLoader/ThinkingLoader.tsx"
import { Markdown } from "./markdown.tsx"

type ReasoningContextType = {
  isOpen: boolean
  isStreaming: boolean
  onOpenChange: (open: boolean) => void
}

const ReasoningContext = createContext<ReasoningContextType | undefined>(
  undefined
)

function useReasoningContext() {
  const context = useContext(ReasoningContext)
  if (!context) {
    throw new Error(
      "useReasoningContext must be used within a Reasoning provider"
    )
  }
  return context
}

export type ReasoningProps = {
  children: React.ReactNode
  className?: string
  open?: boolean
  onOpenChange?: (open: boolean) => void
  isStreaming?: boolean
}

function Reasoning({
  children,
  className,
  open,
  onOpenChange,
  isStreaming = false,
}: ReasoningProps) {
  const [internalOpen, setInternalOpen] = useState(false)
  const [wasAutoOpened, setWasAutoOpened] = useState(false)

  const isControlled = open !== undefined
  const isOpen = isControlled ? open : internalOpen

  const handleOpenChange = (newOpen: boolean) => {
    if (!isControlled) {
      setInternalOpen(newOpen)
    }
    onOpenChange?.(newOpen)
  }

  useEffect(() => {
    if (isStreaming && !wasAutoOpened) {
      if (!isControlled) setInternalOpen(true)
      setWasAutoOpened(true)
    }

    if (!isStreaming && wasAutoOpened) {
      if (!isControlled) setInternalOpen(false)
      setWasAutoOpened(false)
    }
  }, [isStreaming, wasAutoOpened, isControlled])

  return (
    <ReasoningContext.Provider
      value={{
        isOpen,
        isStreaming,
        onOpenChange: handleOpenChange,
      }}
    >
      <div data-slot="reasoning" className={className}>
        {children}
      </div>
    </ReasoningContext.Provider>
  )
}

export type ReasoningTriggerProps = {
  children: React.ReactNode
  className?: string
} & React.ButtonHTMLAttributes<HTMLButtonElement>

function ReasoningTrigger({
  children,
  className,
  type = "button",
  ...props
}: ReasoningTriggerProps) {
  const { isOpen, isStreaming, onOpenChange } = useReasoningContext()

  return (
    <button
      type={type}
      aria-expanded={isOpen}
      className={cn(
        "group/reasoning inline-flex cursor-pointer items-center gap-1.5 text-left text-[13px] font-normal text-muted-foreground transition-colors hover:text-foreground outline-none focus-visible:text-foreground",
        className
      )}
      onClick={() => onOpenChange(!isOpen)}
      {...props}
    >
      {isStreaming ? <ThinkingRaySpinner active /> : null}
      {isStreaming && typeof children === "string" ? (
        <TextShimmer as="span" className="text-[13px] font-normal">
          {children}
        </TextShimmer>
      ) : (
        <span>{children}</span>
      )}
      <ChevronRightIcon
        aria-hidden="true"
        className={cn(
          "size-3 shrink-0 opacity-55 transition-[transform,opacity] duration-150 group-hover/reasoning:opacity-100",
          isOpen && "rotate-90"
        )}
      />
    </button>
  )
}

export type ReasoningContentProps = {
  children: React.ReactNode
  className?: string
  markdown?: boolean
  contentClassName?: string
} & React.HTMLAttributes<HTMLDivElement>

function ReasoningContent({
  children,
  className,
  contentClassName,
  markdown = false,
  ...props
}: ReasoningContentProps) {
  const contentRef = useRef<HTMLDivElement>(null)
  const innerRef = useRef<HTMLDivElement>(null)
  const { isOpen } = useReasoningContext()

  useEffect(() => {
    if (!contentRef.current || !innerRef.current) return

    const observer = new ResizeObserver(() => {
      if (contentRef.current && innerRef.current && isOpen) {
        contentRef.current.style.maxHeight = `${innerRef.current.scrollHeight}px`
      }
    })

    observer.observe(innerRef.current)

    if (isOpen) {
      contentRef.current.style.maxHeight = `${innerRef.current.scrollHeight}px`
    }

    return () => observer.disconnect()
  }, [isOpen])

  const content = markdown ? (
    <Markdown>{children as string}</Markdown>
  ) : (
    children
  )

  return (
    <div
      ref={contentRef}
      className={cn(
        "overflow-hidden transition-[max-height] duration-150 ease-out",
        className
      )}
      style={{
        maxHeight: isOpen ? contentRef.current?.scrollHeight : "0px",
      }}
      {...props}
    >
      <div
        ref={innerRef}
        className={cn(
          "mt-1.5 ml-[5px] border-l border-border pl-3.5 text-[12.5px] leading-[1.65] text-muted-foreground [&_p]:my-1 [&_p]:text-muted-foreground [&_strong]:font-medium [&_strong]:text-foreground/80",
          contentClassName
        )}
      >
        {content}
      </div>
    </div>
  )
}

export { Reasoning, ReasoningTrigger, ReasoningContent }
