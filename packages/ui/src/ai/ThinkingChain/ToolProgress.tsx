import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode, Ref } from "react";
import { useEffect, useId, useRef, useState } from "react";
import { Icon } from "../../components/index.ts";
import { cx } from "../../foundation/index.ts";
import { AiSourceIcon, type AiSourceIconSpec, resolveAiSourceIconState } from "../SourceIcon/AiSourceIcon.tsx";
import styles from "./ThinkingChain.module.css";

export type ToolProgressStepStatus = "active" | "complete" | "pending" | "error" | "blocked" | "suspended";

export interface ToolProgressSourceChipItem {
  readonly id: string;
  readonly label: string;
  readonly sourceIcon?: AiSourceIconSpec | null;
  readonly onClick?: () => void;
}

export interface ToolProgressStepDetail {
  readonly inputSummary?: string;
  readonly outputSummary?: string;
  readonly errorSummary?: string;
  readonly inputLabel?: string;
  readonly outputLabel?: string;
  readonly errorLabel?: string;
}

export interface ToolProgressProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  children: ReactNode;
}

export interface ToolProgressStepProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  status: ToolProgressStepStatus;
  /** Natural-language step title emitted directly by the model/runtime (zero hardcoded translation map). */
  title: string;
  description?: string;
  durationLabel?: string;
  /** Optional 16px data-driven source icon; silently falls back to status node when missing or errored. */
  sourceIcon?: AiSourceIconSpec | null;
  /** Swaps node icon to chevron on hover/focus when step has collapsible details. Defaults to true. */
  swapIconOnHover?: boolean;
  /** Optional nested R6 source chips anchored beneath the step. */
  sourceChips?: readonly ToolProgressSourceChipItem[];
  /** Optional structured collapsible detail panel (renders with exact margin-top: 3px). */
  detail?: ToolProgressStepDetail;
  detailOpen?: boolean;
  defaultDetailOpen?: boolean;
  onDetailOpenChange?: (open: boolean) => void;
  /** Optional honest error lead text shown cleanly without a red card banner. */
  errorLead?: string;
  errorDetail?: string;
  /** Suppresses trailing 0.5px hairline vertical rail on the final step. */
  isLast?: boolean;
  /** Optional trailing action slot (e.g. ToolProgress.StopAction). */
  actionSlot?: ReactNode;
  children?: ReactNode;
}

export interface ToolProgressSourceChipProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "onClick"> {
  ref?: Ref<HTMLButtonElement>;
  label: string;
  sourceIcon?: AiSourceIconSpec | null;
  type?: "button" | "submit" | "reset";
  onClick?: ButtonHTMLAttributes<HTMLButtonElement>["onClick"];
}

export interface ToolProgressStopActionProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type"> {
  ref?: Ref<HTMLButtonElement>;
  onStop: () => void;
  stopping?: boolean;
  label?: string;
  stoppingLabel?: string;
  type?: "button" | "submit" | "reset";
}

function ToolProgressRoot({ ref, className, children, ...rest }: ToolProgressProps) {
  return (
    <div ref={ref} role="list" className={cx(styles.timeline, className)} {...rest}>
      {children}
    </div>
  );
}

function ToolProgressSourceChip({
  ref,
  label,
  sourceIcon,
  type = "button",
  onClick,
  className,
  ...rest
}: ToolProgressSourceChipProps) {
  if (!onClick) {
    const spanProps = rest as HTMLAttributes<HTMLSpanElement>;
    return (
      <span className={cx(styles.chip, styles.chipStatic, className)} {...spanProps}>
        <AiSourceIcon spec={sourceIcon} size={14} />
        <span>{label}</span>
      </span>
    );
  }

  return (
    <button ref={ref} type={type} className={cx(styles.chip, className)} onClick={onClick} {...rest}>
      <AiSourceIcon spec={sourceIcon} size={14} />
      <span>{label}</span>
    </button>
  );
}

