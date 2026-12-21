import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
  type UIEvent,
} from "react";
import { Collapsible } from "@base-ui/react/collapsible";
import { Streamdown, defaultUrlTransform, type Components } from "streamdown";
import { cjk } from "@streamdown/cjk";
import { useStickToBottom } from "use-stick-to-bottom";
import { CaretDown, CaretRight } from "../icons";
import { cn } from "../lib/cn";
import { BackBottom } from "../primitives/BackBottom";
import { ElapsedTime } from "../primitives/ElapsedTime";
import { ProgressiveBlur, type ProgressiveBlurSurface } from "../primitives/ProgressiveBlur";
import { useSilanReducedMotion } from "../primitives/SilanMotionProvider";
import { TextShimmer } from "../primitives/TextShimmer";

const REASONING_STREAMDOWN_PLUGINS = { cjk };

const REASONING_MD_COMPONENTS: Components = {
  p: ({ children }) => <p className="my-1 first:mt-0 last:mb-0">{children}</p>,
  ul: ({ children }) => <ul className="my-1 list-disc space-y-0.5 pl-4">{children}</ul>,
  ol: ({ children }) => <ol className="my-1 list-decimal space-y-0.5 pl-4">{children}</ol>,
  li: ({ children }) => <li className="leading-prose">{children}</li>,
  strong: ({ children }) => <strong className="font-medium text-ink-2">{children}</strong>,
  blockquote: ({ children }) => (
    <blockquote className="my-1 border-l border-line-strong pl-2.5 text-ink-3">{children}</blockquote>
  ),
  code: ({ children, className }) => (
    <code className={cn("rounded-badge bg-inset px-1.5 py-0.5 font-mono text-meta text-ink-2", className)}>
      {children}
    </code>
  ),
  pre: ({ children }) => (
    <pre className="my-2 overflow-x-auto rounded-row bg-inset px-3 py-2 font-mono text-meta text-ink-2">
      {children}
    </pre>
  ),
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noreferrer noopener" className="text-accent-ink underline">
      {children}
    </a>
  ),
  img: ({ src, alt }) => {
    const safeSrc = typeof src === "string" && /^https?:\/\//i.test(src.trim()) ? src.trim() : null;
    return safeSrc ? (
      <a href={safeSrc} target="_blank" rel="noreferrer noopener" className="text-accent-ink underline">
        {alt?.trim() || "外链图片"}
      </a>
    ) : (
      <span className="text-micro text-ink-4">{alt?.trim() || "图片已忽略"}</span>
    );
  },
};

type ReasoningContextValue = {
  open: boolean;
  isStreaming: boolean;
  startedAtMs?: number;
  elapsedMs?: number;
};

const ReasoningContext = createContext<ReasoningContextValue>({
  open: false,
  isStreaming: false,
});

export type ReasoningProps = {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  isStreaming?: boolean;
  startedAtMs?: number;
  elapsedMs?: number;
  children: ReactNode;
  className?: string;
};

/**
 * Composable reasoning disclosure container built on `@base-ui/react/collapsible`.
 * De-cardified Silan editorial hairline rail (`border-l border-line-strong pl-3`).
 */
export function Reasoning({
  open,
  defaultOpen = false,
  onOpenChange,
  isStreaming = false,
  startedAtMs,
  elapsedMs,
  children,
  className,
}: ReasoningProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const isControlled = open !== undefined;
  const currentOpen = isControlled ? open : uncontrolledOpen;

  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (!isControlled) setUncontrolledOpen(next);
      onOpenChange?.(next);
    },
    [isControlled, onOpenChange],
  );

  const ctxValue = useMemo<ReasoningContextValue>(
    () => ({ open: currentOpen, isStreaming, startedAtMs, elapsedMs }),
    [currentOpen, isStreaming, startedAtMs, elapsedMs],
  );

  return (
    <ReasoningContext.Provider value={ctxValue}>
      <Collapsible.Root
        open={currentOpen}
        onOpenChange={handleOpenChange}
        data-streaming={isStreaming ? "true" : undefined}
        className={cn(
          "border-l-2 pl-3.5 transition-colors duration-base",
          isStreaming ? "border-line-accent" : "border-line-strong",
          className,
        )}
      >
        {children}
      </Collapsible.Root>
    </ReasoningContext.Provider>
  );
}

export type ReasoningTriggerProps = {
  label?: string;
  doneLabel?: string;
  showElapsed?: boolean;
  children?: ReactNode;
  className?: string;
};

/**
 * Collapsible trigger row displaying caret, cobalt streaming indicator,
 * restrained `TextShimmer`, and optional `ElapsedTime`.
 */
export function ReasoningTrigger({
  label,
  doneLabel,
  showElapsed,
  children,
  className,
}: ReasoningTriggerProps) {
  const { open, isStreaming, startedAtMs, elapsedMs } = useContext(ReasoningContext);
  const reducedMotion = useSilanReducedMotion();

  const hasTiming = startedAtMs !== undefined || elapsedMs !== undefined;
  const shouldShowElapsed = showElapsed ?? hasTiming;
  const willRenderElapsed = shouldShowElapsed && (hasTiming || isStreaming);
  const displayLabel = isStreaming
    ? (label ?? "思考中")
    : (doneLabel ?? (willRenderElapsed ? "已思考" : "思考过程"));

  return (
    <Collapsible.Trigger
      className={cn(
        "flex w-full items-center justify-between gap-2 py-1 text-left text-ui font-medium leading-ui text-ink-2",
        "transition-colors duration-fast hover:text-ink",
        className,
      )}
    >
      <span className="inline-flex min-w-0 items-center gap-1.5">
        {open ? (
          <CaretDown size={11.5} className="shrink-0" />
        ) : (
          <CaretRight size={11.5} className="shrink-0" />
        )}
        {isStreaming && (
          <span
            aria-hidden="true"
            className={cn(
              "size-1.5 shrink-0 rounded-full bg-accent",
              !reducedMotion && "animate-pulse",
            )}
          />
        )}
        {children ?? (
          <TextShimmer active={isStreaming} className="truncate">
            {displayLabel}
          </TextShimmer>
        )}
      </span>
      {shouldShowElapsed && (
        <ElapsedTime running={isStreaming} startedAtMs={startedAtMs} elapsedMs={elapsedMs} />
      )}
    </Collapsible.Trigger>
  );
}

