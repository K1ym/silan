import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import type React from "react";
import { cn } from "../../lib/utils.ts";

export type CardVariant = "elevated" | "subtle" | "outlined" | "interactive";

export interface CardProps extends useRender.ComponentProps<"div"> {
  variant?: CardVariant;
}

const CARD_VARIANT_CLASSES: Readonly<Record<CardVariant, string>> = {
  elevated:
    "border border-border/80 bg-card text-card-foreground shadow-card",
  subtle:
    "border border-border/55 bg-surface-subtle text-card-foreground shadow-none",
  outlined:
    "border border-border bg-card text-card-foreground shadow-none",
  interactive:
    "cursor-pointer border border-border/80 bg-card text-card-foreground shadow-card transition-[transform,box-shadow,border-color] duration-200 hover:-translate-y-0.5 hover:border-border-strong hover:shadow-card-lifted active:translate-y-0",
};

export function Card({
  variant = "elevated",
  className,
  render,
  ...props
}: CardProps): React.ReactElement {
  const defaultProps = {
    className: cn(
      "relative flex flex-col overflow-hidden rounded-[14px] not-dark:bg-clip-padding",
      CARD_VARIANT_CLASSES[variant],
      className,
    ),
    "data-slot": "card",
    "data-variant": variant,
  };

  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(defaultProps, props),
    render,
  });
}

export function CardFrame({
  className,
  render,
  ...props
}: useRender.ComponentProps<"div">): React.ReactElement {
  const defaultProps = {
    className: cn(
      "relative flex flex-col rounded-2xl border bg-card not-dark:bg-clip-padding text-card-foreground shadow-xs/5 [--clip-bottom:-1rem] [--clip-top:-1rem] before:pointer-events-none before:absolute before:inset-0 before:rounded-[calc(var(--radius-2xl)-1px)] before:bg-muted/72 before:shadow-[0_1px_--theme(--color-black/4%)] has-data-[slot=table-container]:overflow-hidden *:data-[slot=card]:-m-px *:data-[slot=table-container]:-m-px *:data-[slot=table-container]:w-[calc(100%+2px)] *:not-first:data-[slot=card]:rounded-t-xl *:not-last:data-[slot=card]:rounded-b-xl *:data-[slot=card]:bg-clip-padding *:data-[slot=card]:shadow-none *:data-[slot=card]:before:hidden *:not-first:data-[slot=card]:before:rounded-t-[calc(var(--radius-xl)-1px)] *:not-last:data-[slot=card]:before:rounded-b-[calc(var(--radius-xl)-1px)] dark:before:shadow-[0_-1px_--theme(--color-white/6%)] *:data-[slot=card]:[clip-path:inset(var(--clip-top)_1px_var(--clip-bottom)_1px_round_calc(var(--radius-2xl)-1px))] *:data-[slot=card]:last:[--clip-bottom:1px] *:data-[slot=card]:first:[--clip-top:1px]",
      className,
    ),
    "data-slot": "card-frame",
  };

  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(defaultProps, props),
    render,
  });
}

export function CardFrameHeader({
  className,
  render,
  ...props
}: useRender.ComponentProps<"div">): React.ReactElement {
  const defaultProps = {
    className: cn(
      "relative flex grid auto-rows-min grid-rows-[auto_auto] flex-col items-start gap-x-4 px-6 py-4 has-data-[slot=card-frame-action]:grid-cols-[1fr_auto]",
      className,
    ),
    "data-slot": "card-frame-header",
  };

  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(defaultProps, props),
    render,
  });
}

export function CardFrameTitle({
  className,
  render,
  ...props
}: useRender.ComponentProps<"div">): React.ReactElement {
  const defaultProps = {
    className: cn("self-center font-semibold text-sm", className),
    "data-slot": "card-frame-title",
  };

  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(defaultProps, props),
    render,
  });
}

export function CardFrameDescription({
  className,
  render,
  ...props
}: useRender.ComponentProps<"div">): React.ReactElement {
  const defaultProps = {
    className: cn("self-center text-muted-foreground text-sm", className),
    "data-slot": "card-frame-description",
  };

  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(defaultProps, props),
    render,
  });
}

export function CardFrameAction({
  className,
  render,
  ...props
}: useRender.ComponentProps<"div">): React.ReactElement {
  const defaultProps = {
    className: cn(
      "col-start-2 nth-3:row-span-2 nth-3:row-start-1 inline-flex self-center justify-self-end",
      className,
    ),
    "data-slot": "card-frame-action",
  };

  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(defaultProps, props),
    render,
  });
}

export function CardFrameFooter({
  className,
  render,
  ...props
}: useRender.ComponentProps<"div">): React.ReactElement {
  const defaultProps = {
    className: cn("px-6 py-4", className),
    "data-slot": "card-frame-footer",
  };

  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(defaultProps, props),
    render,
  });
}

export function CardHeader({
  className,
  render,
  ...props
}: useRender.ComponentProps<"div">): React.ReactElement {
  const defaultProps = {
    className: cn(
      "grid auto-rows-min grid-rows-[auto_auto] items-start gap-1 px-5 pt-5 pb-3.5 has-data-[slot=card-action]:grid-cols-[1fr_auto] [&.border-b]:py-3.5",
      className,
    ),
    "data-slot": "card-header",
  };

  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(defaultProps, props),
    render,
  });
}

export function CardTitle({
  className,
  render,
  ...props
}: useRender.ComponentProps<"div">): React.ReactElement {
  const defaultProps = {
    className: cn(
      "font-heading text-[15px] font-semibold leading-snug tracking-[-0.01em] text-foreground",
      className,
    ),
    "data-slot": "card-title",
  };

  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(defaultProps, props),
    render,
  });
}