function ToolProgressStopAction({
  ref,
  onStop,
  stopping = false,
  label = "停止",
  stoppingLabel = "正在停止…",
  disabled = false,
  type = "button",
  className,
  onClick,
  ...rest
}: ToolProgressStopActionProps) {
  const [instantStopping, setInstantStopping] = useState(false);
  const prevStoppingRef = useRef(stopping);

  useEffect(() => {
    if (prevStoppingRef.current && !stopping) {
      setInstantStopping(false);
    }
    prevStoppingRef.current = stopping;
  }, [stopping]);

  const isStopping = stopping || instantStopping;
  const isBlocked = disabled || isStopping;

  const handleClick: ButtonHTMLAttributes<HTMLButtonElement>["onClick"] = (event) => {
    if (isBlocked) {
      event.preventDefault();
      return;
    }
    setInstantStopping(true);
    onStop();
    onClick?.(event);
  };

  return (
    <button
      ref={ref}
      type={type}
      disabled={isBlocked}
      aria-busy={isStopping || undefined}
      data-stopping={isStopping ? "true" : undefined}
      className={cx(styles.stopBtn, className)}
      onClick={handleClick}
      {...rest}
    >
      <Icon name="square" size="xs" weight="solid" />
      <span>{isStopping ? stoppingLabel : label}</span>
    </button>
  );
}

function renderStatusFallbackNode(status: ToolProgressStepStatus): { node: ReactNode; cls?: string } {
  switch (status) {
    case "active":
      return { node: <span className={styles.activeDot} aria-hidden="true" /> };
    case "complete":
      return { node: <Icon name="check" size="xs" />, cls: styles.nodeOk };
    case "error":
      return { node: <Icon name="alert-circle" size="xs" />, cls: styles.nodeErr };
    case "blocked":
    case "suspended":
      return { node: <span className={styles.warnDot} aria-hidden="true" />, cls: styles.nodeWarn };
    case "pending":
    default:
      return { node: <span className={styles.pendingRing} aria-hidden="true" /> };
  }
}

