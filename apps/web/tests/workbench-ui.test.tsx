import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { makeThreadId } from "../src/state/index.ts";
import { WorkspaceController } from "../src/transport/workspace-controller.ts";
import { SilanWorkbenchApp } from "../src/workbench/App.tsx";
import {
  DEMO_CONV_JUNE_ORDER,
  DEMO_CONV_RESTOCK,
  DEMO_SPACE_HOME,
  DEMO_SPACE_SHOP,
} from "../src/workbench/demo-seed.ts";

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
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

describe("Silan Main Workbench React 19 UI (Stage 5 #S1–#S4 = AAAA + Muse)", () => {
  it("keeps right workbench collapsed by default (#S1=A), expands on demand, and uses MRU close fallback (#S2=A)", async () => {
    const user = userEvent.setup();
    const { controller, container } = mountApp(1280);

    const rightPane = container.querySelector<HTMLElement>("[data-right-workbench]");
    expect(rightPane?.dataset.open).toBe("false");

    // Topbar right strictly contains 2 controls
    const topbarRight = container.querySelector<HTMLElement>('[data-topbar-controls="2"]');
    expect(topbarRight?.children.length).toBe(2);

    // Click PanelRight toggle to expand right workbench
    await user.click(screen.getByRole("button", { name: "展开右侧工作台" }));
    expect(rightPane?.dataset.open).toBe("true");

    // Switch tab_note_pricing -> tab_files_shop -> tab_browser_qinghe, then close browser -> MRU returns to files
    await user.click(container.querySelector<HTMLElement>('[data-right-tab="tab_files_shop"]')!);
    await user.click(container.querySelector<HTMLElement>('[data-right-tab="tab_browser_qinghe"]')!);
    expect(container.querySelector('[data-right-tab="tab_browser_qinghe"]')?.getAttribute("aria-selected")).toBe("true");

    await user.click(container.querySelector<HTMLElement>('[data-close-tab="tab_browser_qinghe"]')!);
    expect(container.querySelector('[data-right-tab="tab_files_shop"]')?.getAttribute("aria-selected")).toBe("true");

    controller.dispose();
  });

  it("renders minimal monochrome Context ring below 80%, shifts amber+% at >=80% (#S3=A), and opens 4-block popover with soft amber revoke", async () => {
    const user = userEvent.setup();
    const { controller, container } = mountApp(1280);

    const trigger = container.querySelector<HTMLElement>("[data-ctx-trigger]")!;
    expect(trigger.dataset.ctxWarn).toBe("false");
    expect(trigger.textContent).toBe("");

    // Switch to high-context 84% thread
    const urgentThreadId = makeThreadId(DEMO_SPACE_SHOP, DEMO_CONV_JUNE_ORDER);
    await user.click(container.querySelector<HTMLElement>(`[data-thread-row="${urgentThreadId}"]`)!);
    expect(trigger.dataset.ctxWarn).toBe("true");
    expect(trigger.textContent).toContain("84%");

    // Open 4-block Context Window popover & revoke standing grant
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

  it("supports Manus 2.0 3-state docking into right Live Computer View (#S4=A) with collapsible raw terminal", async () => {
    const user = userEvent.setup();
    const { controller, container } = mountApp(1280);

    // Expand collapsed live activity lip inline
    const liveTrigger = screen.getByRole("button", { name: "展开任务面板" });
    await user.click(liveTrigger);

    // Click explicit "停靠右侧" button
    const dockBtn = container.querySelector<HTMLElement>("[data-dock-right-btn]");
    expect(dockBtn).toBeTruthy();
    await user.click(dockBtn!);

    expect(controller.getSnapshot().liveDockMode).toBe("docked_right");
    expect(container.querySelector('[data-right-view="live_view"]')).toBeTruthy();
    expect(container.querySelector("[data-live-docked-strip]")).toBeTruthy();

    // Raw terminal is collapsed by default and opens on click (#S4 = A)
    expect(container.querySelector(".wb-terminal-pre")).toBeNull();
    await user.click(container.querySelector<HTMLElement>(".wb-terminal-toggle")!);
    expect(container.querySelector(".wb-terminal-pre")?.textContent).toBeTruthy();

    // Undock back to bottom dock
    await user.click(container.querySelector<HTMLElement>("[data-undock-live-btn]")!);
    expect(controller.getSnapshot().liveDockMode).toBe("collapsed");

    controller.dispose();
  });

  it("executes ApprovalCard 0ms cross-entry lock clearing sidebar pending indicator and submits Muse single-row prompt", async () => {
    const user = userEvent.setup();
    const { controller, container } = mountApp(1280);

    // Sidebar initially shows "待确认" for active restock sidechat
    const restockThreadId = makeThreadId(DEMO_SPACE_SHOP, DEMO_CONV_RESTOCK);
    const sideRow = container.querySelector<HTMLElement>(`[data-thread-row="${restockThreadId}"]`)!;
    expect(sideRow.textContent).toContain("待确认");

    // Approve the fiber card
    const approveBtn = container.querySelector<HTMLElement>('[data-approval-action="approve"]')!;
    await user.click(approveBtn);

    // Sidebar immediately clears "待确认"
    expect(sideRow.textContent).not.toContain("待确认");
    expect(controller.getSnapshot().fiberDecisions["fiber_shop_grant_01"]).toBe("settled");

    // Submit message through Muse single-row PromptBar
    const input = screen.getByLabelText("给 Silan 发消息");
    await user.type(input, "顺便帮我记一下明早核对冰袋数量{Enter}");
    expect(screen.getByText("顺便帮我记一下明早核对冰袋数量")).toBeTruthy();

    controller.dispose();
  });

  it("surfaces inline 409 ThreeWayConflictPanel in right note view and preserves adjacent SurfaceSpec block after resolution", async () => {
    const user = userEvent.setup();
    const { controller, container } = mountApp(1280);

    act(() => {
      controller.triggerSample409Conflict("note_pricing_01");
    });

    expect(container.querySelector('[data-conflict-block="blk_p1"]')).toBeTruthy();
    expect(container.querySelector('[data-surface-block="blk_surface_01"]')).toBeTruthy();

    // Keep human version
    const keepHumanBtn = container.querySelector<HTMLElement>('[data-conflict-action="keep-human"]')!;
    await user.click(keepHumanBtn);

    expect(controller.getSnapshot().notes["note_pricing_01"]?.syncState.kind).toBe("synced");
    expect(container.querySelector('[data-surface-block="blk_surface_01"]')).toBeTruthy();

    controller.dispose();
  });

  it("supports secondary views, IrreversibleForgetDialog, Settings AuthorizedDeviceListPanel, Cmd+K, and Mobile 5-Tab isomorphism", async () => {
    const user = userEvent.setup();
    const { controller, container } = mountApp(1280);

    // Desktop rail has 5 primary tabs identical to Mobile 5-icon pill nav
    const desktopTabs = Array.from(container.querySelectorAll("[data-rail-tab]")).map((el) =>
      el.getAttribute("data-rail-tab"),
    );
    const mobileTabs = Array.from(container.querySelectorAll("[data-mobile-tab]")).map((el) =>
      el.getAttribute("data-mobile-tab"),
    );
    expect(desktopTabs).toEqual(["chat", "feed", "memory", "tasks", "spaces"]);
    expect(mobileTabs).toEqual(desktopTabs);

    // Switch to Tasks tab -> verify FourControlsBoundaryBar present
    await user.click(container.querySelector<HTMLElement>('[data-rail-tab="tasks"]')!);
    expect(container.querySelector('[data-secondary-view="tasks"]')).toBeTruthy();
    expect(container.querySelector("[data-four-controls-bar]")).toBeTruthy();

    // Switch to Spaces tab -> trigger IrreversibleForgetDialog -> choose reversible "改为归档"
    await user.click(container.querySelector<HTMLElement>('[data-rail-tab="spaces"]')!);
    await user.click(container.querySelector<HTMLElement>(`[data-space-forget-trigger="${DEMO_SPACE_HOME}"]`)!);
    expect(document.querySelector("[data-irreversible-forget-dialog]")).toBeTruthy();
    await user.click(document.querySelector<HTMLElement>('[data-forget-action="archive"]')!);
    expect(controller.getSnapshot().spaces.find((s) => s.id === DEMO_SPACE_HOME)?.archived).toBe(true);

    // Open Settings -> verify AuthorizedDeviceListPanel & light revoke confirmation
    await user.click(container.querySelector<HTMLElement>('[data-rail-action="settings"]')!);
    expect(document.querySelector("[data-settings-dialog]")).toBeTruthy();
    expect(document.querySelector("[data-authorized-device-panel]")).toBeTruthy();

    await user.click(document.querySelector<HTMLElement>('[data-revoke-device="dev_ipad_shop"]')!);
    expect(document.querySelector("[data-device-revoke-dialog]")).toBeTruthy();
    await user.click(document.querySelector<HTMLElement>('[data-device-revoke-action="confirm"]')!);
    expect(controller.getSnapshot().devices.some((d) => d.deviceId === "dev_ipad_shop")).toBe(false);

    controller.dispose();
  });
});
