import { BotAvatar } from "@silan/ui/ai";
import { MobileGlassDock, type MobileGlassDockTab } from "@silan/ui/components";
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
 * Mobile bottom navigation dock with live BotAvatar companion orb.
 * Pending approval indicator attaches strictly to the Silan companion orb rather than "今天".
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
      actionAriaLabel={pendingCount > 0 ? `思岚对话（${pendingCount} 项待确认）` : "思岚对话"}
      actionContent={
        <BotAvatar
          role="core"
          size={26}
          status={actionStatus === "running" ? "running" : "idle"}
          decorative
        />
      }
      actionStatus={actionStatus}
      onActionClick={onOpenSilan}
    />
  );
}
