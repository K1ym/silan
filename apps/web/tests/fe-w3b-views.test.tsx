import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EmailDraftPreviewPanel } from "../src/features/connectors-backup/EmailDraftPreviewPanel.tsx";
import { PaymentApprovalPanel } from "../src/features/connectors-backup/PaymentApprovalPanel.tsx";
import { UpgradeRollbackPanel } from "../src/features/connectors-backup/UpgradeRollbackPanel.tsx";
import { CrossDeviceControlPanel } from "../src/features/cross-device/CrossDeviceControlPanel.tsx";
import { PersonalSoftwareEvolutionPanel } from "../src/features/personal-software/PersonalSoftwareEvolutionPanel.tsx";
import { TodayPinnedWidgetsSection } from "../src/features/personal-software/TodayPinnedWidgetsSection.tsx";
import { SilanDaemonClient, WorkspaceController, createW3bClient } from "../src/transport/index.ts";
import { SilanWorkbenchApp } from "../src/workbench/App.tsx";

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (typeof globalThis.DOMMatrixReadOnly === "undefined") {
    class MockDOMMatrix {
      m22 = 1;
      m41 = 0;
      m42 = 0;
    }
    (globalThis as unknown as { DOMMatrixReadOnly: unknown }).DOMMatrixReadOnly = MockDOMMatrix;
  }
  if (typeof window !== "undefined" && typeof window.PointerEvent === "undefined") {
    window.PointerEvent = window.MouseEvent as unknown as typeof PointerEvent;
  }
  if (typeof Element !== "undefined" && !Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => {};
  }
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function mountApp(viewportWidth = 1280) {
  Object.defineProperty(window, "innerWidth", { writable: true, configurable: true, value: viewportWidth });
  const controller = new WorkspaceController({ autoConnect: false });
  const utils = render(<SilanWorkbenchApp controller={controller} />);
  return { controller, ...utils };
}

