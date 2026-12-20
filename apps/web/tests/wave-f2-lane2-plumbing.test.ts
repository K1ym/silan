import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import module from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const srcRoot = path.resolve(import.meta.dirname, "../src");

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const base = path.join(srcRoot, specifier.slice(2));
      for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

const { QueryObserver } = await import("@tanstack/react-query");
const { createSilanQueryClient } = await import("../src/lib/queryClient.ts");
const { queryKeys } = await import("../src/lib/queryKeys.ts");
const { SilanApiError } = await import("../src/api/silanTransport.ts");
const executionApi = await import("../src/api/executionApi.ts");
const governanceApi = await import("../src/api/governanceApi.ts");
const connectorsNodesApi = await import("../src/api/connectorsNodesApi.ts");
const { applyDaemonEventToQueryClient, planDaemonEventInvalidation, planFullDaemonEventInvalidation } =
  await import("../src/lib/wsQueryPatcher.ts");
const domainQueries = await import("../src/hooks/useV04DomainQueries.ts");

type RecordedCall = { method: string; path: string; body: unknown };

function createSpyRequester(responder?: (method: string, reqPath: string, body?: unknown) => unknown) {
  const calls: RecordedCall[] = [];
  const sseCalls: { path: string; body: unknown }[] = [];
  const requester = {
    async request<T>(method: string, reqPath: string, body?: unknown): Promise<T> {
      calls.push({ method, path: reqPath, body });
      if (responder) return (await responder(method, reqPath, body)) as T;
      return { ok: true } as T;
    },
    async streamSse(
      reqPath: string,
      body: unknown,
      onEvent: (ev: { type: "meta" | "done"; data: Record<string, unknown> }) => void,
    ): Promise<void> {
      sseCalls.push({ path: reqPath, body });
      onEvent({ type: "done", data: { ok: true } });
    },
  };
  return { calls, sseCalls, requester };
}

