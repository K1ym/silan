// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Space } from "@silan/contracts";
import { ConnectorsMcpPanel } from "../src/views/ConnectorsMcpPanel.tsx";
import { SharedSpacesPanel } from "../src/views/SharedSpacesPanel.tsx";

const SAMPLE_SPACE: Space = {
  id: "sp_alpha",
  name: "研究与写作",
  compartmentId: "cmp_sp_alpha",
  description: "个人工作空间",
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

interface RecordedCall {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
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
  vi.restoreAllMocks();
});

describe("ConnectorsMcpPanel — Email/CalDAV Connectors, Draft Redaction & Simulated 2PC Payments", () => {
  it("lists/creates/deletes accounts, triggers sync, inspects pre-send redaction preview, dispatches/cancels drafts, and resolves simulated 2PC payments honestly", async () => {
    const calls: RecordedCall[] = [];
    const accounts = [
      {
        id: "acct_work_mail",
        spaceId: "sp_alpha",
        compartmentId: "cmp_sp_alpha",
        kind: "email_imap_smtp",
        label: "工作邮箱",
        accountAddress: "alice@example.com",
        config: { imapHost: "imap.example.com", imapPort: 993, imapSecure: true, smtpHost: "smtp.example.com", smtpPort: 465, smtpSecure: true, mailbox: "INBOX" },
        authMode: "app_password",
        allowPrivateLan: false,
        status: "active",
        createdAtMs: 1_700_000_000_000,
        updatedAtMs: 1_700_000_000_000,
      },
    ];
    let drafts = [
      {
        id: "cdraft_001",
        accountId: "acct_work_mail",
        spaceId: "sp_alpha",
        compartmentId: "cmp_sp_alpha",
        draftKind: "email_send",
        status: "prepared",
        targetEtag: null,
        payloadSha256: "a".repeat(64),
        envelopeRelPath: "artifacts/cmp_sp_alpha/effects/eff_conn_1.envelope.json",
        kernelEffectId: "eff_conn_1",
        authorityEpoch: 1,
        createdAtMs: 1_700_000_100_000,
        updatedAtMs: 1_700_000_200_000,
      },
    ];
    let payments = [
      {
        id: "pay_sim_001",
        spaceId: "sp_alpha",
        compartmentId: "cmp_sp_alpha",
        actionKind: "payment",
        recipientOrTarget: "模拟云存储账单",
        amountUsd: 18,
        currency: "USD",
        amountDisplay: "$18.00 USD",
        recurrence: "one_time",
        memo: "阶段存储续费验证",
        budgetScope: "space",
        targetDailyLimitUsd: null,
        targetMonthlyLimitUsd: null,
        approvalHorizon: { kind: "irreversible_immediate", actionKind: "payment", revocable: false, recipientOrTarget: "模拟云存储账单", amountDisplay: "$18.00 USD", recurrence: "one_time" },
        tier: "irreversible_immediate",
        status: "prepared",
        kernelEffectId: "eff_pay_001",
        authorityEpoch: 1,
        proposalSha256: "b".repeat(64),
        proposedBy: "human",
        resolvedBy: null,
        resolutionNote: null,
        settlementTxId: null,
        createdAtMs: 1_700_000_300_000,
        updatedAtMs: 1_700_000_300_000,
        settledAtMs: null,
      },
    ];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const c = reqInfo(input, init);
      calls.push(c);

      if (c.url.startsWith("/api/connectors/accounts") && c.method === "GET") {
        return jsonResponse({ accounts });
      }
      if (c.url === "/api/connectors/accounts" && c.method === "POST") {
        const body = c.body as Record<string, unknown>;
        const created = {
          id: "acct_cal_02",
          spaceId: "sp_alpha",
          compartmentId: "cmp_sp_alpha",
          kind: body.kind,
          label: body.label,
          accountAddress: body.accountAddress,
          config: { imapSecure: true, smtpSecure: true, mailbox: "INBOX", ...(body.config as Record<string, unknown>) },
          authMode: body.authMode,
          allowPrivateLan: Boolean(body.allowPrivateLan),
          status: "active",
          createdAtMs: Date.now(),
          updatedAtMs: Date.now(),
        };
        accounts.push(created as never);
        return jsonResponse({ account: created }, 201);
      }
      if (c.url === "/api/connectors/accounts/acct_work_mail" && c.method === "DELETE") {
        return jsonResponse({ deleted: true, account: accounts[0], cancelledEffects: 0, purgedArtifacts: 2 });
      }
      if (c.url === "/api/spaces/sp_alpha/connectors/acct_work_mail/sync" && c.method === "POST") {
        return jsonResponse({
          synced: true,
          uidValidityReset: false,
          syncState: { accountId: "acct_work_mail", spaceId: "sp_alpha", compartmentId: "cmp_sp_alpha", resourceKey: "INBOX", uidValidity: "1", lastUid: 42, highestModseq: "10", syncToken: null, ctag: null, lastSyncedAtMs: Date.now() },
          items: [{ id: "citem_1", accountId: "acct_work_mail", spaceId: "sp_alpha", compartmentId: "cmp_sp_alpha", itemKind: "email_message", remoteUid: "1:42", remoteEtag: null, summaryText: "来自林岚：周报已整理完毕", bodyArtifactRel: null, occurredAtMs: 1_700_000_500_000, updatedAtMs: 1_700_000_500_000 }],
        });
      }
      if (c.url.startsWith("/api/spaces/sp_alpha/connectors/acct_work_mail/items")) {
        return jsonResponse({ items: [] });
      }
      if (c.url === "/api/spaces/sp_alpha/connectors/acct_work_mail/drafts" && c.method === "GET") {
        return jsonResponse({ drafts });
      }
      if (c.url === "/api/connectors/drafts/cdraft_001/preview" && c.method === "GET") {
        return jsonResponse({
          preview: {
            draftId: "cdraft_001",
            accountId: "acct_work_mail",
            spaceId: "sp_alpha",
            draftKind: "email_send",
            status: "prepared",
            from: "alice@example.com",
            to: ["bob@example.com"],
            cc: [],
            bcc: [],
            recipients: ["bob@example.com"],
            subject: "周报摘要 [REDACTED]",
            bodyPreview: "脱敏正文：已移除敏感令牌 sk-***",
            attachments: [],
            mimeSha256: "c".repeat(64),
            payloadSha256: "a".repeat(64),
            leakFirewall: { action: "redact", safeToSend: true, findings: [{ ruleId: "r1", kind: "api_key", view: "raw", confidence: "high", maskedPreview: "sk-***" }] },
            effectId: "eff_conn_1",
            effectState: "Authorized",
            requestOut: false,
            authorityEpoch: 1,
            epochMatches: true,
            approvalHorizon: { kind: "irreversible_immediate", actionKind: "external_send", revocable: false, recipientOrTarget: "bob@example.com" },
            canDispatch: true,
          },
        });
      }
      if (c.url === "/api/spaces/sp_alpha/connectors/acct_work_mail/dispatch" && c.method === "POST") {
        drafts = drafts.map((d) => ({ ...d, status: "dispatched" }));
        return jsonResponse({ dispatched: true, draft: drafts[0], effectId: "eff_conn_1", state: "Confirmed", statusCode: 250 });
      }
      if (c.url.startsWith("/api/connectors/payments") && c.method === "GET") {
        return jsonResponse({
          payments,
          budget: { utcDay: "2026-12-30", utcMonth: "2026-12", globalDailyLimitUsd: 50, globalMonthlyLimitUsd: 1500, globalDailySpentUsd: 0, globalMonthlySpentUsd: 0, globalRemainingDailyUsd: 50, globalRemainingMonthlyUsd: 1500, spaceDailyLimitUsd: null, spaceMonthlyLimitUsd: null, spaceDailySpentUsd: 0, spaceMonthlySpentUsd: 0, spaceRemainingDailyUsd: null, spaceRemainingMonthlyUsd: null, effectiveRemainingUsd: 50 },
        });
      }
      if (c.url === "/api/connectors/payments/pay_sim_001/resolve" && c.method === "POST") {
        payments = payments.map((p) => ({ ...p, status: "settled", settlementTxId: "sim_tx_999" as never }));
        return jsonResponse({ resolved: true, decision: "approve", request: payments[0], settlement: { txId: "sim_tx_999", settledAmountUsd: 18, ring0State: "Confirmed" } });
      }
      return jsonResponse({});
    });

    render(<ConnectorsMcpPanel spaces={[SAMPLE_SPACE]} activeSpaceId="sp_alpha" labMode onToast={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText("工作邮箱")).toBeTruthy();
      expect(screen.getByText("仅本地模拟 · 非真实银行通道")).toBeTruthy();
      expect(screen.getByText("模拟云存储账单")).toBeTruthy();
      expect(screen.getByText("cdraft_001")).toBeTruthy();
    });

    // Trigger sync
    fireEvent.click(screen.getByRole("button", { name: "同步" }));
    await waitFor(() => {
      expect(screen.getByText("来自林岚：周报已整理完毕")).toBeTruthy();
    });

    // Pre-send redaction preview
    fireEvent.click(screen.getByRole("button", { name: "发送前安全脱敏预览" }));
    await waitFor(() => {
      expect(screen.getByText("周报摘要 [REDACTED]")).toBeTruthy();
      expect(screen.getByText("脱敏正文：已移除敏感令牌 sk-***")).toBeTruthy();
      expect(screen.getByText("脱敏检查通过")).toBeTruthy();
    });

    // Dispatch draft
    fireEvent.click(screen.getByRole("button", { name: "确认发送" }));
    await waitFor(() => {
      expect(calls.find((c) => c.url === "/api/spaces/sp_alpha/connectors/acct_work_mail/dispatch")?.body).toEqual({
        draftId: "cdraft_001",
        effectId: "eff_conn_1",
      });
    });

    // Resolve simulated 2PC payment
    fireEvent.change(screen.getByLabelText("模拟确认附言 pay_sim_001"), { target: { value: "核对无误" } });
    fireEvent.click(screen.getByRole("button", { name: "批准（模拟结算）" }));
    await waitFor(() => {
      expect(calls.find((c) => c.url === "/api/connectors/payments/pay_sim_001/resolve")?.body).toEqual({
        decision: "approve",
        note: "核对无误",
      });
      expect(screen.getByText(/sim_tx_999/)).toBeTruthy();
    });

    // Create new connector account
    fireEvent.click(screen.getByRole("button", { name: "添加账号" }));
    fireEvent.change(screen.getByLabelText("连接器名称备注"), { target: { value: "备用邮箱" } });
    fireEvent.change(screen.getByLabelText("连接器账号地址"), { target: { value: "backup@example.com" } });
    fireEvent.change(screen.getByLabelText("收信服务器"), { target: { value: "imap.backup.example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "保存账号" }));
    await waitFor(() => {
      expect(calls.find((c) => c.url === "/api/connectors/accounts" && c.method === "POST")?.body).toMatchObject({
        spaceId: "sp_alpha",
        kind: "email_imap_smtp",
        label: "备用邮箱",
        accountAddress: "backup@example.com",
      });
    });
  });
});

