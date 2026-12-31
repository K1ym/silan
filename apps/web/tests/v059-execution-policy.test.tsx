// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Space, WorkspaceGrant } from "@silan/contracts";
import type { ApiHealthStatus, ExecutionPolicyState } from "../src/transport/system-api.ts";
import { ExecutionPolicySettingsCard } from "../src/views/ExecutionPolicySettingsCard.tsx";
import { SettingsDialogView } from "../src/views/SettingsDialogView.tsx";
import { SpaceAuthorityDrawer } from "../src/views/SpaceAuthorityDrawer.tsx";

interface RecordedCall {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
}

const TEST_SPACE: Space = {
  id: "sp_policy",
  name: "主权策略空间",
  description: "验证执行策略与持续托付",
  compartmentId: "cmp_sp_policy",
  spaceKind: "personal",
  status: "active",
  lifecycleState: "active",
  archivedAtMs: null,
  mountedFolders: ["/tmp/work"],
  tags: [],
  isCodeSpace: false,
  createdAtMs: 1_700_000_000_000,
  updatedAtMs: 1_700_000_000_000,
};

const SAMPLE_GRANT: WorkspaceGrant = {
  id: "gr_live_1",
  spaceId: "sp_policy",
  compartmentId: "cmp_sp_policy",
  ownerActorId: "human:owner",
  actorScope: "silan:brain",
  actionClass: "s2.files_patch_batch",
  effectClass: "reversible",
  canonicalMountRoot: "/tmp/work",
  authorityEpoch: 4,
  mandateFingerprint: "a".repeat(64),
  status: "active",
  term: { kind: "until_revoked" },
  grantVersion: 1,
  sourceFiberId: "fib_live_1",
  sourceBatchId: "bat_live_1",
  proposalDigestSha256: "b".repeat(64),
  grantedAtMs: 1_700_000_100_000,
  revokedAtMs: null,
  revokedReason: null,
  createdAtMs: 1_700_000_100_000,
  updatedAtMs: 1_700_000_100_000,
};

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function recordRequest(input: RequestInfo | URL, init?: RequestInit): RecordedCall {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  const method = (init?.method ?? "GET").toUpperCase();
  const body = typeof init?.body === "string" && init.body ? JSON.parse(init.body) : undefined;
  return { method, url, body };
}

function makePolicyState(overrides?: {
  authorizationMode?: "legacy_trust_cell" | "explicit_default_b";
  enableDetachedRuns?: boolean;
  source?: "default" | "persisted_setting" | "cli_or_env";
  fieldSources?: {
    authorizationMode: "default" | "persisted_setting" | "cli_or_env";
    enableDetachedRuns: "default" | "persisted_setting" | "cli_or_env";
  };
  lockedFields?: { authorizationMode: boolean; enableDetachedRuns: boolean };
  transition?: ExecutionPolicyState["transition"];
}): ExecutionPolicyState {
  const authorizationMode = overrides?.authorizationMode ?? "legacy_trust_cell";
  const enableDetachedRuns = overrides?.enableDetachedRuns ?? false;
  const fieldSources = overrides?.fieldSources ?? {
    authorizationMode: overrides?.source ?? "default",
    enableDetachedRuns: overrides?.source ?? "default",
  };
  const source = overrides?.source ?? fieldSources.authorizationMode;
  return {
    policy: { authorizationMode, enableDetachedRuns },
    persisted:
      source === "persisted_setting"
        ? { authorizationMode, enableDetachedRuns, updatedAtMs: 1_700_000_500_000 }
        : null,
    defaults: { authorizationMode: "legacy_trust_cell", enableDetachedRuns: false },
    source,
    fieldSources,
    lockedFields: overrides?.lockedFields ?? { authorizationMode: false, enableDetachedRuns: false },
    runtime: {
      workspaceGrantsSchemaReady: authorizationMode === "explicit_default_b",
      detachedStorageEnabled: enableDetachedRuns,
      outboxSchedulerRunning: enableDetachedRuns,
    },
    ...(overrides?.transition ? { transition: overrides.transition } : {}),
  };
}

function makeHealth(state: ExecutionPolicyState): ApiHealthStatus {
  return {
    ok: true,
    status: "ready",
    version: "0.5.9",
    chainValid: true,
    reconciledCount: 0,
    authorizationMode: state.policy.authorizationMode,
    enableDetachedRuns: state.policy.enableDetachedRuns,
    executionPolicySource: state.source,
    executionPolicySources: state.fieldSources,
    capabilities: {
      noteRevisions: true,
      canvasBlockTransclusion: true,
      workspaceGrantsEnabled: state.policy.authorizationMode === "explicit_default_b",
      detachedStorageEnabled: state.policy.enableDetachedRuns,
      eventsSse: true,
    },
  };
}