test("Lane2-ExecutionApi: verifies all 33 execution routes (methods, encoded paths, queries & payloads)", async () => {
  const { calls, sseCalls, requester } = createSpyRequester();

  // 1-4: Local files (4)
  await executionApi.writeSpaceFile(
    "sp/1",
    { path: "notes/a.md", content: "hello", requireApproval: true, confirm: false, sourceWorkstreamId: "ws-1", verifyHint: "check" },
    requester,
  );
  await executionApi.dispatchSpaceFile("sp/1", { effectId: "eff-1", content: "hello" }, requester);
  await executionApi.undoSpaceFile("sp/1", { effectId: "eff-1", undoEffectId: "ueff-1", confirm: true }, requester);
  await executionApi.undoDispatchSpaceFile("sp/1", { effectId: "eff-1", undoEffectId: "ueff-1" }, requester);

  // 5-12: Plans (8)
  await executionApi.createSpacePlan(
    "sp/1",
    { goal: "Ship v0.4", steps: [{ id: "s1", title: "Inspect", actionKind: "inspect" }] },
    requester,
  );
  await executionApi.listSpacePlans("sp/1", requester);
  await executionApi.getPlanRun("run/1", requester);
  await executionApi.dispatchPlanStep("run/1", "s/1", { kernelEffectId: "eff-2" }, requester);
  await executionApi.verifyPlanStep("run/1", "s/1", { outputRef: { ok: true } }, requester);
  await executionApi.falsifyPlanAssumption("run/1", "a/1", { reason: "Observed drift" }, requester);
  await executionApi.replanRun(
    "run/1",
    { replacementSteps: [{ id: "s2", title: "Retry", actionKind: "verify" }] },
    requester,
  );
  await executionApi.regroundPlanRun("run/1", { reason: "Re-sync", confirmCompensatingAction: true }, requester);

  // 13-16: Recipes & Playbooks (4)
  await executionApi.listRecipeTemplates(requester);
  await executionApi.runVerificationRecipe(
    "sp/1",
    "rec/1",
    { checkedAssertions: ["No leaks"], artifactText: "clean", timeoutMs: 5000 },
    requester,
  );
  await executionApi.listPlaybooks(requester);
  await executionApi.runDeepReadRecalcPlaybook(
    "sp/1",
    {
      sources: [{ id: "src-1", name: "Q1.md", content: "Revenue: 100" }],
      noteIds: ["note-1"],
      filePaths: ["report.md"],
      recalcRules: [{ id: "r1", label: "Total", operation: "sum", operandKeys: ["a", "b"], targetKey: "total" }],
      toleranceAbs: 0.01,
    },
    requester,
  );

  // 17-22: Isolated runs (6)
  await executionApi.createIsolatedRun(
    { spaceId: "sp-1", instruction: "Review", artifacts: [{ label: "draft", content: "text" }] },
    requester,
  );
  await executionApi.listIsolatedRuns({ spaceId: "sp/1" }, requester);
  await executionApi.getIsolatedRun("iso/1", requester);
  await executionApi.executeIsolatedRun("iso/1", { provider: "openai", modelId: "gpt-5" }, requester);
  await executionApi.revealIsolatedRun("iso/1", requester);
  await executionApi.shredIsolatedRun("iso/1", requester);

  // 23-29: Collaborations (7)
  await executionApi.createCollaboration(
    "sp/1",
    { goal: "Audit", participants: [{ botId: "b1" }, { botId: "b2" }] },
    requester,
  );
  await executionApi.listCollaborations("sp/1", requester);
  await executionApi.getCollaboration("col/1", requester);
  await executionApi.stepCollaboration("col/1", { synthesize: true }, requester);
  const sseReceived: unknown[] = [];
  await executionApi.runCollaboration("col/1", (ev) => sseReceived.push(ev), undefined, requester);
  await executionApi.resumeCollaboration("col/1", requester);
  await executionApi.cancelCollaboration("col/1", requester);

  // 30-33: Browser (4)
  await executionApi.createBrowserSession("sp/1", { viewport: { width: 1280, height: 720 } }, requester);
  await executionApi.executeBrowserAction("sp/1", { sessionId: "bs-1", action: "navigate", url: "https://example.com" }, requester);
  await executionApi.dispatchBrowserAction("sp/1", { effectId: "eff-b1", sessionId: "bs-1" }, requester);
  await executionApi.closeBrowserSession("sp/1", "bs/1", requester);

  assert.equal(calls.length + sseCalls.length, 33, "must cover all 33 execution routes");
  assert.equal(sseCalls.length, 1);
  assert.equal(sseCalls[0].path, "/api/collaborations/col%2F1/run");
  assert.equal(sseReceived.length, 1);

  const expectedSignatures = [
    "POST /api/spaces/sp%2F1/files/write",
    "POST /api/spaces/sp%2F1/files/dispatch",
    "POST /api/spaces/sp%2F1/files/undo",
    "POST /api/spaces/sp%2F1/files/undo-dispatch",
    "POST /api/spaces/sp%2F1/plans",
    "GET /api/spaces/sp%2F1/plans",
    "GET /api/plans/run%2F1",
    "POST /api/plans/run%2F1/steps/s%2F1/dispatch",
    "POST /api/plans/run%2F1/steps/s%2F1/verify",
    "POST /api/plans/run%2F1/assumptions/a%2F1/falsify",
    "POST /api/plans/run%2F1/replan",
    "POST /api/plans/run%2F1/reground",
    "GET /api/recipes/templates",
    "POST /api/spaces/sp%2F1/recipes/verify/rec%2F1/run",
    "GET /api/playbooks",
    "POST /api/spaces/sp%2F1/playbooks/deep-read-recalc/run",
    "POST /api/isolated-runs",
    "GET /api/isolated-runs?spaceId=sp%2F1",
    "GET /api/isolated-runs/iso%2F1",
    "POST /api/isolated-runs/iso%2F1/execute",
    "POST /api/isolated-runs/iso%2F1/reveal",
    "POST /api/isolated-runs/iso%2F1/shred",
    "POST /api/spaces/sp%2F1/collaborations",
    "GET /api/spaces/sp%2F1/collaborations",
    "GET /api/collaborations/col%2F1",
    "POST /api/collaborations/col%2F1/step",
    "POST /api/collaborations/col%2F1/resume",
    "POST /api/collaborations/col%2F1/cancel",
    "POST /api/spaces/sp%2F1/browser/session",
    "POST /api/spaces/sp%2F1/browser/action",
    "POST /api/spaces/sp%2F1/browser/dispatch",
    "DELETE /api/spaces/sp%2F1/browser/session/bs%2F1",
  ];
  assert.deepEqual(
    calls.map((c) => `${c.method} ${c.path}`),
    expectedSignatures,
  );
});

