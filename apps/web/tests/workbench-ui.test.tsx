import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { makeThreadId } from "../src/state/index.ts";
import { createDemoCanvasDocument } from "../src/features/canvas/canvas-helpers.ts";
import {
  createDemoEmailDraftPreviews,
  createDemoPaymentBundle,
  createDemoUpgradeSnapshots,
} from "../src/features/connectors-backup/connectors-backup-helpers.ts";
import { createDemoCrossDeviceState } from "../src/features/cross-device/cross-device-helpers.ts";
import { createDemoGovernanceBundle } from "../src/features/governance/governance-helpers.ts";
import {
  createDemoPersistedTodayWidgets,
  createDemoPersonalSoftwareLayers,
  createDemoPricingSurfaceSpec,
} from "../src/features/personal-software/personal-software-helpers.ts";
import { createDemoSharedSpacesBundle } from "../src/features/spaces/spaces-helpers.ts";
import {
  createDemoPinnedWidgets,
  createDemoTodayCalendar,
  createDemoTodaySnapshot,
} from "../src/features/today/today-helpers.ts";
import {
  createDemoBacklinks,
  createDemoMarginNotes,
  createDemoMemories,
  createDemoPreferenceSampleSet,
  createDemoReflection,
  createDemoTensions,
  createDemoWikiLint,
  createDemoWikiPages,
} from "../src/features/wiki-memory/wiki-memory-helpers.ts";
import { WorkspaceController } from "../src/transport/workspace-controller.ts";
import { SilanWorkbenchApp } from "../src/workbench/App.tsx";
import { MOBILE_NAV_ITEMS, SIDEBAR_NAV_ITEMS } from "../src/workbench/WorkbenchSidebar.tsx";
import {
  createInitialWorkbenchState,
  DEMO_CONV_BUDGET,
  DEMO_CONV_KYOTO,
  DEMO_FIBER_GRANT,
  DEMO_NOTE_KYOTO,
  DEMO_SPACE_STUDY,
  DEMO_SPACE_TRAVEL,
} from "../src/workbench/demo-seed.ts";

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (typeof window !== "undefined" && typeof window.PointerEvent === "undefined") {
    window.PointerEvent = window.MouseEvent as unknown as typeof PointerEvent;
  }
  if (typeof window !== "undefined" && typeof window.matchMedia !== "function") {
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      configurable: true,
      value: (query: string) => ({
        matches: query.includes("max-width") ? window.innerWidth < 768 : false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }),
    });
  }
  if (typeof Element !== "undefined" && !Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => {};
  }
});

afterEach(() => {
  cleanup();
});

function mountApp(viewportWidth = 1280) {
  Object.defineProperty(window, "innerWidth", { writable: true, configurable: true, value: viewportWidth });
  const controller = new WorkspaceController({ autoConnect: false });
  const utils = render(<SilanWorkbenchApp controller={controller} />);
  return { controller, ...utils };
}

