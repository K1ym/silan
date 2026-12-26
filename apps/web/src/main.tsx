import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@silan/ui/foundation/tailwind-theme.css";
import "./workbench/workbench.css";
import "./workbench/workbench-panels.css";
import "./features/w3a-features.css";
import "./features/w3b-features.css";
import { makeThreadId } from "./state/index.ts";
import { WorkspaceController } from "./transport/workspace-controller.ts";
import { SilanWorkbenchApp } from "./workbench/App.tsx";
import {
  DEMO_CONV_JUNE_ORDER,
  DEMO_CONV_MAIN,
  DEMO_CONV_RESTOCK,
  DEMO_SPACE_SHOP,
} from "./workbench/demo-seed.ts";

function applyOptionalPreviewQuery(controller: WorkspaceController): boolean {
  if (typeof window === "undefined") return false;
  const params = new URLSearchParams(window.location.search);
  const preview = params.get("preview") === "1";

  const theme = params.get("theme");
  if (theme === "dark" || theme === "light") {
    controller.setTheme(theme);
  }
  const motion = params.get("motion");
  if (motion === "reduced" || motion === "full") {
    controller.setMotion(motion);
  }
  const thread = params.get("thread");
  if (thread === "main") {
    controller.selectThread(makeThreadId(DEMO_SPACE_SHOP, DEMO_CONV_MAIN));
  } else if (thread === "urgent") {
    controller.selectThread(makeThreadId(DEMO_SPACE_SHOP, DEMO_CONV_JUNE_ORDER));
  } else if (thread === "sidechat") {
    controller.selectThread(makeThreadId(DEMO_SPACE_SHOP, DEMO_CONV_RESTOCK));
  }
  if (params.get("right") === "open") {
    controller.toggleRightWorkbench(true);
  }
  const rightTab = params.get("tab");
  if (rightTab) {
    controller.openRightTab(rightTab);
  }
  if (params.get("dock") === "right") {
    controller.setLiveDockMode("docked_right");
  }
  if (params.get("conflict") === "1") {
    controller.triggerSample409Conflict("note_pricing_01");
  }
  if (params.get("ctx") === "open") {
    controller.setContextPopoverOpen(true);
  }
  if (params.get("left") === "collapsed") {
    controller.toggleLeftList(false);
  }
  if (params.get("detach") === "1") {
    controller.simulateObserverDetachForPreview(true);
  }
  const primary = params.get("primary");
  if (
    primary === "chat" ||
    primary === "feed" ||
    primary === "memory" ||
    primary === "tasks" ||
    primary === "spaces"
  ) {
    controller.setPrimaryTab(primary);
  }
  return preview;
}

const isPreviewMode =
  typeof window !== "undefined" && new URLSearchParams(window.location.search).get("preview") === "1";

const controller = new WorkspaceController({
  autoConnect: !isPreviewMode,
});

applyOptionalPreviewQuery(controller);

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <SilanWorkbenchApp controller={controller} />
    </StrictMode>,
  );
}