test("Lane2-FilesUndo: handles all 3 discriminated outcomes (Undone | PendingApproval | ConflictPreservedUserEdit)", async () => {
  const outcomes = [
    {
      status: "Undone" as const,
      effectId: "eff-1",
      undoEffectId: "ueff-1",
      targetPath: "/mount/a.md",
      restoredAction: "restored_content" as const,
      preHash: "a".repeat(64),
      postHash: "b".repeat(64),
    },
    {
      status: "PendingApproval" as const,
      effectId: "eff-2",
      undoEffectId: "ueff-2",
      targetPath: "/mount/b.md",
      state: "Prepared" as const,
      effectiveClass: "irreversible" as const,
    },
    {
      status: "ConflictPreservedUserEdit" as const,
      effectId: "eff-3",
      targetPath: "/mount/c.md",
      conflictPath: "/mount/.silan-conflict-undo-eff-3.md",
      expectedPostHash: "c".repeat(64),
      observedHash: "d".repeat(64),
      originalExisted: true,
    },
  ];

  let idx = 0;
  const { requester } = createSpyRequester(() => outcomes[idx++]);

  const r1 = await executionApi.undoSpaceFile("sp-1", { effectId: "eff-1" }, requester);
  assert.equal(r1.status, "Undone");
  if (r1.status === "Undone") assert.equal(r1.restoredAction, "restored_content");

  const r2 = await executionApi.undoSpaceFile("sp-1", { effectId: "eff-2" }, requester);
  assert.equal(r2.status, "PendingApproval");
  if (r2.status === "PendingApproval") assert.equal(r2.state, "Prepared");

  const r3 = await executionApi.undoSpaceFile("sp-1", { effectId: "eff-3" }, requester);
  assert.equal(r3.status, "ConflictPreservedUserEdit");
  if (r3.status === "ConflictPreservedUserEdit") {
    assert.match(r3.conflictPath, /\.silan-conflict-undo-/);
    assert.equal(r3.originalExisted, true);
  }
});