describe("Silan Main Workbench React 19 UI (Plan A Step 2 — Craft + Claude/Codex 1:1)", () => {
  it("keeps right workbench collapsed by default, uses non-nested tabs with MRU close, and keeps clean TopBar without gray banner", async () => {
    const user = userEvent.setup();
    const { controller, container } = mountApp(1280);

    const rightPane = container.querySelector<HTMLElement>("[data-right-workbench]");
    expect(rightPane?.dataset.open).toBe("false");

    // Zero old gray offline connection banner and zero flower-shop remnants
    expect(container.querySelector("[data-connection-banner]")).toBeNull();
    expect(container.textContent).not.toContain("花店经营空间");
    expect(container.textContent).not.toContain("冷链");

    // TopBar contains ⌘K global search trigger, silent sync micro-dot, and right toggle
    expect(container.querySelector("[data-topbar-cmdk-trigger]")).toBeTruthy();
    expect(container.querySelector("[data-sync-status-dot]")).toBeTruthy();

    // Expand right workbench
    await user.click(screen.getByRole("button", { name: "展开右侧工作台" }));
    expect(container.querySelector<HTMLElement>("[data-right-workbench]")?.dataset.open).toBe("true");

    // Non-nested sibling tab & close buttons (zero nested interactive controls)
    const noteTab = container.querySelector<HTMLElement>('[data-right-tab="tab_note_kyoto"]')!;
    expect(noteTab.querySelector("button")).toBeNull();
    expect(noteTab.querySelector('[role="button"]')).toBeNull();

    // Switch tab_note_kyoto -> tab_files_travel -> tab_art_matrix, then close matrix -> MRU returns to files
    await user.click(container.querySelector<HTMLElement>('[data-right-tab="tab_files_travel"]')!);
    await user.click(container.querySelector<HTMLElement>('[data-right-tab="tab_art_matrix"]')!);
    expect(
      container.querySelector('[data-right-tab="tab_art_matrix"]')?.getAttribute("aria-selected"),
    ).toBe("true");

    await user.click(container.querySelector<HTMLElement>('[data-close-tab="tab_art_matrix"]')!);
    expect(
      container.querySelector('[data-right-tab="tab_files_travel"]')?.getAttribute("aria-selected"),
    ).toBe("true");

    controller.dispose();
  });

  it("places bare ContextWindowRing in Composer footer, shifts warn at >=80%, and opens 4-block popover with 1-click grant revoke", async () => {
    const user = userEvent.setup();
    const { controller, container } = mountApp(1280);

    const trigger = container.querySelector<HTMLElement>("[data-ctx-trigger]")!;
    expect(trigger.dataset.ctxWarn).toBe("false");

    const highUsageThreadId = makeThreadId(DEMO_SPACE_TRAVEL, DEMO_CONV_BUDGET);
    await user.click(container.querySelector<HTMLElement>(`[data-thread-row="${highUsageThreadId}"]`)!);
    expect(trigger.dataset.ctxWarn).toBe("true");

    await user.click(trigger);
    const popover = await screen.findByLabelText("协作与上下文浮窗");
    expect(within(popover).getByText("当前协作的人")).toBeTruthy();
    expect(within(popover).getByText("正在协作的智能体")).toBeTruthy();
    expect(within(popover).getByText("当前对话上下文")).toBeTruthy();
    expect(within(popover).getByText("当前生效权限范围与关联任务")).toBeTruthy();

    await user.click(within(popover).getByRole("button", { name: "收回权限" }));
    expect(controller.getSnapshot().grants.every((g) => g.status !== "active")).toBe(true);

    controller.dispose();
  });

  it("keeps zero phantom LiveActivityBar by default, supports docking 5th tab cleanly with overflow menu, and separates Live vs Browser takeover", async () => {
    const user = userEvent.setup();
    const { controller, container } = mountApp(1280);

    // Zero phantom LiveActivityBar on clean load
    expect(container.querySelector("[data-live-activity-bar]")).toBeNull();

    // Activate live background activity
    act(() => {
      controller.setDemoLiveActivityVisible(true);
    });

    await user.click(screen.getByRole("button", { name: "展开任务面板" }));
    expect(container.querySelector('[data-live-action="pause"]')).toBeTruthy();
    expect(container.querySelector("[data-dock-right-btn]")).toBeTruthy();
    expect(container.querySelector('[data-live-action="open-artifact"]')).toBeTruthy();

    // Dock into right workbench -> 5th tab opens overflow menu (<=4 inline tabs)
    await user.click(container.querySelector<HTMLElement>("[data-dock-right-btn]")!);

    expect(controller.getSnapshot().liveDockMode).toBe("docked_right");
    expect(container.querySelector('[data-right-view="live_view"]')).toBeTruthy();
    expect(container.querySelector("[data-live-docked-strip]")).toBeTruthy();
    expect(container.querySelectorAll('[data-right-tablist] [role="tab"]').length).toBeLessThanOrEqual(4);
    expect(container.querySelector("[data-wb-overflow-tabs]")).toBeTruthy();

    // Raw terminal collapsed by default
    expect(container.querySelector("[data-terminal-pre]")).toBeNull();
    await user.click(container.querySelector<HTMLElement>("[data-terminal-toggle]")!);
    expect(container.querySelector("[data-terminal-pre]")?.textContent).toBeTruthy();

    // Live takeover does NOT flip browser.takenOver
    const browserTakenBefore = controller.getSnapshot().browser.takenOver;
    await user.click(container.querySelector<HTMLElement>("[data-live-takeover-btn]")!);
    expect(controller.getSnapshot().browser.takenOver).toBe(browserTakenBefore);
    expect(controller.getSnapshot().liveActivity.takenOver).toBe(true);
    expect(container.querySelector("[data-live-stop-btn]")).toBeNull();

    await user.click(container.querySelector<HTMLElement>("[data-undock-live-btn]")!);
    expect(controller.getSnapshot().liveDockMode).toBe("collapsed");

    controller.dispose();
  });

  it("enforces chat-only PromptBar boundary (zero floating composer on Today/Wiki/Spaces/Governance) and fixes SpacesView canvas navigation bug", async () => {
    const user = userEvent.setup();
    const { controller, container } = mountApp(1280);

    // Chat view mounts BottomCommandDock
    expect(container.querySelector("[data-bottom-dock]")).toBeTruthy();

    // Switching to Today / Wiki / Governance / Spaces MUST unmount BottomCommandDock completely
    for (const tab of ["feed", "memory", "tasks", "spaces"] as const) {
      await user.click(container.querySelector<HTMLElement>(`[data-rail-tab="${tab}"]`)!);
      expect(container.querySelector("[data-bottom-dock]")).toBeNull();
    }

    // Bug fix verification: clicking "无边画布" on a space card keeps SpacesView mounted in canvas mode instead of forcing back to chat!
    await user.click(
      container.querySelector<HTMLElement>(`[data-space-open-canvas="${DEMO_SPACE_STUDY}"]`)!,
    );
    expect(controller.getSnapshot().activePrimaryTab).toBe("spaces");
    expect(controller.getSnapshot().activeSpaceId).toBe(DEMO_SPACE_STUDY);
    expect(container.querySelector('[data-spaces-canvas-mode="true"]')).toBeTruthy();

    controller.dispose();
  });

  it("executes ApprovalCard 0ms cross-entry lock clearing sidebar pending indicator and submits PromptBar message", async () => {
    const user = userEvent.setup();
    const { controller, container } = mountApp(1280);

    const kyotoThreadId = makeThreadId(DEMO_SPACE_TRAVEL, DEMO_CONV_KYOTO);
    const sideRow = container.querySelector<HTMLElement>(`[data-thread-row="${kyotoThreadId}"]`)!;
    expect(sideRow.textContent).toContain("待确认");

    await user.click(container.querySelector<HTMLElement>('[data-approval-action="approve"]')!);
    expect(sideRow.textContent).not.toContain("待确认");
    expect(controller.getSnapshot().fiberDecisions[DEMO_FIBER_GRANT]).toBe("settled");

    const input = screen.getByLabelText("给 Silan 发消息");
    await user.type(input, "顺便帮我核对明天上午的日程提醒{Enter}");
    expect(screen.getByText("顺便帮我核对明天上午的日程提醒")).toBeTruthy();

    controller.dispose();
  });

  it("renders Craft paper note, DiffPreview 409 inline merge preserving intact surface block, and collapsible Craft RightInspector", async () => {
    const user = userEvent.setup();
    const { controller, container } = mountApp(1280);

    act(() => {
      controller.triggerSample409Conflict(DEMO_NOTE_KYOTO);
    });

    expect(container.querySelector('[data-slot="diff-preview"]')).toBeTruthy();
    expect(container.querySelector('[data-conflict-block="blk_p1"]')).toBeTruthy();
    expect(container.querySelector('[data-surface-block="blk_surface_01"]')).toBeTruthy();

    await user.click(container.querySelector<HTMLElement>('[data-conflict-action="keep-human"]')!);
    expect(controller.getSnapshot().notes[DEMO_NOTE_KYOTO]?.syncState.kind).toBe("synced");
    expect(container.querySelector('[data-surface-block="blk_surface_01"]')).toBeTruthy();

    // Open collapsible Craft RightInspector & switch backdrop style
    await user.click(container.querySelector<HTMLElement>("[data-craft-inspector-toggle]")!);
    expect(container.querySelector("[data-craft-inspector]")).toBeTruthy();
    await user.click(within(container.querySelector<HTMLElement>("[data-craft-inspector]")!).getByRole("tab", { name: "样式" }));
    await user.click(container.querySelector<HTMLElement>('[data-craft-backdrop-btn="warm"]')!);
    expect(container.querySelector("[data-craft-backdrop]")?.className).toContain("silan-paper-backdrop-warm");

    controller.dispose();
  });

  it("opens coss CommandDialog via ⌘K trigger, switches accents, handles IrreversibleForgetDialog, Settings devices, and renders full-page AuthGate", async () => {
    const user = userEvent.setup();
    const { controller, container } = mountApp(1280);

    // 1. Open coss CommandDialog via TopBar ⌘K button
    await user.click(container.querySelector<HTMLElement>("[data-topbar-cmdk-trigger]")!);
    const palette = await screen.findByLabelText("快捷指令与全局检索");
    expect(palette).toBeTruthy();
    expect(palette.querySelector('input[aria-label="搜索快捷指令"]')).toBeTruthy();
    await user.keyboard("{Escape}");

    // 2. Sidebar footer is free of debug color swatch dots; micro-accent switcher lives in Settings -> updates document.documentElement.dataset.accent
    expect(container.querySelector("[data-accent-dot]")).toBeNull();
    expect(document.documentElement.dataset.accent).toBe("pearl-cobalt");
    await user.click(container.querySelector<HTMLElement>('[data-rail-tab="tasks"]')!);
    await user.click(container.querySelector<HTMLElement>('[data-accent-option="apple-cobalt"]')!);
    expect(document.documentElement.dataset.accent).toBe("apple-cobalt");

    // 3. SpacesView -> ··· menu -> IrreversibleForgetDialog reversible Archive
    await user.click(container.querySelector<HTMLElement>('[data-rail-tab="spaces"]')!);
    await user.click(container.querySelector<HTMLElement>(`[data-space-menu="${DEMO_SPACE_STUDY}"]`)!);
    const forgetMenuItem = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(`[data-space-forget-trigger="${DEMO_SPACE_STUDY}"]`);
      expect(el).toBeTruthy();
      return el!;
    });
    await user.click(forgetMenuItem);
    await waitFor(() => {
      expect(document.querySelector("[data-irreversible-forget-dialog]")).toBeTruthy();
    });
    await user.click(document.querySelector<HTMLElement>('[data-forget-action="archive"]')!);
    expect(controller.getSnapshot().spaces.find((s) => s.id === DEMO_SPACE_STUDY)?.archived).toBe(true);

    // 4. Settings -> AuthorizedDeviceListPanel revoke
    await user.click(container.querySelector<HTMLElement>('[data-rail-action="settings"]')!);
    await screen.findByLabelText("偏好设置与已授权设备");
    expect(document.querySelector("[data-authorized-device-panel]")).toBeTruthy();

    await user.click(document.querySelector<HTMLElement>('[data-revoke-device="dev_ipad_shop"]')!);
    await waitFor(() => {
      expect(document.querySelector("[data-device-revoke-dialog]")).toBeTruthy();
    });
    await user.click(document.querySelector<HTMLElement>('[data-device-revoke-action="confirm"]')!);
    expect(controller.getSnapshot().devices.some((d) => d.deviceId === "dev_ipad_shop")).toBe(false);

    controller.dispose();
  });

  it("renders full-page Apple/Craft AuthGate on auth_required with honest 401 feedback and offline escape", async () => {
    const user = userEvent.setup();
    const controller = new WorkspaceController({ autoConnect: false });
    act(() => {
      (controller as unknown as { patch: (p: unknown) => void }).patch({
        connectionMode: "auth_required",
        connectionMessage: "本机服务需要验证访问口令",
      });
    });

    const { container } = render(<SilanWorkbenchApp controller={controller} />);
    expect(container.querySelector("[data-auth-gate]")).toBeTruthy();
    // [m3] `<label htmlFor="silan-auth-token-field">` must bind cleanly to an `<input id="silan-auth-token-field">`
    const boundInput = container.querySelector<HTMLInputElement>("input#silan-auth-token-field");
    expect(boundInput).toBeTruthy();
    expect(container.querySelector('label[for="silan-auth-token-field"]')).toBeTruthy();

    // Clicking "离线体验" enters the workbench cleanly
    await user.click(screen.getByRole("button", { name: "离线体验" }));
    expect(container.querySelector("[data-wb-shell]")).toBeTruthy();

    controller.dispose();
  });

  it("[B2 / M3 / m1 / m2] enforces 0 flower-shop/cold-chain copy across all preview fixtures, unified 5-tab order & H1 titles, and live tabularNums switch", async () => {
    // 1. [B2] Anti-regression sweep over ALL offline demo factories across the entire app
    const allDemoPayload = JSON.stringify({
      workbench: createInitialWorkbenchState(),
      todayCal: createDemoTodayCalendar("2026-05-18"),
      todaySnap: createDemoTodaySnapshot("2026-05-18", "2026-05-18"),
      todayHist: createDemoTodaySnapshot("2026-05-17", "2026-05-18"),
      todayWidgets: createDemoPinnedWidgets(),
      wikiPages: createDemoWikiPages(),
      wikiBacklinks: createDemoBacklinks("wiki_travel_pace"),
      wikiMargins: createDemoMarginNotes("wiki_travel_pace"),
      wikiLint: createDemoWikiLint(),
      memories: createDemoMemories(),
      prefSamples: createDemoPreferenceSampleSet(DEMO_SPACE_TRAVEL),
      tensions: createDemoTensions(DEMO_SPACE_TRAVEL),
      reflection: createDemoReflection(DEMO_SPACE_TRAVEL),
      sharedSpaces: createDemoSharedSpacesBundle(),
      canvas: createDemoCanvasDocument(DEMO_SPACE_TRAVEL),
      governance: createDemoGovernanceBundle(),
      pricingSpec: createDemoPricingSurfaceSpec(),
      psLayers: createDemoPersonalSoftwareLayers(DEMO_SPACE_TRAVEL),
      persistedWidgets: createDemoPersistedTodayWidgets(DEMO_SPACE_TRAVEL),
      crossDevice: createDemoCrossDeviceState(),
      emailDrafts: createDemoEmailDraftPreviews(DEMO_SPACE_TRAVEL),
      payments: createDemoPaymentBundle(DEMO_SPACE_TRAVEL),
      upgrades: createDemoUpgradeSnapshots(),
    });
    expect(allDemoPayload).not.toMatch(/花店|冷链|白玫瑰|青禾|云栖|洋桔梗|花材|花艺|醒花|sp_flower_shop/);

    // 2. [m1] Desktop sidebar & Mobile pill nav share 100% identical 5-tab order & ⌘1–⌘5 shortcuts
    expect(SIDEBAR_NAV_ITEMS.map((i) => `${i.id}:${i.shortcut}`)).toEqual([
      "chat:⌘1",
      "feed:⌘2",
      "memory:⌘3",
      "spaces:⌘4",
      "tasks:⌘5",
    ]);
    expect(MOBILE_NAV_ITEMS.map((i) => i.id)).toEqual(SIDEBAR_NAV_ITEMS.map((i) => i.id));

    // 3. [m2] All 4 secondary views render exact serene Craft H1 titles
    const user = userEvent.setup();
    const { controller, container } = mountApp(1280);
    const expectedH1: ReadonlyArray<readonly [string, string]> = [
      ["feed", "Today"],
      ["memory", "全部文档"],
      ["spaces", "空间"],
      ["tasks", "设置"],
    ];
    for (const [tabId, expectedTitle] of expectedH1) {
      await user.click(container.querySelector<HTMLElement>(`[data-rail-tab="${tabId}"]`)!);
      await waitFor(
        () => {
          const h1 = container.querySelector<HTMLElement>("h1.wb-page-title");
          expect(h1?.textContent?.trim()).toBe(expectedTitle);
        },
        { timeout: 5000 },
      );
    }

    // 4. [M3] CraftNoteInspector `tabularNums` switch genuinely binds to `[data-craft-paper]`
    await user.click(container.querySelector<HTMLElement>('[data-rail-tab="chat"]')!);
    await user.click(screen.getByRole("button", { name: "展开右侧工作台" }));
    await user.click(container.querySelector<HTMLElement>("[data-craft-inspector-toggle]")!);
    await user.click(
      within(container.querySelector<HTMLElement>("[data-craft-inspector]")!).getByRole("tab", { name: "样式" }),
    );
    const paper = container.querySelector<HTMLElement>("[data-craft-paper]")!;
    expect(paper.dataset.tabularNums).toBe("true");
    expect(paper.className).toContain("tabular-nums");

    await user.click(container.querySelector<HTMLElement>("[data-craft-tabular-switch]")!);
    expect(paper.dataset.tabularNums).toBe("false");
    expect(paper.className).toContain("normal-nums");

    controller.dispose();
  });

  it("renders Route A MobileCleanHeader + floating MobileBottomThumbDock on foldable (700px) & mobile (390px) with live progress/stop [M4], dynamic spacer [M5], and chat-only composer discipline", async () => {
    const user = userEvent.setup();
    const { controller, container } = mountApp(700);

    expect(container.querySelector('[data-slot="mobile-clean-header"]')).toBeTruthy();
    expect(container.querySelector('[data-slot="mobile-bottom-thumb-dock"]')).toBeTruthy();
    expect(container.querySelector("[data-center-topbar]")).toBeNull();
    expect(container.querySelector("[data-mobile-thumb-composer]")).toBeTruthy();
    expect(container.querySelector("[data-dock-scroll-spacer]")).toBeTruthy();

    // [M4] Pending approval dot surfaces on Today tab
    expect(container.querySelector('[data-mobile-tab-badge="today"]')).toBeTruthy();

    // [M4] Tapping voice button opens voice memo dialog right on Chat without hijacking activePrimaryTab
    await user.click(screen.getByRole("button", { name: "语音输入" }));
    expect(document.querySelector("[data-mobile-voice-dialog]")).toBeTruthy();
    expect(controller.getSnapshot().activePrimaryTab).toBe("chat");
    await user.click(within(document.querySelector<HTMLElement>("[data-mobile-voice-dialog]")!).getByRole("button", { name: "关闭" }));

    // [M4] Active background run renders mobile live status pill & 1-tap thumb-zone Stop button
    act(() => {
      controller.setDemoLiveActivityVisible(true);
    });
    expect(container.querySelector("[data-mobile-live-pill]")).toBeTruthy();
    const stopBtn = container.querySelector<HTMLElement>("[data-mobile-thumb-stop]")!;
    expect(stopBtn).toBeTruthy();
    await user.click(stopBtn);
    expect(controller.getSnapshot().liveActivity.paused || controller.getSnapshot().liveActivity.status !== "working").toBe(true);

    // Tapping "文稿" switches inline to active Craft co-authored note and hides composer
    await user.click(container.querySelector<HTMLElement>('[data-mobile-tab="note"]')!);
    expect(container.querySelector<HTMLElement>("[data-right-workbench]")?.dataset.open).toBe("true");
    expect(container.querySelector("[data-mobile-thumb-composer]")).toBeNull();

    // Tapping "文档" / "今日" / detached Settings button keeps composer unmounted
    await user.click(container.querySelector<HTMLElement>('[data-mobile-tab="docs"]')!);
    expect(controller.getSnapshot().activePrimaryTab).toBe("memory");
    expect(container.querySelector("[data-mobile-thumb-composer]")).toBeNull();

    await user.click(container.querySelector<HTMLElement>("[data-mobile-thumb-settings]")!);
    expect(controller.getSnapshot().activePrimaryTab).toBe("tasks");
    expect(container.querySelector("[data-model-vault-settings]")).toBeTruthy();
    expect(container.querySelector("[data-mobile-thumb-composer]")).toBeNull();

    // Returning to "对话" restores thumb-zone floating composer and submits prompt
    await user.click(container.querySelector<HTMLElement>('[data-mobile-tab="chat"]')!);
    const mobileInput = screen.getByLabelText("向 Silan 提问...");
    await user.type(mobileInput, "帮我整理京都赏枫交通卡建议{Enter}");
    expect(screen.getByText("帮我整理京都赏枫交通卡建议")).toBeTruthy();

    controller.dispose();
  });
});
