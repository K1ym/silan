import { SilanLogo } from "../../brand/SilanLogo.tsx";
import { MobileGlassDock } from "./MobileGlassDock.tsx";

export function MobileGlassDockExample() {
  return (
    <div className="relative h-24 w-full bg-surface">
      <MobileGlassDock
        tabs={[
          { id: "space", label: "首页", icon: "home" },
          { id: "today", label: "今天", icon: "calendar", badgeDot: true },
          { id: "knowledge", label: "知识库", icon: "bookMarked" },
          { id: "bots", label: "Bot", icon: "bot" },
        ]}
        activeTabId="space"
        onSelectTab={() => {}}
        actionAriaLabel="Silan 对话"
        actionContent={<SilanLogo variant="cobalt" size={24} decorative />}
        onActionClick={() => {}}
      />
    </div>
  );
}
