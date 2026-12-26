import type { ButtonHTMLAttributes, ReactNode, Ref } from "react";
import { useState } from "react";
import { Badge, Icon } from "../../components/index.ts";
import { cn } from "../../lib/utils.ts";
import { AiSourceIcon, type AiSourceIconSpec, resolveAiSourceIconState } from "../SourceIcon/AiSourceIcon.tsx";

export type ArtifactRefCardVariant = "compact" | "preview";
export type ArtifactRefKind = "note" | "file" | "batch" | "canvas" | "surface";

export interface ArtifactRefCardProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "onClick"> {
  ref?: Ref<HTMLButtonElement>;
  variant?: ArtifactRefCardVariant;
  kind: ArtifactRefKind;
  sourceIcon?: AiSourceIconSpec | null;
  title: string;
  metaLabel: string;
  kindLabel?: string;
  badgeLabel?: string;
  excerpt?: string;
  updatedLabel?: string;
  offlineAvailable?: boolean;
  thumbnailSlot?: ReactNode;
  openLabel?: string;
  onOpen: () => void;
}

const DEFAULT_KIND_LABEL: Readonly<Record<ArtifactRefKind, string>> = {
  note: "动态笔记",
  file: "本地文件",
  batch: "批量修改",
  canvas: "协作画布",
  surface: "可运行成果",
};

export function ArtifactRefCard({
  ref,
  variant = "compact",
  kind,
  sourceIcon,
  title,
  metaLabel,
  kindLabel,
  badgeLabel,
  excerpt,
  updatedLabel,
  offlineAvailable = false,
  thumbnailSlot,
  openLabel,
  onOpen,
  className,
  ...rest
}: ArtifactRefCardProps) {
  const { node: iconNode, url: iconUrl } = resolveAiSourceIconState(sourceIcon);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const hasVisibleSourceIcon = iconNode !== null || (iconUrl !== null && failedUrl !== iconUrl);

  const handleIconError = () => {
    if (iconUrl) setFailedUrl(iconUrl);
  };

  if (variant === "compact") {
    const showThumb = Boolean(thumbnailSlot) || hasVisibleSourceIcon;
    return (
      <button
        ref={ref}
        type="button"
        data-artifact-ref-card=""
        data-variant="compact"
        data-kind={kind}
        data-has-thumb={showThumb ? "true" : "false"}
        className={cn(
          "group flex w-full cursor-pointer items-center gap-3 rounded-xl border border-border bg-card px-3.5 py-2.5 text-left text-card-foreground shadow-xs/5 transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          className,
        )}
        onClick={onOpen}
        {...rest}
      >
        {showThumb ? (
          <span
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"
            data-artifact-thumb=""
          >
            {thumbnailSlot ?? (
              <AiSourceIcon spec={sourceIcon} size={16} onLoadError={handleIconError} />
            )}
          </span>
        ) : null}

        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-foreground">{title}</span>
          <span className="block truncate text-xs text-muted-foreground">{metaLabel}</span>
        </span>

        <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-muted-foreground transition-colors group-hover:text-foreground">
          {openLabel ? <span>{openLabel}</span> : null}
          <Icon name="chevron-right" size="xs" />
        </span>
      </button>
    );
  }

  const resolvedKindLabel = kindLabel ?? DEFAULT_KIND_LABEL[kind];
  const rightMeta = badgeLabel ?? (offlineAvailable ? "离线可用" : undefined);
  const resolvedPreviewOpenLabel = openLabel ?? "打开原件";

  return (
    <button
      ref={ref}
      type="button"
      data-artifact-ref-card=""
      data-variant="preview"
      data-kind={kind}
      className={cn(
        "group flex w-full cursor-pointer flex-col gap-2 rounded-2xl border border-border bg-card p-4 text-left text-card-foreground shadow-xs/5 transition-colors hover:bg-accent/45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
      onClick={onOpen}
      {...rest}
    >
      <span className="flex w-full items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5 font-medium">
          {hasVisibleSourceIcon ? (
            <AiSourceIcon spec={sourceIcon} size={15} onLoadError={handleIconError} />
          ) : null}
          <span>{resolvedKindLabel}</span>
        </span>
        {rightMeta ? (
          <Badge variant="plain" tone="neutral" size="sm">
            {rightMeta}
          </Badge>
        ) : null}
      </span>

      <span className="text-[15px] font-semibold leading-snug text-foreground">{title}</span>

      {excerpt ? <span className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">{excerpt}</span> : null}

      <span className="mt-1 flex w-full items-center justify-between gap-2 border-t border-border pt-2.5 text-xs text-muted-foreground">
        <span>{updatedLabel ?? metaLabel}</span>
        <span className="inline-flex items-center gap-1 font-medium text-brand-text">
          <span>{resolvedPreviewOpenLabel}</span>
          <Icon name="chevron-right" size="xs" />
        </span>
      </span>
    </button>
  );
}
