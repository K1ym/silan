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
        viewBox="0 0 360 132"
        preserveAspectRatio="xMidYMid slice"
        className="size-full text-success-foreground/34 dark:text-success-foreground/42"
        aria-hidden="true"
      >
        <defs>
          <radialGradient id="silan-sage-a" cx="44%" cy="42%" r="44%">
            <stop offset="0%" stopColor="currentColor" stopOpacity="0.62" />
            <stop offset="56%" stopColor="currentColor" stopOpacity="0.24" />
            <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
          </radialGradient>
          <radialGradient id="silan-sage-b" cx="68%" cy="32%" r="36%">
            <stop offset="0%" stopColor="currentColor" stopOpacity="0.52" />
            <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
          </radialGradient>
        </defs>
        <ellipse cx="162" cy="54" rx="118" ry="52" fill="url(#silan-sage-a)" />
        <ellipse cx="238" cy="40" rx="88" ry="44" fill="url(#silan-sage-b)" />
        <path
          d="M116 14 C119 42, 114 78, 118 118 M234 10 C231 46, 236 82, 232 122"
          fill="none"
          stroke="currentColor"
          strokeWidth="0.9"
          opacity="0.32"
        />
        <path
          d="M92 78 C134 54, 184 68, 256 38 M124 94 C168 74, 212 84, 274 62"
          fill="none"
          stroke="currentColor"
          strokeWidth="0.85"
          opacity="0.38"
        />
      </svg>
    );
  }
  if (preset === "mist-wash") {
    return (
      <svg
        viewBox="0 0 360 132"
        preserveAspectRatio="xMidYMid slice"
        className="size-full text-brand/28 dark:text-brand/38"
        aria-hidden="true"
      >
        <defs>
          <radialGradient id="silan-mist-a" cx="52%" cy="30%" r="54%">
            <stop offset="0%" stopColor="currentColor" stopOpacity="0.58" />
            <stop offset="62%" stopColor="currentColor" stopOpacity="0.20" />
            <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
          </radialGradient>
          <radialGradient id="silan-mist-b" cx="32%" cy="62%" r="42%">
            <stop offset="0%" stopColor="currentColor" stopOpacity="0.38" />
            <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
          </radialGradient>
        </defs>
        <rect x="64" y="0" width="232" height="132" fill="url(#silan-mist-a)" />
        <ellipse cx="132" cy="76" rx="112" ry="36" fill="url(#silan-mist-b)" />
        <path
          d="M42 74 C108 62, 168 78, 246 66 C284 60, 314 66, 344 62"
          fill="none"
          stroke="currentColor"
          strokeWidth="0.9"
          opacity="0.42"
        />
        <path
          d="M68 92 C128 84, 196 96, 288 86"
          fill="none"
          stroke="currentColor"
          strokeWidth="0.75"
          opacity="0.28"
        />
      </svg>
    );
  }
  if (preset === "warm-topography") {
    return (
      <svg
        viewBox="0 0 360 132"
        preserveAspectRatio="xMidYMid slice"
        className="size-full text-warning-foreground/26 dark:text-warning-foreground/34"
        aria-hidden="true"
      >
        <defs>
          <radialGradient id="silan-topo-glow" cx="56%" cy="46%" r="52%">
            <stop offset="0%" stopColor="currentColor" stopOpacity="0.34" />
            <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
          </radialGradient>
        </defs>
        <ellipse cx="198" cy="58" rx="146" ry="58" fill="url(#silan-topo-glow)" />
        <path
          d="M-12 108 C48 62, 118 96, 178 58 C236 22, 292 52, 372 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="0.95"
          opacity="0.52"
        />
        <path
          d="M-12 86 C56 40, 126 74, 188 38 C244 6, 298 34, 372 10"
          fill="none"
          stroke="currentColor"
          strokeWidth="0.85"
          opacity="0.40"
        />
        <path
          d="M-12 124 C44 82, 112 114, 174 78 C232 44, 288 72, 372 44"
          fill="none"
          stroke="currentColor"
          strokeWidth="0.85"
          opacity="0.38"
        />
        <ellipse
          cx="212"
          cy="52"
          rx="44"
          ry="20"
          transform="rotate(-14 212 52)"
          fill="none"
          stroke="currentColor"
          strokeWidth="0.8"
          opacity="0.34"
        />
        <ellipse
          cx="212"
          cy="52"
          rx="22"
          ry="9"
          transform="rotate(-14 212 52)"
          fill="none"
          stroke="currentColor"
          strokeWidth="0.75"
          opacity="0.28"
        />
      </svg>
    );
  }
  return (
    <svg
      viewBox="0 0 360 132"
      preserveAspectRatio="xMidYMid slice"
      className="size-full text-foreground/26 dark:text-foreground/34"
      aria-hidden="true"
    >
      <defs>
        <radialGradient id="silan-botanical-glow" cx="54%" cy="44%" r="48%">
          <stop offset="0%" stopColor="currentColor" stopOpacity="0.24" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
        </radialGradient>
      </defs>
      <ellipse cx="192" cy="56" rx="132" ry="52" fill="url(#silan-botanical-glow)" />
      {/* Delicate hand-drawn botanical stem, leaves & buds (Stitch 03 craft) */}
      <path
        d="M78 108 C126 84, 178 58, 266 26"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.05"
        strokeLinecap="round"
        opacity="0.56"
      />
      <path
        d="M142 76 C136 58, 146 44, 162 40 C158 56, 150 68, 142 76 Z"
        fill="currentColor"
        opacity="0.16"
        stroke="currentColor"
        strokeWidth="0.85"
      />
      <path
        d="M186 56 C198 62, 214 58, 224 46 C208 44, 194 48, 186 56 Z"
        fill="currentColor"
        opacity="0.15"
        stroke="currentColor"
        strokeWidth="0.85"
      />
      <path
        d="M214 44 C210 30, 220 20, 234 18 C230 30, 222 38, 214 44 Z"
        fill="currentColor"
        opacity="0.15"
        stroke="currentColor"
        strokeWidth="0.85"
      />
      <circle cx="168" cy="64" r="2.6" fill="currentColor" opacity="0.45" />
      <circle cx="175" cy="60" r="2.1" fill="currentColor" opacity="0.36" />
      <circle cx="242" cy="34" r="2.4" fill="currentColor" opacity="0.42" />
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
        "group relative flex w-full cursor-pointer flex-col overflow-hidden rounded-2xl bg-card p-0 text-left text-card-foreground shadow-card transition-[transform,box-shadow] duration-200 hover:-translate-y-0.5 hover:shadow-card-lifted active:translate-y-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
      {...props}
    >
      {hasCover ? (
        <div
          data-slot="content-card-cover"
          className={cn(
            "relative w-full shrink-0 overflow-hidden",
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
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-6 bg-gradient-to-t from-card via-card/35 to-transparent"
          />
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