test("Lane2-GovernanceApi: verifies all 17 governance & security routes + strict body schemas", async () => {
  const { calls, requester } = createSpyRequester();

  // Secrets (2)
  await governanceApi.scanSecretText({ text: "hello", spaceId: "sp-1" }, requester);
  await governanceApi.scrubSecretAccident({ spaceId: "sp-1", literalText: "sk-test-1234", detectedKinds: ["openai"] }, requester);

  // Trust cells (6)
  await governanceApi.listSpaceTrustCells("sp/1", requester);
  await governanceApi.getTrustCell("cell/1", requester);
  await governanceApi.listTrustCellEvents("cell/1", { limit: 25 }, requester);
  await governanceApi.freezeTrustCell("cell/1", { unfreeze: true }, requester);
  await governanceApi.revokeTrustCell("cell/1", { reason: "Policy changed" }, requester);
  await governanceApi.resetTrustCell("cell/1", requester);

  // Mandates (4) & Deliberation flip (1)
  await governanceApi.createMandate({ spaceId: "sp-1", title: "Privacy", statement: "Keep local" }, requester);
  await governanceApi.listMandates({ spaceId: "sp/1" }, requester);
  await governanceApi.getMandate("m/1", requester);
  await governanceApi.flipMandate("m/1", { reason: "Superseded" }, requester);
  await governanceApi.flipDeliberation(
    "d/1",
    { flipConditionId: "fc-1", triggerEvidence: "Observed breach", flipLinkedMandate: true },
    requester,
  );

  // Workstreams drift (3) & Backup restore (1)
  await governanceApi.scanWorkstreamContracts("sp/1", { seedBaseline: true, maxDepth: 4 }, requester);
  await governanceApi.listWorkstreamDrift("sp/1", { workstreamId: "ws/1" }, requester);
  await governanceApi.ackWorkstreamDrift("sp/1", "ws/1", { generation: 2, cursor: 44 }, requester);
  await governanceApi.restoreEncryptedBackup(
    { archivePath: "/tmp/bak.slnbk", targetDir: "/tmp/restored", passphrase: "correct-horse-battery" },
    requester,
  );

  assert.equal(calls.length, 17, "must cover all 17 governance routes");
  assert.deepEqual(
    calls.map((c) => `${c.method} ${c.path}`),
    [
      "POST /api/secrets/scan",
      "POST /api/secrets/scrub-accident",
      "GET /api/spaces/sp%2F1/trust-cells",
      "GET /api/trust-cells/cell%2F1",
      "GET /api/trust-cells/cell%2F1/events?limit=25",
      "POST /api/trust-cells/cell%2F1/freeze",
      "POST /api/trust-cells/cell%2F1/revoke",
      "POST /api/trust-cells/cell%2F1/reset",
      "POST /api/mandates",
      "GET /api/mandates?spaceId=sp%2F1",
      "GET /api/mandates/m%2F1",
      "POST /api/mandates/m%2F1/flip",
      "POST /api/deliberations/d%2F1/flip",
      "POST /api/spaces/sp%2F1/workstreams/scan-contracts",
      "GET /api/spaces/sp%2F1/workstreams/drift?workstreamId=ws%2F1",
      "POST /api/spaces/sp%2F1/workstreams/ws%2F1/ack",
      "POST /api/backup/restore",
    ],
  );
  assert.deepEqual(calls[5].body, { unfreeze: true });
  assert.deepEqual(calls[6].body, { reason: "Policy changed" });
  assert.deepEqual(calls[16].body, {
    archivePath: "/tmp/bak.slnbk",
    targetDir: "/tmp/restored",
    passphrase: "correct-horse-battery",
  });
});

