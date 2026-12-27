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
    "bg-card text-card-foreground shadow-card",
  subtle:
    "border border-border/70 bg-surface-subtle text-card-foreground shadow-none",
  outlined:
    "border border-border bg-card text-card-foreground shadow-none",
  interactive:
    "cursor-pointer bg-card text-card-foreground shadow-card transition-[transform,box-shadow] duration-200 hover:-translate-y-0.5 hover:shadow-card-lifted active:translate-y-0",
};

export function Card({
  variant = "elevated",
  className,
  render,
  ...props
}: CardProps): React.ReactElement {
  const defaultProps = {
    className: cn(
      "relative flex flex-col overflow-hidden rounded-card not-dark:bg-clip-padding",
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
export type ContentCardCoverPreset =
  | "sage-wash"
  | "mist-wash"
  | "warm-topography"
  | "twilight-ink"
  | "none";

export interface ContentCardProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "title"> {
  tone?: ContentCardTone;
  /** Route A atmospheric watercolor / geometric cover preset or custom cover node. */
  cover?: ContentCardCoverPreset | React.ReactNode;
  /** Optional custom cover image URL. */
  coverImageSrc?: string;
  /** Optional Tailwind height class for the cover header (defaults to "h-24"). */
  coverHeightClassName?: string;
  icon?: React.ReactNode;
  title: React.ReactNode;
  meta?: React.ReactNode;
  preview?: React.ReactNode;
  /** Subtle bottom fade mask over miniature preview copy (Craft All Docs paper discipline). */
  fadePreview?: boolean;
  footer?: React.ReactNode;
  badge?: React.ReactNode;
}

const TONE_TO_COVER_PRESET: Readonly<Record<ContentCardTone, ContentCardCoverPreset>> = {
  sage: "sage-wash",
  mist: "mist-wash",
  warm: "warm-topography",
  stone: "twilight-ink",
  none: "none",
};

const COVER_PRESET_BG_CLASS: Readonly<Record<Exclude<ContentCardCoverPreset, "none">, string>> = {
  "sage-wash": "silan-cover-sage",
  "mist-wash": "silan-cover-mist",
  "warm-topography": "silan-cover-warm",
  "twilight-ink": "silan-cover-stone",
};

function isCoverPreset(val: unknown): val is ContentCardCoverPreset {
  return (
    val === "sage-wash" ||
    val === "mist-wash" ||
    val === "warm-topography" ||
    val === "twilight-ink" ||
    val === "none"
  );
}

/**
 * Craft 3.x / Apple Pages Tactile Miniature Paper Sheet Well (zero amateur SVG scribbles).
 * Renders a recessed warm-mineral studio well housing an optically crisp miniature floating
 * top-sheet with quiet editorial micro-typography rhythm tailored to the document preset.
 */
function ContentCardMiniaturePaperWell({
  preset,
}: {
  preset: Exclude<ContentCardCoverPreset, "none">;
}) {
  if (preset === "sage-wash") {
    return (
      <div className="flex size-full flex-col justify-end px-4 pt-3.5" aria-hidden="true">
        <div className="flex h-full w-full flex-col gap-2 rounded-t-[9px] bg-card px-3.5 pt-3 shadow-card transition-transform duration-200 group-hover:-translate-y-0.5">
          <div className="flex items-center justify-between gap-2">
            <span className="h-1.5 w-8 rounded-full bg-success/55" />
            <span className="h-1.5 w-10 rounded-full bg-muted" />
          </div>
          <span className="h-2 w-3/5 rounded-xs bg-foreground/78" />
          <div className="mt-0.5 flex flex-col gap-1.5 border-t border-border/65 pt-2">
            <div className="flex items-center gap-2">
              <span className="h-1.5 w-6 shrink-0 rounded-xs bg-muted-foreground/35" />
              <span className="h-1.5 w-4/5 rounded-xs bg-foreground/22" />
            </div>
            <div className="flex items-center gap-2">
              <span className="h-1.5 w-6 shrink-0 rounded-xs bg-brand/55" />
              <span className="h-1.5 w-3/5 rounded-xs bg-foreground/28" />
            </div>
          </div>
        </div>
      </div>
    );
  }
  if (preset === "mist-wash") {
    return (
      <div className="flex size-full flex-col justify-end px-4 pt-3.5" aria-hidden="true">
        <div className="flex h-full w-full flex-col gap-2 rounded-t-[9px] bg-card px-3.5 pt-3 shadow-card transition-transform duration-200 group-hover:-translate-y-0.5">
          <div className="flex items-center justify-between gap-2">
            <span className="h-2 w-1/2 rounded-xs bg-foreground/78" />
            <span className="h-1.5 w-7 rounded-full bg-brand/35" />
          </div>
          <div className="mt-0.5 flex flex-col gap-1.5 border-t border-border/65 pt-2">
            <div className="flex items-center gap-2">
              <span className="size-2.5 shrink-0 rounded-full bg-brand/75" />
              <span className="h-1.5 w-3/4 rounded-xs bg-foreground/22" />
            </div>
            <div className="flex items-center gap-2">
              <span className="size-2.5 shrink-0 rounded-full border border-border-strong" />
              <span className="h-1.5 w-2/3 rounded-xs bg-foreground/26" />
            </div>
          </div>
        </div>
      </div>
    );
  }
  if (preset === "warm-topography") {
    return (
      <div className="flex size-full flex-col justify-end px-4 pt-3.5" aria-hidden="true">
        <div className="flex h-full w-full flex-col gap-2 rounded-t-[9px] bg-card px-3.5 pt-3 shadow-card transition-transform duration-200 group-hover:-translate-y-0.5">
          <div className="flex items-center justify-between gap-2">
            <span className="h-2 w-7/12 rounded-xs bg-foreground/78" />
            <span className="h-1.5 w-7 rounded-full bg-warning/55" />
          </div>
          <div className="mt-0.5 grid grid-cols-2 gap-1.5 border-t border-border/65 pt-2">
            <div className="flex flex-col gap-1 rounded-[5px] bg-surface-subtle/85 p-1.5">
              <span className="h-1 w-8 rounded-xs bg-muted-foreground/45" />
              <span className="h-1.5 w-12 rounded-xs bg-foreground/35" />
            </div>
            <div className="flex flex-col gap-1 rounded-[5px] bg-surface-subtle/85 p-1.5">
              <span className="h-1 w-7 rounded-xs bg-muted-foreground/45" />
              <span className="h-1.5 w-10 rounded-xs bg-warning/65" />
            </div>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="flex size-full flex-col justify-end px-4 pt-3.5" aria-hidden="true">
      <div className="flex h-full w-full flex-col gap-2 rounded-t-[9px] bg-card px-3.5 pt-3 shadow-card transition-transform duration-200 group-hover:-translate-y-0.5">
        <span className="h-2 w-1/2 rounded-xs bg-foreground/78" />
        <div className="flex items-stretch gap-2 pt-0.5">
          <span className="w-[2px] shrink-0 rounded-full bg-border-strong" />
          <div className="flex flex-1 flex-col gap-1.5 py-0.5">
            <span className="h-1.5 w-5/6 rounded-xs bg-foreground/26" />
            <span className="h-1.5 w-3/5 rounded-xs bg-foreground/20" />
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Route A sculpted solid paper / document preview card (A3 / C1 / B6).
 * Pure frameless solid #FFFFFF / #14171D card surface with diffuse shadow and optional
 * built-in watercolor / geometric atmospheric cover header (zero 3px colored outer borders).
 */
export function ContentCard({
  tone = "mist",
  cover,
  coverImageSrc,
  coverHeightClassName = "h-24",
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
  const resolvedPreset: ContentCardCoverPreset | null =
    cover === undefined
      ? TONE_TO_COVER_PRESET[tone]
      : isCoverPreset(cover)
        ? cover
        : null;

  const hasCover =
    Boolean(coverImageSrc) ||
    (cover !== undefined && cover !== null && cover !== "none") ||
    (resolvedPreset !== null && resolvedPreset !== "none");

  return (
    <button
      type={type}
      data-slot="content-card"
      data-tone={tone}
      data-cover={resolvedPreset ?? (coverImageSrc ? "image" : "custom")}
      className={cn(
        "group relative flex w-full cursor-pointer flex-col overflow-hidden rounded-[14px] bg-card p-0 text-left text-card-foreground shadow-card transition-[transform,box-shadow] duration-200 hover:-translate-y-0.5 hover:shadow-card-lifted active:translate-y-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
      {...props}
    >
      {hasCover ? (
        <div
          data-slot="content-card-cover"
          className={cn(
            "relative w-full shrink-0 overflow-hidden border-b border-border/75",
            coverHeightClassName,
            resolvedPreset && resolvedPreset !== "none" ? COVER_PRESET_BG_CLASS[resolvedPreset] : "bg-surface-subtle",
          )}
        >
          {coverImageSrc ? (
            <img
              src={coverImageSrc}
              alt=""
              aria-hidden="true"
              className="size-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
            />
          ) : resolvedPreset && resolvedPreset !== "none" ? (
            <ContentCardMiniaturePaperWell preset={resolvedPreset} />
          ) : (
            cover
          )}
        </div>
      ) : null}

      <div className="flex flex-1 flex-col overflow-hidden bg-card">
        <div className="flex flex-col gap-1 px-4 pt-3.5 pb-2.5">
          <div className="flex items-start justify-between gap-2">
            <span className="line-clamp-2 text-[15px] font-semibold leading-snug tracking-[-0.012em] text-foreground">
              {title}
            </span>
            {badge ? (
              <span className="shrink-0">{badge}</span>
            ) : icon ? (
              <span className="mt-0.5 inline-flex shrink-0 text-muted-foreground transition-colors group-hover:text-foreground">
                {icon}
              </span>
            ) : null}
          </div>
          {meta ? (
            <span className="truncate text-xs leading-tight text-muted-foreground">
              {meta}
            </span>
          ) : null}
        </div>

        {preview ? (
          <div className="relative flex-1 overflow-hidden px-4 pt-1 pb-3.5 text-[12.5px] leading-[1.62] text-muted-foreground">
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
          <div className="mt-auto flex items-center justify-between gap-2 border-t border-border/55 bg-card-footer/85 px-4 py-2.5 text-xs text-muted-foreground">
            {footer}
          </div>
        ) : null}
      </div>
    </button>
  );
}

export { CardPanel as CardContent };
