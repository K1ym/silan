import { memo, type ReactNode, type RefObject } from "react";
import {
  ArrowsClockwise,
  BookOpen,
  List,
  SidebarSimple,
  WarningCircle,
} from "../icons";
import { Tooltip } from "../primitives/Tooltip";
import { cn } from "../lib/cn";
import type { SidebarNavKey } from "./SidebarView";

const IS_MAC =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform ?? "");

const VIEW_TITLES: Partial<Record<SidebarNavKey, string>> = {
  now: "Today",
  knowledge: "知识",
  bots: "协作者",
  playbooks: "流程",
};

export type AppTopbarDaemonState =
  | "connecting"
  | "unauthenticated"
  | "ready"
  | "denied"
  | "offline"
  | "error";

export type AppTopbarPersona = {
  name: string;
  isRole: boolean;
  blindReview?: boolean;
};

export type AppTopbarViewProps = {
  activeView: SidebarNavKey;
  isFreshHome?: boolean;
  persona?: AppTopbarPersona;
  activeSpaceName?: string | null;
  viewTitle?: string;
  breadcrumb?: ReactNode;
  daemonState?: AppTopbarDaemonState;
  citationCount?: number;
  navSheetOpen?: boolean;
  workbenchOpen?: boolean;
  hideMobileMenu?: boolean;
  hideWorkbenchToggle?: boolean;
  mobileMenuBtnRef?: RefObject<HTMLButtonElement | null>;
  workbenchBtnRef?: RefObject<HTMLButtonElement | null>;
  onOpenMobileMenu?: () => void;
  onOpenSpaceStudio?: () => void;
  onOpenCitations?: () => void;
  onToggleWorkbench?: () => void;
  onRetryDaemon?: () => void;
  rightActions?: ReactNode;
  className?: string;
};

const DEFAULT_PERSONA: AppTopbarPersona = { name: "Silan", isRole: false };

/**
 * Pure Props-only Application Topbar preserving exact 48px (`h-12`) architectural chrome,
 * clean space/persona breadcrumb, mobile menu trigger, right-side actions slot, and responsive parity.
 */
export const AppTopbarView = memo(function AppTopbarView({
  activeView,
  isFreshHome = false,
  persona = DEFAULT_PERSONA,
  activeSpaceName = null,
  viewTitle,
  breadcrumb,
  daemonState = "ready",
  citationCount = 0,
  navSheetOpen = false,
  workbenchOpen = false,
  hideMobileMenu = false,
  hideWorkbenchToggle = false,
  mobileMenuBtnRef,
  workbenchBtnRef,
  onOpenMobileMenu,
  onOpenSpaceStudio,
  onOpenCitations,
  onToggleWorkbench,
  onRetryDaemon,
  rightActions,
  className,
}: AppTopbarViewProps) {
  const showChatBreadcrumb = activeView === "home" && !isFreshHome;
  const showViewTitle = activeView !== "home" && activeView !== "space";
  const resolvedViewTitle = viewTitle ?? VIEW_TITLES[activeView];
  const isUnhealthy = daemonState === "offline" || daemonState === "denied" || daemonState === "error";

  return (
    <header className={cn("flex h-12 shrink-0 items-center justify-between gap-2 px-3.5 md:px-5", className)}>
      {/* Left: Mobile Nav Trigger + Clean Breadcrumb */}
      <div className="flex min-w-0 items-center gap-2">
        {!hideMobileMenu && (
          <button
            ref={mobileMenuBtnRef}
            type="button"
            aria-label="打开导航"
            aria-expanded={navSheetOpen}
            onClick={onOpenMobileMenu}
            className="flex size-10 items-center justify-center rounded-control text-ink-3 hover:bg-hover hover:text-ink sm:hidden"
          >
            <List size={18} />
          </button>
        )}

        {breadcrumb ? (
          breadcrumb
        ) : (
          <>
            {showChatBreadcrumb && (
              <div className="flex min-w-0 items-center gap-1.5 text-ui text-ink-3">
                {activeSpaceName && !persona.isRole ? (
                  <button
                    type="button"
                    onClick={onOpenSpaceStudio}
                    className="-ml-1.5 truncate rounded-control px-1.5 py-0.5 font-medium text-ink transition-colors hover:bg-hover"
                  >
                    {activeSpaceName}
                  </button>
                ) : (
                  <span className="truncate font-medium text-ink">
                    {persona.isRole ? persona.name : "单次提问"}
                  </span>
                )}
                {persona.blindReview && (
                  <span className="shrink-0 text-meta text-ink-3">· 盲审舱</span>
                )}
                {persona.isRole && !persona.blindReview && activeSpaceName && (
                  <span className="shrink-0 text-meta text-ink-3">· {activeSpaceName}</span>
                )}
              </div>
            )}

            {showViewTitle && resolvedViewTitle && (
              <span className="truncate text-ui font-medium text-ink sm:hidden">
                {resolvedViewTitle}
              </span>
            )}
          </>
        )}
      </div>

      {/* Right: Optional Custom Actions + Honest Daemon Alert + Citation Pill + Workbench Toggle */}
      <div className="flex shrink-0 items-center gap-1.5">
        {rightActions}

        {isUnhealthy && (
          <button
            type="button"
            onClick={onRetryDaemon}
            className="mat-glass-chrome inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-meta font-medium text-red transition-opacity hover:opacity-90 max-sm:min-h-10 max-sm:min-w-10 max-sm:justify-center"
          >
            <WarningCircle size={13} />
            <span className="max-sm:hidden">
              {daemonState === "denied" ? "宿主鉴权未通过" : "本地宿主未连接"}
            </span>
            <ArrowsClockwise size={11.5} />
          </button>
        )}

        {citationCount > 0 && (
          <button
            type="button"
            onClick={onOpenCitations}
            className="inline-flex h-8 items-center gap-1.5 rounded-control px-2 text-meta font-medium text-ink-3 tabular-nums transition-colors hover:bg-hover hover:text-ink max-sm:min-h-10"
          >
            <BookOpen size={13.5} />
            <span>引用 {citationCount}</span>
          </button>
        )}

        {!hideWorkbenchToggle && (
          <Tooltip
            content={
              workbenchOpen
                ? `收起右侧工作台 (${IS_MAC ? "⌘⇧\\" : "Ctrl+Shift+\\"})`
                : `打开右侧工作台 (${IS_MAC ? "⌘⇧\\" : "Ctrl+Shift+\\"})`
            }
          >
            <button
              ref={workbenchBtnRef}
              type="button"
              aria-label={workbenchOpen ? "收起右侧工作台" : "打开右侧工作台"}
              aria-expanded={workbenchOpen}
              onClick={onToggleWorkbench}
              className={cn(
                "inline-flex size-9 items-center justify-center rounded-control transition-colors max-sm:min-h-10 max-sm:min-w-10 pointer-coarse:size-10",
                workbenchOpen
                  ? "bg-hover-2 text-ink"
                  : "text-ink-3 hover:bg-hover hover:text-ink",
              )}
            >
              <SidebarSimple
                size={17}
                weight={workbenchOpen ? "duotone" : "regular"}
                className="scale-x-[-1]"
              />
            </button>
          </Tooltip>
        )}
      </div>
    </header>
  );
});
