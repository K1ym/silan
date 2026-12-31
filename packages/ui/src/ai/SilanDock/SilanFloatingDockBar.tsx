import { useEffect, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Button } from "../../components/Button/Button.tsx";
import { Icon } from "../../components/Icon/Icon.tsx";
import { cn } from "../../lib/cn.ts";
import { ApprovalSlip, type ApprovalGrantDecision } from "../ApprovalSlip/ApprovalSlip.tsx";
import { BotAvatar, type SilanBotStatus } from "../BotAvatar/BotAvatar.tsx";
import type {
  SilanDockApproval,
  SilanDockMode,
  SilanDockReceipt,
  SilanDockStatus,
} from "./SilanDock.tsx";

const STATUS_CN: Readonly<Record<SilanDockStatus, string>> = {
  idle: "待命",
  running: "处理中",
  waiting: "等待确认",
  done: "已完成",
  interrupted: "已中断",
  unknown: "状态未知",
};

export interface SilanFloatingDockBarProps {
  readonly isDesktop: boolean;
  readonly hideMobileBar: boolean;
  readonly isShrunk: boolean;
  readonly status: SilanDockStatus;
  readonly statusSummary?: string;
  readonly botStatus: SilanBotStatus;
  readonly draft: string;
  readonly onDraftChange: (value: string) => void;
  readonly placeholder: string;
  readonly hasDraft: boolean;
  readonly busyAction: boolean;
  readonly activeApproval?: SilanDockApproval | null;
  readonly latestReceipt?: SilanDockReceipt | null;
  readonly onModeChange: (mode: SilanDockMode) => void;
  readonly onSend: () => void;
  readonly onStop?: () => void;
  readonly onDecideApproval?: (id: string, approve: boolean, note?: string) => void;
  readonly onApproveWithGrant?: (
    id: string,
    reason?: string,
    grantDecision?: ApprovalGrantDecision,
  ) => void;
  readonly onApproveAndContinue?: (
    id: string,
    note?: string,
    grantDecision?: ApprovalGrantDecision,
  ) => void;
  readonly onOpenArtifact?: (
    artifactId: string,
    kind?: "note" | "canvas" | "bot",
    spaceId?: string,
  ) => void;
  readonly onUndoReceipt?: (receiptId: string) => void;
  readonly composerSlot: ReactNode;
}

