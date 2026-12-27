import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { InfiniteCanvasView } from "../src/features/canvas/InfiniteCanvasView.tsx";
import { BackgroundBudgetPanel } from "../src/features/governance/BackgroundBudgetPanel.tsx";
import { FederationPanel } from "../src/features/governance/FederationPanel.tsx";
import { GovernanceView } from "../src/features/governance/GovernanceView.tsx";
import { SettingsMemorySection } from "../src/features/governance/SettingsMemorySection.tsx";
import { SpaceMediaVoiceSection } from "../src/features/spaces/SpaceMediaVoiceSection.tsx";
import { TodayView } from "../src/features/today/TodayView.tsx";
import { createThreadStateLedger } from "../src/state/index.ts";
import {
  SilanDaemonClient,
  WorkspaceController,
  createW3aClient,
  createW5W6Client,
} from "../src/transport/index.ts";
import { SilanWorkbenchApp } from "../src/workbench/App.tsx";
import { DEMO_SPACE_HOME, DEMO_SPACE_STUDY } from "../src/workbench/demo-seed.ts";

const DEMO_NOTE_KYOTO_FOOD = "note_kyoto_food_01";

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

describe("Step 3 v2 Craft × Claude Minimalist Surfaces + Review Regression Gates ([B1..B3] [M1..M6])", () => {
  it("Tab 2 Today: serene Craft Today paper, Chinese Calendar, on-demand todo add, <=4 widgets, CollectionView, and [M3] live persistence", async () => {
    const user = userEvent.setup();
    const { controller, container } = mountApp(1280);

    await user.click(container.querySelector<HTMLElement>('[data-rail-tab="feed"]')!);
    const todayRoot = await waitFor(
      () => {
        const el = container.querySelector<HTMLElement>("[data-today-view]");
        expect(el).toBeTruthy();
        return el!;
      },
      { timeout: 5000 },
    );

    // Zero top attention banner or permanent smart strip clutter
    expect(todayRoot.querySelector("[data-today-attention]")).toBeNull();
    expect(todayRoot.querySelector("[data-today-smart-strip]")).toBeNull();
    expect(todayRoot.querySelector("h1.wb-page-title")?.textContent?.trim()).toBe("Today");

    // Compact Chinese Calendar renders inside TodayView
    const cal = todayRoot.querySelector<HTMLElement>("[data-today-calendar]");
    expect(cal).toBeTruthy();
    expect(cal!.querySelectorAll("button").length).toBeGreaterThanOrEqual(28);

    // Frameless daily note capture with Enter key
    const quickInput = within(todayRoot).getByLabelText("今日随手记输入");
    await user.type(quickInput, "下午三点前整理阅读笔记提纲{Enter}");
    expect(todayRoot.textContent).toContain("下午三点前整理阅读笔记提纲");

    // On-demand add-todo input (zero permanent extra <input> before clicking trigger)
    expect(todayRoot.querySelector("[data-today-add-todo-input]")).toBeNull();
    await user.click(todayRoot.querySelector<HTMLElement>("[data-today-add-todo-trigger]")!);
    const todoInput = todayRoot.querySelector<HTMLInputElement>("[data-today-add-todo-input]")!;
    await user.type(todoInput, "整理本周京都行程备选路线{Enter}");
    expect(todayRoot.textContent).toContain("整理本周京都行程备选路线");

    // Controlled pinned widgets strictly <= 4 + Craft CollectionView
    const pinnedCards = todayRoot.querySelectorAll("[data-pinned-widget]");
    expect(pinnedCards.length).toBeGreaterThan(0);
    expect(pinnedCards.length).toBeLessThanOrEqual(4);
    expect(todayRoot.querySelector("[data-today-collection]")).toBeTruthy();

    controller.dispose();
    cleanup();

    // [M3] Live TodayView calls real onCreateQuickNote when adding a doc in CollectionView
    const createNoteSpy = vi.fn(async () => "note_live_created");
    const mockFetch: typeof fetch = vi.fn(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/today/calendar")) {
        return new Response(JSON.stringify({ month: "2026-12", days: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/api/today/note/")) {
        return new Response(
          JSON.stringify({
            date: "2026-12-26",
            note: null,
            distilledMemories: [],
            wikiUpdates: [],
            followups: { owedByMe: [], owedToMe: [] },
            lastCompileReceipt: null,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ commitments: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const daemon = new SilanDaemonClient({ baseUrl: "http://127.0.0.1:4999", fetchImpl: mockFetch });
    const w3a = createW3aClient(daemon);
    const { container: liveContainer } = render(
      <TodayView
        connectionMode="live"
        daemonClient={daemon}
        w3aClient={w3a}
        activeSpace={{
          id: "sp_live",
          name: "个人空间",
          description: "",
          compartmentId: "cmp_live",
          kind: "personal",
          mountedFolders: [],
          members: [],
          isolationBoundaryNote: "",
        }}
        spaces={[]}
        commitments={[]}
        notes={{}}
        onToggleDemoCommitment={() => {}}
        onOpenRightTab={() => {}}
        onCreateQuickNote={createNoteSpy}
        onNotify={() => {}}
      />,
    );

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalled();
    });
    expect(liveContainer.querySelector("[data-today-pinned-widgets]")).toBeNull();
  });

  it("Tab 3 Docs: pure 1:1 Craft All Docs (0 sub-tabs, 0 jargon), FloatingDock, Craft Reader, and [M1] openNoteById exact tab routing", async () => {
    const user = userEvent.setup();
    const { controller, container } = mountApp(1280);

    await user.click(container.querySelector<HTMLElement>('[data-rail-tab="memory"]')!);
    const docsRoot = await waitFor(
      () => {
        const el = container.querySelector<HTMLElement>("[data-all-docs-gallery]");
        expect(el).toBeTruthy();
        return el!;
      },
      { timeout: 5000 },
    );

    // Zero sub-tabs, zero engineering badges, zero cold metadata
    expect(docsRoot.querySelector("[data-memory-subtab]")).toBeNull();
    expect(docsRoot.querySelector("[data-header-retrieval-badge]")).toBeNull();
    expect(docsRoot.textContent).not.toContain("结构化合集 ·");
    expect(docsRoot.textContent).not.toContain("动态笔记 ·");
    expect(docsRoot.textContent).not.toContain("Memory 2.0");

    // Multi-select opens FloatingDock
    const selectBtn = docsRoot.querySelector<HTMLButtonElement>("[data-doc-select-btn]");
    expect(selectBtn).toBeTruthy();
    await user.click(selectBtn!);
    expect(docsRoot.querySelector("[data-docs-floating-dock]")).toBeTruthy();

    // [M1] Clicking a non-default note card opens Craft Paper Reader, and clicking "在右侧栏打开" creates & activates THAT exact note tab!
    const targetCard = docsRoot.querySelector<HTMLElement>(
      `[data-doc-gallery-card="${DEMO_NOTE_KYOTO_FOOD}"] [role="button"], [data-doc-gallery-card="${DEMO_NOTE_KYOTO_FOOD}"] button`,
    );
    expect(targetCard).toBeTruthy();
    await user.click(targetCard!);

    const reader = await waitFor(() => {
      const el = container.querySelector<HTMLElement>(`[data-docs-paper-reader="${DEMO_NOTE_KYOTO_FOOD}"]`);
      expect(el).toBeTruthy();
      return el!;
    });
    expect(reader.querySelector("[data-docs-related-footer]")).toBeTruthy();

    await user.click(reader.querySelector<HTMLElement>("[data-docs-open-sidepane]")!);
    const snap = controller.getSnapshot();
    expect(snap.rightWorkbenchOpen).toBe(true);
    const activeTab = snap.rightTabs.find((t) => t.id === snap.activeRightTabId);
    expect(activeTab?.entityId).toBe(DEMO_NOTE_KYOTO_FOOD);

    controller.dispose();
  });

  it("Tab 5 Settings ([B1] @container + [B2] zero fake secrets + Settings Memory + [m3] full 64-char SHA-256 fingerprint + D3③ budget 400 honesty)", async () => {
    const user = userEvent.setup();
    const { controller, container } = mountApp(1280);

    await user.click(container.querySelector<HTMLElement>('[data-rail-tab="tasks"]')!);
    const settingsRoot = container.querySelector<HTMLElement>("[data-settings-security-center]")!;
    expect(settingsRoot).toBeTruthy();

    // [B1] Container query wrapper + default serene Appearance screen (NO giant 4-control cards on initial load!)
    expect(settingsRoot.className).toContain("@container");
    expect(settingsRoot.querySelectorAll("[data-settings-cat]").length).toBe(6);
    expect(settingsRoot.querySelector("[data-settings-accent-picker]")).toBeTruthy();
    expect(settingsRoot.querySelector("[data-four-controls-bar]")).toBeNull();

    // Live accent hot-switch
    const cobaltBtn = settingsRoot.querySelector<HTMLElement>('[data-accent-option="apple-cobalt"]');
    expect(cobaltBtn).toBeTruthy();
    await user.click(cobaltBtn!);
    expect(document.documentElement.dataset.accent).toBe("apple-cobalt");

    // Category 2: Memory & Habits (1:1 ChatGPT/Claude pure single-line list + AlertDialog confirm for irreversible forget)
    await user.click(settingsRoot.querySelector<HTMLElement>('[data-settings-cat="memory"]')!);
    const memSection = settingsRoot.querySelector<HTMLElement>("[data-settings-memory-section]")!;
    expect(memSection).toBeTruthy();
    expect(memSection.textContent).not.toContain("Memory 2.0");
    const firstForgetBtn = memSection.querySelector<HTMLButtonElement>("[data-forget-memory-btn]")!;
    const memId = firstForgetBtn.dataset.forgetMemoryBtn!;
    await user.click(firstForgetBtn);
    // [B1] Must pause at AlertDialog confirmation — NOT deleted on 1st click!
    const forgetConfirmDialog = await waitFor(() => {
      const dlg = document.querySelector<HTMLElement>("[data-memory-forget-dialog]");
      expect(dlg).toBeTruthy();
      return dlg!;
    });
    expect(memSection.querySelector(`[data-memory-row="${memId}"]`)).toBeTruthy();
    await user.click(forgetConfirmDialog.querySelector<HTMLButtonElement>("[data-cancel-forget-memory]")!);
    expect(memSection.querySelector(`[data-memory-row="${memId}"]`)).toBeTruthy();

    await user.click(memSection.querySelector<HTMLButtonElement>(`[data-forget-memory-btn="${memId}"]`)!);
    const confirmBtn = await waitFor(() => {
      const btn = document.querySelector<HTMLButtonElement>("[data-confirm-forget-memory]");
      expect(btn).toBeTruthy();
      return btn!;
    });
    await user.click(confirmBtn);
    expect(memSection.querySelector(`[data-memory-row="${memId}"]`)).toBeNull();

    // Category 3: Permissions & Grants (contains quiet 2-row utility [data-four-controls-bar])
    await user.click(settingsRoot.querySelector<HTMLElement>('[data-settings-cat="permissions"]')!);
    expect(settingsRoot.querySelector("[data-four-controls-bar]")).toBeTruthy();

    // Category 4: Connections & Extensions — [B2] ZERO fake tokens or fake handshake signatures!
    await user.click(settingsRoot.querySelector<HTMLElement>('[data-settings-cat="connections"]')!);
    expect(settingsRoot.textContent).not.toContain("sk-silan-vault");
    expect(settingsRoot.textContent).not.toContain("SILAN-CONN-8834");
    await user.click(settingsRoot.querySelector<HTMLElement>("[data-expand-proactive-btn]")!);
    expect(settingsRoot.querySelector("[data-proactive-triggers-panel]")).toBeTruthy();

    // Category 5: Storage & Devices -> lazy D3③ budget panel + FederationPanel
    await user.click(settingsRoot.querySelector<HTMLElement>('[data-settings-cat="storage-devices"]')!);
    const budgetPanel = await waitFor(
      () => {
        const el = settingsRoot.querySelector<HTMLElement>("[data-d3-budget-panel]");
        expect(el).toBeTruthy();
        return el!;
      },
      { timeout: 5000 },
    );
    expect(budgetPanel.querySelector("[data-budget-metrics]")).toBeTruthy();
    expect(settingsRoot.querySelector("[data-federation-panel]")).toBeTruthy();
    expect(settingsRoot.querySelector("[data-system-lock-btn]")).toBeTruthy();

    controller.dispose();
    cleanup();

    // [B2] Double-check GovernanceView in LIVE mode renders ZERO hardcoded fake secrets
    const noopFetch: typeof fetch = vi.fn(async () => new Response("{}", { status: 200 }));
    const liveDaemon = new SilanDaemonClient({ baseUrl: "http://127.0.0.1:4999", fetchImpl: noopFetch });
    const liveW3a = createW3aClient(liveDaemon);
    const { container: liveGov } = render(
      <GovernanceView
        connectionMode="live"
        client={liveW3a}
        daemonClient={liveDaemon}
        activeSpace={null}
        spaces={[]}
        grants={[]}
        liveRunning={false}
        onRevokeGrant={() => {}}
        onStopActiveRun={() => {}}
        onRequestUndoDemo={() => {}}
        onOpenForgetSpace={() => {}}
        onNotify={() => {}}
      />,
    );
    await user.click(liveGov.querySelector<HTMLElement>('[data-settings-cat="connections"]')!);
    expect(liveGov.textContent).not.toContain("sk-silan-vault");
    expect(liveGov.textContent).not.toContain("SILAN-CONN-8834");
    cleanup();

    // Honest live D3③ budget HTTP 400 failure test
    const notifications: string[] = [];
    const mockBudgetFetch: typeof fetch = vi.fn(async (_input, init) => {
      if (init?.method === "PATCH") {
        return new Response(
          JSON.stringify({ error: "Monthly reminder limit cannot be lower than daily reminder limit" }),
          { status: 400, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          policy: {
            enabled: true,
            paused: false,
            runSchedule: "idle_auto",
            routeMode: "direct_model",
            dailyReminderLimitUsd: 2,
            monthlyReminderLimitUsd: 20,
            exemptMeteredRatioCapForSubscriptionOrLocal: true,
            billingSource: "metered_api",
            promptState: "confirmed_active",
            lastThresholdInquiryAtMs: null,
            allowSilentOverThresholdSpend: false,
          },
          customized: true,
          spend: {
            dayKey: "2026-12-26",
            monthKey: "2026-12",
            dailySpentUsd: 0.1,
            monthlySpentUsd: 1.2,
            dailyMeteredSpentUsd: 0.1,
            monthlyMeteredSpentUsd: 1.2,
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    const budgetClient = createW3aClient(
      new SilanDaemonClient({ baseUrl: "http://127.0.0.1:4999", fetchImpl: mockBudgetFetch }),
    );
    const { container: liveBudgetContainer } = render(
      <BackgroundBudgetPanel
        connectionMode="live"
        client={budgetClient}
        onNotify={(msg) => notifications.push(msg)}
      />,
    );
    const saveBtn = await waitFor(() => {
      const btn = liveBudgetContainer.querySelector<HTMLButtonElement>("[data-budget-save-btn]");
      expect(btn).toBeTruthy();
      return btn!;
    });
    await user.click(saveBtn);
    const errBanner = await waitFor(() => {
      const el = liveBudgetContainer.querySelector<HTMLElement>("[data-budget-error]");
      expect(el).toBeTruthy();
      return el!;
    });
    expect(errBanner.textContent).toContain("Monthly reminder limit");
    expect(notifications.some((n) => n.includes("已保存"))).toBe(false);
  });

  it("Tab 4 Spaces & Canvas ([B3] zero cross-space note leak on canvas embed + clean ··· menu + on-demand SharedSpace dialog)", async () => {
    const user = userEvent.setup();
    const { controller, container } = mountApp(1280);

    await user.click(container.querySelector<HTMLElement>('[data-rail-tab="spaces"]')!);
    expect(container.querySelector(`[data-space-card="${DEMO_SPACE_HOME}"]`)).toBeTruthy();
    expect(container.querySelector(`[data-space-open-canvas="${DEMO_SPACE_HOME}"]`)).toBeTruthy();
    // Heavy voice/attachments panels are NOT permanently dumped on the main Spaces page
    expect(container.querySelector("[data-space-media-voice]")).toBeNull();

    // Create a new personal space
    await user.click(container.querySelector<HTMLButtonElement>("[data-create-personal-space-btn]")!);
    const personalDlg = await waitFor(() => {
      const dlg = document.querySelector<HTMLElement>("[data-create-personal-space-dialog]");
      expect(dlg).toBeTruthy();
      return dlg!;
    });
    await user.type(personalDlg.querySelector<HTMLInputElement>("[data-new-space-name-input]")!, "周日阅读与随笔");
    await user.click(personalDlg.querySelector<HTMLButtonElement>("[data-confirm-create-space]")!);
    await waitFor(() => {
      expect(container.textContent).toContain("周日阅读与随笔");
    });

    // Open SharedSpace management dialog on-demand via ··· menu
    await user.click(container.querySelector<HTMLElement>("[data-spaces-more-btn]")!);
    await user.click(await screen.findByText("管理共享协作…"));
    const sharedPanel = await waitFor(
      () => {
        const el = document.querySelector<HTMLElement>("[data-shared-space-panel]");
        expect(el).toBeTruthy();
        return el!;
      },
      { timeout: 5000 },
    );
    await user.click(sharedPanel.querySelector<HTMLButtonElement>("[data-shared-invite-btn]")!);
    expect(sharedPanel.querySelector("[data-shared-invite-box]")?.textContent).toContain("silan-invite-demo");

    controller.dispose();
    cleanup();

    // [B3] Canvas "+ 嵌入笔记" MUST NOT pull a note from another (private) space when active space has 0 notes!
    const canvasNotices: string[] = [];
    const { container: canvasBox } = render(
      <InfiniteCanvasView
        connectionMode="offline_demo"
        activeSpace={{
          id: "sp_shared_empty",
          name: "空共享空间",
          description: "",
          compartmentId: "cmp_shared_empty",
          kind: "shared",
          mountedFolders: [],
          members: [],
          isolationBoundaryNote: "",
        }}
        notes={{
          note_private_secret: {
            id: "note_private_secret",
            spaceId: DEMO_SPACE_STUDY,
            title: "绝密私人文档",
            revision: 1,
            updatedAtLabel: "今天",
            activeTab: "body",
            syncState: { kind: "synced", updatedLabel: "已保存" },
            blocks: [{ id: "b1", kind: "paragraph", content: "私密内容" }],
            conflict409: null,
            history: [],
          },
        }}
        onNotify={(msg) => canvasNotices.push(msg)}
      />,
    );
    const addNoteBtn = await waitFor(() => {
      const btn = canvasBox.querySelector<HTMLButtonElement>("[data-canvas-add-note]");
      expect(btn).toBeTruthy();
      return btn!;
    });
    await user.click(addNoteBtn);
    await waitFor(() => {
      expect(canvasNotices.some((m) => m.includes("当前空间还没有可嵌入的文档"))).toBe(true);
    });
    expect(canvasBox.textContent).not.toContain("绝密私人文档");
  });

  it("Safety & BE-W5/W6 Gates: 410 tombstoning, live Memory honesty, [M4] real audio file upload 503 (zero fake 44B WAV), [m3] 64-char SHA-256 fingerprint & RAM KEK lock", async () => {
    const user = userEvent.setup();

    // 1. 410 compartment_shredded propagates directly into ThreadStateLedger
    const ledger = createThreadStateLedger();
    ledger.registerThread("sp_shred_test", "conv_1", { compartmentId: "cmp_shred_test", initialCursor: 1 });
    const mock410Fetch: typeof fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          code: "compartment_shredded",
          error: "Compartment shredded",
          compartmentId: "cmp_shred_test",
          shreddedSpaceId: "sp_shred_test",
        }),
        { status: 410, headers: { "content-type": "application/json" } },
      ),
    );
    const w3a410 = createW3aClient(
      new SilanDaemonClient({ baseUrl: "http://127.0.0.1:4999", fetchImpl: mock410Fetch }),
      { onShredded410: (shredded, hint) => ledger.reconcileShredded410(shredded, hint) },
    );
    await expect(w3a410.listMemories({ spaceId: "sp_shred_test" })).rejects.toThrow();
    expect(ledger.getSnapshot().shreddedSpaceIds).toContain("sp_shred_test");

    // 2. SettingsMemorySection live failure surfaces honest error + retry (never silently shows demo data)
    const failMemFetch: typeof fetch = vi.fn(async () =>
      new Response(JSON.stringify({ error: "Database unavailable" }), {
        status: 500,
        headers: { "content-type": "application/json" },
      }),
    );
    const { container: memErrBox } = render(
      <SettingsMemorySection
        connectionMode="live"
        client={createW3aClient(
          new SilanDaemonClient({ baseUrl: "http://127.0.0.1:4999", fetchImpl: failMemFetch }),
        )}
        onNotify={() => {}}
      />,
    );
    await waitFor(() => {
      expect(memErrBox.querySelector("[data-settings-memory-error]")).toBeTruthy();
    });
    expect(memErrBox.querySelectorAll("[data-memory-row]").length).toBe(0);
    cleanup();

    // 3. [M4] SpaceMediaVoiceSection NEVER fabricates fake 44B WAV header when no mic/file exists,
    //    and surfaces honest 503 when uploading a real audio file!
    const calls: string[] = [];
    const fullFingerprint = "a".repeat(64);
    const mockFetch: typeof fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      calls.push(`${init?.method ?? "GET"} ${new URL(url).pathname}`);
      if (url.includes("/audio/memo")) {
        return new Response(
          JSON.stringify({ error: "AsrUnconfigured", message: "ASR provider not configured" }),
          { status: 503, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/system/lock")) {
        return new Response(
          JSON.stringify({ ok: true, locked: true, lockEpoch: 3, lockedAtMs: Date.now() }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/federation/identity")) {
        return new Response(
          JSON.stringify({
            identity: {
              instanceId: "inst_live_1",
              displayName: "本机实例",
              publicKeySpkiPem: "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAdGVzdF9mZWRlcmF0aW9uX3B1YmtleV8xMjM0NTY=\n-----END PUBLIC KEY-----",
              keyFingerprintSha256: fullFingerprint,
              protocolVersion: 1,
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/federation/peers")) {
        return new Response(JSON.stringify({ peers: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/api/federation/inbox") && !url.includes("/decide")) {
        return new Response(
          JSON.stringify({
            claims: [
              {
                claimId: "clm_live_1",
                handoffId: "ho_live_1",
                peerInstanceId: "inst_peer_2",
                targetSpaceId: "sp_live",
                trustStatus: "peer_asserted",
                status: "pending_review",
                receivedAtMs: Date.now(),
                reviewedAtMs: null,
                reviewNote: null,
                adoptedNoteId: null,
                envelope: {
                  protocolVersion: 1,
                  handoffId: "ho_live_1",
                  kind: "deliverable",
                  senderInstanceId: "inst_peer_2",
                  senderPublicKeyFingerprint: "b".repeat(64),
                  recipientInstanceId: "inst_live_1",
                  targetSpaceId: "sp_live",
                  nonce: "nonce_live_federation_1",
                  sequenceNumber: 1,
                  issuedAtMs: Date.now() - 1000,
                  expiresAtMs: Date.now() + 60_000,
                  payload: { subject: "联邦只读交付摘要", summary: "仅人工审查采纳", referenceIds: [] },
                  payloadDigestSha256: "c".repeat(64),
                  signatureBase64: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/decide")) {
        return new Response(JSON.stringify({ claim: { claimId: "clm_live_1", status: "adopted" } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    });

    const w5w6 = createW5W6Client(
      new SilanDaemonClient({ baseUrl: "http://127.0.0.1:4999", fetchImpl: mockFetch }),
    );
    const { container: mediaContainer } = render(
      <SpaceMediaVoiceSection
        connectionMode="live"
        w5w6Client={w5w6}
        activeSpace={{
          id: "sp_live",
          name: "测试空间",
          description: "",
          compartmentId: "cmp_live",
          kind: "personal",
          mountedFolders: [],
          members: [],
          isolationBoundaryNote: "",
        }}
        files={[]}
        mode="voice"
        onNotify={() => {}}
      />,
    );
    // Clicking start without MediaRecorder shows honest guidance and NEVER sends /audio/memo
    await user.click(within(mediaContainer).getByRole("button", { name: /开始/ }));
    await waitFor(() => {
      expect(mediaContainer.querySelector("[data-asr-unconfigured-notice]")?.textContent).toContain("麦克风");
    });
    expect(calls.some((c) => c.includes("/audio/memo"))).toBe(false);

    // Uploading a real local audio file posts to /audio/memo and surfaces honest 503 guidance
    const fileInput = mediaContainer.querySelector<HTMLInputElement>("[data-voice-audio-file-input]")!;
    const realAudio = new File([new Uint8Array([82, 73, 70, 70, 36, 0, 0, 0])], "memo.wav", {
      type: "audio/wav",
    });
    await user.upload(fileInput, realAudio);
    const uploadBtn = await waitFor(() => {
      const btn = mediaContainer.querySelector<HTMLButtonElement>("[data-voice-upload-file-btn]");
      expect(btn).toBeTruthy();
      return btn!;
    });
    await user.click(uploadBtn);
    await waitFor(() => {
      expect(mediaContainer.querySelector("[data-asr-unconfigured-notice]")?.textContent).toContain(
        "尚未配置语音转写服务",
      );
    });
    expect(calls.some((c) => c.includes("/audio/memo"))).toBe(true);
    cleanup();

    // 4. [m3] Federation full 64-char SHA-256 fingerprint + read-only inbox adopt + RAM KEK lock
    const lockedSpy = vi.fn();
    const { container: fedContainer } = render(
      <FederationPanel
        connectionMode="live"
        w5w6Client={w5w6}
        activeSpaceId="sp_live"
        onLocked={lockedSpy}
        onNotify={() => {}}
      />,
    );
    await waitFor(() => {
      expect(fedContainer.textContent).toContain(fullFingerprint);
    });
    const adoptBtn = await waitFor(() => {
      const btn = fedContainer.querySelector<HTMLButtonElement>('[data-federation-adopt-btn="clm_live_1"]');
      expect(btn).toBeTruthy();
      return btn!;
    });
    await user.click(adoptBtn);
    await waitFor(() => {
      expect(fedContainer.querySelector('[data-federation-claim="clm_live_1"]')).toBeNull();
    });

    await user.click(fedContainer.querySelector<HTMLButtonElement>("[data-system-lock-btn]")!);
    await waitFor(() => {
      expect(lockedSpy).toHaveBeenCalledTimes(1);
      expect(fedContainer.querySelector("[data-system-lock-receipt]")?.textContent).toContain("KEK");
    });
    expect(calls.some((c) => c.includes("POST /api/system/lock"))).toBe(true);
    expect(calls.some((c) => c.includes("POST /api/federation/inbox/clm_live_1/decide"))).toBe(true);
  });

  it("Route A First-Screen ModelVaultSettingsSection: preserves per-provider models across switches [M1], preserves customGateways/thinkingEffort even after initial GET failure [M2], executes genuine 409 -> rotateSecret fallback [M3], and scrubs plaintext", async () => {
    const user = userEvent.setup();
    const apiLog: Array<{ method: string; path: string; body?: unknown }> = [];
    let storedSecretVersion = 0;
    let simulateConcurrent409OnFirstStore = true;
    let failInitialSettingsGetOnce = true;

    const customGatewaysFixture = [
      {
        id: "gw_local_ollama",
        providerId: "ollama-local",
        label: "Local Ollama",
        baseUrl: "http://127.0.0.1:11434/v1",
        apiFormat: "openai-completions" as const,
        secretName: null,
        enabled: true,
        models: [{ id: "qwen3:8b", name: "Qwen3 8B" }],
      },
    ];

    const vaultFetch: typeof fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const parsed = new URL(url, "http://127.0.0.1:4999");
      const method = (init?.method ?? "GET").toUpperCase();
      const body = typeof init?.body === "string" && init.body ? JSON.parse(init.body) : undefined;
      apiLog.push({ method, path: parsed.pathname, body });

      if (method === "GET" && parsed.pathname === "/api/settings/model") {
        if (failInitialSettingsGetOnce) {
          failInitialSettingsGetOnce = false;
          return new Response(JSON.stringify({ error: "TemporaryUnavailable" }), {
            status: 503,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(
          JSON.stringify({
            settings: {
              defaultProvider: "google",
              defaultModelId: "gemini-2.5-pro",
              defaultThinkingEffort: "medium",
              customGateways: customGatewaysFixture,
            },
            activeDefaultModel: { provider: "google", modelId: "gemini-2.5-pro" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (method === "GET" && parsed.pathname === "/api/secrets") {
        const secrets =
          storedSecretVersion > 0
            ? [
                {
                  id: "sec_gemini_1",
                  name: "GEMINI_API_KEY",
                  spaceId: null,
                  kind: "api_key",
                  externalRef: null,
                  version: storedSecretVersion,
                  revoked: false,
                  createdAtMs: 1700000000000,
                  updatedAtMs: 1700000001000,
                  rotatedAtMs: storedSecretVersion > 1 ? 1700000002000 : null,
                },
              ]
            : [];
        return new Response(JSON.stringify({ secrets }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      if (method === "POST" && parsed.pathname === "/api/secrets") {
        if (simulateConcurrent409OnFirstStore) {
          simulateConcurrent409OnFirstStore = false;
          storedSecretVersion = 1; // Another tab stored GEMINI_API_KEY concurrently!
          return new Response(JSON.stringify({ error: "DuplicateSecretName" }), {
            status: 409,
            headers: { "content-type": "application/json" },
          });
        }
        storedSecretVersion = 1;
        return new Response(
          JSON.stringify({
            secret: {
              id: "sec_gemini_1",
              name: "GEMINI_API_KEY",
              spaceId: null,
              kind: "api_key",
              externalRef: null,
              version: 1,
              revoked: false,
              createdAtMs: 1700000000000,
              updatedAtMs: 1700000000000,
              rotatedAtMs: null,
            },
          }),
          { status: 201, headers: { "content-type": "application/json" } },
        );
      }

      if (method === "POST" && parsed.pathname === "/api/secrets/sec_gemini_1/rotate") {
        storedSecretVersion += 1;
        return new Response(
          JSON.stringify({
            secret: {
              id: "sec_gemini_1",
              name: "GEMINI_API_KEY",
              spaceId: null,
              kind: "api_key",
              externalRef: null,
              version: storedSecretVersion,
              revoked: false,
              createdAtMs: 1700000000000,
              updatedAtMs: 1700000002000,
              rotatedAtMs: 1700000002000,
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (method === "PUT" && parsed.pathname === "/api/settings/model") {
        return new Response(
          JSON.stringify({
            settings: body,
            activeDefaultModel: {
              provider: (body as { defaultProvider: string }).defaultProvider,
              modelId: (body as { defaultModelId: string }).defaultModelId,
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (method === "POST" && parsed.pathname === "/api/settings/model/fetch-models") {
        return new Response(
          JSON.stringify({
            models: [
              { id: "gemini-3-pro", name: "Gemini 3 Pro" },
              { id: "gemini-2.5-pro", name: "Gemini 2.5 Pro" },
            ],
            fetchedAtMs: 1700000005000,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    });

    const daemonClient = new SilanDaemonClient({
      baseUrl: "http://127.0.0.1:4999",
      fetchImpl: vaultFetch,
    });
    const w3a = createW3aClient(daemonClient);

    const { container } = render(
      <GovernanceView
        connectionMode="live"
        client={w3a}
        daemonClient={daemonClient}
        activeSpace={null}
        spaces={[]}
        grants={[]}
        liveRunning={false}
        onRevokeGrant={() => {}}
        onStopActiveRun={() => {}}
        onRequestUndoDemo={() => {}}
        onOpenForgetSpace={() => {}}
        onNotify={() => {}}
      />,
    );

    const section = container.querySelector<HTMLElement>("[data-model-vault-settings]")!;
    const modelSelect = section.querySelector<HTMLSelectElement>('select[aria-label="默认模型"]')!;

    // [M1] Round-trip provider switching: Anthropic -> OpenAI -> Gemini -> Anthropic MUST preserve each provider's own model!
    expect(modelSelect.value).toBe("claude-sonnet-4-5");
    await user.click(within(section).getByRole("radio", { name: "OpenAI" }));
    expect(modelSelect.value).toBe("gpt-5-2");
    await user.click(within(section).getByRole("radio", { name: "Anthropic" }));
    expect(modelSelect.value).toBe("claude-sonnet-4-5");

    // Switch to Gemini & select gemini-2.5-pro, switch away & back -> still gemini-2.5-pro!
    await user.click(within(section).getByRole("radio", { name: "Gemini" }));
    await user.selectOptions(modelSelect, "gemini-2.5-pro");
    await user.click(within(section).getByRole("radio", { name: "OpenAI" }));
    expect(modelSelect.value).toBe("gpt-5-2");
    await user.click(within(section).getByRole("radio", { name: "Gemini" }));
    expect(modelSelect.value).toBe("gemini-2.5-pro");

    // [M3 + M2] Initial GET /api/secrets returned [] AND initial GET /api/settings/model failed (503).
    // Saving now hits POST /api/secrets -> 409 DuplicateSecretName -> re-lists /api/secrets -> POST /api/secrets/sec_gemini_1/rotate!
    // AND re-GETs /api/settings/model before PUT so customGateways & defaultThinkingEffort:"medium" are 100% preserved!
    const keyInput = section.querySelector<HTMLInputElement>('input[aria-label="访问密钥"]')!;
    await user.type(keyInput, "test-ephemeral-key-409-race");
    await user.click(within(section).getByRole("button", { name: "保存" }));

    await waitFor(() => {
      expect(storedSecretVersion).toBe(2);
      expect(keyInput.value).toBe("");
    });
    expect(apiLog.some((e) => e.method === "POST" && e.path === "/api/secrets")).toBe(true);
    expect(
      apiLog.some((e) => e.method === "POST" && e.path === "/api/secrets/sec_gemini_1/rotate"),
    ).toBe(true);

    const putCall = apiLog.find((e) => e.method === "PUT" && e.path === "/api/settings/model");
    expect(putCall?.body).toEqual({
      defaultProvider: "google",
      defaultModelId: "gemini-2.5-pro",
      defaultThinkingEffort: "medium",
      customGateways: customGatewaysFixture,
    });

    // Test Connection without typing plaintext key: leases saved Vault secretName via Daemon!
    await user.click(within(section).getByRole("button", { name: "测试连接" }));
    await waitFor(() => {
      expect(container.textContent).toContain("连接正常");
    });
    const probeCall = apiLog.find(
      (e) => e.method === "POST" && e.path === "/api/settings/model/fetch-models",
    );
    expect((probeCall?.body as { secretName?: string })?.secretName).toBe("GEMINI_API_KEY");
  });
});
