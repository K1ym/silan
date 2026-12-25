import type { HTMLAttributes, ReactNode, Ref } from "react";
import { AiSourceIcon, TakeoverBanner, type AiSourceIconSpec } from "../../ai/index.ts";
import { Badge, Tabs } from "../../components/index.ts";
import { cx } from "../../foundation/index.ts";
import styles from "./CoAuthor.module.css";

export type NoteCoAuthorTab = "body" | "history" | "info";

export type NoteCoAuthorSyncState =
  | { readonly kind: "synced"; readonly updatedLabel: string }
  | { readonly kind: "manual_edit_unread"; readonly savedRevision: number; readonly savedAtLabel: string }
  | { readonly kind: "conflict_pending"; readonly conflictCount: number };

export interface NoteCoAuthorHeaderProps extends HTMLAttributes<HTMLElement> {
  ref?: Ref<HTMLElement>;
  title: string;
  revision: number;
  /** Optional data-driven source icon; silently returns null when missing or failed. */
  sourceIcon?: AiSourceIconSpec | null;
  activeTab: NoteCoAuthorTab;
  onTabChange: (tab: NoteCoAuthorTab) => void;
  syncState: NoteCoAuthorSyncState;
  continueWithLatestLabel?: string;
  keepWritingAloneLabel?: string;
  jumpToConflictLabel?: string;
  onContinueWithLatest?: () => void;
  onKeepWritingAlone?: () => void;
  onJumpToConflict?: () => void;
  overflowMenuSlot?: ReactNode;
  /** Pure paper body slot on Level 0 canvas (zero blue vertical bar, zero authorship tint). */
  children?: ReactNode;
}

/**
 * Pattern 1B: Craft 3.7.4 cold-mineral co-authored note header & pure canvas paper container
 * (docs/design/patterns/coauthor-delegation.md §1, C-4 note.updated + SurfaceSpec protection).
 * - Uses pure-text Craft `Tabs variant="plain"` (0ms switch, zero bold width jitter).
 * - Keeps `synced` state quiet with no banner; surfaces honest `TakeoverBanner` on manual_edit_unread / conflict_pending.
 * - Strictly zero blue vertical bar or authorship background tint on paper prose.
 */
export function NoteCoAuthorHeader({
  ref,
  title,
  revision,
  sourceIcon,
  activeTab,
  onTabChange,
  syncState,
  continueWithLatestLabel = "按最新版让 Silan 继续",
  keepWritingAloneLabel = "先自己写",
  jumpToConflictLabel = "前往逐段对照",
  onContinueWithLatest,
  onKeepWritingAlone,
  onJumpToConflict,
  overflowMenuSlot,
  children,
  className,
  ...rest
}: NoteCoAuthorHeaderProps) {
  return (
    <article
      ref={ref}
      aria-label={rest["aria-label"] ?? `共写动态笔记：${title}`}
      data-note-coauthor-header=""
      data-revision={revision}
      data-sync-state={syncState.kind}
      data-active-tab={activeTab}
      className={cx(styles.noteSurface, className)}
      {...rest}
    >
      <header className={styles.headerBar}>
        <div className={styles.headerLeft}>
          <AiSourceIcon spec={sourceIcon} size={16} />
          <h2 className={styles.noteTitle} tabIndex={-1}>
            {title}
          </h2>
          <Badge variant="outline" className={styles.tabular}>
            第 {revision} 版
          </Badge>
        </div>

        <div className={styles.headerRight}>
          <Tabs.Root
            variant="plain"
            value={activeTab}
            onValueChange={(next) => onTabChange(next as NoteCoAuthorTab)}
          >
            <Tabs.List aria-label="笔记视图切换">
              <Tabs.Tab value="body" label="正文">
                正文
              </Tabs.Tab>
              <Tabs.Tab value="history" label="历史">
                历史
              </Tabs.Tab>
              <Tabs.Tab value="info" label="详情">
                详情
              </Tabs.Tab>
            </Tabs.List>
          </Tabs.Root>

          {overflowMenuSlot}
        </div>
      </header>

      {syncState.kind !== "synced" || children ? (
        <div className={styles.paperBody}>
          {syncState.kind === "manual_edit_unread" ? (
            <div
              role="region"
              aria-label={`第 ${syncState.savedRevision} 版手改交接提示`}
              className={styles.handoverWrap}
            >
              <TakeoverBanner
                mode="manual_edit_unread"
                title={`你刚手动保存了第 ${syncState.savedRevision} 版`}
                description={`${syncState.savedAtLabel.trim()} 保存 · Silan 尚未重读最新版本，不会覆盖你的手改段落。`}
                secondaryAction={
                  onKeepWritingAlone
                    ? { label: keepWritingAloneLabel, variant: "ghost", onClick: onKeepWritingAlone }
                    : undefined
                }
                primaryAction={{
                  label: continueWithLatestLabel,
                  variant: "primary",
                  disabled: !onContinueWithLatest,
                  onClick: () => onContinueWithLatest?.(),
                }}
              />
            </div>
          ) : null}

          {syncState.kind === "conflict_pending" ? (
            <div
              role="region"
              aria-label="段落并发冲突提示"
              className={styles.handoverWrap}
            >
              <TakeoverBanner
                mode="revision_conflict"
                title={`有 ${syncState.conflictCount} 处段落同时改动，已为你保留两个版本`}
                description="其余无冲突段落及相邻可运行模块已自动保真，请逐段决定保留哪一版。"
                primaryAction={{
                  label: jumpToConflictLabel,
                  variant: "secondary",
                  disabled: !onJumpToConflict,
                  onClick: () => onJumpToConflict?.(),
                }}
              />
            </div>
          ) : null}

          {children ? <div className={styles.pureProseSlot}>{children}</div> : null}
        </div>
      ) : null}
    </article>
  );
}