function ToolProgressStep({
  ref,
  status,
  title,
  description,
  durationLabel,
  sourceIcon,
  swapIconOnHover = true,
  sourceChips,
  detail,
  detailOpen: controlledDetailOpen,
  defaultDetailOpen = false,
  onDetailOpenChange,
  errorLead,
  errorDetail,
  isLast = false,
  actionSlot,
  className,
  children,
  ...rest
}: ToolProgressStepProps) {
  const detailId = useId();
  const isControlled = controlledDetailOpen !== undefined;
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultDetailOpen);
  const detailOpen = isControlled ? controlledDetailOpen : uncontrolledOpen;

  const { node: resolvedIconNode, url: resolvedIconUrl } = resolveAiSourceIconState(sourceIcon);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const canTrySource =
    (status === "complete" || status === "error") && (resolvedIconNode !== null || resolvedIconUrl !== null);
  const showSourceNode =
    canTrySource && (resolvedIconNode !== null || (resolvedIconUrl !== null && failedUrl !== resolvedIconUrl));

  useEffect(() => {
    setFailedUrl((prev) => (prev && prev !== resolvedIconUrl ? null : prev));
  }, [resolvedIconUrl]);

  const hasDetailContent = Boolean(
    detail?.inputSummary || detail?.outputSummary || detail?.errorSummary || children,
  );
  const canSwap = hasDetailContent && swapIconOnHover;

  const toggleDetail = () => {
    if (!hasDetailContent) return;
    const next = !detailOpen;
    if (!isControlled) setUncontrolledOpen(next);
    onDetailOpenChange?.(next);
  };

  const fallback = renderStatusFallbackNode(status);
  const isDotNode =
    !showSourceNode &&
    (status === "active" || status === "pending" || status === "blocked" || status === "suspended");
  const primaryNode = showSourceNode ? (
    <AiSourceIcon
      spec={sourceIcon}
      size={16}
      onLoadError={() => {
        if (resolvedIconUrl) setFailedUrl(resolvedIconUrl);
      }}
    />
  ) : (
    fallback.node
  );

  return (
    <div
      ref={ref}
      role="listitem"
      data-tool-step=""
      data-status={status}
      data-last={isLast ? "true" : undefined}
      data-swap-hover={canSwap ? "true" : undefined}
      data-detail-open={detailOpen ? "true" : undefined}
      className={cx(styles.step, className)}
      {...rest}
    >
      <div className={styles.railCol}>
        <span
          aria-hidden={hasDetailContent || undefined}
          data-node-kind={isDotNode ? "dot" : "icon"}
          className={cx(
            styles.node,
            hasDetailContent && styles.nodeInteractive,
            !showSourceNode && fallback.cls,
          )}
          onClick={hasDetailContent ? toggleDetail : undefined}
        >
          <span className={canSwap ? styles.swapPrimary : undefined}>{primaryNode}</span>
          {canSwap ? (
            <span className={styles.swapChev} aria-hidden="true">
              <Icon name="chevron-down" size="xs" />
            </span>
          ) : null}
        </span>
        <span className={styles.railLine} aria-hidden="true" />
      </div>

      <div className={styles.main}>
        <div className={styles.headRow}>
          {hasDetailContent ? (
            <button
              type="button"
              aria-expanded={detailOpen}
              aria-controls={detailId}
              className={styles.headBtn}
              onClick={toggleDetail}
            >
              <span className={styles.headLine}>
                <span>{title}</span>
                {durationLabel ? <span className={styles.duration}>{durationLabel}</span> : null}
                <span className={styles.detailAffordance} aria-hidden="true">
                  <span className={styles.detailToggleHint}>{detailOpen ? "收起" : "详情"}</span>
                  <span className={styles.detailToggleChev}>
                    <Icon name="chevron-down" size="xs" />
                  </span>
                </span>
              </span>
            </button>
          ) : (
            <div className={styles.headLine}>
              <span>{title}</span>
              {durationLabel ? <span className={styles.duration}>{durationLabel}</span> : null}
            </div>
          )}
          {actionSlot}
        </div>

        {description ? <div className={styles.description}>{description}</div> : null}

        {errorLead || errorDetail ? (
          <div className={styles.errorLine}>
            <span className={styles.errorIcon} aria-hidden="true">
              <Icon name="alert-circle" size="xs" />
            </span>
            <span>
              {errorLead ? <span className={styles.errorLead}>{errorLead}</span> : null}
              {errorLead && errorDetail ? "——" : null}
              {errorDetail}
            </span>
          </div>
        ) : null}

        {sourceChips && sourceChips.length > 0 ? (
          <div className={styles.chips}>
            {sourceChips.map((chip) => (
              <ToolProgressSourceChip
                key={chip.id}
                label={chip.label}
                sourceIcon={chip.sourceIcon}
                onClick={chip.onClick}
              />
            ))}
          </div>
        ) : null}

        {hasDetailContent && detailOpen ? (
          <div id={detailId} data-step-detail="" className={styles.detailFold}>
            {detail?.inputSummary ? (
              <div className={styles.detailRow}>
                <span className={styles.detailKey}>{detail.inputLabel ?? "范围"}</span>
                <span>{detail.inputSummary}</span>
              </div>
            ) : null}
            {detail?.outputSummary ? (
              <div className={styles.detailRow}>
                <span className={styles.detailKey}>{detail.outputLabel ?? "结果"}</span>
                <span>{detail.outputSummary}</span>
              </div>
            ) : null}
            {detail?.errorSummary ? (
              <div className={styles.detailRow}>
                <span className={styles.detailKey}>{detail.errorLabel ?? "原因"}</span>
                <span>{detail.errorSummary}</span>
              </div>
            ) : null}
            {children}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export const ToolProgress = Object.assign(ToolProgressRoot, {
  Root: ToolProgressRoot,
  Step: ToolProgressStep,
  SourceChip: ToolProgressSourceChip,
  StopAction: ToolProgressStopAction,
});
