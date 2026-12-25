import type { HTMLAttributes, KeyboardEvent, ReactNode, Ref } from "react";
import { createContext, useContext, useId, useRef, useState } from "react";
import { Button, Icon, IconButton, StatusDot, type LiveExecutionStatus } from "../../components/index.ts";
import { cx } from "../../foundation/index.ts";
import { AiSourceIcon, type AiSourceIconSpec, resolveAiSourceIconState } from "../SourceIcon/AiSourceIcon.tsx";
import styles from "./LiveActivityBar.module.css";

export type LiveActivityStatus = LiveExecutionStatus;
export type LiveActivityDockMode = "inline_expanded" | "docked_right";
export type LiveActivityStepState = "done" | "active" | "queued" | "error";

export interface LiveActivityStepItem {
  readonly id: string;
  readonly label: string;
  readonly state: LiveActivityStepState;
  readonly sourceIcon?: AiSourceIconSpec | null;
}

export interface LiveActivityQuickAction {
  readonly label: string;
  readonly onClick: () => void;
}

interface LiveActivityCtx {
  status: LiveActivityStatus;
  expanded: boolean;
  paused: boolean;
  panelId: string;
  scopeLabel?: string;
}

const LiveActivityContext = createContext<LiveActivityCtx | null>(null);

export interface LiveActivityBarProps extends HTMLAttributes<HTMLElement> {
  ref?: Ref<HTMLElement>;
  status: LiveActivityStatus;
  expanded?: boolean;
  defaultExpanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  /** Collapsed single-line summary label. */
  stepLabel: string;
  /** Expanded header title (falls back to stepLabel when omitted). */
  expandedTitle?: string;
  /** Objective elapsed time (e.g. "00:18", tabular-nums). */
  elapsedLabel?: string;
  /** Scope context caption — model runtime cost numbers are intentionally excluded. */
  scopeLabel?: string;
  paused?: boolean;
  /** Docks bottom edge seamlessly behind PromptBar's R20 top curve. Defaults to true. */
  docked?: boolean;
  /** Optional 44x30 mini preview thumbnail shown only in collapsed lip state. */
  thumbnailSlot?: ReactNode;
  /** Optional collapsed quick link (e.g. "打开原件" in done state per #A3 = A). */
  quickAction?: LiveActivityQuickAction;
  /** Manual dismiss handler for completed state (#A3 = A: persists until closed or next prompt). */
  onDismiss?: () => void;
  /** Reserved optional docking hook for future right-sidebar artifact pane expansion. */
  dockMode?: LiveActivityDockMode;
  onDockModeChange?: (mode: LiveActivityDockMode) => void;
  children?: ReactNode;
}

export interface LiveActivityPanelProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  previewSlot?: ReactNode;
  steps?: readonly LiveActivityStepItem[];
  footerActionsSlot?: ReactNode;
  onStop?: () => void;
  onTakeover?: () => void;
  onOpenArtifact?: () => void;
  onJumpApproval?: () => void;
  onViewReceipt?: () => void;
  stopLabel?: string;
  resumeLabel?: string;
  takeoverLabel?: string;
  openArtifactLabel?: string;
  jumpApprovalLabel?: string;
  viewReceiptLabel?: string;
  children?: ReactNode;
}

export interface LiveActivityDockProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  children: ReactNode;
}

function LiveStepRow({
  step,
  isLast,
  parentStatus,
  paused,
}: {
  step: LiveActivityStepItem;
  isLast: boolean;
  parentStatus: LiveActivityStatus;
  paused: boolean;
}) {
  const { node: resolvedNode, url: resolvedUrl } = resolveAiSourceIconState(step.sourceIcon);
  const canTrySource = (step.state === "done" || step.state === "error") && (resolvedNode !== null || resolvedUrl !== null);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const showSource = canTrySource && (resolvedNode !== null || (resolvedUrl !== null && failedUrl !== resolvedUrl));

  let nodeContent: ReactNode;
  let nodeToneClass: string | undefined;

  if (showSource) {
    nodeContent = (
      <AiSourceIcon
        spec={step.sourceIcon}
        size={16}
        onLoadError={() => {
          if (resolvedUrl) setFailedUrl(resolvedUrl);
        }}
      />
    );
  } else if (step.state === "done") {
    nodeContent = <Icon name="check" size="xs" />;
    nodeToneClass = styles.stepNodeOk;
  } else if (step.state === "error") {
    nodeContent = <Icon name="alert-circle" size="xs" />;
    nodeToneClass = styles.stepNodeErr;
  } else if (step.state === "active") {
    nodeContent =
      parentStatus === "waiting" ? (
        <StatusDot status="waiting" showLabel={false} />
      ) : paused ? (
        <span className={styles.pausedDot} aria-hidden="true" />
      ) : (
        <StatusDot status="working" showLabel={false} />
      );
  } else {
    nodeContent = <span className={styles.queuedRing} aria-hidden="true" />;
  }

  const isDotNode = !showSource && (step.state === "active" || step.state === "queued");

  return (
    <div
      role="listitem"
      data-live-step=""
      data-step-state={step.state}
      data-last={isLast ? "true" : undefined}
      className={styles.stepRow}
    >
      <div className={styles.stepRailCol}>
        <span
          data-node-kind={isDotNode ? "dot" : "icon"}
          className={cx(styles.stepNode, nodeToneClass)}
        >
          {nodeContent}
        </span>
        <span className={styles.stepLine} aria-hidden="true" />
      </div>
      <div
        className={cx(
          styles.stepLabel,
          step.state === "active" && styles.stepLabelActive,
          step.state === "queued" && styles.stepLabelQueued,
          step.state === "error" && styles.stepLabelError,
        )}
      >
        {step.label}
      </div>
    </div>
  );
}

