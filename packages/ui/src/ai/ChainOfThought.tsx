import { createContext, memo, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { Collapsible } from "@base-ui/react/collapsible";
import { CaretDown, CaretRight, CheckCircle, MagnifyingGlass, SilanUiIcon, WarningCircle } from "../icons";
import { cn } from "../lib/cn";
import type { SecretRedactor, SilanTone } from "../lib/types";
import { Badge } from "../primitives/Badge";
import { ElapsedTime } from "../primitives/ElapsedTime";
import { useSilanReducedMotion } from "../primitives/SilanMotionProvider";
import { TextShimmer } from "../primitives/TextShimmer";
import { CitationPill, type CitationItem } from "./CitationPill";
import { applyRedactor } from "./ToolChips";

export type ChainOfThoughtStepStatus = "thinking" | "working" | "waiting" | "done" | "error";

export const CHAIN_OF_THOUGHT_STATUS_LABELS: Record<ChainOfThoughtStepStatus, string> = {
  thinking: "思考中",
  working: "处理中",
  waiting: "等待确认",
  done: "已完成",
  error: "未完成",
};

const STEP_STATUS_META: Record<ChainOfThoughtStepStatus, { label: string; tone: SilanTone }> = {
  thinking: { label: CHAIN_OF_THOUGHT_STATUS_LABELS.thinking, tone: "accent" },
  working: { label: CHAIN_OF_THOUGHT_STATUS_LABELS.working, tone: "accent" },
  waiting: { label: CHAIN_OF_THOUGHT_STATUS_LABELS.waiting, tone: "amber" },
  done: { label: CHAIN_OF_THOUGHT_STATUS_LABELS.done, tone: "green" },
  error: { label: CHAIN_OF_THOUGHT_STATUS_LABELS.error, tone: "red" },
};

type ChainOfThoughtContextValue = {
  open: boolean;
  isStreaming: boolean;
  redactor?: SecretRedactor;
};

const ChainOfThoughtContext = createContext<ChainOfThoughtContextValue>({
  open: false,
  isStreaming: false,
});

const InsideStepContext = createContext<boolean>(false);

function scrub(raw: string | null | undefined, redactor?: SecretRedactor): string {
  return raw ? applyRedactor(raw, redactor).cleaned : "";
}

function useControlledOpen(open: boolean | undefined, defaultOpen: boolean, onOpenChange?: (next: boolean) => void) {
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
  return [currentOpen, handleOpenChange] as const;
}

function renderStatusMarker(status: ChainOfThoughtStepStatus, reducedMotion: boolean): ReactNode {
  if (status === "thinking" || status === "working") {
    return (
      <span
        aria-hidden="true"
        className={cn("size-2 shrink-0 rounded-full bg-accent", !reducedMotion && "animate-pulse")}
      />
    );
  }
  if (status === "waiting") return <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-amber" />;
  if (status === "done") return <CheckCircle size={13.5} className="shrink-0 text-green" />;
  return <WarningCircle size={13.5} className="shrink-0 text-red" />;
}

function StatusBadge({ status, label }: { status: ChainOfThoughtStepStatus; label?: string }) {
  const meta = STEP_STATUS_META[status];
  const text = label ?? meta.label;
  return (
    <Badge tone={meta.tone}>
      {status === "thinking" ? <TextShimmer active className="text-accent-ink">{text}</TextShimmer> : text}
    </Badge>
  );
}

function StepDetailBlocks({ safeArgs, safeOutput }: { safeArgs: string; safeOutput: string }) {
  return (
    <>
      {safeArgs && (
        <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-row bg-inset px-3 py-2 font-mono text-meta leading-ui text-ink-2">
          {safeArgs}
        </pre>
      )}
      {safeOutput && (
        <pre className="max-h-44 overflow-auto whitespace-pre-wrap break-all border-l-2 border-line-strong bg-transparent py-1 pl-3 font-mono text-meta leading-ui text-ink-2">
          {safeOutput}
        </pre>
      )}
    </>
  );
}

export type ChainOfThoughtProps = {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  isStreaming?: boolean;
  redactor?: SecretRedactor;
  children: ReactNode;
  className?: string;
};

/**
 * Composable multi-step reasoning & execution timeline built on `@base-ui/react/collapsible`.
 * Distributes optional `SecretRedactor` via context so details and outputs are scrubbed fail-closed.
 */
export function ChainOfThought({
  open,
  defaultOpen = false,
  onOpenChange,
  isStreaming = false,
  redactor,
  children,
  className,
}: ChainOfThoughtProps) {
  const [currentOpen, handleOpenChange] = useControlledOpen(open, defaultOpen, onOpenChange);
  const ctxValue = useMemo<ChainOfThoughtContextValue>(
    () => ({ open: currentOpen, isStreaming, redactor }),
    [currentOpen, isStreaming, redactor],
  );

  return (
    <ChainOfThoughtContext.Provider value={ctxValue}>
      <Collapsible.Root
        open={currentOpen}
        onOpenChange={handleOpenChange}
        data-silan-component="chain-of-thought"
        data-open={currentOpen ? "true" : undefined}
        className={cn("flex flex-col", className)}
      >
        {children}
      </Collapsible.Root>
    </ChainOfThoughtContext.Provider>
  );
}

export type ChainOfThoughtHeaderProps = {
  status?: ChainOfThoughtStepStatus;
  label?: string;
  stepCount?: number;
  startedAtMs?: number;
  elapsedMs?: number;
  showElapsed?: boolean;
  children?: ReactNode;
  className?: string;
};

/** Collapsible trigger header showing caret, canonical status marker, shimmer while thinking, and timing. */
export function ChainOfThoughtHeader({
  status,
  label,
  stepCount,
  startedAtMs,
  elapsedMs,
  showElapsed,
  children,
  className,
}: ChainOfThoughtHeaderProps) {
  const { open, isStreaming, redactor } = useContext(ChainOfThoughtContext);
  const reducedMotion = useSilanReducedMotion();

  const resolvedStatus = status ?? (isStreaming ? "thinking" : undefined);
  const isThinkingActive = resolvedStatus === "thinking";
  const isRunning = resolvedStatus === "thinking" || resolvedStatus === "working" || isStreaming;
  const safeLabel = scrub(label, redactor);
  const defaultTitle = resolvedStatus ? STEP_STATUS_META[resolvedStatus].label : "思考链";
  const shouldShowElapsed = showElapsed ?? (startedAtMs !== undefined || elapsedMs !== undefined);

  return (
    <Collapsible.Trigger
      className={cn(
        "flex w-full items-center justify-between gap-2.5 py-1.5 text-left text-ui font-medium leading-ui text-ink",
        "transition-colors duration-fast hover:text-accent-ink",
        className,
      )}
    >
      <span className="inline-flex min-w-0 items-center gap-1.5">
        {open ? <CaretDown size={11.5} className="shrink-0 text-ink-3" /> : <CaretRight size={11.5} className="shrink-0 text-ink-3" />}
        {resolvedStatus ? renderStatusMarker(resolvedStatus, reducedMotion) : <SilanUiIcon name="deliberate" size={14} className="shrink-0 text-ink-3" />}
        {children ?? (
          <TextShimmer active={isThinkingActive} className={cn("truncate", !isThinkingActive && "font-medium text-ink-2")}>
            {safeLabel || defaultTitle}
          </TextShimmer>
        )}
      </span>

      <span className="inline-flex shrink-0 items-center gap-1.5">
        {stepCount !== undefined && <span className="font-mono text-micro text-ink-4 tabular-nums">{stepCount} 步</span>}
        {resolvedStatus && (safeLabel || children !== undefined) && <StatusBadge status={resolvedStatus} />}
        {shouldShowElapsed && <ElapsedTime running={isRunning} startedAtMs={startedAtMs} elapsedMs={elapsedMs} />}
      </span>
    </Collapsible.Trigger>
  );
}

export type ChainOfThoughtContentProps = {
  argsDetail?: string | null;
  outputPreview?: string | null;
  children?: ReactNode;
  className?: string;
};

/** Collapsible body for `ChainOfThought` (or scrubbed detail block inside `ChainOfThoughtStep`). */
export function ChainOfThoughtContent({ argsDetail, outputPreview, children, className }: ChainOfThoughtContentProps) {
  const { redactor } = useContext(ChainOfThoughtContext);
  const insideStep = useContext(InsideStepContext);
  const reducedMotion = useSilanReducedMotion();

  const safeArgs = scrub(argsDetail, redactor);
  const safeOutput = scrub(outputPreview, redactor);

  if (insideStep) {
    return (
      <div className={cn("flex flex-col gap-1.5", className)}>
        <StepDetailBlocks safeArgs={safeArgs} safeOutput={safeOutput} />
        {children}
      </div>
    );
  }

  return (
    <Collapsible.Panel className={cn("overflow-hidden", !reducedMotion && "transition-[height,opacity] duration-fast ease-out")}>
      <div className={cn("mt-1.5 flex flex-col", className)}>
        <StepDetailBlocks safeArgs={safeArgs} safeOutput={safeOutput} />
        {children}
      </div>
    </Collapsible.Panel>
  );
}

export type ChainOfThoughtSearchResultItem = CitationItem;

export type ChainOfThoughtSearchResultsProps = {
  items: readonly ChainOfThoughtSearchResultItem[];
  activeId?: string | null;
  label?: string;
  onSelect?: (id: string) => void;
  className?: string;
};

/** Compact clickable list of retrieved memory citations / sources rendered with `CitationPill`. */
export const ChainOfThoughtSearchResults = memo(function ChainOfThoughtSearchResults({
  items,
  activeId = null,
  label = "记忆引用",
  onSelect,
  className,
}: ChainOfThoughtSearchResultsProps) {
  const { redactor } = useContext(ChainOfThoughtContext);
  if (items.length === 0) return null;

  const safeHeading = scrub(label, redactor) || "记忆引用";

  return (
    <div role="group" aria-label={safeHeading} className={cn("flex flex-col gap-1.5", className)}>
      <div className="inline-flex items-center gap-1 text-micro text-ink-4">
        <MagnifyingGlass size={11.5} className="shrink-0" />
        <span>{safeHeading}</span>
        <span className="font-mono tabular-nums">{items.length}</span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {items.map((item) => {
          const safeLabel = scrub(item.label, redactor) || "记忆引用";
          const safeSource = scrub(item.source, redactor);
          const rawTitle = item.title ?? (safeSource ? `${safeLabel} · ${safeSource}` : undefined);
          return (
            <CitationPill
              key={item.id}
              id={item.id}
              label={safeLabel}
              title={rawTitle ? scrub(rawTitle, redactor) : undefined}
              active={activeId !== null && activeId === item.id}
              onSelect={onSelect}
              className="mx-0"
            />
          );
        })}
      </div>
    </div>
  );
});

export type ChainOfThoughtStepProps = {
  title: string;
  status?: ChainOfThoughtStepStatus;
  statusLabel?: string;
  description?: string | null;
  icon?: ReactNode;
  startedAtMs?: number;
  elapsedMs?: number;
  durationMs?: number;
  argsDetail?: string | null;
  outputPreview?: string | null;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  isLast?: boolean;
  children?: ReactNode;
  className?: string;
};

/** Single timeline step with vertical `border-l border-line-strong` rail, status marker, timing, and collapsible body. */
export const ChainOfThoughtStep = memo(function ChainOfThoughtStep({
  title,
  status = "done",
  statusLabel,
  description,
  icon,
  startedAtMs,
  elapsedMs,
  durationMs,
  argsDetail,
  outputPreview,
  open,
  defaultOpen = false,
  onOpenChange,
  isLast = false,
  children,
  className,
}: ChainOfThoughtStepProps) {
  const { redactor } = useContext(ChainOfThoughtContext);
  const reducedMotion = useSilanReducedMotion();
  const [currentOpen, handleOpenChange] = useControlledOpen(open, defaultOpen, onOpenChange);

  const isThinking = status === "thinking";
  const isRunning = status === "thinking" || status === "working";
  const safeTitle = scrub(title, redactor);
  const safeDescription = scrub(description, redactor);
  const safeArgs = scrub(argsDetail, redactor);
  const safeOutput = scrub(outputPreview, redactor);
  const resolvedElapsed = elapsedMs ?? durationMs;
  const hasTiming = startedAtMs !== undefined || resolvedElapsed !== undefined;
  const hasExpandableBody = Boolean(children || safeArgs || safeOutput);

  const titleNode = isThinking ? (
    <TextShimmer active className="truncate text-ui font-medium leading-ui">{safeTitle}</TextShimmer>
  ) : (
    <span className="truncate text-ui font-medium leading-ui text-ink">{safeTitle}</span>
  );

  const metaNode = (
    <span className="inline-flex shrink-0 items-center gap-1.5">
      {hasTiming && <ElapsedTime running={isRunning} startedAtMs={startedAtMs} elapsedMs={resolvedElapsed} />}
      <StatusBadge status={status} label={statusLabel} />
    </span>
  );

  return (
    <div data-step-status={status} className={cn("group/cot-step flex gap-3", className)}>
      <div className="flex w-4 shrink-0 flex-col items-center">
        <span className="flex h-5 items-center justify-center">{icon ?? renderStatusMarker(status, reducedMotion)}</span>
        {!isLast && (
          <span aria-hidden="true" className="my-1 w-0 flex-1 border-l border-line-strong group-last/cot-step:hidden" />
        )}
      </div>

      <div className="min-w-0 flex-1 pb-4 group-last/cot-step:pb-0">
        {hasExpandableBody ? (
          <Collapsible.Root open={currentOpen} onOpenChange={handleOpenChange}>
            <Collapsible.Trigger className="flex w-full items-center justify-between gap-2.5 text-left transition-colors duration-fast hover:text-ink">
              <span className="inline-flex min-w-0 items-center gap-1.5">
                {titleNode}
                {currentOpen ? <CaretDown size={12} className="shrink-0 text-ink-4" /> : <CaretRight size={12} className="shrink-0 text-ink-4" />}
              </span>
              {metaNode}
            </Collapsible.Trigger>
            {safeDescription && <p className="mt-1 text-meta leading-prose text-ink-3">{safeDescription}</p>}
            <Collapsible.Panel className={cn("overflow-hidden", !reducedMotion && "transition-[height,opacity] duration-fast ease-out")}>
              <InsideStepContext.Provider value={true}>
                <div className="mt-2.5 flex flex-col gap-2">
                  <StepDetailBlocks safeArgs={safeArgs} safeOutput={safeOutput} />
                  {children}
                </div>
              </InsideStepContext.Provider>
            </Collapsible.Panel>
          </Collapsible.Root>
        ) : (
          <>
            <div className="flex items-center justify-between gap-2.5">
              <span className="inline-flex min-w-0 items-center gap-1.5">{titleNode}</span>
              {metaNode}
            </div>
            {safeDescription && <p className="mt-1 text-meta leading-prose text-ink-3">{safeDescription}</p>}
          </>
        )}
      </div>
    </div>
  );
});
