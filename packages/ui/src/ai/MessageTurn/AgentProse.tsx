import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode, Ref } from "react";
import { useEffect, useRef, useState } from "react";
import { Button, Icon, Popover } from "../../components/index.ts";
import { clampDeltaSeconds, cx, prefersReducedMotion } from "../../foundation/index.ts";
import styles from "./MessageTurn.module.css";

export interface AgentProseProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  streaming?: boolean;
  reducedMotion?: boolean;
  /** Optional rAF-driven zero-blur streaming text (dt clamped <= 50ms). */
  streamText?: string;
  /** Characters revealed per second when streaming streamText. Defaults to 42. */
  streamCharsPerSec?: number;
  /** Optional status text announced once when streaming begins (throttled polite region). */
  streamingAnnouncement?: string;
  /** Optional completion summary announced to assistive tech when streaming finishes. */
  completedAnnouncement?: string;
  children?: ReactNode;
}

export interface AgentProseCitationProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "children"> {
  ref?: Ref<HTMLButtonElement>;
  label: string;
  sourceTitle: string;
  evidenceQuote: string;
  scopeLabel?: string;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  onOpenSource?: () => void;
  onForgetCitation?: () => void;
  openSourceLabel?: string;
  forgetLabel?: string;
}

export interface AgentProseTableProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  /** Reserved Intelligence UI (SurfaceSpec) upgrade slot; replaces or augments static table fallback. */
  surfaceSlot?: ReactNode;
  /** Optional restrained caption explaining Intelligence UI upgrade boundary or units. */
  surfaceNote?: string;
  children?: ReactNode;
}

export interface AgentProseCodeBlockProps extends Omit<HTMLAttributes<HTMLDivElement>, "onCopy"> {
  ref?: Ref<HTMLDivElement>;
  caption?: string;
  code: string;
  languageLabel?: string;
  copyLabel?: string;
  copiedLabel?: string;
  onCopy?: (code: string) => void;
}

export interface AgentProseStreamTailProps extends HTMLAttributes<HTMLSpanElement> {
  ref?: Ref<HTMLSpanElement>;
  streaming?: boolean;
  reducedMotion?: boolean;
  children?: ReactNode;
}