export type ReasoningContentProps = {
  children?: ReactNode;
  markdown?: string;
  maxHeightClass?: string;
  surface?: ProgressiveBlurSurface;
  className?: string;
};

/**
 * Scrollable collapsible reasoning body powered by `useStickToBottom`,
 * optical top/bottom `ProgressiveBlur`, streaming-safe `Streamdown` (`@streamdown/cjk`),
 * and a compact `BackBottom` pill when scrolled up during streaming.
 */
export function ReasoningContent({
  children,
  markdown,
  maxHeightClass = "max-h-48",
  surface = "page",
  className,
}: ReasoningContentProps) {
  const { open, isStreaming } = useContext(ReasoningContext);
  const reducedMotion = useSilanReducedMotion();
  const [hasTopOverflow, setHasTopOverflow] = useState(false);

  const { scrollRef, contentRef, isAtBottom, scrollToBottom } = useStickToBottom({
    initial: reducedMotion ? "instant" : "smooth",
    resize: "instant",
  });

  useEffect(() => {
    if (!open) setHasTopOverflow(false);
  }, [open]);

  const handleScroll = useCallback((event: UIEvent<HTMLDivElement>) => {
    const nextOverflow = event.currentTarget.scrollTop > 4;
    setHasTopOverflow((prev) => (prev === nextOverflow ? prev : nextOverflow));
  }, []);

  const handleJumpBottom = useCallback(() => {
    void scrollToBottom(reducedMotion ? "instant" : "smooth");
  }, [reducedMotion, scrollToBottom]);

  return (
    <Collapsible.Panel
      className={cn(
        "overflow-hidden",
        !reducedMotion && "transition-[height,opacity] duration-fast ease-out",
      )}
    >
      <div className="relative mt-1">
        <ProgressiveBlur edge="top" size={20} surface={surface} visible={hasTopOverflow} />
        <div
          ref={scrollRef}
          onScroll={handleScroll}
          className={cn(
            "overflow-y-auto overflow-x-hidden py-0.5 text-ui leading-prose text-ink-3",
            maxHeightClass,
            className,
          )}
        >
          <div ref={contentRef}>
            {markdown !== undefined ? (
              <Streamdown
                mode={isStreaming ? "streaming" : "static"}
                isAnimating={isStreaming}
                animated={false}
                className="silan-streamdown space-y-0 text-ui leading-prose text-ink-3"
                plugins={REASONING_STREAMDOWN_PLUGINS}
                components={REASONING_MD_COMPONENTS}
                urlTransform={defaultUrlTransform}
                linkSafety={{ enabled: false }}
              >
                {markdown}
              </Streamdown>
            ) : (
              children
            )}
          </div>
        </div>
        <ProgressiveBlur edge="bottom" size={22} surface={surface} visible={!isAtBottom} />
        <div className="pointer-events-none absolute inset-x-0 bottom-1.5 z-20 flex justify-center">
          <BackBottom
            compact
            visible={!isAtBottom && isStreaming}
            onClick={handleJumpBottom}
            label="回到底部"
            className="pointer-events-auto"
          />
        </div>
      </div>
    </Collapsible.Panel>
  );
}

export type ThinkingStateProps = {
  thinking: string;
  isStreaming?: boolean;
  hasAnswerText?: boolean;
  expanded?: boolean;
  onToggle?: (next: boolean) => void;
  startedAtMs?: number;
  elapsedMs?: number;
  showElapsed?: boolean;
  maxHeightClass?: string;
  className?: string;
};

/**
 * De-cardified margin-note reasoning disclosure composing `Reasoning`, `ReasoningTrigger`,
 * and `ReasoningContent` with 100% backward compatibility:
 * - Auto-expands while thinking before answer text arrives; auto-collapses once prose begins
 * - Preserves manual toggle overrides and controlled `expanded` / `onToggle` props
 */
export const ThinkingState = memo(function ThinkingState({
  thinking,
  isStreaming = false,
  hasAnswerText = false,
  expanded,
  onToggle,
  startedAtMs,
  elapsedMs,
  showElapsed,
  maxHeightClass,
  className,
}: ThinkingStateProps) {
  const [localOpen, setLocalOpen] = useState<boolean | null>(null);

  if (!thinking.trim()) return null;

  const isActiveThinking = isStreaming && !hasAnswerText;
  const open = expanded !== undefined ? expanded : (localOpen ?? isActiveThinking);

  const handleOpenChange = (next: boolean) => {
    setLocalOpen(next);
    onToggle?.(next);
  };

  return (
    <Reasoning
      open={open}
      onOpenChange={handleOpenChange}
      isStreaming={isActiveThinking}
      startedAtMs={startedAtMs}
      elapsedMs={elapsedMs}
      className={className}
    >
      <ReasoningTrigger showElapsed={showElapsed} />
      <ReasoningContent markdown={thinking} maxHeightClass={maxHeightClass} />
    </Reasoning>
  );
});
