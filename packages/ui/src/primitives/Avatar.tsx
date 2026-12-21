import { Children, type ReactNode } from "react";
import { Avatar as BaseAvatar } from "@base-ui/react/avatar";
import { cn } from "../lib/cn";

export type AvatarSize = "xs" | "sm" | "md" | "lg";
export type AvatarTone = "neutral" | "accent";

export type AvatarProps = {
  src?: string;
  alt?: string;
  name?: string;
  fallback?: ReactNode;
  size?: AvatarSize;
  tone?: AvatarTone;
  className?: string;
};

export type AvatarGroupProps = {
  items?: readonly AvatarProps[];
  children?: ReactNode;
  max?: number;
  size?: AvatarSize;
  className?: string;
};

const SIZE_CLASS: Record<AvatarSize, string> = {
  xs: "size-5 text-micro",
  sm: "size-7 text-meta",
  md: "size-9 text-ui",
  lg: "size-11 text-base",
};

const TONE_CLASS: Record<AvatarTone, string> = {
  neutral: "border-line bg-inset text-ink-2",
  accent: "border-line-accent bg-accent-tint text-accent-ink",
};

const GROUP_OVERLAP_CLASS: Record<AvatarSize, string> = {
  xs: "-space-x-1.5",
  sm: "-space-x-2",
  md: "-space-x-2.5",
  lg: "-space-x-3",
};

const CJK_CHAR_RX = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;

function deriveMonogram(source?: string): string {
  const trimmed = source?.trim();
  if (!trimmed) return "?";
  const parts = trimmed.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    const first = Array.from(parts[0]!)[0] ?? "";
    const last = Array.from(parts[parts.length - 1]!)[0] ?? "";
    return `${first}${last}`.toUpperCase();
  }
  const chars = Array.from(parts[0]!);
  if (chars.length === 0) return "?";
  if (CJK_CHAR_RX.test(chars[0]!)) {
    return chars[0]!;
  }
  return chars.slice(0, 2).join("").toUpperCase();
}

/**
 * Headless `@base-ui/react/avatar` primitive with porcelain hairline framing
 * and 1–2 character monogram fallback.
 */
export function Avatar({
  src,
  alt,
  name,
  fallback,
  size = "md",
  tone = "neutral",
  className,
}: AvatarProps) {
  const accessibleName = alt ?? name;
  const fallbackContent = fallback ?? deriveMonogram(name ?? alt);

  return (
    <BaseAvatar.Root
      role={!src && accessibleName ? "img" : undefined}
      aria-label={!src ? accessibleName : undefined}
      data-silan-control="avatar"
      data-size={size}
      className={cn(
        "inline-flex shrink-0 select-none items-center justify-center overflow-hidden rounded-full border font-medium leading-none",
        SIZE_CLASS[size],
        TONE_CLASS[tone],
        className,
      )}
    >
      {src ? (
        <BaseAvatar.Image
          src={src}
          alt={accessibleName ?? ""}
          className="size-full object-cover"
        />
      ) : null}
      <BaseAvatar.Fallback className="inline-flex size-full items-center justify-center leading-none">
        {fallbackContent}
      </BaseAvatar.Fallback>
    </BaseAvatar.Root>
  );
}

/**
 * Overlapping avatar stack with crisp `ring-2 ring-page` porcelain cutout borders
 * and optional `+N` overflow counter.
 */
export function AvatarGroup({
  items,
  children,
  max,
  size = "md",
  className,
}: AvatarGroupProps) {
  const limit = max !== undefined && Number.isFinite(max) ? Math.max(0, Math.floor(max)) : undefined;

  if (items !== undefined) {
    const visible = limit !== undefined ? items.slice(0, limit) : items;
    const overflow = limit !== undefined ? Math.max(0, items.length - limit) : 0;

    return (
      <div
        data-silan-control="avatar-group"
        className={cn("inline-flex items-center", GROUP_OVERLAP_CLASS[size], className)}
      >
        {visible.map((item, idx) => (
          <Avatar
            key={`${item.name ?? item.alt ?? item.src ?? "avatar"}-${idx}`}
            {...item}
            size={item.size ?? size}
            className={cn("ring-2 ring-page", item.className)}
          />
        ))}
        {overflow > 0 && (
          <span
            aria-label={`+${overflow}`}
            className={cn(
              "inline-flex shrink-0 select-none items-center justify-center rounded-full border border-line bg-canvas font-mono font-normal leading-none text-ink-3 tabular-nums ring-2 ring-page",
              SIZE_CLASS[size],
            )}
          >
            +{overflow}
          </span>
        )}
      </div>
    );
  }

  const childArray = Children.toArray(children);
  const visibleChildren = limit !== undefined ? childArray.slice(0, limit) : childArray;
  const overflow = limit !== undefined ? Math.max(0, childArray.length - limit) : 0;

  return (
    <div
      data-silan-control="avatar-group"
      className={cn("inline-flex items-center", GROUP_OVERLAP_CLASS[size], className)}
    >
      {visibleChildren.map((child, idx) => (
        <span key={idx} className="inline-flex rounded-full ring-2 ring-page">
          {child}
        </span>
      ))}
      {overflow > 0 && (
        <span
          aria-label={`+${overflow}`}
          className={cn(
            "inline-flex shrink-0 select-none items-center justify-center rounded-full border border-line bg-canvas font-mono font-normal leading-none text-ink-3 tabular-nums ring-2 ring-page",
            SIZE_CLASS[size],
          )}
        >
          +{overflow}
        </span>
      )}
    </div>
  );
}
