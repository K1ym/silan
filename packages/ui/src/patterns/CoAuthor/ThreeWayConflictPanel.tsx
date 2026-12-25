import type { HTMLAttributes, ReactNode, Ref } from "react";
import { useEffect, useRef, useState } from "react";
import { Badge, Button, Icon } from "../../components/index.ts";
import { cx } from "../../foundation/index.ts";
import styles from "./CoAuthor.module.css";

export type ThreeWayConflictKind =
  | "modified"
  | "deleted"
  | "added"
  | "human_protected"
  | "revision_stale";

export type ThreeWayConflictResolutionState =
  | "unresolved"
  | "kept_human"
  | "accepted_agent"
  | "merged_manually";

export interface ThreeWayConflictBlockItem {
  readonly blockId: string;
  readonly conflictKind: ThreeWayConflictKind;
  readonly humanVersion: {
    readonly text: string;
    readonly savedAtLabel: string;
    readonly highlightRange?: readonly [number, number];
  };
  readonly agentProposal: {
    readonly text: string;
    readonly baseRevision: number;
    readonly highlightRange?: readonly [number, number];
  };
  readonly resolutionState: ThreeWayConflictResolutionState;
}

export interface ThreeWayConflictPanelProps extends HTMLAttributes<HTMLElement> {
  ref?: Ref<HTMLElement>;
  /** Locked #P1 = A: inline embedded two-column diff panel (<600px auto-stacks vertically). */
  presentation?: "inline";
  baseRevision: number;
  currentRevision: number;
  preservedCleanBlockCount: number;
  adjacentSurfaceIntact: boolean;
  adjacentSurfaceLabel?: string;
  conflicts: readonly ThreeWayConflictBlockItem[];
  keepHumanLabel?: string;
  acceptAgentLabel?: string;
  manualMergeLabel?: string;
  /** Optional inline manual merge editor slot rendered directly below the conflicts. */
  manualMergeSlot?: ReactNode;
  onKeepHuman: (blockId: string) => void;
  onAcceptAgent: (blockId: string) => void;
  onOpenManualMerge: (blockId: string) => void;
}

function renderHighlightedText(
  text: string,
  highlightRange: readonly [number, number] | undefined,
  markClassName: string,
): ReactNode {
  if (!highlightRange) return text;
  const [rawStart, rawEnd] = highlightRange;
  const start = Math.max(0, Math.min(text.length, rawStart));
  const end = Math.max(start, Math.min(text.length, rawEnd));
  if (end <= start) return text;
  return (
    <>
      {text.slice(0, start)}
      <mark className={markClassName}>{text.slice(start, end)}</mark>
      {text.slice(end)}
    </>
  );
}

function resolutionLabel(state: ThreeWayConflictResolutionState): string {
  if (state === "kept_human") return "已保留你的版本，另一版保留在历史快照中。";
  if (state === "accepted_agent") return "已采纳 Silan 提议版本，你的原手改保留在历史快照中。";
  if (state === "merged_manually") return "已保存你手动合并的文字。";
  return "";
}

function resolutionAnnouncementPrefix(state: ThreeWayConflictResolutionState): string {
  if (state === "kept_human") return "已保留你的版本。";
  if (state === "accepted_agent") return "已采纳 Silan 提议版本。";
  if (state === "merged_manually") return "已手动合并两版文字。";
  return "";
}

/**
 * Pattern 1C: Inline embedded two-column 409 three-way conflict resolution panel
 * (docs/design/patterns/coauthor-delegation.md §1, locked #P1 = A, C-1 revision_conflict + C-4 NoteBlockConflictDiff).
 * - Inline only (drawer option B retired). Auto-stacks vertically below 600px.
 * - Multi-channel restrained diff highlights (soft tint + 1px bottom underline) accessible in grayscale/color-blind modes.
 * - Explicitly confirms zero degradation of clean paragraphs and adjacent surface blocks; never tells users to refresh.
 */
