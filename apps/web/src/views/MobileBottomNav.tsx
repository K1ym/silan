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
 * Craft iOS 26 × Konsta UI v5.6 real Liquid Glass split bottom dock:
 * Pending approval indicator attaches strictly to the Silan orb rather than "今天".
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
    { id: "today", label: "今天", icon: "calendar" },
    { id: "knowledge", label: "知识库", icon: "bookMarked" },
    { id: "bots", label: "协作者", icon: "bot" },
  ];

  const actionStatus =
    silanStatus === "waiting" || pendingCount > 0
      ? "waiting"
      : silanStatus === "running"
        ? "running"
        : "idle";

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
      actionAriaLabel={pendingCount > 0 ? `Silan 对话（${pendingCount} 项待确认）` : "Silan 对话"}
      actionContent={<SilanLogo variant="cobalt" size={24} decorative />}
      actionStatus={actionStatus}
      onActionClick={onOpenSilan}
    />
  );
}