export function CardDescription({
  className,
  render,
  ...props
}: useRender.ComponentProps<"div">): React.ReactElement {
  const defaultProps = {
    className: cn("text-[13px] leading-relaxed text-muted-foreground", className),
    "data-slot": "card-description",
  };

  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(defaultProps, props),
    render,
  });
}

export function CardAction({
  className,
  render,
  ...props
}: useRender.ComponentProps<"div">): React.ReactElement {
  const defaultProps = {
    className: cn(
      "col-start-2 row-span-2 row-start-1 inline-flex self-start justify-self-end",
      className,
    ),
    "data-slot": "card-action",
  };

  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(defaultProps, props),
    render,
  });
}

export function CardPanel({
  className,
  render,
  ...props
}: useRender.ComponentProps<"div">): React.ReactElement {
  const defaultProps = {
    className: cn(
      "flex-1 px-5 py-4 in-[[data-slot=card]:has(>[data-slot=card-header]:not(.border-b))]:pt-0 in-[[data-slot=card]:has(>[data-slot=card-footer]:not(.border-t))]:pb-0",
      className,
    ),
    "data-slot": "card-panel",
  };

  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(defaultProps, props),
    render,
  });
}

export type CardFooterSurface = "plain" | "tinted";

export interface CardFooterProps extends useRender.ComponentProps<"div"> {
  surface?: CardFooterSurface;
}

export function CardFooter({
  surface = "plain",
  className,
  render,
  ...props
}: CardFooterProps): React.ReactElement {
  const defaultProps = {
    className: cn(
      "flex items-center gap-2",
      surface === "tinted"
        ? "border-t border-border/70 bg-card-footer px-5 py-3"
        : "px-5 pt-3 pb-4.5",
      className,
    ),
    "data-slot": "card-footer",
    "data-surface": surface,
  };

  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(defaultProps, props),
    render,
  });
}

export type ContentCardTone = "mist" | "warm" | "sage" | "stone" | "none";

export interface ContentCardProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "title"> {
  tone?: ContentCardTone;
  icon?: React.ReactNode;
  title: React.ReactNode;
  meta?: React.ReactNode;
  preview?: React.ReactNode;
  /** Subtle bottom fade mask over miniature preview copy (Craft All Docs paper discipline). */
  fadePreview?: boolean;
  footer?: React.ReactNode;
  badge?: React.ReactNode;
}

const CONTENT_CARD_TONE_CLASS: Readonly<Record<ContentCardTone, string>> = {
  mist: "silan-cover-mist p-[3px]",
  warm: "silan-cover-warm p-[3px]",
  sage: "silan-cover-sage p-[3px]",
  stone: "silan-cover-stone p-[3px]",
  none: "bg-card p-0",
};

/**
 * Craft-grade physical paper / document preview card.
 * Ultra-delicate 3px atmospheric outer rim (or pure borderless paper when tone="none")
 * cradles an elevated inner paper sheet with miniature content hierarchy and gentle bottom fade.
 */
export function ContentCard({
  tone = "mist",
  icon,
  title,
  meta,
  preview,
  fadePreview = true,
  footer,
  badge,
  className,
  type = "button",
  ...props
}: ContentCardProps): React.ReactElement {
  const hasRim = tone !== "none";
  return (
    <button
      type={type}
      data-slot="content-card"
      data-tone={tone}
      className={cn(
        "group relative flex w-full cursor-pointer flex-col overflow-hidden rounded-[14px] border border-border/75 text-left shadow-card transition-[transform,box-shadow,border-color] duration-200 hover:-translate-y-0.5 hover:border-border-strong hover:shadow-card-lifted active:translate-y-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        CONTENT_CARD_TONE_CLASS[tone],
        className,
      )}
      {...props}
    >
      <div
        className={cn(
          "flex flex-1 flex-col overflow-hidden bg-card",
          hasRim
            ? "rounded-[11px] border border-border/45 dark:border-white/8"
            : "rounded-[inherit]",
        )}
      >
        <div className="flex flex-col gap-0.5 px-3.5 pt-3.5 pb-2.5">
          <div className="flex items-start justify-between gap-2">
            <span className="line-clamp-2 text-[14px] font-semibold leading-snug tracking-[-0.01em] text-foreground">
              {title}
            </span>
            {badge ? (
              <span className="shrink-0">{badge}</span>
            ) : icon ? (
              <span className="mt-0.5 inline-flex shrink-0 text-muted-foreground/75 transition-colors group-hover:text-foreground">
                {icon}
              </span>
            ) : null}
          </div>
          {meta ? (
            <span className="truncate text-[11px] leading-tight text-muted-foreground">
              {meta}
            </span>
          ) : null}
        </div>

        {preview ? (
          <div className="relative flex-1 overflow-hidden border-t border-border/45 px-3.5 pt-2.5 pb-3.5 text-[12px] leading-[1.6] text-muted-foreground">
            {preview}
            {fadePreview ? (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 bottom-0 h-5 bg-gradient-to-t from-card to-transparent"
              />
            ) : null}
          </div>
        ) : null}

        {footer ? (
          <div className="mt-auto flex items-center justify-between gap-2 border-t border-border/50 bg-card-footer/85 px-3.5 py-2 text-[11px] text-muted-foreground">
            {footer}
          </div>
        ) : null}
      </div>
    </button>
  );
}

export { CardPanel as CardContent };
