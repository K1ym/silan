import { memo, useMemo, type RefObject } from "react";
import {
  ExpandedNavigationView,
  NavigationRailView,
  nextDeleteConfirmId,
  type DeleteConfirmAction,
  type SidebarNavKey,
  type SidebarSharedViewProps,
} from "@silan/ui/workspace";
import type { ActiveAppView, SessionThreadSummary, SpaceItem } from "@/types/domain";

export { nextDeleteConfirmId, type DeleteConfirmAction };

export type SidebarSharedProps = {
  activeView: ActiveAppView;
  settingsOpen?: boolean;
  spaces: SpaceItem[];
  activeSpaceId: string | null;
  sessionThreads: SessionThreadSummary[];
  activeSessionId: string | null;
  isFreshHome: boolean;
  pendingCount: number;
  dark: boolean;
  onToggleDark: () => void;
  onNewChat: () => void;
  onNavigateView: (view: ActiveAppView) => void;
  onOpenSettings: () => void;
  onSelectSpace: (spaceId: string) => void;
  onPrefetchSpace?: (spaceId: string) => void;
  onOpenAllSpaces: () => void;
  onSelectSessionThread: (thread: SessionThreadSummary) => void;
  onDeleteSessionThread?: (thread: SessionThreadSummary) => void;
  onOpenCommand: () => void;
};

function toSidebarNavKey(view: ActiveAppView): SidebarNavKey {
  return view === "settings" ? "home" : view;
}

function useSidebarViewProps(p: SidebarSharedProps): SidebarSharedViewProps {
  const threadById = useMemo(
    () => new Map(p.sessionThreads.map((t) => [t.id, t])),
    [p.sessionThreads],
  );

  return {
    activeView: toSidebarNavKey(p.activeView),
    settingsOpen: p.settingsOpen,
    spaces: p.spaces,
    activeSpaceId: p.activeSpaceId,
    sessionThreads: p.sessionThreads,
    activeSessionId: p.activeSessionId,
    isFreshHome: p.activeView === "home" && p.isFreshHome,
    pendingCount: p.pendingCount,
    dark: p.dark,
    onToggleDark: p.onToggleDark,
    onNewChat: p.onNewChat,
    onNavigateView: (view) => p.onNavigateView(view),
    onOpenSettings: p.onOpenSettings,
    onSelectSpace: p.onSelectSpace,
    onPrefetchSpace: p.onPrefetchSpace,
    onOpenAllSpaces: p.onOpenAllSpaces,
    onSelectSessionThread: (th) => {
      const full = threadById.get(th.id);
      if (full) p.onSelectSessionThread(full);
    },
    onDeleteSessionThread: p.onDeleteSessionThread
      ? (th) => {
          const full = threadById.get(th.id);
          if (full) p.onDeleteSessionThread?.(full);
        }
      : undefined,
    onOpenCommand: p.onOpenCommand,
  };
}

/** Thin domain adapter over `@silan/ui/workspace` `NavigationRailView`. */
export const NavigationRail = memo(function NavigationRail(p: SidebarSharedProps & {
  expandBtnRef?: RefObject<HTMLButtonElement | null>;
  onExpand: () => void;
}) {
  const shared = useSidebarViewProps(p);
  return <NavigationRailView {...shared} expandBtnRef={p.expandBtnRef} onExpand={p.onExpand} />;
});

/** Thin domain adapter over `@silan/ui/workspace` `ExpandedNavigationView`. */
export const ExpandedNavigation = memo(function ExpandedNavigation(p: SidebarSharedProps & {
  isOverlaySheet?: boolean;
  onCollapse: () => void;
}) {
  const shared = useSidebarViewProps(p);
  return <ExpandedNavigationView {...shared} isOverlaySheet={p.isOverlaySheet} onCollapse={p.onCollapse} />;
});