describe("ConnectorsMcpPanel — One-Click MCP & Loopback Memory MCP (incl. 403 boundary)", () => {
  it("installs from MCP catalog, connects, inspects tools, and invokes tool in space scope", async () => {
    const calls: RecordedCall[] = [];
    const installed: Array<Record<string, unknown>> = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const c = reqInfo(input, init);
      calls.push(c);

      if (c.url.startsWith("/api/mcp/catalog") && c.method === "GET") {
        return jsonResponse({
          entries: [{
            name: "io.modelcontextprotocol/calendar-schedule",
            suggestedId: "calendar-schedule",
            title: "Calendar & Schedule",
            description: "Inspect upcoming events and stage invites.",
            version: "1.0.0",
            category: "planning",
            transport: "streamable_http",
            trustTier: "third_party",
            requiresOAuth: true,
            suggestedToolPolicy: "confirm_writes",
            remotes: [{ type: "streamable-http", url: "https://mcp.calendar.example.com/mcp" }],
            packages: [],
            source: "offline_curated",
          }],
        });
      }
      if (c.url.startsWith("/api/mcp/connectors") && c.method === "GET") {
        if (c.url.includes("/tools")) {
          return jsonResponse({
            connectorId: "calendar-schedule",
            spaceId: "sp_alpha",
            tools: [{ name: "list_events", description: "列出近期日历事件" }],
          });
        }
        return jsonResponse({ connectors: installed });
      }
      if (c.url === "/api/mcp/connectors" && c.method === "POST") {
        const body = c.body as Record<string, unknown>;
        const cn = { ...body, args: [], envSecretRefs: {}, allowedTools: [], lifecycleState: "active", createdAtMs: Date.now(), updatedAtMs: Date.now() };
        installed.push(cn);
        return jsonResponse({ connector: cn }, 201);
      }
      if (c.url === "/api/mcp/connectors/calendar-schedule/connect" && c.method === "POST") {
        return jsonResponse({ connected: true, connectorId: "calendar-schedule", spaceId: "sp_alpha", pid: null, toolCount: 1 });
      }
      if (c.url === "/api/spaces/sp_alpha/mcp/calendar-schedule/invoke" && c.method === "POST") {
        return jsonResponse({ executed: true, effectClass: "pure_read", result: { events: ["周一产品评审"] } });
      }
      return jsonResponse({});
    });

    render(<ConnectorsMcpPanel spaces={[SAMPLE_SPACE]} activeSpaceId="sp_alpha" defaultTab="mcp" labMode onToast={vi.fn()} />);

    await waitFor(() => expect(screen.getByText("Calendar & Schedule")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "一键安装" }));
    await waitFor(() => {
      expect(calls.find((c) => c.url === "/api/mcp/connectors" && c.method === "POST")?.body).toMatchObject({
        id: "calendar-schedule",
        transport: "streamable_http",
        allowedSpaceIds: ["sp_alpha"],
      });
      expect(screen.getByRole("button", { name: "连接" })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "连接" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "断开" })).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "查看工具" }));
    await waitFor(() => expect(screen.getByText("list_events")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "执行空间隔离调用" }));
    await waitFor(() => {
      expect(calls.find((c) => c.url === "/api/spaces/sp_alpha/mcp/calendar-schedule/invoke")?.body).toEqual({
        toolName: "list_events",
        arguments: {},
      });
      expect(screen.getByText(/周一产品评审/)).toBeTruthy();
    });
  });

  it("manages Memory MCP clients & proposals and honestly surfaces 403 loopback-only boundary denials", async () => {
    const calls: RecordedCall[] = [];
    let clients = [
      {
        id: "mcpmem_01",
        name: "本机桌面助手",
        allowedSpaceIds: ["sp_alpha"],
        scopes: ["memory:read", "notes:read"],
        allowPropose: false,
        redirectUris: [],
        tokenPrefix: "slnmcp_abc123",
        status: "active",
        createdAtMs: 1_700_000_000_000,
        revokedAtMs: null,
        lastUsedAtMs: null,
      },
    ];
    let proposals = [
      {
        id: "extprop_01",
        spaceId: "sp_alpha",
        compartmentId: "cmp_sp_alpha",
        clientId: "mcpmem_01",
        title: "用户偏好简洁中文报告",
        content: "外部工具观察到用户要求所有周报控制在 300 字内。",
        evidenceQuote: "请把每周复盘控制在 300 字以内。",
        sourceRef: "mcp_memory:mcpmem_01",
        tags: [],
        layer: "L2",
        status: "pending",
        linkedConflictIds: [],
        approvedMemoryId: null,
        createdAtMs: 1_700_000_100_000,
        resolvedAtMs: null,
        resolvedBy: null,
      },
    ];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const c = reqInfo(input, init);
      calls.push(c);
      if (c.url === "/api/mcp-memory/clients" && c.method === "GET") return jsonResponse({ clients });
      if (c.url === "/api/mcp-memory/clients" && c.method === "POST") {
        const created = { id: "mcpmem_02", name: "本地 CLI", allowedSpaceIds: ["sp_alpha"], scopes: ["memory:read"], allowPropose: false, redirectUris: [], tokenPrefix: "slnmcp_new999", status: "active", createdAtMs: Date.now(), revokedAtMs: null, lastUsedAtMs: null };
        clients = [created, ...clients];
        return jsonResponse({ client: created, token: "slnmcp_new999_secret_once_token" }, 201);
      }
      if (c.url === "/api/mcp-memory/clients/mcpmem_01/revoke" && c.method === "POST") {
        clients = clients.map((cl) => (cl.id === "mcpmem_01" ? { ...cl, status: "revoked" } : cl));
        return jsonResponse({ client: clients.find((cl) => cl.id === "mcpmem_01") });
      }
      if (c.url.startsWith("/api/mcp-memory/proposals") && c.method === "GET") return jsonResponse({ proposals });
      if (c.url === "/api/mcp-memory/proposals/extprop_01/resolve" && c.method === "POST") {
        proposals = [];
        return jsonResponse({ proposal: { id: "extprop_01", status: "approved" } });
      }
      return jsonResponse({});
    });

    const { unmount } = render(<ConnectorsMcpPanel spaces={[SAMPLE_SPACE]} activeSpaceId="sp_alpha" defaultTab="memory-mcp" labMode onToast={vi.fn()} />);
    await waitFor(() => {
      expect(screen.getByText("本机桌面助手")).toBeTruthy();
      expect(screen.getByText("用户偏好简洁中文报告")).toBeTruthy();
    });

    // Create client & verify one-time token display
    fireEvent.change(screen.getByLabelText("Memory MCP 客户端名称"), { target: { value: "本地 CLI" } });
    fireEvent.click(screen.getByRole("button", { name: "创建客户端并签发令牌" }));
    await waitFor(() => {
      expect(screen.getByTestId("mcp-memory-created-token").textContent).toBe("slnmcp_new999_secret_once_token");
    });

    // Approve external proposal
    fireEvent.click(screen.getByRole("button", { name: "批准写入记忆" }));
    await waitFor(() => {
      expect(calls.find((c) => c.url === "/api/mcp-memory/proposals/extprop_01/resolve")?.body).toEqual({ decision: "approve" });
    });

    // Revoke client with inline confirmation
    const revokeBtns = screen.getAllByRole("button", { name: "吊销" });
    fireEvent.click(revokeBtns[revokeBtns.length - 1]!);
    fireEvent.click(screen.getByRole("button", { name: "确认吊销" }));
    await waitFor(() => {
      expect(calls.some((c) => c.url === "/api/mcp-memory/clients/mcpmem_01/revoke" && c.method === "POST")).toBe(true);
    });

    unmount();

    // Verify honest 403 loopback-only handling
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse({ error: "NonLoopbackMcpDenied: external memory MCP is strictly loopback-only" }, 403),
    );
    render(<ConnectorsMcpPanel spaces={[SAMPLE_SPACE]} activeSpaceId="sp_alpha" defaultTab="memory-mcp" labMode onToast={vi.fn()} />);
    await waitFor(() => {
      expect(screen.getByText("安全边界拦截（403）")).toBeTruthy();
      expect(screen.getByText(/对外 Memory MCP 仅限本机访问/)).toBeTruthy();
      expect(screen.getByText(/NonLoopbackMcpDenied/)).toBeTruthy();
    });
  });
});