test("Lane2-ConnectorsNodesApi: verifies all 34 routes, { envelope } submit wrapper, and fetchUpstreamModels 404/405 legacy degradation", async () => {
  const { calls, requester } = createSpyRequester((_m, p) => {
    if (p === "/api/settings/model/fetch-models") {
      return { models: [{ id: "gpt-5", reasoning: true }], apiFormat: "openai-responses" };
    }
    return { ok: true };
  });

  // Connectors (12)
  await connectorsNodesApi.createConnectorAccount(
    { spaceId: "sp-1", kind: "email_imap_smtp", label: "Work", accountAddress: "a@b.com", config: { imapHost: "imap.b.com", imapPort: 993 }, authMode: "app_password" },
    requester,
  );
  await connectorsNodesApi.listConnectorAccounts({ spaceId: "sp/1" }, requester);
  await connectorsNodesApi.deleteConnectorAccount("acc/1", requester);
  await connectorsNodesApi.startConnectorOAuth("acc/1", { scopes: ["mail"] }, requester);
  await connectorsNodesApi.completeConnectorOAuthCallback("acc/1", { code: "c1", state: "s1" }, requester);
  await connectorsNodesApi.syncConnectorAccount("sp/1", "acc/1", { maxItems: 20 }, requester);
  await connectorsNodesApi.listConnectorItems("sp/1", "acc/1", { limit: 15 }, requester);
  await connectorsNodesApi.getConnectorItem("sp/1", "acc/1", "it/1", requester);
  await connectorsNodesApi.listConnectorDrafts("sp/1", "acc/1", requester);
  await connectorsNodesApi.saveConnectorDraft("sp/1", "acc/1", { draftKind: "email_send", email: { to: ["x@y.com"], subject: "Hi" } }, requester);
  await connectorsNodesApi.stageConnectorDraft("sp/1", "acc/1", { draftKind: "email_send", email: { to: ["x@y.com"], subject: "Hi" } }, requester);
  await connectorsNodesApi.dispatchConnectorDraft("sp/1", "acc/1", { draftId: "d1", effectId: "e1" }, requester);

  // MCP (12)
  await connectorsNodesApi.searchMcpCatalog({ q: "notes", category: "docs" }, requester);
  await connectorsNodesApi.listMcpConnectors({ spaceId: "sp/1", includeArchived: true }, requester);
  await connectorsNodesApi.createMcpConnector({ id: "mcp-1", label: "Docs", transport: "streamable_http", endpointUrl: "https://mcp.example.com" }, requester);
  await connectorsNodesApi.updateMcpConnector("mcp/1", { label: "Docs v2" }, requester);
  await connectorsNodesApi.deleteMcpConnector("mcp/1", requester);
  await connectorsNodesApi.connectMcpConnector("mcp/1", { spaceId: "sp-1" }, requester);
  await connectorsNodesApi.disconnectMcpConnector("mcp/1", { spaceId: "sp-1" }, requester);
  await connectorsNodesApi.startMcpOAuth("mcp/1", { spaceId: "sp-1" }, requester);
  await connectorsNodesApi.completeMcpOAuthCallback("mcp/1", { spaceId: "sp-1", code: "c2", state: "s2" }, requester);
  await connectorsNodesApi.listMcpConnectorTools("mcp/1", "sp/1", requester);
  await connectorsNodesApi.invokeMcpTool("sp/1", "mcp/1", { toolName: "read_doc", arguments: { id: "1" } }, requester);
  await connectorsNodesApi.dispatchMcpTool("sp/1", "mcp/1", { effectId: "e2" }, requester);

  // Nodes & Relay (9)
  await connectorsNodesApi.issueNodePairToken({ allowedSpaceIds: ["sp-1"], ttlSeconds: 180 }, requester);
  await connectorsNodesApi.pairExecutionNode(
    { pairToken: "tok_1234567890abcdef", name: "Mac mini", ed25519PubB64: "A".repeat(44), x25519PubB64: "B".repeat(44) },
    requester,
  );
  await connectorsNodesApi.listExecutionNodes({ spaceId: "sp/1", includeRevoked: true }, requester);
  await connectorsNodesApi.revokeExecutionNode("node/1", requester);
  await connectorsNodesApi.deleteExecutionNode("node/1", requester);
  await connectorsNodesApi.dispatchNodeTask("sp/1", { nodeId: "node-1", taskKind: "compute", effectClass: "reversible", payload: { x: 1 } }, requester);
  const env = {
    version: 1 as const,
    envelopeId: "env-1",
    senderPubId: "pub_sender_1234",
    recipientPubId: "pub_primary_1234",
    msgType: "TASK_RESULT" as const,
    leaseId: "lease-1",
    fencingToken: 7,
    authorityEpoch: 1,
    seqNo: 1,
    expiresAtMs: Date.now() + 60_000,
    ephemeralPubB64: "E".repeat(44),
    nonceB64: "N".repeat(32),
    ciphertextB64: "C".repeat(32),
    signatureB64: "S".repeat(88),
  };
  await connectorsNodesApi.submitNodeLeaseEnvelope("sp/1", "lease/1", { envelope: env }, requester);
  await connectorsNodesApi.listNodeLeases("sp/1", { includeResults: true }, requester);
  await connectorsNodesApi.getRelayStatus(requester);

  // Wave E0 fetchUpstreamModels (1)
  const fetched = await connectorsNodesApi.fetchUpstreamModels(
    { baseUrl: "https://api.example.com/v1", apiFormat: "openai-responses", secretName: "MY_KEY" },
    requester,
  );
  assert.equal(fetched.supported, true);
  assert.equal(fetched.models.length, 1);
  assert.equal(fetched.apiFormat, "openai-responses");

  assert.equal(calls.length, 34, "must cover all 34 connectors/MCP/nodes/E0 routes");
  const submitCall = calls.find((c) => c.path === "/api/spaces/sp%2F1/nodes/leases/lease%2F1/submit");
  assert.ok(submitCall, "submitNodeLeaseEnvelope call must exist");
  assert.deepEqual(submitCall.body, { envelope: env }, "must send exact { envelope } wrapper");

  // Legacy daemon 404 & 405 graceful degradation
  const legacy404 = createSpyRequester(() => {
    throw new SilanApiError(404, "NotFound", "Route not found");
  });
  const res404 = await connectorsNodesApi.fetchUpstreamModels({ baseUrl: "http://127.0.0.1:11434/v1" }, legacy404.requester);
  assert.deepEqual(res404, { supported: false, models: [], reason: "legacy_daemon_http_404" });

  const legacy405 = createSpyRequester(() => {
    throw new SilanApiError(405, "MethodNotAllowed", "Not allowed");
  });
  const res405 = await connectorsNodesApi.fetchUpstreamModels({ baseUrl: "http://127.0.0.1:11434/v1" }, legacy405.requester);
  assert.deepEqual(res405, { supported: false, models: [], reason: "legacy_daemon_http_405" });

  // Non-legacy errors (e.g. 401) must NOT be swallowed silently
  const auth401 = createSpyRequester(() => {
    throw new SilanApiError(401, "Unauthorized", "Login required");
  });
  await assert.rejects(
    () => connectorsNodesApi.fetchUpstreamModels({ baseUrl: "https://api.example.com/v1" }, auth401.requester),
    (err: unknown) => err instanceof SilanApiError && err.status === 401,
  );
});

