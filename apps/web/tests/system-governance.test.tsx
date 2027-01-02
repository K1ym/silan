// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Space } from "@silan/contracts";
import { getLabMode, LAB_MODE_CHANGED_EVENT, setLabMode } from "../src/lib/lab-mode.ts";
import { BackupPrivacySettingsPanel } from "../src/views/BackupPrivacySettingsPanel.tsx";
import { ImeDevicesSettingsPanel } from "../src/views/ImeDevicesSettingsPanel.tsx";
import { encodeQrMatrix, PairingQrCodeSvg } from "../src/views/PairingQrCodeSvg.tsx";
import { SettingsDialogView } from "../src/views/SettingsDialogView.tsx";
import { CustomGatewaysPanel, VaultBudgetSettingsPanel } from "../src/views/VaultBudgetSettingsPanel.tsx";

const SAMPLE_SPACE: Space = {
  id: "sp_alpha",
  name: "研究与写作",
  compartmentId: "cmp_sp_alpha",
  description: "核心空间",
  spaceKind: "personal",
  isCodeSpace: false,
  tags: [],
  status: "active",
  lifecycleState: "active",
  archivedAtMs: null,
  mountedFolders: [],
  createdAtMs: 1_700_000_000_000,
  updatedAtMs: 1_700_000_000_000,
};

const EMPTY_SPEND = {
  utcDay: "2026-12-30",
  budget: { enabled: false, dailyLimitUsd: 100, perTaskLimitUsd: 0, allowUnpricedUsage: true, dailyCapUsd: null, perTaskCapUsd: null },
  dailySpentUsd: 0,
  remainingDailyUsd: 1_000_000,
  totalSpentUsd: 0,
  records: [],
  unpricedRecordCount: 0,
  hasUnpricedUsage: false,
  costKnown: true,
};

interface RecordedCall {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
}

function jsonResponse(payload: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json", ...(headers ?? {}) },
  });
}

function reqInfo(input: RequestInfo | URL, init?: RequestInit): RecordedCall {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  const method = (init?.method ?? "GET").toUpperCase();
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  return { method, url, body };
}

afterEach(() => {
  cleanup();
  window.localStorage.removeItem("silan:lab-mode");
  vi.restoreAllMocks();
});

describe("lab-mode flag", () => {
  it("defaults to false, persists to localStorage, and dispatches silan:lab-mode-changed", () => {
    expect(getLabMode()).toBe(false);
    const events: boolean[] = [];
    const listener = (ev: Event) => events.push(Boolean((ev as CustomEvent<boolean>).detail));
    window.addEventListener(LAB_MODE_CHANGED_EVENT, listener);

    setLabMode(true);
    expect(getLabMode()).toBe(true);
    expect(window.localStorage.getItem("silan:lab-mode")).toBe("true");
    expect(events).toEqual([true]);

    setLabMode(false);
    expect(getLabMode()).toBe(false);
    expect(window.localStorage.getItem("silan:lab-mode")).toBe("false");
    expect(events).toEqual([true, false]);

    window.removeEventListener(LAB_MODE_CHANGED_EVENT, listener);
  });
});

describe("PairingQrCodeSvg", () => {
  it("encodes a real IME pairing URL into a valid ISO/IEC 18004 QR matrix with semantic SVG fill", () => {
    const pairUrl = "http://192.168.1.10:4731/pair#token=abcDEF_0123456789-xyz987654321";
    const matrix = encodeQrMatrix(pairUrl, 3);
    const size = matrix.moduleCount;

    expect(matrix.version).toBeGreaterThanOrEqual(4);
    expect(size).toBe(17 + 4 * matrix.version);
    expect(matrix.gridSize).toBe(size + 6);
    expect(matrix.modules[0]![0]).toBe(1);
    expect(matrix.modules[3]![3]).toBe(1);
    expect(matrix.modules[1]![1]).toBe(0);
    expect(matrix.modules[0]![size - 1]).toBe(1);
    expect(matrix.modules[size - 1]![0]).toBe(1);
    expect(matrix.modules[size - 8]![8]).toBe(1);
    expect(matrix.modules[6]![8]).toBe(1);
    expect(matrix.modules[6]![9]).toBe(0);

    const { container } = render(<PairingQrCodeSvg value={pairUrl} size={148} />);
    const svg = screen.getByRole("img", { name: "Silan 输入法扫码配对二维码" });
    expect(svg.getAttribute("viewBox")).toBe(`0 0 ${matrix.gridSize} ${matrix.gridSize}`);
    const path = container.querySelector("svg path");
    expect(path?.getAttribute("fill")).toBe("currentColor");
    expect(path?.getAttribute("d")?.startsWith("M")).toBe(true);
    expect(container.querySelector("[style]")).toBeNull();
  });
});