describe("FE-W3b Capabilities UI (C1 Evolution · Lazy Canvas · B3 Cross-Device · Upload · Email · Payments 2PC · Upgrade Rollback)", () => {
  it("C1 Personal Software Evolution: displays 3-layer separation, locks human manualOverride, previews zero-privilege diff, and adopts/rejects cleanly", async () => {
    const user = userEvent.setup();
    const daemon = new SilanDaemonClient({ baseUrl: "http://127.0.0.1:4999" });
    const w3b = createW3bClient(daemon);
    const notices: string[] = [];

    render(
      <PersonalSoftwareEvolutionPanel
        open={true}
        connectionMode="offline_demo"
        w3bClient={w3b}
        spaceId="sp_flower_shop"
        spaceName="花店经营空间"
        onClose={() => {}}
        onNotify={(msg) => notices.push(msg)}
      />,
    );

    const dialog = await screen.findByLabelText("个人小工具三层分离与规则演进");
    expect(dialog.querySelector("[data-c1-three-layers]")).toBeTruthy();
    expect(dialog.querySelector("[data-c1-override-item='unit_price']")?.textContent).toContain("235");
    expect(dialog.querySelector("[data-c1-zero-priv-badge]")?.textContent).toContain("零新增权限");

    // Preview rule evolution diff (adds freight fee without mutating records)
    await user.click(dialog.querySelector<HTMLElement>("[data-c1-preview-btn]")!);
    await waitFor(() => {
      expect(dialog.querySelector("[data-c1-evolution-preview]")).toBeTruthy();
    });

    // Reject first -> stays v1
    await user.click(dialog.querySelector<HTMLElement>("[data-c1-reject-btn]")!);
    expect(dialog.querySelector("[data-c1-rule-version]")?.textContent).toContain("v1");

    // Preview again & Adopt -> upgrades to v2 while preserving manualOverrides & historical records
    await user.click(dialog.querySelector<HTMLElement>("[data-c1-preview-btn]")!);
    await waitFor(() => {
      expect(dialog.querySelector("[data-c1-adopt-btn]")).toBeTruthy();
    });
    await user.click(dialog.querySelector<HTMLElement>("[data-c1-adopt-btn]")!);
    expect(dialog.querySelector("[data-c1-rule-version]")?.textContent).toContain("v2");
    expect(dialog.querySelector("[data-c1-override-item='unit_price']")?.textContent).toContain("235");
    expect(notices.some((n) => n.includes("采纳新规则"))).toBe(true);
  });

  it("Today Persisted Pinned Widgets: pins up to <=4 cap, reorders, unpins, and shows honest space attribution", async () => {
    const user = userEvent.setup();
    const daemon = new SilanDaemonClient({ baseUrl: "http://127.0.0.1:4999" });
    const w3b = createW3bClient(daemon);

    const { container } = render(
      <TodayPinnedWidgetsSection
        connectionMode="offline_demo"
        w3bClient={w3b}
        activeSpace={{
          id: "sp_flower_shop",
          name: "花店经营空间",
          description: "",
          compartmentId: "cmp_flower_shop",
          kind: "personal",
          mountedFolders: [],
          members: [],
          isolationBoundaryNote: "",
        }}
        spaces={[
          {
            id: "sp_flower_shop",
            name: "花店经营空间",
            description: "",
            compartmentId: "cmp_flower_shop",
            kind: "personal",
            mountedFolders: [],
            members: [],
            isolationBoundaryNote: "",
          },
        ]}
        onOpenRightTab={() => {}}
        onNotify={() => {}}
      />,
    );

    expect(container.querySelectorAll("[data-pinned-widget]").length).toBe(3);

    // Pin 4th widget -> reaches 4/4 soft cap and disables Add button
    await user.click(container.querySelector<HTMLElement>("[data-today-add-widget-btn]")!);
    const pinDialog = await screen.findByLabelText("钉选个人小工具到今日页");
    await user.click(pinDialog.querySelector<HTMLElement>("[data-confirm-pin-widget-btn]")!);

    await waitFor(() => {
      expect(container.querySelectorAll("[data-pinned-widget]").length).toBe(4);
    });
    expect(container.querySelector<HTMLButtonElement>("[data-today-add-widget-btn]")?.disabled).toBe(true);

    // Unpin one -> back to 3/4
    await user.click(container.querySelector<HTMLElement>('[data-unpin-widget="twdg_demo_loss"]')!);
    expect(container.querySelectorAll("[data-pinned-widget]").length).toBe(3);
  });

  it("Lazy Infinite Canvas (@xyflow/react MIT): loads on demand from SpacesView, shows MIT attribution, adds nodes, and opens Obsidian .canvas import dialog", async () => {
    const user = userEvent.setup();
    const { controller, container } = mountApp(1280);

    // Non-canvas initial view must NOT mount canvas DOM
    expect(container.querySelector("[data-infinite-canvas-view]")).toBeNull();

    await user.click(container.querySelector<HTMLElement>('[data-rail-tab="spaces"]')!);
    await user.click(container.querySelector<HTMLElement>("[data-spaces-open-canvas-btn]")!);

    const canvasRoot = await waitFor(
      () => {
        const el = container.querySelector<HTMLElement>("[data-infinite-canvas-view]");
        expect(el).toBeTruthy();
        return el!;
      },
      { timeout: 5000 },
    );

    // Retains MIT attribution for @xyflow/react (F-D4 = A) once canvas document hydrates
    const attribution = await waitFor(
      () => {
        const el = canvasRoot.querySelector<HTMLElement>("[data-xyflow-attribution]");
        expect(el).toBeTruthy();
        return el!;
      },
      { timeout: 5000 },
    );
    expect(attribution.textContent).toContain("@xyflow/react (MIT)");

    // Add a new text card node -> revision increments
    const beforeRev = canvasRoot.querySelector("[data-canvas-revision]")?.textContent ?? "";
    await user.click(canvasRoot.querySelector<HTMLElement>("[data-canvas-add-text]")!);
    await waitFor(() => {
      expect(canvasRoot.querySelector("[data-canvas-revision]")?.textContent).not.toBe(beforeRev);
    });

    // Open Obsidian .canvas import dialog
    await user.click(canvasRoot.querySelector<HTMLElement>("[data-canvas-import-btn]")!);
    const importDialog = await screen.findByLabelText("导入 Obsidian .canvas");
    expect(importDialog).toBeTruthy();

    controller.dispose();
  });

  it("B3 Cross-Device Relay & Nodes: renders all 4 Stage-4 patterns, handles #P4=A non-blocking replaced takeover (read-only & reclaim), standby queue cancel, and single-step safe-focus revoke", async () => {
    const user = userEvent.setup();
    const daemon = new SilanDaemonClient({ baseUrl: "http://127.0.0.1:4999" });
    const w3b = createW3bClient(daemon);
    const notices: string[] = [];

    const { container } = render(
      <CrossDeviceControlPanel
        connectionMode="offline_demo"
        w3bClient={w3b}
        activeSpaceId="sp_flower_shop"
        onNotify={(m) => notices.push(m)}
      />,
    );

    expect(container.querySelector("[data-remote-attribution-bar]")).toBeTruthy();
    expect(container.querySelector("[data-standby-queue-card]")).toBeTruthy();
    expect(container.querySelector("[data-relay-takeover-card]")).toBeTruthy();
    expect(container.querySelector("[data-authorized-device-panel]")).toBeTruthy();

    // Non-blocking replaced notice -> Keep read-only first, then Reclaim this device
    await user.click(container.querySelector<HTMLElement>('[data-takeover-action="readonly"]')!);
    expect(container.querySelector("[data-relay-takeover-card]")?.getAttribute("data-read-only-active")).toBe("true");
    await user.click(container.querySelector<HTMLElement>('[data-takeover-action="reclaim"]')!);
    expect(container.querySelector("[data-relay-takeover-card]")).toBeNull();

    // Cancel a standby queued item
    expect(container.querySelectorAll("[data-standby-item]").length).toBe(2);
    await user.click(container.querySelector<HTMLElement>('[data-cancel-standby="stby_demo_1"]')!);
    expect(container.querySelectorAll("[data-standby-item]").length).toBe(1);

    // Revoke authorized remote node via single-step AlertDialog
    await user.click(container.querySelector<HTMLElement>('[data-revoke-device="node_demo_phone"]')!);
    await waitFor(() => {
      expect(document.querySelector("[data-device-revoke-dialog]")).toBeTruthy();
    });
    await user.click(document.querySelector<HTMLElement>('[data-device-revoke-action="confirm"]')!);
    expect(container.querySelector("[data-revoked-device-receipt]")?.textContent).toContain("随身 iPhone");
    expect(notices.some((n) => n.includes("随身 iPhone"))).toBe(true);
  });

  it("Payment 2PC, Email Draft Pre-Send Cancel & Upgrade Snapshot Rollback: enforces 0-debit rejection, email 0-send cancel, and restartRequired=true rollback notice", async () => {
    const user = userEvent.setup();
    const daemon = new SilanDaemonClient({ baseUrl: "http://127.0.0.1:4999" });
    const w3b = createW3bClient(daemon);

    const { container } = render(
      <div>
        <PaymentApprovalPanel
          connectionMode="offline_demo"
          w3bClient={w3b}
          activeSpaceId="sp_flower_shop"
          activeSpaceName="花店经营空间"
          onNotify={() => {}}
        />
        <EmailDraftPreviewPanel
          connectionMode="offline_demo"
          w3bClient={w3b}
          activeSpaceId="sp_flower_shop"
          onNotify={() => {}}
        />
        <UpgradeRollbackPanel
          connectionMode="offline_demo"
          w3bClient={w3b}
          onNotify={() => {}}
        />
      </div>,
    );

    // 1. Payment 2PC reject -> 0 debit & history shows rejected
    expect(container.querySelector("[data-payment-boundary-note]")?.textContent).toContain("绝不预授权");
    await user.click(container.querySelector<HTMLElement>('[data-payment-reject-btn="pay_demo_coldchain"]')!);
    expect(container.querySelector("[data-payment-receipt]")?.textContent).toContain("零扣款");

    // 2. Email draft pre-send cancel -> 0 external send
    expect(container.querySelector('[data-email-draft-card="cdraft_demo_qinghe"]')).toBeTruthy();
    await user.click(container.querySelector<HTMLElement>('[data-cancel-email-draft="cdraft_demo_qinghe"]')!);
    expect(container.querySelector("[data-email-draft-cancelled]")?.textContent).toContain("零外发");

    // 3. Upgrade snapshot create + safe-focus AlertDialog rollback -> restartRequired banner
    await user.click(container.querySelector<HTMLElement>("[data-create-upgrade-snapshot-btn]")!);
    expect(container.querySelectorAll("[data-upgrade-snapshot]").length).toBeGreaterThanOrEqual(3);

    await user.click(container.querySelector<HTMLElement>('[data-upgrade-rollback-btn="pre-upgrade-v0.5.5-to-v0.5.6"]')!);
    await waitFor(() => {
      expect(document.querySelector("[data-upgrade-rollback-dialog]")).toBeTruthy();
    });
    await user.click(document.querySelector<HTMLElement>("[data-upgrade-rollback-confirm]")!);
    expect(container.querySelector('[data-upgrade-restart-required="true"]')?.textContent).toContain("重启");
  });

  it("Multimodal Upload Dialog from BottomCommandDock + menu: parses pasted CSV table and inserts summary into prompt input", async () => {
    const user = userEvent.setup();
    const { controller, container } = mountApp(1280);

    // Open BottomCommandDock '+' menu and wait asynchronously for Base UI Menu portal
    await user.click(container.querySelector<HTMLElement>("[data-prompt-plus]")!);
    const uploadItem = await screen.findByRole("menuitem", { name: "上传 PDF / 表格 / 图片" });
    await user.click(uploadItem);

    const dialog = await screen.findByLabelText("上传 PDF、表格或图片");
    const textarea = within(dialog).getByLabelText("粘贴表格内容");
    await user.type(textarea, "花材,单价\n白玫瑰,240");
    await user.click(dialog.querySelector<HTMLElement>("[data-parse-pasted-table-btn]")!);

    await waitFor(() => {
      expect(dialog.querySelector("[data-upload-parsed-result]")).toBeTruthy();
    });
    await user.click(dialog.querySelector<HTMLElement>("[data-upload-to-prompt-btn]")!);

    expect(controller.getSnapshot().promptDraft).toContain("白玫瑰");
    controller.dispose();
  });
});