test("Lane2-WSInvalidation & LOC caps: wsQueryPatcher <= 100 LOC, preserves legacy plan, and routes all 8 v0.4 WS families", () => {
  const caps: Record<string, number> = {
    "lib/v04Contracts.ts": 340,
    "api/executionApi.ts": 340,
    "api/governanceApi.ts": 320,
    "api/connectorsNodesApi.ts": 340,
    "lib/wsInvalidationMap.ts": 90,
    "lib/wsQueryPatcher.ts": 100,
    "hooks/useV04DomainQueries.ts": 260,
  };
  for (const [rel, maxLoc] of Object.entries(caps)) {
    const lines = fs.readFileSync(path.join(srcRoot, rel), "utf8").split("\n").length;
    assert.ok(lines <= maxLoc, `${rel} exceeds cap: ${lines} > ${maxLoc}`);
  }

  const cases: {
    type: string;
    spaceId: string | null;
    entityId?: string;
    payload?: Record<string, unknown>;
    mustInclude: readonly (readonly unknown[])[];
  }[] = [
    {
      type: "plan.step_verified",
      spaceId: "sp-1",
      entityId: "step-1",
      payload: { runId: "plan-9" },
      mustInclude: [queryKeys.spaceSnapshot("sp-1"), queryKeys.spacePlans("sp-1"), queryKeys.planRun("plan-9")],
    },
    {
      type: "trust_cell.auto_executed",
      spaceId: "sp-1",
      entityId: "cell-7",
      payload: { cellId: "cell-7" },
      mustInclude: [queryKeys.spaceSnapshot("sp-1"), queryKeys.trustCells("sp-1"), queryKeys.trustCellEvents("cell-7")],
    },
    {
      type: "connector.synced",
      spaceId: "sp-1",
      entityId: "acc-1",
      payload: {},
      mustInclude: [queryKeys.spaceSnapshot("sp-1"), queryKeys.connectorAccounts(), queryKeys.connectorItems("sp-1", "acc-1")],
    },
    {
      type: "connector.draft_staged",
      spaceId: "sp-1",
      entityId: "draft-1",
      payload: { accountId: "acc-1" },
      mustInclude: [queryKeys.spaceSnapshot("sp-1"), queryKeys.connectorAccounts(), queryKeys.connectorDrafts("sp-1", "acc-1")],
    },
    {
      type: "node.lease_dispatched",
      spaceId: "sp-1",
      entityId: "lease-1",
      payload: {},
      mustInclude: [queryKeys.workspaceBootstrap, queryKeys.spaceSnapshot("sp-1"), queryKeys.nodes(), queryKeys.nodeLeases("sp-1"), queryKeys.relayStatus],
    },
    {
      type: "isolated_run.executed",
      spaceId: "sp-1",
      entityId: "iso-1",
      payload: {},
      mustInclude: [queryKeys.spend, queryKeys.isolatedRuns(), queryKeys.isolatedRuns("sp-1")],
    },
    {
      type: "playbook.executed",
      spaceId: "sp-1",
      entityId: "pb-1",
      payload: {},
      mustInclude: [queryKeys.workspaceBootstrap, queryKeys.spend, queryKeys.memories, queryKeys.spaceSnapshot("sp-1"), queryKeys.playbooks],
    },
    {
      type: "contract.changed",
      spaceId: "sp-1",
      payload: {},
      mustInclude: [queryKeys.spaceSnapshot("sp-1"), queryKeys.workstreamDrift("sp-1")],
    },
    {
      type: "workstream.acked",
      spaceId: "sp-1",
      payload: {},
      mustInclude: [queryKeys.spaceSnapshot("sp-1"), queryKeys.workstreamDrift("sp-1")],
    },
  ];

  for (const tc of cases) {
    const ev = {
      cursor: 10,
      type: tc.type,
      spaceId: tc.spaceId,
      entityId: tc.entityId,
      authorityEpoch: 1,
      timestampMs: Date.now(),
      payload: tc.payload ?? {},
    };
    const invalidated: (readonly unknown[])[] = [];
    const fakeQc = {
      invalidateQueries: async (arg?: { queryKey?: readonly unknown[] }) => {
        if (arg?.queryKey) invalidated.push(arg.queryKey);
      },
    };
    const applied = applyDaemonEventToQueryClient(fakeQc, ev);
    const full = planFullDaemonEventInvalidation(ev);
    assert.deepEqual(applied, full);
    for (const expectedKey of tc.mustInclude) {
      assert.ok(
        invalidated.some((k) => JSON.stringify(k) === JSON.stringify(expectedKey)),
        `Event '${tc.type}' did not invalidate expected key ${JSON.stringify(expectedKey)}; got ${JSON.stringify(invalidated)}`,
      );
    }
  }

  // Legacy planDaemonEventInvalidation stays untouched for perf-and-bugs.test.ts compatibility
  assert.deepEqual(
    planDaemonEventInvalidation({
      cursor: 11,
      type: "plan.created",
      spaceId: "sp-1",
      authorityEpoch: 1,
      timestampMs: Date.now(),
      payload: {},
    }),
    { fullReset: false, keys: [queryKeys.spaceSnapshot("sp-1")] },
  );
});