describe("ImeDevicesSettingsPanel", () => {
  it("keeps IME QR pairing prominent and folds compute nodes, relay reclaim (主控序号) and standby inbox (远程停止指令)", async () => {
    const calls: RecordedCall[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const c = reqInfo(input, init);
      calls.push(c);

      if (c.url.startsWith("/api/privacy/devices") && c.method === "GET") {
        return jsonResponse({
          observedAtMs: Date.now(),
          includeRevoked: false,
          identityCorrelation: "separate_by_role_and_source_id",
          summary: { totalCount: 1, imeSessionCount: 1, activeImeSessionCount: 1, computeNodeCount: 0, activeComputeNodeCount: 0, directConnectedComputeNodeCount: 0, activeLeaseCount: 0 },
          devices: [{
            entryKey: "ime_session:dev_phone_1",
            sourceId: "dev_phone_1",
            role: "ime_session",
            label: "Pixel 9 随身手机",
            authorizationStatus: "active",
            visibleScope: { spaces: [{ spaceId: "sp_alpha", spaceName: "研究与写作", lifecycleState: "active" }], scopes: ["ime:assist", "ime:voice:transcribe"], globalAssistMemory: true },
            connectivity: { liveConnectionState: "unobservable", lastActivityAtMs: 1_700_000_500_000, lastActivitySource: "ime_session_last_seen" },
            activeLeaseCount: null,
            createdAtMs: 1_700_000_000_000,
            revokedAtMs: null,
          }],
        });
      }
      if (c.url === "/api/auth/pairing-token" && c.method === "POST") {
        return jsonResponse({ grantId: "grant_01", pairUrl: "http://192.168.1.20:4731/pair#token=pairToken_1234567890abcdef", scopes: ["ime:assist", "ime:voice:transcribe", "ime:memory:write"], allowedSpaceIds: ["sp_alpha"], deviceLabel: "书房手机", expiresAtMs: Date.now() + 300_000, createdAtMs: Date.now() }, 201);
      }
      if (c.url === "/api/privacy/devices/dev_phone_1/revoke" && c.method === "POST") {
        return jsonResponse({ revokedEpoch: 3, shredded: true, shredOutcome: { status: "Shredded" } });
      }
      if (c.url.startsWith("/api/nodes/relay-status")) {
        return jsonResponse({
          ok: true,
          activeRelaySubscriptions: ["https://relay.silan.local"],
          connectedDirectNodes: ["node_workstation"],
          primaryPubId: "pub_primary_1234567890",
          relaySessions: [{ relayOrigin: "https://relay.silan.local", relayUrl: "https://relay.silan.local", role: "primary_host", state: "replaced", fencingToken: 4, authorityEpoch: 2, replacedByFencingToken: 5, replacedByDeviceLabel: "外出笔记本", autoReconnectStopped: true, lastCursorSeq: 12, updatedAtMs: Date.now() }],
          standbyInboxCount: 2,
          anyAutoReconnectStopped: true,
        });
      }
      if (c.url.startsWith("/api/nodes/standby-inbox")) {
        return jsonResponse({
          ok: true,
          persistence: "in_memory_ephemeral",
          items: [
            { id: "env_sb_1", msgType: "STANDBY_MESSAGE", senderPubId: "pub_mobile_8888", senderLabel: "随身待命端", spaceId: "sp_alpha", leaseId: null, fencingToken: 5, authorityEpoch: 2, seqNo: 1, payload: { text: "稍后整理会议纪要" }, receivedAtMs: 1_700_001_000_000, ackedAtMs: 1_700_001_001_000, ackEnvelopeId: "env_ack_1", status: "acked" },
            { id: "env_sb_2", msgType: "STANDBY_STOP", senderPubId: "pub_mobile_8888", senderLabel: "随身待命端", spaceId: "sp_alpha", leaseId: null, fencingToken: 5, authorityEpoch: 2, seqNo: 2, payload: {}, receivedAtMs: 1_700_001_002_000, ackedAtMs: null, ackEnvelopeId: null, status: "received" },
          ],
        });
      }
      if (c.url === "/api/nodes/relay/reclaim" && c.method === "POST") {
        return jsonResponse({ ok: true, session: { relayOrigin: "https://relay.silan.local", relayUrl: "https://relay.silan.local", role: "primary_host", state: "active", fencingToken: 6, authorityEpoch: 2, autoReconnectStopped: false, lastCursorSeq: 12, updatedAtMs: Date.now() } });
      }
      if (c.url === "/api/nodes/pair-token" && c.method === "POST") {
        return jsonResponse({ pairToken: "snp_node_token_xyz1234567890", expiresAtMs: Date.now() + 300_000, allowedSpaceIds: ["sp_alpha"], allowPrivateLan: false, localAllowlist: [], capCeiling: { maxEffectClass: "reversible", maxCostUsdPerTask: null, maxRuntimeMs: 60_000 }, primaryIdentity: { pubId: "pub_primary_1234567890", ed25519PubB64: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=", x25519PubB64: "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=" } }, 201);
      }
      if (c.url === "/api/nodes/node_workstation/revoke" && c.method === "POST") {
        return jsonResponse({ node: { id: "node_workstation", status: "revoked" }, revokedLeaseIds: ["lease_1"] });
      }
      if (c.url === "/api/nodes/node_workstation" && c.method === "DELETE") {
        return jsonResponse({ forgotten: true, nodeId: "node_workstation", purgedLeases: 1, purgedArtifacts: 2 });
      }
      if (c.url.startsWith("/api/nodes") && c.method === "GET") {
        return jsonResponse({
          nodes: [{ id: "node_workstation", name: "书房工作站", ed25519PubB64: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=", x25519PubB64: "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=", transportMode: "direct_private", endpointUrl: "http://192.168.1.33:4732", relayUrl: null, allowedSpaceIds: ["sp_alpha"], allowPrivateLan: true, localAllowlist: [], capCeiling: { maxEffectClass: "reversible", maxCostUsdPerTask: null, maxRuntimeMs: 60_000 }, status: "active", lastHeartbeatMs: 1_700_000_900_000, lastSeenEpoch: 2, createdAtMs: 1_700_000_000_000, updatedAtMs: 1_700_000_900_000 }],
        });
      }
      if (c.url === "/api/spaces") return jsonResponse({ spaces: [SAMPLE_SPACE] });
      return jsonResponse({});
    });

    render(<ImeDevicesSettingsPanel open activeSpace={SAMPLE_SPACE} onToast={vi.fn()} />);
    await waitFor(() => {
      expect(screen.getByText("Pixel 9 随身手机")).toBeTruthy();
      expect(screen.getByText("多设备协作与算力节点")).toBeTruthy();
    });

    // IME pairing & revoke flow works directly in the top section
    fireEvent.change(screen.getByLabelText("设备备注名称"), { target: { value: "书房手机" } });
    fireEvent.change(screen.getByLabelText("配对服务地址"), { target: { value: "http://192.168.1.20:4731" } });
    fireEvent.click(screen.getByRole("button", { name: "生成一次性配对码" }));
    await waitFor(() => {
      expect(screen.getByTestId("ime-pair-url").textContent).toContain("http://192.168.1.20:4731/pair#token=");
      expect(screen.getByRole("img", { name: "Silan 输入法扫码配对二维码" })).toBeTruthy();
    });
    expect(calls.find((c) => c.url === "/api/auth/pairing-token")?.body).toEqual({
      origin: "http://192.168.1.20:4731",
      scopes: ["ime:assist", "ime:voice:transcribe", "ime:memory:write"],
      allowedSpaceIds: ["sp_alpha"],
      deviceLabel: "书房手机",
    });

    fireEvent.click(screen.getByRole("button", { name: "停用并清理记录" }));
    fireEvent.click(screen.getByRole("button", { name: "确认清理并停用" }));
    await waitFor(() => {
      expect(calls.find((c) => c.url === "/api/privacy/devices/dev_phone_1/revoke")?.body).toEqual({ shredCompartment: true, bumpGlobalKernelEpoch: false });
    });

    // Expand folded compute nodes & relay section
    fireEvent.click(screen.getByRole("button", { name: /多设备协作与算力节点/ }));
    await waitFor(() => {
      expect(screen.getByText("书房工作站")).toBeTruthy();
      expect(screen.getByText(/主控序号 #4/)).toBeTruthy();
      expect(screen.getByText("远程停止指令")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "生成节点配对令牌" }));
    await waitFor(() => {
      expect(screen.getByTestId("node-pair-token").textContent).toBe("snp_node_token_xyz1234567890");
    });
    expect(calls.find((c) => c.url === "/api/nodes/pair-token")?.body).toMatchObject({
      allowedSpaceIds: ["sp_alpha"],
      capCeiling: { maxEffectClass: "reversible", maxRuntimeMs: 60_000, maxCostUsdPerTask: null },
      ttlSeconds: 300,
    });

    fireEvent.click(screen.getByRole("button", { name: "夺回主控会话" }));
    await waitFor(() => {
      expect(calls.find((c) => c.url === "/api/nodes/relay/reclaim")?.body).toEqual({ relayUrl: "https://relay.silan.local" });
    });

    fireEvent.click(screen.getByRole("button", { name: "吊销节点" }));
    await waitFor(() => expect(calls.some((c) => c.url === "/api/nodes/node_workstation/revoke" && c.method === "POST")).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "遗忘节点" }));
    fireEvent.click(screen.getByRole("button", { name: "确认彻底遗忘" }));
    await waitFor(() => expect(calls.some((c) => c.url === "/api/nodes/node_workstation" && c.method === "DELETE")).toBe(true));
  });
});

describe("VaultBudgetSettingsPanel & CustomGatewaysPanel", () => {
  it("edits custom gateways via /fetch-models + PUT /api/settings/model using plain Chinese labels", async () => {
    const calls: RecordedCall[] = [];
    const onSettingsUpdated = vi.fn();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const c = reqInfo(input, init);
      calls.push(c);
      if (c.url === "/api/settings/model/fetch-models" && c.method === "POST") {
        return jsonResponse({ models: [{ id: "qwen2.5:14b", name: "Qwen 2.5 14B" }], fetchedAtMs: Date.now() });
      }
      if (c.url === "/api/settings/model" && c.method === "PUT") {
        return jsonResponse({ settings: c.body, activeDefaultModel: null });
      }
      return jsonResponse({});
    });

    render(
      <CustomGatewaysPanel
        settings={{ defaultProvider: "openai", defaultModelId: "gpt-4o", defaultThinkingEffort: "off", customGateways: [] }}
        secrets={[]}
        onSettingsUpdated={onSettingsUpdated}
        onToast={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "添加自定义接口" }));
    fireEvent.change(screen.getByLabelText("接口显示名称"), { target: { value: "本机 Ollama" } });
    fireEvent.change(screen.getByLabelText("自定义接口标识"), { target: { value: "local-ollama" } });
    fireEvent.change(screen.getByLabelText("自定义接口地址"), { target: { value: "http://127.0.0.1:11434/v1" } });
    fireEvent.click(screen.getByRole("button", { name: "测试并拉取模型" }));

    await waitFor(() => expect((screen.getByLabelText("自定义接口模型列表") as HTMLInputElement).value).toBe("qwen2.5:14b"));
    fireEvent.click(screen.getByRole("button", { name: "保存接口" }));
    await waitFor(() => {
      expect(calls.find((c) => c.url === "/api/settings/model" && c.method === "PUT")?.body).toMatchObject({
        customGateways: [expect.objectContaining({ providerId: "local-ollama", label: "本机 Ollama", baseUrl: "http://127.0.0.1:11434/v1", enabled: true })],
      });
      expect(onSettingsUpdated).toHaveBeenCalledTimes(1);
    });
  });

  it("updates spend budget, manages secrets vault with friendly names, hides leak scanner by default, and shows scanner in labMode", async () => {
    const calls: RecordedCall[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const c = reqInfo(input, init);
      calls.push(c);
      if (c.url.startsWith("/api/spend") && c.method === "GET") {
        return jsonResponse({
          ...EMPTY_SPEND,
          dailySpentUsd: 1.25,
          totalSpentUsd: 9.8,
          records: [{ id: "spd_1", spaceId: "sp_alpha", provider: "openai", model: "gpt-4o", inputTokens: 1200, outputTokens: 450, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.04, cachedRatio: 0, turnWeight: "heavyweight", recordedAtMs: 1_700_001_000_000 }],
        });
      }
      if (c.url === "/api/spend/budget" && c.method === "PUT") {
        return jsonResponse({ budget: { enabled: true, dailyLimitUsd: 15, perTaskLimitUsd: 2, allowUnpricedUsage: true, dailyCapUsd: 15, perTaskCapUsd: 2 } });
      }
      if (c.url.startsWith("/api/secrets") && c.method === "GET") {
        return jsonResponse({ secrets: [{ id: "sec_openai", name: "OPENAI_API_KEY", spaceId: null, kind: "api_key", externalRef: null, version: 1, revoked: false, createdAtMs: 1_700_000_000_000, updatedAtMs: 1_700_000_000_000, rotatedAtMs: null }] });
      }
      if (c.url === "/api/secrets" && c.method === "POST") {
        return jsonResponse({ secret: { id: "sec_custom", name: "MY_CUSTOM_KEY", spaceId: null, kind: "api_key", externalRef: null, version: 1, revoked: false, createdAtMs: Date.now(), updatedAtMs: Date.now(), rotatedAtMs: null } }, 201);
      }
      if (c.url === "/api/secrets/sec_openai/rotate" && c.method === "POST") {
        return jsonResponse({ secret: { id: "sec_openai", name: "OPENAI_API_KEY", spaceId: null, kind: "api_key", externalRef: null, version: 2, revoked: false, createdAtMs: 1_700_000_000_000, updatedAtMs: Date.now(), rotatedAtMs: Date.now() } });
      }
      if (c.url === "/api/secrets/sec_openai" && c.method === "DELETE") {
        return jsonResponse({ secret: { id: "sec_openai", name: "OPENAI_API_KEY", spaceId: null, kind: "api_key", externalRef: null, version: 2, revoked: true, createdAtMs: 1_700_000_000_000, updatedAtMs: Date.now(), rotatedAtMs: Date.now() } });
      }
      if (c.url === "/api/secrets/scan" && c.method === "POST") {
        return jsonResponse({ clean: false, findings: [{ kind: "openai_api_key", start: 4, end: 44, maskedPreview: "sk-proj-***" }] });
      }
      return jsonResponse({});
    });

    const { container, rerender } = render(<VaultBudgetSettingsPanel open activeSpace={SAMPLE_SPACE} onToast={vi.fn()} />);
    await waitFor(() => {
      expect(screen.getByText("OpenAI 密钥")).toBeTruthy();
      expect(screen.getByText("OPENAI_API_KEY")).toBeTruthy();
      expect(screen.getByText("openai / gpt-4o")).toBeTruthy();
    });
    // Leak scanner hidden by default (labMode=false)
    expect(screen.queryByText("敏感凭据泄露自检")).toBeNull();

    fireEvent.click(screen.getByRole("switch", { name: "启用费用预算上限" }));
    fireEvent.change(screen.getByLabelText("每日预算上限"), { target: { value: "15" } });
    fireEvent.change(screen.getByLabelText("单任务预算上限"), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "保存预算设置" }));
    await waitFor(() => {
      expect(calls.find((c) => c.url === "/api/spend/budget")?.body).toEqual({ enabled: true, dailyCapUsd: 15, perTaskCapUsd: 2, allowUnpricedUsage: true });
    });

    const secretPlaintext = "sk-never-echo-this-secret-value-99999";
    fireEvent.change(screen.getByLabelText("新增密钥名称"), { target: { value: "MY_CUSTOM_KEY" } });
    fireEvent.change(screen.getByLabelText("新增密钥内容"), { target: { value: secretPlaintext } });
    fireEvent.click(screen.getByRole("button", { name: "存入保险库" }));
    await waitFor(() => {
      expect(calls.find((c) => c.url === "/api/secrets" && c.method === "POST")?.body).toEqual({ name: "MY_CUSTOM_KEY", kind: "api_key", value: secretPlaintext, spaceId: null });
      expect((screen.getByLabelText("新增密钥内容") as HTMLInputElement).value).toBe("");
      expect(container.textContent).not.toContain(secretPlaintext);
    });

    fireEvent.click(screen.getByRole("button", { name: "轮换密钥" }));
    fireEvent.change(screen.getByLabelText("轮换 OPENAI_API_KEY 新密钥"), { target: { value: "sk-rotated-key-value-88888" } });
    fireEvent.click(screen.getByRole("button", { name: "确认轮换" }));
    await waitFor(() => expect(calls.find((c) => c.url === "/api/secrets/sec_openai/rotate")?.body).toEqual({ callerSpaceId: null, value: "sk-rotated-key-value-88888" }));

    fireEvent.click(screen.getByRole("button", { name: "吊销" }));
    fireEvent.click(screen.getByRole("button", { name: "确认吊销" }));
    await waitFor(() => expect(calls.some((c) => c.url === "/api/secrets/sec_openai" && c.method === "DELETE")).toBe(true));

    // Re-render with labMode=true -> leak scanner appears and scans text
    rerender(<VaultBudgetSettingsPanel open activeSpace={SAMPLE_SPACE} labMode onToast={vi.fn()} />);
    expect(screen.getByText("敏感凭据泄露自检")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("待扫描文本"), { target: { value: "key=sk-proj-123456789012345678901234567890" } });
    fireEvent.click(screen.getByRole("button", { name: "执行泄露扫描" }));
    await waitFor(() => {
      expect(screen.getByText("openai_api_key")).toBeTruthy();
      expect(screen.getByText("sk-proj-***")).toBeTruthy();
    });
  });
});

