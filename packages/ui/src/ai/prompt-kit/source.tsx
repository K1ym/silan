import { FileText, Globe } from "lucide-react"
import { createContext, useContext, type ReactNode } from "react"
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "../../components/coss/preview-card.tsx"
import { cn } from "../../lib/utils.ts"
import { AiSourceIcon, type AiSourceIconSpec } from "../SourceIcon/AiSourceIcon.tsx"

const SourceContext = createContext<{
  href: string
  domain: string
  isExternalHttp: boolean
  sourceIcon?: AiSourceIconSpec | null
} | null>(null)

function useSourceContext() {
  const ctx = useContext(SourceContext)
  if (!ctx) throw new Error("Source.* must be used inside <Source>")
  return ctx
}

export type SourceProps = {
  href: string
  sourceIcon?: AiSourceIconSpec | null
  children: ReactNode
}

export function Source({ href, sourceIcon, children }: SourceProps) {
  const isExternalHttp = /^https?:\/\//i.test(href)
  let domain = ""
  if (isExternalHttp) {
    try {
      domain = new URL(href).hostname.replace(/^www\./, "")
    } catch {
      domain = ""
    }
  }

  return (
    <SourceContext.Provider value={{ href, domain, isExternalHttp, sourceIcon }}>
      <HoverCard>{children}</HoverCard>
    </SourceContext.Provider>
  )
}

export type SourceTriggerProps = {
  label?: string | number
  showFavicon?: boolean
  icon?: ReactNode
  className?: string
}

export function SourceTrigger({
  label,
  showFavicon = false,
  icon,
  className,
}: SourceTriggerProps) {
  const { href, domain, isExternalHttp, sourceIcon } = useSourceContext()
  const labelToShow = label ?? (domain || "本地来源")
  const resolvedIcon =
    icon ??
    (sourceIcon ? (
      <AiSourceIcon spec={sourceIcon} size={14} />
    ) : showFavicon ? (
      isExternalHttp ? (
        <Globe className="size-3 shrink-0 opacity-75" aria-hidden="true" />
      ) : (
        <FileText className="size-3 shrink-0 opacity-75" aria-hidden="true" />
      )
    ) : null)

  return (
    <HoverCardTrigger
      delay={150}
      closeDelay={0}
      render={
        <a
          href={href}
          target={isExternalHttp ? "_blank" : undefined}
          rel={isExternalHttp ? "noopener noreferrer" : undefined}
          className={cn(
            "inline-flex h-6 max-w-56 items-center gap-1.5 overflow-hidden rounded-[6px] border border-border/60 bg-transparent px-2 text-xs text-muted-foreground no-underline transition-colors duration-150 hover:bg-accent hover:text-foreground",
            className
          )}
        >
          {resolvedIcon}
          <span className="truncate tabular-nums font-normal">{labelToShow}</span>
        </a>
      }
    />
  )
}

export type SourceContentProps = {
  title: string
  description: string
  icon?: ReactNode
  sourceLabel?: string
  className?: string
}

export function SourceContent({
  title,
  description,
  icon,
  sourceLabel,
  className,
}: SourceContentProps) {
  const { href, domain, isExternalHttp, sourceIcon } = useSourceContext()
  const headerLabel = sourceLabel ?? (isExternalHttp ? domain : null)
  const headerIcon =
    icon ??
    (sourceIcon ? (
      <AiSourceIcon spec={sourceIcon} size={16} />
    ) : isExternalHttp ? (
      <Globe className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
    ) : (
      <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
    ))

  return (
    <HoverCardContent className={cn("w-72 p-0 shadow-md", className)}>
      <a
        href={href}
        target={isExternalHttp ? "_blank" : undefined}
        rel={isExternalHttp ? "noopener noreferrer" : undefined}
        className="flex w-full flex-col gap-1.5 p-3.5 no-underline"
      >
        {headerLabel ? (
          <div className="flex items-center gap-1.5">
            {headerIcon}
            <div className="text-muted-foreground truncate text-xs font-medium">
              {headerLabel}
            </div>
          </div>
        ) : null}
        <div className="line-clamp-2 text-sm font-medium text-foreground">{title}</div>
        <div className="text-muted-foreground line-clamp-3 text-xs leading-relaxed">
          {description}
        </div>
      </a>
    </HoverCardContent>
  )
}
