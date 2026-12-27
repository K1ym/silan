import { Check, RotateCcw } from "lucide-react";
import type { HTMLAttributes, ReactNode, Ref } from "react";
import { useState } from "react";
import { Button } from "../../components/index.ts";
import { cn } from "../../lib/utils.ts";

export interface HumanEditCalloutProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  statusLabel?: string;
  timestampLabel?: string;
  children: ReactNode;
}

/**
 * Route A B4 Human Edit Callout (`你刚手改 · 已保留`).
 * 3px sapphire cobalt left vertical bar + soft neutral/cobalt-tinted block that reassures
 * the author their manual edits were immediately preserved.
 */
export function HumanEditCallout({
  ref,
  statusLabel = "你刚手改 · 已保留",
  timestampLabel,
  children,
  className,
  ...rest
}: HumanEditCalloutProps) {
  return (
    <div
      ref={ref}
      data-slot="human-edit-callout"
      className={cn("-ml-3.5 flex items-stretch gap-[11px] py-1 text-foreground", className)}
      {...rest}
    >
      <span aria-hidden="true" className="w-[3px] shrink-0 rounded-full bg-brand" />
      <div className="flex min-w-0 flex-1 flex-col gap-1 py-0.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-brand-text">{statusLabel}</span>
          {timestampLabel ? (
            <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
              {timestampLabel}
            </span>
          ) : null}
        </div>
        <div className="text-[14.5px] leading-relaxed text-foreground">{children}</div>
      </div>
    </div>
  );
}

export type InlineMergeDecision = "pending" | "merged" | "kept_mine" | "dismissed";

export interface InlineMergeStripProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  /** "card" renders standalone 2-column comparison; "inline" renders calm single-row paper strip. */
  variant?: "card" | "inline";
  title?: string;
  humanLabel?: string;
  humanText?: ReactNode;
  agentLabel?: string;
  agentText: ReactNode;
  mergedSettledText?: string;
  keptSettledText?: string;
  dismissedSettledText?: string;
  defaultDecision?: InlineMergeDecision;
  decision?: InlineMergeDecision;
  onDecisionChange?: (decision: InlineMergeDecision) => void;
}

/**
 * Zero-Code-Diff Prose Merge Strip.
 * Replaces red/green developer diff stripes with calm plain-language choices (`合并两版` / `保留我的` / `忽略`).
 */
export function InlineMergeStrip({
  ref,
  variant = "card",
  title = "段落协同建议",
  humanLabel = "你的版本",
  humanText,
  agentLabel = "Silan 补充建议",
  agentText,
  mergedSettledText = "已合并两版内容并保留你的手改细节",
  keptSettledText = "已保留你的版本，未改动原文",
  dismissedSettledText = "已忽略此条补充建议",
  defaultDecision = "pending",
  decision: controlledDecision,
  onDecisionChange,
  className,
  ...rest
}: InlineMergeStripProps) {
  const [uncontrolled, setUncontrolled] = useState<InlineMergeDecision>(defaultDecision);
  const current = controlledDecision ?? uncontrolled;

  const choose = (next: InlineMergeDecision) => {
    if (controlledDecision === undefined) setUncontrolled(next);
    onDecisionChange?.(next);
  };

  if (current !== "pending") {
    const receiptCopy =
      current === "merged"
        ? mergedSettledText
        : current === "kept_mine"
          ? keptSettledText
          : dismissedSettledText;

    return (
      <div
        ref={ref}
        data-slot="inline-merge-strip"
        data-variant={variant}
        data-decision={current}
        className={cn(
          "flex flex-wrap items-center justify-between gap-2 py-2 text-xs text-muted-foreground",
          variant === "card" && "rounded-xl bg-surface-subtle/75 px-3.5",
          className,
        )}
        {...rest}
      >
        <span className="inline-flex items-center gap-1.5">
          <Check className="size-3.5 shrink-0 text-success-foreground" aria-hidden="true" />
          <span className="text-foreground/90">{receiptCopy}</span>
        </span>
        <button
          type="button"
          onClick={() => choose("pending")}
          className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-muted-foreground underline underline-offset-4 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <RotateCcw className="size-3" aria-hidden="true" />
          <span>撤回</span>
        </button>
      </div>
    );
  }

  if (variant === "inline") {
    return (
      <div
        ref={ref}
        role="region"
        aria-label={rest["aria-label"] ?? title}
        data-slot="inline-merge-strip"
        data-variant="inline"
        data-decision="pending"
        className={cn(
          "flex flex-wrap items-center justify-between gap-3 border-t border-border py-2.5 text-[13px]",
          className,
        )}
        {...rest}
      >
        <span className="inline-flex min-w-0 items-center gap-2 text-foreground/90">
          <span className="size-1.5 shrink-0 rounded-full bg-brand" aria-hidden="true" />
          <span className="min-w-0">{agentText}</span>
        </span>

        <span className="ml-auto inline-flex shrink-0 items-center gap-3 text-xs font-medium">
          <button
            type="button"
            onClick={() => choose("merged")}
            className="cursor-pointer font-semibold text-brand-text transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            合并两版
          </button>
          <span className="h-3 w-px bg-border-strong" aria-hidden="true" />
          <button
            type="button"
            onClick={() => choose("kept_mine")}
            className="cursor-pointer text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            保留我的
          </button>
        </span>
      </div>
    );
  }

  return (
    <section
      ref={ref}
      aria-label={rest["aria-label"] ?? title}
      data-slot="inline-merge-strip"
      data-variant="card"
      data-decision="pending"
      className={cn(
        "flex flex-col gap-3 rounded-2xl bg-card p-4 text-card-foreground shadow-card",
        className,
      )}
      {...rest}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-foreground">{title}</span>
        <span className="text-xs text-muted-foreground">可合并或直接保留手改</span>
      </div>

      <div className="grid grid-cols-1 gap-3.5 border-y border-border/65 py-3 sm:grid-cols-2 sm:divide-x sm:divide-border/65">
        <div className="flex flex-col gap-1">
          <span className="text-[11px] font-semibold text-muted-foreground">{humanLabel}</span>
          <div className="text-[13.5px] leading-relaxed text-foreground">{humanText}</div>
        </div>

        <div className="flex flex-col gap-1 sm:pl-4">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-brand-text">
            <span className="size-1.5 rounded-full bg-brand" aria-hidden="true" />
            <span>{agentLabel}</span>
          </span>
          <div className="text-[13.5px] leading-relaxed text-foreground">{agentText}</div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-end gap-2 pt-0.5">
        <Button size="sm" variant="ghost" onClick={() => choose("dismissed")}>
          忽略
        </Button>
        <Button size="sm" variant="secondary" onClick={() => choose("kept_mine")}>
          保留我的
        </Button>
        <Button size="sm" variant="accent" onClick={() => choose("merged")}>
          合并两版
        </Button>
      </div>
    </section>
  );
}