/**
 * 100% same-width unified LiveActivityBar & in-place upward expanded task panel
 * (receipts-approval-live.md §3, locked #A3 = A).
 * - Zero detached narrow floating cards; matches PromptBar width to 0px.
 * - Zero backdrop-filter blur; dark mode uses Level 3 pure solid with 0.5px specular highlight.
 * - Zero model runtime cost displays; hides pause button in done state.
 */
function LiveActivityBarRoot({
  ref,
  status,
  expanded: controlledExpanded,
  defaultExpanded = false,
  onExpandedChange,
  stepLabel,
  expandedTitle,
  elapsedLabel,
  scopeLabel,
  paused = false,
  docked = true,
  thumbnailSlot,
  quickAction,
  onDismiss,
  dockMode = "inline_expanded",
  onDockModeChange,
  className,
  onKeyDown,
  children,
  ...rest
}: LiveActivityBarProps) {
  const panelId = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const isControlled = controlledExpanded !== undefined;
  const [uncontrolledExpanded, setUncontrolledExpanded] = useState(defaultExpanded);
  const expanded = isControlled ? controlledExpanded : uncontrolledExpanded;

  const setExpanded = (next: boolean, restoreFocus = false) => {
    if (!isControlled) setUncontrolledExpanded(next);
    onExpandedChange?.(next);
    if (!next && restoreFocus) {
      triggerRef.current?.focus();
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented) return;
    if (event.key === "Escape" && expanded) {
      event.preventDefault();
      setExpanded(false, true);
    }
  };

  const isRunning = status === "thinking" || status === "working";
  const headerText = expanded ? (expandedTitle ?? stepLabel) : stepLabel;

  return (
    <LiveActivityContext.Provider value={{ status, expanded, paused, panelId, scopeLabel }}>
      <section
        ref={ref}
        aria-label={rest["aria-label"] ?? "实时执行状态栏"}
        data-live-activity-bar=""
        data-status={status}
        data-docked={docked ? "true" : "false"}
        data-expanded={expanded ? "true" : "false"}
        data-dock-mode={dockMode}
        className={cx(
          styles.shell,
          docked ? styles.shellDocked : styles.shellStandalone,
          expanded && styles.shellExpanded,
          className,
        )}
        onKeyDown={handleKeyDown}
        {...rest}
      >
        <div className={styles.headRow}>
          <button
            ref={triggerRef}
            type="button"
            aria-expanded={expanded}
            aria-controls={panelId}
            className={styles.headTrigger}
            onClick={() => setExpanded(!expanded, false)}
          >
            {thumbnailSlot ? <span className={styles.thumbSlot}>{thumbnailSlot}</span> : null}
            <span className={styles.statusCluster}>
              {isRunning && paused ? (
                <span className={styles.pausedDot} aria-hidden="true" />
              ) : (
                <StatusDot status={status} showLabel={false} />
              )}
              <span className={styles.statusText}>{headerText}</span>
            </span>
          </button>

          <div className={styles.headRight}>
            {expanded ? (
              <>
                {elapsedLabel ? <span className={styles.elapsed}>{elapsedLabel}</span> : null}
                {onDockModeChange ? (
                  <IconButton
                    size="sm"
                    variant="ghost"
                    aria-label={dockMode === "docked_right" ? "切回等宽原地展开" : "停靠至右侧成果区"}
                    pressed={dockMode === "docked_right"}
                    onClick={() =>
                      onDockModeChange(dockMode === "docked_right" ? "inline_expanded" : "docked_right")
                    }
                  >
                    <Icon name="panel-right" size="xs" />
                  </IconButton>
                ) : null}
                <IconButton
                  size="sm"
                  variant="ghost"
                  aria-label="收起任务面板"
                  onClick={() => setExpanded(false, true)}
                >
                  <Icon name="chevron-down" size="xs" />
                </IconButton>
              </>
            ) : (
              <>
                {quickAction ? (
                  <button type="button" className={styles.quickLink} onClick={quickAction.onClick}>
                    <span>{quickAction.label}</span>
                    <Icon name="chevron-right" size="xs" />
                  </button>
                ) : null}
                {isRunning && elapsedLabel ? <span className={styles.elapsed}>{elapsedLabel}</span> : null}
                {status === "done" && onDismiss ? (
                  <IconButton
                    size="sm"
                    variant="ghost"
                    aria-label="关闭已完成状态条"
                    data-live-dismiss=""
                    onClick={onDismiss}
                  >
                    <Icon name="x" size="xs" />
                  </IconButton>
                ) : (
                  <IconButton
                    size="sm"
                    variant="ghost"
                    aria-label="展开任务面板"
                    onClick={() => setExpanded(true, false)}
                  >
                    <Icon name="chevron-up" size="xs" />
                  </IconButton>
                )}
              </>
            )}
          </div>
        </div>

        {children}
      </section>
    </LiveActivityContext.Provider>
  );
}

