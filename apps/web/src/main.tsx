import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./workbench/workbench.css";
import "./features/w3a-features.css";
import "./features/w3b-features.css";
import { SILAN_ACCENT_PRESETS, type AccentPresetId } from "@silan/ui/foundation";
import { makeThreadId } from "./state/index.ts";
import { WorkspaceController } from "./transport/workspace-controller.ts";
import { SilanWorkbenchApp } from "./workbench/App.tsx";
import {
  DEMO_CONV_BUDGET,
  DEMO_CONV_KYOTO,
  DEMO_CONV_MAIN,
  DEMO_NOTE_KYOTO,
  DEMO_SPACE_TRAVEL,
} from "./workbench/demo-seed.ts";

const VALID_ACCENT_IDS = new Set<string>(SILAN_ACCENT_PRESETS.map((p) => p.id));

function hydratePersistedPreferences(controller: WorkspaceController): void {
  if (typeof window === "undefined") return;
  try {
    const savedTheme = window.localStorage.getItem("silan.ui.theme");
    if (savedTheme === "dark" || savedTheme === "light") {
      controller.setTheme(savedTheme);
    }
    const savedAccent = window.localStorage.getItem("silan.ui.accent");
    if (savedAccent && VALID_ACCENT_IDS.has(savedAccent)) {
      controller.setAccent(savedAccent as AccentPresetId);
    }
  } catch {
    // Ignore localStorage restrictions.
  }
}

function applyOptionalPreviewQuery(controller: WorkspaceController): boolean {
  if (typeof window === "undefined") return false;
  const params = new URLSearchParams(window.location.search);
  const preview = params.get("preview") === "1";

  const theme = params.get("theme");
  if (theme === "dark" || theme === "light") {
    controller.setTheme(theme);
  }
  const accent = params.get("accent");
  if (accent && VALID_ACCENT_IDS.has(accent)) {
    controller.setAccent(accent as AccentPresetId);
  }
  const motion = params.get("motion");
  if (motion === "reduced" || motion === "full") {
    controller.setMotion(motion);
  }
  const thread = params.get("thread");
  if (thread === "main") {
    controller.selectThread(makeThreadId(DEMO_SPACE_TRAVEL, DEMO_CONV_MAIN));
  } else if (thread === "urgent") {
    controller.selectThread(makeThreadId(DEMO_SPACE_TRAVEL, DEMO_CONV_BUDGET));
  } else if (thread === "sidechat") {
    controller.selectThread(makeThreadId(DEMO_SPACE_TRAVEL, DEMO_CONV_KYOTO));
  }
  if (params.get("right") === "open") {
    controller.toggleRightWorkbench(true);
  }
  const rightTab = params.get("tab");
  if (rightTab) {
    controller.openRightTab(rightTab);
  }
  if (params.get("inspector") === "open") {
    controller.toggleRightWorkbench(true);
    controller.setCraftInspectorOpen(true);
  }
  if (params.get("cmdk") === "open") {
    controller.setCommandPaletteOpen(true);
  }
  if (params.get("live") === "1") {
    controller.setDemoLiveActivityVisible(true);
  }
  if (params.get("dock") === "right") {
    controller.setDemoLiveActivityVisible(true);
    controller.setLiveDockMode("docked_right");
  }
  if (params.get("conflict") === "1") {
    controller.triggerSample409Conflict(DEMO_NOTE_KYOTO);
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
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).get("preview") === "1";

const controller = new WorkspaceController({
  autoConnect: !isPreviewMode,
});

hydratePersistedPreferences(controller);
applyOptionalPreviewQuery(controller);

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <SilanWorkbenchApp controller={controller} />
    </StrictMode>,
  );
}
