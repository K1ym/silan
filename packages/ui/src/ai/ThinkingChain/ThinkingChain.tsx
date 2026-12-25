import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode, Ref } from "react";
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Icon, StatusDot } from "../../components/index.ts";
import { cx } from "../../foundation/index.ts";
import styles from "./ThinkingChain.module.css";

export type ThinkingChainMode = "timeline" | "reasoning";
export type ThinkingChainStatus = "thinking" | "working" | "done" | "partial" | "error";

interface ThinkingChainCtx {
  open: boolean;
  timelinePanelId: string;
  reasoningPanelId: string;
  controlledIds: string | undefined;
  registerPanel: (id: string) => () => void;
  status: ThinkingChainStatus;
  summaryLabel: string;
  elapsedLabel?: string;
  toggle: () => void;
}

const ThinkingChainContext = createContext<ThinkingChainCtx | null>(null);

export interface ThinkingChainProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  mode?: ThinkingChainMode;
  status: ThinkingChainStatus;
  /** Natural-language summary label (zero hardcoded tool-name translation maps). */
  summaryLabel: string;
  elapsedLabel?: string;
  /**
   * Indicates whether any step failed, partially completed, or is blocked/suspended.
   * Locked #A1 = A: clean completion defaults collapsed; any failure/partial/blocked stays expanded.
   */
  hasFailures?: boolean;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  children?: ReactNode;
}

export interface ThinkingChainTriggerProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type"> {
  ref?: Ref<HTMLButtonElement>;
  type?: "button" | "submit" | "reset";
  children?: ReactNode;
}

export interface ThinkingChainTimelineProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  children: ReactNode;
}

export interface ThinkingChainReasoningTraceProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  children: ReactNode;
}

function shouldStayExpanded(status: ThinkingChainStatus, hasFailures: boolean): boolean {
  if (hasFailures) return true;
  return status !== "done";
}

function ThinkingChainRoot({
  ref,
  mode = "timeline",
  status,
  summaryLabel,
  elapsedLabel,
  hasFailures = false,
  open: controlledOpen,
  defaultOpen,
  onOpenChange,
  className,
  children,
  ...rest
}: ThinkingChainProps) {
  const autoId = useId();
  const timelinePanelId = `silan-chain-timeline-${autoId}`;
  const reasoningPanelId = `silan-chain-reasoning-${autoId}`;
  const [mountedPanelIds, setMountedPanelIds] = useState<string[]>([]);
  const isControlled = controlledOpen !== undefined;
  const userToggledRef = useRef(false);
  const prevStatusRef = useRef<ThinkingChainStatus>(status);

  const registerPanel = useCallback((id: string) => {
    setMountedPanelIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
    return () => {
      setMountedPanelIds((prev) => prev.filter((item) => item !== id));
    };
  }, []);

  const [uncontrolledOpen, setUncontrolledOpen] = useState<boolean>(() =>
    defaultOpen !== undefined ? defaultOpen : shouldStayExpanded(status, hasFailures),
  );

  // Locked #A1 = A auto-collapse on clean completion transition (unless manually overridden or failure exists)
  useEffect(() => {
    const prevStatus = prevStatusRef.current;
    prevStatusRef.current = status;
    if (isControlled || prevStatus === status) return;

    const wasActive = prevStatus === "thinking" || prevStatus === "working";
    if (wasActive && status === "done" && !hasFailures && !userToggledRef.current) {
      setUncontrolledOpen(false);
      onOpenChange?.(false);
    } else if (status === "partial" || status === "error" || hasFailures) {
      setUncontrolledOpen(true);
      onOpenChange?.(true);
    }
  }, [status, hasFailures, isControlled, onOpenChange]);

  const open = isControlled ? controlledOpen : uncontrolledOpen;

  const toggle = useCallback(() => {
    const next = !open;
    userToggledRef.current = true;
    if (!isControlled) setUncontrolledOpen(next);
    onOpenChange?.(next);
  }, [open, isControlled, onOpenChange]);

  const controlledIds = mountedPanelIds.length > 0 ? mountedPanelIds.join(" ") : undefined;

  const ctxValue = useMemo<ThinkingChainCtx>(
    () => ({
      open,
      timelinePanelId,
      reasoningPanelId,
      controlledIds,
      registerPanel,
      status,
      summaryLabel,
      elapsedLabel,
      toggle,
    }),
    [open, timelinePanelId, reasoningPanelId, controlledIds, registerPanel, status, summaryLabel, elapsedLabel, toggle],
  );

  return (
    <ThinkingChainContext.Provider value={ctxValue}>
      <div
        ref={ref}
        data-thinking-chain=""
        data-mode={mode}
        data-status={status}
        data-open={open ? "true" : "false"}
        className={cx(styles.root, className)}
        {...rest}
      >
        {children}
      </div>
    </ThinkingChainContext.Provider>
  );
}

