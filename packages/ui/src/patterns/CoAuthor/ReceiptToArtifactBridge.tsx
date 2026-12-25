import type { HTMLAttributes, ReactNode, Ref } from "react";
import {
  ArtifactRefCard,
  type AiSourceIconSpec,
  type ArtifactRefKind,
} from "../../ai/index.ts";
import { Icon } from "../../components/index.ts";
import { cx } from "../../foundation/index.ts";
import styles from "./CoAuthor.module.css";

export interface ReceiptToArtifactBridgeTarget {
  readonly kind: ArtifactRefKind;
  readonly id: string;
  readonly title: string;
  readonly revision?: number;
  readonly metaLabel?: string;
  /** Optional data-driven source icon; silently returns null when missing or failed. */
  readonly sourceIcon?: AiSourceIconSpec | null;
}

export interface ReceiptToArtifactBridgeProps extends HTMLAttributes<HTMLElement> {
  ref?: Ref<HTMLElement>;
  /** Composes ai/HonestReceipt separating committed action truth from remaining/deferred work. */
  receiptSlot: ReactNode;
  targetArtifact: ReceiptToArtifactBridgeTarget;
  isTargetCurrentlyOpen?: boolean;
  bridgeHint?: string;
  openLabel?: string;
  openedLabel?: string;
  onOpenTarget: (artifactId: string) => void;
}

const DEFAULT_KIND_META: Readonly<Record<ArtifactRefKind, string>> = {
  note: "动态笔记",
  file: "本地文件",
  batch: "批量修改",
  canvas: "协作画布",
  surface: "可运行成果",
};

/**
 * Pattern 1A: Honest two-line receipt bridged directly to the live co-authored artifact
 * (docs/design/patterns/coauthor-delegation.md §1, C-2 TwoLineReceipt + C-4 S2TouchedNoteRef).
 * - Pure props + slot composition (zero router/store/network IO).
 * - Missing/failed source icons vanish silently via ArtifactRefCard + AiSourceIcon.
 */
export function ReceiptToArtifactBridge({
  ref,
  receiptSlot,
  targetArtifact,
  isTargetCurrentlyOpen = false,
  bridgeHint = "直达同一份原件 · 自动同步最新版本",
  openLabel = "打开原件",
  openedLabel = "正在查看原件",
  onOpenTarget,
  className,
  ...rest
}: ReceiptToArtifactBridgeProps) {
  const defaultMeta =
    targetArtifact.revision !== undefined
      ? `${DEFAULT_KIND_META[targetArtifact.kind]} · 第 ${targetArtifact.revision} 版`
      : DEFAULT_KIND_META[targetArtifact.kind];

  return (
    <section
      ref={ref}
      aria-label={rest["aria-label"] ?? `回执与原件交接：${targetArtifact.title}`}
      data-receipt-artifact-bridge=""
      data-target-id={targetArtifact.id}
      data-target-open={isTargetCurrentlyOpen ? "true" : "false"}
      className={cx(styles.bridgeRoot, className)}
      {...rest}
    >
      {receiptSlot}

      <div className={styles.bridgeConnector} aria-hidden="true">
        <span className={styles.bridgeLine} />
        <span className={styles.bridgeHint}>
          <Icon name="arrow-down" size="xs" />
          <span>{bridgeHint}</span>
        </span>
        <span className={styles.bridgeLine} />
      </div>

      <ArtifactRefCard
        variant="compact"
        kind={targetArtifact.kind}
        title={targetArtifact.title}
        metaLabel={targetArtifact.metaLabel ?? defaultMeta}
        sourceIcon={targetArtifact.sourceIcon}
        openLabel={isTargetCurrentlyOpen ? openedLabel : openLabel}
        className={isTargetCurrentlyOpen ? styles.bridgeTargetOpen : undefined}
        onOpen={() => onOpenTarget(targetArtifact.id)}
      />
    </section>
  );
}