function AgentProseRoot({
  ref,
  streaming = false,
  reducedMotion,
  streamText,
  streamCharsPerSec = 42,
  streamingAnnouncement = "Silan 正在生成回复",
  completedAnnouncement,
  className,
  children,
  ...rest
}: AgentProseProps) {
  const effectiveReduced = reducedMotion ?? prefersReducedMotion();
  const [revealedCount, setRevealedCount] = useState<number>(() =>
    streamText !== undefined ? (streaming && !effectiveReduced ? 0 : streamText.length) : 0,
  );
  const progressRef = useRef<number>(revealedCount);
  const prevStreamingRef = useRef<boolean>(streaming);
  const [liveAnnouncement, setLiveAnnouncement] = useState<string>(() =>
    streaming ? streamingAnnouncement : "",
  );

  useEffect(() => {
    if (streamText === undefined) return;
    if (!streaming || effectiveReduced) {
      progressRef.current = streamText.length;
      setRevealedCount(streamText.length);
      return;
    }

    if (progressRef.current > streamText.length) {
      progressRef.current = 0;
      setRevealedCount(0);
    }

    let rafId = 0;
    let prevMs = 0;

    const tick = (nowMs: number) => {
      if (prevMs === 0) prevMs = nowMs;
      const dt = clampDeltaSeconds(nowMs, prevMs);
      prevMs = nowMs;
      progressRef.current = Math.min(streamText.length, progressRef.current + dt * streamCharsPerSec);
      const nextCount = Math.floor(progressRef.current);
      setRevealedCount(nextCount);
      if (nextCount < streamText.length) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [streamText, streaming, effectiveReduced, streamCharsPerSec]);

  // Throttled polite announcements: announce start once and completion summary once (never per-rAF frame)
  useEffect(() => {
    if (prevStreamingRef.current && !streaming) {
      setLiveAnnouncement(completedAnnouncement ?? "");
    } else if (!prevStreamingRef.current && streaming) {
      setLiveAnnouncement(streamingAnnouncement);
    }
    prevStreamingRef.current = streaming;
  }, [streaming, streamingAnnouncement, completedAnnouncement]);

  return (
    <div
      ref={ref}
      data-agent-prose=""
      data-streaming={streaming ? "true" : undefined}
      className={cx(styles.prose, className)}
      {...rest}
    >
      {children}
      {streamText !== undefined ? (
        <p>
          <span className={styles.streamTail}>{streamText.slice(0, revealedCount)}</span>
          {streaming ? (
            <span
              data-stream-pulse=""
              aria-hidden="true"
              className={cx(styles.streamDot, effectiveReduced && styles.streamDotStatic)}
            />
          ) : null}
        </p>
      ) : null}
      {liveAnnouncement ? (
        <span className={styles.srOnly} aria-live="polite" aria-atomic="true">
          {liveAnnouncement}
        </span>
      ) : null}
    </div>
  );
}

function AgentProseCitation({
  ref,
  label,
  sourceTitle,
  evidenceQuote,
  scopeLabel,
  open,
  defaultOpen,
  onOpenChange,
  onOpenSource,
  onForgetCitation,
  openSourceLabel = "打开来源",
  forgetLabel = "遗忘此记忆",
  className,
  ...rest
}: AgentProseCitationProps) {
  return (
    <Popover.Root open={open} defaultOpen={defaultOpen} onOpenChange={onOpenChange}>
      <Popover.Trigger
        ref={ref}
        render={<button type="button" className={cx(styles.citationTrigger, className)} {...rest} />}
      >
        <Icon name="bookmark" size="xs" />
        <span>{label}</span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content size="md" side="bottom" align="start">
          <Popover.Header>
            <div>
              <Popover.Title>{sourceTitle}</Popover.Title>
              {scopeLabel ? <div className={styles.citationScope}>{scopeLabel}</div> : null}
            </div>
            <Popover.Close
              render={
                <Button size="sm" variant="ghost" aria-label="关闭记忆引用详情">
                  <Icon name="x" size="xs" />
                </Button>
              }
            />
          </Popover.Header>
          <blockquote className={styles.citationQuote}>{evidenceQuote}</blockquote>
          {onOpenSource || onForgetCitation ? (
            <div className={styles.citationFooter}>
              {onForgetCitation ? (
                <Button size="sm" variant="danger-ghost" onClick={onForgetCitation}>
                  {forgetLabel}
                </Button>
              ) : (
                <span />
              )}
              {onOpenSource ? (
                <Button size="sm" variant="secondary" onClick={onOpenSource}>
                  {openSourceLabel}
                </Button>
              ) : null}
            </div>
          ) : null}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function AgentProseTable({
  ref,
  surfaceSlot,
  surfaceNote,
  className,
  children,
  ...rest
}: AgentProseTableProps) {
  return (
    <div ref={ref} data-prose-table="" className={cx(styles.tableBlock, className)} {...rest}>
      {surfaceSlot ? (
        <div data-surface-spec-slot="" className={styles.surfaceSlot}>
          {surfaceSlot}
        </div>
      ) : (
        <div className={styles.tableWrap}>{children}</div>
      )}
      {surfaceNote ? <div className={styles.surfaceNote}>{surfaceNote}</div> : null}
    </div>
  );
}

function AgentProseCodeBlock({
  ref,
  caption,
  code,
  languageLabel,
  copyLabel = "复制",
  copiedLabel = "已复制",
  onCopy,
  className,
  ...rest
}: AgentProseCodeBlockProps) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    };
  }, []);

  const handleCopy = () => {
    setCopied(true);
    onCopy?.(code);
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div ref={ref} data-prose-code="" className={cx(styles.codeBox, className)} {...rest}>
      <div className={styles.codeHead}>
        <span className={styles.codeMeta}>
          {caption ? <span>{caption}</span> : null}
          {languageLabel ? <span className={styles.codeLang}>{languageLabel}</span> : null}
        </span>
        <button
          type="button"
          className={cx(styles.codeCopyBtn, copied && styles.copied)}
          data-copied={copied ? "true" : undefined}
          onClick={handleCopy}
        >
          <Icon name={copied ? "check" : "copy"} size="xs" />
          <span>{copied ? copiedLabel : copyLabel}</span>
        </button>
      </div>
      <pre className={styles.codeBody}>
        <code>{code}</code>
      </pre>
    </div>
  );
}

function AgentProseStreamTail({
  ref,
  streaming = false,
  reducedMotion,
  className,
  children,
  ...rest
}: AgentProseStreamTailProps) {
  const effectiveReduced = reducedMotion ?? prefersReducedMotion();
  return (
    <span ref={ref} className={cx(styles.streamTail, className)} {...rest}>
      {children}
      {streaming ? (
        <span
          data-stream-pulse=""
          aria-hidden="true"
          className={cx(styles.streamDot, effectiveReduced && styles.streamDotStatic)}
        />
      ) : null}
    </span>
  );
}

export const AgentProse = Object.assign(AgentProseRoot, {
  Root: AgentProseRoot,
  Citation: AgentProseCitation,
  Table: AgentProseTable,
  CodeBlock: AgentProseCodeBlock,
  StreamTail: AgentProseStreamTail,
});
