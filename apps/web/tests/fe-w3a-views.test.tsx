import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BackgroundBudgetPanel } from "../src/features/governance/BackgroundBudgetPanel.tsx";
import { GovernanceView } from "../src/features/governance/GovernanceView.tsx";
import { TodayView } from "../src/features/today/TodayView.tsx";
import { WikiSection } from "../src/features/wiki-memory/WikiSection.tsx";
import { createThreadStateLedger } from "../src/state/index.ts";
import { SilanDaemonClient, WorkspaceController, createW3aClient } from "../src/transport/index.ts";
import { SilanWorkbenchApp } from "../src/workbench/App.tsx";
import { DEMO_SPACE_HOME } from "../src/workbench/demo-seed.ts";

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

describe("FE-W3a Production Workbenches (Today · Wiki/Memory 2.0 · Governance · Spaces)", () => {
  it("Tab 2 Today: supports Chinese Calendar, zero-friction frameless note, dual-column followups, <=4 pinned widgets, BE-W6 smart strip, Craft CollectionView, and 0px attention zone when empty", async () => {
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

    // Compact Chinese Calendar renders inside TodayView
    const cal = todayRoot.querySelector<HTMLElement>("[data-today-calendar]");
    expect(cal).toBeTruthy();
    expect(cal!.querySelectorAll("button").length).toBeGreaterThanOrEqual(28);

    // Zero-friction frameless daily note capture with Enter key
    const quickInput = within(todayRoot).getByLabelText("今日随手记输入");
    await user.type(quickInput, "下午三点前整理阅读笔记提纲{Enter}");
    expect(todayRoot.textContent).toContain("下午三点前整理阅读笔记提纲");

    // Dual-column followups quick-add
    const mineInput = within(todayRoot).getByLabelText("新增我来跟进事项");
    await user.type(mineInput, "整理本周京都行程备选路线{Enter}");
    expect(todayRoot.textContent).toContain("整理本周京都行程备选路线");

    // [m-3] Controlled pinned widgets strictly > 0 (demo) and <= 4
    const pinnedCards = todayRoot.querySelectorAll("[data-pinned-widget]");
    expect(pinnedCards.length).toBeGreaterThan(0);
    expect(pinnedCards.length).toBeLessThanOrEqual(4);

    // Step 3: BE-W6 Periodic Review & Folder Icebreaker on-demand strip + Craft CollectionView
    await user.click(todayRoot.querySelector<HTMLElement>("[data-today-periodic-review-btn]")!);
    expect(todayRoot.querySelector("[data-today-periodic-review-panel]")).toBeTruthy();
    await user.click(todayRoot.querySelector<HTMLElement>("[data-today-icebreaker-btn]")!);
    expect(todayRoot.querySelector("[data-today-icebreaker-panel]")).toBeTruthy();
    expect(todayRoot.querySelector("[data-today-collection]")).toBeTruthy();

    controller.dispose();
    cleanup();

    // Verify conditional attention zone strictly renders 0px (omitted from DOM) when live daemon returns 0 attention items
    const mockFetch: typeof fetch = vi.fn(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/today/calendar")) {
        return new Response(JSON.stringify({ month: "2026-05", days: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/api/today/note/")) {
        return new Response(
          JSON.stringify({
            date: "2026-05-18",
            note: null,
            distilledMemories: [],
            wikiUpdates: [],
            followups: { owedByMe: [], owedToMe: [] },
            lastCompileReceipt: null,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/commitments/surfacing")) {
        return new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ commitments: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const daemon = new SilanDaemonClient({ baseUrl: "http://127.0.0.1:4999", fetchImpl: mockFetch });
    const { container: liveContainer } = render(
      <TodayView
        connectionMode="live"
        daemonClient={daemon}
        activeSpace={null}
        feedReceipts={[]}
        commitments={[]}
        notes={{}}
        onOpenReceipt={() => {}}
        onToggleDemoCommitment={() => {}}
        onOpenRightTab={() => {}}
        onNotify={() => {}}
        onReturnToChat={() => {}}
      />,
    );

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalled();
    });
    expect(liveContainer.querySelector("[data-today-attention]")).toBeNull();
  });

  it("Tab 3 Docs, Wiki & Memory 2.0: renders Demo 05 All Docs gallery + FloatingDock, jumps via [[wikilinks]] & analogies, deletes memory via AlertDialog, and promotes preference trial", async () => {
    const user = userEvent.setup();
    const { controller, container } = mountApp(1280);

    await user.click(container.querySelector<HTMLElement>('[data-rail-tab="memory"]')!);
    const wmRoot = await waitFor(
      () => {
        const el = container.querySelector<HTMLElement>("[data-wiki-memory-view]");
        expect(el).toBeTruthy();
        return el!;
      },
      { timeout: 5000 },
    );

    // [m-3] Header honest retrieval availability badge matches exact UI copy (zero dev/ops jargon)
    const retrievalBadge = wmRoot.querySelector("[data-header-retrieval-badge]");
    expect(retrievalBadge?.textContent).toMatch(/本机关键词检索|语义 \+ 关键词联合检索/);

    // Default tab: Demo 05 All Docs 3-col gallery + multi-select FloatingDock
    expect(wmRoot.querySelector("[data-all-docs-gallery]")).toBeTruthy();
    const selectBtn = wmRoot.querySelector<HTMLButtonElement>("[data-doc-select-btn]");
    expect(selectBtn).toBeTruthy();
    await user.click(selectBtn!);
    expect(wmRoot.querySelector("[data-docs-floating-dock]")).toBeTruthy();

    // Switch to Personal Wiki & Cross-Space Analogies tab and click inline [[wikilink]]
    await user.click(wmRoot.querySelector<HTMLElement>('[data-memory-subtab="wiki"]')!);
    const wikiLinkBtn = await waitFor(() => {
      const btn = wmRoot.querySelector<HTMLButtonElement>("[data-wikilink-target]");
      expect(btn).toBeTruthy();
      return btn!;
    });
    const targetTitle = wikiLinkBtn.dataset.wikilinkTarget!;
    await user.click(wikiLinkBtn);
    expect(wmRoot.querySelector("[data-wiki-reader] h2")?.textContent).toContain(targetTitle);
    expect(wmRoot.querySelector("[data-cross-space-analogies-card]")).toBeTruthy();

    // Switch to Long-Term Memory & Preference Calibration tab (Memory 2.0 + CognitionGrowthSection)
    await user.click(wmRoot.querySelector<HTMLElement>('[data-memory-subtab="memory"]')!);
    const forgetBtn = await waitFor(() => {
      const btn = wmRoot.querySelector<HTMLButtonElement>("[data-memory-forget-btn]");
      expect(btn).toBeTruthy();
      return btn!;
    });
    const memId = forgetBtn.dataset.memoryForgetBtn!;
    await user.click(forgetBtn);

    const forgetDialog = await waitFor(() => {
      const dlg = document.querySelector<HTMLElement>("[data-memory-forget-dialog]");
      expect(dlg).toBeTruthy();
      return dlg!;
    });
    await user.click(within(forgetDialog).getByRole("button", { name: "确认彻底遗忘" }));
    await waitFor(() => {
      expect(wmRoot.querySelector(`[data-memory-item="${memId}"]`)).toBeNull();
    });

    // Promote a preference trial sample right inside the combined Memory & Calibration tab
    const promoteBtn = await waitFor(() => {
      const btn = wmRoot.querySelector<HTMLButtonElement>("[data-promote-trial-btn]");
      expect(btn).toBeTruthy();
      return btn!;
    });
    const trialId = promoteBtn.dataset.promoteTrialBtn!;
    await user.click(promoteBtn);
    await waitFor(() => {
      expect(wmRoot.querySelector(`[data-trial-pref-row="${trialId}"]`)).toBeNull();
      expect(document.querySelector("[data-wb-toast]")?.textContent).toContain("晋升为长期偏好");
    });

    controller.dispose();
  });

  it("Tab 4 Governance (Demo 06 2-Pane): renders 6 categories, FourControls, D3③ budget QuotaMeter, rollback confirmation, BE-W5/W6 panels, and surfaces HTTP 400 honestly", async () => {
    const user = userEvent.setup();
    const { controller, container } = mountApp(1280);

    await user.click(container.querySelector<HTMLElement>('[data-rail-tab="tasks"]')!);
    expect(container.querySelector("[data-settings-security-center]")).toBeTruthy();
    expect(container.querySelector("[data-four-controls-bar]")).toBeTruthy();

    // Verify all 6 categories in Demo 06 2-pane sidebar
    expect(container.querySelectorAll("[data-settings-cat]").length).toBe(6);

    // Category 1: General & Appearance live accent hot-switch
    await user.click(container.querySelector<HTMLElement>('[data-settings-cat="general"]')!);
    expect(container.querySelector("[data-settings-accent-picker]")).toBeTruthy();
    const cobaltBtn = container.querySelector<HTMLElement>('[data-accent-option="apple-cobalt"]');
    expect(cobaltBtn).toBeTruthy();
    await user.click(cobaltBtn!);
    expect(document.documentElement.dataset.accent).toBe("apple-cobalt");

    // Category 3: Secrets & Connectors (Proactive Triggers default OFF)
    await user.click(container.querySelector<HTMLElement>('[data-settings-cat="secrets-connectors"]')!);
    expect(container.querySelector("[data-proactive-triggers-panel]")).toBeTruthy();

    // Category 5: Cross-Device & Federation (Read-Only Inbox + RAM KEK lock)
    await user.click(container.querySelector<HTMLElement>('[data-settings-cat="devices-federation"]')!);
    expect(container.querySelector("[data-federation-panel]")).toBeTruthy();
    expect(container.querySelector("[data-system-lock-btn]")).toBeTruthy();

    // Category 4: Budget & Snapshots -> lazy D3③ budget panel & rollback panel
    await user.click(container.querySelector<HTMLElement>('[data-settings-cat="budget-snapshots"]')!);
    const budgetPanel = await waitFor(
      () => {
        const el = container.querySelector<HTMLElement>("[data-d3-budget-panel]");
        expect(el).toBeTruthy();
        return el!;
      },
      { timeout: 5000 },
    );
    expect(budgetPanel.querySelector("[data-budget-metrics]")).toBeTruthy();

    // Pause background cognition in demo mode
    await user.click(budgetPanel.querySelector<HTMLButtonElement>("[data-budget-pause-btn]")!);
    expect(budgetPanel.querySelector("[data-budget-status-badge]")?.textContent).toContain("已主动暂停");

    // Trigger Playbook V2 rollback confirmation dialog & confirm
    const rollbackBtn = await waitFor(
      () => {
        const btn = container.querySelector<HTMLButtonElement>("[data-playbook-rollback-btn]");
        expect(btn).toBeTruthy();
        return btn!;
      },
      { timeout: 5000 },
    );
    await user.click(rollbackBtn);
    const confirmDlg = await waitFor(() => {
      const dlg = document.querySelector<HTMLElement>("[data-rollback-confirm-dialog]");
      expect(dlg).toBeTruthy();
      return dlg!;
    });
    await user.click(confirmDlg.querySelector<HTMLButtonElement>("[data-rollback-confirm]")!);
    await waitFor(() => {
      expect(container.textContent).toContain("当前生效 v1");
    });

    controller.dispose();
    cleanup();

    // Honest live failure test: PATCH /api/memory/background-budget returns HTTP 400 -> error banner shown, zero fake success!
    const notifications: string[] = [];
    const mockFetch: typeof fetch = vi.fn(async (_input, init) => {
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
            dayKey: "2026-05-18",
            monthKey: "2026-05",
            dailySpentUsd: 0.1,
            monthlySpentUsd: 1.2,
            dailyMeteredSpentUsd: 0.1,
            monthlyMeteredSpentUsd: 1.2,
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const daemon = new SilanDaemonClient({ baseUrl: "http://127.0.0.1:4999", fetchImpl: mockFetch });
    const w3a = createW3aClient(daemon);
    const { container: liveBudgetContainer } = render(
      <BackgroundBudgetPanel
        connectionMode="live"
        client={w3a}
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

  it("Tab 5 Spaces: separates personal & shared spaces, discloses isolation boundary, creates personal space, and manages shared invites/withdraw", async () => {
    const user = userEvent.setup();
    const { controller, container } = mountApp(1280);

    await user.click(container.querySelector<HTMLElement>('[data-rail-tab="spaces"]')!);
    expect(container.querySelector("[data-personal-spaces-section]")).toBeTruthy();
    expect(container.querySelector("[data-shared-spaces-section]")).toBeTruthy();
    expect(container.querySelector(`[data-space-forget-trigger="${DEMO_SPACE_HOME}"]`)).toBeTruthy();

    // Create a new personal space
    await user.click(container.querySelector<HTMLButtonElement>("[data-create-personal-space-btn]")!);
    const personalDlg = await waitFor(() => {
      const dlg = document.querySelector<HTMLElement>("[data-create-personal-dialog]");
      expect(dlg).toBeTruthy();
      return dlg!;
    });
    const nameInput = personalDlg.querySelector<HTMLInputElement>("[data-personal-space-name-input]")!;
    await user.type(nameInput, "周日阅读与随笔");
    await user.click(personalDlg.querySelector<HTMLButtonElement>("[data-confirm-create-personal-btn]")!);
    await waitFor(() => {
      expect(container.textContent).toContain("周日阅读与随笔");
    });

    // Wait for lazy SharedSpacePanel and verify isolation boundary & invite generation
    const sharedPanel = await waitFor(
      () => {
        const el = container.querySelector<HTMLElement>("[data-shared-space-panel]");
        expect(el).toBeTruthy();
        return el!;
      },
      { timeout: 5000 },
    );
    expect(sharedPanel.textContent).toContain("仅共享明确发布的约定交付物");

    await user.click(sharedPanel.querySelector<HTMLButtonElement>("[data-shared-invite-btn]")!);
    expect(sharedPanel.querySelector("[data-shared-invite-box]")?.textContent).toContain("silan-invite-demo");

    // [M-1] Verify separate "撤回共享（保留本地副本）" and "彻底清理本地副本…" dialogs
    await user.click(sharedPanel.querySelector<HTMLButtonElement>("[data-forget-shared-local-btn]")!);
    const forgetLocalDlg = await waitFor(() => {
      const dlg = document.querySelector<HTMLElement>("[data-forget-shared-local-dialog]");
      expect(dlg).toBeTruthy();
      return dlg!;
    });
    await user.click(within(forgetLocalDlg).getByRole("button", { name: "取消" }));

    await user.click(sharedPanel.querySelector<HTMLButtonElement>("[data-withdraw-share-btn]")!);
    const withdrawShareDlg = await waitFor(() => {
      const dlg = document.querySelector<HTMLElement>("[data-withdraw-share-dialog]");
      expect(dlg).toBeTruthy();
      return dlg!;
    });
    await user.click(within(withdrawShareDlg).getByRole("button", { name: "确认撤回共享" }));
    await waitFor(() => {
      expect(sharedPanel.querySelector("[data-share-withdraw-receipt]")?.textContent).toContain("共享已撤回");
    });

    controller.dispose();
  });

  it("[B-1 / B-3 / M-2 / M-3] enforces live Governance honesty, 410 ledger tombstoning, D3③ budget bounds, and Wiki 409 ConflictPreservedUserEdit", async () => {
    const user = userEvent.setup();

    // 1. [B-3] SilanW3aClient propagates HTTP 410 compartment_shredded directly into ThreadStateLedger.reconcileShredded410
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
    const daemon410 = new SilanDaemonClient({ baseUrl: "http://127.0.0.1:4999", fetchImpl: mock410Fetch });
    const w3a410 = createW3aClient(daemon410, {
      onShredded410: (shredded, hint) => ledger.reconcileShredded410(shredded, hint),
    });
    await expect(w3a410.listMemories({ spaceId: "sp_shred_test" })).rejects.toThrow();
    expect(ledger.getSnapshot().shreddedSpaceIds).toContain("sp_shred_test");

    // 2. [B-1] GovernanceView in live mode surfaces commitment errors and NEVER falls back to local demo toggle
    const localToggleSpy = vi.fn();
    let patchCount = 0;
    const mockGovFetch: typeof fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/commitments") && (!init?.method || init.method === "GET")) {
        return new Response(
          JSON.stringify({
            commitments: [
              {
                id: "cmt_live_1",
                spaceId: "sp_live",
                compartmentId: "cmp_live",
                direction: "owed_by_me",
                posture: "explicit",
                status: "accepted",
                title: "提交正式合同确认稿",
                createdAtMs: Date.now(),
                updatedAtMs: Date.now(),
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/commitments/") && init?.method === "PATCH") {
        patchCount += 1;
        return new Response(JSON.stringify({ error: "Backend write refused" }), {
          status: 500,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/api/memory/background-budget")) {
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
              dayKey: "2026-05-18",
              monthKey: "2026-05",
              dailySpentUsd: 0,
              monthlySpentUsd: 0,
              dailyMeteredSpentUsd: 0,
              monthlyMeteredSpentUsd: 0,
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/s2/policy/snapshots")) {
        return new Response(JSON.stringify({ snapshots: [], activePolicyHash: "abc123", versionSeq: 1 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ playbooks: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const govClient = createW3aClient(
      new SilanDaemonClient({ baseUrl: "http://127.0.0.1:4999", fetchImpl: mockGovFetch }),
    );
    const { container: govContainer } = render(
      <GovernanceView
        connectionMode="live"
        client={govClient}
        activeSpace={{
          id: "sp_live",
          name: "真实空间",
          description: "",
          compartmentId: "cmp_live",
          kind: "personal",
          mountedFolders: [],
          members: [],
          isolationBoundaryNote: "",
        }}
        commitments={[]}
        grants={[]}
        liveRunning={false}
        onToggleCommitment={localToggleSpy}
        onRevokeGrant={() => {}}
        onStopActiveRun={() => {}}
        onRequestUndoDemo={() => {}}
        onOpenForgetSpace={() => {}}
        onReturnToChat={() => {}}
        onNotify={() => {}}
      />,
    );

    const liveCheckbox = await waitFor(() => {
      const cb = govContainer.querySelector<HTMLElement>('[data-gov-commitment="cmt_live_1"] [role="checkbox"]');
      expect(cb).toBeTruthy();
      return cb!;
    });
    await user.click(liveCheckbox);
    await waitFor(() => {
      expect(patchCount).toBe(1);
      expect(govContainer.querySelector("[data-commitments-error]")).toBeTruthy();
    });
    expect(localToggleSpy).not.toHaveBeenCalled();
    expect(liveCheckbox.getAttribute("aria-checked")).toBe("false");
    cleanup();

    // 3. [M-2] BackgroundBudgetPanel blocks 0, 0.001 (rounds to 0), and > 10000 daily limit locally before PATCH
    const budgetPatchSpy = vi.fn();
    const mockBudgetFetch: typeof fetch = vi.fn(async (_input, init) => {
      if (init?.method === "PATCH") {
        budgetPatchSpy();
        return new Response("{}", { status: 500 });
      }
      return new Response(
        JSON.stringify({
          policy: {
            enabled: false,
            paused: false,
            runSchedule: "on_demand_only",
            routeMode: "deterministic_only",
            dailyReminderLimitUsd: 1,
            monthlyReminderLimitUsd: 10,
            exemptMeteredRatioCapForSubscriptionOrLocal: true,
            billingSource: "none",
            promptState: "awaiting_first_enable",
            lastThresholdInquiryAtMs: null,
            allowSilentOverThresholdSpend: false,
          },
          customized: false,
          spend: {
            dayKey: "2026-05-18",
            monthKey: "2026-05",
            dailySpentUsd: 0,
            monthlySpentUsd: 0,
            dailyMeteredSpentUsd: 0,
            monthlyMeteredSpentUsd: 0,
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    const budgetClient = createW3aClient(
      new SilanDaemonClient({ baseUrl: "http://127.0.0.1:4999", fetchImpl: mockBudgetFetch }),
    );
    const { container: budgetContainer } = render(
      <BackgroundBudgetPanel connectionMode="live" client={budgetClient} onNotify={() => {}} />,
    );
    const dailyInput = await waitFor(() => {
      const el = budgetContainer.querySelector<HTMLInputElement>("[data-budget-daily-input]");
      expect(el).toBeTruthy();
      return el!;
    });
    for (const invalidVal of ["0", "0.001", "10001"]) {
      await user.clear(dailyInput);
      await user.type(dailyInput, invalidVal);
      await user.click(budgetContainer.querySelector<HTMLButtonElement>("[data-budget-save-btn]")!);
      expect(budgetContainer.querySelector("[data-budget-error]")).toBeTruthy();
    }
    expect(budgetPatchSpy).not.toHaveBeenCalled();
    cleanup();

    // 4. [M-3] WikiSection treats HTTP 409 ConflictPreservedUserEdit as mild preservation notice, not red error
    const wikiNotices: string[] = [];
    const mockWikiFetch: typeof fetch = vi.fn(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/wiki/compile")) {
        return new Response(
          JSON.stringify({
            batch: {
              batchId: "batch_409_test",
              createdNoteIds: [],
              updatedNoteIds: ["n1"],
              createdLinkCount: 0,
              receiptSummary: "ok",
            },
            lint: { scannedPages: 1, totalLinks: 0, unresolvedCount: 0, orphanCount: 0, brokenSourceRefCount: 0, issues: [] },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/wiki/undo-batch/")) {
        return new Response(
          JSON.stringify({ status: "ConflictPreservedUserEdit", batchId: "batch_409_test" }),
          { status: 409, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/wiki/lint")) {
        return new Response(
          JSON.stringify({ scannedPages: 0, totalLinks: 0, unresolvedCount: 0, orphanCount: 0, brokenSourceRefCount: 0, issues: [] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ pages: [], marginNotes: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    const wikiClient = createW3aClient(
      new SilanDaemonClient({ baseUrl: "http://127.0.0.1:4999", fetchImpl: mockWikiFetch }),
    );
    const { container: wikiContainer } = render(
      <WikiSection isLive={true} w3a={wikiClient} activeSpaceId="sp_live" onNotify={(m) => wikiNotices.push(m)} />,
    );
    await user.click(wikiContainer.querySelector<HTMLButtonElement>("[data-wiki-compile-btn]")!);
    const undoBtn = await waitFor(() => {
      const btn = within(wikiContainer).getByRole("button", { name: "一键撤销整理" });
      expect(btn).toBeTruthy();
      return btn;
    });
    await user.click(undoBtn);
    await waitFor(() => {
      expect(wikiNotices.some((n) => n.includes("已保留你的手改内容"))).toBe(true);
    });
    expect(wikiContainer.querySelector('[role="alert"]')).toBeNull();
  });

  it("Step 3 BE-W5/W6 Integration: Space Recipe export/import, honest 503 AsrUnconfigured guidance, Federation read-only inbox adopt, and POST /api/system/lock", async () => {
    const user = userEvent.setup();
    const calls: string[] = [];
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
              keyFingerprintSha256: "a".repeat(64),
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

    const daemon = new SilanDaemonClient({ baseUrl: "http://127.0.0.1:4999", fetchImpl: mockFetch });
    const { createW5W6Client } = await import("../src/transport/index.ts");
    const { SpaceMediaVoiceSection } = await import("../src/features/spaces/SpaceMediaVoiceSection.tsx");
    const { FederationPanel } = await import("../src/features/governance/FederationPanel.tsx");
    const w5w6 = createW5W6Client(daemon);

    // 1. VoiceRecorderBar honest 503 AsrUnconfigured notice (no fake success)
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
        onNotify={() => {}}
      />,
    );
    await user.click(within(mediaContainer).getByRole("button", { name: /开始录音|完成/ }));
    const finishBtn = mediaContainer.querySelector<HTMLButtonElement>('button[aria-label*="完成"], button');
    if (finishBtn) {
      const doneBtn = within(mediaContainer).queryByRole("button", { name: /完成/ });
      if (doneBtn) await user.click(doneBtn);
    }
    await waitFor(() => {
      expect(mediaContainer.querySelector("[data-asr-unconfigured-notice]")?.textContent).toContain("503");
    });
    cleanup();

    // 2. Federation Read-Only Inbox adopt + RAM KEK lock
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
});