afterEach(() => {
  cleanup();
  window.localStorage.removeItem("silan:lab-mode");
  vi.restoreAllMocks();
});

describe("ExecutionPolicySettingsCard", () => {
  it("hot-enables detached runs and continuous delegation, tucks capabilities behind disclosure, and requires inline confirmation before downgrading", async () => {
    const calls: RecordedCall[] = [];
    let currentState = makePolicyState();
    const policyEvents: unknown[] = [];
    const onEvent = (ev: Event) => policyEvents.push((ev as CustomEvent).detail);
    window.addEventListener("silan:execution-policy-changed", onEvent);

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const c = recordRequest(input, init);
      calls.push(c);

      if (c.url === "/api/settings/execution-policy" && c.method === "GET") {
        return jsonResponse(currentState);
      }
      if (c.url === "/api/health" && c.method === "GET") {
        return jsonResponse(makeHealth(currentState));
      }
      if (c.url === "/api/settings/execution-policy" && c.method === "PUT") {
        const body = (c.body ?? {}) as {
          authorizationMode?: "legacy_trust_cell" | "explicit_default_b";
          enableDetachedRuns?: boolean;
        };
        const prevMode = currentState.policy.authorizationMode;
        const nextMode = body.authorizationMode ?? prevMode;
        const nextDetached = body.enableDetachedRuns ?? currentState.policy.enableDetachedRuns;
        const rolledBack = prevMode === "explicit_default_b" && nextMode === "legacy_trust_cell";
        currentState = makePolicyState({
          authorizationMode: nextMode,
          enableDetachedRuns: nextDetached,
          source: "persisted_setting",
          fieldSources: {
            authorizationMode:
              body.authorizationMode !== undefined
                ? "persisted_setting"
                : currentState.fieldSources.authorizationMode,
            enableDetachedRuns:
              body.enableDetachedRuns !== undefined
                ? "persisted_setting"
                : currentState.fieldSources.enableDetachedRuns,
          },
          transition: {
            authorizationModeChanged: nextMode !== prevMode,
            detachedRunsChanged: nextDetached !== currentState.policy.enableDetachedRuns,
            rolledBackFromDefaultB: rolledBack,
            revokedGrantCount: rolledBack ? 2 : 0,
            revokedGrantIds: rolledBack ? ["gr_1", "gr_2"] : [],
            authorityEpochBumped: rolledBack,
            authorityEpoch: rolledBack ? 9 : 8,
            staledFiberCount: rolledBack ? 1 : 0,
            abortedRunCount: rolledBack ? 1 : 0,
            requiresRestart: false,
          },
        });
        return jsonResponse(currentState);
      }
      throw new Error(`Unexpected request: ${c.method} ${c.url}`);
    });

    const onPolicyUpdated = vi.fn();
    const { container } = render(
      <ExecutionPolicySettingsCard onPolicyUpdated={onPolicyUpdated} onToast={vi.fn()} />,
    );

    await screen.findByText("运行与持续托付策略");
    expect(container.textContent).not.toContain("Default B");
    expect(container.textContent).not.toContain("TrustCell");

    // Expand collapsible runtime capability disclosure
    fireEvent.click(screen.getByRole("button", { name: /查看运行能力详情/ }));
    expect(screen.getByText("笔记历史版本")).toBeTruthy();
    expect(screen.getByText("画布段落引用")).toBeTruthy();
    expect(screen.getByText("持续托付")).toBeTruthy();
    expect(screen.getByText("后台续跑存储")).toBeTruthy();
    expect(screen.getByText("实时状态推送")).toBeTruthy();
    expect(container.querySelector('[data-capability="detachedStorageEnabled"]')?.getAttribute("data-enabled")).toBe("false");
    expect(container.querySelector('[data-capability="workspaceGrantsEnabled"]')?.getAttribute("data-enabled")).toBe("false");

    // 1. Hot-enable detached runs
    fireEvent.click(screen.getByRole("switch", { name: "切换页面后在后台继续运行" }));
    await waitFor(() => {
      expect(calls.some((c) => c.method === "PUT" && c.url === "/api/settings/execution-policy")).toBe(true);
      expect(container.querySelector('[data-capability="detachedStorageEnabled"]')?.getAttribute("data-enabled")).toBe("true");
    });
    expect(calls.find((c) => c.method === "PUT")?.body).toEqual({ enableDetachedRuns: true });
    expect(onPolicyUpdated).toHaveBeenCalledTimes(1);

    // 2. Hot-enable continuous delegation
    fireEvent.click(screen.getByRole("switch", { name: "持续托付模式" }));
    await waitFor(() => {
      expect(screen.getByText("已开启")).toBeTruthy();
      expect(container.querySelector('[data-capability="workspaceGrantsEnabled"]')?.getAttribute("data-enabled")).toBe("true");
    });
    expect(calls.filter((c) => c.method === "PUT").at(-1)?.body).toEqual({
      authorizationMode: "explicit_default_b",
    });

    // 3. Downgrading MUST require inline confirmation first
    const putCountBeforeDowngrade = calls.filter((c) => c.method === "PUT").length;
    fireEvent.click(screen.getByRole("switch", { name: "持续托付模式" }));
    await screen.findByText(
      /关闭持续托付并切回逐次确认后，将立即撤销全部活跃持续托付、失效临时授权并中止进行中的托管任务/,
    );
    expect(calls.filter((c) => c.method === "PUT").length).toBe(putCountBeforeDowngrade);

    // Cancel keeps continuous delegation enabled with zero PUT
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(calls.filter((c) => c.method === "PUT").length).toBe(putCountBeforeDowngrade);

    // Confirm downgrade executes PUT and displays atomic rollback receipt
    fireEvent.click(screen.getByRole("switch", { name: "持续托付模式" }));
    fireEvent.click(await screen.findByRole("button", { name: "确认切换并撤销活跃托付" }));
    await waitFor(() => {
      expect(screen.getByText("已完成权限收束回执")).toBeTruthy();
      expect(screen.getByText(/已撤销活跃持续托付 2 项/)).toBeTruthy();
      expect(container.querySelector('[data-capability="workspaceGrantsEnabled"]')?.getAttribute("data-enabled")).toBe("false");
    });
    expect(calls.filter((c) => c.method === "PUT").at(-1)?.body).toEqual({
      authorizationMode: "legacy_trust_cell",
    });
    expect(policyEvents.length).toBe(3);

    window.removeEventListener("silan:execution-policy-changed", onEvent);
  });

  it("shows a single quiet lock note for locked fields and recovers honestly on 409 conflict and 403 non-human error", async () => {
    const calls: RecordedCall[] = [];
    const lockedState = makePolicyState({
      authorizationMode: "legacy_trust_cell",
      enableDetachedRuns: false,
      source: "cli_or_env",
      fieldSources: { authorizationMode: "cli_or_env", enableDetachedRuns: "default" },
      lockedFields: { authorizationMode: true, enableDetachedRuns: false },
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const c = recordRequest(input, init);
      calls.push(c);
      if (c.url === "/api/settings/execution-policy" && c.method === "GET") {
        return jsonResponse(lockedState);
      }
      if (c.url === "/api/health" && c.method === "GET") {
        return jsonResponse(makeHealth(lockedState));
      }
      if (c.url === "/api/settings/execution-policy" && c.method === "PUT") {
        return jsonResponse(
          {
            error: "ExecutionPolicyLockedByCliOrEnv: enableDetachedRuns is locked by CLI/env override",
            code: "policy_locked_by_cli_or_env",
            policy: { authorizationMode: "legacy_trust_cell", enableDetachedRuns: false },
            source: "cli_or_env",
            fieldSources: { authorizationMode: "cli_or_env", enableDetachedRuns: "cli_or_env" },
            lockedFields: { authorizationMode: true, enableDetachedRuns: true },
          },
          409,
        );
      }
      throw new Error(`Unexpected request: ${c.method} ${c.url}`);
    });

    render(<ExecutionPolicySettingsCard onToast={vi.fn()} />);
    await screen.findByText(/「持续托付模式」当前由本机启动配置固定/);

    const authSwitch = screen.getByRole("switch", { name: "持续托付模式" });
    expect(authSwitch.getAttribute("aria-disabled") === "true" || (authSwitch as HTMLButtonElement).disabled).toBe(true);

    // Trigger 409 on unlocked switch to verify honest state reconciliation + unified single lock note
    fireEvent.click(screen.getByRole("switch", { name: "切换页面后在后台继续运行" }));
    await screen.findByText("该策略项已由启动配置固定");
    await screen.findByText(/「切换页面后在后台继续运行」与「持续托付模式」当前由本机启动配置固定/);

    cleanup();
    vi.restoreAllMocks();

    // Verify 403 non-human/restricted authority error on GET while still allowing capability disclosure
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "/api/settings/execution-policy") {
        return jsonResponse(
          { error: "SovereignGateDenied: reading execution policy settings requires unrestricted human authority" },
          403,
        );
      }
      if (url === "/api/health") {
        return jsonResponse(makeHealth(makePolicyState()));
      }
      throw new Error(`Unexpected request: ${url}`);
    });

    render(<ExecutionPolicySettingsCard onToast={vi.fn()} />);
    await screen.findByText("当前会话无权访问或修改运行策略");
    fireEvent.click(screen.getByRole("button", { name: /查看运行能力详情/ }));
    expect(screen.getByText("笔记历史版本")).toBeTruthy();

    cleanup();
    vi.restoreAllMocks();

    // Verify 403 non-human/restricted authority error on PUT keeps state honest
    const writableState = makePolicyState();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const c = recordRequest(input, init);
      if (c.url === "/api/settings/execution-policy" && c.method === "GET") {
        return jsonResponse(writableState);
      }
      if (c.url === "/api/health" && c.method === "GET") {
        return jsonResponse(makeHealth(writableState));
      }
      if (c.url === "/api/settings/execution-policy" && c.method === "PUT") {
        return jsonResponse(
          { error: "SovereignGateDenied: updating execution policy settings requires unrestricted human authority" },
          403,
        );
      }
      throw new Error(`Unexpected request: ${c.method} ${c.url}`);
    });

    render(<ExecutionPolicySettingsCard onToast={vi.fn()} />);
    await screen.findByText("切换页面后在后台继续运行");
    fireEvent.click(screen.getByRole("switch", { name: "切换页面后在后台继续运行" }));
    await screen.findByText("当前会话无权访问或修改运行策略");
  });

  it("mounts prominently inside SettingsDialogView's 隐私、权限与备份 section above workspace lock", async () => {
    const state = makePolicyState();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "/api/settings/execution-policy") return jsonResponse(state);
      if (url === "/api/health") return jsonResponse(makeHealth(state));
      if (url.startsWith("/api/privacy/audit")) {
        return jsonResponse({
          auditedAtMs: Date.now(),
          ring0ChainValid: true,
          authorityEpoch: 1,
          imeAuthorityEpoch: 1,
          imeDevices: [],
          mcpMemoryClients: [],
          memoryAccessLog: [],
          spend: { utcDay: "2026-12-30", budget: { enabled: false, dailyLimitUsd: 100, perTaskLimitUsd: 0, allowUnpricedUsage: true, dailyCapUsd: null, perTaskCapUsd: null }, dailySpentUsd: 0, remainingDailyUsd: 1_000_000, totalSpentUsd: 0, records: [], unpricedRecordCount: 0, hasUnpricedUsage: false, costKnown: true },
          fileEffects: [],
          pendingShredCompartments: [],
          compartments: [],
          botCompartments: [],
        });
      }
      if (url === "/api/settings/model") {
        return jsonResponse({
          settings: { defaultProvider: "openai", defaultModelId: "gpt-4o", defaultThinkingEffort: "off", customGateways: [] },
          activeDefaultModel: null,
        });
      }
      if (url.startsWith("/api/settings/model/catalog")) return jsonResponse({ catalog: { entries: [] } });
      if (url.startsWith("/api/secrets")) return jsonResponse({ secrets: [] });
      if (url.startsWith("/api/onboarding/probe")) {
        return jsonResponse({ probedAtMs: Date.now(), anyConfigured: false, configuredProviders: [], providers: [] });
      }
      return jsonResponse({});
    });

    render(
      <SettingsDialogView
        open
        initialTab="privacy"
        onOpenChange={vi.fn()}
        activeSpace={TEST_SPACE}
        theme="light"
        onThemeChange={vi.fn()}
        onMountFolder={vi.fn().mockResolvedValue(undefined)}
        onForgetSpace={vi.fn().mockResolvedValue(undefined)}
        onToast={vi.fn()}
      />,
    );

    const policyHeading = await screen.findByText("运行与持续托付策略");
    const lockHeading = await screen.findByText("立即锁定工作区");
    expect(policyHeading.compareDocumentPosition(lockHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("SpaceAuthorityDrawer Default B live sync", () => {
  it("supports inline 一键开启持续托付 and auto-refreshes grants on silan:execution-policy-changed", async () => {
    const calls: RecordedCall[] = [];
    let currentState = makePolicyState({ authorizationMode: "legacy_trust_cell" });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const c = recordRequest(input, init);
      calls.push(c);

      if (c.url === "/api/health" && c.method === "GET") {
        return jsonResponse(makeHealth(currentState));
      }
      if (c.url === "/api/settings/execution-policy" && c.method === "GET") {
        return jsonResponse(currentState);
      }
      if (c.url === "/api/settings/execution-policy" && c.method === "PUT") {
        const body = (c.body ?? {}) as { authorizationMode?: "legacy_trust_cell" | "explicit_default_b" };
        currentState = makePolicyState({
          authorizationMode: body.authorizationMode ?? currentState.policy.authorizationMode,
          source: "persisted_setting",
        });
        return jsonResponse(currentState);
      }
      if (c.url.startsWith("/api/spaces/sp_policy/grants") && c.method === "GET") {
        return jsonResponse({
          spaceId: "sp_policy",
          authorizationMode: "explicit_default_b",
          grants: [SAMPLE_GRANT],
          snapshotCursor: 4,
        });
      }
      throw new Error(`Unexpected request: ${c.method} ${c.url}`);
    });

    // Scenario A: inline one-click enable inside SpaceAuthorityDrawer
    render(
      <SpaceAuthorityDrawer
        open
        onOpenChange={vi.fn()}
        space={TEST_SPACE}
        defaultTab="grants"
        onToast={vi.fn()}
      />,
    );

    await screen.findByText("当前未启用持续托付模式");
    fireEvent.click(screen.getByRole("button", { name: "一键开启持续托付" }));

    await waitFor(() => {
      expect(screen.getByText("持续托付已启用")).toBeTruthy();
      expect(screen.getByText("/tmp/work")).toBeTruthy();
    });
    expect(calls.find((c) => c.method === "PUT" && c.url === "/api/settings/execution-policy")?.body).toEqual({
      authorizationMode: "explicit_default_b",
    });

    // Scenario B: external silan:execution-policy-changed event auto-refreshes open drawer live
    currentState = makePolicyState({ authorizationMode: "legacy_trust_cell", source: "persisted_setting" });
    window.dispatchEvent(new CustomEvent("silan:execution-policy-changed", { detail: currentState }));
    await screen.findByText("当前未启用持续托付模式");
  });

  it("shows honest locked notice when /api/health reports authorizationMode locked by cli_or_env", async () => {
    const lockedState = makePolicyState({
      authorizationMode: "legacy_trust_cell",
      source: "cli_or_env",
      fieldSources: { authorizationMode: "cli_or_env", enableDetachedRuns: "default" },
      lockedFields: { authorizationMode: true, enableDetachedRuns: false },
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "/api/health") return jsonResponse(makeHealth(lockedState));
      throw new Error(`Unexpected request: ${url}`);
    });

    render(
      <SpaceAuthorityDrawer
        open
        onOpenChange={vi.fn()}
        space={TEST_SPACE}
        defaultTab="grants"
      />,
    );

    await screen.findByText(/授权模式当前由启动参数（CLI）或环境变量锁定/);
    expect(screen.queryByRole("button", { name: "一键开启持续托付" })).toBeNull();
  });

  it("handles 409 lock conflict honestly when 一键开启持续托付 races with CLI/env lock", async () => {
    const unlockedHealth = makeHealth(makePolicyState({ authorizationMode: "legacy_trust_cell" }));
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const c = recordRequest(input, init);
      if (c.url === "/api/health" && c.method === "GET") return jsonResponse(unlockedHealth);
      if (c.url === "/api/settings/execution-policy" && c.method === "PUT") {
        return jsonResponse(
          {
            error: "ExecutionPolicyLockedByCliOrEnv: authorizationMode is locked",
            code: "policy_locked_by_cli_or_env",
          },
          409,
        );
      }
      throw new Error(`Unexpected request: ${c.method} ${c.url}`);
    });

    render(
      <SpaceAuthorityDrawer
        open
        onOpenChange={vi.fn()}
        space={TEST_SPACE}
        defaultTab="grants"
      />,
    );

    fireEvent.click(await screen.findByRole("button", { name: "一键开启持续托付" }));
    await screen.findByText(/授权模式已由启动参数（CLI）或环境变量锁定/);
    expect(screen.queryByRole("button", { name: "一键开启持续托付" })).toBeNull();
  });
});
