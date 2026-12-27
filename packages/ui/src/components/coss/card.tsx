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

function ContentCardAtmosphericArtwork({
  preset,
}: {
  preset: Exclude<ContentCardCoverPreset, "none">;
}) {
  if (preset === "sage-wash") {
    return (
      <svg
        viewBox="0 0 320 120"
        preserveAspectRatio="none"
        className="size-full text-success-foreground/22 dark:text-success-foreground/28"
        aria-hidden="true"
      >
        <circle cx="256" cy="34" r="26" fill="currentColor" opacity="0.35" />
        <path
          d="M0 84 C64 56, 128 68, 196 52 C248 40, 286 54, 320 46 L320 120 L0 120 Z"
          fill="currentColor"
          opacity="0.45"
        />
        <path
          d="M0 98 C82 78, 152 96, 232 74 C274 63, 300 72, 320 68 L320 120 L0 120 Z"
          fill="currentColor"
          opacity="0.65"
        />
      </svg>
    );
  }
  if (preset === "mist-wash") {
    return (
      <svg
        viewBox="0 0 320 120"
        preserveAspectRatio="none"
        className="size-full text-brand/20 dark:text-brand/30"
        aria-hidden="true"
      >
        <ellipse cx="92" cy="38" rx="64" ry="26" fill="currentColor" opacity="0.32" />
        <path
          d="M0 72 Q84 48 168 68 T320 58 L320 120 L0 120 Z"
          fill="currentColor"
          opacity="0.42"
        />
        <path
          d="M0 92 Q96 74 192 88 T320 80 L320 120 L0 120 Z"
          fill="currentColor"
          opacity="0.58"
        />
      </svg>
    );
  }
  if (preset === "warm-topography") {
    return (
      <svg
        viewBox="0 0 320 120"
        preserveAspectRatio="none"
        className="size-full text-warning-foreground/24 dark:text-warning-foreground/30"
        aria-hidden="true"
      >
        <path
          d="M-10 96 C60 44, 150 108, 230 56 C270 30, 302 44, 330 34"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          opacity="0.65"
        />
        <path
          d="M-10 74 C72 26, 164 88, 244 38 C280 16, 306 28, 330 18"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.25"
          opacity="0.48"
        />
        <path
          d="M-10 114 C56 68, 146 122, 224 76 C268 50, 300 62, 330 52"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.25"
          opacity="0.52"
        />
        <circle cx="246" cy="44" r="18" fill="currentColor" opacity="0.22" />
      </svg>
    );
  }
  return (
    <svg
      viewBox="0 0 320 120"
      preserveAspectRatio="none"
      className="size-full text-foreground/14 dark:text-brand/26"
      aria-hidden="true"
    >
      <circle cx="236" cy="34" r="16" fill="currentColor" opacity="0.38" />
      <path d="M0 96 L78 52 L146 86 L224 44 L320 88 L320 120 L0 120 Z" fill="currentColor" opacity="0.38" />
      <path d="M0 104 L112 68 L194 98 L268 64 L320 94 L320 120 L0 120 Z" fill="currentColor" opacity="0.56" />
    </svg>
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
        "group relative flex w-full cursor-pointer flex-col overflow-hidden rounded-2xl border border-border bg-card p-0 text-left text-card-foreground shadow-card transition-[transform,box-shadow,border-color] duration-200 hover:-translate-y-0.5 hover:border-border-strong hover:shadow-card-lifted active:translate-y-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
      {...props}
    >
      {hasCover ? (
        <div
          data-slot="content-card-cover"
          className={cn(
            "relative w-full shrink-0 overflow-hidden border-b border-border/55",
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
            <ContentCardAtmosphericArtwork preset={resolvedPreset} />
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
