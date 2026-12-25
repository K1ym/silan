import type { ButtonHTMLAttributes, ReactNode, Ref } from "react";
import { useState } from "react";
import { Badge, Icon } from "../../components/index.ts";
import { cx } from "../../foundation/index.ts";
import { AiSourceIcon, type AiSourceIconSpec, resolveAiSourceIconState } from "../SourceIcon/AiSourceIcon.tsx";
import styles from "./ArtifactRefCard.module.css";

export type ArtifactRefCardVariant = "compact" | "preview";
export type ArtifactRefKind = "note" | "file" | "batch" | "canvas" | "surface";

export interface ArtifactRefCardProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "onClick"> {
  ref?: Ref<HTMLButtonElement>;
  /** Locked #A4 = A: defaults to "compact" (~46px) for receipts/reports; "preview" for standalone tools. */
  variant?: ArtifactRefCardVariant;
  kind: ArtifactRefKind;
  /** Optional data-driven source/file icon; silently hidden with zero empty slot when absent or errored. */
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

/**
 * Cold-mineral Craft 3.7.4 ArtifactRefCard (receipts-approval-live.md §4.1, locked #A4 = A).
 * - Zero warm paper tint; crisp pure white / dark elevated mineral surface.
 * - Zero empty thumb box when sourceIcon is missing or fails to load.
 */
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
        className={cx(styles.compact, !showThumb && styles.compactNoThumb, className)}
        onClick={onOpen}
        {...rest}
      >
        {showThumb ? (
          <span className={styles.thumb} data-artifact-thumb="">
            {thumbnailSlot ?? (
              <AiSourceIcon spec={sourceIcon} size={16} onLoadError={handleIconError} />
            )}
          </span>
        ) : null}

        <span className={styles.mid}>
          <span className={styles.title} style={{ display: "block" }}>
            {title}
          </span>
          <span className={styles.meta} style={{ display: "block" }}>
            {metaLabel}
          </span>
        </span>

        <span className={styles.compactChevron}>
          {openLabel ? <span className={styles.compactOpenLabel}>{openLabel}</span> : null}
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
      className={cx(styles.preview, className)}
      onClick={onOpen}
      {...rest}
    >
      <span className={styles.previewHead}>
        <span className={styles.previewKindWrap}>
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

      <span className={styles.previewTitle}>{title}</span>

      {excerpt ? <span className={styles.previewExcerpt}>{excerpt}</span> : null}

      <span className={styles.previewFoot}>
        <span>{updatedLabel ?? metaLabel}</span>
        <span className={styles.openLink}>
          <span>{resolvedPreviewOpenLabel}</span>
          <Icon name="chevron-right" size="xs" />
        </span>
      </span>
    </button>
  );
}