function ThinkingChainTrigger({
  ref,
  type = "button",
  className,
  onClick,
  children,
  ...rest
}: ThinkingChainTriggerProps) {
  const ctx = useContext(ThinkingChainContext);
  const activeStatus = ctx?.status === "thinking" || ctx?.status === "working" ? ctx.status : null;

  return (
    <button
      ref={ref}
      type={type}
      aria-expanded={ctx ? ctx.open : undefined}
      aria-controls={ctx?.controlledIds}
      className={cx(styles.trigger, className)}
      onClick={(event) => {
        ctx?.toggle();
        onClick?.(event);
      }}
      {...rest}
    >
      {activeStatus ? <StatusDot status={activeStatus} showLabel={false} /> : null}
      {children ?? (
        <>
          <span className={styles.triggerLabel}>{ctx?.summaryLabel}</span>
          {ctx?.elapsedLabel ? <span className={styles.triggerElapsed}>{ctx.elapsedLabel}</span> : null}
        </>
      )}
      <span className={styles.triggerChev} aria-hidden="true">
        <Icon name="chevron-down" size="xs" />
      </span>
    </button>
  );
}

function ThinkingChainTimeline({ ref, className, children, ...rest }: ThinkingChainTimelineProps) {
  const ctx = useContext(ThinkingChainContext);
  const open = ctx ? ctx.open : true;

  useLayoutEffect(() => {
    if (!ctx) return;
    return ctx.registerPanel(ctx.timelinePanelId);
  }, [ctx?.registerPanel, ctx?.timelinePanelId]);

  return (
    <div
      id={ctx?.timelinePanelId}
      data-chain-panel="timeline"
      aria-hidden={!open || undefined}
      inert={!open}
      className={cx(styles.collapse, open && styles.collapseOpen)}
    >
      <div className={styles.collapseInner}>
        <div ref={ref} role="list" className={cx(styles.timeline, className)} {...rest}>
          {children}
        </div>
      </div>
    </div>
  );
}

function ThinkingChainReasoningTrace({ ref, className, children, ...rest }: ThinkingChainReasoningTraceProps) {
  const ctx = useContext(ThinkingChainContext);
  const open = ctx ? ctx.open : true;

  useLayoutEffect(() => {
    if (!ctx) return;
    return ctx.registerPanel(ctx.reasoningPanelId);
  }, [ctx?.registerPanel, ctx?.reasoningPanelId]);

  return (
    <div
      id={ctx?.reasoningPanelId}
      data-chain-panel="reasoning"
      aria-hidden={!open || undefined}
      inert={!open}
      className={cx(styles.collapse, open && styles.collapseOpen)}
    >
      <div className={styles.collapseInner}>
        <div ref={ref} data-reasoning-trace="" className={cx(styles.reasoningTrace, className)} {...rest}>
          {children}
        </div>
      </div>
    </div>
  );
}

export const ThinkingChain = Object.assign(ThinkingChainRoot, {
  Root: ThinkingChainRoot,
  Trigger: ThinkingChainTrigger,
  Timeline: ThinkingChainTimeline,
  ReasoningTrace: ThinkingChainReasoningTrace,
});