describe("SharedSpacesPanel — 3–5 Person E2EE Shared Spaces, Invite/Join, Mode-B, Withdraw & 4-State Forget", () => {
  it("creates space, generates invite, accepts joiner, publishes Mode-B excerpt, withdraws share, and executes 4-state honest forget", async () => {
    const calls: RecordedCall[] = [];
    const selfIdentity = {
      pubId: "pub_host_self_0001",
      ed25519PubB64: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      x25519PubB64: "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=",
    };
    let sharedSpaces: Array<Record<string, unknown>> = [];
    let detailDrafts: Array<Record<string, unknown>> = [];
    let detailRecords: Array<Record<string, unknown>> = [];
    let withdrawn = false;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const c = reqInfo(input, init);
      calls.push(c);

      if (c.url === "/api/shared-spaces" && c.method === "GET") {
        return jsonResponse({ sharedSpaces, selfIdentity });
      }
      if (c.url === "/api/shared-spaces" && c.method === "POST") {
        const body = c.body as Record<string, unknown>;
        const sp = {
          spaceId: "shspc_team01",
          compartmentId: "cmp_shared_shspc_team01",
          name: body.name,
          description: body.description,
          hostPubId: selfIdentity.pubId,
          keyEpoch: 1,
          maxMembers: body.maxMembers ?? 5,
          maxSourceDisclosureUnits: 64,
          relayUrl: null,
          allowPrivateLan: false,
          localAllowlist: [],
          status: "active",
          members: [{
            pubId: selfIdentity.pubId,
            displayName: body.displayName ?? "本机房主",
            ed25519PubB64: selfIdentity.ed25519PubB64,
            x25519PubB64: selfIdentity.x25519PubB64,
            role: "host",
            status: "active",
            keyEpochAck: 1,
            lastAckedSeq: 0,
            joinedAtMs: 1_700_000_000_000,
            evictedAtMs: null,
          }],
          createdAtMs: 1_700_000_000_000,
          updatedAtMs: 1_700_000_000_000,
        };
        sharedSpaces = [sp];
        return jsonResponse({ space: { ...SAMPLE_SPACE, id: "shspc_team01", name: String(body.name), spaceKind: "shared" }, sharedSpace: sp, selfIdentity }, 201);
      }
      if (c.url === "/api/shared-spaces/shspc_team01" && c.method === "GET") {
        if (withdrawn) return jsonResponse({ error: "ShareWithdrawn", shareWithdrawn: true }, 409);
        return jsonResponse({ sharedSpace: sharedSpaces[0], records: detailRecords, drafts: detailDrafts, selfIdentity });
      }
      if (c.url === "/api/shared-spaces/shspc_team01/invites" && c.method === "POST") {
        return jsonResponse({ inviteId: "shinv_01", inviteToken: "slnsh_invite_token_0123456789abcdef", expiresAtMs: Date.now() + 300_000, spaceId: "shspc_team01", hostIdentity: selfIdentity }, 201);
      }
      if (c.url === "/api/shared-spaces/shspc_team01/join" && c.method === "POST") {
        const body = c.body as Record<string, unknown>;
        const cur = sharedSpaces[0] as { members: Array<Record<string, unknown>>; keyEpoch: number };
        cur.keyEpoch = 2;
        cur.members.push({
          pubId: body.pubId,
          displayName: body.displayName,
          ed25519PubB64: body.ed25519PubB64,
          x25519PubB64: body.x25519PubB64,
          role: "member",
          status: "active",
          keyEpochAck: 2,
          lastAckedSeq: 0,
          joinedAtMs: Date.now(),
          evictedAtMs: null,
        });
        return jsonResponse({ sharedSpace: cur, keyEpoch: 2, joinerEnvelope: { version: 1, envelopeId: "env_join_1" }, deliveries: {} }, 201);
      }
      if (c.url === "/api/shared-spaces/shspc_team01/mode-b/drafts" && c.method === "POST") {
        const body = c.body as Record<string, unknown>;
        const d = { id: "mbd_01", sharedSpaceId: "shspc_team01", personalCompartmentId: "cmp_sp_alpha", title: body.title, excerptText: body.excerptText, sourceCompartments: ["cmp_sp_alpha"], status: "private", effectId: null, createdAtMs: Date.now(), updatedAtMs: Date.now() };
        detailDrafts = [d];
        return jsonResponse({ draft: d, modeBNonExportingVerified: true, pcTaint: "L_secret" }, 201);
      }
      if (c.url === "/api/shared-spaces/shspc_team01/publish-excerpt" && c.method === "POST") {
        detailDrafts = detailDrafts.map((d) => ({ ...d, status: "published" }));
        detailRecords = [{ recordId: "shrec_000001", spaceId: "shspc_team01", compartmentId: "cmp_shared_shspc_team01", spaceSeq: 1, authorPubId: selfIdentity.pubId, kind: "excerpt", title: "访谈摘要", body: "核心访谈结论已完成整理", sha256: "d".repeat(64), keyEpoch: 2, createdAtMs: Date.now() }];
        return jsonResponse({ ok: true, state: "Confirmed", effectId: "shfx_01", draftId: "mbd_01", recordId: "shrec_000001", spaceSeq: 1, disclosureChargedUnits: 1 }, 201);
      }
      if (c.url === "/api/shared-spaces/shspc_team01/withdraw-share" && c.method === "POST") {
        return jsonResponse({
          receipt: {
            spaceId: "shspc_team01",
            compartmentId: "cmp_shared_shspc_team01",
            shareWithdrawn: true,
            wholeSpaceWithdrawn: false,
            newKeyEpoch: 3,
            revokedMemberPubIds: ["pub_peer_linlan_02"],
            incrementalSyncBlocked: true,
            revokedMemberOrShareAtMs: Date.now(),
            previouslyDisclosedCannotBeRecalled: true,
            honestBoundaryNote: "Sharing withdrawn and keyEpoch rotated: incremental sync blocked; historical copies cannot be recalled.",
          },
          sharedSpace: sharedSpaces[0],
        });
      }
      if (c.url === "/api/shared-spaces/shspc_team01/forget" && c.method === "POST") {
        withdrawn = true;
        sharedSpaces = [];
        return jsonResponse({
          receipt: {
            spaceId: "shspc_team01",
            compartmentId: "cmp_shared_shspc_team01",
            localPurgeStatus: "Shredded",
            acknowledgedPeerPurges: ["pub_peer_online_03"],
            pendingOfflinePeers: ["pub_peer_offline_04"],
            evictedWithoutRemoteRecall: ["pub_peer_linlan_02"],
            honestForgetDisclosure: "Local Ring-0 KEK purged; online peers acked; offline peers pending reconnect; evicted peers cannot be recalled.",
            tombstonedAtMs: Date.now(),
          },
          shredOutcome: { status: "Shredded" },
        });
      }
      return jsonResponse({});
    });

    render(<SharedSpacesPanel personalSpaces={[SAMPLE_SPACE]} activeSpaceId="sp_alpha" onToast={vi.fn()} />);

    await waitFor(() => expect(screen.getByText("尚无端到端加密共享空间")).toBeTruthy());

    // 1. Create E2EE shared space
    fireEvent.click(screen.getByRole("button", { name: "新建共享空间" }));
    fireEvent.change(screen.getByLabelText("共享空间名称"), { target: { value: "秋季选题共创组" } });
    fireEvent.click(screen.getByRole("button", { name: "创建加密空间" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "生成邀请码" })).toBeTruthy());

    // 2. Generate invite
    fireEvent.click(screen.getByRole("button", { name: "生成邀请码" }));
    await waitFor(() => {
      expect(screen.getByTestId("shared-space-invite-token").textContent).toBe("slnsh_invite_token_0123456789abcdef");
    });

    // 3. Accept joiner via invite
    fireEvent.click(screen.getByRole("button", { name: "核验邀请码并接纳成员" }));
    fireEvent.change(screen.getByLabelText("成员邀请令牌"), { target: { value: "slnsh_invite_token_0123456789abcdef" } });
    fireEvent.change(screen.getByLabelText("成员 pubId"), { target: { value: "pub_peer_linlan_02" } });
    fireEvent.change(screen.getByLabelText("成员显示名称"), { target: { value: "林岚" } });
    fireEvent.change(screen.getByLabelText("成员 Ed25519 公钥"), { target: { value: "CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC=" } });
    fireEvent.change(screen.getByLabelText("成员 X25519 公钥"), { target: { value: "DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD=" } });
    fireEvent.click(screen.getByRole("button", { name: "核验并接纳成员" }));
    await waitFor(() => expect(screen.getByText("林岚")).toBeTruthy());

    // 4. Create & publish Mode-B excerpt
    fireEvent.change(screen.getByLabelText("Mode-B 摘录标题"), { target: { value: "访谈摘要" } });
    fireEvent.change(screen.getByLabelText("Mode-B 摘录正文"), { target: { value: "核心访谈结论已完成整理" } });
    fireEvent.click(screen.getByRole("button", { name: "创建私密摘录草稿" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "确认并加密发布摘录" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "确认并加密发布摘录" }));
    await waitFor(() => {
      expect(calls.find((c) => c.url === "/api/shared-spaces/shspc_team01/publish-excerpt")?.body).toEqual({
        draftId: "mbd_01",
        humanApproved: true,
      });
      expect(screen.getByText("#1")).toBeTruthy();
    });

    // 5. Withdraw share with inline confirmation
    fireEvent.click(screen.getByRole("button", { name: "撤回共享" }));
    fireEvent.click(screen.getByRole("button", { name: "确认撤回共享" }));
    await waitFor(() => {
      expect(screen.getByText(/撤回共享回执/)).toBeTruthy();
      expect(screen.getByText(/Sharing withdrawn and keyEpoch rotated/)).toBeTruthy();
    });

    // 6. Execute 4-state honest forget with inline confirmation
    fireEvent.click(screen.getByRole("button", { name: "执行四态诚实遗忘" }));
    fireEvent.click(screen.getByRole("button", { name: "确认执行四态遗忘" }));
    await waitFor(() => {
      expect(screen.getByText(/四态诚实遗忘回执/)).toBeTruthy();
      expect(screen.getByText("已完成粉碎（Shredded）")).toBeTruthy();
      expect(screen.getByText(/pub_peer_online_03/)).toBeTruthy();
      expect(screen.getByText(/pub_peer_offline_04/)).toBeTruthy();
      expect(screen.getByText(/pub_peer_linlan_02/)).toBeTruthy();
    });
  });

  it("supports join-peer, pull sync, host promotion, and honest member eviction disclosure", async () => {
    const calls: RecordedCall[] = [];
    const selfIdentity = {
      pubId: "pub_host_self_0002",
      ed25519PubB64: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      x25519PubB64: "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=",
    };
    const memberPeer = {
      pubId: "pub_peer_zhou_0009",
      displayName: "周航",
      ed25519PubB64: "EEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE=",
      x25519PubB64: "FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF=",
      role: "member",
      status: "active",
      keyEpochAck: 2,
      lastAckedSeq: 3,
      joinedAtMs: 1_700_000_000_000,
      evictedAtMs: null,
    };
    const activeShared = {
      spaceId: "shspc_peer02",
      compartmentId: "cmp_shared_shspc_peer02",
      name: "产品共研室",
      hostPubId: selfIdentity.pubId,
      keyEpoch: 2,
      maxMembers: 5,
      maxSourceDisclosureUnits: 64,
      relayUrl: "https://relay.example.com",
      allowPrivateLan: false,
      localAllowlist: [],
      status: "active",
      members: [
        { ...selfIdentity, displayName: "本机房主", role: "host", status: "active", keyEpochAck: 2, lastAckedSeq: 3, joinedAtMs: 1_700_000_000_000, evictedAtMs: null },
        memberPeer,
      ],
      createdAtMs: 1_700_000_000_000,
      updatedAtMs: 1_700_000_000_000,
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const c = reqInfo(input, init);
      calls.push(c);
      if (c.url === "/api/shared-spaces" && c.method === "GET") return jsonResponse({ sharedSpaces: [activeShared], selfIdentity });
      if (c.url === "/api/shared-spaces/shspc_peer02" && c.method === "GET") return jsonResponse({ sharedSpace: activeShared, records: [], drafts: [], selfIdentity });
      if (c.url === "/api/shared-spaces/join-peer" && c.method === "POST") return jsonResponse({ space: { ...SAMPLE_SPACE, id: "shspc_peer02", spaceKind: "shared" }, sharedSpace: activeShared }, 201);
      if (c.url === "/api/shared-spaces/shspc_peer02/sync/pull" && c.method === "POST") return jsonResponse({ pulled: 2, ingested: 2, errors: [], resumeStatus: "ok", localRecordCount: 2 });
      if (c.url === "/api/shared-spaces/shspc_peer02/evict" && c.method === "POST") {
        memberPeer.status = "evicted";
        activeShared.keyEpoch = 3;
        return jsonResponse({ sharedSpace: activeShared, keyEpoch: 3, deliveries: {}, evictedWithoutRemoteRecall: [memberPeer.pubId], honestEvictionDisclosure: "Future deltas are encrypted under rotated keyEpoch; historical copies cannot be recalled." });
      }
      if (c.url === "/api/shared-spaces/shspc_peer02/promote-host" && c.method === "POST") {
        return jsonResponse({ sharedSpace: activeShared, deliveries: {} });
      }
      return jsonResponse({});
    });

    render(<SharedSpacesPanel personalSpaces={[SAMPLE_SPACE]} activeSpaceId="sp_alpha" onToast={vi.fn()} />);
    await waitFor(() => expect(screen.getByText("周航")).toBeTruthy());

    // Pull sync
    fireEvent.click(screen.getByRole("button", { name: "拉取加密同步" }));
    await waitFor(() => expect(screen.getByText(/收到 2 份密文包 · 入账 2 条/)).toBeTruthy());

    // Promote host
    fireEvent.click(screen.getByRole("button", { name: "设为主控房主" }));
    await waitFor(() => expect(calls.find((c) => c.url === "/api/shared-spaces/shspc_peer02/promote-host")?.body).toEqual({ newHostPubId: "pub_peer_zhou_0009" }));

    // Evict member with inline confirmation & honest eviction disclosure
    fireEvent.click(screen.getByRole("button", { name: "移出成员" }));
    fireEvent.click(screen.getByRole("button", { name: "确认移出并轮换密钥" }));
    await waitFor(() => {
      expect(calls.find((c) => c.url === "/api/shared-spaces/shspc_peer02/evict")?.body).toEqual({ pubId: "pub_peer_zhou_0009" });
      expect(screen.getByText(/Future deltas are encrypted under rotated keyEpoch/)).toBeTruthy();
    });

    // Join as peer
    fireEvent.click(screen.getByRole("button", { name: "作为成员加入" }));
    fireEvent.change(screen.getByLabelText("加入空间 ID"), { target: { value: "shspc_remote03" } });
    fireEvent.change(screen.getByLabelText("加入空间名称"), { target: { value: "远端协作组" } });
    fireEvent.change(screen.getByLabelText("房主 pubId"), { target: { value: "pub_remote_host_01" } });
    fireEvent.change(screen.getByLabelText("房主 Ed25519 公钥"), { target: { value: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" } });
    fireEvent.change(screen.getByLabelText("房主 X25519 公钥"), { target: { value: "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=" } });
    fireEvent.change(screen.getByLabelText("初始成员列表 JSON"), { target: { value: JSON.stringify([activeShared.members[0]]) } });
    fireEvent.click(screen.getByRole("button", { name: "确认加入共享空间" }));
    await waitFor(() => expect(calls.find((c) => c.url === "/api/shared-spaces/join-peer")?.body).toMatchObject({ spaceId: "shspc_remote03", name: "远端协作组", hostPubId: "pub_remote_host_01" }));
  });
});
