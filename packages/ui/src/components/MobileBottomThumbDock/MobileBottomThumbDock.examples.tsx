import { useState } from "react";
import { MobileBottomThumbDock, MobileCleanHeader } from "./MobileBottomThumbDock.tsx";

export function MobileThumbZoneSandboxExample() {
  const [tab, setTab] = useState("chat");

  return (
    <div className="flex w-full max-w-sm flex-col justify-between overflow-hidden rounded-3xl border border-border bg-background min-h-80">
      <MobileCleanHeader spaceName="京都秋行" />
      <div className="px-4 py-6 text-sm text-muted-foreground">
        当前拇指视图：<strong className="text-foreground">{tab}</strong>
      </div>
      <MobileBottomThumbDock activeTab={tab} onTabChange={setTab} />
    </div>
  );
}