describe("BackupPrivacySettingsPanel", () => {
  it("renders plain Chinese privacy audit, encrypted backup, open export, and hides manual snapshots until labMode=true", async () => {
    const calls: RecordedCall[] = [];
    const createObjectUrlSpy = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:silan-test-backup");
    const revokeObjectUrlSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const c = reqInfo(input, init);
      calls.push(c);
      if (c.url.startsWith("/api/privacy/audit")) {
        return jsonResponse({
          auditedAtMs: 1_700_002_000_000,
          ring0ChainValid: true,
          authorityEpoch: 7,
          imeAuthorityEpoch: 2,
          imeDevices: [],
          mcpMemoryClients: [],
          memoryAccessLog: [
            { id: 1, tsMs: 1_700_001_900_000, actorId: "human:local-session", operation: "search_memory", layer: "L2", callerSpaceId: "sp_alpha", callerConversationId: null, targetMemoryId: null, targetSpaceId: "sp_alpha", targetCompartmentId: "cmp_sp_alpha", crossSpace: false, allowed: true, resultCount: 4 },
            { id: 2, tsMs: 1_700_001_800_000, actorId: "human:local-session", operation: "list_memory", layer: "L0", callerSpaceId: "sp_alpha", callerConversationId: null, targetMemoryId: null, targetSpaceId: "sp_alpha", targetCompartmentId: "cmp_sp_alpha", crossSpace: false, allowed: true, resultCount: 2 },
          ],
          spend: EMPTY_SPEND,
          fileEffects: [{ effectId: "eff_1234567890abcdef", state: "Committed", effectiveClass: "reversible", sinkId: "fs.write", targetPath: "/tmp/doc.md", authorizeEpoch: 7, outcomeDetail: "ok" }],
          pendingShredCompartments: [],
          compartments: [{ spaceId: "sp_alpha", spaceName: "研究与写作", spaceStatus: "active", lifecycleState: "active", compartmentId: "cmp_sp_alpha", activeLegalHolds: 0, pendingShred: false }],
          botCompartments: [],
        });
      }
      if (c.url === "/api/backup/download" && c.method === "POST") {
        return new Response(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]), {
          status: 200,
          headers: { "content-type": "application/octet-stream", "content-disposition": 'attachment; filename="silan-backup.slnbk"', "x-silan-backup-sha256": "a".repeat(64) },
        });
      }
      if (c.url === "/api/backup/open-export" && c.method === "POST") {
        return jsonResponse({ export: { formatVersion: 1, exportedAtMs: Date.now(), outputDir: "/tmp/silan-open-export", excludedSecrets: true, counts: { spaces: 2, notes: 11, memories: 24, syntheses: 2, deliberations: 1, commitments: 5, tensions: 0 }, files: ["manifest.json", "notes/n1.md"] } }, 201);
      }
      if (c.url === "/api/system/upgrade-snapshots" && c.method === "GET") {
        return jsonResponse({ snapshots: [{ snapshotId: "upsnap_20261230_01", fromVersion: "0.4.0", toVersion: "0.5.0", createdAtMs: 1_700_000_000_000, entriesCount: 4, summary: { sqliteCount: 2, secretCount: 1, artifactCount: 1, totalBytes: 65536 } }] });
      }
      if (c.url === "/api/system/upgrade-snapshots" && c.method === "POST") {
        return jsonResponse({ snapshot: { snapshotId: "upsnap_20261230_02", fromVersion: "current", toVersion: "0.6.0", createdAtMs: Date.now(), entriesCount: 4, summary: { sqliteCount: 2, secretCount: 1, artifactCount: 1, totalBytes: 65536 } } }, 201);
      }
      if (c.url === "/api/system/upgrade-snapshots/upsnap_20261230_01/rollback" && c.method === "POST") {
        return jsonResponse({ ok: true, staged: true, restartRequired: true, snapshotId: "upsnap_20261230_01", stagedAtMs: Date.now(), rollback: { snapshotId: "upsnap_20261230_01", fromVersion: "0.4.0", toVersion: "0.5.0", restoredEntries: 0, verifiedChecksums: 4, sqliteIntegrityChecked: 2 }, notice: "Pre-upgrade rollback verified and staged to pending-rollback.json; restart the daemon to apply rollback offline." });
      }
      return jsonResponse({});
    });

    const { rerender } = render(<BackupPrivacySettingsPanel open onToast={vi.fn()} />);
    await waitFor(() => {
      expect(screen.getByText("系统安全校验记录完整")).toBeTruthy();
      expect(screen.getByText("加密备份文件")).toBeTruthy();
      expect(screen.getByText("使用你设定的口令加密打包，口令不会保存在本机。")).toBeTruthy();
      expect(screen.getByText("搜索记忆")).toBeTruthy();
      expect(screen.getByText("查看记忆列表")).toBeTruthy();
      expect(screen.getAllByText("本机本人").length).toBe(2);
      expect(screen.getByText(/归档 · 4 条/)).toBeTruthy();
      expect(screen.getByText(/核心 · 2 条/)).toBeTruthy();
      expect(screen.getByText("fs.write")).toBeTruthy();
    });
    expect(screen.queryByText("升级前手动快照与回滚")).toBeNull();

    fireEvent.change(screen.getByLabelText("备份加密口令"), { target: { value: "strong-passphrase-123" } });
    fireEvent.change(screen.getByLabelText("确认备份加密口令"), { target: { value: "strong-passphrase-123" } });
    fireEvent.click(screen.getByRole("switch", { name: "备份中包含本机密钥材料" }));
    fireEvent.click(screen.getByRole("switch", { name: "二次确认备份包含本机密钥材料" }));
    fireEvent.click(screen.getByRole("button", { name: "下载加密备份" }));
    await waitFor(() => {
      expect(calls.find((c) => c.url === "/api/backup/download")?.body).toEqual({ passphrase: "strong-passphrase-123", includeSecrets: true, confirmIncludeSecrets: true });
      expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
      expect(revokeObjectUrlSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByText(/已完成加密备份：silan-backup\.slnbk/)).toBeTruthy();
    });

    fireEvent.change(screen.getByLabelText("开放导出目标目录"), { target: { value: "/tmp/silan-open-export" } });
    fireEvent.click(screen.getByRole("button", { name: "导出开放档案" }));
    await waitFor(() => {
      expect(calls.find((c) => c.url === "/api/backup/open-export")?.body).toEqual({ outputDir: "/tmp/silan-open-export" });
      expect(screen.getByText(/已导出 2 个开放文件/)).toBeTruthy();
    });

    // Enable labMode -> pre-upgrade manual snapshots appear
    rerender(<BackupPrivacySettingsPanel open labMode onToast={vi.fn()} />);
    await waitFor(() => expect(screen.getByText("upsnap_20261230_01")).toBeTruthy());

    fireEvent.change(screen.getByLabelText("目标版本标签"), { target: { value: "0.6.0" } });
    fireEvent.click(screen.getByRole("button", { name: "创建快照" }));
    await waitFor(() => expect(calls.find((c) => c.url === "/api/system/upgrade-snapshots" && c.method === "POST")?.body).toEqual({ fromVersion: "current", toVersion: "0.6.0" }));

    fireEvent.click(screen.getByRole("button", { name: "回滚到此快照" }));
    fireEvent.click(screen.getByRole("button", { name: "确认暂存回滚" }));
    await waitFor(() => expect(screen.getByText(/回滚已暂存：upsnap_20261230_01/)).toBeTruthy());
  });
});

