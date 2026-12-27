import type { HTMLAttributes, ReactNode, Ref } from "react";
import { useEffect, useState } from "react";
import { cx } from "../../foundation/index.ts";
import styles from "./AiSourceIcon.module.css";

export type AiSourceIconKind = "provider" | "file_type";
export type AiSourceIconSize = 14 | 15 | 16;

/**
 * Pure data-driven source/file-type icon payload supplied by connector/MCP metadata
 * or local daemon cache. Zero hardcoded service maps, zero component-level network I/O.
 */
export interface AiSourceIconSpec {
  readonly kind?: AiSourceIconKind;
  readonly label?: string;
  readonly iconNode?: ReactNode;
  readonly cachedAssetUrl?: string;
}

export interface AiSourceIconProps extends Omit<HTMLAttributes<HTMLSpanElement>, "children"> {
  ref?: Ref<HTMLSpanElement>;
  /** Structured source icon specification from upper layers. */
  spec?: AiSourceIconSpec | null;
  /** Direct cached image URL shorthand (takes precedence over spec.cachedAssetUrl). */
  src?: string;
  /** Accessible alternative text (takes precedence over spec.label). */
  alt?: string;
  /** Direct lightweight SVG/element node shorthand (takes precedence over spec.iconNode). */
  iconNode?: ReactNode;
  /** Restrained optical slot size: 14px (nested chip), 15px (preview header), 16px (default). */
  size?: AiSourceIconSize;
  /** Mark decorative when adjacent label already names the source. Defaults to true. */
  decorative?: boolean;
  /** Optional hook notified when image loading fails and the icon silently hides. */
  onLoadError?: () => void;
  /** Optional hook notified whenever visible presence changes (true = rendered, false = silent null). */
  onPresenceChange?: (visible: boolean) => void;
}

const SIZE_CLASS: Readonly<Record<AiSourceIconSize, string>> = {
  14: styles.sz14,
  15: styles.sz15,
  16: styles.sz16,
};

function hasRenderableNode(node: ReactNode): boolean {
  if (node === null || node === undefined || typeof node === "boolean") return false;
  if (typeof node === "string") return node.trim().length > 0;
  return true;
}

export function resolveAiSourceIconState(
  spec?: AiSourceIconSpec | null,
  src?: string,
  iconNode?: ReactNode,
): { node: ReactNode | null; url: string | null; label: string } {
  const resolvedNode = hasRenderableNode(iconNode)
    ? iconNode
    : hasRenderableNode(spec?.iconNode)
      ? spec!.iconNode
      : null;
  const rawUrl = typeof src === "string" ? src.trim() : typeof spec?.cachedAssetUrl === "string" ? spec.cachedAssetUrl.trim() : "";
  const url = rawUrl.length > 0 ? rawUrl : null;
  const label = spec?.label ?? "";
  return { node: resolvedNode, url, label };
}

/**
 * Data-driven 14–16px source icon slot (DESIGN.md & docs/design/DESIGN_SYSTEM.md).
 * - Zero hardcoded external provider maps and zero network fetching.
 * - Missing payload or `<img onError>` returns `null` silently with zero placeholder or empty gap.
 */
export function AiSourceIcon({
  ref,
  spec,
  src,
  alt,
  iconNode,
  size = 16,
  decorative = true,
  onLoadError,
  onPresenceChange,
  className,
  ...rest
}: AiSourceIconProps) {
  const { node, url, label } = resolveAiSourceIconState(spec, src, iconNode);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);

  useEffect(() => {
    setFailedUrl((prev) => (prev && prev !== url ? null : prev));
  }, [url]);

  const showNode = node !== null;
  const showImage = !showNode && url !== null && failedUrl !== url;
  const isVisible = showNode || showImage;

  useEffect(() => {
    onPresenceChange?.(isVisible);
  }, [isVisible, onPresenceChange]);

  if (!isVisible) return null;

  const resolvedAlt = alt ?? label;
  const a11yProps = decorative
    ? { "aria-hidden": true as const }
    : resolvedAlt
      ? { role: "img" as const, "aria-label": resolvedAlt }
      : { "aria-hidden": true as const };

  return (
    <span
      ref={ref}
      data-ai-source-icon=""
      data-source-kind={spec?.kind}
      data-size={size}
      className={cx(styles.slot, SIZE_CLASS[size], className)}
      {...(showNode ? a11yProps : {})}
      {...rest}
    >
      {showNode ? (
        <span className={styles.nodeWrap} aria-hidden="true">
          {node}
        </span>
      ) : (
        <img
          src={url!}
          alt={decorative ? "" : resolvedAlt}
          aria-hidden={decorative || undefined}
          width={size}
          height={size}
          draggable={false}
          decoding="async"
          className={styles.img}
          onLoad={() => {
            setFailedUrl(null);
          }}
          onError={() => {
            setFailedUrl(url);
            onLoadError?.();
          }}
        />
      )}
    </span>
  );
}