export function ThreeWayConflictPanel({
  ref,
  presentation = "inline",
  baseRevision,
  currentRevision,
  preservedCleanBlockCount,
  adjacentSurfaceIntact,
  adjacentSurfaceLabel = "相邻可运行模块",
  conflicts,
  keepHumanLabel = "保留我的版本",
  acceptAgentLabel = "采纳此版本",
  manualMergeLabel = "手动合并两版文字",
  manualMergeSlot,
  onKeepHuman,
  onAcceptAgent,
  onOpenManualMerge,
  className,
  ...rest
}: ThreeWayConflictPanelProps) {
  const unresolvedCount = conflicts.filter((c) => c.resolutionState === "unresolved").length;
  const resolvedCount = conflicts.length - unresolvedCount;
  const headingText =
    conflicts.length <= 1
      ? "这段文字有两处同时改动，已为你保留两个版本"
      : `有 ${conflicts.length} 处段落同时改动，已为你保留双方版本`;

  const resolvedRowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const firstActionRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const prevStatesRef = useRef<Map<string, ThreeWayConflictResolutionState> | null>(null);
  const [liveAnnouncement, setLiveAnnouncement] = useState("");

  useEffect(() => {
    const prev = prevStatesRef.current;
    const nextMap = new Map<string, ThreeWayConflictResolutionState>();
    for (const item of conflicts) {
      nextMap.set(item.blockId, item.resolutionState);
    }

    if (prev === null) {
      prevStatesRef.current = nextMap;
      return;
    }

    let newlyResolvedIndex = -1;
    let newlyResolvedItem: ThreeWayConflictBlockItem | null = null;
    for (let i = 0; i < conflicts.length; i += 1) {
      const item = conflicts[i]!;
      const prevState = prev.get(item.blockId);
      if (prevState === "unresolved" && item.resolutionState !== "unresolved") {
        newlyResolvedIndex = i;
        newlyResolvedItem = item;
        break;
      }
    }

    prevStatesRef.current = nextMap;

    if (!newlyResolvedItem) {
      if (resolvedCount === 0) {
        setLiveAnnouncement("");
      }
      return;
    }

    const nextUnresolved =
      conflicts.slice(newlyResolvedIndex + 1).find((c) => c.resolutionState === "unresolved") ??
      conflicts.slice(0, newlyResolvedIndex).find((c) => c.resolutionState === "unresolved");

    if (nextUnresolved) {
      firstActionRefs.current.get(nextUnresolved.blockId)?.focus();
    } else {
      resolvedRowRefs.current.get(newlyResolvedItem.blockId)?.focus();
    }

    const prefix = resolutionAnnouncementPrefix(newlyResolvedItem.resolutionState);
    setLiveAnnouncement(`${prefix}已解决 ${resolvedCount} 处冲突，剩余 ${unresolvedCount} 处。`);
  }, [conflicts, resolvedCount, unresolvedCount]);

  return (
    <section
      ref={ref}
      role="region"
      aria-label={rest["aria-label"] ?? "段落并发冲突对照"}
      data-three-way-conflict-panel=""
      data-presentation={presentation}
      data-base-revision={baseRevision}
      data-current-revision={currentRevision}
      data-unresolved-count={unresolvedCount}
      className={cx(styles.conflictCard, className)}
      {...rest}
    >
      <div className={styles.conflictHead}>
        <Badge
          variant="plain"
          tone={unresolvedCount > 0 ? "warning" : "success"}
          size="md"
          leading={<Icon name={unresolvedCount > 0 ? "git-compare" : "check-circle"} size="xs" />}
        >
          {unresolvedCount > 0 ? headingText : "全部并发冲突已处理完成"}
        </Badge>
        <Badge variant="outline" className={styles.tabular}>
          第 {currentRevision} 版 ↔ 提议版
        </Badge>
      </div>

      <div className={styles.conflictMetaRow}>
        <p className={styles.conflictSub}>
          其余 {preservedCleanBlockCount} 个无冲突段落
          {adjacentSurfaceIntact ? `及${adjacentSurfaceLabel}已自动保真` : "已自动保真"}
          ，只需为冲突段落选择保留哪一版。
        </p>
        {adjacentSurfaceIntact ? (
          <Badge variant="plain" tone="success" leading={<Icon name="shield-check" size="xs" />}>
            {adjacentSurfaceLabel}零降级
          </Badge>
        ) : null}
      </div>

      <div className={styles.conflictList}>
        {conflicts.map((item) => {
          if (item.resolutionState !== "unresolved") {
            return (
              <div
                key={item.blockId}
                ref={(node) => {
                  if (node) {
                    resolvedRowRefs.current.set(item.blockId, node);
                  } else {
                    resolvedRowRefs.current.delete(item.blockId);
                  }
                }}
                tabIndex={-1}
                data-conflict-block={item.blockId}
                data-resolution-state={item.resolutionState}
                className={styles.resolvedRow}
              >
                <span className={styles.resolvedLeft}>
                  <span className={styles.iconSuccess} aria-hidden="true">
                    <Icon name="check" size="xs" />
                  </span>
                  <span>{resolutionLabel(item.resolutionState)}</span>
                </span>
              </div>
            );
          }

          return (
            <div
              key={item.blockId}
              data-conflict-block={item.blockId}
              data-conflict-kind={item.conflictKind}
              data-resolution-state={item.resolutionState}
              className={styles.conflictBlock}
            >
              <div className={styles.conflictGrid}>
                <div className={styles.conflictPane} data-conflict-side="human">
                  <div>
                    <div className={styles.conflictPaneHead}>
                      <span>你刚手改的段落</span>
                      <span className={styles.conflictPaneMeta}>{item.humanVersion.savedAtLabel}</span>
                    </div>
                    <p className={styles.conflictPaneBody}>
                      {renderHighlightedText(
                        item.humanVersion.text,
                        item.humanVersion.highlightRange,
                        styles.diffMarkHuman,
                      )}
                    </p>
                  </div>

                  <Button
                    ref={(node) => {
                      if (node) {
                        firstActionRefs.current.set(item.blockId, node);
                      } else {
                        firstActionRefs.current.delete(item.blockId);
                      }
                    }}
                    size="sm"
                    variant="primary"
                    className={styles.paneAction}
                    data-conflict-action="keep-human"
                    onClick={() => onKeepHuman(item.blockId)}
                  >
                    {keepHumanLabel}
                  </Button>
                </div>

                <div className={styles.conflictPane} data-conflict-side="agent">
                  <div>
                    <div className={styles.conflictPaneHead}>
                      <span>Silan 提议版本</span>
                      <span className={styles.conflictPaneMeta}>基于第 {item.agentProposal.baseRevision} 版</span>
                    </div>
                    <p className={styles.conflictPaneBody}>
                      {renderHighlightedText(
                        item.agentProposal.text,
                        item.agentProposal.highlightRange,
                        styles.diffMarkAgent,
                      )}
                    </p>
                  </div>

                  <Button
                    size="sm"
                    variant="secondary"
                    className={styles.paneAction}
                    data-conflict-action="accept-agent"
                    onClick={() => onAcceptAgent(item.blockId)}
                  >
                    {acceptAgentLabel}
                  </Button>
                </div>
              </div>

              <div className={styles.conflictFoot}>
                <Button
                  size="sm"
                  variant="ghost"
                  leading={<Icon name="pencil" size="xs" />}
                  data-conflict-action="manual-merge"
                  onClick={() => onOpenManualMerge(item.blockId)}
                >
                  {manualMergeLabel}
                </Button>
                <span>绝不自动覆盖人工手改 · 无需刷新页面</span>
              </div>
            </div>
          );
        })}
      </div>

      {manualMergeSlot ? <div className={styles.manualMergeWrap}>{manualMergeSlot}</div> : null}

      <div className={styles.srOnly} aria-live="polite" data-conflict-live-region="">
        {liveAnnouncement ||
          (resolvedCount > 0 ? `已解决 ${resolvedCount} 处冲突，剩余 ${unresolvedCount} 处。` : "")}
      </div>
    </section>
  );
}
