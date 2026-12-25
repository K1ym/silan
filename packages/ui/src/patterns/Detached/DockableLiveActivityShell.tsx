import type { HTMLAttributes, ReactNode, Ref } from "react";
import { useRef } from "react";
import { LiveActivityBar } from "../../ai/index.ts";
import { Badge, Button, Icon } from "../../components/index.ts";
import { cx } from "../../foundation/index.ts";
import styles from "./Detached.module.css";

export type DockableLiveActivityMode = "collapsed" | "inline_expanded" | "docked_right";

export interface DockableLiveActivityShellProps extends HTMLAttributes<HTMLElement> {
  ref?: Ref<HTMLElement>;
  dockMode: DockableLiveActivityMode;
  /** Locked #P3 = A: explicit manual click only (auto-dock option B is retired). */
  dockPolicy?: "manual_only";
  /**
   * Wide desktop (>= 1024px) enables right-dock trigger; upper shells pass `canDockRight={false}`
   * below 1024px (and CSS `@media (max-width: 1023px)` hides `.dockControlStrip` + `.dockedRightPane`).
   */
  canDockRight?: boolean;
  onDockModeChange: (next: DockableLiveActivityMode) => void;
  dockRightLabel?: string;
  undockLabel?: string;
  dockedPlaceholderTitle?: string;
  dockedPlaceholderNote?: string;
  /** 100% same-width LiveActivityBar content docked over PromptBar. */
  liveBarSlot: ReactNode;
  /** 100% same-width PromptBar docked seamlessly underneath. */
  promptBarSlot: ReactNode;
  /** Reserved right-dock slot for Stage 5 right sidebar integration (localized preview only). */
  dockedSlot?: ReactNode;
}

function dockAnnouncement(mode: DockableLiveActivityMode): string {
  if (mode === "docked_right") return "实时进展面板已停靠至右侧槽位。";
  if (mode === "inline_expanded") return "实时进展面板已放回底栏等宽展开。";
  return "实时进展面板已收起为紧凑状态条。";
}

/**
 * Pattern 3C: Same-width unified LiveActivityBar + PromptBar shell with explicit right-dock hook
 * (docs/design/patterns/detached-cross-device.md §1, locked #P3 = A).
 * - Guarantees 0px width difference between LiveActivityBar and PromptBar inside LiveActivityBar.Dock.
 * - Never auto-docks on long runs; only switches to `docked_right` when user explicitly clicks "停靠右侧".
 * - Below 1024px, upper shells pass `canDockRight={false}` and CSS hides `.dockControlStrip` + `.dockedRightPane`;
 *   if narrowed while `dockMode === "docked_right"`, expanding the collapsed bar via `onExpandedChange(true)`
 *   gracefully restores `inline_expanded` through `onDockModeChange` so recovery is never locked out.
 * - Exposes `dockedSlot` cleanly for Stage 5 right sidebar mounting without pre-building a 3-column workbench.
 */
export function DockableLiveActivityShell({
  ref,
  dockMode,
  dockPolicy = "manual_only",
  canDockRight = true,
  onDockModeChange,
  dockRightLabel = "停靠右侧",
  undockLabel = "放回底栏",
  dockedPlaceholderTitle = "右侧停靠槽位",
  dockedPlaceholderNote = "由用户主动点击停靠右侧；阶段 5 主窗口将直接承接此槽位，绝不自动抢占手改笔记。",
  liveBarSlot,
  promptBarSlot,
  dockedSlot,
  className,
  ...rest
}: DockableLiveActivityShellProps) {
  const dockTriggerRef = useRef<HTMLButtonElement | null>(null);
  const isDockedRight = dockMode === "docked_right" && canDockRight;

  const handleToggleDock = () => {
    if (!canDockRight) return;
    onDockModeChange(isDockedRight ? "inline_expanded" : "docked_right");
  };

  const handleUndockFromPane = () => {
    onDockModeChange("inline_expanded");
    dockTriggerRef.current?.focus();
  };

  return (
    <section
      ref={ref}
      aria-label={rest["aria-label"] ?? "等宽实时活动与右侧停靠衔接壳"}
      data-dockable-live-shell=""
      data-dock-mode={dockMode}
      data-dock-policy={dockPolicy}
      data-can-dock-right={canDockRight ? "true" : "false"}
      className={cx(styles.dockShellRoot, className)}
      {...rest}
    >
      <div className={styles.dockMainCol}>
        {canDockRight ? (
          <div className={styles.dockControlStrip}>
            <span className={styles.dockModeHint}>
              {isDockedRight
                ? "当前已在右侧槽位展示进展 · 底栏保持等宽输入"
                : dockMode === "collapsed"
                  ? "等宽一体紧凑唇条 · 点击可原地展开"
                  : "等宽一体原地展开 · 不抢占右侧笔记"}
            </span>
            <button
              ref={dockTriggerRef}
              type="button"
              aria-pressed={isDockedRight}
              data-dock-toggle=""
              className={styles.dockTriggerBtn}
              onClick={handleToggleDock}
            >
              <Icon name="panel-right" size="xs" />
              <span>{isDockedRight ? undockLabel : dockRightLabel}</span>
            </button>
          </div>
        ) : null}

        <LiveActivityBar.Dock>
          {liveBarSlot}
          {promptBarSlot}
        </LiveActivityBar.Dock>
      </div>

      {isDockedRight ? (
        <aside
          aria-label={dockedPlaceholderTitle}
          data-docked-right-slot=""
          className={styles.dockedRightPane}
        >
          <div className={styles.dockedRightHead}>
            <Badge variant="plain" tone="accent" leading={<Icon name="panel-right" size="xs" />}>
              {dockedPlaceholderTitle}
            </Badge>
            <Button
              size="sm"
              variant="secondary"
              data-undock-button=""
              onClick={handleUndockFromPane}
            >
              {undockLabel}
            </Button>
          </div>
          {dockedSlot ? (
            <div className={styles.dockedRightBody}>{dockedSlot}</div>
          ) : (
            <p className={styles.dockedRightNote}>{dockedPlaceholderNote}</p>
          )}
        </aside>
      ) : null}

      <div className={styles.srOnly} aria-live="polite">
        {dockAnnouncement(dockMode)}
      </div>
    </section>
  );
}
