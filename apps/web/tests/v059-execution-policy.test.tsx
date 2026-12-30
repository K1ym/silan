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
  vi.restoreAllMocks();
});

describe("ExecutionPolicySettingsCard", () => {
  it("hot-enables detached runs and Default B, shows live /api/health capabilities, and requires inline confirmation before downgrading", async () => {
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

    await screen.findByText("运行与授权策略（持久化）");
    expect(screen.getByText("笔记历史时间轴")).toBeTruthy();
    expect(screen.getByText("跨画布段落引用")).toBeTruthy();
    expect(screen.getByText("持续托付")).toBeTruthy();
    expect(screen.getByText("离页续跑存储")).toBeTruthy();
    expect(screen.getByText("SSE 事件流")).toBeTruthy();
    expect(container.querySelector('[data-capability="detachedStorageEnabled"]')?.getAttribute("data-enabled")).toBe("false");
    expect(container.querySelector('[data-capability="workspaceGrantsEnabled"]')?.getAttribute("data-enabled")).toBe("false");

    // 1. Hot-enable detached runs
    fireEvent.click(screen.getByRole("switch", { name: "离页后台续跑" }));
    await waitFor(() => {
      expect(calls.some((c) => c.method === "PUT" && c.url === "/api/settings/execution-policy")).toBe(true);
      expect(container.querySelector('[data-capability="detachedStorageEnabled"]')?.getAttribute("data-enabled")).toBe("true");
    });
    expect(calls.find((c) => c.method === "PUT")?.body).toEqual({ enableDetachedRuns: true });
    expect(onPolicyUpdated).toHaveBeenCalledTimes(1);

    // 2. Hot-enable Default B standing grants
    fireEvent.click(screen.getByRole("switch", { name: "持续托付模式" }));
    await waitFor(() => {
      expect(screen.getByText("Default B 已开启")).toBeTruthy();
      expect(container.querySelector('[data-capability="workspaceGrantsEnabled"]')?.getAttribute("data-enabled")).toBe("true");
    });
    expect(calls.filter((c) => c.method === "PUT").at(-1)?.body).toEqual({
      authorizationMode: "explicit_default_b",
    });

    // 3. Downgrading Default B -> TrustCell MUST require inline confirmation first
    const putCountBeforeDowngrade = calls.filter((c) => c.method === "PUT").length;
    fireEvent.click(screen.getByRole("switch", { name: "持续托付模式" }));
    await screen.findByText(
      /降级为单次确认（TrustCell）将立即原子撤销全部活跃持续授权、失效临时租约并中止不合规在途批次/,
    );
    expect(calls.filter((c) => c.method === "PUT").length).toBe(putCountBeforeDowngrade);

    // Cancel keeps Default B enabled with zero PUT
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(calls.filter((c) => c.method === "PUT").length).toBe(putCountBeforeDowngrade);

    // Confirm downgrade executes PUT and displays atomic rollback receipt
    fireEvent.click(screen.getByRole("switch", { name: "持续托付模式" }));
    fireEvent.click(await screen.findByRole("button", { name: "确认降级并撤销活跃授权" }));
    await waitFor(() => {
      expect(screen.getByText("已完成原子降级回执")).toBeTruthy();
      expect(screen.getByText(/已撤销活跃持续授权 2 项/)).toBeTruthy();
      expect(container.querySelector('[data-capability="workspaceGrantsEnabled"]')?.getAttribute("data-enabled")).toBe("false");
    });
    expect(calls.filter((c) => c.method === "PUT").at(-1)?.body).toEqual({
      authorizationMode: "legacy_trust_cell",
    });
    expect(policyEvents.length).toBe(3);

    window.removeEventListener("silan:execution-policy-changed", onEvent);
  });

  it("disables CLI/env locked fields cleanly and recovers honestly on 409 lock conflict and 403 non-human error", async () => {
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
    await screen.findByText(/授权模式已由启动参数（CLI）或环境变量锁定/);

    const authSwitch = screen.getByRole("switch", { name: "持续托付模式" });
    expect(authSwitch.getAttribute("aria-disabled") === "true" || (authSwitch as HTMLButtonElement).disabled).toBe(true);

    // Trigger 409 on unlocked switch to verify honest state reconciliation + lock banner
    fireEvent.click(screen.getByRole("switch", { name: "离页后台续跑" }));
    await screen.findByText("该策略项已由启动参数或环境变量锁定");
    await screen.findByText(/离页后台续跑已由启动参数（CLI）或环境变量锁定/);

    cleanup();
    vi.restoreAllMocks();

    // Verify 403 non-human/restricted authority error on GET while still rendering /api/health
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
    expect(screen.getByText("笔记历史时间轴")).toBeTruthy();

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
    await screen.findByText("离页后台续跑");
    fireEvent.click(screen.getByRole("switch", { name: "离页后台续跑" }));
    await screen.findByText("当前会话无权访问或修改运行策略");
  });

  it("mounts prominently inside SettingsDialogView's 外观与系统 tab above system lock", async () => {
    const state = makePolicyState();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "/api/settings/execution-policy") return jsonResponse(state);
      if (url === "/api/health") return jsonResponse(makeHealth(state));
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
        initialTab="appearance"
        onOpenChange={vi.fn()}
        activeSpace={TEST_SPACE}
        theme="light"
        onThemeChange={vi.fn()}
        onMountFolder={vi.fn().mockResolvedValue(undefined)}
        onForgetSpace={vi.fn().mockResolvedValue(undefined)}
        onToast={vi.fn()}
      />,
    );

    const policyHeading = await screen.findByText("运行与授权策略（持久化）");
    const lockHeading = await screen.findByText("锁定本机内存密钥（KEK）");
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

    await screen.findByText("当前守护进程未启用 Default B 持续授权");
    fireEvent.click(screen.getByRole("button", { name: "一键开启持续托付" }));

    await waitFor(() => {
      expect(screen.getByText("Default B 已启用")).toBeTruthy();
      expect(screen.getByText("/tmp/work")).toBeTruthy();
    });
    expect(calls.find((c) => c.method === "PUT" && c.url === "/api/settings/execution-policy")?.body).toEqual({
      authorizationMode: "explicit_default_b",
    });

    // Scenario B: external silan:execution-policy-changed event auto-refreshes open drawer live
    currentState = makePolicyState({ authorizationMode: "legacy_trust_cell", source: "persisted_setting" });
    window.dispatchEvent(new CustomEvent("silan:execution-policy-changed", { detail: currentState }));
    await screen.findByText("当前守护进程未启用 Default B 持续授权");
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
