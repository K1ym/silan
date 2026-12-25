import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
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
  it("keeps right workbench collapsed by default (#S1=A), uses non-nested tabs with MRU close (#S2=A, M-5), and uses natural Chinese copy (M-2)", async () => {
    const user = userEvent.setup();
    const { controller, container } = mountApp(1280);

    const rightPane = container.querySelector<HTMLElement>("[data-right-workbench]");
    expect(rightPane?.dataset.open).toBe("false");

    // [M-2] Natural Chinese immediate-approval copy (zero internal jargon)
    expect(container.textContent).toContain("有 1 项需要你现在确认");
    expect(container.textContent).not.toContain("豁免合批等待");

    // Topbar right strictly contains 2 controls
    const topbarRight = container.querySelector<HTMLElement>('[data-topbar-controls="2"]');
    expect(topbarRight?.children.length).toBe(2);

    // Expand right workbench
    await user.click(screen.getByRole("button", { name: "展开右侧工作台" }));
    expect(rightPane?.dataset.open).toBe("true");

    // [M-5] Tab and close buttons are siblings (ZERO nested interactive controls)
    const noteTab = container.querySelector<HTMLElement>('[data-right-tab="tab_note_pricing"]')!;
    expect(noteTab.querySelector("button")).toBeNull();
    expect(noteTab.querySelector('[role="button"]')).toBeNull();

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

    const urgentThreadId = makeThreadId(DEMO_SPACE_SHOP, DEMO_CONV_JUNE_ORDER);
    await user.click(container.querySelector<HTMLElement>(`[data-thread-row="${urgentThreadId}"]`)!);
    expect(trigger.dataset.ctxWarn).toBe("true");
    expect(trigger.textContent).toContain("84%");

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

  it("preserves Pause + Dock + Open Artifact in expanded LiveActivityBar (M-4), docks 5th tab cleanly with overflow menu (M-3), and wires Live takeover separately from Browser (M-7)", async () => {
    const user = userEvent.setup();
    const { controller, container } = mountApp(1280);

    // Expand collapsed live activity lip inline
    await user.click(screen.getByRole("button", { name: "展开任务面板" }));

    // [M-4] All 3 inline actions remain available simultaneously
    expect(container.querySelector('[data-live-action="pause"]')).toBeTruthy();
    expect(container.querySelector("[data-dock-right-btn]")).toBeTruthy();
    expect(container.querySelector('[data-live-action="open-artifact"]')).toBeTruthy();

    // Dock into right workbench -> 5th tab opens overflow menu (<=4 inline tabs, zero half-cut chars!)
    await user.click(container.querySelector<HTMLElement>("[data-dock-right-btn]")!);

    expect(controller.getSnapshot().liveDockMode).toBe("docked_right");
    expect(container.querySelector('[data-right-view="live_view"]')).toBeTruthy();
    expect(container.querySelector("[data-live-docked-strip]")).toBeTruthy();
    expect(container.querySelectorAll('[role="tab"]').length).toBeLessThanOrEqual(4);
    expect(container.querySelector("[data-wb-overflow-tabs]")).toBeTruthy();

    // Raw terminal collapsed by default (#S4 = A)
    expect(container.querySelector(".wb-terminal-pre")).toBeNull();
    await user.click(container.querySelector<HTMLElement>(".wb-terminal-toggle")!);
    expect(container.querySelector(".wb-terminal-pre")?.textContent).toBeTruthy();

    // [M-7] Live takeover does NOT flip browser.takenOver!
    const browserTakenBefore = controller.getSnapshot().browser.takenOver;
    await user.click(container.querySelector<HTMLElement>("[data-live-takeover-btn]")!);
    expect(controller.getSnapshot().browser.takenOver).toBe(browserTakenBefore);
    expect(controller.getSnapshot().liveActivity.takenOver).toBe(true);
    // Paused/taken-over hides Pause button
    expect(container.querySelector("[data-live-stop-btn]")).toBeNull();

    await user.click(container.querySelector<HTMLElement>("[data-undock-live-btn]")!);
    expect(controller.getSnapshot().liveDockMode).toBe("collapsed");

    controller.dispose();
  });

  it("executes ApprovalCard 0ms cross-entry lock clearing sidebar pending indicator and submits Muse single-row prompt", async () => {
    const user = userEvent.setup();
    const { controller, container } = mountApp(1280);

    const restockThreadId = makeThreadId(DEMO_SPACE_SHOP, DEMO_CONV_RESTOCK);
    const sideRow = container.querySelector<HTMLElement>(`[data-thread-row="${restockThreadId}"]`)!;
    expect(sideRow.textContent).toContain("待确认");

    await user.click(container.querySelector<HTMLElement>('[data-approval-action="approve"]')!);
    expect(sideRow.textContent).not.toContain("待确认");
    expect(controller.getSnapshot().fiberDecisions["fiber_shop_grant_01"]).toBe("settled");

    const input = screen.getByLabelText("给 Silan 发消息");
    await user.type(input, "顺便帮我记一下明早核对冰袋数量{Enter}");
    expect(screen.getByText("顺便帮我记一下明早核对冰袋数量")).toBeTruthy();

    controller.dispose();
  });

  it("surfaces inline 409 ThreeWayConflictPanel in right note view and preserves adjacent calculator block after resolution", async () => {
    const user = userEvent.setup();
    const { controller, container } = mountApp(1280);

    act(() => {
      controller.triggerSample409Conflict("note_pricing_01");
    });

    expect(container.querySelector('[data-conflict-block="blk_p1"]')).toBeTruthy();
    expect(container.querySelector('[data-surface-block="blk_surface_01"]')).toBeTruthy();

    await user.click(container.querySelector<HTMLElement>('[data-conflict-action="keep-human"]')!);
    expect(controller.getSnapshot().notes["note_pricing_01"]?.syncState.kind).toBe("synced");
    expect(container.querySelector('[data-surface-block="blk_surface_01"]')).toBeTruthy();

    controller.dispose();
  });

  it("supports secondary views, IrreversibleForgetDialog, Settings AuthorizedDeviceListPanel, Cmd+K role=list (M-5), and Mobile 5-Tab isomorphism", async () => {
    const user = userEvent.setup();
    const { controller, container } = mountApp(1280);

    const desktopTabs = Array.from(container.querySelectorAll("[data-rail-tab]")).map((el) =>
      el.getAttribute("data-rail-tab"),
    );
    const mobileTabs = Array.from(container.querySelectorAll("[data-mobile-tab]")).map((el) =>
      el.getAttribute("data-mobile-tab"),
    );
    expect(desktopTabs).toEqual(["chat", "feed", "memory", "tasks", "spaces"]);
    expect(mobileTabs).toEqual(desktopTabs);

    // Open Cmd+K via sidebar button -> verify compliant role="list"
    await user.click(screen.getByText("快速跳转与指令"));
    const palette = await screen.findByLabelText("快捷指令与跳转");
    expect(palette.querySelector('[role="list"]')).toBeTruthy();
    expect(palette.querySelector('[role="listbox"]')).toBeNull();
    expect(palette.textContent).not.toContain("409");
    await user.click(await within(palette).findByRole("button", { name: "关闭" }));

    await user.click(container.querySelector<HTMLElement>('[data-rail-tab="tasks"]')!);
    expect(container.querySelector('[data-secondary-view="tasks"]')).toBeTruthy();
    expect(container.querySelector("[data-four-controls-bar]")).toBeTruthy();

    await user.click(container.querySelector<HTMLElement>('[data-rail-tab="spaces"]')!);
    await user.click(container.querySelector<HTMLElement>(`[data-space-forget-trigger="${DEMO_SPACE_HOME}"]`)!);
    await waitFor(() => {
      expect(document.querySelector("[data-irreversible-forget-dialog]")).toBeTruthy();
    });
    await user.click(document.querySelector<HTMLElement>('[data-forget-action="archive"]')!);
    expect(controller.getSnapshot().spaces.find((s) => s.id === DEMO_SPACE_HOME)?.archived).toBe(true);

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

  it("renders 待确认 indicator on main_inbox thread row when pending approval exists and clears on settle", async () => {
    const user = userEvent.setup();
    const { controller, container } = mountApp(1280);
    const snap = controller.getSnapshot();
    const mainThread = snap.threads.find((t) => t.kind === "main_inbox")!;
    const sideApproval = snap.threads
      .flatMap((t) => t.messages)
      .find((m) => m.approval?.kind === "grant_or_action")!.approval!;

    // Register and attach a pending approval to main_inbox so SidebarList displays 待确认 and settles cleanly via ledger
    act(() => {
      controller.ledger.registerApprovalCard(
        mainThread.spaceId,
        mainThread.conversationId,
        {
          fiberId: "fiber_main_pending_01",
          kind: "confirmation",
          summary: sideApproval.question,
          approvalHorizon: { kind: "once_this_turn", promotesToStandingGrant: false },
        },
        Date.now(),
      );
      const cur = controller.getSnapshot();
      (controller as unknown as { patch: (p: unknown) => void }).patch({
        activeThreadId: mainThread.id,
        threads: cur.threads.map((t) =>
          t.id === mainThread.id
            ? {
                ...t,
                messages: [
                  ...t.messages,
                  {
                    id: "m_main_pending_1",
                    kind: "assistant_deep" as const,
                    timestampLabel: "刚刚",
                    approval: { ...sideApproval, fiberId: "fiber_main_pending_01" },
                  },
                ],
              }
            : t,
        ),
      });
    });

    const mainRow = container.querySelector<HTMLElement>(`[data-thread-row="${mainThread.id}"]`)!;
    expect(mainRow.textContent).toContain("待确认");

    await user.click(container.querySelector<HTMLElement>('[data-fiber-id="fiber_main_pending_01"] [data-approval-action="approve"]')!);
    expect(mainRow.textContent).not.toContain("待确认");

    controller.dispose();
  });

  it("[Minor-1] resets RightNoteView local edit draft when switching between notes", async () => {
    const user = userEvent.setup();
    const { controller, container } = mountApp(1280);

    // Open right workbench on note 1 and start editing paragraph with unsaved draft
    await user.click(container.querySelector<HTMLElement>("[data-right-toggle]")!);
    await user.click(container.querySelector<HTMLElement>("[data-edit-note-btn]")!);
    const editor = screen.getByLabelText("编辑动态笔记段落");
    await user.clear(editor);
    await user.type(editor, "笔记A未保存草稿");

    // Add & switch to a second note tab -> RightNoteView remounts cleanly with zero stale draft from note A
    await user.click(container.querySelector<HTMLElement>("[data-wb-add-tab]")!);
    await user.click(await screen.findByRole("menuitem", { name: "新建动态笔记" }));

    expect(screen.queryByLabelText("编辑动态笔记段落")).toBeNull();
    expect(container.querySelector("[data-note-body]")?.textContent).not.toContain("笔记A未保存草稿");

    controller.dispose();
  });
});