describe("SettingsDialogView left-rail architecture, HTTP 400 guard & Lab Mode gate", () => {
  it("never requests /api/settings/model/profile when modelId is empty or whitespace", async () => {
    const calls: RecordedCall[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const c = reqInfo(input, init);
      calls.push(c);
      if (c.url === "/api/settings/model") {
        return jsonResponse({
          settings: { defaultProvider: "openai", defaultModelId: null, defaultThinkingEffort: "off", customGateways: [] },
          activeDefaultModel: null,
        });
      }
      if (c.url.startsWith("/api/settings/model/catalog")) return jsonResponse({ catalog: { entries: [] } });
      if (c.url.startsWith("/api/secrets")) return jsonResponse({ secrets: [] });
      if (c.url.startsWith("/api/onboarding/probe")) return jsonResponse({ probedAtMs: Date.now(), anyConfigured: false, configuredProviders: [], providers: [] });
      if (c.url.startsWith("/api/settings/model/profile")) return jsonResponse({ error: "modelId required" }, 400);
      return jsonResponse({});
    });

    render(
      <SettingsDialogView
        open
        onOpenChange={vi.fn()}
        activeSpace={SAMPLE_SPACE}
        theme="light"
        onThemeChange={vi.fn()}
        onMountFolder={vi.fn().mockResolvedValue(undefined)}
        onForgetSpace={vi.fn().mockResolvedValue(undefined)}
        onToast={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(calls.some((c) => c.url === "/api/settings/model")).toBe(true);
    });
    expect(calls.some((c) => c.url.startsWith("/api/settings/model/profile"))).toBe(false);
  });

  it("navigates left-rail categories, executes system lock in privacy, and gates lab tools behind Lab Mode switch", async () => {
    const calls: RecordedCall[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const c = reqInfo(input, init);
      calls.push(c);
      if (c.url === "/api/settings/model") return jsonResponse({ settings: { defaultProvider: "openai", defaultModelId: "gpt-4o", defaultThinkingEffort: "off", customGateways: [] }, activeDefaultModel: { provider: "openai", modelId: "gpt-4o" } });
      if (c.url.startsWith("/api/settings/model/catalog")) return jsonResponse({ catalog: { entries: [] } });
      if (c.url.startsWith("/api/settings/model/profile")) return jsonResponse({ profile: { modelId: "gpt-4o", contextWindow: 128_000, contextWindowKnown: true, source: "catalog", workingContext: { tokens: 96_000, basis: "catalog", evidenceKind: "default", source: "catalog", hasEvidence: true, rationale: "" }, pricing: { status: "known", source: "catalog", currency: "USD", unit: "usd_per_1m_tokens", isFree: false, inputUsdPerMillion: 2.5, outputUsdPerMillion: 10, cacheReadUsdPerMillion: null, cacheWriteUsdPerMillion: null } } });
      if (c.url.startsWith("/api/secrets")) return jsonResponse({ secrets: [] });
      if (c.url.startsWith("/api/onboarding/probe")) return jsonResponse({ probedAtMs: Date.now(), anyConfigured: true, configuredProviders: ["openai"], providers: [] });
      if (c.url.startsWith("/api/spend")) return jsonResponse(EMPTY_SPEND);
      if (c.url.startsWith("/api/connectors/accounts")) return jsonResponse({ accounts: [] });
      if (c.url.startsWith("/api/connectors/payments")) return jsonResponse({ payments: [], budget: null });
      if (c.url.startsWith("/api/privacy/devices")) return jsonResponse({ observedAtMs: Date.now(), includeRevoked: false, identityCorrelation: "separate_by_role_and_source_id", summary: { totalCount: 0, imeSessionCount: 0, activeImeSessionCount: 0, computeNodeCount: 0, activeComputeNodeCount: 0, directConnectedComputeNodeCount: 0, activeLeaseCount: 0 }, devices: [] });
      if (c.url.startsWith("/api/nodes/relay-status")) return jsonResponse({ ok: true, activeRelaySubscriptions: [], connectedDirectNodes: [], primaryPubId: "pub_1", relaySessions: [], standbyInboxCount: 0, anyAutoReconnectStopped: false });
      if (c.url.startsWith("/api/nodes/standby-inbox")) return jsonResponse({ ok: true, persistence: "in_memory_ephemeral", items: [] });
      if (c.url.startsWith("/api/nodes")) return jsonResponse({ nodes: [] });
      if (c.url === "/api/spaces") return jsonResponse({ spaces: [SAMPLE_SPACE] });
      if (c.url === "/api/settings/execution-policy") return jsonResponse({ policy: { authorizationMode: "legacy_trust_cell", enableDetachedRuns: false }, persisted: null, defaults: { authorizationMode: "legacy_trust_cell", enableDetachedRuns: false }, source: "default", fieldSources: { authorizationMode: "default", enableDetachedRuns: false ? "default" : "default" }, lockedFields: { authorizationMode: false, enableDetachedRuns: false }, runtime: { workspaceGrantsSchemaReady: false, detachedStorageEnabled: false, outboxSchedulerRunning: false } });
      if (c.url === "/api/health") return jsonResponse({ ok: true, status: "ready", version: "0.5.9", chainValid: true, reconciledCount: 0, authorizationMode: "legacy_trust_cell", enableDetachedRuns: false, capabilities: { noteRevisions: true, canvasBlockTransclusion: true, workspaceGrantsEnabled: false, detachedStorageEnabled: false, eventsSse: true } });
      if (c.url.startsWith("/api/privacy/audit")) return jsonResponse({ auditedAtMs: Date.now(), ring0ChainValid: true, authorityEpoch: 1, imeAuthorityEpoch: 1, imeDevices: [], mcpMemoryClients: [], memoryAccessLog: [], spend: EMPTY_SPEND, fileEffects: [], pendingShredCompartments: [], compartments: [], botCompartments: [] });
      if (c.url === "/api/system/upgrade-snapshots") return jsonResponse({ snapshots: [] });
      if (c.url === "/api/system/lock" && c.method === "POST") return jsonResponse({ ok: true, locked: true, lockEpoch: 3, lockedAtMs: Date.now() });
      return jsonResponse({});
    });

    render(
      <SettingsDialogView
        open
        onOpenChange={vi.fn()}
        activeSpace={SAMPLE_SPACE}
        theme="light"
        onThemeChange={vi.fn()}
        onMountFolder={vi.fn().mockResolvedValue(undefined)}
        onForgetSpace={vi.fn().mockResolvedValue(undefined)}
        onToast={vi.fn()}
      />,
    );

    // Left-rail navigation has the 6 clean categories and NO "共享空间" tab
    const nav = screen.getByRole("navigation", { name: "设置分类" });
    expect(within(nav).getByRole("button", { name: "模型与服务" })).toBeTruthy();
    expect(within(nav).getByRole("button", { name: "费用与凭据" })).toBeTruthy();
    expect(within(nav).getByRole("button", { name: "连接与扩展" })).toBeTruthy();
    expect(within(nav).getByRole("button", { name: "设备与配对" })).toBeTruthy();
    expect(within(nav).getByRole("button", { name: "隐私、权限与备份" })).toBeTruthy();
    expect(within(nav).getByRole("button", { name: "常规与外观" })).toBeTruthy();
    expect(within(nav).queryByRole("button", { name: "共享空间" })).toBeNull();

    // Models: custom gateways folded behind "接入本机或自定义接口"
    await waitFor(() => expect(screen.getByText("接入本机或自定义接口")).toBeTruthy());

    // Connectors with Lab Mode OFF (default): simulated 2PC & Memory MCP are hidden
    fireEvent.click(within(nav).getByRole("button", { name: "连接与扩展" }));
    await waitFor(() => expect(screen.getByText("邮箱与日历账号")).toBeTruthy());
    expect(screen.queryByRole("tab", { name: "对外 Memory MCP" })).toBeNull();
    expect(screen.queryByText("模拟收款方人工确认队列")).toBeNull();

    // Vault with Lab Mode OFF: leak scanner hidden
    fireEvent.click(within(nav).getByRole("button", { name: "费用与凭据" }));
    await waitFor(() => {
      expect(screen.getByText("用量账本与预算上限")).toBeTruthy();
      expect(screen.getByText("凭据保险库")).toBeTruthy();
    });
    expect(screen.queryByText("敏感凭据泄露自检")).toBeNull();

    // Devices: IME pairing + folded compute nodes
    fireEvent.click(within(nav).getByRole("button", { name: "设备与配对" }));
    await waitFor(() => {
      expect(screen.getByText("连接 Silan 输入法（扫码配对）")).toBeTruthy();
      expect(screen.getByText("多设备协作与算力节点")).toBeTruthy();
    });

    // Privacy: execution policy + workspace lock + privacy audit + backup + forget space
    fireEvent.click(within(nav).getByRole("button", { name: "隐私、权限与备份" }));
    await waitFor(() => {
      expect(screen.getByText("运行与持续托付策略")).toBeTruthy();
      expect(screen.getByText("立即锁定工作区")).toBeTruthy();
      expect(screen.getByText("隐私访问审计")).toBeTruthy();
      expect(screen.getByText("在个人空间中共享全局对话记忆")).toBeTruthy();
      expect(screen.queryByText("彻底遗忘当前空间")).toBeNull();
    });
    fireEvent.click(screen.getByRole("button", { name: "立即锁定" }));
    fireEvent.click(screen.getByRole("button", { name: "确认锁定" }));
    await waitFor(() => expect(calls.some((c) => c.url === "/api/system/lock" && c.method === "POST")).toBe(true));

    // General: toggle Lab Mode ON -> reveals Memory MCP & simulated 2PC in Connectors
    fireEvent.click(within(nav).getByRole("button", { name: "常规与外观" }));
    const labSwitch = await screen.findByRole("switch", { name: "实验室与高级功能" });
    expect(labSwitch.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(labSwitch);
    expect(getLabMode()).toBe(true);

    fireEvent.click(within(nav).getByRole("button", { name: "连接与扩展" }));
    await waitFor(() => {
      expect(screen.getByRole("tab", { name: "对外 Memory MCP" })).toBeTruthy();
      expect(screen.getByText("模拟收款方人工确认队列")).toBeTruthy();
    });
  });
});