function LiveActivityPanel({
  ref,
  previewSlot,
  steps = [],
  footerActionsSlot,
  onStop,
  onTakeover,
  onOpenArtifact,
  onJumpApproval,
  onViewReceipt,
  stopLabel = "暂停",
  resumeLabel = "继续",
  takeoverLabel,
  openArtifactLabel = "直达原件",
  jumpApprovalLabel = "前往确认卡",
  viewReceiptLabel = "查看两行回执",
  className,
  children,
  ...rest
}: LiveActivityPanelProps) {
  const ctx = useContext(LiveActivityContext);
  const status = ctx?.status ?? "working";
  const expanded = ctx?.expanded ?? true;
  const paused = ctx?.paused ?? false;

  const isRunning = status === "thinking" || status === "working";
  const resolvedTakeoverLabel =
    takeoverLabel ??
    (status === "done" ? "接管编辑" : status === "error" ? "人工接手" : "接管");

  const renderDefaultFooterActions = () => {
    if (isRunning) {
      return (
        <>
          {onStop ? (
            <Button size="sm" variant="secondary" data-live-action="pause" onClick={onStop}>
              {paused ? resumeLabel : stopLabel}
            </Button>
          ) : null}
          {onTakeover ? (
            <Button size="sm" variant="secondary" data-live-action="takeover" onClick={onTakeover}>
              {resolvedTakeoverLabel}
            </Button>
          ) : null}
          {onOpenArtifact ? (
            <Button size="sm" variant="primary" data-live-action="open-artifact" onClick={onOpenArtifact}>
              {openArtifactLabel}
            </Button>
          ) : null}
        </>
      );
    }

    if (status === "waiting") {
      return (
        <>
          {onStop ? (
            <Button size="sm" variant="secondary" data-live-action="pause" onClick={onStop}>
              {paused ? resumeLabel : stopLabel}
            </Button>
          ) : null}
          {onJumpApproval ? (
            <Button size="sm" variant="primary" data-live-action="jump-approval" onClick={onJumpApproval}>
              {jumpApprovalLabel}
            </Button>
          ) : null}
        </>
      );
    }

    // Done state (#A3 = A): strictly hides pause button, keeps takeover & direct artifact link only
    if (status === "done") {
      return (
        <>
          {onTakeover ? (
            <Button size="sm" variant="secondary" data-live-action="takeover" onClick={onTakeover}>
              {resolvedTakeoverLabel}
            </Button>
          ) : null}
          {onOpenArtifact ? (
            <Button size="sm" variant="primary" data-live-action="open-artifact" onClick={onOpenArtifact}>
              {openArtifactLabel}
            </Button>
          ) : null}
        </>
      );
    }

    // Error state: honest manual takeover + two-line receipt link
    return (
      <>
        {onTakeover ? (
          <Button size="sm" variant="secondary" data-live-action="takeover" onClick={onTakeover}>
            {resolvedTakeoverLabel}
          </Button>
        ) : null}
        {onViewReceipt ? (
          <Button size="sm" variant="primary" data-live-action="view-receipt" onClick={onViewReceipt}>
            {viewReceiptLabel}
          </Button>
        ) : null}
      </>
    );
  };

  return (
    <div
      id={ctx?.panelId}
      data-live-panel=""
      aria-hidden={!expanded || undefined}
      inert={!expanded}
      className={styles.panelGrid}
    >
      <div className={styles.panelClip}>
        <div ref={ref} className={cx(styles.panelBody, className)} {...rest}>
          {previewSlot ? <div className={styles.previewWrap}>{previewSlot}</div> : null}

          {steps.length > 0 ? (
            <div role="list" aria-label="实时执行步骤" className={styles.stepsScroll}>
              {steps.map((step, idx) => (
                <LiveStepRow
                  key={step.id}
                  step={step}
                  isLast={idx === steps.length - 1}
                  parentStatus={status}
                  paused={paused}
                />
              ))}
            </div>
          ) : null}

          {children}

          <div className={styles.panelFoot}>
            {ctx?.scopeLabel ? <span className={styles.scopeLabel}>{ctx.scopeLabel}</span> : <span />}
            <div className={styles.panelActions}>
              {footerActionsSlot ?? renderDefaultFooterActions()}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function LiveActivityDock({ ref, className, children, ...rest }: LiveActivityDockProps) {
  return (
    <div ref={ref} data-live-prompt-dock="" className={cx(styles.dock, className)} {...rest}>
      {children}
    </div>
  );
}

export const LiveActivityBar = Object.assign(LiveActivityBarRoot, {
  Root: LiveActivityBarRoot,
  Panel: LiveActivityPanel,
  Dock: LiveActivityDock,
});