export function SilanFloatingDockBar({
  isDesktop,
  hideMobileBar,
  isShrunk,
  status,
  statusSummary,
  botStatus,
  draft,
  onDraftChange,
  placeholder,
  hasDraft,
  busyAction,
  activeApproval,
  latestReceipt,
  onModeChange,
  onSend,
  onStop,
  onDecideApproval,
  onApproveWithGrant,
  onApproveAndContinue,
  onOpenArtifact,
  onUndoReceipt,
  composerSlot,
}: SilanFloatingDockBarProps) {
  const hasApproval = Boolean(activeApproval && activeApproval.status === "pending");
  const hasReceipt = Boolean(latestReceipt && !hasApproval);
  const hasStackPanel = !isShrunk && (hasApproval || hasReceipt || status === "running");

  useEffect(() => {
    if (!isDesktop || isShrunk || typeof window === "undefined") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (document.querySelector('[role="listbox"], [role="menu"], [role="dialog"]')) return;
      onModeChange("pill");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isDesktop, isShrunk, onModeChange]);

  if (!isDesktop) {
    if (hideMobileBar) return null;
    return (
      <footer
        aria-label="移动端 Silan 底栏"
        className="pointer-events-none absolute inset-x-0 bottom-0 w-full silan-mobile-dock-fade px-4 pt-4 pb-[max(16px,env(safe-area-inset-bottom))] z-20"
      >
        <div className="pointer-events-auto w-full max-w-[540px] mx-auto">
          <div
            className="min-h-[48px] rounded-pill bg-surface pl-3 pr-2 flex items-center gap-2 focus-within:ring-1 focus-within:ring-accent"
            style={{ boxShadow: "var(--shadow-island-dock)" }}
          >
            <BotAvatar role="core" size={22} status={botStatus} decorative />
            <input
              type="text"
              value={draft}
              onChange={(e) => onDraftChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  onSend();
                }
              }}
              placeholder={status === "running" ? "运行中可随时更正…" : placeholder}
              className="flex-1 min-w-0 bg-transparent text-body text-ink placeholder:text-ink-muted outline-none py-2"
            />

            {hasApproval && activeApproval ? (
              <button
                type="button"
                aria-label={`查看待确认：${activeApproval.title}`}
                onClick={() => onModeChange("full")}
                className="h-8 px-3 rounded-pill bg-confirm-surface text-confirm text-micro font-medium inline-flex items-center gap-1 shrink-0 cursor-pointer"
              >
                <span className="h-2 w-2 rounded-pill bg-confirm-dot shrink-0" />
                <span>待确认</span>
              </button>
            ) : status === "running" && onStop ? (
              <button
                type="button"
                aria-label="停止任务"
                onClick={onStop}
                className="h-8 px-3 rounded-pill bg-recessed text-ink text-micro font-medium inline-flex items-center gap-1 shrink-0 cursor-pointer"
              >
                <span className="flex items-center gap-1 h-3" aria-hidden="true">
                  <span className="silan-wave-bar" />
                  <span className="silan-wave-bar" />
                  <span className="silan-wave-bar" />
                </span>
                <span>停止</span>
              </button>
            ) : (
              <button
                type="button"
                aria-label="展开完整对话"
                onClick={() => onModeChange("full")}
                className="size-9 rounded-pill text-ink-secondary hover:text-ink inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer"
              >
                <Icon name="message" size="md" />
              </button>
            )}

            <button
              type="button"
              aria-label={status === "running" ? "发送更正" : "发送给 Silan"}
              disabled={!hasDraft && status !== "running"}
              onClick={onSend}
              className={cn(
                "size-9 rounded-pill inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer disabled:cursor-default",
                hasDraft || status === "running"
                  ? "bg-accent text-accent-fg"
                  : "bg-recessed text-ink-muted",
              )}
            >
              <Icon name="arrowUp" size="md" strokeWidth={2} />
            </button>
          </div>
        </div>
      </footer>
    );
  }

  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-6 z-30 flex justify-center px-4">
      <motion.section
        layout
        transition={{ type: "spring", stiffness: 420, damping: 32, mass: 0.8 }}
        aria-label="Silan 底部入口"
        className={cn(
          "pointer-events-auto overflow-hidden",
          isShrunk
            ? "silan-glass-dock rounded-pill w-fit max-w-[360px]"
            : "silan-glass-overlay w-[min(580px,calc(100%-24px))] rounded-card",
        )}
      >
        <AnimatePresence mode="popLayout" initial={false}>
          {isShrunk ? (
            <motion.div
              key="island-compact"
              initial={{ opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.96 }}
              transition={{ duration: 0.16 }}
              className="h-10 pl-2 pr-3 flex items-center gap-2 select-none"
            >
              <button
                type="button"
                onClick={() => onModeChange("sheet")}
                className="flex items-center gap-2 min-w-0 text-left cursor-pointer group"
                aria-label="展开 Silan 输入栏"
              >
                <BotAvatar role="core" size={22} status={botStatus} decorative />
                {status === "running" ? (
                  <span className="flex items-center gap-1 h-4 shrink-0" aria-hidden="true">
                    <span className="silan-wave-bar" />
                    <span className="silan-wave-bar" />
                    <span className="silan-wave-bar" />
                    <span className="silan-wave-bar" />
                  </span>
                ) : status === "waiting" ? (
                  <span className="h-2 w-2 rounded-pill bg-island-confirm shrink-0" />
                ) : status === "done" ? (
                  <Icon name="checkCircle" size="sm" className="text-island-accent shrink-0" />
                ) : status === "interrupted" ? (
                  <Icon name="alert" size="sm" className="text-island-danger shrink-0" />
                ) : null}
                <span className="text-caption font-medium text-island-ink truncate max-w-[184px]">
                  {status === "idle" ? "思岚" : statusSummary ?? STATUS_CN[status]}
                </span>
                {status === "idle" ? (
                  <span className="ml-1 px-2 h-5 inline-flex items-center rounded-pill bg-island-surface text-micro font-medium text-island-muted tracking-tight">
                    {typeof navigator !== "undefined" &&
                    /Mac|iPhone|iPad|iPod/i.test(navigator.platform ?? "")
                      ? "⌘J"
                      : "Ctrl+J"}
                  </span>
                ) : null}
              </button>

              {status === "running" && onStop ? (
                <button
                  type="button"
                  onClick={onStop}
                  className="h-6 px-3 rounded-pill bg-island-surface hover:bg-island-surface-hover text-micro font-medium text-island-ink transition-colors cursor-pointer shrink-0"
                >
                  停止
                </button>
              ) : null}

              {status === "waiting" ? (
                <button
                  type="button"
                  onClick={() => onModeChange("sheet")}
                  className="h-6 px-3 rounded-pill bg-accent hover:bg-accent-hover text-accent-fg text-micro font-medium transition-colors cursor-pointer shrink-0"
                >
                  查看
                </button>
              ) : null}

              {status === "done" && latestReceipt?.artifactId && onOpenArtifact ? (
                <button
                  type="button"
                  onClick={() =>
                    onOpenArtifact(
                      latestReceipt.artifactId!,
                      latestReceipt.artifactKind,
                      latestReceipt.artifactSpaceId,
                    )
                  }
                  className="h-6 px-3 rounded-pill bg-island-surface hover:bg-island-surface-hover text-micro font-medium text-island-ink transition-colors cursor-pointer shrink-0"
                >
                  打开
                </button>
              ) : status === "done" ? (
                <button
                  type="button"
                  onClick={() => onModeChange("docked")}
                  className="h-6 px-3 rounded-pill bg-island-surface hover:bg-island-surface-hover text-micro font-medium text-island-ink transition-colors cursor-pointer shrink-0"
                >
                  查看
                </button>
              ) : null}
            </motion.div>
          ) : (
            <motion.div
              key="island-promptbar"
              initial={{ opacity: 0, scale: 0.98 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.98 }}
              transition={{ duration: 0.16 }}
              className={cn(hasStackPanel ? "divide-y divide-hairline" : "")}
            >
              {status === "running" ? (
                <div className="px-4 py-3 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="flex items-center gap-1 h-4 shrink-0" aria-hidden="true">
                      <span className="silan-wave-bar" />
                      <span className="silan-wave-bar" />
                      <span className="silan-wave-bar" />
                      <span className="silan-wave-bar" />
                    </span>
                    <span className="text-caption font-medium text-promptbar-ink truncate">
                      {statusSummary ?? "正在处理当前工作…"}
                    </span>
                  </div>
                  {onStop ? (
                    <Button variant="secondary" size="xs" onClick={onStop}>
                      停止
                    </Button>
                  ) : null}
                </div>
              ) : null}

              {hasApproval && activeApproval && (onDecideApproval || onApproveWithGrant) ? (
                <div className="p-3">
                  <ApprovalSlip
                    id={activeApproval.id}
                    title={activeApproval.title}
                    summary={activeApproval.summary}
                    scopeText={activeApproval.scopeText}
                    actorLabel={activeApproval.actorLabel}
                    status={activeApproval.status}
                    unifiedDiffs={activeApproval.unifiedDiffs}
                    grantProposal={activeApproval.grantProposal}
                    busy={busyAction}
                    onApprove={(note) => onDecideApproval?.(activeApproval.id, true, note)}
                    onApproveWithGrant={
                      onApproveWithGrant
                        ? (reason, grantDecision) =>
                            onApproveWithGrant(activeApproval.id, reason, grantDecision)
                        : undefined
                    }
                    onApproveAndContinue={
                      onApproveAndContinue
                        ? (note, grantDecision) =>
                            onApproveAndContinue(activeApproval.id, note, grantDecision)
                        : undefined
                    }
                    onReject={(note) => onDecideApproval?.(activeApproval.id, false, note)}
                  />
                </div>
              ) : null}

              {hasReceipt && latestReceipt ? (
                <div className="px-4 py-3 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-caption font-semibold text-ink">
                      {latestReceipt.headline}
                    </span>
                    <div className="flex items-center gap-2 shrink-0">
                      {latestReceipt.artifactId && onOpenArtifact ? (
                        <button
                          type="button"
                          onClick={() =>
                            onOpenArtifact(
                              latestReceipt.artifactId!,
                              latestReceipt.artifactKind,
                              latestReceipt.artifactSpaceId,
                            )
                          }
                          className="text-micro text-accent hover:underline cursor-pointer"
                        >
                          {latestReceipt.artifactLabel ?? "打开"}
                        </button>
                      ) : null}
                      {latestReceipt.undoable && onUndoReceipt ? (
                        <button
                          type="button"
                          onClick={() => onUndoReceipt(latestReceipt.id)}
                          className="text-micro text-ink-muted hover:text-ink cursor-pointer"
                        >
                          撤回
                        </button>
                      ) : null}
                    </div>
                  </div>
                  <p className="text-caption text-ink-secondary">{latestReceipt.detail}</p>
                </div>
              ) : null}

              <div className="p-2.5 space-y-2">
                <div className="flex items-center justify-between gap-2 px-1">
                  <div className="flex items-center gap-2 min-w-0">
                    <BotAvatar role="core" size={20} status={botStatus} decorative />
                    <span className="text-micro font-medium text-promptbar-muted">思岚</span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      aria-label="缩小为灵动岛"
                      title="缩小为灵动岛"
                      onClick={() => onModeChange("pill")}
                      className="size-7 rounded-pill inline-flex items-center justify-center text-promptbar-muted hover:text-promptbar-ink hover:bg-promptbar-surface-hover transition-colors cursor-pointer"
                    >
                      <Icon name="minimize" size="sm" />
                    </button>
                    <button
                      type="button"
                      aria-label="右侧对话"
                      title="停靠到右侧思岚分屏"
                      onClick={() => onModeChange("docked")}
                      className="size-7 rounded-pill inline-flex items-center justify-center text-promptbar-muted hover:text-promptbar-ink hover:bg-promptbar-surface-hover transition-colors cursor-pointer"
                    >
                      <Icon name="panelRight" size="sm" />
                    </button>
                  </div>
                </div>
                {composerSlot}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </motion.section>
    </div>
  );
}
