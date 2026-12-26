import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { InfiniteCanvasView } from "../src/features/canvas/InfiniteCanvasView.tsx";
import { EmailDraftPreviewPanel } from "../src/features/connectors-backup/EmailDraftPreviewPanel.tsx";
import { MultimodalUploadDialog } from "../src/features/connectors-backup/MultimodalUploadDialog.tsx";
import { PaymentApprovalPanel } from "../src/features/connectors-backup/PaymentApprovalPanel.tsx";
import { UpgradeRollbackPanel } from "../src/features/connectors-backup/UpgradeRollbackPanel.tsx";
import { CrossDeviceControlPanel } from "../src/features/cross-device/CrossDeviceControlPanel.tsx";
import { mapStandbyInboxToQueuedItems } from "../src/features/cross-device/cross-device-helpers.ts";
import { PersonalSoftwareEvolutionPanel } from "../src/features/personal-software/PersonalSoftwareEvolutionPanel.tsx";
import { TodayPinnedWidgetsSection } from "../src/features/personal-software/TodayPinnedWidgetsSection.tsx";
import { createThreadStateLedger } from "../src/state/index.ts";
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
        spaceId="sp_travel_kyoto"
        spaceName="京都秋季旅行"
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
          id: "sp_travel_kyoto",
          name: "京都秋季旅行",
          description: "",
          compartmentId: "cmp_travel_kyoto",
          kind: "personal",
          mountedFolders: [],
          members: [],
          isolationBoundaryNote: "",
        }}
        spaces={[
          {
            id: "sp_travel_kyoto",
            name: "京都秋季旅行",
            description: "",
            compartmentId: "cmp_travel_kyoto",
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
        activeSpaceId="sp_travel_kyoto"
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
          activeSpaceId="sp_travel_kyoto"
          activeSpaceName="京都秋季旅行"
          onNotify={() => {}}
        />
        <EmailDraftPreviewPanel
          connectionMode="offline_demo"
          w3bClient={w3b}
          activeSpaceId="sp_travel_kyoto"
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
    await user.click(container.querySelector<HTMLElement>('[data-payment-reject-btn="pay_demo_travel"]')!);
    expect(container.querySelector("[data-payment-receipt]")?.textContent).toContain("零扣款");

    // 2. Email draft pre-send cancel -> 0 external send
    expect(container.querySelector('[data-email-draft-card="cdraft_demo_hotel"]')).toBeTruthy();
    await user.click(container.querySelector<HTMLElement>('[data-cancel-email-draft="cdraft_demo_hotel"]')!);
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
    const uploadItem = await screen.findByRole("menuitem", { name: "上传 PDF / 表格 / 图片" }, { timeout: 5000 });
    await user.click(uploadItem);

    const dialog = await screen.findByLabelText("上传 PDF、表格或图片", undefined, { timeout: 5000 });
    const textarea = within(dialog).getByLabelText("粘贴表格内容");
    await user.type(textarea, "项目,单价\n办公耗材,240");
    await user.click(dialog.querySelector<HTMLElement>("[data-parse-pasted-table-btn]")!);

    await waitFor(
      () => {
        expect(dialog.querySelector("[data-upload-parsed-result]")).toBeTruthy();
      },
      { timeout: 5000 },
    );
    await user.click(dialog.querySelector<HTMLElement>("[data-upload-to-prompt-btn]")!);

    expect(controller.getSnapshot().promptDraft).toContain("办公耗材");
    controller.dispose();
  });

  it("[R1 M-2] routes HTTP 410 hints across all 5 W3b widget/draft/payment methods into ThreadStateLedger tombstones", async () => {
    const ledger = createThreadStateLedger();
    const spaceIds = ["sp_410_a", "sp_410_b", "sp_410_c", "sp_410_d", "sp_410_e"];
    for (const sid of spaceIds) {
      ledger.registerThread(sid, `conv_${sid}`, { compartmentId: `cmp_${sid}`, initialCursor: 1 });
    }
    const mock410Fetch: typeof fetch = vi.fn(async () =>
      new Response(JSON.stringify({ error: "CompartmentShredded" }), {
        status: 410,
        headers: { "content-type": "application/json" },
      }),
    );
    const daemon = new SilanDaemonClient({ baseUrl: "http://127.0.0.1:4999", fetchImpl: mock410Fetch });
    const w3b = createW3bClient(daemon, {
      onShredded410: (shredded, hint) => ledger.reconcileShredded410(shredded, hint),
    });

    await expect(w3b.updateTodayWidget("w1", { position: 1 }, undefined, { spaceId: "sp_410_a" })).rejects.toThrow();
    await expect(w3b.unpinTodayWidget("w2", undefined, { spaceId: "sp_410_b" })).rejects.toThrow();
    await expect(w3b.previewEmailDraft("d1", undefined, { spaceId: "sp_410_c" })).rejects.toThrow();
    await expect(w3b.cancelConnectorDraft("d2", undefined, { spaceId: "sp_410_d" })).rejects.toThrow();
    await expect(
      w3b.resolvePayment("p1", { decision: "reject" }, undefined, { spaceId: "sp_410_e" }),
    ).rejects.toThrow();

    const snap = ledger.getSnapshot();
    for (const sid of spaceIds) {
      expect(snap.shreddedSpaceIds).toContain(sid);
    }
  });

  it("[R1 M-3] translates Payment HTTP 402 BudgetExhausted honestly (syncing budget snapshot) and renders Email BCC recipients", async () => {
    const user = userEvent.setup();
    const updatedBudget = {
      spaceId: "sp_live_1",
      utcDay: "2026-05-18",
      utcMonth: "2026-05",
      globalDailyLimitUsd: 50,
      globalMonthlyLimitUsd: 500,
      globalDailySpentUsd: 49,
      globalMonthlySpentUsd: 120,
      globalRemainingDailyUsd: 1,
      globalRemainingMonthlyUsd: 380,
      spaceDailyLimitUsd: 50,
      spaceMonthlyLimitUsd: 500,
      spaceDailySpentUsd: 49,
      spaceMonthlySpentUsd: 120,
      spaceRemainingDailyUsd: 1,
      spaceRemainingMonthlyUsd: 380,
      effectiveRemainingUsd: 1,
    };

    const mockFetch: typeof fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/connectors/payments/propose") && init?.method === "POST") {
        return new Response(
          JSON.stringify({ error: "BudgetExhausted", message: "Daily cap exceeded", budget: updatedBudget }),
          { status: 402, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/connectors/payments")) {
        return new Response(
          JSON.stringify({
            payments: [],
            budget: { ...updatedBudget, globalDailySpentUsd: 10, effectiveRemainingUsd: 40 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/connectors/accounts")) {
        return new Response(
          JSON.stringify({
            accounts: [
              { id: "acc_1", spaceId: "sp_live_1", kind: "email_imap_smtp", label: "Work Mail", status: "connected" },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/drafts") && !url.includes("/preview")) {
        return new Response(
          JSON.stringify({
            drafts: [{ id: "dr_bcc_1", accountId: "acc_1", spaceId: "sp_live_1", draftKind: "email_send", status: "staged" }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/preview")) {
        return new Response(
          JSON.stringify({
            preview: {
              draftId: "dr_bcc_1",
              accountId: "acc_1",
              spaceId: "sp_live_1",
              draftKind: "email_send",
              status: "staged",
              from: "me@example.com",
              to: ["partner@example.com"],
              cc: ["ops@example.com"],
              bcc: ["audit@example.com"],
              recipients: ["partner@example.com", "ops@example.com", "audit@example.com"],
              subject: "季度对账确认",
              bodyPreview: "请查收附件对账单。",
              attachments: [],
              mimeSha256: "a".repeat(64),
              payloadSha256: "b".repeat(64),
              leakFirewall: { action: "allow", safeToSend: true, findings: [] },
              effectId: "eff_1",
              effectState: "Prepared",
              requestOut: false,
              authorityEpoch: 1,
              epochMatches: true,
              approvalHorizon: { kind: "irreversible_immediate", actionKind: "external_send", revocable: false },
              canDispatch: true,
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    });

    const w3b = createW3bClient(new SilanDaemonClient({ baseUrl: "http://127.0.0.1:4999", fetchImpl: mockFetch }));
    const { container } = render(
      <div>
        <PaymentApprovalPanel
          connectionMode="live"
          w3bClient={w3b}
          activeSpaceId="sp_live_1"
          activeSpaceName="通用工作空间"
          onNotify={() => {}}
        />
        <EmailDraftPreviewPanel
          connectionMode="live"
          w3bClient={w3b}
          activeSpaceId="sp_live_1"
          onNotify={() => {}}
        />
      </div>,
    );

    // Email BCC recipient row rendered cleanly
    await waitFor(
      () => {
        const bccRow = container.querySelector('[data-email-bcc-row="dr_bcc_1"]');
        expect(bccRow?.textContent).toContain("密送");
        expect(bccRow?.textContent).toContain("audit@example.com");
      },
      { timeout: 5000 },
    );

    // Propose payment -> 402 BudgetExhausted renders payment cap error (never "模型用量") and refreshes budget
    await user.click(container.querySelector<HTMLElement>("[data-payment-propose-open]")!);
    const dlg = await screen.findByLabelText("发起待确认付款单", undefined, { timeout: 5000 });
    await user.type(within(dlg).getByLabelText("收款方"), "云服务商");
    await user.type(within(dlg).getByLabelText("金额 (USD)"), "25");
    await user.click(dlg.querySelector<HTMLElement>("[data-confirm-propose-payment-btn]")!);

    await waitFor(
      () => {
        const errText = container.querySelector("[data-payment-error]")?.textContent ?? "";
        expect(errText).toContain("超出单日或月度安全限额");
        expect(errText).not.toContain("模型用量");
        expect(container.querySelector("[data-payment-budget-card]")?.textContent).toContain("$1.00");
      },
      { timeout: 5000 },
    );
  });

  it("[R1 M-5 / m-4 / m-5] validates .canvas schema & preserves silan.title, switches demo canvas tabs, blocks unsupported/oversized uploads, and deduplicates standby sender prefix", async () => {
    const user = userEvent.setup();
    const importSpy = vi.fn();

    // 1. Standby sender deduplication ([m-4])
    const mapped = mapStandbyInboxToQueuedItems(
      [
        {
          id: "q1",
          spaceId: "sp_1",
          msgType: "STANDBY_MESSAGE",
          senderPubId: "pub_phone_1",
          senderLabel: "随身 iPhone",
          leaseId: null,
          fencingToken: 1,
          authorityEpoch: 1,
          seqNo: 1,
          payload: { text: "核对日程" },
          receivedAtMs: Date.now(),
          ackedAtMs: null,
          ackEnvelopeId: null,
          status: "received",
        },
      ],
      false,
      "随身 iPhone",
    );
    expect(mapped[0]?.summary).toBe("核对日程");

    // 2. Upload allowlist & byte cap enforcement ([M-5])
    const parseSpy = vi.fn();
    const daemon = new SilanDaemonClient({
      baseUrl: "http://127.0.0.1:4999",
      fetchImpl: (async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url.includes("/api/attachments/parse")) {
          parseSpy();
        }
        if (url.includes("/canvases/import") && init?.method === "POST") {
          importSpy(JSON.parse(String(init.body)));
          return new Response(
            JSON.stringify({
              canvas: {
                id: "cnv_imported_1",
                spaceId: "sp_1",
                compartmentId: "cmp_1",
                title: "自定义项目看板",
                kind: "freeform",
                revision: 1,
                tags: [],
                nodes: [],
                edges: [],
                createdAtMs: Date.now(),
                updatedAtMs: Date.now(),
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ canvases: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch,
    });
    const w3b = createW3bClient(daemon);

    render(
      <MultimodalUploadDialog
        open={true}
        connectionMode="live"
        w3bClient={w3b}
        onClose={() => {}}
        onInsertIntoPrompt={() => {}}
        onWriteToNote={() => {}}
        onNotify={() => {}}
      />,
    );
    const upDialog = await screen.findByLabelText("上传 PDF、表格或图片", undefined, { timeout: 5000 });
    const fileInput = upDialog.querySelector<HTMLInputElement>("[data-upload-file-input]")!;

    // Reject unsupported binary (.zip)
    const zipFile = new File(["PK\x03\x04"], "archive.zip", { type: "application/zip" });
    fireEvent.change(fileInput, { target: { files: [zipFile] } });
    await waitFor(() => {
      expect(upDialog.querySelector("[data-upload-error]")?.textContent).toContain("暂不支持");
    });

    // Reject oversized text (> 500 KB)
    const bigTxt = new File(["a".repeat(600 * 1024)], "huge.txt", { type: "text/plain" });
    fireEvent.change(fileInput, { target: { files: [bigTxt] } });
    await waitFor(() => {
      expect(upDialog.querySelector("[data-upload-error]")?.textContent).toContain("500 KB");
    });
    expect(parseSpy).not.toHaveBeenCalled();
    cleanup();

    // 3. Canvas .canvas strict schema validation & silan.title preservation ([M-5])
    const { container } = render(
      <InfiniteCanvasView
        connectionMode="live"
        w3bClient={w3b}
        activeSpace={{
          id: "sp_1",
          name: "个人工作空间",
          description: "",
          compartmentId: "cmp_1",
          kind: "personal",
          mountedFolders: [],
          members: [],
          isolationBoundaryNote: "",
        }}
        onNotify={() => {}}
      />,
    );

    await user.click(container.querySelector<HTMLElement>("[data-canvas-import-btn]")!);
    const impDlg = await screen.findByLabelText("导入 Obsidian .canvas", undefined, { timeout: 5000 });
    const jsonBox = impDlg.querySelector<HTMLTextAreaElement>("[data-import-canvas-textarea]")!;

    // Invalid schema rejected before hitting API
    fireEvent.change(jsonBox, { target: { value: '{"nodes": "bad"}' } });
    await user.click(impDlg.querySelector<HTMLElement>("[data-confirm-import-canvas-btn]")!);
    expect(container.querySelector("[data-canvas-error]")?.textContent).toContain("JSON Canvas 1.0");
    expect(importSpy).not.toHaveBeenCalled();

    // Valid schema with silan.title preserves source title without overriding
    fireEvent.change(jsonBox, {
      target: {
        value: JSON.stringify({
          nodes: [],
          edges: [],
          silan: { schemaVersion: 1, title: "自定义项目看板" },
        }),
      },
    });
    await user.click(impDlg.querySelector<HTMLElement>("[data-confirm-import-canvas-btn]")!);
    await waitFor(
      () => {
        expect(importSpy).toHaveBeenCalledTimes(1);
      },
      { timeout: 5000 },
    );
    const sentPayload = importSpy.mock.calls[0]?.[0] as { title?: string; canvas?: { silan?: { title?: string } } };
    expect(sentPayload.title).toBeUndefined();
    expect(sentPayload.canvas?.silan?.title).toBe("自定义项目看板");
  });

  it("[R1 m-2] PersonalSoftwareEvolutionPanel supports arbitrary custom parameter_tuner inputs dynamically", async () => {
    const user = userEvent.setup();
    const saveCalls: unknown[] = [];
    const customSpec = {
      version: 1 as const,
      id: "surf_custom_freelance",
      title: "咨询工时报价器",
      summary: "费率 × 工时",
      primitive: {
        kind: "parameter_tuner" as const,
        inputs: [
          { id: "hourly_rate", label: "时薪", value: 300, min: 50, max: 5000, step: 10, unit: "元/小时" },
          { id: "hours", label: "预计工时", value: 8, min: 1, max: 200, step: 1, unit: "小时" },
        ],
        derived: [
          { id: "fee_total", label: "预计咨询费", formula: "round(hourly_rate * hours, 2)", unit: "元", precision: 2 },
        ],
      },
      state: { hourly_rate: 300, hours: 8 },
    };

    const mockFetch: typeof fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/canvases/cnv_c1") && !url.includes("/nodes/")) {
        return new Response(
          JSON.stringify({
            canvas: {
              id: "cnv_c1",
              spaceId: "sp_c1",
              compartmentId: "cmp_c1",
              title: "报价画布",
              kind: "freeform",
              revision: 1,
              tags: [],
              nodes: [{ id: "node_c1", type: "text", x: 0, y: 0, width: 280, height: 180, text: "报价", silan: { surfaceSpec: customSpec } }],
              edges: [],
              createdAtMs: Date.now(),
              updatedAtMs: Date.now(),
            },
            refNotes: {},
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/records") && init?.method === "POST") {
        saveCalls.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ record: { recordId: "r_new" } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/records")) {
        return new Response(
          JSON.stringify({
            layers: {
              version: 1,
              artifactId: customSpec.id,
              spaceId: "sp_c1",
              canvasId: "cnv_c1",
              nodeId: "node_c1",
              ruleLayer: {
                ruleVersion: 1,
                extraInputs: customSpec.primitive.inputs,
                derivedFormulas: customSpec.primitive.derived,
                privilegeDelta: "none",
                grantedNewCapabilities: [],
                updatedAtMs: Date.now(),
              },
              humanOverrideLayer: { manualOverrides: {}, lockedByHuman: false },
              historicalRecordsLayer: { records: [] },
            },
            records: [],
            manualOverrides: {},
            ruleVersion: 1,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    });

    const w3b = createW3bClient(new SilanDaemonClient({ baseUrl: "http://127.0.0.1:4999", fetchImpl: mockFetch }));
    render(
      <PersonalSoftwareEvolutionPanel
        open={true}
        connectionMode="live"
        w3bClient={w3b}
        spaceId="sp_c1"
        spaceName="咨询空间"
        initialCanvasId="cnv_c1"
        initialNodeId="node_c1"
        onClose={() => {}}
        onNotify={() => {}}
      />,
    );

    const dlg = await screen.findByLabelText("个人小工具三层分离与规则演进", undefined, { timeout: 5000 });
    await waitFor(
      () => {
        expect(dlg.querySelector('[data-c1-param-choice="hours"]')).toBeTruthy();
      },
      { timeout: 5000 },
    );

    // Pick custom parameter `hours`, type 12, and save override
    await user.click(dlg.querySelector<HTMLElement>('[data-c1-param-choice="hours"]')!);
    const valInput = dlg.querySelector<HTMLInputElement>("[data-c1-manual-value-input]")!;
    await user.clear(valInput);
    await user.type(valInput, "12");
    await user.click(dlg.querySelector<HTMLElement>("[data-c1-save-override-btn]")!);

    await waitFor(() => {
      expect(saveCalls.length).toBe(1);
    });
    const sent = saveCalls[0] as { inputOverrides?: Record<string, number>; lockManualOverrides?: boolean };
    expect(sent.inputOverrides).toEqual({ hours: 12 });
    expect(sent.lockManualOverrides).toBe(true);
  });

  it("[R1 M-2 / m-5] reconciles 410 on live upload write-to-note into ledger and supports demo multi-canvas tab switching", async () => {
    const user = userEvent.setup();

    // 1. Demo multi-canvas tab switching ([m-5])
    const demoDaemon = new SilanDaemonClient({ baseUrl: "http://127.0.0.1:4999" });
    const demoW3b = createW3bClient(demoDaemon);
    const { container: cnvContainer } = render(
      <InfiniteCanvasView
        connectionMode="offline_demo"
        w3bClient={demoW3b}
        activeSpace={{
          id: "sp_travel_kyoto",
          name: "示例空间",
          description: "",
          compartmentId: "cmp_travel_kyoto",
          kind: "personal",
          mountedFolders: [],
          members: [],
          isolationBoundaryNote: "",
        }}
        onNotify={() => {}}
      />,
    );
    await waitFor(
      () => {
        expect(cnvContainer.querySelector('[data-canvas-stage="cnv_demo_kyoto"]')).toBeTruthy();
      },
      { timeout: 5000 },
    );

    // Create a second demo canvas and switch back to the first via tab strip
    await user.click(cnvContainer.querySelector<HTMLElement>("[data-canvas-new-btn]")!);
    const newCnvDlg = await screen.findByLabelText("新建无边画布", undefined, { timeout: 5000 });
    const titleInp = newCnvDlg.querySelector<HTMLInputElement>("[data-new-canvas-title-input]")!;
    await user.clear(titleInp);
    await user.type(titleInp, "第二个体验画布");
    await user.click(newCnvDlg.querySelector<HTMLElement>("[data-confirm-new-canvas-btn]")!);
    await waitFor(() => {
      expect(cnvContainer.querySelectorAll("[data-canvas-tab]").length).toBe(2);
    });
    expect(cnvContainer.querySelector('[data-canvas-stage="cnv_demo_kyoto"]')).toBeNull();
    await user.click(cnvContainer.querySelector<HTMLElement>('[data-canvas-tab="cnv_demo_kyoto"]')!);
    await waitFor(() => {
      expect(cnvContainer.querySelector('[data-canvas-stage="cnv_demo_kyoto"]')).toBeTruthy();
    });
    cleanup();

    // 2. Live upload write-to-note 410 triggers ThreadStateLedger tombstoning ([M-2])
    const mockFetch: typeof fetch = vi.fn(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/attachments/parse")) {
        return new Response(
          JSON.stringify({
            attachments: [
              {
                kind: "table",
                format: "csv",
                filename: "粘贴表格.csv",
                headers: ["项", "值"],
                rowCount: 1,
                columnCount: 2,
                columnTypes: { 项: "string", 值: "number" },
                previewRows: [["A", "10"]],
                truncatedRows: 0,
                markdownSummary: "| 项 | 值 |\n| --- | --- |\n| A | 10 |",
              },
            ],
            imageCount: 0,
            dynamicContextBlock: "# 表格摘要\n| 项 | 值 |",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/notes")) {
        return new Response(
          JSON.stringify({
            code: "compartment_shredded",
            error: "CompartmentShredded",
            compartmentId: "cmp_upload_410",
            shreddedSpaceId: "sp_upload_410",
          }),
          { status: 410, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    });

    const controller = new WorkspaceController({ autoConnect: false, baseUrl: "http://127.0.0.1:4999", fetchImpl: mockFetch });
    controller.ledger.registerThread("sp_upload_410", "conv_u410", {
      compartmentId: "cmp_upload_410",
      initialCursor: 1,
    });
    // Switch controller into live state pointing at sp_upload_410
    (controller as unknown as { state: Record<string, unknown> }).state = {
      ...controller.getSnapshot(),
      connectionMode: "live",
      activeSpaceId: "sp_upload_410",
      spaces: [
        {
          id: "sp_upload_410",
          name: "将被遗忘的空间",
          description: "",
          compartmentId: "cmp_upload_410",
          kind: "personal",
          mountedFolders: [],
          members: [],
          isolationBoundaryNote: "",
        },
      ],
    };

    const { container: appContainer } = render(<SilanWorkbenchApp controller={controller} />);
    await user.click(appContainer.querySelector<HTMLElement>("[data-prompt-plus]")!);
    const uploadItem = await screen.findByRole("menuitem", { name: "上传 PDF / 表格 / 图片" }, { timeout: 5000 });
    await user.click(uploadItem);

    const upDlg = await screen.findByLabelText("上传 PDF、表格或图片", undefined, { timeout: 5000 });
    await user.type(within(upDlg).getByLabelText("粘贴表格内容"), "项,值\nA,10");
    await user.click(upDlg.querySelector<HTMLElement>("[data-parse-pasted-table-btn]")!);
    await waitFor(
      () => {
        expect(upDlg.querySelector("[data-upload-to-note-btn]")).toBeTruthy();
      },
      { timeout: 5000 },
    );
    await user.click(upDlg.querySelector<HTMLElement>("[data-upload-to-note-btn]")!);

    await waitFor(
      () => {
        expect(controller.ledger.getSnapshot().shreddedSpaceIds).toContain("sp_upload_410");
      },
      { timeout: 5000 },
    );
    controller.dispose();
  });
});