test("Lane2-LazyQueries: all 12 domain hooks fire strictly ZERO requests when enabled=false or spaceId=null, and fetch on demand when enabled=true", async () => {
  const { calls, requester } = createSpyRequester((_m, reqPath) => {
    if (reqPath.includes("/plans")) return { plans: [{ id: "p1" }] };
    if (reqPath === "/api/playbooks") return { playbooks: [{ id: "pb1" }] };
    if (reqPath === "/api/recipes/templates") return { templates: [{ id: "t1" }] };
    if (reqPath.startsWith("/api/isolated-runs")) return { runs: [{ id: "i1" }] };
    if (reqPath.includes("/collaborations")) return { collaborations: [{ run: { id: "c1" } }] };
    if (reqPath.includes("/trust-cells")) return { cells: [{ id: "tc1" }] };
    if (reqPath.includes("/workstreams/drift")) return { spaceId: "sp-1", workstreamId: null, alerts: [{ relPath: "a.ts" }] };
    if (reqPath.startsWith("/api/connectors/accounts")) return { accounts: [{ id: "acc1" }] };
    if (reqPath.startsWith("/api/mcp/catalog")) return { entries: [{ name: "cat1" }] };
    if (reqPath.startsWith("/api/mcp/connectors")) return { connectors: [{ id: "mc1" }] };
    if (reqPath.startsWith("/api/nodes")) return { nodes: [{ id: "n1" }] };
    if (reqPath === "/api/relay/status") return { ok: true, activeRelaySubscriptions: [], connectedDirectNodes: [], primaryPubId: "p" };
    return {};
  });

  const qc = createSilanQueryClient();
  const unsubs: (() => void)[] = [];
  try {
    // 1. Cold boot simulation: ALL 12 observers mounted with enabled: false -> strictly 0 requests!
    const coldOptions = [
      domainQueries.spacePlansQueryOptions("sp-1", { enabled: false, requester }),
      domainQueries.playbooksQueryOptions({ enabled: false, requester }),
      domainQueries.recipeTemplatesQueryOptions({ enabled: false, requester }),
      domainQueries.isolatedRunsQueryOptions({ enabled: false, spaceId: "sp-1", requester }),
      domainQueries.collaborationsQueryOptions("sp-1", { enabled: false, requester }),
      domainQueries.trustCellsQueryOptions("sp-1", { enabled: false, requester }),
      domainQueries.workstreamDriftQueryOptions("sp-1", { enabled: false, requester }),
      domainQueries.connectorsQueryOptions({ enabled: false, spaceId: "sp-1", requester }),
      domainQueries.mcpCatalogQueryOptions({ enabled: false, q: "git", requester }),
      domainQueries.mcpConnectorsQueryOptions({ enabled: false, spaceId: "sp-1", requester }),
      domainQueries.nodesQueryOptions({ enabled: false, spaceId: "sp-1", requester }),
      domainQueries.relayStatusQueryOptions({ enabled: false, requester }),
      // Also space-scoped queries with null spaceId even when enabled: true -> strictly 0 requests!
      domainQueries.spacePlansQueryOptions(null, { enabled: true, requester }),
      domainQueries.collaborationsQueryOptions(null, { enabled: true, requester }),
      domainQueries.trustCellsQueryOptions(null, { enabled: true, requester }),
      domainQueries.workstreamDriftQueryOptions(null, { enabled: true, requester }),
    ];

    for (const opt of coldOptions) {
      const obs = new QueryObserver(qc, opt as never);
      unsubs.push(obs.subscribe(() => {}));
    }
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(calls.length, 0, `cold boot disabled observers must fire 0 requests, got ${calls.length}`);

    // 2. On-demand activation: each of the 12 queries fetches cleanly when enabled: true
    const activeOptions = [
      domainQueries.spacePlansQueryOptions("sp-1", { enabled: true, requester }),
      domainQueries.playbooksQueryOptions({ enabled: true, requester }),
      domainQueries.recipeTemplatesQueryOptions({ enabled: true, requester }),
      domainQueries.isolatedRunsQueryOptions({ enabled: true, spaceId: "sp-1", requester }),
      domainQueries.collaborationsQueryOptions("sp-1", { enabled: true, requester }),
      domainQueries.trustCellsQueryOptions("sp-1", { enabled: true, requester }),
      domainQueries.workstreamDriftQueryOptions("sp-1", { enabled: true, requester }),
      domainQueries.connectorsQueryOptions({ enabled: true, spaceId: "sp-1", requester }),
      domainQueries.mcpCatalogQueryOptions({ enabled: true, q: "git", requester }),
      domainQueries.mcpConnectorsQueryOptions({ enabled: true, spaceId: "sp-1", requester }),
      domainQueries.nodesQueryOptions({ enabled: true, spaceId: "sp-1", requester }),
      domainQueries.relayStatusQueryOptions({ enabled: true, requester }),
    ];

    const results = await Promise.all(activeOptions.map((opt) => qc.fetchQuery(opt as never)));
    assert.equal(calls.length, 12, "each of the 12 lazy queries must execute exactly 1 request on demand");
    assert.equal(results.length, 12);
  } finally {
    for (const u of unsubs) u();
    qc.clear();
  }
});
