import { memo, type RefObject } from "react";
import { AppTopbarView } from "@silan/ui/workspace";
import type { ActiveAppView, DaemonSyncState, Persona, SpaceItem } from "@/types/domain";

const VIEW_TITLES: Partial<Record<ActiveAppView, string>> = {
  now: "Today",
  knowledge: "知识",
  bots: "协作者",
  playbooks: "流程",
};

/** Thin domain wrapper over `@silan/ui/workspace` `AppTopbarView`. */
export const AppTopbar = memo(function AppTopbar({
  activeView,
  isFreshHome,
  persona,
  activeSpace,
  daemonState,
  citationCount,
  navSheetOpen,
  workbenchOpen,
  mobileMenuBtnRef,
  workbenchBtnRef,
  onOpenMobileMenu,
  onOpenSpaceStudio,
  onOpenCitations,
  onToggleWorkbench,
  onRetryDaemon,
}: {
  activeView: ActiveAppView;
  isFreshHome: boolean;
  persona: Persona;
  activeSpace: SpaceItem | null;
  daemonState: DaemonSyncState;
  citationCount: number;
  navSheetOpen: boolean;
  workbenchOpen: boolean;
  mobileMenuBtnRef: RefObject<HTMLButtonElement | null>;
  workbenchBtnRef: RefObject<HTMLButtonElement | null>;
  onOpenMobileMenu: () => void;
  onOpenSpaceStudio: () => void;
  onOpenCitations: () => void;
  onToggleWorkbench: () => void;
  onRetryDaemon: () => void;
}) {
  return (
    <AppTopbarView
      activeView={activeView === "settings" ? "home" : activeView}
      isFreshHome={activeView !== "home" || isFreshHome}
      persona={persona}
      activeSpaceName={activeSpace?.name ?? null}
      viewTitle={VIEW_TITLES[activeView]}
      daemonState={daemonState}
      citationCount={citationCount}
      navSheetOpen={navSheetOpen}
      workbenchOpen={workbenchOpen}
      mobileMenuBtnRef={mobileMenuBtnRef}
      workbenchBtnRef={workbenchBtnRef}
      onOpenMobileMenu={onOpenMobileMenu}
      onOpenSpaceStudio={onOpenSpaceStudio}
      onOpenCitations={onOpenCitations}
      onToggleWorkbench={onToggleWorkbench}
      onRetryDaemon={onRetryDaemon}
    />
  );
});
