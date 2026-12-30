import { MobileGlassDock, type MobileGlassDockTab } from "@silan/ui/components";
import { SilanLogo } from "@silan/ui/brand";
import type { SilanLiveStatus } from "@silan/ui/foundation";
import type { PrimaryDestination } from "./AppSidebar.tsx";

export interface MobileBottomNavProps {
  readonly destination: PrimaryDestination;
  readonly activeSpaceName?: string;
  readonly pendingCount: number;
  readonly silanStatus: SilanLiveStatus;
  readonly onSelectDestination: (dest: PrimaryDestination) => void;
  readonly onOpenSpacesDrawer: () => void;
  readonly onOpenSilan: () => void;
}

/**
 * Craft iOS 26 × Konsta UI v5.6 real Liquid Glass icon-only split bottom dock:
 * Left floating Konsta <Tabbar icons> + <ToolbarPane> with genuine iOS 26 sliding glass thumb;
 * right detached circular Konsta <Glass> orb for Silan.
 */
export function MobileBottomNav({
  destination,
  pendingCount,
  silanStatus,
  onSelectDestination,
  onOpenSpacesDrawer,
  onOpenSilan,
}: MobileBottomNavProps) {
  const tabs: readonly MobileGlassDockTab[] = [
    { id: "space", label: "首页", icon: "home" },
    { id: "today", label: "今天", icon: "calendar", badgeDot: pendingCount > 0 },
    { id: "knowledge", label: "知识库", icon: "bookMarked" },
    { id: "bots", label: "Bot", icon: "bot" },
  ];

  const actionStatus =
    silanStatus === "waiting" ? "waiting" : silanStatus === "running" ? "running" : "idle";

  return (
    <MobileGlassDock
      tabs={tabs}
      activeTabId={destination}
      onSelectTab={(id) => {
        const next = id as PrimaryDestination;
        if (next === "space" && destination === "space") {
          onOpenSpacesDrawer();
        } else {
          onSelectDestination(next);
        }
      }}
      actionAriaLabel="Silan 对话"
      actionContent={<SilanLogo variant="cobalt" size={24} decorative />}
      actionStatus={actionStatus}
      onActionClick={onOpenSilan}
    />
  );
}
